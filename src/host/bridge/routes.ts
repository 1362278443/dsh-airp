import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-connection';
import {
  ContractError,
  arrayOf,
  enumValue,
  literalValue,
  objectOf,
  revisionValue,
  uuidValue,
} from '../../shared/core/model.js';
import {
  validateExportRequest,
  validateGenerateRequest,
  validateImportRequest,
  validateRpcRequest,
} from '../../shared/core/protocol.js';
import { zip } from '../assets/zip.js';
import type { ZipEntry } from '../assets/zip.js';
import type { GenerationEvent, SessionView } from '../../shared/core/protocol.js';
import { Storage } from '../storage/storage.js';
import { AssetService } from '../assets/assets.js';
import { Sessions } from '../runtime/sessions.js';
import { Generation } from '../generation/generation.js';
import { HostNativeBridge } from './native-bridge.js';
import { CompatRunner } from '../runtime/compat-runner.js';
import { isMessageRuntimeMutation } from '../runtime/message-runtime.js';
import { regexCatalog, saveRegexes } from '../assets/regex-management.js';
import { deleteAssetWithNativeArchive } from '../storage/resource-deletion.js';
import type { VariableWrite } from '../../shared/variables/variables.js';
import { variableWriteResponse } from '../../shared/variables/variables.js';
import {
  RESPONSE_HEADERS as headers,
  failureResponse as failure,
  readJsonBody as readJson,
  readUploadBody as readUpload,
} from './http-helpers.js';
export class Routes {
  private shutdown = new AbortController();
  private disposers: (() => Promise<void>)[] = [];
  private requests = new Set<Promise<unknown>>();
  constructor(
    private readonly ctx: Context,
    private readonly storage: Storage,
    private readonly assets: AssetService,
    private readonly sessions: Sessions,
    private readonly generation: Generation,
    private readonly native: HostNativeBridge,
    private readonly previewRunner?: CompatRunner,
  ) {}
  private async publishVariables(result: VariableWrite, sessionId?: string): Promise<VariableWrite> {
    if (!result.succeeded.length) return result;
    let warnings: string[];
    try {
      const failures = await this.native.syncVariables(sessionId);
      warnings = failures.map(
        failure => `变量已保存，但会话 ${failure.sessionId} 的原生显示刷新失败：${failure.reason}`,
      );
    } catch (error) {
      warnings = [`变量已保存，但原生显示刷新失败：${error instanceof Error ? error.message : String(error)}`];
    }
    return warnings.length ? { ...result, warnings: [...(result.warnings ?? []), ...warnings] } : result;
  }
  register(): void {
    const register = (
      path: string,
      methods: ('GET' | 'POST')[],
      requestBody: 'buffered' | 'streaming',
      handler: (request: Request) => Promise<Response>,
    ) => {
      this.disposers.push(
        this.ctx.connection.fetch.register({
          path,
          methods,
          requestBody,
          fetch: request => {
            if (this.shutdown.signal.aborted)
              return Promise.resolve(
                Response.json({ ok: false, error: { code: 'cancelled', message: '插件已关闭' } }, { status: 503 }),
              );
            const operation = handler(request).catch(error => {
              const detail = failure(error);
              return Response.json({ ok: false, error: detail.error }, { status: detail.status, headers });
            });
            this.requests.add(operation);
            void operation.finally(() => this.requests.delete(operation));
            return operation;
          },
        }),
      );
    };
    register('/api/airp/rpc', ['POST'], 'buffered', async request => {
      const rpc = validateRpcRequest(await readJson(request));
      const signal = AbortSignal.any([request.signal, this.shutdown.signal]);
      let value: unknown;
      switch (rpc.op) {
        case 'messageRuntime': {
          const { op: _op, ...input } = rpc;
          value = await this.sessions.messageRuntime(input, signal);
          if (isMessageRuntimeMutation(rpc.method)) await this.native.sync(rpc.sessionId);
          break;
        }
        case 'regexCatalog':
          value = await regexCatalog(this.storage);
          break;
        case 'saveRegexes':
          value = await saveRegexes(this.storage, rpc);
          break;
        case 'presetLab': {
          const { op: _op, ...input } = rpc;
          const stamp = { nowMs: Date.now(), randomSeed: crypto.randomUUID() };
          if (this.previewRunner) {
            value = await this.previewRunner.run('lab', input, stamp, signal);
          } else {
            const runner = new CompatRunner();
            try {
              value = await runner.run('lab', input, stamp, signal);
            } finally {
              await runner.close();
            }
          }
          break;
        }
        case 'variables.previewOpening':
          value = await this.assets.previewOpening(rpc, signal);
          break;
        case 'variables.previewCharacter':
          value = await this.assets.previewCharacter(rpc, signal);
          break;
        case 'bootstrap': {
          this.storage.refreshResources();
          const defaults = await this.assets.ensureDefaults();
          value = {
            defaults: { characterId: null, ...defaults },
            assets: this.assets.listAssets(),
            sessions: this.storage.listSessions(),
            settings: this.storage.getSettings(),
            globalsRevision: this.storage.getGlobals().revision,
            warnings: this.storage.recoveryWarnings.map(warning => warning.message),
          };
          break;
        }
        case 'listAssets':
          if (rpc.refresh) this.storage.refreshResources();
          value = this.assets.listAssets(rpc.kind);
          break;
        case 'getAsset':
          value = this.assets.getAsset(rpc.kind, rpc.id);
          break;
        case 'saveAsset': {
          const { op: _op, ...input } = rpc;
          value = await this.assets.saveAsset(input);
          break;
        }
        case 'deleteAsset':
          value = await deleteAssetWithNativeArchive(
            { ctx: this.ctx, storage: this.storage, assets: this.assets },
            rpc,
          );
          break;
        case 'duplicateAsset':
          value = await this.assets.duplicate(rpc.kind, rpc.id);
          break;
        case 'listSessions':
          value = this.storage.listSessions();
          break;
        case 'getMessagesPage':
          value = await this.sessions.getSession(rpc.sessionId, undefined, signal, {
            beforePosition: rpc.beforePosition,
            limit: rpc.limit,
          });
          break;
        case 'getSession':
          value = await this.sessions.getSession(rpc.sessionId, undefined, signal);
          break;
        case 'nativeOpen':
          value = await this.native.open(rpc.sessionId);
          break;
        case 'createSession':
          value = await this.sessions.createSession(rpc, undefined, signal);
          break;
        case 'forkSessionAtMessage':
          signal.throwIfAborted();
          value = this.storage.forkSessionAtMessage(rpc);
          break;
        case 'deleteSession':
          this.storage.deleteSession(rpc.sessionId, rpc.expectedRevision);
          value = { deleted: true };
          break;
        case 'updateSessionResources':
          value = await this.sessions.updateResources(rpc.sessionId, rpc.expectedRevision, rpc.resources);
          break;
        case 'editMessage':
          value = await this.sessions.editMessage(
            rpc.sessionId,
            rpc.expectedRevision,
            rpc.messageId,
            rpc.text,
            undefined,
            signal,
          );
          break;
        case 'rollbackTo':
          value = await this.sessions.rollbackTo(rpc.sessionId, rpc.expectedRevision, rpc.messageId);
          break;
        case 'selectVariant':
          value = await this.sessions.selectVariant(rpc, undefined, signal);
          break;
        case 'saveSettings':
          value = await this.storage.saveSettings(rpc.expectedRevision, rpc.expectedContentHash, rpc.settings);
          break;
        case 'preview':
          value = await this.generation.preview({ ...rpc, requestId: crypto.randomUUID() }, signal);
          break;
        case 'cancel':
          value = await this.generation.cancel(rpc.sessionId, rpc.attemptId);
          break;
        case 'getAttempt':
          value = this.storage.getAttempt(rpc.sessionId, rpc.attemptId);
          break;
        case 'listAttempts':
          value = this.storage.listAttempts(rpc.sessionId).map(attempt => ({
            id: attempt.id,
            action: attempt.action,
            status: attempt.status,
            input: attempt.input,
            createdAt: attempt.createdAt,
            completedAt: attempt.completedAt,
            turn: attempt.native?.turn ?? null,
            step: attempt.native?.step ?? null,
            forwarded: attempt.native?.forwarded ?? false,
            messageCount: attempt.preparedMessages.length,
            promptTokens: typeof attempt.tokenCounts.prompt === 'number' ? attempt.tokenCounts.prompt : null,
            error: attempt.error,
          }));
          break;
        case 'variables.get': {
          const { op: _op, sessionId, ...query } = rpc;
          value = await this.sessions.variables.read({ actor: 'user', sessionId }, query);
          break;
        }
        case 'variables.update': {
          const { op: _op, sessionId, ...input } = rpc;
          const result = await this.sessions.variables.update({ actor: 'user', sessionId }, input, signal);
          value = variableWriteResponse(
            await this.publishVariables(result, input.target.type === 'global' ? undefined : sessionId),
            input.responseMode,
          );
          break;
        }
        case 'variables.replace': {
          const { op: _op, sessionId, ...input } = rpc;
          const result = await this.sessions.variables.replace({ actor: 'user', sessionId }, input, signal);
          value = variableWriteResponse(
            await this.publishVariables(result, input.target.type === 'global' ? undefined : sessionId),
            input.responseMode,
          );
          break;
        }
      }
      if (
        'sessionId' in rpc &&
        typeof rpc.sessionId === 'string' &&
        ['editMessage', 'rollbackTo', 'selectVariant', 'updateSessionResources'].includes(rpc.op)
      )
        await this.native.sync(rpc.sessionId, value as SessionView);
      if ((rpc.op === 'saveAsset' || rpc.op === 'deleteAsset') && rpc.kind === 'character')
        await this.native.syncCharacterWorkspaces();
      const response = Response.json({ ok: true, value }, { headers });
      if (rpc.op === 'getSession' && !signal.aborted) this.sessions.runner?.prewarmTokenizer?.();
      return response;
    });
    register('/api/airp/generate', ['POST'], 'buffered', async request => {
      const input = validateGenerateRequest(await readJson(request));
      const duplicate = this.generation.duplicate(input);
      if (duplicate) return Response.json({ ok: true, value: duplicate }, { headers });
      const abort = new AbortController();
      const signal = AbortSignal.any([request.signal, this.shutdown.signal, abort.signal]);
      const encoder = new TextEncoder();
      let demand: (() => void) | undefined;
      let terminal = false;
      const stream = new ReadableStream<Uint8Array>({
        start: controller => {
          const emit = async (event: GenerationEvent) => {
            signal.throwIfAborted();
            if (controller.desiredSize !== null && controller.desiredSize <= 0)
              await new Promise<void>((resolve, reject) => {
                const cancel = () => {
                  demand = undefined;
                  reject(signal.reason);
                };
                signal.addEventListener('abort', cancel, { once: true });
                demand = () => {
                  signal.removeEventListener('abort', cancel);
                  resolve();
                };
              });
            signal.throwIfAborted();
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          };
          const operation = this.native
            .submit(input, emit, signal)
            .then(async repeated => {
              if (repeated)
                await emit({
                  type: 'error',
                  attemptId: repeated.attemptId,
                  code: 'busy',
                  message: '请求已存在，请重载会话和请求记录',
                });
            })
            .catch(async error => {
              if (!signal.aborted) {
                const detail = failure(error);
                await emit({
                  type: 'error',
                  attemptId: input.requestId,
                  code: detail.error.code,
                  message: detail.error.message,
                }).catch(() => {});
              }
            })
            .finally(() => {
              terminal = true;
              if (!signal.aborted) controller.close();
              this.requests.delete(operation);
            });
          this.requests.add(operation);
        },
        pull: () => {
          const wake = demand;
          demand = undefined;
          wake?.();
        },
        cancel: () => {
          if (!terminal) abort.abort();
          demand?.();
        },
      });
      return new Response(stream, {
        headers: { ...headers, 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' },
      });
    });
    register('/api/airp/import', ['POST'], 'streaming', async request => {
      const url = new URL(request.url);
      const input = validateImportRequest(Object.fromEntries(url.searchParams));
      const bytes = await readUpload(request, '文件超过32MiB');
      if (!bytes) throw new ContractError('导入文件为空', 'invalid-import');
      const value = await this.assets.importAsset(input.kind, bytes, input.format, input.name, input.filename);
      if (input.kind === 'character') await this.native.syncCharacterWorkspaces();
      return Response.json({ ok: true, value }, { headers });
    });
    register('/api/airp/export', ['GET'], 'buffered', async request => {
      const input = validateExportRequest(Object.fromEntries(new URL(request.url).searchParams));
      const exported = this.assets.exportAsset(input.kind, input.id, input.format);
      return new Response(exported.bytes, {
        headers: {
          ...headers,
          'Content-Type': exported.contentType,
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`,
        },
      });
    });
    register('/api/airp/cover', ['POST'], 'streaming', async request => {
      const url = new URL(request.url);
      const id = uuidValue(url.searchParams.get('id'));
      const revision = revisionValue(Number(url.searchParams.get('revision')));
      const bytes = await readUpload(request, '图片超过 32 MiB');
      return Response.json(
        {
          ok: true,
          value: await this.assets.setCover(
            id,
            revision,
            request.headers.get('x-airp-content-hash') ?? '',
            bytes?.byteLength ? bytes : null,
          ),
        },
        { headers },
      );
    });
    register('/api/airp/export-many', ['GET', 'POST'], 'buffered', async request => {
      const url = new URL(request.url);
      let input;
      if (request.method === 'POST') {
        input = objectOf({
          kind: enumValue(['worldbook', 'preset', 'persona'] as const),
          format: literalValue('json'),
          ids: arrayOf(uuidValue),
        })(await readJson(request));
      } else {
        input = {
          kind: 'character' as const,
          format: enumValue(['png', 'json'] as const)(url.searchParams.get('format') ?? 'json', 'format'),
          ids: (url.searchParams.get('ids') ?? '')
            .split(',')
            .filter(Boolean)
            .map(id => uuidValue(id)),
        };
      }
      const { kind, format } = input,
        ids = [...new Set(input.ids)];
      if (ids.length === 0) throw new ContractError('请先选择要导出的资源', 'invalid-import');
      const entries: ZipEntry[] = [];
      const used = new Set<string>();
      for (const id of ids) {
        const exported = this.assets.exportAsset(kind, id, format);
        // Duplicate display names are legal, so disambiguate the archive paths.
        let name = exported.filename;
        for (let index = 2; used.has(name); index++)
          name = `${exported.filename.replace(/\.(\w+)$/, '')} (${index}).${format}`;
        used.add(name);
        entries.push({ name, bytes: exported.bytes });
      }
      const label = { character: '角色卡', worldbook: '世界书', preset: '预设', persona: '人设' }[kind];
      return new Response(zip(entries), {
        headers: {
          ...headers,
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`${label}导出 (${ids.length}).zip`)}`,
        },
      });
    });
    register('/api/airp/asset', ['GET'], 'buffered', async request => {
      const image = this.assets.image(uuidValue(new URL(request.url).searchParams.get('id')));
      return new Response(image, { headers: { ...headers, 'Content-Type': 'image/png' } });
    });
  }
  async close(): Promise<void> {
    this.shutdown.abort();
    await Promise.all(this.disposers.splice(0).map(dispose => dispose()));
    await this.native.close();
    await Promise.allSettled([...this.requests]);
  }
}

import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-connection';
import {
  ContractError,
  arrayOf,
  enumValue,
  literalValue,
  objectOf,
  objectValue,
  optional,
  revisionValue,
  sessionIdValue,
  uuidValue,
} from '../../shared/core/model.js';
import {
  COVER_THUMBNAIL_SIZES,
  validateExportRequest,
  validateGenerateRequest,
  validateImportRequest,
  validateKnownMessages,
  validateRpcRequest,
  validateSessionWindowBase,
  validateWireHash,
} from '../../shared/core/protocol.js';
import { zip } from '../assets/zip.js';
import { makeCoverThumbnail } from '../assets/thumbnail.js';
import type { ZipEntry } from '../assets/zip.js';
import type { ImageStreamEvent, SessionView } from '../../shared/core/protocol.js';
import { packSessionWindow, SESSION_WINDOW_VERSION, SESSION_WINDOW_HEADER, usesSessionWindow } from '../../shared/core/session-window.js';
import { packSnapshotFields, SNAPSHOT_WIRE_LIMIT } from '../../shared/core/snapshot-wire.js';
import { Storage } from '../storage/storage.js';
import { contentHash } from '../storage/file-json.js';
import { AssetService } from '../assets/assets.js';
import { Sessions } from '../runtime/sessions.js';
import { Generation } from '../generation/generation.js';
import { HostNativeBridge } from './native-bridge.js';
import { CompatRunner } from '../runtime/compat-runner.js';
import { isMessageRuntimeMutation, readRuntimeHistoryPage } from '../runtime/message-runtime.js';
import { regexCatalog, saveRegexes } from '../assets/regex-management.js';
import { deleteAssetWithNativeArchive } from '../storage/resource-deletion.js';
import type { VariableWrite } from '../../shared/variables/variables.js';
import { variableWriteResponse } from '../../shared/variables/variables.js';
import { ImageService } from '../images/service.js';
import { makeImageThumbnail } from '../images/raster.js';
import { stringValue } from '../../shared/core/model.js';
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
  private thumbnails = new Map<string, Uint8Array>();
  private thumbnailBytes = 0;
  constructor(
    private readonly ctx: Context,
    private readonly storage: Storage,
    private readonly assets: AssetService,
    private readonly sessions: Sessions,
    private readonly generation: Generation,
    private readonly native: HostNativeBridge,
    private readonly previewRunner?: CompatRunner,
    private readonly images?: ImageService,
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
    register('/api/airp/image-events', ['GET'], 'buffered', async request => {
      if (!this.images) throw new ContractError('剧情生图服务不可用');
      const images = this.images, raw = new URL(request.url).searchParams.get('sessionId');
      const sessionId = raw ? sessionIdValue(raw) : undefined;
      const streamSignal = AbortSignal.any([request.signal, this.shutdown.signal]);
      let cleanup = () => {};
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const encoder = new TextEncoder(), pending: ImageStreamEvent[] = [];
          let closed = false, ready = false;
          let unsubscribe: (() => void) | undefined, keepalive: ReturnType<typeof setInterval> | undefined;
          cleanup = () => {
            if (closed) return;
            closed = true;
            unsubscribe?.();
            clearInterval(keepalive);
            streamSignal.removeEventListener('abort', cleanup);
            pending.length = 0;
            try { controller.close(); } catch { /* The consumer may already have closed the stream. */ }
          };
          const enqueue = (chunk: string) => {
            if (closed) return;
            try { controller.enqueue(encoder.encode(chunk)); } catch { cleanup(); }
          };
          const send = (event: ImageStreamEvent) => enqueue('data: ' + JSON.stringify(event) + '\n\n');
          streamSignal.addEventListener('abort', cleanup, { once: true });
          if (streamSignal.aborted) { cleanup(); return; }
          unsubscribe = images.subscribe(sessionId, event => { if (ready) send(event); else pending.push(event); });
          try {
            const status = await images.getRuntimeSnapshot(sessionId);
            if (closed) return;
            send({ type: 'snapshot', status });
            ready = true;
            for (const event of pending) send(event);
            pending.length = 0;
            if (closed) return;
            keepalive = setInterval(() => enqueue(': ping\n\n'), 20_000);
            keepalive.unref?.();
          } catch (error) {
            if (!closed) controller.error(error);
            cleanup();
          }
        },
        cancel() { cleanup(); },
      });
      return new Response(stream, { headers: { ...headers, 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' } });
    });
    register('/api/airp/generated-image', ['GET'], 'buffered', async request => {
      if (!this.images) throw new ContractError('剧情生图服务不可用');
      const query = new URL(request.url).searchParams;
      const id = uuidValue(query.get('id'));
      const thumbnail = query.get('thumbnail');
      const size = COVER_THUMBNAIL_SIZES.find(value => String(value) === thumbnail);
      if (thumbnail !== null && !size) throw new ContractError('无效的缩略图尺寸');
      const render = this.images.gallery.getRenderMeta(id), bytes = this.images.gallery.readRenderBytes(id);
      if (!render || !bytes) throw new ContractError('图片不存在', 'not-found');
      const etag = `"${size ? `thumb-fit-${size}-` : ''}${contentHash(bytes)}"`;
      const imageHeaders = { ...headers, 'Cache-Control': 'private, no-cache', 'Content-Type': size ? 'image/png' : render.mediaType, ETag: etag };
      if (request.headers.get('If-None-Match')?.split(',').some(value => ['*', etag].includes(value.trim().replace(/^W\//, '')))) return new Response(null, { status: 304, headers: imageHeaders });
      if (!size) return new Response(bytes, { headers: imageHeaders });
      let body = this.thumbnails.get(etag);
      if (body) this.thumbnails.delete(etag);
      else { body = await makeImageThumbnail(bytes, size); this.thumbnailBytes += body.byteLength; }
      this.thumbnails.set(etag, body);
      while (this.thumbnails.size > 64 || this.thumbnailBytes > 16 * 1024 * 1024) {
        const oldest = this.thumbnails.keys().next().value!; this.thumbnailBytes -= this.thumbnails.get(oldest)!.byteLength; this.thumbnails.delete(oldest);
      }
      return new Response(body, { headers: imageHeaders });
    });
    register('/api/airp/image-asset', ['GET'], 'buffered', async request => {
      if (!this.images) throw new ContractError('剧情生图服务不可用');
      const query = new URL(request.url).searchParams;
      const kind = enumValue(['reference', 'artist-preview', 'vibe-thumb'] as const)(query.get('kind'));
      const image = this.images.imageAsset(kind, stringValue(query.get('id')));
      return new Response(image.bytes, { headers: { ...headers, 'Content-Type': image.mediaType } });
    });
    register('/api/airp/image-upload', ['POST'], 'streaming', async request => {
      if (!this.images) throw new ContractError('剧情生图服务不可用');
      const query = new URL(request.url).searchParams;
      const kind = enumValue(['reference', 'artist-preview', 'vibe-thumb'] as const)(query.get('kind'));
      const bytes = await readUpload(request, '图片超过 32 MiB');
      if (!bytes?.byteLength) throw new ContractError('上传图片为空');
      const tags = arrayOf(stringValue)(JSON.parse(query.get('tags') ?? '[]'));
      const value = await this.images.upload({ kind, id: query.get('id') ?? undefined, name: query.get('name') ?? '', group: query.get('group') ?? '', tags, bytes });
      return Response.json({ ok: true, value }, { headers });
    });
    register('/api/airp/rpc', ['POST'], 'buffered', async request => {
      const { snapshotCache, ...body } = objectValue(await readJson(request));
      const sessionWindow = typeof body.op === 'string' && usesSessionWindow(body.op);
      if (sessionWindow && request.headers.get(SESSION_WINDOW_HEADER) !== SESSION_WINDOW_VERSION)
        throw new ContractError('会话窗口协议版本不匹配，请刷新页面');
      const cache = snapshotCache === undefined ? undefined : objectOf({
        hashes: (value, path) => {
          if (Array.isArray(value) && value.length > SNAPSHOT_WIRE_LIMIT) throw new ContractError('快照缓存超过上限');
          return arrayOf(validateWireHash)(value, path);
        },
        base: optional(validateSessionWindowBase),
        messages: optional(validateKnownMessages),
      })(snapshotCache);
      const rpc = validateRpcRequest(body);
      const signal = AbortSignal.any([request.signal, this.shutdown.signal]);
      let value: unknown;
      switch (rpc.op) {
        case 'image.getSettings': case 'image.saveSettings': case 'image.testChannel': case 'image.listAvailableModels':
        case 'image.planMessage': case 'image.generateSlot': case 'image.updateSlotPrompt': case 'image.rewriteSlotPrompt':
        case 'image.selectSlotRender': case 'image.deleteSlot': case 'image.cancelJob': case 'image.runtimeStatus':
        case 'image.getRenderMeta': case 'image.listGallery': case 'image.deleteGalleryRenders': case 'image.listAppearances':
        case 'image.saveAppearance': case 'image.deleteAppearance': case 'image.rollbackAppearance': case 'image.promoteAppearance':
        case 'image.listReferences': case 'image.deleteReference': case 'image.extractAppearanceFromReference':
          if (!this.images) throw new ContractError('剧情生图服务不可用');
          value = await this.images.handle(rpc, signal);
          break;
        case 'messageRuntime': {
          const { op: _op, ...input } = rpc;
          value = await this.sessions.messageRuntime(input, signal);
          if (isMessageRuntimeMutation(rpc.method)) await this.native.sync(rpc.sessionId);
          break;
        }
        case 'getRuntimeHistoryPage':
          value = await readRuntimeHistoryPage(this.storage, rpc, signal);
          break;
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
        case 'renameAsset':
          value = await this.assets.renameAsset(rpc);
          break;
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
        case 'previewOpenings':
          value = await this.sessions.previewOpenings(rpc.characterId, undefined, signal);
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
        case 'getGenerationStatus':
          value = this.native.generationStatus(rpc.sessionId, rpc.attemptId, rpc.includeText);
          break;
        case 'getAttempt':
          value = this.storage.getAttempt(rpc.sessionId, rpc.attemptId);
          break;
        case 'getAttemptHeader':
          value = this.storage.getAttemptHeader(rpc.sessionId);
          break;
        case 'getAttemptDetails': {
          const attempt = this.storage.getAttempt(rpc.sessionId, rpc.attemptId)!;
          const { action, effectiveCallConfig, preparedMessages, tokenCounts, warnings, error, resources, activatedWorldInfo } = attempt;
          value = rpc.kind === 'sent' ? { kind: 'sent', action, effectiveCallConfig, preparedMessages, tokenCounts, warnings, error }
            : { kind: 'worldbook', worldbooks: resources.worldbooks, worldInfoSettings: resources.settings.data.worldInfo, activatedWorldInfo };
          break;
        }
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
        await this.native.sync(rpc.sessionId);
      if ((rpc.op === 'saveAsset' || rpc.op === 'renameAsset' || rpc.op === 'deleteAsset') && rpc.kind === 'character')
        await this.native.syncCharacterWorkspaces();
      const mutatedMessageId = rpc.op === 'editMessage' || rpc.op === 'selectVariant' ? rpc.messageId : undefined;
      const payload = sessionWindow
        ? packSessionWindow(value as SessionView, contentHash, {
            known: cache?.messages,
            base: cache?.base,
            mutatedMessageId,
          })
        : value;
      const response = Response.json({ ok: true, value: cache ? packSnapshotFields(payload, new Set(cache.hashes), contentHash) : payload }, { headers });
      if (rpc.op === 'getSession' && !signal.aborted) this.sessions.runner?.prewarmTokenizer?.();
      return response;
    });
    register('/api/airp/generate', ['POST'], 'buffered', async request => {
      const input = validateGenerateRequest(await readJson(request));
      const value = await this.native.admit(input, AbortSignal.any([request.signal, this.shutdown.signal]));
      return Response.json({ ok: true, value }, { status: value.duplicate ? 200 : 202, headers });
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
      const query = new URL(request.url).searchParams;
      const thumbnail = query.get('thumbnail');
      const size = thumbnail === '1' ? COVER_THUMBNAIL_SIZES[0] : COVER_THUMBNAIL_SIZES.find(value => String(value) === thumbnail);
      if (thumbnail !== null && size === undefined) throw new ContractError('无效的封面尺寸');
      const image = this.assets.image(uuidValue(query.get('id')));
      const etag = `"${size ? `thumb-square-${size}-` : ''}${contentHash(image)}"`;
      const imageHeaders = { ...headers, 'Cache-Control': 'private, no-cache', 'Content-Type': 'image/png', ETag: etag };
      if (request.headers.get('If-None-Match')?.split(',').some(value => ['*', etag].includes(value.trim().replace(/^W\//, ''))))
        return new Response(null, { status: 304, headers: imageHeaders });
      if (!size) return new Response(image, { headers: imageHeaders });
      let body = this.thumbnails.get(etag);
      if (body) this.thumbnails.delete(etag);
      else {
        body = makeCoverThumbnail(image, size);
        this.thumbnailBytes += body.byteLength;
      }
      this.thumbnails.set(etag, body);
      while (this.thumbnails.size > 64 || this.thumbnailBytes > 16 * 1024 * 1024) {
        const oldest = this.thumbnails.keys().next().value!;
        this.thumbnailBytes -= this.thumbnails.get(oldest)!.byteLength;
        this.thumbnails.delete(oldest);
      }
      return new Response(body, { headers: imageHeaders });
    });
  }
  async close(): Promise<void> {
    this.shutdown.abort();
    await Promise.all(this.disposers.splice(0).map(dispose => dispose()));
    await this.native.close();
    await Promise.allSettled([...this.requests]);
  }
}

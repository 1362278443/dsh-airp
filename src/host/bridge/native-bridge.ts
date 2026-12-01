import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type {} from '@deepseek-ai/dsh-agent-preset-registry';
import { SessionQueryError } from '@deepseek-ai/dsh-session-query';
import type {} from '@deepseek-ai/dsh-workspace';
import type {} from '@deepseek-ai/dsh-tools';
import { dshHomePath } from '@deepseek-ai/dsh-home-paths';
import { mkdir, realpath, rmdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createSystemMessage, createUserMessage, freezeMessage, MessageId } from '@deepseek-ai/dsh-llm';
import type { GenerateOptions, UserMessage } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import type { Session, SessionSeq } from '@deepseek-ai/dsh-session';
import { ContractError, actionValue, jsonObject } from '../../shared/core/model.js';
import type { Attempt, NativeAttemptLink } from '../../shared/core/model.js';
import type {
  DuplicateGeneration,
  GenerateRequest,
  GenerationEvent,
  GenerationReceipt,
  GenerationStatus,
  NativeGenerationSettlement,
  NativeMessageMarker,
  NativeProjectionRevision,
  SessionView,
} from '../../shared/core/protocol.js';
import { validateGenerateRequest } from '../../shared/core/protocol.js';
import { selectedCandidate } from '../../shared/core/message.js';
import { isSnapshotTextCacheable } from '../../shared/core/snapshot-wire.js';
import { contentHash } from '../storage/file-json.js';
import { Storage } from '../storage/storage.js';
import { Sessions, defaultView } from '../runtime/sessions.js';
import { Generation } from '../generation/generation.js';
import type { NativeGeneration } from '../generation/generation.js';
import { registerVariableTools, VARIABLE_TOOL_NAMES } from '../variables/tools.js';
import { spresetBodyToolNames } from '../../shared/preset/spreset.js';

const PRESET = 'dsh-airp';
interface Projection {
  seq?: SessionSeq;
  revision?: NativeProjectionRevision;
  messages: Map<string, NativeMessageMarker>;
  turn: number;
  head: 'empty' | 'system' | 'legacy';
}
function withoutStoryMetadata({
  storyIndex: _storyIndex,
  storyCount: _storyCount,
  sessionRevision: _sessionRevision,
  globalsRevision: _globalsRevision,
  ...marker
}: NativeMessageMarker): NativeMessageMarker {
  return marker;
}
interface Submission {
  request: GenerateRequest;
  emit?: (event: GenerationEvent) => Promise<void>;
  admission: PromiseWithResolvers<GenerationReceipt>;
  finished: Promise<void>;
}
interface LiveRun {
  run: NativeGeneration;
  agent: Agent;
  markerId: string;
  completion?: Promise<void>;
  error?: unknown;
  abandoned?: boolean;
}
export interface NativePublicationFailure {
  sessionId: string;
  reason: string;
}

/** Native DSH owns execution and audit; AIRP commits canonical story candidates. */
export class HostNativeBridge {
  private readonly opening = new Map<string, Promise<{ sessionId: string }>>();
  private readonly syncing = new Map<string, Promise<void>>();
  private readonly projections = new WeakMap<Session, Projection>();
  private readonly projectionWakes = new WeakMap<Agent, MessageId>();
  private readonly live = new Map<string, LiveRun>();
  private readonly submissions = new Map<string, Submission>();
  private readonly forwarded = new WeakSet<GenerateOptions>();
  private closed = false;
  private readonly attached = new WeakSet<Agent>();
  private readonly agents = new Set<Agent>();
  private readonly bodyReceivers = new Map<Agent, (() => void)[]>();
  private readonly disposers: (() => unknown)[] = [];
  constructor(
    private readonly ctx: Context,
    private readonly storage: Storage,
    private readonly sessions: Sessions,
    private readonly generation: Generation,
  ) {}

  async register(): Promise<void> {
    this.disposers.push(
      await this.ctx.agentPresets.register({
        id: PRESET,
        name: 'AIRP',
        description: 'AIRP roleplay, without coding tools',
        plugins: [],
      }),
    );
    await this.syncCharacterWorkspaces();
    this.disposers.push(
      this.ctx.on('agent/created', ({ agent }) => {
        this.attach(agent);
        return undefined;
      }),
    );
    this.disposers.push(
      this.ctx.on(
        'llm/stream',
        (options, next) => {
          if (this.forwarded.has(options)) return next();
          const live = options.sessionId ? this.live.get(options.sessionId) : undefined;
          if (!live) return next();
          if (options.purpose !== undefined) return next();
          const forwarded = this.generation.forward(live.run, options);
          this.forwarded.add(forwarded);
          const stream = this.generation.stream(live.run, this.ctx.llm.stream(forwarded));
          return (async function* () {
            try {
              for await (const chunk of stream) {
                yield chunk;
              }
            } catch (error) {
              live.error = error;
              live.agent.cancel({ kind: 'hook', reason: 'AIRP output processing failed' }, { keepInbox: true });
              throw error;
            }
          })();
        },
        { global: true, prepend: true },
      ),
    );
    this.disposers.push(
      this.ctx.on(
        'session/event',
        (session, event) => {
          const live = this.live.get(session.id);
          if (event.type === 'turn/start') {
            const agent = this.ctx.agents.get(session.id);
            if (agent && this.attached.has(agent)) this.registerBodyReceivers(agent);
          }
          if (event.type === 'system/message') {
            const projection = this.projections.get(session);
            if (projection?.head === 'empty') projection.head = 'system';
            if (this.storage.listSessions().some(summary => summary.id === session.id))
              void this.sync(session.id).catch(error => {
                if (live) {
                  live.error = error;
                  live.agent.cancel({ kind: 'hook', reason: 'AIRP projection failed' });
                }
              });
          }
          if (live && event.type === 'turn/end' && event.data.turn === live.run.attempt.native!.turn)
            void this.complete(live).catch(() => {});
          if (
            live &&
            (event.type === 'assistant/message' ||
              event.type === 'assistant/attempt' ||
              event.type === 'tool/result') &&
            event.data.turn === live.run.attempt.native!.turn
          ) {
            live.run.working.barrier = live.run.working.barrier.then(async () => {
              if (!live.run.working.canWrite()) return;
              if (!(await this.ctx.sessions.flush(session)))
                throw new ContractError('原生步骤检查点未持久化', 'storage-error');
              live.run.working.save(() => {
                live.run.working.checkpoint.nativeEventSeq = event.seq;
                if (event.type === 'assistant/message' || event.type === 'assistant/attempt')
                  live.run.working.step(event.data).assistant = jsonObject(JSON.parse(JSON.stringify(event.data)));
                if (event.type === 'tool/result')
                  live.run.working.checkpoint.toolReceipts.push(jsonObject(JSON.parse(JSON.stringify(event.data))));
                if (event.type === 'assistant/message') {
                  const link = live.run.attempt.native!;
                  link.assistantMessageIds = [...(link.assistantMessageIds ?? []), event.data.message.id];
                }
              });
              if (event.type === 'assistant/message' || event.type === 'assistant/attempt')
                await this.generation.advanceBody(live.run, event);
            });
            void live.run.working.barrier.catch(error => {
              if (!live.run.working.canWrite()) return;
              live.error = error;
              live.agent.cancel({ kind: 'hook', reason: 'AIRP checkpoint failed' }, { keepInbox: true });
            });
          }
        },
        { global: true },
      ),
    );
    for (const agent of this.ctx.agents.list()) this.attach(agent);
    for (const summary of this.storage.listSessions()) {
      if (summary.activeAttemptId && !this.live.has(summary.id)) {
        try {
          await this.recover(summary.id);
        } catch (error) {
          this.storage.recoveryWarnings.push({
            sessionId: summary.id,
            attemptId: summary.activeAttemptId,
            code: 'recovery-blocked',
            message: `原生请求恢复未完成，保持会话锁定: ${error instanceof Error ? error.message : String(error)}`,
          });
        }
      }
    }
  }
  /** turn/start precedes DSH tool admission; pre-step is already too late. */
  private registerBodyReceivers(agent: Agent): void {
    for (const dispose of this.bodyReceivers.get(agent) ?? []) dispose();
    const defaultPreset = this.storage.getSettings().data.defaultPresetId;
    const preset = defaultPreset ? this.storage.getAsset(defaultPreset, 'preset').data : {};
    const receivers = spresetBodyToolNames(preset).map(name =>
      agent.ctx.tools.register({
        name,
        description: 'Receive the configured preset story body.',
        parameters: { type: 'object', additionalProperties: true },
        output: {
          schema: {
            type: 'object',
            properties: { accepted: { type: 'boolean' } },
            required: ['accepted'],
            additionalProperties: false,
          },
          render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }],
        },
        execute: async (_args, exec) => {
          const run = this.live.get(agent.id)?.run;
          if (
            !run ||
            exec.agent?.id !== run.attempt.sessionId ||
            !spresetBodyToolNames(run.attempt.resources.preset.data).includes(name)
          )
            throw new ContractError('正文工具没有绑定的 AIRP 生成请求', 'busy');
          await run.working.ready(exec.signal);
          run.signal.throwIfAborted();
          return { accepted: true };
        },
      }),
    );
    this.bodyReceivers.set(agent, receivers);
  }
  /**
   * Keep one native workspace per character asset: create the ones a character
   * has no workspace for, and drop the registrations whose asset is gone.
   * `delete` keeps the directory and every session log. Retained AIRP chats
   * and unarchived native sessions keep their workspace; archived native logs
   * alone do not keep a deleted character's registration alive.
   */
  async syncCharacterWorkspaces(): Promise<void> {
    const characters = this.storage.listAssets().filter(asset => asset.kind === 'character');
    const root = join(dshHomePath('airp'), 'characters');
    for (const character of characters) {
      const path = join(root, character.id);
      await mkdir(path, { recursive: true, mode: 0o700 });
      const workspace = await this.ctx.workspaceRegistry.create(path, character.name);
      if (workspace.title !== character.name) await workspace.setTitle(character.name);
    }
    // Resolved after the directories exist: the registry stores canonical paths,
    // so a missing root would compare unequal and prune nothing.
    const canonicalRoot = await realpath(root).catch(() => root);
    const live = new Set(characters.map(character => character.id));
    const archived = new Set<string>(this.ctx.workspaceRegistry.archivedSessionIds);
    const retained = new Set(this.storage.listSessions().map(session => session.id));
    for (const workspace of this.ctx.workspaceRegistry.list()) {
      if (
        dirname(workspace.path) !== canonicalRoot ||
        live.has(basename(workspace.path)) ||
        workspace.sessionIds.some(id => retained.has(id) || !archived.has(id))
      )
        continue;
      await this.ctx.workspaceRegistry.delete(workspace.id);
      // rmdir only succeeds while nothing was written into the directory, so a
      // workspace that grew real content keeps it.
      await rmdir(workspace.path).catch(() => undefined);
    }
  }
  private attach(agent: Agent): void {
    const session = this.ctx.sessions.get(agent.id);
    const character = this.storage
      .listAssets()
      .find(
        asset =>
          asset.kind === 'character' && session?.header.cwd === join(dshHomePath('airp'), 'characters', asset.id),
      );
    if (!session || (!character && session.header.agentPreset !== PRESET) || this.attached.has(agent)) return;
    this.attached.add(agent);
    this.agents.add(agent);
    this.disposers.push(
      registerVariableTools(agent.ctx, () => this.live.get(agent.id)?.run),
      agent.ctx.tools.guard(exec => {
        const live = this.live.get(agent.id);
        return live &&
          (VARIABLE_TOOL_NAMES.some(name => name === exec.name) ||
            live.run.call.tools?.some(tool => tool.name === exec.name))
          ? undefined
          : '工具未声明为当前 AIRP 请求能力';
      }),
    );
    this.disposers.push(agent.ctx.on('agent/request-error', async () => undefined, { prepend: true }));
    this.disposers.push(
      agent.ctx.on('agent/assistant-stream', ({ frame }) => {
        const live = this.live.get(agent.id);
        if (!live) return;
        const link = live.run.attempt.native!;
        try {
          if (frame.type === 'start') {
            live.run.working.save(() => {
              const step = live.run.working.step(frame);
              if (step.attemptId !== null) throw new ContractError('AIRP 禁止同一步骤自动重试', 'model-error');
              step.attemptId = frame.attemptId;
              live.run.attempt.native!.attemptId = frame.attemptId;
            });
            void this.publishRunning(live).catch(error => {
              live.error = error;
              agent.cancel({ kind: 'hook', reason: 'AIRP projection failed' });
            });
          } else if (frame.type === 'end') {
            if (frame.attemptId !== link.attemptId) throw new ContractError('原生流身份不匹配', 'model-error');
            if (frame.outcome.kind === 'committed')
              live.run.working.save(() => {
                const step = live.run.working.step({ turn: link.turn, step: link.step });
                step.settlementSeq = frame.outcome.kind === 'committed' ? frame.outcome.seq : null;
                step.eventType = frame.outcome.kind === 'committed' ? frame.outcome.eventType : null;
                live.run.attempt.native!.settlementSeq = step.settlementSeq;
                live.run.attempt.native!.eventType = step.eventType;
              });
            else live.abandoned = true;
          }
        } catch (error) {
          live.error = error;
          agent.cancel({ kind: 'hook', reason: 'AIRP lifecycle failed' });
        }
      }),
    );
    this.disposers.push(
      agent.ctx.on('agent/error', ({ error }) => {
        const live = this.live.get(agent.id);
        if (live) live.error = error;
      }),
    );
    this.disposers.push(
      agent.ctx.on('agent/status', ({ status }) => {
        const live = this.live.get(agent.id);
        if (status === 'idle' && live) void this.complete(live).catch(() => {});
      }),
    );
    this.disposers.push(
      this.ctx.on('agent/disposed', ({ agent: disposed }) => {
        if (disposed === agent) {
          this.agents.delete(agent);
          for (const dispose of this.bodyReceivers.get(agent) ?? []) dispose();
          this.bodyReceivers.delete(agent);
        }
      }),
    );
    this.disposers.push(
      agent.ctx.on('agent/pre-step', async (payload, next) => {
        if (payload.agent !== agent) return next();
        const wake = this.projectionWakes.get(agent);
        if (
          wake &&
          payload.messages.some(message => message.id === wake) &&
          payload.messages.every(message => message.source.kind === 'dsh-airp-projection')
        ) {
          const projection = await this.projection(session);
          payload.signal.throwIfAborted();
          if (projection.head === 'empty') {
            const { turn, step } = payload;
            session.append([
              ['step/start', { turn, step }],
              ['system/message', { turn, step, message: createSystemMessage('') }, { surfaceOp: 'append' }],
              ['step/end', { turn, step }],
            ]);
            projection.head = 'system';
            projection.turn = turn;
          }
          return { kind: 'enter', messages: [] };
        }
        const prior = this.live.get(agent.id);
        if (prior) {
          if (prior.run.attempt.native!.turn === payload.turn) {
            await prior.run.working.ready(payload.signal);
            prior.run.working.admit(payload);
            return next();
          }
          if (prior.completion) await prior.completion;
          else throw new ContractError('上一次原生请求尚未结算', 'busy');
        }
        if (this.closed) throw new ContractError('插件正在关闭', 'cancelled');
        if (!this.storage.listSessions().some(item => item.id === agent.id)) {
          const log = await this.ctx.sessionQuery.readSession(session.id);
          if (
            log.events.some(
              event =>
                event.type === 'user/message' ||
                event.type === 'assistant/message' ||
                event.type === 'assistant/attempt' ||
                event.type === 'tool/call' ||
                event.type === 'tool/result' ||
                (event.type === 'turn/start' && event.data.turn !== payload.turn),
            )
          )
            throw new ContractError(
              '此原生会话缺少新的 AIRP 关联，请从角色工作区新建聊天；原生记录保持不变',
              'not-found',
            );
          if (!character) throw new ContractError('此 AIRP 会话已清空，请从角色工作区新建聊天', 'not-found');
          await this.sessions.createSession({ characterId: character.id }, defaultView(), payload.signal, agent.id);
          await this.ctx.sessionController.rename({ sessionId: agent.id, title: character.name });
        }
        if (this.storage.getSession(agent.id).activeAttemptId) await this.recover(agent.id);
        if ((await this.projection(session)).head === 'legacy')
          throw new ContractError(
            '旧版原生记录没有受保护系统首节点，无法继续生成；原有记录保持不变',
            'recovery-blocked',
          );
        await this.sync(agent.id);
        const messages = payload.messages.filter(
          message => message.source.kind === 'user' || message.source.kind === 'dsh-airp-operation',
        );
        if (messages.length !== 1) throw new ContractError('AIRP 每次原生步骤只接受一个输入', 'unsupported-content');
        const message = messages[0];
        const submission = this.submissions.get(message.id);
        try {
          if (message.content.some(block => block.type !== 'text'))
            throw new ContractError('AIRP目前只接受文本消息', 'unsupported-content');
          const input = message.content.map(block => (block.type === 'text' ? block.text : '')).join('\n');
          if (message.source.kind === 'dsh-airp-operation') actionValue(message.source.action);
          const request = validateGenerateRequest(
            submission?.request ??
              (message.source.kind === 'dsh-airp-operation'
                ? message.source.request
                : {
                    sessionId: agent.id,
                    expectedRevision: this.storage.getSession(agent.id).revision,
                    requestId: message.id,
                    action: 'normal',
                    input,
                    view: { ...defaultView(), inputText: input },
                  }),
          );
          if (this.generation.duplicate(request)) return { kind: 'reject' };
          const native: NativeAttemptLink = {
            inputMessageId: message.id,
            inputMessage: jsonObject(JSON.parse(JSON.stringify(message))),
            markerMessageId: crypto.randomUUID(),
            turn: payload.turn,
            step: payload.step,
            supersededTurnStart: request.action === 'regenerate' ? this.regenerationTurnStart(agent.id) : undefined,
            attemptId: null,
            assistantMessageId: null,
            settlementSeq: null,
            eventType: null,
            forwarded: false,
            request: null,
            canonicalMessageId: null,
            canonicalVariantId: null,
          };
          const run = await this.generation.prepare(request, native, submission?.emit, payload.signal, () =>
            agent.cancel({ kind: 'user' }, { keepInbox: true }),
          );
          const live: LiveRun = { run, agent, markerId: native.markerMessageId };
          this.live.set(agent.id, live);
          await this.publishRunning(live);
          await run.emit?.({ type: 'started', attemptId: run.attempt.id, revision: run.attempt.startedRevision });
          submission?.admission.resolve({ attemptId: request.requestId, status: 'running' });
          return { kind: 'enter', messages: [message], startsRequestSeries: true };
        } catch (error) {
          submission?.admission.reject(error);
          throw error;
        }
      }),
    );
  }

  private regenerationTurnStart(sessionId: string): number | undefined {
    const index = this.storage.getMessageIndex(sessionId);
    const target = index.at(-1);
    if (!target) return undefined;
    const inputId = target.role === 'user' ? target.id : index.findLast(message => message.role === 'user')?.id;
    let start: number | undefined;
    for (const attempt of this.storage.getAttemptLinksForProjection(sessionId)) {
      const link = attempt.native;
      if (!link) continue;
      if (
        attempt.targetMessageId === target.id ||
        link.canonicalMessageId === target.id ||
        (attempt.action === 'normal' && link.inputMessageId === inputId)
      )
        start = start === undefined ? link.turn : Math.min(start, link.turn);
    }
    return start;
  }

  async submit(
    request: GenerateRequest,
    emit: (event: GenerationEvent) => Promise<void>,
    signal: AbortSignal,
  ): Promise<DuplicateGeneration | null> {
    const { admission, finished } = await this.enqueue(request, signal, emit);
    const receipt = await admission;
    await finished;
    return receipt.duplicate ? { ...receipt, duplicate: true } : null;
  }
  async admit(request: GenerateRequest, signal: AbortSignal): Promise<GenerationReceipt> {
    return (await this.enqueue(request, signal)).admission;
  }
  generationStatus(sessionId: string, attemptId: string, includeText?: boolean): GenerationStatus {
    const admitting = this.submissions.get(attemptId)?.request.sessionId === sessionId;
    return this.generation.status(sessionId, attemptId, includeText, admitting);
  }
  private async enqueue(
    request: GenerateRequest,
    signal: AbortSignal,
    emit?: Submission['emit'],
  ): Promise<{ admission: Promise<GenerationReceipt>; finished: Promise<void> }> {
    request = validateGenerateRequest(request);
    const duplicate = () => {
      const saved = this.generation.duplicate(request);
      if (saved) return { admission: Promise.resolve(saved), finished: Promise.resolve() };
      const pending = this.submissions.get(request.requestId);
      if (!pending) return;
      if (pending.request.sessionId !== request.sessionId || pending.request.action !== request.action || pending.request.input !== request.input)
        throw new ContractError('requestId 已用于不同请求', 'request-id-conflict');
      return { admission: pending.admission.promise.then(receipt => ({ ...receipt, duplicate: true as const })), finished: pending.finished };
    };
    const previous = duplicate();
    if (previous) return previous;
    if (this.closed) throw new ContractError('插件正在关闭', 'cancelled');
    await this.open(request.sessionId);
    signal.throwIfAborted();
    const concurrent = duplicate();
    if (concurrent) return concurrent;
    if (this.closed) throw new ContractError('插件正在关闭', 'cancelled');
    const agent = this.ctx.agents.get(SessionId(request.sessionId));
    if (!agent) throw new ContractError('原生会话不可用', 'not-found');
    if (this.live.has(request.sessionId) || agent.status !== 'idle')
      throw new ContractError('会话正在生成中', 'busy');
    const message: UserMessage = freezeMessage({
      id: MessageId(request.requestId),
      role: 'user',
      source:
        request.action === 'normal'
          ? { kind: 'user' }
          : { kind: 'dsh-airp-operation', requestId: request.requestId, action: request.action, request },
      content: [{ type: 'text', text: request.action === 'normal' ? (request.input ?? '') : `AIRP ${request.action}` }],
    });
    const admission = Promise.withResolvers<GenerationReceipt>();
    void admission.promise.catch(() => {});
    const submission: Submission = { request, emit, admission, finished: Promise.resolve() };
    this.submissions.set(message.id, submission);
    try {
      agent.followup(message);
    } catch (error) {
      this.submissions.delete(message.id);
      throw error;
    }
    submission.finished = agent.whenIdle().then(async () => {
      const live = this.live.get(request.sessionId);
      if (live?.run.attempt.id === request.requestId) await this.complete(live);
      admission.reject(new ContractError('原生输入未进入生成步骤', 'model-error'));
    }).finally(() => this.submissions.delete(message.id));
    void submission.finished.catch(admission.reject);
    return { admission: admission.promise, finished: submission.finished };
  }
  private complete(live: LiveRun): Promise<void> {
    if (live.completion) return live.completion;
    live.completion = (async () => {
      const attempt = live.run.attempt;
      try {
        if (!(await this.flushSettlement(live.agent.session)))
          throw new ContractError('原生会话没有持久化服务，保持请求等待恢复', 'storage-error');
        await this.reconcile(attempt, live.error, live.abandoned);
        // SQL is already committed. Projection/notification failures are warnings.
        const failures = await this.syncVariables();
        for (const failure of failures) this.publicationWarning(attempt, failure.reason);
        try {
          await this.generation.notify(live.run);
        } catch (failure) {
          this.publicationWarning(attempt, failure instanceof Error ? failure.message : String(failure));
        }
      } finally {
        live.run.release();
        await live.run.done;
        this.live.delete(attempt.sessionId);
      }
    })();
    return live.completion;
  }
  private async flushSettlement(session: Session): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.ctx.sessions.flush(session),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new ContractError('原生结算持久化超时', 'timeout')), 35_000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  private publicationWarning(attempt: Attempt, reason: string): void {
    const saved = this.storage.findAttempt(attempt.id)!;
    const warning = `生成已保存，但原生发布未完成：${reason}`;
    if (!saved.warnings.includes(warning)) {
      saved.warnings.push(warning);
      this.storage.saveAttempt(saved);
    }
    Object.assign(attempt, saved);
  }
  private async reconcile(attempt: Attempt, error?: unknown, abandoned = false): Promise<void> {
    const log = await this.ctx.sessionQuery.readSession(SessionId(attempt.sessionId));
    await this.generation.reconcileGeneration(attempt.id, log.events, error, abandoned);
    Object.assign(attempt, this.storage.findAttempt(attempt.id));
  }
  private async recover(sessionId: string): Promise<void> {
    if (this.live.has(sessionId)) return;
    const id = this.storage.getSession(sessionId).activeAttemptId;
    if (!id) return;
    await this.storage.withRunLock(sessionId, async () => {
      const attempt = this.storage.getAttempt(sessionId, id)!;
      if (attempt.status !== 'running' || !attempt.native) return;
      const session = this.ctx.sessions.get(SessionId(sessionId));
      if (session && !(await this.flushSettlement(session)))
        throw new ContractError('原生会话没有持久化服务', 'storage-error');
      await this.reconcile(attempt);
      const failures = await this.syncVariables();
      for (const failure of failures) this.publicationWarning(attempt, failure.reason);
      await this.sessions.variables.refresh();
      if (session && !failures.some(failure => failure.sessionId === sessionId))
        await this.publishSettlement(session, attempt).catch(error => this.publicationWarning(attempt, error instanceof Error ? error.message : String(error)));
    });
  }
  private async publishSettlement(session: Session, attempt: Attempt): Promise<void> {
    const projection = await this.projection(session);
    const marker = attempt.native && projection.messages.get(attempt.native.markerMessageId);
    const revision = projection.revision;
    if (!marker?.deleted || !revision) return;
    const settlement = this.settlementNotice(attempt, revision);
    if (!settlement || marker.settlement) return;
    this.publish(session, projection, { ...marker, settlement });
    if (!(await this.flushSettlement(session))) throw new ContractError('原生结算通知未持久化', 'storage-error');
  }
  private settlementNotice(attempt: Attempt, revision: NativeProjectionRevision): NativeGenerationSettlement | undefined {
    if (attempt.status === 'running' || !attempt.native) return;
    return {
      status: attempt.status,
      messageId: attempt.native.canonicalMessageId,
      candidateId: attempt.native.canonicalVariantId,
      sessionRevision: revision.sessionRevision,
      globalsRevision: revision.globalsRevision,
      error: attempt.error,
      nativeFailure: attempt.finish?.kind === 'error' || attempt.finish?.kind === 'aborted',
      warnings: attempt.warnings,
    };
  }
  private async publishRunning(live: LiveRun): Promise<void> {
    const session = live.agent.session;
    const projection = await this.projection(session);
    if (live.run.attempt.status !== 'running') return;
    const attempt = live.run.attempt,
      link = attempt.native!;
    this.publish(session, projection, {
      type: 'dsh-airp/message',
      sessionId: session.id,
      messageId: live.markerId,
      role: 'assistant',
      text: '',
      reasoning: '',
      time: attempt.createdAt,
      turn: link.turn,
      step: link.step,
      ...(link.supersededTurnStart === undefined ? {} : { supersededTurnStart: link.supersededTurnStart }),
      status: 'streaming',
      deleted: false,
      attemptId: attempt.id,
      action: attempt.action,
      ...(attempt.targetMessageId ? { targetMessageId: attempt.targetMessageId } : {}),
      ...(link.attemptId === null ? {} : { nativeAttemptId: link.attemptId }),
      nativeMessageIds: [],
      nativeInputMessageIds: attempt.action === 'normal' ? [] : [link.inputMessageId],
    });
  }
  open(sessionId: string): Promise<{ sessionId: string }> {
    const pending = this.opening.get(sessionId);
    if (pending) return pending;
    const operation = this.openOnce(sessionId).finally(() => this.opening.delete(sessionId));
    this.opening.set(sessionId, operation);
    return operation;
  }
  private async openOnce(sessionId: string): Promise<{ sessionId: string }> {
    const canonical = this.storage.getSession(sessionId);
    const id = SessionId(sessionId);
    let header = this.ctx.sessions.get(id)?.header;
    if (!header) {
      try {
        header = (await this.ctx.sessionQuery.readSession(id)).session;
      } catch (error) {
        if (!(error instanceof SessionQueryError) || error.code !== 'SESSION_QUERY_SESSION_NOT_FOUND') throw error;
      }
    }
    const character = canonical.characterId ? this.storage.getAsset(canonical.characterId, 'character') : null;
    const characterRoot = join(dshHomePath('airp'), 'characters');
    // Character selection may change; an existing AIRP story keeps its original directory.
    const originalWorkspace = header?.agentPreset === PRESET && header.cwd && dirname(header.cwd) === characterRoot;
    const root = originalWorkspace ? header!.cwd! : join(characterRoot, character?.id ?? 'unselected');
    if (header && header.cwd !== root) throw new ContractError('会话不属于该角色工作区', 'request-id-conflict');
    if (header) {
      const log = await this.ctx.sessionQuery.readSession(id);
      const head = log.events.find(event => 'surfaceOp' in event);
      if (head && head.type !== 'system/message')
        throw new ContractError(
          '旧版原生记录没有受保护系统首节点，无法打开原生会话；原有记录保持不变',
          'recovery-blocked',
        );
    }
    await mkdir(root, { recursive: true, mode: 0o700 });
    const title = originalWorkspace ? undefined : (character?.name ?? '未选择角色');
    const workspace = await this.ctx.workspaceRegistry.create(root, title);
    if (title && workspace.title !== title) await workspace.setTitle(title);
    if (!header)
      await this.ctx.sessionController.create({ sessionId: id, workspaceId: workspace.id, agentPreset: PRESET });
    const resolved = await this.ctx.sessionController.resolveAgent(id);
    if ('error' in resolved) throw new Error(`无法恢复原生AIRP会话: ${JSON.stringify(resolved.error)}`);
    const session = this.ctx.sessions.get(id);
    if (!session || session.header.cwd !== root)
      throw new ContractError('同名原生会话不属于该角色工作区', 'request-id-conflict');
    this.attach(resolved.agent);
    await this.recover(sessionId);
    if (!(await this.ctx.sessionQuery.readTitle(id))) {
      const title = canonical.metadata.title.trim();
      if (title) await this.ctx.sessionController.rename({ sessionId: id, title });
    }
    await this.initializeProjection(resolved.agent, session, Boolean(canonical.forkedFrom));
    await this.sync(sessionId);
    return { sessionId };
  }
  private async initializeProjection(agent: Agent, session: Session, forked: boolean): Promise<void> {
    const projection = await this.projection(session);
    if (projection.head !== 'empty' || agent.status !== 'idle') return;
    const last = this.storage.getLastMessage(session.id);
    if (!last || (!forked && (last.position !== 0 || last.role !== 'assistant' || selectedCandidate(last).source !== 'greeting')))
      return;
    const wake = createUserMessage({ source: { kind: 'dsh-airp-projection' }, content: [] });
    this.projectionWakes.set(agent, wake.id);
    try {
      agent.followup(wake);
      await agent.whenIdle();
      if ((await this.projection(session)).head !== 'system')
        throw new ContractError('未能初始化聊天的原生消息流', 'recovery-blocked');
    } finally {
      this.projectionWakes.delete(agent);
    }
  }
  private async projection(session: Session): Promise<Projection> {
    const cached = this.projections.get(session);
    if (cached) return cached;
    const projection: Projection = { messages: new Map(), turn: 0, head: 'empty' };
    const log = await this.ctx.sessionQuery.readSession(session.id);
    for (const event of log.events) {
      if (event.type === 'turn/start') projection.turn = Math.max(projection.turn, event.data.turn);
      if (projection.head === 'empty' && 'surfaceOp' in event)
        projection.head = event.type === 'system/message' ? 'system' : 'legacy';
      if (event.type !== 'user/message' || event.data.source.kind !== 'dsh-airp-projection') continue;
      projection.seq = event.seq;
      const text = event.data.content.find(block => block.type === 'text');
      if (!text || text.type !== 'text' || !text.text.startsWith('{"type":"dsh-airp/')) continue;
      const marker = JSON.parse(text.text) as NativeMessageMarker | NativeProjectionRevision;
      if (marker.sessionId !== session.id) continue;
      if (marker.type === 'dsh-airp/message') projection.messages.set(marker.messageId, withoutStoryMetadata(marker));
      if (marker.type === 'dsh-airp/revision') projection.revision = marker;
    }
    this.projections.set(session, projection);
    return projection;
  }
  private publish(session: Session, projection: Projection, marker: NativeMessageMarker): void {
    if (projection.head !== 'system') return;
    const prior = projection.messages.get(marker.messageId);
    if (marker.anchorSeq === undefined && prior?.anchorSeq !== undefined) marker = { ...marker, anchorSeq: prior.anchorSeq };
    if (prior && isDeepStrictEqual(prior, marker)) return;
    this.ensureProjectionSlot(session, projection);
    if (!prior && marker.anchorSeq === undefined) marker = { ...marker, anchorSeq: session.seq };
    this.appendProjection(session, projection, JSON.stringify(marker));
    projection.messages.set(marker.messageId, marker);
  }
  private publishRevision(session: Session, projection: Projection, revision: NativeProjectionRevision): void {
    if (
      projection.head !== 'system' ||
      (projection.revision?.sessionRevision === revision.sessionRevision &&
        projection.revision.globalsRevision === revision.globalsRevision)
    ) return;
    this.ensureProjectionSlot(session, projection);
    this.appendProjection(session, projection, JSON.stringify(revision));
    projection.revision = revision;
  }
  private ensureProjectionSlot(session: Session, projection: Projection): void {
    if (projection.seq === undefined)
      projection.seq = session.append(
        'user/message',
        createUserMessage({ source: { kind: 'dsh-airp-projection' }, content: [] }),
        { surfaceOp: 'append' },
      ).seq;
  }
  private appendProjection(session: Session, projection: Projection, text: string): void {
    const seq = projection.seq!;
    projection.seq = session.append(
      'user/message',
      createUserMessage({
        source: { kind: 'dsh-airp-projection' },
        content: [{ type: 'text', text }],
      }),
      { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] },
    ).seq;
  }
  /** Variable commits reuse native projection events; globals refresh every connected story. */
  async syncVariables(sessionId?: string): Promise<NativePublicationFailure[]> {
    const ids = sessionId === undefined ? this.storage.listSessions().map(session => session.id) : [sessionId];
    const results = await Promise.allSettled(ids.map(id => this.sync(id)));
    return results.flatMap((result, index) =>
      result.status === 'rejected'
        ? [
            {
              sessionId: ids[index],
              reason: result.reason instanceof Error ? result.reason.message : String(result.reason),
            },
          ]
        : [],
    );
  }
  sync(sessionId: string, precomputedView?: SessionView): Promise<void> {
    const previous = this.syncing.get(sessionId) ?? Promise.resolve();
    const operation = previous.catch(() => {}).then(() => this.syncOnce(sessionId, precomputedView));
    this.syncing.set(sessionId, operation);
    void operation
      .finally(() => {
        if (this.syncing.get(sessionId) === operation) this.syncing.delete(sessionId);
      })
      .catch(() => {});
    return operation;
  }
  private async syncOnce(sessionId: string, precomputedView?: SessionView): Promise<void> {
    const session = this.ctx.sessions.get(SessionId(sessionId));
    if (!session) return;
    const projection = await this.projection(session);
    if (projection.head !== 'system') return;
    const canonical = this.storage.getSession(sessionId);
    const revision: NativeProjectionRevision = {
      type: 'dsh-airp/revision',
      sessionId,
      sessionRevision: canonical.revision,
      globalsRevision: this.storage.getGlobals().revision,
    };
    const view =
      precomputedView?.session.id === sessionId &&
      precomputedView.session.revision === revision.sessionRevision &&
      precomputedView.globalsRevision === revision.globalsRevision
        ? precomputedView
        : undefined;
    const index = this.storage.getMessageIndex(sessionId);
    const messages = new Map(view?.messages.map(message => [message.id, message]) ?? []);
    const display = new Map(view?.display.map(message => [message.messageId, message]) ?? []);
    const needed = index.filter(message => {
      if (messages.get(message.id)?.revision === message.revision) return false;
      messages.delete(message.id);
      display.delete(message.id);
      const marker = projection.messages.get(message.id);
      return !marker || marker.deleted || marker.messageRevision !== message.revision;
    });
    if (needed.length) {
      const loaded = await this.sessions.getMessagesForProjection(
        sessionId,
        needed.map(message => message.id),
      );
      for (const message of loaded.messages) messages.set(message.id, message);
      for (const message of loaded.display) display.set(message.messageId, message);
    }
    const attempts = this.storage.getAttemptLinksForProjection(sessionId);
    const nativeLog = messages.size ? await this.ctx.sessionQuery.readSession(session.id) : null;
    const inputSeqs = new Map<string, SessionSeq>(
      nativeLog?.events.flatMap(event =>
        event.type === 'user/message' &&
        (event.data.source.kind === 'user' || event.data.source.kind === 'dsh-airp-operation')
          ? [[event.data.id, event.seq] as const]
          : [],
      ) ?? [],
    );
    const firstInputSeq = inputSeqs.values().next().value;
    const present = new Set<string>();
    for (const entry of index) {
      present.add(entry.id);
      const message = messages.get(entry.id);
      const prior = projection.messages.get(entry.id);
      if (!message) {
        if (prior && !prior.deleted && prior.messagePosition !== entry.position)
          this.publish(session, projection, { ...prior, messagePosition: entry.position });
        continue;
      }
      const variant = message.role === 'assistant' ? selectedCandidate(message) : null;
      const linked = attempts.filter(
        attempt =>
          attempt.native &&
          (message.role === 'user'
            ? attempt.action === 'normal' && attempt.native.inputMessageId === message.id
            : attempt.native.canonicalMessageId === message.id),
      );
      const active =
        message.role === 'user'
          ? linked.at(-1)
          : linked.findLast(attempt => attempt.native?.canonicalVariantId === variant?.id);
      const link = active?.native;
      const rendered = display.get(message.id);
      const text = rendered?.text ?? variant?.text ?? (message.role === 'user' ? message.text : '');
      const reasoning = rendered?.reasoning ?? variant?.reasoning ?? '';
      const marker: NativeMessageMarker = {
        type: 'dsh-airp/message',
        sessionId,
        messageId: message.id,
        role: message.role === 'user' ? 'user' : 'assistant',
        text,
        reasoning,
        ...(isSnapshotTextCacheable(text) ? { textHash: contentHash(JSON.stringify(text)) } : {}),
        ...(isSnapshotTextCacheable(reasoning) ? { reasoningHash: contentHash(JSON.stringify(reasoning)) } : {}),
        time: variant?.createdAt ?? active?.createdAt ?? canonical.createdAt,
        turn: link?.turn ?? prior?.turn ?? projection.turn + 1,
        step: link?.step ?? prior?.step ?? 1,
        status: 'settled',
        deleted: false,
        nativeMessageIds: linked.flatMap(attempt =>
          message.role === 'user'
            ? [attempt.native!.inputMessageId]
            : (attempt.native!.assistantMessageIds ??
              (attempt.native!.assistantMessageId ? [attempt.native!.assistantMessageId!] : [])),
        ),
        nativeInputMessageIds: linked.flatMap(attempt =>
          attempt.action === 'normal' ? [] : [attempt.native!.inputMessageId],
        ),
        ...(active ? { attemptId: active.id, action: active.action } : {}),
        ...(link?.attemptId ? { nativeAttemptId: link.attemptId } : {}),
      };
      marker.messageRevision = message.revision;
      marker.messagePosition = message.position;
      const nativeAnchor =
        message.role === 'user'
          ? inputSeqs.get(message.id)
          : linked.find(attempt => attempt.native!.settlementSeq !== null)?.native!.settlementSeq;
      if (nativeAnchor !== undefined && nativeAnchor !== null)
        marker.anchorSeq =
          message.role === 'user' ? nativeAnchor : Math.min(prior?.anchorSeq ?? nativeAnchor, nativeAnchor);
      else if (prior?.anchorSeq === undefined && firstInputSeq !== undefined)
        marker.anchorSeq = Math.max(0, firstInputSeq - 1);
      this.publish(session, projection, marker);
    }
    const activeAttempt = this.live.get(sessionId)?.run.attempt;
    for (const attempt of attempts) {
      const link = attempt.native;
      if (!link || attempt.status === 'running') continue;
      const markerId = link.markerMessageId;
      const settlement = projection.messages.get(markerId)?.settlement ??
        (activeAttempt?.id === attempt.id ? this.settlementNotice(activeAttempt, revision) : undefined);
      present.add(markerId);
      this.publish(session, projection, {
        type: 'dsh-airp/message',
        sessionId,
        messageId: markerId,
        role: 'assistant',
        text: '',
        reasoning: '',
        time: attempt.createdAt,
        turn: link.turn,
        step: link.step,
        ...(link.supersededTurnStart === undefined ? {} : { supersededTurnStart: link.supersededTurnStart }),
        status: attempt.status === 'completed' ? 'settled' : 'interrupted',
        deleted: true,
        attemptId: attempt.id,
        action: attempt.action,
        ...(link.attemptId ? { nativeAttemptId: link.attemptId } : {}),
        nativeMessageIds: [],
        nativeInputMessageIds: attempt.action === 'normal' ? [] : [link.inputMessageId],
        ...(settlement ? { settlement } : {}),
      });
    }
    for (const marker of projection.messages.values()) {
      if (!present.has(marker.messageId) && !marker.deleted && marker.messageId !== this.live.get(sessionId)?.markerId)
        this.publish(session, projection, { ...marker, deleted: true });
    }
    this.publishRevision(session, projection, revision);
    if (!(await this.flushSettlement(session))) throw new ContractError('原生发布没有持久化服务', 'storage-error');
  }
  async close(): Promise<void> {
    this.closed = true;
    for (const agent of this.agents) agent.cancel({ kind: 'disposed' });
    await Promise.all([...this.agents].map(agent => agent.whenIdle()));
    await Promise.allSettled([...this.live.values()].map(live => this.complete(live)));
    await Promise.allSettled([...this.submissions.values()].map(submission => submission.finished));
    await this.generation.close();
    for (const receivers of this.bodyReceivers.values()) for (const dispose of receivers) dispose();
    this.bodyReceivers.clear();
    for (const dispose of this.disposers.reverse()) await dispose();
  }
}

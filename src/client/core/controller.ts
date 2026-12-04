import type { BootstrapResult, GenerationStatus, NativeGenerationSettlement, NativeMessageMarker, NativeProjectionRevision, RpcOperations, SessionView, SessionResourcesPatch } from '../../shared/core/protocol.js';
import type { BrowserView, GenerationAction, Settings } from '../../shared/core/model.js';
import { knownSessionBase } from '../../shared/core/session-window.js';
import { ApiFailure, generate, rememberNativeMessage, rpc } from './api.js';
import { mergeSessionPage, mergeSessionView } from '../session/session-form-state.js';
import { ConversationNotices } from './conversation-notices.js';

export interface PageState {
  bootstrap: BootstrapResult | null;
  current: SessionView | null;
  recentContext?: { sessionId: string; characterId: string | null; title: string };
  error: string;
  loading: boolean;
  running: boolean;
  settingsBusy: boolean;
  messageBusy: boolean;
}

type MessageOperation = 'editMessage' | 'rollbackTo' | 'selectVariant';
type ProjectionCheck = (view: SessionView) => boolean;
type ProjectionPending = {
  sessionId: string;
  epoch: number;
  revision?: NativeProjectionRevision;
  projectionCheck?: ProjectionCheck;
};
type ReplyOperation = ProjectionPending & {
  attemptId: string;
  abort: AbortController;
  admission?: AbortController;
  wake?: () => void;
  nativeActive?: boolean;
  recover?: boolean;
  settlement?: NativeGenerationSettlement;
};
type SessionRead = {
  epoch: number;
  clearError: boolean;
  abort: AbortController;
  followUp?: { revision?: NativeProjectionRevision; check?: ProjectionCheck; force: boolean };
  promise: Promise<void>;
};
function generationRequestId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export class Controller {
  readonly notices = new ConversationNotices();
  private state: PageState = {
    bootstrap: null,
    current: null,
    error: '',
    loading: false,
    running: false,
    settingsBusy: false,
    messageBusy: false,
  };
  private listeners = new Set<() => void>();
  private operation: ReplyOperation | undefined;
  private mutation: ProjectionPending | undefined;
  private sessionRead: SessionRead | undefined;
  private bootstrapRead = 0;
  private selectionEpoch = 0;
  private pendingProjection: {
    id: string;
    epoch: number;
    revision?: NativeProjectionRevision;
    matches: ProjectionCheck;
    force: boolean;
    promise: Promise<void>;
  } | undefined;
  private pendingPage: Promise<void> | undefined;
  private selectedId: string | null = null;
  constructor(
    private readonly openNative: (sessionId: string, shouldOpen?: () => boolean) => Promise<string>,
    private readonly cancelNative: (sessionId: string) => Promise<void>,
    private readonly nativeRunning: (sessionId: string) => boolean,
    private readonly request: typeof rpc = rpc,
  ) {}
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  snapshot = () => this.state;
  update(patch: Partial<PageState>): void {
    if (patch.current && patch.current.session.id !== this.selectedId) return;
    const current =
      patch.current && this.state.current ? mergeSessionView(this.state.current, patch.current) : patch.current;
    this.state = {
      ...this.state,
      ...patch,
      ...(current === undefined ? {} : { current }),
      ...(current
        ? {
            recentContext: {
              sessionId: current.session.id,
              characterId: current.session.characterId,
              title: current.session.metadata.title,
            },
          }
        : {}),
    };
    for (const listener of this.listeners) listener();
    if (current) this.notices.observeWarnings(current.warnings);
  }
  async load(): Promise<void> {
    const read = ++this.bootstrapRead;
    this.update({ loading: true, error: '' });
    try {
      const bootstrap = await this.request('bootstrap', {});
      if (read !== this.bootstrapRead) return;
      this.update({ bootstrap });
      const id = this.selectedId;
      if (id && this.owns(id)) {
        if (this.operation?.sessionId !== id) await this.select(id);
      } else if (id) this.update({ current: null });
    } catch (error) {
      if (read === this.bootstrapRead) this.fail(error);
    } finally {
      if (read === this.bootstrapRead) this.update({ loading: false });
    }
  }
  reconnect(): Promise<void> {
    const operation = this.operation;
    if (operation) {
      operation.nativeActive = undefined;
      operation.recover = true;
      operation.admission?.abort();
      operation.wake?.();
    }
    const read = this.sessionRead;
    if (read?.epoch === this.selectionEpoch) {
      this.sessionRead = undefined;
      read.abort.abort();
    }
    return this.load();
  }
  owns(id: string): boolean {
    return this.state.bootstrap?.sessions.some(session => session.id === id) ?? false;
  }
  notify(text: string, reason?: unknown, reload = false): void {
    const conflict = reason instanceof ApiFailure && reason.detail.code === 'revision-conflict';
    this.notices.notify(conflict ? '这段聊天有更新，请刷新聊天后核对修改。' : text, reason, reload || conflict);
  }
  dismissNotice(id: number): void {
    this.notices.dismiss(id);
  }
  fail(error: unknown): void {
    this.update({ error: error instanceof Error ? error.message : String(error) });
    this.notify('操作未能完成，可查看原因后再试。', error, true);
  }
  async open(id: string, shouldOpen?: () => boolean): Promise<void> {
    const sessionId = await this.openNative(id, shouldOpen);
    if (shouldOpen && !shouldOpen()) return;
    if (!this.owns(sessionId)) this.update({ bootstrap: await this.request('bootstrap', {}) });
    if (!shouldOpen || shouldOpen()) await this.select(sessionId);
  }
  async create(input: RpcOperations['createSession']['request']): Promise<string> {
    const current = await this.request('createSession', input);
    return current.session.id;
  }
  async forkAtMessage(
    input: RpcOperations['forkSessionAtMessage']['request'],
  ): Promise<RpcOperations['forkSessionAtMessage']['result'] | null> {
    if (!this.editableSession(input.sessionId)) return null;
    const epoch = this.selectionEpoch;
    this.update({ messageBusy: true });
    try {
      const child = await this.request('forkSessionAtMessage', input);
      const bootstrap = this.state.bootstrap;
      if (bootstrap && !this.owns(child.id)) this.update({ bootstrap: { ...bootstrap, sessions: [child, ...bootstrap.sessions] } });
      if (epoch === this.selectionEpoch) {
        try {
          await this.open(child.id, () => epoch === this.selectionEpoch);
        } catch (error) {
          if (epoch === this.selectionEpoch) this.notify('分支已创建，但未能打开。可从角色库重新打开。', error);
        }
      }
      return child;
    } catch (error) {
      if (epoch === this.selectionEpoch) throw error;
      return null;
    } finally {
      this.update({ messageBusy: false });
    }
  }
  refreshProjection(id: string, revision: NativeProjectionRevision | null, matches: ProjectionCheck, force = false): Promise<void> {
    const pending = this.operation ?? this.mutation;
    if (pending?.sessionId === id && pending.epoch === this.selectionEpoch && this.selectedId === id) {
      pending.projectionCheck = matches;
      pending.revision = revision ?? undefined;
      return Promise.resolve();
    }
    if (this.selectedId !== id || this.state.current?.session.id !== id)
      return this.select(id, false, revision ?? undefined, matches, force);

    const queued = this.pendingProjection;
    if (queued?.id === id && queued.epoch === this.selectionEpoch) {
      queued.revision = revision ?? undefined;
      queued.matches = matches;
      queued.force ||= force;
      return queued.promise;
    }
    const entry = { id, epoch: this.selectionEpoch, revision: revision ?? undefined, matches, force, promise: Promise.resolve() };
    this.pendingProjection = entry;
    entry.promise = Promise.resolve().then(() => {
      if (this.pendingProjection !== entry) return;
      this.pendingProjection = undefined;
      if (this.selectionEpoch !== entry.epoch || this.selectedId !== id) return;
      const active = this.operation ?? this.mutation;
      if (active?.sessionId === id && active.epoch === entry.epoch) {
        active.projectionCheck = entry.matches;
        active.revision = entry.revision;
        return;
      }
      const current = this.state.current;
      if (!this.sessionRead && !entry.force && current && entry.matches(current)) return;
      return this.select(id, false, entry.revision, entry.matches, entry.force);
    });
    return entry.promise;
  }
  select(id: string, clearError = true, revision?: NativeProjectionRevision, projectionCheck?: ProjectionCheck, force = false): Promise<void> {
    if (this.operation && this.operation.sessionId !== id) this.detachGeneration();
    const epoch = this.selectedId === id ? this.selectionEpoch : ++this.selectionEpoch;
    const initial = this.state.current?.session.id !== id;
    const pending = this.sessionRead;
    if (pending?.epoch === epoch && (initial || revision || projectionCheck)) {
      pending.clearError ||= clearError;
      if (revision || projectionCheck) {
        const prior = pending.followUp;
        pending.followUp = { revision: revision ?? prior?.revision, check: projectionCheck ?? prior?.check, force: force || !!prior?.force };
      }
      return pending.promise;
    }
    this.selectedId = id;
    this.notices.select(id);
    if (initial) this.update({ current: null, error: '' });
    const read: SessionRead = {
      epoch,
      clearError,
      abort: new AbortController(),
      promise: Promise.resolve(),
    };
    this.sessionRead = read;
    read.promise = this.readSession(id, read);
    return read.promise;
  }
  private async readSession(id: string, read: SessionRead): Promise<void> {
    let followUp: SessionRead['followUp'];
    try {
      const base = this.state.current?.session.id === id ? this.state.current : undefined;
      const current = await this.request('getSession', { sessionId: id }, read.abort.signal, base);
      if (read.abort.signal.aborted) return;
      if (read.epoch === this.selectionEpoch && current.session.revision >= (this.state.current?.session.revision ?? 0))
        this.update({ current, ...(read.clearError ? { error: '' } : {}) });
      const latest = this.state.current;
      if (this.sessionRead === read && read.followUp && read.epoch === this.selectionEpoch && latest?.session.id === id) {
        const target = read.followUp.revision;
        const behindRevision = Boolean(
          target && (latest.session.revision < target.sessionRevision || latest.globalsRevision < target.globalsRevision),
        );
        const behindProjection = read.followUp.check && !read.followUp.check(latest);
        if (behindRevision || behindProjection || read.followUp.force)
          followUp = read.followUp;
      }
    } catch (error) {
      if (!read.abort.signal.aborted && read.epoch === this.selectionEpoch && this.sessionRead === read) {
        const detail = error instanceof Error ? error.message : String(error);
        if (read.followUp) followUp = read.followUp;
        else if (read.clearError || !this.notices.snapshot().details.includes(detail)) this.fail(error);
        else this.update({ error: detail });
      }
    } finally {
      if (this.sessionRead === read) this.sessionRead = undefined;
    }
    if (followUp && read.epoch === this.selectionEpoch && this.selectedId === id)
      await this.select(id, read.clearError, followUp.revision, followUp.check);
  }
  async refreshLoadedHistory(id: string): Promise<void> {
    const epoch = this.selectionEpoch;
    const base = this.state.current;
    if (base?.session.id !== id) return;
    let refreshed = await this.request('getSession', { sessionId: id }, undefined, base);
    let earliest = base.messages[0]?.position ?? Infinity;
    while (epoch === this.selectionEpoch && this.selectedId === id) {
      const latest = this.state.current;
      if (!latest || latest.session.revision > refreshed.session.revision) return;
      earliest = Math.min(earliest, latest.messages[0]?.position ?? Infinity);
      const before = refreshed.beforePosition;
      if (!refreshed.hasMore || before === null || before <= earliest) {
        this.update({ current: refreshed });
        return;
      }
      const page = await this.request('getMessagesPage', { sessionId: id, beforePosition: before }, undefined, refreshed);
      if (page.session.revision !== refreshed.session.revision) return;
      if (page.hasMore && (page.beforePosition === null || page.beforePosition >= before)) throw new Error('聊天历史游标未前进');
      refreshed = mergeSessionPage(refreshed, page, before);
    }
  }
  async loadOlder(): Promise<void> {
    const current = this.state.current;
    if (!current?.hasMore || current.beforePosition === null) return;
    await this.loadPage(current.beforePosition);
  }
  async loadThroughPosition(sessionId: string, targetPosition: number): Promise<void> {
    const epoch = this.selectionEpoch;
    while (epoch === this.selectionEpoch) {
      while (this.pendingPage) await this.pendingPage;
      const current = this.state.current;
      if (
        epoch !== this.selectionEpoch ||
        !current ||
        current.session.id !== sessionId ||
        !current.hasMore ||
        current.beforePosition === null ||
        current.beforePosition <= targetPosition
      )
        return;
      const before = current.beforePosition;
      const limit = Math.min(200, Math.max(50, before - targetPosition));
      await this.loadPage(before, limit);
      const latest = this.state.current;
      if (!latest || latest.session.id !== sessionId) return;
      if (!latest.hasMore || latest.beforePosition === null || latest.beforePosition >= before) return;
    }
  }
  private loadPage(beforePosition: number, limit?: number): Promise<void> {
    if (this.pendingPage) return this.pendingPage;
    const operation = this.readPage(beforePosition, limit);
    this.pendingPage = operation;
    return operation.finally(() => {
      if (this.pendingPage === operation) this.pendingPage = undefined;
    });
  }
  private async readPage(beforePosition: number, limit?: number): Promise<void> {
    let current = this.state.current;
    const epoch = this.selectionEpoch;
    if (!current) return;
    this.update({ loading: true });
    try {
      while (current) {
        const older = await this.request(
          'getMessagesPage',
          { sessionId: current.session.id, beforePosition, ...(limit === undefined ? {} : { limit }) },
          undefined,
          current,
        );
        const latest = this.state.current;
        if (epoch !== this.selectionEpoch || !latest || older.session.revision !== latest.session.revision) return;
        const pageBase = knownSessionBase(older), latestBase = knownSessionBase(latest);
        if (latest !== current && pageBase && latestBase && (pageBase.runtimeHash !== latestBase.runtimeHash ||
          pageBase.envelopeHash !== latestBase.envelopeHash || pageBase.globalsHash !== latestBase.globalsHash)) {
          current = latest;
          continue;
        }
        this.update({ current: mergeSessionPage(latest, older, beforePosition) });
        return;
      }
    } catch (error) {
      if (epoch === this.selectionEpoch) this.fail(error);
    } finally {
      this.update({ loading: false });
    }
  }
  release(id: string): void {
    if (this.selectedId !== id) return;
    this.selectedId = null;
    this.selectionEpoch++;
    if (this.pendingProjection?.id === id) this.pendingProjection = undefined;
    if (this.operation?.sessionId === id) this.detachGeneration();
    this.notices.select(null);
    this.update({ current: null });
  }
  private editableSession(sessionId: string): SessionView | null {
    const current = this.state.current;
    if (
      !current ||
      current.session.id !== sessionId ||
      this.selectedId !== sessionId ||
      this.operation ||
      this.state.running ||
      current.session.activeAttemptId ||
      this.nativeRunning(sessionId) ||
      this.state.settingsBusy ||
      this.state.messageBusy
    )
      return null;
    return current;
  }
  async changeSessionResources(sessionId: string, resources: SessionResourcesPatch): Promise<SessionView | null> {
    const current = this.editableSession(sessionId);
    if (!current) return null;
    const epoch = this.selectionEpoch;
    const mutation = this.mutation = { sessionId, epoch };
    const noticeId = this.notices.snapshot().notice?.id;
    this.update({ settingsBusy: true });
    try {
      const result = await this.request('updateSessionResources', {
        sessionId,
        expectedRevision: current.session.revision,
        resources,
      }, undefined, current);
      if (
        epoch !== this.selectionEpoch ||
        this.selectedId !== sessionId ||
        (this.state.current?.session.revision ?? 0) > result.session.revision
      )
        return null;
      if (noticeId !== undefined) this.dismissNotice(noticeId);
      this.update({ current: result });
      return result;
    } catch (error) {
      if (epoch === this.selectionEpoch && this.selectedId === sessionId) throw error;
      return null;
    } finally {
      this.update({ settingsBusy: false });
      await this.finishMutation(mutation);
    }
  }
  async changeGlobalPreset(presetId: string): Promise<Settings | null> {
    const bootstrap = this.state.bootstrap;
    if (!bootstrap || this.state.settingsBusy || this.state.messageBusy || this.state.running) return null;
    this.update({ settingsBusy: true });
    try {
      const result = await this.request('saveSettings', {
        expectedRevision: bootstrap.settings.revision,
        expectedContentHash: bootstrap.settings.contentHash,
        settings: { ...bootstrap.settings.data, defaultPresetId: presetId },
      });
      const latest = this.state.bootstrap;
      if (latest && result.revision >= latest.settings.revision)
        this.update({
          bootstrap: {
            ...latest,
            defaults: { ...latest.defaults, presetId: result.data.defaultPresetId },
            settings: result,
          },
        });
      const id = this.state.current?.session.id;
      if (id && id === this.selectedId) await this.select(id, false);
      return result;
    } finally {
      this.update({ settingsBusy: false });
    }
  }
  editMessage(input: RpcOperations['editMessage']['request']): Promise<SessionView | null> {
    return this.changeMessage('editMessage', input);
  }
  rollbackTo(input: RpcOperations['rollbackTo']['request']): Promise<SessionView | null> {
    return this.changeMessage('rollbackTo', input);
  }
  selectVariant(input: RpcOperations['selectVariant']['request']): Promise<SessionView | null> {
    return this.changeMessage('selectVariant', input);
  }
  private async changeMessage<K extends MessageOperation>(
    op: K,
    input: RpcOperations[K]['request'],
  ): Promise<SessionView | null> {
    const sessionId = input.sessionId;
    const current = this.editableSession(sessionId);
    if (!current) return null;
    if (input.expectedRevision !== current.session.revision)
      throw new ApiFailure({
        code: 'revision-conflict',
        message: '聊天已更新，请刷新聊天后重试；未保存的文字仍保留。',
      });
    const epoch = this.selectionEpoch;
    const mutation = this.mutation = { sessionId, epoch };
    const noticeId = this.notices.snapshot().notice?.id;
    this.update({ messageBusy: true });
    try {
      const result = await this.request(op, input, undefined, current);
      if (
        epoch !== this.selectionEpoch ||
        this.selectedId !== sessionId ||
        (this.state.current?.session.revision ?? 0) > result.session.revision
      )
        return null;
      if (noticeId !== undefined) this.dismissNotice(noticeId);
      this.update({ current: result });
      return result;
    } catch (error) {
      if (epoch === this.selectionEpoch && this.selectedId === sessionId) throw error;
      return null;
    } finally {
      this.update({ messageBusy: false });
      await this.finishMutation(mutation);
    }
  }
  private async finishMutation(mutation: ProjectionPending): Promise<void> {
    if (this.mutation !== mutation) return;
    this.mutation = undefined;
    const current = this.state.current;
    if (current && this.selectedId === mutation.sessionId && this.selectionEpoch === mutation.epoch &&
      mutation.projectionCheck && !mutation.projectionCheck(current))
      await this.select(mutation.sessionId, false, mutation.revision);
  }
  generateCandidate(view: BrowserView): Promise<void> {
    return this.generateReply('candidate', view);
  }
  regenerate(view: BrowserView): Promise<void> {
    return this.generateReply('regenerate', view);
  }
  private async generateReply(action: 'regenerate' | 'candidate', view: BrowserView): Promise<void> {
    const current = this.state.current;
    if (!current || !this.editableSession(current.session.id) || !current.messages.length) return;
    if (action === 'candidate' && current.messages.at(-1)?.role !== 'assistant') return;
    await this.runGeneration(current, action, view).catch(() => {});
  }
  async generateInput(sessionId: string, input: string, view: BrowserView): Promise<string> {
    const current = this.editableSession(sessionId);
    if (!current) throw new Error('聊天已切换或正在生成');
    return this.runGeneration(current, 'normal', view, input);
  }
  observeGeneration(sessionId: string, running: boolean, markers: readonly NativeMessageMarker[]): void {
    for (const marker of markers) if (marker.sessionId === sessionId) rememberNativeMessage(marker);
    const operation = this.operation;
    if (operation?.sessionId !== sessionId) return;
    const terminal = markers.find(marker => marker.sessionId === sessionId && marker.attemptId === operation.attemptId && marker.deleted);
    if (terminal?.settlement) {
      operation.settlement = terminal.settlement;
      operation.admission?.abort();
      operation.wake?.();
    } else if (running || terminal || operation.nativeActive !== undefined) {
      const active = running && !terminal;
      if (operation.nativeActive !== active) {
        operation.nativeActive = active;
        operation.wake?.();
      }
    }
  }
  private waitForGenerationChange(operation: ReplyOperation, timeout?: number): Promise<boolean> {
    return new Promise(resolve => {
      const finish = (expired: boolean) => {
        clearTimeout(timer);
        operation.wake = undefined;
        operation.abort.signal.removeEventListener('abort', wake);
        resolve(expired);
      };
      const wake = () => finish(false);
      const timer = timeout === undefined ? undefined : setTimeout(() => finish(true), timeout);
      operation.wake = wake;
      operation.abort.signal.addEventListener('abort', wake, { once: true });
    });
  }
  private async runGeneration(current: SessionView, action: GenerationAction, view: BrowserView, input?: string): Promise<string> {
    const sessionId = current.session.id,
      epoch = this.selectionEpoch;
    const admission = new AbortController();
    const operation: ReplyOperation = { sessionId, epoch, attemptId: generationRequestId(), abort: new AbortController(), admission };
    this.operation = operation;
    if (action === 'regenerate') this.notices.beginGeneration();
    else {
      const noticeId = this.notices.snapshot().notice?.id;
      if (noticeId !== undefined) this.dismissNotice(noticeId);
    }
    this.update({ running: true, error: '' });
    const signal = operation.abort.signal;
    const readStatus = () => this.request('getGenerationStatus',
      { sessionId, attemptId: operation.attemptId, ...(action === 'normal' ? { includeText: true } : {}) },
      AbortSignal.any([signal, AbortSignal.timeout(5000)]));
    let status: GenerationStatus | undefined;
    let admissionFailure: unknown;
    let recovering = false;
    let probe = false;
    let checked = false;
    try {
      try {
        const receipt = await generate(
          { sessionId, expectedRevision: current.session.revision, requestId: operation.attemptId, action, input, view },
          AbortSignal.any([signal, admission.signal, AbortSignal.timeout(30_000)]),
        );
        probe = receipt.status !== 'running';
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof ApiFailure) throw error;
        admissionFailure = error;
        recovering = true;
        probe = true;
      } finally {
        operation.admission = undefined;
      }
      while (!status) {
        signal.throwIfAborted();
        if (operation.settlement) {
          status = operation.settlement;
          break;
        }
        if (!probe && !operation.recover) {
          const timeout = operation.nativeActive && !recovering ? undefined : operation.nativeActive === false && !checked ? 2000 : 30_000;
          probe = await this.waitForGenerationChange(operation, timeout);
          continue;
        }
        recovering ||= !!operation.recover;
        operation.recover = false;
        probe = false;
        checked = true;
        try {
          const observed = await readStatus();
          status = operation.settlement ?? (observed.status === 'running' ? undefined : observed);
          admissionFailure = undefined;
        } catch (error) {
          signal.throwIfAborted();
          if (operation.settlement) continue;
          if (error instanceof ApiFailure) {
            if (error.detail.code === 'not-found' && admissionFailure)
              throw new Error('未能确认生成已受理，请重开会话查看；不会自动重发', { cause: admissionFailure });
            throw error;
          }
        }
      }
    } catch (error) {
      if (!signal.aborted && epoch === this.selectionEpoch && this.selectedId === sessionId) this.fail(error);
      throw error;
    } finally {
      if (this.operation === operation) {
        this.operation = undefined;
        this.update({ running: false });
        const latest = this.state.current;
        const settlement = operation.settlement;
        const revision = operation.revision ?? (settlement && {
          type: 'dsh-airp/revision' as const, sessionId,
          sessionRevision: settlement.sessionRevision, globalsRevision: settlement.globalsRevision,
        });
        const currentEnough = !!(latest && settlement && latest.session.activeAttemptId !== operation.attemptId &&
          latest.session.revision >= settlement.sessionRevision && latest.globalsRevision >= settlement.globalsRevision &&
          (!operation.projectionCheck || operation.projectionCheck(latest)));
        if (epoch === this.selectionEpoch && this.selectedId === sessionId &&
          !currentEnough &&
          (status || admissionFailure || (latest && operation.projectionCheck && !operation.projectionCheck(latest))))
          await this.select(sessionId, false, revision);
      }
    }
    if (epoch !== this.selectionEpoch || this.selectedId !== sessionId) return status.text ?? '';
    this.notices.observeWarnings(status.warnings);
    if (status.status === 'cancelled') this.notices.generationTerminal('cancelled', status.candidateId !== null);
    else if (status.status !== 'completed') {
      const reason = status.error ? `${status.error.code}: ${status.error.message}` : '原生结算待恢复';
      this.update({ error: reason });
      this.notices.generationTerminal('error', status.candidateId !== null, reason, status.nativeFailure);
    }
    if (action === 'normal' && status.status !== 'completed') throw new Error(status.error?.message ?? '生成未完成');
    if (action === 'normal' && status.text === undefined && status.candidateId) {
      const saved = this.state.current?.messages.find(message => message.id === operation.settlement?.messageId);
      const candidate = saved?.role === 'assistant' && saved.candidates.find(item => item.id === status!.candidateId);
      return candidate ? candidate.text : (await readStatus()).text ?? '';
    }
    return status.text ?? '';
  }
  async stop(sessionId = this.operation?.sessionId): Promise<void> {
    if (!sessionId) return;
    try {
      await this.cancelNative(sessionId);
    } catch (error) {
      this.fail(error);
    }
  }
  private detachGeneration(): void {
    const operation = this.operation;
    if (!operation) return;
    this.operation = undefined;
    operation.abort.abort();
    this.update({ running: false });
  }
  dispose(): void {
    this.pendingProjection = undefined;
    this.sessionRead?.abort.abort();
    this.selectedId = null;
    this.bootstrapRead++;
    this.selectionEpoch++;
    this.detachGeneration();
    this.notices.select(null);
    this.listeners.clear();
  }
}

import type { BootstrapResult, NativeProjectionRevision, RpcOperations, SessionView, SessionResourcesPatch } from '../../shared/core/protocol.js';
import type { BrowserView, Settings } from '../../shared/core/model.js';
import { ApiFailure, generate, rpc } from './api.js';
import { mergeSessionView } from '../session/session-form-state.js';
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
type ReplyOperation = { sessionId: string; epoch: number; attemptId: string; abort: AbortController; projectionCheck?: ProjectionCheck };
type SessionRead = { epoch: number; initial: boolean; clearError: boolean; revision?: NativeProjectionRevision; promise: Promise<void> };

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
  private sessionRead: SessionRead | undefined;
  private selectionEpoch = 0;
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
    this.update({ loading: true, error: '' });
    try {
      this.update({ bootstrap: await rpc('bootstrap', {}) });
      const id = this.state.current?.session.id;
      if (id && this.owns(id)) await this.select(id);
      else if (id) this.update({ current: null });
    } catch (error) {
      this.fail(error);
    } finally {
      this.update({ loading: false });
    }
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
    if (!this.owns(sessionId)) this.update({ bootstrap: await rpc('bootstrap', {}) });
    if (!shouldOpen || shouldOpen()) await this.select(sessionId);
  }
  async create(characterId: string): Promise<void> {
    const current = await rpc('createSession', { characterId });
    await this.load();
    await this.open(current.session.id);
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
  refreshProjection(id: string, revision: NativeProjectionRevision | null, matches: ProjectionCheck): Promise<void> {
    if (this.operation?.sessionId === id && this.operation.epoch === this.selectionEpoch && this.selectedId === id) {
      this.operation.projectionCheck = matches;
      return Promise.resolve();
    }
    return this.select(id, false, revision ?? undefined);
  }
  select(id: string, clearError = true, revision?: NativeProjectionRevision): Promise<void> {
    const epoch = this.selectedId === id ? this.selectionEpoch : ++this.selectionEpoch;
    const initial = this.state.current?.session.id !== id;
    const pending = this.sessionRead;
    if (pending?.epoch === epoch && (
      (initial && pending.initial && !revision && !pending.revision) ||
      (revision && pending.revision?.sessionRevision === revision.sessionRevision && pending.revision.globalsRevision === revision.globalsRevision)
    )) {
      pending.clearError ||= clearError;
      return pending.promise;
    }
    this.selectedId = id;
    this.notices.select(id);
    if (initial) this.update({ current: null, error: '' });
    const read = { epoch, initial, revision, clearError, promise: Promise.resolve() };
    this.sessionRead = read;
    read.promise = this.readSession(id, read);
    return read.promise;
  }
  private async readSession(id: string, read: SessionRead): Promise<void> {
    try {
      const current = await this.request('getSession', { sessionId: id });
      if (read.epoch === this.selectionEpoch && current.session.revision >= (this.state.current?.session.revision ?? 0))
        this.update({ current, ...(read.clearError ? { error: '' } : {}) });
    } catch (error) {
      if (read.epoch === this.selectionEpoch) {
        const detail = error instanceof Error ? error.message : String(error);
        if (read.clearError || !this.notices.snapshot().details.includes(detail)) this.fail(error);
        else this.update({ error: detail });
      }
    } finally {
      if (this.sessionRead === read) this.sessionRead = undefined;
    }
  }
  async loadOlder(): Promise<void> {
    const current = this.state.current;
    if (!current?.hasMore || current.beforePosition === null) return;
    await this.loadPage(current.beforePosition);
  }
  async loadMessagePage(sessionId: string, messageId: string, position: number): Promise<void> {
    const epoch = this.selectionEpoch;
    while (epoch === this.selectionEpoch) {
      while (this.pendingPage) await this.pendingPage;
      const current = this.state.current;
      if (
        epoch !== this.selectionEpoch ||
        !current ||
        current.session.id !== sessionId ||
        current.messages.some(message => message.id === messageId)
      )
        return;
      const revision = current.session.revision,
        pageEnd = (Math.floor(position / 50) + 1) * 50;
      await this.loadPage(Math.min(pageEnd, current.beforePosition ?? pageEnd));
      const latest = this.state.current;
      if (!latest || latest.session.id !== sessionId || latest.session.revision === revision) return;
      // A newer current view invalidated this response; keep the visible row's read pending.
    }
  }
  private loadPage(beforePosition: number): Promise<void> {
    if (this.pendingPage) return this.pendingPage;
    const operation = this.readPage(beforePosition);
    this.pendingPage = operation;
    return operation.finally(() => {
      if (this.pendingPage === operation) this.pendingPage = undefined;
    });
  }
  private async readPage(beforePosition: number): Promise<void> {
    const current = this.state.current,
      epoch = this.selectionEpoch;
    if (!current) return;
    this.update({ loading: true });
    try {
      const older = await this.request('getMessagesPage', { sessionId: current.session.id, beforePosition });
      const latest = this.state.current;
      if (epoch !== this.selectionEpoch || !latest || older.session.revision !== latest.session.revision) return;
      const ids = new Set(latest.messages.map(message => message.id));
      const messages = [...older.messages.filter(message => !ids.has(message.id)), ...latest.messages].sort(
        (left, right) => left.position - right.position,
      );
      const displayById = new Map([...latest.display, ...older.display].map(message => [message.messageId, message]));
      const runtimeMessages = older.runtime
        ? [...older.runtime.messages.filter(message => !ids.has(message.id)), ...(latest.runtime?.messages ?? [])].sort(
            (left, right) => left.message_id - right.message_id,
          )
        : null;
      const extendsRecentPage = beforePosition === latest.beforePosition;
      const completeHistory = messages.length > 0 && messages.every((message, index) => message.position === index);
      this.update({
        current: {
          ...latest,
          messages,
          display: messages.flatMap(message => {
            const rendered = displayById.get(message.id);
            return rendered ? [rendered] : [];
          }),
          ...(completeHistory
            ? { hasMore: false, beforePosition: 0 }
            : extendsRecentPage
              ? { hasMore: older.hasMore, beforePosition: older.beforePosition }
              : {}),
          runtime: older.runtime && runtimeMessages ? { ...older.runtime, messages: runtimeMessages } : latest.runtime,
        },
      });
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
    const noticeId = this.notices.snapshot().notice?.id;
    this.update({ settingsBusy: true });
    try {
      const result = await this.request('updateSessionResources', {
        sessionId,
        expectedRevision: current.session.revision,
        resources,
      });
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
    const noticeId = this.notices.snapshot().notice?.id;
    this.update({ messageBusy: true });
    try {
      const result = await this.request(op, input);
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
    }
  }
  generateCandidate(view: BrowserView): Promise<void> {
    return this.generateReply('candidate', view);
  }
  regenerate(view: BrowserView): Promise<void> {
    return this.generateReply('regenerate', view);
  }
  private async generateReply(action: 'regenerate' | 'candidate', view: BrowserView): Promise<void> {
    const current = this.state.current;
    if (
      !current ||
      this.selectedId !== current.session.id ||
      this.operation ||
      this.state.running ||
      current.session.activeAttemptId ||
      this.state.settingsBusy ||
      this.state.messageBusy ||
      this.nativeRunning(current.session.id) ||
      !current.messages.length
    )
      return;
    if (action === 'candidate' && current.messages.at(-1)?.role !== 'assistant') return;
    const sessionId = current.session.id,
      epoch = this.selectionEpoch;
    const operation: ReplyOperation = { sessionId, epoch, attemptId: generationRequestId(), abort: new AbortController() };
    this.operation = operation;
    if (action === 'regenerate') this.notices.beginGeneration();
    else {
      const noticeId = this.notices.snapshot().notice?.id;
      if (noticeId !== undefined) this.dismissNotice(noticeId);
    }
    this.update({ running: true, error: '' });
    let savedResult = false;
    let settled: SessionView | undefined;
    let confirmed = false;
    try {
      await generate(
        { sessionId, expectedRevision: current.session.revision, requestId: operation.attemptId, action, view },
        operation.abort.signal,
        event => {
          if (epoch !== this.selectionEpoch || this.selectedId !== sessionId) return;
          if (event.type === 'error') {
            const reason = `${event.code}: ${event.message}`;
            this.update({ error: reason });
            this.notices.generationTerminal('error', savedResult, reason, event.nativeFailure);
          }
          if (event.type === 'settled') {
            savedResult = event.candidateId !== null;
            this.update({ current: event.view });
            this.notices.observeWarnings(event.view.warnings);
            if (event.status === 'completed' && event.attemptId === operation.attemptId && event.view.session.id === sessionId &&
              !event.view.session.activeAttemptId && (!current.runtime || event.view.runtime)) settled = event.view;
          }
          if (event.type === 'cancelled') this.notices.generationTerminal('cancelled', savedResult);
          if (event.type === 'completed') {
            confirmed = !!settled && event.attemptId === operation.attemptId && event.session.id === sessionId &&
              event.revision === settled.session.revision && event.session.revision === settled.session.revision;
            if (confirmed) return;
            this.update({
              current: {
                ...(this.state.current ?? current),
                session: event.session,
                messages: event.messages,
                variables: event.variables,
                mvu: event.mvu,
                hasMore: event.hasMore,
                beforePosition: event.beforePosition,
                display: event.display,
              },
            });
          }
        },
      );
    } catch (error) {
      confirmed = false;
      if (!operation.abort.signal.aborted && epoch === this.selectionEpoch && this.selectedId === sessionId)
        this.fail(error);
    } finally {
      this.operation = undefined;
      this.update({ running: false });
      const latest = this.state.current;
      if (epoch === this.selectionEpoch && this.selectedId === sessionId &&
        (!confirmed || !latest || latest.session.revision !== settled?.session.revision || latest.globalsRevision !== settled.globalsRevision ||
          (operation.projectionCheck && !operation.projectionCheck(latest))))
        await this.select(sessionId, false);
    }
  }
  async stop(sessionId = this.operation?.sessionId): Promise<void> {
    if (!sessionId) return;
    const operation = this.operation;
    try {
      if (operation?.sessionId === sessionId) await rpc('cancel', { sessionId, attemptId: operation.attemptId });
      else await this.cancelNative(sessionId);
    } catch (error) {
      this.fail(error);
    }
  }
  dispose(): void {
    void this.stop();
    this.operation?.abort.abort();
    this.notices.select(null);
    this.listeners.clear();
  }
}

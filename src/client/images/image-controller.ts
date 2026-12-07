import { useSyncExternalStore } from 'react';
import { ApiFailure } from '../core/api.js';
import type { ApiError, ModelSelection } from '../../shared/core/model.js';
import type { ImagePlanResult, ImageRuntimeStatus, ImageStreamEvent } from '../../shared/core/protocol.js';
import type {
  CharacterAppearanceEntry, CharacterAppearanceFields, CharAppearanceFloorDelta, GalleryRenderRecord, GlobalCharacterAppearanceEntry,
  GenerationMeta, GenerateImageArgs, IllustrationSlot, ImageBackendKind, ImageJobStatus,
  ImageSettingsData, ReferenceImageEntry, SessionCharAppearanceBaseline,
} from '../../shared/images/index.js';

export interface ImageMessageTarget { sessionId: string; messageId: string; candidateId: string }
export interface ImageSlotTarget extends ImageMessageTarget { slotId: string }
export interface AppearanceDelta { messageId: string; candidateId: string; delta: CharAppearanceFloorDelta }
export interface ImageSlotSnapshot extends ImageMessageTarget { sessionRevision: number; slots: IllustrationSlot[] }
export interface AppearanceLayers {
  global: Record<string, GlobalCharacterAppearanceEntry>;
  baseline: SessionCharAppearanceBaseline;
  deltas: AppearanceDelta[];
}
export type ImageStudioTab = 'settings' | 'presets' | 'appearances' | 'references' | 'gallery';
export interface ImageRpcOperations {
  'image.getSettings': { request: Record<string, never>; result: { settings: ImageSettingsData; revision: string } };
  'image.saveSettings': { request: { settings: ImageSettingsData; expectedRevision: string; secrets?: Record<string, string> }; result: { settings: ImageSettingsData; revision: string } };
  'image.testChannel': { request: { backend: ImageBackendKind; channelId?: string }; result: { ok: boolean; message: string } };
  'image.listAvailableModels': { request: Record<string, never>; result: { models: Array<ModelSelection & { label?: string }> } };
  'image.comfyCatalog': { request: Record<string, never>; result: { options: { checkpoints: string[]; vaes: string[]; clips: string[]; loras: string[]; samplers: string[]; schedulers: string[] } } };
  'image.planMessage': { request: ImageMessageTarget & { instruction?: string }; result: { jobs: ImageJobStatus[] } };
  'image.generateSlot': { request: ImageSlotTarget; result: { jobs: ImageJobStatus[] } };
  'image.updateSlotPrompt': { request: ImageSlotTarget & GenerateImageArgs; result: { slot: IllustrationSlot } };
  'image.rewriteSlotPrompt': { request: ImageSlotTarget & { instruction?: string }; result: { slot: IllustrationSlot } };
  'image.selectSlotRender': { request: ImageSlotTarget & { renderId: string }; result: { slot: IllustrationSlot } };
  'image.deleteSlot': { request: ImageSlotTarget; result: { ok: boolean } };
  'image.cancelJob': { request: { key: string }; result: { ok: boolean } };
  'image.runtimeStatus': { request: { sessionId?: string }; result: ImageRuntimeStatus };
  'image.getRenderMeta': { request: { renderId: string }; result: { meta: GenerationMeta } };
  'image.listGallery': { request: { sessionId?: string; characterId?: string }; result: { renders: GalleryRenderRecord[] } };
  'image.deleteGalleryRenders': { request: { renderIds: string[] }; result: { deleted: string[] } };
  'image.listAppearances': { request: { sessionId: string }; result: AppearanceLayers };
  'image.saveAppearance': { request: { sessionId?: string; entry: CharacterAppearanceEntry }; result: { entry: CharacterAppearanceEntry } };
  'image.deleteAppearance': { request: { sessionId?: string; scope: 'global' | 'session'; name: string }; result: { ok: boolean } };
  'image.rollbackAppearance': { request: ImageMessageTarget & { opIndex: number }; result: { ok: boolean } };
  'image.promoteAppearance': { request: { sessionId: string; name: string }; result: { entry: CharacterAppearanceEntry } };
  'image.listReferences': { request: Record<string, never>; result: { references: ReferenceImageEntry[] } };
  'image.deleteReference': { request: { id: string }; result: { ok: boolean } };
  'image.extractAppearanceFromReference': { request: { referenceId: string; name?: string; model?: ModelSelection }; result: { fields: CharacterAppearanceFields } };
}
export type ImageRpc = <K extends keyof ImageRpcOperations>(op: K, input: ImageRpcOperations[K]['request'], signal?: AbortSignal) => Promise<ImageRpcOperations[K]['result']>;
export type ImageStreamOpener = (
  sessionId: string,
  onEvent: (event: ImageStreamEvent) => void,
  onError: () => void,
) => () => void;
export const openImageEventStream: ImageStreamOpener = (sessionId, onEvent, onError) => {
  const source = new EventSource(`/api/airp/image-events?sessionId=${encodeURIComponent(sessionId)}`, { withCredentials: true });
  source.onmessage = event => onEvent(JSON.parse(event.data) as ImageStreamEvent);
  source.onerror = () => { source.close(); onError(); };
  return () => source.close();
};

export const imageRpc: ImageRpc = async (op, input, signal) => {
  const response = await fetch('/api/airp/rpc', {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ op, ...input }), signal,
  });
  const body = await response.json() as { ok: true; value: ImageRpcOperations[typeof op]['result'] } | { ok: false; error: ApiError };
  if (!body.ok) throw new ApiFailure(body.error);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return body.value;
};

export interface ImageState {
  settings: ImageSettingsData | null;
  jobs: ImageJobStatus[];
  slots: ImageSlotSnapshot[];
  planResults: ImagePlanResult[];
  dismissedPlans: Map<string, number>;
  expandedPlans: Set<string>;
  missingRenders: Set<string>;
  collapsedSlots: Map<string, boolean>;
  studioTab: ImageStudioTab;
  loading: boolean;
  error: string;
}
export class ImageController {
  private state: ImageState = {
    settings: null, jobs: [], slots: [], planResults: [], dismissedPlans: new Map(), expandedPlans: new Set(),
    missingRenders: new Set(), collapsedSlots: new Map(), studioTab: 'settings', loading: false, error: '',
  };
  private listeners = new Set<() => void>();
  private timer: number | undefined;
  private runtimeRead: Promise<void> | undefined;
  private runtimeReadSession: string | undefined;
  private settingsRead: Promise<void> | undefined;
  private revision = '';
  private disposed = false;
  private runtimeEpoch = 0;
  private nativeRuns = new Set<string>();
  private runtimeFailed = false;
  private missingReads = new Map<string, Promise<void>>();
  private streams = new Map<string, { close: () => void; idleTimer?: number }>();
  private streamFallback = new Set<string>();
  constructor(readonly callRpc: ImageRpc = imageRpc, private readonly openStream?: ImageStreamOpener) {
    this.openStream ??= typeof EventSource !== 'undefined' ? openImageEventStream : undefined;
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.visibilityChanged);
      for (const sessionId of new Set([...this.nativeRuns, ...this.state.jobs.map(job => job.sessionId)])) this.ensureStream(sessionId);
      this.schedulePoll();
    }
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) {
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.visibilityChanged);
        this.stopTimer();
        this.closeAllStreams();
      }
    };
  };
  snapshot = () => this.state;
  private update(patch: Partial<ImageState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  setError(error: unknown): void { this.update({ error: error instanceof Error ? error.message : String(error) }); }
  clearError(): void { this.update({ error: '' }); }
  loadSettings(): Promise<void> {
    if (this.settingsRead) return this.settingsRead;
    this.update({ loading: true, error: '' });
    this.settingsRead = this.callRpc('image.getSettings', {}).then(result => {
      this.revision = result.revision;
      this.update({ settings: result.settings });
    }).catch(error => { this.setError(error); throw error; }).finally(() => {
      this.settingsRead = undefined;
      this.update({ loading: false });
    });
    return this.settingsRead;
  }
  async saveSettings(settings: ImageSettingsData, secrets?: Record<string, string>): Promise<void> {
    this.update({ loading: true, error: '' });
    try {
      const result = await this.callRpc('image.saveSettings', { settings, expectedRevision: this.revision, secrets });
      this.revision = result.revision;
      this.update({ settings: result.settings });
    } catch (error) { this.setError(error); throw error; }
    finally { this.update({ loading: false }); }
  }
  setStudioTab(studioTab: ImageStudioTab): void {
    if (this.state.studioTab !== studioTab) this.update({ studioTab });
  }
  async toggleEnabled(enabled: boolean): Promise<void> {
    if (!this.state.settings) await this.loadSettings();
    const current = this.state.settings;
    if (!current || current.enabled === enabled) return;
    await this.saveSettings({ ...current, enabled });
  }
  markRenderMissing(renderId: string): void {
    if (this.state.missingRenders.has(renderId)) return;
    this.update({ missingRenders: new Set(this.state.missingRenders).add(renderId) });
  }
  checkRenderMissing(renderId: string): Promise<void> {
    if (this.state.missingRenders.has(renderId)) return Promise.resolve();
    const existing = this.missingReads.get(renderId);
    if (existing) return existing;
    const read = fetch(generatedImageUrl(renderId), { method: 'HEAD', credentials: 'same-origin' })
      .then(response => { if (response.status === 404) this.markRenderMissing(renderId); })
      .catch(error => { this.setError(error); })
      .finally(() => { this.missingReads.delete(renderId); });
    this.missingReads.set(renderId, read);
    return read;
  }
  observeNativeRun(sessionId: string, running: boolean): void {
    if (this.disposed) return;
    const wasRunning = this.nativeRuns.has(sessionId);
    if (running) this.nativeRuns.add(sessionId); else this.nativeRuns.delete(sessionId);
    if (wasRunning !== running) {
      if (this.openStream && !this.streamFallback.has(sessionId)) this.ensureStream(sessionId);
      else if (!running && this.runtimeRead) void this.runtimeRead.then(() => this.refreshRuntime(sessionId));
      else void this.refreshRuntime(sessionId);
      this.schedulePoll();
    }
  }
  observeSessionActivity(sessionId: string): void {
    if (this.disposed) return;
    this.streamFallback.delete(sessionId);
    if (this.openStream && (typeof document === 'undefined' || document.visibilityState !== 'hidden')) this.ensureStream(sessionId);
    else void this.refreshRuntime(sessionId);
    this.schedulePoll();
  }
  private ensureStream(sessionId: string): void {
    if (this.disposed || !this.openStream || this.streamFallback.has(sessionId) ||
      (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return;
    if (!this.streams.has(sessionId)) {
      let close: (() => void) | undefined;
      const stream: { close: () => void; idleTimer?: number } = { close: () => close?.() };
      this.streams.set(sessionId, stream);
      close = this.openStream(sessionId, event => {
        if (this.streams.get(sessionId) === stream) this.applyStreamEvent(sessionId, event);
      }, () => {
        if (this.streams.get(sessionId) !== stream) return;
        this.closeStream(sessionId);
        this.streamFallback.add(sessionId);
        void this.refreshRuntime(sessionId);
        this.schedulePoll();
      });
      if (this.streams.get(sessionId) !== stream) close();
    }
    this.scheduleStreamIdleClose(sessionId);
  }
  private scheduleStreamIdleClose(sessionId: string): void {
    const stream = this.streams.get(sessionId);
    if (!stream) return;
    if (this.nativeRuns.has(sessionId) || this.state.jobs.some(job => job.sessionId === sessionId)) {
      if (stream.idleTimer !== undefined) (typeof window !== 'undefined' ? window : globalThis).clearTimeout(stream.idleTimer);
      stream.idleTimer = undefined;
    } else if (stream.idleTimer === undefined) {
      const close = () => this.closeStream(sessionId);
      stream.idleTimer = (typeof window !== 'undefined' ? window.setTimeout(close, 5000) : setTimeout(close, 5000)) as unknown as number;
    }
  }
  private closeStream(sessionId: string): void {
    const stream = this.streams.get(sessionId);
    if (!stream) return;
    this.streams.delete(sessionId);
    if (stream.idleTimer !== undefined) (typeof window !== 'undefined' ? window : globalThis).clearTimeout(stream.idleTimer);
    stream.close();
  }
  private closeAllStreams(): void {
    for (const sessionId of this.streams.keys()) this.closeStream(sessionId);
  }
  private replaceRuntime(status: ImageRuntimeStatus, sessionId?: string): void {
    const planResults = status.planResults ?? [];
    this.update({
      jobs: sessionId ? [...this.state.jobs.filter(job => job.sessionId !== sessionId), ...status.jobs] : status.jobs,
      slots: sessionId ? [...this.state.slots.filter(item => item.sessionId !== sessionId), ...status.slots] : status.slots,
      planResults: sessionId ? [...this.state.planResults.filter(item => item.sessionId !== sessionId), ...planResults] : planResults,
    });
    const sessions = sessionId ? [sessionId] : new Set([...this.streams.keys(), ...this.nativeRuns, ...this.state.jobs.map(job => job.sessionId)]);
    for (const id of sessions) {
      if (this.nativeRuns.has(id) || this.state.jobs.some(job => job.sessionId === id)) this.ensureStream(id);
      else this.scheduleStreamIdleClose(id);
    }
  }
  private applyStreamEvent(sessionId: string, event: ImageStreamEvent): void {
    this.runtimeEpoch++;
    switch (event.type) {
      case 'snapshot':
        this.replaceRuntime(event.status, sessionId);
        break;
      case 'job':
        this.update({ jobs: [...this.state.jobs.filter(job => job.key !== event.job.key), event.job] });
        this.ensureStream(sessionId);
        break;
      case 'job-removed':
        this.update({ jobs: this.state.jobs.filter(job => job.key !== event.key) });
        this.scheduleStreamIdleClose(sessionId);
        break;
      case 'slots': {
        const key = imageTargetKey(event.snapshot);
        this.update({ slots: [...this.state.slots.filter(item => imageTargetKey(item) !== key), event.snapshot] });
        break;
      }
      case 'plan-result': {
        const key = imageTargetKey(event.result);
        this.update({ planResults: [...this.state.planResults.filter(item => imageTargetKey(item) !== key), event.result] });
        this.scheduleStreamIdleClose(sessionId);
        break;
      }
    }
  }
  applySlot(target: ImageSlotTarget, slot: IllustrationSlot | null): void {
    this.runtimeEpoch++;
    const matches = (item: ImageMessageTarget) => item.sessionId === target.sessionId && item.messageId === target.messageId && item.candidateId === target.candidateId;
    const previous = this.state.slots.find(matches);
    if (!previous) return;
    const slots = previous.slots.filter(item => item.id !== target.slotId);
    if (slot) slots.push(slot);
    this.update({ slots: [...this.state.slots.filter(item => !matches(item)), { ...previous, slots }] });
  }
  setCollapsed(slotKey: string, collapsed: boolean): void {
    this.update({ collapsedSlots: new Map(this.state.collapsedSlots).set(slotKey, collapsed) });
  }
  togglePlanExpanded(target: ImageMessageTarget): void {
    const key = imageTargetKey(target);
    const expandedPlans = new Set(this.state.expandedPlans);
    if (expandedPlans.has(key)) expandedPlans.delete(key); else expandedPlans.add(key);
    this.update({ expandedPlans });
  }
  dismissPlan(target: ImageMessageTarget, stamp: number): void {
    this.update({ dismissedPlans: new Map(this.state.dismissedPlans).set(imageTargetKey(target), stamp) });
  }
  isPlanDismissed(target: ImageMessageTarget, stamp: number): boolean {
    return this.state.dismissedPlans.get(imageTargetKey(target)) === stamp;
  }
  refreshRuntime(sessionId?: string): Promise<void> {
    if (this.runtimeRead) return this.runtimeReadSession === sessionId ? this.runtimeRead : this.runtimeRead.then(() => this.refreshRuntime(sessionId));
    if (this.disposed || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return Promise.resolve();
    this.stopTimer();
    this.runtimeFailed = false;
    const epoch = this.runtimeEpoch;
    this.runtimeReadSession = sessionId;
    this.runtimeRead = this.callRpc('image.runtimeStatus', { sessionId }).then(result => {
      if (epoch === this.runtimeEpoch) this.replaceRuntime(result, sessionId);
    }).catch(error => { this.runtimeFailed = true; this.setError(error); }).finally(() => {
      this.runtimeRead = undefined;
      this.schedulePoll();
    });
    return this.runtimeRead;
  }
  async planMessage(target: ImageMessageTarget, instruction?: string): Promise<void> {
    const result = await this.callRpc('image.planMessage', { ...target, instruction });
    this.acceptJobs(result.jobs);
    this.ensureStream(target.sessionId);
    if (!this.streams.has(target.sessionId)) await this.refreshRuntime(target.sessionId);
  }
  async generateSlot(target: ImageSlotTarget): Promise<void> {
    const result = await this.callRpc('image.generateSlot', target);
    this.acceptJobs(result.jobs);
    this.ensureStream(target.sessionId);
    if (!this.streams.has(target.sessionId)) await this.refreshRuntime(target.sessionId);
  }
  async cancelJob(key: string): Promise<void> {
    const sessionId = this.state.jobs.find(job => job.key === key)?.sessionId;
    await this.callRpc('image.cancelJob', { key });
    if (!sessionId || !this.streams.has(sessionId)) await this.refreshRuntime(sessionId);
  }
  private acceptJobs(jobs: ImageJobStatus[]): void {
    this.runtimeEpoch++;
    const keys = new Set(jobs.map(job => job.key));
    this.update({ jobs: [...this.state.jobs.filter(job => !keys.has(job.key)), ...jobs] });
    for (const sessionId of new Set(jobs.map(job => job.sessionId))) this.ensureStream(sessionId);
    this.schedulePoll();
  }
  private stopTimer(): void {
    (typeof window !== 'undefined' ? window : globalThis).clearTimeout(this.timer);
    this.timer = undefined;
  }
  private schedulePoll(): void {
    this.stopTimer();
    const sessions = [...new Set([...this.nativeRuns, ...this.state.jobs.map(job => job.sessionId)])].filter(sessionId => !this.streams.has(sessionId));
    if (this.disposed || !this.listeners.size || !sessions.length || this.runtimeRead || this.runtimeFailed ||
      (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return;
    const poll = () => {
      this.timer = undefined;
      for (const sessionId of sessions) if (!this.streams.has(sessionId)) void this.refreshRuntime(sessionId);
    };
    this.timer = (typeof window !== 'undefined' ? window.setTimeout(poll, 1000) : setTimeout(poll, 1000)) as unknown as number;
  }
  private visibilityChanged = () => {
    if (document.visibilityState === 'hidden') {
      this.stopTimer();
      this.closeAllStreams();
    } else {
      this.streamFallback.clear();
      const sessions = new Set([...this.nativeRuns, ...this.state.jobs.map(job => job.sessionId)]);
      if (this.openStream && sessions.size) for (const sessionId of sessions) this.ensureStream(sessionId);
      else void this.refreshRuntime();
      this.schedulePoll();
    }
  };
  dispose(): void {
    this.disposed = true;
    this.stopTimer();
    this.closeAllStreams();
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.visibilityChanged);
    this.listeners.clear();
  }
}
export function useImageState(controller: ImageController): ImageState {
  return useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot);
}
export function generatedImageUrl(renderId: string, thumbnail?: 256 | 384 | 512 | 768): string {
  return `/api/airp/generated-image?id=${encodeURIComponent(renderId)}${thumbnail ? `&thumbnail=${thumbnail}` : ''}`;
}
export function imageAssetUrl(kind: 'reference' | 'artist-preview' | 'vibe-thumb', id: string): string {
  return `/api/airp/image-asset?kind=${kind}&id=${encodeURIComponent(id)}`;
}
export function imageTargetKey(target: ImageMessageTarget): string {
  return JSON.stringify([target.sessionId, target.messageId, target.candidateId]);
}
export function imageSlotKey(target: ImageSlotTarget): string {
  return JSON.stringify([target.sessionId, target.messageId, target.candidateId, target.slotId]);
}

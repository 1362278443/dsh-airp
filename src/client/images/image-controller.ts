import { useSyncExternalStore } from 'react';
import { ApiFailure } from '../core/api.js';
import type { ApiError, ModelSelection } from '../../shared/core/model.js';
import type {
  CharacterAppearanceEntry, CharacterAppearanceFields, CharAppearanceFloorDelta, GalleryRenderRecord,
  GenerationMeta, GenerateImageArgs, IllustrationSlot, ImageBackendKind, ImageJobStatus,
  ImageSettingsData, ReferenceImageEntry, SessionCharAppearanceBaseline,
} from '../../shared/images/index.js';

export interface ImageMessageTarget { sessionId: string; messageId: string; candidateId: string }
export interface ImageSlotTarget extends ImageMessageTarget { slotId: string }
export interface AppearanceDelta { messageId: string; candidateId: string; delta: CharAppearanceFloorDelta }
export interface ImageSlotSnapshot extends ImageMessageTarget { sessionRevision: number; slots: IllustrationSlot[] }
export interface AppearanceLayers {
  global: Record<string, CharacterAppearanceEntry>;
  baseline: SessionCharAppearanceBaseline;
  deltas: AppearanceDelta[];
}
export type ImageStudioTab = 'settings' | 'presets' | 'appearances' | 'references' | 'gallery';
export interface ImageRpcOperations {
  'image.getSettings': { request: Record<string, never>; result: { settings: ImageSettingsData; revision: string } };
  'image.saveSettings': { request: { settings: ImageSettingsData; expectedRevision: string; secrets?: Record<string, string>; clearSecrets?: string[] }; result: { settings: ImageSettingsData; revision: string } };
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
  'image.runtimeStatus': { request: { sessionId?: string }; result: { jobs: ImageJobStatus[]; slots: ImageSlotSnapshot[]; planResults?: Array<ImageMessageTarget & { key: string; error?: string; slotIds: string[]; completedAt: number }> } };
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
  missingRenders: Set<string>;
  collapsedSlots: Map<string, boolean>;
  studioTab: ImageStudioTab;
  loading: boolean;
  error: string;
}
export class ImageController {
  private state: ImageState = { settings: null, jobs: [], slots: [], missingRenders: new Set(), collapsedSlots: new Map(), studioTab: 'settings', loading: false, error: '' };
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
  constructor(readonly callRpc: ImageRpc = imageRpc) {}
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.visibilityChanged);
      this.schedulePoll();
    }
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) {
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.visibilityChanged);
        this.stopTimer();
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
  async saveSettings(settings: ImageSettingsData, secrets?: Record<string, string>, clearSecrets?: string[]): Promise<void> {
    this.update({ loading: true, error: '' });
    try {
      const result = await this.callRpc('image.saveSettings', { settings, expectedRevision: this.revision, secrets, clearSecrets });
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
    const wasRunning = this.nativeRuns.has(sessionId);
    if (running) this.nativeRuns.add(sessionId); else this.nativeRuns.delete(sessionId);
    if (wasRunning !== running) {
      if (!running && this.runtimeRead) void this.runtimeRead.then(() => this.refreshRuntime(sessionId));
      else void this.refreshRuntime(sessionId);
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
  refreshRuntime(sessionId?: string): Promise<void> {
    if (this.runtimeRead) return this.runtimeReadSession === sessionId ? this.runtimeRead : this.runtimeRead.then(() => this.refreshRuntime(sessionId));
    if (this.disposed || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return Promise.resolve();
    this.stopTimer();
    this.runtimeFailed = false;
    const epoch = this.runtimeEpoch;
    this.runtimeReadSession = sessionId;
    this.runtimeRead = this.callRpc('image.runtimeStatus', { sessionId }).then(result => {
      if (epoch === this.runtimeEpoch) {
        const error = result.planResults?.at(-1)?.error;
        this.update({
          jobs: sessionId ? [...this.state.jobs.filter(job => job.sessionId !== sessionId), ...result.jobs] : result.jobs,
          slots: sessionId ? [...this.state.slots.filter(item => item.sessionId !== sessionId), ...result.slots] : result.slots,
          ...(error ? { error } : {}),
        });
      }
    }).catch(error => { this.runtimeFailed = true; this.setError(error); }).finally(() => {
      this.runtimeRead = undefined;
      this.schedulePoll();
    });
    return this.runtimeRead;
  }
  async planMessage(target: ImageMessageTarget, instruction?: string): Promise<void> {
    const result = await this.callRpc('image.planMessage', { ...target, instruction });
    this.acceptJobs(result.jobs);
    await this.refreshRuntime(target.sessionId);
  }
  async generateSlot(target: ImageSlotTarget): Promise<void> {
    const result = await this.callRpc('image.generateSlot', target);
    this.acceptJobs(result.jobs);
    await this.refreshRuntime(target.sessionId);
  }
  async cancelJob(key: string): Promise<void> {
    const sessionId = this.state.jobs.find(job => job.key === key)?.sessionId;
    await this.callRpc('image.cancelJob', { key });
    await this.refreshRuntime(sessionId);
  }
  private acceptJobs(jobs: ImageJobStatus[]): void {
    this.runtimeEpoch++;
    const keys = new Set(jobs.map(job => job.key));
    this.update({ jobs: [...this.state.jobs.filter(job => !keys.has(job.key)), ...jobs] });
    this.schedulePoll();
  }
  private stopTimer(): void {
    window.clearTimeout(this.timer);
    this.timer = undefined;
  }
  private schedulePoll(): void {
    this.stopTimer();
    if (this.disposed || !this.listeners.size || (!this.state.jobs.length && !this.nativeRuns.size) || this.runtimeRead || this.runtimeFailed ||
      (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return;
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      const sessions = new Set([...this.nativeRuns, ...this.state.jobs.map(job => job.sessionId)]);
      for (const sessionId of sessions) void this.refreshRuntime(sessionId);
    }, 1000);
  }
  private visibilityChanged = () => {
    if (document.visibilityState === 'hidden') this.stopTimer();
    else void this.refreshRuntime();
  };
  dispose(): void {
    this.disposed = true;
    this.stopTimer();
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
export function imageSlotKey(target: ImageSlotTarget): string {
  return JSON.stringify([target.sessionId, target.messageId, target.candidateId, target.slotId]);
}

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';
import type { ImageAttachmentRef, SaveImageAttachment } from '@deepseek-ai/dsh-attachment';
import type { GenerateOptions } from '@deepseek-ai/dsh-llm';
import { ContractError, jsonObject, sessionIdValue, uuidValue, stringValue } from '../../shared/core/model.js';
import type { Asset, EvaluationStamp, JsonObject, ModelSelection } from '../../shared/core/model.js';
import type { CompileInput, CompileResult } from '../../shared/core/compat.js';
import type { AppearanceLayers, ImageMessageTarget, ImageSlotTarget, ImagePlanResult, ImageRuntimeStatus, ImageStreamEvent, RpcRequest } from '../../shared/core/protocol.js';
import { selectedCandidate } from '../../shared/core/message.js';
import {
  deriveAppearances, formatAppearancesForPrompt, imageTaskMacros,
  validateGenerateImageArgs, validateIllustrationSlot, validateCharAppearanceFloorDelta,
  validateSessionCharAppearanceBaseline, validateUpdateAppearanceArgs, validateImageSettingsData, validateGlobalCharacterAppearanceEntry,
} from '../../shared/images/index.js';
import type { CharacterAppearanceEntry, CharAppearanceFloorDelta, CharAppearanceOp, GenerateImageArgs, IllustrationSlot, ImageBackendKind, ImageJobStatus, ImagePlanEvent, ImagePlanProgress, ImagePlanStage, ImageSettingsData } from '../../shared/images/index.js';
import { Storage } from '../storage/storage.js';
import { defaultView, evaluationStamp, projectMessages } from '../runtime/sessions.js';
import { contentHash, RevisionConflict } from '../storage/file-json.js';
import { CredentialStore, imageCredentialRef, redactSecrets } from './credential-store.js';
import type { CredentialVault } from './credential-store.js';
import { ImageSettingsStore, normalizeImageSettings } from './settings-store.js';
import { GalleryStore } from './gallery-store.js';
import { ReferenceStore } from './reference-store.js';
import { ImageJobManager } from './job-manager.js';
import { StreamingPlanner } from './planner.js';
import type { AuxiliaryStreamProgress, CompleteAuxiliary, ImageAnchor, PlannerContext } from './planner.js';
import { NaiBackend } from './backends/nai.js';
import { ComfyUiBackend, getComfyObjectInfo } from './backends/comfyui.js';
import { OpenAiGeminiBackend } from './backends/openai-gemini.js';
import { LatentBackend, cancelLatentGeneration } from './backends/latent.js';
import { detectImageMediaType, ImageBackendError } from './backends/types.js';
import type { ImageBackendAdapter, ImageGenerateInput } from './backends/types.js';
import { assertSafeImageId, ensureImageDirectory, readBytesMissing } from './image-files.js';

export type ImageRpcRequest = Extract<RpcRequest, { op: `image.${string}` }>;
export interface ImageServiceOptions {
  completeAuxiliary: CompleteAuxiliary;
  compilePrompt: (input: CompileInput, stamp: EvaluationStamp, signal: AbortSignal) => Promise<CompileResult>;
  resolveBudget?: (selection: ModelSelection, signal: AbortSignal) => Promise<{ contextTokens: number; outputTokens: number }>;
  listAvailableModels: () => Promise<Array<ModelSelection & { label?: string }>>;
  defaultSelection: () => ModelSelection;
  saveAttachmentImage?: (input: SaveImageAttachment) => Promise<ImageAttachmentRef>;
  credentials?: CredentialVault;
  onSessionMutated: (sessionId: string) => Promise<void> | void;
}
export interface ForegroundImageConfiguration { backend: ImageBackendKind }
interface PersistedImageTask { target: ImageSlotTarget; settings: ImageSettingsData; promptHash: string; remoteTaskId?: string }
function writeAppearanceDelta(extra: JsonObject, delta: CharAppearanceFloorDelta): JsonObject {
  if (delta.ops.length) extra.airpCharChanges = jsonObject(delta);
  else delete extra.airpCharChanges;
  return extra;
}

export class ImageService {
  readonly credentials: CredentialStore;
  readonly settings: ImageSettingsStore;
  readonly gallery: GalleryStore;
  readonly references: ReferenceStore;
  readonly jobs = new ImageJobManager();
  readonly planner: StreamingPlanner;
  private readonly operations = new Set<Promise<unknown>>();
  private readonly shutdown = new AbortController();
  private readonly recentTargets = new Map<string, ImageMessageTarget>();
  private readonly planResults = new Map<string, ImagePlanResult>();
  private readonly recovering = new Set<string>();
  private readonly streamListeners = new Set<{ sessionId?: string; listener: (event: ImageStreamEvent) => void }>();
  private readonly tasks = new Map<string, PersistedImageTask>();
  private taskWrites: Promise<void> = Promise.resolve();
  constructor(private readonly storage: Storage, private readonly options: ImageServiceOptions) {
    this.credentials = new CredentialStore(storage.root); this.credentials.connect(options.credentials);
    this.settings = new ImageSettingsStore(storage.root, this.credentials);
    this.gallery = new GalleryStore(storage.root); this.references = new ReferenceStore(storage.root);
    this.planner = new StreamingPlanner(options.completeAuxiliary, options.saveAttachmentImage);
    const bytes = readBytesMissing(join(storage.root, 'image-tasks.json'));
    if (bytes) {
      const journal = jsonObject(JSON.parse(Buffer.from(bytes).toString('utf8')));
      if (journal.v !== 1) throw new ContractError('生图任务记录版本无效', 'storage-error');
      for (const [key, raw] of Object.entries(jsonObject(journal.tasks))) {
        const task = jsonObject(raw), target = jsonObject(task.target);
        this.tasks.set(key, { target: { sessionId: sessionIdValue(target.sessionId), messageId: uuidValue(target.messageId), candidateId: uuidValue(target.candidateId), slotId: uuidValue(target.slotId) }, settings: normalizeImageSettings(jsonObject(task.settings) as Partial<ImageSettingsData>), promptHash: stringValue(task.promptHash), ...(task.remoteTaskId === undefined ? {} : { remoteTaskId: stringValue(task.remoteTaskId) }) });
      }
    }
  }
  subscribe(sessionId: string | undefined, listener: (event: ImageStreamEvent) => void): () => void {
    const entry = { sessionId, listener };
    this.streamListeners.add(entry);
    return () => { this.streamListeners.delete(entry); };
  }
  private emit(sessionId: string, event: ImageStreamEvent): void {
    for (const entry of this.streamListeners) {
      if (entry.sessionId && entry.sessionId !== sessionId) continue;
      try { entry.listener(structuredClone(event)); }
      catch { /* A disconnected stream must not interrupt image work. */ }
    }
  }
  private emitJob(key: string): void {
    if (!this.streamListeners.size) return;
    const job = this.jobs.getJob(key);
    if (job) this.emit(job.sessionId, { type: 'job', job });
  }
  private startJob(status: Omit<ImageJobStatus, 'startedAt'> & { startedAt?: number }): { token: number; signal: AbortSignal } {
    this.cancelJob(status.key);
    const job = this.jobs.startJob(status);
    this.emitJob(status.key);
    return job;
  }
  private updateJob(key: string, token: number, update: Parameters<ImageJobManager['updateJob']>[2]): void {
    if (!this.jobs.isCurrent(key, token)) return;
    this.jobs.updateJob(key, token, update);
    this.emitJob(key);
  }
  private finishJob(key: string, token: number): void {
    if (!this.jobs.isCurrent(key, token)) return;
    const job = this.jobs.getJob(key)!;
    this.jobs.finishJob(key, token);
    this.emit(job.sessionId, { type: 'job-removed', key, sessionId: job.sessionId });
  }
  private cancelJob(key: string): boolean {
    const job = this.jobs.getJob(key);
    if (!job || !this.jobs.cancelJob(key)) return false;
    this.emit(job.sessionId, { type: 'job-removed', key, sessionId: job.sessionId });
    return true;
  }
  private emitSlots(target: ImageMessageTarget): void {
    if (!this.streamListeners.size) return;
    try {
      this.emit(target.sessionId, { type: 'slots', snapshot: { ...target, sessionRevision: this.storage.getSession(target.sessionId).revision, slots: this.slots(target) } });
    } catch (error) { if (!(error instanceof ContractError) || error.code !== 'not-found') throw error; }
  }
  async getRuntimeSnapshot(sessionId?: string): Promise<ImageRuntimeStatus> {
    await this.recoverPending(sessionId);
    return this.runtimeStatus(sessionId);
  }
  private background(operation: Promise<unknown>, target?: ImageMessageTarget): void {
    this.operations.add(operation);
    void operation.catch(error => {
      if (target) this.recordPlanResult({ ...target, key: 'notification:' + target.sessionId, slotIds: [], completedAt: Date.now(), error: redactSecrets(error instanceof Error ? error.message : String(error), []) });
      else console.error('AIRP image operation failed:', redactSecrets(error instanceof Error ? error.message : String(error), []));
    }).finally(() => this.operations.delete(operation));
  }
  private recordPlanResult(result: ImagePlanResult): void {
    this.planResults.delete(result.key); this.planResults.set(result.key, result);
    while (this.planResults.size > 32) this.planResults.delete(this.planResults.keys().next().value!);
    this.emit(result.sessionId, { type: 'plan-result', result });
  }
  private remember(target: ImageMessageTarget): void {
    const key = JSON.stringify([target.sessionId, target.messageId, target.candidateId]);
    this.recentTargets.delete(key); this.recentTargets.set(key, target);
    while (this.recentTargets.size > 32) this.recentTargets.delete(this.recentTargets.keys().next().value!);
  }
  private persistTasks(): Promise<void> {
    const snapshot = JSON.stringify({ v: 1, tasks: Object.fromEntries(this.tasks) });
    const write = () => writeFileAtomic(join(this.storage.root, 'image-tasks.json'), snapshot, { mode: 0o600 });
    // Each failed write is reported by its owning operation; later independent
    // snapshots must not remain stuck behind that rejected promise.
    this.taskWrites = this.taskWrites.then(write, write);
    return this.taskWrites;
  }
  private extra(target: ImageMessageTarget): JsonObject {
    try {
      const message = this.storage.getMessage(target.sessionId, target.messageId);
      const candidate = message.role === 'assistant' ? message.candidates.find(value => value.id === target.candidateId) : undefined;
      if (candidate) return candidate.extra ?? {};
    } catch (error) { if (!(error instanceof ContractError) || error.code !== 'not-found') throw error; }
    const attempt = this.storage.getAttempt(target.sessionId);
    const identity = attempt?.execution?.settlement;
    if (attempt?.status === 'running' && identity && typeof identity === 'object' && !Array.isArray(identity) && identity.candidateId === target.candidateId && identity.messageId === target.messageId)
      return jsonObject(attempt.execution?.foregroundImageExtra ?? {});
    throw new ContractError('候选不存在', 'not-found');
  }
  private mutate(target: ImageMessageTarget, updater: (extra: JsonObject) => JsonObject): void {
    const attempt = this.storage.getAttempt(target.sessionId);
    const identity = attempt?.execution?.settlement;
    if (attempt?.status === 'running' && identity && typeof identity === 'object' && !Array.isArray(identity) && identity.candidateId === target.candidateId && identity.messageId === target.messageId) {
      attempt.execution!.foregroundImageExtra = jsonObject(updater(jsonObject(attempt.execution!.foregroundImageExtra ?? {})));
      this.storage.saveAttempt(attempt);
    } else this.storage.updateCandidateImageExtra(target.sessionId, target.messageId, target.candidateId, updater);
    this.remember(target);
    this.emitSlots(target);
    this.background(Promise.resolve().then(() => this.options.onSessionMutated(target.sessionId)), target);
  }
  private slots(target: ImageMessageTarget): IllustrationSlot[] {
    const slots = this.extra(target).airpImages;
    return Array.isArray(slots) ? slots.map(value => validateIllustrationSlot(value)) : [];
  }
  private slot(target: ImageSlotTarget): IllustrationSlot {
    const slot = this.slots(target).find(value => value.id === target.slotId);
    if (!slot) throw new ContractError('插图槽位不存在', 'not-found');
    return slot;
  }
  private updateSlot(target: ImageSlotTarget, update: (slot: IllustrationSlot) => IllustrationSlot): IllustrationSlot {
    let result: IllustrationSlot | undefined;
    this.mutate(target, extra => {
      const slots = Array.isArray(extra.airpImages) ? extra.airpImages.map(value => validateIllustrationSlot(value)) : [];
      const index = slots.findIndex(value => value.id === target.slotId);
      if (index < 0) throw new ContractError('插图槽位不存在', 'not-found');
      result = update(slots[index]); slots[index] = result;
      return { ...extra, airpImages: jsonObject({ slots }).slots };
    });
    return result!;
  }
  private activePreset(settings: ImageSettingsData): Asset {
    const selected = settings.activeBackend === 'nai' ? settings.nai.plans.find(value => value.id === settings.nai.activePlanId)
      : settings.activeBackend === 'comfyui' ? settings.comfyui.workflows.find(value => value.id === settings.comfyui.activeWorkflowId)
      : settings.activeBackend === 'latent' ? settings.latent
      : settings.onlineChannels.find(value => value.id === settings.activeOnlineChannelId && (settings.activeBackend === 'openai-images' ? value.protocol === 'openai-images' : value.protocol !== 'openai-images'));
    if (!selected) throw new ContractError('请选择生图渠道方案');
    if (!selected.promptPresetId) throw new ContractError('请选择生图提示词预设');
    try { return this.storage.getAsset(selected.promptPresetId, 'preset'); }
    catch (error) {
      if (error instanceof ContractError && error.code === 'not-found') throw new ContractError('所选生图提示词预设不存在，请重新选择');
      throw error;
    }
  }
  private async context(target: ImageMessageTarget, settings: ImageSettingsData, signal: AbortSignal, options: { task: 'background-plan' | 'rewrite-slot'; instruction?: string; slot?: IllustrationSlot }): Promise<PlannerContext> {
    const session = this.storage.getSession(target.sessionId), targetMessage = this.storage.getMessage(target.sessionId, target.messageId);
    const candidate = targetMessage.role === 'assistant' ? targetMessage.candidates.find(value => value.id === target.candidateId) : undefined;
    if (!candidate) throw new ContractError('候选不存在', 'not-found');
    const history = this.storage.getMessagesForPrompt(target.sessionId).filter(message => message.position < targetMessage.position);
    let start = history.length, floors = 0;
    while (start > 0 && floors < settings.recentAiFloors) { start--; if (history[start].role === 'assistant') floors++; }
    const recent = settings.recentAiFloors ? history.slice(start) : [];
    const first = recent[0];
    const precedingValues = first?.role === 'assistant' ? selectedCandidate(first).stateAfter.values
      : first ? (await this.storage.getWorkingState(target.sessionId, first.position)).values : {};
    const messageTimes = recent.some(message => message.role === 'user') ? this.storage.getUserMessageTimes(target.sessionId) : new Map<string, number>();
    const preset = this.activePreset(settings), coreSettings = this.storage.getSettings();
    const character: Asset = session.characterId ? this.storage.getAsset(session.characterId, 'character') : {
      id: randomUUID(), kind: 'character', name: 'Story', revision: 1, contentHash: '', image: null,
      data: { spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Story', description: '' } },
      bindings: { primaryWorldbookId: null, auxiliaryWorldbookIds: [], personaWorldbookId: null, selectedOrder: null, unresolved: [], importedWorldbookIds: [] },
    };
    let persona: Asset | null = null;
    if (coreSettings.data.defaultPersonaId) {
      try { persona = this.storage.getAsset(coreSettings.data.defaultPersonaId, 'persona'); }
      catch (error) { if (!(error instanceof ContractError) || error.code !== 'not-found') throw error; }
    }
    let regexPreset: Asset | null = null;
    if (coreSettings.data.defaultPresetId) {
      try { regexPreset = this.storage.getAsset(coreSettings.data.defaultPresetId, 'preset'); }
      catch (error) { if (!(error instanceof ContractError) || error.code !== 'not-found') throw error; }
    }
    const worldbooks: Asset[] = [];
    const loadedWorldbookIds = new Set<string>();
    for (const id of settings.worldbookIds) {
      if (!id) continue;
      try {
        worldbooks.push(this.storage.getAsset(id, 'worldbook'));
        loadedWorldbookIds.add(id);
      } catch (error) {
        if (!(error instanceof ContractError) || error.code !== 'not-found') throw error;
      }
    }
    const imageCoreSettings = {
      ...coreSettings,
      data: { ...coreSettings.data, globalWorldbookIds: settings.worldbookIds.filter(id => loadedWorldbookIds.has(id)), characterWorldbookIds: {} },
    };
    const layers = this.appearanceLayers(target.sessionId, target);
    const appearances = deriveAppearances(settings.globalAppearances, layers.baseline, layers.deltas.map(value => value.delta));
    const imageAppearances = formatAppearancesForPrompt(Object.values(appearances), settings.dynamicTemplates);
    const imageInstruction = options.instruction?.trim() ?? '';
    const selection = settings.plannerModel ?? session.model ?? this.options.defaultSelection();
    const compileInput: CompileInput = {
      sessionId: target.sessionId,
      preset: { ...preset, bindings: { ...preset.bindings, auxiliaryWorldbookIds: [] } },
      regexPreset,
      character: { ...character, bindings: { ...character.bindings, primaryWorldbookId: null, auxiliaryWorldbookIds: [] } },
      persona: persona ? { ...persona, bindings: { ...persona.bindings, personaWorldbookId: null } } : null,
      worldbooks,
      messages: projectMessages(recent, true, precedingValues, messageTimes),
      worldInfoScanText: [candidate.text, ...(imageInstruction ? [imageInstruction] : [])],
      state: {
        values: settings.includeVariables ? structuredClone(candidate.stateAfter.values) : {},
        worldInfoTiming: structuredClone(candidate.worldInfoTiming ?? {}),
        ...(settings.includeVariables && candidate.stateAfter.mvu ? { mvu: structuredClone(candidate.stateAfter.mvu) } : {}),
      },
      globals: settings.includeVariables ? structuredClone(this.storage.getGlobals().values) : {},
      settings: imageCoreSettings,
      metadata: { ...session.metadata, worldbookIds: [] },
      action: 'normal',
      model: selection,
      budget: this.options.resolveBudget ? await this.options.resolveBudget(selection, signal) : { contextTokens: 128_000, outputTokens: 0 },
      view: defaultView(),
      dynamicMarkers: { imageAppearances },
      imageMacros: imageTaskMacros({ task: options.task, backend: settings.activeBackend, targetImageCount: settings.targetImageCount, instruction: imageInstruction }),
      imageTargetStory: {
        task: options.task,
        text: candidate.text,
        ...(options.slot ? { slot: { prompt: options.slot.prompt, negative: options.slot.negative, characters: options.slot.characters } } : {}),
      },
      targetMessageId: target.messageId,
      targetCandidateId: target.candidateId,
    };
    const compiled = await this.options.compilePrompt(compileInput, evaluationStamp(), signal);
    if (compiled.imageTargetStory === undefined) throw new ContractError('生图编译缺少处理后的目标正文', 'storage-error');
    const messages = compiled.chatml.map(message => ({
      role: message.role,
      content: [{ type: 'text' as const, text: message.content }],
      ...(message.role === 'assistant' ? { source: { kind: 'model' as const, provider: selection.provider, model: selection.model } } : {}),
    })) as GenerateOptions['messages'];
    return { sessionId: target.sessionId, selection, backend: settings.activeBackend, messages, text: compiled.imageTargetStory, targetImageCount: settings.targetImageCount, signal };
  }
  private appearanceLayers(sessionId: string, target?: ImageMessageTarget): AppearanceLayers {
    const session = this.storage.getSession(sessionId);
    const baseline = session.imageCharTags ? validateSessionCharAppearanceBaseline(session.imageCharTags) : { v: 1 as const, entries: {} };
    const deltas: AppearanceLayers['deltas'] = [];
    for (const message of this.storage.getMessagesForPrompt(sessionId)) {
      if (message.role !== 'assistant') continue;
      const candidate = target?.messageId === message.id ? message.candidates.find(value => value.id === target.candidateId)! : selectedCandidate(message);
      if (candidate?.extra?.airpCharChanges) deltas.push({ messageId: message.id, candidateId: candidate.id, delta: validateCharAppearanceFloorDelta(candidate.extra.airpCharChanges) });
      if (target?.messageId === message.id) break;
    }
    const attempt = this.storage.getAttempt(sessionId), identity = attempt?.execution?.settlement;
    if (target && attempt?.status === 'running' && identity && typeof identity === 'object' && !Array.isArray(identity) && identity.messageId === target.messageId && identity.candidateId === target.candidateId) {
      const extra = jsonObject(attempt.execution?.foregroundImageExtra ?? {});
      if (extra.airpCharChanges) deltas.push({ messageId: target.messageId, candidateId: target.candidateId, delta: validateCharAppearanceFloorDelta(extra.airpCharChanges) });
    }
    return { global: {}, baseline, deltas };
  }
  private async appendAppearance(target: ImageMessageTarget, op: CharAppearanceOp, settings: ImageSettingsData): Promise<boolean> {
    const layers = this.appearanceLayers(target.sessionId, target);
    const entries = deriveAppearances(settings.globalAppearances, layers.baseline, layers.deltas.map(value => value.delta));
    const previous = Object.values(entries).find(entry => entry.name === op.name || entry.aliases?.includes(op.name));
    if (previous?.locked) return false;
    if (op.op === 'new' && previous) throw new ContractError('角色外貌已经存在，请使用 set');
    if (op.op === 'set' && !previous) throw new ContractError('角色外貌不存在，请先使用 new');
    this.mutate(target, extra => {
      const delta = extra.airpCharChanges ? validateCharAppearanceFloorDelta(extra.airpCharChanges) : { v: 1 as const, ops: [] };
      return writeAppearanceDelta(extra, { ...delta, ops: [...delta.ops, op] });
    });
    return true;
  }
  private referencesFor(target: ImageMessageTarget, slot: IllustrationSlot, settings: ImageSettingsData, sceneText?: string): ImageGenerateInput['referenceImages'] {
    if (settings.referenceMode === 'text') return [];
    if (settings.activeBackend === 'latent') {
      if (settings.referenceMode === 'reference') throw new ContractError('Latent 原生接口不支持参考图，请使用自动或文字模式');
      return [];
    }
    const layers = this.appearanceLayers(target.sessionId, target);
    const entries = Object.values(deriveAppearances(settings.globalAppearances, layers.baseline, layers.deltas.map(value => value.delta)));
    const identities = this.extra(target).airpImageCharacters;
    const rawNames = identities && typeof identities === 'object' && !Array.isArray(identities) ? identities[slot.id] : undefined;
    const savedNames = Array.isArray(rawNames) ? rawNames : [];
    const names = new Set([...(slot.characters?.map(value => value.name) ?? []), ...savedNames.filter((value): value is string => typeof value === 'string')]);
    const scene = sceneText ?? slot.anchorText;
    for (const entry of entries) if ([entry.name, ...(entry.aliases ?? [])].some(name => scene.includes(name))) names.add(entry.name);
    let matched = entries.filter(entry => [entry.name, ...(entry.aliases ?? [])].some(name => names.has(name)));
    // A single known actor is unambiguous even when the model writes an English description without their canonical name.
    if (!matched.length && entries.length === 1) matched = entries;
    if (settings.referenceMode === 'reference' && matched.some(entry => !entry.referenceImageIds?.length)) throw new ContractError('出场角色没有绑定参考图');
    const ids = new Set(matched.flatMap(entry => entry.referenceImageIds ?? []));
    if (settings.referenceMode === 'auto' && !ids.size && settings.activeBackend !== 'nai') return [];
    const plan = settings.nai.plans.find(value => value.id === settings.nai.activePlanId);
    const workflow = settings.comfyui.workflows.find(value => value.id === settings.comfyui.activeWorkflowId);
    const supports = settings.activeBackend === 'nai' ? !plan?.model.startsWith('nai-diffusion-5-')
      : settings.activeBackend !== 'comfyui' || (workflow?.mode === 'custom' && Object.values(JSON.parse(workflow.workflowJson) as Record<string, { class_type?: string }>).some(node => node.class_type === 'LoadImage'));
    if (!supports && settings.referenceMode === 'reference') throw new ContractError('当前生图方案不支持参考图');
    if (!supports) return [];
    if (settings.activeBackend === 'nai') for (const id of plan?.vibeIds ?? []) ids.add(id);
    const images: NonNullable<ImageGenerateInput['referenceImages']> = [];
    for (const id of ids) {
      const reference = this.references.getReference(id), bytes = this.references.readReferenceBytes(id);
      if (reference && bytes) images.push({ bytes, mediaType: reference.mediaType, name: reference.name });
      else if (settings.referenceMode === 'reference') throw new ContractError('角色参考图缺失');
    }
    if (settings.referenceMode === 'reference' && !images.length) throw new ContractError('出场角色没有绑定参考图');
    return images;
  }
  private async backend(settings: ImageSettingsData): Promise<ImageBackendAdapter> {
    if (settings.activeBackend === 'nai') {
      const plan = settings.nai.plans.find(value => value.id === settings.nai.activePlanId)!;
      const endpoint = settings.nai.endpoints.find(value => value.id === plan.endpointId)!;
      return new NaiBackend(endpoint, plan, await this.credentials.getSecret(imageCredentialRef('nai', endpoint.id)) ?? '');
    }
    if (settings.activeBackend === 'comfyui') return new ComfyUiBackend(settings.comfyui, settings.comfyui.workflows.find(value => value.id === settings.comfyui.activeWorkflowId)!, await this.credentials.getSecret(imageCredentialRef('comfyui')) ?? '');
    if (settings.activeBackend === 'latent') return new LatentBackend(settings.latent, await this.credentials.getSecret(imageCredentialRef('latent')) ?? '');
    const channel = settings.onlineChannels.find(value => value.id === settings.activeOnlineChannelId);
    if (!channel) throw new ContractError('请选择在线生图渠道');
    return new OpenAiGeminiBackend(channel, await this.credentials.getSecret(imageCredentialRef('online', channel.id)) ?? '');
  }
  private generate(target: ImageSlotTarget, settings: ImageSettingsData, references?: ImageGenerateInput['referenceImages'], resumeTaskId?: string): void {
    const slot = this.slot(target), referenceImages = references ?? this.referencesFor(target, slot, settings);
    const key = JSON.stringify([target.sessionId, target.messageId, target.candidateId, target.slotId]);
    if (this.jobs.listJobs(target.sessionId).some(job => job.key === key)) return;
    this.activePreset(settings);
    const hash = contentHash(JSON.stringify({ prompt: slot.prompt, negative: slot.negative, characters: slot.characters }));
    const { token, signal: jobSignal } = this.startJob({ ...target, key, kind: 'slot', phase: resumeTaskId ? 'queued-remote' : 'queued' });
    const signal = AbortSignal.any([jobSignal, this.shutdown.signal]);
    this.updateSlot(target, value => { const { error: _error, ...rest } = value; return { ...rest, status: 'pending' }; });
    const task: PersistedImageTask = { target, settings, promptHash: hash, ...(resumeTaskId ? { remoteTaskId: resumeTaskId } : {}) };
    this.tasks.set(key, task);
    const matchesPrompt = () => {
      try { const current = this.slot(target); return contentHash(JSON.stringify({ prompt: current.prompt, negative: current.negative, characters: current.characters })) === hash; }
      catch (error) { if (error instanceof ContractError && error.code === 'not-found') return false; throw error; }
    };
    const ownsPrompt = () => this.jobs.isCurrent(key, token) && matchesPrompt();
    this.background((async () => {
      try {
        await this.persistTasks();
        const adapter = await this.backend(settings);
        if (!ownsPrompt()) return;
        const prefixPreset = settings.promptPrefixPresets.find(value => value.id === settings.activePromptPrefixPresetId);
        const input: ImageGenerateInput = { prompt: slot.prompt, negative: slot.negative, ...(prefixPreset?.positivePrefix.trim() ? { positivePrefix: prefixPreset.positivePrefix } : {}), ...(prefixPreset?.positiveSuffix.trim() ? { positiveSuffix: prefixPreset.positiveSuffix } : {}), ...(prefixPreset?.negativePrefix.trim() ? { negativePrefix: prefixPreset.negativePrefix } : {}), characters: slot.characters, referenceImages, signal, onProgress: progress => {
          this.updateJob(key, token, progress);
          if (progress.remoteTaskId && ownsPrompt() && this.tasks.get(key)?.remoteTaskId !== progress.remoteTaskId) {
            this.tasks.get(key)!.remoteTaskId = progress.remoteTaskId;
            this.background(this.persistTasks(), target);
          }
        } };
        if (resumeTaskId && !adapter.resume) throw new ImageBackendError('uncertain', '当前渠道无法续查远程任务，请手动确认后重试');
        const output = resumeTaskId ? await adapter.resume!(input, resumeTaskId) : await adapter.generate(input);
        if (!ownsPrompt()) return;
        this.updateJob(key, token, { phase: 'saving' });
        const session = this.storage.getSession(target.sessionId), character = session.characterId ? this.storage.getAsset(session.characterId, 'character') : null;
        const record = await this.gallery.saveRender({ ...target, bytes: output.bytes, mediaType: output.mediaType, characterId: session.characterId ?? 'unbound', characterName: character?.name ?? 'Story', meta: { ...output.meta, ...(prefixPreset?.name.trim() ? { presetName: prefixPreset.name.trim() } : {}) } });
        if (!ownsPrompt()) return;
        this.updateSlot(target, value => ({ ...value, status: 'ready', currentRenderId: record.renderId, renders: [...value.renders, { renderId: record.renderId, promptHash: hash, backend: output.meta.backend, mediaType: record.mediaType, bytes: record.bytes, width: record.width, height: record.height, ...(output.seed === undefined ? {} : { seed: output.seed }), createdAt: record.createdAt }].slice(-8) }));
      } catch (error) {
        if (jobSignal.aborted && !this.shutdown.signal.aborted && settings.activeBackend === 'latent' && task.remoteTaskId) {
          try {
            await cancelLatentGeneration(task.remoteTaskId, await this.credentials.getSecret(imageCredentialRef('latent')) ?? '');
            if (this.tasks.get(key) === task) { this.tasks.delete(key); await this.persistTasks(); }
          } catch (cancelError) {
            error = new ImageBackendError('uncertain', `Latent 取消未确认：${cancelError instanceof Error ? cancelError.message : String(cancelError)}`);
          }
        }
        if (ownsPrompt()) this.updateSlot(target, value => ({ ...value, status: error instanceof ImageBackendError && error.code === 'uncertain' ? 'uncertain' : 'error', error: redactSecrets(error instanceof Error ? error.message : String(error), []) }));
        else if (error instanceof ImageBackendError && error.code === 'uncertain' && this.tasks.get(key) === task && matchesPrompt() && !this.jobs.listJobs().some(job => job.key === key)) {
          try { this.updateSlot(target, value => value.error === '已取消' ? { ...value, status: 'uncertain', error: redactSecrets(error.message, []) } : value); }
          catch (missing) { if (!(missing instanceof ContractError) || missing.code !== 'not-found') throw missing; }
        }
      } finally {
        try {
          if (this.jobs.isCurrent(key, token)) {
            let retain = false;
            try { retain = this.slot(target).status === 'uncertain' && task.remoteTaskId !== undefined; }
            catch (missing) { if (!(missing instanceof ContractError) || missing.code !== 'not-found') throw missing; }
            if (!retain) this.tasks.delete(key);
            await this.persistTasks();
          }
        } finally { this.finishJob(key, token); }
      }
    })(), target);
  }
  private addSlot(target: ImageMessageTarget, args: GenerateImageArgs, anchor: ImageAnchor, settings: ImageSettingsData, replaceSlotId?: string): string {
    const { paragraph: _paragraph, ...prompt } = args, { sceneText, ...position } = anchor;
    const slots = this.slots(target), existing = slots.find(slot => slot.id === replaceSlotId);
    if (!existing && slots.length >= settings.targetImageCount) throw new ContractError('本楼插图数量已达上限');
    const slot: IllustrationSlot = { ...prompt, ...position, ...(existing?.negative !== undefined ? { negative: existing.negative } : {}), id: existing?.id ?? randomUUID(), status: 'pending', currentRenderId: existing?.currentRenderId ?? null, renders: existing?.renders ?? [] };
    const referenceImages = this.referencesFor(target, slot, settings, sceneText);
    if (existing) this.cancelJob(JSON.stringify([target.sessionId, target.messageId, target.candidateId, existing.id]));
    const layers = this.appearanceLayers(target.sessionId, target), entries = Object.values(deriveAppearances(settings.globalAppearances, layers.baseline, layers.deltas.map(value => value.delta)));
    const names = entries.filter(entry => [entry.name, ...(entry.aliases ?? [])].some(name => (sceneText ?? anchor.anchorText).includes(name)) || slot.characters?.some(character => [entry.name, ...(entry.aliases ?? [])].includes(character.name))).map(entry => entry.name);
    this.mutate(target, extra => ({ ...extra, airpImages: jsonObject({ slots: existing ? slots.map(value => value.id === existing.id ? slot : value) : [...slots, slot] }).slots, airpImageCharacters: { ...jsonObject(extra.airpImageCharacters ?? {}), [slot.id]: names } }));
    this.generate({ ...target, slotId: slot.id }, settings, referenceImages);
    return slot.id;
  }
  async planMessage(target: ImageMessageTarget, instruction?: string, automatic = false): Promise<{ jobs: ImageJobStatus[] }> {
    const { data } = await this.settings.getRedactedSettings();
    const message = this.storage.getMessage(target.sessionId, target.messageId), candidate = message.role === 'assistant' ? message.candidates.find(value => value.id === target.candidateId) : undefined;
    if (!candidate) throw new ContractError('候选不存在', 'not-found');
    if (!candidate.text.trim()) return { jobs: this.jobs.listJobs(target.sessionId) };
    const version = contentHash(candidate.text), previousPlan = this.extra(target).airpImagePlan;
    if (automatic && previousPlan && typeof previousPlan === 'object' && !Array.isArray(previousPlan) && previousPlan.version === version) return { jobs: this.jobs.listJobs(target.sessionId) };
    const key = JSON.stringify([target.sessionId, target.messageId, target.candidateId, 'plan']);
    let preset: Asset;
    try { preset = this.activePreset(data); }
    catch (error) {
      const message = redactSecrets(error instanceof Error ? error.message : String(error), []);
      this.recordPlanResult({ ...target, key, slotIds: [], targetImageCount: data.targetImageCount, completedAt: Date.now(), outcome: 'error', error: message });
      this.mutate(target, extra => ({ ...extra, airpImagePlan: { version, status: 'error', error: message } }));
      throw error;
    }
    let selection = data.plannerModel ?? this.storage.getSession(target.sessionId).model;
    if (!selection) { try { selection = this.options.defaultSelection(); } catch { /* Compilation reports an unavailable model. */ } }
    const presetName = preset.name, modelLabel = selection ? selection.provider + '/' + selection.model : undefined;
    const startedAt = Date.now();
    const plan: ImagePlanProgress = {
      stage: 'compiling', presetName, modelLabel, submittedImageCount: 0, targetImageCount: data.targetImageCount,
      appearanceOps: 0, reasoningChars: 0, textChars: 0,
      events: [{ at: startedAt, kind: 'stage', summary: '正在编译预设「' + preset.name + '」与世界书' }],
    };
    const oldSlots = this.slots(target), slotIds: string[] = [];
    const { token, signal: jobSignal } = this.startJob({ ...target, key, kind: 'plan', phase: 'analyzing', startedAt, plan: structuredClone(plan) });
    const signal = AbortSignal.any([jobSignal, this.shutdown.signal]);
    const FLUSH_MS = 100;
    let timer: ReturnType<typeof setTimeout> | undefined, dirty = false, lastFlushAt = startedAt;
    const clearTimer = () => { clearTimeout(timer); timer = undefined; };
    const flush = () => {
      clearTimer();
      if (!dirty || !this.jobs.isCurrent(key, token)) return;
      dirty = false; lastFlushAt = Date.now();
      this.updateJob(key, token, { plan: structuredClone(plan) });
    };
    const publish = (immediate = false) => {
      if (signal.aborted || !this.jobs.isCurrent(key, token)) return;
      dirty = true;
      if (immediate) flush();
      else if (timer === undefined) {
        timer = setTimeout(flush, Math.max(0, FLUSH_MS - (Date.now() - lastFlushAt)));
        timer.unref?.();
      }
    };
    const addEvent = (kind: ImagePlanEvent['kind'], summary: string) => {
      plan.events.push({ at: Date.now(), kind, summary });
      if (plan.events.length > 24) plan.events = plan.events.slice(-24);
    };
    const onProgress = (event: AuxiliaryStreamProgress) => {
      if (!this.jobs.isCurrent(key, token)) return;
      if (event.type === 'requesting') {
        plan.stage = 'requesting'; delete plan.activeTool;
        addEvent('stage', `已发送第 ${event.round}/${event.maxRounds} 轮规划请求，等待模型响应`);
        publish(true);
      } else if (event.type === 'reasoning-delta' || event.type === 'text-delta') {
        const stage: ImagePlanStage = event.type === 'reasoning-delta' ? 'reasoning' : 'writing';
        const changed = plan.stage !== stage;
        plan.stage = stage; delete plan.activeTool;
        if (event.type === 'reasoning-delta') {
          plan.reasoningChars += event.text.length;
          plan.reasoningTail = ((plan.reasoningTail ?? '') + event.text).slice(-4000);
        } else {
          plan.textChars += event.text.length;
          plan.textTail = ((plan.textTail ?? '') + event.text).slice(-4000);
        }
        if (changed) addEvent('stage', stage === 'reasoning' ? '模型正在思考画面构思' : '模型正在输出构思说明');
        publish(changed);
      } else if (event.type === 'tool-call-start' || event.type === 'tool-call-delta') {
        const changed = plan.stage !== 'tool-calling' || (event.name !== undefined && event.name !== plan.activeTool);
        plan.stage = 'tool-calling'; plan.activeTool = event.name ?? plan.activeTool;
        if (changed) addEvent('stage', plan.activeTool === 'update_character_appearance' ? '正在生成角色外貌更新参数' : '正在生成画面提示词参数');
        publish(changed || event.type === 'tool-call-start');
      } else {
        delete plan.activeTool;
        publish(true);
      }
    };
    signal.addEventListener('abort', clearTimer, { once: true });
    this.planResults.delete(key);
    this.mutate(target, extra => ({ ...extra, airpImagePlan: { version, status: 'running', startedAt } }));
    this.background((async () => {
      let failure: string | undefined;
      try {
        await this.planner.planMessage(await this.context(target, data, signal, { task: 'background-plan', instruction }), (args, anchor) => {
          if (!this.jobs.isCurrent(key, token)) throw new ContractError('规划任务已取消', 'cancelled');
          const slotId = this.addSlot(target, args, anchor, data, oldSlots[slotIds.length]?.id);
          slotIds.push(slotId);
          plan.submittedImageCount = slotIds.length;
          addEvent('slot', '已受理 P' + (anchor.paragraphIndex + 1) + ' 配图并提交生图队列');
          publish(true);
          return { ok: true, slotId, status: 'queued' };
        }, async op => {
          if (!this.jobs.isCurrent(key, token)) throw new ContractError('规划任务已取消', 'cancelled');
          const applied = await this.appendAppearance(target, op, data);
          if (applied) {
            plan.appearanceOps++;
            addEvent('appearance', (op.op === 'new' ? '新增' : '更新') + '角色外貌：' + op.name);
            publish(true);
          }
          return { ok: true, applied, name: op.name };
        }, onProgress);
      } catch (error) { if (!signal.aborted) failure = redactSecrets(error instanceof Error ? error.message : String(error), []); }
      finally {
        flush();
        signal.removeEventListener('abort', clearTimer);
        const completedAt = Date.now(), elapsedMs = Math.max(0, completedAt - startedAt);
        if (this.jobs.isCurrent(key, token)) {
          try {
            this.recordPlanResult({
              ...target, key, slotIds, targetImageCount: plan.targetImageCount, startedAt, completedAt, elapsedMs,
              outcome: failure ? 'error' : 'planned', presetName, modelLabel,
              appearanceOps: plan.appearanceOps, reasoningChars: plan.reasoningChars, textChars: plan.textChars,
              ...(plan.reasoningTail ? { reasoningTail: plan.reasoningTail } : {}),
              ...(plan.textTail ? { textTail: plan.textTail } : {}), events: [...plan.events],
              ...(failure ? { error: failure } : {}),
            });
            try { this.mutate(target, extra => ({ ...extra, airpImagePlan: { version, status: failure ? 'error' : 'done', ...(failure ? { error: failure } : {}) } })); }
            catch (missing) { if (!(missing instanceof ContractError) || missing.code !== 'not-found') throw missing; }
          } finally { this.finishJob(key, token); }
        }
      }
    })(), target);
    return { jobs: this.jobs.listJobs(target.sessionId) };
  }
  async onCandidateSettled(sessionId: string, messageId: string, candidateId: string): Promise<void> {
    if (this.shutdown.signal.aborted) return;
    const settings = await this.settings.getRedactedSettings();
    if (settings.data.enabled && settings.data.autoMode === 'background') await this.planMessage({ sessionId, messageId, candidateId }, undefined, true);
  }
  async foregroundConfiguration(_sessionId: string): Promise<ForegroundImageConfiguration | null> {
    const data = this.settings.getForegroundSettings();
    return data?.enabled && data.autoMode === 'foreground' ? { backend: data.activeBackend } : null;
  }
  async foregroundPromptContext(sessionId: string): Promise<Pick<CompileInput, 'dynamicMarkers' | 'imageMacros'> | undefined> {
    const data = this.settings.getForegroundSettings();
    if (!data?.enabled || data.autoMode !== 'foreground') return undefined;
    let layers: AppearanceLayers | undefined;
    try {
      layers = this.appearanceLayers(sessionId);
    } catch (error) { if (!(error instanceof ContractError) || error.code !== 'not-found') throw error; }
    const entries = deriveAppearances(data.globalAppearances, layers?.baseline, layers?.deltas.map(value => value.delta) ?? []);
    return {
      dynamicMarkers: { imageAppearances: formatAppearancesForPrompt(Object.values(entries), data.dynamicTemplates) },
      imageMacros: imageTaskMacros({ task: 'foreground', backend: data.activeBackend }),
    };
  }
  async admitForegroundGenerateImage(sessionId: string, messageId: string, candidateId: string, paragraphIndex: number, anchorText: string, args: unknown, sceneText?: string): Promise<{ ok: true; slotId: string; status: 'queued' }> {
    const { data } = await this.settings.getRedactedSettings();
    if (!data.enabled || data.autoMode !== 'foreground') throw new ContractError('当前未启用前台生图模式', 'busy');
    const validated = validateGenerateImageArgs(args, data.activeBackend, 'foreground');
    if (this.slots({ sessionId, messageId, candidateId }).length >= 1) throw new ContractError('前台每条回复最多生成 1 张配图');
    const slotId = this.addSlot({ sessionId, messageId, candidateId }, validated, { paragraphIndex, anchorText: anchorText.slice(-120), sceneText }, data);
    return { ok: true, slotId, status: 'queued' };
  }
  async admitForegroundAppearance(target: ImageMessageTarget, args: unknown): Promise<{ ok: true }> {
    const { data } = await this.settings.getRedactedSettings();
    if (!data.enabled || data.autoMode !== 'foreground') throw new ContractError('当前未启用前台生图模式', 'busy');
    await this.appendAppearance(target, { ...validateUpdateAppearanceArgs(args), createdAt: Date.now() }, data);
    return { ok: true };
  }
  private clearAppearanceDeltas(sessionId: string, names: Set<string>): void {
    for (const message of this.storage.getMessagesForPrompt(sessionId)) {
      if (message.role !== 'assistant') continue;
      for (const candidate of message.candidates) {
        if (!candidate.extra?.airpCharChanges) continue;
        const delta = validateCharAppearanceFloorDelta(candidate.extra.airpCharChanges);
        if (!delta.ops.some(op => names.has(op.name))) continue;
        this.mutate({ sessionId, messageId: message.id, candidateId: candidate.id }, extra => writeAppearanceDelta(extra, { ...delta, ops: delta.ops.filter(op => !names.has(op.name)) }));
      }
    }
    const attempt = this.storage.getAttempt(sessionId), identity = attempt?.execution?.settlement;
    if (attempt?.status === 'running' && identity && typeof identity === 'object' && !Array.isArray(identity) && typeof identity.messageId === 'string' && typeof identity.candidateId === 'string') {
      const target = { sessionId, messageId: identity.messageId, candidateId: identity.candidateId }, extra = this.extra(target);
      if (extra.airpCharChanges) this.mutate(target, value => { const delta = validateCharAppearanceFloorDelta(value.airpCharChanges); return writeAppearanceDelta(value, { ...delta, ops: delta.ops.filter(op => !names.has(op.name)) }); });
    }
  }
  private runtimeStatus(sessionId?: string): ImageRuntimeStatus {
    const targets = new Map(this.recentTargets);
    for (const job of this.jobs.listJobs(sessionId)) targets.set(JSON.stringify([job.sessionId, job.messageId, job.candidateId]), { sessionId: job.sessionId, messageId: job.messageId, candidateId: job.candidateId });
    for (const session of this.storage.listSessions()) {
      if (sessionId && session.id !== sessionId) continue;
      const attempt = this.storage.getAttempt(session.id), identity = attempt?.execution?.settlement;
      if (attempt?.status === 'running' && identity && typeof identity === 'object' && !Array.isArray(identity) && typeof identity.messageId === 'string' && typeof identity.candidateId === 'string') {
        const target = { sessionId: session.id, messageId: identity.messageId, candidateId: identity.candidateId };
        targets.set(JSON.stringify([target.sessionId, target.messageId, target.candidateId]), target);
      }
    }
    const slots: ImageRuntimeStatus['slots'] = [];
    for (const target of targets.values()) {
      if (sessionId && target.sessionId !== sessionId) continue;
      try { slots.push({ ...target, sessionRevision: this.storage.getSession(target.sessionId).revision, slots: this.slots(target) }); }
      catch (error) { if (!(error instanceof ContractError) || error.code !== 'not-found') throw error; }
    }
    return { jobs: this.jobs.listJobs(sessionId), slots: slots.slice(-32), planResults: [...this.planResults.values()].filter(value => !sessionId || value.sessionId === sessionId) };
  }
  private async recoverPending(sessionId?: string): Promise<void> {
    const sessions = this.storage.listSessions().filter(session => (!sessionId || session.id === sessionId) && !this.recovering.has(session.id));
    if (!sessions.length) return;
    for (const session of sessions) {
      this.recovering.add(session.id);
      for (const message of this.storage.getMessagesForPrompt(session.id)) {
        if (message.role !== 'assistant') continue;
        for (const candidate of message.candidates) {
          const target = { sessionId: session.id, messageId: message.id, candidateId: candidate.id };
          for (const slot of this.slots(target)) {
            if (slot.status !== 'pending' && slot.status !== 'uncertain') continue;
            const key = JSON.stringify([target.sessionId, target.messageId, target.candidateId, slot.id]);
            if (this.jobs.listJobs(session.id).some(job => job.key === key)) continue;
            const task = this.tasks.get(key);
            const hash = contentHash(JSON.stringify({ prompt: slot.prompt, negative: slot.negative, characters: slot.characters }));
            if (task && (task.settings.activeBackend === 'comfyui' || task.settings.activeBackend === 'latent') && task.remoteTaskId && task.promptHash === hash) {
              this.generate({ ...target, slotId: slot.id }, task.settings, [], task.remoteTaskId);
            } else if (slot.status === 'pending') this.updateSlot({ ...target, slotId: slot.id }, value => ({ ...value, status: 'uncertain', error: '上次生图已中断，无法确认远程结果；不会自动重复提交，请确认后手动重试' }));
          }
        }
      }
    }
    for (const [key, task] of this.tasks) {
      if (sessionId && task.target.sessionId !== sessionId) continue;
      if (this.jobs.listJobs(task.target.sessionId).some(job => job.key === key)) continue;
      try { const status = this.slot(task.target).status; if ((status !== 'pending' && status !== 'uncertain') || (status === 'uncertain' && !task.remoteTaskId)) this.tasks.delete(key); }
      catch (error) { if (error instanceof ContractError && error.code === 'not-found') this.tasks.delete(key); else throw error; }
    }
    await this.persistTasks();
  }
  async handle(rpc: ImageRpcRequest, signal: AbortSignal): Promise<unknown> {
    switch (rpc.op) {
      case 'image.getSettings': { const value = await this.settings.getRedactedSettings(); return { settings: value.data, revision: `${value.revision}:${value.contentHash}` }; }
      case 'image.saveSettings': {
        const current = await this.settings.getRedactedSettings();
        if (`${current.revision}:${current.contentHash}` !== rpc.expectedRevision) throw new RevisionConflict(current.revision);
        const secretRefs = new Map<string, string>([
          ['comfyui', imageCredentialRef('comfyui')],
          ['latent', imageCredentialRef('latent')],
          ...rpc.settings.nai.endpoints.map(endpoint => [`nai:${endpoint.id}`, imageCredentialRef('nai', endpoint.id)] as [string, string]),
          ...rpc.settings.onlineChannels.map(channel => [`online:${channel.id}`, imageCredentialRef('online', channel.id)] as [string, string]),
        ]);
        const patches = Object.entries(rpc.secrets ?? {}).filter(([, value]) => value).map(([key, value]) => {
          const ref = secretRefs.get(key); if (!ref) throw new ContractError('无效的生图凭据标识'); return { ref, value };
        });
        const value = await this.settings.saveSettings({ ...current, data: rpc.settings }, patches);
        return { settings: value.data, revision: `${value.revision}:${value.contentHash}` };
      }
      case 'image.listAvailableModels': return { models: await this.options.listAvailableModels() };
      case 'image.comfyCatalog': {
        const { data } = await this.settings.getRedactedSettings(), raw = await getComfyObjectInfo(data.comfyui, await this.credentials.getSecret(imageCredentialRef('comfyui')) ?? '', signal);
        const choices = (classes: string[], fields: string[]) => [...new Set(classes.flatMap(name => {
          const node = raw[name], input = node && typeof node === 'object' && 'input' in node ? node.input : undefined;
          const required = input && typeof input === 'object' && 'required' in input ? input.required : undefined;
          return fields.flatMap(field => { const value = required && typeof required === 'object' && !Array.isArray(required) && field in required ? Reflect.get(required, field) : undefined; return Array.isArray(value) && Array.isArray(value[0]) ? value[0].filter((item): item is string => typeof item === 'string') : []; });
        }))].sort();
        return { options: { checkpoints: choices(['CheckpointLoaderSimple', 'UNETLoader'], ['ckpt_name', 'unet_name']), vaes: choices(['VAELoader'], ['vae_name']), clips: choices(['CLIPLoader', 'DualCLIPLoader'], ['clip_name', 'clip_name1', 'clip_name2']), loras: choices(['LoraLoader', 'LoraLoaderModelOnly'], ['lora_name']), samplers: choices(['KSampler', 'KSamplerAdvanced'], ['sampler_name']), schedulers: choices(['KSampler', 'KSamplerAdvanced'], ['scheduler']) } };
      }
      case 'image.planMessage': return this.planMessage(rpc, rpc.instruction);
      case 'image.generateSlot': { const { data } = await this.settings.getRedactedSettings(); await this.generate(rpc, data); return { jobs: this.jobs.listJobs(rpc.sessionId) }; }
      case 'image.updateSlotPrompt': { const { data } = await this.settings.getRedactedSettings(); const { paragraph: _paragraph, ...args } = validateGenerateImageArgs({ prompt: rpc.prompt, characters: rpc.characters }, data.activeBackend, 'foreground'); const key = JSON.stringify([rpc.sessionId, rpc.messageId, rpc.candidateId, rpc.slotId]); this.cancelJob(key); this.tasks.delete(key); this.background(this.persistTasks(), rpc); return { slot: this.updateSlot(rpc, slot => { const { prompt: _prompt, negative: _negative, characters: _characters, error: _error, ...rest } = slot; return { ...rest, ...args, ...(rpc.negative !== undefined ? { negative: rpc.negative } : {}), status: rest.currentRenderId ? 'ready' : 'error' }; }) }; }
      case 'image.rewriteSlotPrompt': { const { data } = await this.settings.getRedactedSettings(); const args = await this.planner.rewriteSlotPrompt(await this.context(rpc, data, signal, { task: 'rewrite-slot', instruction: rpc.instruction, slot: this.slot(rpc) })); return this.handle({ ...rpc, ...args, negative: this.slot(rpc).negative, op: 'image.updateSlotPrompt' }, signal); }
      case 'image.selectSlotRender': return { slot: this.updateSlot(rpc, slot => { if (!slot.renders.some(value => value.renderId === rpc.renderId) || !this.gallery.getRenderMeta(rpc.renderId)) throw new ContractError('图片版本不存在', 'not-found'); return { ...slot, currentRenderId: rpc.renderId, status: 'ready' }; }) };
      case 'image.deleteSlot': { const key = JSON.stringify([rpc.sessionId, rpc.messageId, rpc.candidateId, rpc.slotId]); this.cancelJob(key); this.tasks.delete(key); this.background(this.persistTasks(), rpc); this.mutate(rpc, extra => { const identities = jsonObject(extra.airpImageCharacters ?? {}); delete identities[rpc.slotId]; return { ...extra, airpImages: jsonObject({ slots: this.slots(rpc).filter(value => value.id !== rpc.slotId) }).slots, airpImageCharacters: identities }; }); return { ok: true }; }
      case 'image.cancelJob': {
        const job = this.jobs.getJob(rpc.key);
        const ok = this.cancelJob(rpc.key);
        if (ok && job?.kind === 'plan') {
          const completedAt = Date.now(), plan = job.plan;
          let slotIds: string[] = [];
          try { slotIds = this.slots(job).slice(0, plan?.submittedImageCount ?? 0).map(slot => slot.id); }
          catch (missing) { if (!(missing instanceof ContractError) || missing.code !== 'not-found') throw missing; }
          this.recordPlanResult({
            sessionId: job.sessionId, messageId: job.messageId, candidateId: job.candidateId,
            key: job.key, slotIds, targetImageCount: plan!.targetImageCount, startedAt: job.startedAt, completedAt, elapsedMs: Math.max(0, completedAt - job.startedAt), outcome: 'cancelled',
            presetName: plan?.presetName, modelLabel: plan?.modelLabel, appearanceOps: plan?.appearanceOps,
            reasoningChars: plan?.reasoningChars, textChars: plan?.textChars,
            ...(plan?.reasoningTail ? { reasoningTail: plan.reasoningTail } : {}),
            ...(plan?.textTail ? { textTail: plan.textTail } : {}), ...(plan ? { events: [...plan.events] } : {}),
          });
          try {
            const previous = this.extra(job).airpImagePlan;
            if (previous && typeof previous === 'object' && !Array.isArray(previous) && typeof previous.version === 'string') {
              const version = previous.version;
              this.mutate(job, extra => ({ ...extra, airpImagePlan: { version, status: 'cancelled' } }));
            }
          } catch (missing) { if (!(missing instanceof ContractError) || missing.code !== 'not-found') throw missing; }
        } else if (ok && job?.slotId) this.updateSlot({ ...job, slotId: job.slotId }, slot => ({ ...slot, status: slot.currentRenderId ? 'ready' : 'error', error: '已取消' }));
        return { ok };
      }
      case 'image.runtimeStatus': return this.getRuntimeSnapshot(rpc.sessionId);
      case 'image.getRenderMeta': { const render = this.gallery.getRenderMeta(rpc.renderId); if (!render) throw new ContractError('图片不存在', 'not-found'); return { meta: render.meta }; }
      case 'image.listGallery': {
        const ids = rpc.sessionId ? new Set(this.storage.getMessagesForPrompt(rpc.sessionId).flatMap(message => message.role === 'assistant' ? message.candidates.flatMap(candidate => Array.isArray(candidate.extra?.airpImages) ? candidate.extra.airpImages.flatMap(value => validateIllustrationSlot(value).renders.map(render => render.renderId)) : []) : [])) : undefined;
        return { renders: this.gallery.listGallery({ characterId: rpc.characterId }).filter(value => !ids || value.sessionId === rpc.sessionId || ids.has(value.renderId)) };
      }
      case 'image.deleteGalleryRenders': { const deleted = rpc.renderIds.filter(id => this.gallery.getRenderMeta(id)); await this.gallery.deleteRenders(deleted); return { deleted }; }
      case 'image.listAppearances': { const layers = this.appearanceLayers(rpc.sessionId); layers.global = (await this.settings.getRedactedSettings()).data.globalAppearances; return layers; }
      case 'image.saveAppearance': {
        const entry: CharacterAppearanceEntry = { ...rpc.entry, scope: rpc.sessionId ? 'session' : 'global', locked: !rpc.sessionId, updatedAt: Date.now() };
        if (rpc.sessionId) { const { baseline } = this.appearanceLayers(rpc.sessionId); const names = new Set([entry.name, ...(entry.aliases ?? [])]); this.storage.transaction(() => { this.clearAppearanceDeltas(rpc.sessionId!, names); baseline.entries[entry.name] = entry; if (baseline.deletedNames) baseline.deletedNames = baseline.deletedNames.filter(name => !names.has(name)); this.storage.updateSessionCharTags(rpc.sessionId!, baseline); }); await this.options.onSessionMutated(rpc.sessionId); }
        else { const globalEntry = validateGlobalCharacterAppearanceEntry(entry); const current = await this.settings.getRedactedSettings(); await this.settings.saveSettings({ ...current, data: { ...current.data, globalAppearances: { ...current.data.globalAppearances, [entry.name]: globalEntry } } }); }
        return { entry };
      }
      case 'image.deleteAppearance': {
        if (rpc.scope === 'session') { if (!rpc.sessionId) throw new ContractError('会话外貌操作需要会话'); const { baseline } = this.appearanceLayers(rpc.sessionId); delete baseline.entries[rpc.name]; baseline.deletedNames = [...new Set([...(baseline.deletedNames ?? []), rpc.name])]; this.storage.updateSessionCharTags(rpc.sessionId, baseline); await this.options.onSessionMutated(rpc.sessionId); }
        else { const current = await this.settings.getRedactedSettings(); delete current.data.globalAppearances[rpc.name]; await this.settings.saveSettings(current); }
        return { ok: true };
      }
      case 'image.rollbackAppearance': { this.mutate(rpc, extra => { const delta = validateCharAppearanceFloorDelta(extra.airpCharChanges); if (!delta.ops[rpc.opIndex]) throw new ContractError('外貌操作不存在', 'not-found'); delta.ops.splice(rpc.opIndex, 1); return writeAppearanceDelta(extra, delta); }); return { ok: true }; }
      case 'image.promoteAppearance': {
        const current = await this.settings.getRedactedSettings(), layers = this.appearanceLayers(rpc.sessionId);
        const entries = Object.values(deriveAppearances(current.data.globalAppearances, layers.baseline, layers.deltas.map(value => value.delta)));
        const found = entries.find(value => value.name === rpc.name || value.aliases?.includes(rpc.name)); if (!found) throw new ContractError('角色外貌不存在', 'not-found');
        const entry = { ...found, scope: 'global' as const, enabled: true, locked: true, updatedAt: Date.now() }; current.data.globalAppearances[entry.name] = entry; await this.settings.saveSettings(current);
        const names = new Set([entry.name, ...(entry.aliases ?? [])]); this.storage.transaction(() => { this.clearAppearanceDeltas(rpc.sessionId, names); for (const [key, value] of Object.entries(layers.baseline.entries)) if (names.has(value.name) || names.has(key)) delete layers.baseline.entries[key]; if (layers.baseline.deletedNames) layers.baseline.deletedNames = layers.baseline.deletedNames.filter(name => !names.has(name)); this.storage.updateSessionCharTags(rpc.sessionId, layers.baseline); }); await this.options.onSessionMutated(rpc.sessionId); return { entry };
      }
      case 'image.listReferences': return { references: this.references.listReferences() };
      case 'image.deleteReference': await this.references.deleteReference(rpc.id); return { ok: true };
      case 'image.extractAppearanceFromReference': {
        const reference = this.references.getReference(rpc.referenceId), bytes = this.references.readReferenceBytes(rpc.referenceId);
        if (!reference || !bytes) throw new ContractError('参考图不存在', 'not-found');
        const { data } = await this.settings.getRedactedSettings();
        return { fields: await this.planner.extractAppearanceFromReference({ sessionId: 'reference:' + rpc.referenceId, selection: rpc.model ?? data.plannerModel ?? this.options.defaultSelection(), bytes, mediaType: reference.mediaType as SaveImageAttachment['mediaType'], name: rpc.name ?? reference.name, signal }) };
      }
    }
  }
  imageAsset(kind: 'reference' | 'vibe-thumb', id: string): { bytes: Uint8Array; mediaType: string } {
    assertSafeImageId(id);
    const bytes = kind === 'reference' ? this.references.readReferenceBytes(id) : readBytesMissing(join(this.storage.root, 'image-vibes', id + '.thumb.jpg'));
    if (!bytes) throw new ContractError('图片不存在', 'not-found');
    const mediaType = detectImageMediaType(bytes); if (!mediaType) throw new ContractError('图片格式无效');
    return { bytes, mediaType };
  }
  async upload(input: { kind: 'reference' | 'vibe-thumb'; id?: string; name: string; group: string; tags: string[]; bytes: Uint8Array }): Promise<unknown> {
    const mediaType = detectImageMediaType(input.bytes); if (!mediaType) throw new ContractError('图片格式无效');
    if (input.kind === 'reference') return this.references.saveReference({ ...input, mediaType });
    if (!input.id) throw new ContractError('图片上传需要标识'); assertSafeImageId(input.id);
    const directory = join(this.storage.root, 'image-vibes');
    await ensureImageDirectory(directory); await writeFileAtomic(join(directory, input.id + '.thumb.jpg'), input.bytes, { mode: 0o600 });
    return { id: input.id };
  }
  async initialize(): Promise<void> {
    let removed = false;
    for (const [key, task] of this.tasks) {
      try { this.slot(task.target); }
      catch (error) { if (!(error instanceof ContractError) || error.code !== 'not-found') throw error; this.tasks.delete(key); removed = true; }
    }
    await this.recoverPending();
    if (removed) await this.persistTasks();
  }
  async idle(): Promise<void> {
    while (this.operations.size) await Promise.allSettled([...this.operations]);
  }
  async close(): Promise<void> {
    this.shutdown.abort(); this.streamListeners.clear(); for (const job of this.jobs.listJobs()) this.cancelJob(job.key);
    await this.idle();
  }
}

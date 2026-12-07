import {
  ContractError,
  actionValue,
  arrayOf,
  assetKindValue,
  booleanValue,
  enumValue,
  jsonObject,
  jsonValue,
  literalValue,
  nullable,
  nonnegativeInteger,
  objectOf,
  objectValue,
  optional,
  revisionValue,
  stringValue,
  uuidValue,
  sessionIdValue,
  validateApiError,
  validateAssetData,
  validateBrowserView,
  validateGenerationFinish,
  validateSettingsData,
} from './model.js';
import { recordOf, validateModelSelection } from './model.js';
import type { ModelSelection } from './model.js';
import {
  imageBackendKindValue, validateImageSettingsData, validateCharacterAppearanceEntry,
} from '../images/index.js';
import type {
  CharacterAppearanceEntry, CharacterAppearanceFields, CharAppearanceFloorDelta, GalleryRenderRecord,
  GenerationMeta, GenerateImageArgs, IllustrationSlot, ImageBackendKind, ImageJobStatus, ImagePlanEvent,
  GlobalCharacterAppearanceEntry, ImageSettingsData, ReferenceImageEntry, SessionCharAppearanceBaseline,
} from '../images/index.js';
import { validateMvuRuntimeMetadata } from './model.js';
import type { SessionTurnOutlineEntry } from './turn-outline.js';
export type { SessionTurnOutlineEntry } from './turn-outline.js';
import type {
  ApiError,
  Asset,
  AssetData,
  AssetKind,
  AssetSummary,
  Attempt,
  BrowserView,
  EvaluationStamp,
  GenerationAction,
  GenerationFinish,
  JsonObject,
  Session,
  Message,
  SessionSummary,
  Settings,
  SettingsData,
  Validator,
  MvuRuntimeMetadata,
} from './model.js';
import { validateRuntimeSnapshot } from './message-runtime.js';
import type {
  MessageRuntimeRequest,
  MessageRuntimeResult,
  RuntimeHistoryPage,
  RuntimeSnapshot,
  WorldbookSource,
} from './message-runtime.js';
export type { WorldbookSource } from './message-runtime.js';
import { validateSession, validateMessage } from './message.js';
import { validateDisplayMessage } from './compat.js';
import type { CompileResult, DisplayMessage } from './compat.js';
import { validatePresetLabInput } from '../preset/preset-lab.js';
import { validateVariableQuery, validateVariableReplaceRequest, validateVariableUpdateRequest } from '../variables/variables.js';
import type {
  VariableQuery,
  VariableRead,
  VariableReplaceRequest,
  VariableUpdateRequest,
  VariableWriteResult,
} from '../variables/variables.js';
export type { VariableTarget } from '../variables/variables.js';
import { validateRegexSaveInput } from '../resources/regex-management.js';
import type { RegexCatalog, RegexSaveInput } from '../resources/regex-management.js';
import type { PresetLabInput, PresetLabResult } from '../preset/preset-lab.js';
import type { VariableRuntimeState } from './model.js';
import type { VariableDefinitionView } from '../variables/variable-definition-view.js';
export type ImageAuxiliaryPurpose = 'dsh-airp-image-plan' | 'dsh-airp-image-rewrite' | 'dsh-airp-image-appearance-extraction';
declare module '@deepseek-ai/dsh-llm' {
  interface LlmRequestPurposeMap {
    'dsh-airp-image-plan': unknown;
    'dsh-airp-image-rewrite': unknown;
    'dsh-airp-image-appearance-extraction': unknown;
  }
  interface MessageSourceMap {
    'dsh-airp-projection': { kind: 'dsh-airp-projection' };
    'dsh-airp-operation': {
      kind: 'dsh-airp-operation';
      requestId: string;
      action: GenerationAction;
      request: GenerateRequest;
    };
  }
}
export interface NativeMessageMarker {
  type: 'dsh-airp/message';
  sessionId: string;
  messageId: string;
  role: 'user' | 'assistant';
  text: string;
  reasoning: string;
  textHash?: string;
  reasoningHash?: string;
  time: number;
  turn: number;
  step: number;
  status: 'streaming' | 'settled' | 'interrupted';
  deleted: boolean;
  attemptId?: string;
  action?: GenerationAction;
  nativeAttemptId?: string;
  targetMessageId?: string;
  targetCandidateId?: string;
  settlement?: NativeGenerationSettlement;
}
export interface NativeProjectionRevision {
  type: 'dsh-airp/revision';
  sessionId: string;
  sessionRevision: number;
  globalsRevision: number;
}
export interface AttemptSummary {
  id: string;
  action: GenerationAction;
  status: Attempt['status'];
  input: string | null;
  createdAt: number;
  completedAt: number | null;
  turn: number | null;
  step: number | null;
  forwarded: boolean;
  messageCount: number;
  promptTokens: number | null;
  error: ApiError | null;
}
export interface AttemptRecordHeader extends Pick<Attempt, 'id' | 'sessionId' | 'status' | 'createdAt' | 'completedAt'> {
  forwarded: boolean | null;
}
export interface SentAttemptRecord extends Pick<Attempt, 'action' | 'effectiveCallConfig' | 'preparedMessages' | 'tokenCounts' | 'warnings' | 'error'> {
  kind: 'sent';
}
export interface WorldbookAttemptRecord extends Pick<Attempt, 'activatedWorldInfo'> {
  kind: 'worldbook';
  worldbooks: Attempt['resources']['worldbooks'];
  worldInfoSettings: SettingsData['worldInfo'];
}
export interface SessionWorldbook {
  id: string;
  name: string;
  sources: WorldbookSource[];
}
export const SESSION_WINDOW_LIMIT = 50;
export const SESSION_CANDIDATE_CACHE_LIMIT = 128;
export interface KnownCandidate {
  id: string;
  hash: string;
}
export type KnownMessage = Pick<Message, 'id' | 'revision'> & { candidates?: KnownCandidate[] };
export interface SessionWindowBase {
  sessionId: string;
  envelopeHash: string;
  runtimeHash?: string;
  messagesHash: string;
  displayHash: string;
  userStatesHash?: string;
  variableSourceHash?: string;
  variablesHash: string;
  globalsHash: string;
  turnOutlineHash?: string;
}
export interface SessionView {
  session: Session;
  messages: Message[];
  variables: JsonObject;
  mvu?: MvuRuntimeMetadata;
  hasMore: boolean;
  beforePosition: number | null;
  display: DisplayMessage[];
  globalsRevision: number;
  globals: JsonObject;
  warnings: string[];
  worldbooks: SessionWorldbook[];
  runtime?: RuntimeSnapshot;
  turnOutline?: SessionTurnOutlineEntry[];
}
export interface BootstrapResult {
  defaults: { characterId: string | null; presetId: string | null };
  assets: AssetSummary[];
  sessions: SessionSummary[];
  settings: Settings;
  globalsRevision: number;
  warnings: string[];
}
export interface SessionResourcesPatch {
  characterId?: string | null;
  worldbookIds?: string[];
}
export interface GenerateRequest {
  sessionId: string;
  expectedRevision: number;
  requestId: string;
  action: GenerationAction;
  input?: string;
  view: BrowserView;
}
export interface GenerationReceipt {
  duplicate?: true;
  attemptId: string;
  status: Attempt['status'];
}
export interface DuplicateGeneration extends GenerationReceipt {
  duplicate: true;
}
export interface GenerationStatus {
  status: Attempt['status'];
  candidateId: string | null;
  error: ApiError | null;
  nativeFailure: boolean;
  warnings: string[];
  text?: string;
}
export interface NativeGenerationSettlement extends Omit<GenerationStatus, 'status' | 'text'> {
  status: Exclude<GenerationStatus['status'], 'running'>;
  messageId: string | null;
  sessionRevision: number;
  globalsRevision: number;
}
export const validateNativeGenerationSettlement = objectOf<NativeGenerationSettlement>({
  status: enumValue(['completed', 'cancelled', 'error', 'interrupted']),
  messageId: nullable(uuidValue),
  candidateId: nullable(uuidValue),
  sessionRevision: revisionValue,
  globalsRevision: revisionValue,
  error: nullable(validateApiError),
  nativeFailure: booleanValue,
  warnings: arrayOf(stringValue),
});
export interface PreviewResult {
  compiled: CompileResult;
  messages: JsonObject[];
  warnings: string[];
  stamp: EvaluationStamp;
}
export interface CharacterVariablePreview {
  state: VariableRuntimeState;
  definition: VariableDefinitionView;
  sources: Array<{ id: string; name: string; entries: Array<{ key: string; title: string }> }>;
}
export interface ImageMessageTarget { sessionId: string; messageId: string; candidateId: string }
export interface ImageSlotTarget extends ImageMessageTarget { slotId: string }
export type ImagePlanOutcome = 'planned' | 'empty' | 'error' | 'cancelled';
export interface ImagePlanResult extends ImageMessageTarget {
  key: string;
  slotIds: string[];
  completedAt: number;
  startedAt?: number;
  elapsedMs?: number;
  outcome?: ImagePlanOutcome;
  presetName?: string;
  modelLabel?: string;
  appearanceOps?: number;
  reasoningChars?: number;
  textChars?: number;
  reasoningTail?: string;
  textTail?: string;
  events?: ImagePlanEvent[];
  error?: string;
}
export interface ImageRuntimeStatus {
  jobs: ImageJobStatus[];
  slots: Array<ImageMessageTarget & { sessionRevision: number; slots: IllustrationSlot[] }>;
  planResults: ImagePlanResult[];
}
export type ImageStreamEvent =
  | { type: 'snapshot'; status: ImageRuntimeStatus }
  | { type: 'job'; job: ImageJobStatus }
  | { type: 'job-removed'; key: string; sessionId: string }
  | { type: 'slots'; snapshot: ImageRuntimeStatus['slots'][number] }
  | { type: 'plan-result'; result: ImagePlanResult };
export interface AppearanceDelta { messageId: string; candidateId: string; delta: CharAppearanceFloorDelta }
export interface AppearanceLayers {
  global: Record<string, GlobalCharacterAppearanceEntry>;
  baseline: SessionCharAppearanceBaseline;
  deltas: AppearanceDelta[];
}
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
export interface RpcOperations extends ImageRpcOperations {
  messageRuntime: { request: MessageRuntimeRequest; result: MessageRuntimeResult };
  getRuntimeHistoryPage: {
    request: { sessionId: string; expectedRevision: number; beforePosition: number };
    result: RuntimeHistoryPage;
  };
  regexCatalog: { request: Record<never, never>; result: RegexCatalog };
  saveRegexes: { request: RegexSaveInput; result: RegexCatalog };
  presetLab: { request: PresetLabInput; result: PresetLabResult };
  bootstrap: { request: {}; result: BootstrapResult };
  listAssets: { request: { kind?: AssetKind; refresh?: boolean }; result: AssetSummary[] };
  getAsset: { request: { kind: AssetKind; id: string }; result: Asset };
  saveAsset: {
    request: {
      kind: AssetKind;
      id?: string;
      expectedRevision?: number;
      expectedContentHash?: string;
      name: string;
      data: AssetData;
    };
    result: Asset;
  };
  renameAsset: { request: { kind: AssetKind; id: string; expectedRevision: number; name: string }; result: AssetSummary };
  deleteAsset: {
    request: {
      kind: AssetKind;
      id: string;
      expectedRevision: number;
      deleteChats?: boolean;
      deleteImportedWorldbooks?: boolean;
    };
    result: { deleted: true };
  };
  duplicateAsset: { request: { kind: AssetKind; id: string }; result: Asset };
  listSessions: { request: {}; result: SessionSummary[] };
  getSession: { request: { sessionId: string }; result: SessionView };
  getMessagesPage: { request: { sessionId: string; beforePosition?: number; limit?: number }; result: SessionView };
  nativeOpen: { request: { sessionId: string }; result: { sessionId: string } };
  previewOpenings: {
    request: { characterId: string };
    result: { characterContentHash: string; openings: { index: number; text: string }[] };
  };
  createSession: {
    request: { characterId: string; presetId?: string; opening?: { index: number | null; characterContentHash: string } };
    result: SessionView;
  };
  forkSessionAtMessage: { request: { sessionId: string; messageId: string; expectedRevision: number }; result: SessionSummary };
  deleteSession: { request: { sessionId: string; expectedRevision: number }; result: { deleted: true } };
  updateSessionResources: {
    request: { sessionId: string; expectedRevision: number; resources: SessionResourcesPatch };
    result: SessionView;
  };
  editMessage: {
    request: { sessionId: string; expectedRevision: number; messageId: string; text: string };
    result: SessionView;
  };
  rollbackTo: { request: { sessionId: string; expectedRevision: number; messageId: string }; result: SessionView };
  selectVariant: {
    request: { sessionId: string; expectedRevision: number; messageId: string; variantId: string };
    result: SessionView;
  };
  saveSettings: {
    request: { expectedRevision: number; expectedContentHash: string; settings: SettingsData };
    result: Settings;
  };
  preview: {
    request: {
      sessionId: string;
      expectedRevision: number;
      action: GenerationAction;
      input?: string;
      view: BrowserView;
    };
    result: PreviewResult;
  };
  cancel: { request: { sessionId: string; attemptId: string }; result: { cancelled: boolean; revision: number } };
  getGenerationStatus: { request: { sessionId: string; attemptId: string; includeText?: boolean }; result: GenerationStatus };
  getAttempt: { request: { sessionId: string; attemptId?: string }; result: Attempt | null };
  getAttemptHeader: { request: { sessionId: string }; result: AttemptRecordHeader | null };
  getAttemptDetails: {
    request: { sessionId: string; attemptId: string; kind: 'sent' | 'worldbook' };
    result: SentAttemptRecord | WorldbookAttemptRecord;
  };
  listAttempts: { request: { sessionId: string }; result: AttemptSummary[] };
  'variables.previewOpening': {
    request: { id?: string; name: string; data: AssetData; openingId: string | null; sourceOnly?: boolean };
    result: VariableRuntimeState;
  };
  'variables.previewCharacter': {
    request: { id?: string; name: string; data: AssetData };
    result: CharacterVariablePreview;
  };
  'variables.get': { request: VariableQuery & { sessionId?: string }; result: VariableRead };
  'variables.update': { request: VariableUpdateRequest & { sessionId?: string }; result: VariableWriteResult };
  'variables.replace': { request: VariableReplaceRequest & { sessionId?: string }; result: VariableWriteResult };
}
export type RpcOperation = keyof RpcOperations;
type RpcInput<K extends RpcOperation> = RpcOperations[K]['request'] extends Record<string, never> ? { op: K } : { op: K } & RpcOperations[K]['request'];
export type RpcRequest = { [K in RpcOperation]: RpcInput<K> }[RpcOperation];
export type ApiResponse<T> = { ok: true; value: T } | { ok: false; error: ApiError };
export type GenerationEvent =
  | { type: 'started'; attemptId: string; revision: number }
  | { type: 'delta' | 'reasoning'; attemptId: string; text: string }
  | {
      type: 'settled';
      attemptId: string;
      status: Exclude<Attempt['status'], 'running'>;
      messageId: string | null;
      candidateId: string | null;
      view: SessionView;
    }
  | {
      type: 'completed';
      attemptId: string;
      revision: number;
      session: Session;
      messages: Message[];
      variables: JsonObject;
      mvu?: MvuRuntimeMetadata;
      hasMore: boolean;
      beforePosition: number | null;
      display: DisplayMessage[];
      finish: GenerationFinish;
    }
  | { type: 'cancelled'; attemptId: string; revision: number }
  | {
      type: 'error';
      attemptId?: string;
      code: ApiError['code'];
      message: string;
      revision?: number;
      nativeFailure?: boolean;
    };
export type ImportRequest = { kind: AssetKind; format: 'png' | 'json'; name?: string; filename?: string };
export interface ImportResult {
  assets: Asset[];
  warnings: string[];
}
export interface ExportRequest {
  kind: AssetKind;
  id: string;
  format: 'png' | 'json';
}
export const MAX_IMPORT_BYTES = 32 * 1024 * 1024;
export const COVER_THUMBNAIL_SIZES = [256, 384, 512, 768] as const;
export type CoverThumbnailSize = typeof COVER_THUMBNAIL_SIZES[number];
export const API_PATHS = {
  rpc: 'api/airp/rpc',
  generate: 'api/airp/generate',
  import: 'api/airp/import',
  export: 'api/airp/export',
  asset: 'api/airp/asset',
  cover: 'api/airp/cover',
  exportMany: 'api/airp/export-many',
  generatedImage: 'api/airp/generated-image',
  imageAsset: 'api/airp/image-asset',
  imageUpload: 'api/airp/image-upload',
  imageEvents: 'api/airp/image-events',
} as const;
export const validateSessionView = objectOf<SessionView>({
  session: validateSession,
  messages: arrayOf(validateMessage),
  variables: jsonObject,
  mvu: optional(validateMvuRuntimeMetadata),
  hasMore: booleanValue,
  beforePosition: nullable(nonnegativeInteger),
  display: arrayOf(validateDisplayMessage),
  globalsRevision: revisionValue,
  globals: value => {
    const parsed = jsonValue(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new ContractError('globals must be an object');
    return parsed;
  },
  warnings: arrayOf(stringValue),
  worldbooks: arrayOf(
    objectOf<SessionWorldbook>({
      id: uuidValue,
      name: stringValue,
      sources: arrayOf(
        enumValue([
          'session',
          'persona',
          'character-primary',
          'character-auxiliary',
          'character-settings',
          'preset',
          'global',
        ]),
      ),
    }),
  ),
  runtime: optional(validateRuntimeSnapshot),
  turnOutline: optional(
    arrayOf(
      objectOf<SessionTurnOutlineEntry>({
        turn: revisionValue,
        seq: nonnegativeInteger,
        anchorMessageId: uuidValue,
        prompt: stringValue,
        response: stringValue,
      }),
    ),
  ),
});
const validateSessionResourcesPatch = objectOf<SessionResourcesPatch>({
  characterId: optional(nullable(uuidValue)),
  worldbookIds: optional(arrayOf(uuidValue)),
});
export const validateGenerateRequest = objectOf<GenerateRequest>({
  sessionId: sessionIdValue,
  expectedRevision: revisionValue,
  requestId: uuidValue,
  action: actionValue,
  input: optional(stringValue),
  view: validateBrowserView,
});
const sessionCas = { sessionId: sessionIdValue, expectedRevision: revisionValue };
const messageCas = { ...sessionCas, messageId: uuidValue };
function candidateHash(value: unknown, path?: string): string {
  const hash = stringValue(value, path);
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new ContractError(`${path}: invalid candidate hash`);
  return hash;
}
export const validateWireHash = candidateHash;
export const validateKnownMessages = (value: unknown, path?: string): KnownMessage[] => {
  if (Array.isArray(value) && value.length > SESSION_WINDOW_LIMIT) throw new ContractError('已知消息超出分页大小');
  return arrayOf(objectOf<KnownMessage>({
    id: uuidValue,
    revision: revisionValue,
    candidates: optional((entries, entryPath) => {
      if (Array.isArray(entries) && entries.length > SESSION_CANDIDATE_CACHE_LIMIT) throw new ContractError('已知候选超出缓存大小');
      return arrayOf(objectOf<KnownCandidate>({ id: uuidValue, hash: candidateHash }))(entries, entryPath);
    }),
  }))(value, path);
};
export const validateSessionWindowBase = objectOf<SessionWindowBase>({
  sessionId: sessionIdValue,
  envelopeHash: candidateHash,
  runtimeHash: optional(candidateHash),
  messagesHash: candidateHash,
  displayHash: candidateHash,
  userStatesHash: optional(candidateHash),
  variableSourceHash: optional(candidateHash),
  variablesHash: candidateHash,
  globalsHash: candidateHash,
  turnOutlineHash: optional(candidateHash),
});
const imageMessageTarget = { sessionId: sessionIdValue, messageId: uuidValue, candidateId: uuidValue };
const imageSlotTarget = { ...imageMessageTarget, slotId: uuidValue };
const rpcValidators: { [K in RpcOperation]: Validator<RpcInput<K>> } = {
  'image.getSettings': objectOf({ op: literalValue('image.getSettings') }),
  'image.saveSettings': objectOf({ op: literalValue('image.saveSettings'), settings: validateImageSettingsData, expectedRevision: stringValue, secrets: optional(recordOf(stringValue)) }),
  'image.testChannel': objectOf({ op: literalValue('image.testChannel'), backend: imageBackendKindValue, channelId: optional(stringValue) }),
  'image.listAvailableModels': objectOf({ op: literalValue('image.listAvailableModels') }),
  'image.comfyCatalog': objectOf({ op: literalValue('image.comfyCatalog') }),
  'image.planMessage': objectOf({ op: literalValue('image.planMessage'), ...imageMessageTarget, instruction: optional(stringValue) }),
  'image.generateSlot': objectOf({ op: literalValue('image.generateSlot'), ...imageSlotTarget }),
  'image.updateSlotPrompt': objectOf({ op: literalValue('image.updateSlotPrompt'), ...imageSlotTarget, prompt: stringValue, negative: optional(stringValue), characters: optional(arrayOf(objectOf({ name: stringValue, prompt: stringValue }))), paragraph: optional(stringValue) }),
  'image.rewriteSlotPrompt': objectOf({ op: literalValue('image.rewriteSlotPrompt'), ...imageSlotTarget, instruction: optional(stringValue) }),
  'image.selectSlotRender': objectOf({ op: literalValue('image.selectSlotRender'), ...imageSlotTarget, renderId: uuidValue }),
  'image.deleteSlot': objectOf({ op: literalValue('image.deleteSlot'), ...imageSlotTarget }),
  'image.cancelJob': objectOf({ op: literalValue('image.cancelJob'), key: stringValue }),
  'image.runtimeStatus': objectOf({ op: literalValue('image.runtimeStatus'), sessionId: optional(sessionIdValue) }),
  'image.getRenderMeta': objectOf({ op: literalValue('image.getRenderMeta'), renderId: uuidValue }),
  'image.listGallery': objectOf({ op: literalValue('image.listGallery'), sessionId: optional(sessionIdValue), characterId: optional(uuidValue) }),
  'image.deleteGalleryRenders': objectOf({ op: literalValue('image.deleteGalleryRenders'), renderIds: arrayOf(uuidValue) }),
  'image.listAppearances': objectOf({ op: literalValue('image.listAppearances'), sessionId: sessionIdValue }),
  'image.saveAppearance': objectOf({ op: literalValue('image.saveAppearance'), sessionId: optional(sessionIdValue), entry: validateCharacterAppearanceEntry }),
  'image.deleteAppearance': objectOf({ op: literalValue('image.deleteAppearance'), sessionId: optional(sessionIdValue), scope: enumValue(['global', 'session'] as const), name: stringValue }),
  'image.rollbackAppearance': objectOf({ op: literalValue('image.rollbackAppearance'), ...imageMessageTarget, opIndex: nonnegativeInteger }),
  'image.promoteAppearance': objectOf({ op: literalValue('image.promoteAppearance'), sessionId: sessionIdValue, name: stringValue }),
  'image.listReferences': objectOf({ op: literalValue('image.listReferences') }),
  'image.deleteReference': objectOf({ op: literalValue('image.deleteReference'), id: uuidValue }),
  'image.extractAppearanceFromReference': objectOf({ op: literalValue('image.extractAppearanceFromReference'), referenceId: uuidValue, name: optional(stringValue), model: optional(validateModelSelection) }),
  messageRuntime: objectOf({
    op: literalValue('messageRuntime'),
    ...sessionCas,
    method: stringValue,
    args: jsonObject,
    responseMode: optional(literalValue('result')),
  }),
  getRuntimeHistoryPage: objectOf({ op: literalValue('getRuntimeHistoryPage'), ...sessionCas, beforePosition: nonnegativeInteger }),
  regexCatalog: objectOf({ op: literalValue('regexCatalog') }),
  saveRegexes: (value, path) => {
    const { op, ...input } = objectValue(value, path);
    if (op !== 'saveRegexes') throw new ContractError('invalid regex operation');
    return { op: 'saveRegexes', ...validateRegexSaveInput(input, path) };
  },
  presetLab: (value, path) => {
    const source = objectValue(value, path);
    const { op, ...input } = source;
    if (op !== 'presetLab') throw new ContractError('invalid preset lab operation');
    return { op: 'presetLab', ...validatePresetLabInput(input, path) };
  },
  bootstrap: objectOf({ op: literalValue('bootstrap') }),
  listAssets: objectOf({
    op: literalValue('listAssets'),
    kind: optional(assetKindValue),
    refresh: optional(booleanValue),
  }),
  getAsset: objectOf({ op: literalValue('getAsset'), kind: assetKindValue, id: uuidValue }),
  renameAsset: objectOf({ op: literalValue('renameAsset'), kind: assetKindValue, id: uuidValue, expectedRevision: revisionValue, name: stringValue }),
  saveAsset: objectOf({
    op: literalValue('saveAsset'),
    kind: assetKindValue,
    id: optional(uuidValue),
    expectedRevision: optional(revisionValue),
    expectedContentHash: optional(stringValue),
    name: stringValue,
    data: validateAssetData,
  }),
  deleteAsset: objectOf({
    op: literalValue('deleteAsset'),
    kind: assetKindValue,
    id: uuidValue,
    expectedRevision: revisionValue,
    deleteChats: optional(booleanValue),
    deleteImportedWorldbooks: optional(booleanValue),
  }),
  duplicateAsset: objectOf({ op: literalValue('duplicateAsset'), kind: assetKindValue, id: uuidValue }),
  listSessions: objectOf({ op: literalValue('listSessions') }),
  getSession: objectOf({
    op: literalValue('getSession'), sessionId: sessionIdValue,
  }),
  getMessagesPage: objectOf({
    op: literalValue('getMessagesPage'),
    sessionId: sessionIdValue,
    beforePosition: optional(nonnegativeInteger),
    limit: optional(nonnegativeInteger),
  }),
  nativeOpen: objectOf({ op: literalValue('nativeOpen'), sessionId: sessionIdValue }),
  previewOpenings: objectOf({ op: literalValue('previewOpenings'), characterId: uuidValue }),
  createSession: objectOf({
    op: literalValue('createSession'),
    characterId: uuidValue,
    presetId: optional(uuidValue),
    opening: optional(objectOf({ index: nullable(nonnegativeInteger), characterContentHash: validateWireHash })),
  }),
  forkSessionAtMessage: objectOf({ op: literalValue('forkSessionAtMessage'), ...messageCas }),
  deleteSession: objectOf({ op: literalValue('deleteSession'), ...sessionCas }),
  updateSessionResources: objectOf({
    op: literalValue('updateSessionResources'),
    ...sessionCas,
    resources: validateSessionResourcesPatch,
  }),
  editMessage: objectOf({ op: literalValue('editMessage'), ...messageCas, text: stringValue }),
  rollbackTo: objectOf({ op: literalValue('rollbackTo'), ...messageCas }),
  selectVariant: objectOf({ op: literalValue('selectVariant'), ...messageCas, variantId: uuidValue }),
  saveSettings: objectOf({
    op: literalValue('saveSettings'),
    expectedRevision: revisionValue,
    expectedContentHash: stringValue,
    settings: validateSettingsData,
  }),
  preview: objectOf({
    op: literalValue('preview'),
    ...sessionCas,
    action: actionValue,
    input: optional(stringValue),
    view: validateBrowserView,
  }),
  cancel: objectOf({ op: literalValue('cancel'), sessionId: sessionIdValue, attemptId: uuidValue }),
  getGenerationStatus: objectOf({ op: literalValue('getGenerationStatus'), sessionId: sessionIdValue, attemptId: uuidValue, includeText: optional(booleanValue) }),
  getAttempt: objectOf({ op: literalValue('getAttempt'), sessionId: sessionIdValue, attemptId: optional(uuidValue) }),
  getAttemptHeader: objectOf({ op: literalValue('getAttemptHeader'), sessionId: sessionIdValue }),
  getAttemptDetails: objectOf({
    op: literalValue('getAttemptDetails'), sessionId: sessionIdValue, attemptId: uuidValue, kind: enumValue(['sent', 'worldbook'] as const),
  }),
  listAttempts: objectOf({ op: literalValue('listAttempts'), sessionId: sessionIdValue }),
  'variables.previewOpening': objectOf({
    op: literalValue('variables.previewOpening'),
    id: optional(uuidValue),
    name: stringValue,
    data: validateAssetData,
    openingId: nullable(uuidValue),
    sourceOnly: optional(booleanValue),
  }),
  'variables.previewCharacter': objectOf({
    op: literalValue('variables.previewCharacter'),
    id: optional(uuidValue),
    name: stringValue,
    data: validateAssetData,
  }),
  'variables.get': (value, path) => variableRpc('variables.get', validateVariableQuery, value, path),
  'variables.update': (value, path) => variableRpc('variables.update', validateVariableUpdateRequest, value, path),
  'variables.replace': (value, path) => variableRpc('variables.replace', validateVariableReplaceRequest, value, path),
};
function variableRpc<K extends 'variables.get' | 'variables.update' | 'variables.replace'>(
  op: K,
  validate: Validator<RpcOperations[K]['request']>,
  value: unknown,
  path = 'variables',
): { op: K } & RpcOperations[K]['request'] {
  const source = objectValue(value, path);
  const { op: actualOp, sessionId, ...input } = source;
  if (actualOp !== op) throw new ContractError('无效的变量操作');
  const parsed = validate(input, path);
  if (sessionId === undefined && parsed.target.type !== 'global') throw new ContractError('会话变量需要 sessionId');
  return { op, ...parsed, ...(sessionId === undefined ? {} : { sessionId: sessionIdValue(sessionId) }) };
}
export const validateRpcRequest: Validator<RpcRequest> = (value, path = 'rpc') => {
  const source = objectValue(value, path);
  const op = stringValue(source.op, `${path}.op`);
  if (!Object.hasOwn(rpcValidators, op)) throw new ContractError(`${path}.op: unsupported operation`);
  const request = rpcValidators[op as RpcOperation](value, path);
  if (request.op === 'saveAsset') {
    if ((request.id === undefined) !== (request.expectedRevision === undefined))
      throw new ContractError(`${path}: updates require both id and expectedRevision`);
    if (!request.name.trim()) throw new ContractError(`${path}.name: cannot be empty`);
  }
  return request;
};
export const validateGenerationEvent: Validator<GenerationEvent> = (value, path = 'event') => {
  const source = objectValue(value, path);
  const type = stringValue(source.type, `${path}.type`);
  switch (type) {
    case 'started':
      return objectOf({ type: literalValue('started'), attemptId: uuidValue, revision: revisionValue })(value, path);
    case 'cancelled':
      return objectOf({ type: literalValue('cancelled'), attemptId: uuidValue, revision: revisionValue })(value, path);
    case 'settled':
      return objectOf({
        type: literalValue('settled'),
        attemptId: uuidValue,
        status: enumValue(['completed', 'cancelled', 'error', 'interrupted']),
        messageId: nullable(uuidValue),
        candidateId: nullable(uuidValue),
        view: validateSessionView,
      })(value, path);
    case 'delta':
    case 'reasoning':
      return objectOf({ type: literalValue(type), attemptId: uuidValue, text: stringValue })(value, path);
    case 'completed':
      return objectOf({
        type: literalValue('completed'),
        attemptId: uuidValue,
        revision: revisionValue,
        session: validateSession,
        messages: arrayOf(validateMessage),
        variables: jsonObject,
        mvu: optional(validateMvuRuntimeMetadata),
        hasMore: booleanValue,
        beforePosition: nullable(nonnegativeInteger),
        display: arrayOf(validateDisplayMessage),
        finish: validateGenerationFinish,
      })(value, path);
    case 'error': {
      const event = objectOf({
        type: literalValue('error'),
        attemptId: optional(uuidValue),
        code: stringValue,
        message: stringValue,
        revision: optional(revisionValue),
        nativeFailure: optional(booleanValue),
      })(value, path);
      const error = validateApiError({ code: event.code, message: event.message });
      return { ...event, code: error.code };
    }
    default:
      throw new ContractError(`${path}.type: unsupported generation event`);
  }
};
export const validateImportRequest: Validator<ImportRequest> = (value, path = 'import') => {
  const request = objectOf<ImportRequest>({
    kind: assetKindValue,
    format: enumValue(['png', 'json']),
    name: optional(stringValue),
    filename: optional(stringValue),
  })(value, path);
  validateExchangeFormat(request.kind, request.format);
  return request;
};
export const validateExportRequest: Validator<ExportRequest> = (value, path = 'export') => {
  const request = objectOf<ExportRequest>({ kind: assetKindValue, format: enumValue(['png', 'json']), id: uuidValue })(
    value,
    path,
  );
  validateExchangeFormat(request.kind, request.format);
  return request;
};
function validateExchangeFormat(kind: ImportRequest['kind'], format: ImportRequest['format']): void {
  if (kind !== 'character' && format !== 'json')
    throw new ContractError('Unsupported exchange format for this resource', 'unsupported-content');
}

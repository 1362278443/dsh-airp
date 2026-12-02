export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
export interface JsonObject {
  [key: string]: JsonValue;
}
/** Runtime bookkeeping is separate from every business variable namespace. */
export interface MvuRuntimeMetadata {
  schema?: JsonValue;
  display_data?: JsonValue;
  delta_data?: JsonValue;
  initialized_lorebooks?: JsonValue;
}
export interface VariableRuntimeState {
  values: JsonObject;
  mvu?: MvuRuntimeMetadata;
}
/** Internal compatibility metadata derived from original card scripts. */
export interface MvuSchemaScript {
  id: string;
  name: string;
  content: string;
}
export interface MvuCompatibility {
  schemaScripts: MvuSchemaScript[];
}
export function validateMvuCompatibility(value: unknown, path = 'mvu'): MvuCompatibility {
  return objectOf<MvuCompatibility>({
    schemaScripts: arrayOf(objectOf<MvuSchemaScript>({ id: stringValue, name: stringValue, content: stringValue })),
  })(value, path);
}
export type AssetKind = 'character' | 'worldbook' | 'preset' | 'persona';
export type MessageRole = 'user' | 'assistant' | 'system';
export type GenerationAction = 'normal' | 'regenerate' | 'candidate';
export type AttemptStatus = 'running' | 'completed' | 'cancelled' | 'error' | 'interrupted';
export interface VariableDefinition {
  formatVersion: 1;
  schema: JsonObject;
  initialValues?: JsonObject;
  rulesSource?: string;
  mvu?: MvuCompatibility;
}
export interface LocalState extends VariableRuntimeState {
  worldInfoTiming: JsonObject;
}
export interface ModelSelection {
  provider: string;
  model: string;
  reasoningEffort?: string;
}
export interface UnresolvedBinding {
  field: string;
  name: string;
  candidates: string[];
}
export interface AssetBindings {
  primaryWorldbookId: string | null;
  auxiliaryWorldbookIds: string[];
  personaWorldbookId: string | null;
  selectedOrder: number | null;
  unresolved: UnresolvedBinding[];
  /** Worldbooks created while importing this asset, not books later linked by hand. */
  importedWorldbookIds?: string[];
}
export interface AssetData {
  data: JsonObject;
  bindings: AssetBindings;
}
export interface Asset extends AssetData {
  id: string;
  kind: AssetKind;
  name: string;
  revision: number;
  image: string | null;
  contentHash: string;
}
export type AssetSummary = Pick<Asset, 'id' | 'kind' | 'name' | 'revision'> & { hasImage: boolean; createdAt?: number };
export interface Candidate {
  id: string;
  text: string;
  stateAfter: VariableRuntimeState;
  source: 'greeting' | 'model' | 'imported';
  createdAt: number;
  worldInfoTiming: JsonObject;
  openingId?: string;
  reasoning?: string;
  extra?: JsonObject;
  modelMessage?: JsonObject;
}
interface MessageBase {
  id: string;
  sessionId: string;
  position: number;
  revision: number;
  speaker: string;
}
export interface UserMessage extends MessageBase {
  role: 'user';
  text: string;
  sourceText?: string;
  extra: JsonObject;
}
export interface AssistantMessage extends MessageBase {
  role: 'assistant';
  candidates: Candidate[];
  selectedCandidateId: string;
}
export type Message = UserMessage | AssistantMessage;
export interface MessageIndex {
  id: string;
  position: number;
  revision: number;
  role: 'user' | 'assistant';
  speaker: string;
  selectedCandidateId: string | null;
}
export interface MessagePage {
  messages: Message[];
  hasMore: boolean;
  beforePosition: number | null;
}
export interface SnapshotSource {
  messageId: string;
  candidateId: string;
  position: number;
  messageRevision: number;
  state: VariableRuntimeState;
  worldInfoTiming: JsonObject;
}
export interface SessionInitialization {
  sharedSource: 'empty' | 'character' | 'worldbook';
  sharedState: VariableRuntimeState;
  openings: Array<{ id: string; initialOverrides?: JsonObject; mvuState?: VariableRuntimeState }>;
  openingId: string | null;
  stamp: EvaluationStamp;
}
export interface FrozenVariableConfig {
  variableDefinition: VariableDefinition;
  initialization: SessionInitialization;
}
export interface AuthorsNote {
  text: string;
  interval: number;
  depth: number;
  role: MessageRole;
  position: 'before' | 'after' | 'replace';
}
export interface SessionMetadata {
  title: string;
  worldbookIds: string[];
  legacy: JsonObject;
}
export interface SessionData {
  metadata: SessionMetadata;
  characterId: string | null;
  model: ModelSelection;
  createdAt: number;
  variableDefinition: VariableDefinition;
  initialization: SessionInitialization;
  forkedFrom?: { sessionId: string; messageId: string };
}
export interface Session extends SessionData {
  id: string;
  revision: number;
  activeAttemptId: string | null;
  updatedAt: number;
}
export interface SessionSummary {
  id: string;
  revision: number;
  title: string;
  characterId: string | null;
  updatedAt: number;
  activeAttemptId: string | null;
}
export interface WorldInfoSettings {
  depth: number;
  budgetPercent: number;
  budgetCap: number;
  recursive: boolean;
  maxRecursion: number;
  minActivations: number;
  minActivationsDepthMax: number;
  caseSensitive: boolean;
  matchWholeWords: boolean;
  useGroupScoring: boolean;
  characterStrategy: number;
  includeNames: boolean;
  overflowAlert: boolean;
}
export interface RegexRule {
  id: string;
  scriptName: string;
  findRegex: string;
  replaceString: string;
  trimStrings: string[];
  placement: number[];
  disabled: boolean;
  markdownOnly: boolean;
  promptOnly: boolean;
  runOnEdit: boolean;
  substituteRegex: number;
  minDepth: number | null;
  maxDepth: number | null;
  pluginOnly: boolean;
  extensions: JsonObject;
}
export interface CharacterOrganization {
  tags: string[];
  favorites: string[];
  characterTags: Record<string, string[]>;
}
export interface TextColorSettings {
  enabled: boolean;
  quoteColor: string;
}
export interface SettingsData {
  worldInfo: WorldInfoSettings;
  globalWorldbookIds: string[];
  characterWorldbookIds: Record<string, string[]>;
  defaultPersonaId: string | null;
  defaultPresetId: string | null;
  allowCharacterRegex: boolean;
  allowPresetRegex: boolean;
  globalRegex: RegexRule[];
  authorsNote: AuthorsNote;
  powerUser: JsonObject;
  customStoppingStrings: string;
  customStoppingStringsMacro: boolean;
  characterOrganization?: CharacterOrganization;
  textColors?: TextColorSettings;
}
export interface Settings {
  revision: number;
  data: SettingsData;
  contentHash: string;
}
export interface Globals {
  revision: number;
  values: JsonObject;
}
export interface EvaluationStamp {
  nowMs: number;
  randomSeed: string;
}
export interface BrowserView {
  isMobile: boolean;
  firstDisplayedMessageId: string | null;
  inputText: string;
}
export interface ChatML {
  role: MessageRole;
  content: string;
  name?: string;
}
export interface ResourceRevisions {
  assets: Record<string, number>;
  assetContentHashes: Record<string, string>;
  settings: number;
  settingsContentHash: string;
  globals: number;
  session: number;
}
export interface ResourceSnapshot {
  character: Asset;
  persona: Asset | null;
  preset: Asset;
  worldbooks: Asset[];
  settings: Settings;
}
export interface EffectiveCallConfig {
  provider: ModelSelection['provider'];
  model: string;
  reasoningEffort?: string;
  temperature?: number;
  maxTokens?: number;
  stop?: string[];
  contextTokens: number | null;
  unsupported: string[];
}
export interface GenerationFinish {
  kind: 'stop' | 'max-tokens' | 'error' | 'aborted' | 'tool-calls';
  detail: JsonObject;
}
export interface NativeAttemptLink {
  inputMessageId: string;
  inputMessage: JsonObject;
  markerMessageId: string;
  turn: number;
  step: number;
  /** First obsolete native turn; this attempt's turn remains visible. */
  supersededTurnStart?: number;
  attemptId: string | null;
  assistantMessageId: string | null;
  settlementSeq: number | null;
  assistantMessageIds?: string[];
  eventType: 'assistant/message' | 'assistant/attempt' | null;
  forwarded: boolean;
  request: JsonObject | null;
  canonicalMessageId: string | null;
  canonicalVariantId: string | null;
  settlementStamp?: EvaluationStamp;
}
export interface AttemptData {
  action: GenerationAction;
  input: string | null;
  view: BrowserView;
  targetMessageId: string | null;
  targetVariantId: string | null;
  baseRevision: number;
  startedRevision: number;
  preparedChatML: ChatML[];
  preparedMessages: JsonObject[];
  effectiveCallConfig: EffectiveCallConfig;
  workingState: LocalState;
  variableSuccessCount?: number;
  execution?: JsonObject;
  resources: ResourceSnapshot;
  revisions: ResourceRevisions;
  stamp: EvaluationStamp;
  tokenCounts: JsonObject;
  activatedWorldInfo: JsonObject[];
  warnings: string[];
  rawReply: JsonObject | null;
  partial: string;
  reasoning: string;
  usage: JsonObject | null;
  finish: GenerationFinish | null;
  error: ApiError | null;
  native?: NativeAttemptLink;
  spresetRequest?: JsonObject;
  spresetToolCalls?: { id: string; name: string; arguments: string }[];
  outputTransformed?: boolean;
  createdAt: number;
  completedAt: number | null;
}
export interface ProjectionAttempt {
  id: string;
  status: AttemptStatus;
  action: GenerationAction;
  targetMessageId: string | null;
  createdAt: number;
  native: Pick<
    NativeAttemptLink,
    | 'inputMessageId'
    | 'markerMessageId'
    | 'turn'
    | 'step'
    | 'supersededTurnStart'
    | 'attemptId'
    | 'assistantMessageId'
    | 'assistantMessageIds'
    | 'settlementSeq'
    | 'canonicalMessageId'
    | 'canonicalVariantId'
  > | null;
}
export interface Attempt extends AttemptData {
  id: string;
  sessionId: string;
  status: AttemptStatus;
}
export type ErrorCode =
  | 'no-snapshot'
  | 'invalid-request'
  | 'invalid-import'
  | 'invalid-preset'
  | 'empty-input'
  | 'unsupported-content'
  | 'not-found'
  | 'revision-conflict'
  | 'request-id-conflict'
  | 'following-messages-exist'
  | 'busy'
  | 'asset-in-use'
  | 'payload-too-large'
  | 'tokenizer-unavailable'
  | 'context-overflow'
  | 'storage-error'
  | 'recovery-blocked'
  | 'run-owned-by-other-process'
  | 'worker-error'
  | 'timeout'
  | 'cancelled'
  | 'model-unavailable'
  | 'model-error'
  | 'authentication-required'
  | 'quota-exceeded';
export interface ApiError {
  code: ErrorCode;
  message: string;
  actualRevision?: number;
}
export class ContractError extends Error {
  readonly code: ErrorCode;
  constructor(message: string, code: ErrorCode = 'invalid-request') {
    super(message);
    this.name = 'ContractError';
    this.code = code;
  }
}
export type Validator<T> = (value: unknown, path?: string) => T;
export const stringValue: Validator<string> = (value, path = 'value') => {
  if (typeof value !== 'string') throw new ContractError(`${path}: expected string`);
  return value;
};
export const booleanValue: Validator<boolean> = (value, path = 'value') => {
  if (typeof value !== 'boolean') throw new ContractError(`${path}: expected boolean`);
  return value;
};
export const numberValue: Validator<number> = (value, path = 'value') => {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new ContractError(`${path}: expected finite number`);
  return value;
};
export const nonnegativeInteger: Validator<number> = (value, path = 'value') => {
  const n = numberValue(value, path);
  if (!Number.isSafeInteger(n) || n < 0) throw new ContractError(`${path}: expected nonnegative safe integer`);
  return n;
};
export const revisionValue: Validator<number> = (value, path = 'revision') => {
  const n = nonnegativeInteger(value, path);
  if (n === 0) throw new ContractError(`${path}: revision starts at 1`);
  return n;
};
export const uuidValue: Validator<string> = (value, path = 'id') => {
  const id = stringValue(value, path);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id))
    throw new ContractError(`${path}: expected canonical UUID`);
  return id;
};
export const sessionIdValue: Validator<string> = (value, path = 'sessionId') => {
  const id = stringValue(value, path);
  uuidValue(id.startsWith('session-') ? id.slice(8) : id, path);
  return id;
};
export function literalValue<const T extends string | number | boolean>(literal: T): Validator<T> {
  return (value, path = 'value') => {
    if (value !== literal) throw new ContractError(`${path}: expected ${literal}`);
    return literal;
  };
}
export function enumValue<const T extends string>(values: readonly T[]): Validator<T> {
  return (value, path = 'value') => {
    if (typeof value !== 'string' || !values.includes(value as T))
      throw new ContractError(`${path}: unsupported value`);
    return value as T;
  };
}
export function nullable<T>(validate: Validator<T>): Validator<T | null> {
  return (value, path) => (value === null ? null : validate(value, path));
}
export function optional<T>(validate: Validator<T>): Validator<T | undefined> {
  return (value, path) => (value === undefined ? undefined : validate(value, path));
}
export function arrayOf<T>(validate: Validator<T>): Validator<T[]> {
  return (value, path = 'value') => {
    if (!Array.isArray(value)) throw new ContractError(`${path}: expected array`);
    return value.map((item: unknown, i: number) => validate(item, `${path}[${i}]`));
  };
}
export function recordOf<T>(validate: Validator<T>): Validator<Record<string, T>> {
  return (value, path = 'value') => {
    const source = objectValue(value, path);
    const result: Record<string, T> = {};
    for (const [key, item] of Object.entries(source))
      Object.defineProperty(result, key, {
        value: validate(item, `${path}.${key}`),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    return result;
  };
}
export const objectValue: Validator<Record<string, unknown>> = (value, path = 'value') => {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value) as object | null)
  )
    throw new ContractError(`${path}: expected plain object`);
  return value as Record<string, unknown>;
};
export function objectOf<T>(fields: { [K in keyof T]-?: Validator<T[K]> }): Validator<T> {
  return (value, path = 'value') => {
    const source = objectValue(value, path);
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(source))
      if (!Object.hasOwn(fields, key)) throw new ContractError(`${path}.${key}: unexpected field`);
    for (const key of Object.keys(fields) as (keyof T & string)[]) {
      const item = fields[key](source[key], `${path}.${key}`);
      if (item !== undefined)
        Object.defineProperty(result, key, { value: item, enumerable: true, writable: true, configurable: true });
    }
    return result as T;
  };
}
export const jsonValue: Validator<JsonValue> = (value, path = 'value') => {
  const ancestors = new Set<object>();
  function visit(item: unknown, name = 'value'): JsonValue {
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return item;
    if (typeof item === 'number') return numberValue(item, name);
    if (typeof item !== 'object' || ancestors.has(item)) throw new ContractError(`${name}: expected acyclic JSON`);
    ancestors.add(item);
    try {
      if (Array.isArray(item)) return item.map((child: unknown, index: number) => visit(child, `${name}[${index}]`));
      return recordOf<JsonValue>(visit)(item, name);
    } finally {
      ancestors.delete(item);
    }
  }
  return visit(value, path);
};
export const jsonObject: Validator<JsonObject> = (value, path = 'value') => {
  objectValue(value, path);
  return jsonValue(value, path) as JsonObject;
};
export const validateMvuRuntimeMetadata = objectOf<MvuRuntimeMetadata>({
  schema: optional(jsonValue),
  display_data: optional(jsonValue),
  delta_data: optional(jsonValue),
  initialized_lorebooks: optional(jsonValue),
});
export const validateVariableRuntimeState = objectOf<VariableRuntimeState>({
  values: jsonObject,
  mvu: optional(validateMvuRuntimeMetadata),
});
export const assetKindValue = enumValue<AssetKind>(['character', 'worldbook', 'preset', 'persona']);
export const roleValue = enumValue<MessageRole>(['user', 'assistant', 'system']);
export const actionValue = enumValue<GenerationAction>(['normal', 'regenerate', 'candidate']);
export const validateLocalState = objectOf<LocalState>({
  values: jsonObject,
  mvu: optional(validateMvuRuntimeMetadata),
  worldInfoTiming: jsonObject,
});
export const validateModelSelection = objectOf<ModelSelection>({
  provider: stringValue,
  model: stringValue,
  reasoningEffort: optional(stringValue),
});
export const validateBrowserView = objectOf<BrowserView>({
  isMobile: booleanValue,
  firstDisplayedMessageId: nullable(uuidValue),
  inputText: stringValue,
});
export const validateEvaluationStamp = objectOf<EvaluationStamp>({
  nowMs: nonnegativeInteger,
  randomSeed: stringValue,
});
export const validateAuthorsNote = objectOf<AuthorsNote>({
  text: stringValue,
  interval: nonnegativeInteger,
  depth: nonnegativeInteger,
  role: roleValue,
  position: enumValue(['before', 'after', 'replace']),
});
export const validateAssetBindings = objectOf<AssetBindings>({
  primaryWorldbookId: nullable(uuidValue),
  auxiliaryWorldbookIds: arrayOf(uuidValue),
  personaWorldbookId: nullable(uuidValue),
  selectedOrder: nullable(nonnegativeInteger),
  unresolved: arrayOf(
    objectOf<UnresolvedBinding>({ field: stringValue, name: stringValue, candidates: arrayOf(uuidValue) }),
  ),
  importedWorldbookIds: optional(arrayOf(uuidValue)),
});
export const validateAssetData = objectOf<AssetData>({ data: jsonObject, bindings: validateAssetBindings });
export const validateAsset = objectOf<Asset>({
  id: uuidValue,
  kind: assetKindValue,
  name: stringValue,
  revision: revisionValue,
  data: jsonObject,
  bindings: validateAssetBindings,
  image: nullable(stringValue),
  contentHash: stringValue,
});
export const validateSessionMetadata = objectOf<SessionMetadata>({
  title: stringValue,
  worldbookIds: arrayOf(uuidValue),
  legacy: jsonObject,
});
const regexDepth: Validator<number> = (value, path) => {
  const n = numberValue(value, path);
  if (!Number.isSafeInteger(n) || n < -1) throw new ContractError(`${path}: expected integer >= -1`);
  return n;
};
const regexFields = {
  id: stringValue,
  scriptName: stringValue,
  findRegex: stringValue,
  replaceString: stringValue,
  trimStrings: arrayOf(stringValue),
  placement: arrayOf(nonnegativeInteger),
  disabled: booleanValue,
  markdownOnly: booleanValue,
  promptOnly: booleanValue,
  runOnEdit: booleanValue,
  substituteRegex: nonnegativeInteger,
  minDepth: nullable(regexDepth),
  maxDepth: nullable(regexDepth),
  pluginOnly: booleanValue,
  extensions: jsonObject,
};
/** Tavern extensions on rules must survive a move through global settings. */
export const validateRegexRule: Validator<RegexRule> = (value, path) => {
  const raw = jsonObject(value, path),
    known = Object.fromEntries(Object.keys(regexFields).map(key => [key, raw[key]]));
  return { ...raw, ...objectOf<RegexRule>(regexFields)(known, path) };
};
export const validateWorldInfoSettings = objectOf<WorldInfoSettings>({
  depth: nonnegativeInteger,
  budgetPercent: numberValue,
  budgetCap: nonnegativeInteger,
  recursive: booleanValue,
  maxRecursion: nonnegativeInteger,
  minActivations: nonnegativeInteger,
  minActivationsDepthMax: nonnegativeInteger,
  caseSensitive: booleanValue,
  matchWholeWords: booleanValue,
  useGroupScoring: booleanValue,
  characterStrategy: nonnegativeInteger,
  includeNames: booleanValue,
  overflowAlert: booleanValue,
});
const characterTagValue: Validator<string> = (value, path = 'tag') => {
  const text = stringValue(value, path).trim();
  if (!text || text.length > 40) throw new ContractError(`${path}: expected 1..40 character tag`);
  return text;
};
const cssColorOrEmptyValue: Validator<string> = (value, path = 'color') => {
  const text = stringValue(value, path).trim();
  if (!text) return '';
  if (text.length > 64 || !/^[#(),.\s%a-zA-Z0-9/_-]+$/.test(text))
    throw new ContractError(`${path}: invalid CSS color`);
  return text;
};
export const validateCharacterOrganization = objectOf<CharacterOrganization>({
  tags: arrayOf(characterTagValue),
  favorites: arrayOf(uuidValue),
  characterTags: recordOf(arrayOf(characterTagValue)),
});
export const validateTextColorSettings = objectOf<TextColorSettings>({
  enabled: booleanValue,
  quoteColor: cssColorOrEmptyValue,
});
export const validateSettingsData = objectOf<SettingsData>({
  worldInfo: validateWorldInfoSettings,
  globalWorldbookIds: arrayOf(uuidValue),
  characterWorldbookIds: recordOf(arrayOf(uuidValue)),
  defaultPersonaId: nullable(uuidValue),
  defaultPresetId: nullable(uuidValue),
  allowCharacterRegex: booleanValue,
  allowPresetRegex: booleanValue,
  globalRegex: arrayOf(validateRegexRule),
  authorsNote: validateAuthorsNote,
  powerUser: jsonObject,
  customStoppingStrings: stringValue,
  customStoppingStringsMacro: booleanValue,
  characterOrganization: optional(validateCharacterOrganization),
  textColors: optional(validateTextColorSettings),
});
export const validateSettings = objectOf<Settings>({
  revision: revisionValue,
  data: validateSettingsData,
  contentHash: stringValue,
});
export const validateGlobals = objectOf<Globals>({ revision: revisionValue, values: jsonObject });
export const validateChatML = objectOf<ChatML>({ role: roleValue, content: stringValue, name: optional(stringValue) });
export const validateResourceRevisions = objectOf<ResourceRevisions>({
  assets: recordOf(revisionValue),
  assetContentHashes: recordOf(stringValue),
  settings: revisionValue,
  settingsContentHash: stringValue,
  globals: revisionValue,
  session: revisionValue,
});
export const validateResourceSnapshot = objectOf<ResourceSnapshot>({
  character: validateAsset,
  persona: nullable(validateAsset),
  preset: validateAsset,
  worldbooks: arrayOf(validateAsset),
  settings: validateSettings,
});
export const validateEffectiveCallConfig = objectOf<EffectiveCallConfig>({
  provider: stringValue,
  model: stringValue,
  reasoningEffort: optional(stringValue),
  temperature: optional(numberValue),
  maxTokens: optional(revisionValue),
  stop: optional(arrayOf(stringValue)),
  contextTokens: nullable(revisionValue),
  unsupported: arrayOf(stringValue),
});
export const validateGenerationFinish = objectOf<GenerationFinish>({
  kind: enumValue(['stop', 'max-tokens', 'error', 'aborted', 'tool-calls']),
  detail: jsonObject,
});
export const errorCodeValue = enumValue<ErrorCode>([
  'no-snapshot',
  'invalid-request',
  'invalid-import',
  'invalid-preset',
  'empty-input',
  'unsupported-content',
  'not-found',
  'revision-conflict',
  'request-id-conflict',
  'following-messages-exist',
  'busy',
  'asset-in-use',
  'payload-too-large',
  'tokenizer-unavailable',
  'context-overflow',
  'storage-error',
  'recovery-blocked',
  'run-owned-by-other-process',
  'worker-error',
  'timeout',
  'cancelled',
  'model-unavailable',
  'model-error',
  'authentication-required',
  'quota-exceeded',
]);
export const validateApiError = objectOf<ApiError>({
  code: errorCodeValue,
  message: stringValue,
  actualRevision: optional(revisionValue),
});
export const validateNativeAttemptLink = objectOf<NativeAttemptLink>({
  inputMessageId: stringValue,
  inputMessage: jsonObject,
  markerMessageId: uuidValue,
  turn: revisionValue,
  step: revisionValue,
  supersededTurnStart: optional(revisionValue),
  attemptId: nullable(stringValue),
  assistantMessageId: nullable(stringValue),
  assistantMessageIds: optional(arrayOf(stringValue)),
  settlementSeq: nullable(revisionValue),
  eventType: nullable(enumValue(['assistant/message', 'assistant/attempt'])),
  forwarded: booleanValue,
  request: nullable(jsonObject),
  canonicalMessageId: nullable(uuidValue),
  canonicalVariantId: nullable(uuidValue),
  settlementStamp: optional(validateEvaluationStamp),
});
const attemptFields = {
  action: actionValue,
  input: nullable(stringValue),
  view: validateBrowserView,
  targetMessageId: nullable(uuidValue),
  targetVariantId: nullable(uuidValue),
  baseRevision: revisionValue,
  startedRevision: revisionValue,
  preparedChatML: arrayOf(validateChatML),
  preparedMessages: arrayOf(jsonObject),
  effectiveCallConfig: validateEffectiveCallConfig,
  workingState: validateLocalState,
  variableSuccessCount: optional(nonnegativeInteger),
  execution: optional(jsonObject),
  resources: validateResourceSnapshot,
  revisions: validateResourceRevisions,
  stamp: validateEvaluationStamp,
  tokenCounts: jsonObject,
  activatedWorldInfo: arrayOf(jsonObject),
  warnings: arrayOf(stringValue),
  rawReply: nullable(jsonObject),
  partial: stringValue,
  reasoning: stringValue,
  usage: nullable(jsonObject),
  finish: nullable(validateGenerationFinish),
  error: nullable(validateApiError),
  native: optional(validateNativeAttemptLink),
  spresetRequest: optional(jsonObject),
  spresetToolCalls: optional(arrayOf(objectOf({ id: stringValue, name: stringValue, arguments: stringValue }))),
  outputTransformed: optional(booleanValue),
  createdAt: nonnegativeInteger,
  completedAt: nullable(nonnegativeInteger),
};
export const validateAttemptData = objectOf<AttemptData>(attemptFields);
export const validateAttempt = objectOf<Attempt>({
  id: uuidValue,
  sessionId: sessionIdValue,
  status: enumValue(['running', 'completed', 'cancelled', 'error', 'interrupted']),
  ...attemptFields,
});

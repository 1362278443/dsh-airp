import { validateMvuEvaluationInput, validateMvuEvaluationResult } from '../mvu/mvu.js';
import type { MvuEvaluationInput, MvuEvaluationResult } from '../mvu/mvu.js';
import { validateVariableWorkerInput, validateVariableWorkerResult } from '../variables/variables.js';
import type { VariableWorkerInput, VariableWorkerResult, VariableActor } from '../variables/variables.js';
import { validateTemplateVariableState, validateTemplateVariableMessage, validateScriptResourceWrite } from '../variables/script-variable-context.js';
import type { TemplateVariableState, TemplateVariableMessage, TemplateVariableContext, ScriptResourceWrite } from '../variables/script-variable-context.js';
import { validateSPresetPrepared, validateSPresetOutputInput, validateSPresetOutputResult } from '../preset/spreset.js';
import type { SPresetPrepared, SPresetOutputInput, SPresetOutputResult } from '../preset/spreset.js';
import { validatePresetLabInput, validatePresetLabResult } from '../preset/preset-lab.js';
import type { PresetLabInput, PresetLabResult } from '../preset/preset-lab.js';
import {
  actionValue,
  arrayOf,
  booleanValue,
  enumValue,
  jsonObject,
  nonnegativeInteger,
  nullable,
  objectOf,
  optional,
  recordOf,
  revisionValue,
  roleValue,
  stringValue,
  uuidValue,
  sessionIdValue,
  validateApiError,
  validateBrowserView,
  validateChatML,
  validateEvaluationStamp,
  validateLocalState,
  validateResourceSnapshot,
  validateAsset,
  validateSettings,
  validateSessionMetadata,
  validateModelSelection,
  validateVariableRuntimeState,
  validateMvuRuntimeMetadata,
  ContractError,
} from './model.js';
import type {
  ApiError,
  BrowserView,
  ChatML,
  EvaluationStamp,
  GenerationAction,
  JsonObject,
  JsonValue,
  LocalState,
  MessageRole,
  ResourceSnapshot,
  SessionMetadata,
  ModelSelection,
  Validator,
  VariableRuntimeState,
  MvuRuntimeMetadata,
} from './model.js';
import type { FrozenVariableConfig } from './model.js';
import { validateFrozenVariableConfig } from './message.js';
import type { IllustrationSlot } from '../images/types.js';
export interface ActiveMessage {
  id: string;
  role: MessageRole;
  speaker: string;
  text: string;
  legacyExtra: JsonObject;
  position?: number;
  candidateId?: string;
  candidateVariables?: Array<{ id: string; values: JsonObject; mvu?: MvuRuntimeMetadata }>;
  variantIndex?: number;
  variantCount?: number;
  createdAt?: number;
  variables?: JsonObject;
  mvu?: MvuRuntimeMetadata;
  depth?: number;
}
/** Resource data are immutable-by-contract snapshots; adapters normalize exchange fields once. */
export interface CompileInput {
  sessionId: string;
  sessionRevision?: number;
  globalsRevision?: number;
  messageRevisions?: JsonObject;
  model?: ModelSelection;
  variableConfiguration?: FrozenVariableConfig;
  templateState?: TemplateVariableState;
  targetMessageId?: string;
  targetCandidateId?: string;
  dynamicMarkers?: Record<string, string>;
  imageMacros?: Record<string, string | number | boolean>;
  /** Process the raw image story with prompt regexes before formatting paragraph identifiers. */
  imageTargetStory?: {
    task: 'background-plan' | 'rewrite-slot';
    text: string;
    slot?: Pick<IllustrationSlot, 'prompt' | 'negative' | 'characters'>;
  };
  worldInfoScanText?: string[];
  messages: ActiveMessage[];
  metadata: SessionMetadata;
  state: LocalState;
  globals: JsonObject;
  character: ResourceSnapshot['character'];
  persona: ResourceSnapshot['persona'];
  preset: ResourceSnapshot['preset'];
  regexPreset?: ResourceSnapshot['regexPreset'];
  worldbooks: ResourceSnapshot['worldbooks'];
  settings: ResourceSnapshot['settings'];
  /** Output reserve follows DSH's request cap; zero means the provider controls output length. */
  action: GenerationAction;
  budget: { contextTokens: number; outputTokens: number };
  view: BrowserView;
}
export interface CompileResult {
  spreset?: SPresetPrepared;
  imageTargetStory?: string;
  chatml: ChatML[];
  nextState: LocalState;
  nextGlobals: JsonObject;
  templateState?: TemplateVariableState;
  variableSuccessCount?: number;
  resourceWrites?: ScriptResourceWrite[];
  resourceSuccessCount?: number;
  tokenCounts: JsonObject;
  activatedWorldInfo: JsonObject[];
  warnings: string[];
}
export interface MessageInput {
  text: string;
  reasoning?: string;
  role: MessageRole;
  mode: 'accept' | 'edit';
  canonicalInput?: boolean;
  variableConfiguration?: FrozenVariableConfig;
  variableActor?: VariableActor;
  templateState?: TemplateVariableState;
  targetMessageId?: string;
  targetCandidateId?: string;
  state: LocalState;
  globals: JsonObject;
  resources: ResourceSnapshot;
  view: BrowserView;
  sessionId?: string;
  messages?: ActiveMessage[];
  metadata?: SessionMetadata;
  deferMvu?: boolean;
  skipTemplate?: boolean;
}
export interface ProcessedMessage {
  text: string;
  reasoning?: string;
  nextState: LocalState;
  nextGlobals: JsonObject;
  templateState?: TemplateVariableState;
  variableSuccessCount?: number;
  resourceWrites?: ScriptResourceWrite[];
  resourceSuccessCount?: number;
  warnings: string[];
  mvuSource?: string;
}
export interface DisplayInput {
  messages: ActiveMessage[];
  variableMessages?: TemplateVariableMessage[];
  variableConfiguration?: FrozenVariableConfig;
  state: LocalState;
  globals: JsonObject;
  resources: ResourceSnapshot;
  view: BrowserView;
  sessionId?: string;
  metadata?: SessionMetadata;
}
export interface InitialVariablesInput {
  resources: ResourceSnapshot;
  globals: JsonObject;
  metadata: SessionMetadata;
}
export interface InitialVariablesResult {
  found: boolean;
  state: VariableRuntimeState;
  openings?: VariableRuntimeState[];
}
export interface DisplayMessage {
  messageId: string;
  text: string;
  reasoning?: string;
  warnings?: string[];
}
export function rawDisplayMessage(message: ActiveMessage): DisplayMessage {
  const reasoning = message.legacyExtra.reasoning;
  return { messageId: message.id, text: message.text, ...(typeof reasoning === 'string' ? { reasoning } : {}) };
}
/** Constructed only in the worker; never transmitted or backed by database callbacks. */
export type TemplateRenderer = (text: string, env: EvaluationEnv, readOnly?: boolean) => string;
export interface EvaluationEnv {
  stamp: EvaluationStamp;
  random(): number;
  state: LocalState;
  globals: JsonObject;
  templateContext?: TemplateVariableContext;
  bindVariables?(env: EvaluationEnv): void;
  getVariable(scope: 'local' | 'global', name: string): JsonValue | undefined;
  setVariable(scope: 'local' | 'global', name: string, value: JsonValue): void;
  deleteVariable(scope: 'local' | 'global', name: string): void;
}
export interface CompatOperations {
  warmTokenizer: { input: null; result: null };
  initialization: { input: InitialVariablesInput; result: InitialVariablesResult };
  variables: { input: VariableWorkerInput; result: VariableWorkerResult };
  mvu: { input: MvuEvaluationInput; result: MvuEvaluationResult };
  lab: { input: PresetLabInput; result: PresetLabResult };
  compile: { input: CompileInput; result: CompileResult };
  output: { input: SPresetOutputInput; result: SPresetOutputResult };
  process: { input: MessageInput; result: ProcessedMessage };
  display: { input: DisplayInput; result: DisplayMessage[] };
}
export type CompatOperation = keyof CompatOperations;
export type WorkerRequest = {
  [K in CompatOperation]: { id: string; op: K; input: CompatOperations[K]['input']; stamp: EvaluationStamp };
}[CompatOperation];
export type WorkerResponse<
  T =
    | CompileResult
    | ProcessedMessage
    | DisplayMessage[]
    | SPresetOutputResult
    | PresetLabResult
    | VariableWorkerResult
    | InitialVariablesResult
    | MvuEvaluationResult
    | null,
> = { id: string; ok: true; value: T } | { id: string; ok: false; error: ApiError };
export const validateInitialVariablesInput = objectOf<InitialVariablesInput>({
  resources: validateResourceSnapshot,
  globals: jsonObject,
  metadata: validateSessionMetadata,
});
export const validateInitialVariablesResult = objectOf<InitialVariablesResult>({
  found: booleanValue,
  state: validateVariableRuntimeState,
  openings: optional(arrayOf(validateVariableRuntimeState)),
});
export const validateActiveMessage = objectOf<ActiveMessage>({
  id: uuidValue,
  role: roleValue,
  speaker: stringValue,
  text: stringValue,
  legacyExtra: jsonObject,
  position: optional(nonnegativeInteger),
  candidateId: optional(uuidValue),
  candidateVariables: optional(
    arrayOf(objectOf({ id: uuidValue, values: jsonObject, mvu: optional(validateMvuRuntimeMetadata) })),
  ),
  variantIndex: optional(nonnegativeInteger),
  variantCount: optional(revisionValue),
  createdAt: optional(nonnegativeInteger),
  variables: optional(jsonObject),
  mvu: optional(validateMvuRuntimeMetadata),
  depth: optional(nonnegativeInteger),
});
export const validateDisplayMessage = objectOf<DisplayMessage>({
  messageId: uuidValue,
  text: stringValue,
  reasoning: optional(stringValue),
  warnings: optional(arrayOf(stringValue)),
});
export const validateCompileInput = objectOf<CompileInput>({
  sessionId: sessionIdValue,
  sessionRevision: optional(nonnegativeInteger),
  globalsRevision: optional(nonnegativeInteger),
  messageRevisions: optional(jsonObject),
  model: optional(validateModelSelection),
  variableConfiguration: optional(validateFrozenVariableConfig),
  templateState: optional(validateTemplateVariableState),
  targetMessageId: optional(uuidValue),
  targetCandidateId: optional(uuidValue),
  dynamicMarkers: optional(recordOf(stringValue)),
  imageMacros: optional(recordOf((value, path) => typeof value === 'boolean' ? booleanValue(value, path) : typeof value === 'number' ? nonnegativeInteger(value, path) : stringValue(value, path))),
  imageTargetStory: optional(objectOf({
    task: enumValue(['background-plan', 'rewrite-slot']),
    text: stringValue,
    slot: optional(objectOf({
      prompt: stringValue,
      negative: optional(stringValue),
      characters: optional(arrayOf(objectOf({ name: stringValue, prompt: stringValue }))),
    })),
  })),
  worldInfoScanText: optional(arrayOf(stringValue)),
  messages: arrayOf(validateActiveMessage),
  metadata: validateSessionMetadata,
  state: validateLocalState,
  globals: jsonObject,
  character: validateAsset,
  persona: nullable(validateAsset),
  preset: validateAsset,
  regexPreset: optional(nullable(validateAsset)),
  worldbooks: arrayOf(validateAsset),
  settings: validateSettings,
  action: actionValue,
  budget: objectOf({ contextTokens: revisionValue, outputTokens: nonnegativeInteger }),
  view: validateBrowserView,
});
export const validateCompileResult = objectOf<CompileResult>({
  spreset: optional(validateSPresetPrepared),
  imageTargetStory: optional(stringValue),
  chatml: arrayOf(validateChatML),
  nextState: validateLocalState,
  nextGlobals: jsonObject,
  templateState: optional(validateTemplateVariableState),
  variableSuccessCount: optional(nonnegativeInteger),
  resourceWrites: optional(arrayOf(validateScriptResourceWrite)),
  resourceSuccessCount: optional(nonnegativeInteger),
  tokenCounts: jsonObject,
  activatedWorldInfo: arrayOf(jsonObject),
  warnings: arrayOf(stringValue),
});
export const validateMessageInput = objectOf<MessageInput>({
  text: stringValue,
  reasoning: optional(stringValue),
  role: roleValue,
  mode: enumValue(['accept', 'edit']),
  canonicalInput: optional(booleanValue),
  variableConfiguration: optional(validateFrozenVariableConfig),
  variableActor: optional(enumValue(['user', 'model'])),
  templateState: optional(validateTemplateVariableState),
  targetMessageId: optional(uuidValue),
  targetCandidateId: optional(uuidValue),
  state: validateLocalState,
  globals: jsonObject,
  resources: validateResourceSnapshot,
  view: validateBrowserView,
  sessionId: optional(sessionIdValue),
  messages: optional(arrayOf(validateActiveMessage)),
  metadata: optional(validateSessionMetadata),
  deferMvu: optional(booleanValue),
  skipTemplate: optional(booleanValue),
});
export const validateProcessedMessage = objectOf<ProcessedMessage>({
  text: stringValue,
  reasoning: optional(stringValue),
  nextState: validateLocalState,
  nextGlobals: jsonObject,
  templateState: optional(validateTemplateVariableState),
  variableSuccessCount: optional(nonnegativeInteger),
  resourceWrites: optional(arrayOf(validateScriptResourceWrite)),
  resourceSuccessCount: optional(nonnegativeInteger),
  warnings: arrayOf(stringValue),
  mvuSource: optional(stringValue),
});
export const validateDisplayInput = objectOf<DisplayInput>({
  messages: arrayOf(validateActiveMessage),
  variableMessages: optional(arrayOf(validateTemplateVariableMessage)),
  variableConfiguration: optional(validateFrozenVariableConfig),
  state: validateLocalState,
  globals: jsonObject,
  resources: validateResourceSnapshot,
  view: validateBrowserView,
  sessionId: optional(sessionIdValue),
  metadata: optional(validateSessionMetadata),
});
const validateWarmTokenizer: Validator<null> = (value, path = 'warmTokenizer') => {
  if (value !== null) throw new ContractError(`${path}: expected null`);
  return value;
};
export const validateWorkerRequest: Validator<WorkerRequest> = (value, path = 'worker') => {
  const envelope = objectOf<{ id: string; op: CompatOperation; input: unknown; stamp: EvaluationStamp }>({
    id: stringValue,
    op: enumValue(['compile', 'process', 'display', 'output', 'lab', 'variables', 'initialization', 'mvu', 'warmTokenizer']),
    input: item => item,
    stamp: validateEvaluationStamp,
  })(value, path);
  switch (envelope.op) {
    case 'warmTokenizer':
      return { ...envelope, op: 'warmTokenizer', input: validateWarmTokenizer(envelope.input, `${path}.input`) };
    case 'initialization':
      return {
        ...envelope,
        op: 'initialization',
        input: validateInitialVariablesInput(envelope.input, `${path}.input`),
      };
    case 'variables':
      return { ...envelope, op: 'variables', input: validateVariableWorkerInput(envelope.input, `${path}.input`) };
    case 'mvu':
      return { ...envelope, op: 'mvu', input: validateMvuEvaluationInput(envelope.input, `${path}.input`) };
    case 'lab':
      return { ...envelope, op: 'lab', input: validatePresetLabInput(envelope.input, `${path}.input`) };
    case 'output':
      return { ...envelope, op: 'output', input: validateSPresetOutputInput(envelope.input, `${path}.input`) };
    case 'compile':
      return { ...envelope, op: 'compile', input: validateCompileInput(envelope.input, `${path}.input`) };
    case 'process':
      return { ...envelope, op: 'process', input: validateMessageInput(envelope.input, `${path}.input`) };
    case 'display':
      return { ...envelope, op: 'display', input: validateDisplayInput(envelope.input, `${path}.input`) };
  }
};
export function workerResponseValidator<K extends CompatOperation>(
  op: K,
): Validator<WorkerResponse<CompatOperations[K]['result']>> {
  return (value, path = 'worker') => {
    const envelope = objectOf<{ id: string; ok: boolean; value?: unknown; error?: ApiError }>({
      id: stringValue,
      ok: booleanValue,
      value: optional(item => item),
      error: optional(validateApiError),
    })(value, path);
    if (!envelope.ok) {
      if (!envelope.error || envelope.value !== undefined) throw new ContractError(`${path}: invalid worker failure`);
      return { id: envelope.id, ok: false, error: envelope.error };
    }
    if (envelope.error !== undefined) throw new ContractError(`${path}: success contains error`);
    const result =
      op === 'initialization'
        ? validateInitialVariablesResult(envelope.value)
        : op === 'variables'
          ? validateVariableWorkerResult(envelope.value)
          : op === 'mvu'
            ? validateMvuEvaluationResult(envelope.value)
            : op === 'lab'
              ? validatePresetLabResult(envelope.value)
              : op === 'output'
                ? validateSPresetOutputResult(envelope.value)
                : op === 'compile'
                  ? validateCompileResult(envelope.value)
                  : op === 'process'
                    ? validateProcessedMessage(envelope.value)
                    : op === 'warmTokenizer'
                      ? validateWarmTokenizer(envelope.value)
                      : arrayOf(validateDisplayMessage)(envelope.value);
    return { id: envelope.id, ok: true, value: result as CompatOperations[K]['result'] };
  };
}

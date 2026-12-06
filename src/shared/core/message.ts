import {
  ContractError,
  arrayOf,
  enumValue,
  jsonObject,
  nonnegativeInteger,
  nullable,
  objectOf,
  objectValue,
  optional,
  revisionValue,
  stringValue,
  uuidValue,
  sessionIdValue,
  validateEvaluationStamp,
  validateModelSelection,
  validateSessionMetadata,
  validateVariableRuntimeState,
} from './model.js';
import type {
  AssistantMessage,
  Candidate,
  FrozenVariableConfig,
  JsonObject,
  JsonValue,
  Message,
  Session,
  SessionData,
  SessionInitialization,
  Validator,
  VariableRuntimeState,
} from './model.js';
import { validateVariableDefinition } from '../variables/variables.js';

export function selectedCandidate(message: AssistantMessage): Candidate {
  const candidate = message.candidates.find(item => item.id === message.selectedCandidateId);
  if (!candidate) throw new ContractError(`Message ${message.id} has no selected candidate`, 'storage-error');
  return candidate;
}
export function messageText(message: Message): string {
  return message.role === 'user' ? message.text : selectedCandidate(message).text;
}
/** Native replay keeps nonempty text/reasoning messages, never tool protocol blocks. */
export function replayableText(raw: JsonObject): string | null {
  if (raw.role !== 'assistant' || !Array.isArray(raw.content) || !raw.content.length) return null;
  const blocks = raw.content;
  if (
    blocks.some(
      block =>
        !block ||
        typeof block !== 'object' ||
        Array.isArray(block) ||
        !['text', 'reasoning'].includes(String(block.type)) ||
        typeof block.text !== 'string',
    )
  )
    return null;
  return (
    blocks
      .flatMap(block =>
        typeof block === 'object' && block !== null && !Array.isArray(block) && block.type === 'text'
          ? [block.text]
          : [],
      )
      .join('') || null
  );
}
export const validateCandidate = objectOf<Candidate>({
  id: uuidValue,
  text: stringValue,
  createdAt: nonnegativeInteger,
  source: enumValue(['greeting', 'model', 'imported']),
  stateAfter: validateVariableRuntimeState,
  worldInfoTiming: jsonObject,
  openingId: optional(uuidValue),
  reasoning: optional(stringValue),
  extra: optional(jsonObject),
  modelMessage: optional(jsonObject),
});
const base = {
  id: uuidValue,
  sessionId: sessionIdValue,
  position: nonnegativeInteger,
  revision: revisionValue,
  speaker: stringValue,
};
export const validateMessage: Validator<Message> = (value, path = 'message') => {
  const role = objectValue(value, path).role;
  if (role === 'user') {
    const message = objectOf({
      ...base,
      role: enumValue(['user'] as const),
      text: stringValue,
      sourceText: optional(stringValue),
      extra: value => (value === undefined ? {} : jsonObject(value)),
    })(value, path);
    if (message.sourceText === message.text) delete message.sourceText;
    return message;
  }
  const message = objectOf<AssistantMessage>({
    ...base,
    role: enumValue(['assistant']),
    candidates: arrayOf(validateCandidate),
    selectedCandidateId: uuidValue,
  })(value, path);
  const ids = new Set<string>();
  for (const candidate of message.candidates) {
    if (ids.has(candidate.id)) throw new ContractError(`${path}: duplicate candidate ID`);
    ids.add(candidate.id);
  }
  if (!ids.has(message.selectedCandidateId)) throw new ContractError(`${path}: selected candidate does not exist`);
  return message;
};
const initializationFields = objectOf<SessionInitialization>({
  sharedSource: enumValue(['empty', 'character', 'worldbook']),
  sharedState: validateVariableRuntimeState,
  openings: arrayOf(
    objectOf({
      id: uuidValue,
      initialOverrides: optional(jsonObject),
      mvuState: optional(validateVariableRuntimeState),
    }),
  ),
  openingId: nullable(uuidValue),
  stamp: validateEvaluationStamp,
});
export const validateInitialization: Validator<SessionInitialization> = (value, path) => {
  const result = initializationFields(value, path),
    ids = new Set(result.openings.map(opening => opening.id));
  if (ids.size !== result.openings.length || (result.openingId !== null && !ids.has(result.openingId)))
    throw new ContractError('开场关联 ID 不合法');
  return result;
};
export const validateFrozenVariableConfig = objectOf<FrozenVariableConfig>({
  variableDefinition: validateVariableDefinition,
  initialization: validateInitialization,
});
const sessionFields = {
  metadata: validateSessionMetadata,
  characterId: nullable(uuidValue),
  model: validateModelSelection,
  createdAt: nonnegativeInteger,
  variableDefinition: validateVariableDefinition,
  initialization: validateInitialization,
  forkedFrom: optional(objectOf({ sessionId: sessionIdValue, messageId: uuidValue })),
  imageCharTags: optional(jsonObject),
};
export const validateSessionData = objectOf<SessionData>(sessionFields);
export const validateSession: Validator<Session> = (value, path) => {
  const session = objectOf<Session>({
    ...sessionFields,
    id: sessionIdValue,
    revision: revisionValue,
    activeAttemptId: nullable(uuidValue),
    updatedAt: nonnegativeInteger,
  })(value, path);
  if (session.updatedAt < session.createdAt) throw new ContractError('updatedAt precedes createdAt');
  return session;
};
/** Only frozen initialization configuration contributes when there is no message snapshot. */
export function mergeInitializationValues(shared: JsonObject, overrides: JsonObject): JsonObject {
  const result = structuredClone(shared);
  const object = (value: JsonValue | undefined): value is JsonObject =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
  for (const [key, value] of Object.entries(overrides)) {
    const previous = Object.hasOwn(result, key) ? result[key] : undefined;
    Object.defineProperty(result, key, {
      value: object(previous) && object(value) ? mergeInitializationValues(previous, value) : structuredClone(value),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return result;
}
/** Merge frozen source configuration. Rule evaluation belongs to the worker-backed initializer. */
export function initializationState(
  config: FrozenVariableConfig,
  openingId = config.initialization.openingId,
): VariableRuntimeState {
  const opening = config.initialization.openings.find(item => item.id === openingId);
  if (openingId !== null && !opening) throw new ContractError('开场关联 ID 不存在');
  const state =
    config.variableDefinition.mvu && opening?.mvuState ? opening.mvuState : config.initialization.sharedState;
  return { ...state, values: mergeInitializationValues(state.values, opening?.initialOverrides ?? {}) };
}

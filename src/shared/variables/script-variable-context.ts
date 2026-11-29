import {
  arrayOf, booleanValue, enumValue, jsonObject, nonnegativeInteger, nullable, objectOf, optional,
  roleValue, sessionIdValue, stringValue, uuidValue, validateMvuRuntimeMetadata, validateVariableRuntimeState,
} from '../core/model.js';
import type { FrozenVariableConfig, JsonObject, MessageRole, MvuRuntimeMetadata, VariableRuntimeState } from '../core/model.js';
import { validateFrozenVariableConfig } from '../core/message.js';
import type { RuntimeResourceVariables } from '../core/message-runtime.js';
import type { VariableActor } from './variables.js';

export interface TemplateVariableMessage {
  id: string;
  role: MessageRole;
  position?: number;
  candidateId?: string;
  candidateVariables?: Array<{ id: string; values: JsonObject; mvu?: MvuRuntimeMetadata }>;
  variantIndex?: number;
  variables?: JsonObject;
  mvu?: MvuRuntimeMetadata;
}
export interface TemplateVariableState {
  cache: JsonObject;
  cacheMvu?: MvuRuntimeMetadata;
  initial: JsonObject;
  initialMvu?: MvuRuntimeMetadata;
  initialSource: JsonObject;
  initialSourceMvu?: MvuRuntimeMetadata;
  storyWrites: number;
  globalWrites: number;
  messageWrites: Array<{ messageId: string; candidateId: string; values: JsonObject; mvu?: MvuRuntimeMetadata }>;
}
export interface TemplateVariableContext {
  actor: VariableActor;
  configuration?: FrozenVariableConfig;
  messages: TemplateVariableMessage[];
  position: number;
  targetMessageId?: string;
  targetCandidateId?: string;
  runtime: TemplateVariableState;
  dryRun?: boolean;
  freezeSnapshots?: boolean;
  sessionId?: string;
  sessionRevision?: number;
  globalsRevision?: number;
  messageRevisions?: Record<string, number>;
  resourceVariables?: { preset: RuntimeResourceVariables; character: RuntimeResourceVariables };
}
export interface ScriptResourceWrite {
  type: 'preset' | 'character';
  id: string;
  expectedRevision: number;
  expectedContentHash: string;
  values: JsonObject;
}
/** Private execution data, never a second persistent variable store. */
export interface ScriptVariableInput extends TemplateVariableContext {
  state: VariableRuntimeState;
  globals: JsonObject;
  sessionId: string;
  sessionRevision: number;
  globalsRevision: number;
  messageRevisions?: Record<string, number>;
  resourceVariables?: { preset: RuntimeResourceVariables; character: RuntimeResourceVariables };
  resourceWrites?: ScriptResourceWrite[];
  resourceSuccessCount?: number;
}
export interface ScriptVariableResult {
  state: VariableRuntimeState;
  globals: JsonObject;
  runtime: TemplateVariableState;
  sessionRevision: number;
  globalsRevision: number;
  messageRevisions?: Record<string, number>;
  resourceVariables?: { preset: RuntimeResourceVariables; character: RuntimeResourceVariables };
  resourceWrites?: ScriptResourceWrite[];
  resourceSuccessCount?: number;
}
export const validateTemplateVariableMessage = objectOf<TemplateVariableMessage>({
  id: uuidValue,
  role: roleValue,
  position: optional(nonnegativeInteger),
  candidateId: optional(uuidValue),
  candidateVariables: optional(arrayOf(objectOf({ id: uuidValue, values: jsonObject, mvu: optional(validateMvuRuntimeMetadata) }))),
  variantIndex: optional(nonnegativeInteger),
  variables: optional(jsonObject),
  mvu: optional(validateMvuRuntimeMetadata),
});
export const validateTemplateVariableState = objectOf<TemplateVariableState>({
  cache: jsonObject,
  cacheMvu: optional(validateMvuRuntimeMetadata),
  initial: jsonObject,
  initialMvu: optional(validateMvuRuntimeMetadata),
  initialSource: jsonObject,
  initialSourceMvu: optional(validateMvuRuntimeMetadata),
  storyWrites: nonnegativeInteger,
  globalWrites: nonnegativeInteger,
  messageWrites: arrayOf(objectOf({ messageId: uuidValue, candidateId: uuidValue, values: jsonObject, mvu: optional(validateMvuRuntimeMetadata) })),
});
export const validateScriptResourceWrite = objectOf<ScriptResourceWrite>({
  type: enumValue(['preset', 'character']), id: uuidValue, expectedRevision: nonnegativeInteger,
  expectedContentHash: stringValue, values: jsonObject,
});
const resourceVariables = objectOf<RuntimeResourceVariables>({
  id: nullable(uuidValue), revision: nonnegativeInteger, contentHash: stringValue, values: jsonObject,
});
const resourceDictionary = objectOf({ preset: resourceVariables, character: resourceVariables });
const messageRevisions = (value: unknown, path = 'messageRevisions'): Record<string, number> => {
  const data = jsonObject(value, path);
  for (const [key, revision] of Object.entries(data)) nonnegativeInteger(revision, `${path}.${key}`);
  return data as Record<string, number>;
};
const resultFields = {
  state: validateVariableRuntimeState,
  globals: jsonObject,
  runtime: validateTemplateVariableState,
  sessionRevision: nonnegativeInteger,
  globalsRevision: nonnegativeInteger,
  messageRevisions: optional(messageRevisions),
  resourceVariables: optional(resourceDictionary),
  resourceWrites: optional(arrayOf(validateScriptResourceWrite)),
  resourceSuccessCount: optional(nonnegativeInteger),
};
export const validateScriptVariableResult = objectOf<ScriptVariableResult>(resultFields);
export const validateScriptVariableInput = objectOf<ScriptVariableInput>({
  ...resultFields,
  actor: enumValue(['user', 'model']),
  configuration: optional(validateFrozenVariableConfig),
  messages: arrayOf(validateTemplateVariableMessage),
  position: (value, path) => {
    if (value === -1) return -1;
    return nonnegativeInteger(value, path);
  },
  targetMessageId: optional(uuidValue),
  targetCandidateId: optional(uuidValue),
  dryRun: optional(booleanValue),
  freezeSnapshots: optional(booleanValue),
  sessionId: sessionIdValue,
});

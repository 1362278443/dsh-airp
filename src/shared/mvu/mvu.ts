import {
  arrayOf,
  enumValue,
  jsonObject,
  jsonValue,
  literalValue,
  nonnegativeInteger,
  objectOf,
  objectValue,
  optional,
  stringValue,
  validateMvuCompatibility,
  validateVariableRuntimeState,
  validateMvuRuntimeMetadata,
} from '../core/model.js';
import type {
  JsonObject,
  JsonValue,
  Validator,
  MvuCompatibility,
  VariableRuntimeState,
  MvuRuntimeMetadata,
} from '../core/model.js';
import { validateVariableOperation, validateVariableWorkerResult } from '../variables/variables.js';
import type { VariableActor, VariableDiagnostic, VariableOperation } from '../variables/variables.js';

export interface MvuCommand {
  type: 'set' | 'add' | 'insert' | 'delete' | 'assign' | 'move';
  args: JsonValue[];
  reason?: string;
  full_match?: string;
}
export interface MvuEvent {
  name: string;
  args: JsonValue[];
}
export interface MvuMessageUpdateContext {
  variables: JsonObject;
  message_content: string;
}
export interface MvuEvaluationInput {
  action: 'initialize' | 'load' | 'message' | 'item' | 'replace' | 'commands';
  compatibility: MvuCompatibility;
  state: VariableRuntimeState;
  text?: string;
  actor?: VariableActor;
  operation?: VariableOperation;
  replacement?: JsonObject;
  mvu?: MvuRuntimeMetadata;
  index?: number;
  swipeId?: number;
  nativeSchema?: JsonObject;
  commands?: MvuCommand[];
  nativeRulesSource?: string;
  /** Present only for production assistant acceptance, never pure message parsing. */
  messageContent?: string;
  /** Read-only parse bridge stages; absent for a complete production update. */
  messagePhase?: 'begin' | 'command' | 'end';
  messageBefore?: VariableRuntimeState;
}
export type MvuEvaluationResult =
  | {
      ok: true;
      state: VariableRuntimeState;
      events: MvuEvent[];
      successCount: number;
      errors: VariableDiagnostic[];
      commands?: MvuCommand[];
      messageContent?: string;
    }
  | { ok: false; error: VariableDiagnostic };
export const MVU_EVENTS = {
  VARIABLE_INITIALIZED: 'mag_variable_initialized',
  VARIABLE_UPDATE_STARTED: 'mag_variable_update_started',
  SINGLE_VARIABLE_UPDATED: 'mag_variable_updated',
  VARIABLE_UPDATE_ENDED: 'mag_variable_update_ended',
  COMMAND_PARSED: 'mag_command_parsed',
  BEFORE_MESSAGE_UPDATE: 'mag_before_message_update',
} as const;
export const validateMvuEvent = objectOf<MvuEvent>({ name: stringValue, args: arrayOf(jsonValue) });
export const validateMvuCommand = objectOf<MvuCommand>({
  type: enumValue(['set', 'add', 'insert', 'delete', 'assign', 'move']),
  args: arrayOf(jsonValue),
  reason: optional(stringValue),
  full_match: optional(stringValue),
});
export const validateMvuEvaluationInput = objectOf<MvuEvaluationInput>({
  action: enumValue(['initialize', 'load', 'message', 'item', 'replace', 'commands']),
  compatibility: validateMvuCompatibility,
  state: validateVariableRuntimeState,
  text: optional(stringValue),
  actor: optional(enumValue(['model', 'user', 'initialization'])),
  operation: optional((value, path) => validateVariableOperation(value, path)),
  replacement: optional(jsonObject),
  mvu: optional(validateMvuRuntimeMetadata),
  index: optional(nonnegativeInteger),
  swipeId: optional(nonnegativeInteger),
  nativeSchema: optional(jsonObject),
  commands: optional(arrayOf(validateMvuCommand)),
  nativeRulesSource: optional(stringValue),
  messageContent: optional(stringValue),
  messagePhase: optional(enumValue(['begin', 'command', 'end'])),
  messageBefore: optional(validateVariableRuntimeState),
});
const validateMvuDiagnostic: Validator<VariableDiagnostic> = value => {
  const result = validateVariableWorkerResult({ ok: false, error: value });
  if (result.ok) throw Error('Expected MVU diagnostic');
  return result.error;
};
export const validateMvuEvaluationResult: Validator<MvuEvaluationResult> = (value, path = 'mvu') => {
  const source = objectValue(value, path);
  return source.ok === true
    ? objectOf({
        ok: literalValue(true),
        state: validateVariableRuntimeState,
        events: arrayOf(validateMvuEvent),
        successCount: nonnegativeInteger,
        errors: arrayOf(validateMvuDiagnostic),
        commands: optional(arrayOf(validateMvuCommand)),
        messageContent: optional(stringValue),
      })(value, path)
    : objectOf({ ok: literalValue(false), error: validateMvuDiagnostic })(value, path);
};

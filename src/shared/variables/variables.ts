import type { JsonValue, MvuRuntimeMetadata, VariableRuntimeState } from '../core/model.js';
import type { StatePatch } from './variable-runtime.js';
export const VARIABLE_TOOL_NAMES = ['get_variables', 'update_variables', 'finish_turn'] as const;

/** Collection destinations use a key for objects or an optional index for arrays. */
export type VariablePosition = { key: string; index?: never } | { key?: never; index?: number };

export type VariableOperation =
  | { op: 'replace'; path: string; value: JsonValue }
  | { op: 'add'; path: string; value: number }
  | ({ op: 'insert'; path: string; value: JsonValue } & VariablePosition)
  | { op: 'remove'; path: string }
  | ({ op: 'move'; from: string; path: string } & VariablePosition);

import type { VariableDefinition } from '../core/model.js';
export type { VariableDefinition } from '../core/model.js';
/** Internal identity: services bind this from their caller, never from a browser request. */
export type VariableActor = 'model' | 'user' | 'initialization';
export type VariableErrorCode = 'path' | 'operation' | 'permission' | 'rule' | 'schema';
export type VariableErrorStage =
  'definition' | 'path' | 'operation' | 'permission' | 'registration' | 'script' | 'parse' | 'output' | 'schema';
export interface VariableIssue {
  path: string;
  message: string;
}
export interface VariableDiagnostic {
  code: VariableErrorCode;
  stage: VariableErrorStage;
  reason: string;
  line?: number;
  column?: number;
  issues?: VariableIssue[];
}
export interface OperationSuccess {
  index: number;
  path: string;
  value?: JsonValue;
}
export interface OperationFailure extends VariableDiagnostic {
  index: number;
  path: string;
}
export type ItemEvaluation =
  { ok: true; state: VariableRuntimeState; receipt: OperationSuccess } | { ok: false; error: OperationFailure };
export type VariableValuesEvaluation =
  { ok: true; state: VariableRuntimeState } | { ok: false; error: VariableDiagnostic };
export type VariableWorkerInput =
  | { action: 'initialize'; definition: VariableDefinition; state: VariableRuntimeState }
  | {
      action: 'item';
      definition: VariableDefinition;
      state: VariableRuntimeState;
      actor: VariableActor;
      operation: VariableOperation;
      index?: number;
    }
  | {
      action: 'replace';
      definition: VariableDefinition;
      state: VariableRuntimeState;
      actor: VariableActor;
      replacement: JsonObject;
      mvu?: MvuRuntimeMetadata;
    }
  | { action: 'global-item'; state: VariableRuntimeState; operation: VariableOperation; index?: number }
  | { action: 'global-replace'; state: VariableRuntimeState; replacement: JsonObject };
export type VariableWorkerResult = ItemEvaluation | VariableValuesEvaluation;
export type VariableSource =
  | { type: 'global' }
  | { type: 'message'; messageId: string; candidateId: string }
  | { type: 'initialization'; openingId: string | null };
export type VariableRevision =
  | { type: 'global'; revision: number }
  | { type: 'session'; sessionRevision: number; source: VariableSource; messageRevision?: number };
export interface VariableFullRead extends VariableRuntimeState {
  kind: 'all';
  schema?: JsonObject;
  source: VariableSource;
  revision: VariableRevision;
}
export type VariableTarget =
  { type: 'session' } | { type: 'global' } | { type: 'message'; messageId: string; candidateId: string };
export interface VariablePathRead {
  kind: 'paths';
  entries: Array<
    | { path: string; found: true; value: JsonValue; schema?: JsonObject }
    | { path: string; found: false; schema?: JsonObject }
  >;
  source: VariableSource;
  revision: VariableRevision;
}
export type VariableRead = VariableFullRead | VariablePathRead;
export interface VariableStateDelta {
  kind: 'delta';
  baseRevision: VariableRevision;
  revision: VariableRevision;
  source: VariableSource;
  patches: StatePatch[];
  schema?: JsonObject;
}
export interface VariableWriteDelta extends VariableStateDelta {
  succeeded: OperationSuccess[];
  failed: OperationFailure[];
  warnings?: string[];
}
export interface VariableWrite extends VariableFullRead {
  succeeded: OperationSuccess[];
  failed: OperationFailure[];
  warnings?: string[];
  delta?: VariableStateDelta;
}
export type VariableWriteResult = VariableWrite | VariableWriteDelta;
export type VariableNotification =
  | { type: 'snapshot'; snapshot: VariableRead }
  | { type: 'delta'; delta: VariableStateDelta }
  | { type: 'unavailable'; source: VariableSource };
export interface VariableQuery {
  target: VariableTarget;
  paths?: string[];
  includeSchema?: boolean;
}
export interface VariableUpdateRequest {
  target: VariableTarget;
  expectedRevision: VariableRevision;
  operations: VariableOperation[];
  responseMode?: 'delta';
}
export interface VariableReplaceRequest {
  target: VariableTarget;
  expectedRevision: VariableRevision;
  values: JsonObject;
  mvu?: MvuRuntimeMetadata;
  responseMode?: 'delta';
}

export function sameVariableSource(a: VariableSource, b: VariableSource): boolean {
  return (
    a.type === b.type &&
    (a.type === 'global' ||
      (a.type === 'initialization' && b.type === 'initialization' && a.openingId === b.openingId) ||
      (a.type === 'message' && b.type === 'message' && a.messageId === b.messageId && a.candidateId === b.candidateId))
  );
}
export function sameVariableRevision(a: VariableRevision, b: VariableRevision): boolean {
  return (
    a.type === b.type &&
    (a.type === 'global' && b.type === 'global'
      ? a.revision === b.revision
      : a.type === 'session' &&
        b.type === 'session' &&
        a.sessionRevision === b.sessionRevision &&
        a.messageRevision === b.messageRevision &&
        a.source.type === b.source.type &&
        (a.source.type === 'global' ||
          (a.source.type === 'initialization' &&
            b.source.type === 'initialization' &&
            a.source.openingId === b.source.openingId) ||
          (a.source.type === 'message' &&
            b.source.type === 'message' &&
            a.source.messageId === b.source.messageId &&
            a.source.candidateId === b.source.candidateId)))
  );
}
export function variableWriteResponse(write: VariableWrite, responseMode?: 'delta'): VariableWriteResult {
  const { delta, ...full } = write;
  return responseMode === 'delta' && delta
    ? {
        ...delta,
        succeeded: write.succeeded,
        failed: write.failed,
        ...(write.warnings ? { warnings: write.warnings } : {}),
      }
    : full;
}

import {
  arrayOf,
  booleanValue,
  enumValue,
  jsonValue,
  literalValue,
  nonnegativeInteger,
  numberValue,
  objectOf,
  objectValue,
  optional,
  stringValue,
  ContractError,
  revisionValue,
  uuidValue,
  nullable,
  validateMvuCompatibility,
} from '../core/model.js';
import { validateMvuRuntimeMetadata, validateVariableRuntimeState } from '../core/model.js';
import type { JsonObject, Validator } from '../core/model.js';

/** JSON serialization must not quietly turn holes into null or non-JSON objects into strings. */
export const validateVariableJson: Validator<JsonValue> = (value, path = 'value') => {
  const visited = new Set<object>();
  const check = (item: unknown): void => {
    if (!item || typeof item !== 'object') return;
    if (visited.has(item)) throw new ContractError(`${path}: expected acyclic JSON`);
    visited.add(item);
    try {
      if (Array.isArray(item)) {
        for (let i = 0; i < item.length; i++) {
          if (!Object.hasOwn(item, i)) throw new ContractError(`${path}: sparse array is not JSON`);
          check(item[i]);
        }
      } else {
        objectValue(item, path);
        for (const child of Object.values(item)) check(child);
      }
    } finally {
      visited.delete(item);
    }
  };
  check(value);
  return jsonValue(value, path);
};
export const validateVariableValues: Validator<JsonObject> = (value, path) => {
  objectValue(value, path);
  return validateVariableJson(value, path) as JsonObject;
};
export const validateVariableDefinition = objectOf<VariableDefinition>({
  formatVersion: literalValue(1),
  schema: validateVariableValues,
  initialValues: optional(validateVariableValues),
  rulesSource: optional(stringValue),
  mvu: optional((value, path) => validateMvuCompatibility(value, path)),
});
export const validateVariableOperation: Validator<VariableOperation> = (value, path = 'operation') => {
  const source = objectValue(value, path);
  const op = enumValue(['replace', 'add', 'insert', 'remove', 'move'] as const)(source.op, `${path}.op`);
  const fields = { op: literalValue(op), path: stringValue };
  if (op === 'replace')
    return objectOf({ ...fields, op: literalValue('replace'), value: validateVariableJson })(value, path);
  if (op === 'add') return objectOf({ ...fields, op: literalValue('add'), value: numberValue })(value, path);
  if (op === 'remove') return objectOf({ ...fields, op: literalValue('remove') })(value, path);
  if (Object.hasOwn(source, 'key') && Object.hasOwn(source, 'index'))
    throw new ContractError(`${path}: key and index are mutually exclusive`);
  const position = { key: optional(stringValue), index: optional(nonnegativeInteger) };
  return (
    op === 'insert'
      ? objectOf({ ...fields, op: literalValue('insert'), ...position, value: validateVariableJson })(value, path)
      : objectOf({ ...fields, op: literalValue('move'), ...position, from: stringValue })(value, path)
  ) as VariableOperation;
};
export const validateVariableWorkerInput: Validator<VariableWorkerInput> = (value, path = 'variables') => {
  const source = objectValue(value, path);
  const action = enumValue(['initialize', 'item', 'replace', 'global-item', 'global-replace'] as const)(
    source.action,
    `${path}.action`,
  );
  if (action === 'global-item')
    return objectOf({
      action: literalValue(action),
      state: validateVariableRuntimeState,
      operation: validateVariableOperation,
      index: optional(nonnegativeInteger),
    })(value, path);
  if (action === 'global-replace')
    return objectOf({
      action: literalValue(action),
      state: validateVariableRuntimeState,
      replacement: validateVariableValues,
    })(value, path);
  const fields = { definition: validateVariableDefinition, state: validateVariableRuntimeState };
  if (action === 'replace')
    return objectOf({
      action: literalValue(action),
      ...fields,
      actor: enumValue<VariableActor>(['model', 'user', 'initialization']),
      replacement: validateVariableValues,
      mvu: optional(validateMvuRuntimeMetadata),
    })(value, path);
  if (action === 'item')
    return objectOf({
      action: literalValue('item'),
      ...fields,
      actor: enumValue<VariableActor>(['model', 'user', 'initialization']),
      operation: validateVariableOperation,
      index: optional(nonnegativeInteger),
    })(value, path);
  return objectOf({ action: literalValue(action), ...fields })(value, path);
};
export const validateVariableTarget: Validator<VariableTarget> = (value, path = 'target') => {
  const source = objectValue(value, path),
    type = enumValue(['session', 'global', 'message'] as const)(source.type, `${path}.type`);
  if (type === 'message')
    return objectOf({ type: literalValue(type), messageId: uuidValue, candidateId: uuidValue })(value, path);
  return objectOf({ type: literalValue(type) })(value, path);
};
export const validateVariableSource: Validator<VariableSource> = (value, path = 'source') => {
  const source = objectValue(value, path),
    type = enumValue(['global', 'message', 'initialization'] as const)(source.type, `${path}.type`);
  if (type === 'message')
    return objectOf({ type: literalValue(type), messageId: uuidValue, candidateId: uuidValue })(value, path);
  if (type === 'initialization')
    return objectOf({ type: literalValue(type), openingId: nullable(uuidValue) })(value, path);
  return objectOf({ type: literalValue(type) })(value, path);
};
export const validateVariableRevision: Validator<VariableRevision> = (value, path = 'revision') => {
  const source = objectValue(value, path),
    type = enumValue(['session', 'global'] as const)(source.type, `${path}.type`);
  return type === 'global'
    ? objectOf({ type: literalValue(type), revision: revisionValue })(value, path)
    : objectOf({
        type: literalValue(type),
        sessionRevision: revisionValue,
        source: validateVariableSource,
        messageRevision: optional(revisionValue),
      })(value, path);
};
export const validateVariableQuery = objectOf<VariableQuery>({
  target: validateVariableTarget,
  paths: optional(arrayOf(stringValue)),
  includeSchema: optional(booleanValue),
});
export const validateVariableUpdateRequest = objectOf<VariableUpdateRequest>({
  target: validateVariableTarget,
  expectedRevision: validateVariableRevision,
  operations: arrayOf(validateVariableOperation),
  responseMode: optional(literalValue('delta')),
});
export const validateVariableReplaceRequest = objectOf<VariableReplaceRequest>({
  target: validateVariableTarget,
  expectedRevision: validateVariableRevision,
  values: validateVariableValues,
  mvu: optional(validateMvuRuntimeMetadata),
  responseMode: optional(literalValue('delta')),
});
const diagnosticFields = {
  code: enumValue<VariableErrorCode>(['path', 'operation', 'permission', 'rule', 'schema']),
  stage: enumValue<VariableErrorStage>([
    'definition',
    'path',
    'operation',
    'permission',
    'registration',
    'script',
    'parse',
    'output',
    'schema',
  ]),
  reason: stringValue,
  line: optional(nonnegativeInteger),
  column: optional(nonnegativeInteger),
  issues: optional(arrayOf(objectOf<VariableIssue>({ path: stringValue, message: stringValue }))),
};
export const validateVariableWorkerResult: Validator<VariableWorkerResult> = (value, path = 'variables') => {
  const source = objectValue(value, path);
  if (source.ok === true) {
    if (Object.hasOwn(source, 'receipt'))
      return objectOf({
        ok: literalValue(true),
        state: validateVariableRuntimeState,
        receipt: objectOf<OperationSuccess>({
          index: nonnegativeInteger,
          path: stringValue,
          value: optional(validateVariableJson),
        }),
      })(value, path);
    return objectOf({ ok: literalValue(true), state: validateVariableRuntimeState })(value, path);
  }
  const error = objectValue(source.error, `${path}.error`);
  if (Object.hasOwn(error, 'index'))
    return objectOf({
      ok: literalValue(false),
      error: objectOf<OperationFailure>({ ...diagnosticFields, index: nonnegativeInteger, path: stringValue }),
    })(value, path);
  return objectOf({ ok: literalValue(false), error: objectOf<VariableDiagnostic>(diagnosticFields) })(value, path);
};
export type NumericLowerOp = 'minimum' | 'exclusiveMinimum';
export type NumericUpperOp = 'maximum' | 'exclusiveMaximum';
export interface EffectiveNumericBounds {
  lower?: { op: NumericLowerOp; value: number };
  upper?: { op: NumericUpperOp; value: number };
  duplicateLower: boolean;
  duplicateUpper: boolean;
}
export function effectiveNumericBounds(node: JsonObject): EffectiveNumericBounds {
  const min = typeof node.minimum === 'number' && Number.isFinite(node.minimum) ? node.minimum : undefined;
  const exMin =
    typeof node.exclusiveMinimum === 'number' && Number.isFinite(node.exclusiveMinimum)
      ? node.exclusiveMinimum
      : undefined;
  const max = typeof node.maximum === 'number' && Number.isFinite(node.maximum) ? node.maximum : undefined;
  const exMax =
    typeof node.exclusiveMaximum === 'number' && Number.isFinite(node.exclusiveMaximum)
      ? node.exclusiveMaximum
      : undefined;
  const lower =
    min !== undefined && exMin !== undefined
      ? exMin >= min
        ? { op: 'exclusiveMinimum' as const, value: exMin }
        : { op: 'minimum' as const, value: min }
      : exMin !== undefined
        ? { op: 'exclusiveMinimum' as const, value: exMin }
        : min !== undefined
          ? { op: 'minimum' as const, value: min }
          : undefined;
  const upper =
    max !== undefined && exMax !== undefined
      ? exMax <= max
        ? { op: 'exclusiveMaximum' as const, value: exMax }
        : { op: 'maximum' as const, value: max }
      : exMax !== undefined
        ? { op: 'exclusiveMaximum' as const, value: exMax }
        : max !== undefined
          ? { op: 'maximum' as const, value: max }
          : undefined;
  return {
    lower,
    upper,
    duplicateLower: min !== undefined && exMin !== undefined,
    duplicateUpper: max !== undefined && exMax !== undefined,
  };
}
export function schemaRangeError(node: JsonObject, baseType?: string): string | undefined {
  const type = baseType ?? (Array.isArray(node.type) ? node.type.find(item => item !== 'null') : node.type);
  if (type === 'number' || type === 'integer') {
    const { lower, upper } = effectiveNumericBounds(node);
    if (!lower || !upper) return undefined;
    const lo = `${lower.op === 'exclusiveMinimum' ? '>' : '≥'} ${lower.value}`;
    const hi = `${upper.op === 'exclusiveMaximum' ? '<' : '≤'} ${upper.value}`;
    if (type === 'integer') {
      const minInt = lower.op === 'exclusiveMinimum' ? Math.floor(lower.value) + 1 : Math.ceil(lower.value);
      const maxInt = upper.op === 'exclusiveMaximum' ? Math.ceil(upper.value) - 1 : Math.floor(upper.value);
      if (minInt > maxInt) return `取值范围冲突：下限（${lo}）与上限（${hi}）之间没有合法整数。`;
      return undefined;
    }
    if (
      lower.value > upper.value ||
      (lower.value === upper.value && (lower.op === 'exclusiveMinimum' || upper.op === 'exclusiveMaximum'))
    ) {
      return `取值范围冲突：下限（${lo}）与上限（${hi}）之间没有合法数值。`;
    }
    return undefined;
  }
  const pair =
    type === 'string'
      ? (['minLength', 'maxLength', '最短长度', '最长长度', '长度'] as const)
      : type === 'array'
        ? (['minItems', 'maxItems', '最少数组项', '最多数组项', '数组项数量'] as const)
        : type === 'object'
          ? (['minProperties', 'maxProperties', '最少对象字段', '最多对象字段', '对象字段数量'] as const)
          : undefined;
  if (!pair) return undefined;
  const [minKey, maxKey, minLabel, maxLabel, unit] = pair;
  const min = typeof node[minKey] === 'number' ? node[minKey] : undefined;
  const max = typeof node[maxKey] === 'number' ? node[maxKey] : undefined;
  if (min !== undefined && (!Number.isInteger(min) || min < 0)) return `${unit}限制必须是不小于 0 的整数。`;
  if (max !== undefined && (!Number.isInteger(max) || max < 0)) return `${unit}限制必须是不小于 0 的整数。`;
  if (min !== undefined && max !== undefined && min > max)
    return `取值范围冲突：${minLabel}（${min}）不能大于${maxLabel}（${max}）。`;
  return undefined;
}

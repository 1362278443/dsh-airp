import { decodeValidatorKey, decodeValidatorPointer, encodeValidatorData } from './schema-keys.js';
import { z } from 'zod';
import { executeScopedZodRule } from './zod-rule-execution.js';
// These static CommonJS imports are bundled by esbuild, not resolved by the VM.
const { default: ucs2length } =
  require('ajv/dist/runtime/ucs2length.js') as typeof import('ajv/dist/runtime/ucs2length.js');
const { default: equal } = require('ajv/dist/runtime/equal.js') as typeof import('ajv/dist/runtime/equal.js');
import { applyOperation, assertModelPermission, assertModelReplacement } from './machine.js';
import { createTemplateVariables as createTemplateVariableAdapter } from './template-adapter.js';
import type { TemplateVariablesContext } from './template-adapter.js';
import { createScriptVariableBindings as createScriptVariablePort } from './script-variable-port.js';
import type { ScriptVariableContext } from './script-variable-port.js';
export { createVariableBindings, installVariableBindings } from '../../shared/variables/script-variable-bindings.js';
import { parseVariablePath, formatVariablePath } from '../../shared/variables/variable-path.js';
import { validateVariableOperation, validateVariableValues } from '../../shared/variables/variables.js';
import type {
  ItemEvaluation,
  VariableActor,
  VariableDiagnostic,
  VariableErrorStage,
  VariableOperation,
  VariableValuesEvaluation,
} from '../../shared/variables/variables.js';
import { validateVariableRuntimeState } from '../../shared/core/model.js';
import type { JsonObject, JsonValue, VariableRuntimeState } from '../../shared/core/model.js';
import type { PreparedDefinition } from './schema.js';

// Capture the JSON boundary before author code can modify globals or prototypes.
const jsonStringify = JSON.stringify;
const jsonKeys = Object.keys;
const jsonDescriptor = Object.getOwnPropertyDescriptor;
const jsonCreate = Object.create;
const jsonDefine = Object.defineProperty;
const jsonPrototype = Object.getPrototypeOf;
const jsonSetPrototype = Object.setPrototypeOf;
const jsonObjectPrototype = Object.prototype;
const jsonArrayPrototype = Array.prototype;
const jsonIsArray = Array.isArray;
const jsonFinite = Number.isFinite;
const JsonError = Error;
// Tree operations and bundled validators call these VM intrinsics with private
// values/definitions. Keep their functions, prototypes and global bindings stable
// before any author code runs; a captured stringify alone cannot protect reads.
const intrinsicBindings = {
  Object,
  Array,
  Function,
  String,
  Number,
  Boolean,
  Set,
  Map,
  WeakSet,
  WeakMap,
  RegExp,
  JSON,
  Math,
  Reflect,
};
const intrinsicDescriptors = Object.getOwnPropertyDescriptors;
const intrinsicFreeze = Object.freeze;
const intrinsicObjects = [
  ...Object.values(intrinsicBindings),
  Object.prototype,
  Array.prototype,
  Function.prototype,
  String.prototype,
  Number.prototype,
  Boolean.prototype,
  Set.prototype,
  Map.prototype,
  WeakSet.prototype,
  WeakMap.prototype,
  RegExp.prototype,
  Object.getPrototypeOf([][Symbol.iterator]()),
  Object.getPrototypeOf(new Set()[Symbol.iterator]()),
  Object.getPrototypeOf(new Map()[Symbol.iterator]()),
  Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())),
];
let intrinsicsLocked = false;
function lockVariableIntrinsics(): void {
  if (intrinsicsLocked) return;
  for (let index = 0; index < intrinsicObjects.length; index++) {
    const object = intrinsicObjects[index],
      descriptors = intrinsicDescriptors(object) as Record<PropertyKey, PropertyDescriptor>;
    const keys = Reflect.ownKeys(descriptors);
    for (let keyIndex = 0; keyIndex < keys.length; keyIndex++) {
      const descriptor = descriptors[keys[keyIndex]];
      for (const value of [descriptor.value, descriptor.get, descriptor.set])
        if (typeof value === 'function') intrinsicFreeze(value);
    }
    intrinsicFreeze(object);
  }
  for (const [name, value] of Object.entries(intrinsicBindings))
    jsonDefine(globalThis, name, { value, writable: false, configurable: false });
  intrinsicsLocked = true;
}
export function createTemplateVariables(context: TemplateVariablesContext) {
  lockVariableIntrinsics();
  return createTemplateVariableAdapter(context);
}
export function createScriptVariableBindings(context: ScriptVariableContext) {
  lockVariableIntrinsics();
  return createScriptVariablePort(context);
}
type Ancestor = { value: object; parent?: Ancestor };
/** Copy only JSON data; transport copies also remove all prototype hooks. */
function detachedJson(value: unknown, ancestors?: Ancestor, stripPrototypes = true): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && jsonFinite(value)) return value;
  if (typeof value !== 'object' || !value) throw new JsonError('Rule output must contain only finite JSON data');
  for (let cursor = ancestors; cursor; cursor = cursor.parent)
    if (cursor.value === value) throw new JsonError('Rule output must be acyclic JSON');
  const parent = { value, parent: ancestors };
  const array = jsonIsArray(value);
  if (!array && jsonPrototype(value) !== jsonObjectPrototype && jsonPrototype(value) !== null)
    throw new JsonError('Rule output must contain plain JSON objects');
  const result: JsonObject | JsonValue[] = array
    ? jsonSetPrototype([], stripPrototypes ? null : jsonArrayPrototype)
    : jsonCreate(stripPrototypes ? null : jsonObjectPrototype);
  const keys = array ? undefined : jsonKeys(value);
  const length = array ? value.length : keys!.length;
  for (let index = 0; index < length; index++) {
    const key = array ? index : keys![index];
    const descriptor = jsonDescriptor(value, key);
    if (!descriptor || !('value' in descriptor))
      throw new JsonError('Rule output cannot contain array holes or accessors');
    jsonDefine(result, key, {
      value: detachedJson(descriptor.value, parent, stripPrototypes),
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  return result;
}
/** Captured stringify receives a fresh graph whose objects AND arrays have no prototypes. */
export function serializeVariableResult(result: unknown): string {
  return jsonStringify(detachedJson(result));
}
export function cloneVariableData<T>(value: T): T {
  return detachedJson(value, undefined, false) as T;
}

z.config({ jitless: true });
// Ajv standalone references only these helpers for the accepted schema vocabulary.
// This resolver closes over bundled realm functions, never the host's require.
export function validatorHelper(name: string): { default: unknown } {
  if (name === 'ajv/dist/runtime/ucs2length') return { default: ucs2length };
  if (name === 'ajv/dist/runtime/equal') return { default: equal };
  throw Error(`Unsupported standalone validator helper: ${name}`);
}
type RuleSource = (
  zod: typeof z,
  registerVariableRules: (schema: unknown) => void,
  registerMvuSchema: (schema: unknown) => void,
) => void;
type SchemaIssue = {
  instancePath: string;
  message?: string;
  params?: { missingProperty?: string; additionalProperty?: string };
};
type Validator = ((values: JsonObject) => boolean) & { errors?: SchemaIssue[] };
function issuePath(issue: SchemaIssue, values: JsonObject): string {
  const parts: Array<string | number> = [];
  let value: JsonValue | undefined = values;
  for (const token of issue.instancePath.split('/').slice(1)) {
    const key = token.replace(/~1/g, '/').replace(/~0/g, '~');
    const part: string | number = Array.isArray(value) ? Number(key) : key;
    parts.push(part);
    value = value && typeof value === 'object' && Object.hasOwn(value, part) ? (value as JsonObject)[part] : undefined;
  }
  const field = issue.params?.missingProperty ?? issue.params?.additionalProperty;
  if (field !== undefined) parts.push(field);
  return formatVariablePath(parts);
}
export function diagnostic(error: unknown, stage: VariableErrorStage, sourceLines = 1): VariableDiagnostic {
  try {
    const object =
      error && typeof error === 'object'
        ? (error as { message?: string; stack?: string; issues?: Array<{ path: PropertyKey[]; message: string }> })
        : {};
    const source = object.stack?.match(/variable-rules\.js:(\d+)(?::(\d+))?/);
    const isRule = ['registration', 'script', 'parse', 'output'].includes(stage);
    const result: VariableDiagnostic = {
      code: isRule ? 'rule' : stage === 'definition' ? 'schema' : (stage as VariableDiagnostic['code']),
      stage,
      reason: typeof object.message === 'string' ? object.message : String(error),
    };
    if (error instanceof z.core.$ZodAsyncError)
      result.reason = 'Async variable rules are not supported; use synchronous Zod transforms.';
    if (isRule) {
      result.line = source ? Number(source[1]) : sourceLines;
      if (source?.[2]) result.column = Number(source[2]);
    }
    if (Array.isArray(object.issues))
      result.issues = object.issues.map(issue => ({
        path: formatVariablePath(issue.path.map(key => (typeof key === 'number' ? key : String(key)))),
        message: issue.message,
      }));
    return result;
  } catch {
    // Never inspect a secondary exception raised by a proxy/getter/conversion hook.
    return { code: 'rule', stage, reason: 'Rule threw an unreadable exception', line: sourceLines };
  }
}
/** All functions and author code here live inside the same isolated VM realm. */
export function createEvaluator(
  prepared: PreparedDefinition,
  rawValidate: Validator,
  loadRules?: RuleSource,
  compatibilityParse?: (state: VariableRuntimeState) => VariableValuesEvaluation,
) {
  lockVariableIntrinsics();
  const validate: Validator = values => {
    const valid = rawValidate(encodeValidatorData(values) as JsonObject);
    validate.errors = rawValidate.errors?.map(issue => {
      const result = {
        ...issue,
        instancePath: decodeValidatorPointer(issue.instancePath),
        params: { ...issue.params },
      };
      if (issue.params?.missingProperty !== undefined) {
        result.params.missingProperty = decodeValidatorKey(issue.params.missingProperty);
        result.message = `must have required property '${result.params.missingProperty}'`;
      }
      if (issue.params?.additionalProperty !== undefined) {
        result.params.additionalProperty = decodeValidatorKey(issue.params.additionalProperty);
        result.message = `must NOT have additional property '${result.params.additionalProperty}'`;
      }
      return result;
    });
    return valid;
  };
  let rule: z.ZodType | undefined;
  let target: 'tree' | 'mvu' = 'tree';
  let registrationFailure: VariableDiagnostic | undefined;
  let loaded = false;
  const lines = Math.max(1, (prepared.definition.rulesSource ?? '').split('\n').length);
  function register(schema: unknown, mode: typeof target): void {
    if (rule || registrationFailure) {
      registrationFailure = diagnostic(Error('Exactly one variable rule must be registered'), 'registration', lines);
      throw Error(registrationFailure.reason);
    }
    if (!(schema instanceof z.ZodType)) {
      registrationFailure = diagnostic(Error('Registration requires a Zod schema'), 'registration', lines);
      throw Error(registrationFailure.reason);
    }
    rule = schema;
    target = mode;
  }
  function parse(state: VariableRuntimeState): VariableValuesEvaluation {
    let stage: VariableErrorStage = 'script';
    try {
      if (!loaded) {
        if (loadRules) {
          loadRules(
            z,
            schema => register(schema, 'tree'),
            schema => register(schema, 'mvu'),
          );
          if (!rule)
            registrationFailure = diagnostic(Error('Source did not register a variable rule'), 'registration', lines);
        }
        loaded = true;
      }
      if (registrationFailure) return { ok: false, error: registrationFailure };
      let next = validateVariableRuntimeState(state);
      if (compatibilityParse) {
        const compatible = compatibilityParse(next);
        if (!compatible.ok) return compatible;
        next = compatible.state;
      }
      if (rule) {
        stage = 'parse';
        if (target === 'mvu' && !Object.hasOwn(next.values, 'stat_data'))
          throw Error('registerMvuSchema requires real stat_data');
        const parsed = executeScopedZodRule(rule, next.values, target === 'mvu' ? 'stat_data' : 'tree', {
          jitless: true,
        });
        if (target === 'mvu') next.values.stat_data = parsed as JsonValue;
        else next.values = parsed as JsonObject;
      }
      stage = 'output';
      next = validateVariableRuntimeState(detachedJson(next, undefined, false));
      if (!next.values || typeof next.values !== 'object' || jsonIsArray(next.values))
        throw new JsonError('Rule output must be a JSON object');
      stage = 'schema';
      if (!validate(next.values))
        return {
          ok: false,
          error: {
            code: 'schema',
            stage,
            reason: (validate.errors ?? [])
              .map(issue => `${issue.instancePath || '/'} ${issue.message ?? 'invalid'}`)
              .join('; '),
            issues: (validate.errors ?? []).map(issue => ({
              path: issuePath(issue, next.values),
              message: issue.message ?? 'invalid',
            })),
          },
        };
      return { ok: true, state: next };
    } catch (error) {
      const detail = registrationFailure ?? diagnostic(error, stage, lines);
      if (stage === 'parse' && target === 'mvu' && detail.issues)
        detail.issues = detail.issues.map(issue => ({
          ...issue,
          path: formatVariablePath(['stat_data', ...parseVariablePath(issue.path)]),
        }));
      return { ok: false, error: detail };
    }
  }
  function evaluateItem(input: {
    state: VariableRuntimeState;
    actor: VariableActor;
    operation: VariableOperation;
    index?: number;
  }): ItemEvaluation {
    const { state, actor, operation, index = 0 } = input;
    const values = state.values;
    let stage: VariableErrorStage = 'operation';
    try {
      validateVariableOperation(operation);
      stage = 'path';
      parseVariablePath(operation.path);
      if (operation.op === 'move') parseVariablePath(operation.from);
      stage = 'permission';
      if (actor === 'model') assertModelPermission(values, prepared.definition.schema, operation);
      stage = 'operation';
      const candidate = applyOperation(values, operation);
      const result = parse({ ...state, values: candidate });
      if (!result.ok) return { ok: false, error: { ...result.error, index, path: operation.path } };
      let value: JsonValue | undefined = result.state.values;
      for (const part of parseVariablePath(operation.path))
        value =
          value && typeof value === 'object' && Object.hasOwn(value, part) ? (value as JsonObject)[part] : undefined;
      return {
        ok: true,
        state: result.state,
        receipt: { index, path: operation.path, ...(value === undefined ? {} : { value }) },
      };
    } catch (error) {
      return { ok: false, error: { ...diagnostic(error, stage, lines), index, path: operation.path } };
    }
  }
  function replace(input: {
    state: VariableRuntimeState;
    actor: VariableActor;
    replacement: JsonObject;
    mvu?: VariableRuntimeState['mvu'];
  }): VariableValuesEvaluation {
    let stage: VariableErrorStage = 'operation';
    try {
      const replacement = validateVariableValues(input.replacement);
      stage = 'permission';
      if (input.actor === 'model') assertModelReplacement(input.state.values, prepared.definition.schema, replacement);
      return parse({ ...input.state, values: replacement, ...(input.mvu !== undefined ? { mvu: input.mvu } : {}) });
    } catch (error) {
      return { ok: false, error: diagnostic(error, stage, lines) };
    }
  }
  return { initialize: parse, evaluateItem, replace };
}

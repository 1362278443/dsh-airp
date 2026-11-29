import type { JsonObject, JsonValue } from '../../shared/core/model.js';
import { nonnegativeInteger, numberValue, objectValue, stringValue } from '../../shared/core/model.js';
import { parseVariablePath } from '../../shared/variables/variable-path.js';
import { validateVariableOperation } from '../../shared/variables/variables.js';
import type { VariableOperation, VariablePosition } from '../../shared/variables/variables.js';

type Collection = JsonObject | JsonValue[];
type Parts = Array<string | number>;
type Location = { parent: Collection; key: string | number; value: JsonValue };

function cloneJson(value: unknown, ancestors = new Set<object>()): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return numberValue(value);
  if (typeof value !== 'object' || ancestors.has(value)) throw new Error('Expected acyclic JSON value');
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index++) {
        if (!Object.hasOwn(value, index)) throw new Error('Sparse arrays are not JSON variable values');
      }
      return value.map(item => cloneJson(item, ancestors));
    }
    const source = objectValue(value);
    const result: JsonObject = {};
    for (const key of Object.keys(source)) set(result, key, cloneJson(source[key], ancestors));
    return result;
  } finally {
    ancestors.delete(value);
  }
}

function collection(value: JsonValue): Collection {
  if (value === null || typeof value !== 'object') throw new Error('Path must point to an object or array');
  return value;
}

function child(parent: Collection, key: string | number): JsonValue {
  if (Array.isArray(parent)) {
    if (typeof key !== 'number' || key >= parent.length || !Object.hasOwn(parent, key))
      throw new Error('Array path must name an existing index');
    return parent[key];
  }
  if (typeof key !== 'string' || !Object.hasOwn(parent, key))
    throw new Error('Object path must name an existing own key');
  return parent[key];
}

function resolve(root: JsonObject, parts: Parts): JsonValue {
  let value: JsonValue = root;
  for (const part of parts) value = child(collection(value), part);
  return value;
}

function locate(root: JsonObject, parts: Parts): Location {
  if (parts.length === 0) throw new Error('Operation requires a non-root path');
  const parent = collection(resolve(root, parts.slice(0, -1)));
  const key = parts[parts.length - 1];
  return { parent, key, value: child(parent, key) };
}

function set(target: Collection, key: string | number, value: JsonValue): void {
  Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });
}

function remove(location: Location): void {
  if (Array.isArray(location.parent)) location.parent.splice(location.key as number, 1);
  else delete location.parent[location.key as string];
}

function position(target: Collection, operation: VariablePosition, removingFromTarget = false): string | number {
  if (Array.isArray(target)) {
    if (Object.hasOwn(operation, 'key')) throw new Error('Array destination cannot use key');
    const length = target.length - Number(removingFromTarget);
    const index = Object.hasOwn(operation, 'index') ? nonnegativeInteger(operation.index, 'index') : length;
    if (index > length) throw new Error('Insertion index exceeds array length');
    return index;
  }
  if (!Object.hasOwn(operation, 'key') || Object.hasOwn(operation, 'index'))
    throw new Error('Object destination requires key and cannot use index');
  const key = stringValue(operation.key, 'key');
  if (Object.hasOwn(target, key)) throw new Error('Object destination key already exists');
  return key;
}

function insert(target: Collection, key: string | number, value: JsonValue): void {
  if (Array.isArray(target)) target.splice(key as number, 0, value);
  else set(target, key, value);
}

/** Apply one atomic operation to a detached JSON tree; both input arguments remain untouched. */
export function applyOperation(values: JsonObject, operation: VariableOperation): JsonObject {
  operation = validateVariableOperation(operation);
  objectValue(values, 'values');
  const next = cloneJson(values) as JsonObject;
  const parts = parseVariablePath(operation.path);
  switch (operation.op) {
    case 'replace': {
      const location = locate(next, parts);
      set(location.parent, location.key, cloneJson(operation.value));
      break;
    }
    case 'add': {
      const location = locate(next, parts);
      set(location.parent, location.key, numberValue(numberValue(location.value) + operation.value, 'sum'));
      break;
    }
    case 'insert': {
      const target = collection(resolve(next, parts));
      insert(target, position(target, operation), cloneJson(operation.value));
      break;
    }
    case 'remove':
      remove(locate(next, parts));
      break;
    case 'move': {
      const from = parseVariablePath(operation.from);
      const source = locate(next, from);
      if (parts.length >= from.length && from.every((part, index) => part === parts[index]))
        throw new Error('Move destination is inside the source value');
      // Bind the destination before removal shifts any ancestor array indices.
      const target = collection(resolve(next, parts));
      const key = position(target, operation, source.parent === target && Array.isArray(target));
      remove(source);
      insert(target, key, source.value);
      break;
    }
  }
  return next;
}

function schemaChild(schema: JsonObject, key: string | number): JsonObject {
  const candidate =
    typeof key === 'number'
      ? schema.items
      : schema.properties &&
          typeof schema.properties === 'object' &&
          !Array.isArray(schema.properties) &&
          Object.hasOwn(schema.properties, key)
        ? schema.properties[key]
        : schema.additionalProperties;
  return candidate && typeof candidate === 'object' && !Array.isArray(candidate) ? candidate : {};
}
function sameValue(a: JsonValue | undefined, b: JsonValue | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(key => Object.hasOwn(b, key) && sameValue((a as JsonObject)[key], (b as JsonObject)[key]))
  );
}
function own(value: JsonValue | undefined, key: string | number): JsonValue | undefined {
  return value && typeof value === 'object' && Object.hasOwn(value, key) ? (value as JsonObject)[key] : undefined;
}
function preserveReadOnly(schema: JsonObject, before: JsonValue | undefined, after: JsonValue | undefined): void {
  if (schema.readOnly === true && !sameValue(before, after)) throw Error('Model cannot modify readOnly fields');
  const keys = new Set([
    ...Object.keys(before && typeof before === 'object' ? before : {}),
    ...Object.keys(after && typeof after === 'object' ? after : {}),
  ]);
  for (const key of keys) {
    const part = Array.isArray(before) || Array.isArray(after) ? Number(key) : key;
    preserveReadOnly(schemaChild(schema, part), own(before, part), own(after, part));
  }
}
/** Whole-object replacement is a separate permission-aware action, never a root operation. */
export function assertModelReplacement(values: JsonObject, schema: JsonObject, replacement: JsonObject): void {
  preserveReadOnly(schema, values, replacement);
}
/** Inspect operation effects before applying the operation or executing author rules. */
export function assertModelPermission(values: JsonObject, schema: JsonObject, operation: VariableOperation): void {
  const locateSchema = (parts: Parts) => {
    let node = schema;
    let value: JsonValue | undefined = values;
    for (const part of parts) {
      if (node.readOnly === true) throw Error('Model cannot modify a readOnly collection');
      value = own(value, part);
      node = schemaChild(node, part);
    }
    if (node.readOnly === true) throw Error('Model cannot modify a readOnly field');
    return { node, value };
  };
  const shifted = (parts: Parts, start: number, delta: number, inserted?: JsonValue) => {
    const { node, value } = locateSchema(parts);
    if (!Array.isArray(value)) return;
    for (let i = start; i < value.length; i++)
      preserveReadOnly(schemaChild(node, i), value[i], delta === 1 && i === start ? inserted : value[i - delta]);
  };
  const parts = parseVariablePath(operation.path);
  const target = locateSchema(parts);
  if (operation.op === 'replace') preserveReadOnly(target.node, target.value, operation.value);
  if (operation.op === 'remove') {
    preserveReadOnly(target.node, target.value, undefined);
    const last = parts.at(-1);
    if (typeof last === 'number') shifted(parts.slice(0, -1), last, -1);
  }
  if (operation.op === 'insert' || operation.op === 'move') {
    if (Array.isArray(target.value)) {
      const index = operation.index ?? target.value.length;
      if (schemaChild(target.node, index).readOnly === true) throw Error('Model cannot insert a readOnly field');
      shifted(
        parts,
        index,
        1,
        operation.op === 'insert' ? operation.value : locateSchema(parseVariablePath(operation.from)).value,
      );
    } else if (operation.key !== undefined && schemaChild(target.node, operation.key).readOnly === true)
      throw Error('Model cannot insert a readOnly field');
  }
  if (operation.op === 'move') {
    const from = parseVariablePath(operation.from);
    const source = locateSchema(from);
    preserveReadOnly(source.node, source.value, undefined);
    const last = from.at(-1);
    if (typeof last === 'number') shifted(from.slice(0, -1), last, -1);
  }
}

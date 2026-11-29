import type { JsonObject, JsonValue } from '../../shared/core/model.js';
import { objectValue } from '../../shared/core/model.js';
import { formatVariablePath, parseVariablePath } from '../../shared/variables/variable-path.js';
import { validateVariableJson } from '../../shared/variables/variables.js';
import type { OperationFailure, VariableOperation, VariableWrite } from '../../shared/variables/variables.js';
export type JSONPatchOperation =
  | { op: 'add' | 'replace' | 'test'; path: string; value?: unknown }
  | { op: 'remove'; path: string }
  | { op: 'move'; path: string; from: string }
  | { op: 'copy'; path: string; from: string };
export interface JSONPatchResult {
  json: unknown;
  previousJson: unknown;
  undo: JSONPatchOperation[];
  redo: JSONPatchOperation[];
}

type Parts = Array<string | number>;
type Collection = JsonObject | JsonValue[];
export interface FailedTreeOperation {
  operation: VariableOperation;
  failure: OperationFailure;
  retryable: boolean;
}
export function treeValueAt(value: JsonValue, parts: Parts): JsonValue {
  for (const key of parts) {
    if (
      value === null ||
      typeof value !== 'object' ||
      (Array.isArray(value) ? typeof key !== 'number' : typeof key !== 'string') ||
      !Object.hasOwn(value, key)
    )
      throw Error('路径不存在，请重新读取变量。');
    value = (value as JsonObject)[key];
  }
  return value;
}
function collectionAt(value: JsonObject, parts: Parts): Collection {
  const target = treeValueAt(value, parts);
  if (!target || typeof target !== 'object') throw Error('路径必须指向对象或数组。');
  return target;
}
function pointerParts(value: JsonObject, pointer: string, insertion = false): Parts {
  if (pointer === '') return [];
  if (!pointer.startsWith('/') || /~(?![01])/u.test(pointer)) throw Error('无效的树形路径。');
  const tokens = pointer
    .slice(1)
    .split('/')
    .map(key => key.replace(/~1/g, '/').replace(/~0/g, '~'));
  const parts: Parts = [];
  for (const [index, token] of tokens.entries()) {
    const parent = collectionAt(value, parts),
      last = index === tokens.length - 1;
    if (Array.isArray(parent)) {
      const key =
        insertion && last && token === '-' ? parent.length : /^(0|[1-9][0-9]*)$/.test(token) ? Number(token) : NaN;
      if (
        !Number.isSafeInteger(key) ||
        key < 0 ||
        key > parent.length ||
        ((!insertion || !last) && key === parent.length)
      )
        throw Error('数组下标无效。');
      parts.push(key);
    } else parts.push(token);
    if (!last) treeValueAt(value, parts);
  }
  return parts;
}
function set(parent: Collection, key: string | number, value: JsonValue) {
  Object.defineProperty(parent, key, { value, configurable: true, enumerable: true, writable: true });
}
/** Copy only writable ancestors; move destinations bind before source removal. */
export function applyTreeOperation(value: JsonObject, operation: VariableOperation): JsonObject {
  const parts = parseVariablePath(operation.path),
    next = { ...value },
    copied = new WeakSet<object>([next]);
  const writableCollection = (path: Parts): Collection => {
    let parent: Collection = next;
    for (const key of path) {
      const child = treeValueAt(parent, [key]);
      if (!child || typeof child !== 'object') throw Error('路径必须指向对象或数组。');
      if (copied.has(child)) parent = child;
      else {
        const copy = Array.isArray(child) ? child.slice() : { ...child };
        set(parent, key, copy);
        copied.add(copy);
        parent = copy;
      }
    }
    return parent;
  };
  if (operation.op === 'insert' || operation.op === 'move') {
    const parent = writableCollection(parts);
    let child: JsonValue;
    if (operation.op === 'move') {
      const from = parseVariablePath(operation.from);
      if (!from.length || from.every((key, i) => key === parts[i])) throw Error('不能移动根或把值移到自己的内部。');
      const sourceParent = writableCollection(from.slice(0, -1)),
        key = from.at(-1)!;
      child = treeValueAt(next, from);
      if (
        Array.isArray(parent)
          ? operation.key !== undefined
          : operation.key === undefined || Object.hasOwn(parent, operation.key)
      )
        throw Error('目标键无效或已经存在。');
      if (Array.isArray(sourceParent)) sourceParent.splice(key as number, 1);
      else delete sourceParent[key as string];
    } else child = validateVariableJson(operation.value);
    if (Array.isArray(parent)) {
      const index = operation.index ?? parent.length;
      if (!Number.isSafeInteger(index) || index < 0 || index > parent.length || operation.key !== undefined)
        throw Error('插入下标无效。');
      parent.splice(index, 0, child);
    } else {
      if (operation.key === undefined || operation.index !== undefined || Object.hasOwn(parent, operation.key))
        throw Error('目标键无效或已经存在。');
      set(parent, operation.key, child);
    }
  } else {
    if (!parts.length) throw Error('根集合只能新增字段，不能替换或删除。');
    const parent = writableCollection(parts.slice(0, -1)),
      key = parts.at(-1)!,
      previous = treeValueAt(next, parts);
    if (operation.op === 'remove') {
      if (Array.isArray(parent)) parent.splice(key as number, 1);
      else delete parent[key as string];
    } else
      set(
        parent,
        key,
        operation.op === 'add'
          ? validateVariableJson(Number(previous) + operation.value)
          : validateVariableJson(operation.value),
      );
  }
  return next;
}
/** Only JSONEditor's completed redo document is a user action; typing has no patchResult. */
export function patchToVariableOperations(patch: Pick<JSONPatchResult, 'previousJson' | 'redo'>): VariableOperation[] {
  // JSONEditor owns a JSON baseline; introduced values receive detached validation below.
  let baseline = objectValue(patch.previousJson) as JsonObject;
  const operations: VariableOperation[] = [];
  for (const item of patch.redo) {
    if (item.op === 'test') continue;
    if (!item.path) throw Error('根集合只能新增字段，不能替换或删除。');
    let operation: VariableOperation;
    if (item.op === 'move') {
      const from = pointerParts(baseline, item.from);
      if (!from.length) throw Error('不能移动根集合。');
      if (item.from === item.path) continue; // Object key ordering has no variable-value effect.
      // JSON Patch resolves a move destination after removal; native move binds it before.
      const removed = applyTreeOperation(baseline, { op: 'remove', path: formatVariablePath(from) });
      const destination = pointerParts(removed, item.path, true),
        parentParts = destination.slice(0, -1);
      const sourceParent = from.slice(0, -1),
        removedIndex = from.at(-1);
      if (
        typeof removedIndex === 'number' &&
        sourceParent.every((key, i) => parentParts[i] === key) &&
        typeof parentParts[sourceParent.length] === 'number' &&
        (parentParts[sourceParent.length] as number) >= removedIndex
      )
        parentParts[sourceParent.length] = (parentParts[sourceParent.length] as number) + 1;
      const key = destination.at(-1)!;
      operation = {
        op: 'move',
        from: formatVariablePath(from),
        path: formatVariablePath(parentParts),
        ...(typeof key === 'number' ? { index: key } : { key }),
      };
    } else {
      const destination = pointerParts(baseline, item.path, item.op === 'add' || item.op === 'copy'),
        parentParts = destination.slice(0, -1),
        key = destination.at(-1)!,
        parent = collectionAt(baseline, parentParts);
      if (item.op === 'remove') operation = { op: 'remove', path: formatVariablePath(destination) };
      else {
        const value =
          item.op === 'copy' ? treeValueAt(baseline, pointerParts(baseline, item.from)) : (item.value as JsonValue);
        operation =
          item.op === 'replace' || (!Array.isArray(parent) && Object.hasOwn(parent, key))
            ? { op: 'replace', path: formatVariablePath(destination), value }
            : {
                op: 'insert',
                path: formatVariablePath(parentParts),
                ...(Array.isArray(parent) ? { index: key as number } : { key: key as string }),
                value,
              };
      }
    }
    baseline = applyTreeOperation(baseline, operation);
    if (operation.op === 'replace' || operation.op === 'insert')
      operation.value = treeValueAt(baseline, affectedPaths(operation)[0]);
    operations.push(operation);
  }
  return operations;
}
function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
function operationArrays(value: JsonObject, operation: VariableOperation): Parts[] {
  const paths = [
      parseVariablePath(operation.path),
      ...(operation.op === 'move' ? [parseVariablePath(operation.from)] : []),
    ],
    arrays: Parts[] = [];
  for (const parts of paths) {
    for (let i = 0; i <= parts.length; i++) {
      const parent = parts.slice(0, i);
      try {
        if (Array.isArray(treeValueAt(value, parent))) arrays.push(parent);
      } catch {
        break;
      }
    }
  }
  return arrays;
}
/** Rebase only when array identity is provable. Ambiguous array drafts remain in the error list. */
export function restoreFailedDrafts(
  value: JsonObject,
  baseline: JsonObject,
  failed: FailedTreeOperation[],
): { value: JsonObject; failed: FailedTreeOperation[] } {
  let draft = value;
  const retained = failed.map(item => {
    let retryable = item.retryable;
    for (const parts of operationArrays(baseline, item.operation)) {
      try {
        if (!same(treeValueAt(baseline, parts), treeValueAt(value, parts))) retryable = false;
      } catch {
        retryable = false;
      }
    }
    if (retryable) {
      try {
        draft = applyTreeOperation(draft, item.operation);
      } catch {
        retryable = false;
      }
    }
    return { ...item, retryable };
  });
  return { value: draft, failed: retained };
}
export function reconcileVariableWrite(baseline: JsonObject, operations: VariableOperation[], result: VariableWrite) {
  const failed = result.failed.map(failure => {
    const operation = operations[failure.index];
    // Any successful or failed array structural action before this item invalidates its indexes.
    const arrays = [...operationArrays(baseline, operation), ...operationArrays(result.values, operation)];
    const changedBefore = operations.slice(0, failure.index).some(previous => {
      if (previous.op !== 'insert' && previous.op !== 'remove' && previous.op !== 'move') return false;
      return arrays.some(parts =>
        [previous.path, ...(previous.op === 'move' ? [previous.from] : [])].some(path => {
          const target = parseVariablePath(path);
          return parts.every((key, i) => target[i] === key) || target.every((key, i) => parts[i] === key);
        }),
      );
    });
    return { operation, failure, retryable: !changedBefore };
  });
  return restoreFailedDrafts(result.values, baseline, failed);
}

export function affectedPaths(operation: VariableOperation): Parts[] {
  const path = parseVariablePath(operation.path);
  const destination =
    operation.op === 'insert' || operation.op === 'move'
      ? [
          ...path,
          ...(operation.key !== undefined ? [operation.key] : operation.index !== undefined ? [operation.index] : []),
        ]
      : path;
  return [destination, ...(operation.op === 'move' ? [parseVariablePath(operation.from)] : [])];
}
/** Collection paths name the parent; only the inserted/moved child replaces an existing draft. */
export function remainingFailedOperations(
  failed: FailedTreeOperation[],
  operations: VariableOperation[],
): FailedTreeOperation[] {
  return failed.filter(
    item =>
      !affectedPaths(item.operation).some(left =>
        operations.some(operation =>
          affectedPaths(operation).some(
            right => left.every((key, i) => right[i] === key) || right.every((key, i) => left[i] === key),
          ),
        ),
      ),
  );
}

/** Build the exact inverse of a single VariableOperation against the baseline before it ran. */
export function invertVariableOperation(
  operation: VariableOperation,
  previousValue: JsonObject,
): VariableOperation | null {
  try {
    if (operation.op === 'replace') {
      const parts = parseVariablePath(operation.path);
      const oldValue = treeValueAt(previousValue, parts);
      return { op: 'replace', path: operation.path, value: structuredClone(oldValue) };
    }
    if (operation.op === 'insert') {
      const parentParts = operation.path ? parseVariablePath(operation.path) : [];
      if (operation.key !== undefined) {
        return { op: 'remove', path: formatVariablePath([...parentParts, operation.key]) };
      }
      if (operation.index !== undefined) {
        const target = treeValueAt(previousValue, parentParts);
        if (!Array.isArray(target)) return null;
        const idx = Math.max(0, Math.min(target.length, operation.index));
        return { op: 'remove', path: formatVariablePath([...parentParts, idx]) };
      }
      return null;
    }
    if (operation.op === 'remove') {
      const parts = parseVariablePath(operation.path);
      if (!parts.length) return null;
      const oldValue = treeValueAt(previousValue, parts);
      const last = parts[parts.length - 1]!;
      const parentPath = formatVariablePath(parts.slice(0, -1));
      return typeof last === 'number'
        ? { op: 'insert', path: parentPath, index: last, value: structuredClone(oldValue) }
        : { op: 'insert', path: parentPath, key: last, value: structuredClone(oldValue) };
    }
    if (operation.op === 'move' && operation.index !== undefined) {
      const fromParts = parseVariablePath(operation.from);
      const fromParent = formatVariablePath(fromParts.slice(0, -1));
      const fromLast = fromParts[fromParts.length - 1];
      if (fromParent !== operation.path || typeof fromLast !== 'number') return null;
      const parentParts = operation.path ? parseVariablePath(operation.path) : [];
      return {
        op: 'move',
        from: formatVariablePath([...parentParts, operation.index]),
        path: operation.path,
        index: fromLast,
      };
    }
    return null;
  } catch {
    return null;
  }
}

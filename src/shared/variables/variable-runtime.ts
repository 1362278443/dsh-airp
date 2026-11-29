import type { JsonObject, JsonValue, VariableRuntimeState } from '../core/model.js';

export type StatePatch =
  { op: 'set'; path: Array<string | number>; value: JsonValue } | { op: 'remove'; path: Array<string | number> };
/** Diff confirmed output, including rule-derived values and metadata, never user intent alone. */
export function diffVariableState(before: VariableRuntimeState, after: VariableRuntimeState): StatePatch[] {
  const object = (value: unknown): value is JsonObject =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
  function same(a: JsonValue | undefined, b: JsonValue | undefined): boolean {
    if (a === b) return true;
    if (Array.isArray(a) && Array.isArray(b))
      return a.length === b.length && a.every((value, index) => same(value, b[index]));
    if (!object(a) || !object(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && same(a[key], b[key]));
  }
  const patches: StatePatch[] = [],
    path: Array<string | number> = [];
  const visit = (left: JsonValue | undefined, right: JsonValue | undefined): void => {
    if (left === right) return;
    if (object(left) && object(right)) {
      for (const key of Object.keys(left))
        if (!Object.hasOwn(right, key)) patches.push({ op: 'remove', path: [...path, key] });
      for (const key of Object.keys(right)) {
        path.push(key);
        if (Object.hasOwn(left, key)) visit(left[key], right[key]);
        else patches.push({ op: 'set', path: [...path], value: structuredClone(right[key]) });
        path.pop();
      }
    } else if (!same(left, right)) patches.push({ op: 'set', path: [...path], value: structuredClone(right!) });
  };
  path.push('values');
  visit(before.values, after.values);
  path.pop();
  if (before.mvu !== undefined && after.mvu === undefined) patches.push({ op: 'remove', path: ['mvu'] });
  else if (after.mvu !== undefined) {
    path.push('mvu');
    if (before.mvu === undefined)
      patches.push({ op: 'set', path: ['mvu'], value: structuredClone(after.mvu) as JsonObject });
    else visit(before.mvu as JsonObject, after.mvu as JsonObject);
    path.pop();
  }
  return patches;
}
/** Copy touched paths once per patch batch; untouched branches retain identity. */
export function applyVariableStatePatch(
  state: VariableRuntimeState,
  patches: readonly StatePatch[],
): VariableRuntimeState {
  if (!patches.length) return state;
  const next = { ...state } as unknown as JsonObject,
    owned = new WeakSet<object>([next]);
  for (const patch of patches) {
    const path = patch.path;
    if (
      !path.length ||
      !['values', 'mvu'].includes(String(path[0])) ||
      (patch.op === 'remove' && path.length === 1 && path[0] === 'values')
    )
      throw Error('无效的变量状态补丁');
    let parent: JsonObject | JsonValue[] = next;
    for (const part of path.slice(0, -1)) {
      if (!Object.hasOwn(parent, part)) throw Error('变量补丁父路径不存在');
      let child: JsonValue = (parent as JsonObject)[String(part)];
      if (!child || typeof child !== 'object') throw Error('变量补丁父路径不是集合');
      if (!owned.has(child)) {
        child = Array.isArray(child) ? child.slice() : { ...child };
        Object.defineProperty(parent, part, { value: child, enumerable: true, writable: true, configurable: true });
        owned.add(child);
      }
      parent = child;
    }
    const key = path.at(-1)!;
    if (patch.op === 'set')
      Object.defineProperty(parent, key, {
        value: structuredClone(patch.value),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    else if (Array.isArray(parent)) parent.splice(Number(key), 1);
    else delete parent[String(key)];
  }
  return next as unknown as VariableRuntimeState;
}

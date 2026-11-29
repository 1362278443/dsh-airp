import type { JsonObject, JsonValue, VariableRuntimeState, MvuRuntimeMetadata } from '../core/model.js';

/** Original script-facing MVU API view only; never an internal execution or storage format. */
export function toMvuPacket(state: VariableRuntimeState): JsonObject {
  return { ...state.values, ...state.mvu };
}
/** Read an original API/event payload back into state; preserve colliding native business keys. */
export function fromMvuPacket(packet: JsonObject, baseline?: VariableRuntimeState): VariableRuntimeState {
  const values: JsonObject = {},
    mvu: MvuRuntimeMetadata = {};
  const metadata = ['schema', 'display_data', 'delta_data', 'initialized_lorebooks'];
  const equal = (left: JsonValue | undefined, right: JsonValue | undefined): boolean => {
    if (left === right) return true;
    if (
      !left ||
      !right ||
      typeof left !== 'object' ||
      typeof right !== 'object' ||
      Array.isArray(left) !== Array.isArray(right)
    )
      return false;
    const keys = Object.keys(left);
    return (
      keys.length === Object.keys(right).length &&
      keys.every(key => Object.hasOwn(right, key) && equal((left as JsonObject)[key], (right as JsonObject)[key]))
    );
  };
  for (const [key, value] of Object.entries(packet)) {
    if (metadata.includes(key)) {
      if (
        baseline &&
        Object.hasOwn(baseline.values, key) &&
        !Object.hasOwn(baseline.mvu ?? {}, key) &&
        equal(value, baseline.values[key])
      )
        continue;
      Object.defineProperty(mvu, key, { value, enumerable: true, configurable: true, writable: true });
    } else Object.defineProperty(values, key, { value, enumerable: true, configurable: true, writable: true });
  }
  if (baseline)
    for (const key of metadata)
      if (Object.hasOwn(baseline.values, key))
        Object.defineProperty(values, key, {
          value: baseline.values[key] as JsonValue,
          enumerable: true,
          configurable: true,
          writable: true,
        });
  return { values, mvu };
}

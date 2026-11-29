import { booleanValue, enumValue, jsonObject, jsonValue, objectOf, optional, stringValue } from '../core/model.js';
import type { JsonObject, JsonValue } from '../core/model.js';
export interface PresetLabInput {
  kind: 'tool' | 'request' | 'output' | 'formatter';
  source: string;
  preview: boolean;
  input: JsonObject;
}
export interface PresetLabResult {
  valid: boolean;
  error?: string;
  value?: JsonValue;
}
export const validatePresetLabInput = objectOf<PresetLabInput>({
  kind: enumValue(['tool', 'request', 'output', 'formatter']),
  source: stringValue,
  preview: booleanValue,
  input: jsonObject,
});
export const validatePresetLabResult = objectOf<PresetLabResult>({
  valid: booleanValue,
  error: optional(stringValue),
  value: optional(jsonValue),
});

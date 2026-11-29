import {
  ContractError,
  arrayOf,
  booleanValue,
  jsonObject,
  jsonValue,
  objectOf,
  optional,
  stringValue,
  validateAsset,
  validateModelSelection,
} from '../core/model.js';
import type { Asset, JsonObject, JsonValue, ModelSelection } from '../core/model.js';
import { VARIABLE_TOOL_NAMES } from '../variables/variables.js';
import { validateScriptVariableInput, validateScriptVariableResult } from '../variables/script-variable-context.js';
import type { ScriptVariableInput, ScriptVariableResult } from '../variables/script-variable-context.js';

export interface SPresetPrepared {
  request: JsonObject;
  metadata: JsonObject;
  messageExtras: { id: string; extra: JsonObject }[];
  unsupported: string[];
}
export const validateSPresetPrepared = objectOf<SPresetPrepared>({
  request: jsonObject,
  metadata: jsonObject,
  messageExtras: arrayOf(objectOf({ id: stringValue, extra: jsonObject })),
  unsupported: arrayOf(stringValue),
});
export const asObject = (value: JsonValue | undefined): JsonObject =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : {};

/** Modern settings win over the disabled legacy configuration prompt. */
export function spresetSettings(preset: JsonObject): JsonObject | undefined {
  const direct = asObject(preset.extensions).SPreset;
  if (direct && typeof direct === 'object' && !Array.isArray(direct)) return direct;
  const legacy = Array.isArray(preset.prompts)
    ? preset.prompts.map(asObject).find(p => p.identifier === 'SPresetSettings')
    : undefined;
  if (typeof legacy?.content !== 'string' || !legacy.content.trim()) return undefined;
  try {
    return jsonObject(JSON.parse(legacy.content));
  } catch {
    throw new ContractError('SPresetSettings 配置不是有效 JSON 对象', 'invalid-preset');
  }
}

export interface SPresetOutputSession {
  raw: string;
  output: string;
  hold: string;
  state: JsonValue;
}
export interface OutputPreprocessing {
  enabled: boolean;
  consumeToolCalls: boolean;
  bodyToolNames: string[];
}
/** The preset alone selects the body source. Names are never inferred from calls. */
export function spresetBodyToolNames(preset: JsonObject): string[] {
  const settings = asObject(spresetSettings(preset)?.OutputPreprocessing);
  const names = settings.bodyToolNames;
  if (
    names !== undefined &&
    (!Array.isArray(names) ||
      names.some(name => typeof name !== 'string' || !name.trim()) ||
      new Set(names).size !== names.length ||
      names.some(name => VARIABLE_TOOL_NAMES.some(reserved => reserved === name)))
  )
    throw new ContractError('SPreset 正文工具名称必须是非空、不重复的名称，不能使用变量或结束工具', 'invalid-preset');
  if (!settings.enabled || !settings.consumeToolCalls) return [];
  if (!Array.isArray(names) || !names.length)
    throw new ContractError('SPreset 工具正文模式未配置 bodyToolNames', 'invalid-preset');
  return names as string[];
}
export interface SPresetToolCall {
  id: string;
  name: string;
  arguments: string;
}
export interface SPresetOutputInput {
  preset: Asset;
  chunk: string;
  final: boolean;
  stream: boolean;
  session: SPresetOutputSession;
  tools: SPresetToolCall[];
  model?: ModelSelection;
  variableContext?: ScriptVariableInput;
}
export interface SPresetOutputResult {
  emitted: string;
  session: SPresetOutputSession;
  variables?: ScriptVariableResult;
}
const validateSession = objectOf<SPresetOutputSession>({
  raw: stringValue,
  output: stringValue,
  hold: stringValue,
  state: jsonValue,
});
export const validateSPresetOutputInput = objectOf<SPresetOutputInput>({
  preset: validateAsset,
  chunk: stringValue,
  final: booleanValue,
  stream: booleanValue,
  session: validateSession,
  tools: arrayOf(objectOf({ id: stringValue, name: stringValue, arguments: stringValue })),
  model: optional(validateModelSelection),
  variableContext: optional(validateScriptVariableInput),
});
export const validateSPresetOutputResult = objectOf<SPresetOutputResult>({
  emitted: stringValue,
  session: validateSession,
  variables: optional(validateScriptVariableResult),
});

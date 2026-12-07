import { asObject, spresetSettings } from '../preset/spreset.js';
import type { DisplayInput } from './compat.js';
import type { JsonObject, ResourceSnapshot } from './model.js';

export interface RegexOptions {
  target: 'stored' | 'prompt' | 'display';
  placement: number;
  depth?: number;
  isEdit?: boolean;
  unescape?: boolean;
}

export interface RegexSelection {
  rules: JsonObject[];
  options: RegexOptions;
}

export function regexScripts(resources: ResourceSnapshot): JsonObject[] {
  const presetAsset = resources.regexPreset !== undefined ? resources.regexPreset : resources.preset;
  const preset = presetAsset?.data;
  const card = resources.character.data;
  const character = card.data && typeof card.data === 'object' && !Array.isArray(card.data) ? card.data : card;
  const extensionRules = (data: JsonObject): JsonObject[] => {
    const extensions = data.extensions;
    const rules =
      extensions && typeof extensions === 'object' && !Array.isArray(extensions) ? extensions.regex_scripts : undefined;
    return Array.isArray(rules)
      ? rules.filter((rule): rule is JsonObject => Boolean(rule) && typeof rule === 'object' && !Array.isArray(rule))
      : [];
  };
  const native = preset ? extensionRules(preset) : [];
  const legacy = preset ? asObject(spresetSettings(preset)?.RegexBinding).regexes : undefined;
  const ids = new Set(native.map(rule => rule.id).filter(Boolean));
  const presetRules = [
    ...native,
    ...(Array.isArray(legacy) ? legacy.map(asObject).filter(rule => !rule.id || !ids.has(rule.id)) : []),
  ];
  return [
    ...resources.settings.data.globalRegex.map(rule => ({ ...rule }) as unknown as JsonObject),
    ...(resources.settings.data.allowPresetRegex ? presetRules : []),
    ...(resources.settings.data.allowCharacterRegex ? extensionRules(character) : []),
  ];
}

export function regexApplies(rule: JsonObject, options: RegexOptions): rule is JsonObject & { findRegex: string } {
  if (rule.disabled || typeof rule.findRegex !== 'string' || !rule.findRegex) return false;
  if (!Array.isArray(rule.placement) || !rule.placement.includes(options.placement)) return false;
  const pluginScope = Array.isArray(rule.pluginLanes)
    ? rule.pluginLanes.some(lane => lane === 'request' || lane === 'reply')
    : Boolean(rule.pluginOnly);
  const scoped = Boolean(rule.markdownOnly || rule.promptOnly || pluginScope);
  if (options.target === 'stored' ? scoped : options.target === 'display' ? !rule.markdownOnly : !rule.promptOnly)
    return false;
  if (options.isEdit && !rule.runOnEdit) return false;
  if (options.depth !== undefined) {
    if (
      rule.minDepth !== null &&
      rule.minDepth !== undefined &&
      Number(rule.minDepth) >= -1 &&
      options.depth < Number(rule.minDepth)
    )
      return false;
    if (
      rule.maxDepth !== null &&
      rule.maxDepth !== undefined &&
      Number(rule.maxDepth) >= 0 &&
      options.depth > Number(rule.maxDepth)
    )
      return false;
  }
  return true;
}

export function selectDisplayRegex(input: Pick<DisplayInput, 'messages' | 'resources'>) {
  if (!input.messages.length) return [];
  let rules: JsonObject[];
  try {
    rules = regexScripts(input.resources);
  } catch (sourceError) {
    return { sourceError };
  }
  const select = (placement: number, depth: number): RegexSelection | undefined => {
    const options: RegexOptions = { target: 'display', placement, depth };
    const selected = rules.filter(rule => {
      try {
        return regexApplies(rule, options);
      } catch {
        return true;
      }
    });
    return selected.length ? { rules: selected, options } : undefined;
  };
  return input.messages.map((message, index) => {
    const depth = message.depth ?? input.messages.length - index - 1;
    const text = message.text ? select(message.role === 'user' ? 1 : 2, depth) : undefined;
    const reasoning =
      typeof message.legacyExtra.reasoning === 'string' && message.legacyExtra.reasoning ? select(6, depth) : undefined;
    return text || reasoning ? { text, reasoning, depth } : undefined;
  });
}

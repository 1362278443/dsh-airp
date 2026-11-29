import {
  arrayOf,
  booleanValue,
  ContractError,
  enumValue,
  jsonObject,
  objectOf,
  optional,
  revisionValue,
  stringValue,
  uuidValue,
  validateRegexRule,
} from '../core/model.js';
import type { JsonObject, RegexRule, Settings } from '../core/model.js';
import { asObject } from '../preset/spreset.js';

export type RegexSourceKind = 'global' | 'preset' | 'character';
export interface RegexSource {
  kind: RegexSourceKind;
  id: string;
  name: string;
  revision: number;
  contentHash: string;
  rules: JsonObject[];
}
export interface RegexCatalog {
  settings: Settings;
  sources: RegexSource[];
}
export interface RegexSourcePatch {
  kind: 'preset' | 'character';
  id: string;
  expectedRevision: number;
  expectedContentHash: string;
  rules: JsonObject[];
}
export interface RegexSettingsPatch {
  expectedRevision: number;
  expectedContentHash: string;
  globalRegex: JsonObject[];
  allowPresetRegex: boolean;
  allowCharacterRegex: boolean;
}
export interface RegexSaveInput {
  settings?: RegexSettingsPatch;
  sources: RegexSourcePatch[];
}
export const validateRegexSaveInput = objectOf<RegexSaveInput>({
  settings: optional(
    objectOf<RegexSettingsPatch>({
      expectedRevision: revisionValue,
      expectedContentHash: stringValue,
      globalRegex: arrayOf(jsonObject),
      allowPresetRegex: booleanValue,
      allowCharacterRegex: booleanValue,
    }),
  ),
  sources: arrayOf(
    objectOf<RegexSourcePatch>({
      kind: enumValue(['preset', 'character']),
      id: uuidValue,
      expectedRevision: revisionValue,
      expectedContentHash: stringValue,
      rules: arrayOf(jsonObject),
    }),
  ),
});
export function regexRuleView(raw: JsonObject): RegexRule {
  return {
    id: '',
    scriptName: '',
    findRegex: '',
    replaceString: '',
    trimStrings: [],
    placement: [1, 2],
    disabled: false,
    markdownOnly: false,
    promptOnly: false,
    runOnEdit: false,
    substituteRegex: 0,
    minDepth: null,
    maxDepth: null,
    pluginOnly: false,
    extensions: {},
    ...raw,
  } as unknown as RegexRule;
}
export function newRegexRule(): JsonObject {
  return { ...regexRuleView({}), id: crypto.randomUUID(), scriptName: '新规则' } as unknown as JsonObject;
}
export function importRegexRules(value: unknown): JsonObject[] {
  let rows: unknown = value;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const wrapper = value as Record<string, unknown>;
    if (wrapper.format === 'airp-regex-v1' && Array.isArray(wrapper.sources))
      rows = wrapper.sources.flatMap(source => {
        if (!source || typeof source !== 'object' || !Array.isArray(source.rules))
          throw new ContractError('来源包缺少规则列表');
        return source.rules;
      });
    else if (Array.isArray(wrapper.regex_scripts)) rows = wrapper.regex_scripts;
    else if (Array.isArray(wrapper.regex)) rows = wrapper.regex;
    else rows = [value];
  }
  if (!Array.isArray(rows) || !rows.length) throw new ContractError('文件中没有正则规则');
  return rows.map((row, index) => {
    const raw = jsonObject(row, `规则 ${index + 1}`);
    if (typeof raw.findRegex !== 'string' || typeof raw.replaceString !== 'string')
      throw new ContractError(`规则 ${index + 1} 缺少查找表达式或替换内容`);
    return validateRegexRule({
      ...regexRuleView(raw),
      id: typeof raw.id === 'string' && raw.id ? raw.id : crypto.randomUUID(),
    }) as unknown as JsonObject;
  });
}
export function appendRegexRules(rules: readonly JsonObject[], additions: readonly JsonObject[]): JsonObject[] {
  const ids = new Set(rules.map(rule => rule.id));
  return [
    ...rules,
    ...additions.map(raw => {
      const rule = structuredClone(raw);
      if (typeof rule.id !== 'string' || !rule.id || ids.has(rule.id)) rule.id = crypto.randomUUID();
      ids.add(rule.id);
      return rule;
    }),
  ];
}
export function reorderRegexRules(rules: readonly JsonObject[], from: number, to: number): JsonObject[] {
  if (from < 0 || to < 0 || from >= rules.length || to >= rules.length) return [...rules];
  const next = [...rules],
    [row] = next.splice(from, 1);
  next.splice(to, 0, row);
  return next;
}
export function moveRegexRule(sources: readonly RegexSource[], from: string, index: number, to: string): RegexSource[] {
  const source = sources.find(item => item.id === from),
    target = sources.find(item => item.id === to);
  if (!source || !target || from === to || !source.rules[index]) throw new ContractError('请选择有效的来源和目标');
  return sources.map(item =>
    item.id === from
      ? { ...item, rules: item.rules.filter((_, i) => i !== index) }
      : item.id === to
        ? { ...item, rules: appendRegexRules(item.rules, [source.rules[index]]) }
        : item,
  );
}
export function characterRegexes(card: JsonObject): JsonObject[] {
  const data = card.data && typeof card.data === 'object' && !Array.isArray(card.data) ? card.data : card;
  const rules = asObject(data.extensions).regex_scripts;
  return Array.isArray(rules)
    ? rules.filter((rule): rule is JsonObject => Boolean(rule) && typeof rule === 'object' && !Array.isArray(rule))
    : [];
}
export function writeCharacterRegexes(card: JsonObject, rules: JsonObject[]): JsonObject {
  const nested = card.data && typeof card.data === 'object' && !Array.isArray(card.data),
    data = nested ? asObject(card.data) : card;
  const next = { ...data, extensions: { ...asObject(data.extensions), regex_scripts: rules } };
  return nested ? { ...card, data: next } : next;
}

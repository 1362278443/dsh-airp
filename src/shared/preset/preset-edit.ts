import type { JsonObject, JsonValue } from '../core/model.js';
import { asObject, spresetSettings } from './spreset.js';

export const presetDefinitions = (data: JsonObject): JsonObject[] =>
  Array.isArray(data.prompts) ? data.prompts.map(asObject) : [];
export const presetOrders = (data: JsonObject): JsonObject[] =>
  Array.isArray(data.prompt_order) ? data.prompt_order.map(asObject) : [];
export const orderRows = (order: JsonObject | undefined): JsonObject[] =>
  Array.isArray(order?.order) ? order.order.map(asObject) : [];
export interface PresetPromptItem {
  row?: JsonObject;
  rowIndex: number;
  prompt?: JsonObject;
  promptIndex: number;
  matches: number;
}
export function presetPromptItems(
  data: JsonObject,
  orderIndex: number,
  list: 'order' | 'unused' | 'hidden',
  showHidden: boolean,
  query = '',
  status: 'all' | 'enabled' | 'disabled' = 'all',
): PresetPromptItem[] {
  const prompts = presetDefinitions(data),
    rows = orderRows(presetOrders(data)[orderIndex]);
  const items: PresetPromptItem[] =
    list === 'order'
      ? rows.map((row, rowIndex) => {
          const matches = prompts.flatMap((prompt, index) => (prompt.identifier === row.identifier ? [index] : [])),
            promptIndex = matches.length === 1 ? matches[0] : -1;
          return { row, rowIndex, prompt: prompts[promptIndex], promptIndex, matches: matches.length };
        })
      : prompts
          .map((prompt, promptIndex) => {
            const rowIndex = rows.findIndex(row => row.identifier === prompt.identifier);
            return { prompt, promptIndex, row: rows[rowIndex], rowIndex, matches: 1 };
          })
          .filter(item => (list === 'hidden' ? !!item.prompt.spreset_hidden : item.rowIndex < 0));
  const needle = query.toLocaleLowerCase();
  return items.filter(
    item =>
      item.prompt?.identifier !== 'SPresetSettings' &&
      item.row?.identifier !== 'SPresetSettings' &&
      (list === 'hidden' || showHidden || !item.prompt?.spreset_hidden) &&
      (status === 'all' || Boolean(item.row?.enabled) === (status === 'enabled')) &&
      (!needle ||
        [item.prompt?.name, item.prompt?.content, item.prompt?.identifier, item.row?.identifier].some(value =>
          String(value ?? '')
            .toLocaleLowerCase()
            .includes(needle),
        )),
  );
}
export function writeSPresetSettings(data: JsonObject, settings: JsonObject): JsonObject {
  const prompts = presetDefinitions(data);
  return {
    ...data,
    extensions: { ...asObject(data.extensions), SPreset: settings },
    ...(prompts.some(p => p.identifier === 'SPresetSettings')
      ? {
          prompts: prompts.map(p =>
            p.identifier === 'SPresetSettings' ? { ...p, content: JSON.stringify(settings) } : p,
          ),
        }
      : {}),
  };
}
function mergeFeature(previous: JsonValue | undefined, patch: JsonValue): JsonValue {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch;
  const result = { ...asObject(previous) };
  for (const [key, value] of Object.entries(patch)) result[key] = mergeFeature(result[key], value);
  return result;
}
export function patchSPresetFeature(data: JsonObject, key: string, patch: JsonValue): JsonObject {
  const settings = spresetSettings(data) ?? {};
  return writeSPresetSettings(data, { ...settings, [key]: mergeFeature(settings[key], patch) });
}
export function writePresetToolBinding(data: JsonObject, identifier: string, patch: JsonObject | null): JsonObject {
  const settings = spresetSettings(data) ?? {},
    bindings = { ...asObject(settings.ToolBindings) },
    old = asObject(bindings[identifier]);
  if (patch === null) delete bindings[identifier];
  else {
    const changed = typeof patch.code === 'string' && patch.code !== old.code;
    bindings[identifier] = {
      ...old,
      ...patch,
      uuid: crypto.randomUUID(),
      ...(changed
        ? {
            editorMode: 'code',
            valid: Object.hasOwn(patch, 'valid') ? Boolean(patch.valid) : false,
            resolvedName: patch.resolvedName ?? '',
          }
        : {}),
    };
  }
  return writeSPresetSettings(data, { ...settings, ToolBindings: bindings });
}
export interface PresetCopyOptions {
  mode: 'duplicate' | 'update';
  orderIndex: number | null;
  afterIdentifier?: string;
  sourceOrderIndex?: number;
}
export function copyPresetPrompts(
  source: JsonObject,
  target: JsonObject,
  indices: readonly number[],
  options: PresetCopyOptions,
): { data: JsonObject; identifiers: string[] } {
  const selected = [...new Set(indices)].map(index => {
    const prompt = presetDefinitions(source)[index];
    if (!prompt) throw new Error('提示词不存在');
    if (prompt.identifier === 'SPresetSettings') throw new Error('SPresetSettings 是配置备份，不能复制为发送条目');
    return prompt;
  });
  const prompts = [...presetDefinitions(target)],
    orders = [...presetOrders(target)],
    identifiers: string[] = [];
  const fromSettings = spresetSettings(source),
    toSettings = spresetSettings(target);
  let settings = toSettings ? structuredClone(toSettings) : undefined;
  const order = options.orderIndex === null ? undefined : orders[options.orderIndex];
  if (options.orderIndex !== null && !order) throw new Error('请选择有效的目标编排');
  const rows = [...orderRows(order)];
  let insertion = options.afterIdentifier
    ? rows.findIndex(r => r.identifier === options.afterIdentifier) + 1
    : rows.length;
  if (insertion < 0) insertion = rows.length;
  for (const original of selected) {
    const originalId = String(original.identifier ?? '');
    if (!originalId || presetDefinitions(source).filter(p => p.identifier === originalId).length !== 1)
      throw new Error('来源标识重复或缺失，无法唯一确定提示词');
    const matches = prompts.flatMap((p, i) => (p.identifier === originalId ? [i] : []));
    if (original.marker && matches.length) throw new Error('目标已存在该动态占位标记，请使用添加引用');
    if (options.mode === 'update' && !original.marker && matches.length !== 1)
      throw new Error('目标标识重复或不存在，无法唯一更新');
    if (options.mode === 'update' && !original.marker && prompts[matches[0]]?.marker)
      throw new Error('不能覆盖动态占位标记');
    const id = original.marker || options.mode === 'update' ? originalId : crypto.randomUUID();
    const copied = { ...structuredClone(original), identifier: id };
    if (options.mode === 'update' && !original.marker) prompts[matches[0]] = copied;
    else prompts.push(copied);
    identifiers.push(id);
    for (const key of ['ToolBindings', 'MessageInjections']) {
      const binding = asObject(fromSettings?.[key])[originalId];
      if (binding !== undefined || asObject(settings?.[key])[id] !== undefined) {
        settings ??= {};
        const bindings = { ...asObject(settings[key]) };
        if (binding === undefined) delete bindings[id];
        else
          bindings[id] = {
            ...structuredClone(asObject(binding)),
            ...(key === 'ToolBindings' ? { uuid: crypto.randomUUID() } : {}),
          };
        settings[key] = bindings;
      }
    }
    if (order && !rows.some(r => r.identifier === id)) {
      const sourceRows =
        options.sourceOrderIndex === undefined
          ? presetOrders(source).flatMap(orderRows)
          : orderRows(presetOrders(source)[options.sourceOrderIndex]);
      const sourceRow = sourceRows.find(r => r.identifier === originalId);
      if (source === target && options.mode === 'duplicate' && !options.afterIdentifier)
        insertion = rows.findIndex(r => r.identifier === originalId) + 1;
      rows.splice(insertion++, 0, { identifier: id, enabled: sourceRow ? Boolean(sourceRow.enabled) : true });
    }
  }
  if (order && options.orderIndex !== null) orders[options.orderIndex] = { ...order, order: rows };
  let data: JsonObject = { ...target, prompts, ...(order ? { prompt_order: orders } : {}) };
  if (settings) data = writeSPresetSettings(data, settings);
  return { data, identifiers };
}
export function deleteUnusedPresetPrompt(data: JsonObject, index: number): JsonObject {
  const prompts = presetDefinitions(data),
    prompt = prompts[index];
  if (!prompt) throw new Error('提示词不存在');
  if (presetOrders(data).some(order => orderRows(order).some(row => row.identifier === prompt.identifier)))
    throw new Error('其他编排仍引用该提示词，请先移除引用');
  if (prompt.marker) throw new Error('不能删除动态占位标记');
  let next: JsonObject = { ...data, prompts: prompts.filter((_, i) => i !== index) };
  const current = spresetSettings(data);
  if (current) {
    const settings = { ...current };
    for (const key of ['ToolBindings', 'MessageInjections']) {
      const bindings = { ...asObject(settings[key]) };
      delete bindings[String(prompt.identifier)];
      settings[key] = bindings;
    }
    next = writeSPresetSettings(next, settings);
  }
  return next;
}
export function deleteDuplicatePresetPrompt(data: JsonObject, index: number): JsonObject {
  const prompts = presetDefinitions(data),
    prompt = prompts[index];
  if (!prompt || prompts.filter(p => p.identifier === prompt.identifier).length < 2)
    throw new Error('仅能删除重复标识的一份定义');
  return { ...data, prompts: prompts.filter((_, i) => i !== index) };
}
export function presetToolNameCollisions(data: JsonObject, orderIndex: number): string[] {
  const bindings = asObject(spresetSettings(data)?.ToolBindings),
    seen = new Set<string>(),
    duplicates = new Set<string>();
  const active = new Set(
    orderRows(presetOrders(data)[orderIndex])
      .filter(row => row.enabled)
      .map(row => String(row.identifier)),
  );
  for (const id of active) {
    const binding = asObject(bindings[id]),
      name = binding.resolvedName;
    if (!binding.enabled || !binding.valid || typeof name !== 'string' || !name.trim()) continue;
    if (seen.has(name)) duplicates.add(name);
    else seen.add(name);
  }
  return [...duplicates];
}
export function presetRegexes(data: JsonObject): JsonObject[] {
  const extensions = asObject(data.extensions),
    legacy = asObject(spresetSettings(data)?.RegexBinding).regexes;
  const rows = [extensions.regex_scripts, legacy].flatMap(value => (Array.isArray(value) ? value.map(asObject) : [])),
    seen = new Set<string>();
  return rows.filter(rule => {
    const id = typeof rule.id === 'string' ? rule.id : '';
    if (!id) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
export function writePresetRegexes(data: JsonObject, rules: JsonObject[]): JsonObject {
  const identified = rules.map(rule =>
    typeof rule.id === 'string' && rule.id ? rule : { ...rule, id: crypto.randomUUID() },
  );
  const next = { ...data, extensions: { ...asObject(data.extensions), regex_scripts: identified } };
  const settings = spresetSettings(data);
  return settings
    ? writeSPresetSettings(next, {
        ...settings,
        RegexBinding: { ...asObject(settings.RegexBinding), regexes: identified },
      })
    : next;
}

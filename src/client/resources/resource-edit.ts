import { readMvuCardConfiguration, mvuNativeSchema, mvuVariableSchema } from '../../shared/mvu/mvu-card.js';
import { uuidValue } from '../../shared/core/model.js';
import { validateVariableDefinition, validateVariableValues } from '../../shared/variables/variables.js';
import type { VariableDefinition } from '../../shared/core/model.js';
import type { AssetBindings, AssetData, JsonObject, JsonValue, MvuCompatibility } from '../../shared/core/model.js';
export type ManagedKind = 'worldbook' | 'preset' | 'persona';
export const object = (value: JsonValue | undefined): JsonObject =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : {};
export function createResourceData(kind: ManagedKind): AssetData {
  const data: JsonObject =
    kind === 'worldbook'
      ? { entries: {} }
      : kind === 'preset'
        ? { prompts: [], prompt_order: [{ character_id: 100001, order: [] }] }
        : { name: '', description: '', position: 0, depth: 2, role: 0, lorebook: '', title: '' };
  return {
    data,
    bindings: {
      primaryWorldbookId: null,
      auxiliaryWorldbookIds: [],
      personaWorldbookId: null,
      selectedOrder: null,
      unresolved: [],
    },
  };
}
export function patchWorldbookEntry(data: JsonObject, key: string, patch: JsonObject): JsonObject {
  const entries = object(data.entries);
  return { ...data, entries: { ...entries, [key]: { ...object(entries[key]), ...patch } } };
}
export function patchWorldbookEntries(data: JsonObject, keys: readonly string[], patch: JsonObject): JsonObject {
  const entries = { ...object(data.entries) };
  for (const key of keys) if (Object.hasOwn(entries, key)) entries[key] = { ...object(entries[key]), ...patch };
  return { ...data, entries };
}
export function removeWorldbookEntries(data: JsonObject, keys: readonly string[]): JsonObject {
  const entries = { ...object(data.entries) };
  for (const key of keys) delete entries[key];
  return { ...data, entries };
}
export type WorldbookSort = 'original' | 'priority-desc' | 'priority-asc' | 'title' | 'enabled';

export function worldbookEntryPriority(entry: JsonObject): number {
  const priority = Number(entry.order ?? 100);
  return Number.isFinite(priority) ? priority : 100;
}

export function filterWorldbookEntries(
  data: JsonObject,
  query: string,
  mode: 'all' | 'constant' | 'conditional',
  status: 'all' | 'enabled' | 'disabled',
  sort: WorldbookSort = 'original',
): string[] {
  const needle = query.toLocaleLowerCase();
  const matches = Object.entries(object(data.entries))
    .map(([key, value]) => ({ key, entry: object(value) }))
    .filter(({ entry }) => {
      return (
        (mode === 'all' || Boolean(entry.constant) === (mode === 'constant')) &&
        (status === 'all' || Boolean(entry.disable) === (status === 'disabled')) &&
        [
          entry.comment,
          entry.content,
          ...(Array.isArray(entry.key) ? entry.key : []),
          ...(Array.isArray(entry.keysecondary) ? entry.keysecondary : []),
        ].some(value =>
          String(value ?? '')
            .toLocaleLowerCase()
            .includes(needle),
        )
      );
    });
  if (sort === 'title') {
    matches.sort((left, right) =>
      String(left.entry.comment || `条目 ${left.key}`).localeCompare(String(right.entry.comment || `条目 ${right.key}`)),
    );
  } else if (sort === 'enabled') {
    matches.sort((left, right) => Number(Boolean(left.entry.disable)) - Number(Boolean(right.entry.disable)));
  } else if (sort === 'priority-asc' || sort === 'priority-desc') {
    const direction = sort === 'priority-asc' ? 1 : -1;
    matches.sort((left, right) => direction * (worldbookEntryPriority(left.entry) - worldbookEntryPriority(right.entry)));
  }
  return matches.map(({ key }) => key);
}
export function leasedWorldbookResults(
  matches: readonly string[],
  previous: readonly string[],
  editing: ReadonlySet<string>,
  preservePosition = false,
): string[] {
  const result = [...matches];
  previous.forEach((key, index) => {
    if (!editing.has(key)) return;
    const position = result.indexOf(key);
    if (position !== -1) {
      if (!preservePosition || position === index) return;
      result.splice(position, 1);
    }
    result.splice(Math.min(index, result.length), 0, key);
  });
  return result;
}
export function addWorldbookEntry(data: JsonObject, source?: string): { data: JsonObject; key: string } {
  const entries = object(data.entries);
  let uid = 0;
  const used = new Set(Object.entries(entries).map(([key, value]) => String(object(value).uid ?? key)));
  while (Object.hasOwn(entries, String(uid)) || used.has(String(uid))) uid++;
  const key = String(uid);
  const entry =
    source === undefined
      ? {
          key: [],
          keysecondary: [],
          comment: '新条目',
          content: '',
          order: 100,
          position: 0,
          disable: false,
          constant: false,
        }
      : structuredClone(object(entries[source]));
  return { key, data: { ...data, entries: { ...entries, [key]: { ...entry, uid } } } };
}
export function setPresetOrderRows(data: JsonObject, orderIndex: number, rows: JsonObject[]): JsonObject {
  const orders = Array.isArray(data.prompt_order) ? [...data.prompt_order] : [];
  if (!orders[orderIndex]) throw new Error('编排不存在');
  orders[orderIndex] = { ...object(orders[orderIndex]), order: rows };
  return { ...data, prompt_order: orders };
}
export function patchPresetOrderRows(
  data: JsonObject,
  orderIndex: number,
  indices: ReadonlySet<number>,
  patch: JsonObject,
): JsonObject {
  const order = object(Array.isArray(data.prompt_order) ? data.prompt_order[orderIndex] : undefined);
  const rows = Array.isArray(order.order) ? order.order.map(object) : [];
  return setPresetOrderRows(
    data,
    orderIndex,
    rows.map((row, index) => (indices.has(index) ? { ...row, ...patch } : row)),
  );
}
export function removePresetOrderRows(data: JsonObject, orderIndex: number, indices: ReadonlySet<number>): JsonObject {
  const order = object(Array.isArray(data.prompt_order) ? data.prompt_order[orderIndex] : undefined);
  const rows = Array.isArray(order.order) ? order.order.map(object) : [];
  return setPresetOrderRows(
    data,
    orderIndex,
    rows.filter((_, index) => !indices.has(index)),
  );
}
export function reorderPromptRows(
  data: JsonObject,
  orderIndex: number,
  source: number,
  target: number,
  side: 'before' | 'after',
): JsonObject {
  const order = object(Array.isArray(data.prompt_order) ? data.prompt_order[orderIndex] : undefined);
  const rows = Array.isArray(order.order) ? order.order.map(object) : [];
  if (!rows[source] || !rows[target]) throw new Error('拖动目标不存在');
  if (source === target) return data;
  const [row] = rows.splice(source, 1);
  const insertion = target + (side === 'after' ? 1 : 0) - (source < target ? 1 : 0);
  rows.splice(insertion, 0, row);
  return setPresetOrderRows(data, orderIndex, rows);
}
export function updatePresetPrompt(data: JsonObject, promptIndex: number, patch: JsonObject): JsonObject {
  const prompts = Array.isArray(data.prompts) ? [...data.prompts] : [];
  if (!prompts[promptIndex]) throw new Error('提示词不存在');
  prompts[promptIndex] = { ...object(prompts[promptIndex]), ...patch };
  return { ...data, prompts };
}
export function setPersonaBook(data: AssetData, book: { id: string; name: string } | null): AssetData {
  return {
    ...data,
    data: { ...data.data, lorebook: book?.name ?? '' },
    bindings: {
      ...data.bindings,
      personaWorldbookId: book?.id ?? null,
      unresolved: data.bindings.unresolved.filter(binding => binding.field !== 'lorebook'),
    },
  };
}

/** Character drafts retain the external card envelope and every unrelated extension. */
function characterBody(data: JsonObject): JsonObject {
  return data.data && typeof data.data === 'object' && !Array.isArray(data.data) ? data.data : data;
}
function patchCharacterBody(data: JsonObject, patch: JsonObject): JsonObject {
  const body = characterBody(data),
    next = { ...body, ...patch };
  return body === data ? next : { ...data, data: next };
}
function patchCharacterAirp(data: JsonObject, patch: JsonObject): JsonObject {
  const extensions = object(characterBody(data).extensions);
  return patchCharacterBody(data, {
    extensions: { ...extensions, dsh_airp: { ...object(extensions.dsh_airp), ...patch } },
  });
}
/** Adopt Save normalization on unchanged branches without overwriting in-flight edits. */
export function rebaseCharacterDraft(submitted: AssetData, draft: AssetData, written: AssetData): AssetData {
  const record = (value: JsonValue | undefined): value is JsonObject =>
    value !== undefined && value !== null && typeof value === 'object' && !Array.isArray(value);
  const merge = (
    before: JsonValue | undefined,
    current: JsonValue | undefined,
    saved: JsonValue | undefined,
  ): JsonValue | undefined => {
    if (current === before && saved === before) return current;
    if (record(before) && record(current) && record(saved)) {
      let next: JsonObject | undefined;
      for (const key of new Set([...Object.keys(current), ...Object.keys(saved)])) {
        const previous = Object.hasOwn(before, key) ? before[key] : undefined,
          local = Object.hasOwn(current, key) ? current[key] : undefined;
        const value = merge(previous, local, Object.hasOwn(saved, key) ? saved[key] : undefined);
        if (value === local) continue;
        next ??= { ...current };
        if (value === undefined) delete next[key];
        else Object.defineProperty(next, key, { value, enumerable: true, writable: true, configurable: true });
      }
      return next ?? current;
    }
    // Array insertion/reordering belongs to the concurrent draft, not the old indexes.
    if (current !== before) return current;
    if (Array.isArray(before) && Array.isArray(saved) && before.length === saved.length) {
      let next: JsonValue[] | undefined;
      for (let index = 0; index < saved.length; index++) {
        const value = merge(before[index], before[index], saved[index])!;
        if (value === before[index]) continue;
        next ??= before.slice();
        next[index] = value;
      }
      return next ?? before;
    }
    return saved;
  };
  const beforeBody = characterBody(submitted.data),
    currentBody = characterBody(draft.data);
  let data: JsonObject;
  if (beforeBody !== submitted.data && currentBody !== draft.data)
    data = merge(submitted.data, draft.data, written.data) as JsonObject;
  else {
    const savedBody = characterBody(written.data),
      body = merge(beforeBody, currentBody, savedBody) as JsonObject;
    data = savedBody === written.data ? body : body === savedBody ? written.data : { ...written.data, data: body };
  }
  const bindings = merge(
    submitted.bindings as unknown as JsonObject,
    draft.bindings as unknown as JsonObject,
    written.bindings as unknown as JsonObject,
  ) as unknown as AssetBindings;
  return data === draft.data && bindings === draft.bindings ? draft : { data, bindings };
}
const nativeDefinitions = new WeakMap<JsonObject, VariableDefinition>();
const mvuDefinitions = new WeakMap<VariableDefinition, WeakMap<MvuCompatibility, VariableDefinition>>();
const nativeMvuSchemas = new WeakMap<JsonObject, JsonObject>();
const noSource = {},
  mvuSources = new WeakMap<object, WeakMap<object, Map<boolean, MvuCompatibility | undefined>>>();
const emptyDefinition: VariableDefinition = {
  formatVersion: 1,
  schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
};
export function readCharacterDefinition(data: JsonObject): VariableDefinition {
  const body = characterBody(data),
    extensions = object(body.extensions),
    airp = object(extensions.dsh_airp),
    supplied = Object.hasOwn(airp, 'state');
  let native = emptyDefinition;
  if (supplied) {
    const state = object(airp.state),
      cached = nativeDefinitions.get(state);
    if (cached) native = cached;
    else {
      const checked = validateVariableDefinition(airp.state);
      native = {
        ...checked,
        schema: state.schema as JsonObject,
        ...(Object.hasOwn(state, 'initialValues') ? { initialValues: state.initialValues as JsonObject } : {}),
      };
      nativeDefinitions.set(state, native);
    }
  }
  const helper = extensions.tavern_helper,
    book = body.character_book;
  const helperKey = helper && typeof helper === 'object' ? helper : noSource,
    bookKey = book && typeof book === 'object' ? book : noSource;
  let books = mvuSources.get(helperKey);
  if (!books) {
    books = new WeakMap();
    mvuSources.set(helperKey, books);
  }
  let sources = books.get(bookKey);
  if (!sources) {
    sources = new Map();
    books.set(bookKey, sources);
  }
  const openingMvu = [
    body.first_mes,
    ...(Array.isArray(body.alternate_greetings) ? body.alternate_greetings : []),
  ].some(text => typeof text === 'string' && /<initvar>[\s\S]*?<\/initvar>/i.test(text));
  if (!sources.has(openingMvu)) sources.set(openingMvu, readMvuCardConfiguration(data));
  const mvu = sources.get(openingMvu);
  if (!mvu) return native;
  let derived = mvuDefinitions.get(native);
  if (!derived) {
    derived = new WeakMap();
    mvuDefinitions.set(native, derived);
  }
  const cached = derived.get(mvu);
  if (cached) return cached;
  let schema = supplied ? nativeMvuSchemas.get(native.schema) : mvuVariableSchema;
  if (!schema) {
    schema = mvuNativeSchema(native.schema);
    nativeMvuSchemas.set(native.schema, schema);
  }
  const result = { ...native, schema, mvu };
  derived.set(mvu, result);
  return result;
}
/** Typed editor drafts share branches; resource Save remains the validation boundary. */
export function writeCharacterDefinition(data: JsonObject, definition: VariableDefinition): JsonObject {
  const { mvu: _derived, ...native } = definition;
  const state = native as unknown as JsonObject;
  nativeDefinitions.set(state, native);
  return patchCharacterAirp(data, { state });
}
interface CharacterOpening {
  id: string;
  text: string;
  initialOverrides?: JsonObject;
}
const validatedOpeningValues = new WeakSet<JsonObject>();
export function readCharacterOpenings(data: JsonObject): CharacterOpening[] {
  const body = characterBody(data),
    texts = [body.first_mes ?? '', ...(Array.isArray(body.alternate_greetings) ? body.alternate_greetings : [])];
  if (!texts.every(text => typeof text === 'string')) throw Error('开场正文必须是字符串');
  const airp = object(object(body.extensions).dsh_airp),
    supplied = airp.openings;
  if (!Array.isArray(supplied) || supplied.length !== texts.length) throw Error('开场正文与变量关联数量不一致');
  const seen = new Set<string>();
  return supplied.map((value, i) => {
    const item = object(value),
      id = uuidValue(item.id);
    if (seen.has(id)) throw Error('开场 ID 重复 (duplicate)');
    seen.add(id);
    if (Object.keys(item).some(key => key !== 'id' && key !== 'initialOverrides')) throw Error('不支持的开场关联字段');
    if (Object.hasOwn(item, 'initialOverrides')) {
      const initial = object(item.initialOverrides);
      if (!validatedOpeningValues.has(initial)) {
        validateVariableValues(item.initialOverrides);
        validatedOpeningValues.add(initial);
      }
      return { id, text: texts[i] as string, initialOverrides: initial };
    }
    return { id, text: texts[i] as string };
  });
}
export function prepareCharacterDraft(data: JsonObject): JsonObject {
  const body = characterBody(data),
    airp = object(object(body.extensions).dsh_airp);
  if (Object.hasOwn(airp, 'openings')) {
    readCharacterOpenings(data);
    return data;
  }
  const count = 1 + (Array.isArray(body.alternate_greetings) ? body.alternate_greetings.length : 0);
  const next = patchCharacterAirp(data, {
    openings: Array.from({ length: count }, () => ({ id: crypto.randomUUID() })),
  });
  readCharacterOpenings(next);
  return next;
}
type CharacterOpeningEdit =
  | { type: 'text'; id: string; text: string }
  | { type: 'overrides'; id: string; values?: JsonObject }
  | { type: 'add'; newId?: string }
  | { type: 'copy'; id: string; newId?: string }
  | { type: 'remove'; id: string }
  | { type: 'move'; id: string; index: number };
export function editCharacterOpening(data: JsonObject, action: CharacterOpeningEdit): JsonObject {
  const rows = readCharacterOpenings(prepareCharacterDraft(data)),
    index = 'id' in action ? rows.findIndex(row => row.id === action.id) : -1;
  if ('id' in action && index < 0) throw Error('开场不存在');
  if (action.type === 'add' || action.type === 'copy') {
    const row =
      action.type === 'copy'
        ? { ...rows[index], id: action.newId ?? crypto.randomUUID() }
        : { id: action.newId ?? crypto.randomUUID(), text: '' };
    uuidValue(row.id);
    if (rows.some(item => item.id === row.id)) throw Error('开场 ID 重复 (duplicate)');
    rows.splice(action.type === 'copy' ? index + 1 : rows.length, 0, row);
  } else if (action.type === 'remove') {
    if (rows.length === 1) throw Error('至少保留一个开场');
    rows.splice(index, 1);
  } else if (action.type === 'move') {
    if (!Number.isSafeInteger(action.index) || action.index < 0 || action.index >= rows.length)
      throw Error('开场排序位置无效');
    rows.splice(action.index, 0, rows.splice(index, 1)[0]);
  } else if (action.type === 'text') rows[index] = { ...rows[index], text: action.text };
  else if (action.values === undefined) {
    const { initialOverrides: _initial, ...row } = rows[index];
    rows[index] = row;
  } else {
    validatedOpeningValues.add(action.values);
    rows[index] = { ...rows[index], initialOverrides: action.values };
  }
  const next = patchCharacterBody(data, {
    first_mes: rows[0].text,
    alternate_greetings: rows.slice(1).map(row => row.text),
  });
  return patchCharacterAirp(next, { openings: rows.map(({ text: _text, ...row }) => row) });
}

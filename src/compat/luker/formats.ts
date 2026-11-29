// AGPL-3.0-only. Adapted from SillyTavern/Luker character-card-parser.js,
// endpoints/characters.js (canonical mappings), world-info.js (convertCharacterBook),
// endpoints/worldinfo.js and openai.js (settingsToUpdate). Original project contributors.
// Changes: pure typed boundaries, checked PNG framing, canonical priority, no runtime globals.
import crc32 from 'crc/calculators/crc32';
import { ContractError, jsonObject } from '../../shared/core/model.js';
import type { JsonObject, JsonValue } from '../../shared/core/model.js';

const fail = (message: string): never => {
  throw new ContractError(message, 'invalid-import');
};
const object = (value: unknown, path: string): JsonObject => {
  try {
    return jsonObject(value, path);
  } catch (error) {
    return fail(error instanceof Error ? error.message : path);
  }
};
const text = (value: JsonValue | undefined): string =>
  value == null ? '' : typeof value === 'object' ? fail('文本字段不能是对象或数组') : String(value);
const list = (value: JsonValue | undefined, path: string): JsonValue[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return fail(`${path} 必须是数组`);
  return value;
};
const has = (value: JsonObject, key: string): boolean => Object.hasOwn(value, key);

/** Untrusted exchanges never acquire provider replay or native attempt/checkpoint authority. */
export function stripInternalMetadata(value: JsonObject): JsonObject {
  const visit = (item: JsonValue): JsonValue => {
    if (Array.isArray(item)) return item.map(visit);
    if (item && typeof item === 'object') {
      const result: JsonObject = {};
      for (const [key, child] of Object.entries(item))
        if (key !== 'dshAirp')
          Object.defineProperty(result, key, {
            value: visit(child),
            enumerable: true,
            writable: true,
            configurable: true,
          });
      return result;
    }
    return item;
  };
  return visit(value) as JsonObject;
}

export function normalizeCharacter(value: unknown): JsonObject {
  const card = stripInternalMetadata(object(value, 'character'));
  if (
    card.spec !== undefined &&
    !(
      (card.spec === 'chara_card_v2' && card.spec_version === '2.0') ||
      (card.spec === 'chara_card_v3' && /^3(?:\.\d+)+$/.test(String(card.spec_version)))
    )
  )
    fail('不支持的角色卡版本');
  const data = card.data === undefined ? {} : object(card.data, 'character.data');
  const extensions = {
    ...(card.extensions === undefined ? {} : object(card.extensions, 'extensions')),
    ...(data.extensions === undefined ? {} : object(data.extensions, 'data.extensions')),
  };
  const aliases: Record<string, string[]> = {
    name: ['name', 'char_name'],
    description: ['description', 'char_persona'],
    personality: ['personality'],
    scenario: ['scenario', 'world_scenario'],
    first_mes: ['first_mes', 'char_greeting'],
    mes_example: ['mes_example', 'example_dialogue'],
    creator_notes: ['creator_notes', 'creatorcomment'],
    system_prompt: ['system_prompt'],
    post_history_instructions: ['post_history_instructions'],
    creator: ['creator'],
    character_version: ['character_version'],
  };
  for (const [key, roots] of Object.entries(aliases)) {
    data[key] = text(has(data, key) ? data[key] : roots.map(root => card[root]).find(item => item !== undefined));
    for (const root of roots) delete card[root];
  }
  const tags = has(data, 'tags') ? data.tags : card.tags;
  data.tags = (Array.isArray(tags) ? tags.map(text) : text(tags).split(',')).map(tag => tag.trim()).filter(Boolean);
  const greetings = has(data, 'alternate_greetings') ? data.alternate_greetings : card.alternate_greetings;
  if (greetings != null && !Array.isArray(greetings) && typeof greetings !== 'string')
    fail('alternate_greetings 必须为文本数组');
  data.alternate_greetings = Array.isArray(greetings) ? greetings.map(text) : greetings == null ? [] : [greetings];
  for (const key of ['talkativeness', 'fav', 'world']) {
    if (!has(extensions, key) && has(card, key)) extensions[key] = card[key];
    delete card[key];
  }
  if (extensions.talkativeness !== undefined)
    extensions.talkativeness = Number.isFinite(Number(extensions.talkativeness))
      ? Number(extensions.talkativeness)
      : 0.5;
  if (extensions.fav !== undefined)
    extensions.fav =
      typeof extensions.fav === 'string'
        ? !['', 'false'].includes(extensions.fav.trim().toLowerCase())
        : Boolean(extensions.fav);
  if (extensions.world !== undefined) extensions.world = text(extensions.world);
  const depth = extensions.depth_prompt === undefined ? {} : object(extensions.depth_prompt, 'depth_prompt');
  for (const key of ['prompt', 'depth', 'role']) {
    if (!has(depth, key) && has(card, `depth_prompt_${key}`)) depth[key] = card[`depth_prompt_${key}`];
    delete card[`depth_prompt_${key}`];
  }
  if (Object.keys(depth).length) {
    depth.prompt = text(depth.prompt);
    depth.depth = Number.isFinite(Number(depth.depth)) ? Number(depth.depth) : 4;
    depth.role = text(depth.role) || 'system';
    extensions.depth_prompt = depth;
  }
  if (!has(data, 'character_book') && has(card, 'character_book')) data.character_book = card.character_book;
  delete card.character_book;
  if (data.character_book !== undefined) {
    const book = object(data.character_book, 'character_book');
    list(book.entries, 'character_book.entries').forEach((entry, index) =>
      object(entry, `character_book.entries[${index}]`),
    );
    if (book.extensions !== undefined) object(book.extensions, 'character_book.extensions');
    data.character_book = book;
  }
  data.extensions = extensions;
  for (const key of ['tags', 'alternate_greetings', 'extensions']) delete card[key];
  if (card.spec === undefined) {
    card.spec = 'chara_card_v2';
    card.spec_version = '2.0';
  }
  card.data = data;
  return card;
}

const CONNECTION_FIELDS: Record<string, true> = Object.fromEntries(
  `chat_completion_source group_models sort_models openai_model claude_model openrouter_model openrouter_use_fallback openrouter_providers openrouter_quantizations openrouter_allow_fallbacks openrouter_middleout ai21_model mistralai_model cohere_model perplexity_model groq_model chutes_model siliconflow_model siliconflow_endpoint minimax_model minimax_endpoint electronhub_model nanogpt_model nanogpt_provider nanogpt_payg_override deepseek_model aimlapi_model xai_model pollinations_model pollinations_endpoint moonshot_model fireworks_model cometapi_model custom_model custom_url responses_url custom_include_body custom_exclude_body custom_include_headers custom_prompt_post_processing google_model vertexai_model zai_model zai_endpoint workers_ai_model workers_ai_account_id reverse_proxy base_url show_external_models proxy_password vertexai_auth_mode vertexai_region vertexai_express_project_id function_calling_plain_text function_calling_plain_text_error_retry function_calling_plain_text_error_retry_max_attempts claude_enable_system_prompt_cache claude_caching_at_depth claude_extended_ttl gemini_enable_system_prompt_cache gemini_enable_history_cache gemini_cache_keep_recent_turns bypass_status_check azure_base_url azure_deployment_name azure_api_version azure_openai_model openrouter_group_models openrouter_sort_models chutes_sort_models electronhub_sort_models electronhub_group_models api_key apiKey api_url endpoint headers authorization key model`
    .split(' ')
    .map(key => [key, true as const]),
);
export function normalizePreset(value: unknown): JsonObject {
  const preset = stripInternalMetadata(object(value, 'preset'));
  for (const key of Object.keys(preset)) if (Object.hasOwn(CONNECTION_FIELDS, key)) delete preset[key];
  if (preset.prompts !== undefined)
    list(preset.prompts, 'prompts').forEach((entry, index) => object(entry, `prompts[${index}]`));
  if (preset.prompt_order !== undefined)
    list(preset.prompt_order, 'prompt_order').forEach((entry, index) => {
      const order = object(entry, `prompt_order[${index}]`);
      list(order.order, 'order').forEach(item => object(item, 'order entry'));
    });
  if (preset.extensions !== undefined) object(preset.extensions, 'preset.extensions');
  // Prompt errors (duplicate identifiers or ambiguous orders) remain editable.
  return preset;
}

const WI_EXTENSIONS: Record<string, string> = {
  excludeRecursion: 'exclude_recursion',
  preventRecursion: 'prevent_recursion',
  delayUntilRecursion: 'delay_until_recursion',
  displayIndex: 'display_index',
  probability: 'probability',
  useProbability: 'useProbability',
  depth: 'depth',
  selectiveLogic: 'selectiveLogic',
  outletName: 'outlet_name',
  group: 'group',
  groupOverride: 'group_override',
  groupWeight: 'group_weight',
  scanDepth: 'scan_depth',
  caseSensitive: 'case_sensitive',
  matchWholeWords: 'match_whole_words',
  useGroupScoring: 'use_group_scoring',
  automationId: 'automation_id',
  role: 'role',
  vectorized: 'vectorized',
  sticky: 'sticky',
  cooldown: 'cooldown',
  delay: 'delay',
  matchPersonaDescription: 'match_persona_description',
  matchCharacterDescription: 'match_character_description',
  matchCharacterPersonality: 'match_character_personality',
  matchCharacterDepthPrompt: 'match_character_depth_prompt',
  matchScenario: 'match_scenario',
  matchCreatorNotes: 'match_creator_notes',
  triggers: 'triggers',
  ignoreBudget: 'ignore_budget',
};
const WI_DEFAULTS: JsonObject = {
  key: [],
  keysecondary: [],
  comment: '',
  content: '',
  constant: false,
  selective: false,
  order: 100,
  position: 0,
  excludeRecursion: false,
  preventRecursion: false,
  delayUntilRecursion: false,
  disable: false,
  addMemo: false,
  probability: 100,
  useProbability: true,
  depth: 4,
  selectiveLogic: 0,
  outletName: '',
  group: '',
  groupOverride: false,
  groupWeight: 100,
  scanDepth: null,
  caseSensitive: null,
  matchWholeWords: null,
  useGroupScoring: null,
  automationId: '',
  role: 0,
  vectorized: false,
  sticky: null,
  cooldown: null,
  delay: null,
  matchPersonaDescription: false,
  matchCharacterDescription: false,
  matchCharacterPersonality: false,
  matchCharacterDepthPrompt: false,
  matchScenario: false,
  matchCreatorNotes: false,
  extensions: {},
  triggers: [],
  ignoreBudget: false,
};
export function normalizeWorldbook(value: unknown): JsonObject {
  const book = stripInternalMetadata(object(value, 'worldbook'));
  if (book.entries === undefined) fail('世界书缺少 entries');
  const entries: JsonObject = {};
  if (Array.isArray(book.entries)) {
    const isCharacterBook =
      book.entries.some(
        entry =>
          entry &&
          typeof entry === 'object' &&
          !Array.isArray(entry) &&
          (has(entry, 'keys') || has(entry, 'enabled') || has(entry, 'insertion_order')),
      ) || has(book, 'scan_depth');
    const original = structuredClone(book);
    book.entries.forEach((value, index) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        if (isCharacterBook) fail(`世界书条目 ${index} 无效`);
        return;
      }
      const entry = object(value, `entries[${index}]`);
      const id = isCharacterBook ? (entry.id ?? index) : (entry.uid ?? index);
      if (typeof id !== 'number' && typeof id !== 'string') fail('世界书条目 id 无效');
      if (has(entries, String(id))) fail(`世界书条目 id 重复: ${id}`);
      if (isCharacterBook) {
        const ext = entry.extensions === undefined ? {} : object(entry.extensions, 'entry.extensions');
        const normalized: JsonObject = {
          ...structuredClone(WI_DEFAULTS),
          ...entry,
          uid: id,
          key: entry.keys ?? [],
          keysecondary: entry.secondary_keys ?? [],
          order: entry.insertion_order ?? 100,
          position: ext.position ?? (entry.position === 'before_char' ? 0 : 1),
          disable: entry.enabled === undefined ? false : !entry.enabled,
          addMemo: Boolean(entry.comment),
          displayIndex: index,
          extensions: ext,
        };
        for (const [target, source] of Object.entries(WI_EXTENSIONS))
          if (ext[source] !== undefined) normalized[target] = ext[source];
        Object.defineProperty(entries, String(id), {
          value: normalized,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else
        Object.defineProperty(entries, String(id), {
          value: { ...entry, uid: id },
          enumerable: true,
          writable: true,
          configurable: true,
        });
    });
    if (isCharacterBook) book.originalData = original;
  } else {
    for (const [id, value] of Object.entries(object(book.entries, 'worldbook.entries')))
      Object.defineProperty(entries, id, {
        value: { ...object(value, `entries.${id}`), uid: object(value, `entries.${id}`).uid ?? id },
        enumerable: true,
        writable: true,
        configurable: true,
      });
  }
  for (const [id, value] of Object.entries(entries)) {
    const entry = value as JsonObject;
    for (const key of ['key', 'keysecondary', 'triggers'])
      if (entry[key] !== undefined) list(entry[key], `${id}.${key}`).forEach(text);
    if (entry.content !== undefined) entry.content = text(entry.content);
    if (entry.extensions !== undefined) object(entry.extensions, 'entry.extensions');
  }
  book.entries = entries;
  if (book.originalData !== undefined) {
    const original = object(book.originalData, 'originalData');
    original.entries = list(original.entries, 'originalData.entries').map((value, index) => {
      const entry = object(value, 'original entry');
      return { ...entry, uid: entry.uid ?? entry.id ?? index };
    });
    book.originalData = original;
  }
  return book;
}

/** Rebuild the embedded book from current entries, retaining each entry's unknown fields. */
export function toCharacterBook(value: JsonObject, name?: string): JsonObject {
  const book = normalizeWorldbook(value);
  const original =
    book.originalData && typeof book.originalData === 'object' && !Array.isArray(book.originalData)
      ? book.originalData
      : {};
  const old = Array.isArray(original.entries) ? original.entries : [];
  return {
    ...original,
    ...(name === undefined ? {} : { name }),
    entries: Object.values(book.entries as JsonObject).map(value => {
      const entry = value as JsonObject;
      const previous = old.find(
        item =>
          item && typeof item === 'object' && !Array.isArray(item) && String(item.uid ?? item.id) === String(entry.uid),
      );
      const extensions: JsonObject = { ...(entry.extensions as JsonObject | undefined), position: entry.position ?? 0 };
      for (const [source, target] of Object.entries(WI_EXTENSIONS))
        if (entry[source] !== undefined) extensions[target] = entry[source];
      return {
        ...(previous && typeof previous === 'object' && !Array.isArray(previous) ? previous : {}),
        ...entry,
        id: entry.uid,
        keys: entry.key ?? [],
        secondary_keys: entry.keysecondary ?? [],
        content: entry.content ?? '',
        enabled: !entry.disable,
        insertion_order: entry.order ?? 100,
        position: entry.position === 0 ? 'before_char' : 'after_char',
        extensions,
      };
    }),
  };
}

export function normalizePersona(value: unknown): JsonObject {
  const persona = stripInternalMetadata(object(value, 'persona'));
  persona.name = text(persona.name);
  persona.description = text(persona.description);
  for (const [key, fallback] of Object.entries({ position: 0, depth: 2, role: 0 })) {
    const number = persona[key] === undefined ? fallback : Number(persona[key]);
    if (!Number.isSafeInteger(number) || number < 0) fail(`人设 ${key} 无效`);
    persona[key] = number;
  }
  persona.lorebook = text(persona.lorebook);
  persona.title = text(persona.title);
  return persona;
}
export interface ImportedPersona {
  avatarId: string;
  data: JsonObject;
  isDefault: boolean;
  backup: JsonObject;
}
export function parsePersonas(value: unknown): ImportedPersona[] {
  const backup = stripInternalMetadata(object(value, 'persona backup'));
  if (backup.personas === undefined)
    return [{ avatarId: '', data: normalizePersona(backup), isDefault: false, backup: {} }];
  const personas = object(backup.personas, 'personas');
  const descriptions = object(backup.persona_descriptions ?? {}, 'persona_descriptions');
  return Object.entries(personas).map(([avatarId, name]) => ({
    avatarId,
    data: normalizePersona({ ...object(descriptions[avatarId] ?? {}, 'persona description'), name: text(name) }),
    isDefault: backup.default_persona === avatarId,
    backup,
  }));
}

interface Chunk {
  name: string;
  data: Uint8Array;
}
const SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
/** Validate a PNG's framing and return its chunks; the cover path reuses this so a stored cover can never break a later card export. */
export function parsePngChunks(bytes: Uint8Array): Chunk[] {
  if (bytes.length < 20 || SIGNATURE.some((byte, index) => bytes[index] !== byte)) fail('PNG 文件头无效');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const result: Chunk[] = [];
  let offset = 8;
  let ended = false;
  while (offset < bytes.length) {
    if (bytes.length - offset < 12) fail('PNG chunk 截断');
    const length = view.getUint32(offset);
    if (length > bytes.length - offset - 12) fail('PNG chunk 长度越界');
    const name = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    if (!/^[A-Za-z]{4}$/.test(name)) fail('PNG chunk 类型无效');
    if (crc32(bytes.subarray(offset + 4, offset + 8 + length)) >>> 0 !== view.getUint32(offset + 8 + length))
      fail('PNG CRC 校验失败');
    result.push({ name, data: bytes.subarray(offset + 8, offset + 8 + length) });
    offset += length + 12;
    if (name === 'IEND') {
      if (length !== 0 || offset !== bytes.length) fail('PNG IEND 无效');
      ended = true;
      break;
    }
  }
  if (!ended || result[0]?.name !== 'IHDR' || result[0].data.length !== 13) fail('PNG 缺少 IHDR/IEND');
  return result;
}
function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return fail('文件不是有效 UTF-8');
  }
}
export function parseJson(bytes: Uint8Array): JsonObject {
  try {
    return object(JSON.parse(decodeUtf8(bytes).replace(/^\uFEFF/, '')), 'JSON');
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'JSON 无效');
  }
}
export function parseCharacter(bytes: Uint8Array, format: 'png' | 'json'): JsonObject {
  if (format === 'json') return normalizeCharacter(parseJson(bytes));
  const metadata = parsePngChunks(bytes)
    .filter(chunk => chunk.name === 'tEXt')
    .map(chunk => {
      const zero = chunk.data.indexOf(0);
      if (zero < 1 || zero > 79) fail('PNG tEXt 关键字无效');
      return {
        name: String.fromCharCode(...chunk.data.subarray(0, zero)).toLowerCase(),
        data: chunk.data.subarray(zero + 1),
      };
    });
  const chosen = metadata.find(chunk => chunk.name === 'ccv3') ?? metadata.find(chunk => chunk.name === 'chara');
  if (!chosen) return fail('PNG 不含角色卡 metadata');
  const base64 = decodeUtf8(chosen.data).replace(/\s/g, '');
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64) || !base64)
    fail('角色卡 base64 无效');
  let decoded: string;
  try {
    decoded = atob(base64);
  } catch {
    return fail('角色卡 base64 无效');
  }
  return normalizeCharacter(parseJson(Uint8Array.from(decoded, char => char.charCodeAt(0))));
}
function encodeChunks(items: Chunk[]): Uint8Array {
  const output = new Uint8Array(8 + items.reduce((size, chunk) => size + chunk.data.length + 12, 0));
  output.set(SIGNATURE);
  const view = new DataView(output.buffer);
  let offset = 8;
  for (const chunk of items) {
    view.setUint32(offset, chunk.data.length);
    for (let i = 0; i < 4; i++) output[offset + 4 + i] = chunk.name.charCodeAt(i);
    output.set(chunk.data, offset + 8);
    view.setUint32(
      offset + 8 + chunk.data.length,
      crc32(output.subarray(offset + 4, offset + 8 + chunk.data.length)) >>> 0,
    );
    offset += chunk.data.length + 12;
  }
  return output;
}
function imageChunks(bytes: Uint8Array): Chunk[] {
  return parsePngChunks(bytes).filter(chunk => {
    if (chunk.name !== 'tEXt') return true;
    const zero = chunk.data.indexOf(0);
    if (zero < 1 || zero > 79) fail('PNG tEXt 关键字无效');
    const name = String.fromCharCode(...chunk.data.subarray(0, zero)).toLowerCase();
    return name !== 'chara' && name !== 'ccv3';
  });
}
/** Resource images carry pixels; editable card metadata lives in resource.json. */
export function extractCharacterImage(bytes: Uint8Array): Uint8Array {
  return encodeChunks(imageChunks(bytes));
}
export function exportCharacter(card: JsonObject, format: 'png' | 'json', image?: Uint8Array | null): Uint8Array {
  const canonical = normalizeCharacter(card);
  const bytes = new TextEncoder().encode(JSON.stringify(canonical, null, 2));
  if (format === 'json') return bytes;
  // A transparent 1×1 carrier only when the imported exchange had no image.
  const carrier =
    image ??
    encodeChunks([
      { name: 'IHDR', data: new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]) },
      { name: 'IDAT', data: new Uint8Array([120, 156, 99, 96, 0, 2, 0, 0, 5, 0, 1]) },
      { name: 'IEND', data: new Uint8Array() },
    ]);
  const parts = imageChunks(carrier);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const encoded = btoa(binary);
  const labels = canonical.spec === 'chara_card_v3' ? ['chara', 'ccv3'] : ['chara'];
  parts.splice(
    parts.length - 1,
    0,
    ...labels.map(name => ({ name: 'tEXt', data: new TextEncoder().encode(`${name}\0${encoded}`) })),
  );
  return encodeChunks(parts);
}

import test from 'node:test';
import assert from 'node:assert/strict';
import crc32 from 'crc/calculators/crc32';
import { inflateSync } from 'node:zlib';
import { exportCharacter, normalizeCharacter, normalizePreset, normalizeWorldbook, parseCharacter, parsePersonas, toCharacterBook } from '../../src/compat/luker/formats.js';
import type { JsonObject } from '../../src/shared/core/model.js';

function textChunk(keyword: string, text: string): Uint8Array {
  const data = new TextEncoder().encode(`${keyword}\0${text}`); const result = new Uint8Array(data.length + 12); const view = new DataView(result.buffer);
  view.setUint32(0, data.length); result.set(new TextEncoder().encode('tEXt'), 4); result.set(data, 8); view.setUint32(data.length + 8, crc32(result.subarray(4, data.length + 8)) >>> 0); return result;
}
function addMetadata(png: Uint8Array, keyword: string, text: string): Uint8Array { const chunk = textChunk(keyword, text); const output = new Uint8Array(png.length + chunk.length); output.set(png.subarray(0, png.length - 12)); output.set(chunk, png.length - 12); output.set(png.subarray(png.length - 12), png.length - 12 + chunk.length); return output; }

test('V1 aliases normalize while canonical V2/V3 fields and extensions survive exchange', () => {
  const v1 = normalizeCharacter({ char_name: 'Mira', char_persona: '港口守望者', char_greeting: '风很大。', example_dialogue: '<START>\nMira: 好', world_scenario: '港口', tags: 'sea, night', alternate_greetings: '你好', custom: { untouched: true } });
  const data = v1.data as JsonObject;
  assert.equal(data.name, 'Mira'); assert.equal(data.description, '港口守望者'); assert.equal(data.scenario, '港口'); assert.deepEqual(data.tags, ['sea', 'night']); assert.deepEqual(data.alternate_greetings, ['你好']); assert.deepEqual(v1.custom, { untouched: true });
  const card = normalizeCharacter({ spec: 'chara_card_v3', spec_version: '3.0', name: 'stale', description: 'stale', extensions: { vendor: 'root', one: 1 }, data: { name: 'Canonical', description: 'current', extensions: { vendor: 'canonical', future: { enabled: true } }, assets: [{ type: 'icon', uri: 'embedded://x' }] }, futureRoot: 17 });
  const roundtrip = parseCharacter(exportCharacter(card, 'json'), 'json'); assert.deepEqual(roundtrip, card); assert.equal((roundtrip.data as JsonObject).name, 'Canonical'); assert.equal(((roundtrip.data as JsonObject).extensions as JsonObject).vendor, 'canonical'); assert.equal(roundtrip.spec, 'chara_card_v3');
  assert.throws(() => normalizeCharacter({ spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'bad', description: {} } }), { code: 'invalid-import' });
});

test('PNG prioritizes case-insensitive ccv3, refuses corrupt priority data and chunk lengths', () => {
  const png = exportCharacter(normalizeCharacter({ name: 'V2' }), 'png');
  const v3 = { spec: 'chara_card_v3', spec_version: '3.0', data: { name: 'V3', extensions: { future: 9 } } };
  const dual = addMetadata(png, 'CcV3', Buffer.from(JSON.stringify(v3)).toString('base64'));
  assert.equal((parseCharacter(dual, 'png').data as JsonObject).name, 'V3');
  assert.throws(() => parseCharacter(addMetadata(png, 'ccv3', 'not base64!'), 'png'), { code: 'invalid-import' });
  assert.throws(() => parseCharacter(addMetadata(png, 'ccv3', Buffer.from('{bad').toString('base64')), 'png'), { code: 'invalid-import' });
  const forged = png.slice(); new DataView(forged.buffer).setUint32(8, 0xffffffff); assert.throws(() => parseCharacter(forged, 'png'), { code: 'invalid-import' });
  const badCrc = png.slice(); badCrc[29] ^= 1; assert.throws(() => parseCharacter(badCrc, 'png'), { code: 'invalid-import' });
  assert.throws(() => parseCharacter(png.subarray(0, png.length - 12), 'png'), { code: 'invalid-import' });
  const replacement = exportCharacter(normalizeCharacter(v3), 'png', dual); assert.deepEqual(parseCharacter(replacement, 'png'), normalizeCharacter(v3));
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength); let offset = 8; const compressed: Uint8Array[] = [];
  while (offset < png.length) { const length = view.getUint32(offset); const name = String.fromCharCode(...png.subarray(offset + 4, offset + 8)); if (name === 'IDAT') compressed.push(png.subarray(offset + 8, offset + 8 + length)); offset += length + 12; }
  assert.deepEqual([...inflateSync(Buffer.concat(compressed))], [0, 0, 0, 0, 0]);
});

test('preset strips connection fields without replacing prompt order or discarding unsupported sampling', () => {
  const input = { openai_model: 'private-model', custom_url: 'https://private.invalid', custom_include_headers: 'Authorization: secret', proxy_password: 'secret', vertexai_region: 'private', azure_api_version: 'private', temperature: 0.7, top_k: 55, prompts: [{ identifier: 'x', content: 'real prompt', extensions: { vendor: 9 } }, { identifier: 'x', content: 'editable duplicate' }], prompt_order: [{ character_id: 4, order: [{ identifier: 'x', enabled: false }] }, { character_id: 5, order: [] }], extensions: { custom: true }, openai_max_context: -1 };
  const output = normalizePreset(input);
  for (const field of ['openai_model', 'custom_url', 'custom_include_headers', 'proxy_password', 'vertexai_region', 'azure_api_version']) assert.equal(Object.hasOwn(output, field), false);
  assert.deepEqual(output.prompts, input.prompts); assert.deepEqual(output.prompt_order, input.prompt_order); assert.equal(output.top_k, 55); assert.equal(output.openai_max_context, -1); assert.equal(input.proxy_password, 'secret');
});

test('character books retain advanced WI rules and rebuild current embedded entries without deleted ghosts', () => {
  const source = { name: 'Harbor', extensions: { bookVendor: 1 }, entries: [{ id: 7, keys: ['breakwater'], secondary_keys: ['blue', 'tide'], content: 'old', enabled: true, insertion_order: 88, position: 'before_char', unknown: 'kept', extensions: { position: 7, outlet_name: 'harbor', selectiveLogic: 3, ignore_budget: true, cooldown: 4, delay_until_recursion: 2, match_persona_description: true, vendor: { x: 1 } } }, { id: 8, keys: [], content: 'deleted', enabled: true }] };
  const normalized = normalizeWorldbook(source); const entries = normalized.entries as JsonObject; const entry = entries['7'] as JsonObject;
  assert.deepEqual(entry.keysecondary, ['blue', 'tide']); assert.equal(entry.position, 7); assert.equal(entry.outletName, 'harbor'); assert.equal(entry.ignoreBudget, true); assert.equal(entry.selectiveLogic, 3); assert.equal(entry.delayUntilRecursion, 2); assert.equal(entry.matchPersonaDescription, true);
  entry.content = 'current'; delete entries['8']; const exported = toCharacterBook(normalized, 'Renamed'); const exportedEntries = exported.entries as JsonObject[];
  assert.equal(exportedEntries.length, 1); assert.equal(exportedEntries[0].content, 'current'); assert.equal(exportedEntries[0].unknown, 'kept'); assert.deepEqual((exportedEntries[0].extensions as JsonObject).vendor, { x: 1 }); assert.deepEqual(source.entries.map(entry => entry.content), ['old', 'deleted']);
});

test('persona backups normalize defaults and preserve avatar-key association', () => {
  const input = { personas: { 'first.png': 'Iyana', 'second.png': 'Other' }, persona_descriptions: { 'first.png': { description: 'Navigator', lorebook: 'Harbor', future: 42 }, 'second.png': { description: 'Observer', depth: 6, role: 1 } }, default_persona: 'first.png', unknown: 'backup' };
  const imported = parsePersonas(input); assert.equal(imported[0].isDefault, true); assert.equal(imported[1].isDefault, false); assert.equal(imported[0].data.depth, 2); assert.equal(imported[0].data.position, 0); assert.equal(imported[0].data.role, 0); assert.equal(imported[0].data.future, 42); assert.equal(imported[1].data.depth, 6); assert.equal(imported[0].backup.unknown, 'backup');
});

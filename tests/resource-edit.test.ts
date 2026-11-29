import test from 'node:test';
import assert from 'node:assert/strict';
import { patchWorldbookEntry, filterWorldbookEntries, removeWorldbookEntries, leasedWorldbookResults, reorderPromptRows, updatePresetPrompt, setPersonaBook, createResourceData, addWorldbookEntry, patchWorldbookEntries, patchPresetOrderRows, removePresetOrderRows } from '../src/client/resources/resource-edit.js';
import * as characterEdit from '../src/client/resources/resource-edit.js';
import type { AssetData, JsonObject } from '../src/shared/core/model.js';
test('entry updates preserve unknown fields and multiline text', () => {
 const data = { extension: { custom: true }, entries: { a: { content: 'first\n\nlast\r\n', scanDepth: null, custom: [1, 2] }, b: { content: 'untouched' } } };
 const next = patchWorldbookEntry(data, 'a', { comment: 'changed' });
 assert.deepEqual(next, { ...data, entries: { ...data.entries, a: { ...data.entries.a, comment: 'changed' } } });
 assert.equal(next.entries && (next.entries as JsonObject).b, data.entries.b);
 assert.deepEqual(removeWorldbookEntries(next, ['a']), { ...data, entries: { b: data.entries.b } });
});
test('search finds off-page content and editing lease retains a lost match', () => {
 const entries: JsonObject = {};
 for (let i = 0; i < 1000; i++) entries[String(i)] = { content: i === 999 ? 'needle' : 'ordinary', disable: false };
 const data = { entries };
 assert.deepEqual(filterWorldbookEntries(data, 'needle', 'all', 'enabled'), ['999']);
 const edited = patchWorldbookEntry(data, '999', { content: 'changed' });
 const matches = filterWorldbookEntries(edited, 'needle', 'all', 'enabled');
 assert.deepEqual(leasedWorldbookResults(matches, ['999'], new Set(['999'])), ['999']);
 assert.deepEqual(leasedWorldbookResults(matches, ['999'], new Set()), []);
});

test('worldbook display sorting is stable, combines with filters, and never edits the book', () => {
 const data = { entries: {
  first: { comment: 'Zulu', order: 140, disable: true },
  middle: { comment: 'Alpha' },
  last: { comment: 'Beta', order: '140' },
  low: { comment: 'Delta', order: 0 },
 } };
 const original = structuredClone(data);
 assert.deepEqual(filterWorldbookEntries(data, '', 'all', 'all', 'original'), ['first', 'middle', 'last', 'low']);
 assert.deepEqual(filterWorldbookEntries(data, '', 'all', 'all', 'priority-desc'), ['first', 'last', 'middle', 'low']);
 assert.deepEqual(filterWorldbookEntries(data, '', 'all', 'enabled', 'priority-asc'), ['low', 'middle', 'last']);
 assert.deepEqual(filterWorldbookEntries(data, '', 'all', 'all', 'title'), ['middle', 'last', 'low', 'first']);
 assert.deepEqual(filterWorldbookEntries(data, '', 'all', 'all', 'enabled'), ['middle', 'last', 'low', 'first']);
 assert.deepEqual(data, original);
});

test('a sorted worldbook row stays on its page while edited and moves after editing is released', () => {
 const sorted = ['second', 'third', 'first'];
 const previous = ['first', 'second', 'third'];
 assert.deepEqual(leasedWorldbookResults(sorted, previous, new Set(['first']), true), previous);
 assert.deepEqual(leasedWorldbookResults(sorted, previous, new Set(), true), sorted);
});

test('drop preserves hidden metadata and other orders', () => {
 const data = { prompts: [{ identifier: 'a', content: 'old', custom: true }], prompt_order: [{ order: [{ identifier: 'a', enabled: true, extra: 1 }, { identifier: 'b', enabled: false }, { identifier: 'a', enabled: true, extra: 2 }] }, { order: [{ identifier: 'a' }] }], temperature: 0.8 };
 const next = reorderPromptRows(data, 0, 0, 2, 'after');
 assert.deepEqual(next.prompt_order, [{ order: [data.prompt_order[0].order[1], data.prompt_order[0].order[2], data.prompt_order[0].order[0]] }, data.prompt_order[1]]);
 assert.deepEqual(updatePresetPrompt(next, 0, { content: 'new\n\ntext' }), { ...next, prompts: [{ identifier: 'a', content: 'new\n\ntext', custom: true }] });
 assert.deepEqual(reorderPromptRows(data, 0, 1, 1, 'before'), data);
});

test('persona unbind clears only its lorebook binding', () => {
 const data = createResourceData('persona'); data.data.custom = ['kept']; data.bindings.unresolved = [{ field: 'lorebook', name: 'Missing', candidates: [] }, { field: 'other', name: 'Retain', candidates: [] }];
 const bound = setPersonaBook(data, { id: 'book', name: 'Current name' });
 assert.equal(bound.bindings.personaWorldbookId, 'book'); assert.equal(bound.data.lorebook, 'Current name');
 const cleared = setPersonaBook(bound, null);
 assert.equal(cleared.bindings.personaWorldbookId, null); assert.equal(cleared.data.lorebook, '');
 assert.deepEqual(cleared.data.custom, ['kept']); assert.deepEqual(cleared.bindings.unresolved, [{ field: 'other', name: 'Retain', candidates: [] }]);
});

test('new worldbook uid cannot collide with imported string uid', () => {
 const next = addWorldbookEntry({ entries: { legacy: { uid: '0', content: 'keep' } } });
 assert.equal(next.key, '1');
});

test('bulk worldbook mutations preserve nonselected off-page entries and unknown data', () => {
 const entries: JsonObject = {};
 for (let i = 0; i < 65; i++) entries[String(i)] = { uid: i, content: `line ${i}\r\n`, disable: false, extension: { keep: i } };
 const data = { entries, extension: ['keep'] }, original = structuredClone(data);
 const patched = patchWorldbookEntries(data, ['0', '64', 'missing'], { disable: true });
 assert.deepEqual(patched, { ...data, entries: { ...entries, '0': { ...entries['0'] as JsonObject, disable: true }, '64': { ...entries['64'] as JsonObject, disable: true } } });
 const removed = removeWorldbookEntries(patched, ['0', '64', 'missing']);
 assert.equal(Object.keys(removed.entries as JsonObject).length, 63);
 assert.equal((removed.entries as JsonObject)['0'], undefined);
 assert.equal((removed.entries as JsonObject)['64'], undefined);
 for (let i = 1; i < 64; i++) assert.equal((removed.entries as JsonObject)[String(i)], entries[String(i)]);
 assert.deepEqual(data, original);
});

test('bulk preset toggles and removals target row indices rather than shared identifiers', () => {
 const data = { prompts: [{ identifier: 'a', content: 'shared\n\nbody' }], prompt_order: [{ character_id: 1, extra: true, order: [{ identifier: 'a', enabled: true, custom: 1 }, { identifier: 'a', enabled: true, custom: 2 }, { identifier: 'b', enabled: false, custom: 3 }] }, { character_id: 2, order: [{ identifier: 'a', enabled: true }] }], extension: { keep: true } };
 const original = structuredClone(data);
 const patched = patchPresetOrderRows(data, 0, new Set([0, 2, 99]), { enabled: false });
 assert.deepEqual(patched.prompt_order, [{ ...data.prompt_order[0], order: [{ identifier: 'a', enabled: false, custom: 1 }, data.prompt_order[0].order[1], { identifier: 'b', enabled: false, custom: 3 }] }, data.prompt_order[1]]);
 const removed = removePresetOrderRows(patched, 0, new Set([0, 2, 99]));
 assert.deepEqual(removed.prompt_order, [{ ...data.prompt_order[0], order: [data.prompt_order[0].order[1]] }, data.prompt_order[1]]);
 assert.equal(removed.prompts, data.prompts);
 assert.equal((removed.prompt_order as JsonObject[])[1], data.prompt_order[1]);
 assert.equal(((removed.prompt_order as JsonObject[])[0].order as JsonObject[])[0], data.prompt_order[0].order[1]);
 assert.deepEqual(data, original);
});

const a = '00000000-0000-4000-8000-000000000001', b = '00000000-0000-4000-8000-000000000002', c = '00000000-0000-4000-8000-000000000003';
const character: JsonObject = { spec: 'chara_card_v3', external: true, data: { name: 'Mira', first_mes: 'A', alternate_greetings: ['B'], extensions: { custom: { keep: true }, dsh_airp: { statusBar: { html: '<p>Keep</p>' }, state: { formatVersion: 1, schema: { type: 'object', properties: {}, additionalProperties: false } }, openings: [{ id: a }, { id: b, initialOverrides: { bag: [], stats: { hp: 80 } } }] } } } };
test('opening body changes preserve stable IDs overrides and external character fields', () => {
 const result = characterEdit.editCharacterOpening(character, { type: 'text', id: b, text: 'B\nchanged' });
 const card = result.data as JsonObject; assert.deepEqual(card.alternate_greetings, ['B\nchanged']);
 assert.deepEqual(((card.extensions as JsonObject).dsh_airp as JsonObject).openings, [ { id: a }, { id: b, initialOverrides: { bag: [], stats: { hp: 80 } } } ]);
 assert.equal(result.external, true); assert.deepEqual((card.extensions as JsonObject).custom, { keep: true });
 assert.deepEqual((((card.extensions as JsonObject).dsh_airp as JsonObject).statusBar), { html: '<p>Keep</p>' });
});
test('copy add reorder remove change opening texts and associations atomically by ID', () => {
 const copied = characterEdit.editCharacterOpening(character, { type: 'copy', id: b, newId: c });
 assert.deepEqual((copied.data as JsonObject).alternate_greetings, ['B', 'B']);
 assert.deepEqual(characterEdit.readCharacterOpenings(copied)[2], { id: c, text: 'B', initialOverrides: { bag: [], stats: { hp: 80 } } });
 const moved = characterEdit.editCharacterOpening(copied, { type: 'move', id: c, index: 0 });
 assert.equal((moved.data as JsonObject).first_mes, 'B'); assert.deepEqual((moved.data as JsonObject).alternate_greetings, ['A', 'B']);
 assert.deepEqual(characterEdit.readCharacterOpenings(moved).map(o => o.id), [c, a, b]);
 const removed = characterEdit.editCharacterOpening(moved, { type: 'remove', id: b }); assert.deepEqual(characterEdit.readCharacterOpenings(removed).map(o => o.id), [c, a]);
 const added = characterEdit.editCharacterOpening(removed, { type: 'add', newId: b }); assert.deepEqual(characterEdit.readCharacterOpenings(added)[2], { id: b, text: '' });
 assert.throws(() => characterEdit.editCharacterOpening(character, { type: 'copy', id: b, newId: a }), /重复|duplicate/);
});
test('explicit empty common initial and opening override remain configured while absence inherits', () => {
 const definition = characterEdit.readCharacterDefinition(character);
 const configured = characterEdit.writeCharacterDefinition(character, { ...definition, initialValues: {} });
 assert.equal(Object.hasOwn(characterEdit.readCharacterDefinition(configured), 'initialValues'), true);
 assert.deepEqual(characterEdit.readCharacterDefinition(configured).initialValues, {});
 assert.equal(Object.hasOwn(characterEdit.readCharacterDefinition(character), 'initialValues'), false);
 const empty = characterEdit.editCharacterOpening(character, { type: 'overrides', id: b, values: {} });
 assert.deepEqual(characterEdit.readCharacterOpenings(empty)[1].initialOverrides, {});
 const inherited = characterEdit.editCharacterOpening(empty, { type: 'overrides', id: b });
 assert.equal(Object.hasOwn(characterEdit.readCharacterOpenings(inherited)[1], 'initialOverrides'), false);
});
test('ordinary cards establish IDs once but malformed supplied associations are not repaired', () => {
 const prepared = characterEdit.prepareCharacterDraft({ first_mes: '', alternate_greetings: ['B'] });
 assert.deepEqual(characterEdit.prepareCharacterDraft(prepared), prepared);
 assert.equal(characterEdit.readCharacterOpenings(prepared).length, 2);
 const malformed = { ...(character.data as JsonObject), extensions: { dsh_airp: { openings: [{ id: a }] } } };
 assert.throws(() => characterEdit.prepareCharacterDraft(malformed), /数量|count/);
});

test('opening text edits retain unrelated common definitions and nested override references', () => {
 const before = characterEdit.readCharacterDefinition(character), rows = characterEdit.readCharacterOpenings(character);
 const changed = characterEdit.editCharacterOpening(character, { type: 'text', id: a, text: 'changed' });
 const after = characterEdit.readCharacterDefinition(changed), openings = characterEdit.readCharacterOpenings(changed);
 assert.equal(after, before); assert.equal(after.schema, before.schema);
 assert.equal(openings[1].initialOverrides, rows[1].initialOverrides);
 assert.equal(openings[1].initialOverrides!.stats, rows[1].initialOverrides!.stats);
});

test('value-only common definition writes reuse authored schema and untouched value branches', () => {
 const schema: JsonObject = { type: 'object', properties: { hp: { type: 'number' }, bag: { type: 'array', items: { type: 'string' }, enum: [['key'], []] } }, additionalProperties: false }, bag = ['key'];
 const data = characterEdit.writeCharacterDefinition(character, { formatVersion: 1, schema, initialValues: { hp: 20, bag } });
 const first = characterEdit.readCharacterDefinition(data), changed = characterEdit.writeCharacterDefinition(data, { ...first, initialValues: { ...first.initialValues, hp: 30 } });
 const next = characterEdit.readCharacterDefinition(changed);
 assert.equal(next.schema, first.schema); assert.equal(next.initialValues!.bag, first.initialValues!.bag);
 assert.deepEqual(next.schema.properties, schema.properties); assert.equal(first.initialValues!.hp, 20);
});

test('changing original MVU source dependencies invalidates the cached definition but not native schema nodes', () => {
 const data = { ...character, data: { ...(character.data as JsonObject), extensions: { ...((character.data as JsonObject).extensions as JsonObject), tavern_helper: { scripts: [{ id: 'source', enabled: true, content: 'registerMvuSchema(z.object({hp:z.number()}));' }] } } } };
 const first = characterEdit.readCharacterDefinition(data), same = characterEdit.editCharacterOpening(data, { type: 'text', id: a, text: 'new text' });
 const unchanged = characterEdit.readCharacterDefinition(same);
 assert.equal(unchanged.schema, first.schema); assert.equal(unchanged.mvu, first.mvu);
 const body = same.data as JsonObject, extensions = body.extensions as JsonObject;
 const refreshed = { ...same, data: { ...body, extensions: { ...extensions, tavern_helper: { scripts: [{ id: 'source', enabled: true, content: 'registerMvuSchema(z.object({hp:z.number().max(10)}));' }] } } } };
 const next = characterEdit.readCharacterDefinition(refreshed);
 assert.notEqual(next.mvu, first.mvu); assert.equal(next.schema, first.schema);
 assert.equal(next.mvu!.schemaScripts[0].content, 'registerMvuSchema(z.object({hp:z.number().max(10)}));');
});

test('saved card normalization adopts bindings and reuses untouched editor branches', () => {
 const submitted: AssetData = { data: character, bindings: { primaryWorldbookId: null, auxiliaryWorldbookIds: [], personaWorldbookId: null, selectedOrder: null, unresolved: [] } };
 const saved = structuredClone(submitted), body = saved.data.data as JsonObject;
 body.name = 'Normalized Mira'; saved.bindings.primaryWorldbookId = c;
 const next = characterEdit.rebaseCharacterDraft(submitted, submitted, saved), nextBody = next.data.data as JsonObject, originalBody = character.data as JsonObject;
 assert.equal(next.bindings.primaryWorldbookId, c); assert.equal(nextBody.name, 'Normalized Mira');
 assert.equal(nextBody.extensions, originalBody.extensions); assert.equal(nextBody.alternate_greetings, originalBody.alternate_greetings);
 assert.equal(next.bindings.auxiliaryWorldbookIds, submitted.bindings.auxiliaryWorldbookIds);
 assert.equal((character.data as JsonObject).name, 'Mira'); assert.equal(submitted.bindings.primaryWorldbookId, null);
});

test('normalization rebasing preserves concurrent nested edits, removals and reordered arrays', () => {
 const submitted: AssetData = { data: character, bindings: { primaryWorldbookId: null, auxiliaryWorldbookIds: [], personaWorldbookId: null, selectedOrder: null, unresolved: [] } };
 const body = character.data as JsonObject, extensions = body.extensions as JsonObject;
 const current: AssetData = { ...submitted, data: { ...character, data: { ...body, description: 'Typed while saving', alternate_greetings: ['Later', 'Earlier'], extensions: { ...extensions, custom: { keep: false } } } }, bindings: { ...submitted.bindings, auxiliaryWorldbookIds: [b] } };
 delete ((current.data.data as JsonObject).extensions as JsonObject).dsh_airp;
 const saved = structuredClone(submitted); saved.bindings.primaryWorldbookId = c; (saved.data.data as JsonObject).name = 'Normalized Mira';
 const next = characterEdit.rebaseCharacterDraft(submitted, current, saved), nextBody = next.data.data as JsonObject;
 assert.equal(nextBody.description, 'Typed while saving'); assert.equal(nextBody.name, 'Normalized Mira');
 assert.equal(nextBody.alternate_greetings, (current.data.data as JsonObject).alternate_greetings);
 assert.equal((nextBody.extensions as JsonObject).custom, ((current.data.data as JsonObject).extensions as JsonObject).custom);
 assert.equal(Object.hasOwn(nextBody.extensions as JsonObject, 'dsh_airp'), false);
 assert.equal(next.bindings.primaryWorldbookId, c); assert.equal(next.bindings.auxiliaryWorldbookIds, current.bindings.auxiliaryWorldbookIds);
});

test('bare imported drafts retain concurrent body edits when saved as a canonical card envelope', () => {
 const bare: JsonObject = { name: 'Bare', first_mes: 'Hello', extensions: { custom: { keep: true } } };
 const submitted: AssetData = { data: bare, bindings: { primaryWorldbookId: null, auxiliaryWorldbookIds: [], personaWorldbookId: null, selectedOrder: null, unresolved: [] } };
 const current: AssetData = { ...submitted, data: { ...bare, description: 'Still editing' } };
 const saved: AssetData = { data: { spec: 'chara_card_v2', spec_version: '2.0', data: { ...structuredClone(bare), description: '', alternate_greetings: [] } }, bindings: { ...submitted.bindings, primaryWorldbookId: c } };
 const next = characterEdit.rebaseCharacterDraft(submitted, current, saved);
 assert.equal(next.data.spec, 'chara_card_v2'); assert.equal((next.data.data as JsonObject).description, 'Still editing');
 assert.equal((next.data.data as JsonObject).extensions, bare.extensions); assert.equal(next.bindings.primaryWorldbookId, c);
 assert.equal(Object.hasOwn(next.data, 'description'), false);
});

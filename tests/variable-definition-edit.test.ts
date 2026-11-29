import test from 'node:test';
import assert from 'node:assert/strict';
import type { JsonObject } from '../src/shared/core/model.js';
import * as edit from '../src/client/variables/variable-definition-edit.js';
const schema: JsonObject = { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', properties: { stats: { type: 'object', properties: { hp: { type: ['number', 'null'], enum: [1, 2, null], minimum: 0, maximum: 100, exclusiveMinimum: -1, exclusiveMaximum: 101, title: 'Health', description: 'Current hp', readOnly: true } }, required: ['hp'], additionalProperties: false, minProperties: 1, maxProperties: 3 }, bag: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 20 }, minItems: 0, maxItems: 5 } }, required: ['stats'], additionalProperties: false };
test('schema property edits preserve every supported constraint and nullable/model-only readOnly fields', () => {
 const original = structuredClone(schema);
 const changed = edit.patchVariableSchema(schema, ['properties', 'stats', 'properties', 'hp'], { title: '生命' });
 assert.deepEqual(changed, { ...schema, properties: { ...(schema.properties as JsonObject), stats: { ...((schema.properties as JsonObject).stats as JsonObject), properties: { hp: { ...(((schema.properties as JsonObject).stats as JsonObject).properties as JsonObject).hp as JsonObject, title: '生命' } } } } });
 assert.deepEqual(schema, original);
});
test('unsupported schemas are reported before form transformations rather than silently dropped', () => {
 for (const key of ['$ref', 'allOf', 'if', 'default', 'pattern']) assert.throws(() => edit.patchVariableSchema({ ...schema, [key]: {} }, [], { title: 'changed' }), new RegExp(key.replace('$', '\\$')));
 assert.throws(() => edit.assertEditableSchema({ ...schema, properties: { hp: { type: 'number', anyOf: [] } } }), /anyOf/);
 assert.throws(() => edit.assertEditableSchema({ ...schema, additionalProperties: true }), /closed|封闭/);
});
test('definition field add rename remove keep required membership and nested constraints', () => {
 const added = edit.editDefinitionField(schema, [], { type: 'add', name: 'extra' });
 assert.deepEqual((added.properties as JsonObject).extra, { type: 'string' });
 const renamed = edit.editDefinitionField(schema, ['properties', 'stats'], { type: 'rename', name: 'hp', nextName: '生命值' });
 const stats = (renamed.properties as JsonObject).stats as JsonObject;
 assert.deepEqual(stats.required, ['生命值']); assert.deepEqual((stats.properties as JsonObject)['生命值'], (((schema.properties as JsonObject).stats as JsonObject).properties as JsonObject).hp);
 const removed = edit.editDefinitionField(renamed, ['properties', 'stats'], { type: 'remove', name: '生命值' });
 assert.deepEqual(((removed.properties as JsonObject).stats as JsonObject).required, []);
 assert.throws(() => edit.editDefinitionField(schema, [], { type: 'rename', name: 'stats', nextName: 'bag' }), /存在|exists/);
});
test('resource dictionary operations return canonical local receipts and accept author readOnly edits', () => {
 const result = edit.applyVariableDraft({ hp: 20, bag: ['a'] }, [{ op: 'replace', path: 'hp', value: 30 }, { op: 'remove', path: 'missing' }, { op: 'insert', path: 'bag', value: 'b' }], 2);
 assert.deepEqual(result.values, { hp: 30, bag: ['a', 'b'] }); assert.deepEqual(result.revision, { type: 'global', revision: 3 });
 assert.deepEqual(result.succeeded.map(r => r.index), [0, 2]); assert.equal(result.failed[0].index, 1);
});

import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Storage } from '../src/host/storage/storage.js';
import { AssetService, emptyBindings } from '../src/host/assets/assets.js';
import { Routes } from '../src/host/bridge/routes.js';
import { Sessions } from '../src/host/runtime/sessions.js';
import { CompatRunner } from '../src/host/runtime/compat-runner.js';
import { validateRpcRequest } from '../src/shared/core/protocol.js';
import { readCharacterDefinition, rebaseCharacterDraft } from '../src/client/resources/resource-edit.js';
const hp = { formatVersion: 1 as const, schema: { type: 'object', properties: { hp: { type: 'number', maximum: 100, readOnly: true } }, required: ['hp'], additionalProperties: false }, initialValues: { hp: 20 } };
async function fixture() {
 const root = await mkdtemp(join(tmpdir(), 'airp-character-config-')), storage = await Storage.open(root), assets = new AssetService(storage), runner = new CompatRunner();
 const defaults = await assets.ensureDefaults();
 const sessions = new Sessions(storage, assets, runner, { defaultSelection: () => ({ provider: 'test', model: 'test' }), validate: async () => ({}) });
 const character = await assets.saveAsset({ kind: 'character', name: 'Mira', data: { data: { name: 'Mira', first_mes: 'Hello', extensions: { custom: 'keep', dsh_airp: { state: hp as unknown as JsonObject, statusBar: { html: '<p>keep</p>' } } } }, bindings: emptyBindings() } });
 return { root, storage, assets, runner, sessions, defaults, character, close: async () => { await runner.close(); storage.close(); await rm(root, { force: true, recursive: true }); } };
}
test('removed rule-test RPC rejects execution without changing an adopted session', async () => {
 const f = await fixture();
 try {
  const view = await f.sessions.createSession({ characterId: f.character.id }), before = structuredClone(f.storage.getSession(view.session.id)), messages = f.storage.getMessagesForPrompt(view.session.id), globals = f.storage.getGlobals();
  const handlers = new Map<string, (request: Request) => Promise<Response>>();
  const ctx = { connection: { fetch: { register: (entry: { path: string; fetch: (request: Request) => Promise<Response> }) => { handlers.set(entry.path, entry.fetch); return async () => {}; } } } };
  const routes = new Routes(ctx as never, f.storage, f.assets, f.sessions, null as never, { sync: async () => {}, syncCharacterWorkspaces: async () => {}, close: async () => {} } as never); routes.register();
  try {
   const input = { op: 'variables.testRules', definition: hp, values: { hp: 20 } };
   const response = await handlers.get('/api/airp/rpc')!(new Request('http://test/api/airp/rpc', { method: 'POST', body: JSON.stringify(input) }));
   assert.equal(response.status, 400);
   assert.equal((await response.json() as { ok: boolean }).ok, false);
   assert.throws(() => validateRpcRequest(input));
   assert.deepEqual(f.storage.getSession(view.session.id), before); assert.deepEqual(f.storage.getMessagesForPrompt(view.session.id), messages); assert.deepEqual(f.storage.getGlobals(), globals);
  } finally { await routes.close(); }
 } finally { await f.close(); }
});
test('character save rejects invalid configuration and any merged opening before changing resource revision', async () => {
 const f = await fixture();
 try {
  const saved = f.character;
  for (const state of [ { ...hp, initialValues: { hp: 'bad' } }, { ...hp, schema: { ...hp.schema, allOf: [] } }, { ...hp, rulesSource: 'registerVariableRules(z.object({hp:z.number().max(10)}));' } ]) {
   const data = editCharacterState(saved.data, state as unknown as JsonObject);
   await assert.rejects(f.assets.saveAsset({ kind: 'character', id: saved.id, expectedRevision: saved.revision, expectedContentHash: saved.contentHash, name: 'Mira', data: { data, bindings: saved.bindings } }));
   assert.deepEqual(f.assets.getAsset('character', saved.id), saved);
  }
  const data = editCharacterState(saved.data, hp as unknown as JsonObject), body = data.data as JsonObject, ext = body.extensions as JsonObject, airp = ext.dsh_airp as JsonObject;
  body.alternate_greetings = ['']; airp.openings = [...airp.openings as JsonObject[], { id: randomUUID(), initialOverrides: { hp: 101 } }];
  await assert.rejects(f.assets.saveAsset({ kind: 'character', id: saved.id, expectedRevision: saved.revision, expectedContentHash: saved.contentHash, name: 'Mira', data: { data, bindings: saved.bindings } }), /开场|initial|初始/);
  assert.deepEqual(f.assets.getAsset('character', saved.id), saved);
 } finally { await f.close(); }
});
function editCharacterState(data: JsonObject, state: JsonObject): JsonObject { const next = structuredClone(data); (((next.data as JsonObject).extensions as JsonObject).dsh_airp as JsonObject).state = state; return next; }
test('saving explicit empty common initial excludes sources and missing common initial uses worker-resolved sources', async () => {
 const f = await fixture();
 try {
  const book = (await f.assets.importAsset('worldbook', new TextEncoder().encode(JSON.stringify({ name: 'Initial', entries: { 0: { comment: '[InitialVariables]', content: '{"hp":<%=10+10%>}' } } })), 'json')).assets[0];
  const settings = f.storage.getSettings(); await f.storage.saveSettings(settings.revision, settings.contentHash, { ...settings.data, globalWorldbookIds: [book.id] });
  const { initialValues: _initial, ...missing } = hp;
  const first = await f.assets.saveAsset({ kind: 'character', id: f.character.id, expectedRevision: f.character.revision, expectedContentHash: f.character.contentHash, name: 'Mira', data: { data: editCharacterState(f.character.data, missing as unknown as JsonObject), bindings: f.character.bindings } });
  assert.equal(Object.hasOwn(readCharacterDefinition(first.data), 'initialValues'), false);
  const empty = { formatVersion: 1, schema: { type: 'object', properties: {}, required: [], additionalProperties: false }, initialValues: {} };
  const second = await f.assets.saveAsset({ kind: 'character', id: first.id, expectedRevision: first.revision, expectedContentHash: first.contentHash, name: 'Mira', data: { data: editCharacterState(first.data, empty), bindings: first.bindings } });
  assert.deepEqual(readCharacterDefinition(second.data).initialValues, {});
  assert.deepEqual(f.storage.getGlobals().values, {});
 } finally { await f.close(); }
});
test('draft validation respects explicit worldbook unbinding instead of re-resolving an external world name', async () => {
 const f = await fixture();
 try {
  const book = (await f.assets.importAsset('worldbook', new TextEncoder().encode(JSON.stringify({ name: 'Initial', entries: { 0: { comment: '[InitialVariables]', content: '{"hp":20}' } } })), 'json')).assets[0];
  const { initialValues: _initial, ...definition } = hp;
  const data = editCharacterState(f.character.data, definition as unknown as JsonObject); ((data.data as JsonObject).extensions as JsonObject).world = 'Initial';
  const bound = await f.assets.saveAsset({ kind: 'character', id: f.character.id, expectedRevision: f.character.revision, expectedContentHash: f.character.contentHash, name: 'Mira', data: { data, bindings: { ...f.character.bindings, primaryWorldbookId: book.id } } });
  await assert.rejects(f.assets.saveAsset({ kind: 'character', id: bound.id, expectedRevision: bound.revision, expectedContentHash: bound.contentHash, name: 'Mira', data: { data: bound.data, bindings: { ...bound.bindings, primaryWorldbookId: null } } }));
  assert.deepEqual(f.assets.getAsset('character', bound.id), bound);
 } finally { await f.close(); }
});
test('non-array enum drafts are reported before schema form application', () => {
 assert.throws(() => edit.patchVariableSchema(schema, ['properties', 'stats', 'properties', 'hp'], { enum: 20 }), /enum|枚举/);
});


test('MVU native editing allows its existing open boundary while ordinary native definitions remain closed', () => {
 const packet: JsonObject = { type: 'object', properties: { stat_data: { type: 'object', properties: {} } }, required: ['stat_data'], additionalProperties: true };
 assert.throws(() => edit.assertEditableSchema(packet), /closed|封闭/);
 const added = edit.editDefinitionField(packet, [], { type: 'add', name: 'native_note' }, true);
 assert.deepEqual((added.properties as JsonObject).native_note, { type: 'string' });
 assert.equal(added.additionalProperties, true);
 assert.deepEqual(added.required, ['stat_data']);
 assert.throws(() => edit.patchVariableSchema(added, [], { title: 'ordinary native' }), /closed|封闭/);
});

test('unified initial editing changes only card-owned fields and never copies worldbook data', () => {
 const values: JsonObject = { hp: 20, stat_data: { hp: 40 } }, owned: JsonObject = { hp: 20 };
 assert.equal(edit.isInitialPathReadOnly(values, owned, ['hp'], true), false);
 assert.equal(edit.isInitialPathReadOnly(values, owned, ['stat_data', 'hp'], true), true);
 assert.equal(edit.isInitialPathReadOnly({ ...values, schema: 'business' }, { ...owned, schema: 'business' }, ['schema'], true), false);
 const result = edit.applyCardInitialDraft(values, owned, [{ op: 'add', path: 'hp', value: 5 }, { op: 'add', path: 'stat_data.hp', value: 1 }, { op: 'insert', path: '', key: 'native_note', value: 'own' }], 0, true);
 assert.deepEqual(result.values, { hp: 25, native_note: 'own' });
 assert.deepEqual(result.succeeded.map(item => item.index), [0, 2]);
 assert.equal(result.failed[0].index, 1); assert.equal(result.failed[0].code, 'permission');
 assert.deepEqual(values, { hp: 20, stat_data: { hp: 40 } }); assert.deepEqual(owned, { hp: 20 });
 const mixed: JsonObject = { stat_data: { own: 1, book: 2 } }, partial: JsonObject = { stat_data: { own: 1 } };
 assert.equal(edit.isInitialPathReadOnly(mixed, partial, ['stat_data'], true), true);
 assert.equal(edit.isInitialPathReadOnly(mixed, partial, ['stat_data', 'own'], true), true);
 const changed = edit.applyCardInitialDraft(mixed, partial, [{ op: 'replace', path: 'stat_data.own', value: 3 }], 0, true);
 assert.deepEqual(changed.values, partial); assert.equal(changed.failed[0].code, 'permission');
 const renamed = edit.applyCardInitialDraft(mixed, partial, [{ op: 'move', from: 'stat_data.own', path: 'stat_data', key: 'renamed' }], 0, true);
 assert.deepEqual(renamed.values, partial); assert.equal(renamed.failed[0].code, 'permission');
 const inserted = edit.applyCardInitialDraft(mixed, partial, [{ op: 'insert', path: 'stat_data', key: 'another', value: 3 }], 0, true);
 assert.deepEqual(inserted.values, partial); assert.equal(inserted.failed[0].code, 'permission');
});

test('native field rename and delete atomically update required schema, card initial and complete cache', () => {
 const authored: JsonObject = { type: 'object', properties: { stats: { type: 'object', properties: { 'odd.key': { type: 'number' } }, required: ['odd.key'], additionalProperties: true } }, additionalProperties: false };
 const initial: JsonObject = { stats: { 'odd.key': 20 } }, values: JsonObject = { stats: { 'odd.key': 20, inherited: 70 } };
 const renamed = edit.applyNativeFieldEdit(authored, values, initial, ['properties', 'stats'], ['stats'], { type: 'rename', name: 'odd.key', nextName: 'hp' }, false);
 assert.deepEqual(renamed.initialValues, { stats: { hp: 20 } });
 assert.deepEqual(renamed.completeValues, { stats: { hp: 20, inherited: 70 } });
 assert.deepEqual((renamed.schema.properties as JsonObject).stats, { type: 'object', properties: { hp: { type: 'number' } }, required: ['hp'], additionalProperties: true });
 assert.deepEqual(renamed.selectionPath, ['stats', 'hp']);
 const removed = edit.applyNativeFieldEdit(renamed.schema, renamed.completeValues, renamed.initialValues, ['properties', 'stats'], ['stats'], { type: 'remove', name: 'hp' }, false);
 assert.deepEqual(removed.initialValues, { stats: {} }); assert.deepEqual(removed.completeValues, { stats: { inherited: 70 } });
 assert.deepEqual((removed.schema.properties as JsonObject).stats, { type: 'object', properties: {}, required: [], additionalProperties: true });
 assert.deepEqual(removed.selectionPath, ['stats']);
 assert.deepEqual(initial, { stats: { 'odd.key': 20 } }); assert.deepEqual(values, { stats: { 'odd.key': 20, inherited: 70 } });
});

test('nested native addition stays unset and refuses source collisions, mixed subtree deletion and MVU paths', () => {
 const authored: JsonObject = { type: 'object', properties: { stats: { type: 'object', properties: { hp: { type: 'number' } }, additionalProperties: true }, stat_data: { type: 'object', properties: {} } }, additionalProperties: false };
 const initial: JsonObject = { stats: { hp: 20 } }, values: JsonObject = { stats: { hp: 20, inherited: 70 }, stat_data: { hp: 40 } };
 const added = edit.applyNativeFieldEdit(authored, values, initial, ['properties', 'stats'], ['stats'], { type: 'add', name: 'note' }, true);
 assert.deepEqual((added.schema.properties as JsonObject).stats, { type: 'object', properties: { hp: { type: 'number' }, note: { type: 'string' } }, additionalProperties: true, required: [] });
 assert.deepEqual(added.initialValues, initial); assert.deepEqual(added.completeValues, values); assert.deepEqual(added.selectionPath, ['stats', 'note']);
 const set = edit.applyCardInitialDraft(added.completeValues, added.initialValues, [{ op: 'insert', path: 'stats', key: 'note', value: 'own' }], 0, true, added.schema);
 assert.deepEqual(set.values, { stats: { hp: 20, note: 'own' } }); assert.deepEqual(set.completeValues, { stats: { hp: 20, inherited: 70, note: 'own' }, stat_data: { hp: 40 } });
 assert.throws(() => edit.applyNativeFieldEdit(authored, values, initial, ['properties', 'stats'], ['stats'], { type: 'add', name: 'inherited' }, true), /来源|只读/);
 assert.throws(() => edit.applyNativeFieldEdit(authored, values, initial, [], [], { type: 'remove', name: 'stats' }, true), /来源|只读/);
 assert.throws(() => edit.applyNativeFieldEdit(authored, values, initial, ['properties', 'stat_data'], ['stat_data'], { type: 'add', name: 'note' }, true), /来源|只读/);
 assert.throws(() => edit.applyNativeFieldEdit(authored, values, initial, ['properties', 'stats'], ['stats'], { type: 'rename', name: 'hp', nextName: 'inherited' }, true), /来源|只读/);
});

test('inherited schema declarations cannot rename or delete source values or take over source-only objects', () => {
 const authored: JsonObject = { type: 'object', properties: { hp: { type: 'number' }, stats: { type: 'object', properties: {}, additionalProperties: true } }, additionalProperties: false };
 const values: JsonObject = { hp: 70, stats: { inherited: 20 } };
 for (const action of [{ type: 'remove', name: 'hp' }, { type: 'rename', name: 'hp', nextName: 'health' }] as const) assert.throws(() => edit.applyNativeFieldEdit(authored, values, {}, [], [], action, false), /来源|只读/);
 assert.throws(() => edit.applyNativeFieldEdit(authored, values, {}, ['properties', 'stats'], ['stats'], { type: 'add', name: 'note' }, false), /来源|只读/);
});

test('mixed owned objects allow a new native sibling without copying inherited parents', () => {
 const authored: JsonObject = { type: 'object', properties: { stats: { type: 'object', properties: { hp: { type: 'number' } }, additionalProperties: true } }, additionalProperties: false };
 const result = edit.applyCardInitialDraft({ stats: { inherited: 70 } }, { stats: {} }, [{ op: 'insert', path: 'stats', key: 'hp', value: 20 }], 0, false, authored);
 assert.deepEqual(result.values, { stats: { hp: 20 } }); assert.deepEqual(result.completeValues, { stats: { inherited: 70, hp: 20 } });
});

test('native array object field operations update the shared definition and every owned concrete value', () => {
 const authored: JsonObject = { type: 'object', properties: { list: { type: 'array', items: { type: 'object', properties: { hp: { type: 'number' } }, required: ['hp'], additionalProperties: false } } }, additionalProperties: false };
 const initial: JsonObject = { list: [{ hp: 10 }, { hp: 20 }] };
 const renamed = edit.applyNativeFieldEdit(authored, initial, initial, ['properties', 'list', 'items'], ['list', 0], { type: 'rename', name: 'hp', nextName: 'health' }, false);
 assert.deepEqual(renamed.initialValues, { list: [{ health: 10 }, { health: 20 }] }); assert.deepEqual(renamed.completeValues, { list: [{ health: 10 }, { health: 20 }] });
 assert.deepEqual(((renamed.schema.properties as JsonObject).list as JsonObject).items, { type: 'object', properties: { health: { type: 'number' } }, required: ['health'], additionalProperties: false });
 const removed = edit.applyNativeFieldEdit(renamed.schema, renamed.completeValues, renamed.initialValues, ['properties', 'list', 'items'], ['list', 1], { type: 'remove', name: 'health' }, false);
 assert.deepEqual(removed.initialValues, { list: [{}, {}] }); assert.deepEqual(removed.completeValues, { list: [{}, {}] });
 assert.throws(() => edit.applyNativeFieldEdit(authored, initial, { list: [{ hp: 10 }] }, ['properties', 'list', 'items'], ['list', 0], { type: 'remove', name: 'hp' }, false), /来源|只读/);
});

test('native declaration operations treat prototype-shaped and escaped names as literal own keys', () => {
 const authored: JsonObject = { type: 'object', properties: {}, additionalProperties: false };
 const added = edit.applyNativeFieldEdit(authored, {}, {}, [], [], { type: 'add', name: 'constructor' }, false);
 const set = edit.applyCardInitialDraft({}, {}, [{ op: 'insert', path: '', key: 'constructor', value: 'own' }], 0, false, added.schema);
 const renamed = edit.applyNativeFieldEdit(added.schema, set.completeValues, set.values, [], [], { type: 'rename', name: 'constructor', nextName: '__proto__' }, false);
 assert.equal(Object.hasOwn(renamed.initialValues, '__proto__'), true); assert.equal(renamed.initialValues.__proto__, 'own'); assert.equal(Object.hasOwn(renamed.completeValues, 'constructor'), false);
 const removed = edit.applyNativeFieldEdit(renamed.schema, renamed.completeValues, renamed.initialValues, [], [], { type: 'remove', name: '__proto__' }, false);
 assert.deepEqual(removed.completeValues, {}); assert.deepEqual(removed.initialValues, {}); assert.deepEqual(removed.schema.properties, {});
});

function embeddedCharacter(name: string): JsonObject {
 const { initialValues: _initial, ...definition } = hp;
 return { name, first_mes: 'Embedded opening', character_book: { name: 'Embedded Initial', entries: [{ uid: 0, comment: '[InitialVariables]', content: '{"hp":20}' }] }, extensions: { dsh_airp: { state: definition as unknown as JsonObject } } };
}
test('existing embedded worldbook cannot bypass explicit unbinding during character Save', async () => {
 const f = await fixture();
 try {
  const imported = await f.assets.importAsset('character', new TextEncoder().encode(JSON.stringify(embeddedCharacter('Embedded Mira'))), 'json');
  const character = imported.assets.find(asset => asset.kind === 'character')!;
  assert.ok(character.bindings.primaryWorldbookId);
  assert.ok((character.data.data as JsonObject).character_book, 'the external embedded book remains on the imported card');
  const view = await f.sessions.createSession({ characterId: character.id }); assert.deepEqual(view.variables, { hp: 20 });
  const session = f.storage.getSession(view.session.id), messages = f.storage.getMessagesForPrompt(view.session.id), globals = f.storage.getGlobals(), resources = f.storage.listAssets();
  const file = join(f.root, 'resources', 'characters', character.id, 'resource.json'), before = await readFile(file);
  await assert.rejects(f.assets.saveAsset({ kind: 'character', id: character.id, expectedRevision: character.revision, expectedContentHash: character.contentHash, name: character.name, data: { data: character.data, bindings: { ...character.bindings, primaryWorldbookId: null } } }), /required property 'hp'/);
  assert.deepEqual(await readFile(file), before, 'failed validation does not persist any resource bytes');
  assert.deepEqual(f.assets.getAsset('character', character.id), character, 'resource revision, hash and binding stay unchanged');
  assert.deepEqual(f.storage.listAssets(), resources, 'validation does not import a replacement embedded resource');
  assert.deepEqual(f.storage.getSession(view.session.id), session); assert.deepEqual(f.storage.getMessagesForPrompt(view.session.id), messages); assert.deepEqual(f.storage.getGlobals(), globals);
  const saved = await f.assets.saveAsset({ kind: 'character', id: character.id, expectedRevision: character.revision, expectedContentHash: character.contentHash, name: character.name, data: { data: character.data, bindings: character.bindings } });
  assert.equal(saved.revision, character.revision + 1, 'the original CAS token remains usable after rejected validation');
  assert.deepEqual(f.storage.getSession(view.session.id), session); assert.deepEqual(f.storage.getMessagesForPrompt(view.session.id), messages);
 } finally { await f.close(); }
});
test('new embedded character Save and import bind their actual initial source for session creation', async () => {
 const f = await fixture();
 try {
  for (const route of ['save', 'import'] as const) {
   const data = embeddedCharacter(`Embedded ${route}`), submitted = { data, bindings: emptyBindings() };
   const character = route === 'save' ? await f.assets.saveAsset({ kind: 'character', name: `Embedded ${route}`, data: submitted }) : (await f.assets.importAsset('character', new TextEncoder().encode(JSON.stringify(data)), 'json')).assets.find(asset => asset.kind === 'character')!;
   assert.ok(character.bindings.primaryWorldbookId);
   assert.equal(Object.hasOwn(readCharacterDefinition(character.data), 'initialValues'), false);
   const count = f.assets.listAssets('worldbook').length;
   const continued = rebaseCharacterDraft(submitted, { ...submitted, data: { ...data, description: `Concurrent ${route}` } }, { data: character.data, bindings: character.bindings });
   const again = await f.assets.saveAsset({ kind: 'character', id: character.id, name: character.name, expectedRevision: character.revision, expectedContentHash: character.contentHash, data: continued });
   assert.equal(again.bindings.primaryWorldbookId, character.bindings.primaryWorldbookId); assert.equal(f.assets.listAssets('worldbook').length, count);
   assert.equal((again.data.data as JsonObject).description, `Concurrent ${route}`);
   const created = await f.sessions.createSession({ characterId: again.id });
   assert.deepEqual(created.variables, { hp: 20 }); assert.equal(created.session.initialization.sharedSource, 'worldbook'); assert.deepEqual(created.session.initialization.sharedState, { values: { hp: 20 } });
  }
 } finally { await f.close(); }
});

test('character Save accepts partial common values completed by every opening and freezes both starts', async () => {
 const f = await fixture();
 try {
  const a = randomUUID(), b = randomUUID(), data = editCharacterState(f.character.data, { ...hp, initialValues: {} });
  const body = data.data as JsonObject, airp = (body.extensions as JsonObject).dsh_airp as JsonObject;
  body.first_mes = 'A'; body.alternate_greetings = ['B']; airp.openings = [{ id: a, initialOverrides: { hp: 20 } }, { id: b, initialOverrides: { hp: 80 } }];
  const saved = await f.assets.saveAsset({ kind: 'character', id: f.character.id, expectedRevision: f.character.revision, expectedContentHash: f.character.contentHash, name: 'Mira', data: { data, bindings: f.character.bindings } });
  const created = await f.sessions.createSession({ characterId: saved.id }), message = created.messages[0];
  assert.equal(message.role, 'assistant'); if (message.role !== 'assistant') return;
  assert.deepEqual(message.candidates.map(candidate => candidate.stateAfter), [{ values: { hp: 20 } }, { values: { hp: 80 } }]);
  assert.deepEqual(created.variables, { hp: 20 });
  const selected = await f.sessions.selectVariant({ sessionId: created.session.id, expectedRevision: created.session.revision, messageId: message.id, variantId: message.candidates[1].id });
  assert.deepEqual(selected.variables, { hp: 80 });
  const changed = structuredClone(saved.data); (((changed.data as JsonObject).extensions as JsonObject).dsh_airp as JsonObject).openings = [{ id: a, initialOverrides: { hp: 30 } }, { id: b, initialOverrides: { hp: 90 } }];
  await f.assets.saveAsset({ kind: 'character', id: saved.id, expectedRevision: saved.revision, expectedContentHash: saved.contentHash, name: 'Mira', data: { data: changed, bindings: saved.bindings } });
  const fallback = await f.sessions.rollbackTo(created.session.id, selected.session.revision, message.id);
  assert.deepEqual(fallback.messages, []); assert.deepEqual(fallback.variables, { hp: 80 });
  assert.equal(fallback.session.initialization.openingId, b); assert.deepEqual(fallback.session.initialization.sharedState, { values: {} });
 } finally { await f.close(); }
});
test('character Save validates common-only fallback when no opening has usable text', async () => {
 const f = await fixture();
 try {
  const data = editCharacterState(f.character.data, { ...hp, initialValues: {} }), body = data.data as JsonObject;
  body.first_mes = '  '; body.alternate_greetings = [''];
  ((body.extensions as JsonObject).dsh_airp as JsonObject).openings = [{ id: randomUUID(), initialOverrides: { hp: 20 } }, { id: randomUUID(), initialOverrides: { hp: 80 } }];
  await assert.rejects(f.assets.saveAsset({ kind: 'character', id: f.character.id, expectedRevision: f.character.revision, expectedContentHash: f.character.contentHash, name: 'Mira', data: { data, bindings: f.character.bindings } }), /required property 'hp'/);
  assert.deepEqual(f.assets.getAsset('character', f.character.id), f.character);
 } finally { await f.close(); }
});
test('opening preview RPC accepts only a character draft and an opening identity', () => {
 const input = { op: 'variables.previewOpening', id: randomUUID(), name: 'Mira', data: { data: { name: 'Mira' }, bindings: emptyBindings() }, openingId: randomUUID() };
 assert.deepEqual(validateRpcRequest(input), input);
 for (const field of ['sessionId', 'actor', 'target', 'expectedRevision', 'operations', 'values']) assert.throws(() => validateRpcRequest({ ...input, [field]: randomUUID() }), new RegExp(field));
 assert.throws(() => validateRpcRequest({ ...input, openingId: 'bad' }), /openingId/);
});
async function persistentBytes(root: string): Promise<Record<string, string>> {
 const entries = await readdir(root, { recursive: true, withFileTypes: true });
 return Object.fromEntries(await Promise.all(entries.filter(entry => entry.isFile()).map(async entry => { const path = join(entry.parentPath, entry.name); return [path, (await readFile(path)).toString('base64')]; })));
}
test('opening preview resolves actual draft sources and Zod without saving files or runtime records', async () => {
 const f = await fixture();
 try {
  const view = await f.sessions.createSession({ characterId: f.character.id });
  const book = (await f.assets.importAsset('worldbook', new TextEncoder().encode(JSON.stringify({ name: 'Preview Initial', entries: { 0: { comment: '[InitialVariables]', content: '{"hp":<%=10+10%>,"stats":{"a":1,"b":2},"bag":["key"],"place":"dock"}' } } })), 'json')).assets[0];
  const definition: JsonObject = { formatVersion: 1, schema: { type: 'object', properties: { hp: hp.schema.properties.hp, stats: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'], additionalProperties: false }, bag: { type: 'array', items: { type: 'string' } }, place: { type: ['string', 'null'] } }, required: ['hp', 'stats', 'bag', 'place'], additionalProperties: false }, rulesSource: 'registerVariableRules(z.object({hp:z.number(),stats:z.object({a:z.number(),b:z.number()}),bag:z.array(z.string()),place:z.string().nullable()}).transform(s=>({...s,hp:Math.min(s.hp,70)})));' };
  const data = editCharacterState(f.character.data, definition), body = data.data as JsonObject, airp = (body.extensions as JsonObject).dsh_airp as JsonObject, openingId = (airp.openings as JsonObject[])[0].id as string;
  (airp.openings as JsonObject[])[0].initialOverrides = { hp: 80, stats: { b: 8 }, bag: [], place: null };
  body.character_book = (embeddedCharacter('Unused Embedded').character_book)!; (body.extensions as JsonObject).world = book.name;
  const request = { op: 'variables.previewOpening', id: f.character.id, name: 'Draft Mira', data: { data, bindings: { ...f.character.bindings, primaryWorldbookId: book.id } }, openingId };
  const before = await persistentBytes(f.root), session = f.storage.getSession(view.session.id), messages = f.storage.getMessagesForPrompt(view.session.id), globals = f.storage.getGlobals(), resources = f.storage.listAssets();
  const handlers = new Map<string, (request: Request) => Promise<Response>>(); let nativeWrites = 0;
  const ctx = { connection: { fetch: { register: (entry: { path: string; fetch: (request: Request) => Promise<Response> }) => { handlers.set(entry.path, entry.fetch); return async () => {}; } } } };
  const routes = new Routes(ctx as never, f.storage, f.assets, f.sessions, null as never, { sync: async () => { nativeWrites++; }, syncCharacterWorkspaces: async () => { nativeWrites++; }, close: async () => {} } as never); routes.register();
  try {
   const call = async (input: unknown) => { const response = await handlers.get('/api/airp/rpc')!(new Request('http://test/api/airp/rpc', { method: 'POST', body: JSON.stringify(input) })); return { status: response.status, body: await response.json() as any }; };
   const composed = await call(request); assert.equal(composed.status, 200); assert.deepEqual(composed.body.value, { values: { hp: 70, stats: { a: 1, b: 8 }, bag: [], place: null } });
   const inherited = structuredClone(request); delete ((((inherited.data.data.data as JsonObject).extensions as JsonObject).dsh_airp as JsonObject).openings as JsonObject[])[0].initialOverrides;
   assert.deepEqual((await call(inherited)).body.value, { values: { hp: 20, stats: { a: 1, b: 2 }, bag: ['key'], place: 'dock' } });
   const native = structuredClone(request); (((native.data.data.data as JsonObject).extensions as JsonObject).dsh_airp as JsonObject).state = { ...hp, initialValues: {} }; (((native.data.data.data as JsonObject).extensions as JsonObject).dsh_airp as JsonObject).openings = [{ id: openingId, initialOverrides: { hp: 80 } }];
   assert.deepEqual((await call(native)).body.value, { values: { hp: 80 } }, 'explicit native source excludes all worldbook fields');
   const unbound = structuredClone(request); unbound.data.bindings.primaryWorldbookId = null;
   const failed = await call(unbound); assert.equal(failed.status, 400); assert.match(failed.body.error.message, /初始变量|初始/);
   const invalid = structuredClone(request); (((invalid.data.data.data as JsonObject).extensions as JsonObject).dsh_airp as JsonObject).openings = [{ id: openingId, initialOverrides: { hp: 'bad' } }];
   assert.match((await call(invalid)).body.error.message, /parse|hp/);
   const embedded = embeddedCharacter('New Preview'), newId = randomUUID(), { initialValues: _initial, ...missing } = hp; (embedded.extensions as JsonObject).dsh_airp = { state: missing as unknown as JsonObject, openings: [{ id: newId }] };
   assert.deepEqual((await call({ op: 'variables.previewOpening', name: 'New Preview', data: { data: embedded, bindings: emptyBindings() }, openingId: newId })).body.value, { values: { hp: 20 } });
   assert.equal(nativeWrites, 0); assert.deepEqual(f.storage.getSession(view.session.id), session); assert.deepEqual(f.storage.getMessagesForPrompt(view.session.id), messages); assert.deepEqual(f.storage.getGlobals(), globals); assert.deepEqual(f.storage.listAssets(), resources); assert.deepEqual(await persistentBytes(f.root), before);
  } finally { await routes.close(); }
 } finally { await f.close(); }
});

test('definition patches copy only the selected path and preserve structured enum and sibling nodes', () => {
 const objects = [{ hp: 10 }, { hp: 20 }], arrays = [['key'], []];
 const authored: JsonObject = { type: 'object', properties: { stats: { type: 'object', properties: { hp: { type: 'number' } }, enum: objects, required: ['hp'], additionalProperties: false }, bag: { type: 'array', items: { type: 'string' }, enum: arrays } }, required: ['stats'], additionalProperties: false };
 const changed = edit.patchVariableSchema(authored, ['properties', 'stats'], { title: 'Stats' });
 const properties = changed.properties as JsonObject, original = authored.properties as JsonObject;
 assert.notEqual(changed, authored); assert.notEqual(properties, original); assert.notEqual(properties.stats, original.stats);
 assert.equal(properties.bag, original.bag); assert.equal((properties.stats as JsonObject).properties, (original.stats as JsonObject).properties);
 assert.equal((properties.stats as JsonObject).enum, objects); assert.equal((properties.stats as JsonObject).required, (original.stats as JsonObject).required);
 assert.equal(changed.required, authored.required);
 const enumInput = [{ hp: 30 }], next = edit.patchVariableSchema(changed, ['properties', 'stats'], { enum: enumInput });
 assert.notEqual(((next.properties as JsonObject).stats as JsonObject).enum, enumInput);
 enumInput[0].hp = 99;
 assert.deepEqual(((next.properties as JsonObject).stats as JsonObject).enum, [{ hp: 30 }]);
 assert.deepEqual((properties.bag as JsonObject).enum, [['key'], []]);
});

test('field rename keeps the exact declaration object and unrelated required array', () => {
 const renamed = edit.editDefinitionField(schema, ['properties', 'stats'], { type: 'rename', name: 'hp', nextName: '__proto__' });
 const originalProperties = schema.properties as JsonObject, nextProperties = renamed.properties as JsonObject;
 assert.equal(nextProperties.bag, originalProperties.bag); assert.equal(renamed.required, schema.required);
 const stats = nextProperties.stats as JsonObject, previous = originalProperties.stats as JsonObject;
 assert.equal((stats.properties as JsonObject).__proto__, (previous.properties as JsonObject).hp);
 assert.deepEqual(stats.required, ['__proto__']); assert.deepEqual(previous.required, ['hp']);
});

test('common initial drafts preserve foreign and untouched branches and failed drafts keep original roots', () => {
 const source = { nested: { score: 4 } }, sibling = { note: 'keep' }, owned = { stats: { hp: 20 }, sibling }, values = { ...owned, stat_data: source };
 const result = edit.applyCardInitialDraft(values, owned, [{ op: 'replace', path: 'stats.hp', value: 30 }], 4, true);
 assert.equal(result.values.sibling, sibling); assert.equal(result.completeValues.sibling, sibling); assert.equal(result.completeValues.stat_data, source);
 assert.notEqual(result.values.stats, owned.stats); assert.notEqual(result.completeValues.stats, values.stats);
 assert.deepEqual(owned.stats, { hp: 20 }); assert.deepEqual(values.stats, { hp: 20 });
 const failed = edit.applyCardInitialDraft(values, owned, [{ op: 'replace', path: 'stat_data.nested.score', value: 5 }], 4, true);
 assert.equal(failed.values, owned); assert.equal(failed.completeValues, values); assert.deepEqual(failed.revision, { type: 'global', revision: 4 });
 assert.equal(edit.applyVariableDraft(values, [{ op: 'remove', path: 'missing' }], 4).values, values);
});

test('creating unset initial ancestors copies only their paths and never adopts inherited siblings', () => {
 const source = { keep: true }, owned = { sibling: { hp: 20 } }, values = { ...owned, inherited: source };
 const authored: JsonObject = { type: 'object', properties: { stats: { type: 'object', properties: { detail: { type: 'object', properties: { note: { type: 'string' } }, additionalProperties: false } }, additionalProperties: false }, sibling: { type: 'object', properties: { hp: { type: 'number' } }, additionalProperties: false } }, additionalProperties: false };
 const result = edit.applyCardInitialDraft(values, owned, [{ op: 'insert', path: 'stats.detail', key: 'note', value: 'new' }], 0, false, authored);
 assert.deepEqual(result.values, { sibling: { hp: 20 }, stats: { detail: { note: 'new' } } });
 assert.equal(result.values.sibling, owned.sibling); assert.equal(result.completeValues.sibling, owned.sibling); assert.equal(result.completeValues.inherited, source);
 assert.equal(Object.hasOwn(owned, 'stats'), false); assert.equal(Object.hasOwn(values, 'stats'), false);
});

test('MVU business fields named like bookkeeping remain editable while stat_data stays source-owned', () => {
 const authored: JsonObject = { type: 'object', properties: { schema: { type: 'string' }, display_data: { type: 'string' }, delta_data: { type: 'string' }, initialized_lorebooks: { type: 'array', items: { type: 'string' } } }, additionalProperties: false };
 const owned = { schema: 'native schema', display_data: 'native display', delta_data: 'native delta', initialized_lorebooks: ['native'] }, values = { ...owned, stat_data: { hp: 20 } };
 assert.equal(edit.isInitialPathReadOnly(values, owned, ['schema'], true, authored), false);
 const result = edit.applyCardInitialDraft(values, owned, [{ op: 'replace', path: 'schema', value: 'edited' }], 0, true, authored);
 assert.deepEqual(result.failed, []); assert.equal(result.values.schema, 'edited'); assert.equal(result.completeValues.stat_data, values.stat_data);
 const renamed = edit.applyNativeFieldEdit(authored, values, owned, [], [], { type: 'rename', name: 'display_data', nextName: 'display' }, true);
 assert.equal(renamed.initialValues.display, 'native display'); assert.equal(renamed.completeValues.stat_data, values.stat_data);
});

test('editing one structured enum choice reuses every unchanged choice and definition branch', () => {
 const first = { mode: 'one', settings: { keep: true } }, second = { mode: 'two' };
 const authored: JsonObject = { type: 'object', properties: { choice: { type: 'object', properties: { mode: { type: 'string' }, settings: { type: 'object', additionalProperties: true } }, enum: [first, second], additionalProperties: false }, note: { type: 'string' } }, additionalProperties: false };
 const node = (authored.properties as JsonObject).choice as JsonObject;
 const draft = edit.applyVariableDraft({ enum: node.enum }, [{ op: 'replace', path: 'enum[0].mode', value: 'edited' }], 0);
 const next = edit.patchVariableSchema(authored, ['properties', 'choice'], { enum: draft.values.enum }), choice = (next.properties as JsonObject).choice as JsonObject;
 assert.equal((next.properties as JsonObject).note, (authored.properties as JsonObject).note);
 assert.equal((choice.enum as JsonObject[])[1], second); assert.equal((choice.enum as JsonObject[])[0].settings, first.settings);
 assert.equal((choice.enum as JsonObject[])[0].mode, 'edited'); assert.equal(first.mode, 'one'); assert.equal(choice.properties, node.properties);
});

test('type changes clear incompatible owned initial values and enum entries while preserving compatible ones', () => {
 const sibling = { keep: true };
 const authored: JsonObject = {
  type: 'object',
  properties: {
   bag: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3 },
   stats: { type: 'object', properties: { hp: { type: 'number' } }, required: ['hp'], additionalProperties: false },
   count: { type: 'number', minimum: 0, maximum: 10, enum: [1, 2, 2.5] },
   sibling: { type: 'object', properties: { keep: { type: 'boolean' } }, additionalProperties: false },
  },
  additionalProperties: false,
 };
 const owned: JsonObject = { bag: ['sword', 'potion'], stats: { hp: 20 }, count: 2, sibling };
 const fromArray = edit.applyNativeTypeChange(authored, owned, owned, ['properties', 'bag'], 'string', false);
 assert.deepEqual((fromArray.schema.properties as JsonObject).bag, { type: 'string' });
 assert.equal(Object.hasOwn(fromArray.initialValues!, 'bag'), false);
 assert.equal(Object.hasOwn(fromArray.completeValues, 'bag'), false);
 assert.equal(fromArray.initialValues!.sibling, sibling);

 const fromObject = edit.applyNativeTypeChange(fromArray.schema, fromArray.completeValues, fromArray.initialValues, ['properties', 'stats'], 'boolean', false);
 assert.deepEqual((fromObject.schema.properties as JsonObject).stats, { type: 'boolean' });
 assert.equal(Object.hasOwn(fromObject.initialValues!, 'stats'), false);

 const toInteger = edit.applyNativeTypeChange(fromObject.schema, fromObject.completeValues, fromObject.initialValues, ['properties', 'count'], 'integer', false);
 assert.deepEqual((toInteger.schema.properties as JsonObject).count, { type: 'integer', minimum: 0, maximum: 10, enum: [1, 2] });
 assert.equal(toInteger.initialValues!.count, 2);

 const itemChange = edit.applyNativeTypeChange(authored, owned, owned, ['properties', 'bag', 'items'], 'number', false);
 assert.deepEqual(itemChange.initialValues!.bag, []);

 const inherited = edit.applyNativeTypeChange(authored, owned, undefined, ['properties', 'bag'], 'string', false);
 assert.equal(inherited.initialValues, undefined);
});

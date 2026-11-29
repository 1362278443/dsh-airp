import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Storage } from '../src/host/storage/storage.js';
import { AssetService } from '../src/host/assets/assets.js';
import type { AssetData, JsonObject, VariableRuntimeState } from '../src/shared/core/model.js';
import { createCharacterDefinitionProjector } from '../src/shared/variables/character-variable-definition.js';
import { applyCardInitialDraft } from '../src/client/variables/variable-definition-edit.js';
import { variableWorkspaceFields } from '../src/client/variables/variable-workspace.js';

test('editor source preview shows inherited input even when checked rules reject it and preserves the source', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-source-preview-'));
 const storage = await Storage.open(root), assets = new AssetService(storage);
 try {
  await assets.ensureDefaults();
  const book = (await assets.importAsset('worldbook', new TextEncoder().encode(JSON.stringify({ name: 'Input source', entries: { 0: { comment: '[InitialVariables]', content: '{"hp":70}' } } })), 'json')).assets[0];
  const before = structuredClone(book), globals = storage.getGlobals();
  const data: AssetData = { data: { name: 'Preview draft', first_mes: 'Hello', extensions: { dsh_airp: { state: { formatVersion: 1, schema: { type: 'object', properties: { hp: { type: 'number' } }, required: ['hp'], additionalProperties: false }, rulesSource: 'registerVariableRules(z.object({hp:z.number().max(10)}));' } } } }, bindings: { primaryWorldbookId: book.id, auxiliaryWorldbookIds: [], personaWorldbookId: null, selectedOrder: null, unresolved: [] } };
  const result = await assets.previewCharacter({ name: 'Preview draft', data });
  assert.deepEqual(result.state?.values, { hp: 70 });
  assert.equal(Object.hasOwn(result, 'values'), false);
  assert.deepEqual(result.definition.bindings.hp.nativeSchemaPath, ['properties', 'hp']);
  assert.deepEqual(result.sources, [{ id: book.id, name: 'Input source', entries: [{ key: '0', title: '[InitialVariables]' }] }]);
  await assert.rejects(assets.previewOpening({ name: 'Preview draft', data, openingId: null }), /hp|10/);
  assert.deepEqual(assets.getAsset('worldbook', book.id), before);
  assert.deepEqual(storage.getGlobals(), globals);
 } finally { storage.close(); await rm(root, { recursive: true, force: true }); }
});

test('MVU source preview separates bookkeeping and binds Core definitions without persisting inherited data', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-core-preview-'));
 const storage = await Storage.open(root), assets = new AssetService(storage);
 try {
  await assets.ensureDefaults();
  const book = (await assets.importAsset('worldbook', new TextEncoder().encode(JSON.stringify({ name: 'Core input', entries: { 0: { comment: '[InitVar]', content: '{"人物":{"$meta":{"extensible":true,"required":["好感度"]},"好感度":5}}' } } })), 'json')).assets[0];
  const data: AssetData = { data: { name: 'Mixed preview', first_mes: '<initvar>{}</initvar>', extensions: { dsh_airp: { state: { formatVersion: 1, schema: { type: 'object', properties: { counter: { type: 'number' } }, required: ['counter'], additionalProperties: false }, initialValues: { counter: 1 } } } } }, bindings: { primaryWorldbookId: book.id, auxiliaryWorldbookIds: [], personaWorldbookId: null, selectedOrder: null, unresolved: [] } };
  const before = structuredClone(data), result = await assets.previewCharacter({ name: 'Mixed preview', data });
  assert.deepEqual(result.state?.values, { counter: 1, stat_data: { 人物: { 好感度: 5 } } });
  assert.ok(result.state?.mvu?.schema);
  assert.deepEqual(result.definition?.schema.properties?.stat_data?.properties?.人物?.required, ['好感度']);
  assert.equal(result.definition?.schema.properties?.stat_data?.properties?.人物?.properties?.好感度?.type, 'number');
  assert.deepEqual(result.definition.bindings['stat_data.人物.好感度'].definitionPath, ['properties', 'stat_data', 'properties', '人物', 'properties', '好感度']);
  assert.equal(result.definition.bindings['stat_data.人物.好感度'].origin, 'mvu');
  assert.equal(result.definition.bindings['stat_data.人物.好感度'].nativeSchemaPath, undefined);
  assert.equal(Object.hasOwn(result.state.values, 'schema'), false);
  assert.equal(Object.hasOwn(result.state.values, 'display_data'), false);
  assert.deepEqual(data, before);
 } finally { storage.close(); await rm(root, { recursive: true, force: true }); }
});

test('Zod source browsing infers display without executing schema registration or transforms', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-zod-preview-'));
 const storage = await Storage.open(root), assets = new AssetService(storage);
 try {
  await assets.ensureDefaults();
  const book = (await assets.importAsset('worldbook', new TextEncoder().encode(JSON.stringify({ name: 'Zod input', entries: { 0: { comment: '[InitVar]', content: '{"hp":70}' } } })), 'json')).assets[0];
  const data: AssetData = { data: { name: 'Zod preview', first_mes: 'Hello', extensions: { tavern_helper: { scripts: [{ id: 'original-zod', enabled: true, content: 'registerMvuSchema(z.object({hp:z.number().max(10).transform(()=>0)})); throw new Error("registration must not execute during browsing");' }] } } }, bindings: { primaryWorldbookId: book.id, auxiliaryWorldbookIds: [], personaWorldbookId: null, selectedOrder: null, unresolved: [] } };
  const before = structuredClone({ data, book, globals: storage.getGlobals() });
  const result = await assets.previewCharacter({ name: 'Zod preview', data });
  assert.deepEqual(result.state.values, { stat_data: { hp: 70 } });
  assert.deepEqual(result.definition.schema.properties, { stat_data: { type: 'object', properties: { hp: { type: 'number' } } } });
  assert.equal(result.definition.bindings['stat_data.hp'].origin, 'mvu');
  assert.deepEqual(result.sources, [{ id: book.id, name: 'Zod input', entries: [{ key: '0', title: '[InitVar]' }] }]);
  assert.deepEqual({ data, book: assets.getAsset('worldbook', book.id), globals: storage.getGlobals() }, before);
 } finally { storage.close(); await rm(root, { recursive: true, force: true }); }
});

test('editor scalar drafts reuse the real definition projection and untouched source workspace branches', () => {
 const project = createCharacterDefinitionProjector(), schema: JsonObject = { type: 'object', properties: { counter: { type: 'number' }, note: { type: 'string' } }, additionalProperties: false };
 const owned = { counter: 1, note: 'keep' }, source = { hp: 40 };
 const state: VariableRuntimeState = { values: { ...owned, stat_data: source }, mvu: { schema: {}, display_data: { hp: 40 }, initialized_lorebooks: [] } };
 const compatibility = { schemaScripts: [{ id: 'original', name: 'Original Zod', content: 'registerMvuSchema(z.object({hp:z.number().max(10)}));' }] };
 const first = project(schema, state, compatibility), workspace = variableWorkspaceFields(schema, state.values, owned, true, first);
 const result = applyCardInitialDraft(state.values, owned, [{ op: 'replace', path: 'counter', value: 2 }], 0, true, schema), nextState = { ...state, values: result.completeValues };
 const second = project(schema, nextState, compatibility), next = variableWorkspaceFields(schema, nextState.values, result.values, true, second, workspace);
 assert.equal(second, first); assert.equal(nextState.mvu, state.mvu); assert.equal(nextState.values.stat_data, source);
 assert.equal(second.bindings['stat_data.hp'], first.bindings['stat_data.hp']); assert.equal(next.children[1], workspace.children[1]); assert.equal(next.children[2], workspace.children[2]);
 assert.notEqual(next.children[0], workspace.children[0]); assert.equal(next.children[0].schema, workspace.children[0].schema);
 const refreshed: VariableRuntimeState = { ...nextState, values: { ...nextState.values, stat_data: { hp: 'source text' } } };
 const third = project(schema, refreshed, compatibility), sourceRefresh = variableWorkspaceFields(schema, refreshed.values, result.values, true, third, next);
 assert.notEqual(third, second); assert.equal(sourceRefresh.children[0], next.children[0]); assert.equal(sourceRefresh.children[1], next.children[1]);
 assert.notEqual(sourceRefresh.children[2], next.children[2]); assert.equal(sourceRefresh.children[2].children[0].schema.type, 'string');
 assert.equal(sourceRefresh.children[2].children[0].native, false); assert.deepEqual(sourceRefresh.children[2].children[0].notes, ['类型按业务值推导，原卡 Zod 规则不在此展开。']);
 assert.deepEqual(source, { hp: 40 }); assert.equal(Object.hasOwn(nextState.values, 'display_data'), false);
});

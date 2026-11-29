import test from 'node:test';
import assert from 'node:assert/strict';
import { combineDefinitionViews, inferDefinitionView } from '../src/shared/variables/variable-definition-view.js';
import { characterDefinitionView } from '../src/shared/variables/character-variable-definition.js';
import { coreDefinitionView } from '../src/shared/mvu/mvu-definition-view.js';
import type { JsonObject } from '../src/shared/core/model.js';

test('Core required keys, array items and escaped paths bind to native display nodes without changing the packet', () => {
 const schema: JsonObject = { type: 'object', extensible: true, recursiveExtensible: false, strictSet: true, properties: {
  'person.name': { type: 'object', required: true, extensible: false, properties: { hp: { type: 'number', required: true }, missing: { type: 'string', required: false } } },
  list: { type: 'array', template: { hp: 0 }, elementType: { type: 'object', properties: { hp: { type: 'number', required: false } } } },
  unknown: { type: 'future-core-type' },
 } };
 const values: JsonObject = { 'person.name': { hp: 7 }, list: [{ hp: 1 }, { hp: 2 }], unknown: null };
 const before = structuredClone({ schema, values }), view = coreDefinitionView(schema, values);
 assert.deepEqual((view.schema.properties as JsonObject)['person.name'], { type: 'object', properties: { hp: { type: 'number' }, missing: { type: 'string' } }, required: ['hp'] });
 assert.deepEqual(view.schema.required, ['person.name']);
 assert.deepEqual(view.bindings['["person.name"].hp'].definitionPath, ['properties', 'person.name', 'properties', 'hp']);
 assert.deepEqual(view.bindings['list[1].hp'].definitionPath, ['properties', 'list', 'items', 'properties', 'hp']);
 assert.equal(view.bindings['list[1].hp'].origin, 'mvu');
 assert.deepEqual((view.schema.properties as JsonObject).unknown, { type: 'null' });
 assert.ok(view.bindings[''].notes?.some(note => /strictSet/.test(note)));
 assert.equal(view.schema.additionalProperties, undefined);
 assert.deepEqual({ schema, values }, before);
});

test('inference uses shared object-array items and leaves empty or heterogeneous arrays unconstrained', () => {
 const view = inferDefinitionView({ rows: [{ hp: 1 }, { name: 'A' }], mixed: [1, 'description'], empty: [], nullable: null });
 const properties = view.schema.properties as JsonObject;
 assert.deepEqual(properties.rows, { type: 'array', items: { type: 'object', properties: { hp: { type: 'number' }, name: { type: 'string' } } } });
 assert.deepEqual(properties.mixed, { type: 'array', items: {} });
 assert.deepEqual(properties.empty, { type: 'array', items: {} });
 assert.deepEqual(properties.nullable, { type: 'null' });
 assert.deepEqual(view.bindings['rows[1].name'].definitionPath, ['properties', 'rows', 'items', 'properties', 'name']);
 assert.equal(view.bindings['rows[1].name'].nativeSchemaPath, undefined);
 assert.equal(view.schema.required, undefined);
});

test('combining includes unset declarations but never gives inherited or MVU fields native ownership', () => {
 const native: JsonObject = { type: 'object', additionalProperties: false, properties: {
  player: { type: 'object', properties: { hp: { type: 'number', maximum: 10 }, unset: { type: 'boolean' } }, required: ['hp'] },
  stat_data: { type: 'object', properties: { oldSeed: { type: 'number', minimum: 2 } } },
 } };
 const values: JsonObject = { player: { hp: 20, inherited: 'source' }, extra: true, stat_data: { hp: 5 } };
 const before = structuredClone(native), view = combineDefinitionViews(native, values, coreDefinitionView({ type: 'object', properties: { hp: { type: 'number', required: true } } }, { hp: 5 }));
 assert.deepEqual(view.bindings['player.hp'].nativeSchemaPath, ['properties', 'player', 'properties', 'hp']);
 assert.deepEqual(view.bindings['player.unset'].nativeSchemaPath, ['properties', 'player', 'properties', 'unset']);
 assert.equal(view.bindings['player.inherited'].origin, 'inherited');
 assert.equal(view.bindings['player.inherited'].nativeSchemaPath, undefined);
 assert.equal(view.bindings.extra.origin, 'inherited');
 assert.deepEqual(view.bindings['stat_data.hp'].definitionPath, ['properties', 'stat_data', 'properties', 'hp']);
 assert.equal(view.bindings['stat_data.hp'].nativeSchemaPath, undefined);
 assert.equal(view.bindings['stat_data.oldSeed'].origin, 'mvu');
 assert.ok(view.bindings['stat_data.oldSeed'].notes?.some(note => /minimum/.test(note)));
 assert.equal(((view.schema.properties as JsonObject).player as JsonObject).properties && ((((view.schema.properties as JsonObject).player as JsonObject).properties as JsonObject).hp as JsonObject).maximum, 10);
 assert.deepEqual(native, before);
});

test('Zod-bearing cards infer values rather than publishing initialization Core constraints', () => {
 const view = characterDefinitionView({ type: 'object', properties: {} }, { values: { stat_data: { hp: 70 } }, mvu: { schema: { type: 'object', extensible: false, properties: { hp: { type: 'number', required: true, maximum: 10 } } } } }, { schemaScripts: [{ id: 'zod', name: 'Original', content: 'registerMvuSchema(z.object({hp:z.number().max(10)})); throw new Error("must not execute");' }] });
 assert.deepEqual((view.schema.properties as JsonObject).stat_data, { type: 'object', properties: { hp: { type: 'number' } } });
 assert.equal(view.bindings['stat_data.hp'].origin, 'mvu');
});

test('native reserved-name business fields remain visible outside MVU mode', () => {
 const view = characterDefinitionView({ type: 'object', properties: { schema: { type: 'number' } } }, { values: { schema: 1, display_data: { label: 'business' } } });
 assert.equal(view.bindings.schema.origin, 'native');
 assert.deepEqual(view.bindings['display_data.label'].definitionPath, ['properties', 'display_data', 'properties', 'label']);
});

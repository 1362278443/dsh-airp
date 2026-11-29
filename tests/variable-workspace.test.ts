import test from 'node:test';
import assert from 'node:assert/strict';
import type { JsonObject } from '../src/shared/core/model.js';
import { variableWorkspaceFields, initialValueForSchema } from '../src/client/variables/variable-workspace.js';
import { editDefinitionField, applyCardInitialDraft } from '../src/client/variables/variable-definition-edit.js';

test('worldbook fields remain display-only beside editable native fields and previously inferred stat_data', () => {
 const schema: JsonObject = { type: 'object', properties: { hp: { type: 'number', readOnly: true }, optional: { type: 'string' }, stat_data: { type: 'object', properties: { score: { type: 'number', maximum: 90 } } } }, additionalProperties: false };
 const root = variableWorkspaceFields(schema, { hp: 20, stat_data: { score: 40 }, inherited: 70 }, { hp: 20 }, true);
 assert.equal(root.children.find(node => node.label === 'hp')!.native, true);
 assert.equal(root.children.find(node => node.label === 'optional')!.value, undefined);
 const statData = root.children.find(node => node.label === 'stat_data')!;
 assert.equal(statData.native, false); assert.equal(statData.schemaPath, undefined);
 assert.equal(statData.children[0].native, false); assert.equal(statData.children[0].schemaPath, undefined);
 assert.equal(root.children.find(node => node.label === 'inherited')!.native, false);
 const original: JsonObject = { type: 'object', properties: { hp: { type: 'number' } }, additionalProperties: false };
 const changed = editDefinitionField(original, [], { type: 'add', name: 'note' });
 assert.deepEqual(changed.properties, { hp: { type: 'number' }, note: { type: 'string' } });
});


test('native unset nested initials can be added without copying a foreign sibling or allowing indirect replacement', () => {
 const schema: JsonObject = { type: 'object', properties: { stats: { type: 'object', properties: { hp: { type: 'number' } }, additionalProperties: true } }, additionalProperties: false };
 const created = applyCardInitialDraft({}, {}, [{ op: 'insert', path: 'stats', key: 'hp', value: 20 }], 0, false, schema);
 assert.deepEqual(created.values, { stats: { hp: 20 } }); assert.deepEqual(created.completeValues, { stats: { hp: 20 } });
 const values: JsonObject = { stats: { hp: 20, inherited: 70 } }, owned: JsonObject = { stats: { hp: 20 } };
 const result = applyCardInitialDraft(values, owned, [{ op: 'replace', path: 'stats.hp', value: 30 }, { op: 'replace', path: 'stats', value: {} }], 0, false, schema);
 assert.deepEqual(result.values, { stats: { hp: 30 } }); assert.deepEqual(result.completeValues, { stats: { hp: 30, inherited: 70 } });
 assert.equal(result.failed[0].code, 'permission');
});

test('initial author editing does not inherit model-only readOnly constraints', () => {
 const schema: JsonObject = { type: 'object', properties: { hp: { type: 'number', readOnly: true, maximum: 100 } }, readOnly: true, additionalProperties: false };
 const result = applyCardInitialDraft({ hp: 20 }, { hp: 20 }, [{ op: 'replace', path: 'hp', value: 150 }], 0, false, schema);
 assert.deepEqual(result.values, { hp: 150 }); assert.deepEqual(result.failed, []);
 assert.equal((schema.properties as JsonObject).hp && ((schema.properties as JsonObject).hp as JsonObject).readOnly, true);
});

test('inherited array elements cannot expose editable aliases of a locked item definition', () => {
 for (const [items, value] of [[{ type: 'string' }, 'book'], [{ type: 'object', properties: { name: { type: 'string' } } }, { name: 'book' }]] as const) {
  const schema: JsonObject = { type: 'object', properties: { list: { type: 'array', items } }, additionalProperties: false };
  const root = variableWorkspaceFields(schema, { list: [value] }, {}, false), list = root.children[0];
  assert.equal(list.templates[0].native, false, 'the shared item template is source-locked');
  const element = list.children[0];
  assert.equal(element.native, false, 'concrete source elements cannot edit the shared item schema');
  assert.equal(element.schemaPath, undefined);
  for (const child of element.children) { assert.equal(child.native, false); assert.equal(child.schemaPath, undefined); }
  const owned = variableWorkspaceFields(schema, { list: [value] }, { list: [value] }, false).children[0];
  assert.equal(owned.templates[0].native, true, 'native-owned item definitions remain editable');
  assert.equal(owned.children[0].native, true);
 }
});

test('separated business values retain bookkeeping-shaped native names and unset declarations', () => {
 const schema: JsonObject = { type: 'object', properties: { schema: { type: 'string' }, display_data: { type: 'string' }, optional: { type: 'string' }, bag: { type: 'array', items: { type: 'string' } } }, additionalProperties: false };
 const native = variableWorkspaceFields(schema, { schema: 'business', display_data: 'business', bag: ['key'] }, { schema: 'business', display_data: 'business', bag: ['key'] }, false);
 assert.deepEqual(native.children.map(field => field.label), ['schema', 'display_data', 'optional', 'bag']);
 assert.equal(native.children[2].value, undefined);
 assert.deepEqual(native.children[3].children.map(field => field.label), ['[0]']); assert.equal(native.children[3].templates[0].label, '数组元素定义');
 const owned = { schema: 'native schema', display_data: 'native display', bag: ['key'] };
 const mvu = variableWorkspaceFields(schema, { ...owned, stat_data: { score: 40 } }, owned, true);
 assert.deepEqual(mvu.children.map(field => field.label), ['schema', 'display_data', 'optional', 'bag', 'stat_data']);
 assert.equal(mvu.children[0].native, true); assert.equal(mvu.children[1].native, true);
});

test('complete path bindings display parsed source definitions without granting authored ownership', () => {
 const schema: JsonObject = { type: 'object', properties: { hp: { type: 'number' } }, additionalProperties: false };
 const root = variableWorkspaceFields(schema, { hp: 70, stat_data: { hp: 40 } }, {}, true, {
  schema: { type: 'object', properties: { hp: { type: 'number' }, stat_data: { type: 'object', properties: { hp: { type: 'number', maximum: 90, title: 'Source health' } } } } },
  bindings: { hp: { definitionPath: ['properties', 'hp'], origin: 'inherited' }, 'stat_data.hp': { definitionPath: ['properties', 'stat_data', 'properties', 'hp'], origin: 'mvu', notes: ['原来源 Core 定义'] } },
 });
 assert.equal(root.children[0].native, false); assert.equal(root.children[0].schemaPath, undefined);
 const source = root.children[1].children[0]; assert.equal(source.schema.maximum, 90); assert.equal(source.schema.title, 'Source health'); assert.equal(source.native, false);
 assert.deepEqual(source.notes, ['原来源 Core 定义']); assert.equal(source.definitionOrigin, 'mvu');
});

test('selected MVU descendants retain scope-level inference notes without invented field constraints', () => {
 const root = variableWorkspaceFields({ type: 'object', properties: {}, additionalProperties: false }, { stat_data: { hp: 40 } }, {}, true, {
  schema: { type: 'object', properties: { stat_data: { type: 'object', properties: { hp: { type: 'number' } } } } },
  bindings: { stat_data: { definitionPath: ['properties', 'stat_data'], origin: 'mvu', notes: ['Zod 来源仅按当前业务值推断类型，不提取约束。'] }, 'stat_data.hp': { definitionPath: ['properties', 'stat_data', 'properties', 'hp'], origin: 'mvu', notes: ['此路径还保留原生声明约束，仅展示。'] } },
 });
 const hp = root.children[0].children[0];
 assert.deepEqual(hp.notes, ['Zod 来源仅按当前业务值推断类型，不提取约束。', '此路径还保留原生声明约束，仅展示。']); assert.deepEqual(hp.schema, { type: 'number' }); assert.equal(hp.native, false);
});

test('unset literal prototype-shaped fields never render inherited JavaScript properties as fake values', () => {
 const schema: JsonObject = { type: 'object', properties: { constructor: { type: 'string' }, ['__proto__']: { type: 'string' }, 'odd.key': { type: 'string' } }, additionalProperties: false };
 const root = variableWorkspaceFields(schema, {}, {}, false);
 assert.deepEqual(root.children.map(field => [field.label, field.value, field.native]), [['constructor', undefined, true], ['__proto__', undefined, true], ['odd.key', undefined, true]]);
});

test('bookkeeping-shaped business keys remain visible at every depth in MVU state values', () => {
 const root = variableWorkspaceFields({ type: 'object', properties: {}, additionalProperties: false }, { schema: 'business schema', display_data: 'business display', stat_data: { schema: 'nested', display_data: 'nested' } }, {}, true);
 assert.deepEqual(root.children.map(field => field.label), ['schema', 'display_data', 'stat_data']);
 assert.deepEqual(root.children[2].children.map(field => [field.label, field.value]), [['schema', 'nested'], ['display_data', 'nested']]);
});

test('workspace updates reuse untouched fields, shared templates and authored definition nodes', () => {
 const schema: JsonObject = { type: 'object', properties: { stats: { type: 'object', properties: { hp: { type: 'number' }, note: { type: 'string' } }, additionalProperties: false }, bag: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' } }, additionalProperties: false } } }, additionalProperties: false };
 const values = { stats: { hp: 20, note: 'keep' }, bag: [{ name: 'key' }, { name: 'coin' }] };
 const first = variableWorkspaceFields(schema, values, values, false);
 assert.equal(variableWorkspaceFields(schema, values, values, false, undefined, first), first);
 const result = applyCardInitialDraft(values, values, [{ op: 'replace', path: 'stats.hp', value: 30 }], 0, false, schema);
 const second = variableWorkspaceFields(schema, result.completeValues, result.values, false, undefined, first);
 assert.notEqual(second, first); assert.notEqual(second.children[0], first.children[0]);
 assert.notEqual(second.children[0].children[0], first.children[0].children[0]);
 assert.equal(second.children[0].children[1], first.children[0].children[1]);
 assert.equal(second.children[1], first.children[1]); assert.equal(second.schema, first.schema);
 assert.equal(second.children[0].schema, first.children[0].schema); assert.equal(second.children[1].templates[0], first.children[1].templates[0]);
});

test('shared array schema edits invalidate all concrete aliases without rebuilding unrelated fields', () => {
 const schema: JsonObject = { type: 'object', properties: { note: { type: 'string' }, list: { type: 'array', items: { type: 'object', properties: { hp: { type: 'number' } }, required: ['hp'], additionalProperties: false } } }, additionalProperties: false };
 const values = { note: 'keep', list: [{ hp: 10 }, { hp: 20 }] };
 const first = variableWorkspaceFields(schema, values, values, false);
 const changed = editDefinitionField(schema, ['properties', 'list', 'items'], { type: 'rename', name: 'hp', nextName: 'health' });
 const second = variableWorkspaceFields(changed, values, values, false, undefined, first), list = second.children[1];
 assert.equal(second.children[0], first.children[0]); assert.notEqual(list.templates[0], first.children[1].templates[0]);
 for (const [index, item] of list.children.entries()) {
  assert.notEqual(item, first.children[1].children[index]); assert.equal(item.schema, list.templates[0].schema);
  assert.equal(item.children[0].label, 'health'); assert.equal(item.children[0].value, undefined);
 }
});

test('array shifts replace changed index fields but keep untouched values and the shared definition', () => {
 const schema: JsonObject = { type: 'object', properties: { list: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' } }, additionalProperties: false } }, note: { type: 'string' } }, additionalProperties: false };
 const values = { list: [{ name: 'first' }, { name: 'second' }, { name: 'third' }], note: 'keep' };
 const first = variableWorkspaceFields(schema, values, values, false);
 const result = applyCardInitialDraft(values, values, [{ op: 'remove', path: 'list[1]' }], 0, false, schema);
 const second = variableWorkspaceFields(schema, result.completeValues, result.values, false, undefined, first), list = second.children[0];
 assert.equal(second.children[1], first.children[1]); assert.equal(list.children[0], first.children[0].children[0]);
 assert.notEqual(list.children[1], first.children[0].children[1]); assert.equal(list.children[1].value, values.list[2]);
 assert.deepEqual(list.children[1].valuePath, ['list', 1]); assert.equal(list.templates[0], first.children[0].templates[0]);
});

test('source refresh invalidates display constraints and ownership without mutating cached array templates', () => {
 const items: JsonObject = { type: 'object', properties: { name: { type: 'string' } }, additionalProperties: false }, schema: JsonObject = { type: 'object', properties: { list: { type: 'array', items }, note: { type: 'string' } }, additionalProperties: false };
 const owned = { list: [{ name: 'native' }], note: 'keep' }, first = variableWorkspaceFields(schema, owned, owned, false);
 const refreshed = { ...owned, list: [owned.list[0], { name: 'source' }] }, second = variableWorkspaceFields(schema, refreshed, owned, false, undefined, first);
 assert.equal(second.children[1], first.children[1]); assert.equal(first.children[0].templates[0].native, true);
 assert.equal(second.children[0].templates[0].native, false); assert.equal(second.children[0].children[0].native, false);
 assert.equal(second.children[0].initialReadOnly, true); assert.equal(second.children[0].children[1].initialReadOnly, true);
 const view = { schema: { type: 'object', properties: { source: { type: 'array', enum: [['one'], ['two']] } } }, bindings: { source: { definitionPath: ['properties', 'source'], origin: 'inherited' as const } } };
 const before = variableWorkspaceFields(schema, { ...owned, source: ['one'] }, owned, false, view);
 const nextView = { ...view, schema: { type: 'object', properties: { source: { type: 'array', enum: [['one']], minItems: 1 } } } };
 const after = variableWorkspaceFields(schema, { ...owned, source: before.children[2].value! }, owned, false, nextView, before);
 assert.equal(after.children[0], before.children[0]); assert.notEqual(after.children[2], before.children[2]);
 assert.deepEqual(after.children[2].schema.enum, [['one']]); assert.equal(after.children[2].schema.minItems, 1);
 assert.deepEqual(before.children[2].schema.enum, [['one'], ['two']]);
});

test('structured enumeration defaults detach from the definition without discarding object or array choices', () => {
 const schema: JsonObject = { type: 'array', items: { type: 'object', properties: { name: { type: 'string' } } }, enum: [[{ name: 'key' }], []] };
 const value = initialValueForSchema(schema) as JsonObject[];
 value[0].name = 'edited'; assert.deepEqual(schema.enum, [[{ name: 'key' }], []]);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import type { JsonObject, JsonValue } from '../src/shared/core/model.js';
import type { VariableOperation, VariableWrite } from '../src/shared/variables/variables.js';
import * as bridge from '../src/client/variables/variable-tree-operations.js';
const patch = (previousJson: JsonObject, redo: any[]) => ({ previousJson, redo, json: {}, undo: [] });
const response = (values: JsonObject, succeeded: number[], failed: number[]): VariableWrite => ({ kind: 'all', values, source: { type: 'global' }, revision: { type: 'global', revision: 2 }, succeeded: succeeded.map(index => ({ index, path: '' })), failed: failed.map(index => ({ index, path: '', code: 'schema', stage: 'schema', reason: 'invalid value' })) });

test('completed numeric edits replace values rather than incrementing them', () => {
 assert.deepEqual(bridge.patchToVariableOperations(patch({ hp: 90 }, [{ op: 'replace', path: '/hp', value: 120 }])), [{ op: 'replace', path: 'hp', value: 120 }]);
});
test('JSON Patch add inserts arrays and absent object keys but replaces existing keys', () => {
 assert.deepEqual(bridge.patchToVariableOperations(patch({ list: [1], '0': 2, 'a/b~c': {} }, [
  { op: 'add', path: '/list/-', value: 3 }, { op: 'add', path: '/0', value: 4 }, { op: 'add', path: '/a~1b~0c/新.键', value: true }, { op: 'add', path: '/optional', value: null }
 ])), [
  { op: 'insert', path: 'list', index: 1, value: 3 }, { op: 'replace', path: '["0"]', value: 4 }, { op: 'insert', path: 'a/b~c', key: '新.键', value: true }, { op: 'insert', path: '', key: 'optional', value: null }
 ]);
});
test('array moves use final indexes and later patches resolve the changed baseline', () => {
 assert.deepEqual(bridge.patchToVariableOperations(patch({ list: ['a', 'b', 'c'] }, [{ op: 'move', from: '/list/0', path: '/list/2' }, { op: 'replace', path: '/list/0', value: 'B' }])), [{ op: 'move', from: 'list[0]', path: 'list', index: 2 }, { op: 'replace', path: 'list[0]', value: 'B' }]);
});
test('cross-array destination paths bind before source deletion shifts the ancestor array', () => {
 assert.deepEqual(bridge.patchToVariableOperations(patch({ list: [{ items: [] }, { items: [] }, { items: [] }] }, [{ op: 'move', from: '/list/0', path: '/list/1/items/0' }])), [{ op: 'move', from: 'list[0]', path: 'list[2].items', index: 0 }]);
});
test('root replacements and inherited or invalid pointer paths are rejected before saving', () => {
 for (const redo of [[{ op: 'replace', path: '', value: [] }], [{ op: 'remove', path: '' }], [{ op: 'replace', path: '/toString/x', value: 1 }], [{ op: 'add', path: '/list/01', value: 1 }]]) assert.throws(() => bridge.patchToVariableOperations(patch({ list: [] }, redo)));
});
test('partial success shows canonical values and retries only failed object edits', () => {
 const operations: VariableOperation[] = [{ op: 'replace', path: 'hp', value: 120 }, { op: 'replace', path: 'name', value: 3 }];
 const reconciled = bridge.reconcileVariableWrite({ hp: 90, name: 'Mira' }, operations, response({ hp: 100, name: 'Mira' }, [0], [1]));
 assert.deepEqual(reconciled.value, { hp: 100, name: 3 });
 assert.deepEqual(reconciled.failed.map(item => item.operation), [operations[1]]);
 assert.equal(reconciled.failed[0].retryable, true);
});
test('an earlier successful array move cannot be repeated against stale final indexes', () => {
 const operations: VariableOperation[] = [{ op: 'move', from: 'list[0]', path: 'list', index: 2 }, { op: 'replace', path: 'list[0]', value: 'bad' }];
 const reconciled = bridge.reconcileVariableWrite({ list: ['a', 'b', 'c'] }, operations, response({ list: ['b', 'c', 'a'] }, [0], [1]));
 assert.equal(reconciled.failed[0].retryable, false);
 assert.deepEqual(reconciled.value, { list: ['b', 'c', 'a'] });
 assert.deepEqual(reconciled.failed[0].operation, operations[1], 'failed draft remains reviewable');
});
test('array edits can retry when sibling object success leaves the array baseline unchanged', () => {
 const operations: VariableOperation[] = [{ op: 'replace', path: 'hp', value: 120 }, { op: 'replace', path: 'list[0]', value: 'bad' }];
 const reconciled = bridge.reconcileVariableWrite({ hp: 90, list: ['a'] }, operations, response({ hp: 100, list: ['a'] }, [0], [1]));
 assert.equal(reconciled.failed[0].retryable, true);
 assert.deepEqual(reconciled.value, { hp: 100, list: ['bad'] });
});

test('array paths created and moved earlier in one action require reread before retry', () => {
 const operations: VariableOperation[] = [{ op: 'insert', path: '', key: 'list', value: ['a', 'b', 'c'] }, { op: 'move', from: 'list[0]', path: 'list', index: 2 }, { op: 'replace', path: 'list[0]', value: 'bad' }];
 const reconciled = bridge.reconcileVariableWrite({}, operations, response({ list: ['b', 'c', 'a'] }, [0, 1], [2]));
 assert.equal(reconciled.failed[0].retryable, false);
 assert.deepEqual(reconciled.value, { list: ['b', 'c', 'a'] });
});
test('a successful array shift after a failed value also blocks its old index', () => {
 const operations: VariableOperation[] = [{ op: 'replace', path: 'list[1]', value: 'bad' }, { op: 'remove', path: 'list[0]' }];
 const reconciled = bridge.reconcileVariableWrite({ list: ['a', 'b'] }, operations, response({ list: ['b'] }, [1], [0]));
 assert.equal(reconciled.failed[0].retryable, false);
 assert.deepEqual(reconciled.value, { list: ['b'] });
});

test('inserting an unrelated root field keeps existing failed drafts available', () => {
 const failed = [{ operation: { op: 'replace' as const, path: 'name', value: 3 }, failure: response({}, [], [0]).failed[0], retryable: true }];
 assert.deepEqual(bridge.remainingFailedOperations(failed, [{ op: 'insert', path: '', key: 'optional', value: 1 }]), failed);
 assert.deepEqual(bridge.remainingFailedOperations(failed, [{ op: 'replace', path: 'name', value: 'Mira' }]), []);
});

test('a scalar draft copies three ancestors and reuses the other 798 collections', () => {
 const values: JsonObject = {};
 for (let index = 0; index < 200; index++) values[`field_${index}`] = { nested: { score: index }, rows: [{ name: `row ${index}` }] };
 const collections = (value: JsonValue, found = new Set<object>()): Set<object> => {
  if (value !== null && typeof value === 'object') { found.add(value); Object.values(value).forEach(child => collections(child, found)); }
  return found;
 };
 const original = collections(values);
 const next = bridge.applyTreeOperation(values, { op: 'replace', path: 'field_7.nested.score', value: 99 });
 assert.equal(original.size, 801);
 assert.equal(collections(next).size, 801);
 assert.equal([...collections(next)].filter(node => original.has(node)).length, 798);
 assert.notEqual(next, values); assert.notEqual(next.field_7, values.field_7);
 assert.notEqual((next.field_7 as JsonObject).nested, (values.field_7 as JsonObject).nested);
 assert.equal((next.field_7 as JsonObject).rows, (values.field_7 as JsonObject).rows);
 assert.equal(((values.field_7 as JsonObject).nested as JsonObject).score, 7);
});

test('inserted and replacement values detach only new data from caller-owned collections', () => {
 const foreign = { nested: { score: 1 } }, values = { owned: { score: 2 }, source: foreign }, input = { list: [{ name: 'new' }] };
 const inserted = bridge.applyTreeOperation(values, { op: 'insert', path: '', key: 'added', value: input });
 assert.equal(inserted.source, foreign); assert.equal(inserted.owned, values.owned);
 assert.notEqual(inserted.added, input); assert.notEqual((inserted.added as JsonObject).list, input.list);
 const replacement = bridge.applyTreeOperation(inserted, { op: 'replace', path: 'owned', value: input });
 assert.notEqual(replacement.owned, input); assert.equal(replacement.added, inserted.added);
 input.list[0].name = 'caller changed';
 assert.equal((((replacement.owned as JsonObject).list as JsonObject[])[0]).name, 'new');
 assert.deepEqual(values, { owned: { score: 2 }, source: { nested: { score: 1 } } });
});

test('path copying does not change another alias of the edited input subtree', () => {
 const shared = { nested: { score: 1 } }, values = { left: shared, right: shared };
 const next = bridge.applyTreeOperation(values, { op: 'add', path: 'left.nested.score', value: 2 });
 assert.deepEqual(next, { left: { nested: { score: 3 } }, right: { nested: { score: 1 } } });
 assert.equal(next.right, shared); assert.equal((next.right as JsonObject).nested, shared.nested);
 assert.equal(values.left, shared); assert.equal(shared.nested.score, 1);
});

test('moves bind both copied parents before array ancestor deletion shifts the destination', () => {
 const moved = { name: 'moved' }, unaffected = { name: 'stable' }, destination = { items: [] }, values = { list: [moved, unaffected, destination], other: { keep: true } };
 const next = bridge.applyTreeOperation(values, { op: 'move', from: 'list[0]', path: 'list[2].items', index: 0 });
 assert.deepEqual(next, { list: [unaffected, { items: [moved] }], other: { keep: true } });
 assert.equal((next.list as JsonValue[])[0], unaffected);
 assert.equal(((next.list as JsonObject[])[1].items as JsonValue[])[0], moved);
 assert.equal(next.other, values.other); assert.deepEqual(destination.items, []);
 assert.equal(values.list[0], moved); assert.equal(values.list.length, 3);
 const reordered = bridge.applyTreeOperation(values, { op: 'move', from: 'list[0]', path: 'list', index: 2 });
 assert.deepEqual(reordered.list, [unaffected, destination, moved]); assert.equal((reordered.list as JsonValue[])[2], moved);
});

test('failed moves cannot delete their source or mutate a prebound destination', () => {
 const values = { list: [{ item: 1 }, { items: [] }], occupied: { taken: 2 } }, original = structuredClone(values);
 for (const operation of [
  { op: 'move', from: 'list[0]', path: 'list[1].items', index: 2 },
  { op: 'move', from: 'list[0]', path: 'occupied', key: 'taken' },
  { op: 'move', from: 'list[1]', path: 'list[1].items', index: 0 },
 ] as VariableOperation[]) assert.throws(() => bridge.applyTreeOperation(values, operation));
 assert.deepEqual(values, original);
});

test('array removal and prototype-shaped literal keys preserve all unaffected references', () => {
 const source = { keep: true }, values: JsonObject = { ['__proto__']: { 'odd.key': [source, { remove: true }] }, constructor: { value: 1 }, stable: source };
 const next = bridge.applyTreeOperation(values, { op: 'remove', path: '["__proto__"]["odd.key"][1]' });
 assert.equal(Object.hasOwn(next, '__proto__'), true); assert.equal(next.constructor, values.constructor); assert.equal(next.stable, source);
 assert.deepEqual((next.__proto__ as JsonObject)['odd.key'], [source]);
 assert.equal(((next.__proto__ as JsonObject)['odd.key'] as JsonValue[])[0], source);
 assert.equal(((values.__proto__ as JsonObject)['odd.key'] as JsonValue[]).length, 2);
});

test('completed object patches keep detached operation payload snapshots across later nested edits', () => {
 const inserted = { nested: { score: 1 }, list: [{ name: 'input' }] }, values = { source: { keep: true } };
 const operations = bridge.patchToVariableOperations(patch(values, [{ op: 'add', path: '/added', value: inserted }, { op: 'replace', path: '/added/nested/score', value: 2 }, { op: 'copy', from: '/source', path: '/copied' }]));
 const first = operations[0]; assert.equal(first.op, 'insert'); if (first.op !== 'insert') return;
 assert.notEqual(first.value, inserted); assert.deepEqual(first.value, { nested: { score: 1 }, list: [{ name: 'input' }] });
 inserted.nested.score = 99; inserted.list[0].name = 'caller changed';
 assert.deepEqual(first.value, { nested: { score: 1 }, list: [{ name: 'input' }] });
 assert.deepEqual(operations[1], { op: 'replace', path: 'added.nested.score', value: 2 });
 const copied = operations[2]; assert.equal(copied.op, 'insert'); if (copied.op !== 'insert') return;
 assert.notEqual(copied.value, values.source); assert.deepEqual(values, { source: { keep: true } });
});

test('invertVariableOperation produces exact undo operations for replace, insert, remove, and move', () => {
 const base: JsonObject = { hp: 90, list: ['a', 'b', 'c'], obj: { x: 1 } };
 assert.deepEqual(bridge.invertVariableOperation({ op: 'replace', path: 'hp', value: 120 }, base), { op: 'replace', path: 'hp', value: 90 });
 assert.deepEqual(bridge.invertVariableOperation({ op: 'insert', path: '', key: 'mood', value: 'calm' }, base), { op: 'remove', path: 'mood' });
 assert.deepEqual(bridge.invertVariableOperation({ op: 'insert', path: 'list', index: 3, value: 'd' }, base), { op: 'remove', path: 'list[3]' });
 assert.deepEqual(bridge.invertVariableOperation({ op: 'remove', path: 'obj.x' }, base), { op: 'insert', path: 'obj', key: 'x', value: 1 });
 assert.deepEqual(bridge.invertVariableOperation({ op: 'remove', path: 'list[1]' }, base), { op: 'insert', path: 'list', index: 1, value: 'b' });
 assert.deepEqual(bridge.invertVariableOperation({ op: 'move', from: 'list[0]', path: 'list', index: 2 }, base), { op: 'move', from: 'list[2]', path: 'list', index: 0 });
});

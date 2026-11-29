import test from 'node:test';
import assert from 'node:assert/strict';
import { applyOperation } from '../src/host/variables/machine.js';
import type { JsonObject } from '../src/shared/core/model.js';
import type { VariableOperation } from '../src/shared/variables/variables.js';

test('replace updates existing values including null without modifying either input', () => {
  const values: JsonObject = { person: { score: null }, list: [1, 2] };
  const operation: VariableOperation = { op: 'replace', path: 'person.score', value: { nested: [3] } };
  const next = applyOperation(values, operation);
  assert.deepEqual(next, { person: { score: { nested: [3] } }, list: [1, 2] });
  const score = (next.person as JsonObject).score as JsonObject;
  (score.nested as number[])[0] = 9;
  (next.list as number[])[0] = 9;
  assert.deepEqual(values, { person: { score: null }, list: [1, 2] });
  assert.deepEqual(operation, { op: 'replace', path: 'person.score', value: { nested: [3] } });
  const arrayResult = applyOperation(values, { op: 'replace', path: 'list[1]', value: 8 });
  assert.deepEqual(arrayResult, { person: { score: null }, list: [1, 8] });
});

test('insert detaches the inserted payload and preserves the source collection', () => {
  const values = { list: [{ name: 'A' }] };
  const operation: VariableOperation = { op: 'insert', path: 'list', value: { name: 'B' } };
  const next = applyOperation(values, operation);
  assert.deepEqual(next, { list: [{ name: 'A' }, { name: 'B' }] });
  const list = next.list as JsonObject[];
  list[0].name = 'changed source';
  list[1].name = 'changed payload';
  assert.deepEqual(values, { list: [{ name: 'A' }] });
  assert.deepEqual(operation, { op: 'insert', path: 'list', value: { name: 'B' } });
});

test('add performs numeric increments and decrements only on finite existing numbers', () => {
  assert.deepEqual(applyOperation({ score: 10 }, { op: 'add', path: 'score', value: -3 }), { score: 7 });
  for (const score of [null, '10', [], {}]) {
    assert.throws(() => applyOperation({ score }, { op: 'add', path: 'score', value: 1 }));
  }
  assert.throws(() => applyOperation({ score: Number.MAX_VALUE }, { op: 'add', path: 'score', value: Number.MAX_VALUE }));
});

test('insert appends arrays or inserts at a dense boundary and adds new object keys', () => {
  assert.deepEqual(applyOperation({ list: ['A'] }, { op: 'insert', path: 'list', value: 'B' }), { list: ['A', 'B'] });
  assert.deepEqual(applyOperation({ list: ['A'] }, { op: 'insert', path: 'list', index: 0, value: 'B' }), { list: ['B', 'A'] });
  assert.deepEqual(applyOperation({ list: ['A'] }, { op: 'insert', path: 'list', index: 1, value: 'B' }), { list: ['A', 'B'] });
  assert.deepEqual(applyOperation({ relation: {} }, { op: 'insert', path: 'relation', key: '', value: null }), { relation: { '': null } });
  assert.throws(() => applyOperation({ list: [1] }, { op: 'insert', path: 'list', index: 3, value: 2 }));
  assert.throws(() => applyOperation({ relation: { x: null } }, { op: 'insert', path: 'relation', key: 'x', value: 2 }));
});

test('remove deletes object members and compacts array elements', () => {
  assert.deepEqual(applyOperation({ object: { a: 1, b: 2 } }, { op: 'remove', path: 'object.a' }), { object: { b: 2 } });
  assert.deepEqual(applyOperation({ list: ['A', 'B', 'C'] }, { op: 'remove', path: 'list[1]' }), { list: ['A', 'C'] });
});

test('move within an array interprets index after removal or appends when omitted', () => {
  const values = { list: ['A', 'B', 'C', 'D'] };
  const operation: VariableOperation = { op: 'move', from: 'list[0]', path: 'list', index: 2 };
  assert.deepEqual(applyOperation(values, operation), { list: ['B', 'C', 'A', 'D'] });
  assert.deepEqual(applyOperation(values, { op: 'move', from: 'list[1]', path: 'list' }), { list: ['A', 'C', 'D', 'B'] });
  assert.throws(() => applyOperation(values, { op: 'move', from: 'list[0]', path: 'list', index: 4 }));
  assert.deepEqual(values, { list: ['A', 'B', 'C', 'D'] });
  assert.deepEqual(operation, { op: 'move', from: 'list[0]', path: 'list', index: 2 });
});

test('cross-collection move binds the destination before array removal changes its path', () => {
  assert.deepEqual(applyOperation({ list: ['A', { items: ['B'] }, { items: ['C'] }] },
    { op: 'move', from: 'list[0]', path: 'list[1].items', index: 0 }),
  { list: [{ items: ['A', 'B'] }, { items: ['C'] }] });
  assert.deepEqual(applyOperation({ source: { x: null }, target: [] }, { op: 'move', from: 'source.x', path: 'target' }), { source: {}, target: [null] });
  assert.deepEqual(applyOperation({ source: [7], target: {} }, { op: 'move', from: 'source[0]', path: 'target', key: 'x' }), { source: [], target: { x: 7 } });
});

test('move rejects destinations within the source and existing object destination keys atomically', () => {
  const values = { item: { children: [] }, target: { x: 1 } };
  for (const operation of [
    { op: 'move', from: 'item', path: 'item.children' },
    { op: 'move', from: 'item', path: 'item', key: 'nested' },
    { op: 'move', from: 'item', path: 'target', key: 'x' },
    { op: 'move', from: 'target.x', path: 'target', key: 'x' },
  ] as VariableOperation[]) {
    assert.throws(() => applyOperation(values, operation));
    assert.deepEqual(values, { item: { children: [] }, target: { x: 1 } });
  }
});

test('empty path permits root collection insert and move destinations only', () => {
  assert.deepEqual(applyOperation({}, { op: 'insert', path: '', key: 'optional', value: 1 }), { optional: 1 });
  assert.deepEqual(applyOperation({ source: { x: 1 } }, { op: 'move', from: 'source.x', path: '', key: 'x' }), { source: {}, x: 1 });
  for (const operation of [
    { op: 'replace', path: '', value: {} }, { op: 'remove', path: '' },
    { op: 'add', path: '', value: 1 }, { op: 'move', from: '', path: '', key: 'x' },
    { op: 'insert', path: '', value: {} },
  ] as VariableOperation[]) assert.throws(() => applyOperation({}, operation));
});

test('paths require existing intermediates, own properties, and matching container key types', () => {
  const values = { list: [1], object: { '0': 2 }, nil: null };
  for (const path of ['missing', 'missing.x', 'nil.x', 'list[1]', 'list["0"]', 'object[0]', '__proto__', 'constructor', 'toString', 'list.length']) {
    assert.throws(() => applyOperation(values, { op: 'replace', path, value: 3 }), undefined, path);
    assert.throws(() => applyOperation(values, { op: 'remove', path }), undefined, path);
  }
  assert.deepEqual(applyOperation(values, { op: 'replace', path: 'object["0"]', value: 3 }), { list: [1], object: { '0': 3 }, nil: null });
  assert.throws(() => applyOperation(values, { op: 'insert', path: 'missing.x', key: 'a', value: 1 }));
  assert.throws(() => applyOperation(values, { op: 'insert', path: 'nil', key: 'a', value: 1 }));
});

test('prototype-shaped keys are safe own JSON properties for all object operations', () => {
  const values = JSON.parse('{"__proto__":{"constructor":1},"toString":2}') as JsonObject;
  const next = applyOperation(values, { op: 'replace', path: '__proto__.constructor', value: 3 });
  assert.deepEqual(next, JSON.parse('{"__proto__":{"constructor":3},"toString":2}'));
  assert.equal(Object.getPrototypeOf(next), Object.prototype);
  const inserted = applyOperation({}, { op: 'insert', path: '', key: '__proto__', value: { polluted: true } });
  assert.equal(Object.hasOwn(inserted, '__proto__'), true);
  assert.equal(Object.getPrototypeOf(inserted), Object.prototype);
  assert.deepEqual(applyOperation(values, { op: 'remove', path: '__proto__' }), { toString: 2 });
  assert.deepEqual(applyOperation({ source: 3 }, { op: 'move', from: 'source', path: '', key: 'constructor' }), { constructor: 3 });
  assert.equal(Object.hasOwn({}, 'polluted'), false);
});

test('runtime operation validation rejects invalid shapes and collection positions', () => {
  const values = { list: [1], object: {}, score: 1 };
  for (const operation of [
    null, [], {}, { op: 'unknown', path: 'score' }, { op: 'remove', path: 1 },
    { op: 'replace', path: 'score' }, { op: 'replace', path: 'score', value: undefined },
    { op: 'add', path: 'score', value: '1' }, { op: 'add', path: 'score', value: Infinity },
    { op: 'move', path: 'list' }, { op: 'remove', path: 'score', value: 1 },
    { op: 'insert', path: 'list', key: 'x', index: 0, value: 2 },
    { op: 'move', from: 'score', path: 'list', key: 'x', index: 0 },
    { op: 'insert', path: 'object', value: 2 }, { op: 'insert', path: 'object', index: 0, value: 2 },
    { op: 'insert', path: 'object', key: 0, value: 2 }, { op: 'insert', path: 'list', key: 'x', value: 2 },
    ...[-1, 0.5, Infinity, Number.MAX_SAFE_INTEGER + 1, '0'].map(index => ({ op: 'insert', path: 'list', index, value: 2 })),
  ]) assert.throws(() => applyOperation(values, operation as VariableOperation));
  assert.deepEqual(values, { list: [1], object: {}, score: 1 });
});

test('runtime JSON validation rejects sparse arrays, nonfinite values, and non-JSON data', () => {
  const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic;
  for (const value of [undefined, NaN, Infinity, new Date(), cyclic, new Array(2), [undefined], { nested: new Array(1) }]) {
    assert.throws(() => applyOperation({ x: null }, { op: 'replace', path: 'x', value } as VariableOperation));
  }
  assert.throws(() => applyOperation({ list: new Array(2), x: 1 }, { op: 'add', path: 'x', value: 1 }));
  assert.throws(() => applyOperation([] as unknown as JsonObject, { op: 'insert', path: '', value: 1 }));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { validateRpcRequest, validateImportRequest, validateExportRequest } from '../src/shared/core/protocol.js';
import { jsonObject } from '../src/shared/core/model.js';

const id = '00000000-0000-4000-8000-000000000001';
test('session resource updates allow only a character and attached worldbooks', () => {
  const request = { op: 'updateSessionResources', sessionId: id, expectedRevision: 2, resources: { characterId: id, worldbookIds: [] } };
  assert.deepEqual(validateRpcRequest(request), request);
  for (const resources of [{ messages: [] }, { activeAttemptId: id }, { model: {} }, { personaId: id }, { metadata: { scenario: '港口' } }])
    assert.throws(() => validateRpcRequest({ ...request, resources }));
  assert.throws(() => validateRpcRequest({ op: 'updateSessionSettings', sessionId: id, expectedRevision: 2, settings: { metadata: { scenario: '港口' } } }));
  assert.throws(() => validateRpcRequest({ op: 'createSession', characterId: id, personaId: id }));
  assert.throws(() => validateRpcRequest({ op: 'createSession', characterId: id, model: { provider: 'deepseek-official', model: 'test' } }));
});
test('global variable writes require a global revision', () => {
  const request = { op: 'variables.replace', target: { type: 'global' }, expectedRevision: { type: 'global', revision: 2 }, values: { x: { hp: 50 } } };
  assert.deepEqual(validateRpcRequest(request), request);
  assert.throws(() => validateRpcRequest({ ...request, expectedRevision: { type: 'session', sessionRevision: 2 } }));
});
test('JSON boundary preserves unknown keys without prototype mutation', () => {
  const value = jsonObject(JSON.parse('{"__proto__":{"polluted":true},"extension":{"future":[1,"二"]}}'));
  assert.equal(Object.getPrototypeOf(value), Object.prototype);
  assert.deepEqual(value.extension, { future: [1, '二'] });
  assert.equal(Object.hasOwn(value, '__proto__'), true);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.throws(() => jsonObject({ x: Number.NaN }));
  const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic;
  assert.throws(() => jsonObject(cyclic));
});
test('import accepts resources but rejects session payloads and session binding fields', () => {
  assert.throws(() => validateImportRequest({ kind: 'session', format: 'jsonl', characterId: id }));
  assert.throws(() => validateImportRequest({ kind: 'character', format: 'json', characterId: id }));
  for (const kind of ['character', 'worldbook', 'preset', 'persona']) {
    assert.deepEqual(validateImportRequest({ kind, format: 'json' }), { kind, format: 'json' });
    assert.throws(() => validateImportRequest({ kind, format: 'jsonl' }));
  }
  assert.deepEqual(validateImportRequest({ kind: 'character', format: 'png' }), { kind: 'character', format: 'png' });
  assert.throws(() => validateImportRequest({ kind: 'worldbook', format: 'png' }));
});
test('export accepts resource formats but rejects session and JSONL downloads', () => {
  assert.throws(() => validateExportRequest({ kind: 'session', format: 'jsonl', id }));
  for (const kind of ['character', 'worldbook', 'preset', 'persona']) {
    assert.deepEqual(validateExportRequest({ kind, format: 'json', id }), { kind, format: 'json', id });
    assert.throws(() => validateExportRequest({ kind, format: 'jsonl', id }));
  }
  assert.deepEqual(validateExportRequest({ kind: 'character', format: 'png', id }), { kind: 'character', format: 'png', id });
  assert.throws(() => validateExportRequest({ kind: 'worldbook', format: 'png', id }));
});

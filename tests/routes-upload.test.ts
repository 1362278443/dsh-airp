import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_IMPORT_BYTES } from '../src/shared/core/protocol.js';
import { Routes } from '../src/host/bridge/routes.js';

const endpoints = [
 { path: '/api/airp/import', query: '?kind=worldbook&format=json', limitMessage: '文件超过32MiB' },
 { path: '/api/airp/cover', query: '?id=11111111-1111-4111-8111-111111111111&revision=1', limitMessage: '图片超过 32 MiB' },
];

function fixture() {
 const handlers = new Map<string, (request: Request) => Promise<Response>>();
 const received: (Uint8Array | null)[] = [];
 const ctx = { connection: { fetch: { register(input: { path: string; fetch: (request: Request) => Promise<Response> }) {
  handlers.set(input.path, input.fetch);
  return async () => {};
 } } } };
 const assets = {
  importAsset(_kind: string, bytes: Uint8Array) { received.push(bytes); return true; },
  setCover(_id: string, _revision: number, _contentHash: string, bytes: Uint8Array | null) { received.push(bytes); return true; },
 };
 const routes = new Routes(ctx as never, null as never, assets as never, null as never, null as never, null as never);
 routes.register();
 return { received, request(path: string, query: string, body?: ReadableStream<Uint8Array>) {
  const init = { method: 'POST', body, duplex: 'half' };
  return handlers.get(path)!(new Request(`http://isolated${path}${query}`, init));
 } };
}

for (const endpoint of endpoints) {
 test(`${endpoint.path} assembles chunks and releases its reader`, async () => {
  const state = fixture();
  const body = new ReadableStream<Uint8Array>({ start(controller) {
   controller.enqueue(new Uint8Array([1, 2]));
   controller.enqueue(new Uint8Array());
   controller.enqueue(new Uint8Array([3, 4, 5]));
   controller.close();
  } });
  const response = await state.request(endpoint.path, endpoint.query, body);
  assert.equal(response.status, 200);
  assert.deepEqual(state.received, [new Uint8Array([1, 2, 3, 4, 5])]);
  assert.equal(body.locked, false);
 });

 test(`${endpoint.path} preserves missing and empty body handling`, async () => {
  const state = fixture();
  const missing = await state.request(endpoint.path, endpoint.query);
  assert.equal(missing.status, endpoint.path === '/api/airp/import' ? 400 : 200);
  if (missing.status === 400) assert.equal((await missing.json()).error.code, 'invalid-import');
  const body = new ReadableStream<Uint8Array>({ start(controller) { controller.close(); } });
  const empty = await state.request(endpoint.path, endpoint.query, body);
  assert.equal(empty.status, 200);
  assert.deepEqual(state.received, endpoint.path === '/api/airp/import' ? [new Uint8Array()] : [null, null]);
  assert.equal(body.locked, false);
 });

 test(`${endpoint.path} accepts the exact upload limit`, async () => {
  const state = fixture();
  const body = new ReadableStream<Uint8Array>({ start(controller) {
   controller.enqueue(new Uint8Array(MAX_IMPORT_BYTES));
   controller.close();
  } });
  const response = await state.request(endpoint.path, endpoint.query, body);
  assert.equal(response.status, 200);
  assert.equal(state.received[0]?.byteLength, MAX_IMPORT_BYTES);
  assert.equal(body.locked, false);
 });

 test(`${endpoint.path} cancels oversized uploads without saving`, async () => {
  const state = fixture();
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({ start(controller) {
   controller.enqueue(new Uint8Array(MAX_IMPORT_BYTES));
   controller.enqueue(new Uint8Array([1]));
  }, cancel() { cancelled = true; } });
  const response = await state.request(endpoint.path, endpoint.query, body);
  assert.equal(response.status, 413);
  assert.deepEqual((await response.json()).error, { code: 'payload-too-large', message: endpoint.limitMessage });
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
  assert.deepEqual(state.received, []);
 });

 test(`${endpoint.path} propagates stream failures and releases its reader`, async () => {
  const state = fixture();
  const body = new ReadableStream<Uint8Array>({ pull(controller) { controller.error(new Error('upload interrupted')); } });
  const response = await state.request(endpoint.path, endpoint.query, body);
  assert.equal(response.status, 500);
  assert.deepEqual((await response.json()).error, { code: 'storage-error', message: 'upload interrupted' });
  assert.deepEqual(state.received, []);
  assert.equal(body.locked, false);
 });
}

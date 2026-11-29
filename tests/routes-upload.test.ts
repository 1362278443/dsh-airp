import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { MAX_IMPORT_BYTES } from '../src/shared/core/protocol.js';
import { Routes } from '../src/host/bridge/routes.js';

const endpoints = [
 { path: '/api/airp/import', query: '?kind=worldbook&format=json', limitMessage: '文件超过32MiB' },
 { path: '/api/airp/cover', query: '?id=11111111-1111-4111-8111-111111111111&revision=1', limitMessage: '图片超过 32 MiB' },
];

function fixture(image?: Uint8Array) {
 const handlers = new Map<string, (request: Request) => Promise<Response>>();
 const received: (Uint8Array | null)[] = [];
 const ctx = { connection: { fetch: { register(input: { path: string; fetch: (request: Request) => Promise<Response> }) {
  handlers.set(input.path, input.fetch);
  return async () => {};
 } } } };
 const assets = {
  importAsset(_kind: string, bytes: Uint8Array) { received.push(bytes); return true; },
  setCover(_id: string, _revision: number, _contentHash: string, bytes: Uint8Array | null) { received.push(bytes); return true; },
  image() { return image; },
 };
 const routes = new Routes(ctx as never, null as never, assets as never, null as never, null as never, null as never);
 routes.register();
 return { received, request(path: string, query: string, body?: ReadableStream<Uint8Array>) {
  const init = { method: 'POST', body, duplex: 'half' };
  return handlers.get(path)!(new Request(`http://isolated${path}${query}`, init));
 }, readCover(thumbnail: boolean | number, etag?: string) {
  const size = thumbnail === true ? 1 : thumbnail;
  const url = 'http://isolated/api/airp/asset?id=11111111-1111-4111-8111-111111111111' + (size ? `&thumbnail=${size}` : '');
  return handlers.get('/api/airp/asset')!(new Request(url, { headers: etag ? { 'If-None-Match': etag } : {} }));
 } };
}

test('character library thumbnails are bounded and cacheable without changing the original cover', async () => {
 const original = new PNG({ width: 768, height: 384 });
 original.data.fill(255);
 const bytes = PNG.sync.write(original, { deflateLevel: 0 });
 assert.ok(bytes.length > 1_000_000);
 const state = fixture(bytes);
 const thumbnail = await state.readCover(true);
 assert.equal(thumbnail.status, 200);
 const thumb = Buffer.from(await thumbnail.arrayBuffer());
 assert.ok(thumb.length < 16_384);
 const decoded = PNG.sync.read(thumb);
 assert.deepEqual([decoded.width, decoded.height], [256, 256]);
 assert.match(thumbnail.headers.get('Cache-Control')!, /private/);
 const cached = await state.readCover(true, thumbnail.headers.get('ETag')!);
 assert.equal(cached.status, 304);
 assert.equal((await cached.arrayBuffer()).byteLength, 0);
 const full = await state.readCover(false, thumbnail.headers.get('ETag')!);
 assert.equal(full.status, 200);
 assert.deepEqual(Buffer.from(await full.arrayBuffer()), bytes);
});

test('portrait covers provide separately cached high-density square crops', async () => {
 const original = new PNG({ width: 512, height: 768 });
 const first = 64 * original.width * 4;
 const last = (64 + 512) * original.width * 4;
 original.data.fill(Buffer.from([255, 0, 0, 255]));
 original.data.fill(Buffer.from([0, 255, 0, 255]), first, last);
 const bytes = PNG.sync.write(original);
 const state = fixture(bytes);
 const regular = await state.readCover(256);
 const sharp = await state.readCover(512, regular.headers.get('ETag')!);
 assert.equal(sharp.status, 200);
 assert.notEqual(sharp.headers.get('ETag'), regular.headers.get('ETag'));
 const decoded = PNG.sync.read(Buffer.from(await sharp.arrayBuffer()));
 assert.deepEqual([decoded.width, decoded.height], [512, 512]);
 assert.deepEqual([...decoded.data.subarray(0, 4)], [0, 255, 0, 255]);
 assert.deepEqual([...decoded.data.subarray(-4)], [0, 255, 0, 255]);
 assert.equal((await state.readCover(512, sharp.headers.get('ETag')!)).status, 304);
 const bounded = PNG.sync.read(Buffer.from(await (await state.readCover(768)).arrayBuffer()));
 assert.equal(bounded.width, original.width, 'a preview does not invent pixels for a smaller source');
 assert.equal((await state.readCover(4096)).status, 400);
});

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

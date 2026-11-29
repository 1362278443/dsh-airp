import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Routes } from '../src/host/bridge/routes.js';
import { inflateRawSync } from 'node:zlib';
import { Storage } from '../src/host/storage/storage.js';
import { AssetService } from '../src/host/assets/assets.js';
import { createResourceData } from '../src/client/resources/resource-edit.js';

test('catalog POST exports all kinds, deduplicates ids, and disambiguates JSON archive names beyond one page', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-export-test-'));
 const storage = await Storage.open(root), assets = new AssetService(storage);
 let route: { methods: string[]; fetch: (request: Request) => Promise<Response> } | undefined;
 const ctx = { connection: { fetch: { register: (input: { path: string; methods: string[]; fetch: (request: Request) => Promise<Response> }) => { if (input.path === '/api/airp/export-many') route = input; return async () => {}; } } } };
 const routes = new Routes(ctx as never, storage, assets, null as never, null as never, null as never);
 routes.register();
 try {
  assert.ok(route?.methods.includes('GET')); assert.ok(route?.methods.includes('POST'));
  const request = (body: unknown) => route!.fetch(new Request('http://isolated/api/airp/export-many', { method: 'POST', body: JSON.stringify(body) }));
  for (const kind of ['worldbook', 'preset', 'persona'] as const) {
   const ids: string[] = [];
   for (let index = 0; index < 27; index++) ids.push((await assets.saveAsset({ kind, name: index === 2 ? '相同 (2)' : '相同', data: createResourceData(kind) })).id);
   const response = await request({ kind, format: 'json', ids: [...ids, ids[0]] });
   assert.equal(response.status, 200); assert.equal(response.headers.get('content-type'), 'application/zip');
   const bytes = Buffer.from(await response.arrayBuffer());
   const names: string[] = []; let offset = 0;
   while (bytes.readUInt32LE(offset) === 0x04034b50) {
    const size = bytes.readUInt32LE(offset + 18), nameSize = bytes.readUInt16LE(offset + 26), extraSize = bytes.readUInt16LE(offset + 28);
    names.push(bytes.subarray(offset + 30, offset + 30 + nameSize).toString());
    const start = offset + 30 + nameSize + extraSize;
    assert.doesNotThrow(() => JSON.parse(inflateRawSync(bytes.subarray(start, start + size)).toString()));
    offset = start + size;
   }
   assert.equal(names.length, 27); assert.equal(new Set(names).size, 27); assert.ok(names.every(name => name.endsWith('.json')));
  }
  for (const body of [{ kind: 'session', format: 'json', ids: [] }, { kind: 'worldbook', format: 'png', ids: [] }, { kind: 'persona', format: 'json', ids: ['bad-id'] }, { kind: 'preset', format: 'json', ids: [] }]) assert.equal((await request(body)).status, 400);
 } finally { storage.close(); await rm(root, { recursive: true, force: true }); }
});

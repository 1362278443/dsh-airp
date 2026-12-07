import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Routes } from '../src/host/bridge/routes.js';
import { GalleryStore } from '../src/host/images/gallery-store.js';
import { inspectRaster } from '../src/host/images/raster.js';
import { contentHash } from '../src/host/storage/file-json.js';

const shapes = [
  { name: 'portrait', width: 460, height: 768 },
  { name: 'landscape', width: 768, height: 460 },
  { name: 'square', width: 512, height: 512 },
  { name: 'small', width: 96, height: 64 },
];

for (const format of ['png', 'jpeg', 'webp', 'gif'] as const) {
  for (const { name, width, height } of shapes) {
    test(`generated-image route preserves ${format} ${name} proportions and invalidates square thumbnail caches`, async () => {
      const root = await mkdtemp(join(tmpdir(), 'airp-image-route-'));
      const handlers = new Map<string, (request: Request) => Promise<Response>>();
      const ctx = { connection: { fetch: { register(input: { path: string; fetch: (request: Request) => Promise<Response> }) {
        handlers.set(input.path, input.fetch);
        return async () => { handlers.delete(input.path); };
      } } } };
      const gallery = new GalleryStore(root);
      const routes = new Routes(ctx as never, null as never, null as never, null as never, null as never,
        { close: async () => {} } as never, undefined, { gallery } as never);
      routes.register();
      try {
        const bytes = await sharp({ create: { width, height, channels: 4, background: '#348bad' } }).toFormat(format).toBuffer();
        const raster = await inspectRaster(bytes);
        const render = await gallery.saveRender({
          bytes, mediaType: raster.mediaType, characterId: 'character', characterName: 'Test',
          meta: { backend: 'nai', model: 'test', prompt: 'Test', width, height, createdAt: 1 },
        });
        const request = (thumbnail: boolean, etag?: string) => handlers.get('/api/airp/generated-image')!(new Request(
          `http://localhost/api/airp/generated-image?id=${render.renderId}${thumbnail ? '&thumbnail=256' : ''}`,
          { headers: etag ? { 'If-None-Match': etag } : {} },
        ));
        const response = await request(true, `"thumb-square-256-${contentHash(bytes)}"`);
        assert.equal(response.status, 200, 'old square thumbnails must not receive a 304');
        assert.equal(response.headers.get('Content-Type'), 'image/png');
        const thumbnail = Buffer.from(await response.arrayBuffer());
        const dimensions = await inspectRaster(thumbnail);
        const scale = Math.min(1, 256 / Math.max(width, height));
        assert.ok(Math.abs(dimensions.width - width * scale) <= 1);
        assert.ok(Math.abs(dimensions.height - height * scale) <= 1);
        const etag = response.headers.get('ETag')!;
        const repeated = await request(true);
        assert.deepEqual(Buffer.from(await repeated.arrayBuffer()), thumbnail);
        assert.equal(repeated.headers.get('ETag'), etag);
        const cached = await request(true, etag);
        assert.equal(cached.status, 304);
        assert.equal((await cached.arrayBuffer()).byteLength, 0);
        const original = await request(false, etag);
        assert.equal(original.status, 200);
        assert.equal(original.headers.get('Content-Type'), raster.mediaType);
        assert.deepEqual(Buffer.from(await original.arrayBuffer()), bytes);
      } finally {
        await routes.close();
        await rm(root, { recursive: true, force: true });
      }
    });
  }
}

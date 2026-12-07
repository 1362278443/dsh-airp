import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { assertBackendResponse, fetchRemoteImageSafe } from '../src/host/images/backends/types.js';
import { inspectRaster, makeImageThumbnail } from '../src/host/images/raster.js';
import { GalleryStore } from '../src/host/images/gallery-store.js';
import { ComfyUiBackend, buildCustomComfyPrompt } from '../src/host/images/backends/comfyui.js';
import { NaiBackend } from '../src/host/images/backends/nai.js';
import { NaiRateLimiter } from '../src/host/images/backends/nai-rate-limit.js';
import { OpenAiGeminiBackend } from '../src/host/images/backends/openai-gemini.js';
import { DEFAULT_IMAGE_SETTINGS } from '../src/shared/images/index.js';
import { jsonObject } from '../src/shared/core/model.js';
import type { JsonObject } from '../src/shared/core/model.js';
import { CredentialStore } from '../src/host/images/credential-store.js';
import { normalizeImageSettings } from '../src/host/images/settings-store.js';

async function image(format: 'png' | 'jpeg' | 'webp' | 'gif') {
  return sharp({ create: { width: 160, height: 90, channels: 4, background: '#348bad' } }).toFormat(format).toBuffer();
}
async function largeImage() {
  const bytes = await image('png'), padding = Buffer.alloc(33 * 1024 * 1024 + 12);
  padding.writeUInt32BE(padding.length - 12); padding.write('paDd', 4);
  padding.writeUInt32BE(crc32(padding.subarray(4, -4)), padding.length - 4);
  return Buffer.concat([bytes.subarray(0, 33), padding, bytes.subarray(33)]);
}
async function server(handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>) {
  const errors: unknown[] = [];
  const http = createServer((req, res) => { Promise.resolve(handler(req, res)).catch(error => { errors.push(error); res.statusCode = 500; res.end(); }); });
  http.listen(0, '127.0.0.1'); await once(http, 'listening');
  const address = http.address(); assert.ok(address && typeof address !== 'string');
  return { url: `http://127.0.0.1:${address.port}`, async close() {
    const { promise, resolve } = Promise.withResolvers<void>();
    http.closeAllConnections(); http.close(() => resolve()); await promise; assert.deepEqual(errors, []);
  } };
}
async function body(req: IncomingMessage): Promise<JsonObject> { const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk)); return jsonObject(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
const signal = () => new AbortController().signal;

for (const format of ['png', 'jpeg', 'webp', 'gif'] as const) test(`${format} artwork preserves dimensions and aspect ratio in thumbnails`, async () => {
  const bytes = await image(format);
  const facts = await inspectRaster(bytes);
  assert.equal(facts.width, 160); assert.equal(facts.height, 90);
  const thumbnail = await makeImageThumbnail(bytes, 80);
  const resized = await inspectRaster(thumbnail);
  assert.deepEqual(resized, { mediaType: 'image/png', width: 80, height: 45 });
});
test('invalid raster rejected; gallery records actual returned dimensions, not requested dimensions', async () => {
  await assert.rejects(inspectRaster(Buffer.from('not an image')), { code: 'invalid-import' });
  const root = await mkdtemp(join(tmpdir(), 'airp-raster-'));
  try {
    const bytes = await image('jpeg'), store = new GalleryStore(root);
    const record = await store.saveRender({ bytes, mediaType: 'image/jpeg', characterId: 'character', characterName: 'Mira', meta: { backend: 'openai-images', model: 'image', prompt: 'Mira at the harbor', width: 1024, height: 1024, createdAt: 1 } });
    assert.equal(record.width, 160); assert.equal(record.meta.height, 90); assert.equal(record.bytes, bytes.length);
    assert.deepEqual(store.readRenderBytes(record.renderId), bytes);
    await store.deleteRenders([record.renderId]); assert.equal(store.readRenderBytes(record.renderId), null);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('large remote images download intact with Content-Length or chunked transfer', async () => {
  const bytes = await largeImage();
  const http = await server((req, res) => {
    if (req.url === '/chunked') { res.write(bytes.subarray(0, 33)); res.end(bytes.subarray(33)); }
    else { res.setHeader('content-length', bytes.length); res.end(bytes); }
  });
  try {
    for (const path of ['/length', '/chunked']) {
      const output = await fetchRemoteImageSafe(http.url + path, signal());
      assert.deepEqual(output.bytes, bytes); assert.equal(output.mediaType, 'image/png');
    }
  } finally { await http.close(); }
});

test('large HTTP error bodies retain status and redact credentials without an image size error', async () => {
  for (const withLength of [true, false]) {
    let cancelled = false;
    const bytes = Buffer.from('upstream rejected private-key\n' + 'x'.repeat(128 * 1024));
    const response = new Response(new ReadableStream({
      start(controller) { controller.enqueue(bytes); },
      cancel() { cancelled = true; },
    }), { status: 502, headers: withLength ? { 'content-length': String(bytes.length) } : {} });
    await assert.rejects(assertBackendResponse(response, ['private-key']), (error: Error) => {
      assert.match(error.message, /^Image channel HTTP 502: upstream rejected /);
      assert.ok(!error.message.includes('private-key'));
      assert.ok(!error.message.includes('Image exceeds size limit'));
      return true;
    });
    assert.equal(cancelled, true);
  }
});

test('large NovelAI ZIP images decode, persist and produce thumbnails without a byte cap', async () => {
  const bytes = await largeImage(), compressed = deflateRawSync(bytes), name = Buffer.from('image.png');
  const local = Buffer.alloc(30), directory = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(8, 8); local.writeUInt16LE(name.length, 26);
  directory.writeUInt32LE(0x02014b50); directory.writeUInt16LE(8, 10);
  directory.writeUInt32LE(compressed.length, 20); directory.writeUInt32LE(bytes.length, 24); directory.writeUInt16LE(name.length, 28);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(30 + name.length + compressed.length, 16);
  const zip = Buffer.concat([local, name, compressed, directory, name, end]);
  const http = await server((_req, res) => { res.end(zip); });
  const root = await mkdtemp(join(tmpdir(), 'airp-large-render-'));
  try {
    const plan = normalizeImageSettings().nai.plans[0];
    const output = await new NaiBackend({ id: 'large', name: 'NAI', url: http.url, concurrency: 1 }, plan, undefined, 'test-key', new NaiRateLimiter()).generate({ prompt: 'Mira', signal: signal() });
    assert.deepEqual(output.bytes, bytes);
    const store = new GalleryStore(root);
    const record = await store.saveRender({ ...output, characterId: 'character', characterName: 'Mira' });
    assert.equal(record.bytes, bytes.length); assert.equal(record.width, 160); assert.equal(record.height, 90);
    assert.deepEqual(store.readRenderBytes(record.renderId), bytes);
    assert.deepEqual(await inspectRaster(await makeImageThumbnail(output.bytes, 80)), { mediaType: 'image/png', width: 80, height: 45 });
  } finally { await http.close(); await rm(root, { recursive: true, force: true }); }
});

test('large OpenAI and Gemini inline images decode beyond the former JSON response limit', async () => {
  const bytes = await largeImage(), base64 = bytes.toString('base64');
  const http = await server((req, res) => {
    const result = req.url?.includes('generateContent')
      ? { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: base64 } }] } }] }
      : req.url?.includes('chat/completions')
        ? { choices: [{ message: { images: [{ image_url: { url: 'data:image/png;base64,' + base64 } }] } }] }
        : { data: [{ b64_json: base64 }] };
    res.end(JSON.stringify(result));
  });
  try {
    for (const protocol of ['openai-images', 'gemini', 'gemini-chat'] as const) {
      const output = await new OpenAiGeminiBackend({ id: 'large-' + protocol, name: 'large', protocol, baseUrl: http.url, model: 'image', authMode: 'none', width: 1024, height: 1024, promptPresetId: '' }).generate({ prompt: 'Mira', signal: signal() });
      assert.deepEqual(output.bytes, bytes); assert.equal(output.width, 160); assert.equal(output.height, 90);
    }
  } finally { await http.close(); }
});

test('ComfyUI resumed task reads history/view without submitting or uploading again', async () => {
  const bytes = await largeImage(), paths: string[] = [];
  const http = await server((req, res) => {
    paths.push(req.url!); assert.equal(req.method, 'GET');
    if (req.url?.startsWith('/history/')) res.end(JSON.stringify({ remote: { outputs: { '8': { images: [{ filename: 'image.png' }] } } } }));
    else if (req.url?.startsWith('/view?')) res.end(bytes);
    else { res.statusCode = 404; res.end(); }
  });
  try {
    const workflow = structuredClone(normalizeImageSettings().comfyui.workflows[0]);
    const output = await new ComfyUiBackend({ url: http.url, authMode: 'none' }, workflow).resume({ prompt: 'Mira', signal: signal() }, 'remote');
    assert.equal(output.width, 160); assert.equal(output.height, 90); assert.equal(paths.length, 2);
    assert.deepEqual(output.bytes, bytes);
  } finally { await http.close(); }
});
test('absent remote task stays uncertain without a paid POST; unknown placeholders reject before submission', async () => {
  let posts = 0;
  const http = await server((req, res) => { if (req.method === 'POST') posts++; res.end(req.url === '/queue' ? '{"queue_running":[],"queue_pending":[]}' : '{}'); });
  try {
    const workflow = structuredClone(normalizeImageSettings().comfyui.workflows[0]);
    await assert.rejects(new ComfyUiBackend({ url: http.url, authMode: 'none' }, workflow).resume({ prompt: 'scene', signal: signal() }, 'gone'), { code: 'uncertain' });
    assert.equal(posts, 0);
    assert.throws(() => buildCustomComfyPrompt('{"1":{"class_type":"Text","inputs":{"text":"%nl%"}}}', { prompt: 'scene', negative: '', seed: 1, width: 100, height: 100 }), { code: 'invalid_args' });
  } finally { await http.close(); }
});
test('Gemini configured dimensions reach native and chat payloads; prompt punctuation survives', async () => {
  const bytes = await image('png'), requests: JsonObject[] = [];
  const http = await server(async (req, res) => {
    requests.push(await body(req)); res.setHeader('Content-Type', 'application/json');
    res.end(req.url?.includes('generateContent') ? JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { data: bytes.toString('base64') } }] } }] }) : JSON.stringify({ choices: [{ message: { images: [{ image_url: { url: 'data:image/png;base64,' + bytes.toString('base64') } }] } }] }));
  });
  try {
    const channel = { id: 'gemini-native-size', name: 'Gemini', protocol: 'gemini' as const, baseUrl: http.url, model: 'image-model', authMode: 'none' as const, width: 1536, height: 1024, promptPresetId: 'builtin-natural' };
    const prompt = 'Mira looks back, blue eyes, a boat behind her, blue eyes reflected in the water.';
    await new OpenAiGeminiBackend(channel).generate({ prompt, signal: signal() });
    assert.deepEqual(jsonObject(requests[0].generationConfig).imageConfig, { aspectRatio: '3:2', imageSize: '1K' });
    const contents = requests[0].contents; assert.ok(Array.isArray(contents));
    const parts = jsonObject(contents[0]).parts; assert.ok(Array.isArray(parts));
    assert.equal(jsonObject(parts[0]).text, prompt);
    await new OpenAiGeminiBackend({ ...channel, id: 'gemini-chat-size', protocol: 'gemini-chat' }).generate({ prompt, signal: signal() });
    assert.deepEqual(requests[1].image_config, { aspect_ratio: '3:2', image_size: '1K' });
  } finally { await http.close(); }
});
test('NAI reference encodings use cached conditioning field, without resubmitting generation', async () => {
  const bytes = await image('png'), requests: Array<{ path: string | undefined; data: JsonObject }> = [];
  const http = await server(async (req, res) => { requests.push({ path: req.url, data: await body(req) }); res.end(req.url?.endsWith('encode-vibe') ? Buffer.alloc(120, 7) : bytes); });
  try {
    const plan = { ...DEFAULT_IMAGE_SETTINGS.nai.plans[0], model: 'nai-diffusion-4-5-full' };
    let now = 0;
    const limiter = new NaiRateLimiter({ now: () => now, sleep: async ms => { now += ms; }, random: () => 0 });
    await new NaiBackend({ id: 'nai-reference', name: 'NAI', url: http.url, concurrency: 1 }, plan, undefined, 'test-key', limiter).generate({ prompt: 'Mira', referenceImages: [{ bytes, mediaType: 'image/png', name: 'Mira' }], signal: signal() });
    assert.deepEqual(requests.map(item => item.path), ['/ai/encode-vibe', '/ai/generate-image']);
    const parameters = jsonObject(requests[1].data.parameters);
    assert.equal(parameters.reference_image_multiple, undefined);
    const cached = parameters.reference_image_multiple_cached; assert.ok(Array.isArray(cached));
    assert.equal(jsonObject(cached[0]).data, Buffer.alloc(120, 7).toString('base64'));
    const strengths = parameters.reference_strength_multiple; assert.ok(Array.isArray(strengths)); assert.equal(strengths.length, 1);
  } finally { await http.close(); }
});

test('failed native credential clearing is reported rather than leaving an apparently cleared secret', async () => {
  const root = await mkdtemp(join(tmpdir(), 'airp-secret-clear-'));
  try {
    const credentials = new CredentialStore(root);
    credentials.connect({ resolve: async () => ({ value: 'kept-secret', source: 'test' }), set: async () => {}, unset: async () => { throw new Error('vault unavailable'); } });
    await assert.rejects(credentials.deleteSecret('DSH_AIRP_IMAGE_TEST'), /vault unavailable/);
    assert.equal(await credentials.getSecret('DSH_AIRP_IMAGE_TEST'), 'kept-secret');
  } finally { await rm(root, { recursive: true, force: true }); }
});

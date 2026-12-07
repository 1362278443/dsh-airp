import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { once } from 'node:events';
import { deflateRawSync } from 'node:zlib';
import { CredentialStore, imageCredentialRef, redactSecrets } from '../src/host/images/credential-store.js';
import { GalleryStore } from '../src/host/images/gallery-store.js';
import { ReferenceStore } from '../src/host/images/reference-store.js';
import { ImageSettingsStore } from '../src/host/images/settings-store.js';
import { ImageJobManager } from '../src/host/images/job-manager.js';
import { NaiRateLimiter } from '../src/host/images/backends/nai-rate-limit.js';
import { buildNaiPayload, extractNaiZip } from '../src/host/images/backends/nai.js';
import { buildCustomComfyPrompt, buildSimpleComfyPrompt, cancelComfyPrompt } from '../src/host/images/backends/comfyui.js';
import { OpenAiGeminiBackend } from '../src/host/images/backends/openai-gemini.js';
import { detectImageMediaType, fetchRemoteImageSafe, ImageBackendError, requestBackend } from '../src/host/images/backends/types.js';
import { DEFAULT_IMAGE_SETTINGS } from '../src/shared/images/index.js';
import type { GenerationMeta, OpenAiImageChannelConfig } from '../src/shared/images/index.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN2QAAAAASUVORK5CYII=', 'base64');
const meta: GenerationMeta = { backend: 'nai', model: 'nai-diffusion-4-5-full', width: 1, height: 1, prompt: 'Mira, harbor', createdAt: 1 };
const signal = () => new AbortController().signal;
async function fixture() { const root = await mkdtemp(join(tmpdir(), 'airp-images-')); return { root, dispose: () => rm(root, { recursive: true, force: true }) }; }
async function httpFixture(handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>) {
  const server = createServer((req, res) => { Promise.resolve(handler(req, res)).catch(error => { res.statusCode = 500; res.end(String(error)); }); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  return { url: `http://127.0.0.1:${address.port}`, async dispose() { server.closeAllConnections(); const { promise, resolve, reject } = Promise.withResolvers<void>(); server.close(error => error ? reject(error) : resolve()); await promise; } };
}
async function body(req: IncomingMessage): Promise<string> { const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk)); return Buffer.concat(chunks).toString('utf8'); }
function fakeLimiter() {
  let now = 1000;
  const sleeps: number[] = [];
  return { sleeps, limiter: new NaiRateLimiter({ now: () => now, sleep: async ms => { sleeps.push(ms); now += ms; }, random: () => 0 }), advance(ms: number) { now += ms; } };
}

test('NAI 429 cooldown respects Retry-After, minimum interval and endpoint isolation', async () => {
  const f = fakeLimiter(); let attempts = 0;
  const response = await f.limiter.execute('official', 1, signal(), async () => ++attempts === 1 ? new Response('', { status: 429, headers: { 'retry-after': '20' } }) : new Response('ok'));
  assert.equal(response.status, 200); assert.equal(attempts, 2); assert.deepEqual(f.sleeps, [20_000]);
  const isolated = await f.limiter.acquireSlot('relay', 1, signal()); isolated(); assert.deepEqual(f.sleeps, [20_000]);
  const next = await f.limiter.acquireSlot('official', 1, signal()); next(); assert.deepEqual(f.sleeps, [20_000, 1500]);
});
test('NAI cooldown only extends and retries explicit 429/503 at most four times', async () => {
  const f = fakeLimiter(); const until = f.limiter.extendCooldown('a', 30_000); f.advance(1000);
  assert.equal(f.limiter.extendCooldown('a', 100), until);
  let attempts = 0;
  await assert.rejects(f.limiter.execute('a', 1, signal(), async () => { attempts++; return new Response('', { status: 503 }); }), { code: 'rate_limited' });
  assert.equal(attempts, 4);
  let badArgs = 0; const response = await f.limiter.execute('b', 1, signal(), async () => { badArgs++; return new Response('', { status: 400 }); });
  assert.equal(response.status, 400); assert.equal(badArgs, 1);
});
test('NAI timeout or disconnect is uncertain and never resubmits a paid request', async () => {
  const f = fakeLimiter(); let attempts = 0;
  await assert.rejects(f.limiter.execute('a', 1, signal(), async () => { attempts++; throw new DOMException('Timed out', 'TimeoutError'); }), { code: 'uncertain' });
  assert.equal(attempts, 1); assert.deepEqual(f.sleeps, []);
  const release = await f.limiter.acquireSlot('a', 1, signal()); release();
  const http = await httpFixture((_req, _res) => {});
  try { await assert.rejects(requestBackend(http.url, { method: 'POST' }, signal(), [], 5), { code: 'uncertain' }); } finally { await http.dispose(); }
});
test('NAI queued cancellation releases no other job and cancelled waiters do not run', async () => {
  const f = fakeLimiter(), release = await f.limiter.acquireSlot('a', 1, signal()), controller = new AbortController();
  const queued = f.limiter.acquireSlot('a', 1, controller.signal); controller.abort();
  await assert.rejects(queued, { code: 'aborted' }); release(); release();
  const next = await f.limiter.acquireSlot('a', 1, signal()); next();
});
test('secret redaction removes raw, URI/base64 forms, signed URLs and local paths', () => {
  const secret = 'pst-private/+secret';
  const text = `${secret} ${encodeURIComponent(secret)} ${Buffer.from(secret).toString('base64')} ${Buffer.from(secret).toString('base64url')} https://cdn.test/a.png?X-Amz-Signature=abc /home/user/secret.json C:\\Users\\user\\secret.txt file:///tmp/secret.png https://example.test/docs/images`;
  const redacted = redactSecrets(text, [secret]);
  for (const value of [secret, encodeURIComponent(secret), Buffer.from(secret).toString('base64'), 'X-Amz-Signature', '/home/user', 'C:\\Users', 'file:///tmp']) assert.ok(!redacted.includes(value), value);
  assert.ok(redacted.includes('https://example.test/docs/images'));
});
test('credential fallback persists atomically with 0600 and native vault values stay out of disk', async () => {
  const f = await fixture();
  try {
    const store = new CredentialStore(f.root), ref = imageCredentialRef('nai', 'official');
    await store.setSecret(ref, 'fallback-private-key');
    assert.equal((await stat(join(f.root, 'image-secrets.json'))).mode & 0o777, 0o600);
    assert.equal(await new CredentialStore(f.root).getSecret(ref), 'fallback-private-key');
    assert.equal(store.maskSecret('short'), '••••'); assert.equal(store.maskSecret('fallback-private-key'), '••••-key');
    const values = new Map<string, string>();
    store.connect({ async resolve(key) { const value = values.get(key); return value ? { value, source: 'test' } : undefined; }, async set(key, value) { values.set(key, value); }, async unset(key) { values.delete(key); } });
    await store.setSecret(ref, 'native-private-key'); assert.equal(await store.getSecret(ref), 'native-private-key');
    assert.ok(!(await readFile(join(f.root, 'image-secrets.json'), 'utf8')).includes('private-key'));
    await store.deleteSecret(ref); assert.equal(await store.hasSecret(ref), false);
    store.connect({ async resolve() { throw Error('Unavailable'); }, async set() { throw Error('Unavailable'); }, async unset() { throw Error('Unavailable'); } });
    await store.setSecret(ref, 'recoverable-private-key'); assert.equal(await store.getSecret(ref), 'recoverable-private-key');
  } finally { await f.dispose(); }
});
test('settings normalize builtin endpoints, preserve empty secrets, replace keys and enforce CAS', async () => {
  const f = await fixture();
  try {
    const credentials = new CredentialStore(f.root), store = new ImageSettingsStore(f.root, credentials);
    const initial = await store.getRedactedSettings(), ref = imageCredentialRef('nai', 'nai-official');
    initial.data.nai.endpoints = []; initial.data.nai.plans = [];
    initial.data.globalAppearances = { Mira: { name: 'Mira', aliases: ['M'], fields: { hair: 'silver' }, referenceImageIds: ['reference-1'], scope: 'global', enabled: false, locked: true, updatedAt: 1 } };
    const saved = await store.saveSettings(initial, [{ ref, value: 'settings-private-key' }]);
    assert.equal(saved.data.nai.endpoints[0].hasKey, true); assert.ok(saved.data.comfyui.workflows.length); assert.equal(saved.data.nai.plans[0].promptPresetId, ''); assert.equal(saved.data.comfyui.workflows[0].promptPresetId, '');
    const disk = await readFile(join(f.root, 'image-settings.json'), 'utf8'); assert.ok(!disk.includes('settings-private-key')); assert.ok(!disk.includes('keyMask'));
    await assert.rejects(store.saveSettings(initial), { code: 'revision-conflict' });
    const preserved = await store.saveSettings(saved, [{ ref, value: '' }]); assert.equal(await credentials.getSecret(ref), 'settings-private-key');
    const replaced = await store.saveSettings(preserved, [{ ref, value: 'replacement-private-key' }]);
    assert.equal(await credentials.getSecret(ref), 'replacement-private-key');
    replaced.data.promptPrefixPresets = [{ id: 'watercolor', name: '水彩', positivePrefix: 'watercolor', positiveSuffix: 'masterpiece', negativePrefix: 'blurry' }];
    replaced.data.activePromptPrefixPresetId = 'watercolor';
    await store.saveSettings(replaced);
    const reloaded = await new ImageSettingsStore(f.root, credentials).getRedactedSettings();
    assert.deepEqual(reloaded.data.promptPrefixPresets, replaced.data.promptPrefixPresets);
    assert.equal(reloaded.data.activePromptPrefixPresetId, 'watercolor');
    assert.deepEqual(reloaded.data.globalAppearances, initial.data.globalAppearances);
    reloaded.data.globalAppearances.Mira.enabled = true;
    reloaded.data.promptPrefixPresets = [];
    await store.saveSettings(reloaded);
    const withoutPreset = await new ImageSettingsStore(f.root, credentials).getRedactedSettings();
    assert.deepEqual(withoutPreset.data.promptPrefixPresets, []);
    assert.equal(withoutPreset.data.activePromptPrefixPresetId, '');
    assert.equal(withoutPreset.data.globalAppearances.Mira.enabled, true);
    assert.deepEqual(withoutPreset.data.globalAppearances.Mira.referenceImageIds, ['reference-1']);
  } finally { await f.dispose(); }
});
test('GalleryStore saves one file, searches, deletes and tolerates missing render bytes', async () => {
  const f = await fixture();
  try {
    const store = new GalleryStore(f.root), record = await store.saveRender({ bytes: png, mediaType: 'image/png', characterId: 'char-one', characterName: 'Mira', sessionId: 'session-1', meta });
    const path = join(f.root, 'generated-images', 'char-one', record.renderId + '.png');
    assert.equal((await stat(path)).mode & 0o777, 0o600); assert.deepEqual(store.readRenderBytes(record.renderId), png);
    assert.equal(store.listGallery({ query: 'HARBOR' })[0].renderId, record.renderId); assert.equal(store.listGallery({ characterId: 'other' }).length, 0);
    assert.equal(new GalleryStore(f.root).getRenderMeta(record.renderId)?.characterName, 'Mira');
    await rm(path); assert.equal(store.readRenderBytes(record.renderId), null);
    await store.deleteRenders([record.renderId]); assert.equal(store.getRenderMeta(record.renderId), null); assert.equal(store.listGallery().length, 0);
    await assert.rejects(store.saveRender({ bytes: png, mediaType: 'image/png', characterId: '../outside', characterName: '', meta }));
    assert.throws(() => store.readRenderBytes('../outside')); await assert.rejects(store.deleteRenders(['../../outside']));
  } finally { await f.dispose(); }
});
test('ReferenceStore persists global reference names/groups/tags and removes files', async () => {
  const f = await fixture();
  try {
    const store = new ReferenceStore(f.root), entry = await store.saveReference({ bytes: png, mediaType: 'image/png', name: 'Mira outfit', group: 'Harbor', tags: ['blue coat'] });
    assert.equal(entry.width, 1); assert.deepEqual(new ReferenceStore(f.root).readReferenceBytes(entry.id), png);
    assert.equal(store.listReferences({ group: 'Harbor', query: 'BLUE' })[0].id, entry.id); assert.equal(store.listReferences({ group: 'Other' }).length, 0);
    const path = join(f.root, 'image-references', entry.id + '.png'); assert.equal((await stat(path)).mode & 0o777, 0o600);
    await store.deleteReference(entry.id); assert.equal(store.getReference(entry.id), null); assert.equal(store.readReferenceBytes(entry.id), null); await assert.rejects(stat(path), { code: 'ENOENT' });
    assert.throws(() => store.getReference('../outside'));
  } finally { await f.dispose(); }
});
test('ComfyUI cancel deletes queued prompt but interrupts only the matching running prompt', async () => {
  const calls: Array<{ path: string; payload: unknown }> = []; let running = 'someone-else', pending = ['target'];
  const http = await httpFixture(async (req, res) => {
    if (req.method === 'GET') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ queue_running: [[0, running]], queue_pending: pending.map((id, i) => [i, id]) })); }
    else { calls.push({ path: req.url!, payload: JSON.parse(await body(req)) }); res.end(); }
  });
  try {
    assert.equal(await cancelComfyPrompt(http.url, 'target'), 'queued'); assert.deepEqual(calls, [{ path: '/queue', payload: { delete: ['target'] } }]);
    running = 'target'; pending = []; assert.equal(await cancelComfyPrompt(http.url, 'target'), 'running'); assert.deepEqual(calls[1], { path: '/interrupt', payload: { prompt_id: 'target' } });
    assert.equal(await cancelComfyPrompt(http.url, 'absent'), 'missing'); assert.equal(calls.length, 2);
  } finally { await http.dispose(); }
});
test('ComfyUI custom placeholders preserve escaped text and numeric types; simple templates load each family', () => {
  const custom = buildCustomComfyPrompt(JSON.stringify({ '1': { class_type: 'Example', inputs: { text: '%prompt%', negative: 'Avoid %negative_prompt%', seed: '%seed%', width: '%width%', height: '%height%' } } }), { prompt: '"quoted"\nscene', negative: 'blur', seed: 17, width: 832, height: 1216 });
  assert.equal(custom['1'].inputs.text, '"quoted"\nscene'); assert.equal(custom['1'].inputs.seed, 17); assert.equal(custom['1'].inputs.negative, 'Avoid blur');
  const workflow = { id: 'w', name: 'w', mode: 'simple' as const, workflowJson: '', width: 832, height: 1216, promptPresetId: '', simple: { checkpoint: 'sdxl.safetensors', clip: '', vae: '', loras: [], steps: 28, cfg: 5, sampler: 'euler', scheduler: 'normal' } };
  const sdxl = Object.values(buildSimpleComfyPrompt(workflow, { prompt: 'harbor', negative: 'blur', positivePrefix: 'watercolor', positiveSuffix: 'masterpiece', negativePrefix: 'lowres', signal: signal() }));
  assert.ok(sdxl.some(n => n.class_type === 'CheckpointLoaderSimple'));
  assert.ok(sdxl.some(n => n.class_type === 'CLIPTextEncode' && n.inputs.text === 'watercolor, harbor, masterpiece'));
  assert.ok(sdxl.some(n => n.class_type === 'CLIPTextEncode' && n.inputs.text === 'lowres, blur'));
  workflow.simple.checkpoint = 'flux.safetensors'; workflow.simple.clip = 'clip_l.safetensors,t5.safetensors'; workflow.simple.vae = 'ae.safetensors';
  assert.ok(Object.values(buildSimpleComfyPrompt(workflow, { prompt: 'harbor', signal: signal() })).some(n => n.class_type === 'FluxGuidance'));
  workflow.simple.checkpoint = 'anima.safetensors'; workflow.simple.clip = 'qwen.safetensors';
  const anima = Object.values(buildSimpleComfyPrompt(workflow, { prompt: 'harbor', signal: signal() })); assert.ok(anima.some(n => n.class_type === 'UNETLoader')); assert.equal(anima.find(n => n.class_type === 'CLIPLoader')?.inputs.type, 'stable_diffusion');
});
test('NAI Medium enforces official locked parameters and character captions', () => {
  const plan = { ...DEFAULT_IMAGE_SETTINGS.nai.plans[0], model: 'nai-diffusion-5-full-medium', steps: 99, sampler: 'other', cfgRescale: 0.8, noiseSchedule: 'polyexponential', smea: true, smeaDyn: true };
  const payload = buildNaiPayload(plan, { prompt: 'harbor', positivePrefix: 'cinematic', positiveSuffix: 'best quality', negativePrefix: 'global-negative', characters: [{ name: 'Mira', prompt: 'blue hair' }], signal: signal(), seed: 123 });
  assert.equal(payload.parameters.steps, 14); assert.equal(payload.parameters.sampler, 'k_euler_ancestral'); assert.equal(payload.parameters.cfg_rescale, 0); assert.ok(!(payload.parameters.negative_prompt as string).includes('global-negative')); assert.equal(payload.input, 'cinematic, harbor, best quality');
  assert.equal(payload.parameters.noise_schedule, 'karras');
  assert.equal(payload.parameters.sm, false); assert.equal(payload.parameters.sm_dyn, false);
  assert.ok(JSON.stringify(payload.parameters.v4_prompt).includes('blue hair')); assert.equal(payload.parameters.seed, 123);
});
test('NAI applies global positivePrefix, positiveSuffix and prepends negativePrefix before model default negative on non-medium models', () => {
  const plan = { ...DEFAULT_IMAGE_SETTINGS.nai.plans[0], model: 'nai-diffusion-4-5-full' };
  const payload = buildNaiPayload(plan, { prompt: 'harbor', negative: 'fog', positivePrefix: 'cinematic lighting', positiveSuffix: 'masterpiece, best quality', negativePrefix: 'watermark, text', signal: signal() });
  assert.equal(payload.input, 'cinematic lighting, harbor, masterpiece, best quality');
  assert.ok((payload.parameters.negative_prompt as string).startsWith('watermark, text, lowres, artistic error'));
  assert.ok((payload.parameters.negative_prompt as string).endsWith(', fog'));
  const fallback = buildNaiPayload(plan, { prompt: 'harbor', signal: signal() });
  assert.ok(fallback.input.endsWith('location, very aesthetic, masterpiece, no text'));
});
test('NAI model families honor selected samplers, schedules and supported SMEA modes', () => {
  for (const model of ['nai-diffusion-5-curated', 'nai-diffusion-5-full', 'nai-diffusion-4-5-full', 'nai-diffusion-4-full', 'nai-diffusion-3', 'nai-diffusion-furry-3']) {
    const plan = { ...DEFAULT_IMAGE_SETTINGS.nai.plans[0], model, sampler: 'k_dpmpp_2m', noiseSchedule: 'polyexponential', smea: true, smeaDyn: true };
    const payload = buildNaiPayload(plan, { prompt: 'harbor', signal: signal() });
    assert.equal(payload.parameters.sampler, 'k_dpmpp_2m');
    assert.equal(payload.parameters.noise_schedule, model.startsWith('nai-diffusion-5-') ? 'karras' : 'polyexponential');
    assert.equal(payload.parameters.sm, model === 'nai-diffusion-3' || model === 'nai-diffusion-furry-3');
    assert.equal(payload.parameters.sm_dyn, payload.parameters.sm);
  }
});
test('NAI V3 DDIM has no configurable schedule or SMEA', () => {
  const plan = { ...DEFAULT_IMAGE_SETTINGS.nai.plans[0], model: 'nai-diffusion-3', sampler: 'ddim_v3', noiseSchedule: 'polyexponential', smea: true, smeaDyn: true };
  const payload = buildNaiPayload(plan, { prompt: 'harbor', signal: signal() });
  assert.equal(payload.parameters.sampler, 'ddim_v3');
  assert.equal('noise_schedule' in payload.parameters, false);
  assert.equal(payload.parameters.sm, false); assert.equal(payload.parameters.sm_dyn, false);
});
test('NAI extracts deflated ZIP image using central-directory sizes and rejects malformed archives', () => {
  const compressed = deflateRawSync(png), name = Buffer.from('image.png'), local = Buffer.alloc(30), directory = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(8, 8); local.writeUInt16LE(name.length, 26);
  directory.writeUInt32LE(0x02014b50); directory.writeUInt16LE(8, 10); directory.writeUInt32LE(compressed.length, 20); directory.writeUInt32LE(png.length, 24); directory.writeUInt16LE(name.length, 28);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(30 + name.length + compressed.length, 16);
  assert.deepEqual(extractNaiZip(Buffer.concat([local, name, compressed, directory, name, end])), png);
  assert.throws(() => extractNaiZip(Buffer.from('not a zip')), { code: 'backend_error' });
});
test('remote image downloads omit authentication and reject redirects and invalid magic', async () => {
  const http = await httpFixture((req, res) => {
    assert.equal(req.headers.authorization, undefined);
    if (req.url === '/redirect') { res.statusCode = 302; res.setHeader('location', '/image'); res.end(); }
    else res.end(req.url === '/invalid' ? 'not image' : png);
  });
  try {
    assert.deepEqual(Buffer.from((await fetchRemoteImageSafe(http.url.replace('http://', 'http://user:password@') + '/image', signal())).bytes), png);
    await assert.rejects(fetchRemoteImageSafe(http.url + '/redirect', signal()), { code: 'uncertain' });
    await assert.rejects(fetchRemoteImageSafe(http.url + '/invalid', signal()), { code: 'backend_error' });
    assert.equal(detectImageMediaType(png), 'image/png'); assert.equal(detectImageMediaType(Buffer.from('GIF89a')), 'image/gif'); assert.equal(detectImageMediaType(Buffer.from([255, 216, 255])), 'image/jpeg'); assert.equal(detectImageMediaType(Buffer.from('RIFF0000WEBP')), 'image/webp');
  } finally { await http.dispose(); }
});
test('OpenAI Images and Gemini native/chat accept reference images and decode real image bytes', async () => {
  const requests: Array<{ path: string; type: string; body: string }> = [];
  const http = await httpFixture(async (req, res) => {
    requests.push({ path: req.url!, type: String(req.headers['content-type']), body: await body(req) });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(req.url!.includes('generateContent') ? { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: png.toString('base64') } }] } }] } : req.url!.includes('chat/completions') ? { choices: [{ message: { images: [{ image_url: { url: 'data:image/png;base64,' + png.toString('base64') } }] } }] } : { data: [{ b64_json: png.toString('base64') }] }));
  });
  try {
    const channel: OpenAiImageChannelConfig = { id: 'test', name: 'test', protocol: 'openai-images', baseUrl: http.url, model: 'image-model', authMode: 'bearer', quality: 'high', width: 1024, height: 1024, promptPresetId: '' };
    const input = { prompt: 'harbor', negative: 'blur', positivePrefix: 'oil painting', positiveSuffix: 'museum quality', negativePrefix: 'watermark', referenceImages: [{ bytes: png, mediaType: 'image/png', name: 'ref.png' }], signal: signal() };
    const output = await new OpenAiGeminiBackend(channel, 'private-key').generate(input); assert.deepEqual(output.bytes, png); assert.equal(output.width, 1);
    assert.equal(requests[0].path, '/images/edits'); assert.ok(requests[0].type.startsWith('multipart/form-data')); assert.ok(requests[0].body.includes('name="quality"\r\n\r\nhigh')); assert.match(requests[0].body, /oil painting\r?\nharbor\r?\nmuseum quality/); assert.ok(requests[0].body.includes('Avoid: watermark, blur'));
    await new OpenAiGeminiBackend({ ...channel, protocol: 'gemini', authMode: 'x-goog-api-key' }, 'private-key').generate(input); const gemini = JSON.parse(requests[1].body); assert.equal(gemini.contents[0].parts[1].inlineData.data, png.toString('base64')); assert.ok(String(gemini.contents[0].parts[0].text).includes('oil painting\nharbor\nmuseum quality'));
    await new OpenAiGeminiBackend({ ...channel, protocol: 'gemini-chat' }, 'private-key').generate(input); assert.equal(requests[2].path, '/chat/completions'); assert.ok(JSON.parse(requests[2].body).messages[0].content[1].image_url.url.startsWith('data:image/png;base64,'));
  } finally { await http.dispose(); }
});
test('job token guard prevents obsolete completion and cancellation scopes by session', () => {
  const manager = new ImageJobManager(), status = { key: 'slot', kind: 'slot' as const, sessionId: 's1', messageId: 'm', candidateId: 'c', phase: 'queued' as const };
  const first = manager.startJob(status), second = manager.startJob(status); assert.equal(first.signal.aborted, true); assert.equal(manager.isCurrent('slot', first.token), false);
  manager.finishJob('slot', first.token); assert.equal(manager.isCurrent('slot', second.token), true);
  manager.startJob({ ...status, key: 'plan', kind: 'plan', sessionId: 's2' }); manager.cancelSession('s1'); assert.equal(second.signal.aborted, true); assert.deepEqual(manager.listJobs().map(j => j.key), ['plan']);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { EventEmitter, once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AttachmentId } from '@deepseek-ai/dsh-attachment';
import { ToolCallId } from '@deepseek-ai/dsh-llm';
import { Storage } from '../src/host/storage/storage.js';
import { contentHash } from '../src/host/storage/file-json.js';
import { inspectRaster } from '../src/host/images/raster.js';
import type { AppearanceLayers, ImageRuntimeStatus, ImageStreamEvent, RpcOperations } from '../src/shared/core/protocol.js';
import { validateRpcRequest } from '../src/shared/core/protocol.js';
import { ImageService, type ImageRpcRequest } from '../src/host/images/service.js';
import { Routes } from '../src/host/bridge/routes.js';
import { HostNativeBridge } from '../src/host/bridge/native-bridge.js';
import { ModelBridge } from '../src/host/generation/model-bridge.js';
import { selectedCandidate } from '../src/shared/core/message.js';
import { defaultView } from '../src/host/runtime/sessions.js';
import { validateIllustrationSlot, validateCharAppearanceFloorDelta } from '../src/shared/images/index.js';
import type { IllustrationSlot, ImageSettingsData } from '../src/shared/images/index.js';
import { deriveAppearances } from '../src/shared/images/index.js';
import { CompatRunner } from '../src/host/runtime/compat-runner.js';
import type { CompatOperation, CompileInput, CompileResult } from '../src/shared/core/compat.js';
import { jsonObject, type EvaluationStamp } from '../src/shared/core/model.js';
import { Generation } from '../src/host/generation/generation.js';
import { fixture as spresetFixture, toolCode } from './helpers/spreset-fixture.js';
import type { AuxiliaryCompletionInput } from '../src/host/images/planner.js';
import { nativeGeneration } from './helpers/native-generation.js';
import { settlementFixture } from './helpers/generation-settlement.js';
import { ImageController } from '../src/client/images/image-controller.js';
import { imageCredentialRef } from '../src/host/images/credential-store.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN2QAAAAASUVORK5CYII=', 'base64');
const signal = () => new AbortController().signal;
async function endpoint() {
  const requests: Array<Record<string, unknown>> = [], events = new EventEmitter();
  let gate: PromiseWithResolvers<void> | undefined;
  const server = createServer(async (req, res) => {
    const parts: Buffer[] = []; for await (const part of req) parts.push(Buffer.from(part));
    requests.push(JSON.parse(Buffer.concat(parts).toString())); events.emit('request-received');
    await gate?.promise;
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  return {
    url: `http://127.0.0.1:${address.port}`, requests,
    delay() { gate = Promise.withResolvers<void>(); },
    release() { gate?.resolve(); gate = undefined; },
    async waitForRequests(count: number, images: ImageService) {
      const controller = new AbortController();
      try {
        await Promise.race([
          (async () => { while (requests.length < count) await once(events, 'request-received', { signal: controller.signal }); })(),
          images.idle().then(() => { assert.ok(requests.length >= count, 'image operation ended before sending its expected local request'); }),
        ]);
      } finally { controller.abort(); }
    },
    async close() { gate?.resolve(); server.closeAllConnections(); const closed = once(server, 'close'); server.close(); await closed; },
  };
}
const serviceStorage = new WeakMap<ImageService, Storage>();
const imagePresetPrompts = [
  { identifier: 'rules', name: 'Rules', role: 'system', content: 'Illustrate story scenes.' },
  { identifier: 'charDescription', name: '角色描述', role: 'system', marker: true },
  { identifier: 'worldInfoBefore', name: '角色定义前世界书', role: 'system', marker: true },
  { identifier: 'imageAppearances', name: '角色形象档案', role: 'user', marker: true },
  { identifier: 'chatHistory', name: '聊天历史', role: 'system', marker: true },
  { identifier: 'target-story', name: '目标剧情正文', role: 'user', content: '{{#isBackgroundPlan}}<目标剧情正文>\n{{story}}\n</目标剧情正文>{{/isBackgroundPlan}}{{#isRewrite}}<目标剧情正文>\n{{story}}\n</目标剧情正文>\n<当前配图提示词>\n{{slot}}\n</当前配图提示词>{{/isRewrite}}' },
  { identifier: 'image-instruction', name: '生图补充要求', role: 'user', content: '{{#instruction}}<本次生图补充要求>\n{{instruction}}\n</本次生图补充要求>{{/instruction}}' },
  { identifier: 'image-constraints', name: '生图运行约束', role: 'system', content: '<生图运行约束>\n{{#isBackgroundPlan}}本次需要成功提交 {{targetImageCount}} 次 generate_image 调用。{{/isBackgroundPlan}}{{#isForeground}}本次最多生成 {{targetImageCount}} 张图片。{{/isForeground}}{{#isRewrite}}本次只重写 {{targetImageCount}} 张配图提示词。{{/isRewrite}}\n</生图运行约束>' },
];
async function createImagePreset(
  storage: Storage,
  name = 'Image Planner Preset',
  prompts = imagePresetPrompts,
  auxiliaryWorldbookIds: string[] = [],
) {
  return storage.createAsset('preset', name, {
    data: {
      new_chat_prompt: '',
      prompts,
      prompt_order: [{ character_id: 100001, order: prompts.map(entry => ({ identifier: entry.identifier, enabled: true })) }],
    },
    bindings: { primaryWorldbookId: null, auxiliaryWorldbookIds, personaWorldbookId: null, selectedOrder: null, unresolved: [], importedWorldbookIds: [] },
  });
}
function createImageService(storage: Storage, runner: CompatRunner, options: Omit<ConstructorParameters<typeof ImageService>[1], 'compilePrompt'>) {
  const service = new ImageService(storage, {
    ...options,
    compilePrompt: (input: CompileInput, stamp: EvaluationStamp, abort: AbortSignal) => runner.run<CompileResult>('compile', input, stamp, abort),
  });
  serviceStorage.set(service, storage);
  return service;
}
async function configure(images: ImageService, url: string, patch: Partial<ImageSettingsData> = {}, presetId?: string) {
  const storage = serviceStorage.get(images)!;
  const current = await images.settings.getRedactedSettings();
  const channelId = current.data.onlineChannels.find(channel => channel.baseUrl === url)?.id ?? randomUUID();
  const resolvedPresetId = presetId ?? storage.listAssets('preset').find(asset => asset.name === 'Image Planner Preset')?.id ?? (await createImagePreset(storage)).id;
  await images.settings.saveSettings({ ...current, data: { ...current.data, enabled: true, autoMode: 'off', activeBackend: 'openai-images', activeOnlineChannelId: channelId, onlineChannels: [{ id: channelId, name: 'Local', protocol: 'openai-images', baseUrl: url, model: 'local-image', authMode: 'none', width: 512, height: 768, quality: 'low', promptPresetId: resolvedPresetId }], ...patch } });
}
function slots(storage: Storage, target: { sessionId: string; messageId: string; candidateId: string }): IllustrationSlot[] {
  const message = storage.getMessage(target.sessionId, target.messageId);
  const value = message.role === 'assistant' ? message.candidates.find(candidate => candidate.id === target.candidateId)?.extra?.airpImages : undefined;
  return Array.isArray(value) ? value.map(item => validateIllustrationSlot(item)) : [];
}
async function fixture(plan: (input: AuxiliaryCompletionInput) => Promise<string> = async () => '') {
  const f = await nativeGeneration(async function* () { yield { type: 'finish', reason: { kind: 'stop' } }; }, undefined, { registerBridge: false });
  const images = createImageService(f.storage, f.runner, { completeAuxiliary: plan, listAvailableModels: async () => [], defaultSelection: () => f.view.session.model, onSessionMutated: () => {} });
  const messageId = randomUUID(), candidateId = randomUUID(), sessionId = f.view.session.id;
  f.storage.insertMessage(sessionId, { id: messageId, sessionId, position: 0, revision: 1, role: 'assistant', speaker: 'Mira', candidates: [{ id: candidateId, text: 'Mira opens the door.\n\nShe walks into the garden.', stateAfter: { values: { affinity: 20, nullable: null } }, worldInfoTiming: {}, source: 'model', createdAt: 1 }], selectedCandidateId: candidateId });
  return { ...f, images, target: { sessionId, messageId, candidateId }, close: async () => { await images.close(); await f.close(); } };
}

test('background quota continues after reasoning and appearance then stops the model before queued images finish', { timeout: 10_000 }, async testContext => {
  const http = await endpoint(); http.delay();
  let readPastTarget = false, stoppedRequest = false, planningSignal: AbortSignal | undefined;
  const f = await nativeGeneration(async function* (options, round) {
    if (round === 1) {
      yield { type: 'reasoning-delta', index: 0, text: 'Choose illustrations after updating appearance.' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    } else if (round === 2) {
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: ToolCallId('quota-appearance'), name: 'update_character_appearance', arguments: JSON.stringify({ op: 'new', name: 'Mira', fields: { hair: 'silver' } }) } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    } else if (round === 3) {
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: ToolCallId('quota-first'), name: 'generate_image', arguments: JSON.stringify({ prompt: 'silver hair at the door', paragraph: 'P1' }) } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    } else if (round === 4) {
      try {
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: ToolCallId('quota-second'), name: 'generate_image', arguments: JSON.stringify({ prompt: 'silver hair in the garden', paragraph: 'P2' }) } };
        readPastTarget = true;
        yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: ToolCallId('quota-too-late'), name: 'update_character_appearance', arguments: JSON.stringify({ op: 'set', name: 'Mira', fields: { eyes: 'late update' } }) } };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } finally { stoppedRequest = options.signal!.aborted; }
    } else yield { type: 'finish', reason: { kind: 'stop' } };
  }, undefined, { registerBridge: false });
  const models = new ModelBridge(f.ctx);
  const images = createImageService(f.storage, f.runner, { completeAuxiliary: input => { planningSignal = input.signal; return models.completeAuxiliary(input); }, listAvailableModels: async () => [], defaultSelection: () => f.view.session.model, onSessionMutated: () => {} });
  const target = { sessionId: f.view.session.id, messageId: randomUUID(), candidateId: randomUUID() };
  f.storage.insertMessage(target.sessionId, { id: target.messageId, sessionId: target.sessionId, position: 0, revision: 1, role: 'assistant', speaker: 'Mira', selectedCandidateId: target.candidateId, candidates: [{ id: target.candidateId, text: 'Mira opens the door.\n\nMira walks into the garden.', stateAfter: { values: { affinity: 20, nullable: null } }, worldInfoTiming: {}, source: 'model', createdAt: 1 }] });
  const completed = Promise.withResolvers<RpcOperations['image.runtimeStatus']['result']['planResults'][number]>();
  const unsubscribe = images.subscribe(target.sessionId, event => { if (event.type === 'plan-result' && event.result.messageId === target.messageId) completed.resolve(event.result); });
  const onAbort = () => { http.release(); completed.reject(testContext.signal.reason); };
  testContext.signal.addEventListener('abort', onAbort, { once: true });
  try {
    await configure(images, http.url, { targetImageCount: 2 });
    await images.handle({ op: 'image.planMessage', ...target }, signal());
    const result = await completed.promise;
    assert.equal(result.outcome, 'planned');
    assert.equal(result.slotIds.length, 2); assert.equal(result.targetImageCount, 2);
    assert.equal(f.requests.length, 4); assert.equal(readPastTarget, false); assert.equal(stoppedRequest, true);
    assert.equal(planningSignal!.aborted, false);
    assert.deepEqual(slots(f.storage, target).map(slot => slot.status), ['pending', 'pending']);
    const layers = await images.handle({ op: 'image.listAppearances', sessionId: target.sessionId }, signal()) as AppearanceLayers;
    const appearance = deriveAppearances(layers.global, layers.baseline, layers.deltas.map(value => value.delta)).Mira;
    assert.equal(appearance.fields.hair, 'silver'); assert.equal(appearance.fields.eyes, undefined);
    await http.waitForRequests(1, images);
    http.release(); await images.idle();
    assert.deepEqual(slots(f.storage, target).map(slot => slot.status), ['ready', 'ready']);
    assert.equal(http.requests.length, 2);
  } finally { testContext.signal.removeEventListener('abort', onAbort); unsubscribe(); http.release(); await images.close(); await f.close(); await http.close(); }
});

for (const mode of ['manual', 'background'] as const) for (const count of [0, 2]) test(`${mode} accepts ${count} streamed tool calls and permits bounded manual replan`, async () => {
  const http = await endpoint(); let calls = 0;
  const f = await fixture(async input => { calls++; for (let index = 0; index < count; index++) await input.onToolCall?.('generate_image', { prompt: 'garden ' + calls + index, paragraph: 'P' + (index + 1) }); return ''; });
  try {
    await configure(f.images, http.url, { targetImageCount: 2, autoMode: mode === 'background' ? 'background' : 'off' });
    if (mode === 'background') await f.images.onCandidateSettled(f.target.sessionId, f.target.messageId, f.target.candidateId);
    else await f.images.handle({ op: 'image.planMessage', ...f.target }, signal());
    await f.images.idle();
    assert.equal(slots(f.storage, f.target).length, count);
    assert.equal(http.requests.length, count);
    const runtime = await f.images.handle({ op: 'image.runtimeStatus', sessionId: f.target.sessionId }, signal()) as ImageRuntimeStatus;
    const result = runtime.planResults.find(value => value.messageId === f.target.messageId)!;
    assert.equal(result.outcome, count === 2 ? 'planned' : 'error');
    assert.equal(result.targetImageCount, 2);
    if (count) {
      const old = slots(f.storage, f.target).map(slot => slot.currentRenderId);
      http.delay(); await f.images.handle({ op: 'image.planMessage', ...f.target, instruction: 'Reselect scenes' }, signal());
      await http.waitForRequests(count + 1, f.images);
      assert.deepEqual(slots(f.storage, f.target).map(slot => slot.currentRenderId), old);
      http.release(); await f.images.idle();
      assert.equal(slots(f.storage, f.target).length, count);
      assert.equal(http.requests.length, count * 2);
      const record = slots(f.storage, f.target)[0].renders.at(-1)!;
      assert.equal(record.mediaType, 'image/png'); assert.equal(record.width, 1); assert.equal(record.height, 1); assert.equal(record.bytes, png.length);
      assert.equal(http.requests[0].size, '512x768');
    }
  } finally { await f.close(); await http.close(); }
});

for (const mode of ['manual', 'background'] as const) test(`${mode} invalid paragraph produces bounded terminal error without a paid request`, async () => {
  const http = await endpoint(), f = await fixture(async input => { await input.onToolCall?.('generate_image', { prompt: 'garden', paragraph: 'P9' }); return ''; });
  try {
    await configure(f.images, http.url, { autoMode: mode === 'background' ? 'background' : 'off' });
    if (mode === 'background') await f.images.onCandidateSettled(f.target.sessionId, f.target.messageId, f.target.candidateId);
    else await f.images.handle({ op: 'image.planMessage', ...f.target }, signal());
    await f.images.idle();
    const runtime = await f.images.handle({ op: 'image.runtimeStatus', sessionId: f.target.sessionId }, signal()) as ImageRuntimeStatus;
    assert.match(runtime.planResults.at(-1)!.error!, /段落/); assert.equal(http.requests.length, 0);
  } finally { await f.close(); await http.close(); }
});

test('foreground admission is queued immediately; late completion cannot replace edited prompt or deleted slot', async () => {
  const http = await endpoint(), f = await fixture();
  try {
    await configure(f.images, http.url, { autoMode: 'foreground' }); http.delay();
    const admitted = await f.images.admitForegroundGenerateImage(f.target.sessionId, f.target.messageId, f.target.candidateId, 0, 'Mira opens the door.', { prompt: 'original' });
    assert.equal(admitted.status, 'queued'); await http.waitForRequests(1, f.images);
    const target = { ...f.target, slotId: admitted.slotId };
    await f.images.handle({ op: 'image.updateSlotPrompt', ...target, prompt: 'edited' }, signal());
    http.release(); await f.images.idle();
    assert.equal(slots(f.storage, f.target)[0].prompt, 'edited'); assert.equal(slots(f.storage, f.target)[0].currentRenderId, null);
    http.delay(); await f.images.handle({ op: 'image.generateSlot', ...target }, signal()); await http.waitForRequests(2, f.images);
    await f.images.handle({ op: 'image.deleteSlot', ...target }, signal()); http.release();
    await f.images.idle(); assert.deepEqual(slots(f.storage, f.target), []);
  } finally { await f.close(); await http.close(); }
});

test('foreground accepts one image per reply and rejects a concurrent second call before charging', async () => {
  const http = await endpoint(), f = await fixture();
  try {
    await configure(f.images, http.url, { autoMode: 'foreground', targetImageCount: 8 });
    http.delay();
    const results = await Promise.allSettled([
      f.images.admitForegroundGenerateImage(f.target.sessionId, f.target.messageId, f.target.candidateId, 0, 'Mira opens the door.', { prompt: 'door' }),
      f.images.admitForegroundGenerateImage(f.target.sessionId, f.target.messageId, f.target.candidateId, 1, 'She walks into the garden.', { prompt: 'garden' }),
    ]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    const rejected = results.find(result => result.status === 'rejected');
    assert.ok(rejected && rejected.status === 'rejected');
    assert.match(rejected.reason.message, /前台每条回复最多生成 1 张配图/);
    await http.waitForRequests(1, f.images);
    assert.equal(slots(f.storage, f.target).length, 1);
    http.release(); await f.images.idle();
    assert.equal(http.requests.length, 1);
    assert.equal(slots(f.storage, f.target)[0].status, 'ready');

    const next = { sessionId: f.target.sessionId, messageId: randomUUID(), candidateId: randomUUID() };
    f.storage.insertMessage(next.sessionId, {
      id: next.messageId, sessionId: next.sessionId, position: 1, revision: 1, role: 'assistant', speaker: 'Mira', selectedCandidateId: next.candidateId,
      candidates: [{ id: next.candidateId, text: 'Mira sits in the garden.', stateAfter: { values: { affinity: 20, nullable: null } }, worldInfoTiming: {}, source: 'model', createdAt: 2 }],
    });
    await f.images.admitForegroundGenerateImage(next.sessionId, next.messageId, next.candidateId, 0, 'Mira sits in the garden.', { prompt: 'sitting' });
    await f.images.idle();
    assert.equal(slots(f.storage, next).length, 1);
    assert.equal(slots(f.storage, next)[0].status, 'ready');
    assert.equal(http.requests.length, 2);
  } finally { http.release(); await f.close(); await http.close(); }
});

test('background events are candidate-version idempotent; off does not auto-plan', async () => {
  const http = await endpoint(); let plans = 0;
  const f = await fixture(async input => { plans++; await input.onToolCall?.('generate_image', { prompt: 'garden', paragraph: 'P1' }); return ''; });
  try {
    await configure(f.images, http.url);
    await f.images.onCandidateSettled(f.target.sessionId, f.target.messageId, f.target.candidateId); assert.equal(plans, 0);
    await configure(f.images, http.url, { autoMode: 'background' });
    await Promise.all([f.images.onCandidateSettled(f.target.sessionId, f.target.messageId, f.target.candidateId), f.images.onCandidateSettled(f.target.sessionId, f.target.messageId, f.target.candidateId)]);
    await f.images.idle(); assert.equal(plans, 1); assert.equal(http.requests.length, 1);
  } finally { await f.close(); await http.close(); }
});

test('image-only update during primary turn preserves strict story checkpoint settlement', async () => {
  const f = await settlementFixture('candidate');
  try {
    f.run.working.save(() => { f.run.working.checkpoint.body.text = 'accepted'; f.run.working.checkpoint.body.finalized = true; });
    const previous = f.run.attempt.startedRevision;
    f.storage.updateCandidateImageExtra(f.view.session.id, f.priorId, f.priorCandidateId, extra => ({ ...extra, airpImages: [] }));
    assert.equal(f.storage.getAttempt(f.view.session.id)!.startedRevision, previous + 1);
    await f.generation.settle(f.run.attempt, f.event(), 'completed');
    assert.equal(f.storage.getAttempt(f.view.session.id)!.status, 'completed'); assert.equal(selectedCandidate(f.storage.getLastMessage(f.view.session.id)!).text, 'accepted');
  } finally { await f.close(); }
});

test('manual baseline edits and promotion remove obsolete floor deltas while preserving locks', async () => {
  const f = await fixture();
  try {
    f.storage.updateCandidateImageExtra(f.target.sessionId, f.target.messageId, f.target.candidateId, extra => ({ ...extra, airpCharChanges: { v: 1, ops: [{ op: 'new', name: 'Mira', fields: { hair: 'black' }, createdAt: 1 }, { op: 'set', name: 'Mira', fields: { hair: 'red' }, createdAt: 2 }] } }));
    await f.images.handle({ op: 'image.saveAppearance', sessionId: f.target.sessionId, entry: { name: 'Mira', fields: { hair: 'blue' }, scope: 'session', updatedAt: 1 } }, signal());
    let layers = await f.images.handle({ op: 'image.listAppearances', sessionId: f.target.sessionId }, signal()) as AppearanceLayers;
    assert.equal(layers.baseline.entries.Mira.fields.hair, 'blue'); assert.deepEqual(layers.deltas, []);
    assert.equal(Object.hasOwn(selectedCandidate(f.storage.getMessage(f.target.sessionId, f.target.messageId)).extra!, 'airpCharChanges'), false);
    await f.images.handle({ op: 'image.promoteAppearance', sessionId: f.target.sessionId, name: 'Mira' }, signal());
    layers = await f.images.handle({ op: 'image.listAppearances', sessionId: f.target.sessionId }, signal()) as AppearanceLayers;
    assert.equal(layers.global.Mira.locked, true); assert.equal(layers.baseline.entries.Mira, undefined);
  } finally { await f.close(); }
});

for (const kind of ['persisted', 'live'] as const) for (const action of ['rollback', 'save', 'promote'] as const) test(`appearance ${action} removes empty ${kind} records while retaining other metadata and operations`, async () => {
  const f = await settlementFixture();
  const images = createImageService(f.storage, f.runner, { completeAuxiliary: async () => '', listAvailableModels: async () => [], defaultSelection: () => f.view.session.model, onSessionMutated: () => {} });
  try {
    const sessionId = f.view.session.id;
    const target = { sessionId, messageId: kind === 'live' ? randomUUID() : f.priorId, candidateId: kind === 'live' ? randomUUID() : f.priorCandidateId };
    const current = await images.settings.getRedactedSettings();
    await images.settings.saveSettings({ ...current, data: { ...current.data, enabled: true, autoMode: 'foreground' } });
    f.storage.updateSessionCharTags(sessionId, { v: 1, entries: {
      Mira: { name: 'Mira', fields: { hair: 'black' }, scope: 'session', locked: false, updatedAt: 1 },
      Bob: { name: 'Bob', fields: { outfit: 'blue coat' }, scope: 'session', locked: false, updatedAt: 1 },
    } });
    f.run.working.save(() => {
      f.run.working.checkpoint.body.text = 'accepted';
      f.run.working.checkpoint.body.finalized = true;
      if (kind === 'live') f.run.working.checkpoint.settlement = { messageId: target.messageId, candidateId: target.candidateId, status: 'completed', committed: false };
    });
    const preserved = { airpImages: [], otherMetadata: { value: 'keep' } };
    if (kind === 'live') {
      const attempt = f.storage.getAttempt(sessionId)!;
      attempt.execution!.foregroundImageExtra = preserved;
      f.storage.saveAttempt(attempt);
    } else f.storage.updateCandidateImageExtra(sessionId, target.messageId, target.candidateId, () => preserved);
    const readExtra = () => jsonObject(kind === 'live' ? f.storage.getAttempt(sessionId)!.execution!.foregroundImageExtra : selectedCandidate(f.storage.getMessage(sessionId, target.messageId)).extra);
    await images.admitForegroundAppearance(target, { op: 'set', name: 'Mira', fields: { hair: 'red' } });
    await images.admitForegroundAppearance(target, { op: 'set', name: 'Bob', fields: { outfit: 'white coat' } });
    const remove = async (name: string) => {
      if (action === 'rollback') await images.handle({ op: 'image.rollbackAppearance', ...target, opIndex: 0 }, signal());
      else if (action === 'save') await images.handle({ op: 'image.saveAppearance', sessionId, entry: { name, fields: { hair: 'manual' }, scope: 'session', updatedAt: 2 } }, signal());
      else await images.handle({ op: 'image.promoteAppearance', sessionId, name }, signal());
    };
    await remove('Mira');
    const partial = readExtra();
    assert.deepEqual(validateCharAppearanceFloorDelta(partial.airpCharChanges).ops.map(op => ({ name: op.name, fields: op.fields })), [{ name: 'Bob', fields: { outfit: 'white coat' } }]);
    assert.deepEqual(partial.airpImages, preserved.airpImages);
    assert.deepEqual(partial.otherMetadata, preserved.otherMetadata);
    await remove('Bob');
    assert.equal(Object.hasOwn(readExtra(), 'airpCharChanges'), false);
    assert.deepEqual(readExtra(), preserved);
    await f.generation.settle(f.run.attempt, f.event(), 'completed');
    if (kind === 'live') assert.deepEqual(selectedCandidate(f.storage.getLastMessage(sessionId)!).extra, preserved);
    if (action === 'save') {
      const layers = await images.handle({ op: 'image.listAppearances', sessionId }, signal()) as AppearanceLayers;
      assert.equal(layers.baseline.entries.Mira.fields.hair, 'manual');
      assert.equal(layers.baseline.entries.Bob.fields.hair, 'manual');
    }
    if (action === 'promote') assert.equal((await images.settings.getRedactedSettings()).data.globalAppearances.Bob.locked, true);
  } finally { await images.close(); await f.close(); }
});

test('reference extraction uses genuine attachment and returns only declared draft fields', async () => {
  const f = await fixture(); let captured: AuxiliaryCompletionInput | undefined;
  const images = createImageService(f.storage, f.runner, {
    completeAuxiliary: async input => { captured = input; return JSON.stringify({ hair: 'silver' }); },
    saveAttachmentImage: async input => {
      const raster = await inspectRaster(input.data), attachmentId = AttachmentId(contentHash(input.data));
      await writeFile(join(f.storage.root, attachmentId + '.png'), input.data, { mode: 0o600 });
      assert.equal(raster.mediaType, 'image/png');
      return { attachmentId, mediaType: 'image/png' as const, width: raster.width, height: raster.height, bytes: input.data.byteLength, name: input.name };
    },
    listAvailableModels: async () => [], defaultSelection: () => f.view.session.model, onSessionMutated: () => {},
  });
  try {
    const reference = await images.references.saveReference({ name: 'Mira', group: '', tags: [], bytes: png, mediaType: 'image/png' });
    const result = await images.handle({ op: 'image.extractAppearanceFromReference', referenceId: reference.id }, signal()) as RpcOperations['image.extractAppearanceFromReference']['result'];
    assert.deepEqual(result.fields, { hair: 'silver' }); assert.equal(Object.hasOwn(result.fields, 'nl'), false);
    const content = captured!.messages[0].content; assert.ok(Array.isArray(content));
    const image = content[1]; assert.equal(image.type, 'image');
    if (image.type === 'image') assert.deepEqual(await readFile(join(f.storage.root, image.attachment.attachmentId + '.png')), png);
    const layers = await images.handle({ op: 'image.listAppearances', sessionId: f.target.sessionId }, signal()) as AppearanceLayers;
    assert.deepEqual(layers.baseline.entries, {});
  } finally { await images.close(); await f.close(); }
});

test('native foreground tools survive mode changes and multiple native steps while paid HTTP remains asynchronous', async () => {
  const http = await endpoint(); http.delay();
  const secondStep = Promise.withResolvers<void>(), finishStory = Promise.withResolvers<void>();
  const f = await nativeGeneration(async function* (_options, index) {
    if (index === 1) {
      yield { type: 'text-delta', index: 0, text: 'Mira opens the door.' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Mira opens the door.' } };
      yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: ToolCallId('appearance-new'), name: 'update_character_appearance', arguments: JSON.stringify({ op: 'new', name: 'Mira', fields: { hair: 'silver' } }) } };
      yield { type: 'block-end', index: 2, block: { type: 'tool-call', id: ToolCallId('appearance-set'), name: 'update_character_appearance', arguments: JSON.stringify({ op: 'set', name: 'Mira', fields: { outfit: 'coat' } }) } };
      yield { type: 'block-end', index: 3, block: { type: 'tool-call', id: ToolCallId('draw'), name: 'generate_image', arguments: JSON.stringify({ prompt: 'door scene' }) } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    } else { if (index === 2) { secondStep.resolve(); await finishStory.promise; } yield { type: 'block-end', index: 0, block: { type: 'text', text: 'She continues walking.' } }; yield { type: 'finish', reason: { kind: 'stop' } }; }
  }, undefined, { registerBridge: false });
  const models = new ModelBridge(f.ctx);
  let bridge: HostNativeBridge;
  let images!: ImageService;
  const generation = new Generation(f.storage, f.runner, models, f.sessions, undefined, sessionId => images.foregroundPromptContext(sessionId));
  images = createImageService(f.storage, f.runner, { completeAuxiliary: input => models.completeAuxiliary(input), listAvailableModels: async () => [], defaultSelection: () => f.view.session.model, onSessionMutated: sessionId => bridge.sync(sessionId) });
  bridge = new HostNativeBridge(f.ctx, f.storage, f.sessions, generation, images);
  try {
    const mainPreset = await createImagePreset(f.storage, 'Ordinary Foreground Macros', [
      { identifier: 'my-image-rules', name: 'Image rules', role: 'system', content: '{{#isForeground}}FOREGROUND={{task}};LIMIT={{targetImageCount}};NEG={{supportsNegative}};STORY={{story}}{{/isForeground}}' },
      { identifier: 'chatHistory', name: 'History', role: 'system', marker: true },
    ]);
    const coreSettings = f.storage.getSettings();
    await f.storage.saveSettings(coreSettings.revision, coreSettings.contentHash, { ...coreSettings.data, defaultPresetId: mainPreset.id });
    await configure(images, http.url, { autoMode: 'off' }); await bridge.register();
    await configure(images, http.url, { autoMode: 'foreground' });
    const submitted = bridge.submit({ sessionId: f.view.session.id, expectedRevision: f.storage.getSession(f.view.session.id).revision, requestId: randomUUID(), action: 'normal', input: 'Begin', view: defaultView() }, async () => {}, signal());
    await Promise.race([secondStep.promise, submitted.then(() => { throw Error('foreground turn ended before continuing after the queued tool'); })]);
    const runtime = await images.handle({ op: 'image.runtimeStatus', sessionId: f.view.session.id }, signal()) as ImageRuntimeStatus;
    assert.equal(f.storage.getAttempt(f.view.session.id)!.status, 'running');
    const live = runtime.slots.find(value => value.slots.length > 0);
    assert.ok(live, JSON.stringify(f.agent.session.snapshotEvents().filter(event => event.type === 'tool/result')));
    assert.equal(live.sessionRevision, f.storage.getSession(f.view.session.id).revision); assert.equal(live.slots[0].status, 'pending');
    assert.equal(f.storage.getMessagesForPrompt(f.view.session.id).some(message => message.id === live.messageId), false, 'live image target is not a fake persisted message');
    finishStory.resolve(); await submitted;
    assert.equal(f.storage.getAttempt(f.view.session.id)!.status, 'completed'); assert.equal(f.requests.length, 2);
    assert.match(JSON.stringify(f.requests[0].messages), /FOREGROUND=foreground;LIMIT=1;NEG=false;STORY=/);
    assert.ok(f.requests.every(request => request.tools?.some(tool => tool.name === 'generate_image')));
    const generateTool = f.requests[0].tools!.find(tool => tool.name === 'generate_image')!;
    assert.doesNotMatch(generateTool.description, /Appearance library|Illustrate story scenes/);
    assert.deepEqual(Object.keys(generateTool.parameters.properties as object).sort(), ['prompt']);
    assert.deepEqual(generateTool.parameters.required, ['prompt']);
    const candidate = selectedCandidate(f.storage.getLastMessage(f.view.session.id)!);
    assert.match(candidate.text, /continues/); assert.equal(validateIllustrationSlot((candidate.extra!.airpImages as unknown[])[0]).status, 'pending');
    http.release(); await images.idle();
    assert.equal(validateIllustrationSlot((selectedCandidate(f.storage.getLastMessage(f.view.session.id)!).extra!.airpImages as unknown[])[0]).status, 'ready');
    const appearances = await images.handle({ op: 'image.listAppearances', sessionId: f.view.session.id }, signal()) as AppearanceLayers;
    assert.equal(deriveAppearances(appearances.global, appearances.baseline, appearances.deltas.map(value => value.delta)).Mira.fields.outfit, 'coat');
    assert.equal(deriveAppearances(appearances.global, appearances.baseline, appearances.deltas.map(value => value.delta)).Mira.fields.hair, 'silver');
    await configure(images, http.url, { autoMode: 'off' });
    await bridge.submit({ sessionId: f.view.session.id, expectedRevision: f.storage.getSession(f.view.session.id).revision, requestId: randomUUID(), action: 'normal', input: 'Continue', view: defaultView() }, async () => {}, signal());
    assert.equal(f.requests[2].tools?.some(tool => tool.name === 'generate_image' || tool.name === 'update_character_appearance'), false);
    assert.doesNotMatch(JSON.stringify(f.requests[2].messages), /FOREGROUND=|\{\{isForeground\}\}/);
  } finally { finishStory.resolve(); http.release(); await images.close(); await bridge.close(); await f.close(); await http.close(); }
});

test('a genuine concurrent session edit remains stale after an image-only update', async () => {
  const f = await settlementFixture('candidate');
  try {
    const session = f.storage.getSession(f.view.session.id), fence = f.run.attempt.startedRevision;
    session.metadata.title = 'user edit';
    f.storage.saveSession(session.id, session.revision, session, { allowActiveAttempt: true });
    f.storage.updateCandidateImageExtra(session.id, f.priorId, f.priorCandidateId, extra => ({ ...extra, airpImages: [] }));
    assert.equal(f.storage.getAttempt(session.id)!.startedRevision, fence);
    await assert.rejects(f.generation.settle(f.run.attempt, f.event(), 'completed'), { code: 'storage-error' });
    assert.equal(f.storage.getSession(session.id).metadata.title, 'user edit');
  } finally { await f.close(); }
});

test('candidate switching isolates completed images and deleting a candidate rejects late ownership', async () => {
  const http = await endpoint(), f = await fixture(async input => { await input.onToolCall?.('generate_image', { prompt: 'door', paragraph: 'P1' }); return ''; });
  try {
    await configure(f.images, http.url); http.delay();
    await f.images.handle({ op: 'image.planMessage', ...f.target }, signal()); await http.waitForRequests(1, f.images);
    const message = f.storage.getMessage(f.target.sessionId, f.target.messageId); assert.equal(message.role, 'assistant');
    if (message.role !== 'assistant') return;
    const alternate = { ...message.candidates[0], id: randomUUID(), text: 'Alternate story', extra: undefined };
    message.candidates.push(alternate); message.selectedCandidateId = alternate.id;
    f.storage.saveMessage(message.sessionId, message.revision, message);
    http.release(); await f.images.idle();
    assert.equal(slots(f.storage, f.target)[0].status, 'ready');
    assert.deepEqual(slots(f.storage, { ...f.target, candidateId: alternate.id }), []);
    http.delay(); await f.images.handle({ op: 'image.planMessage', ...f.target, candidateId: alternate.id }, signal()); await http.waitForRequests(2, f.images);
    const latest = f.storage.getMessage(f.target.sessionId, f.target.messageId); assert.equal(latest.role, 'assistant');
    if (latest.role === 'assistant') { latest.candidates = latest.candidates.filter(candidate => candidate.id !== alternate.id); latest.selectedCandidateId = f.target.candidateId; f.storage.saveMessage(latest.sessionId, latest.revision, latest); }
    http.release(); await f.images.idle();
    assert.equal(f.images.gallery.listGallery({}).length, 1, 'deleted candidate cannot receive the new render; old disk image remains');
    assert.equal(selectedCandidate(f.storage.getMessage(f.target.sessionId, f.target.messageId)).id, f.target.candidateId);
  } finally { http.release(); await f.close(); await http.close(); }
});

test('forks share a single disk render; only gallery deletion removes it and missing slots regenerate', async () => {
  const http = await endpoint(), f = await fixture(async input => { await input.onToolCall?.('generate_image', { prompt: 'garden', paragraph: 'P2' }); return ''; });
  try {
    await configure(f.images, http.url); await f.images.handle({ op: 'image.planMessage', ...f.target }, signal()); await f.images.idle();
    const slot = slots(f.storage, f.target)[0], renderId = slot.currentRenderId!;
    const fork = f.storage.forkSessionAtMessage({ sessionId: f.target.sessionId, expectedRevision: f.storage.getSession(f.target.sessionId).revision, messageId: f.target.messageId });
    const forkMessage = f.storage.getLastMessage(fork.id)!;
    const forkTarget = { sessionId: fork.id, messageId: forkMessage.id, candidateId: selectedCandidate(forkMessage).id, slotId: slot.id };
    const gallery = await f.images.handle({ op: 'image.listGallery', sessionId: fork.id }, signal()) as RpcOperations['image.listGallery']['result'];
    assert.deepEqual(gallery.renders.map(render => render.renderId), [renderId]);
    await f.images.handle({ op: 'image.deleteSlot', ...f.target, slotId: slot.id }, signal()); assert.ok(f.images.gallery.getRenderMeta(renderId));
    await f.images.handle({ op: 'image.deleteGalleryRenders', renderIds: [renderId] }, signal()); assert.equal(f.images.gallery.getRenderMeta(renderId), null);
    assert.equal(slots(f.storage, forkTarget)[0].currentRenderId, renderId, 'chat only keeps its reference');
    await f.images.handle({ op: 'image.generateSlot', ...forkTarget }, signal()); await f.images.idle();
    assert.notEqual(slots(f.storage, forkTarget)[0].currentRenderId, renderId); assert.equal(slots(f.storage, forkTarget)[0].status, 'ready');
  } finally { await f.close(); await http.close(); }
});

test('appearance chronology follows selected candidates and global locks with explicit session override', async () => {
  const f = await fixture();
  try {
    const current = await f.images.settings.getRedactedSettings();
    const global = { name: 'Mira', fields: { hair: 'black' }, scope: 'global' as const, enabled: true, locked: true, updatedAt: 1 };
    await f.images.settings.saveSettings({ ...current, data: { ...current.data, enabled: true, autoMode: 'foreground', globalAppearances: { Mira: global } } });
    await f.images.admitForegroundAppearance(f.target, { op: 'set', name: 'Mira', fields: { hair: 'red' } });
    const lockedLayers = await f.images.handle({ op: 'image.listAppearances', sessionId: f.target.sessionId }, signal()) as AppearanceLayers;
    assert.equal(lockedLayers.deltas.length, 0, 'AI cannot append a change to a frozen global entry');
    await assert.rejects(f.images.admitForegroundAppearance(f.target, { op: 'set', name: 'Unknown', fields: { hair: 'red' } }), /不存在/);
    const message = f.storage.getMessage(f.target.sessionId, f.target.messageId); assert.equal(message.role, 'assistant');
    if (message.role !== 'assistant') return;
    message.candidates[0].extra = { airpCharChanges: { v: 1, ops: [{ op: 'set', name: 'Mira', fields: { hair: 'red' }, createdAt: 2 }] } };
    const alternate = { ...message.candidates[0], id: randomUUID(), extra: { airpCharChanges: { v: 1, ops: [{ op: 'set', name: 'Mira', fields: { hair: 'silver' }, createdAt: 3 }] } } };
    message.candidates.push(alternate); f.storage.saveMessage(message.sessionId, message.revision, message);
    let layers = await f.images.handle({ op: 'image.listAppearances', sessionId: f.target.sessionId }, signal()) as AppearanceLayers;
    assert.equal(deriveAppearances(layers.global, layers.baseline, layers.deltas.map(value => value.delta)).Mira.fields.hair, 'black');
    f.storage.updateSessionCharTags(f.target.sessionId, { v: 1, entries: { Mira: { ...global, scope: 'session', locked: false, fields: { hair: 'blue' } } } });
    layers = await f.images.handle({ op: 'image.listAppearances', sessionId: f.target.sessionId }, signal()) as AppearanceLayers;
    assert.equal(deriveAppearances(layers.global, layers.baseline, layers.deltas.map(value => value.delta)).Mira.fields.hair, 'red');
    const latest = f.storage.getMessage(f.target.sessionId, f.target.messageId); if (latest.role === 'assistant') { latest.selectedCandidateId = alternate.id; f.storage.saveMessage(latest.sessionId, latest.revision, latest); }
    layers = await f.images.handle({ op: 'image.listAppearances', sessionId: f.target.sessionId }, signal()) as AppearanceLayers;
    assert.equal(deriveAppearances(layers.global, layers.baseline, layers.deltas.map(value => value.delta)).Mira.fields.hair, 'silver');
  } finally { await f.close(); }
});

test('global appearance toggles persist and filter planner, rewrite, foreground and reference inputs', async () => {
  const bodies: string[] = [];
  const server = createServer(async (req, res) => {
    const parts: Buffer[] = []; for await (const part of req) parts.push(Buffer.from(part));
    bodies.push(Buffer.concat(parts).toString('latin1'));
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const captured: AuxiliaryCompletionInput[] = [];
  const f = await fixture(async input => {
    captured.push(input);
    await input.onToolCall?.('generate_image', { prompt: 'scene ' + captured.length, ...(input.purpose === 'dsh-airp-image-plan' ? { paragraph: 'P1' } : {}) });
    return '';
  });
  try {
    await configure(f.images, `http://127.0.0.1:${address.port}`, { autoMode: 'foreground' });
    const activeRef = await f.images.references.saveReference({ name: 'active.png', group: '', tags: [], bytes: png, mediaType: 'image/png' });
    const disabledRef = await f.images.references.saveReference({ name: 'disabled.png', group: '', tags: [], bytes: png, mediaType: 'image/png' });
    const active = { name: 'Mira', fields: { hair: 'ACTIVE_GLOBAL_HAIR' }, referenceImageIds: [activeRef.id], scope: 'global' as const, enabled: true, updatedAt: 1 };
    const disabled = { name: 'Luna', fields: { hair: 'DISABLED_GLOBAL_HAIR' }, referenceImageIds: [disabledRef.id], scope: 'global' as const, enabled: false, updatedAt: 1 };
    for (const entry of [active, disabled]) await f.images.handle(validateRpcRequest({ op: 'image.saveAppearance', entry }) as Parameters<ImageService['handle']>[0], signal());
    const message = f.storage.getMessage(f.target.sessionId, f.target.messageId);
    if (message.role !== 'assistant') throw new Error('expected assistant');
    message.candidates[0].text = 'Mira meets Luna.'; f.storage.saveMessage(message.sessionId, message.revision, message);
    await f.images.handle({ op: 'image.planMessage', ...f.target }, signal()); await f.images.idle();
    assert.equal(slots(f.storage, f.target)[0].status, 'ready');
    assert.match(JSON.stringify(captured[0].messages), /ACTIVE_GLOBAL_HAIR/);
    assert.doesNotMatch(JSON.stringify(captured[0].messages), /DISABLED_GLOBAL_HAIR/);
    assert.match(bodies[0], /active\.png/); assert.doesNotMatch(bodies[0], /disabled\.png/);

    await f.images.handle(validateRpcRequest({ op: 'image.saveAppearance', entry: { ...active, enabled: false } }) as Parameters<ImageService['handle']>[0], signal());
    assert.equal((await f.images.foregroundPromptContext(f.target.sessionId))!.dynamicMarkers!.imageAppearances, '');
    assert.equal((await f.images.foregroundPromptContext(randomUUID()))!.dynamicMarkers!.imageAppearances, '');
    await f.images.handle({ op: 'image.planMessage', ...f.target }, signal()); await f.images.idle();
    assert.equal(slots(f.storage, f.target)[0].status, 'ready');
    assert.doesNotMatch(JSON.stringify(captured[1].messages), /ACTIVE_GLOBAL_HAIR|DISABLED_GLOBAL_HAIR/);
    assert.doesNotMatch(bodies[1], /active\.png|disabled\.png/);
    await f.images.handle({ op: 'image.rewriteSlotPrompt', ...f.target, slotId: slots(f.storage, f.target)[0].id }, signal());
    assert.equal(captured[2].purpose, 'dsh-airp-image-rewrite');
    assert.doesNotMatch(JSON.stringify(captured[2].messages), /ACTIVE_GLOBAL_HAIR|DISABLED_GLOBAL_HAIR/);
    const persisted = JSON.parse(await readFile(join(f.storage.root, 'image-settings.json'), 'utf8'));
    assert.equal(persisted.data.globalAppearances.Mira.enabled, false);
    assert.equal(persisted.data.globalAppearances.Luna.enabled, false);
    assert.deepEqual(persisted.data.globalAppearances.Mira.referenceImageIds, [activeRef.id]);

    await f.images.handle({ op: 'image.saveAppearance', entry: active }, signal());
    assert.match((await f.images.foregroundPromptContext(f.target.sessionId))!.dynamicMarkers!.imageAppearances, /ACTIVE_GLOBAL_HAIR/);
    await f.images.handle({ op: 'image.saveAppearance', entry: { ...active, enabled: false } }, signal());
    await f.images.handle({ op: 'image.saveAppearance', sessionId: f.target.sessionId, entry: { name: 'Mira', fields: { hair: 'SESSION_HAIR' }, scope: 'session', updatedAt: 1 } }, signal());
    await f.images.admitForegroundAppearance(f.target, { op: 'set', name: 'Mira', fields: { outfit: 'SESSION_COAT' } });
    const markers = (await f.images.foregroundPromptContext(f.target.sessionId))!.dynamicMarkers!.imageAppearances;
    assert.match(markers, /SESSION_HAIR.*SESSION_COAT/); assert.doesNotMatch(markers, /ACTIVE_GLOBAL_HAIR|DISABLED_GLOBAL_HAIR/);
    await f.images.handle({ op: 'image.promoteAppearance', sessionId: f.target.sessionId, name: 'Mira' }, signal());
    assert.equal((await f.images.settings.getRedactedSettings()).data.globalAppearances.Mira.enabled, true);
  } finally { await f.close(); server.closeAllConnections(); const closed = once(server, 'close'); server.close(); await closed; }
});

test('SPreset VM-only write and image completion during its paused final worker settle together', async () => {
  class PausedOutput extends CompatRunner {
    readonly reached = Promise.withResolvers<void>();
    readonly release = Promise.withResolvers<void>();
    override async run<T>(op: CompatOperation, input: unknown, stamp: EvaluationStamp, abort?: AbortSignal): Promise<T> {
      if (op === 'output' && input && typeof input === 'object' && 'final' in input && input.final === true) { this.reached.resolve(); await this.release.promise; }
      return super.run<T>(op, input, stamp, abort);
    }
  }
  const runner = new PausedOutput(), http = await endpoint();
  const f = await nativeGeneration(async function* (_options, index) {
    if (index === 1) yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: ToolCallId('body'), name: 'soliumbra_reply', arguments: JSON.stringify({ text: 'Rain falls.' }) } };
    else yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: ToolCallId('finish'), name: 'finish_turn', arguments: '{}' } };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  }, runner);
  const images = createImageService(f.storage, f.runner, { completeAuxiliary: async input => { await input.onToolCall?.('generate_image', { prompt: 'prior scene', paragraph: 'P1' }); return ''; }, listAvailableModels: async () => [], defaultSelection: () => f.view.session.model, onSessionMutated: sessionId => f.bridge.sync(sessionId) });
  try {
    const preset = f.storage.getAsset(f.storage.getSettings().data.defaultPresetId!, 'preset');
    const data = spresetFixture({ ToolBindings: { rule: { enabled: true, valid: true, code: toolCode.replace('name: "reply"', 'name: "soliumbra_reply"') } }, OutputPreprocessing: { enabled: true, consumeToolCalls: true, bodyToolNames: ['soliumbra_reply'], toolCallFormatter: { enabled: true, script: '({calls})=>calls.map(call=>call.arguments.text).join("")' }, script: `async ({buffer,final})=>{ if(final){ const s=await airp.variables.get({target:{type:'session'}}); const u=await airp.variables.update({target:{type:'session'},expectedRevision:s.revision,operations:[{op:'replace',path:'affinity',value:77}]}); if(u.failed.length) throw Error(u.failed[0].reason); } return {output:final?buffer:'',hold:final?'':buffer}; }` } }).preset.data;
    await f.storage.saveAsset(preset.id, preset.revision, preset.contentHash, preset.name, { data, bindings: { ...preset.bindings, selectedOrder: null } });
    const target = { sessionId: f.view.session.id, messageId: randomUUID(), candidateId: randomUUID() };
    f.storage.insertMessage(target.sessionId, { id: target.messageId, sessionId: target.sessionId, position: 0, revision: 1, role: 'assistant', speaker: 'Mira', selectedCandidateId: target.candidateId, candidates: [{ id: target.candidateId, text: 'Prior scene.', source: 'model', createdAt: 1, stateAfter: { values: { affinity: 20, nullable: null } }, worldInfoTiming: {} }] });
    await configure(images, http.url);
    const submitted = f.bridge.submit({ sessionId: target.sessionId, expectedRevision: f.storage.getSession(target.sessionId).revision, requestId: randomUUID(), action: 'normal', input: 'Begin', view: defaultView() }, async () => {}, signal());
    await Promise.race([runner.reached.promise, submitted.then(() => { throw Error('SPreset turn ended before its final worker'); })]);
    const before = f.storage.getAttempt(target.sessionId)!.startedRevision;
    await images.handle({ op: 'image.planMessage', ...target }, signal()); await images.idle();
    assert.ok(f.storage.getAttempt(target.sessionId)!.startedRevision > before); assert.equal(slots(f.storage, target)[0].status, 'ready');
    runner.release.resolve(); await submitted;
    const attempt = f.storage.getAttempt(target.sessionId)!;
    assert.equal(attempt.status, 'completed', attempt.error?.message); assert.equal(selectedCandidate(f.storage.getLastMessage(target.sessionId)!).stateAfter.values.affinity, 77);
    assert.equal(f.storage.getSession(target.sessionId).activeAttemptId, null);
  } finally { runner.release.resolve(); await images.close(); await f.close(); await http.close(); }
});

test('empty floors and missing channels never issue a planning model request', async () => {
  let calls = 0; const f = await fixture(async () => { calls++; return ''; });
  try {
    const message = f.storage.getMessage(f.target.sessionId, f.target.messageId); assert.equal(message.role, 'assistant');
    if (message.role !== 'assistant') return;
    message.candidates[0].text = ''; f.storage.saveMessage(message.sessionId, message.revision, message);
    await f.images.handle({ op: 'image.planMessage', ...f.target }, signal()); await f.images.idle(); assert.equal(calls, 0);
    const latest = f.storage.getMessage(f.target.sessionId, f.target.messageId); if (latest.role === 'assistant') { latest.candidates[0].text = 'Story.'; f.storage.saveMessage(latest.sessionId, latest.revision, latest); }
    const settings = await f.images.settings.getRedactedSettings();
    await f.images.settings.saveSettings({ ...settings, data: { ...settings.data, activeBackend: 'openai-images', onlineChannels: [], activeOnlineChannelId: '' } });
    await assert.rejects(f.images.handle({ op: 'image.planMessage', ...f.target }, signal()), /渠道/); assert.equal(calls, 0);
  } finally { await f.close(); }
});

test('restart queries a persisted remote task without POST and marks an unresumable pending slot uncertain', async () => {
  const requests: Array<{ method: string; url: string }> = [];
  const server = createServer((req, res) => {
    requests.push({ method: req.method!, url: req.url! });
    if (req.url!.startsWith('/view?')) { res.setHeader('Content-Type', 'image/png'); res.end(png); }
    else { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ remote: { status: { completed: true }, outputs: { save: { images: [{ filename: 'done.png' }] } } } })); }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const f = await fixture(); let resumed: ImageService | undefined;
  try {
    const current = await f.images.settings.getRedactedSettings();
    const imagePreset = await createImagePreset(f.storage, 'Recovery Preset');
    const workflow = { id: 'resume', name: 'Recovered workflow', mode: 'custom' as const, workflowJson: JSON.stringify({ '1': { class_type: 'SaveImage', inputs: {} } }), width: 512, height: 768, promptPresetId: imagePreset.id, simple: { checkpoint: '', vae: '', clip: '', loras: [], steps: 20, cfg: 7, sampler: 'euler', scheduler: 'normal' } };
    const settings = { ...current.data, activeBackend: 'comfyui' as const, comfyui: { ...current.data.comfyui, url: `http://127.0.0.1:${address.port}`, authMode: 'none' as const, workflows: [workflow], activeWorkflowId: workflow.id } };
    await f.images.settings.saveSettings({ ...current, data: settings });
    const slot: IllustrationSlot = { id: randomUUID(), prompt: 'remote scene', anchorText: 'door', paragraphIndex: 0, status: 'pending', currentRenderId: null, renders: [] };
    const interrupted = { ...slot, id: randomUUID(), prompt: 'unknown task' };
    f.storage.updateCandidateImageExtra(f.target.sessionId, f.target.messageId, f.target.candidateId, extra => ({ ...extra, airpImages: [slot, interrupted] }));
    const key = JSON.stringify([f.target.sessionId, f.target.messageId, f.target.candidateId, slot.id]);
    await writeFile(join(f.storage.root, 'image-tasks.json'), JSON.stringify({ v: 1, tasks: { [key]: { target: { ...f.target, slotId: slot.id }, settings, promptHash: contentHash(JSON.stringify({ prompt: slot.prompt })), remoteTaskId: 'remote' } } }), { mode: 0o600 });
    resumed = createImageService(f.storage, f.runner, { completeAuxiliary: async () => { throw Error('recovery cannot plan'); }, listAvailableModels: async () => [], defaultSelection: () => f.view.session.model, onSessionMutated: () => {} });
    await resumed.initialize(); await resumed.idle();
    const result = slots(f.storage, f.target);
    assert.equal(result[0].status, 'ready'); assert.equal(result[1].status, 'uncertain'); assert.match(result[1].error!, /中断/);
    assert.deepEqual(requests.map(request => request.method), ['GET', 'GET']);
    assert.ok(requests[0].url.startsWith('/history/remote')); assert.ok(requests[1].url.startsWith('/view?'));
    const journal = JSON.parse(await readFile(join(f.storage.root, 'image-tasks.json'), 'utf8')) as { tasks: Record<string, unknown> };
    assert.deepEqual(journal.tasks, {});
  } finally { await resumed?.close(); await f.close(); server.closeAllConnections(); const closed = once(server, 'close'); server.close(); await closed; }
});

test('restart discards a task whose session was deleted without touching its remote backend', async () => {
  const f = await fixture(); let resumed: ImageService | undefined;
  try {
    const settings = (await f.images.settings.getRedactedSettings()).data, slotId = randomUUID();
    const key = JSON.stringify([f.target.sessionId, f.target.messageId, f.target.candidateId, slotId]);
    await writeFile(join(f.storage.root, 'image-tasks.json'), JSON.stringify({ v: 1, tasks: { [key]: { target: { ...f.target, slotId }, settings, promptHash: 'hash', remoteTaskId: 'do-not-contact' } } }), { mode: 0o600 });
    f.storage.deleteSession(f.target.sessionId, f.storage.getSession(f.target.sessionId).revision);
    resumed = createImageService(f.storage, f.runner, { completeAuxiliary: async () => { throw Error('deleted sessions cannot plan'); }, listAvailableModels: async () => [], defaultSelection: () => f.view.session.model, onSessionMutated: () => { throw Error('deleted sessions cannot wake'); } });
    await resumed.initialize(); await resumed.idle(); assert.deepEqual(f.storage.listSessions(), []);
    const journal = JSON.parse(await readFile(join(f.storage.root, 'image-tasks.json'), 'utf8')) as { tasks: Record<string, unknown> }; assert.deepEqual(journal.tasks, {});
  } finally { await resumed?.close(); await f.close(); }
});

test('Comfy catalog RPC reads local model choices without invoking either model', async () => {
  let requests = 0;
  const server = createServer((_req, res) => { requests++; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ CheckpointLoaderSimple: { input: { required: { ckpt_name: [['classic']] } } }, UNETLoader: { input: { required: { unet_name: [['flux']] } } }, VAELoader: { input: { required: { vae_name: [['vae']] } } }, CLIPLoader: { input: { required: { clip_name: [['clip']] } } }, LoraLoader: { input: { required: { lora_name: [['lora']] } } }, KSampler: { input: { required: { sampler_name: [['euler']], scheduler: [['normal']] } } } })); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); const address = server.address(); assert.ok(address && typeof address !== 'string');
  const f = await fixture(async () => { throw Error('catalog cannot call planner'); });
  try {
    const current = await f.images.settings.getRedactedSettings(); await f.images.settings.saveSettings({ ...current, data: { ...current.data, comfyui: { ...current.data.comfyui, url: `http://127.0.0.1:${address.port}`, authMode: 'none' } } });
    const catalog = await f.images.handle({ op: 'image.comfyCatalog' }, signal()) as RpcOperations['image.comfyCatalog']['result'];
    assert.deepEqual(catalog.options, { checkpoints: ['classic', 'flux'], vaes: ['vae'], clips: ['clip'], loras: ['lora'], samplers: ['euler'], schedulers: ['normal'] }); assert.equal(requests, 1);
  } finally { await f.close(); server.closeAllConnections(); const closed = once(server, 'close'); server.close(); await closed; }
});

test('background settlement starts after commit, excludes foreground tools, and deduplicates terminal callbacks', async () => {
  const http = await endpoint(), hooked = Promise.withResolvers<void>(); let plans = 0;
  const f = await nativeGeneration(async function* () { yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Mira opens the door.' } }; yield { type: 'finish', reason: { kind: 'stop' } }; }, undefined, { registerBridge: false });
  const models = new ModelBridge(f.ctx); let images: ImageService, bridge: HostNativeBridge;
  const generation = new Generation(f.storage, f.runner, models, f.sessions, (sessionId, messageId, candidateId) => { const operation = images.onCandidateSettled(sessionId, messageId, candidateId); void operation.then(() => hooked.resolve(), error => hooked.reject(error)); return operation; });
  images = createImageService(f.storage, f.runner, { completeAuxiliary: async input => { plans++; assert.equal(f.storage.getAttempt(f.view.session.id)!.status, 'completed'); await input.onToolCall?.('generate_image', { prompt: 'door scene', paragraph: 'P1' }); return ''; }, listAvailableModels: async () => [], defaultSelection: () => f.view.session.model, onSessionMutated: sessionId => bridge.sync(sessionId) });
  bridge = new HostNativeBridge(f.ctx, f.storage, f.sessions, generation, images);
  try {
    await configure(images, http.url, { autoMode: 'background' }); await bridge.register();
    await bridge.submit({ sessionId: f.view.session.id, expectedRevision: f.storage.getSession(f.view.session.id).revision, requestId: randomUUID(), action: 'normal', input: 'Begin', view: defaultView() }, async () => {}, signal());
    await hooked.promise; await images.idle();
    const message = f.storage.getLastMessage(f.view.session.id)!, candidate = selectedCandidate(message);
    assert.equal(candidate.text, 'Mira opens the door.'); assert.equal(slots(f.storage, { sessionId: f.view.session.id, messageId: message.id, candidateId: candidate.id })[0].status, 'ready');
    assert.equal(f.requests[0].tools?.some(tool => tool.name === 'generate_image'), false);
    await generation.settleGeneration(f.storage.getAttempt(f.view.session.id)!.id, 'completed'); await images.idle(); assert.equal(plans, 1); assert.equal(http.requests.length, 1);
  } finally { await images.close(); await bridge.close(); await generation.close(); await f.close(); await http.close(); }
});

test('planner compiles the bound AIRP preset with dynamic markers, excludes card scripts, respects prior N AI floors, and never auto-pads missing markers', async () => {
  let captured: AuxiliaryCompletionInput | undefined;
  const http = await endpoint();
  const f = await fixture(async input => { captured = input; return ''; });
  try {
    const sessionId = f.target.sessionId;
    const initial = f.storage.getMessage(sessionId, f.target.messageId); if (initial.role === 'assistant') { initial.candidates[0].text = 'Old floor outside window'; f.storage.saveMessage(initial.sessionId, initial.revision, initial); }
    f.storage.insertMessage(sessionId, { id: randomUUID(), sessionId, position: 1, revision: 1, role: 'user', speaker: 'User', text: 'Old intervening input' });
    const priorId = randomUUID(), priorCandidateId = randomUUID();
    f.storage.insertMessage(sessionId, { id: priorId, sessionId, position: 2, revision: 1, role: 'assistant', speaker: 'Mira', selectedCandidateId: priorCandidateId, candidates: [{ id: priorCandidateId, text: 'Exactly one prior AI floor', source: 'model', createdAt: 1, stateAfter: { values: { affinity: 20, nullable: null } }, worldInfoTiming: {} }] });
    f.storage.insertMessage(sessionId, { id: randomUUID(), sessionId, position: 3, revision: 1, role: 'user', speaker: 'User', text: 'Recent intervening input' });
    const target = { sessionId, messageId: randomUUID(), candidateId: randomUUID() };
    f.storage.insertMessage(sessionId, { id: target.messageId, sessionId, position: 4, revision: 1, role: 'assistant', speaker: 'Mira', selectedCandidateId: target.candidateId, candidates: [{ id: target.candidateId, text: 'Current scene', source: 'model', createdAt: 1, stateAfter: { values: { affinity: 20, nullable: null } }, worldInfoTiming: {} }] });
    const character = f.storage.getAsset(f.view.session.characterId!, 'character');
    await f.storage.saveAsset(character.id, character.revision, character.contentHash, character.name, { data: { ...character.data, data: { ...(character.data.data as Record<string, unknown>), description: 'Declared card description', extensions: { script: 'DO_NOT_SEND_CARD_SCRIPTS' } } }, bindings: character.bindings });
    await f.images.handle({ op: 'image.saveAppearance', sessionId, entry: { name: 'Mira', fields: { hair: 'silver' }, scope: 'session', updatedAt: 1 } }, signal());
    const dedicatedPreset = await createImagePreset(f.storage, 'Dedicated Image Preset');
    await configure(f.images, http.url, { autoMode: 'foreground', recentAiFloors: 1 }, dedicatedPreset.id);
    await f.images.handle({ op: 'image.planMessage', ...target, instruction: 'Focus on eyes' }, signal()); await f.images.idle();
    assert.equal(captured!.system, undefined);
    const text = JSON.stringify(captured!.messages);
    assert.match(text, /Illustrate story scenes/); assert.match(text, /Declared card description/);
    assert.match(text, /Mira.*silver/); assert.match(text, /Exactly one prior AI floor/); assert.match(text, /Recent intervening input/);
    assert.match(text, /Current scene⟦P1⟧/); assert.match(text, /Focus on eyes/);
    assert.match(text, /<角色形象档案>/); assert.match(text, /<目标剧情正文>/); assert.match(text, /<本次生图补充要求>/); assert.match(text, /<生图运行约束>/);
    assert.doesNotMatch(text, /Old floor outside window|Old intervening input|DO_NOT_SEND_CARD_SCRIPTS/);

    const fgContext = await f.images.foregroundPromptContext(sessionId);
    assert.match(fgContext!.dynamicMarkers!.imageAppearances, /Mira/);
    assert.equal(fgContext!.imageMacros!.story, '');
    assert.equal(fgContext!.imageMacros!.instruction, '');
    assert.equal(fgContext!.imageMacros!.targetImageCount, 1);

    const customPreset = await createImagePreset(f.storage, 'Custom Image Macros', [
      { identifier: 'imageAppearances', name: '形象档案', role: 'user', marker: true },
      { identifier: 'custom-story', name: '正文', role: 'user', content: '<story>{{story}}</story>' },
      { identifier: 'custom-demand', name: '要求', role: 'user', content: '<demand>{{instruction}}</demand>' },
      { identifier: 'custom-mode', name: '模式', role: 'system', content: 'MODE={{task}};LIMIT={{targetImageCount}};NEG={{#supportsNegative}}yes{{/supportsNegative}}{{^supportsNegative}}no{{/supportsNegative}}' },
    ]);
    await configure(f.images, http.url, {
      autoMode: 'foreground',
      recentAiFloors: 1,
      dynamicTemplates: {
        appearancesWrapper: '<roster>\n{{items}}\n</roster>',
        appearanceItem: '[{{name}}|{{hair}}]',
      },
    }, customPreset.id);
    captured = undefined;
    await f.images.handle({ op: 'image.planMessage', ...target, instruction: 'Close up' }, signal()); await f.images.idle();
    const customText = JSON.stringify(captured!.messages);
    assert.match(customText, /<roster>\\n\[Mira\|silver\]\\n<\/roster>/);
    assert.match(customText, /<story>Current scene⟦P1⟧<\/story>/);
    assert.match(customText, /<demand>Close up<\/demand>/);
    assert.match(customText, /MODE=background-plan;LIMIT=2;NEG=no/);
    assert.doesNotMatch(customText, /任务模式：/);

    // Ordinary presets without image macros or the appearance marker are not auto-padded.
    const minimalPreset = await createImagePreset(f.storage, 'Minimal Chat Preset', [{ identifier: 'rules', name: 'Rules', role: 'system', content: 'Only explicit rules' }]);
    await configure(f.images, http.url, { autoMode: 'off', recentAiFloors: 1 }, minimalPreset.id);
    assert.equal(await f.images.foregroundPromptContext(sessionId), undefined);
    captured = undefined;
    await f.images.handle({ op: 'image.planMessage', ...target, instruction: 'Focus on eyes' }, signal()); await f.images.idle();
    assert.equal(captured!.system, undefined);
    const minimalText = JSON.stringify(captured!.messages);
    assert.match(minimalText, /Only explicit rules/);
    assert.doesNotMatch(minimalText, /Current scene|Focus on eyes|silver/);
  } finally { await f.close(); await http.close(); }
});

test('reference selection uses host story identity, not canonical names in a natural-language image prompt', async () => {
  const bodies: string[] = [];
  const server = createServer(async (req, res) => { const parts: Buffer[] = []; for await (const part of req) parts.push(Buffer.from(part)); bodies.push(Buffer.concat(parts).toString('latin1')); res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] })); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); const address = server.address(); assert.ok(address && typeof address !== 'string');
  const f = await fixture(async input => { await input.onToolCall?.('generate_image', { prompt: 'A woman entering a garden', paragraph: 'P2' }); return ''; });
  try {
    await configure(f.images, `http://127.0.0.1:${address.port}`);
    const mira = await f.images.references.saveReference({ name: 'Mira reference.png', group: '', tags: [], bytes: png, mediaType: 'image/png' });
    const other = await f.images.references.saveReference({ name: 'Unrelated reference.png', group: '', tags: [], bytes: png, mediaType: 'image/png' });
    await f.images.handle({ op: 'image.saveAppearance', sessionId: f.target.sessionId, entry: { name: '米拉', fields: { hair: 'silver' }, referenceImageIds: [mira.id], scope: 'session', updatedAt: 1 } }, signal());
    await f.images.handle({ op: 'image.saveAppearance', sessionId: f.target.sessionId, entry: { name: '露娜', fields: { hair: 'black' }, referenceImageIds: [other.id], scope: 'session', updatedAt: 1 } }, signal());
    const message = f.storage.getMessage(f.target.sessionId, f.target.messageId); if (message.role === 'assistant') { message.candidates[0].text = '米拉推开门。\n\n她走进花园。'; f.storage.saveMessage(message.sessionId, message.revision, message); }
    await f.images.handle({ op: 'image.planMessage', ...f.target }, signal()); await f.images.idle();
    assert.equal(slots(f.storage, f.target)[0].status, 'ready'); assert.equal(slots(f.storage, f.target)[0].prompt, 'A woman entering a garden');
    assert.equal(bodies.length, 1); assert.match(bodies[0], /Mira reference\.png/); assert.doesNotMatch(bodies[0], /Unrelated reference\.png/);
  } finally { await f.close(); server.closeAllConnections(); const closed = once(server, 'close'); server.close(); await closed; }
});

test('image planning loads only image-selected worldbooks, including when none are selected', async () => {
  const f = await settlementFixture('candidate'); let captured: AuxiliaryCompletionInput | undefined;
  const images = createImageService(f.storage, f.runner, { completeAuxiliary: async input => { captured = input; return ''; }, listAvailableModels: async () => [], defaultSelection: () => f.view.session.model, onSessionMutated: () => {} });
  try {
    const presetBook = (await f.sessions.assets.importAsset('worldbook', new TextEncoder().encode(JSON.stringify({
      name: 'PoseBook',
      entries: {
        '0': { uid: 0, comment: 'RainLantern', key: ['lantern'], keysecondary: ['rain'], selective: true, selectiveLogic: 0, constant: false, position: 7, outletName: 'pose_tags', content: 'wet_umbrella, glowing_lantern' },
        '2': { uid: 2, constant: true, position: 0, order: 100, content: 'BOUND_BOOK_MUST_NOT_RUN' },
        '1': { uid: 1, comment: 'Unmatched', key: ['volcano'], keysecondary: [], selective: false, constant: false, position: 7, outletName: 'pose_tags', content: 'lava_flow' },
      },
    })), 'json')).assets[0];
    const imageBook = (await f.sessions.assets.importAsset('worldbook', new TextEncoder().encode(JSON.stringify({
      name: 'ImageStyleBook',
      entries: {
        '0': { uid: 0, comment: 'StyleRule', constant: true, position: 0, order: 100, content: 'IMAGE_ONLY_BOOK_RULE' },
        '1': { uid: 1, key: ['lantern'], keysecondary: ['rain'], selective: true, selectiveLogic: 0, constant: false, position: 7, outletName: 'pose_tags', content: 'image_selected_lantern' },
      },
    })), 'json')).assets[0];
    const globalBook = (await f.sessions.assets.importAsset('worldbook', new TextEncoder().encode(JSON.stringify({
      name: 'GlobalChatBook',
      entries: {
        '0': { uid: 0, comment: 'GlobalOnly', constant: true, position: 0, order: 100, content: 'MAIN_CHAT_GLOBAL_BOOK_ONLY' },
      },
    })), 'json')).assets[0];
    const core = f.storage.getSettings();
    await f.storage.saveSettings(core.revision, core.contentHash, { ...core.data, globalWorldbookIds: [globalBook.id] });
    f.run.working.save(() => {
      f.run.working.checkpoint.body.text = 'Mira raises the lantern in the rain.';
      f.run.working.checkpoint.body.finalized = true;
    });
    await f.generation.settle(f.run.attempt, f.event(), 'completed');
    const message = f.storage.getLastMessage(f.view.session.id)!, target = { sessionId: f.view.session.id, messageId: message.id, candidateId: selectedCandidate(message).id };
    const preset = await createImagePreset(f.storage, 'Outlet Image Preset', [
      { identifier: 'worldInfoBefore', name: '世界书(前)', role: 'system', marker: true },
      { identifier: 'outlet', name: 'Tags', role: 'system', content: 'TAGS={{outlet::pose_tags}}' },
      { identifier: 'chatHistory', name: '聊天历史', role: 'system', marker: true },
      { identifier: 'target-story', name: '目标剧情正文', role: 'user', content: '{{story}}' },
    ], [presetBook.id]);
    const session = f.storage.getSession(target.sessionId);
    assert.ok(session.characterId);
    const character = f.storage.getAsset(session.characterId, 'character');
    await f.storage.saveAsset(character.id, character.revision, character.contentHash, character.name, {
      data: character.data,
      bindings: { ...character.bindings, primaryWorldbookId: presetBook.id, auxiliaryWorldbookIds: [presetBook.id] },
    });
    const persona = await f.storage.createAsset('persona', 'Bound Persona', {
      data: { name: 'Bound Persona', description: 'Persona without lore text' },
      bindings: { ...character.bindings, personaWorldbookId: presetBook.id },
    });
    const boundSettings = f.storage.getSettings();
    await f.storage.saveSettings(boundSettings.revision, boundSettings.contentHash, {
      ...boundSettings.data, defaultPersonaId: persona.id,
      characterWorldbookIds: { ...boundSettings.data.characterWorldbookIds, [character.id]: [presetBook.id] },
    });
    f.storage.saveSession(session.id, session.revision, { ...session, metadata: { ...session.metadata, worldbookIds: [presetBook.id] } });
    const current = await images.settings.getRedactedSettings();
    await images.settings.saveSettings({
      ...current,
      data: {
        ...current.data,
        worldbookIds: [imageBook.id, randomUUID()],
        nai: { ...current.data.nai, plans: current.data.nai.plans.map(plan => plan.id === current.data.nai.activePlanId ? { ...plan, promptPresetId: preset.id } : plan) },
      },
    });
    await images.handle({ op: 'image.planMessage', ...target }, signal()); await images.idle();
    const texts = captured!.messages.map(value => { const content = value.content; return typeof content === 'string' ? content : content.filter(block => block.type === 'text').map(block => block.text).join('\n'); });
    assert.match(texts.join('\n'), /IMAGE_ONLY_BOOK_RULE/);
    assert.match(texts.join('\n'), /TAGS=image_selected_lantern/);
    assert.doesNotMatch(texts.join('\n'), /BOUND_BOOK_MUST_NOT_RUN|wet_umbrella|glowing_lantern/);
    assert.doesNotMatch(texts.join('\n'), /MAIN_CHAT_GLOBAL_BOOK_ONLY/);
    assert.equal(texts.filter(text => text.includes('Mira raises the lantern in the rain.')).length, 1);
    assert.doesNotMatch(texts.join('\n'), /lava_flow/);
    const selected = await images.settings.getRedactedSettings();
    await images.settings.saveSettings({ ...selected, data: { ...selected.data, worldbookIds: [] } });
    await images.handle({ op: 'image.planMessage', ...target }, signal()); await images.idle();
    assert.doesNotMatch(JSON.stringify(captured!.messages), /IMAGE_ONLY_BOOK_RULE|image_selected_lantern|BOUND_BOOK_MUST_NOT_RUN|MAIN_CHAT_GLOBAL_BOOK_ONLY/);
    assert.deepEqual(f.storage.getAsset(preset.id, 'preset').bindings.auxiliaryWorldbookIds, [presetBook.id]);
    assert.deepEqual(f.storage.getAsset(character.id, 'character').bindings.auxiliaryWorldbookIds, [presetBook.id]);
    assert.equal(f.storage.getAsset(persona.id, 'persona').bindings.personaWorldbookId, presetBook.id);
    assert.deepEqual(f.storage.getSession(session.id).metadata.worldbookIds, [presetBook.id]);
  } finally { await images.close(); await f.close(); }
});

test('image planning applies global preset regexes rather than image preset regexes', async () => {
  const f = await settlementFixture('candidate'); let captured: AuxiliaryCompletionInput | undefined;
  const images = createImageService(f.storage, f.runner, { completeAuxiliary: async input => {
    captured = input;
    if (input.purpose === 'dsh-airp-image-rewrite') await input.onToolCall?.('generate_image', { prompt: 'rewritten image prompt' });
    return '';
  }, listAvailableModels: async () => [], defaultSelection: () => f.view.session.model, onSessionMutated: () => {} });
  try {
    const imageBook = (await f.sessions.assets.importAsset('worldbook', new TextEncoder().encode(JSON.stringify({
      name: 'ImageRegexBook',
      entries: { '0': { uid: 0, constant: true, position: 0, order: 100, content: 'WI_GLOBAL_TAG WI_IMAGE_TAG' } },
    })), 'json')).assets[0];
    const globalPreset = (await f.sessions.assets.importAsset('preset', new TextEncoder().encode(JSON.stringify({
      name: 'GlobalChatPreset',
      prompts: [{ identifier: 'chatHistory', name: '聊天历史', role: 'system', marker: true }],
      prompt_order: [{ character_id: 100001, order: [{ identifier: 'chatHistory', enabled: true }] }],
      extensions: {
        regex_scripts: [
          { id: 'gp-hist', findRegex: 'PRIOR_GLOBAL_TAG', replaceString: 'CLEANED_BY_GLOBAL_PRESET', placement: [2], promptOnly: true },
          { id: 'gp-wi', findRegex: 'WI_GLOBAL_TAG', replaceString: 'WI_CLEANED_BY_GLOBAL_PRESET', placement: [5], promptOnly: true },
          { id: 'gp-target', findRegex: 'TARGET_PRESET_TAG', replaceString: 'TARGET_CLEANED_BY_MAIN_PRESET', placement: [2], promptOnly: true, minDepth: 0, maxDepth: 0 },
        ],
      },
    })), 'json')).assets[0];
    const imagePreset = (await f.sessions.assets.importAsset('preset', new TextEncoder().encode(JSON.stringify({
      name: 'ImageOwnPreset',
      prompts: [
        { identifier: 'worldInfoBefore', name: '世界书(前)', role: 'system', marker: true },
        { identifier: 'chatHistory', name: '聊天历史', role: 'system', marker: true },
        { identifier: 'target-story', name: '目标剧情正文', role: 'user', content: '{{story}}' },
      ],
      prompt_order: [{ character_id: 100001, order: [
        { identifier: 'worldInfoBefore', enabled: true },
        { identifier: 'chatHistory', enabled: true },
        { identifier: 'target-story', enabled: true },
      ] }],
      extensions: {
        regex_scripts: [
          { id: 'ip-hist', findRegex: 'PRIOR_IMAGE_TAG', replaceString: 'SHOULD_NOT_RUN_IMAGE_HIST', placement: [2], promptOnly: true },
          { id: 'ip-wi', findRegex: 'WI_IMAGE_TAG', replaceString: 'SHOULD_NOT_RUN_IMAGE_WI', placement: [5], promptOnly: true },
          { id: 'ip-target', findRegex: 'TARGET_IMAGE_TAG', replaceString: 'SHOULD_NOT_RUN_IMAGE_TARGET', placement: [2], promptOnly: true },
        ],
      },
    })), 'json')).assets[0];
    const core = f.storage.getSettings();
    const globalRule = {
      id: 'global-target', scriptName: 'global target', findRegex: 'TARGET_GLOBAL_TAG', replaceString: 'TARGET_CLEANED_BY_GLOBAL',
      trimStrings: [], placement: [2], disabled: false, markdownOnly: false, promptOnly: true, runOnEdit: false,
      substituteRegex: 0, minDepth: 0, maxDepth: 0, pluginOnly: false, extensions: {},
    };
    await f.storage.saveSettings(core.revision, core.contentHash, {
      ...core.data, defaultPresetId: globalPreset.id, allowPresetRegex: true,
      globalRegex: [
        globalRule,
        { ...globalRule, id: 'disabled-target', findRegex: 'TARGET_DISABLED_TAG', replaceString: 'SHOULD_NOT_RUN_DISABLED', disabled: true },
        { ...globalRule, id: 'display-target', findRegex: 'TARGET_DISPLAY_TAG', replaceString: 'SHOULD_NOT_RUN_DISPLAY', promptOnly: false, markdownOnly: true },
      ],
    });
    f.run.working.save(() => {
      f.run.working.checkpoint.body.text = 'PRIOR_GLOBAL_TAG PRIOR_IMAGE_TAG';
      f.run.working.checkpoint.body.finalized = true;
    });
    await f.generation.settle(f.run.attempt, f.event(), 'completed');
    const prior = f.storage.getLastMessage(f.view.session.id)!;
    const targetMsgId = randomUUID(), targetCandId = randomUUID();
    f.storage.insertMessage(f.view.session.id, {
      id: targetMsgId, sessionId: f.view.session.id, position: prior.position + 100, revision: 1, role: 'assistant', speaker: 'Mira',
      selectedCandidateId: targetCandId,
      candidates: [{ id: targetCandId, text: 'Mira steps onto the deck. TARGET_GLOBAL_TAG TARGET_PRESET_TAG TARGET_IMAGE_TAG TARGET_DISABLED_TAG TARGET_DISPLAY_TAG', createdAt: 2, source: 'model', stateAfter: { values: {} }, worldInfoTiming: {} }],
    });
    const target = { sessionId: f.view.session.id, messageId: targetMsgId, candidateId: targetCandId };
    const current = await images.settings.getRedactedSettings();
    await images.settings.saveSettings({
      ...current,
      data: {
        ...current.data,
        recentAiFloors: 2,
        worldbookIds: [imageBook.id],
        nai: { ...current.data.nai, plans: current.data.nai.plans.map(plan => plan.id === current.data.nai.activePlanId ? { ...plan, promptPresetId: imagePreset.id } : plan) },
      },
    });
    await images.handle({ op: 'image.planMessage', ...target }, signal()); await images.idle();
    const joined = captured!.messages.map(value => { const content = value.content; return typeof content === 'string' ? content : content.filter(block => block.type === 'text').map(block => block.text).join('\n'); }).join('\n');
    assert.match(joined, /CLEANED_BY_GLOBAL_PRESET/);
    assert.match(joined, /WI_CLEANED_BY_GLOBAL_PRESET/);
    assert.match(joined, /PRIOR_IMAGE_TAG/);
    assert.match(joined, /WI_IMAGE_TAG/);
    assert.doesNotMatch(joined, /SHOULD_NOT_RUN_IMAGE_HIST/);
    assert.doesNotMatch(joined, /SHOULD_NOT_RUN_IMAGE_WI/);
    assert.match(joined, /TARGET_CLEANED_BY_GLOBAL/);
    assert.match(joined, /TARGET_CLEANED_BY_MAIN_PRESET/);
    assert.match(joined, /TARGET_IMAGE_TAG TARGET_DISABLED_TAG TARGET_DISPLAY_TAG/);
    assert.doesNotMatch(joined, /TARGET_GLOBAL_TAG|TARGET_PRESET_TAG|SHOULD_NOT_RUN_IMAGE_TARGET|SHOULD_NOT_RUN_DISABLED|SHOULD_NOT_RUN_DISPLAY/);
    const slot: IllustrationSlot = { id: randomUUID(), prompt: 'original image prompt', anchorText: 'deck', paragraphIndex: 0, status: 'error', currentRenderId: null, renders: [] };
    f.storage.updateCandidateImageExtra(target.sessionId, target.messageId, target.candidateId, extra => ({ ...extra, airpImages: [slot] }));
    await images.handle({ op: 'image.rewriteSlotPrompt', ...target, slotId: slot.id }, signal()); await images.idle();
    assert.equal(captured!.purpose, 'dsh-airp-image-rewrite');
    const rewrite = JSON.stringify(captured!.messages);
    assert.match(rewrite, /TARGET_CLEANED_BY_GLOBAL/);
    assert.match(rewrite, /TARGET_CLEANED_BY_MAIN_PRESET/);
    assert.match(rewrite, /TARGET_IMAGE_TAG TARGET_DISABLED_TAG TARGET_DISPLAY_TAG/);
    assert.doesNotMatch(rewrite, /TARGET_GLOBAL_TAG|TARGET_PRESET_TAG|SHOULD_NOT_RUN_IMAGE_TARGET|SHOULD_NOT_RUN_DISABLED|SHOULD_NOT_RUN_DISPLAY/);
    assert.equal(slots(f.storage, target)[0].prompt, 'rewritten image prompt');
  } finally { await images.close(); await f.close(); }
});

test('image paragraphs are numbered and anchored after prompt regexes remove hidden sections', async () => {
  const http = await endpoint();
  const f = await fixture(async input => {
    const text = JSON.stringify(input.messages);
    assert.match(text, /Mira opens the door\.⟦P1⟧/);
    assert.match(text, /She walks into the garden\.⟦P2⟧/);
    assert.doesNotMatch(text, /hidden thought|hidden status|⟦P3⟧|<game>/);
    await input.onToolCall?.('generate_image', { prompt: 'garden scene', paragraph: 'P2' });
    return '';
  });
  try {
    await configure(f.images, http.url);
    const core = f.storage.getSettings();
    const rule = { scriptName: 'story filter', trimStrings: [], placement: [2], disabled: false, markdownOnly: false, promptOnly: true, runOnEdit: false, substituteRegex: 0, minDepth: 0, maxDepth: 0, pluginOnly: false, extensions: {} };
    await f.storage.saveSettings(core.revision, core.contentHash, { ...core.data, globalRegex: [
      { ...rule, id: 'remove-thoughts', findRegex: '/<think>[\\s\\S]*?<\\/think>/g', replaceString: '' },
      { ...rule, id: 'remove-status', findRegex: '/<summary>[\\s\\S]*?<\\/summary>/g', replaceString: '' },
      { ...rule, id: 'unwrap-story', findRegex: '/<game>([\\s\\S]*?)<\\/game>/g', replaceString: '$1' },
    ] });
    const message = f.storage.getMessage(f.target.sessionId, f.target.messageId);
    assert.equal(message.role, 'assistant');
    message.candidates[0].text = '<think>hidden thought\n\nsecond hidden thought</think>\n\n<game>Mira opens the door.\n\nShe walks into the garden.</game>\n\n<summary>hidden status</summary>';
    f.storage.saveMessage(message.sessionId, message.revision, message);
    await f.images.handle({ op: 'image.planMessage', ...f.target }, signal());
    await f.images.idle();
    const [image] = slots(f.storage, f.target);
    assert.equal(image.status, 'ready');
    assert.equal(image.paragraphIndex, 1);
    assert.equal(image.anchorText, 'She walks into the garden.');
    assert.equal(http.requests.length, 1);
  } finally { await f.close(); await http.close(); }
});

test('background planner emits real-time stage telemetry, bounded tails, cancellation results, and serves SSE snapshot+deltas', async () => {
  const http = await endpoint();
  let mode: 'planned' | 'incomplete' | 'cancel' = 'planned';
  let cancelGate: PromiseWithResolvers<void> | undefined;
  const f = await fixture(async input => {
    input.onProgress?.({ type: 'requesting', round: 1, maxRounds: 8 });
    if (mode === 'cancel') {
      input.onProgress?.({ type: 'reasoning-delta', text: 'Working before cancel...' });
      cancelGate = Promise.withResolvers<void>();
      input.signal.addEventListener('abort', () => cancelGate?.resolve(), { once: true });
      await cancelGate.promise;
      input.signal.throwIfAborted();
    }
    input.onProgress?.({ type: 'reasoning-delta', text: 'R'.repeat(4500) });
    input.onProgress?.({ type: 'text-delta', text: 'Drafting scene summary' });
    if (mode === 'planned') {
      input.onProgress?.({ type: 'tool-call-start', name: 'update_character_appearance' });
      input.onProgress?.({ type: 'tool-call-delta', name: 'update_character_appearance', text: '{"op":"new"}' });
      input.onProgress?.({ type: 'tool-call-end', name: 'update_character_appearance' });
      await input.onToolCall?.('update_character_appearance', { op: 'new', name: 'Mira', fields: { hair: 'silver' } });
      input.onProgress?.({ type: 'tool-call-start', name: 'generate_image' });
      input.onProgress?.({ type: 'tool-call-delta', name: 'generate_image', text: '{"paragraph":"P1"}' });
      input.onProgress?.({ type: 'tool-call-end', name: 'generate_image' });
      await input.onToolCall?.('generate_image', { prompt: '1girl, lantern', paragraph: 'P1' });
    }
    return 'Drafting scene summary';
  });
  try {
    await configure(f.images, http.url, { targetImageCount: 1 });
    const events: ImageStreamEvent[] = [];
    const unsubscribe = f.images.subscribe(f.target.sessionId, event => events.push(event));
    try {
      // 1. Full planned progression: compiling -> requesting -> reasoning -> writing -> tool-calling -> slot + appearance -> planned result
      await f.images.handle({ op: 'image.planMessage', ...f.target }, signal());
      await f.images.idle();
      const stages = events.filter(event => event.type === 'job' && event.job.kind === 'plan').map(event => event.type === 'job' ? event.job.plan?.stage : undefined);
      assert.ok(stages.includes('compiling'));
      assert.ok(stages.includes('requesting'));
      assert.ok(stages.includes('reasoning'));
      assert.ok(stages.includes('writing'));
      assert.ok(stages.includes('tool-calling'));
      const planned = events.find(event => event.type === 'plan-result' && event.result.outcome === 'planned');
      assert.ok(planned && planned.type === 'plan-result');
      assert.equal(planned.result.slotIds.length, 1);
      assert.equal(planned.result.appearanceOps, 1);
      assert.equal(planned.result.reasoningChars, 4500);
      assert.equal(planned.result.reasoningTail?.length, 4000);
      assert.equal(planned.result.textTail, 'Drafting scene summary');
      assert.ok((planned.result.events?.length ?? 0) >= 4 && (planned.result.events?.length ?? 0) <= 24);
      assert.ok(planned.result.presetName);
      assert.ok(planned.result.modelLabel);

      // A response without submissions cannot complete the target.
      events.length = 0;
      mode = 'incomplete';
      await f.images.handle({ op: 'image.planMessage', ...f.target }, signal());
      await f.images.idle();
      const incomplete = events.find(event => event.type === 'plan-result');
      assert.ok(incomplete && incomplete.type === 'plan-result');
      assert.equal(incomplete.result.outcome, 'error');
      assert.equal(incomplete.result.slotIds.length, 0);
      assert.equal(incomplete.result.targetImageCount, 1);
      assert.match(incomplete.result.error!, /未完成/);

      // 3. Real SSE route (/api/airp/image-events) sends snapshot first, streams live cancel + plan-result, and cleans up on abort.
      const registered = new Map<string, (request: Request) => Promise<Response>>();
      const fakeCtx = { connection: { fetch: { register: (route: { path: string; fetch: (request: Request) => Promise<Response> }) => { registered.set(route.path, route.fetch); return async () => { registered.delete(route.path); }; } } } };
      const routes = new Routes(fakeCtx as never, f.storage, {} as never, {} as never, {} as never, { close: async () => {} } as never, undefined, f.images);
      routes.register();
      const sseHandler = registered.get('/api/airp/image-events');
      assert.ok(sseHandler);
      const abort = new AbortController();
      const response = await sseHandler(new Request(`http://127.0.0.1/api/airp/image-events?sessionId=${encodeURIComponent(f.target.sessionId)}`, { signal: abort.signal }));
      assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const received: ImageStreamEvent[] = [];
      const nextEvent = async (): Promise<ImageStreamEvent> => {
        while (true) {
          const split = buffer.indexOf('\n\n');
          if (split >= 0) {
            const chunk = buffer.slice(0, split);
            buffer = buffer.slice(split + 2);
            if (chunk.startsWith('data: ')) return JSON.parse(chunk.slice(6)) as ImageStreamEvent;
            continue;
          }
          const { value, done } = await reader.read();
          if (done) throw new Error('SSE stream ended prematurely');
          buffer += decoder.decode(value, { stream: true });
        }
      };
      const first = await nextEvent();
      assert.equal(first.type, 'snapshot');
      mode = 'cancel';
      const started = await f.images.handle({ op: 'image.planMessage', ...f.target }, signal()) as { jobs: Array<{ key: string; kind: string }> };
      const planKey = started.jobs.find(job => job.kind === 'plan')!.key;
      while (!received.some(event => event.type === 'job' && event.job.kind === 'plan' && event.job.plan?.stage === 'reasoning')) {
        received.push(await nextEvent());
      }
      await f.images.handle({ op: 'image.cancelJob', key: planKey }, signal());
      while (!received.some(event => event.type === 'plan-result' && event.result.outcome === 'cancelled')) {
        received.push(await nextEvent());
      }
      assert.ok(received.some(event => event.type === 'job-removed' && event.key === planKey));
      abort.abort();
      await reader.cancel().catch(() => {});
      await f.images.idle();
      await routes.close();
    } finally { unsubscribe(); }
  } finally { await f.close(); await http.close(); }
});

test('Latent generation stores private image bytes, preserves credentials, and rejects forced references', async t => {
  const requests: Array<{ path: string; method: string }> = [];
  const secret = 'lat_sk_integration_key', remoteId = randomUUID(), artworkId = randomUUID();
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + secret);
    requests.push({ path, method: init.method ?? 'GET' });
    if (path === '/api/generate/status') return Response.json({ workersOnline: 1, queued: 0 });
    if (path === '/api/generate') {
      const input = JSON.parse(init.body as string);
      assert.equal(input.prompt, 'Mira in the garden');
      assert.equal(input.negativePrompt, 'blur');
      assert.equal(input.resolution, 'landscape');
      return Response.json({ id: remoteId, status: 'succeeded', prompt: input.prompt, negativePrompt: input.negativePrompt, seed: 42, width: 1536, height: 920, steps: 12, sampler: 'er_sde', scheduler: 'beta57', artworkId });
    }
    assert.equal(path, '/api/media/' + artworkId);
    assert.equal(new URL(url).searchParams.get('size'), 'preview');
    return new Response(png, { headers: { 'content-type': 'image/png' } });
  });
  const f = await fixture();
  try {
    const current = await f.images.settings.getRedactedSettings(), preset = await createImagePreset(f.storage);
    const configured = await f.images.settings.saveSettings({ ...current, data: { ...current.data, enabled: true, activeBackend: 'latent', latent: { ...current.data.latent, resolution: 'landscape', steps: 12, sampler: 'er_sde', scheduler: 'beta57', promptPresetId: preset.id } } }, [{ ref: 'DSH_AIRP_IMAGE_LATENT', value: secret }]);
    assert.equal(configured.data.latent.hasKey, true);
    await f.images.settings.saveSettings(configured, [{ ref: 'DSH_AIRP_IMAGE_LATENT', value: '' }]);
    assert.equal(await f.images.credentials.getSecret('DSH_AIRP_IMAGE_LATENT'), secret);
    const disk = await readFile(join(f.storage.root, 'image-settings.json'), 'utf8');
    assert.ok(!disk.includes(secret));
    assert.ok(!disk.includes('keyMask'));
    const slot: IllustrationSlot = { id: randomUUID(), prompt: 'Mira in the garden', negative: 'blur', anchorText: 'garden', paragraphIndex: 1, status: 'pending', currentRenderId: null, renders: [] };
    f.storage.updateCandidateImageExtra(f.target.sessionId, f.target.messageId, f.target.candidateId, extra => ({ ...extra, airpImages: [slot] }));
    await f.images.handle({ op: 'image.generateSlot', ...f.target, slotId: slot.id }, signal());
    await f.images.idle();
    const result = slots(f.storage, f.target)[0];
    assert.equal(result.status, 'ready');
    assert.equal(result.renders[0].backend, 'latent');
    assert.deepEqual(f.images.gallery.readRenderBytes(result.currentRenderId!), png);
    const meta = f.images.gallery.getRenderMeta(result.currentRenderId!)!.meta;
    assert.equal(meta.seed, 42); assert.equal(meta.scheduler, 'beta57');
    assert.equal(meta.width, 1); assert.equal(meta.height, 1);
    const next = await f.images.settings.getRedactedSettings();
    await f.images.settings.saveSettings({ ...next, data: { ...next.data, referenceMode: 'reference' } });
    await assert.rejects(f.images.handle({ op: 'image.generateSlot', ...f.target, slotId: slot.id }, signal()), /不支持参考图/);
    assert.deepEqual(requests.map(request => request.method), ['GET', 'POST', 'GET']);
  } finally { await f.close(); }
});

for (const action of ['cancel', 'restart'] as const) {
  test(`Latent ${action} targets the accepted task without resubmitting`, async t => {
    const remoteId = randomUUID(), artworkId = randomUUID(), accepted = Promise.withResolvers<void>();
    const requests: string[] = [];
    let ready = false;
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      requests.push((init.method ?? 'GET') + ' ' + path);
      if (path === '/api/generate/status') return Response.json({ workersOnline: 1, queued: 0 });
      const job = { id: remoteId, prompt: 'remote scene', seed: 17, width: 920, height: 1536, steps: 8, sampler: 'euler', scheduler: 'sgm_uniform' };
      if (path === '/api/generate') return Response.json({ ...job, status: 'queued' });
      if (path === '/api/generate/' + remoteId + '/cancel') return Response.json({ ok: true });
      if (path === '/api/generate/' + remoteId) {
        assert.equal(ready, true, 'only restart should query the paused job');
        return Response.json({ ...job, status: 'succeeded', artworkId });
      }
      assert.equal(path, '/api/media/' + artworkId);
      return new Response(png);
    });
    const f = await fixture(); let resumed: ImageService | undefined;
    try {
      const current = await f.images.settings.getRedactedSettings(), preset = await createImagePreset(f.storage);
      await f.images.settings.saveSettings({ ...current, data: { ...current.data, enabled: true, activeBackend: 'latent', latent: { ...current.data.latent, promptPresetId: preset.id } } }, [{ ref: 'DSH_AIRP_IMAGE_LATENT', value: 'lat_sk_restart_key' }]);
      const slot: IllustrationSlot = { id: randomUUID(), prompt: 'remote scene', anchorText: 'door', paragraphIndex: 0, status: 'pending', currentRenderId: null, renders: [] };
      f.storage.updateCandidateImageExtra(f.target.sessionId, f.target.messageId, f.target.candidateId, extra => ({ ...extra, airpImages: [slot] }));
      const unsubscribe = f.images.subscribe(f.target.sessionId, event => { if (event.type === 'job' && event.job.remoteTaskId === remoteId) accepted.resolve(); });
      await f.images.handle({ op: 'image.generateSlot', ...f.target, slotId: slot.id }, signal());
      await Promise.race([accepted.promise, f.images.idle().then(() => assert.fail('Latent generation ended before accepting a remote task'))]); unsubscribe();
      if (action === 'cancel') {
        const key = JSON.stringify([f.target.sessionId, f.target.messageId, f.target.candidateId, slot.id]);
        await f.images.handle({ op: 'image.cancelJob', key }, signal());
        await f.images.idle();
        assert.equal(slots(f.storage, f.target)[0].error, '已取消');
        assert.ok(requests.includes('POST /api/generate/' + remoteId + '/cancel'));
      } else {
        await f.images.close();
        const journal = JSON.parse(await readFile(join(f.storage.root, 'image-tasks.json'), 'utf8'));
        assert.equal(Object.values(journal.tasks).length, 1);
        ready = true;
        resumed = createImageService(f.storage, f.runner, { completeAuxiliary: async () => { throw Error('recovery cannot plan'); }, listAvailableModels: async () => [], defaultSelection: () => f.view.session.model, onSessionMutated: () => {} });
        await resumed.initialize(); await resumed.idle();
        assert.equal(slots(f.storage, f.target)[0].status, 'ready');
        assert.ok(!requests.some(request => request.endsWith('/cancel')));
      }
      assert.equal(requests.filter(request => request === 'POST /api/generate').length, 1);
      const journal = JSON.parse(await readFile(join(f.storage.root, 'image-tasks.json'), 'utf8'));
      assert.deepEqual(journal.tasks, {});
    } finally { await resumed?.close(); await f.close(); }
  });
}

test('Latent key saves through client RPC, persists on reload, replaces and preserves empty input like other keys', async () => {
  const f = await fixture();
  const createController = () => new ImageController(async (op, input, abort) =>
    await f.images.handle(validateRpcRequest({ op, ...input }) as ImageRpcRequest, abort ?? signal()) as never);
  try {
    const controller = createController();
    await controller.loadSettings();
    const settings = controller.snapshot().settings!;
    const endpoint = settings.nai.endpoints[0];
    const firstKey = 'lat_sk_rpc_first_key', nextKey = 'lat_sk_rpc_replacement_key', naiKey = 'nai_rpc_key';
    await controller.saveSettings({ ...settings, activeBackend: 'latent' }, { latent: firstKey, [`nai:${endpoint.id}`]: naiKey });
    assert.equal(controller.snapshot().settings!.latent.hasKey, true);
    assert.equal(controller.snapshot().settings!.nai.endpoints[0].hasKey, true);
    assert.equal(await f.images.credentials.getSecret(imageCredentialRef('latent')), firstKey);
    const reloaded = createController();
    await reloaded.loadSettings();
    assert.equal(reloaded.snapshot().settings!.latent.hasKey, true);
    assert.equal(reloaded.snapshot().settings!.activeBackend, 'latent');
    await reloaded.saveSettings(reloaded.snapshot().settings!, { latent: nextKey });
    await reloaded.saveSettings(reloaded.snapshot().settings!, { latent: '', [`nai:${endpoint.id}`]: '' });
    await reloaded.loadSettings();
    assert.equal(reloaded.snapshot().settings!.latent.hasKey, true);
    assert.equal(await f.images.credentials.getSecret(imageCredentialRef('latent')), nextKey);
    assert.equal(await f.images.credentials.getSecret(imageCredentialRef('nai', endpoint.id)), naiKey);
    const publicSettings = await readFile(join(f.storage.root, 'image-settings.json'), 'utf8');
    for (const key of [firstKey, nextKey, naiKey]) assert.ok(!publicSettings.includes(key));
  } finally { await f.close(); }
});

test('user negative prompts survive model rewrites and replanning alongside global prompt presets', async () => {
  const http = await endpoint();
  const f = await fixture(async input => {
    await input.onToolCall?.('generate_image', input.purpose === 'dsh-airp-image-rewrite' ? { prompt: 'harbor at dawn' } : { prompt: 'harbor at dusk', paragraph: 'P1' });
    return '';
  });
  try {
    await configure(f.images, http.url, {
      promptPrefixPresets: [
        { id: 'p1', name: 'Inactive', positivePrefix: 'wrong prefix', positiveSuffix: 'wrong suffix', negativePrefix: 'wrong neg' },
        { id: 'p2', name: 'Active', positivePrefix: 'watercolor', positiveSuffix: 'masterpiece, best quality', negativePrefix: 'lowres, watermark' },
      ],
      activePromptPrefixPresetId: 'p2',
    });
    await f.images.planMessage(f.target);
    await f.images.idle();
    assert.equal(http.requests.length, 1);
    const sentPrompt = String(http.requests[0].prompt ?? '');
    assert.ok(sentPrompt.includes('watercolor\nharbor at dusk\nmasterpiece, best quality'));
    assert.ok(sentPrompt.includes('Avoid: lowres, watermark'));
    assert.ok(!sentPrompt.includes('fog'));
    assert.ok(!sentPrompt.includes('wrong prefix'));
    assert.equal(f.images.gallery.listGallery()[0]?.meta.presetName, 'Active');
    const image = slots(f.storage, f.target)[0];
    assert.equal(image.negative, undefined);
    const target = { ...f.target, slotId: image.id };
    await f.images.handle(validateRpcRequest({ op: 'image.updateSlotPrompt', ...target, prompt: image.prompt, negative: 'fog' }) as ImageRpcRequest, signal());
    await f.images.handle({ op: 'image.rewriteSlotPrompt', ...target }, signal());
    assert.equal(slots(f.storage, f.target)[0].prompt, 'harbor at dawn');
    assert.equal(slots(f.storage, f.target)[0].negative, 'fog');
    await f.images.handle({ op: 'image.generateSlot', ...target }, signal());
    await f.images.idle();
    assert.equal(http.requests.length, 2);
    assert.ok(String(http.requests[1].prompt).includes('watercolor\nharbor at dawn\nmasterpiece, best quality'));
    assert.ok(String(http.requests[1].prompt).includes('Avoid: lowres, watermark, fog'));
    await f.images.planMessage(f.target);
    await f.images.idle();
    assert.equal(slots(f.storage, f.target)[0].negative, 'fog');
    assert.equal(http.requests.length, 3);
    assert.ok(String(http.requests[2].prompt).includes('Avoid: lowres, watermark, fog'));
    await f.images.handle({ op: 'image.updateSlotPrompt', ...target, prompt: image.prompt, negative: '' }, signal());
    await f.images.handle({ op: 'image.rewriteSlotPrompt', ...target }, signal());
    assert.equal(slots(f.storage, f.target)[0].negative, '');
    await f.images.handle({ op: 'image.generateSlot', ...target }, signal());
    await f.images.idle();
    assert.equal(http.requests.length, 4);
    assert.ok(!String(http.requests[3].prompt).includes('fog'));
  } finally { await f.close(); await http.close(); }
});

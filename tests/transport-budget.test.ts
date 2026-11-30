import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Routes } from '../src/host/bridge/routes.js';
import { defaultView } from '../src/host/runtime/sessions.js';
import { Controller } from '../src/client/core/controller.js';
import { ApiFailure, rpc } from '../src/client/core/api.js';
import { getFrameHistory } from '../src/client/chat/message-runtime-controller.js';
import { selectedCandidate } from '../src/shared/core/message.js';
import type { NativeMessageMarker, NativeProjectionRevision } from '../src/shared/core/protocol.js';
import { syncNativeProjection } from '../src/client/chat/projection-sync.js';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { nativeGeneration } from './helpers/native-generation.js';
test('saving a short edit reuses preset and frame history even when native publication arrives before the response', async context => {
  const fixture = await nativeGeneration(async function* () {
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Original reply' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
  const handlers = new Map<string, (request: Request) => Promise<Response>>();
  const ctx = { connection: { fetch: { register(route: { path: string; fetch: (request: Request) => Promise<Response> }) {
    handlers.set(route.path, route.fetch);
    return async () => {};
  } } } };
  const routes = new Routes(ctx as never, fixture.storage, fixture.sessions.assets, fixture.sessions, fixture.generation, fixture.bridge);
  const sessionId = fixture.view.session.id;
  const controller = new Controller(async id => id, async () => {}, () => false);
  const pending: Promise<unknown>[] = [];
  const measured: { op: string; bytes: number }[] = [];
  let measuring = false;
  let priorRuntime: unknown;
  const stopView = controller.subscribe(() => {
    const runtime = controller.snapshot().current?.runtime;
    if (runtime && priorRuntime !== runtime) {
      priorRuntime = runtime;
      pending.push(getFrameHistory(controller, runtime));
    }
  });
  const stopNative = fixture.ctx.on('session/event', (session, event) => {
    if (!measuring || session.id !== sessionId || event.type !== 'user/message' || event.data.source.kind !== 'dsh-airp-projection') return;
    const block = event.data.content[0];
    if (block?.type !== 'text' || !block.text.startsWith('{"type":"dsh-airp/revision"')) return;
    const revision = JSON.parse(block.text) as NativeProjectionRevision;
    pending.push(controller.refreshProjection(sessionId, revision, view =>
      view.session.revision >= revision.sessionRevision && view.globalsRevision >= revision.globalsRevision));
  }, { global: true });
  try {
    await fixture.bridge.submit({ sessionId, expectedRevision: fixture.view.session.revision, requestId: randomUUID(), action: 'normal', input: 'Hi', view: defaultView() }, async () => {}, new AbortController().signal);
    const preset = fixture.storage.getAsset(fixture.storage.getSettings().data.defaultPresetId!, 'preset');
    const padding = 'fixture-data'.repeat(90_000);
    await fixture.storage.saveAsset(preset.id, preset.revision, preset.contentHash, preset.name, {
      data: { ...preset.data, extensions: { transportTest: padding } }, bindings: preset.bindings,
    });
    routes.register();
    context.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      const request = new Request(new URL(url, 'http://fixture.invalid/'), init);
      const response = await handlers.get(new URL(request.url).pathname)!(request);
      const body = await response.text();
      if (measuring) measured.push({ op: JSON.parse(String(init.body)).op, bytes: Buffer.byteLength(body) });
      return new Response(body, { status: response.status, headers: response.headers });
    });
    await controller.select(sessionId);
    await Promise.all(pending);
    const prior = controller.snapshot().current!;
    const target = prior.messages.at(-1)!;
    measuring = true;
    const saved = await controller.editMessage({ sessionId, expectedRevision: prior.session.revision, messageId: target.id, text: 'Edited reply' });
    await Promise.all(pending);
    assert.equal(selectedCandidate(saved!.messages.at(-1)!).text, 'Edited reply');
    assert.deepEqual(saved!.runtime?.presetData, prior.runtime?.presetData);
    assert.deepEqual(measured.map(row => row.op), ['editMessage']);
    assert.ok(measured[0].bytes < 32_768, JSON.stringify(measured));
    context.diagnostic(`1.08 MB preset: edit response ${measured[0].bytes} bytes, no repeated read`);

    measured.length = 0;
    const page = await rpc('getMessagesPage', { sessionId, beforePosition: target.position, limit: 1 });
    assert.equal(page.messages.length, 1);
    assert.deepEqual(page.runtime?.presetData, prior.runtime?.presetData);
    assert.ok(measured[0].bytes < 32_768);

    measured.length = 0;
    const variables = await rpc('messageRuntime', { sessionId, expectedRevision: saved!.session.revision, method: 'getVariables', args: { scope: 'local' }, responseMode: 'result' });
    assert.equal(variables.snapshot, undefined);
    assert.deepEqual(variables.result, { affinity: 20, nullable: null });
    assert.ok(measured[0].bytes < 1024);

    measured.length = 0;
    const header = await rpc('getAttemptHeader', { sessionId });
    assert.equal(header?.status, 'completed');
    assert.equal(header?.forwarded, true);
    assert.ok(header?.completedAt);
    assert.ok(measured[0].bytes < 1024);
    assert.equal((await rpc('getAttemptDetails', { sessionId, attemptId: header!.id, kind: 'sent' })).kind, 'sent');

    measured.length = 0;
    const currentPreset = fixture.storage.getAsset(preset.id, 'preset');
    const renamed = await rpc('renameAsset', { kind: 'preset', id: preset.id, expectedRevision: currentPreset.revision, name: 'Renamed fixture' });
    assert.equal(renamed.name, 'Renamed fixture');
    assert.ok(measured[0].bytes < 1024);
    assert.equal(fixture.storage.getAsset(preset.id, 'preset').data.extensions.transportTest, padding);
    await assert.rejects(rpc('renameAsset', { kind: 'preset', id: preset.id, expectedRevision: currentPreset.revision, name: 'Stale edit' }), (error: unknown) => error instanceof ApiFailure && error.detail.code === 'revision-conflict');
  } finally {
    stopNative();
    stopView();
    controller.dispose();
    await routes.close();
    await fixture.close();
  }
});

test('native message send coalesces projection events into one incremental getSession and editing an earlier multi-candidate message transfers only delta data', async context => {
  const fixture = await nativeGeneration(async function* () {
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Assistant reply '.repeat(400) } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
  const handlers = new Map<string, (request: Request) => Promise<Response>>();
  const ctx = { connection: { fetch: { register(route: { path: string; fetch: (request: Request) => Promise<Response> }) {
    handlers.set(route.path, route.fetch);
    return async () => {};
  } } } };
  const routes = new Routes(ctx as never, fixture.storage, fixture.sessions.assets, fixture.sessions, fixture.generation, fixture.bridge);
  const sessionId = fixture.view.session.id;
  const controller = new Controller(async id => id, async () => {}, () => false);
  const measured: Array<{ op: string; reqBytes: number; resBytes: number }> = [];
  let measuring = false;
  const markers = new Map<string, NativeMessageMarker>();
  let revision: NativeProjectionRevision | null = null;
  let nativeRunning = false;
  let prevRunning = false;
  const pending: Promise<unknown>[] = [];
  const settled = Promise.withResolvers<void>();

  const triggerDock = () => {
    pending.push(syncNativeProjection(controller, sessionId, [...markers.values()], revision, nativeRunning, prevRunning));
    prevRunning = nativeRunning;
  };

  const stopNative = fixture.ctx.on('session/event', (session, event) => {
    if (session.id !== sessionId || event.type !== 'user/message' || event.data.source.kind !== 'dsh-airp-projection') return;
    const block = event.data.content[0];
    if (block?.type !== 'text' || !block.text.startsWith('{"type":"dsh-airp/')) return;
    const parsed = JSON.parse(block.text) as NativeMessageMarker | NativeProjectionRevision;
    if (parsed.type === 'dsh-airp/message') markers.set(parsed.messageId, parsed);
    else if (parsed.type === 'dsh-airp/revision') {
      revision = parsed;
      if (measuring && parsed.sessionRevision > (controller.snapshot().current?.session.revision ?? 0) + 1)
        settled.resolve();
    }
    if (measuring) triggerDock();
  }, { global: true });
  try {
    for (let index = 0; index < 10; index++) {
      fixture.storage.insertMessage(sessionId, {
        id: randomUUID(), sessionId, position: index * 2, revision: 1, role: 'user', speaker: 'User',
        text: `User ${index} ${'u'.repeat(1200)}`, extra: {},
      });
      const c1 = randomUUID(), c2 = randomUUID(), c3 = randomUUID();
      fixture.storage.insertMessage(sessionId, {
        id: randomUUID(), sessionId, position: index * 2 + 1, revision: 1, role: 'assistant', speaker: 'Mira',
        selectedCandidateId: c1,
        candidates: [
          { id: c1, text: `Reply ${index} v1 ${'r'.repeat(1500)}`, createdAt: 1, source: 'model', stateAfter: { values: { affinity: 20 + index, nullable: null } }, worldInfoTiming: {} },
          { id: c2, text: `Reply ${index} v2 ${'r'.repeat(1500)}`, createdAt: 2, source: 'model', stateAfter: { values: { affinity: 20 + index, nullable: null } }, worldInfoTiming: {} },
          { id: c3, text: `Reply ${index} v3 ${'r'.repeat(1500)}`, createdAt: 3, source: 'model', stateAfter: { values: { affinity: 20 + index, nullable: null } }, worldInfoTiming: {} },
        ],
      });
    }
    routes.register();
    context.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      const request = new Request(new URL(url, 'http://fixture.invalid/'), init);
      const response = await handlers.get(new URL(request.url).pathname)!(request);
      const body = await response.text();
      const reqText = String(init.body ?? '');
      if (measuring) measured.push({ op: JSON.parse(reqText).op, reqBytes: Buffer.byteLength(reqText), resBytes: Buffer.byteLength(body) });
      return new Response(body, { status: response.status, headers: response.headers });
    });

    await controller.select(sessionId);
    measuring = true;
    nativeRunning = true;
    triggerDock();
    fixture.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Hello from native send' }] }));
    await fixture.agent.whenIdle();
    await settled.promise;
    nativeRunning = false;
    triggerDock();
    await Promise.all(pending.splice(0));
    await Promise.all(pending.splice(0));
    assert.deepEqual(measured.map(item => item.op), ['getSession'], `native send must trigger exactly one getSession, got ${JSON.stringify(measured)}`);
    assert.ok(measured[0].resBytes < 4096, `incremental post-send getSession should stay compact: ${JSON.stringify(measured[0])}`);
    const afterSend = controller.snapshot().current!;
    assert.equal(afterSend.messages.length, 22);
    assert.equal(selectedCandidate(afterSend.messages.at(-1)!).text, 'Assistant reply '.repeat(400));

    measured.length = 0;
    const earlierAssistant = afterSend.messages[1];
    const edited = await controller.editMessage({
      sessionId,
      expectedRevision: afterSend.session.revision,
      messageId: earlierAssistant.id,
      text: 'Short edited earlier reply',
    });
    await Promise.all(pending.splice(0));

    assert.deepEqual(measured.map(item => item.op), ['editMessage']);
    assert.ok(measured[0].reqBytes < 1536, `editMessage request should not send full window metadata: ${JSON.stringify(measured[0])}`);
    assert.ok(measured[0].resBytes < 2048, `editMessage response should only send incremental delta: ${JSON.stringify(measured[0])}`);
    assert.equal(selectedCandidate(edited!.messages[1]).text, 'Short edited earlier reply');
    assert.equal(edited!.messages[1].role === 'assistant' ? edited!.messages[1].candidates.length : 0, 3);
    assert.deepEqual(edited!.runtime?.presetData, afterSend.runtime?.presetData);
    assert.equal(edited!.messages.length, 22);
    context.diagnostic(`native send: 1 getSession (${afterSend.messages.length} msgs); earlier multi-candidate edit: req ${measured[0].reqBytes} B, res ${measured[0].resBytes} B`);

    const padding = 'p'.repeat(16_384);
    const settings = fixture.storage.getSettings();
    await fixture.storage.saveSettings(settings.revision, settings.contentHash, { ...settings.data, globalRegex: [{
      id: randomUUID(), scriptName: 'long display', findRegex: '/$/', replaceString: padding, trimStrings: [],
      placement: [1, 2], disabled: false, markdownOnly: true, promptOnly: false, runOnEdit: false,
      substituteRegex: 0, minDepth: null, maxDepth: null, pluginOnly: false, extensions: {},
    }] });
    await controller.select(sessionId);
    const before = controller.snapshot().current!;
    assert.ok(before.display.every(row => row.text.endsWith(padding)));
    measured.length = 0;
    const rendered = await controller.editMessage({ sessionId, expectedRevision: before.session.revision,
      messageId: earlierAssistant.id, text: 'Edited with display regex' });
    assert.deepEqual(measured.map(item => item.op), ['editMessage']);
    assert.deepEqual(rendered!.display, before.display.map(row => row.messageId === earlierAssistant.id
      ? { ...row, text: 'Edited with display regex' + padding } : row));
    assert.ok(measured[0].reqBytes + measured[0].resBytes < 32_768, JSON.stringify(measured));
    context.diagnostic(`long rendered edit: ${rendered!.display.length} rows, req ${measured[0].reqBytes} B, res ${measured[0].resBytes} B`);
  } finally {
    stopNative();
    controller.dispose();
    await routes.close();
    await fixture.close();
  }
});

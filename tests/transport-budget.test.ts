import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Routes } from '../src/host/bridge/routes.js';
import { defaultView } from '../src/host/runtime/sessions.js';
import { Controller } from '../src/client/core/controller.js';
import { ApiFailure, rpc } from '../src/client/core/api.js';
import { getFrameHistory } from '../src/client/chat/message-runtime-controller.js';
import { selectedCandidate } from '../src/shared/core/message.js';
import type { NativeProjectionRevision } from '../src/shared/core/protocol.js';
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

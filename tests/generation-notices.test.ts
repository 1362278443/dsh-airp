import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { Controller } from '../src/client/core/controller.js';
import type { GenerationStatus, NativeGenerationSettlement, NativeMessageMarker, SessionView } from '../src/shared/core/protocol.js';
import type { rpc } from '../src/client/core/api.js';

const sessionId = crypto.randomUUID();
const view = { isMobile: false, firstDisplayedMessageId: null, inputText: '' };
const initial: SessionView = {
  session: { id: sessionId, revision: 1, metadata: { title: 'test', worldbookIds: [], legacy: {} }, characterId: crypto.randomUUID(), model: { provider: 'p', model: 'm' }, activeAttemptId: null, createdAt: 1, updatedAt: 1, variableDefinition: { formatVersion: 1, schema: { type: 'object', properties: {}, required: [], additionalProperties: false } }, initialization: { sharedSource: 'empty', sharedState: { values: {} }, openings: [], openingId: null, stamp: { nowMs: 1, randomSeed: 'fixture' } } },
  display: [], warnings: [], globalsRevision: 1, globals: {}, worldbooks: [],
  messages: [{ id: crypto.randomUUID(), role: 'user', speaker: 'User', text: 'hello', extra: {}, sessionId, position: 0, revision: 1 }],
  variables: { affinity: 20 }, hasMore: false, beforePosition: null,
};
const saved = { ...initial, session: { ...initial.session, revision: 3 }, variables: { affinity: 25 }, globalsRevision: 2, globals: { saved: 5 } };
const running: GenerationStatus = { status: 'running', nativeFailure: false, error: null, candidateId: null, warnings: [] };
const terminalMarker = (attemptId: string, settlement: NativeGenerationSettlement): NativeMessageMarker => ({
  type: 'dsh-airp/message', sessionId, messageId: crypto.randomUUID(), role: 'assistant', text: '', reasoning: '',
  time: 1, turn: 1, step: 1, status: settlement.status === 'completed' ? 'settled' : 'interrupted', deleted: true,
  attemptId, settlement,
});

for (const status of ['completed', 'cancelled', 'interrupted', 'error'] as const) test(`native settlement refreshes once and reports the outcome: ${status}`, async t => {
  let reads = 0, checks = 0, submissions = 0, active = false, attemptId: string;
  const controller = new Controller(async id => id, async () => {}, () => active, (async (op) => {
    if (op === 'getSession') return ++reads === 1 ? initial : saved;
    assert.equal(op, 'getGenerationStatus');
    checks++;
    return running;
  }) as typeof rpc);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    submissions++;
    attemptId = JSON.parse(options.body).requestId;
    assert.deepEqual(controller.notices.snapshot(), { notice: null, details: [] });
    return Response.json({ ok: true, value: { attemptId, status: 'running' } }, { status: 202 });
  });
  await controller.select(sessionId);
  controller.notices.notify('old run notice');
  const pending = controller.regenerate(view);
  t.after(() => controller.dispose());
  await flush();
  assert.equal(controller.snapshot().running, true);
  active = true;
  controller.observeGeneration(sessionId, true, []);
  t.mock.timers.tick(120_000);
  await flush();
  assert.equal(checks, 0, 'healthy native runs do not read status while waiting');
  assert.equal(reads, 1);
  const result: NativeGenerationSettlement = { ...running, status, messageId: crypto.randomUUID(), candidateId: crypto.randomUUID(), sessionRevision: 3, globalsRevision: 2, error: status === 'error' || status === 'interrupted' ? { code: 'worker-error', message: 'process failed' } : null, nativeFailure: status === 'error' };
  await controller.refreshProjection(sessionId, { type: 'dsh-airp/revision', sessionId, sessionRevision: 3, globalsRevision: 2 }, () => false);
  assert.equal(reads, 1, 'native publication must not cause a second, competing read');
  active = false;
  controller.observeGeneration(sessionId, false, [terminalMarker(attemptId!, result)]);
  await pending;
  assert.equal(submissions, 1);
  assert.equal(reads, 2);
  assert.equal(checks, 0);
  assert.equal(controller.snapshot().current?.variables.affinity, 25);
  assert.equal(controller.snapshot().running, false);
  assert.equal(!!controller.notices.snapshot().notice, status === 'cancelled' || status === 'interrupted');
  if (status === 'cancelled') assert.match(controller.notices.snapshot().notice!.text, /已保存/);
  if (result.error) assert.deepEqual(controller.notices.snapshot().details, ['worker-error: process failed']);
});

test('lost admission receipt looks up the same request and does not submit again', async t => {
  let attemptId: string, submissions = 0;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    attemptId = JSON.parse(options.body).requestId;
    submissions++;
    throw new TypeError('offline before receipt');
  });
  const controller = new Controller(async id => id, async () => {}, () => false, (async (op, input) => {
    if (op === 'getSession') return initial;
    assert.equal(op, 'getGenerationStatus');
    assert.equal(input.attemptId, attemptId);
    assert.equal(input.includeText, true);
    return { ...running, status: 'completed', text: 'saved reply' };
  }) as typeof rpc);
  await controller.select(sessionId);
  assert.equal(await controller.generateInput(sessionId, 'hello', view), 'saved reply');
  assert.equal(submissions, 1);
});

test('a quick native settlement before the receipt returns the exact saved script result without a status RPC', async t => {
  const messageId = crypto.randomUUID(), candidateId = crypto.randomUUID();
  const original = 'canonical content';
  const settled: SessionView = {
    ...saved,
    messages: [...initial.messages, { role: 'assistant', id: messageId, sessionId, position: 1, revision: 1, speaker: '角色', selectedCandidateId: candidateId,
      candidates: [{ id: candidateId, text: original, createdAt: 1, source: 'model', stateAfter: { values: {} }, worldInfoTiming: {} }] }],
    display: [{ messageId, text: '<p>rendered content</p>' }],
  };
  let reads = 0;
  const controller = new Controller(async id => id, async () => {}, () => false, (async op => {
    assert.equal(op, 'getSession');
    return ++reads === 1 ? initial : settled;
  }) as typeof rpc);
  t.after(() => controller.dispose());
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const attemptId = JSON.parse(options.body).requestId;
    controller.observeGeneration(sessionId, false, [terminalMarker(attemptId, { ...running, status: 'completed', messageId, candidateId, sessionRevision: 3, globalsRevision: 2 })]);
    return Response.json({ ok: true, value: { attemptId, status: 'running' } }, { status: 202 });
  });
  await controller.select(sessionId);
  assert.equal(await controller.generateInput(sessionId, 'hello', view), original);
  assert.equal(reads, 2);
});

test('reconnection probes only the existing request when its native settlement is missing', async t => {
  let checks = 0, submissions = 0, attemptId: string;
  const controller = new Controller(async id => id, async () => {}, () => false, (async (op, input) => {
    if (op === 'getSession') return initial;
    assert.equal(op, 'getGenerationStatus');
    assert.equal(input.attemptId, attemptId);
    checks++;
    return { ...running, status: 'completed' };
  }) as typeof rpc);
  t.after(() => controller.dispose());
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    submissions++;
    attemptId = JSON.parse(options.body).requestId;
    return Response.json({ ok: true, value: { attemptId, status: 'running' } }, { status: 202 });
  });
  await controller.select(sessionId);
  const pending = controller.regenerate(view);
  await flush();
  assert.equal(checks, 0);
  controller.reconnectGeneration();
  await pending;
  assert.equal(checks, 1);
  assert.equal(submissions, 1);
});

test('disposing the controller releases observation without issuing native Stop', async t => {
  let stops = 0, checks = 0;
  t.mock.method(globalThis, 'fetch', async (_url, options) => Response.json({ ok: true, value: { attemptId: JSON.parse(options.body).requestId, status: 'running' } }, { status: 202 }));
  const controller = new Controller(async id => id, async () => { stops++; }, () => false, (async op => {
    if (op === 'getSession') return initial;
    checks++;
    return running;
  }) as typeof rpc);
  await controller.select(sessionId);
  const pending = controller.regenerate(view);
  await flush();
  controller.dispose();
  await pending;
  assert.equal(stops, 0);
  assert.equal(checks, 0);
});

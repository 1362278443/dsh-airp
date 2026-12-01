import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Routes } from '../src/host/bridge/routes.js';
import { defaultView } from '../src/host/runtime/sessions.js';
import { nativeGeneration } from './helpers/native-generation.js';
import type { GenerationStatus, NativeMessageMarker } from '../src/shared/core/protocol.js';
import { knownSessionMessages, SESSION_WINDOW_HEADER, SESSION_WINDOW_VERSION, unpackSessionWindow } from '../src/shared/core/session-window.js';
import { SnapshotWireCache } from '../src/shared/core/snapshot-wire.js';

test('AIRP returns a small receipt before the model finishes; disconnect and duplicate submission do not stop or repeat it', async context => {
  const replyText = 'new reply ' + 'x'.repeat(62_000);
  const providerEntered = Promise.withResolvers<AbortSignal | undefined>();
  const finish = Promise.withResolvers<void>();
  const preparing = Promise.withResolvers<void>();
  const finishPreparing = Promise.withResolvers<void>();
  const fixture = await nativeGeneration(async function* (options) {
    providerEntered.resolve(options.signal);
    await finish.promise;
    options.signal?.throwIfAborted();
    yield { type: 'block-end', index: 0, block: { type: 'text', text: replyText } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
  const handlers = new Map<string, (request: Request) => Promise<Response>>();
  const ctx = { connection: { fetch: { register(route: { path: string; fetch: (request: Request) => Promise<Response> }) {
    handlers.set(route.path, route.fetch);
    return async () => {};
  } } } };
  const routes = new Routes(ctx as never, fixture.storage, fixture.sessions.assets, fixture.sessions, fixture.generation, fixture.bridge);
  routes.register();
  const sessionId = fixture.view.session.id;
  const selected = randomUUID(), oldText = 'oldCandidate'.repeat(90_000), historyId = randomUUID(), messageId = randomUUID();
  const candidate = (id: string, text: string) => ({ id, text, createdAt: 1, source: 'model' as const, stateAfter: { values: { affinity: 20, nullable: null } }, worldInfoTiming: {} });
  fixture.storage.insertMessage(sessionId, { id: historyId, sessionId, position: 0, revision: 1, role: 'assistant', speaker: 'Mira', candidates: [candidate(selected, 'previous')], selectedCandidateId: selected });
  const target = randomUUID();
  fixture.storage.insertMessage(sessionId, { id: messageId, sessionId, position: 1, revision: 1, role: 'assistant', speaker: 'Mira', candidates: [candidate(target, 'original'), candidate(randomUUID(), oldText)], selectedCandidateId: target });
  const attemptId = randomUUID();
  const input = { sessionId, expectedRevision: fixture.storage.getSession(sessionId).revision, requestId: attemptId, action: 'candidate', view: defaultView() };
  const post = (path: string, body: unknown, signal?: AbortSignal) => handlers.get(`/api/airp/${path}`)!(new Request(`http://fixture.invalid/api/airp/${path}`, { method: 'POST', headers: { [SESSION_WINDOW_HEADER]: SESSION_WINDOW_VERSION }, body: JSON.stringify(body), signal }));
  const disconnect = new AbortController();
  const markers = () => fixture.agent.session.snapshotEvents().flatMap(event => {
    if (event.type !== 'user/message' || event.data.source.kind !== 'dsh-airp-projection') return [];
    const block = event.data.content[0];
    if (block?.type !== 'text' || !block.text.startsWith('{"type":"dsh-airp/message"')) return [];
    return [JSON.parse(block.text) as NativeMessageMarker];
  });
  const prepareCall = fixture.ctx.llm.prepareCall.bind(fixture.ctx.llm);
  context.mock.method(fixture.ctx.llm, 'prepareCall', async (...args: Parameters<typeof prepareCall>) => {
    preparing.resolve();
    await finishPreparing.promise;
    return prepareCall(...args);
  });
  try {
    for (const version of [null, '1']) {
      const headers = new Headers();
      if (version !== null) headers.set(SESSION_WINDOW_HEADER, version);
      const stale = await handlers.get('/api/airp/rpc')!(new Request('http://fixture.invalid/api/airp/rpc', {
        method: 'POST', headers, body: JSON.stringify({ op: 'editMessage', sessionId, expectedRevision: input.expectedRevision, messageId, text: 'unexpected write' }),
      }));
      assert.equal(stale.status, 400);
      assert.match((await stale.json()).error.message, /会话窗口协议版本不匹配/);
      assert.equal(fixture.storage.getSession(sessionId).revision, input.expectedRevision);
    }
    const originalBody = await (await post('rpc', { op: 'getSession', sessionId })).text();
    assert.equal(originalBody.split(oldText).length, 2, 'the old candidate must occur only once in the initial response');
    const original = unpackSessionWindow(JSON.parse(originalBody).value);
    const pending = post('generate', input, disconnect.signal);
    const stage = await Promise.race([preparing.promise.then(() => 'preparing'), pending.then(() => 'receipt')]);
    assert.equal(stage, 'preparing');
    assert.equal(fixture.storage.getSession(sessionId).activeAttemptId, null);
    disconnect.abort();
    const preparingStatus = await post('rpc', { op: 'getGenerationStatus', sessionId, attemptId });
    assert.equal(preparingStatus.status, 200);
    assert.equal((await preparingStatus.json()).value.status, 'running');
    finishPreparing.resolve();
    const receipt = await pending;
    assert.equal(receipt.status, 202);
    const body = await receipt.text();
    assert.ok(Buffer.byteLength(body) < 1024);
    assert.deepEqual(JSON.parse(body).value, { attemptId, status: 'running' });
    const providerSignal = await providerEntered.promise;
    const duplicate = await post('generate', input);
    assert.deepEqual((await duplicate.json()).value, { duplicate: true, attemptId, status: 'running' });
    assert.equal(providerSignal?.aborted, false);
    finish.resolve();
    let result: GenerationStatus | undefined;
    let notice: NativeMessageMarker | undefined;
    for (let index = 0; index < 200; index++) {
      const response = await post('rpc', { op: 'getGenerationStatus', sessionId, attemptId });
      const text = await response.text();
      assert.ok(Buffer.byteLength(text) < 1024);
      result = JSON.parse(text).value;
      notice = markers().find(marker => marker.attemptId === attemptId && marker.settlement);
      if (result?.status === 'completed' && notice) break;
      await delay(10);
    }
    assert.equal(result?.status, 'completed');
    assert.equal(notice?.settlement?.status, 'completed');
    assert.equal(notice?.settlement?.messageId, messageId);
    assert.equal('text' in notice.settlement, false, 'settlement only carries saved identities, not another copy of the output');
    const saved = fixture.storage.getMessage(sessionId, messageId);
    assert.equal(saved.role, 'assistant');
    if (saved.role === 'assistant') {
      assert.deepEqual(saved.candidates.map(entry => entry.text), ['original', oldText, replyText]);
      assert.equal(notice?.settlement?.candidateId, saved.selectedCandidateId);
    }
    const knownMessages = knownSessionMessages(original);
    const projected = markers().findLast(marker => marker.messageId === messageId && marker.text === replyText);
    assert.ok(projected?.textHash);
    const cache = new SnapshotWireCache();
    cache.rememberText(projected.textHash, projected.text);
    const confirmed = cache.capture();
    const refreshedBody = await (await post('rpc', { op: 'getSession', sessionId, snapshotCache: { messages: knownMessages, hashes: [...confirmed.keys()] } })).text();
    assert.ok(Buffer.byteLength(refreshedBody) < 16_384, 'refresh must not retransmit the native output, unchanged history, or host replay data');
    assert.equal(refreshedBody.includes(replyText), false);
    const refreshed = unpackSessionWindow(cache.unpack(JSON.parse(refreshedBody).value, confirmed) as Parameters<typeof unpackSessionWindow>[0], original);
    assert.equal(refreshed.messages[0], original.messages[0]);
    const expected = await fixture.sessions.getSession(sessionId);
    for (const row of [...expected.messages, ...(expected.runtime?.messages ?? [])])
      if (row.role === 'assistant') for (const candidate of row.candidates) delete candidate.modelMessage;
    assert.deepEqual(refreshed, expected);
    context.diagnostic(`old candidate: ${Buffer.byteLength(oldText)} B; native new reply: ${Buffer.byteLength(replyText)} B; receipt: ${Buffer.byteLength(body)} B; session refresh: ${Buffer.byteLength(refreshedBody)} B`);
    assert.equal(fixture.requests.length, 1);
  } finally {
    finishPreparing.resolve();
    finish.resolve();
    await routes.close();
    await fixture.close();
  }
});

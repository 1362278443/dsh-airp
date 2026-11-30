import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { rpc } from '../src/client/core/api.js';
import { Controller } from '../src/client/core/controller.js';
import { mergeSessionPage } from '../src/client/session/session-form-state.js';
import { contentHash } from '../src/host/storage/file-json.js';
import type { SessionView } from '../src/shared/core/protocol.js';
import { knownSessionBase, knownSessionMessages, packSessionWindow, SESSION_WINDOW_HEADER, SESSION_WINDOW_VERSION, unpackSessionWindow } from '../src/shared/core/session-window.js';
import { nativeGeneration } from './helpers/native-generation.js';

function roundTrip(view: SessionView, base?: SessionView): SessionView {
  const packed = packSessionWindow(view, contentHash, { base: base && knownSessionBase(base), known: base && knownSessionMessages(base) });
  return unpackSessionWindow(JSON.parse(JSON.stringify(packed)), base);
}

test('a historical candidate write updates inherited user state in both cold and incremental windows', async t => {
  const f = await nativeGeneration(async function* () {});
  t.after(() => f.close());
  const sessionId = f.view.session.id, messageId = randomUUID(), candidateId = randomUUID();
  f.storage.insertMessage(sessionId, { id: messageId, sessionId, position: 0, revision: 1, role: 'assistant', speaker: 'Mira',
    candidates: [{ id: candidateId, text: 'A', createdAt: 1, source: 'model', stateAfter: { values: { affinity: 20, nullable: null } }, worldInfoTiming: {} }], selectedCandidateId: candidateId });
  f.storage.insertMessage(sessionId, { id: randomUUID(), sessionId, position: 1, revision: 1, role: 'user', speaker: 'User', text: 'U', extra: {} });
  const base = roundTrip(await f.sessions.getSession(sessionId));
  const context = { actor: 'user' as const, sessionId }, target = { type: 'message' as const, messageId, candidateId };
  const original = await f.sessions.variables.read(context, { target });
  const saved = await f.sessions.variables.update(context, { target, expectedRevision: original.revision, operations: [{ op: 'replace', path: 'affinity', value: 88 }] });
  assert.equal(saved.succeeded.length, 1);
  const current = await f.sessions.getSession(sessionId);
  assert.deepEqual(current.runtime!.messages.map(message => message.variables.affinity), [88, 88]);
  assert.deepEqual(roundTrip(current, base), current);
  assert.deepEqual(roundTrip(current), current);
});

test('a cached 75-message page keeps its exact range after an older page arrives with stale resources', async t => {
  const f = await nativeGeneration(async function* () {});
  t.after(() => f.close());
  const id = f.view.session.id;
  for (let i = 0; i < 100; i++) f.storage.insertMessage(id, { sessionId: id, id: randomUUID(), position: i,
    revision: 1, role: 'user', text: String(i), speaker: 'User', extra: {} });
  const older = roundTrip(await f.sessions.getSession(id, undefined, undefined, { beforePosition: 25 }));
  const server = await f.sessions.getSession(id, undefined, undefined, { limit: 75 });
  server.runtime!.presetData = { name: 'new version at the same session revision' };
  const recent = roundTrip(server);
  const merged = mergeSessionPage(recent, older, 25);
  assert.equal(merged.messages.length, 100);
  assert.deepEqual(merged.runtime!.presetData, server.runtime!.presetData);
  const next = roundTrip(server, merged);
  assert.equal(next.messages.length, 75);
  assert.equal(next.beforePosition, 25);
  assert.deepEqual(next, server);

  const delayed = Promise.withResolvers<SessionView>();
  let pages = 0, reads = 0;
  const api = (async (op: string) => {
    if (op === 'getSession') return ++reads === 1 ? roundTrip({ ...server, runtime: { ...server.runtime!, presetData: older.runtime!.presetData } }) : recent;
    if (++pages === 1) return delayed.promise;
    return roundTrip({ ...older, runtime: { ...older.runtime!, presetData: server.runtime!.presetData },
      display: older.display.map(row => ({ ...row, text: 'new preset ' + row.text })) });
  }) as typeof rpc;
  const controller = new Controller(async session => session, async () => {}, () => false, api);
  await controller.select(id);
  const paging = controller.loadOlder();
  await controller.select(id);
  delayed.resolve(older);
  await paging;
  const current = controller.snapshot().current!;
  assert.equal(pages, 2);
  assert.equal(current.display[0].text, 'new preset 0');
  assert.equal(current.messages.length, 100);
  assert.deepEqual(roundTrip(server, current), server);
});

test('the window RPC rejects an unversioned session response', async t => {
  const sessionId = randomUUID();
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    assert.equal(new Headers(init.headers).get(SESSION_WINDOW_HEADER), SESSION_WINDOW_VERSION);
    return Response.json({ ok: true, value: { session: { id: sessionId }, messages: [] } });
  });
  await assert.rejects(rpc('getSession', { sessionId }), /会话窗口协议版本不匹配/);
});

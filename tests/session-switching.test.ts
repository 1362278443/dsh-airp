import test from 'node:test';
import assert from 'node:assert/strict';
import { Controller } from '../src/client/core/controller.js';
import { matchesNativeProjection, syncNativeProjection } from '../src/client/chat/projection-sync.js';
import type { NativeMessageMarker } from '../src/shared/core/protocol.js';
import type { SessionView } from '../src/shared/core/protocol.js';
import type { rpc } from '../src/client/core/api.js';
const view = (id: string, book = 'old', revision = 1): SessionView => ({ session: { id, revision, ...{ metadata: { title: '', worldbookIds: [book], legacy: {} }, characterId: 'c', model: { provider: 'p', model: 'm' }, activeAttemptId: null, createdAt: 1, updatedAt: 1, variableDefinition: { formatVersion: 1, schema: { type: 'object', properties: {}, required: [], additionalProperties: false } }, initialization: { sharedSource: 'empty', sharedState: { values: {} }, openings: [], openingId: null, stamp: { nowMs: 1, randomSeed: 'fixture' } } } }, display: [], globalsRevision: 1, globals: {}, warnings: [], worldbooks: [], messages: [], variables: {}, hasMore: false, beforePosition: null });
test('leaving a chat preserves its regex source context without retaining editable current state', async () => {
 const api = (async (_op: string, input: { sessionId: string }) => view(input.sessionId, 'chat-preset')) as typeof rpc;
 const controller = new Controller(async id => id, async () => {}, () => false, api);
 await controller.select('a'); controller.release('a');
 assert.equal(controller.snapshot().current, null);
 assert.deepEqual(controller.snapshot().recentContext, { sessionId: 'a', characterId: 'c', title: '' });
 await controller.select('b'); assert.equal(controller.snapshot().recentContext?.sessionId, 'b');
});
test('overlapping initial selections share one read, but reopening the same id starts a new epoch', async () => {
 const first = Promise.withResolvers<SessionView>(), second = Promise.withResolvers<SessionView>();
 let calls = 0;
 const controller = new Controller(async id=>id, async()=>{}, ()=>false, (async () => ++calls === 1 ? first.promise : second.promise) as typeof rpc);
 const original = controller.select('a', false), joined = controller.select('a');
 assert.equal(calls, 1);
 controller.release('a'); const reopened = controller.select('a');
 assert.equal(calls, 2);
 second.resolve(view('a','reopened',2)); await reopened;
 first.resolve(view('a','outdated',3)); await Promise.all([original,joined]);
 assert.deepEqual(controller.snapshot().current?.session.metadata.worldbookIds, ['reopened']);
});

test('a resumed native window retries an initial session read interrupted by disconnect', async () => {
 const interrupted = Promise.withResolvers<SessionView>();
 let reads = 0;
 const api = (async (op: string) => {
  assert.equal(op, 'getSession');
  return ++reads === 1 ? interrupted.promise : messageView('a', 3);
 }) as typeof rpc;
 const controller = new Controller(async id => id, async () => {}, () => false, api);
 const pending = controller.select('a');
 const resumed = syncNativeProjection(controller, 'a', [], { type: 'dsh-airp/revision', sessionId: 'a', sessionRevision: 3, globalsRevision: 1 }, false);
 interrupted.reject(new TypeError('Failed to fetch'));
 await Promise.all([pending, resumed]);
 assert.equal(controller.snapshot().current?.session.revision, 3);
 assert.equal(controller.snapshot().error, '');
 assert.equal(reads, 2);
});

test('reconnection replaces an unfinished initial session read even without a new native marker', async () => {
 const interrupted = Promise.withResolvers<SessionView>();
 let reads = 0;
 const api = (async (op: string, _input: unknown, signal?: AbortSignal) => {
  if (op === 'bootstrap') return { sessions: [{ id: 'a' }] };
  assert.equal(op, 'getSession');
  if (++reads === 1) {
   signal?.addEventListener('abort', () => interrupted.reject(signal.reason), { once: true });
   return interrupted.promise;
  }
  return messageView('a', 3);
 }) as typeof rpc;
 const controller = new Controller(async id => id, async () => {}, () => false, api);
 const original = controller.select('a');
 await controller.reconnect();
 assert.equal(controller.snapshot().current?.session.revision, 3);
 assert.equal(controller.snapshot().error, '');
 assert.equal(reads, 2);
 await original;
});

test('a catalog response sent before reconnect cannot clear the refreshed chat', async () => {
 const stale = Promise.withResolvers<unknown>();
 let catalogs = 0;
 const api = (async (op: string) => {
  if (op === 'bootstrap') return ++catalogs === 1 ? stale.promise : { sessions: [{ id: 'a' }] };
  assert.equal(op, 'getSession');
  return messageView('a', 3);
 }) as typeof rpc;
 const controller = new Controller(async id => id, async () => {}, () => false, api);
 await controller.select('a');
 const older = controller.load();
 await controller.reconnect();
 stale.resolve({ sessions: [] });
 await older;
 assert.equal(controller.owns('a'), true);
 assert.equal(controller.snapshot().current?.session.id, 'a');
});

test('stale switch response cannot overwrite another selection epoch', async () => {
 const gate = Promise.withResolvers<SessionView>();
 const api = (async (op: string, request: { sessionId: string }) => op === 'getSession' ? view(request.sessionId) : gate.promise) as typeof rpc;
 const controller = new Controller(async id => id, async () => {}, () => false, api);
 await controller.select('a'); const saving = controller.changeSessionResources('a', { worldbookIds: ['new'] });
 await controller.select('b'); await controller.select('a'); gate.resolve(view('a', 'new', 2));
 assert.equal(await saving, null); assert.deepEqual(controller.snapshot().current?.session.metadata.worldbookIds, ['old']);
});

test('projection freshness distinguishes offscreen history from a missing recent row or a newer global revision', () => {
 const recent = { ...view('a'), hasMore:true, beforePosition:50 };
 const marker = { sessionId:'a', messageId:'older', messagePosition:49, messageRevision:2 } as NativeMessageMarker;
 assert.equal(matchesNativeProjection(recent, [marker], null), true);
 assert.equal(matchesNativeProjection(recent, [{ ...marker, messagePosition:50 }], null), false);
 assert.equal(matchesNativeProjection(recent, [marker], { type:'dsh-airp/revision', sessionId:'a', sessionRevision:1, globalsRevision:2 }), false);
 assert.equal(matchesNativeProjection(recent, [{ ...marker, globalsRevision:2 }], null), false);
});
test('failed switch retains confirmed selection and serializes clicks', async () => {
 const gate = Promise.withResolvers<SessionView>(); let writes = 0;
 const api = (async (op: string, request: { sessionId: string }) => { if (op === 'getSession') return view(request.sessionId); writes++; return gate.promise; }) as typeof rpc;
 const controller = new Controller(async id => id, async () => {}, () => false, api);
 await controller.select('a'); const saving = controller.changeSessionResources('a', { worldbookIds: ['new'] });
 assert.equal(await controller.changeSessionResources('a', { worldbookIds: ['other'] }), null);
 gate.reject(new Error('conflict')); await assert.rejects(saving, /conflict/);
 assert.deepEqual(controller.snapshot().current?.session.metadata.worldbookIds, ['old']); assert.equal(controller.snapshot().settingsBusy, false); assert.equal(writes, 1);
});
test('same-session refresh cannot invalidate a confirmed switch', async () => {
 const gate = Promise.withResolvers<SessionView>();
 const api = (async (op: string, request: { sessionId: string }) => op === 'getSession' ? view(request.sessionId) : gate.promise) as typeof rpc;
 const controller = new Controller(async id => id, async () => {}, () => false, api);
 await controller.select('a'); const saving = controller.changeSessionResources('a', { worldbookIds: ['new'] });
 await controller.select('a'); gate.resolve(view('a', 'new', 2)); await saving;
 assert.deepEqual(controller.snapshot().current?.session.metadata.worldbookIds, ['new']);
 await controller.select('a'); assert.equal(controller.snapshot().current?.session.revision, 2);
});
test('late refreshes preserve independently newer globals and existing variable names', async () => {
 const gate = Promise.withResolvers<SessionView>(); let calls = 0;
 const fresh = { ...view('a'), globalsRevision: 2, globals: { existing: 'do not overwrite', count: 1 } };
 const api = (async () => ++calls === 1 ? fresh : gate.promise) as typeof rpc;
 const controller = new Controller(async id => id, async () => {}, () => false, api);
 await controller.select('a'); const pending = controller.select('a');
 gate.resolve({ ...view('a'), globalsRevision: 1, globals: { count: 0 } }); await pending;
 assert.deepEqual(controller.snapshot().current?.globals, fresh.globals);
 assert.equal(controller.snapshot().current?.globalsRevision, 2);
 controller.update({ current: { ...view('a', 'newer', 2), globalsRevision: 1, globals: {} } });
 assert.deepEqual(controller.snapshot().current?.globals, fresh.globals);
 assert.equal(controller.snapshot().current?.session.revision, 2);
});

const messageView = (id: string, revision = 1, text = 'saved'): SessionView => {
 const current = view(id, 'old', revision);
 current.messages = [{ id: 'message', role: 'assistant', speaker: '角色', candidates: [{ id: 'variant', text, createdAt: 1, source: 'model', stateAfter: {}, worldInfoTiming: {} }], selectedCandidateId: 'variant', sessionId: '00000000-0000-4000-8000-000000000001', position: 0, revision: 1 }];
 return current;
};
for (const operation of ['editMessage', 'rollbackTo', 'selectVariant'] as const) {
 test(`${operation} cannot apply a result after switching away and back`, async () => {
  const gate = Promise.withResolvers<SessionView>();
  const api = (async (op: string, request: { sessionId: string }) => op === 'getSession' ? messageView(request.sessionId) : gate.promise) as typeof rpc;
  const controller = new Controller(async id => id, async () => {}, () => false, api);
  await controller.select('a');
  const input = { sessionId: 'a', expectedRevision: 1, messageId: 'message' };
  const saving = operation === 'editMessage' ? controller.editMessage({ ...input, text: 'edited' }) : operation === 'rollbackTo' ? controller.rollbackTo(input) : controller.selectVariant({ ...input, variantId: 'other' });
  assert.equal(controller.snapshot().messageBusy, true);
  await controller.select('b'); await controller.select('a'); gate.resolve(messageView('a', 2, 'edited'));
  assert.equal(await saving, null);
  assert.equal(controller.snapshot().current?.messages[0].candidates[0].text, 'saved');
  assert.equal(controller.snapshot().messageBusy, false);
 });
}
test('message submission locks other messages, settings and regenerate until its failure', async () => {
 const gate = Promise.withResolvers<SessionView>(); let writes = 0;
 const api = (async (op: string, request: { sessionId: string }) => { if (op === 'getSession') return messageView(request.sessionId); writes++; return gate.promise; }) as typeof rpc;
 const controller = new Controller(async id => id, async () => {}, () => false, api);
 await controller.select('a');
 const saving = controller.editMessage({ sessionId: 'a', expectedRevision: 1, messageId: 'message', text: 'draft' });
 assert.equal(await controller.rollbackTo({ sessionId: 'a', expectedRevision: 1, messageId: 'message' }), null);
 assert.equal(await controller.changeSessionResources('a', { worldbookIds: ['new'] }), null);
 await controller.regenerate({ isMobile: false, firstDisplayedMessageId: 'message', inputText: 'keep draft' });
 assert.equal(controller.snapshot().running, false);
 gate.reject(new Error('revision conflict')); await assert.rejects(saving, /revision conflict/);
 assert.equal(controller.snapshot().current?.messages[0].candidates[0].text, 'saved');
 assert.equal(controller.snapshot().messageBusy, false); assert.equal(writes, 1);
});
test('a branch is available in the library without reopening it after switching away', async () => {
 const opening = Promise.withResolvers<void>(), complete = Promise.withResolvers<void>();
 const opened: string[] = [];
 const api = (async (op: string, input: { sessionId: string }) => op === 'getSession' ? messageView(input.sessionId) : { id: 'child' }) as typeof rpc;
 const controller = new Controller(async (id, shouldOpen) => {
  opening.resolve(); await complete.promise;
  if (shouldOpen?.()) opened.push(id);
  return id;
 }, async () => {}, () => false, api);
 controller.update({ bootstrap: { sessions: [{ id: 'a' }, { id: 'b' }] } as never });
 await controller.select('a');
 const pending = controller.forkAtMessage({ sessionId: 'a', messageId: 'message', expectedRevision: 1 });
 await opening.promise; await controller.select('b'); complete.resolve(); await pending;
 assert.deepEqual(opened, []);
 assert.equal(controller.owns('child'), true);
 assert.equal(controller.snapshot().current?.session.id, 'b');
 assert.equal(controller.snapshot().messageBusy, false);
});
test('message mutation sends the captured revision and keeps canonical text on error', async () => {
 let sent: unknown;
 const api = (async (op: string, input: { sessionId: string }) => { if (op === 'getSession') return messageView(input.sessionId, 3); sent = input; throw new Error('conflict'); }) as typeof rpc;
 const controller = new Controller(async id => id, async () => {}, () => false, api);
 await controller.select('a');
 await assert.rejects(controller.editMessage({ sessionId: 'a', expectedRevision: 3, messageId: 'message', text: 'changed' }), /conflict/);
 assert.deepEqual(sent, { sessionId: 'a', expectedRevision: 3, messageId: 'message', text: 'changed' });
 assert.equal(controller.snapshot().current?.messages[0].candidates[0].text, 'saved');
 sent = undefined;
 await assert.rejects(controller.editMessage({ sessionId: 'a', expectedRevision: 2, messageId: 'message', text: 'stale' }), /聊天已更新/);
 assert.equal(sent, undefined);
});
test('native activity and settings submissions block message mutations', async () => {
 let running = true, writes = 0;
 const gate = Promise.withResolvers<SessionView>();
 const api = (async (op: string, input: { sessionId: string }) => { if (op === 'getSession') return messageView(input.sessionId); writes++; return gate.promise; }) as typeof rpc;
 const controller = new Controller(async id => id, async () => {}, () => running, api);
 await controller.select('a');
 const input = { sessionId: 'a', expectedRevision: 1, messageId: 'message', text: 'draft' };
 assert.equal(await controller.editMessage(input), null);
 running = false;
 const saving = controller.changeSessionResources('a', { worldbookIds: ['new'] });
 assert.equal(await controller.editMessage(input), null);
 gate.resolve(messageView('a', 2)); await saving;
 assert.equal(writes, 1);
});
test('message error from an abandoned session does not appear in the new session', async () => {
 const gate = Promise.withResolvers<SessionView>();
 const api = (async (op: string, input: { sessionId: string }) => op === 'getSession' ? messageView(input.sessionId) : gate.promise) as typeof rpc;
 const controller = new Controller(async id => id, async () => {}, () => false, api);
 await controller.select('a');
 const saving = controller.editMessage({ sessionId: 'a', expectedRevision: 1, messageId: 'message', text: 'draft' });
 await controller.select('b'); gate.reject(new Error('old failure'));
 assert.equal(await saving, null); assert.equal(controller.snapshot().error, '');
 assert.equal(controller.snapshot().current?.session.id, 'b');
});
test('regenerate produces a cryptographic UUID on HTTP browsers without randomUUID', async t => {
 const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
 let entropyReads = 0, sent: Record<string, unknown> | undefined;
 Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { getRandomValues(bytes: Uint8Array) { entropyReads++; bytes.fill(0xab); return bytes; } } });
 t.after(() => { if (descriptor) Object.defineProperty(globalThis, 'crypto', descriptor); });
 t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => { sent = JSON.parse(String(init.body)); return Response.json({ ok: true, value: { duplicate: true } }); });
 const api = (async (_op: string, input: { sessionId: string }) => messageView(input.sessionId)) as typeof rpc;
 const controller = new Controller(async id => id, async () => {}, () => false, api);
 await controller.select('a');
 await controller.regenerate({ isMobile: true, firstDisplayedMessageId: 'message', inputText: 'unsent draft' });
 assert.equal(entropyReads, 1);
 assert.match(String(sent?.requestId), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
 assert.equal(sent?.action, 'regenerate'); assert.equal(sent?.expectedRevision, 1);
 assert.equal(sent?.input, undefined); assert.equal(controller.snapshot().running, false);
});
test('regenerate failure after leaving and returning cannot surface a stale error', async t => {
 const gate = Promise.withResolvers<Response>();
 t.mock.method(globalThis, 'fetch', () => gate.promise);
 const api = (async (_op: string, input: { sessionId: string }) => messageView(input.sessionId)) as typeof rpc;
 const controller = new Controller(async id => id, async () => {}, () => false, api);
 await controller.select('a');
 const generating = controller.regenerate({ isMobile: false, firstDisplayedMessageId: 'message', inputText: '' });
 await controller.select('b'); await controller.select('a'); gate.reject(new Error('old generation failure'));
 await generating; assert.equal(controller.snapshot().error, ''); assert.equal(controller.snapshot().running, false);
});
test('a same-session refresh preserves a confirmed message edit and newer globals', async () => {
 const gate = Promise.withResolvers<SessionView>();
 const initial = { ...messageView('a'), globalsRevision: 2, globals: { storyCount: 9 } };
 const api = (async (op: string) => op === 'getSession' ? initial : gate.promise) as typeof rpc;
 const controller = new Controller(async id => id, async () => {}, () => false, api);
 await controller.select('a');
 const saving = controller.editMessage({ sessionId: 'a', expectedRevision: 1, messageId: 'message', text: 'edited' });
 await controller.select('a'); gate.resolve(messageView('a', 2, 'edited'));
 assert.equal((await saving)?.session.revision, 2);
 assert.equal(controller.snapshot().current?.messages[0].candidates[0].text, 'edited');
 assert.deepEqual(controller.snapshot().current?.globals, { storyCount: 9 });
 assert.equal(controller.snapshot().messageBusy, false);
});

test('an older native row loads its page without discarding the recent-page cursor or message order', async () => {
 const page = (first: number, last: number, hasMore: boolean): SessionView => ({ ...view('a'), messages: Array.from({ length: last - first + 1 }, (_, index) => ({ id: `message-${first + index}`, sessionId: 'a', position: first + index, revision: 1, role: 'user' as const, speaker: 'User', text: `body ${first + index}`, extra: {} })), display: Array.from({ length: last - first + 1 }, (_, index) => ({ messageId: `message-${first + index}`, text: `body ${first + index}` })), hasMore, beforePosition: first });
 const calls: number[] = [];
 const api = (async (op: string, input: { sessionId: string; beforePosition?: number }) => {
  if (op === 'getSession') return page(100, 149, true);
  assert.equal(op, 'getMessagesPage'); assert.equal(input.sessionId, 'a');
  calls.push(input.beforePosition!);
  return input.beforePosition === 50 ? page(0, 49, false) : page(50, 99, true);
 }) as typeof rpc;
 const controller = new Controller(async id => id, async () => {}, () => false, api);
 await controller.select('a');
 assert.equal(typeof controller.loadMessagePage, 'function', 'native rows require an explicit needed-page loader');
 await controller.loadMessagePage('a', 'message-10', 10);
 assert.equal(controller.snapshot().current?.messages.length, 100);
 assert.equal(controller.snapshot().current?.beforePosition, 100);
 assert.equal(controller.snapshot().current?.hasMore, true);
 assert.equal(controller.snapshot().current?.messages[0].id, 'message-0');
 await controller.loadMessagePage('a', 'message-10', 10);
 assert.deepEqual(calls, [50]);
 await controller.loadOlder();
 assert.deepEqual(controller.snapshot().current?.messages.map(message => message.position), Array.from({ length: 150 }, (_, index) => index));
 assert.deepEqual(calls, [50, 100]);
 assert.equal(controller.snapshot().current?.hasMore, false);
});

test('visible native rows in adjacent older pages wait for the current page instead of losing a request', async () => {
 const page = (first: number, last: number, hasMore: boolean): SessionView => ({ ...view('a'), messages: Array.from({ length: last - first + 1 }, (_, index) => ({ id: `message-${first + index}`, sessionId: 'a', position: first + index, revision: 1, role: 'user' as const, speaker: 'User', text: `body ${first + index}`, extra: {} })), display: [], hasMore, beforePosition: first });
 const firstPage = Promise.withResolvers<SessionView>(), calls: number[] = [];
 const api = (async (op: string, input: { beforePosition?: number }) => {
  if (op === 'getSession') return page(100, 149, true);
  calls.push(input.beforePosition!);
  return calls.length === 1 ? firstPage.promise : page(50, 99, true);
 }) as typeof rpc;
 const controller = new Controller(async id => id, async () => {}, () => false, api);
 await controller.select('a');
 const first = controller.loadMessagePage('a', 'message-49', 49);
 const second = controller.loadMessagePage('a', 'message-50', 50);
 firstPage.resolve(page(0, 49, false));
 await Promise.all([first, second]);
 assert.deepEqual(calls, [50, 100]);
 assert.equal(controller.snapshot().current?.messages.some(message => message.id === 'message-50'), true);
 assert.equal(controller.snapshot().current?.hasMore, false);
});

test('a still-needed visible page is requeued after its response is older than the current revision', async () => {
 const page = (revision: number, position: number): SessionView => ({ ...view('a', 'preset', revision), messages: [{ id: `message-${position}`, sessionId: 'a', position, revision: 1, role: 'user', speaker: 'User', text: `body ${position}`, extra: {} }], display: [], beforePosition: position, hasMore: position > 0 });
 const delayed = Promise.withResolvers<SessionView>(), calls: number[] = [];
 const api = (async (op: string, input: { beforePosition?: number }) => { if (op === 'getSession') return page(1, 50); calls.push(input.beforePosition!); return calls.length === 1 ? delayed.promise : page(2, 0); }) as typeof rpc;
 const controller = new Controller(async id => id, async () => {}, () => false, api);
 await controller.select('a');
 const pending = controller.loadMessagePage('a', 'message-0', 0);
 controller.update({ current: page(2, 50) }); delayed.resolve(page(1, 0));
 await pending;
 assert.deepEqual(calls, [50, 50]);
 assert.equal(controller.snapshot().current?.session.revision, 2);
 assert.equal(controller.snapshot().current?.messages.some(message => message.id === 'message-0'), true);
});

test('marker and revision updates coalesce into one getSession and an in-flight read does not duplicate when a newer revision arrives', async () => {
 const first = Promise.withResolvers<SessionView>();
 let calls = 0;
 const api = (async (op: string) => {
  assert.equal(op, 'getSession');
  return ++calls === 1 ? view('a', 'old', 1) : first.promise;
 }) as typeof rpc;
 const controller = new Controller(async id => id, async () => {}, () => false, api);
 await controller.select('a');
 const markerRefresh = controller.refreshProjection('a', { type: 'dsh-airp/revision', sessionId: 'a', sessionRevision: 1, globalsRevision: 1 }, cur => cur.session.revision >= 2);
 const revisionRefresh = controller.refreshProjection('a', { type: 'dsh-airp/revision', sessionId: 'a', sessionRevision: 2, globalsRevision: 1 }, cur => cur.session.revision >= 2);
 await Promise.resolve();
 assert.equal(calls, 2, 'back-to-back marker and revision updates must coalesce into a single getSession');
 const whileInFlight = controller.select('a', false, { type: 'dsh-airp/revision', sessionId: 'a', sessionRevision: 2, globalsRevision: 1 });
 assert.equal(calls, 2, 'an in-flight getSession must not be duplicated when a revision update arrives');
 first.resolve(view('a', 'new', 2));
 await Promise.all([markerRefresh, revisionRefresh, whileInFlight]);
 assert.equal(calls, 2);
 assert.equal(controller.snapshot().current?.session.revision, 2);
});

test('a variable acknowledgement includes pages loaded while its recent window was in flight', async () => {
 const page = (start: number, revision: number): SessionView => ({ ...view('a', 'preset', revision),
  messages: Array.from({ length: 50 }, (_, i) => ({ id: `m-${start+i}`, sessionId: 'a', revision: 1, position: start+i,
   role: 'user', speaker: 'User', text: String(start+i), extra: {} })), beforePosition: start, hasMore: start > 0 });
 const gate = Promise.withResolvers<SessionView>();
 let reads = 0, pages = 0;
 const api = (async (op: string) => op === 'getSession' ? (++reads === 1 ? page(50, 1) : gate.promise) : page(0, ++pages)) as typeof rpc;
 const controller = new Controller(async id => id, async () => {}, () => false, api);
 await controller.select('a');
 const refreshing = controller.refreshLoadedHistory('a');
 await controller.loadOlder();
 assert.equal(controller.snapshot().current?.messages.length, 100);
 gate.resolve(page(50, 2));
 await refreshing;
 assert.equal(controller.snapshot().current?.session.revision, 2);
 assert.equal(controller.snapshot().current?.messages.length, 100);
 assert.equal(controller.snapshot().current?.hasMore, false);
 assert.equal(pages, 2);
});

test('a newer notification during a read gets one follow-up even if its marker remains stale', async () => {
 const gate = Promise.withResolvers<SessionView>();
 let reads = 0;
 const api = (async () => {
  if (++reads > 3) throw Error('unexpected repeated read');
  return reads === 2 ? gate.promise : view('a', 'preset', reads);
 }) as typeof rpc;
 const controller = new Controller(async id => id, async () => {}, () => false, api);
 await controller.select('a');
 const reading = controller.select('a');
 const newer = controller.refreshProjection('a', { type: 'dsh-airp/revision', sessionId: 'a', sessionRevision: 3, globalsRevision: 1 }, () => false);
 await Promise.resolve();
 gate.resolve(view('a', 'preset', 2));
 await Promise.all([reading, newer]);
 assert.equal(reads, 3);
 assert.equal(controller.snapshot().current?.session.revision, 3);
});

test('coalesced idle notifications retain the read needed to clear a cached attempt', async () => {
 const running = view('a'); running.session.activeAttemptId = 'attempt';
 let calls = 0;
 const api = (async () => ++calls === 1 ? running : view('a', 'preset', 2)) as typeof rpc;
 const controller = new Controller(async id => id, async () => {}, () => false, api);
 await controller.select('a');
 const revision = { type: 'dsh-airp/revision' as const, sessionId: 'a', sessionRevision: 1, globalsRevision: 1 };
 await Promise.all([syncNativeProjection(controller, 'a', [], revision, false, true),
  syncNativeProjection(controller, 'a', [], revision, false, false)]);
 assert.equal(calls, 2);
 assert.equal(controller.snapshot().current?.session.activeAttemptId, null);
});

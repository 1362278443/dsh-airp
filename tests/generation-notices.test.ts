import test from 'node:test';
import assert from 'node:assert/strict';
import { Controller } from '../src/client/core/controller.js';
import type { SessionView } from '../src/shared/core/protocol.js';
import type { rpc } from '../src/client/core/api.js';
import type { NoticeSnapshot } from '../src/client/core/conversation-notices.js';
const current: SessionView = { session: { id: 'session', revision: 1, ...{ metadata:{title:'test',worldbookIds:[],legacy:{}}, characterId:'character', model:{provider:'p',model:'m'}, activeAttemptId:null, createdAt:1, updatedAt:1, variableDefinition: { formatVersion: 1, schema: { type: 'object', properties: {}, required: [], additionalProperties: false } }, initialization: { sharedSource: 'empty', sharedState: { values: {} }, openings: [], openingId: null, stamp: { nowMs: 1, randomSeed: 'fixture' } } } }, display: [], warnings: [], globalsRevision: 1, globals: {}, worldbooks: [], messages: [{ id:'message', role:'user', speaker:'User', text: 'hello', extra: {}, sessionId: 'session', position: 0, revision: 1 }], variables: {}, hasMore: false, beforePosition: null };
for (const nativeFailure of [false, true]) test(`generation error nativeFailure=${nativeFailure} preserves cause and only announces unreported failure`, async t => {
 t.mock.method(globalThis, 'fetch', async () => new Response(`data: ${JSON.stringify({type:'started',attemptId:'00000000-0000-4000-8000-000000000001',revision:2})}\n\ndata: ${JSON.stringify({type:'error',attemptId:'00000000-0000-4000-8000-000000000001',code:'worker-error',message:'process failed',nativeFailure})}\n\n`, {headers:{'Content-Type':'text/event-stream'}}));
 const controller = new Controller(async id => id, async () => {}, () => false, (async () => current) as typeof rpc);
 await controller.select('session'); await controller.regenerate({isMobile:false,firstDisplayedMessageId:null,inputText:''});
 assert.equal(!!controller.notices.snapshot().notice, !nativeFailure);
 assert.deepEqual(controller.notices.snapshot().details, ['worker-error: process failed']);
});

for (const status of ['cancelled', 'error', 'interrupted'] as const) test(`saved ${status} snapshot reaches the controller with its real notice`, async t => {
 const attemptId = '00000000-0000-4000-8000-000000000001', sessionId = '00000000-0000-4000-8000-000000000002', messageId = '00000000-0000-4000-8000-000000000003', candidateId = '00000000-0000-4000-8000-000000000004';
 const initial = structuredClone(current);
 initial.session.id = sessionId; initial.session.characterId = '00000000-0000-4000-8000-000000000005';
 initial.messages = [{ id: messageId, sessionId, position: 0, revision: 1, role: 'user', speaker: 'User', text: 'hello', extra: {} }]; initial.variables = { affinity: 20 };
 const saved: SessionView = { ...initial, session: { ...initial.session, revision: 3 }, variables: { affinity: 25 }, globals: { saved: 5 }, globalsRevision: 2, messages: [{ id: messageId, sessionId, position: 0, revision: 1, role: 'assistant', speaker: 'Mira', candidates: [{ id: candidateId, text: 'accepted prefix', stateAfter: { values: { affinity: 25 } }, worldInfoTiming: {}, source: 'model', createdAt: 1 }], selectedCandidateId: candidateId }], display: [{ messageId, text: 'accepted prefix' }] };
 const terminal = status === 'cancelled' ? { type: 'cancelled', attemptId, revision: 3 } : { type: 'error', attemptId, code: 'worker-error', message: 'real failure', revision: 3 };
 t.mock.method(globalThis, 'fetch', async () => new Response([ { type: 'started', attemptId, revision: 2 }, { type: 'settled', attemptId, status, messageId, candidateId, view: saved }, terminal ].map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } }));
 const controller = new Controller(async id => id, async () => {}, () => false, (async () => initial) as typeof rpc);
 let sawSaved = false;
 controller.subscribe(() => { if (controller.snapshot().current?.variables.affinity === 25) { sawSaved = true; assert.equal(controller.snapshot().current?.globalsRevision, 2); } });
 await controller.select(sessionId); await controller.regenerate({ isMobile: false, firstDisplayedMessageId: null, inputText: '' });
 assert.equal(sawSaved, true);
 assert.equal(controller.snapshot().current?.variables.affinity, 25);
 assert.match(controller.notices.snapshot().notice!.text, status === 'cancelled' ? /取消/ : /保存/);
 if (status !== 'cancelled') assert.ok(controller.notices.snapshot().details.includes('worker-error: real failure'));
});

for (const ending of ['confirmed', 'missing', 'newer', 'disconnected', 'projection-ahead', 'newer-globals'] as const) test(`session read after generation: ${ending}`, async t => {
 const sessionId = crypto.randomUUID();
 const base = structuredClone(current);
 Object.assign(base.session, { id:sessionId, characterId:crypto.randomUUID() });
 Object.assign(base.messages[0], { sessionId, id:crypto.randomUUID() });
 const settled = { ...base, session: { ...base.session, revision:3 }, globalsRevision:3, globals:{ score:3 } };
 if (ending === 'newer-globals') Object.assign(base, { globalsRevision:4, globals:{score:4} });
 let reads = 0;
 const controller = new Controller(async id=>id, async()=>{}, ()=>false, (async () => ++reads === 1 ? base : settled) as typeof rpc);
 await controller.select(sessionId);
 let savedCommits = 0, prior = controller.snapshot().current;
 controller.subscribe(() => {
  const next = controller.snapshot().current;
  if (next !== prior && next?.session.revision === 3) savedCommits++;
  prior = next;
 });
 t.mock.method(globalThis, 'fetch', async (_url, init) => {
  const attemptId = JSON.parse(init.body).requestId;
  if (ending === 'projection-ahead') await controller.refreshProjection(sessionId, null, view => view.globalsRevision >= 4);
  const { session, messages, variables, hasMore, beforePosition, display } = settled;
  const finished = { type:'completed', attemptId, session, messages, variables, hasMore, beforePosition, display, revision:3, finish:{kind:'stop',detail:{}} };
  if (ending === 'newer') { finished.revision++; finished.session = {...settled.session, revision:4}; }
  const events = [...(ending === 'missing' ? [] : [{ type:'settled', attemptId, candidateId:null, messageId:null, status:'completed', view:settled }]),
    ...(ending === 'disconnected' ? [] : [finished])];
  return new Response(events.map(event=>`data: ${JSON.stringify(event)}\n\n`).join(''), {headers:{'Content-Type':'text/event-stream'}});
 });
 await controller.regenerate({isMobile:false, firstDisplayedMessageId:null, inputText:''});
 if (ending !== 'disconnected') assert.equal(controller.snapshot().error, '');
 assert.equal(reads, ending === 'confirmed' ? 1 : 2, 'recover only when the stream did not confirm the authoritative view');
 if (ending === 'confirmed') assert.equal(savedCommits, 1, 'a matching completed event must not recommit the same view');
});

test('regeneration clears the previous run notice before sending and preserves the new failure', async t => {
 const controller = new Controller(async id => id, async () => {}, () => false, (async () => current) as typeof rpc);
 await controller.select('session');
 controller.notices.generationTerminal('error', false, 'old run failure', true);
 controller.notices.notify('old run notice');
 const sent: NoticeSnapshot[] = [];
 t.mock.method(globalThis, 'fetch', async () => {
  sent.push(controller.notices.snapshot());
  const attemptId = '00000000-0000-4000-8000-000000000001';
  return new Response([{ type: 'started', attemptId, revision: 2 }, { type: 'error', attemptId, code: 'worker-error', message: 'new run failure', nativeFailure: true }].map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } });
 });
 await controller.regenerate({ isMobile: false, firstDisplayedMessageId: null, inputText: '' });
 assert.deepEqual(sent[0], { notice: null, details: [] });
 assert.deepEqual(controller.notices.snapshot().details, ['worker-error: new run failure']);
 assert.equal(controller.notices.snapshot().notice, null);
});

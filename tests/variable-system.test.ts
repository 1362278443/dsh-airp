import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ToolCallId } from '@deepseek-ai/dsh-llm';
import type { StreamChunk } from '@deepseek-ai/dsh-llm';
import { nativeGeneration } from './helpers/native-generation.js';
import { Storage } from '../src/host/storage/storage.js';
import { AssetService } from '../src/host/assets/assets.js';
import { CompatRunner } from '../src/host/runtime/compat-runner.js';
import { Sessions, defaultView } from '../src/host/runtime/sessions.js';
import { selectedCandidate } from '../src/shared/core/message.js';
import type { JsonObject } from '../src/shared/core/model.js';

const call = (index: number, name: string, args: object): StreamChunk => ({ type: 'block-end', index: 1, block: { type: 'tool-call', id: ToolCallId(`integration-${index}`), name, arguments: JSON.stringify(args) } });

// Catches native prefixes, candidate sources and durable edits diverging across one lifecycle.
test('two openings → multistep cancellation → candidate edits → tail deletion → restart', async () => {
 let phase: 'cancelled' | 'candidate' = 'cancelled', step = 0;
 const f = await nativeGeneration(async function* (_options, index) {
  step++;
  if (phase === 'cancelled' && step === 1) {
   yield { type: 'block-end', index: 0, block: { type: 'text', text: '<% incvar("affinity"); %>Accepted <%= getvar("affinity") %>.' } };
   yield call(index, 'update_variables', { operations: [{ op: 'add', path: 'affinity', value: 5 }] });
  } else if (phase === 'cancelled') {
   yield { type: 'block-end', index: 0, block: { type: 'text', text: ' Later <%= getvar("affinity", { noCache: true }) %>.' } };
   yield call(index, 'get_variables', { paths: ['affinity'] });
  } else if (step === 1) {
   yield { type: 'block-end', index: 0, block: { type: 'text', text: 'New candidate.' } };
   yield call(index, 'update_variables', { operations: [{ op: 'add', path: 'affinity', value: 2 }] });
  } else yield call(index, 'finish_turn', {});
  yield { type: 'finish', reason: { kind: 'tool-calls' } };
 });
 let reopened: Storage | undefined, reopenedRunner: CompatRunner | undefined;
 try {
  const character = f.storage.getAsset(f.view.session.characterId!), body = character.data.data as JsonObject;
  const a = randomUUID(), b = randomUUID();
  body.first_mes = 'Opening A.'; body.alternate_greetings = ['Opening B.'];
  (body.extensions as JsonObject).dsh_airp = { state: { formatVersion: 1, schema: { type: 'object', properties: { affinity: { type: 'number' }, nullable: { type: ['string', 'null'] } }, required: ['affinity', 'nullable'], additionalProperties: false }, initialValues: { affinity: 20, nullable: null } }, openings: [{ id: a }, { id: b, initialOverrides: { affinity: 80 } }] };
  await f.storage.saveAsset(character.id, character.revision, character.contentHash, character.name, { data: character.data, bindings: character.bindings });
  f.storage.deleteSession(f.view.session.id, f.view.session.revision);
  let view = await f.sessions.createSession({ characterId: character.id }, defaultView(), undefined, f.view.session.id);
  const opening = view.messages[0];
  assert.equal(opening.role, 'assistant'); if (opening.role !== 'assistant') return;
  assert.deepEqual(opening.candidates.map(candidate => [candidate.text, candidate.source, candidate.stateAfter.values]), [['Opening A.', 'greeting', { affinity: 20, nullable: null }], ['Opening B.', 'greeting', { affinity: 80, nullable: null }]]);
  view = await f.sessions.selectVariant({ sessionId: view.session.id, expectedRevision: view.session.revision, messageId: opening.id, variantId: opening.candidates[1].id });
  assert.equal(view.session.initialization.openingId, b);
  assert.deepEqual((await f.sessions.variables.read({ sessionId: view.session.id }, { target: { type: 'session' } })).source, { type: 'message', messageId: opening.id, candidateId: opening.candidates[1].id });
  assert.deepEqual(view.variables, { affinity: 80, nullable: null });
  const receipts: JsonObject[] = [];
  f.ctx.on('tools/result', exec => {
   if (phase !== 'cancelled') return;
   const attempt = f.storage.listAttempts(view.session.id)[0];
   receipts.push({ name: exec.name, values: structuredClone(attempt.workingState.values), text: (attempt.execution as JsonObject).body && ((attempt.execution as JsonObject).body as JsonObject).text, status: attempt.status });
   if (exec.name === 'get_variables') f.agent.cancel({ kind: 'user' });
  });
  const cancelledId = randomUUID(), context = { actor: 'user' as const, sessionId: view.session.id }, target = { type: 'session' as const };
  await f.bridge.submit({ sessionId: view.session.id, expectedRevision: view.session.revision, requestId: cancelledId, action: 'normal', input: 'Begin the story.', view: defaultView() }, async () => {}, new AbortController().signal);
  view = await f.sessions.getSession(view.session.id);
  assert.deepEqual(receipts, [{ name: 'update_variables', values: { affinity: 86, nullable: null }, text: 'Accepted 81.', status: 'running' }, { name: 'get_variables', values: { affinity: 86, nullable: null }, text: 'Accepted 81. Later 86.', status: 'running' }]);
  assert.deepEqual(view.messages.map(message => message.role), ['assistant', 'user', 'assistant']);
  assert.equal(view.messages[1].role === 'user' && view.messages[1].text, 'Begin the story.');
  const reply = view.messages[2]; assert.equal(reply.role, 'assistant'); if (reply.role !== 'assistant') return;
  const cancelled = selectedCandidate(reply);
  assert.equal(cancelled.text, 'Accepted 81. Later 86.'); assert.equal(cancelled.source, 'model');
  assert.deepEqual(cancelled.stateAfter.values, { affinity: 86, nullable: null });
  assert.equal(f.storage.getAttempt(view.session.id, cancelledId)!.status, 'cancelled');
  assert.equal(f.storage.getAttempt(view.session.id, cancelledId)!.variableSuccessCount, 2);
  assert.deepEqual((await f.sessions.variables.read(context, { target })).source, { type: 'message', messageId: reply.id, candidateId: cancelled.id });
  phase = 'candidate'; step = 0;
  const completedId = randomUUID();
  await f.bridge.submit({ sessionId: view.session.id, expectedRevision: view.session.revision, requestId: completedId, action: 'candidate', view: defaultView() }, async () => {}, new AbortController().signal);
  view = await f.sessions.getSession(view.session.id);
  const replacement = selectedCandidate(view.messages[2]);
  assert.equal(replacement.text, 'New candidate.'); assert.equal(replacement.source, 'model');
  assert.deepEqual(replacement.stateAfter.values, { affinity: 82, nullable: null });
  assert.equal(f.storage.getAttempt(view.session.id, completedId)!.status, 'completed');
  assert.equal(view.messages[2].role === 'assistant' && view.messages[2].candidates.length, 2);
  assert.deepEqual((await f.sessions.variables.read(context, { target })).source, { type: 'message', messageId: reply.id, candidateId: replacement.id });
  const read = await f.sessions.variables.read(context, { target });
  const edited = await f.sessions.variables.update(context, { target, expectedRevision: read.revision, operations: [{ op: 'add', path: 'affinity', value: 3 }] });
  assert.deepEqual(edited.values, { affinity: 85, nullable: null }); assert.deepEqual(edited.source, read.source);
  const history = { type: 'message' as const, messageId: reply.id, candidateId: cancelled.id };
  const old = await f.sessions.variables.read(context, { target: history });
  const historical = await f.sessions.variables.update(context, { target: history, expectedRevision: old.revision, operations: [{ op: 'add', path: 'affinity', value: 1 }] });
  assert.deepEqual(historical.values, { affinity: 87, nullable: null }); assert.deepEqual(historical.source, history);
  view = await f.sessions.getSession(view.session.id); assert.deepEqual(view.variables, { affinity: 85, nullable: null });
  assert.equal(selectedCandidate(view.messages[2]).text, 'New candidate.');
  view = await f.sessions.rollbackTo(view.session.id, view.session.revision, reply.id);
  assert.deepEqual(view.messages.map(message => message.role), ['assistant', 'user']);
  assert.deepEqual(view.variables, { affinity: 80, nullable: null });
  assert.deepEqual((await f.sessions.variables.read(context, { target })).source, { type: 'message', messageId: opening.id, candidateId: opening.candidates[1].id });
  await assert.rejects(f.sessions.variables.read(context, { target: history }), { code: 'not-found' });
  const nativeLog = f.agent.session.snapshotEvents();
  f.storage.close(); reopened = await Storage.open(f.storage.root); reopenedRunner = new CompatRunner();
  const restoredSessions = new Sessions(reopened, new AssetService(reopened), reopenedRunner, { defaultSelection: () => ({ provider: 'fixture', model: 'native-model' }), validate: async () => ({}) });
  const restored = await restoredSessions.getSession(view.session.id);
  assert.deepEqual(restored.messages, view.messages); assert.deepEqual(restored.variables, { affinity: 80, nullable: null });
  assert.deepEqual((await restoredSessions.variables.read(context, { target })).source, { type: 'message', messageId: opening.id, candidateId: opening.candidates[1].id });
  assert.deepEqual(reopened.listAttempts(view.session.id).map(attempt => [attempt.id, attempt.status]), [[cancelledId, 'cancelled'], [completedId, 'completed']]);
  assert.equal(restored.session.activeAttemptId, null); assert.deepEqual(f.agent.session.snapshotEvents(), nativeLog);
 } finally { await reopenedRunner?.close(); reopened?.close(); await f.close(); }
});

test('native MVU generation persists business namespaces and separate Core metadata across restart', async () => {
 const f = await nativeGeneration(async function* () {
  yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Accepted <UpdateVariable>_.add("hp", 2);</UpdateVariable>' } };
  yield { type: 'finish', reason: { kind: 'stop' } };
 });
 let reopened: Storage | undefined, runner: CompatRunner | undefined;
 try {
  const character = f.storage.getAsset(f.view.session.characterId!), body = character.data.data as JsonObject;
  body.first_mes = '<initvar>{hp:10}</initvar>Opening';
  (body.extensions as JsonObject).dsh_airp = { state: { formatVersion: 1, schema: { type: 'object', properties: { schema: { type: 'string' }, stat_data: { type: 'object', properties: { hp: { type: 'number' } }, required: ['hp'], additionalProperties: false } }, required: ['schema', 'stat_data'], additionalProperties: false }, initialValues: { schema: 'business', stat_data: { hp: 10 } } } };
  await f.storage.saveAsset(character.id, character.revision, character.contentHash, character.name, { data: character.data, bindings: character.bindings });
  f.storage.deleteSession(f.view.session.id, f.view.session.revision);
  const initial = await f.sessions.createSession({ characterId: character.id }, defaultView(), undefined, f.view.session.id), requestId = randomUUID();
  await f.bridge.submit({ sessionId: initial.session.id, expectedRevision: initial.session.revision, requestId, action: 'normal', input: 'Begin', view: defaultView() }, async () => {}, new AbortController().signal);
  const view = await f.sessions.getSession(initial.session.id), candidate = selectedCandidate(view.messages.at(-1)!);
  assert.equal(f.storage.getAttempt(initial.session.id, requestId)!.status, 'completed');
  assert.deepEqual(candidate.stateAfter.values, { schema: 'business', stat_data: { hp: 12 } });
  assert.ok(candidate.stateAfter.mvu?.schema);
  assert.deepEqual(view.variables, candidate.stateAfter.values); assert.deepEqual(view.mvu, candidate.stateAfter.mvu);
  const runtimeMessage = view.runtime?.messages.at(-1);
  assert.deepEqual(runtimeMessage?.variables, candidate.stateAfter.values); assert.deepEqual(runtimeMessage?.mvu, candidate.stateAfter.mvu);
  const read = await f.sessions.variables.read({ sessionId: initial.session.id }, { target: { type: 'session' } });
  assert.deepEqual(read.values, candidate.stateAfter.values); assert.deepEqual('mvu' in read ? read.mvu : undefined, candidate.stateAfter.mvu);
  f.storage.close(); reopened = await Storage.open(f.storage.root); runner = new CompatRunner();
  const restored = await new Sessions(reopened, new AssetService(reopened), runner, { defaultSelection: () => ({ provider: 'fixture', model: 'native-model' }), validate: async () => ({}) }).getSession(initial.session.id);
  assert.deepEqual(selectedCandidate(restored.messages.at(-1)!).stateAfter, candidate.stateAfter);
  assert.deepEqual(restored.variables, view.variables); assert.deepEqual(restored.mvu, view.mvu);
 } finally { await runner?.close(); reopened?.close(); await f.close(); }
});

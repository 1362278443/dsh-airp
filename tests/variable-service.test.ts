import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Storage } from '../src/host/storage/storage.js';
import { AssetService } from '../src/host/assets/assets.js';
import { CompatRunner } from '../src/host/runtime/compat-runner.js';
import { ContractError } from '../src/shared/core/model.js';
import type { Attempt, AssistantMessage, JsonObject, VariableDefinition } from '../src/shared/core/model.js';
import { validateRpcRequest } from '../src/shared/core/protocol.js';
import { VariableService } from '../src/host/variables/service.js';

const definition: VariableDefinition = { formatVersion: 1, schema: { type: 'object', properties: { n: { type: 'number', maximum: 10 }, fixed: { type: 'number', readOnly: true }, nested: { type: 'object', properties: { locked: { type: 'number', readOnly: true }, free: { type: 'number' } }, required: ['locked', 'free'], additionalProperties: false } }, required: ['n', 'fixed'], additionalProperties: false }, initialValues: { n: 1, fixed: 2 } };
const target = { type: 'session' as const };
async function fixture(withMessage = true, config = definition) {
 const root = await mkdtemp(join(tmpdir(), 'airp-variable-service-')), storage = await Storage.open(root), assets = new AssetService(storage), runner = new CompatRunner();
 await assets.ensureDefaults();
 const session = storage.createSession({ characterId: null, metadata: { title: 'Service', worldbookIds: [], legacy: {} }, model: { provider: 'deepseek-official', model: 'test' }, createdAt: 1, variableDefinition: config, initialization: { sharedSource: 'character', sharedState: { values: config.initialValues ?? {} }, openings: [], openingId: null, stamp: { nowMs: 1, randomSeed: 'service-test' } } });
 const firstId = randomUUID(), secondId = randomUUID();
 const message: AssistantMessage = { id: randomUUID(), sessionId: session.id, role: 'assistant', speaker: 'Mira', position: 0, revision: 1, selectedCandidateId: firstId, candidates: [{ id: firstId, text: 'first', stateAfter: { values: { n: 1, fixed: 2 } }, source: 'imported', createdAt: 1, worldInfoTiming: {} }, { id: secondId, text: 'second', stateAfter: { values: { n: 3, fixed: 2 } }, source: 'imported', createdAt: 1, worldInfoTiming: {} }] };
 if (withMessage) storage.insertMessage(session.id, message);
 const service = new VariableService(storage, runner), context = { actor: 'user' as const, sessionId: session.id };
 return { root, storage, runner, service, context, session, message, firstId, secondId, close: async () => { await runner.close(); storage.close(); await rm(root, { recursive: true, force: true }); } };
}
async function startAttempt(f: Awaited<ReturnType<typeof fixture>>): Promise<Attempt> {
 const session = f.storage.getSession(f.session.id), snapshot = await f.storage.readSnapshot(session.id);
 const attempt: Attempt = { id: randomUUID(), sessionId: session.id, status: 'running', action: 'normal', input: 'hello', view: { isMobile: false, firstDisplayedMessageId: null, inputText: '' }, targetMessageId: null, targetVariantId: null, baseRevision: session.revision, startedRevision: session.revision + 1, preparedChatML: [], preparedMessages: [], effectiveCallConfig: { provider: 'deepseek-official', model: 'test', contextTokens: null, unsupported: [] }, workingState: { values: { n: 1, fixed: 2, nested: { locked: 3, free: 4 } }, worldInfoTiming: {} }, resources: snapshot.resources, revisions: snapshot.revisions, stamp: { nowMs: 1, randomSeed: 'generation' }, tokenCounts: {}, activatedWorldInfo: [], warnings: [], rawReply: null, partial: '', reasoning: '', usage: null, finish: null, error: null, createdAt: 1, completedAt: null };
 f.storage.transaction(() => { session.activeAttemptId = attempt.id; f.storage.saveSession(session.id, session.revision, session, { allowActiveAttempt: true }); f.storage.createAttempt(attempt); });
 return attempt;
}

test('session read revisions bind the candidate and reject saving after a candidate switch', async () => {
 const f = await fixture();
 try {
  const read = await f.service.read(f.context, { target });
  assert.deepEqual(read.source, { type: 'message', messageId: f.message.id, candidateId: f.firstId });
  f.storage.selectCandidate(f.session.id, f.message.id, f.secondId);
  const before = f.storage.getMessage(f.session.id, f.message.id);
  await assert.rejects(f.service.update(f.context, { target, expectedRevision: read.revision, operations: [{ op: 'add', path: 'n', value: 1 }] }), { code: 'revision-conflict' });
  assert.deepEqual(f.storage.getMessage(f.session.id, f.message.id), before);
 } finally { await f.close(); }
});

test('user may change readOnly fields and batch saves the successful prefix exactly once', async () => {
 const f = await fixture();
 try {
  const read = await f.service.read(f.context, { target });
  const result = await f.service.update(f.context, { target, expectedRevision: read.revision, operations: [{ op: 'add', path: 'n', value: 4 }, { op: 'add', path: 'n', value: 10 }, { op: 'replace', path: 'fixed', value: 8 }] });
  assert.deepEqual(result.values, { n: 5, fixed: 8 });
  assert.deepEqual(result.succeeded.map((item: any) => item.index), [0, 2]);
  assert.deepEqual(result.failed.map((item: any) => [item.index, item.code]), [[1, 'schema']]);
  assert.equal(f.storage.getMessage(f.session.id, f.message.id).revision, 2);
  await assert.rejects(f.service.update(f.context, { target, expectedRevision: read.revision, operations: [{ op: 'add', path: 'n', value: 4 }] }), { code: 'revision-conflict' });
  const retry = await f.service.update(f.context, { target, expectedRevision: result.revision, operations: [{ op: 'add', path: 'n', value: 10 }] });
  assert.deepEqual(retry.values, { n: 5, fixed: 8 });
  assert.equal(f.storage.getMessage(f.session.id, f.message.id).revision, 2);
 } finally { await f.close(); }
});

test('whole object replacement is atomic and applies rules before final schema validation', async () => {
 const f = await fixture(true, { ...definition, rulesSource: 'registerVariableRules(z.any().transform(s => ({...s,n:s.n+1})));' });
 try {
  const read = await f.service.read(f.context, { target }), before = f.storage.getMessage(f.session.id, f.message.id);
  const bad = await f.service.replace(f.context, { target, expectedRevision: read.revision, values: { n: 3, fixed: 'illegal' } });
  assert.equal(bad.failed[0].code, 'schema'); assert.deepEqual(bad.succeeded, []);
  assert.deepEqual(f.storage.getMessage(f.session.id, f.message.id), before);
  const good = await f.service.replace(f.context, { target, expectedRevision: read.revision, values: { n: 3, fixed: 9 } });
  assert.deepEqual(good.values, { n: 4, fixed: 9 });
  assert.equal(good.succeeded.length, 1);
 } finally { await f.close(); }
});

test('global writes have their own revision and unconstrained tree without changing session snapshots', async () => {
 const f = await fixture();
 try {
  const before = f.storage.getSession(f.session.id), message = f.storage.getMessage(f.session.id, f.message.id), globalTarget = { type: 'global' as const };
  const read = await f.service.read({}, { target: globalTarget });
  assert.equal(read.schema, undefined);
  const result = await f.service.update({ actor: 'user' }, { target: globalTarget, expectedRevision: read.revision, operations: [{ op: 'insert', path: '', key: 'arbitrary', value: { list: [1, 2] } }, { op: 'insert', path: 'arbitrary.list', index: 2, value: true }] });
  assert.deepEqual(result.values, { arbitrary: { list: [1, 2, true] } });
  assert.deepEqual(result.revision, { type: 'global', revision: 2 });
  assert.deepEqual(f.storage.getSession(f.session.id), before); assert.deepEqual(f.storage.getMessage(f.session.id, f.message.id), message);
  await assert.rejects(f.service.replace({ actor: 'user' }, { target: globalTarget, expectedRevision: read.revision, values: {} }), { code: 'revision-conflict' });
 } finally { await f.close(); }
});

test('all user snapshot targets freeze during generation and global remains independently writable', async () => {
 const f = await fixture();
 try {
  const read = await f.service.read(f.context, { target }), historical = { type: 'message' as const, messageId: f.message.id, candidateId: f.secondId };
  const historyRead = await f.service.read(f.context, { target: historical });
  const session = f.storage.getSession(f.session.id); session.activeAttemptId = randomUUID(); f.storage.saveSession(session.id, session.revision, session, { allowActiveAttempt: true });
  for (const [writeTarget, revision] of [[target, read.revision], [historical, historyRead.revision]] as const) await assert.rejects(f.service.replace(f.context, { target: writeTarget, expectedRevision: revision, values: { n: 2, fixed: 3 } }), { code: 'busy' });
  const globals = await f.service.read(f.context, { target: { type: 'global' } });
  const result = await f.service.replace(f.context, { target: { type: 'global' }, expectedRevision: globals.revision, values: { independent: true } });
  assert.deepEqual(result.values, { independent: true });
 } finally { await f.close(); }
});

test('validation cannot retarget a save or bypass a generation that begins before commit', async () => {
 const f = await fixture();
 try {
  const run = f.runner.run.bind(f.runner), read = await f.service.read(f.context, { target });
  f.runner.run = async (...args: Parameters<CompatRunner['run']>) => { const result = await run(...args); f.storage.selectCandidate(f.session.id, f.message.id, f.secondId); return result; };
  await assert.rejects(f.service.replace(f.context, { target, expectedRevision: read.revision, values: { n: 4, fixed: 2 } }), { code: 'revision-conflict' });
  assert.deepEqual(f.storage.getMessage(f.session.id, f.message.id).candidates.map(item => item.stateAfter.values), [{ n: 1, fixed: 2 }, { n: 3, fixed: 2 }]);
  const fresh = await f.service.read(f.context, { target });
  f.runner.run = async (...args: Parameters<CompatRunner['run']>) => { const result = await run(...args); const session = f.storage.getSession(f.session.id); session.activeAttemptId = randomUUID(); f.storage.saveSession(session.id, session.revision, session, { allowActiveAttempt: true }); return result; };
  await assert.rejects(f.service.replace(f.context, { target, expectedRevision: fresh.revision, values: { n: 4, fixed: 2 } }), { code: 'busy' });
 } finally { await f.close(); }
});

test('path reads distinguish missing and null, return schema and never recalculate rules', async () => {
 const f = await fixture(true, { ...definition, rulesSource: 'throw Error("get must not execute this");' });
 try {
  const result = await f.service.read(f.context, { target, paths: ['n', 'missing'] });
  assert.equal(result.kind, 'paths'); assert.equal('values' in result, false);
  assert.deepEqual(result.entries, [{ path: 'n', found: true, value: 1, schema: { type: 'number', maximum: 10 } }, { path: 'missing', found: false }]);
  const globals = await f.service.read({}, { target: { type: 'global' } });
  await f.service.replace({ actor: 'user' }, { target: { type: 'global' }, expectedRevision: globals.revision, values: { nil: null } });
  const nullRead = await f.service.read({}, { target: { type: 'global' }, paths: ['nil', 'toString'] });
  assert.deepEqual(nullRead.entries, [{ path: 'nil', found: true, value: null }, { path: 'toString', found: false }]);
 } finally { await f.close(); }
});

test('no snapshot reads initialization but user writes cannot create a hidden snapshot', async () => {
 const f = await fixture(false);
 try {
  const read = await f.service.read(f.context, { target });
  assert.deepEqual(read.values, { n: 1, fixed: 2 }); assert.deepEqual(read.source, { type: 'initialization', openingId: null });
  await assert.rejects(f.service.replace(f.context, { target, expectedRevision: read.revision, values: { n: 2, fixed: 2 } }), { code: 'no-snapshot' });
  assert.equal(f.storage.getLastMessage(f.session.id), null);
 } finally { await f.close(); }
});

test('save failures expose no acknowledged write or snapshot notification', async () => {
 const f = await fixture();
 try {
  const before = await f.service.read(f.context, { target }), events: unknown[] = [];
  const unsubscribe = f.service.subscribe(f.context, { target }, event => { events.push(event); });
  f.storage.saveCandidateState = () => { throw new ContractError('injected durable write failure', 'storage-error'); };
  await assert.rejects(f.service.update(f.context, { target, expectedRevision: before.revision, operations: [{ op: 'add', path: 'n', value: 1 }] }), { code: 'storage-error' });
  assert.deepEqual((await f.service.read(f.context, { target })).values, { n: 1, fixed: 2 }); assert.deepEqual(events, []); unsubscribe();
 } finally { await f.close(); }
});

test('historical subscriptions stay fixed and notify unavailable after their candidate is removed', async () => {
 const f = await fixture();
 try {
  const historical = { type: 'message' as const, messageId: f.message.id, candidateId: f.firstId }, events: any[] = [];
  const unsubscribe = f.service.subscribe(f.context, { target: historical }, event => { events.push(event); });
  f.storage.deleteLastReply(f.session.id, f.storage.getSession(f.session.id).revision, f.message.id);
  await f.service.refresh(f.session.id);
  assert.deepEqual(events, [{ type: 'unavailable', source: historical }]); unsubscribe();
 } finally { await f.close(); }
});

test('new RPC binds target and revisions while rejecting identity impersonation and old native writes', () => {
 const sessionId = randomUUID(), expectedRevision = { type: 'session', sessionRevision: 2, source: { type: 'message', messageId: randomUUID(), candidateId: randomUUID() }, messageRevision: 1 };
 const input = { op: 'variables.update', sessionId, target, expectedRevision, operations: [{ op: 'add', path: 'n', value: 1 }] };
 assert.deepEqual(validateRpcRequest(input), input);
 for (const extra of [{ actor: 'model' }, { requestId: randomUUID() }, { actor: 'initialization' }, { expectedRevision: 2 }, { target: { type: 'message', messageId: randomUUID() } }]) assert.throws(() => validateRpcRequest({ ...input, ...extra }));
 assert.throws(() => validateRpcRequest({ op: 'setVariable', scope: 'global', expectedRevision: 1, name: 'x', value: 1 }));
});

test('generation writes checkpoint each item and full replacement cannot bypass nested readOnly', async () => {
 const f = await fixture();
 try {
  const attempt = await startAttempt(f), context = { actor: 'model' as const, sessionId: f.session.id, requestId: attempt.id }, read = await f.service.read(context, { target });
  const bad = await f.service.replace(context, { target, expectedRevision: read.revision, values: { n: 5, fixed: 2, nested: { locked: 9, free: 4 } } });
  assert.equal(bad.failed[0].code, 'permission'); assert.equal(f.storage.getAttempt(f.session.id, attempt.id)!.workingState.values.n, 1);
  const result = await f.service.update(context, { target, expectedRevision: read.revision, operations: [{ op: 'add', path: 'n', value: 2 }, { op: 'replace', path: 'fixed', value: 9 }] });
  assert.equal(result.succeeded.length, 1); assert.equal(result.failed[0].code, 'permission');
  assert.equal(f.storage.getAttempt(f.session.id, attempt.id)!.workingState.values.n, 3);
  assert.equal(f.storage.getMessage(f.session.id, f.message.id).candidates[0].stateAfter.values.n, 1);
  await assert.rejects(f.service.read({ ...context, requestId: randomUUID() }, { target }), { code: 'busy' });
 } finally { await f.close(); }
});

test('cancelling a later generation item keeps the acknowledged first checkpoint', async () => {
 const f = await fixture();
 try {
  const attempt = await startAttempt(f), context = { actor: 'model' as const, sessionId: f.session.id, requestId: attempt.id }, read = await f.service.read(context, { target });
  const abort = new AbortController(), run = f.runner.run.bind(f.runner);
  f.runner.run = async (op, input: any, stamp, signal) => {
   if (op === 'variables' && input.action === 'item' && input.index === 1) {
    assert.equal(f.storage.getAttempt(f.session.id, attempt.id)!.workingState.values.n, 3);
    const timer = setTimeout(() => abort.abort(), 25);
    try { return await run(op, { ...input, definition: { ...input.definition, rulesSource: 'while(true){}' } }, stamp, signal); }
    finally { clearTimeout(timer); }
   }
   return run(op, input, stamp, signal);
  };
  await assert.rejects(f.service.update(context, { target, expectedRevision: read.revision, operations: [{ op: 'add', path: 'n', value: 2 }, { op: 'add', path: 'n', value: 2 }] }, abort.signal), /取消/);
  const saved = f.storage.getAttempt(f.session.id, attempt.id)!;
  assert.equal(saved.variableSuccessCount, 1); assert.equal(saved.workingState.values.n, 3);
  assert.equal(f.storage.getMessage(f.session.id, f.message.id).candidates[0].stateAfter.values.n, 1);
 } finally { await f.close(); }
});

test('generation checkpoint failures never acknowledge a successful operation', async () => {
 const f = await fixture();
 try {
  const attempt = await startAttempt(f), context = { actor: 'model' as const, sessionId: f.session.id, requestId: attempt.id }, read = await f.service.read(context, { target });
  f.storage.saveAttemptCheckpoint = () => { throw new ContractError('injected checkpoint failure', 'storage-error'); };
  await assert.rejects(f.service.update(context, { target, expectedRevision: read.revision, operations: [{ op: 'add', path: 'n', value: 2 }] }), { code: 'storage-error' });
  assert.equal(f.storage.getAttempt(f.session.id, attempt.id)!.workingState.values.n, 1);
 } finally { await f.close(); }
});

test('model full replacement cannot initialize an optional readOnly field', async () => {
 const f = await fixture();
 try {
  const result = await f.runner.run<any>('variables', { action: 'replace', definition: { ...definition, schema: { ...definition.schema, properties: { ...definition.schema.properties as JsonObject, optionalFixed: { type: 'number', readOnly: true } } } }, actor: 'model', state: { values: { n: 1, fixed: 2 } }, replacement: { n: 1, fixed: 2, optionalFixed: 3 } }, { nowMs: 1, randomSeed: 'replace' });
  assert.equal(result.ok, false); assert.equal(result.error.code, 'permission');
 } finally { await f.close(); }
});

test('subscriptions follow current session source, keep fixed message source and stop after unsubscribe', async () => {
 const f = await fixture();
 try {
  const sessionEvents: any[] = [], messageEvents: any[] = [];
  const stop = f.service.subscribe(f.context, { target }, event => { sessionEvents.push(event); });
  const fixed = { type: 'message' as const, messageId: f.message.id, candidateId: f.firstId };
  const stopFixed = f.service.subscribe(f.context, { target: fixed }, event => { messageEvents.push(event); });
  f.storage.selectCandidate(f.session.id, f.message.id, f.secondId);
  await f.service.refresh(f.session.id);
  assert.equal(sessionEvents[0].snapshot.source.candidateId, f.secondId);
  assert.equal(messageEvents[0].snapshot.source.candidateId, f.firstId);
  stop(); stopFixed(); await f.service.refresh(f.session.id);
  assert.equal(sessionEvents.length, 1); assert.equal(messageEvents.length, 1);
 } finally { await f.close(); }
});

test('global save failure never acknowledges a successful draft', async () => {
 const f = await fixture();
 try {
  const read = await f.service.read({}, { target: { type: 'global' } });
  f.storage.saveGlobals = () => { throw new ContractError('injected global save failure', 'storage-error'); };
  await assert.rejects(f.service.replace({ actor: 'user' }, { target: { type: 'global' }, expectedRevision: read.revision, values: { success: true } }), { code: 'storage-error' });
  assert.deepEqual(f.storage.getGlobals(), { revision: 1, values: {} });
 } finally { await f.close(); }
});

test('native state separates MVU metadata and preserves inactive candidate bookkeeping across edits', async () => {
 const config: VariableDefinition = { formatVersion: 1, schema: { type: 'object', properties: { n: { type: 'number' }, stat_data: { type: 'object' } }, additionalProperties: false }, mvu: { schemaScripts: [] } };
 const f = await fixture(true, config);
 try {
  const state = { values: { n: 1, stat_data: { bond: 5 } }, mvu: { schema: { type: 'object', properties: { bond: { type: 'number', required: true } } }, display_data: null, delta_data: { bond: '4->5' }, initialized_lorebooks: { Book: [] } } };
  const other = { values: { n: 3, stat_data: { bond: 2 } }, mvu: { schema: '没有用别管这个', initialized_lorebooks: {} } };
  const message = f.storage.getMessage(f.session.id, f.message.id) as AssistantMessage;
  message.candidates[0].stateAfter = state;
  message.candidates[1].stateAfter = other;
  f.storage.saveMessage(f.session.id, message.revision, message);
  const read = await f.service.read(f.context, { target });
  assert.equal(read.kind, 'all');
  if (read.kind !== 'all') throw Error('Expected full state');
  assert.deepEqual(read.values, state.values); assert.deepEqual(read.mvu, state.mvu);
  const changed = await f.service.update(f.context, { target, expectedRevision: read.revision, operations: [{ op: 'replace', path: 'n', value: 7 }] });
  assert.equal(changed.failed.length, 0);
  assert.deepEqual(changed.values, { ...state.values, n: 7 }); assert.deepEqual(changed.mvu, state.mvu);
  const saved = f.storage.getMessage(f.session.id, f.message.id) as AssistantMessage;
  assert.deepEqual(saved.candidates[0].stateAfter, { ...state, values: { ...state.values, n: 7 } });
  assert.deepEqual(saved.candidates[1].stateAfter, other);
 } finally { await f.close(); }
});

test('acknowledged deltas include derived rule changes and omit rejected operations', async () => {
 const f = await fixture(true, { ...definition, rulesSource: 'registerVariableRules(z.any().transform(next => ({...next,fixed:next.n*2})));' });
 try {
  const read = await f.service.read(f.context, { target });
  const write = await f.service.update(f.context, { target, expectedRevision: read.revision, operations: [{ op: 'add', path: 'n', value: 2 }, { op: 'replace', path: 'n', value: 'bad' }] });
  assert.deepEqual(write.values, { n: 3, fixed: 6 });
  assert.deepEqual(write.delta?.baseRevision, read.revision);
  assert.deepEqual(write.delta?.patches, [{ op: 'set', path: ['values', 'n'], value: 3 }, { op: 'set', path: ['values', 'fixed'], value: 6 }]);
  assert.equal(write.succeeded.length, 1); assert.equal(write.failed.length, 1);
 } finally { await f.close(); }
});

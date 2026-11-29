import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionSeq } from '@deepseek-ai/dsh-session';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { selectedCandidate } from '../src/shared/core/message.js';
import { settlementFixture } from './helpers/generation-settlement.js';
import { defaultView } from '../src/host/runtime/sessions.js';
import { nativeGeneration } from './helpers/native-generation.js';
import { CompatRunner } from '../src/host/runtime/compat-runner.js';
import { Storage } from '../src/host/storage/storage.js';
import { Generation } from '../src/host/generation/generation.js';
import { ModelBridge } from '../src/host/generation/model-bridge.js';
import { GenerationWorkingState } from '../src/host/generation/generation-state.js';

function durableInput(f: Awaited<ReturnType<typeof settlementFixture>>): SessionEvent[] {
  return [
    { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: f.run.attempt.native!.turn } },
    { type: 'user/message', seq: SessionSeq(1), time: 1, surfaceOp: 'append', data: JSON.parse(JSON.stringify(f.run.attempt.native!.inputMessage)) },
  ];
}

test('recovery after +5 checkpoint before native tool result never executes the item again', async () => {
  const f = await settlementFixture('candidate');
  try {
    await f.sessions.variables.update({ sessionId: f.view.session.id, actor: 'model', requestId: f.run.attempt.id }, { target: { type: 'session' }, expectedRevision: (await f.sessions.variables.read({ sessionId: f.view.session.id, actor: 'model', requestId: f.run.attempt.id }, { target: { type: 'session' } })).revision, operations: [{ op: 'add', path: 'affinity', value: 5 }] });
    const input = durableInput(f);
    await f.release();
    const runWorker = f.runner.run.bind(f.runner);
    f.runner.run = (op, input, stamp, signal) => {
      if (op === 'variables' || op === 'compile' || op === 'process') throw Error('acknowledged rules/input must not replay');
      return runWorker(op, input, stamp, signal);
    };
    const result = await f.generation.reconcileGeneration(f.run.attempt.id, input);
    assert.equal(result.status, 'interrupted');
    assert.equal(selectedCandidate(f.storage.getLastMessage(f.view.session.id)!).stateAfter.values.affinity, 25);
    assert.equal(f.storage.getAttempt(f.view.session.id, f.run.attempt.id)!.variableSuccessCount, 1);
    assert.equal(f.requests.length, 0);
  } finally { await f.close(); }
});

test('SQL commit before publication recovery retains stable candidate and global identities', async () => {
  const f = await settlementFixture('candidate');
  try {
    f.run.working.save(() => {
      f.run.working.checkpoint.body = { raw: '<%= incvar("affinity") %>', output: 'accepted', hold: '', state: { finals: 1 }, text: 'accepted', source: { eventSeq: 10, blockIndex: 0 }, finalized: true };
      f.run.attempt.workingState.values.affinity = 25; f.run.attempt.variableSuccessCount = 1;
      f.run.working.checkpoint.globals.values = { saved: 5 };
    });
    const event = f.event('<%= incvar("affinity") %>');
    await f.generation.settle(f.run.attempt, event, 'completed');
    const before = f.storage.getMessagesForPrompt(f.view.session.id), globals = f.storage.getGlobals(), session = f.storage.getSession(f.view.session.id);
    await f.release();
    const reopened = await Storage.open(f.storage.root);
    const restarted = new Generation(reopened, f.runner, new ModelBridge(f.ctx), f.sessions);
    let result;
    try { result = await restarted.reconcileGeneration(f.run.attempt.id, [event]); }
    finally { reopened.close(); }
    assert.equal(result.status, 'completed');
    assert.equal(result.messageId, f.priorId); assert.equal(result.candidateId, selectedCandidate(before.at(-1)!).id);
    assert.deepEqual(f.storage.getMessagesForPrompt(f.view.session.id), before);
    assert.deepEqual(f.storage.getSession(f.view.session.id), session);
    assert.deepEqual(f.storage.getGlobals(), globals);
  } finally { await f.close(); }
});

test('recovery processes only unconfirmed body blocks and EOF once', async () => {
  const f = await settlementFixture('candidate');
  try {
    const event = f.event('');
    event.data.message = { ...event.data.message, content: [{ type: 'text', text: 'first<% incvar("affinity"); %>' }, { type: 'text', text: 'second<% incvar("affinity"); %>' }] };
    f.run.working.save(() => {
      f.run.attempt.workingState.values.affinity = 21; f.run.attempt.variableSuccessCount = 1;
      f.run.working.checkpoint.templateState!.cache.affinity = 21;
      f.run.working.checkpoint.templateState!.storyWrites = 1;
      f.run.working.checkpoint.body = { raw: 'first<% incvar("affinity"); %>', output: 'first<% incvar("affinity"); %>', hold: '', state: {}, text: 'first', source: { eventSeq: 10, blockIndex: 0 }, finalized: false };
    });
    const input = durableInput(f);
    await f.release();
    await f.generation.reconcileGeneration(f.run.attempt.id, [...input, event]);
    const candidate = selectedCandidate(f.storage.getLastMessage(f.view.session.id)!);
    assert.equal(candidate.text, 'firstsecond'); assert.equal(candidate.stateAfter.values.affinity, 22);
    assert.equal(f.storage.getAttempt(f.view.session.id, f.run.attempt.id)!.variableSuccessCount, 2);
    assert.equal((f.storage.getAttempt(f.view.session.id, f.run.attempt.id)!.execution as any).body.finalized, true);
  } finally { await f.close(); }
});

test('native second body failure saves only the first accepted text/state/count checkpoint', async () => {
  const f = await nativeGeneration(async function* () {
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'accepted<% incvar("affinity"); %>' } };
    yield { type: 'block-end', index: 1, block: { type: 'text', text: '<% throw Error("second body failed"); %>' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
  try {
    const preset = f.storage.getAsset(f.storage.getSettings().data.defaultPresetId!, 'preset');
    preset.data.extensions = { SPreset: { OutputPreprocessing: { enabled: true, consumeToolCalls: false, script: '({buffer,state})=>({output:buffer,hold:"",state:{seen:(state.seen??0)+1}})' } } };
    await f.storage.saveAsset(preset.id, preset.revision, preset.contentHash, preset.name, { data: preset.data, bindings: preset.bindings });
    f.view = await f.sessions.getSession(f.view.session.id);
    await f.bridge.submit({ sessionId: f.view.session.id, expectedRevision: f.view.session.revision, requestId: crypto.randomUUID(), action: 'normal', input: 'Begin', view: defaultView() }, async () => {}, new AbortController().signal);
    const attempt = f.storage.listAttempts(f.view.session.id)[0], checkpoint = attempt.execution as any;
    const event = f.agent.session.snapshotEvents().find(event => event.type === 'assistant/message')!;
    assert.equal(attempt.status, 'error'); assert.match(attempt.error!.message, /second body failed/);
    assert.equal(checkpoint.body.text, 'accepted'); assert.equal(checkpoint.body.raw, 'accepted<% incvar("affinity"); %>');
    assert.deepEqual(checkpoint.body.source, { eventSeq: event.seq, blockIndex: 0 }); assert.equal(checkpoint.processedEventSeq, null);
    assert.deepEqual(checkpoint.body.state, { seen: 1 });
    assert.equal(checkpoint.body.finalized, false); assert.equal(attempt.workingState.values.affinity, 21); assert.equal(attempt.variableSuccessCount, 1);
    assert.equal(selectedCandidate(f.storage.getLastMessage(f.view.session.id)!).text, 'accepted');
    assert.equal(selectedCandidate(f.storage.getLastMessage(f.view.session.id)!).stateAfter.values.affinity, 21);
  } finally { await f.close(); }
});

test('native cancellation halfway through a batch saves the successful prefix candidate', async () => {
  class CancelSecond extends CompatRunner {
    items = 0; cancel = () => {};
    override run<T>(op: Parameters<CompatRunner['run']>[0], input: unknown, stamp: Parameters<CompatRunner['run']>[2], signal?: AbortSignal): Promise<T> {
      if (op === 'variables' && (input as { action: string }).action === 'item' && ++this.items === 2) this.cancel();
      return super.run<T>(op, input, stamp, signal);
    }
  }
  const runner = new CancelSecond(), { ToolCallId } = await import('@deepseek-ai/dsh-llm');
  const f = await nativeGeneration(async function* () {
    yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: ToolCallId('update'), name: 'update_variables', arguments: JSON.stringify({ operations: [{ op: 'add', path: 'affinity', value: 5 }, { op: 'add', path: 'affinity', value: 10 }] }) } };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  }, runner);
  runner.cancel = () => f.agent.cancel({ kind: 'user' });
  try {
    await f.bridge.submit({ sessionId: f.view.session.id, expectedRevision: f.view.session.revision, requestId: crypto.randomUUID(), action: 'normal', input: 'Begin', view: defaultView() }, async () => {}, new AbortController().signal);
    const attempt = f.storage.listAttempts(f.view.session.id)[0];
    assert.equal(attempt.status, 'cancelled'); assert.equal(attempt.variableSuccessCount, 1);
    assert.equal(selectedCandidate(f.storage.getLastMessage(f.view.session.id)!).stateAfter.values.affinity, 25);
    assert.equal(selectedCandidate(f.storage.getLastMessage(f.view.session.id)!).text, '');
    assert.equal(f.requests.length, 1);
  } finally { await f.close(); }
});

test('native cancellation flushes a held body prefix once with uncancelled settlement context', async () => {
  const { ToolCallId } = await import('@deepseek-ai/dsh-llm');
  let cancel = () => {};
  const f = await nativeGeneration(async function* (_request, index) {
    if (index === 1) {
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'accepted prefix' } };
      yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: ToolCallId('update'), name: 'update_variables', arguments: JSON.stringify({ operations: [{ op: 'add', path: 'affinity', value: 5 }] }) } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    } else {
      yield { type: 'tool-call-delta', index: 0, id: ToolCallId('partial'), name: 'get_variables', argumentsDelta: '{"paths":[' };
      cancel();
    }
  });
  cancel = () => f.agent.cancel({ kind: 'user' });
  try {
    const preset = f.storage.getAsset(f.storage.getSettings().data.defaultPresetId!, 'preset');
    preset.data.extensions = { SPreset: { OutputPreprocessing: { enabled: true, consumeToolCalls: false, script: '({buffer,final,state})=>({output:final?buffer:"",hold:final?"":buffer,state:{finals:(state.finals??0)+(final?1:0)}})' } } };
    await f.storage.saveAsset(preset.id, preset.revision, preset.contentHash, preset.name, { data: preset.data, bindings: preset.bindings });
    f.view = await f.sessions.getSession(f.view.session.id);
    await f.bridge.submit({ sessionId: f.view.session.id, expectedRevision: f.view.session.revision, requestId: crypto.randomUUID(), action: 'normal', input: 'Begin', view: defaultView() }, async () => {}, new AbortController().signal);
    const attempt = f.storage.listAttempts(f.view.session.id)[0], body = (attempt.execution as any).body;
    assert.equal(attempt.status, 'cancelled'); assert.equal(attempt.variableSuccessCount, 1);
    assert.equal(selectedCandidate(f.storage.getLastMessage(f.view.session.id)!).text, 'accepted prefix');
    assert.equal(selectedCandidate(f.storage.getLastMessage(f.view.session.id)!).stateAfter.values.affinity, 25);
    assert.deepEqual(body.state, { finals: 1 }); assert.equal(body.hold, ''); assert.equal(body.finalized, true);
    assert.equal(f.requests.length, 2);
  } finally { await f.close(); }
});

test('post-commit native publication failure preserves saved result and emits a warning snapshot', async () => {
  const f = await nativeGeneration(async function* () { yield { type: 'block-end', index: 0, block: { type: 'text', text: 'accepted' } }; yield { type: 'finish', reason: { kind: 'stop' } }; });
  try {
    const flush = f.ctx.sessions.flush.bind(f.ctx.sessions), notifications: any[] = [];
    f.ctx.sessions.flush = async session => {
      if (f.storage.listAttempts(f.view.session.id).some(attempt => attempt.status !== 'running')) throw Error('publication unavailable');
      return flush(session);
    };
    await f.bridge.submit({ sessionId: f.view.session.id, expectedRevision: f.view.session.revision, requestId: crypto.randomUUID(), action: 'normal', input: 'Begin', view: defaultView() }, async event => { notifications.push(event); }, new AbortController().signal);
    const attempt = f.storage.listAttempts(f.view.session.id)[0];
    assert.equal(attempt.status, 'completed'); assert.equal(selectedCandidate(f.storage.getLastMessage(f.view.session.id)!).text, 'accepted');
    assert.match(attempt.warnings.join(' '), /publication unavailable/);
    assert.equal(notifications.find(event => event.type === 'settled')?.view.variables.affinity, 20);
    assert.match(notifications.find(event => event.type === 'settled')?.view.warnings.join(' '), /publication unavailable/);
    assert.equal(notifications.some(event => event.type === 'error'), false);
  } finally { await f.close(); }
});

test('SQL failure rolls back all writes and recovery reuses the allocated settlement IDs', async () => {
  const f = await settlementFixture('candidate');
  try {
    f.run.working.save(() => { f.run.working.checkpoint.body.text = 'accepted'; f.run.working.checkpoint.body.finalized = true; f.run.working.checkpoint.globals.values = { saved: 5 }; });
    const before = f.storage.getMessagesForPrompt(f.view.session.id), session = f.storage.getSession(f.view.session.id), globals = f.storage.getGlobals();
    const saveGlobals = f.storage.saveGlobals.bind(f.storage);
    f.storage.saveGlobals = () => { throw Error('SQL global save failed'); };
    await assert.rejects(f.generation.settle(f.run.attempt, f.event(), 'completed'), /SQL global save failed/);
    const identity = (f.storage.getAttempt(f.view.session.id, f.run.attempt.id)!.execution as any).settlement;
    assert.deepEqual(f.storage.getMessagesForPrompt(f.view.session.id), before); assert.deepEqual(f.storage.getSession(f.view.session.id), session); assert.deepEqual(f.storage.getGlobals(), globals);
    assert.equal(f.storage.getAttempt(f.view.session.id, f.run.attempt.id)!.status, 'running');
    f.storage.saveGlobals = saveGlobals;
    await f.generation.settle(f.run.attempt, undefined, 'interrupted');
    assert.equal(selectedCandidate(f.storage.getLastMessage(f.view.session.id)!).id, identity.candidateId);
    assert.equal(f.storage.getLastMessage(f.view.session.id)!.id, identity.messageId);
  } finally { await f.close(); }
});

test('storage startup preserves an unlinked request for explicit reconciliation', async () => {
  const f = await settlementFixture('candidate');
  try {
    await f.release();
    const attempt = f.storage.getAttempt(f.view.session.id, f.run.attempt.id)!;
    delete attempt.native; f.storage.saveAttempt(attempt);
    const reopened = await Storage.open(f.storage.root);
    try {
      assert.equal(reopened.getAttempt(f.view.session.id, attempt.id)!.status, 'running');
      assert.equal(reopened.getSession(f.view.session.id).activeAttemptId, attempt.id);
      assert.equal(reopened.recoveryWarnings[0].code, 'recovery-blocked');
    } finally { reopened.close(); }
  } finally { await f.close(); }
});

test('recovery checks the shared global base revision before committing a checkpoint', async () => {
  const f = await settlementFixture('candidate');
  try {
    f.run.working.save(() => { f.run.working.checkpoint.body.text = 'accepted'; f.run.working.checkpoint.body.finalized = true; f.run.working.checkpoint.globals.values = { saved: 5 }; });
    await f.release();
    const globals = f.storage.getGlobals();
    f.storage.saveGlobals(globals.revision, { concurrent: 10 });
    const before = f.storage.getMessage(f.view.session.id, f.priorId);
    await assert.rejects(f.generation.settleGeneration(f.run.attempt.id, 'interrupted'), { code: 'revision-conflict' });
    assert.deepEqual(f.storage.getGlobals().values, { concurrent: 10 });
    assert.deepEqual(f.storage.getMessage(f.view.session.id, f.priorId), before);
    assert.equal(f.storage.getAttempt(f.view.session.id, f.run.attempt.id)!.status, 'running');
  } finally { await f.close(); }
});

test('recovery refuses a body cursor absent from the durable native turn', async () => {
  const f = await settlementFixture('candidate');
  try {
    f.run.working.save(() => { f.run.working.checkpoint.body.text = 'accepted'; f.run.working.checkpoint.body.source = { eventSeq: 10, blockIndex: 0 }; });
    await f.release();
    const input: SessionEvent<'user/message'> = { type: 'user/message', seq: SessionSeq(1), time: 1, surfaceOp: 'append', data: JSON.parse(JSON.stringify(f.run.attempt.native!.inputMessage)) };
    await assert.rejects(f.generation.reconcileGeneration(f.run.attempt.id, [input]), { code: 'recovery-blocked' });
    assert.equal(f.storage.getAttempt(f.view.session.id, f.run.attempt.id)!.status, 'running');
    assert.equal(selectedCandidate(f.storage.getLastMessage(f.view.session.id)!).text, 'prior');
  } finally { await f.close(); }
});

for (const identity of ['empty', 'no-turn', 'wrong-turn', 'duplicate-input', 'duplicate-turn', 'after-end'] as const) test(`recovery keeps successful checkpoints locked for ${identity} durable input identity`, async () => {
  const f = await settlementFixture('candidate');
  try {
    f.run.working.save(() => {
      f.run.attempt.workingState.values.affinity = 25; f.run.attempt.variableSuccessCount = 1;
      f.run.working.checkpoint.globals.values = { draft: 5 };
    });
    await f.release();
    const before = f.storage.getAttempt(f.view.session.id, f.run.attempt.id), session = f.storage.getSession(f.view.session.id), messages = f.storage.getMessagesForPrompt(f.view.session.id), globals = f.storage.getGlobals();
    const [start, input] = durableInput(f);
    const logs: Record<typeof identity, SessionEvent[]> = {
      empty: [],
      'no-turn': [input],
      'wrong-turn': [{ ...start, data: { turn: 2 } } as SessionEvent<'turn/start'>, input],
      'duplicate-input': [start, input, { ...input, seq: SessionSeq(2) }],
      'duplicate-turn': [start, { ...start, seq: SessionSeq(1) }, { ...input, seq: SessionSeq(2) }],
      'after-end': [start, { type: 'turn/end', seq: SessionSeq(1), time: 1, data: { turn: 1, reason: { kind: 'interrupted' } } }, { ...input, seq: SessionSeq(2) }],
    };
    await assert.rejects(f.generation.reconcileGeneration(f.run.attempt.id, logs[identity]), { code: 'recovery-blocked' });
    assert.deepEqual(f.storage.getAttempt(f.view.session.id, f.run.attempt.id), before);
    assert.deepEqual(f.storage.getSession(f.view.session.id), session);
    assert.deepEqual(f.storage.getMessagesForPrompt(f.view.session.id), messages);
    assert.deepEqual(f.storage.getGlobals(), globals);
  } finally { await f.close(); }
});

test('settlement timeout makes queued body and checkpoint callbacks inert before terminal commit', async t => {
  const f = await settlementFixture('candidate');
  let releaseGate!: () => void;
  const gate = new Promise<void>(resolve => { releaseGate = resolve; });
  try {
    f.run.working.save(() => { f.run.working.checkpoint.body.text = 'early'; });
    const late = f.event('late<% incvar("affinity"); %>');
    let lateCheckpointMutation = false, bodyWorkerCalls = 0;
    const runWorker = f.runner.run.bind(f.runner);
    t.mock.method(f.runner, 'run', (op, input, stamp, signal) => {
      if (op === 'output' || op === 'process') bodyWorkerCalls++;
      return runWorker(op, input, stamp, signal);
    });
    f.run.working.barrier = gate.then(async () => {
      f.run.working.save(() => { lateCheckpointMutation = true; f.run.working.checkpoint.nativeEventSeq = late.seq; });
      await f.generation.advanceBody(f.run, late);
    });
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    t.mock.method(AbortSignal, 'timeout', ms => timeout(ms === 35_000 ? 40 : ms));
    await f.generation.settle(f.run.attempt, undefined, 'cancelled');
    const settled = f.storage.getAttempt(f.view.session.id, f.run.attempt.id)!;
    const saved = selectedCandidate(f.storage.getLastMessage(f.view.session.id)!);
    assert.equal(settled.status, 'cancelled'); assert.equal(saved.text, 'early'); assert.equal(saved.stateAfter.values.affinity, 20);
    releaseGate(); await f.run.working.barrier;
    assert.equal(lateCheckpointMutation, false);
    assert.equal(bodyWorkerCalls, 0, 'late body scripts must not execute');
    assert.deepEqual(f.storage.getAttempt(f.view.session.id, f.run.attempt.id), settled);
    assert.deepEqual(selectedCandidate(f.storage.getLastMessage(f.view.session.id)!), saved);
  } finally { releaseGate(); await f.run.working.barrier.catch(() => {}); await f.close(); }
});

test('a fresh working writer cannot mutate an already terminal attempt', async () => {
  const f = await settlementFixture('candidate');
  try {
    f.run.working.save(() => { f.run.working.checkpoint.body.text = 'accepted'; f.run.working.checkpoint.body.finalized = true; });
    await f.generation.settle(f.run.attempt, f.event('accepted'), 'completed');
    const settled = f.storage.getAttempt(f.view.session.id, f.run.attempt.id)!;
    const writer = new GenerationWorkingState(f.storage, structuredClone(settled));
    let mutation = false;
    writer.save(() => { mutation = true; writer.attempt.workingState.values.affinity = 99; });
    assert.equal(mutation, false);
    assert.deepEqual(f.storage.getAttempt(f.view.session.id, f.run.attempt.id), settled);
  } finally { await f.close(); }
});

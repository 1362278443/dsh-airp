import test from 'node:test';
import assert from 'node:assert/strict';
import { selectedCandidate } from '../src/shared/core/message.js';
import { settlementFixture } from './helpers/generation-settlement.js';
import { createAssistantMessage, ToolCallId } from '@deepseek-ai/dsh-llm';

// Catches candidate storage duplicating native tool/empty messages that cannot replay.
for (const kind of ['tool', 'empty', 'text-reasoning'] as const) test(`settlement stores replay metadata only for eligible ${kind} content`, async () => {
 const f = await settlementFixture('candidate');
 try {
  const event = f.event();
  event.data.message = createAssistantMessage({ source: { provider: 'fixture', model: 'native-model' }, content: kind === 'tool' ? [{ type: 'text', text: 'body' }, { type: 'tool-call', id: ToolCallId('metadata'), name: 'finish_turn', arguments: '{}' }] : kind === 'empty' ? [] : [{ type: 'reasoning', text: 'thought' }, { type: 'text', text: 'body' }] });
  f.run.working.save(() => {
   f.run.working.checkpoint.body = { raw: kind === 'empty' ? '' : 'body', output: kind === 'empty' ? '' : 'body', hold: '', state: {}, text: kind === 'empty' ? '' : 'body', finalized: true };
   f.run.attempt.variableSuccessCount = 1;
  });
  await f.generation.settle(f.run.attempt, event, 'completed');
  const candidate = selectedCandidate(f.storage.getLastMessage(f.view.session.id)!);
  assert.equal(Object.hasOwn(candidate, 'modelMessage'), kind === 'text-reasoning');
  if (kind === 'text-reasoning') assert.deepEqual(candidate.modelMessage, JSON.parse(JSON.stringify(event.data.message)));
  assert.deepEqual(f.storage.getAttempt(f.view.session.id, f.run.attempt.id)!.rawReply, JSON.parse(JSON.stringify(event.data.message)), 'native diagnostics stay complete');
 } finally { await f.close(); }
});

// Catches a terminal branch discarding accepted checkpoints, or action semantics
// being applied only to successful native replies.
for (const terminal of ['completed', 'cancelled', 'error', 'interrupted'] as const) {
  for (const action of ['normal', 'candidate', 'regenerate'] as const) {
    test(`${action}/${terminal} settles body and story checkpoint matrix`, async () => {
      for (const [body, writes, count] of [['accepted', true, 1], ['accepted', false, 0], ['', true, 1], ['', false, 0]] as const) {
        const f = await settlementFixture(action);
        try {
          const prior = f.storage.getMessage(f.view.session.id, f.priorId);
          f.run.working.save(() => {
            f.run.working.checkpoint.body = { raw: 'native diagnostic', output: body, hold: '', state: {}, text: body, source: { eventSeq: 10, blockIndex: 0 }, finalized: true };
            f.run.attempt.partial = 'must never become story';
            f.run.attempt.variableSuccessCount = count;
            if (writes) f.run.attempt.workingState.values.affinity = 25;
          });
          f.abort.abort(); // Saving uses a separate context even after cancellation.
          await f.generation.settle(f.run.attempt, f.event('raw native diagnostic'), terminal, terminal === 'error' ? Error('real failure') : undefined);
          const saved = f.storage.getAttempt(f.view.session.id, f.run.attempt.id)!;
          const last = f.storage.getLastMessage(f.view.session.id)!;
          assert.equal(saved.status, terminal, saved.error?.message);
          assert.equal(f.storage.getSession(f.view.session.id).activeAttemptId, null);
          if (body || writes) {
            assert.equal(last.role, 'assistant');
            assert.equal(selectedCandidate(last).text, body);
            assert.equal(selectedCandidate(last).stateAfter.values.affinity, writes ? 25 : 20);
            assert.equal(last.role === 'assistant' ? last.candidates.length : 0, action === 'candidate' ? 2 : 1);
            assert.equal(saved.native!.canonicalMessageId, last.id);
            assert.equal(saved.native!.canonicalVariantId, selectedCandidate(last).id);
          } else {
            assert.deepEqual(f.storage.getMessage(f.view.session.id, f.priorId), prior);
            assert.equal(saved.native!.canonicalMessageId, null);
            assert.equal(saved.native!.canonicalVariantId, null);
          }
          if (terminal === 'error') assert.equal(saved.error?.message, 'real failure');
          assert.equal(f.requests.length, 0);
        } finally { await f.close(); }
      }
    });
  }
}

test('settlement commits globals with terminal state but global-only writes create no candidate', async () => {
  const f = await settlementFixture('candidate');
  try {
    const prior = f.storage.getMessage(f.view.session.id, f.priorId), revision = f.storage.getGlobals().revision;
    f.run.working.save(() => { f.run.working.checkpoint.globals.values = { saved: 5 }; });
    await f.generation.settle(f.run.attempt, f.event(), 'cancelled');
    assert.deepEqual(f.storage.getGlobals(), { revision: revision + 1, values: { saved: 5 } });
    assert.equal((f.storage.getAttempt(f.view.session.id, f.run.attempt.id)!.execution as any).globals.revision, revision + 1);
    assert.deepEqual(f.storage.getMessage(f.view.session.id, f.priorId), prior);
  } finally { await f.close(); }
});

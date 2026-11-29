import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import type { GenerationAction } from '../src/shared/core/model.js';
import type { NativeMessageMarker } from '../src/shared/core/protocol.js';
import { selectedCandidate } from '../src/shared/core/message.js';
import { Storage } from '../src/host/storage/storage.js';
import { nativeGeneration, type NativeGenerationFixture } from './helpers/native-generation.js';

const view = { isMobile: false, firstDisplayedMessageId: null, inputText: '' };

function marker(events: readonly SessionEvent[], id: string): NativeMessageMarker | undefined {
  let result: NativeMessageMarker | undefined;
  for (const event of events) {
    if (event.type !== 'user/message' || event.data.source.kind !== 'dsh-airp-projection') continue;
    const block = event.data.content[0];
    if (block?.type !== 'text' || !block.text.startsWith('{"type":"dsh-airp/message"')) continue;
    const value = JSON.parse(block.text) as NativeMessageMarker;
    if (value.messageId === id) result = value;
  }
  return result;
}

async function round(f: NativeGenerationFixture, action: GenerationAction, input?: string) {
  const sessionId = f.view.session.id;
  const request = { sessionId, expectedRevision: f.storage.getSession(sessionId).revision, requestId: randomUUID(), action, input, view };
  let started: NativeMessageMarker | undefined;
  await f.bridge.submit(request, async event => {
    if (event.type === 'started') {
      const link = f.storage.getAttempt(sessionId, request.requestId)!.native!;
      started = marker(f.agent.session.snapshotEvents(), link.markerMessageId);
    }
  }, new AbortController().signal);
  const attempt = f.storage.getAttempt(sessionId, request.requestId)!;
  return { attempt, started, settled: marker(f.agent.session.snapshotEvents(), attempt.native!.markerMessageId) };
}

test('regeneration supersedes only the latest response turns and retains native audit events', async () => {
  const f = await nativeGeneration(async function* (_options, index) {
    yield { type: 'block-end', index: 0, block: { type: 'text', text: ['earlier reply', 'old reply', 'replacement'][index - 1] } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
  try {
    await round(f, 'normal', 'earlier input');
    await round(f, 'normal', 'latest input');
    const audit = f.agent.session.snapshotEvents();
    const replacement = await round(f, 'regenerate');
    assert.equal(replacement.started?.supersededTurnStart, 2, 'old output must disappear when the replacement starts');
    assert.equal(replacement.settled?.supersededTurnStart, 2, 'settlement must retain the obsolete-turn boundary');
    const messages = f.storage.getMessagesForPrompt(f.view.session.id);
    assert.deepEqual(messages.map(message => message.role === 'user' ? message.text : selectedCandidate(message).text), ['earlier input', 'earlier reply', 'latest input', 'replacement']);
    assert.deepEqual(f.agent.session.snapshotEvents().slice(0, audit.length), audit, 'display cleanup must not delete audit history');
  } finally { await f.close(); }
});

test('regeneration supersedes failed turns that never produced an assistant message', async () => {
  const f = await nativeGeneration(async function* (_options, index) {
    if (index === 2) {
      yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'failed old reasoning' } };
      throw Error('old native failure');
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: index === 1 ? 'earlier reply' : 'recovered reply' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
  try {
    await round(f, 'normal', 'earlier input');
    const failed = await round(f, 'normal', 'latest input');
    assert.equal(failed.attempt.status, 'error');
    assert.equal(failed.attempt.native!.canonicalMessageId, null);
    const replacement = await round(f, 'regenerate');
    assert.equal(replacement.started?.supersededTurnStart, 2);
    assert.equal(replacement.settled?.supersededTurnStart, 2);
    assert.equal(selectedCandidate(f.storage.getLastMessage(f.view.session.id)!).text, 'recovered reply');
  } finally { await f.close(); }
});

test('regeneration clears failed opening attempts using the persisted projection index', async () => {
  const f = await nativeGeneration(async function* (_options, index) {
    if (index === 1) {
      yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'failed opening reasoning' } };
      throw Error('opening failure');
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'replacement opening' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
  try {
    const sessionId = f.view.session.id, messageId = randomUUID(), candidateId = randomUUID();
    f.storage.insertMessage(sessionId, { id: messageId, sessionId, position: 0, revision: 1, role: 'assistant', speaker: 'Mira', candidates: [{ id: candidateId, text: 'original opening', createdAt: 1, source: 'model', stateAfter: { values: { affinity: 20, nullable: null } }, worldInfoTiming: {} }], selectedCandidateId: candidateId });
    const failed = await round(f, 'regenerate');
    assert.equal(failed.attempt.status, 'error');
    assert.equal(failed.attempt.native!.canonicalMessageId, null);
    const reopened = await Storage.open(f.storage.root, f.runner);
    try {
      const projection = reopened.getAttemptLinksForProjection(sessionId).find(entry => entry.id === failed.attempt.id);
      assert.equal(projection?.targetMessageId, messageId);
    } finally { reopened.close(); }
    const replacement = await round(f, 'regenerate');
    assert.equal(replacement.started?.supersededTurnStart, 1, 'failed opening attempts need their durable target association');
    assert.equal(replacement.settled?.supersededTurnStart, 1);
    assert.equal(f.storage.getLastMessage(sessionId)!.id, messageId);
    assert.equal(selectedCandidate(f.storage.getLastMessage(sessionId)!).text, 'replacement opening');
  } finally { await f.close(); }
});

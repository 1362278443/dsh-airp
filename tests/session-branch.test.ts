import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionId } from '@deepseek-ai/dsh-session';
import { SessionQueryError } from '@deepseek-ai/dsh-session-query';
import { Storage } from '../src/host/storage/storage.js';
import { messageText, selectedCandidate } from '../src/shared/core/message.js';
import { nativeGeneration } from './helpers/native-generation.js';

test('branching at a historical message copies the exact prefix and keeps local state independent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'airp-session-branch-'));
  const storage = await Storage.open(root);
  try {
    const parent = storage.createSession({
      metadata: { title: 'Story', worldbookIds: [], legacy: {} },
      characterId: null,
      model: { provider: 'fixture', model: 'test' },
      createdAt: 1,
      variableDefinition: { formatVersion: 1, schema: { type: 'object' } },
      initialization: { sharedSource: 'empty', sharedState: { values: {} }, openings: [], openingId: null, stamp: { nowMs: 1, randomSeed: 'test' } },
    });
    const greeting = { id: randomUUID(), text: 'Opening', createdAt: 1, source: 'greeting' as const, stateAfter: { values: { score: 1 } }, worldInfoTiming: {} };
    const first = { ...greeting, id: randomUUID(), text: 'First candidate', source: 'model' as const };
    const selected = { ...first, id: randomUUID(), text: 'Selected candidate', stateAfter: { values: { score: 8 } }, worldInfoTiming: { cooldown: 2 } };
    const messageIds = { opening: randomUUID(), user: randomUUID(), assistant: randomUUID() };
    const common = { sessionId: parent.id, revision: 1 };
    storage.insertMessage(parent.id, { ...common, id: messageIds.opening, position: 0, role: 'assistant', speaker: 'Mira', candidates: [greeting], selectedCandidateId: greeting.id }, { touchSession: false });
    storage.insertMessage(parent.id, { ...common, id: messageIds.user, position: 1, role: 'user', speaker: 'User', text: 'Start', sourceText: 'Raw start', extra: { test: true } }, { touchSession: false });
    storage.insertMessage(parent.id, { ...common, id: messageIds.assistant, position: 2, role: 'assistant', speaker: 'Mira', candidates: [first, selected], selectedCandidateId: selected.id }, { touchSession: false });
    for (let position = 3; position < 56; position++)
      storage.insertMessage(parent.id, { ...common, id: randomUUID(), position, role: 'user', speaker: 'User', text: 'Later', extra: {} }, { touchSession: false });
    const source = storage.getMessagesForPrompt(parent.id);
    const globals = storage.saveGlobals(1, { shared: true });
    assert.ok(!storage.getMessagesPage(parent.id).messages.some(message => message.id === messageIds.assistant));

    const branch = (messageId: string) => storage.forkSessionAtMessage({ sessionId: parent.id, expectedRevision: parent.revision, messageId });
    const assistantBranch = branch(messageIds.assistant);
    const child = storage.getSession(assistantBranch.id);
    assert.equal(assistantBranch.title, parent.metadata.title);
    assert.equal(child.metadata.title, parent.metadata.title);
    assert.deepEqual(child.forkedFrom, { sessionId: parent.id, messageId: messageIds.assistant });
    assert.deepEqual(child.initialization, parent.initialization);
    const messages = storage.getMessagesForPrompt(child.id);
    assert.deepEqual(messages.map(messageText), ['Opening', 'Start', 'Selected candidate']);
    assert.ok(messages.every((message, position) => message.id !== source[position].id && message.sessionId === child.id));
    assert.deepEqual(messages[1].role === 'user' && messages[1].sourceText, 'Raw start');
    const reply = messages[2];
    assert.equal(reply.role, 'assistant');
    assert.deepEqual(reply.candidates.map(candidate => candidate.text), [first.text, selected.text]);
    assert.notEqual(reply.selectedCandidateId, selected.id);
    assert.deepEqual(await storage.getWorkingState(child.id), { values: { score: 8 }, worldInfoTiming: { cooldown: 2 } });
    assert.deepEqual(storage.listAttempts(child.id), []);

    const userBranch = branch(messageIds.user);
    assert.deepEqual(storage.getMessagesForPrompt(userBranch.id).map(messageText), ['Opening', 'Start']);
    assert.deepEqual(await storage.getWorkingState(userBranch.id), { values: { score: 1 }, worldInfoTiming: {} });
    assert.deepEqual(storage.getMessagesForPrompt(branch(messageIds.opening).id).map(messageText), ['Opening']);
    selectedCandidate(reply).stateAfter.values.score = 10;
    storage.saveMessage(child.id, reply.revision, reply);
    assert.equal((await storage.getWorkingState(child.id)).values.score, 10);
    assert.deepEqual(storage.getMessagesForPrompt(parent.id), source);
    assert.deepEqual(storage.getSession(parent.id), parent);
    assert.deepEqual(storage.getGlobals(), globals);

    const count = storage.listSessions().length;
    assert.throws(() => storage.forkSessionAtMessage({ sessionId: parent.id, expectedRevision: parent.revision + 1, messageId: messageIds.user }), { code: 'revision-conflict' });
    assert.throws(() => branch(messages[1].id), { code: 'not-found' });
    const busy = storage.saveSession(parent.id, parent.revision, { ...parent, activeAttemptId: randomUUID() }, { allowActiveAttempt: true });
    assert.throws(() => storage.forkSessionAtMessage({ sessionId: parent.id, expectedRevision: busy.revision, messageId: messageIds.user }), { code: 'busy' });
    assert.equal(storage.listSessions().length, count);
  } finally {
    storage.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('an existing blank branch opens in the transcript and continues from a historical user message', async () => {
  const fixture = await nativeGeneration(async function* (_options, index) {
    yield { type: 'block-end', index: 0, block: { type: 'text', text: `Reply ${index}` } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
  try {
    const parentId = fixture.agent.id;
    const submit = (sessionId: string, action: 'normal' | 'regenerate', input?: string) => fixture.bridge.submit({
      sessionId, expectedRevision: fixture.storage.getSession(sessionId).revision, requestId: randomUUID(), action, input,
      view: { isMobile: false, firstDisplayedMessageId: null, inputText: input ?? '' },
    }, async () => {}, new AbortController().signal);
    await submit(parentId, 'normal', 'First input');
    await submit(parentId, 'normal', 'Later input');
    const source = fixture.storage.getMessagesForPrompt(parentId);
    const sourceLog = fixture.agent.session.snapshotEvents();
    const result = fixture.storage.forkSessionAtMessage({ sessionId: parentId, expectedRevision: fixture.storage.getSession(parentId).revision, messageId: source[2].id });
    const childId = SessionId(result.id);
    const child = await fixture.ctx.agents.create({ sessionId: childId, meta: { agentPreset: 'dsh-airp', cwd: fixture.agent.session.header.cwd }, agentOptions: fixture.view.session.model });
    try {
      fixture.ctx.sessionQuery.readSession = (async (id: SessionId) => {
        const session = fixture.ctx.sessions.get(id)!;
        return { session: session.header, events: session.snapshotEvents() };
      }) as typeof fixture.ctx.sessionQuery.readSession;
      fixture.ctx.sessionController.resolveAgent = (async (id: SessionId) => ({ agent: fixture.ctx.agents.get(id)! })) as typeof fixture.ctx.sessionController.resolveAgent;
      fixture.ctx.sessionController.create = async () => { throw new Error('an existing branch must not create a new DSH shell'); };
      assert.equal(child.agent.session.snapshotEvents().some(event => event.type === 'turn/start'), false);
      assert.deepEqual(fixture.storage.listAttempts(childId), []);
      await fixture.bridge.open(childId);
      const published = child.agent.session.snapshotEvents();
      const revisions = published.flatMap(event => {
        if (event.type !== 'user/message' || event.data.source.kind !== 'dsh-airp-projection') return [];
        const block = event.data.content[0];
        if (block?.type !== 'text') return [];
        const marker = JSON.parse(block.text);
        return marker.type === 'dsh-airp/revision' ? [marker] : [];
      });
      assert.equal(revisions.length, 1, 'opening a branch must publish a single durable revision instead of per-message markers');
      assert.deepEqual(
        fixture.storage.getTurnOutline(childId).map(entry => ({ turn: entry.turn, seq: entry.seq, prompt: entry.prompt, response: entry.response })),
        [
          { turn: 1, seq: 0, prompt: 'First input', response: 'Reply 1' },
          { turn: 2, seq: 2, prompt: 'Later input', response: '' },
        ],
      );
      assert.equal(fixture.ctx.agents.turnBoundaryOf(child.agent.session).lastTurn, 1);
      assert.deepEqual(fixture.storage.listAttempts(childId), []);
      assert.equal(fixture.requests.length, 2);
      await fixture.bridge.open(childId);
      assert.deepEqual(child.agent.session.snapshotEvents(), published);
      await submit(childId, 'regenerate');
      assert.deepEqual(fixture.storage.getMessagesForPrompt(childId).map(messageText), ['First input', 'Reply 1', 'Later input', 'Reply 3']);
      assert.equal(fixture.storage.listAttempts(childId)[0].native?.turn, 2);
      assert.deepEqual(fixture.storage.getMessagesForPrompt(parentId), source);
      const after = fixture.agent.session.snapshotEvents();
      assert.deepEqual(after.slice(0, sourceLog.length), sourceLog);
      assert.ok(after.slice(sourceLog.length).every(event => event.type === 'user/message' && event.data.source.kind === 'dsh-airp-projection'));
    } finally {
      await child.dispose();
    }
  } finally {
    await fixture.close();
  }
});

test('a new branch from an unplayed opening publishes history on its original child identity', async () => {
  const fixture = await nativeGeneration(async function* () { throw new Error('opening a branch must not call the model'); });
  try {
    const parent = fixture.view.session;
    const openingId = randomUUID(), candidateId = randomUUID();
    fixture.storage.insertMessage(parent.id, {
      id: openingId, sessionId: parent.id, position: 0, revision: 1, role: 'assistant', speaker: 'Mira',
      selectedCandidateId: candidateId, candidates: [{ id: candidateId, text: 'Opening only', source: 'greeting', createdAt: 1, stateAfter: { values: { affinity: 20, nullable: null } }, worldInfoTiming: {} }],
    });
    const result = fixture.storage.forkSessionAtMessage({ sessionId: parent.id, expectedRevision: fixture.storage.getSession(parent.id).revision, messageId: openingId });
    const childId = SessionId(result.id);
    let disposeChild: (() => Promise<void>) | undefined;
    fixture.ctx.sessionController.create = async ({ sessionId }) => {
      assert.equal(sessionId, childId);
      const child = await fixture.ctx.agents.create({ sessionId: childId, meta: { agentPreset: 'dsh-airp', cwd: fixture.agent.session.header.cwd }, agentOptions: parent.model });
      disposeChild = () => child.dispose();
      return { sessionId: childId };
    };
    fixture.ctx.sessionQuery.readSession = (async (id: SessionId) => {
      const session = fixture.ctx.sessions.get(id);
      if (!session) throw new SessionQueryError('session not found', 'SESSION_QUERY_SESSION_NOT_FOUND');
      return { session: session.header, events: session.snapshotEvents() };
    }) as typeof fixture.ctx.sessionQuery.readSession;
    fixture.ctx.sessionController.resolveAgent = (async (id: SessionId) => ({ agent: fixture.ctx.agents.get(id)! })) as typeof fixture.ctx.sessionController.resolveAgent;
    try {
      const sourceLog = fixture.agent.session.snapshotEvents();
      assert.deepEqual(await fixture.bridge.open(childId), { sessionId: childId });
      const native = fixture.ctx.sessions.get(childId)!;
      assert.equal(fixture.ctx.agents.turnBoundaryOf(native).lastTurn, 1);
      assert.ok(native.snapshotEvents().some(event => event.type === 'user/message' && event.data.source.kind === 'dsh-airp-projection' && event.data.content.some(block => block.type === 'text' && block.text.includes('"type":"dsh-airp/revision"'))));
      assert.deepEqual(fixture.storage.getTurnOutline(childId).map(entry => ({ turn: entry.turn, seq: entry.seq, response: entry.response })), [{ turn: 1, seq: 0, response: 'Opening only' }]);
      assert.deepEqual(fixture.requests, []);
      assert.deepEqual(fixture.agent.session.snapshotEvents(), sourceLog);
    } finally {
      await disposeChild?.();
    }
  } finally {
    await fixture.close();
  }
});

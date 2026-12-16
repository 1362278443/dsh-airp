import { sessionData } from './helpers/session-data.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { SessionId, SessionSeq, snapshotSessionEvent } from '@deepseek-ai/dsh-session';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { createSystemMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import { SessionQueryError } from '@deepseek-ai/dsh-session-query';
import { dshHomePath } from '@deepseek-ai/dsh-home-paths';
import { HostNativeBridge } from '../src/host/bridge/native-bridge.js';
import { Storage } from '../src/host/storage/storage.js';
import { AssetService } from '../src/host/assets/assets.js';
import type { Sessions } from '../src/host/runtime/sessions.js';
import { Generation } from '../src/host/generation/generation.js';
import type { SessionView, NativeMessageMarker, NativeProjectionRevision } from '../src/shared/core/protocol.js';
import { nativeGeneration } from './helpers/native-generation.js';
import { testSession } from './helpers/native-session.js';
import { defaultView } from '../src/host/runtime/sessions.js';
import { selectedCandidate } from '../src/shared/core/message.js';
import { ImageService } from '../src/host/images/service.js';
import { ModelBridge } from '../src/host/generation/model-bridge.js';
import type { CompileResult } from '../src/shared/core/compat.js';
import type { Session as AirpSession } from '../src/shared/core/model.js';

async function nativeImageFixture() {
  const f = await nativeGeneration(async function* () {
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Story continues.' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  }, undefined, { registerBridge: false });
  const models = new ModelBridge(f.ctx);
  let bridge!: HostNativeBridge;
  const images = new ImageService(f.storage, {
    completeAuxiliary: input => models.completeAuxiliary(input),
    compilePrompt: (input, stamp, signal) => f.runner.run<CompileResult>('compile', input, stamp, signal),
    listAvailableModels: async () => [], defaultSelection: () => f.view.session.model,
    onSessionMutated: sessionId => bridge.sync(sessionId),
  });
  const generation = new Generation(f.storage, f.runner, models, f.sessions, undefined, sessionId => images.foregroundPromptContext(sessionId));
  bridge = new HostNativeBridge(f.ctx, f.storage, f.sessions, generation, images);
  await bridge.register();
  return { ...f, bridge, images, close: async () => { await images.close(); await bridge.close(); await f.close(); } };
}

async function malformedImageSettings(storage: Storage, images: ImageService, kind: 'shape' | 'json') {
  const current = await images.settings.getRedactedSettings();
  await images.settings.saveSettings({ ...current, data: { ...current.data, enabled: true, autoMode: 'foreground', activeBackend: 'nai' } });
  const filename = join(storage.root, 'image-settings.json'), valid = await readFile(filename, 'utf8');
  const invalid = JSON.parse(valid);
  invalid.data.nai.plans[0].name = 42;
  const contents = kind === 'json' ? '{"revision":' : JSON.stringify(invalid);
  await writeFile(filename, contents);
  return { filename, valid, contents };
}

for (const [kind, malformed] of [['greeting', 'shape'], ['fork', 'json']] as const) {
  test(`native ${kind} chat opens with malformed image ${malformed} settings`, async () => {
    const f = await nativeImageFixture();
    let disposeChat: (() => Promise<void>) | undefined;
    try {
      let canonical: AirpSession;
      if (kind === 'greeting') {
        const { assets: [character] } = await f.sessions.assets.importAsset('character', new TextEncoder().encode(JSON.stringify({ name: 'Harbor', first_mes: 'Opening story.' })), 'json');
        canonical = (await f.sessions.createSession({ characterId: character.id })).session;
      } else {
        await f.bridge.submit({ sessionId: f.view.session.id, expectedRevision: f.view.session.revision, requestId: crypto.randomUUID(), action: 'normal', input: 'Before fork', view: defaultView() }, async () => {}, new AbortController().signal);
        const fork = f.storage.forkSessionAtMessage({ sessionId: f.view.session.id, expectedRevision: f.storage.getSession(f.view.session.id).revision, messageId: f.storage.getLastMessage(f.view.session.id)!.id });
        canonical = f.storage.getSession(fork.id);
      }
      const messages = f.storage.getMessagesForPrompt(canonical.id), requests = f.requests.length, globalsRevision = f.storage.getGlobals().revision;
      const settings = await malformedImageSettings(f.storage, f.images, malformed);
      const id = SessionId(canonical.id);
      f.ctx.sessionQuery.readSession = (async (sessionId: SessionId) => {
        const session = f.ctx.sessions.get(sessionId);
        if (!session) throw new SessionQueryError('session not found', 'SESSION_QUERY_SESSION_NOT_FOUND');
        return { session: session.header, events: session.snapshotEvents() };
      }) as typeof f.ctx.sessionQuery.readSession;
      f.ctx.sessionController.resolveAgent = (async (sessionId: SessionId) => ({ agent: f.ctx.agents.get(sessionId)! })) as typeof f.ctx.sessionController.resolveAgent;
      f.ctx.sessionController.create = async ({ sessionId }) => {
        const handle = await f.ctx.agents.create({ sessionId: SessionId(sessionId!), meta: { agentPreset: 'dsh-airp', cwd: join(dshHomePath('airp'), 'characters', canonical.characterId!) }, agentOptions: canonical.model });
        disposeChat = () => handle.dispose();
        return { sessionId: id };
      };
      assert.deepEqual(await f.bridge.open(id), { sessionId: id });
      const events = f.ctx.sessions.get(id)!.snapshotEvents();
      assert.equal(events.find(event => 'surfaceOp' in event)?.type, 'system/message');
      assert.deepEqual(projectionEvents(events), [{ type: 'dsh-airp/revision', sessionId: id, sessionRevision: canonical.revision, globalsRevision }]);
      assert.deepEqual(f.storage.getSession(id), canonical);
      assert.deepEqual(f.storage.getMessagesForPrompt(id), messages);
      assert.deepEqual(f.storage.listAttempts(id), []);
      assert.equal(f.requests.length, requests);
      assert.equal(await readFile(settings.filename, 'utf8'), settings.contents);
    } finally { await disposeChat?.(); await f.close(); }
  });
}

for (const malformed of ['shape', 'json'] as const) {
  test(`native story continues with malformed image ${malformed} settings and restores foreground tools`, async () => {
    const f = await nativeImageFixture();
    try {
      const settings = await malformedImageSettings(f.storage, f.images, malformed);
      const submit = () => f.bridge.submit({ sessionId: f.view.session.id, expectedRevision: f.storage.getSession(f.view.session.id).revision, requestId: crypto.randomUUID(), action: 'normal', input: 'Continue', view: defaultView() }, async () => {}, new AbortController().signal);
      await submit();
      const message = f.storage.getLastMessage(f.view.session.id)!, candidate = selectedCandidate(message);
      assert.equal(candidate.text, 'Story continues.');
      assert.equal(f.storage.listAttempts(f.view.session.id)[0].status, 'completed');
      assert.equal(f.requests[0].tools?.some(tool => tool.name === 'generate_image' || tool.name === 'update_character_appearance'), false);
      const target = { sessionId: message.sessionId, messageId: message.id, candidateId: candidate.id };
      const invalid = malformed === 'json' ? SyntaxError : { code: 'invalid-request' };
      await assert.rejects(f.images.handle({ op: 'image.getSettings' }, new AbortController().signal), invalid);
      await assert.rejects(f.images.handle({ op: 'image.planMessage', ...target }, new AbortController().signal), invalid);
      await assert.rejects(f.images.onCandidateSettled(target.sessionId, target.messageId, target.candidateId), invalid);
      await assert.rejects(f.images.admitForegroundGenerateImage(target.sessionId, target.messageId, target.candidateId, 0, '', { prompt: 'scene' }), invalid);
      await writeFile(settings.filename, settings.valid);
      await submit();
      const generate = f.requests[1].tools!.find(tool => tool.name === 'generate_image')!;
      assert.deepEqual(Object.keys(generate.parameters.properties as object).sort(), ['characters', 'prompt']);
      assert.deepEqual(generate.parameters.required, ['prompt']);
      assert.ok(f.requests[1].tools!.some(tool => tool.name === 'update_character_appearance'));
      const current = await f.images.settings.getRedactedSettings();
      await f.images.settings.saveSettings({ ...current, data: { ...current.data, enabled: false } });
      await submit();
      assert.equal(f.requests[2].tools?.some(tool => tool.name === 'generate_image' || tool.name === 'update_character_appearance'), false);
      assert.equal(f.storage.listAttempts(f.view.session.id).every(attempt => attempt.status === 'completed'), true);
    } finally { await f.close(); }
  });
}

function projectionEvents(events: readonly SessionEvent[]): (NativeMessageMarker | NativeProjectionRevision)[] {
  return events.flatMap(event => {
    if (event.type !== 'user/message' || event.data.source.kind !== 'dsh-airp-projection') return [];
    const block = event.data.content[0];
    return block?.type === 'text' ? [JSON.parse(block.text)] : [];
  });
}

test('a selected opening enters native history before the first player message', async () => {
  const f = await nativeGeneration(async function* () {
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'First reply' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
  let disposeChat: (() => Promise<void>) | undefined;
  try {
    const secondOpeningId = crypto.randomUUID();
    const { assets: [character] } = await f.sessions.assets.importAsset('character', new TextEncoder().encode(JSON.stringify({
      name: 'Harbor',
      first_mes: 'Day opening',
      alternate_greetings: ['Night opening {{char}}'],
      extensions: { dsh_airp: {
        state: {
          formatVersion: 1,
          schema: { type: 'object', properties: { hour: { type: 'number' } }, required: ['hour'], additionalProperties: false },
          initialValues: { hour: 8 },
        },
        openings: [{ id: crypto.randomUUID() }, { id: secondOpeningId, initialOverrides: { hour: 22 } }],
      } },
    })), 'json');
    const prior = f.storage.listSessions();
    const preview = await f.sessions.previewOpenings(character.id);
    assert.deepEqual(preview.openings, [{ index: 0, text: 'Day opening' }, { index: 1, text: 'Night opening Harbor' }]);
    assert.deepEqual(f.storage.listSessions(), prior);
    await assert.rejects(f.sessions.createSession({
      characterId: character.id, opening: { index: 1, characterContentHash: '0'.repeat(64) },
    }), { code: 'revision-conflict' });
    assert.deepEqual(f.storage.listSessions(), prior);
    const created = await f.sessions.createSession({
      characterId: character.id, opening: { index: 1, characterContentHash: preview.characterContentHash },
    });
    const opening = created.messages[0];
    assert.equal(opening.role, 'assistant');
    assert.equal(opening.candidates.length, 2);
    assert.equal(selectedCandidate(opening).openingId, secondOpeningId);
    assert.equal(created.session.initialization.openingId, secondOpeningId);
    assert.deepEqual(created.variables, { hour: 22 });
    const id = SessionId(created.session.id);
    f.ctx.sessionQuery.readSession = (async (sessionId: SessionId) => {
      const session = f.ctx.sessions.get(sessionId);
      if (!session) throw new SessionQueryError('session not found', 'SESSION_QUERY_SESSION_NOT_FOUND');
      return { session: session.header, events: session.snapshotEvents() };
    }) as typeof f.ctx.sessionQuery.readSession;
    f.ctx.sessionController.resolveAgent = (async (sessionId: SessionId) => ({
      agent: f.ctx.agents.get(sessionId)!,
    })) as typeof f.ctx.sessionController.resolveAgent;
    let opens = 0;
    f.ctx.sessionController.create = async ({ sessionId }) => {
      opens++;
      const handle = await f.ctx.agents.create({ sessionId: SessionId(sessionId!), meta: {
        agentPreset: 'dsh-airp', cwd: join(dshHomePath('airp'), 'characters', character.id),
      }, agentOptions: created.session.model });
      disposeChat = () => handle.dispose();
      return { sessionId: id };
    };
    await f.bridge.open(id);
    const session = f.ctx.sessions.get(id)!;
    const published = session.snapshotEvents();
    assert.deepEqual(projectionEvents(published), [{ type: 'dsh-airp/revision', sessionId: id, sessionRevision: created.session.revision, globalsRevision: 1 }]);
    assert.deepEqual(created.turnOutline?.map(entry => ({ turn: entry.turn, seq: entry.seq, response: entry.response })), [{ turn: 1, seq: 0, response: 'Night opening Harbor' }]);
    assert.equal(published.some(event => event.type === 'user/message' && event.data.source.kind === 'user'), false);
    assert.deepEqual(f.storage.listAttempts(id), []);
    assert.deepEqual(f.requests, []);
    await f.bridge.open(id);
    assert.equal(opens, 1);
    assert.deepEqual(session.snapshotEvents(), published);
    await f.bridge.submit({
      sessionId: id, expectedRevision: created.session.revision, requestId: crypto.randomUUID(),
      action: 'normal', input: 'Player begins', view: defaultView(),
    }, async () => {}, new AbortController().signal);
    assert.equal(f.requests.length, 1);
    assert.equal(f.storage.listAttempts(id)[0].status, 'completed');
    assert.ok(JSON.stringify(f.requests[0].messages).includes('Night opening Harbor'));
  } finally {
    await disposeChat?.();
    await f.close();
  }
});

test('native history missing its AIRP association requires a new chat and preserves the log', async () => {
 const f = await nativeGeneration(async function* () { throw Error('old native history must never request a model'); });
 try {
  const prior = f.agent.session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'retained old message' }] }), { surfaceOp: 'append' });
  f.storage.deleteSession(f.view.session.id, f.storage.getSession(f.view.session.id).revision);
  const errors: string[] = [];
  f.agent.ctx.on('agent/error', ({ error }) => { errors.push(String(error)); });
  f.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'continue' }] }));
  await f.agent.whenIdle();
  assert.deepEqual(f.storage.listSessions(), []);
  assert.equal(f.requests.length, 0);
  assert.ok(errors.some(message => /新建聊天/.test(message)), errors.join('\n'));
  assert.deepEqual(f.agent.session.snapshotEvents().find(event => event.seq === prior.seq), prior);
 } finally { await f.close(); }
});

test('fresh native character shell can establish its first new AIRP association', async () => {
 const f = await nativeGeneration(async function* () {
  yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Fresh reply.' } };
  yield { type: 'finish', reason: { kind: 'stop' } };
 });
 try {
  f.storage.deleteSession(f.view.session.id, f.storage.getSession(f.view.session.id).revision);
  const settled = Promise.withResolvers<void>();
  f.ctx.on('session/event', (_session, event) => {
   if (event.type !== 'user/message' || event.data.source.kind !== 'dsh-airp-projection') return;
   const block = event.data.content[0];
   if (block?.type === 'text' && block.text.includes('"settlement":')) settled.resolve();
  });
  f.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'begin' }] }));
  await f.agent.whenIdle();
  await settled.promise;
  assert.equal(f.requests.length, 1);
  assert.equal(f.storage.listSessions().length, 1);
  assert.equal(f.storage.listAttempts(f.view.session.id)[0].status, 'completed');
  assert.equal(f.storage.getLastMessage(f.view.session.id)!.role, 'assistant');
 } finally { await f.close(); }
});

function fixture(withHead = true, cwd?: string) {
  let globalsRevision = 1;
  const id = crypto.randomUUID();
  const events: SessionEvent[] = withHead ? [{ type: 'system/message', seq: SessionSeq(0), time: 1, data: { turn: 1, step: 1, message: createSystemMessage('native system') }, surfaceOp: 'append' }, { type: 'session/end-seed', seq: SessionSeq(1), time: 1, data: {} }] : [{ type: 'session/end-seed', seq: SessionSeq(0), time: 1, data: {} }];
  const real = testSession(SessionId(id), events, { version: 4, id: SessionId(id), createdAt: 1, isSeeded: false, agentPreset: 'dsh-airp', ...(cwd ? { cwd } : {}) });
  let openTurn: number | null = null;
  let openStep: number | null = null;
  let nextTurn = 1;
  const session = { id: real.id, header: real.header, get seq() { return real.seq; }, append(type: never, data: never, ...options: never[]) {
    const event = (real.append as Function)(type, data, ...options) as SessionEvent;
    snapshotSessionEvent(event);
    if (event.type === 'turn/start') { assert.equal(openTurn, null); assert.equal(event.data.turn, nextTurn); openTurn = event.data.turn; }
    if (event.type === 'step/start') { assert.equal(openTurn, event.data.turn); assert.equal(openStep, null); openStep = event.data.step; }
    if (event.type === 'system/message') { assert.equal(event.data.turn, openTurn); assert.equal(event.data.step, openStep); }
    if (event.type === 'step/end') { assert.equal(event.data.turn, openTurn); assert.equal(event.data.step, openStep); openStep = null; }
    if (event.type === 'turn/end') { assert.equal(event.data.turn, openTurn); assert.equal(openStep, null); openTurn = null; nextTurn++; }
    events.push(event); return event;
  } };
  const messages = [
    { id: crypto.randomUUID(), role: 'user', text: 'hello' },
    { id: crypto.randomUUID(), role: 'assistant', text: 'welcome' },
  ];
  const view = () => ({ session: { id, revision: 1, model: { provider: 'deepseek-official', model: 'test' }, metadata: { title: 'Native', worldbookIds: [], legacy: {} }, characterId: null, activeAttemptId: null, createdAt: 1, updatedAt: 1, variableDefinition: { formatVersion: 1, schema: { type: 'object', properties: {}, required: [], additionalProperties: false } }, initialization: { sharedSource: 'empty', sharedState: { values: {} }, openings: [], openingId: null, stamp: { nowMs: 1, randomSeed: 'fixture' } } }, messages: messages.map((message, position) => ({ id: message.id, sessionId: id, position, revision: [...message.text].reduce((sum, character) => sum + character.charCodeAt(0), 0), speaker: message.role, ...(message.role === 'user' ? { role: 'user', text: message.text, extra: {} } : { role: 'assistant', candidates: [{ id: message.id, text: message.text, createdAt: 1, stateAfter: { values: {} }, worldInfoTiming: {}, source: 'model' }], selectedCandidateId: message.id }) })), variables: {}, globals: {}, globalsRevision: 1, warnings: [], worldbooks: [], hasMore: false, beforePosition: null, display: messages.map(message => ({ messageId: message.id, text: message.text })) }) as SessionView;
  const ctx = { sessions: { get: () => session, flush: async () => true }, sessionQuery: { readSession: async () => ({ events }) } } as unknown as Context;
  const sessions = {} as Sessions;
  const storage = { getGlobals: () => ({ revision: globalsRevision, values: {} }), getSession: () => view().session, listSessions: () => [view().session], getAttemptLinksForProjection: () => [] } as unknown as Storage;
  const bridge = new HostNativeBridge(ctx, storage, sessions, {} as Generation);
  const markers = () => {
    const result = new Map<string, NativeMessageMarker>();
    for (const event of events) {
      if (event.type !== 'user/message' || event.data.source.kind !== 'dsh-airp-projection') continue;
      const block = event.data.content[0];
      if (block?.type !== 'text' || !block.text.startsWith('{"type":"dsh-airp/message"')) continue;
      const marker = JSON.parse(block.text) as NativeMessageMarker;
      result.set(marker.messageId, marker);
    }
    return result;
  };
  return { id, events, messages, view, bridge, markers, ctx, sessions, session, real, storage, advanceGlobals: () => { globalsRevision++; } };
}

test('global variable sync publishes one durable revision without rewriting message markers', async () => {
 const f = fixture();
 assert.equal(typeof f.bridge.syncVariables, 'function', 'unified commits must enter native snapshot publication');
 await f.bridge.syncVariables(f.id);
 const messages = f.markers();
 const before = f.events.length;
 f.advanceGlobals();
 await f.bridge.syncVariables();
 assert.deepEqual(projectionEvents(f.events.slice(before)), [{ type: 'dsh-airp/revision', sessionId: f.id, sessionRevision: 1, globalsRevision: 2 }]);
 assert.deepEqual(f.markers(), messages);
 const after = f.events.length;
 const restarted = new HostNativeBridge(f.ctx, f.storage, f.sessions, {} as Generation);
 await restarted.syncVariables();
 assert.equal(f.events.length, after);
});

test('an empty story with a native system head publishes session and global revisions', async () => {
  const f = fixture();
  f.messages.length = 0;
  f.advanceGlobals();
  const getSession = f.storage.getSession;
  f.storage.getSession = id => ({ ...getSession(id), revision: 9 });
  await f.bridge.syncVariables(f.id);
  assert.deepEqual(projectionEvents(f.events), [{ type: 'dsh-airp/revision', sessionId: f.id, sessionRevision: 9, globalsRevision: 2 }]);
  const restored = testSession(SessionId(f.id), f.events.map(snapshotSessionEvent), f.real.header);
  assert.equal(restored.deriveMessages()[0].role, 'system');
});

test('global native publication reports one failed story while completing healthy publications', async () => {
 const f = fixture(), failedId = crypto.randomUUID();
 const read = f.ctx.sessionQuery.readSession;
 f.storage.listSessions = () => [{ id: failedId }, { id: f.id }] as never;
 f.ctx.sessions.get = (id: string) => id === failedId ? { id } as never : f.session as never;
 f.ctx.sessionQuery.readSession = async (id: string) => { if (id === failedId) throw Error('native history unavailable'); return read(id as never); };
 f.advanceGlobals();
 const failures = await f.bridge.syncVariables();
 assert.deepEqual(failures, [{ sessionId: failedId, reason: 'native history unavailable' }]);
  assert.equal(projectionEvents(f.events).findLast(marker => marker.type === 'dsh-airp/revision')?.globalsRevision, 2);
});

test('native sync publishes only revision metadata and is idempotent across bridge restart', async () => {
  const f = fixture();
  await f.bridge.sync(f.id);
  assert.deepEqual(projectionEvents(f.events), [{ type: 'dsh-airp/revision', sessionId: f.id, sessionRevision: 1, globalsRevision: 1 }]);
  assert.equal(f.events.filter(event => event.type === 'user/message' && event.data.source.kind === 'user').length, 0);
  assert.equal(f.events.filter(event => event.type === 'assistant/message').length, 0);
  const count = f.events.length;
  await f.bridge.sync(f.id);
  const restarted = new HostNativeBridge(f.ctx, f.storage, f.sessions, {} as Generation);
  await restarted.sync(f.id);
  assert.equal(f.events.length, count);
  assert.equal(f.events.some(event => event.type === 'turn/start' || event.type === 'step/start'), false);
  f.session.append('turn/start' as never, { turn: 1 } as never);
  f.session.append('turn/end' as never, { turn: 1, reason: { kind: 'blocked' } } as never);
  const restored = testSession(SessionId(f.id), f.events.map(snapshotSessionEvent), f.real.header);
  assert.equal(restored.deriveMessages().filter(message => message.source.kind === 'user').length, 0);
});

test('an empty native shell retains its system-head slot until the loop admits its first prompt', async () => {
  const f = fixture(false);
  await f.bridge.sync(f.id);
  assert.equal(f.events.some(event => 'surfaceOp' in event), false);
  f.session.append('turn/start' as never, { turn: 1 } as never);
  f.session.append('step/start' as never, { turn: 1, step: 1 } as never);
  f.session.append('system/message' as never, { turn: 1, step: 1, message: createSystemMessage('native system') } as never, { surfaceOp: 'append' } as never);
  f.session.append('step/end' as never, { turn: 1, step: 1 } as never);
  f.session.append('turn/end' as never, { turn: 1, reason: { kind: 'completed' } } as never);
  const restarted = new HostNativeBridge(f.ctx, f.storage, f.sessions, {} as Generation);
  await restarted.sync(f.id);
  assert.equal(f.events.find(event => 'surfaceOp' in event)?.type, 'system/message');
  const restored = testSession(SessionId(f.id), f.events.map(snapshotSessionEvent), f.real.header);
  assert.equal(restored.deriveMessages()[0].role, 'system');
});

test('rolling back many messages publishes a single revision event without per-message tombstones', async () => {
  const f = fixture();
  let sessionRevision = 1;
  const getSession = f.storage.getSession;
  f.storage.getSession = id => ({ ...getSession(id), revision: sessionRevision });
  for (let index = 0; index < 40; index++) f.messages.push({ id: crypto.randomUUID(), role: index % 2 === 0 ? 'user' : 'assistant', text: `msg ${index}` });
  await f.bridge.sync(f.id);
  const beforeRollback = f.events.length;
  f.messages.splice(2);
  sessionRevision = 2;
  await f.bridge.sync(f.id);
  const published = projectionEvents(f.events.slice(beforeRollback));
  assert.deepEqual(published, [{ type: 'dsh-airp/revision', sessionId: f.id, sessionRevision: 2, globalsRevision: 1 }]);
  const count = f.events.length;
  await f.bridge.sync(f.id);
  assert.equal(f.events.length, count);
});
test('regeneration, new candidates and rollback publish only the affected tail of a 100-row story', async () => {
  const f = await nativeGeneration(async function* (_options, index) {
    yield { type: 'block-end', index: 0, block: { type: 'text', text: `Reply ${index}.` } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
  try {
    const sessionId = f.view.session.id;
    for (let position = 0; position < 100; position++) {
      const candidate = { id: crypto.randomUUID(), source: 'greeting' as const, text: `Opening ${position}`, createdAt: 1, stateAfter: { values: { affinity: 20, nullable: null } }, worldInfoTiming: {} };
      f.storage.insertMessage(sessionId, { id: crypto.randomUUID(), sessionId, position, revision: 1, role: 'assistant', speaker: 'Mira', candidates: [candidate], selectedCandidateId: candidate.id });
    }
    const submit = async (action: 'normal' | 'regenerate' | 'candidate') => {
      const requestId = crypto.randomUUID();
      await f.bridge.submit({ sessionId, requestId, expectedRevision: f.storage.getSession(sessionId).revision, action, ...(action === 'normal' ? { input: 'Continue.' } : {}), view: defaultView() }, async () => {}, new AbortController().signal);
      const attempt = f.storage.getAttempt(sessionId, requestId)!;
      assert.equal(attempt.status, 'completed');
      return attempt.native!;
    };
    const first = await submit('normal');
    for (const action of ['regenerate', 'candidate'] as const) {
      const before = f.agent.session.snapshotEvents().length;
      const attempt = await submit(action);
      const published = projectionEvents(f.agent.session.snapshotEvents().slice(before));
      const messages = published.filter(event => event.type === 'dsh-airp/message');
      assert.deepEqual(new Set(messages.map(marker => marker.messageId)), new Set([attempt.markerMessageId]));
      assert.ok(messages.length <= 3);
      assert.equal(published.filter(event => event.type === 'dsh-airp/revision').length, 1);
      assert.equal(messages[0]?.status, 'streaming');
      assert.equal(messages.at(-1)?.deleted, true);
    }
    const audit = f.agent.session.snapshotEvents();
    const view = await f.sessions.rollbackTo(sessionId, f.storage.getSession(sessionId).revision, first.inputMessageId);
    await f.bridge.sync(sessionId);
    const current = f.agent.session.snapshotEvents();
    assert.deepEqual(current.slice(0, audit.length), audit);
    const updates = projectionEvents(current.slice(audit.length));
    assert.deepEqual(updates, [{ type: 'dsh-airp/revision', sessionId, sessionRevision: view.session.revision, globalsRevision: view.globalsRevision }]);
  } finally { await f.close(); }
});

async function openFixture() {
  const root = await mkdtemp(join(tmpdir(), 'airp-native-open-'));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = root;
  const storage = await Storage.open(join(root, 'airp'));
  const assets = new AssetService(storage);
  await assets.ensureDefaults();
  const character = (await assets.importAsset('character', new TextEncoder().encode(JSON.stringify({ name: 'Mira', first_mes: '' })), 'json')).assets.find(asset => asset.kind === 'character')!;
  const cwd = join(root, 'airp', 'characters', character.id);
  const f = fixture(true, cwd);
  const state = { values: { retained: '42' }, worldInfoTiming: {} };
  const createdCanonical = storage.createSession({ metadata: { title: 'Harbor', worldbookIds: [], legacy: { retained: true } }, characterId: character.id, model: { provider: 'deepseek-official', model: 'deepseek-chat' }, createdAt: 1, variableDefinition: { formatVersion: 1, schema: { type: 'object', properties: {}, required: [], additionalProperties: false } }, initialization: { sharedSource: 'empty', sharedState: { values: {} }, openings: [], openingId: null, stamp: { nowMs: 1, randomSeed: 'fixture' } } }, f.id);
  for (const message of f.view().messages) storage.insertMessage(f.id, { ...message, revision: 1 });
  const canonical = storage.getSession(f.id);
  let loaded = true;
  let title: string | null = null;
  const created: string[] = [];
  const agent = { id: SessionId(f.id), status: 'idle', ctx: { tools: { register: () => () => {}, restrict: () => () => {}, guard: () => () => {} }, on: () => () => {} }, cancel: () => {}, whenIdle: async () => {} };
  const native = {
    sessions: { get: (id: string) => loaded && id === f.id ? f.session : undefined, flush: async () => true },
    agents: { get: (id: string) => loaded && id === f.id ? agent : undefined },
    sessionQuery: { readSession: async (_id: string) => ({ session: f.real.header, events: f.events }), readTitle: async (_id: string) => title },
    sessionController: {
      create: async ({ sessionId, agentPreset }: { sessionId: string; agentPreset: string }) => { assert.equal(sessionId, f.id); assert.equal(agentPreset, 'dsh-airp'); created.push(sessionId); loaded = true; },
      resolveAgent: async (_id: string) => { loaded = true; return { agent }; },
      rename: async ({ title: next }: { title: string }) => { title = next; },
    },
    workspaceRegistry: { create: async (path: string, name: string) => { assert.equal(path, cwd); return { id: 'character-workspace', title: name }; } },
    on: () => () => {},
  };
  const bridge = new HostNativeBridge(native as unknown as Context, storage, f.sessions, { close: async () => {} } as Generation);
  return { ...f, bridge, storage, canonical, native, created, unload: () => { loaded = false; }, dispose: async () => {
    await bridge.close();
    storage.close();
    if (previousHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previousHome;
    await rm(root, { recursive: true, force: true });
  } };
}

test('native open resumes existing history without creating a replacement session', async () => {
  const f = await openFixture();
  try {
    f.unload();
    assert.deepEqual(await f.bridge.open(f.id), { sessionId: f.id });
    assert.deepEqual(await f.bridge.open(f.id), { sessionId: f.id });
    assert.deepEqual(f.created, []);
    assert.deepEqual(f.storage.listSessions().map(session => session.id), [f.id]);
    assert.deepEqual(f.storage.getSession(f.id), f.canonical);
    assert.deepEqual(projectionEvents(f.events), [{ type: 'dsh-airp/revision', sessionId: f.id, sessionRevision: f.canonical.revision, globalsRevision: 1 }]);
  } finally { await f.dispose(); }
});

test('native chats reopen in their original workspace after their character is deleted or replaced', async () => {
  const f=await openFixture();
  try {
    const character=f.storage.getAsset(f.canonical.characterId!);
    await f.storage.deleteAsset(character.id,character.revision);
    const unselected=f.storage.getSession(f.id);
    f.unload();
    assert.deepEqual(await f.bridge.open(f.id),{sessionId:f.id});
    assert.deepEqual(f.storage.getSession(f.id),unselected);
    const replacement=await f.storage.createAsset('character','New',{ data: character.data, bindings: character.bindings });
    f.storage.mutateSession(f.id,unselected.revision,data=>{data.characterId=replacement.id;});
    const selected=f.storage.getSession(f.id);
    assert.deepEqual(await f.bridge.open(f.id),{sessionId:f.id});
    assert.deepEqual(f.storage.getSession(f.id),selected);
  } finally {await f.dispose();}
});

test('missing native history creates the original identity without changing canonical story data', async () => {
  const f = await openFixture();
  try {
    f.unload();
    const readSession = f.native.sessionQuery.readSession;
    f.native.sessionQuery.readSession = async (id: string) => {
      if (!f.native.sessions.get(id)) throw new SessionQueryError('session not found', 'SESSION_QUERY_SESSION_NOT_FOUND');
      return readSession(id);
    };
    assert.deepEqual(await f.bridge.open(f.id), { sessionId: f.id });
    assert.deepEqual(f.storage.listSessions().map(session => session.id), [f.id]);
    assert.deepEqual(f.storage.getSession(f.id), f.canonical);
    assert.deepEqual(projectionEvents(f.events), [{ type: 'dsh-airp/revision', sessionId: f.id, sessionRevision: f.canonical.revision, globalsRevision: 1 }]);
  } finally { await f.dispose(); }
});

test('cold native history from another workspace rejects without changing story or log', async () => {
  const f = await openFixture();
  try {
    f.unload();
    f.native.sessionQuery.readSession = async () => ({ session: { ...f.real.header, cwd: '/unrelated-workspace' }, events: f.events });
    const events = structuredClone(f.events);
    await assert.rejects(f.bridge.open(f.id), { code: 'request-id-conflict' });
    assert.deepEqual(f.storage.listSessions().map(session => session.id), [f.id]);
    assert.deepEqual(f.storage.getSession(f.id), f.canonical);
    assert.deepEqual(f.events, events);
    assert.deepEqual(f.created, []);
  } finally { await f.dispose(); }
});

test('stored continuation links remain metadata and never redirect native open', async () => {
  const f = await openFixture();
  try {
    const targetData = sessionData(f.canonical);
    targetData.metadata.legacy.dshAirpPreviousSessionId = f.id;
    const target = f.storage.createSession(targetData);
    const source = f.storage.mutateSession(f.id, f.canonical.revision, data => { data.metadata.legacy.dshAirpContinuationSessionId = target.id; });
    assert.deepEqual(await f.bridge.open(f.id), { sessionId: f.id });
    assert.deepEqual(f.storage.getSession(f.id), source);
    assert.deepEqual(f.storage.getSession(target.id), target);
    assert.equal(f.storage.listSessions().length, 2);
  } finally { await f.dispose(); }
});

for (const stage of ['coldRead', 'readSession', 'legacyHead'] as const) {
  test(`invalid native log at ${stage} rejects without creating a replacement AIRP session`, async () => {
    const f = await openFixture();
    try {
      const invalidLog = new Error('system/message requires a protected first surface head');
      if (stage === 'coldRead') f.unload();
      if (stage !== 'legacyHead') {
        f.native.sessionQuery.readSession = async () => { throw invalidLog; };
      } else {
        f.events.splice(0, f.events.length, { type: 'user/message', seq: SessionSeq(0), time: 1, data: createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'old story' }] }), surfaceOp: 'append' });
      }
      const events = structuredClone(f.events);
      const snapshots = f.storage.listSessions();
      await assert.rejects(f.bridge.open(f.id), stage === 'legacyHead' ? { code: 'recovery-blocked' } : error => error === invalidLog);
      assert.deepEqual(f.storage.listSessions(), snapshots);
      assert.deepEqual(f.storage.getSession(f.id), f.canonical);
      assert.deepEqual(f.events, events);
      assert.deepEqual(f.created, []);
    } finally { await f.dispose(); }
  });
}

test('native stream hook preserves raw tools and cancels model stream failures', async()=>{
  const { ToolCallId } = await import('@deepseek-ai/dsh-llm');
  const { consumeSPresetStream } = await import('../src/host/spreset/spreset-output.js');
  const handlers = new Map<string, Function>();
  let fail=false, cancelled=0;
  const source = async function* () {yield {type:'block-end',index:0,block:{type:'tool-call',id:ToolCallId('call'),name:'reply',arguments:'{"text":"harbor"}'}} as const;if(fail)throw Error('model stream failed');yield {type:'finish',reason:{kind:'tool-calls'},replayState:{raw:'provider'}} as const;};
 const ctx={tools:{include:()=>()=>{}},workspaceRegistry:{list:()=>[]},agentPresets:{register:async()=>()=>{}},on:(name:string,callback:Function)=>{handlers.set(name,callback);return ()=>{};},llm:{stream:()=>source()},agents:{list:()=>[]}} as unknown as Context;
  const storage={listAssets:()=>[],listSessions:()=>[]} as unknown as Storage;
  const generation={forward:(_run:any,options:any)=>({...options}),stream:(_run:any,input:any)=>consumeSPresetStream(input,new AbortController().signal,()=>{})} as unknown as Generation;
  const bridge=new HostNativeBridge(ctx,storage,{} as Sessions,generation);
  await bridge.register();
  const live={run:{},agent:{cancel:()=>{cancelled++;}}};
  (bridge as any).live.set('test',live);
  const hook=handlers.get('llm/stream')!;
  const consume=async()=>{const chunks=[];for await(const chunk of hook({sessionId:'test',provider:'test',model:'test'},()=>{throw Error('hook skipped');}))chunks.push(chunk);return chunks;};
  const raw=await consume();
  assert.equal(cancelled,0);
  assert.deepEqual(raw[0],{type:'block-end',index:0,block:{type:'tool-call',id:'call',name:'reply',arguments:'{"text":"harbor"}'}});
  assert.deepEqual(raw.at(-1),{type:'finish',reason:{kind:'tool-calls'},replayState:{raw:'provider'}});
  fail=true;
  await assert.rejects(consume(),/model stream failed/);
  assert.ok(cancelled>0);
  assert.match(String((live as any).error),/model stream failed/);
});

test('reopening native projection does not load canonical bodies when message revisions are unchanged', async () => {
 const f = await openFixture();
 try {
  await f.bridge.open(f.id);
  f.storage.getMessagesForPrompt = () => { throw new Error('open must not read full history'); };
  await f.bridge.open(f.id);
  assert.deepEqual(projectionEvents(f.events), [{ type: 'dsh-airp/revision', sessionId: f.id, sessionRevision: f.canonical.revision, globalsRevision: 1 }]);
 } finally { await f.dispose(); }
});

test('deleted character workspace cleanup keeps retained and unarchived chats, not archived-only logs', async () => {
  const f = await openFixture();
  try {
    const character = f.storage.getAsset(f.canonical.characterId!);
    const root = join(dshHomePath('airp'), 'characters');
    await mkdir(root, { recursive: true });
    const canonicalRoot = await realpath(root);
    const workspaces = [
      { id: 'retained', path: join(canonicalRoot, character.id), sessionIds: [f.id] },
      { id: 'archived-only', path: join(canonicalRoot, crypto.randomUUID()), sessionIds: ['deleted-chat'] },
      { id: 'mixed', path: join(canonicalRoot, crypto.randomUUID()), sessionIds: ['deleted-chat', 'native-chat'] },
      { id: 'empty', path: join(canonicalRoot, crypto.randomUUID()), sessionIds: [] },
      { id: 'outside', path: join(canonicalRoot, '..', 'other-workspace'), sessionIds: ['deleted-chat'] },
    ];
    for (const workspace of workspaces) await mkdir(workspace.path, { recursive: true });
    const registered = new Map(workspaces.map(workspace => [workspace.id, workspace]));
    Object.assign(f.native.workspaceRegistry, {
      archivedSessionIds: [f.id, 'deleted-chat'],
      list: () => [...registered.values()],
      delete: async (id: string) => registered.delete(id),
    });
    await f.storage.deleteAsset(character.id, character.revision);
    await f.bridge.syncCharacterWorkspaces();
    assert.deepEqual([...registered.keys()], ['retained', 'mixed', 'outside']);
    assert.equal(f.storage.getSession(f.id).characterId, null);
  } finally { await f.dispose(); }
});

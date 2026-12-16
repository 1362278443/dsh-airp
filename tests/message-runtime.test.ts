import { sessionData } from './helpers/session-data.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Storage } from '../src/host/storage/storage.js';
import { AssetService } from '../src/host/assets/assets.js';
import { Sessions, projectMessages } from '../src/host/runtime/sessions.js';
import { readRuntimeHistoryPage } from '../src/host/runtime/message-runtime.js';
import { CompatRunner } from '../src/host/runtime/compat-runner.js';
import { Routes } from '../src/host/bridge/routes.js';
import { validateRpcRequest, validateSessionView } from '../src/shared/core/protocol.js';
import type { JsonObject, LocalState, Message, SessionData } from '../src/shared/core/model.js';
import type { MessageRuntimeRequest, MessageRuntimeResult } from '../src/shared/core/message-runtime.js';
import { getVariables, updateVariables, replaceVariables, subscribeVariables } from '../src/client/core/api.js';
import { Controller } from '../src/client/core/controller.js';
import { HostNativeBridge } from '../src/host/bridge/native-bridge.js';
import { SessionId, SessionSeq, snapshotSessionEvent } from '@deepseek-ai/dsh-session';
import { createSystemMessage } from '@deepseek-ai/dsh-llm';
import { testSession } from './helpers/native-session.js';

const state = (variables: JsonObject): LocalState => ({ variables, worldInfoTiming: { marker: 7 } });
const message = (text: string, variables: JsonObject): Message => {
 const id = randomUUID();
 return { id: randomUUID(), role: 'assistant', speaker: 'Mira', candidates: [{ id, text, createdAt: 1, source: 'imported', stateAfter: { values: variables }, worldInfoTiming: { marker: 7 }, extra: { imported: true } }], selectedCandidateId: id, sessionId: '00000000-0000-4000-8000-000000000001', position: 0, revision: 1 };
};
async function fixture() {
 const root = await mkdtemp(join(tmpdir(), 'airp-runtime-')), storage = await Storage.open(root), assets = new AssetService(storage), runner = new CompatRunner();
 const sessions = new Sessions(storage, assets, runner, { defaultSelection: () => ({ provider: 'deepseek-official', model: 'test' }), validate: async () => ({}) });
 await assets.ensureDefaults();
 const character = (await assets.importAsset('character', new TextEncoder().encode(JSON.stringify({ name: 'Mira', first_mes: '', extensions: { unknown_extension: { keep: [1, 2] }, tavern_helper: { scripts: [
  { type: 'script', id: 'root', name: 'Root', content: 'window.root = true;', extra: { preserved: true } },
  { type: 'folder', name: 'Folder', scripts: [{ type: 'script', id: 'nested', content: 'window.nested = true;', enabled: true }, { type: 'script', id: 'off', content: 'throw 1;', enabled: false }] },
  { type: 'folder', enabled: false, scripts: [{ type: 'script', id: 'folder-off', content: 'throw 2;' }] },
  { type: 'script', id: 'blank', content: '  ' },
 ] } } })), 'json')).assets[0];
 const first = message('<div>raw <%= score %></div>', { score: 10, nested: { a: 1, b: 2 } }), last = message('latest raw', { score: 30 });
 const alternate = { ...structuredClone(first.candidates[0]), id: randomUUID(), text: 'alternate', stateAfter: { values: { score: 99 } }, worldInfoTiming: { marker: 7 } };
 first.candidates.push(alternate);
 const data: SessionData = { characterId: character.id, metadata: { title: 'Runtime', worldbookIds: [], legacy: {} }, model: { provider: 'deepseek-official', model: 'test' }, createdAt: 1, variableDefinition: { formatVersion: 1, schema: { type: 'object', properties: { score: { type: 'number' }, nested: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' }, c: { type: 'number' } }, additionalProperties: false }, replaced: { type: 'boolean' }, changed: { type: 'boolean' }, historical: { type: 'boolean' } }, required: [], additionalProperties: false } }, initialization: { sharedSource: 'empty', sharedState: { values: {} }, openings: [], openingId: null, stamp: { nowMs: 1, randomSeed: 'fixture' } } };
 const created = storage.createSession(data);
 first.sessionId = created.id; last.sessionId = created.id; last.position = 1;
 storage.insertMessage(created.id, first); storage.insertMessage(created.id, last);
 const session = storage.getSession(created.id);
 const call = (method: string, args: JsonObject = {}, expectedRevision = storage.getSession(session.id).revision): Promise<MessageRuntimeResult> => {
  assert.equal(typeof sessions.messageRuntime, 'function', 'Sessions must expose the revision-bound message runtime');
  return sessions.messageRuntime({ sessionId: session.id, expectedRevision, method, args });
 };
 return { root, storage, assets, runner, sessions, session, character, first, last, alternate, call, close: async () => { await runner.close(); storage.close(); await rm(root, { recursive: true, force: true }); } };
}

test('messageRuntime validates its session identity, revision and JSON argument boundary', () => {
 const request = { op: 'messageRuntime', sessionId: randomUUID(), expectedRevision: 1, method: 'getSnapshot', args: {} };
 assert.doesNotThrow(() => validateRpcRequest(request));
 for (const patch of [{ sessionId: 'other' }, { expectedRevision: 0 }, { method: 3 }, { args: [] }, { args: { unsafe: () => {} } }, { extra: true }]) assert.throws(() => validateRpcRequest({ ...request, ...patch }), { code: 'invalid-request' });
});

test('runtime snapshot exposes raw ordered messages and candidate checkpoints without writes', async () => {
 const f = await fixture();
 try {
  const before = f.storage.getSession(f.session.id), globals = f.storage.getGlobals();
  const { snapshot } = await f.call('getSnapshot');
  assert.equal(snapshot.sessionId, f.session.id);
  assert.deepEqual(snapshot.messages.map(item => [item.message_id, item.id, item.message, item.activeCandidateId, item.activeCandidateIndex, item.variables]), [[0, f.first.id, '<div>raw <%= score %></div>', f.first.selectedCandidateId, 0, { score: 10, nested: { a: 1, b: 2 } }], [1, f.last.id, 'latest raw', f.last.selectedCandidateId, 0, { score: 30 }]]);
  assert.equal(snapshot.messages[0].candidates[1].stateAfter.values.score, 99);
  assert.deepEqual(snapshot.messages[0].candidates[0].worldInfoTiming, { marker: 7 });
  assert.deepEqual(snapshot.variables, { score: 30 });
  assert.deepEqual((await f.call('getVariables', { scope: 'message', messageId: 0, candidateId: f.first.selectedCandidateId })).result, { score: 10, nested: { a: 1, b: 2 } });
  snapshot.messages[0].variables.score = 999;
  assert.deepEqual(f.storage.getSession(f.session.id), before);
  assert.deepEqual(f.storage.getGlobals(), globals);
  const projected = projectMessages(f.storage.getMessagesForPrompt(f.session.id), true);
  assert.deepEqual(projected[0].variables, { score: 10, nested: { a: 1, b: 2 } });
  const view = await f.sessions.getSession(f.session.id);
  assert.equal(validateSessionView(view).runtime?.messages[0].message, '<div>raw <%= score %></div>');
  const { runtime: _runtime, ...legacyView } = view;
  assert.doesNotThrow(() => validateSessionView(legacyView));
 } finally { await f.close(); }
});

test('embedded character and preset scripts stay as asset data without an executable projection', async () => {
 const f = await fixture();
 try {
  const preset = f.storage.getAsset(f.storage.getSettings().data.defaultPresetId!, 'preset');
  preset.data.extensions = { tavern_helper: { scripts: [{ type: 'script', id: 'preset-script', content: 'window.preset = true;' }] } };
  await f.storage.saveAsset(preset.id, preset.revision, preset.contentHash, preset.name, { data: preset.data, bindings: preset.bindings });
  const { snapshot } = await f.call('getSnapshot');
  assert.equal(Object.hasOwn(snapshot, 'scripts'), false);
  const card = snapshot.characterData.data as JsonObject;
  assert.deepEqual((card.extensions as JsonObject).unknown_extension, { keep: [1, 2] });
  assert.deepEqual(card.extensions, (f.character.data.data as JsonObject).extensions);
  assert.deepEqual(snapshot.presetData.extensions, preset.data.extensions);
  const exportedCard = JSON.parse(new TextDecoder().decode(f.assets.exportAsset('character', f.character.id, 'json').bytes));
  const exportedPreset = JSON.parse(new TextDecoder().decode(f.assets.exportAsset('preset', preset.id, 'json').bytes));
  assert.deepEqual(exportedCard.data.extensions.tavern_helper, (card.extensions as JsonObject).tavern_helper);
  assert.deepEqual(exportedPreset.extensions.tavern_helper, (preset.data.extensions as JsonObject).tavern_helper);
 } finally { await f.close(); }
});

test('message variable writes update only the targeted candidate history and latest writes update chat state', async () => {
 const f = await fixture();
 try {
  const historical = await f.call('updateVariables', { scope: 'message', messageId: f.first.id, candidateId: f.first.selectedCandidateId, variables: { nested: { a: 5 }, score: 11 } });
  assert.deepEqual(historical.snapshot.messages[0].variables, { score: 11, nested: { a: 5, b: 2 } });
  assert.deepEqual(historical.snapshot.variables, { score: 30 });
  assert.equal(historical.snapshot.messages[0].candidates[1].stateAfter.values.score, 99);
  await f.call('insertVariables', { scope: 'message', messageId: f.first.id, candidateId: f.first.selectedCandidateId, variables: { score: 123, nested: { a: 123, c: 3 } } });
  assert.deepEqual((await f.call('getSnapshot')).snapshot.messages[0].variables, { score: 11, nested: { a: 5, b: 2, c: 3 } });
  const latest = await f.call('replaceVariables', { scope: 'message', messageId: 1, candidateId: f.last.selectedCandidateId, variables: { score: 31 } });
  assert.deepEqual(latest.snapshot.variables, { score: 31 });
  const local = await f.call('replaceVariables', { scope: 'local', variables: { replaced: true } });
  assert.deepEqual(local.snapshot.messages[1].variables, { replaced: true });
  assert.deepEqual(local.snapshot.variables, { replaced: true });
 } finally { await f.close(); }
});

test('runtime mutations reject stale session/global revisions and busy sessions without partial writes', async () => {
 const f = await fixture();
 try {
  await f.call('replaceVariables', { scope: 'local', variables: { changed: true } });
  const current = f.storage.getSession(f.session.id), globals = f.storage.getGlobals();
  await assert.rejects(f.call('replaceVariables', { scope: 'local', variables: { bad: true } }, 1), { code: 'revision-conflict', actualRevision: current.revision });
  await assert.rejects(f.call('replaceVariables', { scope: 'global', variables: { bad: true }, globalsRevision: globals.revision + 1 }), { code: 'revision-conflict', actualRevision: globals.revision });
  const changed = await f.call('updateVariables', { scope: 'global', variables: { shared: { one: 1 } }, globalsRevision: globals.revision });
  assert.equal(changed.snapshot.globalsRevision, globals.revision + 1);
  assert.deepEqual(changed.snapshot.globals, { shared: { one: 1 } });
  assert.equal(changed.snapshot.revision, current.revision);
  const busy = structuredClone(current); busy.activeAttemptId = randomUUID();
  f.storage.saveSession(current.id, current.revision, busy, { allowActiveAttempt: true });
  const busyBefore = f.storage.getSession(current.id), globalBefore = f.storage.getGlobals();
  for (const scope of ['local', 'message']) await assert.rejects(f.call('replaceVariables', { scope, variables: { bad: true }, messageId: f.last.id, candidateId: f.last.selectedCandidateId, globalsRevision: globalBefore.revision }), { code: 'busy' });
  assert.deepEqual(f.storage.getSession(current.id), busyBefore);
  assert.deepEqual(f.storage.getGlobals(), globalBefore);
 } finally { await f.close(); }
});

test('runtime rejects cross-session messages, cross-message candidates and unsupported mutations', async () => {
 const f = await fixture();
 try {
  const other = f.storage.createSession(sessionData(f.session)), otherMessage = message('other session', { private: true });
  otherMessage.sessionId = other.id; f.storage.insertMessage(other.id, otherMessage);
  const before = f.storage.getSession(f.session.id);
  for (const args of [{ messageId: otherMessage.id, candidateId: otherMessage.selectedCandidateId }, { messageId: f.first.id, candidateId: f.last.selectedCandidateId }, { messageId: f.first.id }, { messageId: 99, candidateId: f.first.selectedCandidateId }]) await assert.rejects(f.call('replaceVariables', { scope: 'message', variables: { bad: true }, ...args }), );
  for (const method of ['deleteChatMessages', 'setWorldbook', 'unknown']) await assert.rejects(f.call(method), /Unsupported message runtime method/);
  assert.deepEqual(f.storage.getSession(f.session.id), before);
  assert.equal(f.storage.getSession(other.id).revision, other.revision + 1);
 } finally { await f.close(); }
});

test('worldbook helpers expose bound raw entries and preserve enabled flags', async () => {
 const f = await fixture();
 try {
  const book = (await f.assets.importAsset('worldbook', new TextEncoder().encode(JSON.stringify({ name: 'Lore', entries: [{ uid: 7, key: ['test'], content: 'Visible', disable: false, custom: { preserved: true } }, { uid: 8, content: 'Disabled', disable: true }] })), 'json')).assets[0];
  f.storage.mutateSession(f.session.id, f.session.revision, data => { data.metadata.worldbookIds = [book.id]; });
  const response = await f.call('getWorldbook', { name: 'Lore' });
  assert.deepEqual((response.result as JsonObject).entries, { '7': { uid: 7, key: ['test'], content: 'Visible', disable: false, custom: { preserved: true } }, '8': { uid: 8, content: 'Disabled', disable: true } });
  assert.deepEqual(response.snapshot.worldbooks[0].sources, ['session']);
  await assert.rejects(f.call('getWorldbook', { id: randomUUID() }), { code: 'not-found' });
 } finally { await f.close(); }
});

test('message runtime RPC edits canonical text and returns refreshed native projection', async () => {
 const f = await fixture();
 try {
  const handlers = new Map<string, (request: Request) => Promise<Response>>();
  const ctx = { connection: { fetch: { register: (entry: { path: string; fetch: (request: Request) => Promise<Response> }) => { handlers.set(entry.path, entry.fetch); return async () => {}; } } } };
  let syncedText = '';
  const native = { sync: async (id: string) => { syncedText = f.storage.getMessage(id, f.last.id).role === 'assistant' ? f.storage.getMessage(id, f.last.id).candidates[0].text : ''; } };
  const routes = new Routes(ctx as never, f.storage, f.assets, f.sessions, null as never, native as never); routes.register();
  const request: MessageRuntimeRequest = { sessionId: f.session.id, expectedRevision: f.session.revision, method: 'editMessage', args: { messageId: 1, candidateId: f.last.selectedCandidateId, text: 'edited raw' } };
  const response = await handlers.get('/api/airp/rpc')!(new Request('http://test/api/airp/rpc', { method: 'POST', body: JSON.stringify({ op: 'messageRuntime', ...request }) }));
  assert.equal(response.status, 200);
  const body = await response.json() as { ok: true; value: MessageRuntimeResult };
  assert.equal(body.value.snapshot.messages[1].message, 'edited raw');
  assert.equal(syncedText, 'edited raw');
 } finally { await f.close(); }
});

test('legacy script tuples and folder children are preserved without becoming session scripts', async () => {
 const f = await fixture();
 try {
  const card = structuredClone({ data: f.character.data, bindings: f.character.bindings }), fields = card.data.data as JsonObject;
  fields.extensions = { tavern_helper: [ ['script', [{ id: 'tuple', enabled: true, name: 'Tuple', content: 'window.tuple = true;' }, { type: 'folder', children: [{ type: 'script', id: 'children', content: 'window.children = true;' }] }, { id: 'off', enabled: false, content: 'throw 1;' }]], ['variables', { script: 'do not execute data' }] ] };
  await f.storage.saveAsset(f.character.id, f.character.revision, f.character.contentHash, f.character.name, card);
  const legacy = (await f.call('getSnapshot')).snapshot;
  assert.equal(Object.hasOwn(legacy, 'scripts'), false);
  assert.deepEqual((legacy.characterData.data as JsonObject).extensions, fields.extensions);
  const saved = f.storage.getAsset(f.character.id, 'character');
  (saved.data.data as JsonObject).extensions = { tavern_helper: [['script', { id: 'direct-a', content: 'window.a = true;' }], ['script', { id: 'direct-b', content: 'window.b = true;' }]] };
  await f.storage.saveAsset(saved.id, saved.revision, saved.contentHash, saved.name, { data: saved.data, bindings: saved.bindings });
  const direct = (await f.call('getSnapshot')).snapshot;
  assert.equal(Object.hasOwn(direct, 'scripts'), false);
  assert.deepEqual((direct.characterData.data as JsonObject).extensions, (saved.data.data as JsonObject).extensions);
 } finally { await f.close(); }
});

test('canonical projection has mandatory assistant snapshots and optional variable inclusion', async () => {
 const f = await fixture();
 try {
  const messages = f.storage.getMessagesForPrompt(f.session.id);
  assert.deepEqual(projectMessages(messages)[0].variables, { score: 10, nested: { a: 1, b: 2 } });
  assert.equal(projectMessages(messages, false)[0].variables, undefined);
  const broken = structuredClone(f.first); broken.candidates[0].stateAfter.values = null as unknown as JsonObject;
  assert.throws(() => f.storage.saveMessage(f.session.id, broken.revision, broken), { code: 'invalid-request' });
 } finally { await f.close(); }
});
test('candidate selection rejects historical messages and deleting the last reply exposes the preceding snapshot', async () => {
 const f = await fixture();
 try {
  await assert.rejects(f.call('selectVariant', { messageId: f.first.id, variantId: f.alternate.id }), { code: 'invalid-request' });
  const removed = await f.sessions.rollbackTo(f.session.id, f.session.revision, f.last.id);
  assert.deepEqual(removed.variables, { score: 10, nested: { a: 1, b: 2 } });
  const selected = await f.call('selectVariant', { messageId: f.first.id, variantId: f.alternate.id });
  assert.equal(selected.snapshot.messages[0].activeCandidateIndex, 1);
  assert.deepEqual(selected.snapshot.variables, { score: 99 });
  await f.call('replaceVariables', { scope: 'message', messageId: f.first.id, candidateId: f.first.selectedCandidateId, variables: { historical: true } });
  assert.deepEqual((await f.call('getSnapshot')).snapshot.variables, { score: 99 });
 } finally { await f.close(); }
});

test('first greeting previews EJS against declared stat_data initialized from its selected worldbook', async () => {
 const f = await fixture();
 try {
  const imported = await f.assets.importAsset('character', new TextEncoder().encode(JSON.stringify({ name: 'Greeting', first_mes: "HP <%- getvar('stat_data').hp %>", extensions: { dsh_airp: { state: { formatVersion: 1, schema: { type: 'object', properties: { stat_data: { type: 'object', properties: { hp: { type: 'number' } }, required: ['hp'], additionalProperties: false } }, required: ['stat_data'], additionalProperties: false } } } }, character_book: { name: 'Greeting Init', entries: [{ id: 0, keys: [], comment: '[InitialVariables]', content: '{"stat_data":{"hp":10}}', enabled: true }] } })), 'json');
  const character = imported.assets.find(asset => asset.kind === 'character')!;
  const created = await f.sessions.createSession({ characterId: character.id });
  assert.equal(created.messages[0].candidates[0].text, 'HP 10');
  assert.deepEqual(created.variables.stat_data, { hp: 10 });
  assert.deepEqual(created.runtime?.messages[0].variables.stat_data, { hp: 10 });
 } finally { await f.close(); }
});

test('first greeting resolves requested preset and global initialization worldbooks', async () => {
 const f = await fixture();
 try {
  const makeBook = async (name: string, content: string) => (await f.assets.importAsset('worldbook', new TextEncoder().encode(JSON.stringify({ name, entries: [{ uid: 0, comment: '[InitialVariables]', content }] })), 'json')).assets[0];
  const presetBook = await makeBook('Preset Init', '{"stat_data":{"mp":3}}'), globalBook = await makeBook('Global Init', '{"stat_data":{"def":2}}');
  const preset = await f.assets.duplicate('preset', f.storage.getSettings().data.defaultPresetId!);
  preset.bindings.auxiliaryWorldbookIds = [presetBook.id];
  await f.storage.saveAsset(preset.id, preset.revision, preset.contentHash, preset.name, { data: preset.data, bindings: preset.bindings });
  const settings = f.storage.getSettings(); settings.data.globalWorldbookIds = [globalBook.id];
  await f.storage.saveSettings(settings.revision, settings.contentHash, settings.data);
  const character = (await f.assets.importAsset('character', new TextEncoder().encode(JSON.stringify({ name: 'Greeting Sources', first_mes: "MP <%- getvar('stat_data').mp %> DEF <%- getvar('stat_data').def %>", extensions: { dsh_airp: { state: { formatVersion: 1, schema: { type: 'object', properties: { stat_data: { type: 'object', properties: { mp: { type: 'number' }, def: { type: 'number' } }, required: ['mp', 'def'], additionalProperties: false } }, required: ['stat_data'], additionalProperties: false } } } } })), 'json')).assets[0];
  const created = await f.sessions.createSession({ characterId: character.id, presetId: preset.id });
  assert.equal(created.messages[0].candidates[0].text, 'MP 3 DEF 2');
  assert.deepEqual(created.variables.stat_data, { mp: 3, def: 2 });
  assert.deepEqual(created.worldbooks.map(book => book.id), [presetBook.id, globalBook.id]);
  assert.equal(f.storage.getSettings().data.defaultPresetId, preset.id);
 } finally { await f.close(); }
});

test('greeting resource conflicts commit neither a session nor template globals', async () => {
 const f = await fixture();
 try {
  const imported = await f.assets.importAsset('character', new TextEncoder().encode(JSON.stringify({ name: 'Greeting Race', first_mes: '<% setvar("greetingEffect",1,{scope:"global"}) %>ready', extensions: { dsh_airp: { state: { formatVersion: 1, schema: { type: 'object', properties: {}, required: [], additionalProperties: false }, initialValues: {} } } }, character_book: { name: 'Racing Init', entries: [{ id: 0, keys: [], comment: '[InitialVariables]', content: '{"stat_data":{"hp":10}}', enabled: true }] } })), 'json');
  const character = imported.assets.find(asset => asset.kind === 'character')!, book = imported.assets.find(asset => asset.kind === 'worldbook')!;
  const beforeSessions = f.storage.listSessions(), beforeGlobals = f.storage.getGlobals(), beforeSettings = f.storage.getSettings(), run = f.runner.run.bind(f.runner);
  f.runner.run = async <T>(op: Parameters<CompatRunner['run']>[0], input: unknown, stamp: Parameters<CompatRunner['run']>[2], signal?: AbortSignal): Promise<T> => {
   const result = await run<T>(op, input, stamp, signal);
   if (op === 'process') await f.storage.saveAsset(book.id, book.revision, book.contentHash, 'Modified during greeting', { data: book.data, bindings: book.bindings });
   return result;
  };
  await assert.rejects(f.sessions.createSession({ characterId: character.id }), { code: 'revision-conflict' });
  assert.deepEqual(f.storage.listSessions(), beforeSessions);
  assert.deepEqual(f.storage.getGlobals(), beforeGlobals);
  assert.deepEqual(f.storage.getSettings(), beforeSettings);
 } finally { await f.close(); }
});


test('initial session pages stay recent while Tavern message reads retrieve full history', async () => {
 const f = await fixture();
 try {
  for (let position = 2; position < 101; position++) {
   const record = message(`reply ${position}`, { score: position }); record.sessionId = f.session.id; record.position = position;
   f.storage.insertMessage(f.session.id, record);
  }
  const recent = await f.sessions.getSession(f.session.id);
  assert.equal(recent.messages.length, 50);
  assert.equal(recent.messages[0].position, 51);
  const full = await f.call('getChatMessages');
  assert.equal(Array.isArray(full.result) ? full.result.length : 0, 101);
  assert.equal(full.snapshot.messages[0].message_id, 0);
  const head = await f.call('getSnapshot', { paged: true });
  assert.equal(head.result, undefined);
  assert.equal(head.historyBefore, 51);
  assert.equal(head.snapshot.messages.length, 50);
  const middle = await readRuntimeHistoryPage(f.storage, { sessionId: f.session.id, expectedRevision: head.snapshot.revision, beforePosition: head.historyBefore! });
  assert.equal(middle.historyBefore, 1);
  const oldest = await readRuntimeHistoryPage(f.storage, { sessionId: f.session.id, expectedRevision: head.snapshot.revision, beforePosition: middle.historyBefore! });
  assert.equal(oldest.historyBefore, undefined);
  assert.deepEqual([...oldest.messages, ...middle.messages, ...head.snapshot.messages], full.snapshot.messages);
  await assert.rejects(readRuntimeHistoryPage(f.storage, { sessionId: f.session.id, expectedRevision: head.snapshot.revision - 1, beforePosition: 51 }), { code: 'revision-conflict' });
 } finally { await f.close(); }
});

test('runtime reads and writes keep complete iframe history while ordinary views stay paged', async () => {
 const f = await fixture();
 try {
  for (let position = 2; position < 101; position++) { const record = message(`reply ${position}`, { score: position }); record.sessionId = f.session.id; record.position = position; f.storage.insertMessage(f.session.id, record); }
  assert.equal((await f.sessions.getSession(f.session.id)).messages.length, 50);
  assert.equal((await f.call('getChatMessages')).snapshot.messages.length, 101);
  assert.equal((await f.call('getWorldbooks')).snapshot.messages.length, 101);
  assert.equal((await f.call('replaceVariables', { scope: 'local', variables: { score: 500 } })).snapshot.messages.length, 101);
  assert.equal((await f.call('getVariables', { scope: 'local' })).snapshot.messages.length, 101);
 } finally { await f.close(); }
});

test('body edits reject inactive candidate IDs while snapshot edits still target them', async () => {
 const f = await fixture();
 try {
  const before = f.storage.getMessage(f.session.id, f.first.id);
  await assert.rejects(f.call('editMessage', { messageId: f.first.id, candidateId: f.alternate.id, text: 'claimed inactive edit' }), { code: 'invalid-request' });
  assert.deepEqual(f.storage.getMessage(f.session.id, f.first.id), before);
  const changed = await f.call('replaceVariables', { scope: 'message', messageId: f.first.id, candidateId: f.alternate.id, variables: { score: 555 } });
  assert.deepEqual(changed.snapshot.messages[0].candidates[1].stateAfter.values, { score: 555 });
  assert.equal(changed.snapshot.messages[0].activeCandidateId, f.first.selectedCandidateId);
 } finally { await f.close(); }
});

test('variable RPC returns committed state and binds user identity at the host boundary', async () => {
 const f = await fixture();
 try {
  const handlers = new Map<string, (request: Request) => Promise<Response>>();
  const ctx = { connection: { fetch: { register: (entry: { path: string; fetch: (request: Request) => Promise<Response> }) => { handlers.set(entry.path, entry.fetch); return async () => {}; } } } };
  const routes = new Routes(ctx as never, f.storage, f.assets, f.sessions, null as never, { sync: async () => {}, syncVariables: async () => [] } as never); routes.register();
  const call = async (input: unknown) => { const response = await handlers.get('/api/airp/rpc')!(new Request('http://test/api/airp/rpc', { method: 'POST', body: JSON.stringify(input) })); return { status: response.status, body: await response.json() as any }; };
  const read = await call({ op: 'variables.get', sessionId: f.session.id, target: { type: 'session' } });
  assert.equal(read.status, 200); assert.equal(read.body.value.source.messageId, f.last.id);
  const request = { op: 'variables.update', sessionId: f.session.id, target: { type: 'session' }, expectedRevision: read.body.value.revision, operations: [{ op: 'add', path: 'score', value: 1 }] };
  const denied = await call({ ...request, actor: 'initialization', requestId: randomUUID() });
  assert.equal(denied.status, 400);
  const result = await call(request);
  assert.equal(result.status, 200); assert.deepEqual(result.body.value.values, { score: 31 });
  assert.equal(f.storage.getMessage(f.session.id, f.last.id).candidates[0].stateAfter.values.score, 31);
  const paths = await call({ op: 'variables.get', sessionId: f.session.id, target: { type: 'session' }, paths: ['score', 'missing'] });
  assert.equal(paths.body.value.kind, 'paths'); assert.equal('values' in paths.body.value, false);
  assert.deepEqual(paths.body.value.entries, [{ path: 'score', found: true, value: 31, schema: { type: 'number' } }, { path: 'missing', found: false }]);
  const delta=await call({...request,expectedRevision:result.body.value.revision,responseMode:'delta'});
  assert.equal(delta.status,200);assert.equal(delta.body.value.kind,'delta');assert.equal(Object.hasOwn(delta.body.value,'values'),false);assert.deepEqual(delta.body.value.baseRevision,result.body.value.revision);assert.deepEqual(delta.body.value.patches,[{op:'set',path:['values','score'],value:32}]);
 } finally { await f.close(); }
});

test('iframe variable replacements delegate schema validation and leave illegal drafts unsaved', async () => {
 const f = await fixture();
 try {
  const before = f.storage.getMessage(f.session.id, f.last.id);
  await assert.rejects(f.call('replaceVariables', { scope: 'local', variables: { score: 'illegal' } }), /number/);
  assert.deepEqual(f.storage.getMessage(f.session.id, f.last.id), before);
 } finally { await f.close(); }
});

for (const scope of ['session', 'global'] as const) test(`public ${scope} subscription receives durable writes without an editor update`, async () => {
 const f = await fixture(), originalFetch = globalThis.fetch;
 const handlers = new Map<string, (request: Request) => Promise<Response>>(), published: any[] = [];
 const ctx = { connection: { fetch: { register: (entry: { path: string; fetch: (request: Request) => Promise<Response> }) => { handlers.set(entry.path, entry.fetch); return async () => {}; } } } };
 const native = { syncVariables: async (sessionId?: string) => { published.push({ sessionId, globals: f.storage.getGlobals(), message: f.storage.getMessage(f.session.id, f.last.id) }); return []; }, sync: async () => {} };
 const routes = new Routes(ctx as never, f.storage, f.assets, f.sessions, null as never, native as never); routes.register();
 globalThis.fetch = async (_url, init) => handlers.get('/api/airp/rpc')!(new Request('http://test/api/airp/rpc', init));
 const controller = new Controller(async id => id, async () => {}, () => false), events: any[] = [];
 let unsubscribe = () => {};
 const flush = async () => { for (let turn = 0; turn < 10; turn++) await new Promise(resolve => setImmediate(resolve)); };
 try {
  if (scope === 'session') await controller.select(f.session.id);
  const query = scope === 'session' ? { sessionId: f.session.id, target: { type: 'session' as const } } : { target: { type: 'global' as const } };
  if (scope === 'global') f.storage.saveGlobals(1, { score: 1 });
  const initial = await getVariables(query);
  unsubscribe = subscribeVariables(controller, query, event => { events.push(event); });
  await flush(); assert.equal(events.length, 1);
  const result = await updateVariables(query, [{ op: 'add', path: 'score', value: 1 }], initial.revision);
  await flush();
  assert.equal(events.length, 2);
  assert.equal(events[1].type,'delta');assert.deepEqual(events[1].delta.revision,result.revision);assert.deepEqual(events[1].delta.patches,[{op:'set',path:['values','score'],value:scope==='session'?31:2}]);
  assert.equal(published.length, 1);
  assert.equal(published[0].sessionId, scope === 'session' ? f.session.id : undefined);
  if (scope === 'global') { assert.equal(controller.snapshot().current, null); assert.deepEqual(published[0].globals.values, { score: 2 }); }
  else { assert.equal(controller.snapshot().current!.variables.score, 30); assert.equal(published[0].message.candidates[0].stateAfter.values.score, 31); }
  const replacement = await replaceVariables(query, { score: 7 }, result.revision); await flush();
  assert.equal(events.length, 3);assert.equal(events[2].type,'delta');assert.deepEqual(events[2].delta.revision,replacement.revision);assert.deepEqual(events[2].delta.patches,[{op:'set',path:['values','score'],value:7}]);
  assert.equal(published.length, 2);
  const failed = await updateVariables(query, [{ op: 'add', path: 'missing', value: 1 }], replacement.revision); await flush();
  assert.equal(failed.succeeded.length, 0); assert.equal(events.length, 3); assert.equal(published.length, 2);
  unsubscribe();
  await replaceVariables(query, { score: 8 }, replacement.revision); await flush();
  assert.equal(events.length, 3);
 } finally { unsubscribe(); globalThis.fetch = originalFetch; await f.close(); }
});

for (const scope of ['session', 'global'] as const) test(`public ${scope} write remains acknowledged when native history publication fails`, async () => {
 const f = await fixture(), originalFetch = globalThis.fetch;
 const handlers = new Map<string, (request: Request) => Promise<Response>>(), flushed: string[] = [];
 const other = f.storage.createSession(sessionData(f.storage.getSession(f.session.id))), healthy = message('healthy story', { score: 8 });
 healthy.sessionId = other.id; f.storage.insertMessage(other.id, healthy);
 const nativeEvents: any[] = [{ type: 'system/message', seq: SessionSeq(0), time: 1, data: { turn: 1, step: 1, message: createSystemMessage('native system') }, surfaceOp: 'append' }, { type: 'session/end-seed', seq: SessionSeq(1), time: 1, data: {} }];
 const real = testSession(SessionId(other.id), nativeEvents, { version: 4, id: SessionId(other.id), createdAt: 1, isSeeded: false, agentPreset: 'dsh-airp' });
 const nativeSession = { id: real.id, header: real.header, get seq() { return real.seq; }, append(type: never, data: never, ...options: never[]) { const event = (real.append as Function)(type, data, ...options); nativeEvents.push(snapshotSessionEvent(event)); return event; } };
 const ctx = {
  connection: { fetch: { register: (entry: { path: string; fetch: (request: Request) => Promise<Response> }) => { handlers.set(entry.path, entry.fetch); return async () => {}; } } },
  sessions: { get: (id: string) => id === f.session.id ? { id } : id === other.id ? nativeSession : undefined, flush: async (session: { id: string }) => { flushed.push(session.id); } },
  sessionQuery: { readSession: async (id: string) => { if (id === f.session.id) throw Error('native history unavailable'); return { events: nativeEvents }; } },
 };
 const native = new HostNativeBridge(ctx as never, f.storage, f.sessions, null as never);
 const routes = new Routes(ctx as never, f.storage, f.assets, f.sessions, null as never, native); routes.register();
 globalThis.fetch = async (_url, init) => handlers.get('/api/airp/rpc')!(new Request('http://test/api/airp/rpc', init));
 const controller = new Controller(async id => id, async () => {}, () => false), events: any[] = [];
 const query = scope === 'session' ? { sessionId: f.session.id, target: { type: 'session' as const } } : { target: { type: 'global' as const } };
 let unsubscribe = () => {};
 const flush = async () => { for (let turn = 0; turn < 10; turn++) await new Promise(resolve => setImmediate(resolve)); };
 try {
  if (scope === 'session') await controller.select(f.session.id);
  else f.storage.saveGlobals(1, { score: 1 });
  const initial = await getVariables(query);
  unsubscribe = subscribeVariables(controller, query, event => { events.push(event); }); await flush();
  const result = await updateVariables(query, [{ op: 'add', path: 'score', value: 1 }], initial.revision);
  assert.deepEqual(result.values, scope === 'session' ? { score: 31 } : { score: 2 });
  assert.ok(result.warnings?.some(warning => warning.includes('native history unavailable') && warning.includes(f.session.id)));
   if (scope === 'global') {
   assert.deepEqual(f.storage.getGlobals(), { revision: 3, values: { score: 2 } });
   assert.ok(flushed.includes(other.id));
   const markers = nativeEvents.flatMap(event => event.type === 'user/message' && event.data.content[0]?.type === 'text' ? [JSON.parse(event.data.content[0].text)] : []);
   assert.ok(markers.some(marker => marker.messageId === healthy.id && !marker.deleted));
   assert.equal(markers.findLast(marker => marker.type === 'dsh-airp/revision' && marker.sessionId === other.id)?.globalsRevision, 3);
  } else assert.equal(f.storage.getMessage(f.session.id, f.last.id).candidates[0].stateAfter.values.score, 31);
  await flush();
  assert.equal(events.length, 2);assert.equal(events[1].type,'delta');assert.deepEqual(events[1].delta.revision,result.revision);assert.deepEqual(events[1].delta.patches,[{op:'set',path:['values','score'],value:scope==='session'?31:2}]);
  assert.ok(controller.notices.snapshot().details.some(detail => detail.includes('native history unavailable')));
  assert.equal(controller.notices.snapshot().notice?.reload, true);
  assert.match(controller.notices.snapshot().notice!.text, /变量已保存/);
  const replaced = await replaceVariables(query, { score: 7 }, result.revision); await flush();
  assert.deepEqual(replaced.values, { score: 7 }); assert.ok(replaced.warnings?.some(warning => warning.includes('native history unavailable')));
  assert.equal(events.length, 3);assert.equal(events[2].type,'delta');assert.deepEqual(events[2].delta.revision,replaced.revision);
  await assert.rejects(updateVariables(query, [{ op: 'add', path: 'score', value: 1 }], initial.revision));
  const afterRetry = await getVariables(query);
  assert.equal(afterRetry.kind, 'all'); if (afterRetry.kind === 'all') assert.deepEqual(afterRetry.values, { score: 7 });
 } finally { unsubscribe(); globalThis.fetch = originalFetch; await f.close(); }
});

test('runtime transports source, message revision, schema and global resource dictionaries without rewriting sessions',async()=>{
 const f=await fixture();try {
  const original=f.storage.getSession(f.session.id),preset=f.storage.getAsset(f.storage.getSettings().data.defaultPresetId!,'preset');
  preset.data.extensions={tavern_helper:{variables:{live:1},scripts:[{id:'keep'}]}};
  await f.storage.saveAsset(preset.id,preset.revision,preset.contentHash,preset.name,{data:preset.data,bindings:preset.bindings});
  const {snapshot}=await f.call('getSnapshot');
  assert.deepEqual(snapshot.variableSource,{type:'message',messageId:f.last.id,candidateId:f.last.selectedCandidateId});
  assert.equal(snapshot.messages[0].revision,f.first.revision);assert.deepEqual(snapshot.variableSchema,original.variableDefinition.schema);
  const dictionary=snapshot.resourceVariables.preset;
  assert.deepEqual(dictionary.values,{live:1});assert.equal(dictionary.contentHash,f.storage.getAsset(preset.id).contentHash);
  const response=await f.call('replaceResourceVariables',{type:'preset',id:dictionary.id,expectedRevision:dictionary.revision,expectedContentHash:dictionary.contentHash,values:{live:2}});
  assert.deepEqual((response.result as JsonObject).values,{live:2});
  assert.deepEqual(f.storage.getSession(f.session.id),original);assert.deepEqual(f.storage.getMessage(f.session.id,f.last.id),f.last);
  assert.deepEqual((f.storage.getAsset(preset.id).data.extensions as JsonObject).tavern_helper,{variables:{live:2},scripts:[{id:'keep'}]});
  await assert.rejects(f.call('replaceResourceVariables',{type:'preset',id:dictionary.id,expectedRevision:dictionary.revision,expectedContentHash:dictionary.contentHash,values:{lost:true}}),{code:'revision-conflict'});
 }finally{await f.close();}
});
test('native whole-object replacement is atomic, respects snapshot freeze, and globals remain independent',async()=>{
 const f=await fixture();try {
  const context={actor:'user' as const,sessionId:f.session.id},target={type:'session' as const},read=await f.sessions.variables.read(context,{target});
  const invalid=await f.sessions.variables.replace(context,{target,expectedRevision:read.revision,values:{score:'invalid'}});
  assert.equal(invalid.failed.length,1);assert.equal(f.storage.getMessage(f.session.id,f.last.id).role,'assistant');assert.deepEqual((await f.sessions.variables.read(context,{target})),read);
  const current=f.storage.getSession(f.session.id);f.storage.saveSession(current.id,current.revision,{...current,activeAttemptId:randomUUID()},{allowActiveAttempt:true});
  await assert.rejects(f.sessions.variables.replace(context,{target,expectedRevision:read.revision,values:{score:5}}));
  const global=await f.sessions.variables.read(context,{target:{type:'global'}});
  const saved=await f.sessions.variables.replace(context,{target:{type:'global'},expectedRevision:global.revision,values:{arbitrary:[1]}});assert.equal(saved.failed.length,0);
 }finally{await f.close();}
});

test('resource dictionary saves acknowledge canonical values and file CAS when post-save history refresh fails',async t=>{
 for(const type of ['preset','character'] as const){
  const f=await fixture();try {
   const {snapshot}=await f.call('getSnapshot'),before=snapshot.resourceVariables[type];
   const originalRead=f.storage.readSnapshot.bind(f.storage);let reads=0;
   t.mock.method(f.storage,'readSnapshot',async(...args:Parameters<Storage['readSnapshot']>)=>{if(++reads===2)throw new Error('post-save snapshot refresh failed');return originalRead(...args);});
   const response=await f.call('replaceResourceVariables',{type,id:before.id,expectedRevision:before.revision,expectedContentHash:before.contentHash,values:{saved:{n:2}}});
   const saved=f.storage.getAsset(before.id!),ack=response.result as JsonObject;
   assert.deepEqual(ack.values,{saved:{n:2}});assert.equal(ack.id,before.id);assert.equal(ack.revision,saved.revision);assert.equal(ack.contentHash,saved.contentHash);assert.notEqual(ack.contentHash,before.contentHash);
   assert.match((ack.warnings as string[]).join(' '),/post-save snapshot refresh failed/);
   assert.deepEqual(response.snapshot.resourceVariables[type].values,{saved:{n:2}});
   assert.deepEqual(f.storage.getSession(f.session.id),f.session);assert.deepEqual(f.storage.getMessage(f.session.id,f.last.id),f.last);
   const again=await f.call('replaceResourceVariables',{type,id:ack.id,expectedRevision:ack.revision,expectedContentHash:ack.contentHash,values:{saved:{n:3}}});
   assert.deepEqual((again.result as JsonObject).values,{saved:{n:3}});
  }finally{await f.close();}
 }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { Storage } from '../src/host/storage/storage.js';
import { AssetService, emptyBindings } from '../src/host/assets/assets.js';
import { exportCharacter, normalizeCharacter, parseCharacter } from '../src/compat/luker/formats.js';
import { jsonObject, validateAssetData, validateAttempt } from '../src/shared/core/model.js';
import type { Attempt, JsonObject, Session } from '../src/shared/core/model.js';
import { sessionData } from './helpers/session-data.js';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-airp-storage-')); const storage = await Storage.open(root); const assets = new AssetService(storage); await assets.ensureDefaults();
  const character = await assets.saveAsset({ kind: 'character', name: 'Mira', data: { data: normalizeCharacter({ name: 'Mira', description: '港口守望者' }), bindings: emptyBindings() } });
  const session = storage.createSession({ metadata: { title: 'Harbor', worldbookIds: [], legacy: {} }, characterId: character.id, model: { provider: 'deepseek-official', model: 'deepseek-chat' }, createdAt: 1, variableDefinition: { formatVersion: 1, schema: { type: 'object', properties: {}, required: [], additionalProperties: false } }, initialization: { sharedSource: 'empty', sharedState: { values: {} }, openings: [], openingId: null, stamp: { nowMs: 1, randomSeed: 'fixture' } } });
  return { root, storage, assets, character, session, dispose: async () => { storage.close(); await rm(root, { recursive: true, force: true }); } };
}
async function attemptFor(storage: Storage, session: Session): Promise<Attempt> {
  const snapshot = await storage.readSnapshot(session.id);
  return { id: randomUUID(), sessionId: session.id, status: 'running', ...{ action: 'normal', input: 'hello', view: { isMobile: false, firstDisplayedMessageId: null, inputText: 'hello' }, targetMessageId: null, targetVariantId: null, baseRevision: session.revision, startedRevision: session.revision + 1, preparedChatML: [{ role: 'user', content: 'hello' }], preparedMessages: [], effectiveCallConfig: { provider: 'deepseek-official', model: 'deepseek-chat', contextTokens: 4095, unsupported: [] }, workingState: { values: { prepared: true }, worldInfoTiming: {} }, resources: snapshot.resources, revisions: snapshot.revisions, stamp: { nowMs: 10, randomSeed: 'fixed' }, tokenCounts: { total: 10 }, activatedWorldInfo: [], warnings: [], rawReply: null, partial: '', reasoning: '', usage: null, finish: null, error: null, createdAt: 10, completedAt: null } };
}
function start(storage: Storage, session: Session, attempt: Attempt): Session {
  return storage.transaction(() => { session.activeAttemptId = attempt.id; const saved = storage.saveSession(session.id, session.revision, session, { allowActiveAttempt: true }); storage.createAttempt(attempt); return saved; });
}

test('candidate edits preserve sibling rows and state/body roll back together', async () => {
 const f = await fixture(), db = new DatabaseSync(join(f.root, 'airp.sqlite'));
 try {
  const message = assistant(0, f.session.id), alternate = { ...message.candidates[0], id: randomUUID(), text: 'untouched', stateAfter: { values: { count: 2 } } };
  message.candidates.push(alternate); f.storage.insertMessage(f.session.id, message);
  db.exec('CREATE TABLE candidate_writes(id TEXT); CREATE TRIGGER observe_candidate_rows AFTER UPDATE ON candidates BEGIN INSERT INTO candidate_writes VALUES(new.id); END;');
  const before = db.prepare('SELECT * FROM candidates WHERE id=?').get(alternate.id);
  message.candidates[0].text = 'edited'; message.candidates[0].stateAfter = { values: { count: 9 }, mvu: { display_data: { count: 'nine' } } };
  assert.throws(() => f.storage.transaction(() => { f.storage.saveMessage(f.session.id, message.revision, message); throw Error('rollback'); }), { code: 'storage-error' });
  assert.equal(f.storage.getMessage(f.session.id, message.id).candidates[0].text, 'reply 0');
  f.storage.saveMessage(f.session.id, message.revision, message);
  assert.deepEqual(db.prepare('SELECT id FROM candidate_writes').all().map(row => row.id), [message.candidates[0].id]);
  assert.deepEqual(db.prepare('SELECT * FROM candidates WHERE id=?').get(alternate.id), before);
  const reordered = f.storage.getMessage(f.session.id, message.id);
  reordered.candidates.reverse();
  assert.throws(() => f.storage.saveMessage(f.session.id, reordered.revision, reordered), { code: 'invalid-request' });
  const reopened = await Storage.open(f.root);
  try { assert.deepEqual(reopened.getMessage(f.session.id, message.id).candidates[0].stateAfter, message.candidates[0].stateAfter); } finally { reopened.close(); }
 } finally { db.close(); await f.dispose(); }
});
test('candidate state CAS does not read sibling JSON or rewrite bodies and timing', async () => {
 const f = await fixture(), db = new DatabaseSync(join(f.root, 'airp.sqlite'));
 try {
  const message = assistant(0, f.session.id), target = message.candidates[0], sibling = { ...target, id: randomUUID(), text: 'sibling', stateAfter: { values: { count: 2 } } };
  message.candidates.push(sibling); f.storage.insertMessage(f.session.id, message);
  db.prepare('UPDATE candidates SET body_json=?,state_json=? WHERE id=?').run('unreadable body', 'unreadable state', sibling.id);
  const siblingBefore = db.prepare('SELECT * FROM candidates WHERE id=?').get(sibling.id), targetBefore = db.prepare('SELECT body_json,world_info_timing_json FROM candidates WHERE id=?').get(target.id), sessionBefore = f.storage.getSession(f.session.id);
  db.exec(`CREATE TABLE state_writes(id TEXT);
   CREATE TRIGGER observe_state_rows AFTER UPDATE ON candidates BEGIN INSERT INTO state_writes VALUES(new.id); END;
   CREATE TRIGGER forbid_body_rewrite BEFORE UPDATE OF body_json,world_info_timing_json ON candidates BEGIN SELECT RAISE(ABORT,'candidate body/timing rewrite'); END;`);
  const state = { values: { count: 9 }, mvu: { display_data: { count: 'nine' } } };
  assert.throws(() => f.storage.transaction(() => { f.storage.saveCandidateState(f.session.id, message.id, target.id, 1, state); throw Error('rollback'); }), { code: 'storage-error' });
  assert.equal(f.storage.getSession(f.session.id).revision, sessionBefore.revision);
  assert.deepEqual(JSON.parse(String(db.prepare('SELECT state_json FROM candidates WHERE id=?').get(target.id)!.state_json)), { values: { count: 0 } });
  assert.deepEqual(f.storage.saveCandidateState(f.session.id, message.id, target.id, 1, state), { state, messageRevision: 2 });
  assert.deepEqual(db.prepare('SELECT id FROM state_writes').all().map(row => row.id), [target.id]);
  assert.deepEqual(db.prepare('SELECT * FROM candidates WHERE id=?').get(sibling.id), siblingBefore);
  assert.deepEqual(db.prepare('SELECT body_json,world_info_timing_json FROM candidates WHERE id=?').get(target.id), targetBefore);
  assert.equal(f.storage.getSession(f.session.id).revision, sessionBefore.revision + 1);
  assert.throws(() => f.storage.saveCandidateState(f.session.id, message.id, target.id, 1, state), { code: 'revision-conflict', actualRevision: 2 });
  assert.throws(() => f.storage.saveCandidateState(f.session.id, message.id, randomUUID(), 2, state), { code: 'not-found' });
  const user = { id: randomUUID(), sessionId: f.session.id, revision: 1, position: 1, role: 'user' as const, speaker: 'User', text: 'hello', extra: {} };
  f.storage.insertMessage(f.session.id, user);
  assert.throws(() => f.storage.saveCandidateState(f.session.id, user.id, target.id, 1, state), { code: 'invalid-request' });
  const other = assistant(2, f.session.id); f.storage.insertMessage(f.session.id, other);
  assert.throws(() => f.storage.saveCandidateState(f.session.id, message.id, other.candidates[0].id, 2, state), { code: 'not-found' });
  const active = f.storage.getSession(f.session.id); active.activeAttemptId = randomUUID();
  f.storage.saveSession(active.id, active.revision, active, { allowActiveAttempt: true });
  assert.throws(() => f.storage.saveCandidateState(f.session.id, message.id, target.id, 2, state), { code: 'busy' });
 } finally { db.close(); await f.dispose(); }
});
test('variable checkpoints leave request data untouched and preserve CAS across restart', async () => {
 const f = await fixture(), db = new DatabaseSync(join(f.root, 'airp.sqlite'));
 try {
  const attempt = await attemptFor(f.storage, f.session), running = start(f.storage, f.session, attempt);
  db.exec('CREATE TABLE request_writes(id TEXT); CREATE TRIGGER observe_requests AFTER UPDATE OF request_json ON attempts BEGIN INSERT INTO request_writes VALUES(new.id); END;');
  const request = db.prepare('SELECT request_json FROM attempts WHERE id=?').get(attempt.id)!.request_json;
  const checkpoint = { workingState: { values: { prepared: true, count: 2 }, worldInfoTiming: {} }, variableSuccessCount: 1, execution: { acknowledged: true } };
  f.storage.saveAttemptCheckpoint(running.id, attempt.id, running.revision, checkpoint);
  const accepted = f.storage.getAttempt(running.id, attempt.id)!; accepted.partial = 'accepted body'; f.storage.saveAttempt(accepted);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM request_writes').get()!.count, 0);
  assert.equal(db.prepare('SELECT request_json FROM attempts WHERE id=?').get(attempt.id)!.request_json, request);
  assert.throws(() => f.storage.saveAttemptCheckpoint(running.id, attempt.id, running.revision + 1, checkpoint), { code: 'revision-conflict' });
  const reopened = await Storage.open(f.root);
  try { assert.deepEqual(reopened.getAttempt(running.id, attempt.id)!.workingState, checkpoint.workingState); } finally { reopened.close(); }
 } finally { db.close(); await f.dispose(); }
});
test('old database versions and removed generation action records are rejected without conversion', async () => {
 const f = await fixture(), db = new DatabaseSync(join(f.root, 'airp.sqlite'));
 try {
  for (const version of [3, 4, 5]) {
   db.exec(`PRAGMA user_version = ${version}`);
   const before = await readFile(join(f.root, 'airp.sqlite'));
   await assert.rejects(Storage.open(f.root), { code: 'storage-error', message: new RegExp(`不支持数据库版本 ${version}`) });
   assert.deepEqual(await readFile(join(f.root, 'airp.sqlite')), before);
  }
  db.exec('PRAGMA user_version = 6');
  const attempt = await attemptFor(f.storage, f.session);
  for (const action of ['swipe', 'continue', 'impersonate']) assert.throws(() => validateAttempt({ ...attempt, action }), { code: 'invalid-request' });
 } finally { db.close(); await f.dispose(); }
});

test('a fresh chat database reuses existing resource files and global settings', async () => {
 const f = await fixture();
 let fresh: Storage | undefined;
 try {
  const settings = f.storage.getSettings();
  f.storage.close();
  await rm(join(f.root, 'airp.sqlite'));
  fresh = await Storage.open(f.root);
  assert.deepEqual(fresh.listSessions(), []);
  assert.deepEqual(fresh.getAsset(f.character.id), f.character);
  assert.deepEqual(fresh.getSettings(), settings);
 } finally { fresh?.close(); await f.dispose(); }
});
test('same revision has one winner across two SQLite connections and stale snapshots reject', async () => {
  const f = await fixture(); const second = await Storage.open(f.root);
  try {
    const snapshot = await f.storage.readSnapshot(f.session.id);
    f.storage.mutateSession(f.session.id, f.session.revision, data => { data.metadata.title = 'winner'; });
    assert.throws(() => second.mutateSession(f.session.id, f.session.revision, data => { data.metadata.title = 'loser'; }), { code: 'revision-conflict', actualRevision: 2 });
    assert.equal(second.getSession(f.session.id).metadata.title, 'winner');
    assert.throws(() => f.storage.transaction(() => f.storage.assertRevisions(snapshot.revisions, f.session.id)), { code: 'revision-conflict' });
    const fresh = await f.storage.readSnapshot(f.session.id); const char = f.storage.getAsset(f.character.id); await f.storage.saveAsset(char.id, char.revision, char.contentHash, 'renamed', { data: char.data, bindings: char.bindings });
    assert.throws(() => f.storage.transaction(() => f.storage.assertRevisions(fresh.revisions, f.session.id)), { code: 'revision-conflict' });
    assert.equal((await stat(f.root)).mode & 0o777, 0o700); assert.equal((await stat(join(f.root, 'airp.sqlite'))).mode & 0o777, 0o600);
  } finally { second.close(); await f.dispose(); }
});

test('globals, active session and prepared attempt commit or roll back as a unit', async () => {
  const f = await fixture();
  try {
    const attempt = await attemptFor(f.storage, f.session);
    assert.throws(() => f.storage.transaction(() => { start(f.storage, f.session, attempt); f.storage.saveGlobals(1, { counter: 1 }); throw new Error('injected write failure'); }), { code: 'storage-error' });
    assert.equal(f.storage.getSession(f.session.id).revision, 1); assert.equal(f.storage.getSession(f.session.id).activeAttemptId, null); assert.equal(f.storage.findAttempt(attempt.id), null); assert.deepEqual(f.storage.getGlobals(), { revision: 1, values: {} });
    const running = f.storage.transaction(() => { const saved = start(f.storage, f.storage.getSession(f.session.id), attempt); f.storage.saveGlobals(1, { counter: 1 }); return saved; });
    assert.equal(f.storage.getAttempt(f.session.id)?.status, 'running'); assert.deepEqual(f.storage.getGlobals().values, { counter: 1 });
    assert.throws(() => f.storage.mutateSession(running.id, running.revision, data => { data.messages = []; }), { code: 'busy' });
    assert.throws(() => f.storage.deleteSession(running.id, running.revision), { code: 'busy' });
    assert.throws(() => start(f.storage, running, attempt), { code: 'request-id-conflict' });
  } finally { await f.dispose(); }
});

test('embedded books import, names do not overwrite, referenced deletion unbinds without deleting chats', async () => {
  const f = await fixture();
  try {
    const history = [assistant(0, f.session.id), { id: randomUUID(), sessionId: f.session.id, position: 1, revision: 1, role: 'user' as const, speaker: 'User', text: 'preserved input', extra: {} }];
    for (const message of history) f.storage.insertMessage(f.session.id, message, { touchSession: false });
    const bytes = new TextEncoder().encode(JSON.stringify({ name: 'Mira', character_book: { name: 'Harbor', entries: [{ id: 0, keys: ['breakwater'], content: 'blue', enabled: true, extensions: { vendor: 12 } }] } }));
    const first = await f.assets.importAsset('character', bytes, 'json'); const second = await f.assets.importAsset('character', bytes, 'json');
    assert.deepEqual(first.assets.map(asset => asset.name), ['Harbor', 'Mira (2)']); assert.deepEqual(second.assets.map(asset => asset.name), ['Harbor (2)', 'Mira (3)']);
    const card = first.assets.find(asset => asset.kind === 'character')!; const book = first.assets.find(asset => asset.kind === 'worldbook')!;
    assert.equal(card.bindings.primaryWorldbookId, book.id); assert.equal(Boolean(card.image), false);
    const edited = structuredClone({ data: book.data, bindings: book.bindings }); (edited.data.entries as JsonObject)['0'] = { ...(edited.data.entries as JsonObject)['0'] as JsonObject, content: 'changed' };
    await f.assets.saveAsset({ kind: 'worldbook', id: book.id, expectedRevision: book.revision, expectedContentHash: book.contentHash, name: 'Renamed', data: edited });
    const exported = parseCharacter(f.assets.exportAsset('character', card.id, 'json').bytes, 'json'); const data = exported.data as JsonObject;
    assert.equal((data.extensions as JsonObject).world, 'Renamed'); assert.equal(((data.character_book as JsonObject).entries as JsonObject[])[0].content, 'changed');
    await f.assets.deleteAsset('worldbook', book.id, 2);
    assert.equal(f.storage.getAsset(card.id).bindings.primaryWorldbookId, null);
    await f.assets.deleteAsset('character', f.character.id, f.character.revision);
    assert.equal(f.storage.getSession(f.session.id).characterId, null);
    assert.deepEqual(f.storage.getMessagesForPrompt(f.session.id), history);
    const count = f.storage.listAssets().length;
    assert.throws(() => f.storage.transaction(() => f.storage.createAsset('character', 'Blocked', { data: {}, bindings: emptyBindings() })), { code: 'storage-error' }); assert.equal(f.storage.listAssets().length, count);
    const latest = f.storage.getAsset(card.id), unbound = structuredClone({ data: latest.data, bindings: latest.bindings }); unbound.bindings.primaryWorldbookId = null; await f.assets.saveAsset({ kind: 'character', id: card.id, expectedRevision: latest.revision, expectedContentHash: latest.contentHash, name: card.name, data: unbound });
    assert.equal(f.storage.getAsset(card.id).bindings.primaryWorldbookId, null);
  } finally { await f.dispose(); }
});

test('deleting the selected preset falls back and preserves chat contents', async () => {
  const f = await fixture();
  try {
    const history = [assistant(0, f.session.id), { id: randomUUID(), sessionId: f.session.id, position: 1, revision: 1, role: 'user' as const, speaker: 'User', text: 'preserved input', extra: {} }];
    for (const message of history) f.storage.insertMessage(f.session.id, message, { touchSession: false });
    const settings = f.storage.getSettings(), preset = f.storage.getAsset(settings.data.defaultPresetId!);
    await assert.rejects(async () => await f.assets.deleteAsset('preset', preset.id, preset.revision + 1), { code: 'revision-conflict' });
    assert.deepEqual(f.storage.getSettings(), settings);
    assert.deepEqual(f.storage.getSession(f.session.id), f.session);
    await f.assets.deleteAsset('preset', preset.id, preset.revision);
    const selected = f.storage.getSettings().data.defaultPresetId!;
    assert.notEqual(selected, preset.id);
    assert.equal(f.storage.getAsset(selected, 'preset').name, 'Default');
    assert.deepEqual(f.storage.getSession(f.session.id), f.session);
    assert.deepEqual(f.storage.getMessagesForPrompt(f.session.id), history);
    assert.equal((await f.storage.readSnapshot(f.session.id)).resources.preset.id, selected);
  } finally { await f.dispose(); }
});

test('worldbook deletion clears settings, all resource bindings and session attachments', async () => {
  const f = await fixture();
  try {
    const book = (await f.assets.importAsset('worldbook', new TextEncoder().encode('{"name":"Book","entries":{}}'), 'json')).assets[0];
    const card = structuredClone({ data: f.character.data, bindings: f.character.bindings });
    card.bindings = { ...card.bindings, primaryWorldbookId: book.id, personaWorldbookId: book.id, auxiliaryWorldbookIds: [book.id], unresolved: [{field:'test',name:'Book',candidates:[book.id]}] };
    await f.storage.saveAsset(f.character.id, f.character.revision, f.character.contentHash, f.character.name, card);
    const settings = f.storage.getSettings();
    await f.storage.saveSettings(settings.revision, settings.contentHash, {...settings.data,globalWorldbookIds:[book.id],characterWorldbookIds:{[f.character.id]:[book.id]}});
    f.storage.mutateSession(f.session.id, f.session.revision, data => {data.metadata.worldbookIds=[book.id];});
    await f.assets.deleteAsset('worldbook',book.id,book.revision);
    const bindings=f.storage.getAsset(f.character.id).bindings;
    assert.equal(bindings.primaryWorldbookId,null); assert.equal(bindings.personaWorldbookId,null);
    assert.deepEqual(bindings.auxiliaryWorldbookIds,[]); assert.deepEqual(bindings.unresolved[0].candidates,[]);
    assert.deepEqual(f.storage.getSettings().data.globalWorldbookIds,[]);
    assert.deepEqual(f.storage.getSettings().data.characterWorldbookIds[f.character.id],[]);
    assert.deepEqual(f.storage.getSession(f.session.id).metadata.worldbookIds,[]);
    assert.deepEqual((await f.storage.readSnapshot(f.session.id)).worldbooks,[]);
  } finally { await f.dispose(); }
});

test('changing the global persona updates existing chats and their persona worldbooks without rewriting history', async () => {
  const f = await fixture();
  try {
    const book = await f.assets.saveAsset({ kind: 'worldbook', name: 'Persona book', data: { data: { entries: {} }, bindings: emptyBindings() } });
    const persona = await f.assets.saveAsset({ kind: 'persona', name: 'Reader', data: { data: { name: 'Reader' }, bindings: { ...emptyBindings(), personaWorldbookId: book.id } } });
    const second = f.storage.createSession(sessionData(f.session));
    f.storage.insertMessage(f.session.id, assistant(0, f.session.id), { touchSession: false });
    const before = await f.storage.readSnapshot(f.session.id);
    const settings = f.storage.getSettings();
    const selected = await f.storage.saveSettings(settings.revision, settings.contentHash, { ...settings.data, defaultPersonaId: persona.id });
    for (const id of [f.session.id, second.id]) {
      const after = await f.storage.readSnapshot(id);
      assert.equal(after.resources.persona?.id, persona.id);
      assert.deepEqual(after.worldbooks, [{ id: book.id, name: book.name, sources: ['persona'] }]);
    }
    const after = await f.storage.readSnapshot(f.session.id);
    assert.deepEqual(after.session, before.session);
    assert.deepEqual(after.messages, before.messages);
    await f.storage.saveSettings(selected.revision, selected.contentHash, { ...selected.data, defaultPersonaId: null });
    const cleared = await f.storage.readSnapshot(f.session.id);
    assert.equal(cleared.resources.persona, null);
    assert.deepEqual(cleared.worldbooks, []);
  } finally { await f.dispose(); }
});

test('persona deletion clears the global selection without changing any chat', async () => {
  const f=await fixture();
  try {
    const persona=(await f.assets.importAsset('persona',new TextEncoder().encode('{"name":"Reader","description":""}'),'json')).assets[0];
    const settings=f.storage.getSettings(); await f.storage.saveSettings(settings.revision,settings.contentHash, {...settings.data,defaultPersonaId:persona.id});
    await f.assets.deleteAsset('persona',persona.id,persona.revision);
    assert.equal(f.storage.getSettings().data.defaultPersonaId,null);
    assert.deepEqual(f.storage.getSession(f.session.id),f.session);
  } finally {await f.dispose();}
});

test('explicit character chat removal deletes only its associated chats and attempts', async () => {
  const f=await fixture();
  try {
    const other=(await f.assets.importAsset('character',new TextEncoder().encode('{"name":"Other","first_mes":""}'),'json')).assets[0];
    const untouched=f.storage.createSession({...(({ id, revision, activeAttemptId, updatedAt, ...data }) => data)(f.session),characterId:other.id});
    const attempt=await attemptFor(f.storage,f.session); const running=start(f.storage,f.session,attempt);
    attempt.status='error'; attempt.completedAt=20; f.storage.saveAttempt(attempt);
    f.storage.saveSession(running.id,running.revision,{...running,activeAttemptId:null},{allowActiveAttempt:true});
    await f.assets.deleteAsset('character',f.character.id,f.character.revision,{deleteChats:true});
    assert.deepEqual(f.storage.listSessions().map(s=>s.id),[untouched.id]);
    assert.equal(f.storage.findAttempt(attempt.id),null);
    assert.deepEqual(f.storage.getSession(untouched.id),untouched);
  } finally {await f.dispose();}
});

test('deleting a resource in an active chat preserves settlement state until generation stops', async () => {
  const f=await fixture();
  try {
    const attempt=await attemptFor(f.storage,f.session),running=start(f.storage,f.session,attempt);
    const settings=f.storage.getSettings();
    await assert.rejects(async ()=>await f.assets.deleteAsset('character',f.character.id,f.character.revision),{code:'busy'});
    const preset = f.storage.getAsset(settings.data.defaultPresetId!, 'preset');
    await assert.rejects(async ()=>await f.assets.deleteAsset('preset',preset.id,preset.revision),{code:'busy'});
    assert.deepEqual(f.storage.getSession(running.id),running);
    assert.deepEqual(f.storage.getSettings(),settings);
  } finally {await f.dispose();}
});

test('persona backup avatar identifiers remap and unresolved worldbooks require an explicit selection', async () => {
  const f = await fixture();
  try {
    const input = { personas: { '../../secret.png': 'Iyana' }, persona_descriptions: { '../../secret.png': { description: 'Navigator', lorebook: 'Missing', custom: { preserve: true } } }, default_persona: '../../secret.png', unknownBackup: 42 };
    const imported = await f.assets.importAsset('persona', new TextEncoder().encode(JSON.stringify(input)), 'json'); const persona = imported.assets[0];
    assert.equal(persona.bindings.personaWorldbookId, null); assert.equal(persona.bindings.unresolved[0].name, 'Missing'); assert.equal(f.storage.getSettings().data.defaultPersonaId, persona.id);
    const exported = JSON.parse(new TextDecoder().decode(f.assets.exportAsset('persona', persona.id, 'json').bytes)); const avatar = Object.keys(exported.personas)[0];
    assert.notEqual(avatar, '../../secret.png'); assert.equal(exported.default_persona, avatar); assert.equal(exported.persona_descriptions[avatar].lorebook, 'Missing'); assert.deepEqual(exported.persona_descriptions[avatar].custom, { preserve: true }); assert.equal(exported.unknownBackup, 42);
  } finally { await f.dispose(); }
});

test('global evaluation serializes independent connections and cancels before a waited operation executes', async () => {
  const f = await fixture(); const second = await Storage.open(f.root);
  try {
    let release!: () => void; let entered!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); const locked = new Promise<void>(resolve => { entered = resolve; });
    const first = f.storage.withGlobalsLock(async () => { const global = f.storage.getGlobals(); entered(); await gate; f.storage.saveGlobals(global.revision, { count: 1 }); });
    await locked;
    const controller = new AbortController(); let ran = false; const waiting = second.withGlobalsLock(async () => { ran = true; }, controller.signal); controller.abort(); release();
    await first; await assert.rejects(waiting); assert.equal(ran, false);
    await Promise.all([f.storage.withGlobalsLock(async () => { const global = f.storage.getGlobals(); f.storage.saveGlobals(global.revision, { ...global.values, count: Number(global.values.count) + 1 }); }), second.withGlobalsLock(async () => { const global = second.getGlobals(); second.saveGlobals(global.revision, { ...global.values, count: Number(global.values.count) + 1, other: 'preserved' }); })]);
    assert.deepEqual(f.storage.getGlobals().values, { count: 3, other: 'preserved' });
  } finally { second.close(); await f.dispose(); }
});

test('storage reopen preserves live and orphaned requests until native reconciliation', async () => {
  const f = await fixture();
  try {
    let release!: () => void; let entered!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); const locked = new Promise<void>(resolve => { entered = resolve; }); const attempt = await attemptFor(f.storage, f.session);
    const running = f.storage.withRunLock(f.session.id, async () => { start(f.storage, f.session, attempt); entered(); await gate; }); await locked;
    const observer = await Storage.open(f.root); assert.equal(observer.getAttempt(f.session.id, attempt.id)?.status, 'running'); assert.equal(observer.recoveryWarnings[0].code, 'recovery-blocked'); observer.close(); release(); await running;
    const recovered = await Storage.open(f.root); assert.equal(recovered.getAttempt(f.session.id, attempt.id)?.status, 'running'); assert.equal(recovered.getSession(f.session.id).activeAttemptId, attempt.id); recovered.close();
    const current = f.storage.getSession(f.session.id); const childAttempt = await attemptFor(f.storage, current);
    const childSource = `import { Storage } from ${JSON.stringify(new URL('../src/host/storage/storage.ts', import.meta.url).href)};
      const storage = await Storage.open(process.argv[1]); const attempt = JSON.parse(process.argv[2]);
      await storage.withRunLock(attempt.sessionId, async () => { storage.transaction(() => { const session = storage.getSession(attempt.sessionId); session.activeAttemptId = attempt.id; storage.saveSession(session.id, session.revision, session, {allowActiveAttempt:true}); storage.createAttempt(attempt); }); process.exit(0); });`;
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', childSource, f.root, JSON.stringify(childAttempt)], { stdio: ['ignore', 'ignore', 'pipe'] }); let stderr = ''; child.stderr.on('data', bytes => { stderr += String(bytes); }); const [code] = await once(child, 'exit'); assert.equal(code, 0, stderr);
    const afterExit = await Storage.open(f.root); assert.equal(afterExit.getAttempt(current.id, childAttempt.id)?.status, 'running'); assert.equal(afterExit.getSession(current.id).activeAttemptId, childAttempt.id); afterExit.close();
  } finally { await f.dispose(); }
});

test('corrupt and unknown-version files are not converted into empty databases; symlinks are refused', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-airp-corrupt-'));
  try {
    const file = join(root, 'airp.sqlite'); const corrupt = new TextEncoder().encode('not a sqlite database'); await writeFile(file, corrupt); await assert.rejects(Storage.open(root), { code: 'storage-error' }); assert.deepEqual(await readFile(file), Buffer.from(corrupt));
    await rm(file); const storage = await Storage.open(root); storage.close(); const valid = await readFile(file); valid.writeUInt32BE(19, 60); await writeFile(file, valid); await assert.rejects(Storage.open(root), { code: 'storage-error' }); assert.deepEqual(await readFile(file), valid);
    await rm(file); const target = join(root, 'target'); await writeFile(target, 'untouched'); await symlink(target, file); await assert.rejects(Storage.open(root), { code: 'storage-error' }); assert.equal(await readFile(target, 'utf8'), 'untouched');
  } finally { await rm(root, { recursive: true, force: true }); }
});


test('a cover round-trips through storage, survives a card edit, and clears on request', async () => {
  const f = await fixture();
  try {
    // exportCharacter with no source image emits a valid 1x1 PNG carrier.
    const png = exportCharacter({ name: 'Mira' }, 'png');
    const stored = await f.assets.setCover(f.character.id, f.character.revision, f.character.contentHash, png);
    assert.equal(Boolean(stored.image), true);
    assert.deepEqual(Buffer.from(f.storage.getAssetImage(f.character.id)!), Buffer.from(png));
    // Exporting a card embeds its JSON into this PNG, so the stored bytes must stay parseable.
    const exported = f.assets.exportAsset('character', f.character.id, 'png');
    assert.deepEqual(Array.from(exported.bytes.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
    // A card edit keeps the cover and leaves its bytes alone.
    const edited = f.storage.getAsset(f.character.id);
    const saved = await f.assets.saveAsset({ kind: 'character', id: edited.id, expectedRevision: edited.revision, expectedContentHash: edited.contentHash, name: 'Mira', data: { data: edited.data, bindings: edited.bindings } });
    assert.equal(Boolean(saved.image), true);
    assert.deepEqual(Buffer.from(f.storage.getAssetImage(f.character.id)!), Buffer.from(png));
    const cleared = await f.assets.setCover(saved.id, saved.revision, saved.contentHash, null);
    assert.equal(Boolean(cleared.image), false); assert.equal(f.storage.getAssetImage(cleared.id), null);
  } finally { await f.dispose(); }
});

test('a cover rejects non-PNG bytes and a stale revision', async () => {
  const f = await fixture();
  try {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
    await assert.rejects(async () => await f.assets.setCover(f.character.id, f.character.revision, f.character.contentHash, jpeg), { code: 'invalid-import' });
    // A truncated PNG is refused rather than stored and later breaking an export.
    const png = exportCharacter({ name: 'Mira' }, 'png');
    await assert.rejects(async () => await f.assets.setCover(f.character.id, f.character.revision, f.character.contentHash, png.subarray(0, png.length - 4)), { code: 'invalid-import' });
    await assert.rejects(async () => await f.assets.setCover(f.character.id, 99, f.character.contentHash, exportCharacter({ name: 'Mira' }, 'png')), { code: 'revision-conflict' });
    assert.equal(Boolean(f.storage.getAsset(f.character.id).image), false);
    // Covers belong to characters only.
    await assert.rejects(async () => await f.assets.setCover(f.assets.listAssets('preset')[0].id, 1, f.assets.listAssets('preset')[0].contentHash, png), { code: 'not-found' });
  } finally { await f.dispose(); }
});

test('duplicate copies the card, its cover and its bindings under a free name', async () => {
  const f = await fixture();
  try {
    const book = await f.assets.saveAsset({ kind: 'worldbook', name: 'breakwater', data: { data: { entries: {} }, bindings: emptyBindings() } });
    const original = f.storage.getAsset(f.character.id);
    original.bindings.primaryWorldbookId = book.id;
    const bound = await f.storage.saveAsset(original.id, original.revision, original.contentHash, 'Mira', validateAssetData({ data: original.data, bindings: original.bindings }));
    const png = exportCharacter({ name: 'Mira' }, 'png');
    const withCover = await f.assets.setCover(bound.id, bound.revision, bound.contentHash, png);
    const copy = await f.assets.duplicate('character', withCover.id);
    assert.equal(copy.name, 'Mira (2)'); assert.notEqual(copy.id, withCover.id); assert.equal(copy.revision, 1);
    assert.equal(copy.bindings.primaryWorldbookId, book.id);
    assert.deepEqual(copy.data, withCover.data);
    assert.equal(Boolean(copy.image), true);
    assert.deepEqual(Buffer.from(f.storage.getAssetImage(copy.id)!), Buffer.from(png));
    // Copies are independent: editing one never touches the other.
    await f.assets.saveAsset({ kind: 'character', id: copy.id, expectedRevision: copy.revision, expectedContentHash: copy.contentHash, name: 'Mira (2)', data: { ...{ data: copy.data, bindings: copy.bindings }, data: { ...copy.data, description: 'changed' } } });
    assert.notDeepEqual(f.storage.getAsset(withCover.id).data, f.storage.getAsset(copy.id).data);
    assert.equal((await f.assets.duplicate('character', withCover.id)).name, 'Mira (3)');
  } finally { await f.dispose(); }
});

test('worldbook sources survive removal of a session duplicate', async () => {
  const f = await fixture();
  try {
    const book = await f.assets.saveAsset({ kind: 'worldbook', name: 'Shared', data: { data: { entries: {} }, bindings: emptyBindings() } });
    const second = await f.assets.saveAsset({ kind: 'worldbook', name: 'Global', data: { data: { entries: {} }, bindings: emptyBindings() } });
    const character = f.storage.getAsset(f.character.id); character.bindings.primaryWorldbookId = book.id; character.bindings.auxiliaryWorldbookIds = [book.id];
    await f.storage.saveAsset(character.id, character.revision, character.contentHash, character.name, { data: character.data, bindings: character.bindings });
    const preset = f.storage.getAsset(f.storage.getSettings().data.defaultPresetId!); preset.bindings.auxiliaryWorldbookIds = [book.id];
    await f.storage.saveAsset(preset.id, preset.revision, preset.contentHash, preset.name, { data: preset.data, bindings: preset.bindings });
    const persona = await f.assets.saveAsset({ kind: 'persona', name: 'Reader', data: { data: { name: 'Reader' }, bindings: { ...emptyBindings(), personaWorldbookId: book.id } } });
    const settings = f.storage.getSettings(); settings.data.defaultPersonaId = persona.id; settings.data.globalWorldbookIds = [book.id, second.id]; settings.data.characterWorldbookIds[character.id] = [book.id];
    await f.storage.saveSettings(settings.revision, settings.contentHash, settings.data);
    const session = f.storage.mutateSession(f.session.id, f.session.revision, data => { data.metadata.worldbookIds = [book.id]; });
    const before = await f.storage.readSnapshot(session.id);
    assert.deepEqual(before.worldbooks, [{ id: book.id, name: 'Shared', sources: ['session', 'persona', 'character-primary', 'character-auxiliary', 'character-settings', 'preset', 'global'] }, { id: second.id, name: 'Global', sources: ['global'] }]);
    f.storage.mutateSession(session.id, session.revision, data => { data.metadata.worldbookIds = []; });
    const after = await f.storage.readSnapshot(session.id);
    assert.deepEqual(after.worldbooks, [{ id: book.id, name: 'Shared', sources: ['persona', 'character-primary', 'character-auxiliary', 'character-settings', 'preset', 'global'] }, { id: second.id, name: 'Global', sources: ['global'] }]);
    assert.deepEqual(after.resources.worldbooks.map(value => value.id), [book.id, second.id]);
    assert.deepEqual(after.messages, before.messages);
    assert.deepEqual(after.state, before.state);
    assert.deepEqual(after.resources.settings, before.resources.settings);
    assert.deepEqual(after.globals, before.globals);
  } finally { await f.dispose(); }
});

test('settings updates reject stale writes and preserve unrelated fields', async () => {
 const f = await fixture();
 try {
  const first = f.storage.getSettings(), stale = f.storage.getSettings();
  first.data.allowPresetRegex = true; first.data.worldInfo.depth = 7;
  const saved = await f.storage.saveSettings(first.revision, first.contentHash, first.data);
  stale.data.worldInfo.depth = 9;
  await assert.rejects(async () => await f.storage.saveSettings(stale.revision, stale.contentHash, stale.data), { code: 'revision-conflict' });
  assert.deepEqual(f.storage.getSettings(), saved);
 } finally { await f.dispose(); }
});

function assistant(position: number, sessionId: string) {
 const id = randomUUID(), candidateId = randomUUID();
 return { id, sessionId, position, revision: 1, role: 'assistant' as const, speaker: 'Mira', selectedCandidateId: candidateId, candidates: [{ id: candidateId, text: `reply ${position}`, worldInfoTiming: {}, source: 'model' as const, createdAt: position, stateAfter: { values: { count: position } } }] };
}
test('editing one candidate among 100 messages updates only its row and session revision', async () => {
 const f = await fixture(), db = new DatabaseSync(join(f.root, 'airp.sqlite'));
 try {
  assert.equal(typeof f.storage.insertMessage, 'function', 'independent message insertion is required');
  for (let position = 0; position < 100; position++) f.storage.insertMessage(f.session.id, assistant(position, f.session.id));
  db.exec('CREATE TABLE writes(id TEXT); CREATE TRIGGER observe_messages AFTER UPDATE ON messages BEGIN INSERT INTO writes VALUES(new.id); END;');
  const before = f.storage.getSession(f.session.id), message = f.storage.getMessagesPage(f.session.id, { limit: 1 }).messages[0];
  message.candidates[0].text = 'edited';
  f.storage.saveMessage(f.session.id, message.revision, message);
  assert.deepEqual(db.prepare('SELECT id FROM writes').all().map(row => row.id), [message.id]);
  assert.equal(f.storage.getSession(f.session.id).revision, before.revision + 1);
  assert.equal(f.storage.getMessage(f.session.id, message.id).candidates[0].text, 'edited');
  const json = JSON.parse(String(db.prepare('SELECT json FROM sessions WHERE id=?').get(f.session.id)!.json));
  for (const forbidden of ['messages', 'currentState', 'initialState', 'schemaVersion', 'updatedAt', 'activeAttemptId']) assert.equal(Object.hasOwn(json, forbidden), false, forbidden);
 } finally { db.close(); await f.dispose(); }
});
test('candidate selection writes the selected column without rewriting candidate rows', async () => {
 const f = await fixture(), db = new DatabaseSync(join(f.root, 'airp.sqlite'));
 try {
  assert.equal(typeof f.storage.selectCandidate, 'function', 'independent candidate selection is required');
  const message = assistant(0, f.session.id), alternate = { ...message.candidates[0], id: randomUUID(), text: 'other', stateAfter: { values: { count: 2 } } };
  message.candidates.push(alternate); f.storage.insertMessage(f.session.id, message);
  db.exec('CREATE TABLE rewrites(id TEXT); CREATE TRIGGER observe_candidates AFTER UPDATE ON candidates BEGIN INSERT INTO rewrites VALUES(new.id); END;');
  f.storage.selectCandidate(f.session.id, message.id, alternate.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM rewrites').get()!.count, 0);
  assert.equal(f.storage.getMessage(f.session.id, message.id).selectedCandidateId, alternate.id);
  assert.deepEqual(f.storage.findSelectedSnapshot(f.session.id)!.state.values, { count: 2 });
 } finally { db.close(); await f.dispose(); }
});
test('user messages store text and extras without obscuring the preceding selected snapshot', async () => {
 const f = await fixture(), db = new DatabaseSync(join(f.root, 'airp.sqlite'));
 try {
  assert.equal(typeof f.storage.insertMessage, 'function', 'user rows are independent');
  const first = assistant(0, f.session.id); f.storage.insertMessage(f.session.id, first);
  const user = { id: randomUUID(), sessionId: f.session.id, revision: 1, position: 1, role: 'user' as const, speaker: 'User', text: 'hello' };
  f.storage.insertMessage(f.session.id, user);
  const row = db.prepare('SELECT text,extra_json,selected_candidate_id FROM messages WHERE id=?').get(user.id);
  assert.deepEqual({ ...row }, { text: 'hello', extra_json: '{}', selected_candidate_id: null });
  assert.equal(f.storage.findSelectedSnapshot(f.session.id)!.messageId, first.id);
  assert.equal(f.storage.findSelectedSnapshot(f.session.id, 0), null);
  assert.throws(() => f.storage.insertMessage(f.session.id, { ...user, id: randomUUID(), position: 2, candidates: first.candidates }), { code: 'invalid-request' });
 } finally { db.close(); await f.dispose(); }
});
test('recent message pages default to 50 in story order without loading attempts', async () => {
 const f = await fixture(), db = new DatabaseSync(join(f.root, 'airp.sqlite'));
 try {
  assert.equal(typeof f.storage.getMessagesPage, 'function', 'SQL message pages are required');
  for (let position = 0; position < 101; position++) f.storage.insertMessage(f.session.id, assistant(position, f.session.id));
  db.prepare('INSERT INTO attempts(id,session_id,status,created_at,projection_json,request_json,checkpoint_json) VALUES(?,?,?,?,?,?,?)').run(randomUUID(), f.session.id, 'completed', 1, '{}', 'corrupt diagnostic', '{}');
  const recent = f.storage.getMessagesPage(f.session.id);
  assert.deepEqual(recent.messages.map(message => message.position), Array.from({ length: 50 }, (_, index) => index + 51));
  assert.equal(recent.hasMore, true); assert.equal(recent.beforePosition, 51);
  const older = f.storage.getMessagesPage(f.session.id, { beforePosition: recent.beforePosition, limit: 2 });
  assert.deepEqual(older.messages.map(message => message.position), [49, 50]);
  assert.deepEqual(f.storage.findSelectedSnapshot(f.session.id, 51)!.state.values, { count: 50 });
 } finally { db.close(); await f.dispose(); }
});
test('deleting a session cascades independent messages and attempts', async () => {
 const f = await fixture(), db = new DatabaseSync(join(f.root, 'airp.sqlite'));
 try {
  assert.equal(typeof f.storage.insertMessage, 'function', 'messages participate in session cascade');
  f.storage.insertMessage(f.session.id, assistant(0, f.session.id));
  db.prepare('INSERT INTO attempts(id,session_id,status,created_at,projection_json,request_json,checkpoint_json) VALUES(?,?,?,?,?,?,?)').run(randomUUID(), f.session.id, 'completed', 1, '{}', '{}', '{}');
  f.storage.deleteSession(f.session.id, f.storage.getSession(f.session.id).revision);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM messages').get()!.count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM candidates').get()!.count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM attempts').get()!.count, 0);
 } finally { db.close(); await f.dispose(); }
});

test('turn outline builds previews from SQLite without decoding state snapshots or unselected candidates', async () => {
 const f = await fixture(), db = new DatabaseSync(join(f.root, 'airp.sqlite'));
 try {
  const opening = assistant(0, f.session.id); f.storage.insertMessage(f.session.id, opening);
  const user = { id: randomUUID(), sessionId: f.session.id, position: 1, revision: 1, role: 'user' as const, speaker: 'User', text: 'Ask question', extra: {} };
  f.storage.insertMessage(f.session.id, user);
  const reply = assistant(2, f.session.id); f.storage.insertMessage(f.session.id, reply);
  db.prepare('UPDATE candidates SET state_json=? WHERE message_id=?').run('corrupt state', reply.id);
  assert.deepEqual(f.storage.getTurnOutline(f.session.id), [
   { turn: 1, seq: 0, anchorMessageId: opening.id, prompt: '', response: 'reply 0' },
   { turn: 2, seq: 1, anchorMessageId: user.id, prompt: 'Ask question', response: 'reply 2' },
  ]);
 } finally { db.close(); await f.dispose(); }
});

test('user processing extras persist on their own message row without a variable snapshot', async () => {
 const f = await fixture(), db = new DatabaseSync(join(f.root, 'airp.sqlite'));
 try {
  for (let position = 0; position < 99; position++) f.storage.insertMessage(f.session.id, assistant(position, f.session.id));
  const user = { id: randomUUID(), sessionId: f.session.id, position: 99, revision: 1, role: 'user' as const, speaker: 'User', text: '{{incvar::turn}}source', extra: { seen: true, external: { retained: 7 } } };
  f.storage.insertMessage(f.session.id, user);
  db.exec('CREATE TABLE extra_writes(id TEXT); CREATE TRIGGER observe_extra_writes AFTER UPDATE ON messages BEGIN INSERT INTO extra_writes VALUES(new.id); END;');
  const before = f.storage.getSession(f.session.id), snapshot = f.storage.findSelectedSnapshot(f.session.id);
  const loaded = f.storage.getMessage(f.session.id, user.id);
  assert.equal(loaded.role, 'user');
  if (loaded.role !== 'user') throw new Error('expected user message');
  assert.deepEqual(loaded.extra, { seen: true, external: { retained: 7 } });
  loaded.extra.external = { retained: 8 };
  f.storage.saveMessage(f.session.id, loaded.revision, loaded);
  assert.deepEqual(db.prepare('SELECT id FROM extra_writes').all().map(row => row.id), [user.id]);
  assert.equal(f.storage.getSession(f.session.id).revision, before.revision + 1);
  const row = db.prepare('SELECT text,extra_json,selected_candidate_id FROM messages WHERE id=?').get(user.id)!;
  assert.equal(row.text, '{{incvar::turn}}source');
  assert.deepEqual(JSON.parse(String(row.extra_json)), { seen: true, external: { retained: 8 } });
  assert.equal(row.selected_candidate_id, null);
  assert.deepEqual(f.storage.findSelectedSnapshot(f.session.id), snapshot);
  const reopened = await Storage.open(f.root);
  try { assert.deepEqual(reopened.getMessage(f.session.id, user.id), f.storage.getMessage(f.session.id, user.id)); } finally { reopened.close(); }
 } finally { db.close(); await f.dispose(); }
});

test('native attempt links remain readable without loading diagnostic JSON', async () => {
 const f = await fixture(), db = new DatabaseSync(join(f.root, 'airp.sqlite'));
 try {
  const attempt = await attemptFor(f.storage, f.session);
  attempt.native = { inputMessageId: randomUUID(), inputMessage: { content: 'diagnostic input' }, markerMessageId: randomUUID(), turn: 1, step: 1, attemptId: 'native-attempt', assistantMessageId: null, settlementSeq: null, eventType: null, forwarded: false, request: null, canonicalMessageId: null, canonicalVariantId: null };
  const running = start(f.storage, f.session, attempt);
  attempt.status = 'completed'; attempt.completedAt = 20;
  f.storage.saveAttempt(attempt);
  running.activeAttemptId = null;
  f.storage.saveSession(running.id, running.revision, running, { allowActiveAttempt: true });
  db.prepare('UPDATE attempts SET request_json=? WHERE id=?').run('corrupt diagnostic body', attempt.id);
  assert.deepEqual(f.storage.getAttemptLinksForProjection(f.session.id), [{ id: attempt.id, status: 'completed', action: 'normal', targetMessageId: null, createdAt: 10, native: { inputMessageId: attempt.native.inputMessageId, markerMessageId: attempt.native.markerMessageId, turn: 1, step: 1, attemptId: 'native-attempt', assistantMessageId: null, settlementSeq: null, canonicalMessageId: null, canonicalVariantId: null } }]);
  assert.equal(f.storage.getUserMessageTimes(f.session.id).get(attempt.native.inputMessageId), 10);
  assert.throws(() => f.storage.getAttempt(f.session.id, attempt.id), { code: 'storage-error' });
 } finally { db.close(); await f.dispose(); }
});

test('accepted user text and distinct source input persist independently without snapshots', async () => {
 const f = await fixture(), db = new DatabaseSync(join(f.root, 'airp.sqlite'));
 try {
  const user = { id: randomUUID(), sessionId: f.session.id, position: 0, revision: 1, role: 'user' as const, speaker: 'User', text: 'accepted1', sourceText: 'accepted{{incvar::x}}', extra: {} };
  f.storage.insertMessage(f.session.id, user);
  assert.deepEqual(f.storage.getMessage(f.session.id, user.id), user);
  const row = db.prepare('SELECT text,source_text,selected_candidate_id FROM messages WHERE id=?').get(user.id)!;
  assert.equal(row.text, 'accepted1'); assert.equal(row.source_text, 'accepted{{incvar::x}}');
  assert.equal(row.selected_candidate_id, null);
  const plain = { ...user, id: randomUUID(), position: 1, text: 'plain', sourceText: 'plain' };
  f.storage.insertMessage(f.session.id, plain);
  assert.equal(db.prepare('SELECT source_text FROM messages WHERE id=?').get(plain.id)!.source_text, null);
 } finally { db.close(); await f.dispose(); }
});

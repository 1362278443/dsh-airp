import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Storage } from '../src/host/storage/storage.js';
import { AssetService } from '../src/host/assets/assets.js';
import { Sessions } from '../src/host/runtime/sessions.js';
import { CompatRunner } from '../src/host/runtime/compat-runner.js';
import { selectedCandidate } from '../src/shared/core/message.js';
import { randomUUID } from 'node:crypto';
import { validateSessionView } from '../src/shared/core/protocol.js';
import type { LocalState, Message } from '../src/shared/core/model.js';

test('failed chat creation preserves the globally selected preset', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-create-global-')), storage = await Storage.open(root), assets = new AssetService(storage), runner = new CompatRunner();
 const sessions = new Sessions(storage, assets, runner, { defaultSelection: () => ({ provider: 'deepseek-official', model: 'test' }), validate: async () => ({}) });
 try {
  const defaults = await assets.ensureDefaults();
  const replacement = await assets.duplicate('preset', defaults.presetId);
  const character = (await assets.importAsset('character', new TextEncoder().encode(JSON.stringify({ name: 'Mira', first_mes: '' })), 'json')).assets[0];
  const settings = storage.getSettings(), existing = storage.listSessions();
  await assert.rejects(sessions.createSession({ characterId: randomUUID(), presetId: replacement.id }), { code: 'not-found' });
  assert.deepEqual(storage.getSettings(), settings);
  assert.deepEqual(storage.listSessions(), existing);
  const cancelled = new AbortController(); cancelled.abort();
  await assert.rejects(sessions.createSession({ characterId: character.id, presetId: replacement.id }, undefined, cancelled.signal), { name: 'AbortError' });
  assert.deepEqual(storage.getSettings(), settings);
  assert.deepEqual(storage.listSessions(), existing);
  const created = await sessions.createSession({ characterId: character.id, presetId: replacement.id });
  assert.equal((await storage.readSnapshot(created.session.id)).resources.preset.id, replacement.id);
  assert.equal(storage.getSettings().data.defaultPresetId, replacement.id);
 } finally { await runner.close(); storage.close(); await rm(root, { recursive: true, force: true }); }
});

test('session creation rechecks resource hashes after the awaited preset settings save', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-create-final-hash-')), storage = await Storage.open(root), assets = new AssetService(storage), runner = new CompatRunner();
 const sessions = new Sessions(storage, assets, runner, { defaultSelection: () => ({ provider: 'deepseek-official', model: 'test' }), validate: async () => ({}) });
 const release = Promise.withResolvers<void>(), reached = Promise.withResolvers<void>(), save = storage.saveSettings.bind(storage);
 let creation: Promise<unknown> | undefined;
 try {
  const defaults = await assets.ensureDefaults(), replacement = await assets.duplicate('preset', defaults.presetId);
  const character = (await assets.importAsset('character', new TextEncoder().encode('{"name":"Mira","first_mes":"old{{setglobalvar::creation::yes}}"}'), 'json')).assets[0];
  storage.saveSettings = (revision, hash, data) => {
   if (data.defaultPresetId !== replacement.id) return save(revision, hash, data);
   reached.resolve(); return release.promise.then(() => save(revision, hash, data));
  };
  creation = sessions.createSession({ characterId: character.id, presetId: replacement.id });
  await reached.promise;
  const file = join(root, 'resources', 'characters', character.id, 'resource.json'), edited = JSON.parse(await readFile(file, 'utf8'));
  edited.data.data.first_mes = 'external'; await writeFile(file, JSON.stringify(edited));
  release.resolve();
  await assert.rejects(creation, { code: 'revision-conflict' });
  assert.deepEqual(storage.listSessions(), []);
  assert.deepEqual(storage.getGlobals().values, {});
 } finally { release.resolve(); await creation?.catch(() => {}); storage.saveSettings = save; await runner.close(); storage.close(); await rm(root, { recursive: true, force: true }); }
});

test('display cancellation after creation commits returns the created chat successfully', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-created-display-')), storage = await Storage.open(root), assets = new AssetService(storage), runner = new CompatRunner();
 const sessions = new Sessions(storage, assets, runner, { defaultSelection: () => ({ provider: 'deepseek-official', model: 'test' }), validate: async () => ({}) });
 try {
  const defaults = await assets.ensureDefaults(), replacement = await assets.duplicate('preset', defaults.presetId);
  const character = (await assets.importAsset('character', new TextEncoder().encode(JSON.stringify({ name: 'Mira', first_mes: '' })), 'json')).assets[0];
  const cancelled = new AbortController(), getSession = sessions.getSession.bind(sessions);
  sessions.getSession = (...args) => {
   cancelled.abort();
   return getSession(...args);
  };
  const created = await sessions.createSession({ characterId: character.id, presetId: replacement.id }, undefined, cancelled.signal);
  assert.equal(cancelled.signal.aborted, true);
  assert.equal(storage.getSettings().data.defaultPresetId, replacement.id);
  assert.equal(storage.listSessions().length, 1);
  assert.equal(storage.getSession(created.session.id).characterId, character.id);
 } finally { await runner.close(); storage.close(); await rm(root, { recursive: true, force: true }); }
});

test('selecting a reply observes the current global preset while preserving messages', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-historical-preset-')), storage = await Storage.open(root), assets = new AssetService(storage), runner = new CompatRunner();
 const sessions = new Sessions(storage, assets, runner, { defaultSelection: () => ({ provider: 'deepseek-official', model: 'test' }), validate: async () => ({}) });
 try {
  const character = (await assets.importAsset('character', new TextEncoder().encode(JSON.stringify({ name: 'Mira', first_mes: 'Hello' })), 'json')).assets[0];
  const created = await sessions.createSession({ characterId: character.id });
  const historicalPresetId = storage.getSettings().data.defaultPresetId!;
  const replacement = await assets.duplicate('preset', historicalPresetId), settings = storage.getSettings();
  await storage.saveSettings(settings.revision, settings.contentHash, { ...settings.data, defaultPresetId: replacement.id });
  const greeting = created.messages[0];
  const selected = await sessions.selectVariant({ sessionId: created.session.id, expectedRevision: created.session.revision, messageId: greeting.id, variantId: selectedCandidate(greeting).id });
  assert.equal(selectedCandidate(selected.messages[0]).text, 'Hello');
  assert.equal((await storage.readSnapshot(created.session.id)).resources.preset.id, replacement.id);
 } finally { await runner.close(); storage.close(); await rm(root, { recursive: true, force: true }); }
});

test('existing chats use global preset switches, edits and prompt order immediately', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-global-preset-')), storage = await Storage.open(root), assets = new AssetService(storage), runner = new CompatRunner();
 const sessions = new Sessions(storage, assets, runner, { defaultSelection: () => ({ provider: 'deepseek-official', model: 'test' }), validate: async () => ({}) });
 try {
  const character = (await assets.importAsset('character', new TextEncoder().encode(JSON.stringify({ name: 'Mira', first_mes: '' })), 'json')).assets[0];
  const first = await sessions.createSession({ characterId: character.id }), second = await sessions.createSession({ characterId: character.id });
  const original = storage.getAsset(storage.getSettings().data.defaultPresetId!, 'preset');
  const changed = await storage.saveAsset(original.id, original.revision, original.contentHash, original.name, { data: { ...original.data, temperature: 0.42 }, bindings: { ...original.bindings, selectedOrder: 1 } });
  for (const view of [first, second]) {
   const snapshot = await storage.readSnapshot(view.session.id);
   assert.equal(snapshot.resources.preset.id, original.id);
   assert.deepEqual(snapshot.resources.preset.data, changed.data);
   assert.equal(snapshot.resources.preset.bindings.selectedOrder, 1);
   assert.deepEqual(storage.getSession(view.session.id), view.session);
  }
  const replacement = await assets.duplicate('preset', original.id), settings = storage.getSettings();
  await storage.saveSettings(settings.revision, settings.contentHash, { ...settings.data, defaultPresetId: replacement.id });
  for (const view of [first, second]) {
   const snapshot = await storage.readSnapshot(view.session.id);
   assert.equal(snapshot.resources.preset.id, replacement.id);
   assert.deepEqual(snapshot.resources.preset.data, replacement.data);
   assert.equal(snapshot.resources.preset.bindings.selectedOrder, 1);
   assert.deepEqual(storage.getSession(view.session.id), view.session);
   assert.deepEqual(storage.getMessagesForPrompt(view.session.id), view.messages);
  }
  await sessions.updateResources(first.session.id, first.session.revision, { worldbookIds: [] });
 } finally { await runner.close(); storage.close(); await rm(root, { recursive: true, force: true }); }
});

test('a chat survives character deletion and can select a new character without replacing its history', async () => {
 const root=await mkdtemp(join(tmpdir(),'airp-unselected-')),storage=await Storage.open(root),assets=new AssetService(storage),runner=new CompatRunner();
 const sessions=new Sessions(storage,assets,runner,{defaultSelection:()=>({provider:'deepseek-official',model:'test'}),validate:async()=>({})});
 try {
  const character=(await assets.importAsset('character',new TextEncoder().encode('{"name":"Mira","first_mes":"Welcome"}'),'json')).assets[0];
  const created=await sessions.createSession({characterId:character.id});
  await assets.deleteAsset('character',character.id,character.revision);
  const unselected=await sessions.getSession(created.session.id);
  assert.equal(unselected.session.characterId,null); assert.deepEqual(unselected.messages,created.messages);
  assert.equal(validateSessionView(unselected).session.characterId,null);
  const next=(await assets.importAsset('character',new TextEncoder().encode('{"name":"New","first_mes":"New greeting"}'),'json')).assets[0];
  const selected=await sessions.updateResources(unselected.session.id,unselected.session.revision,{characterId:next.id});
  assert.equal(selected.session.characterId,next.id); assert.deepEqual(selected.messages,created.messages);
 } finally {await runner.close();storage.close();await rm(root,{recursive:true,force:true});}
});

test('last reply deletion retains users and resolves the preceding selected assistant snapshot', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-reply-delete-')), storage = await Storage.open(root), assets = new AssetService(storage), runner = new CompatRunner();
 const sessions = new Sessions(storage, assets, runner, { defaultSelection: () => ({ provider: 'deepseek-official', model: 'test' }), validate: async () => ({}) });
 try {
  const character = (await assets.importAsset('character', new TextEncoder().encode(JSON.stringify({ name: 'Mira', first_mes: '' })), 'json')).assets[0];
  const created = await sessions.createSession({ characterId: character.id }), sessionId = created.session.id;
  const firstId = randomUUID(), firstCandidate = randomUUID(), lastId = randomUUID(), lastCandidate = randomUUID(), userId = randomUUID();
  storage.insertMessage(sessionId, { id: firstId, sessionId, position: 0, revision: 1, role: 'assistant', speaker: 'Mira', selectedCandidateId: firstCandidate, candidates: [{ id: firstCandidate, text: 'first', source: 'model', createdAt: 1, stateAfter: { values: { a: 1 } }, worldInfoTiming: { clock: 1 } }] });
  storage.insertMessage(sessionId, { id: userId, sessionId, position: 1, revision: 1, role: 'user', speaker: 'User', text: 'next' });
  storage.insertMessage(sessionId, { id: lastId, sessionId, position: 2, revision: 1, role: 'assistant', speaker: 'Mira', selectedCandidateId: lastCandidate, candidates: [{ id: lastCandidate, text: 'last', source: 'model', createdAt: 2, stateAfter: { values: { a: 2 } }, worldInfoTiming: { clock: 2 } }] });
  const before = storage.getSession(sessionId), globals = storage.saveGlobals(1, { keep: 8 });
  await assert.rejects(sessions.selectVariant({ sessionId, expectedRevision: before.revision, messageId: firstId, variantId: firstCandidate }), { code: 'invalid-request' });
  const removed = await sessions.rollbackTo(sessionId, before.revision, lastId);
  assert.deepEqual(removed.messages.map(message => message.id), [firstId, userId]);
  assert.deepEqual(removed.variables, { a: 1 });
  assert.deepEqual((await storage.getWorkingState(sessionId)).worldInfoTiming, { clock: 1 });
  assert.deepEqual(storage.getGlobals(), globals);
  await assert.rejects(sessions.selectVariant({ sessionId, expectedRevision: removed.session.revision, messageId: firstId, variantId: firstCandidate }), { code: 'invalid-request' });
 } finally { await runner.close(); storage.close(); await rm(root, { recursive: true, force: true }); }
});
test('assistant rollback deletes the target reply and every later message', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-assistant-rollback-')), storage = await Storage.open(root), assets = new AssetService(storage), runner = new CompatRunner();
 const sessions = new Sessions(storage, assets, runner, { defaultSelection: () => ({ provider: 'deepseek-official', model: 'test' }), validate: async () => ({}) });
 try {
  const character = (await assets.importAsset('character', new TextEncoder().encode(JSON.stringify({ name: 'Mira', first_mes: '' })), 'json')).assets[0];
  const created = await sessions.createSession({ characterId: character.id }), sessionId = created.session.id;
  const openingId = randomUUID(), openingCandidate = randomUUID(), user1Id = randomUUID(), reply1Id = randomUUID(), reply1Candidate = randomUUID(), user2Id = randomUUID(), reply2Id = randomUUID(), reply2Candidate = randomUUID();
  storage.insertMessage(sessionId, { id: openingId, sessionId, position: 0, revision: 1, role: 'assistant', speaker: 'Mira', selectedCandidateId: openingCandidate, candidates: [{ id: openingCandidate, text: 'opening', source: 'greeting', createdAt: 1, stateAfter: { values: { stage: 0 } }, worldInfoTiming: { clock: 0 } }] });
  storage.insertMessage(sessionId, { id: user1Id, sessionId, position: 1, revision: 1, role: 'user', speaker: 'User', text: 'first prompt', extra: {} });
  storage.insertMessage(sessionId, { id: reply1Id, sessionId, position: 2, revision: 1, role: 'assistant', speaker: 'Mira', selectedCandidateId: reply1Candidate, candidates: [{ id: reply1Candidate, text: 'reply 1', source: 'model', createdAt: 2, stateAfter: { values: { stage: 1 } }, worldInfoTiming: { clock: 1 } }] });
  storage.insertMessage(sessionId, { id: user2Id, sessionId, position: 3, revision: 1, role: 'user', speaker: 'User', text: 'second prompt', extra: {} });
  storage.insertMessage(sessionId, { id: reply2Id, sessionId, position: 4, revision: 1, role: 'assistant', speaker: 'Mira', selectedCandidateId: reply2Candidate, candidates: [{ id: reply2Candidate, text: 'reply 2', source: 'model', createdAt: 3, stateAfter: { values: { stage: 2 } }, worldInfoTiming: { clock: 2 } }] });
  const before = storage.getSession(sessionId);
  const rolledBack = await sessions.rollbackTo(sessionId, before.revision, reply1Id);
  assert.deepEqual(rolledBack.messages.map(message => message.id), [openingId, user1Id]);
  assert.deepEqual(rolledBack.variables, { stage: 0 });
  assert.deepEqual((await storage.getWorkingState(sessionId)).worldInfoTiming, { clock: 0 });
 } finally { await runner.close(); storage.close(); await rm(root, { recursive: true, force: true }); }
});
test('user message rollback deletes the target user message and all subsequent messages while restoring prior snapshot', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-user-rollback-')), storage = await Storage.open(root), assets = new AssetService(storage), runner = new CompatRunner();
 const sessions = new Sessions(storage, assets, runner, { defaultSelection: () => ({ provider: 'deepseek-official', model: 'test' }), validate: async () => ({}) });
 try {
  const character = (await assets.importAsset('character', new TextEncoder().encode(JSON.stringify({ name: 'Mira', first_mes: '' })), 'json')).assets[0];
  const created = await sessions.createSession({ characterId: character.id }), sessionId = created.session.id;
  const openingId = randomUUID(), openingCandidate = randomUUID(), user1Id = randomUUID(), reply1Id = randomUUID(), reply1Candidate = randomUUID(), user2Id = randomUUID(), reply2Id = randomUUID(), reply2Candidate = randomUUID();
  storage.insertMessage(sessionId, { id: openingId, sessionId, position: 0, revision: 1, role: 'assistant', speaker: 'Mira', selectedCandidateId: openingCandidate, candidates: [{ id: openingCandidate, text: 'opening', source: 'greeting', createdAt: 1, stateAfter: { values: { stage: 0 } }, worldInfoTiming: { clock: 0 } }] });
  storage.insertMessage(sessionId, { id: user1Id, sessionId, position: 1, revision: 1, role: 'user', speaker: 'User', text: 'first prompt', sourceText: 'raw first prompt', extra: {} });
  storage.insertMessage(sessionId, { id: reply1Id, sessionId, position: 2, revision: 1, role: 'assistant', speaker: 'Mira', selectedCandidateId: reply1Candidate, candidates: [{ id: reply1Candidate, text: 'reply 1', source: 'model', createdAt: 2, stateAfter: { values: { stage: 1 } }, worldInfoTiming: { clock: 1 } }] });
  storage.insertMessage(sessionId, { id: user2Id, sessionId, position: 3, revision: 1, role: 'user', speaker: 'User', text: 'second prompt', extra: {} });
  storage.insertMessage(sessionId, { id: reply2Id, sessionId, position: 4, revision: 1, role: 'assistant', speaker: 'Mira', selectedCandidateId: reply2Candidate, candidates: [{ id: reply2Candidate, text: 'reply 2', source: 'model', createdAt: 3, stateAfter: { values: { stage: 2 } }, worldInfoTiming: { clock: 2 } }] });
  const before = storage.getSession(sessionId);
  const rolledBack = await sessions.rollbackTo(sessionId, before.revision, user1Id);
  assert.deepEqual(rolledBack.messages.map(message => message.id), [openingId]);
  assert.deepEqual(rolledBack.variables, { stage: 0 });
  assert.deepEqual((await storage.getWorkingState(sessionId)).worldInfoTiming, { clock: 0 });
 } finally { await runner.close(); storage.close(); await rm(root, { recursive: true, force: true }); }
});
test('a session without an assistant snapshot reads initialization and refuses user snapshot writes', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-no-snapshot-')), storage = await Storage.open(root), assets = new AssetService(storage), runner = new CompatRunner();
 const sessions = new Sessions(storage, assets, runner, { defaultSelection: () => ({ provider: 'deepseek-official', model: 'test' }), validate: async () => ({}) });
 try {
  const character = (await assets.importAsset('character', new TextEncoder().encode(JSON.stringify({ name: 'Mira', first_mes: '' })), 'json')).assets[0];
  const created = await sessions.createSession({ characterId: character.id });
  const initialized = storage.mutateSession(created.session.id, created.session.revision, data => { data.variableDefinition.schema = { type: 'object', properties: { seed: { type: 'number' } }, required: ['seed'], additionalProperties: false }; data.initialization.sharedState = { values: { seed: 7 }, mvu: { display_data: { seed: 'seven' } } }; });
  assert.deepEqual((await sessions.getSession(initialized.id)).variables, { seed: 7 });
  assert.deepEqual((await sessions.getSession(initialized.id)).mvu, { display_data: { seed: 'seven' } });
  assert.deepEqual(await storage.getWorkingState(initialized.id), { values: { seed: 7 }, mvu: { display_data: { seed: 'seven' } }, worldInfoTiming: {} });
  await assert.rejects(sessions.variables.update({ actor: 'user', sessionId: initialized.id }, { target: { type: 'session' }, expectedRevision: (await storage.resolveEffectiveState(initialized.id)).revision, operations: [{ op: 'replace', path: 'seed', value: 8 }] }), { code: 'no-snapshot' });
  assert.deepEqual(storage.getSession(initialized.id), initialized);
  assert.deepEqual(storage.getMessagesForPrompt(initialized.id), []);
 } finally { await runner.close(); storage.close(); await rm(root, { recursive: true, force: true }); }
});

test('asset and global binding edits refresh unchanged session summaries', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-summary-'));
 const storage = await Storage.open(root), assets = new AssetService(storage), runner = new CompatRunner();
 const sessions = new Sessions(storage, assets, runner, { defaultSelection: () => ({ provider: 'deepseek-official', model: 'test' }), validate: async () => ({}) });
 try {
  const character = (await assets.importAsset('character', new TextEncoder().encode(JSON.stringify({ name: 'Mira', first_mes: '' })), 'json')).assets.find(asset => asset.kind === 'character')!;
  const created = await sessions.createSession({ characterId: character.id });
  assert.deepEqual(validateSessionView(created).worldbooks, []);
  const book = (await assets.importAsset('worldbook', new TextEncoder().encode(JSON.stringify({ name: 'Book', entries: {} })), 'json')).assets[0];
  const settings = storage.getSettings(); settings.data.globalWorldbookIds = [book.id]; await storage.saveSettings(settings.revision, settings.contentHash, settings.data);
  const first = await sessions.getSession(created.session.id);
  assert.deepEqual(first.worldbooks, [{ id: book.id, name: book.name, sources: ['global'] }]);
  const renamed = await storage.saveAsset(book.id, book.revision, book.contentHash, 'Renamed', { data: book.data, bindings: book.bindings });
  character.bindings.primaryWorldbookId = renamed.id; await storage.saveAsset(character.id, character.revision, character.contentHash, character.name, { data: character.data, bindings: character.bindings });
  const next = await sessions.getSession(created.session.id);
  assert.equal(next.session.revision, created.session.revision);
  assert.deepEqual(next.worldbooks, [{ id: book.id, name: 'Renamed', sources: ['character-primary', 'global'] }]);
  assert.deepEqual(next.messages, created.messages);
  assert.deepEqual(validateSessionView(next).worldbooks, next.worldbooks);
  assert.throws(() => validateSessionView({ ...next, worldbooks: [{ id: book.id, name: 'Book', sources: ['unknown'] }] }));
  assert.throws(() => validateSessionView({ ...next, worldbooks: [{ id: 'invalid', name: 'Book', sources: ['global'] }] }));
 } finally { await runner.close(); storage.close(); await rm(root, { recursive: true, force: true }); }
});

test('new character chat retains greeting and alternatives while switching resources', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-greeting-'));
 const storage = await Storage.open(root), assets = new AssetService(storage), runner = new CompatRunner();
 const sessions = new Sessions(storage, assets, runner, { defaultSelection: () => ({ provider: 'deepseek-official', model: 'test' }), validate: async () => ({}) });
 try {
  const character = (await assets.importAsset('character', new TextEncoder().encode(JSON.stringify({ name: 'Mira', first_mes: '你好，欢迎来到港口。\n\n这是开场白。', alternate_greetings: ['另一个开场。'] })), 'json')).assets.find(asset => asset.kind === 'character')!;
  const created = await sessions.createSession({ characterId: character.id });
  const greeting = created.messages[0];
  assert.equal(created.messages.length, 1);
  assert.equal(created.display[0].text, '你好，欢迎来到港口。\n\n这是开场白。');
  assert.equal(greeting.candidates[1].text, '另一个开场。');
  for (const candidate of greeting.candidates) {
   assert.equal(Object.hasOwn(candidate, 'template'), false);
   assert.equal(Object.hasOwn(candidate, 'evaluated'), false);
  }
  const updated = await sessions.updateResources(created.session.id, created.session.revision, { worldbookIds: [] });
  assert.deepEqual(updated.messages, created.messages);
  assert.deepEqual(updated.display, created.display);
  assert.deepEqual(validateSessionView(updated).worldbooks, []);
 } finally { await runner.close(); storage.close(); await rm(root, { recursive: true, force: true }); }
});

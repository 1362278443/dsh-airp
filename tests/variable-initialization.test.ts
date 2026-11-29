import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Storage } from '../src/host/storage/storage.js';
import { AssetService } from '../src/host/assets/assets.js';
import { CompatRunner } from '../src/host/runtime/compat-runner.js';
import { Sessions } from '../src/host/runtime/sessions.js';
import { selectedCandidate } from '../src/shared/core/message.js';
import type { JsonObject } from '../src/shared/core/model.js';

const hpSchema: JsonObject = { type: 'object', properties: { hp: { type: 'number', minimum: 0, maximum: 100 } }, required: ['hp'], additionalProperties: false };
async function fixture(card: JsonObject, initial = '{"hp":20}') {
 const root = await mkdtemp(join(tmpdir(), 'airp-initialization-')), storage = await Storage.open(root), assets = new AssetService(storage), runner = new CompatRunner();
 const sessions = new Sessions(storage, assets, runner, { defaultSelection: () => ({ provider: 'deepseek-official', model: 'test' }), validate: async () => ({}) });
 const book = (await assets.importAsset('worldbook', new TextEncoder().encode(JSON.stringify({ name: 'Initial', entries: { 0: { uid: 0, comment: '[InitialVariables]', content: initial, constant: true } } })), 'json')).assets[0];
 const settings = storage.getSettings(); await storage.saveSettings(settings.revision, settings.contentHash, { ...settings.data, globalWorldbookIds: [book.id] });
 const character = (await assets.importAsset('character', new TextEncoder().encode(JSON.stringify({ name: 'Mira', first_mes: 'A', ...card })), 'json')).assets[0];
 return { storage, assets, runner, sessions, character, book, close: async () => { await runner.close(); storage.close(); await rm(root, { recursive: true, force: true }); } };
}
const state = (schema: JsonObject, initialValues?: JsonObject, rulesSource?: string): JsonObject => ({ formatVersion: 1, schema, ...(initialValues === undefined ? {} : { initialValues }), ...(rulesSource === undefined ? {} : { rulesSource }) });

test('every opening saves its own frozen shared hp=20 plus B override hp=80 before selection', async () => {
 const a = randomUUID(), b = randomUUID();
 const f = await fixture({ alternate_greetings: ['B'], extensions: { dsh_airp: { state: state(hpSchema), openings: [{ id: a }, { id: b, initialOverrides: { hp: 80 } }] } } });
 try {
  const created = await f.sessions.createSession({ characterId: f.character.id }), greeting = created.messages[0];
  assert.equal(greeting.role, 'assistant'); if (greeting.role !== 'assistant') return;
  assert.deepEqual(greeting.candidates.map(candidate => candidate.stateAfter), [{ values: { hp: 20 } }, { values: { hp: 80 } }]);
  assert.deepEqual(greeting.candidates.map(candidate => candidate.openingId), [a, b]);
  const card = structuredClone(f.character.data); ((card.data as JsonObject).extensions as JsonObject).dsh_airp = { state: state(hpSchema, { hp: 99 }, 'registerVariableRules(z.object({hp:z.number()}).transform(v=>({hp:1})));') };
  await f.storage.saveAsset(f.character.id, f.character.revision, f.character.contentHash, f.character.name, { data: card, bindings: f.character.bindings });
  const data = structuredClone(f.book.data); (data.entries as JsonObject)['0'] = { uid: 0, comment: '[InitialVariables]', content: '{"hp":1}' };
  await f.storage.saveAsset(f.book.id, f.book.revision, f.book.contentHash, f.book.name, { data, bindings: f.book.bindings });
  const selected = await f.sessions.selectVariant({ sessionId: created.session.id, expectedRevision: created.session.revision, messageId: greeting.id, variantId: greeting.candidates[1].id });
  assert.deepEqual(selected.variables, { hp: 80 });
  const removed = await f.sessions.rollbackTo(selected.session.id, selected.session.revision, greeting.id);
  assert.deepEqual(removed.variables, { hp: 80 });
  assert.equal(removed.session.initialization.openingId, b);
  const read = await f.storage.resolveEffectiveState(removed.session.id);
  assert.deepEqual(read.source, { type: 'initialization', openingId: b });
  assert.deepEqual(read.values, { hp: 80 });
  await assert.rejects(f.sessions.variables.update({ actor: 'user', sessionId: removed.session.id }, { target: { type: 'session' }, expectedRevision: (await f.storage.resolveEffectiveState(removed.session.id)).revision, operations: [{ op: 'replace', path: 'hp', value: 30 }] }), { code: 'no-snapshot' });
  assert.deepEqual(f.storage.getMessagesForPrompt(created.session.id), []);
 } finally { await f.close(); }
});

test('explicit empty native initialValues excludes worldbook defaults and greeting preview does not commit writes', async () => {
 const empty: JsonObject = { type: 'object', properties: {}, required: [], additionalProperties: false };
 const f = await fixture({ first_mes: 'Hello{{setvar::hp::42}}{{setglobalvar::opening::yes}}', alternate_greetings: ['B{{setglobalvar::opening::no}}'], extensions: { dsh_airp: { state: state(empty, {}) } } });
 try {
  const created = await f.sessions.createSession({ characterId: f.character.id });
  assert.deepEqual(created.variables, {});
  assert.deepEqual(f.storage.getGlobals().values, {});
  assert.equal(created.messages[0].role, 'assistant');
  if (created.messages[0].role === 'assistant') assert.deepEqual(created.messages[0].candidates.map(candidate => candidate.stateAfter), [{values:{}}, {values:{}}]);
  assert.equal(created.session.initialization.sharedSource, 'character');
 } finally { await f.close(); }
});

test('opening overrides recursively merge objects, replace arrays and keep literal null', async () => {
 const schema: JsonObject = { type: 'object', properties: { stats: { type: 'object', properties: { hp: { type: 'number' }, mp: { type: 'number' } }, required: ['hp', 'mp'], additionalProperties: false }, bag: { type: 'array', items: { type: 'string' } }, place: { type: ['string', 'null'] } }, required: ['stats', 'bag', 'place'], additionalProperties: false };
 const f = await fixture({ extensions: { dsh_airp: { state: state(schema, { stats: { hp: 20, mp: 5 }, bag: ['key'], place: 'harbor' }), openings: [{ id: randomUUID(), initialOverrides: { stats: { hp: 80 }, bag: [], place: null } }] } } });
 try { assert.deepEqual((await f.sessions.createSession({ characterId: f.character.id })).variables, { stats: { hp: 80, mp: 5 }, bag: [], place: null }); }
 finally { await f.close(); }
});

test('worldbook initial-value EJS is resolved once in the worker and its preview writes are discarded', async () => {
 const f = await fixture({ extensions: { dsh_airp: { state: state(hpSchema) } } }, '<% setvar("sourceEffect",9,{scope:"global"}); %>{"hp":<%= 10+10 %>}');
 try {
  const created = await f.sessions.createSession({ characterId: f.character.id });
  assert.deepEqual(created.variables, { hp: 20 });
  assert.deepEqual(created.session.initialization.sharedState.values, { hp: 20 });
  assert.deepEqual(f.storage.getGlobals().values, {});
  const deleted = await f.sessions.rollbackTo(created.session.id, created.session.revision, created.messages[0].id);
  assert.deepEqual(deleted.variables, { hp: 20 });
 } finally { await f.close(); }
});

test('invalid configured values or any opening validation failure rejects the whole session without fallback', async () => {
 for (const airp of [
  { state: state(hpSchema, { hp: 'invalid' }) },
  { state: state(hpSchema, { hp: 20 }), openings: [{ id: randomUUID() }, { id: randomUUID(), initialOverrides: { hp: 101 } }] },
  { state: { formatVersion: 1, schema: hpSchema, initialValues: null } },
 ]) {
  const f = await fixture({ alternate_greetings: ['B'], extensions: { dsh_airp: airp } });
  try { await assert.rejects(f.sessions.createSession({ characterId: f.character.id })); assert.deepEqual(f.storage.listSessions(), []); assert.deepEqual(f.storage.getGlobals().values, {}); }
  finally { await f.close(); }
 }
});

test('even an empty opening body must validate its declared override before session creation', async () => {
 const f = await fixture({ alternate_greetings: [''], extensions: { dsh_airp: { state: state(hpSchema, { hp: 20 }), openings: [{ id: randomUUID() }, { id: randomUUID(), initialOverrides: { hp: 101 } }] } } });
 try { await assert.rejects(f.sessions.createSession({ characterId: f.character.id })); assert.deepEqual(f.storage.listSessions(), []); }
 finally { await f.close(); }
});

test('ordinary imported openings get stable resource IDs and malformed imported links are rejected', async () => {
 const f = await fixture({ alternate_greetings: ['B'], extensions: { dsh_airp: { state: state(hpSchema, { hp: 20 }) } } });
 try {
  const airp = ((f.character.data.data as JsonObject).extensions as JsonObject).dsh_airp as JsonObject;
  assert.equal(Array.isArray(airp.openings), true);
  const links = airp.openings as JsonObject[];
  assert.equal(links.length, 2);
  const first = await f.sessions.createSession({ characterId: f.character.id }), second = await f.sessions.createSession({ characterId: f.character.id });
  for (const created of [first, second]) {
   const greeting = created.messages[0]; assert.equal(greeting.role, 'assistant');
   if (greeting.role === 'assistant') assert.deepEqual(greeting.candidates.map(candidate => candidate.openingId), links.map(link => link.id));
  }
  const before = f.storage.listAssets();
  for (const openings of [[{ id: randomUUID() }], [{ id: 'invalid' }, { id: randomUUID() }]]) {
   await assert.rejects(f.assets.importAsset('character', new TextEncoder().encode(JSON.stringify({ name: 'Invalid', first_mes: 'A', alternate_greetings: ['B'], extensions: { dsh_airp: { openings } } })), 'json'));
  }
  assert.deepEqual(f.storage.listAssets(), before);
 } finally { await f.close(); }
});

test('authored rules initialize no-greeting consumers and selected snapshots never re-run rules', async () => {
 const f = await fixture({ first_mes: '', extensions: { dsh_airp: { state: state(hpSchema, { hp: 20 }, 'registerVariableRules(z.object({hp:z.number()}).transform(v=>({hp:v.hp+5})));') } } });
 try {
  const created = await f.sessions.createSession({ characterId: f.character.id });
  assert.deepEqual(created.variables, { hp: 25 });
  assert.deepEqual((await f.storage.getWorkingState(created.session.id)).values, { hp: 25 });
  const runtime = await f.sessions.messageRuntime({ sessionId: created.session.id, expectedRevision: created.session.revision, method: 'getVariables', args: { scope: 'local' } });
  assert.deepEqual(runtime.result, { hp: 25 });
  const id = randomUUID(), candidate = randomUUID();
  f.storage.insertMessage(created.session.id, { id, sessionId: created.session.id, position: 0, revision: 1, role: 'assistant', speaker: 'Mira', selectedCandidateId: candidate, candidates: [{ id: candidate, text: 'saved', stateAfter: { values: { hp: 50 } }, createdAt: 1, source: 'model', worldInfoTiming: {} }] });
  assert.deepEqual((await f.sessions.getSession(created.session.id)).variables, { hp: 50 });
 } finally { await f.close(); }
});

test('frozen stamp rebuilds time and random rule results after deleting the sole opening', async () => {
 const schema: JsonObject = { type: 'object', properties: { time: { type: 'number' }, random: { type: 'number' } }, required: ['time', 'random'], additionalProperties: false };
 const f = await fixture({ extensions: { dsh_airp: { state: state(schema, {}, 'registerVariableRules(z.object({}).transform(()=>({time:Date.now(),random:Math.random()})));') } } });
 try {
  const created = await f.sessions.createSession({ characterId: f.character.id });
  assert.equal(created.variables.time, created.session.initialization.stamp.nowMs);
  const deleted = await f.sessions.rollbackTo(created.session.id, created.session.revision, created.messages[0].id);
  assert.deepEqual(deleted.variables, created.variables);
 } finally { await f.close(); }
});

test('a final user reads and writes the prior assistant while historical edits do not propagate hp=50', async () => {
 const f = await fixture({ extensions: { dsh_airp: { state: state(hpSchema, { hp: 20 }) } } });
 try {
  const created = await f.sessions.createSession({ characterId: f.character.id }), sessionId = created.session.id, opening = created.messages[0];
  const user = randomUUID(); f.storage.insertMessage(sessionId, { id: user, sessionId, position: 1, revision: 1, role: 'user', speaker: 'User', text: 'next', extra: {} });
  const edited = await f.sessions.variables.update({ actor: 'user', sessionId }, { target: { type: 'session' }, expectedRevision: (await f.storage.resolveEffectiveState(sessionId)).revision, operations: [{ op: 'replace', path: 'hp', value: 30 }] });
  assert.deepEqual(edited.values, { hp: 30 });
  const read = await f.storage.resolveEffectiveState(sessionId);
  assert.deepEqual(read.source, { type: 'message', messageId: opening.id, candidateId: selectedCandidate(opening).id });
  assert.deepEqual(selectedCandidate(f.storage.getMessage(sessionId, opening.id) as typeof opening).stateAfter, { values: { hp: 30 } });
  await assert.rejects(f.sessions.selectVariant({ sessionId, expectedRevision: edited.revision.type === 'session' ? edited.revision.sessionRevision : 0, messageId: opening.id, variantId: selectedCandidate(opening).id }));
  await assert.rejects(f.sessions.rollbackTo(sessionId, edited.revision.type === 'session' ? edited.revision.sessionRevision : 0, opening.id));
  const id = randomUUID(), candidateId = randomUUID(); f.storage.insertMessage(sessionId, { id, sessionId, position: 2, revision: 1, role: 'assistant', speaker: 'Mira', selectedCandidateId: candidateId, candidates: [{ id: candidateId, text: 'later', stateAfter: { values: { hp: 50 } }, createdAt: 2, source: 'model', worldInfoTiming: {} }] });
  await f.sessions.messageRuntime({ sessionId, expectedRevision: f.storage.getSession(sessionId).revision, method: 'updateVariables', args: { scope: 'message', messageId: opening.id, candidateId: selectedCandidate(opening).id, variables: { hp: 5 } } });
  assert.deepEqual((await f.sessions.getSession(sessionId)).variables, { hp: 50 });
 } finally { await f.close(); }
});

test('frozen fallback entries never refill fields during later message processing or compilation', async () => {
 const schema: JsonObject = { type: 'object', properties: { hp: { type: 'number' } }, required: [], additionalProperties: false };
 const f = await fixture({ extensions: { dsh_airp: { state: state(schema) } } });
 try {
  const created = await f.sessions.createSession({ characterId: f.character.id }), snapshot = await f.storage.readSnapshot(created.session.id);
  const config = { variableDefinition: snapshot.session.variableDefinition, initialization: snapshot.session.initialization };
  const processed = await f.runner.run<import('../src/shared/core/compat.js').ProcessedMessage>('process', { text: 'later', role: 'user', mode: 'accept', variableConfiguration: config, state: { values: {}, worldInfoTiming: {} }, globals: {}, resources: snapshot.resources, metadata: snapshot.session.metadata, messages: [], view: { isMobile: false, firstDisplayedMessageId: null, inputText: '' } }, snapshot.session.initialization.stamp);
  assert.deepEqual(processed.nextState.values, {});
  const compiled = await f.runner.run<import('../src/shared/core/compat.js').CompileResult>('compile', { sessionId: created.session.id, variableConfiguration: config, messages: [], metadata: snapshot.session.metadata, state: { values: {}, worldInfoTiming: {} }, globals: {}, ...snapshot.resources, action: 'normal', budget: { contextTokens: 4096, outputTokens: 0 }, view: { isMobile: false, firstDisplayedMessageId: null, inputText: '' } }, snapshot.session.initialization.stamp);
  assert.deepEqual(compiled.nextState.values, {});
  assert.deepEqual(compiled.nextState.worldInfoTiming.templateInitializations, undefined);
 } finally { await f.close(); }
});

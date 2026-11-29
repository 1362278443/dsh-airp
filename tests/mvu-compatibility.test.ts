import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Storage } from '../src/host/storage/storage.js';
import { AssetService } from '../src/host/assets/assets.js';
import { CompatRunner } from '../src/host/runtime/compat-runner.js';
import { Sessions } from '../src/host/runtime/sessions.js';
import type { JsonObject } from '../src/shared/core/model.js';
import { randomUUID } from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import type { GenerateOptions, LlmCallConfig } from '@deepseek-ai/dsh-llm';
import { SessionSeq } from '@deepseek-ai/dsh-session';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { Generation } from '../src/host/generation/generation.js';
import { ModelBridge } from '../src/host/generation/model-bridge.js';
import { jsonObject } from '../src/shared/core/model.js';
import type { NativeAttemptLink } from '../src/shared/core/model.js';
import type { MvuEvaluationResult } from '../src/shared/mvu/mvu.js';
import { MVU_EVENTS } from '../src/shared/mvu/mvu.js';
import { createMvuState } from '../src/host/variables/mvu-initialization.js';
import type { ProcessedMessage } from '../src/shared/core/compat.js';
import type { VariableWorkerResult } from '../src/shared/variables/variables.js';

async function fixture(t: TestContext) {
 const root = await mkdtemp(join(tmpdir(), 'airp-mvu-compat-'));
 const storage = await Storage.open(root), assets = new AssetService(storage), runner = new CompatRunner();
 await assets.ensureDefaults();
 const sessions = new Sessions(storage, assets, runner, { defaultSelection: () => ({ provider: 'test', model: 'test' }), validate: async () => ({}) });
 t.after(async () => { await runner.close(); storage.close(); await rm(root, { force: true, recursive: true }); });
 return { storage, assets, runner, sessions };
}

test('an unchanged U149 MVU card initializes original InitVar data through its executable Zod script', async t => {
 const f = await fixture(t);
 const source = await readFile(new URL('../references/偶像大师U149.json', import.meta.url));
 const card = (await f.assets.importAsset('character', source, 'json')).assets.find(asset => asset.kind === 'character');
 assert.ok(card);
 const originalScripts = structuredClone((card.data.data as JsonObject).extensions);
 const view = await f.sessions.createSession({ characterId: card.id });
 const values = view.messages[0].role === 'assistant' ? view.messages[0].candidates[0].stateAfter : {values:{}};
 assert.deepEqual((values.values.stat_data as JsonObject)?.['橘爱丽丝'], { 好感度: 0 });
 assert.equal(Object.keys(values.values.stat_data as JsonObject).length, 13);
 assert.deepEqual((f.assets.getAsset('character', card.id).data.data as JsonObject).extensions, originalScripts, 'initialization does not rewrite the original card');
 assert.deepEqual(f.storage.getGlobals().values, {}, 'MVU initialization does not create a second global state store');
});

test('disabled YAML InitVar and original opening blocks produce isolated native candidate snapshots', async t => {
 const f = await fixture(t);
 const source = {
  spec: 'chara_card_v2', spec_version: '2.0', data: {
   name: 'Original MVU',
   first_mes: '<initvar>\nplayer:\n  hp: 5\n</initvar>\n<UpdateVariable>_.set("player.hp", 5, 8); // opening</UpdateVariable>',
   alternate_greetings: ['<initvar>{player:{hp:20}}</initvar><JSONPatch>[{"op":"delta","path":"/player/hp","value":2}]</JSONPatch>'],
   character_book: { name: 'MVU book', entries: [{ id: 0, comment: 'System [INITVAR] seed', enabled: false, content: 'player:\n  hp: 10\nlegacy: 99', keys: [] }] },
   extensions: { tavern_helper: { scripts: [{ id: 'schema', name: 'original schema', type: 'script', enabled: true, content: 'import { registerMvuSchema } from "https://cdn.jsdelivr.net/gh/StageDog/tavern_resource/dist/util/mvu_zod.js";\nconst Schema=z.object({player:z.object({hp:z.coerce.number().transform(v=>Math.min(v,100))})});\n$(()=>registerMvuSchema(()=>Schema));' }] } },
  },
 };
 const card = (await f.assets.importAsset('character', new TextEncoder().encode(JSON.stringify(source)), 'json')).assets.find(asset => asset.kind === 'character');
 assert.ok(card);
 const view = await f.sessions.createSession({ characterId: card.id });
 assert.equal(view.messages[0].role, 'assistant');
 if (view.messages[0].role !== 'assistant') return;
 assert.deepEqual(view.messages[0].candidates.map(candidate => candidate.stateAfter.values.stat_data), [{ player: { hp: 8 } }, { player: { hp: 22 } }]);
 const first = structuredClone(view.messages[0].candidates[0].stateAfter);
 const selected = await f.sessions.selectVariant({ sessionId: view.session.id, expectedRevision: view.session.revision, messageId: view.messages[0].id, variantId: view.messages[0].candidates[1].id });
 assert.deepEqual(selected.variables.stat_data, { player: { hp: 22 } });
 const saved = f.storage.getMessage(view.session.id, view.messages[0].id);
 assert.equal(saved.role, 'assistant');
 if (saved.role === 'assistant') assert.deepEqual(saved.candidates[0].stateAfter, first);
});

test('native root initial values coexist with worldbook stat_data and remain frozen in old sessions', async t => {
 const f = await fixture(t);
 const source = { name: 'Native and MVU', first_mes: 'First', alternate_greetings: ['<initvar>{hp:60}</initvar>Second'], character_book: { name: 'MVU scope', entries: [{ id: 0, comment: '[InitVar]', enabled: false, content: '{hp:40}', keys: [] }] }, extensions: {
  dsh_airp: { state: { formatVersion: 1, schema: { type: 'object', properties: { hp: { type: 'number', maximum: 100, readOnly: true }, note: { type: 'string' } }, required: ['hp', 'note'], additionalProperties: false }, initialValues: { hp: 20, note: 'native' } } },
  tavern_helper: { scripts: [{ id: 'scope-schema', enabled: true, content: 'registerMvuSchema(z.object({hp:z.number()}));' }] },
 } };
 const card = (await f.assets.importAsset('character', new TextEncoder().encode(JSON.stringify(source)), 'json')).assets.find(asset => asset.kind === 'character'); assert.ok(card);
 const view = await f.sessions.createSession({ characterId: card.id });
 assert.equal(view.messages[0].role, 'assistant'); if (view.messages[0].role !== 'assistant') return;
 assert.deepEqual(view.messages[0].candidates.map(candidate => ({ hp: candidate.stateAfter.values.hp, note: candidate.stateAfter.values.note, mvuHp: (candidate.stateAfter.values.stat_data as JsonObject).hp })), [{ hp: 20, note: 'native', mvuHp: 40 }, { hp: 20, note: 'native', mvuHp: 60 }]);
 const frozenSession = structuredClone(f.storage.getSession(view.session.id)), frozenMessages = f.storage.getMessagesForPrompt(view.session.id);
 const model = await f.runner.run<VariableWorkerResult>('variables', { action: 'item', definition: view.session.variableDefinition, state: {values: view.variables, mvu: view.mvu}, actor: 'model', operation: { op: 'replace', path: 'hp', value: 99 } }, view.session.initialization.stamp);
 assert.equal(model.ok, false); if (!model.ok) assert.equal(model.error.code, 'permission');
 const edited = structuredClone(card.data); ((edited.data as JsonObject).extensions as JsonObject).dsh_airp = { ...(((edited.data as JsonObject).extensions as JsonObject).dsh_airp as JsonObject), state: { ...(source.extensions.dsh_airp.state as unknown as JsonObject), initialValues: { hp: 25, note: 'edited' } } };
 await f.assets.saveAsset({ kind: 'character', id: card.id, name: card.name, expectedRevision: card.revision, expectedContentHash: card.contentHash, data: { data: edited, bindings: card.bindings } });
 assert.deepEqual(f.storage.getSession(view.session.id), frozenSession); assert.deepEqual(f.storage.getMessagesForPrompt(view.session.id), frozenMessages);
 const next = await f.sessions.createSession({ characterId: card.id });
 assert.equal(next.variables.hp, 25); assert.equal((next.variables.stat_data as JsonObject).hp, 40);
 assert.deepEqual(f.storage.getGlobals().values, {});
});

test('separate MVU metadata never bypasses native business-field validation', async t => {
 const f = await fixture(t), stamp = { nowMs: 12345, randomSeed: 'native-mvu' };
 const definition = { formatVersion: 1 as const, schema: { type: 'object', properties: { hp: { type: 'number' } }, required: ['hp'], additionalProperties: false }, mvu: { schemaScripts: [{ id: 'scope-schema', name: 'Original', content: 'registerMvuSchema(z.object({hp:z.number()}));' }] } };
 const state = createMvuState({ hp: 40 }); state.values.hp = 20;
 const initial = await f.runner.run<VariableWorkerResult>('variables', { action: 'initialize', definition, state }, stamp);
 assert.equal(initial.ok, true, JSON.stringify(initial)); if (!initial.ok) return;
 assert.equal(initial.state.values.hp, 20); assert.equal((initial.state.values.stat_data as JsonObject).hp, 40);
 assert.equal(Object.hasOwn(initial.state.values, 'schema'), false);
 const extra = await f.runner.run<VariableWorkerResult>('variables', { action: 'replace', definition, state: initial.state, actor: 'user', replacement: { ...initial.state.values, unrelated: 1 } }, stamp);
 assert.equal(extra.ok, false); if (!extra.ok) assert.equal(extra.error.code, 'schema');
 const explicit = { ...definition, schema: { ...definition.schema, properties: { ...definition.schema.properties, schema: { type: 'number' } } } };
 const valid = await f.runner.run<VariableWorkerResult>('variables', { action: 'initialize', definition: explicit, state: { ...state, values: { ...state.values, schema: 7 } } }, stamp);
 assert.equal(valid.ok, true, JSON.stringify(valid)); if (!valid.ok) return;
 assert.equal(valid.state.values.schema, 7);
 const edited = await f.runner.run<VariableWorkerResult>('variables', { action: 'item', definition: explicit, state: valid.state, actor: 'model', operation: { op: 'replace', path: 'schema', value: 8 } }, stamp);
 assert.equal(edited.ok, true, JSON.stringify(edited)); if (edited.ok) assert.equal(edited.state.values.schema, 8);
 const invalid = await f.runner.run<VariableWorkerResult>('variables', { action: 'initialize', definition: explicit, state: { ...state, values: { ...state.values, schema: 'invalid' } } }, stamp);
 assert.equal(invalid.ok, false); if (!invalid.ok) assert.equal(invalid.error.code, 'schema');
});

test('frozen opening indexes reach creation callbacks even across an empty opening', async t => {
 const f = await fixture(t);
 const source = {
  name: 'Opening indexes', first_mes: 'First opening', alternate_greetings: ['', 'Third opening'],
  character_book: { name: 'Opening book', entries: [{ id: 0, comment: '[InitVar]', enabled: false, content: '{opening:-1}', keys: [] }] },
  extensions: { tavern_helper: { scripts: [{ id: 'indexes', enabled: true, content: 'eventOn(Mvu.events.VARIABLE_INITIALIZED,(variables,swipe_id)=>{variables.stat_data.opening=swipe_id;});' }] } },
 };
 const card = (await f.assets.importAsset('character', new TextEncoder().encode(JSON.stringify(source)), 'json')).assets.find(asset => asset.kind === 'character');
 assert.ok(card);
 const view = await f.sessions.createSession({ characterId: card.id });
 assert.equal(view.messages[0].role, 'assistant');
 if (view.messages[0].role !== 'assistant') return;
 assert.deepEqual(view.messages[0].candidates.map(candidate => candidate.stateAfter.values.stat_data), [{ opening: 0 }, { opening: 2 }]);
 const saved = f.storage.getMessage(view.session.id, view.messages[0].id);
 assert.equal(saved.role, 'assistant');
 if (saved.role === 'assistant') assert.deepEqual(saved.candidates.map(candidate => candidate.stateAfter.values.stat_data), [{ opening: 0 }, { opening: 2 }]);
});

test('assistant acceptance persists the mutable before-update packet and body after ended callbacks', async t => {
 const f = await fixture(t);
 const source = {
  name: 'Before acceptance', first_mes: 'Original reply <UpdateVariable>_.set("n",1);</UpdateVariable>',
  character_book: { name: 'Before book', entries: [{ id: 0, comment: '[InitVar]', enabled: false, content: '{n:0}', keys: [] }] },
  extensions: { tavern_helper: { scripts: [{ id: 'before', enabled: true, content: `
   eventOn(Mvu.events.VARIABLE_UPDATE_ENDED,variables=>{variables.stat_data.n+=2;});
   eventOn(Mvu.events.BEFORE_MESSAGE_UPDATE,context=>{
    context.variables={...context.variables,stat_data:{n:context.variables.stat_data.n+4}};
    context.message_content='Rewritten reply';
   });
  ` }] } },
 };
 const card = (await f.assets.importAsset('character', new TextEncoder().encode(JSON.stringify(source)), 'json')).assets.find(asset => asset.kind === 'character');
 assert.ok(card);
 const view = await f.sessions.createSession({ characterId: card.id });
 const saved = f.storage.getMessage(view.session.id, view.messages[0].id);
 assert.equal(saved.role, 'assistant');
 if (saved.role !== 'assistant') return;
 assert.equal(saved.candidates[0].text, 'Rewritten reply');
 assert.deepEqual(saved.candidates[0].stateAfter.values.stat_data, { n: 7 });
 assert.deepEqual(view.variables.stat_data, { n: 7 });
 const snapshot = await f.storage.readSnapshot(view.session.id, 'prompt');
 const user = await f.runner.run<ProcessedMessage>('process', { text: 'User reply <UpdateVariable>_.set("n",1);</UpdateVariable>', role: 'user', mode: 'accept', variableConfiguration: { variableDefinition: snapshot.session.variableDefinition, initialization: snapshot.session.initialization }, state: snapshot.state, globals: snapshot.globals.values, resources: snapshot.resources, metadata: snapshot.session.metadata, messages: [], view: { isMobile: false, firstDisplayedMessageId: null, inputText: '' } }, snapshot.session.initialization.stamp);
 assert.match(user.text, /User reply/);
 assert.deepEqual(user.nextState.values.stat_data, { n: 3 }, 'user updates run ended callbacks but not assistant before-update');
});

test('before-update is absent for pure parse and unchanged assistant output and native validation checks its edits', async t => {
 const f = await fixture(t);
 const compatibility = { schemaScripts: [{ id: 'before-guard', name: 'Before guard', content: `
  eventOn(Mvu.events.BEFORE_MESSAGE_UPDATE,context=>{context.variables.stat_data.n='invalid';context.message_content='changed';});
 ` }] };
 for (const input of [{ text: '_.set("n",1);' }, { text: 'Unchanged assistant reply', messageContent: 'Unchanged assistant reply' }]) {
  const parsed = await f.runner.run<MvuEvaluationResult>('mvu', { action: 'message', compatibility, state: createMvuState({ n: 0 }), ...input }, { nowMs: 0, randomSeed: 'before-guard' });
  assert.ok(parsed.ok);
  if (!parsed.ok) continue;
  assert.equal(parsed.events.some(event => event.name === MVU_EVENTS.BEFORE_MESSAGE_UPDATE), false);
  assert.equal((parsed.state.values.stat_data as JsonObject).n, input.text.startsWith('_.set') ? 1 : 0);
 }
 const invalid = await f.runner.run<MvuEvaluationResult>('mvu', { action: 'message', compatibility, state: createMvuState({ n: 0 }), text: '_.set("n",1);', messageContent: 'Assistant reply', nativeSchema: { type: 'object', properties: { stat_data: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'], additionalProperties: false } }, required: ['stat_data'], additionalProperties: true } }, { nowMs: 0, randomSeed: 'before-guard' });
 assert.equal(invalid.ok, false, 'callback edits pass through the existing worker native boundary');
});

test('read-only message phases preserve metadata and run host begin and end callbacks once', async t => {
 const f = await fixture(t);
 const compatibility = { schemaScripts: [{ id: 'phases', name: 'Message phases', content: `
  eventOn(Mvu.events.VARIABLE_UPDATE_STARTED,values=>{values.started=(values.started??0)+1;values.display_data.retained='begin';});
  eventOn(Mvu.events.COMMAND_PARSED,(values,commands)=>{values.parsed=(values.parsed??0)+1;commands[0].args[1]=1;});
  eventOn(Mvu.events.SINGLE_VARIABLE_UPDATED,(data,path,oldValue,newValue)=>{if(newValue===1)data.n=10;});
  eventOn(Mvu.events.VARIABLE_UPDATE_ENDED,(values,before)=>{values.ended=(values.ended??0)+1;values.beforeN=before.stat_data.n;});
 ` }] };
 const before = createMvuState({ n: 0 }), events: string[] = [];
 const begin = await f.runner.run<MvuEvaluationResult>('mvu', { action: 'message', messagePhase: 'begin', messageBefore: before, compatibility, state: before, text: '_.set("n",4); _.add("n",1);' }, { nowMs: 0, randomSeed: 'phases' });
 assert.ok(begin.ok);
 if (!begin.ok) return;
 assert.equal((begin.state.values.stat_data as JsonObject).n, 0, 'begin does not apply commands');
 assert.equal(begin.successCount, 0);
 assert.deepEqual(begin.commands?.map(command => command.args), [['"n"', 1], ['"n"', '1']]);
 events.push(...begin.events.map(event => event.name));
 let working = begin.state;
 for (const command of begin.commands ?? []) {
  const updated = await f.runner.run<MvuEvaluationResult>('mvu', { action: 'message', messagePhase: 'command', messageBefore: before, compatibility, state: working, text: '', commands: [command] }, { nowMs: 0, randomSeed: 'phases' });
  assert.ok(updated.ok);
  if (!updated.ok) return;
  assert.equal(updated.successCount, 1);
  assert.equal((updated.state.mvu!.display_data as JsonObject).retained, 'begin');
  assert.equal((updated.state.values.stat_data as JsonObject).$internal, undefined, 'metadata remains separated during command stages');
  events.push(...updated.events.map(event => event.name));
  working = updated.state;
 }
 assert.equal((working.values.stat_data as JsonObject).n, 11, 'each command consumes prior mutable SINGLE callback results');
 const end = await f.runner.run<MvuEvaluationResult>('mvu', { action: 'message', messagePhase: 'end', messageBefore: before, compatibility, state: working, text: '', commands: [] }, { nowMs: 0, randomSeed: 'phases' });
 assert.ok(end.ok);
 if (!end.ok) return;
 events.push(...end.events.map(event => event.name));
 assert.equal(end.state.values.started, 1); assert.equal(end.state.values.parsed, 1); assert.equal(end.state.values.ended, 1); assert.equal(end.state.values.beforeN, 0);
 assert.equal((end.state.mvu!.display_data as JsonObject).retained, 'begin');
 assert.equal((end.state.values.stat_data as JsonObject).$internal, undefined);
 assert.equal(events.filter(name => name === MVU_EVENTS.VARIABLE_UPDATE_STARTED).length, 1);
 assert.equal(events.filter(name => name === MVU_EVENTS.COMMAND_PARSED).length, 1);
 assert.equal(events.filter(name => name === MVU_EVENTS.VARIABLE_UPDATE_ENDED).length, 1);
 assert.equal(events.filter(name => name === MVU_EVENTS.SINGLE_VARIABLE_UPDATED).length, 2);
});

test('split MVU update syntax settles once through native generation and candidate storage', async t => {
 const f = await fixture(t), selection = { provider: 'test', model: 'test' };
 const source = {
  name: 'Stream MVU', first_mes: 'Start', character_book: { name: 'Stream book', entries: [{ id: 0, comment: '[InitVar]', enabled: false, content: '{n:0,beforeCount:0}', keys: [] }] },
  extensions: { tavern_helper: { scripts: [{ id: 'before-stream', enabled: true, content: `
   eventOn(Mvu.events.BEFORE_MESSAGE_UPDATE,context=>{
    context.variables.stat_data.n+=10;
    context.variables.stat_data.beforeCount++;
    context.message_content='Final rewritten reply';
   });
  ` }] } },
 };
 const card = (await f.assets.importAsset('character', new TextEncoder().encode(JSON.stringify(source)), 'json')).assets.find(asset => asset.kind === 'character');
 assert.ok(card);
 const view = await f.sessions.createSession({ characterId: card.id });
 // ModelBridge consumes only these Cordis services in this isolated native-provider fixture.
 const context = {
  agentDefaultModel: { currentSelection: () => selection }, agents: { get: () => ({ options: {} }) },
  sessionQuery: { observeSession: async () => ({ projections: { values: { modelSelection: { next: selection } } }, [Symbol.dispose]() {} }) },
  llm: { resolveModelInfo: async () => ({ context: { contextWindow: 8192 } }), prepareCall: async (config: LlmCallConfig) => ({ config: { ...config, maxTokens: 700 }, context: { contextWindow: 8192 }, stream: () => { throw Error('The native provider owns execution'); } }) },
 } as unknown as Context;
 const models = new ModelBridge(context), generation = new Generation(f.storage, f.runner, models, f.sessions);
 try {
  const input = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Continue' }] });
  const link: NativeAttemptLink = { inputMessageId: input.id, inputMessage: jsonObject(JSON.parse(JSON.stringify(input))), markerMessageId: randomUUID(), turn: 1, step: 1, attemptId: randomUUID(), assistantMessageId: null, settlementSeq: null, eventType: null, forwarded: false, request: null, canonicalMessageId: null, canonicalVariantId: null };
  const run = await generation.prepare({ sessionId: view.session.id, expectedRevision: view.session.revision, requestId: randomUUID(), action: 'normal', input: 'Continue', view: { isMobile: false, firstDisplayedMessageId: null, inputText: 'Continue' } }, link, async () => {}, new AbortController().signal, () => {});
  try {
   const native: GenerateOptions = { ...selection, maxTokens: 700, messages: [], tools: [] };
   generation.forward(run, native);
   const chunks = ['Reply <JSON', 'Patch>[{"op":"delta","path":"/n","value":2}]</JSONPatch>'];
   const event = (text: string, seq: number): SessionEvent<'assistant/message'> => ({ type: 'assistant/message', seq: SessionSeq(seq), time: Date.now(), surfaceOp: 'append', data: { turn: 1, step: 1, message: createAssistantMessage({ source: selection, content: [{ type: 'text', text }] }), stream: [{ type: 'text-chunks', time0: 1, index: 0, dt: [], texts: [text] }] } });
   await generation.advanceBody(run, event(chunks[0], 10));
   await generation.advanceBody(run, event(chunks[1], 11));
   assert.equal((run.attempt.workingState.values.stat_data as JsonObject).n, 0, 'incomplete streamed syntax does not write a partial update');
   assert.equal((run.attempt.workingState.values.stat_data as JsonObject).beforeCount, 0, 'streaming does not dispatch before-update');
   await generation.finishBody(run, 'stop');
   await generation.finishBody(run, 'stop');
   assert.equal((run.attempt.workingState.values.stat_data as JsonObject).n, 12, 'finalization applies the command and before-update exactly once');
   assert.equal((run.attempt.workingState.values.stat_data as JsonObject).beforeCount, 1);
   assert.equal(run.attempt.partial, 'Final rewritten reply');
   await generation.settle(run.attempt, event(chunks.join(''), 12), 'completed');
   await generation.notify(run);
   const accepted = await f.sessions.getSession(view.session.id);
   assert.deepEqual(accepted.variables.stat_data, { n: 12, beforeCount: 1 });
   const reply = accepted.messages.at(-1);
   assert.equal(reply?.role, 'assistant');
   if (reply?.role === 'assistant') {
    assert.equal(reply.candidates[0].text, 'Final rewritten reply');
    assert.deepEqual(reply.candidates[0].stateAfter.values.stat_data, { n: 12, beforeCount: 1 });
   }
   assert.equal((accepted.messages[0].role === 'assistant' ? accepted.messages[0].candidates[0].stateAfter.values.stat_data as JsonObject : {}).n, 0, 'the earlier opening snapshot remains unchanged');
  } finally { run.release(); await run.done; }
 } finally { await generation.close(); }
});

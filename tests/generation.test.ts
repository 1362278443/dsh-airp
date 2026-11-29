import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import { createAssistantMessage, createUserMessage, MessageId, freezeMessage } from '@deepseek-ai/dsh-llm';
import type { GenerateOptions, LlmCallConfig } from '@deepseek-ai/dsh-llm';
import { SessionSeq } from '@deepseek-ai/dsh-session';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { Storage } from '../src/host/storage/storage.js';
import { AssetService } from '../src/host/assets/assets.js';
import { Sessions } from '../src/host/runtime/sessions.js';
import { Generation } from '../src/host/generation/generation.js';
import { ModelBridge } from '../src/host/generation/model-bridge.js';
import { CompatRunner } from '../src/host/runtime/compat-runner.js';
import type { CompileInput, DisplayInput, MessageInput } from '../src/shared/core/compat.js';
import type { EvaluationStamp, GenerationAction, NativeAttemptLink } from '../src/shared/core/model.js';
import { compilePrompt, processMessage, renderMessages } from '../src/compat/luker/compiler.js';
import { createEvaluationEnv } from '../src/compat/luker/macros.js';
import { initializeTokenizer } from '../src/compat/luker/tokenizer.js';
import { prepareSPresetRequest } from '../src/host/spreset/spreset-request.js';
import { countTextTokens } from '../src/compat/luker/tokenizer.js';
import { processSPresetOutput } from '../src/host/spreset/spreset-output.js';
import { selectedCandidate } from '../src/shared/core/message.js';
import { validateGenerationEvent } from '../src/shared/core/protocol.js';
import type { GenerateRequest, GenerationEvent } from '../src/shared/core/protocol.js';

class InlineRunner extends CompatRunner {
  failAssistant = false;
  lastDisplay: DisplayInput | undefined;
  override async run<T>(op: 'compile' | 'process' | 'display' | 'output' | 'variables' | 'initialization', input: unknown, stamp: EvaluationStamp): Promise<T> {
    if (op === 'variables' || op === 'initialization') return super.run<T>(op, input, stamp);
    if (op === 'display') this.lastDisplay = structuredClone(input as DisplayInput);
    if (op === 'output') return await processSPresetOutput(input as never, stamp) as T;
    const value = input as CompileInput & MessageInput & DisplayInput;
    if (this.failAssistant && op === 'process' && value.role === 'assistant') throw new Error('isolated process failure');
    const env = createEvaluationEnv(stamp, value.state, value.globals);
    return await (op === 'compile' ? prepareSPresetRequest(value, await compilePrompt(value, env), stamp, countTextTokens) : op === 'process' ? processMessage(value, env) : renderMessages(value, env)) as T;
  }
}

test('unselected character prevents model resolution and leaves chat history unchanged', async () => {
 const root=await mkdtemp(join(tmpdir(),'airp-no-character-')),storage=await Storage.open(root),assets=new AssetService(storage),runner=new InlineRunner();
 try {
  await assets.ensureDefaults();
  const session=storage.createSession({ metadata:{title:'Retained',worldbookIds:[],legacy:{}}, characterId:null, model:{provider:'deepseek-official',model:'test'}, createdAt:1, variableDefinition: { formatVersion: 1, schema: { type: 'object', properties: {}, required: [], additionalProperties: false } }, initialization: { sharedSource: 'empty', sharedState: { values: {} }, openings: [], openingId: null, stamp: { nowMs: 1, randomSeed: 'fixture' } } });
  const models={resolve:async()=>{throw Error('model must not resolve before choosing a character');}} as unknown as ModelBridge;
  const generation=new Generation(storage,runner,models,{} as Sessions);
  await assert.rejects(generation.preview({sessionId:session.id,expectedRevision:session.revision,requestId:randomUUID(),action:'normal',input:'hello',view:{isMobile:false,firstDisplayedMessageId:null,inputText:'hello'}},new AbortController().signal),{code:'invalid-request',message:'请先选择角色再发送消息'});
  assert.deepEqual(storage.getSession(session.id),session);
  assert.deepEqual(storage.listAttempts(session.id),[]);
 } finally {await runner.close();storage.close();await rm(root,{recursive:true,force:true});}
});

test('native settlement commits normal replies and regeneration candidates while preserving cancelled output', async () => {
  const bytes = await readFile(new URL('../assets/tokenizers/deepseek.json', import.meta.url));
  await initializeTokenizer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const root = await mkdtemp(join(tmpdir(), 'airp-generation-'));
  const storage = await Storage.open(root), assets = new AssetService(storage), runner = new InlineRunner();
  const selection = { provider: 'native-provider', model: 'native-model' };
  const ctx = {
    agentDefaultModel: { currentSelection: () => selection }, agents: { get: () => ({ options: {} }) },
    sessionQuery: { observeSession: async () => ({ projections: { values: { modelSelection: { next: selection } } }, [Symbol.dispose]() {} }) },
    llm: { resolveModelInfo: async () => ({ context: { contextWindow: 8192 } }), prepareCall: async (config: LlmCallConfig) => ({ config: { ...config, maxTokens: 700, temperature: 0.4 }, context: { contextWindow: 8192 }, stream: () => { throw Error('AIRP must never execute its own prepared stream'); } }) },
  } as unknown as Context;
  const models = new ModelBridge(ctx), sessions = new Sessions(storage, assets, runner, models), generation = new Generation(storage, runner, models, sessions);
  try {
    const imported = await assets.importAsset('character', new TextEncoder().encode(JSON.stringify({ name: 'Mira', description: 'Harbor', first_mes: '' })), 'json');
    let view = await sessions.createSession({ characterId: imported.assets[0].id });
    const emptySession = storage.getSession(view.session.id), emptyGlobals = storage.getGlobals();
    await assert.rejects(generation.preview({ sessionId: view.session.id, expectedRevision: view.session.revision, requestId: randomUUID(), action: 'regenerate', view: { isMobile: false, firstDisplayedMessageId: null, inputText: 'unsent draft' } }, new AbortController().signal), { code: 'invalid-request' });
    assert.deepEqual(storage.getSession(view.session.id), emptySession);
    assert.deepEqual(storage.getGlobals(), emptyGlobals);
    const legacyPreset = storage.getAsset(storage.getSettings().data.defaultPresetId!);
    const settings = storage.getSettings();
    await storage.saveSettings(settings.revision, settings.contentHash, { ...settings.data, globalRegex: [{
      id: 'user-display', scriptName: 'user-display', findRegex: '/hello/', replaceString: 'hello', placement: [1],
      markdownOnly: true, promptOnly: false, disabled: false, runOnEdit: false, pluginOnly: false,
      minDepth: null, maxDepth: null, substituteRegex: 0, trimStrings: [], extensions: {},
    }] });
    legacyPreset.data.use_sysprompt = false;
    await storage.saveAsset(legacyPreset.id, legacyPreset.revision, legacyPreset.contentHash, legacyPreset.name, { data: legacyPreset.data, bindings: legacyPreset.bindings });
    let turn = 0;
    const events: GenerationEvent[] = [];
    const prepare = async (action: GenerationAction, input?: string) => {
      const request = { sessionId: view.session.id, expectedRevision: view.session.revision, requestId: randomUUID(), action, input, view: { isMobile: false, firstDisplayedMessageId: null, inputText: input ?? 'unsent draft' } };
      const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: input ?? action }] });
      const link: NativeAttemptLink = { inputMessageId: message.id, inputMessage: JSON.parse(JSON.stringify(message)), markerMessageId: randomUUID(), turn: ++turn, step: 1, attemptId: randomUUID(), assistantMessageId: null, settlementSeq: null, eventType: null, forwarded: false, request: null, canonicalMessageId: null, canonicalVariantId: null };
      const run = await generation.prepare(request, link, async event => { events.push(event); }, new AbortController().signal, () => {});
      try {
        if (action === 'regenerate' || action === 'candidate') {
          assert.deepEqual(run.attempt.view, request.view);
          assert.equal(run.attempt.preparedChatML.some(message => message.content.includes('unsent draft')), false);
        }
        const native: GenerateOptions = { ...selection, maxTokens: 700, temperature: 0.4, messages: [], system: 'native coding trajectory', tools: [] };
        const forwarded = generation.forward(run, Object.freeze(native));
        assert.equal(forwarded.system, undefined);
        assert.equal(forwarded.messages[0].role, 'system');
        assert.equal(forwarded.messages[1].role, 'user');
        assert.ok(forwarded.messages.slice(1).every(message => message.role !== 'system'));
        for (let index = 1; index < forwarded.messages.length; index++) assert.notEqual(forwarded.messages[index].role, forwarded.messages[index - 1].role);
        assert.deepEqual(forwarded.tools, []);
        assert.deepEqual(run.attempt.native!.request!.messages, JSON.parse(JSON.stringify(forwarded.messages)));
        assert.throws(() => generation.forward(run, native), { code: 'model-error' });
        assert.throws(() => storage.mutateSession(view.session.id, run.attempt.startedRevision, () => {}), { code: 'busy' });
        assert.equal(storage.getAttempt(view.session.id, request.requestId)!.status, 'running');
        return { run, request };
      } catch (error) { run.release(); await run.done; throw error; }
    };
    const finish = async (action: GenerationAction, text: string, input?: string, cancelled = false) => {
      const prepared = await prepare(action, input);
      const message = createAssistantMessage({ source: selection, content: [{ type: 'text', text }] });
      const event: SessionEvent<'assistant/message'> = { type: 'assistant/message', seq: SessionSeq(turn * 10), time: Date.now(), surfaceOp: 'append', data: { turn, step: 1, message, stream: [{ type: 'text-chunks', time0: 1, index: 0, dt: [], texts: [text] }, { type: 'chunk', time: 2, chunk: { type: 'finish', reason: { kind: 'stop' } } }], ...(cancelled ? { interrupted: true as const } : {}) } };
      try { await generation.settle(prepared.run.attempt, event, cancelled ? 'cancelled' : 'completed'); await generation.notify(prepared.run); }
      finally { prepared.run.release(); await prepared.run.done; }
      view = await sessions.getSession(view.session.id);
      return { ...prepared, event };
    };
    const first = await finish('normal', 'reply1{{setvar::turn::1}}', 'hello{{incvar::userCount}}');
    assert.equal(first.run.attempt.status, 'completed', first.run.attempt.error?.message);
    assert.equal(runner.lastDisplay?.messages.find(message => message.role === 'user')?.createdAt, first.run.attempt.createdAt, 'history macros must receive the trusted user acceptance timestamp');
    assert.equal(view.messages[0].id, first.run.attempt.native!.inputMessageId);
    assert.equal(view.messages[0].role === 'user' ? view.messages[0].text : '', 'hello1');
    assert.equal(view.messages[0].role === 'user' ? view.messages[0].sourceText : '', 'hello{{incvar::userCount}}');
    assert.equal(first.run.attempt.workingState.values.userCount, 1);
    assert.equal(view.messages[1].id, first.event.data.message.id);
    assert.equal(selectedCandidate(view.messages[1]).text, 'reply1');
    assert.equal(first.run.attempt.rawReply!.id, first.event.data.message.id);
    assert.equal(first.run.attempt.native!.canonicalVariantId, view.messages[1].selectedCandidateId);
    assert.equal((await generation.duplicate(first.request))!.status, 'completed');
    const saved = storage.getSession(view.session.id), savedAttempts = storage.listAttempts(view.session.id);
    const preview = await generation.preview({ sessionId: view.session.id, requestId: randomUUID(), expectedRevision: view.session.revision, action: 'regenerate', view: { isMobile: false, firstDisplayedMessageId: null, inputText: 'unsent draft' } }, new AbortController().signal);
    assert.equal(preview.messages[0].role, 'system');
    assert.equal(preview.messages[1].role, 'user');
    assert.equal(preview.messages.at(-1)!.role, 'user');
    assert.ok(preview.messages.slice(1).every(message => message.role !== 'system'));
    assert.deepEqual(storage.getSession(view.session.id), saved);
    assert.deepEqual(storage.listAttempts(view.session.id), savedAttempts);
    const original = structuredClone(view.messages[1]);
    const regenerated = await finish('candidate', 'reply2{{setvar::turn::2}}');
    assert.equal(regenerated.run.attempt.targetMessageId, original.id);
    assert.equal(regenerated.run.attempt.workingState.values.userCount, 1);
    assert.equal(regenerated.run.attempt.preparedChatML.some(message => message.content.includes('{{incvar::userCount}}')), false);
    assert.equal(regenerated.run.attempt.targetVariantId, original.selectedCandidateId);
    assert.equal(view.messages.length, 2);
    assert.equal(view.messages[1].candidates.length, 2);
    assert.deepEqual(view.messages[1].candidates[0], original.candidates[0]);
    assert.equal(selectedCandidate(view.messages[1]).text, 'reply2');
    assert.deepEqual(selectedCandidate(view.messages[1]).stateAfter.values, { userCount: 1, turn: view.variables.turn });
    assert.equal(view.variables.turn, '2');
    const completedEvent = events.findLast(event => event.type === 'completed')!;
    assert.equal(validateGenerationEvent(completedEvent).type, 'completed');
    assert.equal(Object.hasOwn(completedEvent, 'draft'), false);
    assert.throws(() => validateGenerationEvent({ ...completedEvent, draft: 'not executable' }));
    const before = structuredClone(view);
    const cancelled = await finish('candidate', 'uncommitted prefix', undefined, true);
    assert.equal(cancelled.run.attempt.status, 'cancelled');
    assert.equal(cancelled.run.attempt.rawReply!.id, cancelled.event.data.message.id);
    assert.deepEqual(view.messages[1].candidates.slice(0, 2), before.messages[1].candidates);
    assert.equal(selectedCandidate(view.messages[1]).text, 'uncommitted prefix');
    const afterCancellation = structuredClone(view.messages);
    const missing = await prepare('candidate');
    try { await generation.settle(missing.run.attempt, undefined, 'completed'); }
    finally { missing.run.release(); await missing.run.done; }
    assert.equal(missing.run.attempt.status, 'error');
    assert.deepEqual(storage.getMessagesForPrompt(view.session.id), afterCancellation);
    view = await sessions.getSession(view.session.id);
    const pending = await prepare('candidate');
    pending.run.release(); await pending.run.done;
    assert.equal(storage.getAttempt(view.session.id, pending.request.requestId)!.status, 'running');
    assert.equal(storage.getSession(view.session.id).activeAttemptId, pending.request.requestId);
    const raw = freezeMessage({ id: MessageId(randomUUID()), role: 'assistant', source: { kind: 'model', ...selection }, content: [{ type: 'text', text: 'recovered' }] });
    const event: SessionEvent<'assistant/message'> = { type: 'assistant/message', seq: SessionSeq(turn * 10), time: 1, surfaceOp: 'append', data: { turn, step: 1, message: raw, stream: [{ type: 'text-chunks', time0: 1, index: 0, dt: [], texts: ['recovered'] }, { type: 'chunk', time: 2, chunk: { type: 'finish', reason: { kind: 'stop' } } }] } };
    await generation.settle(storage.getAttempt(view.session.id, pending.request.requestId)!, event, 'completed');
    assert.equal(selectedCandidate(storage.getMessagesForPrompt(view.session.id)[1]).text, 'recovered');
    assert.equal(storage.getMessagesForPrompt(view.session.id)[1].candidates.length, 4);
    const invalidTarget = storage.getAttempt(view.session.id, pending.request.requestId)!;
    invalidTarget.status = 'running'; invalidTarget.targetMessageId = null;
    const settledSession = storage.getSession(view.session.id), settledGlobals = storage.getGlobals();
    await generation.settle(invalidTarget, event, 'completed');
    assert.equal(invalidTarget.status, 'completed', 'the durable settled attempt wins over a stale caller object');
    assert.deepEqual(storage.getSession(view.session.id), settledSession);
    assert.deepEqual(storage.getGlobals(), settledGlobals);
    view = await sessions.getSession(view.session.id);
    const candidatesBeforeReset = structuredClone(view.messages[1].candidates);
    const resetCancelled = await finish('regenerate', 'cancelled replacement', undefined, true);
    assert.equal(resetCancelled.run.attempt.status, 'cancelled');
    assert.equal(view.messages[1].candidates.length, 1);
    assert.equal(selectedCandidate(view.messages[1]).text, 'cancelled replacement');
    assert.ok(!candidatesBeforeReset.some(candidate => candidate.id === selectedCandidate(view.messages[1]).id));
    const replacement = await finish('regenerate', 'replacement{{setvar::turn::4}}');
    assert.equal(replacement.run.attempt.status, 'completed');
    assert.equal(view.messages[1].id, original.id);
    assert.deepEqual(view.messages[1].candidates.map(variant => variant.text), ['replacement']);
    assert.equal(selectedCandidate(view.messages[1]).text, 'replacement');
    assert.equal(view.variables.turn, '4');
    assert.deepEqual(selectedCandidate(view.messages[1]).stateAfter.values, { userCount: 1, turn: view.variables.turn });
    assert.equal(storage.getAttempt(view.session.id, first.request.requestId)!.rawReply!.id, first.event.data.message.id);
    view = await sessions.getSession(view.session.id);
    const waitingRun = await prepare('normal', '{{incvar::accepted}}waiting user');
    await generation.settle(waitingRun.run.attempt, undefined, 'cancelled');
    waitingRun.run.release(); await waitingRun.run.done;
    view = await sessions.getSession(view.session.id);
    const waitingSession = storage.getSession(view.session.id), waitingGlobals = storage.getGlobals();
    const waitingUser = structuredClone(storage.getLastMessage(waitingSession.id)!);
    assert.equal(waitingUser.role, 'user');
    assert.equal(waitingUser.role === 'user' ? waitingUser.text : '', '1waiting user');
    assert.equal(view.variables.accepted, undefined);
    view = await sessions.editMessage(view.session.id, view.session.revision, waitingUser.id, '{{incvar::accepted}}edited waiting user');
    const retryState = await storage.getWorkingState(view.session.id);
    await assert.rejects(prepare('candidate'), { code: 'invalid-request' });
    const retryPreview = await generation.preview({ sessionId: view.session.id, expectedRevision: view.session.revision, requestId: randomUUID(), action: 'regenerate', view: { isMobile: false, firstDisplayedMessageId: null, inputText: 'unsent draft' } }, new AbortController().signal);
    assert.ok(retryPreview.compiled.chatml.some(message => message.role === 'user' && message.content.includes('1edited waiting user')));
    assert.deepEqual(await storage.getWorkingState(view.session.id), retryState);
    assert.deepEqual(storage.getGlobals().values, waitingGlobals.values);
    const retryCancelled = await finish('regenerate', 'cancelled retry', undefined, true);
    assert.equal(retryCancelled.run.attempt.status, 'cancelled');
    const cancelledRetry = view.messages.at(-1)!;
    assert.equal(cancelledRetry.role, 'assistant');
    assert.equal(selectedCandidate(cancelledRetry).text, 'cancelled retry');
    assert.equal(selectedCandidate(cancelledRetry).stateAfter.values.accepted, 1);
    const retried = await finish('regenerate', 'reply after retry');
    assert.equal(retried.run.attempt.status, 'completed', retried.run.attempt.error?.message);
    assert.equal(retried.run.attempt.targetMessageId, cancelledRetry.id);
    assert.equal(retried.run.attempt.targetVariantId, selectedCandidate(cancelledRetry).id);
    assert.deepEqual(view.messages.map(message => message.role), ['user', 'assistant', 'user', 'assistant']);
    assert.equal(view.messages[2].id, waitingUser.id);
    assert.equal(view.messages[2].role === 'user' ? view.messages[2].text : '', '1edited waiting user');
    assert.equal(view.messages[2].role === 'user' ? view.messages[2].sourceText : '', '{{incvar::accepted}}edited waiting user');
    assert.equal(Object.hasOwn(view.messages[2], 'candidates'), false);
    assert.equal(selectedCandidate(view.messages[3]).text, 'reply after retry');
    assert.equal(view.variables.accepted, 1);
    assert.equal(retried.run.attempt.workingState.values.accepted, 1);
    assert.deepEqual(storage.getGlobals().values, waitingGlobals.values);
    const beforeProcessFailure = structuredClone(view.messages);
    runner.failAssistant = true;
    const processFailure = await finish('regenerate', 'native successful reply');
    runner.failAssistant = false;
    assert.equal(processFailure.run.attempt.status, 'error');
    assert.deepEqual(view.messages, beforeProcessFailure);
    assert.equal(events.at(-1)!.type, 'error');
    assert.equal((events.at(-1) as Extract<GenerationEvent, { type: 'error' }>).nativeFailure, false);
    assert.equal((events.at(-1) as Extract<GenerationEvent, { type: 'error' }>).message, 'isolated process failure');
    for (const action of ['swipe', 'continue', 'impersonate']) {
      const invalid = { ...first.request, action } as unknown as GenerateRequest;
      assert.throws(() => generation.duplicate(invalid), { code: 'invalid-request' });
      await assert.rejects(generation.preview(invalid, new AbortController().signal), { code: 'invalid-request' });
    }

  } finally { await generation.close(); await runner.close(); storage.close(); await rm(root, { recursive: true, force: true }); }
});

async function replayFixture(real = false) {
 const bytes = await readFile(new URL('../assets/tokenizers/deepseek.json', import.meta.url));
 await initializeTokenizer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
 const root = await mkdtemp(join(tmpdir(), 'airp-replay-')), storage = await Storage.open(root), assets = new AssetService(storage), runner = real ? new CompatRunner() : new InlineRunner();
 const selection = { provider: 'native-provider', model: 'native-model' };
 const ctx = { agentDefaultModel: { currentSelection: () => selection }, agents: { get: () => ({ options: {} }) }, sessionQuery: { observeSession: async () => ({ projections: { values: { modelSelection: { next: selection } } }, [Symbol.dispose]() {} }) }, llm: { resolveModelInfo: async () => ({ context: { contextWindow: 8192 } }), prepareCall: async (config: LlmCallConfig) => ({ config: { ...config, maxTokens: 700 }, context: { contextWindow: 8192 }, stream: () => { throw Error('native execution only'); } }) } } as unknown as Context;
 const models = new ModelBridge(ctx), sessions = new Sessions(storage, assets, runner, models), generation = new Generation(storage, runner, models, sessions);
 const character = (await assets.importAsset('character', new TextEncoder().encode(JSON.stringify({ name: 'Mira', first_mes: '', ...(real ? {extensions:{dsh_airp:{state:{formatVersion:1,schema:{type:'object',properties:{localCount:{type:'number'},hp:{type:'number'},name:{type:'string',readOnly:true}},required:['localCount','hp','name'],additionalProperties:false},initialValues:{localCount:0,hp:20,name:'old'}}}}} : {}) })), 'json')).assets[0];
 if(real){const defaults=await assets.ensureDefaults();const preset=storage.getAsset(defaults.presetId);preset.data.prompts=[{identifier:'rule',role:'system',content:'<% setvar("name","authored") %>rules'},{identifier:'chatHistory',marker:true}];preset.data.prompt_order=[{character_id:100001,order:[{identifier:'rule',enabled:true},{identifier:'chatHistory',enabled:true}]}];await storage.saveAsset(preset.id,preset.revision,preset.contentHash,preset.name,{data:preset.data,bindings:preset.bindings});}
 let view = await sessions.createSession({ characterId: character.id }), turn = 0;
 const round = async (action: GenerationAction, input?: string) => {
  view = await sessions.getSession(view.session.id);
  const user = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: input ?? action }] });
  const request = { sessionId: view.session.id, expectedRevision: view.session.revision, requestId: randomUUID(), action, input, view: { isMobile: false, firstDisplayedMessageId: null, inputText: input ?? '' } };
  const native: NativeAttemptLink = { inputMessageId: user.id, inputMessage: JSON.parse(JSON.stringify(user)), markerMessageId: randomUUID(), turn: ++turn, step: 1, attemptId: null, assistantMessageId: null, settlementSeq: null, eventType: null, forwarded: false, request: null, canonicalMessageId: null, canonicalVariantId: null };
  const run = await generation.prepare(request, native, async () => {}, new AbortController().signal, () => {});
  try {
   generation.forward(run, { ...selection, maxTokens: 700, messages: [], tools: [] });
   const message = createAssistantMessage({ source: selection, content: [{ type: 'text', text: 'reply' }] });
   await generation.settle(run.attempt, { type: 'assistant/message', seq: SessionSeq(turn * 10), time: Date.now(), surfaceOp: 'append', data: { turn, step: 1, message, stream: [{ type: 'chunk', time: 1, chunk: { type: 'finish', reason: { kind: 'stop' } } }] } }, 'completed');
  } finally { run.release(); await run.done; view = await sessions.getSession(view.session.id); }
  return run.attempt;
 };
 return { storage, sessions, round, current: () => view, close: async () => { await generation.close(); await runner.close(); storage.close(); await rm(root, { recursive: true, force: true }); } };
}

test('candidate replay restores local input effects without recommitting global acceptance', async () => {
 const f = await replayFixture();
 try {
  await f.round('normal', 'old{{incvar::localCount}}{{incglobalvar::globalCount}}');
  assert.equal(f.storage.getGlobals().values.globalCount, 1);
  const candidate = await f.round('candidate');
  assert.equal(candidate.workingState.values.localCount, 1);
  assert.equal(f.storage.getGlobals().values.globalCount, 1);
  await f.round('regenerate');
  assert.equal(f.storage.getGlobals().values.globalCount, 1);
 } finally { await f.close(); }
});

test('later prompts use accepted historical user text and retain distinct replay source', async () => {
 const f = await replayFixture();
 try {
  await f.round('normal', 'old{{incvar::userCount}}');
  const next = await f.round('normal', 'next');
  const user = f.storage.getMessagesForPrompt(f.current().session.id)[0];
  assert.equal(user.role, 'user');
  if (user.role !== 'user') throw new Error('expected user');
  assert.equal(user.text, 'old1');
  assert.equal(user.sourceText, 'old{{incvar::userCount}}');
  assert.equal(next.preparedChatML.some(message => message.content.includes('{{incvar::userCount}}')), false);
  assert.equal(next.preparedChatML.some(message => message.content.includes('old1')), true);
 } finally { await f.close(); }
});

test('editing user input accepts canonical text in a temporary context without publishing variable effects', async () => {
 const f = await replayFixture();
 try {
  await f.round('normal', 'first');
  const current = f.current(), user = current.messages[0], globals = f.storage.getGlobals(), values = current.variables;
  const edited = await f.sessions.editMessage(current.session.id, current.session.revision, user.id, 'edited{{incvar::u}}{{incglobalvar::g}}');
  const record = f.storage.getMessage(current.session.id, user.id);
  assert.equal(record.role, 'user');
  if (record.role !== 'user') throw new Error('expected user');
  assert.equal(record.text, 'edited11', JSON.stringify(edited.warnings));
  assert.equal(record.sourceText, 'edited{{incvar::u}}{{incglobalvar::g}}');
  assert.deepEqual(f.storage.getGlobals(), globals); assert.deepEqual(edited.variables, values);
  const regenerated = await f.round('regenerate');
  assert.equal(regenerated.workingState.values.u, 1); assert.equal(f.storage.getGlobals().values.g, undefined);
 } finally { await f.close(); }
});


test('real template preprocessing is shared by normal and regenerate and counts equal story writes', async () => {
 const f=await replayFixture(true);
 try {
  const first=await f.round('normal','<% incvar("localCount");incvar("globalCount",1,"global");setvar("hp",20); %>accepted');
  assert.equal(first.status,'completed',first.error?.message);
  assert.equal(first.variableSuccessCount,3);
  assert.equal(first.workingState.values.localCount,1);assert.equal(first.workingState.values.name,'authored');
  assert.equal(f.storage.getGlobals().values.globalCount,1);
  const user=f.storage.getMessagesForPrompt(f.current().session.id)[0];assert.equal(user.role,'user');assert.ok(!('variables' in user));
  const replay=await f.round('regenerate');assert.equal(replay.variableSuccessCount,3);assert.equal(replay.workingState.values.localCount,1);assert.equal(f.storage.getGlobals().values.globalCount,1);
  const later=await f.round('normal','next');assert.equal(later.variableSuccessCount,1);assert.equal(later.workingState.values.localCount,1);assert.equal(f.storage.getGlobals().values.globalCount,1);
 }finally{await f.close();}
});

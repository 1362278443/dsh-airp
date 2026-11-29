import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { BlockAssembler, createAssistantMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm';
import type { StreamChunk, LlmCallConfig } from '@deepseek-ai/dsh-llm';
import { SessionSeq } from '@deepseek-ai/dsh-session';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { Storage } from '../src/host/storage/storage.js';
import { AssetService } from '../src/host/assets/assets.js';
import { Sessions, defaultView } from '../src/host/runtime/sessions.js';
import { Generation } from '../src/host/generation/generation.js';
import { ModelBridge } from '../src/host/generation/model-bridge.js';
import { CompatRunner } from '../src/host/runtime/compat-runner.js';
import { selectedCandidate } from '../src/shared/core/message.js';
import { resourceVariablesFromAsset } from '../src/shared/core/message-runtime.js';
import type { NativeAttemptLink, JsonObject, GenerationAction, EvaluationStamp } from '../src/shared/core/model.js';
import type { SessionView } from '../src/shared/core/protocol.js';
import { fixture, tokenizer, toolCode } from './helpers/spreset-fixture.js';
import { normalizePreset } from '../src/compat/luker/formats.js';
import { patchSPresetFeature } from '../src/shared/preset/preset-edit.js';
import { nativeGeneration } from './helpers/native-generation.js';

class RuntimeRunner extends CompatRunner {
  compiles = 0;
  override async run<T>(op: 'compile' | 'process' | 'display' | 'output' | 'variables' | 'initialization', input: unknown, stamp: EvaluationStamp, signal?: AbortSignal): Promise<T> {
    if (op === 'compile') this.compiles++;
    return super.run<T>(op, input, stamp, signal);
  }
}
const finalScript = `({request}) => {
 const ctx = SillyTavern.getContext();
 const last = ctx.chat.filter(m=>m.is_user).at(-1);
 if (!last.extra.seen) { ctx.chatMetadata.turns=(ctx.chatMetadata.turns??0)+1; last.extra.seen=true; }
 ctx.chatMetadata.route=request.model;
 request.messages.push({role:'system',content:'tail'});
 return request;
}`;
const sample = new URL('../references/Meowssiah-2.0.9.json', import.meta.url);
for (const real of [false, true]) test(real ? 'uncapped real Meowssiah round trip persists stable ledger across turns and candidates' : 'SPreset generation persists prepared state and consumes streamed tools without replay', {skip:real && !existsSync(sample)}, async () => {
  await tokenizer();
  const root = await mkdtemp(join(tmpdir(),'airp-spreset-'));
  const storage = await Storage.open(root), assets = new AssetService(storage), runner = new RuntimeRunner();
  const selection = {provider:'test',model:'native-model'};
  const cap = real ? {} : {maxTokens:1000};
  const ctx = {agentDefaultModel:{currentSelection:()=>selection},agents:{get:()=>({options:{}})},sessionQuery:{observeSession:async()=>({projections:{values:{modelSelection:{next:selection}}},[Symbol.dispose](){}})},llm:{resolveModelInfo:async()=>({context:{contextWindow:65536}}),prepareCall:async(config:LlmCallConfig)=>({config:{...config,...cap},context:{contextWindow:65536}})}} as unknown as Context;
  const models = new ModelBridge(ctx), sessions = new Sessions(storage,assets,runner,models), generation = new Generation(storage,runner,models,sessions);
  try {
    const character = (await assets.importAsset('character',new TextEncoder().encode(JSON.stringify({name:'Mira',description:'Harbor',first_mes:''})),'json')).assets[0];
    const book = (await assets.importAsset('worldbook',new TextEncoder().encode(JSON.stringify({name:'Harbor weather',entries:{'7':{uid:7,key:[],constant:true,position:4,depth:0,comment:'Weather',content:'Harbor winds',order:100}}})),'json')).assets[0];
    const bound=storage.getAsset(character.id);
    bound.bindings.primaryWorldbookId=book.id;
    await storage.saveAsset(bound.id,bound.revision,bound.contentHash, bound.name,{ data: bound.data, bindings: bound.bindings });
    const data = real ? JSON.parse(await readFile(sample,'utf8')) : fixture({FinalRequestProcessing:{enabled:true,script:finalScript},ToolBindings:{rule:{enabled:true,valid:true,code:toolCode}},OutputPreprocessing:{enabled:true,consumeToolCalls:true,bodyToolNames:['reply'],script:'({buffer})=>({output:buffer,hold:""})',toolCallFormatter:{enabled:true,script:'({calls})=>"<game>"+calls[0].arguments.text+"</game>"'}}}).preset.data;
    if(real){const normalized=normalizePreset(data);Object.assign(data,patchSPresetFeature(normalized,'OutputPreprocessing',{bodyToolNames:['soliumbra_reply']}));}
    const preset = (await assets.importAsset('preset',new TextEncoder().encode(JSON.stringify(data)),'json')).assets[0];
    let view = await sessions.createSession({characterId:character.id,presetId:preset.id});
    let turn=0;
    const request=(action:GenerationAction,input?:string)=>({sessionId:view.session.id,expectedRevision:view.session.revision,requestId:crypto.randomUUID(),action,...(input?{input}:{}),view:defaultView()});
    const firstRequest = request('normal','describe harbor');
    const before = storage.getSession(view.session.id);
    const preview = await generation.preview(firstRequest,new AbortController().signal);
    assert.equal(preview.compiled.tokenCounts.output, cap.maxTokens ?? 0);
    assert.deepEqual(preview.messages.map(m=>m.role),(preview.compiled.spreset!.request.messages as JsonObject[]).map(m=>m.role));
    assert.deepEqual(storage.getSession(view.session.id),before);
    const begin=async(action:GenerationAction,input?:string)=>{
      const req=request(action,input), user=createUserMessage({content:[{type:'text',text:input??action}],source:{kind:'user'}});
      const native:NativeAttemptLink={inputMessageId:user.id,inputMessage:JSON.parse(JSON.stringify(user)),markerMessageId:crypto.randomUUID(),turn:++turn,step:1,attemptId:'native-'+turn,assistantMessageId:null,settlementSeq:null,eventType:null,forwarded:false,request:null,canonicalMessageId:null,canonicalVariantId:null};
      const run=await generation.prepare(req,native,async()=>{},new AbortController().signal,()=>{});
      assert.equal(run.attempt.effectiveCallConfig.maxTokens, cap.maxTokens);
      const forwarded = generation.forward(run,{...selection,...cap,messages:[],tools:run.call.tools});
      assert.equal(forwarded.maxTokens, cap.maxTokens);
      return run;
    };
    const round=async(action:GenerationAction,input?:string,fail=false)=>{
      const run=await begin(action,input);
      try {
        assert.ok(run.attempt.spresetRequest);
        assert.ok((run.attempt.native!.request!.tools as JsonObject[]).length);
        const name=real?'soliumbra_reply':'reply';
        const args=JSON.stringify(real?{think_nya:'consider',game_content:'quiet harbor',summary:'harbor summary'}:{text:'quiet harbor'});
        const chunks:StreamChunk[]=[{type:'block-start',index:0,blockType:'tool-call'},{type:'tool-call-delta',index:0,id:ToolCallId('reply'),name,argumentsDelta:args.slice(0,9)},{type:'tool-call-delta',index:0,id:ToolCallId('reply'),argumentsDelta:args.slice(9)},{type:'block-end',index:0,block:{type:'tool-call',id:ToolCallId('reply'),name,arguments:args}},{type:'usage',usage:{inputTokens:25,outputTokens:10}},{type:'finish',reason:{kind:'tool-calls'},replayState:{private:'raw tools'}}];
        async function* source(){yield* chunks; if(fail)throw Error('connection lost');}
        const assembler=new BlockAssembler(), out:StreamChunk[]=[];
        let error:unknown;
        try { for await(const chunk of generation.stream(run,source())){out.push(chunk);assembler.push(chunk);} } catch(e){error=e;}
        const message=createAssistantMessage({content:assembler.blocks(),source:{...selection,...(assembler.replayState?{replayState:assembler.replayState}:{})}});
        const event:SessionEvent<'assistant/message'>={type:'assistant/message',seq:SessionSeq(turn*10),time:Date.now(),surfaceOp:'append',data:{turn,step:1,message,stream:out.map(chunk=>({type:'chunk' as const,time:1,chunk}))}};
        const count=runner.compiles;
        // Recovery settles the saved request; it does not execute the request script again.
        await generation.settle(storage.getAttempt(view.session.id,run.attempt.id)!,event,error?'error':'completed',error);
        assert.equal(runner.compiles,count);
        const saved=storage.getAttempt(view.session.id,run.attempt.id)!;
        assert.equal(saved.status,fail?'error':'completed',saved.error?.message);
        assert.equal(saved.spresetToolCalls?.[0].arguments,args);
        assert.equal(saved.outputTransformed,true);
        assert.deepEqual((saved.rawReply?.source as JsonObject)?.replayState,{private:'raw tools'});
      } finally {run.release();await run.done;view=await sessions.getSession(view.session.id);}
    };
    await round('normal','describe harbor');
    const first=await sessions.getSession(view.session.id);
    assert.equal(first.session.metadata.legacy.route,real?undefined:selection.model);
    if(real) { assert.equal(((first.session.metadata.legacy.catgod_oracle as JsonObject).ledger as JsonObject).schema,4); assert.ok(JSON.stringify(first.messages[0].role === 'user' ? first.messages[0].extra : {}).includes('Harbor winds')); }
    else { assert.equal(first.session.metadata.legacy.turns,1); assert.equal(first.messages[0].role === 'user' ? first.messages[0].extra.seen : false, true); }
    assert.equal(selectedCandidate(first.messages[1]).modelMessage,undefined);
    assert.ok(selectedCandidate(first.messages[1]).text.includes('quiet harbor'));
    await round('candidate');
    const expectedMetadata=structuredClone(first.session.metadata.legacy), actualMetadata=structuredClone(view.session.metadata.legacy);
    if(real){delete ((expectedMetadata.catgod_oracle as JsonObject).ledger as JsonObject).createdAt;delete ((actualMetadata.catgod_oracle as JsonObject).ledger as JsonObject).createdAt;}
    assert.deepEqual(actualMetadata,expectedMetadata);
    const expectedExtra = structuredClone(first.messages[0].role === 'user' ? first.messages[0].extra : {}), actualExtra = structuredClone(view.messages[0].role === 'user' ? view.messages[0].extra : {});
    if (real) { delete (expectedExtra.catgod_oracle as JsonObject).updatedAt; delete (actualExtra.catgod_oracle as JsonObject).updatedAt; }
    assert.deepEqual(actualExtra, expectedExtra);
    assert.deepEqual(view.messages[1].candidates[0],first.messages[1].candidates[0]);
    const old=structuredClone(view.messages[1].candidates);
    await round('regenerate',undefined,true);
    assert.equal(view.messages[1].candidates.length,1);
    assert.equal(selectedCandidate(view.messages[1]).text,old.at(-1)!.text);
    assert.ok(!old.some(candidate=>candidate.id===selectedCandidate(view.messages[1]).id));
    // A changed rule is picked up on the next request, using the same persisted chat state.
    const changed=storage.getAsset(storage.getSettings().data.defaultPresetId!,'preset');
    const prompts=changed.data.prompts as JsonObject[];
    const rule=prompts.find(p=>typeof p.content==='string' && p.identifier!=='SPresetSettings' && !p.marker)!;
    rule.content=String(rule.content)+'\nNew rule: stay at the harbor.';
    await storage.saveAsset(changed.id,changed.revision,changed.contentHash, changed.name,{ data: changed.data, bindings: changed.bindings });
    const weather=storage.getAsset(book.id);
    (weather.data.entries as JsonObject)['7']={...(weather.data.entries as JsonObject)['7'] as JsonObject,content:'Harbor fog'};
    await storage.saveAsset(weather.id,weather.revision,weather.contentHash, weather.name,{ data: weather.data, bindings: weather.bindings });
    await round('normal','what next');
    if(real) assert.ok(JSON.stringify(view.messages[2].role === 'user' ? view.messages[2].extra : {}).includes('Harbor fog'));
    assert.equal(view.messages.length,4);
    if(!real)assert.equal(view.session.metadata.legacy.turns,2);
  } finally {await generation.close();await runner.close();storage.close();await rm(root,{recursive:true,force:true});}
});

async function saveBodyPreset(f: { storage: Storage; sessions: Sessions; view: SessionView }, output: JsonObject) {
  const data=fixture({ToolBindings:{rule:{enabled:true,valid:true,code:toolCode.replace('name: "reply"','name: "soliumbra_reply"')}},OutputPreprocessing:output}).preset.data;
  const preset=f.storage.getAsset(f.storage.getSettings().data.defaultPresetId!,'preset');
  await f.storage.saveAsset(preset.id,preset.revision,preset.contentHash,preset.name,{data,bindings:{...preset.bindings,selectedOrder:null}});
  f.view=await f.sessions.getSession(f.view.session.id);
}
const outputSettings={enabled:true,consumeToolCalls:true,bodyToolNames:['soliumbra_reply'],script:'({buffer})=>({output:buffer,hold:""})',toolCallFormatter:{enabled:true,script:'({calls})=>calls.map(call=>call.arguments.text).join("")'}};
const bodyCall=(id:string,text:string):StreamChunk=>({type:'block-end',index:0,block:{type:'tool-call',id:ToolCallId(id),name:'soliumbra_reply',arguments:JSON.stringify({text})}});
const nativeCall=(id:string,name:string,args:object,index=1):StreamChunk=>({type:'block-end',index,block:{type:'tool-call',id:ToolCallId(id),name,arguments:JSON.stringify(args)}});
async function submitNative(f:Awaited<ReturnType<typeof nativeGeneration>>) {
  await f.bridge.submit({sessionId:f.view.session.id,expectedRevision:f.view.session.revision,requestId:crypto.randomUUID(),action:'normal',input:'Begin',view:defaultView()},async()=>{},new AbortController().signal);
}

test('tool body checkpoints precede simultaneous variables and finish with no extra text',async()=>{
  const f=await nativeGeneration(async function*(_options,index){
    if(index===1){
      yield {type:'block-end',index:2,block:{type:'text',text:'分析'}};
      yield bodyCall('body','先前剧情<% incvar("affinity");setvar("bodyCommitted",true,"global"); %>');
      yield nativeCall('update','update_variables',{operations:[{op:'add',path:'affinity',value:5}]});
    }else if(index===2)yield nativeCall('read','get_variables',{paths:['affinity']});
    else yield nativeCall('finish','finish_turn',{});
    yield {type:'finish',reason:{kind:'tool-calls'}};
  });
  try {
    await saveBodyPreset(f,outputSettings);
    let beforeFinish:unknown;
    f.ctx.on('tools/result',exec=>{if(exec.name==='finish_turn')beforeFinish={messages:f.storage.getMessagesForPrompt(f.view.session.id).length,status:f.storage.listAttempts(f.view.session.id)[0].status};});
    await submitNative(f);
    const attempt=f.storage.listAttempts(f.view.session.id)[0],messages=f.storage.getMessagesForPrompt(f.view.session.id);
    assert.equal(attempt.status,'completed',attempt.error?.message);
    assert.equal(selectedCandidate(messages[1]).text,'先前剧情');
    assert.equal(selectedCandidate(messages[1]).stateAfter.values.affinity,26);
    assert.equal(attempt.variableSuccessCount,2);
    assert.equal(f.storage.getGlobals().values.bodyCommitted,true);
    const events=f.agent.session.snapshotEvents(),results=events.filter(event=>event.type==='tool/result');
    assert.deepEqual(results.map(event=>event.data.message.toolCallId),['body','update','read','finish']);
    assert.ok(results.every(event=>!event.data.message.isError));
    assert.deepEqual(JSON.parse((results[1].data.message.content[0] as {text:string}).text),{succeeded:[{index:0,path:'affinity',value:26}],failed:[]});
    assert.deepEqual(beforeFinish,{messages:1,status:'running'});
    assert.equal(f.requests.length,3);
    assert.ok(f.requests[0].tools?.some(tool=>tool.name==='soliumbra_reply'));
    assert.ok(f.requests[1].messages.some(message=>message.role==='assistant'&&message.content.some(block=>block.type==='tool-call'&&block.id==='update')));
    const execution=attempt.execution as any;
    assert.equal(execution.body.text,'先前剧情');assert.equal(execution.body.finalized,true);
    assert.equal(execution.processedEventSeq,events.findLast(event=>event.type==='assistant/message')!.seq);
    assert.equal(execution.templateState.cache.affinity,21);
  }finally{await f.close();}
});

test('body hold spans native steps and final runs once for the turn',async()=>{
  const f=await nativeGeneration(async function*(_options,index){
    if(index===1)yield bodyCall('first','先前');
    else if(index===2)yield bodyCall('second','剧情');
    else yield nativeCall('finish','finish_turn',{});
    yield {type:'finish',reason:{kind:'tool-calls'}};
  });
  try{
    await saveBodyPreset(f,{...outputSettings,script:'({buffer,final,state})=>{state.finals=(state.finals??0)+(final?1:0);return {output:final?buffer:"",hold:final?"":buffer,state};}'});
    let firstHold:unknown;
    f.ctx.on('tools/result',exec=>{if(exec.name==='soliumbra_reply'&&firstHold===undefined)firstHold=(f.storage.listAttempts(f.view.session.id)[0].execution as any).body.hold;});
    await submitNative(f);
    const attempt=f.storage.listAttempts(f.view.session.id)[0];
    assert.equal(attempt.status,'completed',attempt.error?.message);
    assert.equal(firstHold,'先前');assert.equal(selectedCandidate(f.storage.getMessagesForPrompt(f.view.session.id)[1]).text,'先前剧情');
    assert.equal((attempt.execution as any).body.state.finals,1);assert.equal((attempt.execution as any).body.hold,'');
  }finally{await f.close();}
});

test('ordinary mode retains mixed-step text and template cache stays independent of native writes',async()=>{
  const f=await nativeGeneration(async function*(_options,index){
    if(index===1){yield {type:'block-end',index:0,block:{type:'text',text:'Earlier <%= getvar("affinity") %>.'}};yield nativeCall('update','update_variables',{operations:[{op:'add',path:'affinity',value:5}]});}
    else {yield {type:'block-end',index:0,block:{type:'text',text:' Later <%= getvar("affinity") %>/<%= getvar("affinity",{noCache:true}) %>.'}};yield nativeCall('finish','finish_turn',{});}
    yield {type:'finish',reason:{kind:'tool-calls'}};
  });
  try{
    await saveBodyPreset(f,{enabled:true,consumeToolCalls:false,script:'({buffer})=>({output:buffer,hold:""})'});
    await submitNative(f);
    const attempt=f.storage.listAttempts(f.view.session.id)[0];assert.equal(attempt.status,'completed',attempt.error?.message);
    assert.equal(selectedCandidate(f.storage.getMessagesForPrompt(f.view.session.id)[1]).text,'Earlier 20. Later 20/25.');
    assert.equal(attempt.variableSuccessCount,1);
  }finally{await f.close();}
});

test('incomplete body arguments on native cancellation never enter the body checkpoint',async()=>{
  let cancel=()=>{};
  const f=await nativeGeneration(async function*(){
    yield {type:'tool-call-delta',index:0,id:ToolCallId('partial'),name:'soliumbra_reply',argumentsDelta:'{"text":"incomplete'};
    cancel();
  });
  cancel=()=>{f.agent.cancel({kind:'user'});};
  try{
    await saveBodyPreset(f,outputSettings);await submitNative(f);
    const attempt=f.storage.listAttempts(f.view.session.id)[0];
    assert.equal(attempt.status,'cancelled');assert.equal((attempt.execution as any).body.raw,'');assert.equal((attempt.execution as any).body.text,'');
  }finally{await f.close();}
});

test('accepted template body never replays unprocessed native text',async()=>{
 const f=await nativeGeneration(async function*(){yield {type:'block-end',index:0,block:{type:'text',text:'Story <%= incvar("affinity") %>.'}};yield {type:'finish',reason:{kind:'stop'}};});
 try{
  await submitNative(f);
  const attempt=f.storage.listAttempts(f.view.session.id)[0],candidate=selectedCandidate(f.storage.getMessagesForPrompt(f.view.session.id)[1]);
  assert.equal(attempt.status,'completed',attempt.error?.message);assert.equal(candidate.text,'Story 21.');assert.equal(candidate.modelMessage,undefined);assert.equal(attempt.variableSuccessCount,1);
 }finally{await f.close();}
});

test('generation preview isolates writes while settled SPreset requests and outputs commit globals, story and resource writes', async () => {
  const f = await nativeGeneration(async function* (_options, index) {
    if (index === 1) {
      yield bodyCall('r1', 'Rain falls.');
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    yield nativeCall('finish', 'finish_turn', {});
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  });
  try {
    const preset = f.storage.getAsset(f.storage.getSettings().data.defaultPresetId!, 'preset');
    preset.data = {
      ...fixture({
        ToolBindings: {
          rule: { enabled: true, valid: true, code: toolCode.replace('name: "reply"', 'name: "soliumbra_reply"') },
        },
        FinalRequestProcessing: {
          enabled: true,
          script: `async ({ request }) => {
            const g = await airp.variables.get({ target: { type: 'global' } });
            const u = await airp.variables.update({ target: { type: 'global' }, expectedRevision: g.revision, operations: [{ op: 'insert', path: '', key: 'req_seen', value: g.values.director_note }] });
            if (u.failed.length) throw new Error(u.failed[0].reason);
            await TavernHelper.replaceVariables({ stage: 'prepared' }, { type: 'preset' });
            request.messages.push({ role: 'system', content: 'NOTE:' + String(g.values.director_note ?? '') });
            return request;
          }`,
        },
        OutputPreprocessing: {
          enabled: true,
          consumeToolCalls: true,
          bodyToolNames: ['soliumbra_reply'],
          toolCallFormatter: { enabled: true, script: '({ calls }) => calls[0].arguments.text' },
          script: `async ({ buffer, final }) => {
            if (final) {
              const s = await airp.variables.get({ target: { type: 'session' } });
              const u = await airp.variables.update({ target: { type: 'session' }, expectedRevision: s.revision, operations: [{ op: 'replace', path: 'affinity', value: 77 }] });
              if (u.failed.length) throw new Error(u.failed[0].reason);
              await TavernHelper.insertOrAssignVariables({ cleared: true }, { type: 'global' });
              await TavernHelper.replaceVariables({ stage: 'settled' }, { type: 'preset' });
            }
            return { output: final ? buffer : '', hold: final ? '' : buffer };
          }`,
        },
      }).preset.data,
    };
    (preset.data.extensions as JsonObject).tavern_helper = { variables: { stage: 'init' } };
    await f.storage.saveAsset(preset.id, preset.revision, preset.contentHash, preset.name, { data: preset.data, bindings: preset.bindings });
    f.storage.saveGlobals(f.storage.getGlobals().revision, { director_note: 'Make it storm' });
    const globalsBefore = f.storage.getGlobals();
    const presetBefore = f.storage.getAsset(preset.id, 'preset');

    // Preview never commits variables or resource dictionaries.
    const preview = await f.generation.preview(
      { sessionId: f.view.session.id, expectedRevision: f.view.session.revision, requestId: crypto.randomUUID(), action: 'normal', input: 'Begin', view: defaultView() },
      new AbortController().signal,
    );
    assert.ok((preview.compiled.spreset!.request.messages as JsonObject[]).some(m => m.content === 'NOTE:Make it storm'));
    assert.ok(JSON.stringify(preview.messages).includes('NOTE:Make it storm'));
    assert.deepEqual(f.storage.getGlobals(), globalsBefore);
    assert.equal(f.storage.getAsset(preset.id, 'preset').revision, presetBefore.revision);

    await submitNative(f);
    const updatedGlobals = f.storage.getGlobals();
    assert.equal(updatedGlobals.values.req_seen, 'Make it storm');
    assert.equal(updatedGlobals.values.cleared, true);
    const updatedPreset = f.storage.getAsset(preset.id, 'preset');
    assert.equal(resourceVariablesFromAsset(updatedPreset).values.stage, 'settled');
    const assistant = f.storage.getMessagesForPrompt(f.view.session.id)[1];
    assert.equal(selectedCandidate(assistant).text, 'Rain falls.');
    assert.equal(selectedCandidate(assistant).stateAfter.values.affinity, 77);
  } finally {
    await f.close();
  }
});

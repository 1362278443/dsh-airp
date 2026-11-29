import test from 'node:test';
import { createScriptContext } from '../src/host/variables/script-context.js';
import assert from 'node:assert/strict';
import type { StreamChunk } from '@deepseek-ai/dsh-llm';
import { ToolCallId } from '@deepseek-ai/dsh-llm';
import { consumeSPresetStream, processSPresetOutput } from '../src/host/spreset/spreset-output.js';
import { asset, stamp } from './helpers/spreset-fixture.js';
import type { JsonObject } from '../src/shared/core/model.js';
const script='({buffer,state={}})=>({output:buffer.toUpperCase(),hold:"",state:{count:(state.count??0)+1}})';
const preset=(settings:JsonObject)=>asset('preset',{extensions:{SPreset:{OutputPreprocessing:settings}}});
async function* source(chunks:StreamChunk[]){yield* chunks;}
const empty=()=>({raw:'',output:'',hold:'',state:{}});
async function consume(chunks:StreamChunk[]){const recorded:JsonObject[][]=[];const out:StreamChunk[]=[];for await(const c of consumeSPresetStream(source(chunks),new AbortController().signal,calls=>recorded.push(calls)))out.push(c);return {out,recorded};}
const body=(out:StreamChunk[])=>out.filter(c=>c.type==='text-delta').map(c=>c.type==='text-delta'?c.text:'').join('');

test('explicit body tools exclude analysis and native variable parameters from the formatter', async()=>{
  const result=await processSPresetOutput({preset:preset({enabled:true,script,consumeToolCalls:true,bodyToolNames:['soliumbra_reply'],toolCallFormatter:{enabled:true,script:'({calls})=>calls.map(call=>call.arguments.text).join(":")'}}),chunk:'分析',final:false,stream:true,session:empty(),tools:[
    {id:'body',name:'soliumbra_reply',arguments:'{"text":"剧情"}'},
    {id:'variables',name:'update_variables',arguments:'{"operations":[]}'},
    {id:'finish',name:'finish_turn',arguments:'{}'},
  ]},stamp);
  assert.equal(result.emitted,'剧情');assert.equal(result.session.raw,'剧情');
});

test('ordinary mode retains text from a mixed tool step and ignores tool parameters',async()=>{
  const result=await processSPresetOutput({preset:preset({enabled:true,script,consumeToolCalls:false}),chunk:'Story',final:false,stream:true,session:empty(),tools:[{id:'update',name:'update_variables',arguments:'{"operations":[]}'}]},stamp);
  assert.equal(result.emitted,'STORY');
});

test('body mode requires explicit non-variable body names',async()=>{
  for(const bodyToolNames of [undefined,[],['update_variables'],['reply','reply']]) {
    await assert.rejects(processSPresetOutput({preset:preset({enabled:true,script,consumeToolCalls:true,...(bodyToolNames?{bodyToolNames}:{})}),chunk:'',final:false,stream:true,session:empty(),tools:[]},stamp),{code:'invalid-preset'});
  }
});

test('output processing preserves explicit per-request state and flushes held text at EOF', async()=>{
  const p=preset({enabled:true,script:'({buffer,state={}})=>({output:buffer.slice(0,-1),hold:buffer.slice(-1),state:{count:(state.count??0)+1}})'});
  const first=await processSPresetOutput({preset:p,chunk:'abc',final:false,stream:true,session:empty(),tools:[]},stamp);
  assert.equal(first.emitted,'ab');assert.equal(first.session.hold,'c');
  const final=await processSPresetOutput({preset:p,chunk:'',final:true,stream:true,session:first.session,tools:[]},stamp);
  assert.equal(final.emitted,'c');assert.equal(final.session.hold,'');assert.equal(final.session.state.count,2);
});

test('raw native protocol preserves complete tool calls, analysis, usage and replay',async()=>{
  const id=ToolCallId('call_reply');
  const {out,recorded}=await consume([
    {type:'block-start',index:0,blockType:'text'},{type:'text-delta',index:0,text:'prefix\n'},{type:'block-end',index:0,block:{type:'text',text:'prefix\n'}},
    {type:'block-start',index:1,blockType:'tool-call'},{type:'tool-call-delta',index:1,id,name:'reply',argumentsDelta:'{"game":"ha'},{type:'tool-call-delta',index:1,id,argumentsDelta:'rbor"}'},
    {type:'block-end',index:1,block:{type:'tool-call',id,name:'reply',arguments:'{"game":"harbor"}'}},
    {type:'usage',usage:{inputTokens:12,outputTokens:8}},{type:'finish',reason:{kind:'tool-calls'},replayState:{response:{private:1}}},
  ]);
  assert.equal(body(out),'prefix\n');
  assert.ok(out.some(c=>c.type==='tool-call-delta'));assert.ok(out.some(c=>c.type==='block-end'&&c.block.type==='tool-call'&&c.block.id==='call_reply'));
  assert.deepEqual(out.at(-1),{type:'finish',reason:{kind:'tool-calls'},replayState:{response:{private:1}}});
  assert.ok(out.some(c=>c.type==='usage'&&c.usage.outputTokens===8));
  assert.deepEqual(recorded.at(-1),[{id:'call_reply',name:'reply',arguments:'{"game":"harbor"}'}]);
});

test('ordinary tools remain native while selected formatter failures are explicit',async()=>{
  const calls=[{id:'call',name:'reply',arguments:'{}'}];
  const plain=await processSPresetOutput({preset:preset({enabled:true,script}),chunk:'hi',final:false,stream:true,session:empty(),tools:calls},stamp);
  assert.equal(plain.emitted,'HI');
  await assert.rejects(processSPresetOutput({preset:preset({enabled:true,script,consumeToolCalls:true,bodyToolNames:['reply'],toolCallFormatter:{enabled:true,script:'()=>{throw Error("bad formatter")}'}}),chunk:'',final:false,stream:true,session:empty(),tools:calls},stamp),/bad formatter/);
});

test('cancellation and model failure do not flush tools into a successful text reply',async()=>{
  const failure:StreamChunk={type:'finish',reason:{kind:'error',failure:{code:'TEST',message:'failed'}}};
  const result=await consume([{type:'tool-call-delta',index:0,id:ToolCallId('call'),name:'reply',argumentsDelta:'{}'},failure]);
  assert.equal(body(result.out),'');assert.deepEqual(result.out.at(-1),failure);
  const abort=new AbortController();abort.abort();
  await assert.rejects(async()=>{for await(const _ of consumeSPresetStream(source([{type:'text-delta',index:0,text:'hi'}]),abort.signal,()=>{})){}},{name:'AbortError'});
});

 test('SPreset function expressions accept trailing semicolons from saved presets', async () => {
  const result = await processSPresetOutput({ preset: preset({enabled:true, script: script + ';  ', consumeToolCalls:true, bodyToolNames:['reply'], toolCallFormatter:{enabled:true, script:'({calls}) => calls[0].arguments.text;'}}), chunk:'', final:true, stream:true, session:empty(), tools:[{id:'call',name:'reply',arguments:'{"text":"hello"}'}]}, stamp);
  assert.equal(result.emitted, 'HELLO');
});

test('raw partial tools are recorded when a source throws or is cancelled before finish', async()=>{
  const recorded:JsonObject[][]=[];
  async function* broken(){yield {type:'tool-call-delta',index:0,id:ToolCallId('call'),name:'reply',argumentsDelta:'{"text":'} as StreamChunk;throw Error('connection lost');}
  await assert.rejects(async()=>{for await(const _ of consumeSPresetStream(broken(),new AbortController().signal,calls=>recorded.push(calls))){}},/connection lost/);
  assert.deepEqual(recorded.at(-1),[{id:'call',name:'reply',arguments:'{"text":'}]);
});

test('formatter receives parsed arguments and default text unwraps a single text field', async()=>{
  const tools=[{id:'call',name:'reply',arguments:'{"text":"hello"}'}];
  const custom=await processSPresetOutput({preset:preset({enabled:true,script,consumeToolCalls:true,bodyToolNames:['reply'],toolCallFormatter:{enabled:true,script:'({calls,defaultText})=>calls[0].arguments.text+":"+defaultText'}}),chunk:'',final:true,stream:true,session:empty(),tools},stamp);
  assert.equal(custom.emitted,'HELLO:HELLO');
  const defaults=await processSPresetOutput({preset:preset({enabled:true,script,consumeToolCalls:true,bodyToolNames:['reply']}),chunk:'',final:true,stream:true,session:empty(),tools},stamp);
  assert.equal(defaults.emitted,'HELLO');
});

test('output null takes precedence and mutated state survives without a returned state field', async()=>{
  const result=await processSPresetOutput({preset:preset({enabled:true,script:'({state})=>{state.count=1;return {output:null,content:"wrong"};}'}),chunk:'hello',final:false,stream:true,session:empty(),tools:[]},stamp);
  assert.equal(result.emitted,'');
  assert.deepEqual(result.session.state,{count:1});
});

test('buffered tools enter as source segments before one empty final flush',async()=>{
  const p=preset({enabled:true,consumeToolCalls:true,bodyToolNames:['reply'],script:'({chunk,final,state})=>{if(!final){state.text=(state.text??"")+chunk;return {output:"",hold:""};}return {output:state.text??"",hold:""};}'});
  const first=await processSPresetOutput({preset:p,chunk:'analysis',final:false,stream:true,session:empty(),tools:[{id:'call',name:'reply',arguments:'{"text":"tool body"}'}]},stamp);
  assert.equal(first.emitted,'');
  const final=await processSPresetOutput({preset:p,chunk:'',final:true,stream:true,session:first.session,tools:[]},stamp);
  assert.equal(final.emitted,'tool body');
});

test('output and formatter scripts share staged variable writes across EOF flush', async () => {
  const p = preset({
    enabled: true,
    consumeToolCalls: true,
    bodyToolNames: ['reply'],
    toolCallFormatter: {
      enabled: true,
      script: `async ({ calls }) => {
        const g = await airp.variables.get({ target: { type: 'global' } });
        const res = await airp.variables.update({
          target: { type: 'global' },
          expectedRevision: g.revision,
          operations: [{ op: 'replace', path: 'formatted', value: true }],
        });
        if (res.failed.length) throw new Error(res.failed[0].reason);
        return String(calls[0].arguments.text);
      }`,
    },
    script: `async ({ buffer, final }) => {
      if (final) {
        await TavernHelper.insertOrAssignVariables({ settled: true }, { type: 'global' });
      }
      return { output: final ? buffer : '', hold: final ? '' : buffer };
    }`,
  });
  const variableContext = createScriptContext({
    sessionId: crypto.randomUUID(),
    globals: { formatted: false, settled: false },
    actor: 'user',
  });
  const before = structuredClone(variableContext);
  const result = await processSPresetOutput(
    {
      preset: p,
      chunk: '',
      final: true,
      stream: true,
      session: empty(),
      tools: [{ id: 'call', name: 'reply', arguments: '{"text":"story"}' }],
      variableContext,
    },
    stamp,
  );
  assert.equal(result.emitted, 'story');
  assert.deepEqual(result.variables!.globals, { formatted: true, settled: true });
  assert.deepEqual(variableContext, before);
});

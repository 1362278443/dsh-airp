import test from 'node:test';
import assert from 'node:assert/strict';
import { runPresetLab } from '../src/host/spreset/preset-lab.js';
import type { PresetLabInput } from '../src/shared/preset/preset-lab.js';
import { asObject } from '../src/shared/preset/spreset.js';
const stamp={nowMs:1700000000000,randomSeed:'lab'};
const run=(kind:PresetLabInput['kind'],source:string,input={},preview=true)=>runPresetLab({kind,source,input,preview},stamp);
test('syntax checks compile function expressions without running their bodies',async()=>{
 assert.equal((await run('request','({request}) => {throw Error("body ran")}',{},false)).valid,true);
 assert.equal((await run('request','42',{},false)).valid,false);
 assert.equal((await run('request','(()=>{ throw Error("called") })()',{},false)).valid,false);
 assert.equal((await run('request','({request}) => {',{},false)).valid,false);
});
test('syntax validation accepts regex defaults without evaluating them',async()=>{
 for(const source of ['(request = /\\(/) => request','function(request = /\\(/) { return request; }','async function named(request = /[{}]/) { throw Error("not run"); }']) {
  assert.equal((await run('request',source,{},false)).valid,true,source);
 }
 assert.equal((await run('request','(function(){throw Error("not run")})()',{},false)).valid,false);
});
test('request previews enforce the production request structure',async()=>{
 const sample={request:{messages:[],tools:[],model:'example',stream:true,chat_completion_source:'test'}};
 for(const source of ['()=>({messages:null})','({request})=>({...request,tools:null})','({request})=>({...request,messages:[{role:"invalid",content:"x"}]})','({request})=>({...request,model:"other"})']) {
  assert.equal((await run('request',source,sample)).valid,false,source);
 }
});
test('tool validation reads actual schema and never executes action',async()=>{
 const result=await run('tool','return {name:"soliumbra_reply",description:"Reply",parameters:{type:"object"},action:()=>{throw Error("action ran")}}');
 assert.equal(result.valid,true);assert.deepEqual(result.value,{name:'soliumbra_reply',description:'Reply',parameters:{type:'object'}});
 assert.equal((await run('tool','return {name:"x",description:"x",parameters:{},action:"bad"}')).valid,false);
});
test('tool validation uses the same compatibility globals as generation',async()=>{
 const result=await run('tool','const ctx=SillyTavern.getContext(); return {name:window===parent?"reply":"bad",description:String(ctx.chat.length),parameters:{type:"object"},action:()=>{throw Error("not called")}}');
 assert.equal(result.valid,true);assert.deepEqual(result.value,{name:'reply',description:'0',parameters:{type:'object'}});
});
test('request previews preserve user samples and support in-place mutation',async()=>{
 const sample={request:{model:'',stream:true,chat_completion_source:'',messages:[{role:'user',content:'hello'}],tools:[]}},before=structuredClone(sample);
 const result=await run('request','({request})=>{request.messages.push({role:"system",content:"tail"})}',sample);
 assert.equal(result.valid,true);assert.deepEqual(result.value,{model:'',stream:true,chat_completion_source:'',messages:[{role:'user',content:'hello'},{role:'system',content:'tail'}],tools:[]});assert.deepEqual(sample,before);
 assert.equal((await run('request','()=>"bad"',sample)).valid,false);
});
test('output previews run real chunk and EOF contracts with hold and state',async()=>{
 const result=await run('output','({buffer,final,state})=>({output:final?buffer:"",hold:final?"":buffer,state:{count:(state.count??0)+1}})',{chunks:['a','b']});
 assert.equal(result.valid,true);assert.deepEqual(result.value,{raw:'ab',output:'ab',hold:'',state:{count:3}});
 assert.equal((await run('output','()=>({})',{chunks:['a']})).valid,false);
});
test('formatter previews pass parsed arguments through the production output contract',async()=>{
 const result=await run('formatter','({calls})=>"<game>"+calls[0].arguments.text+"</game>"',{calls:[{id:'call',name:'soliumbra_reply',arguments:{text:'story'}}]});
 assert.equal(result.valid,true);assert.equal((result.value as {output:string}).output,'<game>story</game>');
 assert.equal((await run('formatter','({defaultText})=>defaultText',{calls:'bad'})).valid,false);
});

test('request and output lab previews run against isolated sample variables', async () => {
  const req = await run(
    'request',
    `async ({ request }) => {
      const g = await airp.variables.get({ target: { type: 'global' } });
      await TavernHelper.insertOrAssignVariables({ extra: 'updated' }, { type: 'chat' });
      const chat = getVariables({ type: 'chat' });
      request.messages.push({ role: 'system', content: g.values.note + ':' + chat.extra });
      return request;
    }`,
    {
      request: { model: '', stream: true, chat_completion_source: '', messages: [], tools: [] },
      variables: { values: { extra: 'init' }, globals: { note: 'rain' } },
    },
  );
  assert.equal(req.valid, true, req.error);
  assert.deepEqual(asObject(req.value).messages, [{ role: 'system', content: 'rain:updated' }]);

  const out = await run(
    'output',
    `async ({ buffer, final }) => {
      if (!final) {
        await TavernHelper.insertOrAssignVariables({ seen: buffer }, { type: 'global' });
        return { output: '', hold: buffer };
      }
      return { output: buffer + ':' + getVariables({ type: 'global' }).seen, hold: '' };
    }`,
    { chunks: ['chunk1'], variables: { globals: { seen: 'none' } } },
  );
  assert.equal(out.valid, true, out.error);
  assert.equal(asObject(out.value).output, 'chunk1:chunk1');
});

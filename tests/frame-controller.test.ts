import test from 'node:test';
import assert from 'node:assert/strict';
import type { Controller } from '../src/client/core/controller.js';
import {configureMessageRuntime,handleFrameRequest,registerFrameEvents,getFrameHistory} from '../src/client/chat/message-runtime-controller.js';
import type {FrameIdentity,FrameRequest} from '../src/client/chat/frame-runtime.js';
import { isCurrentFrameHistory } from '../src/client/chat/frame-history.js';
import type { RuntimeSnapshot } from '../src/shared/core/message-runtime.js';
import { JSDOM } from 'jsdom';
import { createFrameBootstrap } from '../src/client/chat/frame-runtime.js';
import { rpc } from '../src/client/core/api.js';
const identity:FrameIdentity={token:'one',sessionId:'chat',messageId:'msg',candidateId:'candidate',part:0};
function fixture(){
 let selected='chat';
 let runtime:RuntimeSnapshot={sessionId:'chat',revision:2,variables:{},variableSource:{type:'message',messageId:'msg',candidateId:'candidate'},variableSchema:{},globals:{},globalsRevision:2,messages:[{message_id:0,id:'msg',revision:1,role:'assistant',name:'Mira',message:'text',activeCandidateId:'candidate',activeCandidateIndex:0,variables:{},extra:{},candidates:[{id:'candidate',text:'text',source:'model',createdAt:1,worldInfoTiming:{},stateAfter:{values:{}}}]}],resourceVariables:{character:{id:null,revision:1,contentHash:'',values:{}},preset:{id:'preset',revision:1,contentHash:'',values:{}}},characterData:{},presetData:{},worldbooks:[]};
 // Exercise the runtime controller boundary with an in-process mutable page seam.
 const controller={snapshot:()=>({current:{session:{id:selected,revision:runtime.revision},runtime,variables:runtime.variables,globals:runtime.globals,globalsRevision:runtime.globalsRevision,messages:[]}}),update:(patch:{current:{runtime:RuntimeSnapshot}})=>{runtime=patch.current.runtime;}} as unknown as Controller;
 return {controller,switch:()=>{selected='other';}};
}
const request=(method:string,args:any={}):FrameRequest=>({type:'airp:request',token:'one',requestId:1,revision:2,method,args});
test('former standalone script identities cannot bypass message candidate validation',async()=>{
 const {controller}=fixture();let writes=0;
 const dispose=configureMessageRuntime(controller,{getInput:()=>'',setInput:()=>{writes++;},submit(){},generate:async()=>''});
 try {
  await assert.rejects(handleFrameRequest(controller,{...identity,messageId:'removed-script',candidateId:'removed-script',part:-1},request('setInput',{text:'text'})),/候选已切换/);
  assert.equal(writes,0);
 } finally {dispose();}
});
test('frame actions reject session switches, stale candidates and wrong tokens before invoking host',async()=>{const {controller,switch:change}=fixture();let writes=0;const dispose=configureMessageRuntime(controller,{getInput:()=>'',setInput:()=>{writes++},submit(){},generate:async()=>''});await assert.rejects(handleFrameRequest(controller,{...identity,candidateId:'old'},request('setInput',{text:'text'})),/候选已切换/);await assert.rejects(handleFrameRequest(controller,identity,{...request('setInput'),token:'spoof'}),/身份/);change();await assert.rejects(handleFrameRequest(controller,identity,request('setInput')),/聊天已关闭/);assert.equal(writes,0);dispose();});
test('frame events relay only to other frames in the same session and input actions use the scoped host',async()=>{const {controller}=fixture();const calls:any[]=[];const dispose=configureMessageRuntime(controller,{getInput:()=> 'draft',setInput:(...args)=>calls.push(args),submit:id=>calls.push(id),generate:async()=>''});const stop=registerFrameEvents(controller,{...identity,token:'two'},(...args)=>calls.push(args));const foreign=registerFrameEvents(controller,{...identity,token:'foreign',sessionId:'else'},()=>{throw new Error('cross-session event')});assert.equal((await handleFrameRequest(controller,identity,request('getInput'))).result,'draft');await handleFrameRequest(controller,identity,request('setInput',{text:'new'}));await handleFrameRequest(controller,identity,request('emitEvent',{event:'ready',args:[1]}));assert.deepEqual(calls,[['chat','new'],['ready',[1]]]);stop();foreign();dispose();});
test('generate without user_input uses the session draft and ends its lifecycle after failure',async()=>{
 const {controller}=fixture(),events:string[]=[];let config:any;
 const dispose=configureMessageRuntime(controller,{getInput:()=> 'draft',setInput(){},submit(){},generate:async(_id,value)=>{config=value;throw new Error('model failed');}});
 const stop=registerFrameEvents(controller,{...identity,token:'observer'},event=>events.push(event));
 await assert.rejects(handleFrameRequest(controller,identity,request('generate',{config:{}})),/model failed/);
 assert.equal(config.user_input,'draft');assert.deepEqual(events,['generation_started','generation_ended']);
 stop();dispose();
});
test('a completed write does not reselect its session after the user switches chats',async t=>{
 const {controller,switch:change}=fixture();let finish!:(response:Response)=>void;let selections=0;
 (controller as any).select=async()=>{selections++;};
 t.mock.method(globalThis,'fetch',()=>new Promise<Response>(resolve=>{finish=resolve;}));
 const pending=handleFrameRequest(controller,identity,request('replaceVariables',{scope:'local',variables:{}}));
 change();finish(new Response(JSON.stringify({ok:true,value:{snapshot:{sessionId:'chat',revision:3}}}),{headers:{'Content-Type':'application/json'}}));
 await pending;assert.equal(selections,0);
});

test('local frame actions do not replace complete iframe history with the paged controller snapshot', async () => {
 const { controller } = fixture();
 const dispose = configureMessageRuntime(controller, { getInput: () => 'draft', setInput() {}, submit() {}, generate: async () => 'reply' });
 try {
  const result = await handleFrameRequest(controller, identity, request('getInput'));
  assert.equal(result.result, 'draft');
  assert.equal(result.snapshot, undefined, 'local actions must not publish a paged history snapshot');
 } finally { dispose(); }
});

test('pending frame history must match the current revision and selected candidate before boot', () => {
 const history = { sessionId: 'chat', revision: 2, globalsRevision: 1, messages: [{ id: 'msg', role: 'assistant', activeCandidateId: 'candidate' }] } as any;
 const current = { session: { id: 'chat', revision: 2 }, globalsRevision: 1, runtime: history } as any;
 assert.equal(isCurrentFrameHistory(identity, history, current), true);
 assert.equal(isCurrentFrameHistory(identity, history, { ...current, session: { id: 'chat', revision: 3 } }), false);
 assert.equal(isCurrentFrameHistory(identity, history, { ...current, runtime: { ...history, messages: [{ ...history.messages[0], activeCandidateId: 'other' }] } }), false);
 assert.equal(isCurrentFrameHistory({ ...identity, candidateId: 'other' }, history, current), false);
});

test('an empty-session status page can read initialization through the native variable RPC',async t=>{
 const {controller}=fixture();(controller.snapshot().current!.runtime as any).messages=[];
 const calls:any[]=[];t.mock.method(globalThis,'fetch',async(_url:any,init:any)=>{calls.push(JSON.parse(init.body));return Response.json({ok:true,value:{kind:'all',values:{},source:{type:'initialization',openingId:null},revision:{type:'session',sessionRevision:2,source:{type:'initialization',openingId:null}}}});});
 const result=await handleFrameRequest(controller,{...identity,messageId:'status-bar',candidateId:'status-bar',part:-1},request('variables.get',{target:{type:'session'}}));
 assert.equal(calls[0].op,'variables.get');assert.equal(calls[0].sessionId,'chat');assert.deepEqual((result.result as any).values,{});
});
test('native acknowledgements survive a failed full-history refresh and cannot forge host actor identity',async t=>{
 const {controller}=fixture();(controller as any).select=async()=>{};
 const committed={kind:'all',values:{n:4},source:{type:'global'},revision:{type:'global',revision:3},succeeded:[{index:0,path:''}],failed:[]};
 t.mock.method(globalThis,'fetch',async(_url:any,init:any)=>{const input=JSON.parse(init.body);if(input.op==='messageRuntime')throw new Error('refresh failed');return Response.json({ok:true,value:committed});});
 const result=await handleFrameRequest(controller,identity,request('variables.replace',{target:{type:'global'},expectedRevision:{type:'global',revision:2},values:{n:4}}));
 assert.deepEqual(result.result,committed);assert.equal(result.snapshot,undefined);
 await assert.rejects(handleFrameRequest(controller,identity,request('variables.get',{target:{type:'global'},actor:'model'})));
});

test('resource refresh warnings are recorded separately from a successful write acknowledgement',async t=>{
 const {controller}=fixture(),warnings:string[]=[];(controller as any).select=async()=>{};(controller as any).notices={record:(warning:string)=>warnings.push(warning)};
 const ack={id:'preset',revision:6,contentHash:'saved-hash',values:{saved:2},warnings:['resource saved; history refresh failed']};
 t.mock.method(globalThis,'fetch',async()=>Response.json({ok:true,value:{snapshot:{sessionId:'chat',revision:2},result:ack}}));
 const response=await handleFrameRequest(controller,identity,request('replaceResourceVariables',{type:'preset',id:'preset',expectedRevision:5,expectedContentHash:'old-hash',values:{saved:2}}));
 assert.deepEqual(response.result,ack);assert.deepEqual(warnings,ack.warnings);
});

for(const transport of ['frame','native'] as const)test(`${transport} historical acknowledgements update complete cached history outside the loaded window`,async t=>{
 const {controller}=fixture(),paged=controller.snapshot().current!.runtime!;
 const historical={...structuredClone(paged.messages[0]),id:'00000000-0000-4000-8000-000000000001',message_id:0,activeCandidateId:'00000000-0000-4000-8000-000000000002',variables:{n:1},candidates:[{...structuredClone(paged.messages[0].candidates[0]),id:'00000000-0000-4000-8000-000000000002',stateAfter:{values:{n:1}}}]};
 const full={...structuredClone(paged),messages:[historical,{...structuredClone(paged.messages[0]),message_id:1}]};
 const source={type:'message' as const,messageId:'00000000-0000-4000-8000-000000000001',candidateId:'00000000-0000-4000-8000-000000000002'};
 const revision={type:'session' as const,sessionRevision:3,source,messageRevision:2};
 let historyReads=0,variableReads=0;
 t.mock.method(globalThis,'fetch',async(_url,init)=>{
  const input=JSON.parse(String(init?.body));
  if(input.op==='messageRuntime'){historyReads++;return Response.json({ok:true,value:{snapshot:full}});}
  if(input.op==='variables.get'){variableReads++;return Response.json({ok:true,value:{kind:'all',source,revision,values:{n:7,derived:14},mvu:{delta_data:{n:'1->7'}}}});}
  return Response.json({ok:true,value:{kind:'delta',source,baseRevision:{type:'session',sessionRevision:2,source,messageRevision:1},revision,patches:[{op:'set',path:['values','n'],value:7},{op:'set',path:['values','derived'],value:14},{op:'set',path:['mvu'],value:{delta_data:{n:'1->7'}}}],succeeded:[{index:0,path:'n'}],failed:[]}});
 });
 const stop=registerFrameEvents(controller,identity,()=>{});
 try{
 await getFrameHistory(controller,paged);
 if(transport==='frame')await handleFrameRequest(controller,identity,request('variables.replace',{target:source,expectedRevision:{type:'session',sessionRevision:2,source,messageRevision:1},values:{n:5},responseMode:'delta'}));
 else{
  await rpc('variables.replace',{sessionId:paged.sessionId,target:source,expectedRevision:{type:'session',sessionRevision:2,source,messageRevision:1},values:{n:5},responseMode:'delta'});
  const current=controller.snapshot().current!;controller.update({current:{...current,session:{...current.session,revision:3},runtime:{...paged,revision:3}}});
 }
 const fresh=controller.snapshot().current!.runtime!,history=await getFrameHistory(controller,fresh);
 assert.equal(historyReads,1,'confirmed historical writes must not refetch the complete history');
 assert.equal(variableReads,0,'the exact cached historical base should reconstruct without a full variable read');
 assert.equal(history.revision,3);assert.deepEqual(history.messages[0].candidates[0].stateAfter,{values:{n:7,derived:14},mvu:{delta_data:{n:'1->7'}}});assert.deepEqual(history.variables,{});
 assert.deepEqual((await getFrameHistory(controller,fresh)).messages[0].variables,{n:7,derived:14});
 const dom=new JSDOM('',{runScripts:'dangerously'});
 try{dom.window.eval(createFrameBootstrap(identity,history));assert.equal(dom.window.eval('getChatMessages(0)[0].variables.n'),7);}finally{dom.window.close();}
 }finally{stop();}
});

test('committed names, extras and candidate body metadata refresh original synchronous history APIs',async t=>{
 const {controller}=fixture();let snapshot=structuredClone(controller.snapshot().current!.runtime!);
 snapshot.messages.unshift({message_id:0,id:'user',revision:1,role:'user',name:'User',message:'hello',activeCandidateId:null,activeCandidateIndex:0,variables:{},extra:{before:true},candidates:[]});snapshot.messages[1].message_id=1;
 let historyReads=0;t.mock.method(globalThis,'fetch',async()=>{historyReads++;return Response.json({ok:true,value:{snapshot}});});
 await getFrameHistory(controller,snapshot);
 const changes:Array<(state:RuntimeSnapshot)=>void>=[state=>{state.messages[0].name='Renamed';},state=>{state.messages[0].extra={committed:true};},state=>{state.messages[1].candidates[0].reasoning='committed reasoning';},state=>{state.messages[1].candidates[0].modelMessage={content:'committed body'};},state=>{state.messages[1].candidates[0].worldInfoTiming={entry:7};}];
 for(const change of changes){snapshot=structuredClone(snapshot);snapshot.revision++;change(snapshot);await getFrameHistory(controller,snapshot);}
 const history=await getFrameHistory(controller,snapshot);assert.equal(historyReads,6);
 assert.deepEqual(history.messages[1].candidates[0].modelMessage,{content:'committed body'});assert.equal(history.messages[1].candidates[0].reasoning,'committed reasoning');assert.deepEqual(history.messages[1].candidates[0].worldInfoTiming,{entry:7});
 const dom=new JSDOM('',{runScripts:'dangerously'});
 try{dom.window.eval(createFrameBootstrap(identity,history));assert.equal(dom.window.eval('getChatMessages(0)[0].name'),'Renamed');assert.deepEqual(JSON.parse(dom.window.eval('JSON.stringify(SillyTavern.getContext().chat[0].extra)')),{committed:true});}finally{dom.window.close();}
});

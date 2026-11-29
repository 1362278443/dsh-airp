import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import lodash from 'lodash';
import { createFrameBootstrap } from '../src/client/chat/frame-runtime.js';
import type { RuntimeSnapshot } from '../src/shared/core/message-runtime.js';
import type { FrameRequest } from '../src/client/chat/frame-runtime.js';
import type { VariableScriptApi } from '../src/shared/variables/script-variable-bindings.js';
import type { VariableNotification } from '../src/shared/variables/variables.js';

const copy = (value: any) => JSON.parse(JSON.stringify(value));
const source = {type:'message',messageId:'message',candidateId:'a'};
const initial = () => ({sessionId:'chat',revision:3,globalsRevision:2,globals:{n:1},variables:{stat_data:{n:2,nested:{a:1,b:2},items:[1,2]}},variableSource:source,variableSchema:{type:'object'},messages:[{id:'message',message_id:0,revision:1,role:'assistant',name:'Mira',message:'a',activeCandidateId:'a',activeCandidateIndex:0,variables:{stat_data:{n:2,nested:{a:1,b:2},items:[1,2]}},extra:{},candidates:[{id:'a',text:'a',stateAfter:{ values: {stat_data:{n:2,nested:{a:1,b:2},items:[1,2]}} }},{id:'b',text:'b',stateAfter:{ values: {stat_data:{n:9}} }}]}],worldbooks:[],characterData:{},presetData:{},resourceVariables:{character:{id:'card',revision:4,contentHash:'card-hash',values:{card:1}},preset:{id:'preset',revision:5,contentHash:'preset-hash',values:{preset:1}}}} as unknown as RuntimeSnapshot);
function frameFixture() {
 const dom=new JSDOM('',{runScripts:'dangerously'}),frame=dom.window as any,requests:any[]=[];
 let snapshot:any=initial(), includeSnapshot=true;
 const refresh=(next:any)=>{snapshot=copy(next);frame.dispatchEvent(new frame.MessageEvent('message',{source:frame.parent,data:{type:'airp:snapshot',token:'token',snapshot}}));};
 const read=(target:any)=>{
  const message=target.type==='message'?snapshot.messages.find((m:any)=>m.id===target.messageId):snapshot.messages.at(-1);
  const resolved=target.type==='global'?{type:'global'}:target.type==='message'?target:snapshot.variableSource;
  const values=target.type==='global'?snapshot.globals:target.type==='message'?message?.candidates.find((c:any)=>c.id===target.candidateId)?.stateAfter.values:snapshot.variables;
  return {kind:'all',values:copy(values),source:resolved,revision:target.type==='global'?{type:'global',revision:snapshot.globalsRevision}:{type:'session',sessionRevision:snapshot.revision,source:resolved,messageRevision:message?.revision}};
 };
 frame.postMessage=(request:any)=>{
  if(request.type!=='airp:request')return;requests.push(copy(request));
  queueMicrotask(()=>{
   let result:any,error:string|undefined;
   if(request.method==='variables.get')result=read(request.args.target);
   else if(request.method==='variables.replace') {
    const expected=read(request.args.target).revision;
    if(JSON.stringify(expected)!==JSON.stringify(request.args.expectedRevision))error='revision-conflict';
    else {
     result={...read(request.args.target),values:copy(request.args.values),succeeded:[{index:0,path:''}],failed:[]};
     if(request.args.target.type==='global'){snapshot.globals=copy(result.values);snapshot.globalsRevision++;}
     else {const m=snapshot.messages.find((m:any)=>m.id===result.source.messageId);m.candidates.find((c:any)=>c.id===result.source.candidateId).stateAfter.values=copy(result.values);m.revision++;snapshot.revision++;if(m.activeCandidateId===result.source.candidateId){m.variables=copy(result.values);snapshot.variables=copy(result.values);}}
     result={...result,...read(request.args.target)};
    }
   }
   frame.dispatchEvent(new frame.MessageEvent('message',{source:frame.parent,data:{type:'airp:result',token:'token',requestId:request.requestId,result,error,...(includeSnapshot?{snapshot}:{})}}));
  });
 };
 frame._=lodash;
 frame.eval(createFrameBootstrap({token:'token',sessionId:'chat',messageId:'message',candidateId:'a',part:0},snapshot));
 return {dom,frame,requests,refresh,omitSnapshots:()=>{includeSnapshot=false;},get snapshot(){return copy(snapshot);}};
}
test('native variables are Promise based and synchronous adapters return deep copies without wrapping stat_data',async()=>{
 const f=frameFixture();try {
  const operation=f.frame.airp.variables.get({target:{type:'session'}});assert.equal(typeof operation.then,'function');
  const read=await operation;read.values.stat_data.n=100;
  const data=f.frame.getVariables();data.stat_data.n=200;
  assert.equal(f.frame.Mvu.getMvuData().stat_data.n,2);
  assert.equal(f.frame.getVariables({type:'preset'}).preset,1);
  assert.equal(f.frame.getVariables({type:'character'}).card,1);
  for(const type of ['script','extension'])assert.throws(()=>f.frame.getVariables({type}),/不支持/);
 }finally{f.dom.window.close();}
});
test('async updater waits and keeps its original candidate and revision across a swipe',async()=>{
 const f=frameFixture();try {
  let release!:()=>void;const wait=new Promise<void>(resolve=>release=resolve);
  const update=f.frame.updateVariablesWith(async(value:any)=>{await wait;value.stat_data.n=42;return value;});
  assert.equal(f.requests.length,0);
  const next=f.snapshot;next.revision++;next.messages[0].revision++;next.messages[0].activeCandidateId='b';next.messages[0].activeCandidateIndex=1;next.variableSource={...source,candidateId:'b'};next.variables=next.messages[0].candidates[1].stateAfter.values;next.messages[0].variables=next.variables;f.refresh(next);
  release();await assert.rejects(update,/revision-conflict/);
  const request=f.requests.find(r=>r.method==='variables.replace');
  assert.deepEqual(request.args.target,source);assert.equal(request.args.expectedRevision.sessionRevision,3);
  assert.equal(f.frame.getVariables().stat_data.n,9);
 }finally{f.dom.window.close();}
});
test('recursive assign preserves fields and replaces arrays, insert fills missing leaves, deletion resolves nested paths',async()=>{
 const f=frameFixture();try {
  const assigned=await f.frame.insertOrAssignVariables({stat_data:{nested:{a:5},items:[9]}});
  assert.deepEqual(copy(assigned),{stat_data:{n:2,nested:{a:5,b:2},items:[9]}});
  const inserted=await f.frame.insertVariables({stat_data:{nested:{a:8,c:3},items:[4]}});
  assert.deepEqual(copy(inserted.stat_data),{n:2,nested:{a:5,b:2,c:3},items:[9]});
  const removed=await f.frame.deleteVariable('stat_data.nested.b');assert.equal(removed.delete_occurred,true);assert.deepEqual(copy(removed.variables.stat_data.nested),{a:5,c:3});
  assert.equal((await f.frame.deleteVariable('stat_data.absent')).delete_occurred,true);
 }finally{f.dom.window.close();}
});
test('message floor and swipe options resolve inactive candidate IDs, user messages only inherit reads',()=>{
 const f=frameFixture();try {
  assert.equal(f.frame.getVariables({type:'message',message_id:0,swipe_id:1}).stat_data.n,9);
  assert.equal(f.frame.Mvu.getCurrentMvuData().stat_data.n,2);
  assert.equal(typeof f.frame.Mvu.replaceCurrentMvuData,'function');
  const next=f.snapshot;next.messages.push({id:'user',message_id:1,revision:1,role:'user',name:'User',message:'hi',activeCandidateId:null,activeCandidateIndex:0,variables:next.variables,extra:{},candidates:[]});f.refresh(next);
  assert.equal(f.frame.getVariables({type:'message'}).stat_data.n,2);
  assert.equal(f.frame.getVariables({type:'message',message_id:-2,swipe_id:1}).stat_data.n,9);
  assert.throws(()=>f.frame.getVariables({type:'message',message_id:99}),/消息/);
 }finally{f.dom.window.close();}
});
test('session subscriptions follow swipe and tail deletion while explicit candidate subscriptions stay fixed',async()=>{
 const f=frameFixture();try {
  const session:any[]=[],fixed:any[]=[];const stop=f.frame.airp.variables.subscribe({target:{type:'session'}},(event:any)=>session.push(copy(event)));const stopFixed=f.frame.airp.variables.subscribe({target:source},(event:any)=>fixed.push(copy(event)));
  const next=f.snapshot;next.revision++;next.messages[0].revision++;next.messages[0].activeCandidateId='b';next.messages[0].activeCandidateIndex=1;next.variableSource={...source,candidateId:'b'};next.variables=next.messages[0].candidates[1].stateAfter.values;next.messages[0].variables=next.variables;f.refresh(next);
  assert.equal(session.at(-1).snapshot.values.stat_data.n,9);assert.equal(fixed.at(-1).type,'delta');assert.deepEqual(fixed.at(-1).delta.patches,[]);assert.equal(f.frame.getVariables({type:'message',swipe_id:0}).stat_data.n,2);
  const deleted=f.snapshot;deleted.revision++;deleted.messages=[];deleted.variables={};deleted.variableSource={type:'initialization',openingId:null};f.refresh(deleted);
  assert.deepEqual(session.at(-1).snapshot.values,{});assert.deepEqual(fixed.at(-1),{type:'unavailable',source});
  stop();stopFixed();const count=session.length;deleted.revision++;f.refresh(deleted);await Promise.resolve();assert.equal(session.length,count);
 }finally{f.dom.window.close();}
});
test('global snapshots advance independently and pagehide releases native subscriptions',()=>{
 const f=frameFixture();try {
  const seen:any[]=[];f.frame.airp.variables.subscribe({target:{type:'global'}},(event:any)=>seen.push(copy(event)));
  const next=f.snapshot;next.revision--;next.globalsRevision++;next.globals={n:7};f.refresh(next);
  assert.equal(f.frame.getVariables().stat_data.n,2);assert.equal(seen.at(-1).type,'delta');assert.deepEqual(seen.at(-1).delta.patches,[{op:'set',path:['values','n'],value:7}]);
  f.frame.dispatchEvent(new f.frame.Event('pagehide'));const count=seen.length;next.globalsRevision++;f.refresh(next);assert.equal(seen.length,count);
 }finally{f.dom.window.close();}
});

test('replacement helpers preserve void returns while update helpers return confirmed canonical values',async()=>{
 const f=frameFixture();try {
  assert.equal(await f.frame.replaceVariables({stat_data:{n:5}}),undefined);
  assert.equal(await f.frame.Mvu.replaceMvuData({stat_data:{n:6}}),undefined);
  assert.equal(f.frame.getVariables().stat_data.n,6);
  f.frame.getVariables=()=>{throw new Error('public Tavern helper must not be called by MVU');};
  assert.equal(f.frame.Mvu.getMvuData().stat_data.n,6);
 }finally{f.dom.window.close();}
});

test('native write acknowledgements refresh synchronous copies and subscriptions even without a history payload',async()=>{
 const f=frameFixture();try {
  f.omitSnapshots();const seen:any[]=[];f.frame.airp.variables.subscribe({target:{type:'global'}},(event:any)=>seen.push(copy(event)));
  const result=await f.frame.airp.variables.replace({target:{type:'global'},values:{n:7},expectedRevision:{type:'global',revision:2}});
  assert.equal(result.values.n,7);assert.equal(f.frame.getVariables({type:'global'}).n,7);assert.equal(seen.at(-1).type,'delta');assert.deepEqual(seen.at(-1).delta.patches,[{op:'set',path:['values','n'],value:7}]);
 }finally{f.dom.window.close();}
});

test('native subscriptions reject unknown target kinds and malformed message targets',()=>{
 const f=frameFixture();try {
  for(const target of [{type:'script'},{type:'message',messageId:'message'},{type:'session',actor:'model'}])assert.throws(()=>f.frame.airp.variables.subscribe({target},()=>{}),/目标/);
 }finally{f.dom.window.close();}
});
test('frame RPC errors preserve conflict codes for authored retry decisions',async()=>{
 const f=frameFixture();try {
  f.frame.postMessage=(request:any)=>{if(request.type==='airp:request')queueMicrotask(()=>f.frame.dispatchEvent(new f.frame.MessageEvent('message',{source:f.frame.parent,data:{type:'airp:result',token:'token',requestId:request.requestId,error:'changed',errorCode:'revision-conflict'}})));};
  await assert.rejects(f.frame.airp.variables.get({target:{type:'session'}}),{message:'changed',code:'revision-conflict'});
 }finally{f.dom.window.close();}
});

test('nested array deletion accepts Tavern numeric dot paths without producing holes',async()=>{
 const f=frameFixture();try {
  const result=await f.frame.deleteVariable('stat_data.items.0');assert.deepEqual(copy(result.variables.stat_data.items),[2]);
 }finally{f.dom.window.close();}
});

test('Tavern deletion preserves lodash quoted-key path semantics',async()=>{
 const f=frameFixture();try {
  await f.frame.insertOrAssignVariables({stat_data:{'odd.key':3}});
  const result=await f.frame.deleteVariable("stat_data['odd.key']");
  assert.equal(Object.hasOwn(result.variables.stat_data,'odd.key'),false);
 }finally{f.dom.window.close();}
});

test('aggregate variable copies preserve special JSON keys as own properties',()=>{
 const f=frameFixture();try {
  const next=f.snapshot;next.globalsRevision++;next.globals=JSON.parse('{"__proto__":{"n":8}}');f.refresh(next);
  const aggregate=f.frame.getAllVariables();assert.equal(Object.hasOwn(aggregate,'__proto__'),true);assert.equal(Object.getPrototypeOf(aggregate).n,undefined);
 }finally{f.dom.window.close();}
});

test('resource dictionary acknowledgements update synchronous values and subsequent CAS without a history payload',async()=>{
 for(const type of ['preset','character']){
  const f=frameFixture();try {
   let resource=f.snapshot.resourceVariables[type];const stale=f.snapshot;
   f.frame.postMessage=(request:any)=>{
    if(request.type!=='airp:request')return;f.requests.push(copy(request));
    queueMicrotask(()=>{
     const matches=request.args.expectedRevision===resource.revision&&request.args.expectedContentHash===resource.contentHash;
     if(matches)resource={...resource,revision:resource.revision+1,contentHash:`saved-${resource.revision+1}`,values:copy(request.args.values)};
     f.frame.dispatchEvent(new f.frame.MessageEvent('message',{source:f.frame.parent,data:{type:'airp:result',token:'token',requestId:request.requestId,...(matches?{result:{...resource,warnings:['history refresh failed']}}:{error:'revision-conflict'})}}));
    });
   };
   const confirmed=await f.frame.updateVariablesWith(()=>({saved:2}),{type});
   assert.deepEqual(copy(confirmed),{saved:2});assert.deepEqual(copy(f.frame.getVariables({type})),{saved:2});
   f.refresh(stale);assert.deepEqual(copy(f.frame.getVariables({type})),{saved:2});
   assert.equal(await f.frame.replaceVariables({saved:3},{type}),undefined);
   assert.equal(f.requests[1].args.expectedRevision,resource.revision-1);assert.equal(f.requests[1].args.expectedContentHash,`saved-${resource.revision-1}`);
   assert.deepEqual(copy(f.frame.getVariables({type})),{saved:3});
  }finally{f.dom.window.close();}
 }
});

test('resource confirmation preserves a differing-hash response snapshot at the saved revision',async()=>{
 for(const type of ['preset','character']){
  const f=frameFixture();try {
   const before=f.snapshot,saved={...before.resourceVariables[type],revision:before.resourceVariables[type].revision+1,contentHash:'saved-hash',values:{saved:2}};
   const external={...saved,contentHash:'external-hash',values:{external:3}},fresh={...before,resourceVariables:{...before.resourceVariables,[type]:external}};
   f.frame.postMessage=(request:any)=>{
    if(request.type!=='airp:request')return;f.requests.push(copy(request));
    const first=f.requests.length===1;
    queueMicrotask(()=>f.frame.dispatchEvent(new f.frame.MessageEvent('message',{source:f.frame.parent,data:{type:'airp:result',token:'token',requestId:request.requestId,result:first?saved:{...external,revision:external.revision+1,contentHash:'next-hash',values:request.args.values},...(first?{snapshot:fresh}:{})}})));
   };
   assert.deepEqual(copy(await f.frame.updateVariablesWith(()=>({saved:2}),{type})),{saved:2});
   assert.deepEqual(copy(f.frame.getVariables({type})),{external:3});
   await f.frame.replaceVariables({next:4},{type});assert.equal(f.requests[1].args.expectedRevision,external.revision);assert.equal(f.requests[1].args.expectedContentHash,'external-hash');
   assert.deepEqual(copy(f.frame.getVariables({type})),{next:4});
  }finally{f.dom.window.close();}
 }
});
test('an older equal-revision resource acknowledgement cannot roll back an independently received snapshot',async()=>{
 for(const type of ['preset','character']){
  const f=frameFixture();try {
   const before=f.snapshot,saved={...before.resourceVariables[type],revision:before.resourceVariables[type].revision+1,contentHash:'saved-hash',values:{saved:2}};
   const external={...saved,contentHash:'external-hash',values:{external:3}},fresh={...before,resourceVariables:{...before.resourceVariables,[type]:external}};
   let first:any;
   f.frame.postMessage=(request:any)=>{
    if(request.type!=='airp:request')return;f.requests.push(copy(request));
    if(!first){first=request;return;}
    queueMicrotask(()=>f.frame.dispatchEvent(new f.frame.MessageEvent('message',{source:f.frame.parent,data:{type:'airp:result',token:'token',requestId:request.requestId,result:{...external,revision:external.revision+1,contentHash:'next-hash',values:request.args.values}}})));
   };
   const pending=f.frame.replaceVariables({saved:2},{type});f.refresh(fresh);
   f.frame.dispatchEvent(new f.frame.MessageEvent('message',{source:f.frame.parent,data:{type:'airp:result',token:'token',requestId:first.requestId,result:saved}}));
   await pending;assert.deepEqual(copy(f.frame.getVariables({type})),{external:3});
   await f.frame.replaceVariables({next:4},{type});assert.equal(f.requests[1].args.expectedRevision,external.revision);assert.equal(f.requests[1].args.expectedContentHash,'external-hash');
   assert.deepEqual(copy(f.frame.getVariables({type})),{next:4});
  }finally{f.dom.window.close();}
 }
});

test('native delta acknowledgements reconstruct derived values and metadata without a history request',async()=>{
 const f=frameFixture();try {
  f.omitSnapshots();const seen:VariableNotification[]=[];f.frame.airp.variables.subscribe({target:source},(event:VariableNotification)=>seen.push(copy(event)));
  f.frame.postMessage=(request:FrameRequest)=>{
   if(request.type!=='airp:request')return;f.requests.push(copy(request));
   const delta={kind:'delta',source,baseRevision:{type:'session',sessionRevision:3,source,messageRevision:1},revision:{type:'session',sessionRevision:4,source,messageRevision:2},patches:[{op:'set',path:['values','stat_data','n'],value:7},{op:'set',path:['values','derived'],value:14},{op:'set',path:['mvu'],value:{delta_data:{n:'2->7'}}}],succeeded:[{index:0,path:'stat_data.n'}],failed:[]};
   queueMicrotask(()=>f.frame.dispatchEvent(new f.frame.MessageEvent('message',{source:f.frame.parent,data:{type:'airp:result',token:'token',requestId:request.requestId,result:delta}})));
  };
  const api:VariableScriptApi=f.frame.airp.variables;
  const result=await api.update({target:{type:'message',messageId:'message',candidateId:'a'},expectedRevision:{type:'session',sessionRevision:3,source:{type:'message',messageId:'message',candidateId:'a'},messageRevision:1},operations:[{op:'replace',path:'stat_data.n',value:5}]});
  assert.deepEqual(copy(result.values.stat_data),{n:7,nested:{a:1,b:2},items:[1,2]});assert.equal(result.values.derived,14);assert.deepEqual(copy(result.mvu),{delta_data:{n:'2->7'}});
  assert.deepEqual(f.requests.map((item:FrameRequest)=>item.method),['variables.update']);assert.equal(f.requests[0].args.responseMode,'delta');assert.equal(seen.at(-1)?.type,'delta');
  if(result.mvu)result.mvu.delta_data={n:'mutated'};assert.equal(f.frame.Mvu.getCurrentMvuData().delta_data.n,'2->7');
 }finally{f.dom.window.close();}
});

test('disconnected delta revisions fetch the complete original candidate and retain operation errors',async()=>{
 const f=frameFixture();try {
  f.frame.postMessage=(request:FrameRequest)=>{
   if(request.type!=='airp:request')return;f.requests.push(copy(request));
   const revision={type:'session',sessionRevision:4,source,messageRevision:2};
   const result=request.method==='variables.get'?{kind:'all',source,revision,values:{stat_data:{n:8}},mvu:{schema:{}}}:{kind:'delta',source,baseRevision:{type:'session',sessionRevision:2,source,messageRevision:1},revision,patches:[{op:'set',path:['values','stat_data','n'],value:99}],succeeded:[{index:0,path:'stat_data.n'}],failed:[{index:1,path:'bad',code:'path',stage:'path',reason:'missing'}]};
   queueMicrotask(()=>f.frame.dispatchEvent(new f.frame.MessageEvent('message',{source:f.frame.parent,data:{type:'airp:result',token:'token',requestId:request.requestId,result}})));
  };
  const api:VariableScriptApi=f.frame.airp.variables;
  const result=await api.update({target:{type:'message',messageId:'message',candidateId:'a'},expectedRevision:{type:'session',sessionRevision:3,source:{type:'message',messageId:'message',candidateId:'a'},messageRevision:1},operations:[{op:'replace',path:'stat_data.n',value:5}]});
  assert.deepEqual(copy(result.values.stat_data),{n:8});assert.equal(result.failed[0].reason,'missing');assert.deepEqual(f.requests.map((item:FrameRequest)=>item.method),['variables.update','variables.get']);assert.deepEqual(f.requests[1].args.target,source);
 }finally{f.dom.window.close();}
});

test('synchronous updater helpers start their frozen native write before returning and expose confirmed state everywhere',async()=>{
 const f=frameFixture();try {
  f.omitSnapshots();
  const inserted=f.frame.TavernHelper.insertOrAssignVariables({shared:4});
  assert.equal(f.requests.length,1);
  assert.equal(f.requests[0].method,'variables.replace');
  assert.deepEqual(f.requests[0].args.target,source);
  await inserted;
  assert.equal(f.snapshot.variables.shared,4);
  assert.equal(f.frame.getVariables().shared,4);
  assert.equal(f.frame.Mvu.getCurrentMvuData().shared,4);
  const native:VariableScriptApi=f.frame.airp.variables;
  const read=await native.get({target:source});
  assert.equal(read.kind,'all');
  if(read.kind==='all')assert.equal(read.values.shared,4);
  const deleted=f.frame.deleteVariable('shared');
  assert.equal(f.requests.at(-1).method,'variables.replace');
  await deleted;
  assert.equal(Object.hasOwn(f.snapshot.variables,'shared'),false);
  assert.equal(Object.hasOwn(f.frame.TavernHelper.getVariables(),'shared'),false);
 }finally{f.dom.window.close();}
});

test('shared updater awaits cross-realm thenables and returns detached canonical native values',async()=>{
 const f=frameFixture();try {
  f.omitSnapshots();
  const {promise:ready,resolve}=Promise.withResolvers<void>();
  f.frame.updaterReady=resolve;
  const updating=f.frame.eval('updateVariablesWith(values=>({then(resolve){window.finishUpdate=()=>{values.stat_data.n=6;resolve(values);};window.updaterReady();}}))');
  assert.equal(f.requests.length,0);
  await ready;
  f.frame.eval('finishUpdate();');
  const confirmed=await updating;
  assert.equal(f.snapshot.variables.stat_data.n,6);
  assert.equal(f.frame.Mvu.getCurrentMvuData().stat_data.n,6);
  confirmed.stat_data.n=999;
  assert.equal(f.frame.TavernHelper.getVariables().stat_data.n,6);
 }finally{f.dom.window.close();}
});

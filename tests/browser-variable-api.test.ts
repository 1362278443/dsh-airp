import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiFailure, getVariables, updateVariables, replaceVariables, subscribeVariables } from '../src/client/core/api.js';
import type { VariableNotification } from '../src/shared/variables/variables.js';
import { setImmediate as settle } from 'node:timers/promises';

test('simple variable buttons read revision once and stale edits never automatically retry', async () => {
 const original = globalThis.fetch, calls: any[] = [];
 globalThis.fetch = async (_input, init) => {
  const request = JSON.parse(String(init!.body)); calls.push(request);
  if (request.op === 'variables.get') return Response.json({ ok: true, value: { kind: 'all', values: { n: 1 }, source: { type: 'global' }, revision: { type: 'global', revision: 3 } } });
  return Response.json({ ok: false, error: { code: 'revision-conflict', message: 'stale', actualRevision: 4 } }, { status: 409 });
 };
 try {
  await assert.rejects(updateVariables({ target: { type: 'global' } }, [{ op: 'add', path: 'n', value: 1 }]), ApiFailure);
  assert.deepEqual(calls.map(item => item.op), ['variables.get', 'variables.update']);
  assert.deepEqual(calls[1].expectedRevision, { type: 'global', revision: 3 });
  calls.length = 0;
  await assert.rejects(replaceVariables({ target: { type: 'global' } }, { n: 2 }, { type: 'global', revision: 1 }), ApiFailure);
  assert.equal(calls.length, 1); assert.deepEqual(calls[0].expectedRevision, { type: 'global', revision: 1 });
 } finally { globalThis.fetch = original; }
});

test('browser fixed candidate subscription reports unavailable and removes its refresh listener', async () => {
 const original = globalThis.fetch, listeners = new Set<() => void>(), events: any[] = [];
 let reads = 0;
 const target = { type: 'message' as const, messageId: '00000000-0000-4000-8000-000000000001', candidateId: '00000000-0000-4000-8000-000000000002' };
 const sessionId = '00000000-0000-4000-8000-000000000003';
 globalThis.fetch = async (_input, init) => {
  const request = JSON.parse(String(init!.body));
  if (request.op === 'variables.replace') return Response.json({ ok: true, value: { kind: 'all', values: {}, source: target, revision: { type: 'session', sessionRevision: 2, source: target, messageRevision: 2 }, succeeded: [{ index: 0, path: '' }], failed: [] } });
  reads++; return Response.json({ ok: false, error: { code: 'not-found', message: 'candidate deleted' } }, { status: 404 });
 };
 try {
  const event = new Promise<void>(resolve => {
   subscribeVariables({ snapshot: () => ({ current: null }), subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } }, { sessionId, target }, value => { events.push(value); resolve(); });
  });
  await event; await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, [{ type: 'unavailable', source: target }]); assert.equal(listeners.size, 0);
  await replaceVariables({ sessionId, target: { type: 'session' } }, {}, { type: 'session', sessionRevision: 1, source: target, messageRevision: 1 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 1); assert.equal(events.length, 1);
 } finally { globalThis.fetch = original; }
});

test('browser acknowledgements rebuild confirmed deltas and recover disconnected revisions once',async()=>{
 const original=globalThis.fetch,calls:string[]=[];
 const source={type:'global' as const},query={sessionId:'delta-recovery',target:source};
 let revision=1;
 globalThis.fetch=async(_url,init)=>{
  const input=JSON.parse(String(init?.body));calls.push(input.op);
  const value=input.op==='variables.get'?{kind:'all',source,revision:{type:'global',revision},values:{n:revision===1?1:8}}:{kind:'delta',source,baseRevision:{type:'global',revision:input.expectedRevision.revision},revision:{type:'global',revision:2},patches:[{op:'set',path:['values','n'],value:2},{op:'set',path:['values','derived'],value:4}],succeeded:[{index:0,path:'n'}],failed:[]};
  return Response.json({ok:true,value});
 };
 try{
  const first=await updateVariables(query,[{op:'add',path:'n',value:1}]);
  assert.deepEqual(first.values,{n:2,derived:4});assert.deepEqual(calls,['variables.get','variables.update']);
  revision=8;calls.length=0;
  const recovered=await updateVariables(query,[{op:'add',path:'n',value:1}],{type:'global',revision:7});
  assert.deepEqual(recovered.values,{n:8});assert.deepEqual(calls,['variables.update','variables.get']);assert.equal(recovered.succeeded.length,1);
 }finally{globalThis.fetch=original;}
});

test('fixed candidate subscriptions advance only their revision for writes to another candidate',async()=>{
 const original=globalThis.fetch,events:VariableNotification[]=[];
 const source={type:'message' as const,messageId:'first',candidateId:'a'},other={type:'message' as const,messageId:'second',candidateId:'b'};
 let fixedReads=0;const listeners=new Set<()=>void>();
 globalThis.fetch=async(_url,init)=>{
  const input=JSON.parse(String(init?.body));
  const value=input.op==='variables.get'?{kind:'all',source:input.target,revision:{type:'session',sessionRevision:input.target.messageId==='first'?1:2,source:input.target,messageRevision:1},values:{n:input.target.messageId==='first'?1:8}}:{kind:'delta',source:other,baseRevision:{type:'session',sessionRevision:1,source:other,messageRevision:1},revision:{type:'session',sessionRevision:2,source:other,messageRevision:2},patches:[{op:'set',path:['values','n'],value:8}],succeeded:[{index:0,path:'n'}],failed:[]};
  if(input.op==='variables.get'&&input.target.messageId==='first')fixedReads++;
  return Response.json({ok:true,value});
 };
 const stop=subscribeVariables({snapshot:()=>({current:null}),subscribe:listener=>{listeners.add(listener);return()=>listeners.delete(listener);}},{sessionId:'fixed-revision',target:source},event=>events.push(event));
 try{
  await settle();
  await replaceVariables({sessionId:'fixed-revision',target:other},{n:8},{type:'session',sessionRevision:1,source:other,messageRevision:1});
  assert.equal(fixedReads,1);assert.equal(events[1].type,'delta');
  if(events[1].type!=='delta')throw Error('Expected revision delta');
  assert.deepEqual(events[1].delta.patches,[]);assert.deepEqual(events[1].delta.source,source);assert.equal(events[1].delta.revision.type==='session'&&events[1].delta.revision.sessionRevision,2);
 }finally{stop();globalThis.fetch=original;}
});

test('browsing candidate snapshots evicts older reconstruction bases while recent reads remain reusable',async t=>{
 const calls:string[]=[],reads=new Map<string,number>();
 t.mock.method(globalThis,'fetch',async(_url,init)=>{
  const input=JSON.parse(String(init?.body)),source=input.target,key=source.candidateId;calls.push(input.op);
  if(input.op==='variables.get'){const count=(reads.get(key)??0)+1;reads.set(key,count);return Response.json({ok:true,value:{kind:'all',source,revision:{type:'session',sessionRevision:count===1?1:2,source,messageRevision:count===1?1:2},values:{n:count===1?3:4}}});}
  return Response.json({ok:true,value:{kind:'delta',source,baseRevision:input.expectedRevision,revision:{type:'session',sessionRevision:2,source,messageRevision:2},patches:[{op:'set',path:['values','n'],value:4}],succeeded:[{index:0,path:'n'}],failed:[]}});
 });
 const target=(index:number)=>({type:'message' as const,messageId:`cache-message-${index}`,candidateId:`cache-candidate-${index}`});
 for(let index=0;index<64;index++)await getVariables({sessionId:'bounded-history',target:target(index)});
 calls.length=0;const first=target(0);
 const recovered=await updateVariables({sessionId:'bounded-history',target:first},[{op:'add',path:'n',value:1}],{type:'session',sessionRevision:1,source:first,messageRevision:1});
 assert.deepEqual(calls,['variables.update','variables.get']);assert.deepEqual(recovered.values,{n:4});assert.equal(reads.get(first.candidateId),2);
 calls.length=0;const recent=target(63);
 const reused=await updateVariables({sessionId:'bounded-history',target:recent},[{op:'add',path:'n',value:1}],{type:'session',sessionRevision:1,source:recent,messageRevision:1});
 assert.deepEqual(calls,['variables.update']);assert.deepEqual(reused.values,{n:4});assert.equal(reads.get(recent.candidateId),1);
});

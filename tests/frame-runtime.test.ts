import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createFrameBootstrap, buildFrameDocument } from '../src/client/chat/frame-runtime.js';
import type { RuntimeSnapshot } from '../src/shared/core/message-runtime.js';

const snapshot = { sessionId:'chat', revision:3, globalsRevision:2, variables:{stat_data:{value:9}}, variableSource:{type:'message',messageId:'message',candidateId:'candidate'},variableSchema:{},resourceVariables:{character:{id:null,revision:1,contentHash:'',values:{}},preset:{id:'preset',revision:1,contentHash:'',values:{}}},globals:{global:1}, messages:[{id:'message',message_id:0,message:'<status>raw</status>',activeCandidateId:'candidate',name:'Mira',role:'assistant',variables:{stat_data:{value:4}},revision:1,candidates:[{id:'candidate',text:'raw',stateAfter:{ values: {stat_data:{value:4}} }}]}],worldbooks:[],characterData:{},presetData:{} } as unknown as RuntimeSnapshot;
const identity = {token:'token',sessionId:'chat',messageId:'message',candidateId:'candidate',part:0};

test('frame bootstrap supplies synchronous raw-message and candidate-variable APIs before HTML scripts', () => {
 const dom = new JSDOM('',{runScripts:'dangerously'});
 dom.window.eval(createFrameBootstrap(identity,snapshot));
 const frame = dom.window as any;
 assert.equal(frame.getCurrentMessageId(),0);
 assert.equal(frame.getChatMessages(0)[0].message,'<status>raw</status>');
 assert.equal(frame.getVariables({type:'message',message_id:0}).stat_data.value,4);
 assert.equal(frame.getVariables({type:'chat'}).stat_data.value,9);
 assert.equal(frame.Mvu.getMvuData({type:'message',message_id:0}).stat_data.value,4);
 frame.getVariables({type:'message'}).stat_data.value=100;
 assert.equal(frame.getVariables({type:'message'}).stat_data.value,4);
 dom.window.close();
});
test('HTML frames retain getScriptId compatibility globally and through TavernHelper',()=>{
 const dom=new JSDOM('',{runScripts:'dangerously'}),frame=dom.window as any;
 frame.eval(createFrameBootstrap(identity,snapshot));
 assert.equal(frame.getScriptId(),'message');
 assert.equal(frame.TavernHelper.getScriptId(),'message');assert.equal(frame.getCurrentScriptId(),frame.getScriptId());
 dom.window.close();
});
test('shared registration preserves unrelated globals while exposing one native and Tavern backend',()=>{
 const dom=new JSDOM('',{runScripts:'dangerously'});
 try {
  dom.window.eval('window.airp={existing:"airp"};window.TavernHelper={existing:"tavern"};window.unrelated="kept";');
  dom.window.eval(createFrameBootstrap(identity,snapshot));
  assert.equal(dom.window.eval('airp.existing'),'airp');
  assert.equal(dom.window.eval('TavernHelper.existing'),'tavern');
  assert.equal(dom.window.eval('unrelated'),'kept');
  assert.equal(dom.window.eval('airp.variables.registerVariableSchema === TavernHelper.registerVariableSchema'),true);
  dom.window.eval('TavernHelper.getVariables({type:"message"}).stat_data.value=999;');
  assert.equal(dom.window.eval('Mvu.getCurrentMvuData().stat_data.value'),4);
 }finally{dom.window.close();}
});
test('same-session snapshot updates change synchronous data and emit native candidate subscription notifications', async () => {
 const dom = new JSDOM('',{runScripts:'dangerously'}), frame = dom.window as any;
 frame.eval(createFrameBootstrap(identity,snapshot));
 frame.eval('window.updates=[];airp.variables.subscribe({target:{type:"message",messageId:"message",candidateId:"candidate"}},event=>updates.push(event));');
 frame.updates=[];
 const next=structuredClone(snapshot);next.revision++;next.messages[0].variables={stat_data:{value:7}};next.messages[0].candidates[0].stateAfter.values=next.messages[0].variables;
 frame.dispatchEvent(new frame.MessageEvent('message',{source:frame.parent,data:{type:'airp:snapshot',token:'wrong',snapshot:next}}));
 assert.equal(frame.getVariables({type:'message'}).stat_data.value,4);
 frame.dispatchEvent(new frame.MessageEvent('message',{source:frame.parent,data:{type:'airp:snapshot',token:'token',snapshot:next}}));
 assert.equal(frame.getVariables({type:'message'}).stat_data.value,7);
 await new Promise(resolve=>setTimeout(resolve,0));
 assert.equal(frame.updates.length,1);
 dom.window.close();
});
test('HTML document bootstrap precedes original scripts and snapshot strings cannot terminate injected scripts', () => {
 const value=structuredClone(snapshot);value.messages[0].message='</script><script>window.injected = true</script>';
 const html=buildFrameDocument('<!doctype html><html><head><script>window.raw = getChatMessages(0)[0].message;</script></head><body>UI</body></html>',identity,value);
 const dom=new JSDOM(html,{runScripts:'dangerously'}),frame=dom.window;
 try {
  assert.equal(frame.raw,value.messages[0].message);
  assert.equal(frame.injected,undefined);
 } finally {dom.window.close();}
});
test('documents serialize a shared history once but never reuse a same-revision replacement or a frame identity', () => {
 const value=structuredClone(snapshot), messages=value.messages;
 let reads=0;
 Object.defineProperty(value,'messages',{enumerable:true,get(){reads++;return messages;}});
 const build=(token:string, history:RuntimeSnapshot)=>buildFrameDocument('<main></main>',{...identity,token},history);
 const tokens=Array.from({length:8},(_,index)=>`frame-token-${index}`);
 const pages=tokens.map(token=>build(token,value));
 assert.equal(reads,1);
 for(const [index,page] of pages.entries()) assert.deepEqual(tokens.filter(token=>page.includes(token)),[tokens[index]]);
 const replacement=structuredClone(snapshot);
 replacement.messages[0].message='changed <body>';
 assert.ok(build('third-frame-token',replacement).includes('changed \\u003cbody>'));
});
test('frame bootstrap strips unused presetData and worldbook entry data while preserving synchronous metadata APIs', () => {
 const bulky = structuredClone(snapshot);
 bulky.presetData = { huge: 'PRESET_SENTINEL_' + 'x'.repeat(2048) };
 bulky.worldbooks = [
   { id: 'wb-1', name: 'PrimaryLore', revision: 1, sources: ['character-primary'], data: { entries: [{ content: 'WB_SENTINEL_' + 'y'.repeat(2048) }] } },
   { id: 'wb-2', name: 'AuxLore', revision: 1, sources: ['character-auxiliary'], data: { entries: [{ content: 'WB_AUX_SENTINEL' }] } },
 ];
 bulky.characterData = { name: 'Mira', data: { description: 'Harbor keeper' } };
 const html = buildFrameDocument('<main></main>', identity, bulky);
 assert.ok(!html.includes('PRESET_SENTINEL_'), 'unused presetData must not be serialized into iframe srcdoc');
 assert.ok(!html.includes('WB_SENTINEL_'), 'unused worldbook entry data must not be serialized into iframe srcdoc');
 const dom = new JSDOM('', { runScripts: 'dangerously' });
 try {
   dom.window.eval(createFrameBootstrap(identity, bulky));
   assert.deepEqual(JSON.parse(dom.window.eval('JSON.stringify(getWorldbookNames())')), ['PrimaryLore', 'AuxLore']);
   assert.deepEqual(JSON.parse(dom.window.eval('JSON.stringify(getCharWorldbookNames())')), { primary: 'PrimaryLore', additional: ['AuxLore'] });
   assert.equal(dom.window.eval('SillyTavern.getContext().characters[0].name'), 'Mira');
 } finally {
   dom.window.close();
 }
});
test('HTML lifecycle events distinguish message sends, edits and candidate switches by message identity',async()=>{
 const dom=new JSDOM('',{runScripts:'dangerously'}),frame=dom.window as any;
 frame.eval(createFrameBootstrap(identity,snapshot));
 frame.eval('window.seen=[];for(const name of ["MESSAGE_SENT","MESSAGE_RECEIVED","MESSAGE_UPDATED","MESSAGE_SWIPED"])eventOn(tavern_events[name],id=>seen.push([name,id]));');
 const update=async(next:RuntimeSnapshot)=>{frame.dispatchEvent(new frame.MessageEvent('message',{source:frame.parent,data:{type:'airp:snapshot',token:'token',snapshot:next}}));await Promise.resolve();await Promise.resolve();};
 const sent=structuredClone(snapshot);sent.revision++;sent.messages.push({...sent.messages[0],id:'user',message_id:1,role:'user',message:'new user',activeCandidateId:'user-candidate'});
 await update(sent);assert.deepEqual(JSON.parse(JSON.stringify(frame.seen)),[['MESSAGE_SENT',1]]);
 const edited=structuredClone(sent);edited.revision++;edited.messages[0].message='edited';
 await update(edited);assert.deepEqual(JSON.parse(JSON.stringify(frame.seen)),[['MESSAGE_SENT',1],['MESSAGE_UPDATED',0]]);
 const swiped=structuredClone(edited);swiped.revision++;swiped.messages[0].activeCandidateId='other';swiped.messages[0].message='other candidate';
 await update(swiped);assert.deepEqual(JSON.parse(JSON.stringify(frame.seen)),[['MESSAGE_SENT',1],['MESSAGE_UPDATED',0],['MESSAGE_SWIPED',0]]);
 dom.window.close();
});
test('a generation can finish after thirty seconds without its helper promise timing out',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const dom=new JSDOM('',{runScripts:'dangerously'}),frame=dom.window as any,requests:any[]=[];
 frame.postMessage=(data:any)=>requests.push(data);frame.eval(createFrameBootstrap(identity,snapshot));
 let status='pending';const generated=frame.generate({user_input:'hello'}).then((value:string)=>{status=value;},()=>{status='rejected';});
 const request= requests.find(value=>value.type==='airp:request'&&value.method==='generate');
 t.mock.timers.tick(30001);await Promise.resolve();assert.equal(status,'pending');
 frame.dispatchEvent(new frame.MessageEvent('message',{source:frame.parent,data:{type:'airp:result',token:'token',requestId:request.requestId,result:'reply'}}));
 await generated;assert.equal(status,'reply');dom.window.close();
});
test('unsupported raw generation cannot send an unrelated composer draft',async()=>{
 const dom=new JSDOM('',{runScripts:'dangerously'}),frame=dom.window as any,requests:any[]=[];
 frame.postMessage=(data:any)=>requests.push(data);frame.eval(createFrameBootstrap(identity,snapshot));
 const operation=frame.generateRaw({ordered_prompts:[{role:'user',content:'raw request'}]});
 const request=requests.find(value=>value.type==='airp:request'&&value.method==='generate');
 if(request)frame.dispatchEvent(new frame.MessageEvent('message',{source:frame.parent,data:{type:'airp:result',token:'token',requestId:request.requestId,result:'sent draft'}}));
 await assert.rejects(operation,/generateRaw/);
 assert.ok(!requests.some(value=>value.type==='airp:request'&&value.method==='generate'));dom.window.close();
});

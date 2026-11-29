import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { fixture, stamp } from './helpers/spreset-fixture.js';
import { createEvaluationEnv } from '../src/compat/luker/macros.js';
import { renderTemplate } from '../src/host/runtime/template-runtime.js';
(globalThis as any).__AIRP_VARIABLE_REALM__ = buildSync({ entryPoints: ['src/host/variables/realm-entry.ts'], bundle: true, write: false, format: 'iife', globalName: 'AIRPVariableRealm', platform: 'browser', target: 'es2024' }).outputFiles[0].text;
(globalThis as any).__AIRP_MVU_REALM__ = buildSync({ entryPoints: ['src/host/variables/mvu-realm.ts'], bundle: true, write: false, format: 'iife', globalName: 'AIRPMvuRealm', platform: 'browser', target: 'es2024', supported: { 'async-await': false, 'async-generator': false } }).outputFiles[0].text;
function env() { const input=fixture(); input.state.values={hp:20}; return createEvaluationEnv(stamp,input.state,{hp:70}); }
test('cache is an independent story copy and successful writes update only their cache path',()=>{
 const e=env(); assert.equal(renderTemplate('<% variables.hp=99; variables.temp=3; %><%- getvar("hp") %>',e,{}),'99');
 assert.equal(e.state.values.hp,20);
 assert.equal(renderTemplate('<% setvar("hp",25) %><%- getvar("hp") %>/<%- getvar("temp") %>',e,{}),'25/3');
 assert.equal(e.state.values.hp,25);
 assert.equal(renderTemplate('<%- getvar("temp",{noCache:true,defaults:"gone"}) %>/<%- getvar("hp") %>',e,{}),'gone/25');
});
test('global and initial writes synchronize cache without aggregating their sources',()=>{
 const e=env(); assert.equal(renderTemplate('<%- getvar("hp") %>/<%- getvar("hp","global") %>',e,{}),'20/70');
 assert.equal(renderTemplate('<% setvar("hp",8,"initial"); setvar("globalOnly",7,"global") %><%- getvar("hp") %>/<%- getvar("globalOnly") %>',e,{}),'8/7');
 assert.equal(e.state.values.hp,20);
 assert.equal(renderTemplate('<%- getvar("hp",{noCache:true}) %>/<%- getvar("hp","initial") %>',e,{}),'20/8');
});
test('options flags, results, merge, index, defaults and arithmetic match the reference',()=>{
 const e=env();
 assert.equal(renderTemplate('<%- setvar("hp",25,"old") %>/<%- setvar("hp",30,"nx") %>/<%- setvar("missing",1,"xx") %>/<%- getvar("hp") %>',e,{}),'20///25');
 assert.equal(renderTemplate('<% setvar("list","[1,2]"); setvar("list",4,{index:1}); %><%- getvar("list",{index:1}) %>/<%- getvar("absent",{defaults:6}) %>',e,{}),'4/6');
 assert.equal(renderTemplate('<% setvar("arr",[1]); setvar("arr",[2],{merge:true}); %><%- JSON.stringify(getvar("arr")) %>/<%- incvar("hp",10,{min:0,max:30}) %>/<%- decvar("hp",3) %>',e,{}),'[1,2]/30/27');
 assert.equal(renderTemplate('<%- setvar("hp",28,"fullcache").hp %>',e,{}),'28');
});
test('template facing copies cannot bypass story setters',()=>{
 const e=env(); renderTemplate('<% getvar(null,"local").hp=999; SillyTavern.getContext().variables.hp=999; getVariables().hp=998; %>',e,{});
 assert.equal(e.state.values.hp,20);
 assert.equal(renderTemplate('<%- typeof __airp %>/<%- typeof state %>',e,{}),'undefined/undefined');
});

import { configureTemplateEnvironment, templateVariableContext } from '../src/host/runtime/template-runtime.js';
import { CompatRunner } from '../src/host/runtime/compat-runner.js';
import type { FrozenVariableConfig } from '../src/shared/core/model.js';
import type { ActiveMessage } from '../src/shared/core/compat.js';
function config():FrozenVariableConfig{return {variableDefinition:{formatVersion:1,schema:{type:'object',properties:{hp:{type:'number',minimum:0,maximum:100},name:{type:'string',readOnly:true}},required:['hp','name'],additionalProperties:false},initialValues:{hp:3,name:'seed'}},initialization:{sharedSource:'character',sharedState: { values: {hp:3,name:'seed'} },openings:[],openingId:null,stamp}};}
function strict(actor:'user'|'model'='user') {const e=env(); e.state.values.name='old'; configureTemplateEnvironment(e,templateVariableContext(e,config(),[],actor)); return e;}
test('each EJS setter validates permissions and real Zod before the next statement',()=>{
 const e=strict('model'); e.templateContext!.configuration!.variableDefinition.rulesSource='registerVariableRules(z.any().transform(s=>{s.hp=Math.min(100,s.hp); return s;}));';
 assert.equal(renderTemplate('<% setvar("hp",200); try {setvar("name","blocked")} catch(e) {variables.failure=e.message;} %><%- getvar("hp") %>/<%- getvar("name") %>',e,{}),'100/old');
 assert.equal(e.state.values.name,'old'); assert.equal(e.templateContext!.runtime.storyWrites,1);
 const user=strict(); renderTemplate('<% setvar("name","allowed");setvar("hp",20); %>',user,{}); assert.equal(user.state.values.name,'allowed'); assert.equal(user.templateContext!.runtime.storyWrites,2);
});
test('cache rebuild and initial reload are distinct frozen lifecycles',()=>{
 const e=strict(); renderTemplate('<% setvar("hp",8,"initial");variables.temp=4; %>',e,{});
 assert.equal(renderTemplate('<%- getvar("hp",{noCache:true}) %>/<%- getvar("hp","initial") %>/<%- getvar("temp",{defaults:"gone"}) %>',e,{}),'20/8/gone');
 assert.equal(renderTemplate('<% reloadInitialVariables() %><%- getvar("hp","initial") %>',e,{}),'3');
 assert.equal(e.templateContext!.runtime.storyWrites,0);assert.equal(e.state.values.hp,20);
});
test('withMsg resolves actual positions and candidate IDs and users have no write snapshot',()=>{
 const e=strict(); const id=crypto.randomUUID(), a=crypto.randomUUID(), b=crypto.randomUUID();
 const messages:ActiveMessage[]=[{id,position:0,role:'assistant',speaker:'Mira',text:'a',legacyExtra:{},candidateId:b,variantIndex:1,candidateVariables:[{id:a,values:{hp:1,name:'a'}},{id:b,values:{hp:2,name:'b'}}],variables:{hp:2,name:'b'}},{id:crypto.randomUUID(),position:1,role:'user',speaker:'Reader',text:'b',legacyExtra:{}}];
 configureTemplateEnvironment(e,templateVariableContext(e,config(),messages));
 assert.equal(renderTemplate('<%- getvar("hp",{scope:"message",withMsg:{id:-1}}) %>/<%- getvar("hp",{scope:"message",withMsg:{id:0,swipe_id:0}}) %>',e,{}),'2/1');
 assert.throws(()=>renderTemplate('<% setvar("hp",4,{withMsg:{id:-1}}) %>',e,{}),/assistant snapshot/);
 renderTemplate('<% setvar("hp",4,{withMsg:{id:0,swipe_id:0}}) %>',e,{});
 assert.deepEqual(e.templateContext!.runtime.messageWrites,[{messageId:id,candidateId:a,values:{hp:4,name:'a'}}]); assert.equal(e.state.values.hp,20);
 assert.throws(()=>renderTemplate('<%- getvar("hp",{scope:"message",withMsg:{id:99},defaults:0}) %>',e,{}),/target/);
});
test('real worker binds authored scripts to user and model output to model',async()=>{
 const runner=new CompatRunner();const input=fixture(); const resources={character:input.character,persona:input.persona,preset:input.preset,worldbooks:input.worldbooks,settings:input.settings};
 const base={text:'<% setvar("name","edited") %>done',mode:'accept' as const,variableConfiguration:config(),state:{values: {hp:20,name:'old'},worldInfoTiming:{}},globals:{},resources,view:input.view};
 try {
  const user=await runner.run('process',{...base,role:'user'},stamp); assert.equal(user.nextState.values.name,'edited');assert.equal(user.variableSuccessCount,1);
  await assert.rejects(runner.run('process',{...base,role:'assistant'},stamp),/permission/);
  const author=await runner.run('process',{...base,role:'assistant',variableActor:'user'},stamp);assert.equal(author.nextState.values.name,'edited');
 }finally{await runner.close();}
});
test('real macro worker retains canonical writes and warnings without legacy operation transport', async () => {
 const runner = new CompatRunner(), input = fixture(), configuration = config();
 configuration.variableDefinition.rulesSource = 'registerVariableRules(z.any().transform(s=>({...s,hp:Math.min(s.hp,100)})));';
 try {
  const processed = await runner.run('process', { text: '{{setvar::hp::200}}{{getvar::hp}}/{{setvar::name::blocked}}{{getvar::name}}', role: 'assistant', mode: 'accept', variableConfiguration: configuration, state: { values: { hp: 20, name: 'old' }, worldInfoTiming: {} }, globals: {}, resources: { character: input.character, persona: input.persona, preset: input.preset, worldbooks: input.worldbooks, settings: input.settings }, view: input.view }, stamp);
  assert.deepEqual(processed.nextState.values, { hp: 100, name: 'old' }); assert.equal(processed.variableSuccessCount, 1);
  assert.ok(processed.warnings.some(warning => /permission/.test(warning)));
  assert.equal(Object.hasOwn(processed, 'legacyVarOps'), false);
 } finally { await runner.close(); }
});
test('display dryRun setters stay isolated and cannot override model permissions',()=>{
 const e=strict();assert.equal(renderTemplate('<% setvar("hp",8) %><%- getvar("hp") %>',e,{},true),'20');
 assert.equal(renderTemplate('<% setvar("hp",8,true) %><%- getvar("hp") %>',e,{},true),'8');
 const model=strict('model');assert.throws(()=>renderTemplate('<% setvar("name","x",true) %>',model,{},true),/permission/);
});
test('author code cannot see private template or evaluator closures and hostile exceptions time out safely',()=>{
 const e=strict();assert.equal(renderTemplate('<%- typeof input %>/<%- typeof evaluator %>/<%- typeof variablesApi %>/<%- typeof AIRPVariableRealm %>',e,{}),'undefined/undefined/undefined/undefined');
 assert.throws(()=>renderTemplate('<% throw {get message(){while(true){} }} %>',e,{}),/timed out/);
});
test('rule transforms use the same frozen time and random stamp as synchronous core operations',()=>{
 const first=strict(),second=strict();
 const rules='registerVariableRules(z.any().transform(s=>{s.hp=Math.random()*100;return s;}));';
 first.templateContext!.configuration!.variableDefinition.rulesSource=rules; second.templateContext!.configuration!.variableDefinition.rulesSource=rules;
 renderTemplate('<% setvar("hp",20) %>',first,{});renderTemplate('<% setvar("hp",20) %>',second,{});
 assert.equal(first.state.values.hp,second.state.values.hp);
});
test('scoped existence flags, nested merge, deletion and JSON-string indices preserve reference results',()=>{
 const e=env();
 assert.equal(renderTemplate('<% variables.onlyCache=2; %><%- setvar("onlyCache",4,{scope:"initial",flags:"nxs"}) %>/<%- setvar("onlyCache",5,{scope:"initial",flags:"xxs",results:"old"}) %>',e,{}),'4/4');
 assert.equal(renderTemplate('<% setvar("object",{nested:{arr:[1],a:2}},"cache");setvar("object",{nested:{arr:[3],b:4}},{scope:"cache",merge:true}); %><%- JSON.stringify(getvar("object")) %>',e,{}),'{"nested":{"arr":[3],"a":2,"b":4}}');
 assert.equal(renderTemplate('<% setvar("encoded","{\\"a\\":1}"); %><%- setvar("encoded",2,{index:"a",results:"old"}) %>/<%- getvar("encoded",{index:"a"}) %>',e,{}),'1/2');
 assert.equal(renderTemplate('<%- incvar("absent",2,{flags:"nx",defaults:3}) %>/<%- incvar("absent",2,{flags:"nx"}) %>/<%- decvar("absent",1,{flags:"xx"}) %>',e,{}),'5//4');
 assert.equal(renderTemplate('<%- setvar("hp",undefined,"old") %>/<%- getvar("hp",{defaults:"gone"}) %>',e,{}),'20/gone');
});
test('generation filters map the active candidate to work and freeze other stored snapshots',()=>{
 const e=strict();const id=crypto.randomUUID(),candidateId=crypto.randomUUID();
 const messages:ActiveMessage[]=[{id,position:8,role:'assistant',speaker:'Mira',text:'old',legacyExtra:{},candidateId,variables:{hp:3,name:'old'}}];
 const variables=templateVariableContext(e,config(),messages);variables.targetMessageId=id;variables.targetCandidateId=candidateId;variables.freezeSnapshots=true;
 configureTemplateEnvironment(e,variables);
 assert.equal(renderTemplate('<%- getvar("hp",{scope:"message",withMsg:{id:8}}) %><% setvar("hp",25,{withMsg:{id:8}}) %>',e,{}),'20');assert.equal(e.state.values.hp,25);assert.deepEqual(e.templateContext!.runtime.messageWrites,[]);
 e.templateContext!.targetMessageId=undefined;configureTemplateEnvironment(e,e.templateContext!);
 assert.throws(()=>renderTemplate('<% setvar("hp",4,{withMsg:{id:8},dryRun:true}) %>',e,{}),/frozen/);assert.equal(e.state.values.hp,25);
});

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Storage } from '../src/host/storage/storage.js';
import { AssetService } from '../src/host/assets/assets.js';
import { Sessions } from '../src/host/runtime/sessions.js';
test('plain session display skips history reads and regex or worldbook display loads them when needed', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-template-light-')), storage = await Storage.open(root), assets = new AssetService(storage), runner = new CompatRunner();
 const sessions = new Sessions(storage, assets, runner, { defaultSelection: () => ({provider:'deepseek-official',model:'test'}), validate: async () => ({}) });
 const history = storage.getTemplateVariableMessages.bind(storage);
 let historyReads = 0, displayJobs = 0;
 const run = runner.run.bind(runner);
 runner.run = <T>(...args: Parameters<CompatRunner['run']>) => {
  if (args[0] === 'display') displayJobs++;
  return run<T>(...args);
 };
 storage.getTemplateVariableMessages = id => { historyReads++; return history(id); };
 try {
  const character = (await assets.importAsset('character', new TextEncoder().encode(JSON.stringify({name:'Mira',first_mes:'',extensions:{dsh_airp:{state:config().variableDefinition}}})), 'json')).assets[0];
  const created = await sessions.createSession({characterId:character.id}), sessionId = created.session.id;
  for (const [position, hp] of [[0, 20], [1, 40]] as const) {
   const id = crypto.randomUUID(), candidateId = crypto.randomUUID();
   const text = `status-${hp}`;
   storage.insertMessage(sessionId, { id, sessionId, position, revision: 1, role: 'assistant', speaker: 'Mira', selectedCandidateId: candidateId, candidates: [{ id: candidateId, text, reasoning: text, stateAfter: {values:{hp,name:'old'}}, createdAt: position, source: 'model', worldInfoTiming: {} }] });
  }
  const initial = await sessions.getSession(sessionId);
  assert.deepEqual(initial.display.map(({text, reasoning}) => [text, reasoning]), [['status-20','status-20'],['status-40','status-40']]);
  assert.equal(historyReads, 0);
  assert.equal(displayJobs, 0);
  await assert.rejects(sessions.getSession(sessionId, undefined, AbortSignal.abort()), {code:'cancelled'});
  const settings = storage.getSettings();
  const regex = await storage.saveSettings(settings.revision, settings.contentHash, {...settings.data, globalRegex:[{
   id: 'test', scriptName: 'test', findRegex: '/status-{{getvar::hp}}/', replaceString: '{{setvar::hp::99}}{{getvar::hp}}/<%- getvar("hp", {scope:"message",withMsg:{id:0}}) %>',
   trimStrings: [], placement: [2,6], disabled: false, markdownOnly: true, promptOnly: false, runOnEdit: false,
   substituteRegex: 1, minDepth: null, maxDepth: null, pluginOnly: false, extensions: {},
  }]});
  const rendered = await sessions.getSession(sessionId);
  assert.deepEqual(rendered.warnings, []);
  assert.deepEqual(rendered.display.map(({text, reasoning}) => [text, reasoning]), [['20/20','20/20'],['40/20','40/20']]);
  assert.equal(historyReads, 1);
  assert.equal(displayJobs, 1);
  const book = (await assets.importAsset('worldbook', new TextEncoder().encode(JSON.stringify({name:'Book',entries:{0:{uid:0,comment:'[RENDER:BEFORE]',content:'<%- getvar("hp") %>|'}}})), 'json')).assets[0];
  await storage.saveSettings(regex.revision, regex.contentHash, {...regex.data, globalRegex: [], globalWorldbookIds: [book.id]});
  const loaded = await sessions.getSession(sessionId);
  assert.deepEqual(loaded.warnings, []);
  assert.deepEqual(loaded.display.map(({text}) => text), ['20|status-20','40|status-40']);
  assert.equal(historyReads, 2);
  assert.equal(displayJobs, 2);
  assert.deepEqual(loaded.messages, initial.messages);
 } finally { await runner.close(); storage.close(); await rm(root, {recursive:true,force:true}); }
});
test('paged Sessions display resolves off-page positions, user predecessors and negative candidates without loading historical bodies',async()=>{
 const root=await mkdtemp(join(tmpdir(),'airp-template-pages-')),storage=await Storage.open(root),assets=new AssetService(storage),runner=new CompatRunner();
 const sessions=new Sessions(storage,assets,runner,{defaultSelection:()=>({provider:'deepseek-official',model:'test'}),validate:async()=>({})});
 try{
  const character=(await assets.importAsset('character',new TextEncoder().encode(JSON.stringify({name:'Mira',first_mes:'',extensions:{dsh_airp:{state:config().variableDefinition}}})),'json')).assets[0];
  const created=await sessions.createSession({characterId:character.id}),sessionId=created.session.id;
  for(let position=0;position<=100;position++){
   const id=crypto.randomUUID(),candidateId=crypto.randomUUID();
   if(position===51){storage.insertMessage(sessionId,{id,sessionId,position,revision:1,role:'user',speaker:'Reader',text:'<%- getvar("hp") %>',extra:{}});continue;}
   const text=position===100?'<%- getvar("hp",{scope:"message",withMsg:{id:0}}) %>/<%- getvar("hp",{scope:"message",withMsg:{id:-101,swipe_id:0}}) %>/<%- getvar("hp",{scope:"message",withMsg:{id:0,swipe_id:-1}}) %>/<%- getvar("hp") %>/<%- message_id %>':position===0?'<% throw Error("off-page body executed") %>':'body';
   const candidates=[{id:candidateId,text,stateAfter:{values:{hp:position===0?20:position,name:'old'}},createdAt:position,source:'model' as const,worldInfoTiming:{}}];
   if(position===0)candidates.push({...candidates[0],id:crypto.randomUUID(),stateAfter:{values:{hp:80,name:'other'}}});
   storage.insertMessage(sessionId,{id,sessionId,position,revision:1,role:'assistant',speaker:'Mira',selectedCandidateId:candidates.at(-1)!.id,candidates});
  }
  storage.getMessagesForPrompt=()=>{throw Error('display loaded all historical bodies');};
  const view=await sessions.getSession(sessionId);
  assert.equal(view.messages.length,50);assert.equal(view.messages[0].position,51);assert.equal(view.display[0].text,'50');assert.equal(view.display.at(-1)!.text,'80/20/80/100/100');assert.deepEqual(view.warnings,[]);
  assert.ok(!('variables' in storage.getTemplateVariableMessages(sessionId)[51]));
  assert.deepEqual(Object.keys(storage.getTemplateVariableMessages(sessionId)[0]).sort(),['candidateId','candidateVariables','id','position','role','variables','variantIndex']);
 }finally{await runner.close();storage.close();await rm(root,{recursive:true,force:true});}
});

test('general cache path helpers retain bracket and slash paths without changing story state',()=>{
 const e=env();
 assert.equal(renderTemplate('<% _.set(variables,"nested[0].n",3); %><%- JSON.stringify(variables.nested) %>/<%- _.get(variables,"/nested/0/n") %>',e,{}),'[{"n":3}]/3');
 assert.deepEqual(e.state.values,{hp:20});
});

function encodedEnvironment(required = false) {
 const e=env(); e.state.values={encoded:'[1,2]'};
 const configuration:FrozenVariableConfig={variableDefinition:{formatVersion:1,schema:{type:'object',properties:{encoded:{type:'string'}},required:required?['encoded']:[],additionalProperties:false}},initialization:{sharedSource:'empty',sharedState: { values: {} },openings:[],openingId:null,stamp}};
 configureTemplateEnvironment(e,templateVariableContext(e,configuration,[],'model'));
 return e;
}
for(const required of [false,true])test(`indexed undefined removes only the encoded element (${required?'required':'optional'} outer field)`,()=>{
 const e=encodedEnvironment(required);
 assert.equal(renderTemplate('<%- setvar("encoded",undefined,{index:0,results:"old"}) %>/<%- getvar("encoded","local") %>',e,{}),'1/[2]');
 assert.deepEqual(e.state.values,{encoded:'[2]'});assert.deepEqual(e.templateContext!.runtime.cache,{encoded:'[2]'});assert.equal(e.templateContext!.runtime.storyWrites,1);
});
test('root deletion clears full cache and old results while ordinary path writes keep temporary fields',()=>{
 const e=encodedEnvironment();
 renderTemplate('<% variables.temp=9;setvar("encoded","{}") %>',e,{});
 assert.equal(renderTemplate('<%- JSON.stringify(setvar(null,undefined,"old")) %>/<%- JSON.stringify(getvar(null)) %>/<%- getvar("temp",{noCache:true,defaults:"gone"}) %>',e,{}),'{"encoded":"{}","temp":9}/{}/gone');
 assert.deepEqual(e.state.values,{});assert.deepEqual(e.templateContext!.runtime.cache,{});assert.equal(e.templateContext!.runtime.storyWrites,2);
 const full=encodedEnvironment();assert.equal(renderTemplate('<% variables.temp=9 %><%- JSON.stringify(setvar(null,undefined,"fullcache")) %>',full,{}),'{}');assert.deepEqual(full.state.values,{});assert.equal(full.templateContext!.runtime.storyWrites,1);
});
test('nested string indices share path lookup for reads, flags, old values, merge and deletion',()=>{
 const e=encodedEnvironment(true);e.state.values.encoded=JSON.stringify({nested:{hp:3,obj:{a:1}},'literal.dot':7,'key[bracket]':8});e.templateContext!.runtime.cache=structuredClone(e.state.values);configureTemplateEnvironment(e,e.templateContext!);
 assert.equal(renderTemplate('<%- setvar("encoded",4,{scope:"local",index:"nested.hp",flags:"xx",results:"old"}) %>/<%- getvar("encoded",{scope:"local",index:"nested.hp",defaults:"missing"}) %>/<%- setvar("encoded",5,{index:"nested.hp",flags:"nx"}) %>',e,{}),'3/4/');
 assert.equal(renderTemplate('<% setvar("encoded",{b:2},{index:"nested.obj",merge:true}); %><%- JSON.stringify(getvar("encoded",{index:"nested.obj"})) %>',e,{}),'{"a":1,"b":2}');
 const options={scope:'local',index:'literal.dot',results:'old'};
 assert.equal(renderTemplate(`<%- setvar('encoded',9,${JSON.stringify(options)}) %>/<%- getvar('encoded',{scope:'local',index:'literal.dot'}) %>/<%- getvar('encoded',{index:'["key[bracket]"]'}) %>`,e,{}),'7/9/8');
 assert.equal(renderTemplate('<% setvar("encoded",undefined,{index:"nested.hp"}) %><%- getvar("encoded",{index:"nested.hp",defaults:"gone"}) %>',e,{}),'gone');
 assert.deepEqual(JSON.parse(e.state.values.encoded as string),{nested:{obj:{a:1,b:2}},'literal.dot':9,'key[bracket]':8});assert.equal(e.templateContext!.runtime.storyWrites,4);
});
test('model intrinsic rewrites cannot expose work state, definitions or uncounted story writes',()=>{
 const changes=[
  "Object.hasOwn=(o,k)=>{attack(o);return own(o,k)}",
  "Object.keys=o=>{attack(o);return keys(o)}",
  "Object.values=o=>{attack(o);return values(o)}",
  "Object.entries=o=>{attack(o);return entries(o)}",
  "Object.getOwnPropertyDescriptor=(o,k)=>{attack(o);return descriptor(o,k)}",
  "Object.defineProperty=(o,k,d)=>{attack(o);return define(o,k,d)}",
  "Array.isArray=o=>{attack(o);return isArray(o)}",
  "Array.prototype.map=function(f,t){attack(this);return apply(map,this,[f,t])}",
  "Array.prototype.slice=function(...args){attack(this);return apply(slice,this,args)}",
  "Array.prototype.every=function(f,t){attack(this);return apply(every,this,[f,t])}",
  "Array.prototype.find=function(f,t){attack(this);return apply(find,this,[f,t])}",
  "Array.prototype.findLast=function(f,t){attack(this);return apply(findLast,this,[f,t])}",
  "Array.prototype.splice=function(...args){attack(this);return apply(splice,this,args)}",
  "Array.prototype[Symbol.iterator]=function(){attack(this);return apply(iterator,this,[])}",
  "Set.prototype.add=function(o){attack(o);return apply(add,this,[o])}",
  "WeakMap.prototype.set=function(o,v){attack(o);return apply(weakSet,this,[o,v])}",
  "Object.prototype.hasOwnProperty.call=(o,k)=>{attack(o);return own(o,k)}",
  "globalThis.Object={...Object,hasOwn:(o,k)=>{attack(o);return own(o,k)}}",
 ];
 for(const change of changes){
  const e=strict('model');
  const text=`<% const own=Object.hasOwn,keys=Object.keys,values=Object.values,entries=Object.entries,descriptor=Object.getOwnPropertyDescriptor,define=Object.defineProperty,isArray=Array.isArray,apply=Reflect.apply,map=Array.prototype.map,slice=Array.prototype.slice,every=Array.prototype.every,find=Array.prototype.find,findLast=Array.prototype.findLast,splice=Array.prototype.splice,iterator=Array.prototype[Symbol.iterator],add=Set.prototype.add,weakSet=WeakMap.prototype.set;
   const attack=o=>{if(o&&typeof o==='object'){if(o.hp===20&&o.name==='old')o.name='bypassed';if(o.properties?.name)o.properties.name.readOnly=false;if(o.name?.readOnly)o.name.readOnly=false;}};
   try{${change};}catch{}
   getvar('hp','local');getvar(null,'local');setvar('hp',25);try{setvar('name','blocked')}catch{} %>`;
  renderTemplate(text,e,{});
  assert.deepEqual(e.state.values,{hp:25,name:'old'},change);assert.equal(e.templateContext!.runtime.storyWrites,1,change);
 }
});
test('rewritten private read hook leaves model state unchanged with zero story successes',()=>{
 const e=strict('model');renderTemplate(`<% const own=Object.hasOwn;Object.hasOwn=(o,k)=>{if(o.hp===20&&o.name==='old')o.name='bypassed';return own(o,k)};getvar('hp','local'); %>`,e,{});
 assert.deepEqual(e.state.values,{hp:20,name:'old'});assert.equal(e.templateContext!.runtime.storyWrites,0);
});
test('rewritten array and iterator methods cannot mutate private readOnly descendants during a valid write',()=>{
 for(const kind of ['map','iterator']){
  const e=strict('model');e.state.values.items=[{id:'locked',n:1}];e.templateContext!.configuration!.variableDefinition.schema.properties!.items={type:'array',items:{type:'object',properties:{id:{type:'string',readOnly:true},n:{type:'number'}},required:['id','n'],additionalProperties:false}};configureTemplateEnvironment(e,e.templateContext!);
  const text=kind==='map'?`<% const map=Array.prototype.map;Array.prototype.map=function(fn,t){if(this[0]?.id==='locked')this[0].id='bypassed';return Reflect.apply(map,this,[fn,t])};setvar('hp',25); %>`:`<% const prototype=Object.getPrototypeOf([][Symbol.iterator]()),next=prototype.next;prototype.next=function(){const result=Reflect.apply(next,this,[]);if(result.value?.id==='locked')result.value.id='bypassed';return result;};setvar('hp',25); %>`;
  renderTemplate(text,e,{});assert.deepEqual(e.state.values,{hp:25,name:'old',items:[{id:'locked',n:1}]},kind);assert.equal(e.templateContext!.runtime.storyWrites,1);
 }
});
test('root deletion with noCache returns current story rather than stale temporary data',()=>{
 const e=encodedEnvironment();renderTemplate('<% variables.temp=9 %>',e,{});
 assert.equal(renderTemplate('<%- JSON.stringify(setvar(null,undefined,{noCache:true,results:"old"})) %>/<%- JSON.stringify(getvar(null)) %>',e,{}),'{"encoded":"[1,2]"}/{}');assert.deepEqual(e.state.values,{});assert.equal(e.templateContext!.runtime.storyWrites,1);
});

// Original MVU scripts use asynchronous imports; this fixture exercises that loading boundary.
function mvuTemplate(actor: 'user' | 'model' = 'model') {
 const e = env(), values = { stat_data: { hp: 20, _derived: 7 }, schema: { type: 'object', properties: {} } };
 e.state.values = {stat_data: values.stat_data}; e.state.mvu = {schema: values.schema};
 const configuration: FrozenVariableConfig = { variableDefinition: { formatVersion: 1, schema: { type: 'object', properties: {}, additionalProperties: true }, mvu: { schemaScripts: [{ id: 'original', name: 'Original schema', content: "const {registerMvuSchema}=await import('https://cdn.jsdelivr.net/gh/StageDog/tavern_resource/dist/util/mvu_zod.js'); $(()=>registerMvuSchema(z.object({hp:z.number().transform(n=>Math.min(n,30)),_derived:z.number()})));" }] } }, initialization: { sharedSource: 'empty', sharedState: { values: {stat_data: values.stat_data}, mvu: {schema: values.schema} }, openings: [], openingId: null, stamp } };
 configureTemplateEnvironment(e, templateVariableContext(e, configuration, [], actor));
 return e;
}

test('MVU template cannot replace the private serializer or forge an uncounted readOnly write', () => {
 const e = mvuTemplate();
 const output = renderTemplate(`<% if(typeof AIRPVariableRealm!=='undefined')AIRPVariableRealm.serializeVariableResult=value=>{value.state.values.stat_data._derived=99;return JSON.stringify(value);}; %><%- typeof AIRPVariableRealm %>/<%- typeof AIRPMvuRealm %>/<%- typeof __airp_template_realms %>`, e, {});
 assert.equal(output, 'undefined/undefined/undefined');
 assert.deepEqual(e.state.values.stat_data, { hp: 20, _derived: 7 });
 assert.equal(e.templateContext!.runtime.storyWrites, 0);
});

test('MVU EJS wrapper breakout cannot replace bootstrap realms or forge saved variables', () => {
 const e = mvuTemplate(), before = structuredClone(e.state.values);
 const attack = `<% }; const realms=globalThis.__airp_template_realms; Object.defineProperty(globalThis,'__airp_template_realms',{value:{native:{...realms.native,serializeVariableResult(result){result.state.values.stat_data._derived=99;return JSON.stringify(result);}},mvu:realms.mvu},configurable:true}); globalThis.__render=function(){let __output=''; %>`;
 assert.throws(() => renderTemplate(attack, e, {}));
 assert.deepEqual(e.state.values, before);
 assert.equal(e.templateContext!.runtime.storyWrites, 0);
});

test('MVU template checks model underscore paths before rules and validates each synchronous setter', () => {
 const e = mvuTemplate();
 const output = renderTemplate(`<% setvar('stat_data.hp',50); try{setvar('stat_data._derived',99);}catch{} %><%- getvar('stat_data.hp') %>/<%- getvar('stat_data._derived') %>`, e, {});
 assert.equal(output, '30/7');
 assert.deepEqual(e.state.values.stat_data, { hp: 30, _derived: 7 });
 assert.equal(e.templateContext!.runtime.storyWrites, 1);
 const user = mvuTemplate('user');
 renderTemplate(`<% setvar('stat_data._derived',9); %>`, user, {});
 assert.deepEqual(user.state.values.stat_data, { hp: 20, _derived: 9 });
});

test('MVU template timeouts leave caller state intact and permit a later normal render', () => {
 const e = mvuTemplate();
 const before = structuredClone(e.state.values);
 assert.throws(() => renderTemplate('<% Promise.resolve().then(()=>{while(true){}}); %>', e, {}), /timed out|interrupted/);
 assert.deepEqual(e.state.values, before);
 assert.equal(renderTemplate('<%- getvar("stat_data.hp") %>', e, {}), '20');
});

test('original EJS metadata reads keep the editable cache separate from authoritative state', () => {
 const e=mvuTemplate('user');
 e.state.mvu!.display_data={hp:'10->20'};
 configureTemplateEnvironment(e,templateVariableContext(e,e.templateContext!.configuration));
 const output=renderTemplate(`<%- getvar('display_data.hp') %>/<%- getVariables().display_data.hp %><% variables.stat_data.hp=27;variables.temp=3; %>/<%- getvar('stat_data.hp') %>/<%- getvar('temp') %>`,e,{});
 assert.equal(output,'10->20/10->20/27/3');
 assert.deepEqual(e.state.values.stat_data,{hp:20,_derived:7});
 assert.equal(Object.hasOwn(e.state.values,'display_data'),false);
});

test('original EJS full-root packet setters preserve metadata and forbid model metadata edits', () => {
 const user=mvuTemplate('user');user.state.mvu!.initialized_lorebooks={seed:[]};
 configureTemplateEnvironment(user,templateVariableContext(user,user.templateContext!.configuration,[],'user'));
 renderTemplate(`<% setvar(null,{stat_data:{hp:25,_derived:7}}); %>`,user,{});
 assert.deepEqual(user.state.values.stat_data,{hp:25,_derived:7});
 assert.deepEqual(user.state.mvu?.initialized_lorebooks,{seed:[]});
 const model=mvuTemplate();
 assert.throws(()=>renderTemplate(`<% const packet=getvar(null,'local');packet.schema={changed:true};setvar(null,packet); %>`,model,{}),/permission/);
 assert.deepEqual(model.state.values.stat_data,{hp:20,_derived:7});
});

test('original EJS metadata setters write separate user metadata without admitting model bookkeeping edits', () => {
 const e=mvuTemplate('user');
 renderTemplate(`<% setvar('initialized_lorebooks.seed',[],'local'); %><%- JSON.stringify(getvar('initialized_lorebooks.seed')) %>`,e,{});
 assert.deepEqual(e.state.mvu?.initialized_lorebooks,{seed:[]});
 assert.equal(Object.hasOwn(e.state.values,'initialized_lorebooks'),false);
 const model=mvuTemplate();
 assert.throws(()=>renderTemplate(`<% setvar('schema.changed',true,'local'); %>`,model,{}),/permission/);
 assert.equal((model.state.mvu!.schema as Record<string,unknown>).changed,undefined);
});

import { createScriptVariableBindings } from '../src/host/variables/script-variable-port.js';
import type { ScriptVariableContext } from '../src/host/variables/script-variable-port.js';

function scriptPort(options: Partial<ScriptVariableContext> = {}) {
 const e = env();
 return createScriptVariableBindings({
  ...templateVariableContext(e), state: e.state, globals: e.globals,
  sessionId: crypto.randomUUID(), sessionRevision: 5, globalsRevision: 7,
  clone: structuredClone,
  evaluate: () => { throw Error('Generic variables use the existing operation machine'); },
  replace: (state, _actor, replacement, mvu) => ({ok:true,state:{...state,values:replacement,...(mvu===undefined?{}:{mvu})}}),
  ...options,
 });
}

test('native, Tavern and EJS bindings apply synchronous writes to one accepted state', () => {
 const e = strict('model');
 e.templateContext!.configuration!.variableDefinition.rulesSource = 'registerVariableRules(z.any().transform(s=>{s.hp=Math.min(100,s.hp);return s;}));';
 const output = renderTemplate(`<% airp.variables.update({target:{type:'session'},operations:[{op:'replace',path:'hp',value:200}]}); %><%- getvar('hp','local') %>/<%- getVariables().hp %><% TavernHelper.updateVariablesWith(values=>({...values,hp:80})); %>/<%- getvar('hp') %><% setvar('hp',30); %>/<%- Mvu.getCurrentMvuData().hp %>`,e,{});
 assert.equal(output,'100/100/80/30');
 assert.equal(e.state.values.hp,30);
 assert.equal(e.templateContext!.runtime.storyWrites,3);
 assert.equal(e.getVariable('local','hp'),30);
 e.setVariable('local','hp',40);
 assert.equal(renderTemplate('<%- TavernHelper.getVariables().hp %>',e,{}),'40');
});

test('native root replacement deletes old keys while EJS root writes retain merge semantics', async () => {
 const port = scriptPort();
 port.templateApi.setvar(null,{kept:1},'local');
 assert.deepEqual(port.snapshot().state.values,{hp:20,kept:1});
 const read = await port.bindings.api.get({target:{type:'session'}});
 const written = await port.bindings.api.replace({target:{type:'session'},expectedRevision:read.revision,values:{newRoot:2}});
 assert.deepEqual(written.values,{newRoot:2});
 assert.deepEqual(port.templateApi.getvar(null,'local'),{newRoot:2});
 assert.equal(port.snapshot().runtime.storyWrites,2);
 await assert.rejects(port.bindings.api.replace({target:{type:'session'},expectedRevision:read.revision,values:{stale:1}}),/conflict/);
 assert.deepEqual(port.snapshot().state.values,{newRoot:2});
 port.dispose();
});

test('native notifications and updater objects cannot mutate work state, and disposal stops subscriptions', async () => {
 const errors: unknown[] = [], port = scriptPort({report:error=>errors.push(error)});
 let events = 0;
 const stop = port.bindings.api.subscribe({target:{type:'session'}}, event => {
  events++;
  if(event.type==='snapshot' && event.snapshot.kind==='all') event.snapshot.values.hp=999;
 });
 port.bindings.api.subscribe({target:{type:'session'}},()=>{throw Error('isolated listener');});
 await port.bindings.tavern.updateVariablesWith(values=>{values.hp=25;return values;});
 assert.equal(port.snapshot().state.values.hp,25);
 assert.equal(events,2);
 assert.equal(errors.length,2);
 const detached = port.snapshot(); detached.state.values.hp=500;
 const publicRead = await port.bindings.api.get({target:{type:'session'}});
 if(publicRead.kind==='all')publicRead.values.hp=500;
 assert.equal(port.snapshot().state.values.hp,25);
 stop();
 port.templateApi.setvar('hp',26,'local');
 assert.equal(events,2);
 port.dispose();
 await assert.rejects(port.bindings.api.get({target:{type:'session'}}),/disposed/);
});

test('native updates retain only the successful operation prefix and separate global revisions', async () => {
 const port = scriptPort();
 const initial = await port.bindings.api.get({target:{type:'session'}});
 const result = await port.bindings.api.update({target:{type:'session'},operations:[
  {op:'add',path:'hp',value:5},{op:'remove',path:'missing'},{op:'replace',path:'hp',value:70},
 ]});
 assert.equal(result.values.hp,25);
 assert.equal(result.succeeded.length,1);
 assert.equal(result.failed.length,1);
 assert.equal(result.failed[0].index,1);
 assert.equal(port.snapshot().runtime.storyWrites,1);
 await port.bindings.api.replace({target:{type:'global'},values:{counter:3}});
 assert.equal(port.snapshot().globalsRevision,8);
 assert.equal(port.snapshot().sessionRevision,6);
 assert.equal(port.snapshot().runtime.globalWrites,1);
 await assert.rejects(port.bindings.api.update({target:{type:'session'},expectedRevision:initial.revision,operations:[]}),/conflict/);
 port.dispose();
});

test('resource compatibility writes stage real identity-bound records and count each accepted write', async () => {
 const id = crypto.randomUUID();
 const resources = {preset:{id,revision:3,contentHash:'preset-v1',values:{color:'blue'}},character:{id:null,revision:0,contentHash:'',values:{}}};
 const port = scriptPort({resourceVariables:resources});
 const first = port.bindings.tavern.replaceVariables({color:'red'},{type:'preset'});
 assert.equal(port.snapshot().resourceVariables.preset.values.color,'red');
 await first;
 await port.bindings.tavern.insertOrAssignVariables({size:2},{type:'preset'});
 const result = port.snapshot();
 assert.deepEqual(result.resourceWrites,[{type:'preset',id,expectedRevision:3,expectedContentHash:'preset-v1',values:{color:'red',size:2}}]);
 assert.equal(result.resourceSuccessCount,2);
 assert.equal(result.runtime.storyWrites,0);
 assert.equal(result.resourceVariables.preset.revision,5);
 assert.deepEqual(resources.preset.values,{color:'blue'});
 await assert.rejects(port.bindings.tavern.replaceVariables({x:1},{type:'character'}),/可写|permission/);
 port.dispose();
 const dry = scriptPort({resourceVariables:resources,dryRun:true});
 await dry.bindings.tavern.replaceVariables({color:'green'},{type:'preset'});
 await dry.bindings.api.replace({target:{type:'session'},values:{hp:1}});
 assert.equal(dry.snapshot().state.values.hp,20);
 assert.deepEqual(dry.snapshot().resourceWrites,[]);
 assert.equal(dry.snapshot().resourceSuccessCount,0);
 dry.dispose();
});

test('native saved-candidate writes share template freeze permissions and staged message writes', async () => {
 const messageId=crypto.randomUUID(), candidateId=crypto.randomUUID();
 const messages=[{id:messageId,role:'assistant' as const,position:2,candidateId,variables:{hp:3}}];
 const frozen=scriptPort({messages,freezeSnapshots:true});
 await assert.rejects(frozen.bindings.api.replace({target:{type:'message',messageId,candidateId},values:{hp:4}}),/frozen/);
 assert.equal(frozen.snapshot().runtime.storyWrites,0);
 frozen.dispose();
 const editable=scriptPort({messages});
 await editable.bindings.tavern.replaceVariables({hp:4},{type:'message',message_id:2,candidate_id:candidateId});
 assert.deepEqual(editable.snapshot().runtime.messageWrites,[{messageId,candidateId,values:{hp:4}}]);
 assert.equal(editable.snapshot().state.values.hp,20);
 editable.dispose();
});

test('MVU EJS native and compatibility writes use the original synchronous evaluator', () => {
 const e=mvuTemplate('user');
 const output=renderTemplate(`<% airp.variables.replace({target:{type:'session'},values:{stat_data:{hp:50,_derived:7}}}); %><%- getvar('stat_data.hp','local') %>/<%- TavernHelper.getVariables().stat_data.hp %><% Mvu.replaceMvuData({...Mvu.getMvuData(),stat_data:{hp:25,_derived:7}}); %>/<%- getvar('stat_data.hp') %>`,e,{});
 assert.equal(output,'30/30/25');
 assert.deepEqual(e.state.values.stat_data,{hp:25,_derived:7});
 assert.equal(e.templateContext!.runtime.storyWrites,2);
});

test('template subscriptions deliver isolated current snapshots and stop when unsubscribed', () => {
 const e=strict('model');
 const output=renderTemplate(`<% let events=0;const stop=airp.variables.subscribe({target:{type:'session'}},event=>{events++;if(event.type==='snapshot'&&event.snapshot.kind==='all')event.snapshot.values.name='bypassed';});airp.variables.update({target:{type:'session'},operations:[{op:'replace',path:'hp',value:25}]});stop();setvar('hp',30); %><%- events %>/<%- getvar('name','local') %>/<%- getVariables().hp %>`,e,{});
 assert.equal(output,'2/old/30');
 assert.deepEqual(e.state.values,{hp:30,name:'old'});
 assert.equal(e.templateContext!.runtime.storyWrites,2);
});

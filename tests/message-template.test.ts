import { buildSync } from 'esbuild';
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, asset, stamp, tokenizer } from './helpers/spreset-fixture.js';
import { compilePrompt, processMessage, renderMessages } from '../src/compat/luker/compiler.js';
import { createEvaluationEnv } from '../src/compat/luker/macros.js';
import { renderTemplate } from '../src/host/runtime/template-runtime.js';
import { prepareTemplateCompile, processTemplateMessage, renderTemplateDisplay, requiresDisplayProcessing } from '../src/host/runtime/template-pipeline.js';
import type { CompileInput, MessageInput, DisplayInput } from '../src/shared/core/compat.js';
import type { JsonObject, ResourceSnapshot, RegexRule } from '../src/shared/core/model.js';
(globalThis as any).__AIRP_VARIABLE_REALM__ = buildSync({ entryPoints: ['src/host/variables/realm-entry.ts'], bundle: true, write: false, format: 'iife', globalName: 'AIRPVariableRealm', platform: 'browser', target: 'es2024' }).outputFiles[0].text;
before(tokenizer);
const resources = (input: CompileInput): ResourceSnapshot => ({ character: input.character, persona: input.persona, preset: input.preset, worldbooks: input.worldbooks, settings: input.settings });
async function compile(input: CompileInput) {
  const prepared = prepareTemplateCompile(input, stamp);
  const result = await compilePrompt(prepared.input, createEvaluationEnv(stamp, prepared.input.state, prepared.input.globals), prepared.renderTemplate);
  result.warnings.push(...prepared.warnings);
  return result;
}
async function accept(input: MessageInput) {
  return processTemplateMessage(input, stamp, (prepared, env) => processMessage(prepared, env));
}
async function display(input: DisplayInput) {
  return renderTemplateDisplay(input, stamp, await renderMessages(input, createEvaluationEnv(stamp, input.state, input.globals)));
}
function prompts(input: CompileInput, values: JsonObject[], order = values.map(item => ({ identifier: item.identifier, enabled: true }))) {
  input.preset.data.prompts = values;
  input.preset.data.prompt_order = [{ character_id: 100001, order }];
}
function book(input: CompileInput, entries: JsonObject) {
  const result = asset('worldbook', { entries });
  input.worldbooks.push(result); input.settings.data.globalWorldbookIds.push(result.id);
  return result;
}

test('host display selection preserves reasoning-only EJS and legacy regex source diagnostics', async () => {
  const value = fixture();
  const input = { messages: value.messages, resources: resources(value), metadata: value.metadata, state: value.state,
    globals: value.globals, view: value.view };
  assert.equal(requiresDisplayProcessing(input), false);
  value.messages[0].legacyExtra.reasoning = '<%= 1 + 2 %>';
  assert.equal(requiresDisplayProcessing(input), true);
  assert.equal((await display(input))[0].reasoning, '3');
  value.messages[0].legacyExtra.reasoning = 'raw';
  delete value.preset.data.extensions;
  value.preset.data.prompts = [{ identifier: 'SPresetSettings', content: '{invalid' }];
  assert.equal(requiresDisplayProcessing(input), true);
  const [result] = await display(input);
  assert.equal(result.reasoning, 'raw');
  assert.match(result.warnings?.join(' ') ?? '', /SPresetSettings/);
});

test('EJS evaluates scriptlets, escaped and raw output, and whitespace slurping in a JSON realm', () => {
  const input = fixture(); const env = createEvaluationEnv(stamp, input.state, {});
  const text = renderTemplate("<% const xs=[1,2]; setvar('team.score', xs.reduce((a,b)=>a+b)); %><%= '<b>' %>|<%- '<b>'+getvar('team.score')+'</b>' %>  <%_ if(true) { %>ok<% } %>", env, {});
  assert.equal(text, '&lt;b&gt;|<b>3</b>ok');
  assert.deepEqual(env.state.values, { team: { score: 3 } });
  renderTemplate("<% setvar('counter.value', 4, {scope:'global'}); %>", env, {});
  assert.deepEqual(env.globals, { counter: { value: 4 } });
  assert.throws(() => renderTemplate('<%- getvar(null).constructor.constructor("return process")().version %>', env, {}), /process|constructor|Code generation/);
  assert.throws(() => renderTemplate('<% while(true) {} %>', env, {}), /timed out/);
  assert.deepEqual(input.state.values, {});
});

test('InitVar documents stay out of prompts and no longer refill story state each round', async () => {
  const input = fixture();
  const initial = book(input, { a: { uid: 1, comment: '[InitVar]Status', content: '{"crew":{"energy":7}}', constant: true, position: 0 } });
  prompts(input, [{ identifier: 'worldInfoBefore', marker: true }, { identifier: 'rule', role: 'system', content: '<%- getvar("stat_data.crew.energy") %> {{char}}' }, { identifier: 'chatHistory', marker: true }]);
  const original = structuredClone(input);
  const result = await compile(input);
  assert.equal(result.chatml[0].content, ' Mira');
  assert.equal(result.nextState.values.stat_data, undefined);
  assert.ok(!result.chatml.some(item => item.content.includes('"crew"')));
  assert.deepEqual(input, original);
  assert.equal((initial.data.entries as JsonObject).a !== undefined, true);
});

test('selected prompts and activated worldbook entries alone commit EJS effects before macros', async () => {
  const input = fixture();
  book(input, {
    active: { uid: 1, constant: true, position: 0, content: '<% setvar("active", 5) %>{{getvar::active}} lore' },
    disabled: { uid: 2, constant: true, disable: true, position: 0, content: '<% setvar("disabledBook", 1) %>hidden' },
    missed: { uid: 3, key: ['absent keyword'], position: 0, content: '<% setvar("missedBook", 1) %>hidden' },
  });
  prompts(input, [
    { identifier: 'worldInfoBefore', marker: true },
    { identifier: 'rule', role: 'system', content: '<% setvar("seen", getvar("active")) %><%- getvar("seen") %> {{char}}' },
    { identifier: 'disabled', role: 'system', content: '<% setvar("disabledPrompt", 1) %>hidden' },
    { identifier: 'unselected', role: 'system', content: '<% setvar("unselectedPrompt", 1) %>hidden' },
    { identifier: 'chatHistory', marker: true },
  ], [{ identifier: 'worldInfoBefore', enabled: true }, { identifier: 'rule', enabled: true }, { identifier: 'disabled', enabled: false }, { identifier: 'chatHistory', enabled: true }]);
  input.messages[0].text = '<% setvar("historyReplay", 1) %>raw accepted';
  const result = await compile(input);
  assert.deepEqual(result.nextState.values, { active: 5, seen: 5 });
  assert.ok(result.chatml.some(item => item.content === '5 lore'));
  assert.ok(result.chatml.some(item => item.content === '5 Mira'));
  assert.equal(result.chatml.at(-1)?.content, input.messages[0].text);
});

test('worldbook budget rejection and disabled positions never commit template effects', async () => {
  const input = fixture();
  book(input, { a: { uid: 1, constant: true, position: 0, content: '<% setvar("rejected", 1) %>' + 'word '.repeat(2000) } });
  input.settings.data.worldInfo.budgetCap = 5;
  prompts(input, [{ identifier: 'worldInfoBefore', marker: true }, { identifier: 'chatHistory', marker: true }]);
  assert.equal((await compile(input)).nextState.values.rejected, undefined);
  input.settings.data.worldInfo.budgetCap = 0;
  prompts(input, [{ identifier: 'chatHistory', marker: true }]);
  assert.equal((await compile(input)).nextState.values.rejected, undefined);
});

test('display executes EJS introduced by display regex against candidate snapshots and cannot commit writes', async () => {
  const input = fixture(); input.state.values = { count: 99 };
  input.messages[0].text = 'status'; input.messages[0].variables = { count: 2 };
  const rule: RegexRule = { id: 'status', scriptName: 'status', findRegex: '/status/g', replaceString: '<% setvar("count", getvar("count")+1) %><%- getvar("count") %>', trimStrings: [], placement: [1,2], disabled: false, markdownOnly: true, promptOnly: false, runOnEdit: false, substituteRegex: 0, minDepth: null, maxDepth: null, pluginOnly: false, extensions: {} };
  input.settings.data.globalRegex = [rule];
  const value = { messages: input.messages, state: input.state, globals: input.globals, resources: resources(input), view: input.view };
  const original = structuredClone(value);
  assert.equal((await display(value))[0].text, '2');
  assert.deepEqual(await display(value), await display(value));
  assert.deepEqual(value, original);
});

test('acceptance checkpoints EJS while deferred MVU text stays inert in accept, display and compile', async () => {
  const input = fixture(); input.state.values.stat_data={unit:{hp:10},events:[]}; book(input, { init: { uid: 1, comment: '[InitVar]', content: '{"unit":{"hp":999},"events":[]}' } });
  const raw = '<% setvar("turns", (getvar("turns")??0)+1) %>reply <UpdateVariable><JSONPatch>[{"op":"delta","path":"/unit/hp","value":-2},{"op":"add","path":"/events/-","value":"accepted"}]</JSONPatch></UpdateVariable>';
  const accepted = await accept({ text: raw, role: 'assistant', mode: 'accept', state: input.state, globals: {}, resources: resources(input), view: input.view });
  assert.equal(accepted.nextState.values.turns, 1);
  assert.deepEqual(accepted.nextState.values.stat_data, { unit: { hp: 10 }, events: [] });
  input.state = accepted.nextState; input.messages[0].text = accepted.text; input.messages[0].variables = accepted.nextState.values;
  const value = { messages: input.messages, state: input.state, globals: input.globals, resources: resources(input), view: input.view };
  await display(value); await display(value); await compile(input);
  assert.equal(input.state.values.turns, 1);
  assert.deepEqual(input.state.values.stat_data, { unit: { hp: 10 }, events: [] });
});

test('InitialVariables no longer fill existing story state and generic literal updates remain data', async () => {
  const input = fixture(); input.state.values = { profile: { name: 'existing' } };
  book(input, { init: { uid: 1, comment: '[InitialVariables]', content: '{"profile":{"name":"default","ready":true}}' }, inactive: { uid: 2, comment: '[InitialVariables]', disable: true, content: '{"disabled":true}' } });
  const result = await accept({ text: "<UpdateVariable>_.set('profile.level', 3); _.set(stat_data, 'unit.hp', 1, 4);</UpdateVariable>", role: 'assistant', mode: 'accept', state: input.state, globals: {}, resources: resources(input), view: input.view });
  assert.deepEqual(result.nextState.values.profile, { name: 'existing' });
  assert.equal(result.nextState.values.stat_data, undefined);
  assert.equal(result.nextState.values.disabled, undefined);
});

test('prompt and display template errors retain diagnostics and never return a silently blank success', async () => {
  const input = fixture(); prompts(input, [{ identifier: 'rule', role: 'system', content: '<% throw Error("bad prompt") %>' }]);
  await assert.rejects(compile(input), /bad prompt/);
  input.messages[0].text = '<% throw Error("bad display") %>';
  const result = await display({ messages: input.messages, state: input.state, globals: {}, resources: resources(input), view: input.view });
  assert.equal(result[0].text, input.messages[0].text);
  assert.match(result[0].warnings?.join(' ') ?? '', /bad display/);
});

test('deleted defaults and initial scripts never replay during prompt compilation', async () => {
  const input=fixture();input.state.values={stat_data:{unit:{hp:10}}};
  book(input,{init:{uid:1,comment:'[InitVar]',content:'<% setvar("seedRuns",1) %>{"unit":{"hp":10,"mana":5}}'}});
  const compiled=await compile(input);
  assert.equal(compiled.nextState.values.seedRuns,undefined);
  assert.deepEqual(compiled.nextState.values.stat_data,{unit:{hp:10}});
  assert.equal(compiled.nextState.worldInfoTiming.templateInitializations,undefined);
});

test('optional prompt and lazy original templates commit only when selected and retained', async () => {
  const input = fixture();
  (input.character.data.data as JsonObject).system_prompt = '{{if false}}{{original}}{{else}}chosen{{/if}}';
  prompts(input, [{ identifier: 'main', role: 'system', content: '<% setvar("originalRuns",1) %>base' }, { identifier: 'optional', role: 'system', system_prompt: false, content: '<% setvar("optionalRuns",1) %>'+'word '.repeat(100000) }, { identifier: 'chatHistory', marker: true }]);
  const result = await compile(input);
  assert.equal(result.nextState.values.originalRuns, undefined);
  assert.equal(result.nextState.values.optionalRuns, undefined);
  assert.ok(result.chatml.some(message => message.content === 'chosen'));
});

test('deferred MVU JSON patches remain inert text without parsing warnings', async () => {
  const input = fixture(); input.state.values.stat_data = { hp: 10 };
  const text = `<UpdateVariable><JSONPatch>${JSON.stringify([{op:'add',path:'/note',value:"_.set('hp',9)"},{op:'replace',path:'/hp',value:8}])}</JSONPatch></UpdateVariable>`;
  const result = await accept({ text, role: 'assistant', mode: 'accept', state: input.state, globals: {}, resources: resources(input), view: input.view });
  assert.deepEqual(result.nextState.values.stat_data, { hp: 10 });
  const failed = await accept({ text: '<UpdateVariable><JSONPatch>[{"op":"replace","path":"/hp","value":1},{"op":"test","path":"/hp","value":2}]</JSONPatch></UpdateVariable>', role: 'assistant', mode: 'accept', state: input.state, globals: {}, resources: resources(input), view: input.view });
  assert.deepEqual(failed.nextState.values.stat_data, { hp: 10 });
  assert.deepEqual(failed.warnings, []);
});

test('acceptance retries from the same checkpoint are stable and editing an accepted body does not repeat updates', async () => {
  const input = fixture(); input.state.values.stat_data = { count: 0 };
  const message: MessageInput = { text: '<% setvar("runs",(getvar("runs")??0)+1) %><UpdateVariable><JSONPatch>[{"op":"delta","path":"/count","value":1}]</JSONPatch></UpdateVariable>', role: 'assistant', mode: 'accept', state: input.state, globals: {}, resources: resources(input), view: input.view };
  const first = await accept(message), retry = await accept(message);
  assert.deepEqual(retry, first);
  const edit = await accept({ ...message, text: first.text, state: first.nextState, mode: 'edit' });
  assert.deepEqual(edit.nextState, first.nextState);
  assert.deepEqual(input.state.values, { stat_data: { count: 0 } });
});

test('EJS syntax errors preserve display source and a warning without modifying the checkpoint', async () => {
  const input = fixture(); input.messages[0].text = '<% if ( %>invalid'; input.messages[0].variables = { saved: true };
  const value: DisplayInput = { messages: input.messages, state: input.state, globals: {}, resources: resources(input), view: input.view };
  const original = structuredClone(value);
  const result = await display(value);
  assert.equal(result[0].text, input.messages[0].text);
  assert.match(result[0].warnings?.join(' ') ?? '', /模板|Unexpected/);
  assert.deepEqual(value, original);
});

test('selected enabled render loaders wrap regex-then-EJS body in ascending order without writes or prompt leakage', async () => {
  const input = fixture(); input.state.values = { count: 99 }; input.messages[0].text = 'status'; input.messages[0].variables = { count: 2 };
  book(input, {
    beforeLate: { uid: 20, order: 20, comment: '[RENDER:BEFORE]later', constant: true, position: 0, content: 'B<%- getvar("count") %>|' },
    beforeEarly: { uid: 10, order: 10, comment: '[RENDER:BEFORE]earlier', constant: true, position: 0, content: '<% setvar("count",100) %>A<%- getvar("count") %>|' },
    afterLate: { uid: 40, order: 20, comment: '[RENDER:AFTER]', constant: true, position: 0, content: '|D<%- getvar("count") %>' },
    afterEarly: { uid: 30, order: 10, content: '@@render_after\n|C<%- getvar("count") %>', constant: true, position: 0 },
    decoratedBefore: { uid: 15, order: 15, content: '@@render_before\nDECORATOR|', constant: true, position: 0 },
    disabled: { uid: 50, order: 0, comment: '[RENDER:BEFORE]', disable: true, constant: true, position: 0, content: 'DISABLED' },
    disabledAfter: { uid: 51, order: 0, comment: '[RENDER:AFTER]', enabled: false, constant: true, position: 0, content: 'DISABLED' },
    ordinary: { uid: 60, order: 0, constant: true, position: 0, content: 'ordinary lore' },
  });
  input.worldbooks.push(asset('worldbook', { entries: { hidden: { uid: 1, comment: '[RENDER:BEFORE]', content: 'UNBOUND', constant: true, position: 0 } } }));
  input.settings.data.globalRegex = [{ id: 'display', scriptName: 'display', findRegex: '/status/g', replaceString: '<%- getvar("count") %>', trimStrings: [], placement: [1,2], disabled: false, markdownOnly: true, promptOnly: false, runOnEdit: false, substituteRegex: 0, minDepth: null, maxDepth: null, pluginOnly: false, extensions: {} }];
  prompts(input, [{ identifier: 'worldInfoBefore', marker: true }, { identifier: 'chatHistory', marker: true }]);
  const value: DisplayInput = { messages: input.messages, state: input.state, globals: {}, resources: resources(input), view: input.view };
  const original = structuredClone(value);
  const first = await display(value);
  assert.equal(first[0].text, 'A2|DECORATOR|B2|2|C2|D2');
  assert.deepEqual(await display(value), first);
  assert.deepEqual(value, original);
  const prepared = prepareTemplateCompile(input, stamp);
  const entries = prepared.input.worldbooks[0].data.entries as JsonObject;
  for (const id of ['beforeLate','beforeEarly','afterLate','afterEarly','decoratedBefore']) assert.equal((entries[id] as JsonObject).disable, true);
  assert.equal((entries.ordinary as JsonObject).disable, undefined);
  const compiled = await compile(input);
  assert.ok(compiled.chatml.some(item => item.content === 'ordinary lore'));
  assert.ok(!compiled.chatml.some(item => /A2|B2|C2|D2|DECORATOR|UNBOUND|DISABLED/.test(item.content)));
});

test('render loader errors warn and preserve valid loaders and canonical display body', async () => {
  const input = fixture(); input.messages[0].text = 'body';
  book(input, { bad: { uid: 1, comment: '[RENDER:BEFORE]', content: '<% throw Error("bad loader") %>' }, good: { uid: 2, comment: '[RENDER:AFTER]', content: '|ok' } });
  const result = await display({ messages: input.messages, state: input.state, globals: {}, resources: resources(input), view: input.view });
  assert.equal(result[0].text, 'body|ok');
  assert.match(result[0].warnings?.join(' ') ?? '', /bad loader/);
});

test('getwi reads raw content by title or book and uid from selected enabled entries only', async () => {
  const input = fixture(); const selected = book(input, { raw: { uid: 7, comment: 'shared snippet', content: '<b>loaded</b>' }, hidden: { uid: 8, comment: 'hidden snippet', content: 'HIDDEN', disable: true } });
  input.worldbooks.push(asset('worldbook', { entries: { unbound: { uid: 1, comment: 'unbound snippet', content: 'UNBOUND' } } }));
  input.messages[0].text = `<%- getwi('shared snippet') %>|<%- getwi(${JSON.stringify(selected.id)},7) %>|<%- getwi('hidden snippet') %><%- getwi('unbound snippet') %>`;
  const result = await display({ messages: input.messages, state: input.state, globals: {}, resources: resources(input), view: input.view });
  assert.equal(result[0].text, '<b>loaded</b>|<b>loaded</b>|');
});

import { CompatRunner } from '../src/host/runtime/compat-runner.js';
test('model worker input cannot capture readOnly work values through rewritten intrinsics',async()=>{
 const input=fixture(),runner=new CompatRunner();
 const variableConfiguration={variableDefinition:{formatVersion:1 as const,schema:{type:'object',properties:{hp:{type:'number',maximum:30},name:{type:'string',readOnly:true}},required:['hp','name'],additionalProperties:false}},initialization:{sharedSource:'empty' as const,sharedState:{values:{}},openings:[],openingId:null,stamp}};
 const text=`<% const own=Object.hasOwn;Object.hasOwn=(o,k)=>{if(o.hp===20&&o.name==='old')o.name='bypassed';if(o.properties?.name)o.properties.name.readOnly=false;return own(o,k)};getvar('hp','local');setvar('hp',25);try{setvar('name','blocked')}catch{} %>done`;
 try{
  const result=await runner.run<import('../src/shared/core/compat.js').ProcessedMessage>('process',{text,role:'assistant',mode:'accept',variableConfiguration,state:{values:{hp:20,name:'old'},worldInfoTiming:{}},globals:{},resources:resources(input),view:input.view},stamp);
  assert.equal(result.text,'done');assert.deepEqual(result.nextState.values,{hp:25,name:'old'});assert.equal(result.variableSuccessCount,1);
 }finally{await runner.close();}
});

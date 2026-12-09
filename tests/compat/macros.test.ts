import test from 'node:test';
import assert from 'node:assert/strict';
import { createEvaluationEnv, evaluateMacros, forkEnvironment, commitEnvironment, unescapeMacroBraces } from '../../src/compat/luker/macros.js';
import type { MacroContext } from '../../src/compat/luker/macros.js';
import type { Asset, AssetKind, LocalState } from '../../src/shared/core/model.js';

function fixture() {
  const asset = (kind: AssetKind, name: string): Asset => ({ id: kind, kind, name, revision: 1, image: null, contentHash: '', data: { name }, bindings: { primaryWorldbookId: null, auxiliaryWorldbookIds: [], personaWorldbookId: null, selectedOrder: null, unresolved: [] } });
  const state: LocalState = { values: {}, worldInfoTiming: {} };
  const env = createEvaluationEnv({ nowMs: 1704067200000, randomSeed: 'macro-test' }, state, {});
  const context: MacroContext = {
    resources: { character: asset('character', 'Alice'), persona: asset('persona', 'Reader'), preset: asset('preset', 'Preset'), worldbooks: [], settings: { contentHash: '', revision: 1, data: {
       worldInfo: { depth: 2, budgetPercent: 25, budgetCap: 0, recursive: false, maxRecursion: 0, minActivations: 0, minActivationsDepthMax: 0, caseSensitive: false, matchWholeWords: false, useGroupScoring: false, characterStrategy: 0, includeNames: false, overflowAlert: false },
      globalWorldbookIds: [], characterWorldbookIds: {}, defaultPersonaId: null, defaultPresetId: null, allowCharacterRegex: false, allowPresetRegex: false, globalRegex: [],
      authorsNote: { text: '', interval: 1, depth: 4, role: 'system', position: 'after' }, powerUser: {}, customStoppingStrings: '', customStoppingStringsMacro: false,
    } } }, messages: [], view: { isMobile: false, firstDisplayedMessageId: null, inputText: '' }, sessionId: 'chat', warnings: [],
  };
  return { env, context, state };
}
test('macros observe sequential writes without mutating source state', () => {
  const { env, context, state } = fixture();
  assert.equal(evaluateMacros('{{setvar::score::2}}{{incvar::score}}/{{getvar::score}}{{setglobalvarkey::bag::0::gem}}{{getglobalvarindex::bag::0}}', context, env), '3/3gem');
  assert.equal(env.state.values.score, 3);
  assert.deepEqual(state.values, {});
});

test('get_message_variable reads the latest assistant variable snapshot and nested fields without internal keys', () => {
 const {env,context}=fixture();
 context.messages=[{id:'assistant',role:'assistant',speaker:'Alice',text:'reply',legacyExtra:{variables:{stat_data:{hp:7,items:[{name:'gem'}],$internal:42}}}},{id:'user',role:'user',speaker:'Reader',text:'next',legacyExtra:{}}];
 const before=structuredClone(context.messages);
 assert.equal(evaluateMacros('{{get_message_variable::stat_data.hp}}/{{get_message_variable::stat_data.items[0].name}}',context,env),'7/gem');
 assert.equal(evaluateMacros('{{get_message_variable::stat_data}}',context,env),'{"hp":7,"items":[{"name":"gem"}]}');
 assert.equal(evaluateMacros('{{get_message_variable::missing}}',context,env),'null');
 assert.deepEqual(context.warnings,[]); assert.deepEqual(context.messages,before);
});
test('nested scoped branches execute only the chosen branch', () => {
  const { env, context } = fixture();
  const source = '{{if false}}{{setvar::bad::yes}}{{else}}{{if true}}{{setvar::ok::yes}}chosen{{else}}{{setvar::bad::inner}}{{/if}}{{/if}}';
  assert.equal(evaluateMacros(source, context, env), 'chosen');
  assert.equal(env.state.values.ok, 'yes');
  assert.equal(env.state.values.bad, undefined);
});

test('template values are case-insensitive data macros alongside ordinary macros', () => {
  const { env, context } = fixture();
  context.templateValues = {
    task: 'rewrite', backend: 'characters', targetImageCount: 0, isRewrite: false,
    story: '{{setvar::injected::yes}}/{{user}}', rawStory: '  raw text  ', slot: undefined,
  };
  assert.equal(evaluateMacros('{{TASK}}/{{backend}}/{{targetImageCount}}/{{isRewrite}}/{{slot}}/{{user}}/{{reverse::abc}}', context, env), 'rewrite/characters/0/false//Reader/cba');
  assert.equal(evaluateMacros('{{story}}/{{rawStory}}', context, env), '{{setvar::injected::yes}}/{{user}}/  raw text  ');
  assert.equal(evaluateMacros('{{#task}}{{story}}{{/task}}', context, env), '{{setvar::injected::yes}}/{{user}}');
  assert.equal(env.state.values.injected, undefined);
  assert.deepEqual(context.warnings, []);

  assert.equal(evaluateMacros('{{reverse::{{#task}}A{{task}}B{{/task}}}}', context, env), 'BetirwerA');
});

test('template conditions retain template truthiness and scope whitespace', () => {
  const cases: [string | number | boolean | undefined, boolean][] = [
    [true, true], [false, false], [0, true], [1, true], ['0', true], ['false', true],
    ['  false  ', true], ['', false], [' \n\t ', false], [undefined, false],
  ];
  for (const [value, truthy] of cases) {
    const { env, context } = fixture();
    context.templateValues = { flag: value };
    assert.equal(evaluateMacros('{{#flag}}  yes\n{{/flag}}{{^flag}}  no\n{{/flag}}', context, env), truthy ? '  yes\n' : '  no\n');
    assert.deepEqual(context.warnings, []);
  }
});

test('template conditions nest with same-name values and native scoped macros', () => {
  const { env, context } = fixture();
  context.templateValues = { task: 'rewrite', isRewrite: true, instruction: '', story: 'scene' };
  const source = '{{#task}}A{{task}}{{#TASK}}B{{task}}{{/task}}{{^task}}bad{{/task}}{{#isRewrite}}C{{^instruction}}D{{#story}}{{if true}}{{reverse::abc}}{{/if}}{{/story}}{{/instruction}}{{/isRewrite}}E{{/task}}';
  assert.equal(evaluateMacros(source, context, env), 'ArewriteBrewriteCDcbaE');
  assert.deepEqual(context.warnings, []);
});

test('inactive template conditions never execute nested side effects or original callbacks', () => {
  const { env, context } = fixture();
  context.templateValues = { off: false, on: true };
  let originals = 0;
  context.original = () => { originals++; return 'original'; };
  const source = '{{#off}}{{setvar::bad::{{setvar::inner::yes}}}}{{setglobalvar::bad::yes}}{{#on}}{{setvar::bad::nested}}{{/on}}{{^off}}{{setvar::bad::inverted}}{{/off}}{{original}}{{future}}{{/off}}{{^on}}{{setvar::bad::other}}{{/on}}{{^off}}{{setvar::chosen::yes}}chosen{{/off}}';
  assert.equal(evaluateMacros(source, context, env), 'chosen');
  assert.deepEqual(env.state.values, { chosen: 'yes' });
  assert.equal(evaluateMacros('{{getglobalvar::bad}}', context, env), '');
  assert.equal(originals, 0);
  assert.deepEqual(context.warnings, []);
});

test('template bindings do not expose local appearance fields or change unknown scopes', () => {
  const { env, context } = fixture();
  context.templateValues = { task: 'plan' };
  assert.equal(evaluateMacros('{{name}}/{{hair}}/{{missing}}', context, env), '{{name}}/{{hair}}/{{missing}}');
  for (const name of ['name', 'hair', 'missing']) {
    assert.ok(context.warnings.some(warning => warning.includes(name)));
  }
  const source = '{{#hair}}A{{setvar::legacy::yes}}{{/hair}}{{^missing}}B{{/missing}}';
  const baseline = fixture();
  assert.equal(evaluateMacros(source, context, env), evaluateMacros(source, baseline.context, baseline.env));
  assert.equal(env.state.values.legacy, 'yes');
  assert.deepEqual(env.state.values, baseline.env.state.values);
});

test('template bindings remain invocation-local and retain existing native flag behavior', () => {
  const { env, context } = fixture();
  context.templateValues = { space: 'bound', task: 'plan' };
  assert.equal(evaluateMacros('{{space}}{{#space}}/{{space}}{{/space}}', context, env), 'bound/bound');
  const plain = fixture();
  assert.equal(evaluateMacros('{{space}}', plain.context, plain.env), ' ');
  assert.equal(evaluateMacros('{{task}}', plain.context, plain.env), '{{task}}');
  const source = '{{#setvar::padded}}  value  {{/setvar}}{{setvar::trimmed}}  value  {{/setvar}}{{#if true}}  yes  {{/if}}/{{if true}}  yes  {{/if}}/{{!?~reverse::abc}}';
  assert.equal(evaluateMacros(source, context, env), '  yes  /yes/cba');
  assert.equal(env.state.values.padded, '  value  ');
  assert.equal(env.state.values.trimmed, 'value');
});

test('template scopes honor escaped openers, closers, and braces without side effects', () => {
  const { env, context } = fixture();
  context.templateValues = { task: 'rewrite' };
  const source = '\\{{#task}}outside\\{{/task}}|{{#task}}a\\{{/task}}b/\\{{setvar::bad::yes}}/\\{literal\\}{{/task}}';
  const expected = '\\{{#task}}outside\\{{/task}}|a\\{{/task}}b/\\{{setvar::bad::yes}}/\\{literal\\}';
  const result = evaluateMacros(source, context, env);
  assert.equal(result, expected);
  assert.equal(evaluateMacros(result, context, env), expected);
  assert.equal(unescapeMacroBraces(result), '{{#task}}outside{{/task}}|a{{/task}}b/{{setvar::bad::yes}}/{literal}');
  assert.deepEqual(env.state.values, {});
  assert.deepEqual(context.warnings, []);
});

test('inverted template conditions compose with existing modifier flags', () => {
  const { env, context } = fixture();
  context.templateValues = { off: false, on: true };
  assert.equal(evaluateMacros('{{!?~#^off}}  chosen  {{/off}}/{{#^on}}bad{{/on}}', context, env), '  chosen  /');
  assert.deepEqual(context.warnings, []);
});
test('each iterates JSON values and shadows nested loop bindings', () => {
  const { env, context } = fixture();
  assert.equal(evaluateMacros('{{each::["sword","shield"]}}{{loop_key}}={{loop_value}};{{/each}}', context, env), '0=sword;1=shield;');
  assert.equal(evaluateMacros('{{each::[1,2]}}{{loop_value}}{{each::["x"]}}{{loop_value}}{{/each}}{{loop_value}}{{/each}}', context, env), '1x12x2');
});
test('separator parsing belongs to the native grammar', () => {
  const { env, context } = fixture();
  assert.equal(evaluateMacros('{{reverse::abc}}', context, env), 'cba');
  assert.equal(evaluateMacros('{{reverse:abc}}', context, env), 'cba');
});
test('escaped macros survive repeated evaluation and unescape only at sink', () => {
  const { env, context } = fixture();
  const escaped = '\\{{setvar::bad::yes}}';
  const result = evaluateMacros(evaluateMacros(escaped, context, env), context, env);
  assert.equal(result, escaped);
  assert.equal(unescapeMacroBraces(result), '{{setvar::bad::yes}}');
  assert.deepEqual(env.state.values, {});
});
test('pick is stable independently of advancing evaluation random cursor', () => {
  const { env, context } = fixture();
  const source = '{{pick::a::b::c::d}}';
  const choice = evaluateMacros(source, context, env);
  for (let i = 0; i < 20; i++) env.random();
  assert.equal(evaluateMacros(source, context, env), choice);
  assert.ok(['a', 'b', 'c', 'd'].includes(choice));
});
test('fork and commit retain independent variable state and random cursor', () => {
  const { env } = fixture();
  env.random();
  const fork = forkEnvironment(env);
  assert.equal(env.random(), fork.random());
  fork.setVariable('local', 'accepted', 1);
  fork.random();
  assert.equal(env.state.values.accepted, undefined);
  commitEnvironment(env, fork);
  assert.equal(env.state.values.accepted, 1);
  assert.equal(env.random(), fork.random());
  fork.setVariable('local', 'accepted', 2);
  assert.equal(env.state.values.accepted, 1);
});
test('unknown macros warn and preserve literals; original is one-shot', () => {
  const { env, context } = fixture();
  context.original = 'source';
  assert.equal(evaluateMacros('{{original}}/{{original}}/{{future}}', context, env), 'source//{{future}}');
  assert.ok(context.warnings.some(x => x.includes('future')));
});
test('replacement transforms do not escape literal pattern text', () => {
  const { env, context } = fixture();
  context.values = { char: 'a.b' };
  assert.equal(evaluateMacros('^{{char}}.*$', context, env, value => value.replaceAll('.', '\\.')), '^a\\.b.*$');
});
test('nested evaluations keep invocation bindings isolated', () => {
  const outer = fixture(), inner = fixture();
  outer.context.values = { char: 'Outer' };
  inner.context.values = { char: 'Inner' };
  const result = evaluateMacros('{{char}}/{{char}}', outer.context, outer.env, value => {
    assert.equal(evaluateMacros('{{char}}{{setvar::inside::1}}', inner.context, inner.env), 'Inner');
    return value;
  });
  assert.equal(result, 'Outer/Outer');
  assert.equal(outer.env.state.values.inside, undefined);
  assert.equal(inner.env.state.values.inside, '1');
  assert.equal(evaluateMacros('{{hasExtension::regex}}/{{hasExtension::unknown}}', outer.context, outer.env), 'true/false');
});
test('history macros use trusted variants and timestamps rather than legacy extras', () => {
  const { env, context } = fixture();
  context.messages = [
    { id: 'user', role: 'user', speaker: 'Reader', text: 'Question', createdAt: env.stamp.nowMs - 3_600_000, variantIndex: 0, variantCount: 1, legacyExtra: { send_date: env.stamp.nowMs, is_user: false, mes: 'spoof' } },
    { id: 'assistant', role: 'assistant', speaker: 'Alice', text: 'Answer', createdAt: env.stamp.nowMs, variantIndex: 1, variantCount: 4, legacyExtra: { swipe_id: 99, swipes: ['spoof'], is_system: true, mes: 'spoof' } },
  ];
  assert.equal(evaluateMacros('{{currentSwipeId}}/{{lastSwipeId}}/{{lastMessage}}/{{lastUserMessage}}/{{lastCharMessage}}', context, env), '2/4/Answer/Question/Answer');
  assert.equal(evaluateMacros('{{idleDuration}}', context, env), 'an hour');
  context.messages = [{ id: 'unknown', role: 'assistant', speaker: 'Alice', text: 'Plain', legacyExtra: { swipe_id: 2, swipes: ['a', 'b', 'c'] } }];
  assert.equal(evaluateMacros('{{currentSwipeId}}/{{lastSwipeId}}', context, env), '/');
});
test('original callback is lazy and consumed once even when empty', () => {
  const { env, context } = fixture();
  let calls = 0;
  context.original = () => { calls++; env.setVariable('local', 'original', true); return ''; };
  assert.equal(evaluateMacros('{{if false}}{{original}}{{/if}}', context, env), '');
  assert.equal(calls, 0);
  assert.equal(env.state.values.original, undefined);
  assert.equal(evaluateMacros('{{original}}{{original}}', context, env), '');
  assert.equal(calls, 1);
  assert.equal(env.state.values.original, true);
});

import { buildSync } from 'esbuild';
import { configureTemplateEnvironment, templateVariableContext } from '../../src/host/runtime/template-runtime.js';
(globalThis as any).__AIRP_VARIABLE_REALM__ = buildSync({ entryPoints:['src/host/variables/realm-entry.ts'], bundle:true,write:false,format:'iife',globalName:'AIRPVariableRealm',platform:'browser',target:'es2024' }).outputFiles[0].text;
test('AIRP macros preserve append operations while validating actual story paths and model permissions',()=>{
 const {env,context}=fixture();env.state.values={hp:20,name:'old',nested:{n:1},items:[]};
 const configuration={variableDefinition:{formatVersion:1 as const,schema:{type:'object',properties:{hp:{type:'number',maximum:100},name:{type:'string',readOnly:true},nested:{type:'object',properties:{n:{type:'number'}},required:['n'],additionalProperties:false},items:{type:'array',items:{type:'string'}}},required:['hp','name','nested','items'],additionalProperties:false}},initialization:{sharedSource:'empty' as const,sharedState: { values: {} },openings:[],openingId:null,stamp:env.stamp}};
 configureTemplateEnvironment(env,templateVariableContext(env,configuration,[],'user'));
 assert.equal(evaluateMacros('{{incvar::hp}}/{{incvar::nested.n}}{{addvar::name::more}}{{pushvar::items::gem}}{{addvar::items::coin}}/{{getvar::name}}/{{getvar::items}}',context,env),'21/2/oldmore/["gem","coin"]');
 assert.equal(env.state.values.name,'oldmore');assert.deepEqual(env.state.values.nested,{n:2});assert.deepEqual(env.state.values.items,['gem','coin']);assert.equal(env.templateContext!.runtime.storyWrites,5);
 const model=forkEnvironment(env);model.templateContext!.actor='model';model.bindVariables!(model);
 evaluateMacros('{{setvar::name::blocked}}',context,model);assert.equal(model.state.values.name,'oldmore');assert.equal(model.templateContext!.runtime.storyWrites,5);assert.ok(context.warnings.some(w=>w.includes('permission')));
});

test('get_message_variable projects separate MVU metadata only at the original macro boundary', () => {
 const {env,context}=fixture();
 context.messages=[{id:'assistant',role:'assistant',speaker:'Alice',text:'reply',legacyExtra:{},variables:{stat_data:{hp:7}},mvu:{display_data:{hp:'1->7'},schema:{type:'object'}}}];
 const before=structuredClone(context.messages);
 assert.equal(evaluateMacros('{{get_message_variable::stat_data.hp}}/{{get_message_variable::display_data.hp}}',context,env),'7/1->7');
 assert.deepEqual(context.messages,before);
});

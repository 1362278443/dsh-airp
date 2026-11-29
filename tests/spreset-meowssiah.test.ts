import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fixture, compile, stamp, tokenizer } from './helpers/spreset-fixture.js';
import { prepareSPresetRequest } from '../src/host/spreset/spreset-request.js';
import { countTextTokens } from '../src/compat/luker/tokenizer.js';
import { normalizePreset } from '../src/compat/luker/formats.js';
import type { JsonObject } from '../src/shared/core/model.js';
import type { CompileInput } from '../src/shared/core/compat.js';
import { processSPresetOutput } from '../src/host/spreset/spreset-output.js';
import { patchSPresetFeature, presetDefinitions, presetRegexes, writePresetRegexes, writePresetToolBinding } from '../src/shared/preset/preset-edit.js';
import { spresetSettings, asObject } from '../src/shared/preset/spreset.js';
import { runPresetLab } from '../src/host/spreset/preset-lab.js';
const sample = new URL('../references/Meowssiah-2.0.9.json', import.meta.url);
import { normalizeCharacter, normalizeWorldbook } from '../src/compat/luker/formats.js';
import { evaluateMacros, createEvaluationEnv, forkEnvironment } from '../src/compat/luker/macros.js';
import { compilePrompt } from '../src/compat/luker/compiler.js';
import { prepareTemplateCompile } from '../src/host/runtime/template-pipeline.js';
import { configureTemplateEnvironment, templateVariableContext } from '../src/host/runtime/template-runtime.js';
const sample217 = new URL('../references/Meowssiah-2.1.7.json', import.meta.url);
const cardU149Native = new URL('../references/偶像大师U149-native.json', import.meta.url);
before(tokenizer);
test('tool body selection without a declared receiver schema is a preset configuration error',async()=>{
 const input=fixture({OutputPreprocessing:{enabled:true,consumeToolCalls:true,bodyToolNames:['missing_reply'],script:'({buffer})=>buffer'}});
 await assert.rejects(prepareSPresetRequest(input,await compile(input),stamp,countTextTokens),{code:'invalid-preset'});
});
test('real Meowssiah excludes plain analysis and native variable calls in explicit body mode',{skip:!existsSync(sample)},async()=>{
 const input=fixture();input.preset.data=patchSPresetFeature(normalizePreset(JSON.parse(await readFile(sample,'utf8'))),'OutputPreprocessing',{bodyToolNames:['soliumbra_reply']});
 const result=await processSPresetOutput({preset:input.preset,chunk:'分析',final:true,stream:true,session:{raw:'',output:'',hold:'',state:{}},tools:[{id:'reply',name:'soliumbra_reply',arguments:'{"game_content":"quiet harbor"}'},{id:'update',name:'update_variables',arguments:'{"operations":[]}'},{id:'finish',name:'finish_turn',arguments:'{}'}]},stamp);
 assert.match(result.emitted,/<game>\nquiet harbor\n<\/game>/);assert.ok(!result.session.raw.includes('分析'));assert.ok(!result.session.raw.includes('operations'));
});
test('real Meowssiah prepares its dynamic reply schema, structured history and ledger offline', { skip: !existsSync(sample) }, async () => {
  const input=fixture();
  input.preset.data=patchSPresetFeature(normalizePreset(JSON.parse(await readFile(sample,'utf8'))),'OutputPreprocessing',{bodyToolNames:['soliumbra_reply']});
  input.messages[0].text='Describe the harbor.';
  const before=structuredClone(input);
  const result=await prepareSPresetRequest(input,await compile(input),stamp,countTextTokens);
  const request=result.spreset!.request;
  assert.ok(!(request.messages as JsonObject[]).some(m=>String(JSON.stringify(m.content)).includes('<run_tool_replacement>')));
  const reply=(request.tools as JsonObject[]).find(t=>(t.function as JsonObject).name==='soliumbra_reply')!;
  const props=((reply.function as JsonObject).parameters as JsonObject).properties as JsonObject;
  assert.ok(props.think_nya);
  assert.ok(props.game_content);
  assert.ok((request.messages as JsonObject[]).some(m=>m.role==='tool' && m.tool_call_id==='call_sync_final'));
  assert.equal(((result.spreset!.metadata.catgod_oracle as JsonObject).ledger as JsonObject).schema,4);
  assert.equal((result.spreset!.messageExtras[0].extra.catgod_oracle as JsonObject).schema,4);
  assert.ok(result.spreset!.unsupported.includes('tool_choice'));
  assert.deepEqual(input,before);
});
test('real Meowssiah formatter turns reply arguments into ordered tags without executing actions', { skip: !existsSync(sample) }, async()=>{
  const input=fixture();input.preset.data=patchSPresetFeature(normalizePreset(JSON.parse(await readFile(sample,'utf8'))),'OutputPreprocessing',{bodyToolNames:['soliumbra_reply']});
  const result=await processSPresetOutput({preset:input.preset,chunk:'',final:true,stream:true,session:{raw:'',output:'',hold:'',state:{}},tools:[{id:'call',name:'soliumbra_reply',arguments:JSON.stringify({comment:'hello',options:'one\ntwo',summary:'harbor summary',game_content:'quiet harbor',think_nya:'<b>consider</b>'})}]},stamp);
  assert.equal(result.emitted,'<think_nya>\n&lt;b&gt;consider&lt;/b&gt;\n</think_nya>\n<game>\nquiet harbor\n</game>\n<options>\none\ntwo\n</options>\n<summary>\nharbor summary\n</summary>\n<comment>\nhello\n</comment>');
});
test('real Meowssiah remains generatable after editor changes and a JSON export round trip', { skip: !existsSync(sample) }, async()=>{
 const input=fixture(),original=patchSPresetFeature(normalizePreset(JSON.parse(await readFile(sample,'utf8'))),'OutputPreprocessing',{bodyToolNames:['soliumbra_reply']}),settings=spresetSettings(original)!;
 const hidden=presetDefinitions(original).filter(p=>p.spreset_hidden);assert.equal(hidden.length,11);
 const identifier=Object.keys(asObject(settings.ToolBindings))[0],binding=asObject(asObject(settings.ToolBindings)[identifier]);
 const code=String(binding.code)+'\n// edited in AIRP';
 const checked=await runPresetLab({kind:'tool',source:code,preview:false,input:{}},stamp);assert.equal(checked.valid,true);
 let edited=writePresetToolBinding(original,identifier,{code,valid:true,resolvedName:'soliumbra_reply'});
 edited=patchSPresetFeature(edited,'FinalRequestProcessing',{script:String(asObject(settings.FinalRequestProcessing).script)+'\n// editor round trip'});
 edited=writePresetRegexes(edited,presetRegexes(edited).map((rule,index)=>index===0?{...rule,scriptName:'Edited name'}:rule));
 edited.prompts=presetDefinitions(edited).map(p=>p.identifier===hidden[0].identifier?{...p,spreset_hidden:false}:p);
 input.preset.data=normalizePreset(JSON.parse(JSON.stringify(edited)));
 assert.equal(presetRegexes(input.preset.data).length,6);
 assert.deepEqual(asObject(asObject(spresetSettings(input.preset.data)!.ToolBindings)[identifier]).form,binding.form);
 assert.equal(presetDefinitions(input.preset.data).filter(p=>p.spreset_hidden).length,10);
 const result=await prepareSPresetRequest(input,await compile(input),stamp,countTextTokens);
 assert.ok((result.spreset!.request.tools as JsonObject[]).some(tool=>asObject(tool.function).name==='soliumbra_reply'));
 const output=await processSPresetOutput({preset:input.preset,chunk:'',final:true,stream:true,session:{raw:'',output:'',hold:'',state:{}},tools:[{id:'reply',name:'soliumbra_reply',arguments:JSON.stringify({game_content:'edited harbor'})}]},stamp);
 assert.match(output.emitted,/<game>\nedited harbor\n<\/game>/);
});

test(
  'real Meowssiah 2.1.7 routes dynamic EJS worldbook and D0 status entries into call_sync_final without bloating call_hist',
  { skip: !existsSync(sample217) || !existsSync(cardU149Native) },
  async () => {
    const presetData = patchSPresetFeature(
      normalizePreset(JSON.parse(await readFile(sample217, 'utf8'))),
      'OutputPreprocessing',
      { bodyToolNames: ['soliumbra_reply'] },
    );
    const cardRaw = JSON.parse(await readFile(cardU149Native, 'utf8')) as JsonObject;
    const cardData = normalizeCharacter(cardRaw);
    const bookRaw = asObject(asObject(cardRaw.data).character_book);
    const character = {
      id: crypto.randomUUID(),
      kind: 'character' as const,
      name: String(asObject(cardData.data).name ?? '偶像大师U149'),
      revision: 1,
      image: null,
      contentHash: '',
      data: cardData,
      bindings: {
        primaryWorldbookId: null as string | null,
        auxiliaryWorldbookIds: [] as string[],
        personaWorldbookId: null,
        selectedOrder: null,
        unresolved: [] as string[],
      },
    };
    const worldbook = {
      id: crypto.randomUUID(),
      kind: 'worldbook' as const,
      name: String(bookRaw.name ?? '偶像大师U149'),
      revision: 1,
      image: null,
      contentHash: '',
      data: normalizeWorldbook(bookRaw),
      bindings: {
        primaryWorldbookId: null,
        auxiliaryWorldbookIds: [],
        personaWorldbookId: null,
        selectedOrder: null,
        unresolved: [] as string[],
      },
    };
    character.bindings.primaryWorldbookId = worldbook.id;
    const worldbooks = [worldbook];
    const runTurn = async (input: CompileInput) => {
      const prepared = prepareTemplateCompile(input, stamp);
      const env = createEvaluationEnv(stamp, prepared.input.state, prepared.input.globals);
      const vars = templateVariableContext(env, prepared.input.variableConfiguration, prepared.input.messages, 'user', prepared.input.templateState);
      vars.freezeSnapshots = true;
      configureTemplateEnvironment(env, vars);
      const compiled = await compilePrompt(prepared.input, env, prepared.renderTemplate);
      return prepareSPresetRequest(prepared.input, compiled, stamp, countTextTokens, {
        substituteParams: (text, state, globals) => {
          const working = forkEnvironment(env);
          working.state = { ...working.state, values: structuredClone(state.values) };
          working.globals = structuredClone(globals);
          return evaluateMacros(
            text,
            {
              resources: {
                character: prepared.input.character,
                persona: prepared.input.persona,
                preset: prepared.input.preset,
                worldbooks: prepared.input.worldbooks,
                settings: prepared.input.settings,
              },
              messages: prepared.input.messages,
              metadata: prepared.input.metadata,
              view: prepared.input.view,
              sessionId: prepared.input.sessionId,
              action: prepared.input.action,
              warnings: [],
            },
            working,
          );
        },
      });
    };

    const turn1 = fixture();
    turn1.preset.data = presetData;
    turn1.character = character;
    turn1.worldbooks = worldbooks;
    turn1.persona = { ...turn1.persona!, name: 'User', data: { name: 'User', description: '' } };
    turn1.state.values = {
      场景: { 时间: '2019年4月8日 星期一 15:30', 地点: '第三艺能课事务所室内' },
      角色: { 橘爱丽丝: { 好感度: 1, 在场: true } },
    };
    turn1.messages = [
      { id: crypto.randomUUID(), role: 'assistant', speaker: character.name, text: '橘爱丽丝在第三艺能课里整理资料。', legacyExtra: {} },
      { id: crypto.randomUUID(), role: 'user', speaker: 'User', text: '制作人走进办公室打招呼。', legacyExtra: {} },
    ];
    const res1 = await runTurn(turn1);

    const turn2 = structuredClone(turn1);
    turn2.metadata.legacy = res1.spreset!.metadata;
    for (const { id, extra } of res1.spreset!.messageExtras) {
      const msg = turn2.messages.find(m => m.id === id);
      if (msg) msg.legacyExtra = extra;
    }
    turn2.state.values = {
      场景: { 时间: '2019年5月17日 星期五 17:45', 地点: '第三艺能课事务所室内' },
      角色: { 橘爱丽丝: { 好感度: 8, 在场: true } },
    };
    turn2.messages.push(
      { id: crypto.randomUUID(), role: 'assistant', speaker: character.name, text: '<game>\n橘爱丽丝礼貌地向制作人点头。\n</game>', legacyExtra: {} },
      { id: crypto.randomUUID(), role: 'user', speaker: 'User', text: '制作人和大家一起讨论演出台本。', legacyExtra: {} },
    );
    const res2 = await runTurn(turn2);
    const msgs = res2.spreset!.request.messages as JsonObject[];
    const initCtx = String(msgs.find(m => m.role === 'tool' && m.tool_call_id === 'call_init_context_00')!.content);
    const hist1 = JSON.parse(String(msgs.find(m => m.role === 'tool' && m.tool_call_id === 'call_hist_01')!.content));
    const syncFinal = JSON.parse(String(msgs.find(m => m.role === 'tool' && m.tool_call_id === 'call_sync_final')!.content));

    // Static D0 rule is frozen once in context with {{user}} expanded, never re-injected into call_hist_01.
    assert.ok(initCtx.includes('<STATUS_RULE>'));
    assert.ok(!initCtx.includes('{{user}}'));
    assert.equal(hist1.user_input, '制作人和大家一起讨论演出台本。');
    assert.equal(hist1.d0_injections, undefined);
    // Dynamic EJS variable snapshot and dynamic affection hint route to call_sync_final with Turn 2's live values.
    assert.ok(Array.isArray(syncFinal.live_d0_directives) && syncFinal.live_d0_directives.length > 0);
    assert.ok(syncFinal.live_d0_directives.some((chunk: string) => chunk.includes('2019年5月17日 星期五 17:45')));
    assert.ok(Array.isArray(syncFinal.live_world_state) && syncFinal.live_world_state.length > 0);
    assert.ok(syncFinal.live_world_state.some((chunk: string) => chunk.includes('橘爱丽丝')));
    // Turn 0 context does not freeze the dynamic EJS affection hint.
    assert.ok(!initCtx.includes('[导演提示：橘爱丽丝'));
  },
);

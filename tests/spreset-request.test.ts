import { countTextTokens } from '../src/compat/luker/tokenizer.js';
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { prepareSPresetRequest } from '../src/host/spreset/spreset-request.js';
import { asset, fixture, compile, stamp, tokenizer, toolCode } from './helpers/spreset-fixture.js';
import type { JsonObject } from '../src/shared/core/model.js';
before(tokenizer);
const prepare = async (input = fixture()) => prepareSPresetRequest(input, await compile(input), stamp, countTextTokens);

test('SPreset active tool definitions and raw postprocessing retain roles and input data', async () => {
  const input = fixture({ ToolBindings: { rule: { enabled: true, valid: true, code: toolCode } }, ForcedPostProcessing: { enabled: true, mode: '' } });
  const before = structuredClone(input);
  const result = await prepare(input);
  assert.deepEqual(result.spreset!.request.messages, [{ role: 'system', content: 'rules' }, { role: 'user', content: 'next' }, { role: 'system', content: 'tail' }]);
  assert.equal(((result.spreset!.request.tools as JsonObject[])[0].function as JsonObject).name, 'reply');
  assert.deepEqual(input, before);
  (input.preset.data.prompt_order as JsonObject[])[0].order = [{ identifier: 'rule', enabled: false }, { identifier: 'chatHistory', enabled: true }];
  assert.deepEqual((await prepare(input)).spreset!.request.tools, []);
});

test('request scripts return metadata and message extras without mutating preview snapshots', async () => {
  const input = fixture({ FinalRequestProcessing: { enabled: true, script: '({ request }) => { const ctx=window.SillyTavern.getContext(); ctx.chatMetadata.catgod_oracle={ ledger: { schema:4, count:(ctx.chatMetadata.catgod_oracle?.ledger?.count??0)+1 } }; ctx.chat.at(-1).extra.catgod_oracle={schema:4}; request.messages.push({role:"user",content:ctx.chat.at(-1).mes}); request.tool_choice="required"; return request; }' } });
  const before = structuredClone(input);
  const result = await prepare(input);
  assert.deepEqual(result.spreset!.metadata, { catgod_oracle: { ledger: { schema: 4, count: 1 } } });
  assert.deepEqual(result.spreset!.messageExtras, [{ id: input.messages[0].id, extra: { catgod_oracle: { schema: 4 } } }]);
  assert.ok(result.spreset!.unsupported.includes('tool_choice'));
  assert.deepEqual(input, before);
  assert.deepEqual((await prepare(input)).spreset!.metadata, result.spreset!.metadata);
});

test('extension settings take priority and legacy settings remain usable without sending configuration text', async () => {
  const input = fixture({ FinalRequestProcessing: { enabled: true, script: '({request}) => {request.messages=[{role:"user",content:"extension"}];}' } });
  (input.preset.data.prompts as JsonObject[]).push({ identifier: 'SPresetSettings', role: 'system', content: JSON.stringify({ FinalRequestProcessing: { enabled: true, script: '({request})=>({ ...request,messages:[{role:"user",content:"legacy"}] })' } }) });
  assert.deepEqual((await prepare(input)).spreset!.request.messages, [{ role: 'user', content: 'extension' }]);
  delete (input.preset.data.extensions as JsonObject).SPreset;
  assert.deepEqual((await prepare(input)).spreset!.request.messages, [{ role: 'user', content: 'legacy' }]);
  delete input.preset.data.extensions;
  input.preset.data.prompts = [{ identifier: 'chatHistory', marker: true }];
  input.preset.data.prompt_order = [{ character_id: 100001, order: [{ identifier: 'chatHistory', enabled: true }] }];
  assert.equal((await prepare(input)).spreset, undefined);
});

test('final scripts cannot change transport identity and transformed tools count toward the budget', async () => {
  for (const mutation of ['request.model="other"', 'request.stream=false', 'request.chat_completion_source="other"']) {
    const input=fixture({FinalRequestProcessing:{enabled:true,script:`({request})=>{${mutation};return request;}`}});
    await assert.rejects(prepare(input), { code: 'invalid-preset' });
  }
  const input=fixture({FinalRequestProcessing:{enabled:true,script:'({request})=>{ request.tools=[{type:"function",function:{name:"huge",description:"x ".repeat(100000),parameters:{type:"object"}}}]; return request; }'}});
  await assert.rejects(prepare(input), { code: 'context-overflow' });
});

test('legacy SPreset regexes are used once when also present in native extensions', async () => {
  const rule={id:'test',scriptName:'append',findRegex:'/next/g',replaceString:'next!',placement:[1],promptOnly:true};
  const input=fixture({RegexBinding:{regexes:[rule]}});
  let result=await compile(input);
  assert.equal(result.chatml.find(m=>m.role==='user')!.content,'next!');
  (input.preset.data.extensions as JsonObject).regex_scripts=[rule];
  result=await compile(input);
  assert.equal(result.chatml.find(m=>m.role==='user')!.content,'next!');
});

test('ordinary presets and disabled SPreset request features retain the ordinary compile result', async () => {
  for (const settings of [undefined, {}, {FinalRequestProcessing:{enabled:false,script:'()=>{throw Error("disabled")}'},ForcedPostProcessing:{enabled:false,mode:''}}]) {
    const input=fixture(settings);
    if(settings===undefined) delete input.preset.data.extensions;
    const compiled=await compile(input);
    assert.deepEqual(await prepareSPresetRequest(input,compiled,stamp,countTextTokens),compiled);
  }
});

test('a legacy configuration prompt is never included in model text even when referenced as enabled', async () => {
  const input=fixture();
  (input.preset.data.prompts as JsonObject[]).push({identifier:'SPresetSettings',role:'system',content:'{"MacroNest":false}'});
  ((input.preset.data.prompt_order as JsonObject[])[0].order as JsonObject[]).push({identifier:'SPresetSettings',enabled:true});
  assert.ok(!(await compile(input)).chatml.some(m=>m.content.includes('MacroNest')));
});

test('request scripts use their own metadata without an injected preset-specific state', async () => {
  const input = fixture({ FinalRequestProcessing: { enabled: true, script: '({request})=>{const ctx=SillyTavern.getContext();const state=window.CatGodOracle?.state ?? ctx.chatMetadata.story;request.messages=[{role:"user",content:state.mode}];return request;}' } });
  input.metadata.legacy = { story: { mode: 'custom' }, catgod_oracle: { oracleState: { mode: 'unrelated' } } };
  const result = await prepare(input);
  assert.deepEqual(result.spreset!.request.messages, [{ role: 'user', content: 'custom' }]);
  assert.deepEqual(result.spreset!.metadata, input.metadata.legacy);
});

test('final request preparation accepts standard assistant tool history with null content', async()=>{
  const input=fixture({FinalRequestProcessing:{enabled:true,script:'({request})=>{request.messages.push({role:"assistant",content:null,tool_calls:[{id:"context",type:"function",function:{name:"context",arguments:"{}"}}]},{role:"tool",tool_call_id:"context",content:"ok"});return request;}'}});
  const result=await prepare(input);
  assert.equal((result.spreset!.request.messages as JsonObject[]).at(-2)!.content,null);
});

test('SPreset tools and request scripts share unified native, Tavern and MVU variable bindings', async () => {
  const input = fixture({
    ToolBindings: {
      rule: {
        enabled: true,
        valid: true,
        code: `
          const g = getVariables({ type: 'global' });
          return {
            name: 'reply',
            description: 'note=' + String(g.director_note ?? ''),
            parameters: { type: 'object', properties: { text: { type: 'string' } } },
            action: async () => 'unused',
          };
        `,
      },
    },
    FinalRequestProcessing: {
      enabled: true,
      script: `async ({ request }) => {
        const seen = [];
        const stop = airp.variables.subscribe({ target: { type: 'session' } }, event => {
          if (event.type === 'snapshot') seen.push(event.snapshot.values.hp);
        });
        const current = await airp.variables.get({ target: { type: 'session' } });
        const updateRes = await airp.variables.update({
          target: { type: 'session' },
          expectedRevision: current.revision,
          operations: [{ op: 'replace', path: 'hp', value: 18 }],
        });
        if (updateRes.failed.length) throw new Error(updateRes.failed[0].reason);
        stop();
        await TavernHelper.insertOrAssignVariables({ note: 'kept', hp: 22 }, { type: 'chat' });
        await TavernHelper.replaceVariables({ presetFlag: true }, { type: 'preset' });
        const globalSnap = await airp.variables.get({ target: { type: 'global' } });
        request.messages = [
          {
            role: 'user',
            content: JSON.stringify({
              seen,
              all: getAllVariables(),
              mvu: Mvu.getMvuData({ type: 'chat' }),
              global: globalSnap.values.director_note,
            }),
          },
        ];
        return request;
      }`,
    },
  });
  input.state.values = { hp: 10, note: 'old' };
  input.globals = { director_note: 'rain harder' };
  input.variableConfiguration = {
    variableDefinition: {
      formatVersion: 1,
      schema: {
        type: 'object',
        properties: { hp: { type: 'number' }, note: { type: 'string' } },
        additionalProperties: false,
      },
      initialValues: { hp: 10, note: 'old' },
    },
    initialization: { sharedSource: 'character', sharedState: { values: { hp: 10, note: 'old' } }, openings: [], openingId: null, stamp },
  };
  input.preset.data.extensions = { ...(input.preset.data.extensions as JsonObject), tavern_helper: { variables: { presetFlag: false } } };
  const compiled = await compile(input);
  // Simulate a prior prompt/template mutation already reflected in compiled.nextState.
  compiled.nextState.values.hp = 12;
  const result = await prepareSPresetRequest(input, compiled, stamp, () => 1);
  assert.equal(((result.spreset!.request.tools as JsonObject[])[0].function as JsonObject).description, 'note=rain harder');
  const sent = JSON.parse(String((result.spreset!.request.messages as JsonObject[])[0].content));
  assert.deepEqual(sent.seen, [12, 18]);
  assert.equal(sent.global, 'rain harder');
  assert.equal(sent.mvu.hp, 22);
  assert.equal(sent.all.hp, 22);
  assert.equal(result.nextState.values.hp, 22);
  assert.equal(result.nextState.values.note, 'kept');
  assert.equal(result.variableSuccessCount, 2);
  assert.deepEqual(result.resourceWrites, [
    { type: 'preset', id: input.preset.id, expectedRevision: input.preset.revision, expectedContentHash: input.preset.contentHash, values: { presetFlag: true } },
  ]);
  assert.equal(result.resourceSuccessCount, 1);
  assert.deepEqual(result.spreset!.metadata, {});
  assert.equal(input.state.values.hp, 10);
});

test('SPreset Mvu.parseMessage evaluates configured MVU schemas and rejects without MVU config', async () => {
  const withMvu = fixture({
    FinalRequestProcessing: {
      enabled: true,
      script: `async ({ request }) => {
        const parsed = await Mvu.parseMessage('<UpdateVariable>_.set("hp", 5, 45);</UpdateVariable>', {
          stat_data: { hp: 5 },
          schema: { type: 'object', properties: { hp: { type: 'number' } } },
        });
        request.messages = [{ role: 'user', content: JSON.stringify(parsed.stat_data) }];
        return request;
      }`,
    },
  });
  withMvu.state.values = { stat_data: { hp: 5 } };
  withMvu.variableConfiguration = {
    variableDefinition: {
      formatVersion: 1,
      schema: { type: 'object', additionalProperties: true },
      mvu: {
        schemaScripts: [
          {
            id: 's',
            name: 's',
            content: "const {registerMvuSchema}=await import('@util/mvu_zod'); $(()=>registerMvuSchema(z.object({hp:z.number().transform(n=>Math.min(n,30))})));",
          },
        ],
      },
    },
    initialization: { sharedSource: 'character', sharedState: { values: { stat_data: { hp: 5 } } }, openings: [], openingId: null, stamp },
  };
  const okResult = await prepare(withMvu);
  assert.deepEqual(JSON.parse(String((okResult.spreset!.request.messages as JsonObject[])[0].content)), { hp: 30 });

  const withoutMvu = fixture({
    FinalRequestProcessing: {
      enabled: true,
      script: `async ({ request }) => {
        await Mvu.parseMessage('<UpdateVariable>_.set("hp", 5, 10);</UpdateVariable>', { stat_data: { hp: 5 } });
        return request;
      }`,
    },
  });
  await assert.rejects(prepare(withoutMvu), { code: 'invalid-preset' });
});

test('SPreset scripts receive WORLD_INFO_ACTIVATED metadata, EjsTemplate and substituteParams', async () => {
  const book = asset('worldbook', {
    entries: {
      '0': {
        uid: 0,
        comment: 'Static Lore',
        content: 'Harbor belongs to {{user}}.',
        constant: true,
        position: 0,
        depth: 4,
        order: 10,
        role: 0,
      },
      '1': {
        uid: 1,
        comment: 'Live Status',
        content: "<%_ const score = Number(getvar('score') ?? 0); setvar('score', 999); _%>score=<%= score %> for {{user}}",
        constant: true,
        position: 4,
        depth: 0,
        order: 20,
        role: 0,
      },
    },
  });
  const input = fixture({
    FinalRequestProcessing: {
      enabled: true,
      script: `async ({ request }) => {
        const ctx = SillyTavern.getContext();
        let genStartedCalled = false;
        let activated = null;
        ctx.eventSource.on(ctx.eventTypes.GENERATION_STARTED, () => { genStartedCalled = true; });
        ctx.eventSource.on(ctx.event_types.WORLD_INFO_ACTIVATED, entries => { activated = entries; });
        const rawEnv = await window.EjsTemplate.prepareContext({}, -1);
        const safeEnv = Object.create(rawEnv);
        safeEnv.setvar = () => {};
        const dynamic = activated.find(e => e.comment === 'Live Status');
        const staticEntry = activated.find(e => e.comment === 'Static Lore');
        const renderedDynamic = ctx.substituteParams(await window.EjsTemplate.evalTemplate(dynamic.content, safeEnv));
        request.messages = [{
          role: 'user',
          content: JSON.stringify({
            genStartedCalled,
            count: activated.length,
            staticText: staticEntry.content,
            dynamicRawHasEjs: dynamic.content.includes('<%_'),
            dynamicPos: dynamic.position,
            dynamicDepth: dynamic.depth,
            renderedDynamic,
            scoreAfter: getVariables({ type: 'chat' }).score,
          }),
        }];
        return request;
      }`,
    },
  });
  (input.preset.data.prompts as JsonObject[]).unshift({ identifier: 'worldInfoBefore', marker: true });
  ((input.preset.data.prompt_order as JsonObject[])[0].order as JsonObject[]).unshift({ identifier: 'worldInfoBefore', enabled: true });
  input.worldbooks = [book];
  input.settings.data.globalWorldbookIds = [book.id];
  input.state.values = { score: 42 };
  const compiled = await compile(input);
  const result = await prepareSPresetRequest(input, compiled, stamp, countTextTokens, {
    substituteParams: text => text.replaceAll('{{user}}', 'Reader'),
  });
  const payload = JSON.parse(String((result.spreset!.request.messages as JsonObject[])[0].content));
  assert.equal(payload.genStartedCalled, false);
  assert.equal(payload.count, 2);
  assert.equal(payload.staticText, 'Harbor belongs to Reader.');
  assert.equal(payload.dynamicRawHasEjs, true);
  assert.equal(payload.dynamicPos, 4);
  assert.equal(payload.dynamicDepth, 0);
  assert.equal(payload.renderedDynamic, 'score=42 for Reader');
  assert.equal(payload.scoreAfter, 42);
  assert.equal(result.nextState.values.score, 42);
});

test('EjsTemplate.evalTemplate rejects malformed wrapper escapes', async () => {
  const input = fixture({
    FinalRequestProcessing: {
      enabled: true,
      script: `async ({ request }) => {
        await window.EjsTemplate.evalTemplate('<% } %>', await window.EjsTemplate.prepareContext());
        return request;
      }`,
    },
  });
  await assert.rejects(prepare(input), { code: 'invalid-preset' });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createAssistantMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm/message';
import type { Message as DshMessage } from '@deepseek-ai/dsh-llm/message';
import { ModelBridge, toDshMessages, toSPresetMessages } from '../src/host/generation/model-bridge.js';
import type { ChatML, JsonObject } from '../src/shared/core/model.js';
const model = { provider: 'deepseek-official', model: 'test' };
const convert = (chat: ChatML[], history: JsonObject[] = []) => toDshMessages(chat, model, history, { user: 'Alex', character: 'Mira' });
const contents = (messages: DshMessage[]) => messages.map(message => [message.role, message.content]);
const text = (role: string, value: string) => [role, [{ type: 'text', text: value }]];

test('strict conversion preserves leading system instructions and merges later system text into user turns', () => {
  const chat: ChatML[] = [{ role: 'system', content: 'A' }, { role: 'system', content: 'B' }, { role: 'user', content: 'U' }, { role: 'system', content: 'C' }, { role: 'assistant', content: 'D' }, { role: 'system', content: 'E' }, { role: 'user', content: 'V' }];
  const before = structuredClone(chat);
  assert.deepEqual(contents(convert(chat)), [text('system', 'A\n\nB'), text('user', 'U\n\nC'), text('assistant', 'D'), text('user', 'E\n\nV')]);
  assert.deepEqual(chat, before);
});

test('SPreset preserves synthetic tool history for every provider and reasoning mode', () => {
  const request:JsonObject={messages:[{role:'user',content:'Read context'},{role:'assistant',content:'<think>Read world</think>',thoughtSignature:'skip_thought_signature_validator'},{role:'assistant',tool_calls:[{id:'ctx',type:'function',function:{name:'context',arguments:'{"query":"world"}'}}]},{role:'tool',tool_call_id:'ctx',content:'WORLD'}]};
  const before=structuredClone(request);
  const messages=toSPresetMessages(request,{...model,reasoningEffort:'high'});
  assert.deepEqual(messages.map(m=>m.role),['user','assistant','assistant','tool']);
  assert.deepEqual(messages[2].content,[{type:'tool-call',id:'ctx',name:'context',arguments:'{"query":"world"}'}]);
  assert.equal((messages[3] as any).toolCallId,'ctx');
  const context=messages.flatMap(m=>m.content).filter(b=>b.type==='text').map(b=>b.text).join('\n');
  assert.ok(context.includes('Read world')); assert.ok(context.includes('WORLD'));
  assert.deepEqual(request,before);
  assert.deepEqual(toSPresetMessages(request,{...model,reasoningEffort:'off'}).map(m=>m.role),['user','assistant','assistant','tool']);
  assert.deepEqual(toSPresetMessages(request,{provider:'other',model:'test',reasoningEffort:'high'}).map(m=>m.role),['user','assistant','assistant','tool']);
});

function budgetBridge(contextWindow: number | undefined, cap?: number) {
  let preparedConfig: unknown;
  const bridge = new ModelBridge({
    agentDefaultModel: {currentSelection: () => model},
    agents: {get: () => ({options: {}})},
    sessionQuery: {observeSession: async () => ({projections: {values: {modelSelection: {next: model}}}, [Symbol.dispose]() {}})},
    llm: {prepareCall: async (config: object) => {
      preparedConfig = config;
      return {config: {...config, ...(cap === undefined ? {} : {maxTokens: cap})}, ...(contextWindow === undefined ? {} : {context: {contextWindow}})};
    }},
  } as never);
  return {bridge, preparedConfig: () => preparedConfig};
}

test('a model without an output cap compiles and forwards without adding maxTokens', async () => {
  const {bridge, preparedConfig} = budgetBridge(65536);
  const resolved = await bridge.resolve('test-session', new AbortController().signal);
  assert.deepEqual(resolved.budget, {contextTokens:65536, outputTokens:0});
  assert.equal((preparedConfig() as any).maxTokens, undefined);
  const call = bridge.prepare(resolved, [{role:'user',content:'Hello'}], 100);
  const forwarded = bridge.forward(call, {...model,messages:[]});
  assert.equal(call.config.maxTokens, undefined);
  assert.equal(forwarded.maxTokens, undefined);
  assert.throws(() => bridge.prepare(resolved, [], 65537), {code:'context-overflow'});
});

test('an explicit output cap remains the prompt reserve and the native request limit', async () => {
  const {bridge} = budgetBridge(8000, 500);
  const resolved = await bridge.resolve('test-session', new AbortController().signal);
  assert.deepEqual(resolved.budget, {contextTokens:8000, outputTokens:500});
  const call = bridge.prepare(resolved, [{role:'user',content:'Hello'}], 100);
  assert.equal(bridge.forward(call, {...model,maxTokens:500,messages:[]}).maxTokens, 500);
  assert.throws(() => bridge.prepare(resolved, [], 7501), {code:'context-overflow'});
});

test('a model with unknown context capacity still reports a configuration error', async () => {
  const {bridge} = budgetBridge(undefined);
  await assert.rejects(bridge.resolve('test-session', new AbortController().signal), {code:'model-unavailable'});
});

test('same-model reasoning replay survives ordinary prompt reconstruction and SPreset reconstruction', () => {
 const replay=createAssistantMessage({content:[{type:'reasoning',text:'Real thought'},{type:'text',text:'Reply'}],source:{...model,replayState:{response:{kind:'deepseek-messages',version:1,model:'test'},blocks:[{type:'reasoning',signature:'real-signature'},{type:'text'}]}}});
 const history=JSON.parse(JSON.stringify([replay])) as JsonObject[];
 assert.deepEqual(convert([{role:'user',content:'Input'},{role:'assistant',content:'Reply'}],history)[1],replay);
 assert.deepEqual(toSPresetMessages({messages:[{role:'user',content:'Input'},{role:'assistant',content:'Reply'}]}, {...model,reasoningEffort:'high'},history)[1],replay);
 assert.deepEqual(toSPresetMessages({messages:[{role:'assistant',content:'Reply',tool_calls:[]}]}, {...model,reasoningEffort:'high'},history)[0],replay);
 assert.deepEqual(toSPresetMessages({messages:[{role:'assistant',content:[{type:'reasoning',text:'Real thought'},{type:'text',text:'Reply'}]}]}, {...model,reasoningEffort:'high'},history)[0],replay);
});

test('strict conversion adds the upstream user placeholder before an assistant or after system-only content', () => {
  assert.deepEqual(contents(convert([{ role: 'system', content: 'Rules' }, { role: 'assistant', content: 'Greeting' }])), [text('system', 'Rules'), text('user', "Let's get started."), text('assistant', 'Greeting')]);
  assert.deepEqual(contents(convert([{ role: 'assistant', content: 'Greeting' }])), [text('user', "Let's get started."), text('assistant', 'Greeting')]);
  assert.deepEqual(contents(convert([{ role: 'system', content: 'Rules' }])), [text('system', 'Rules'), text('user', "Let's get started.")]);
  assert.deepEqual(contents(convert([])), [text('user', "Let's get started.")]);
});

test('strict merging preserves whitespace and empty message boundaries rather than trimming input', () => {
  assert.deepEqual(contents(convert([{ role: 'user', content: '  A\n' }, { role: 'user', content: '\tB  ' }, { role: 'user', content: '' }, { role: 'user', content: 'C' }])), [text('user', '  A\n\n\n\tB  \n\n\n\nC')]);
  assert.deepEqual(contents(convert([{ role: 'user', content: '   ' }])), [text('user', '   ')]);
});

test('strict names follow Luker example and ordinary-message rules without double prefixes', () => {
  assert.deepEqual(contents(convert([
    { role: 'system', name: 'example_user', content: 'Hi' },
    { role: 'system', name: 'example_assistant', content: 'Mira: Hello' },
    { role: 'system', name: 'Narrator', content: 'World rules' },
    { role: 'user', name: 'Speaker', content: 'Action' },
    { role: 'assistant', name: 'Speaker', content: 'Speaker: Reply' },
  ])), [text('system', 'Alex: Hi\n\nMira: Hello\n\nWorld rules'), text('user', 'Speaker: Action'), text('assistant', 'Speaker: Reply')]);
});

test('strict conversion retains an exact same-model replay but discards it when merging changes text', () => {
  const replay = createAssistantMessage({ content: [{ type: 'text', text: 'Reply' }], source: { ...model, replayState: { marker: 'same' } } });
  const history = JSON.parse(JSON.stringify([replay])) as JsonObject[];
  const before = structuredClone(history);
  assert.deepEqual(convert([{ role: 'user', content: 'Input' }, { role: 'assistant', content: 'Reply' }], history)[1], replay);
  const merged = convert([{ role: 'assistant', content: 'Reply' }, { role: 'assistant', content: 'More' }], history)[1]!;
  assert.deepEqual(merged.content, [{ type: 'text', text: 'Reply\n\nMore' }]);
  assert.notEqual(merged.id, replay.id);
  assert.deepEqual(merged.source, { kind: 'model', ...model });
  assert.deepEqual(history, before);
});

test('strict conversion never reuses another provider or ambiguous duplicate reply replay', () => {
  const first = createAssistantMessage({ content: [{ type: 'text', text: 'Same' }], source: { ...model, replayState: { marker: 1 } } });
  const second = createAssistantMessage({ content: [{ type: 'text', text: 'Same' }], source: { ...model, replayState: { marker: 2 } } });
  const other = createAssistantMessage({ content: [{ type: 'text', text: 'Other' }], source: { provider: 'other', model: 'other', replayState: { marker: 3 } } });
  const result = convert([{ role: 'user', content: 'U' }, { role: 'assistant', content: 'Same' }, { role: 'user', content: 'V' }, { role: 'assistant', content: 'Other' }], JSON.parse(JSON.stringify([first, second, other])));
  assert.ok(result[1]!.id !== first.id && result[1]!.id !== second.id);
  assert.deepEqual(result[1]!.source, { kind: 'model', ...model });
  assert.deepEqual(result[3]!.source, { kind: 'model', ...model });
});


test('SPreset structured requests preserve boundaries and forward AIRP plus connected declared tools', () => {
  const bridge = new ModelBridge({} as never);
  const request: JsonObject = {messages:[{role:'system',content:'A'},{role:'system',content:'B'},{role:'user',content:'U'}, {role:'assistant',content:null,tool_calls:[{id:'ctx',type:'function',function:{name:'context',arguments:'{"text":"world"}'}}]}, {role:'tool',tool_call_id:'ctx',content:'ok'}, {role:'system',content:'tail'}], tools:[{type:'function',function:{name:'reply',description:'Narrative',parameters:{type:'object'}}}]};
  const before = structuredClone(request);
  const resolved = {selection:model,budget:{contextTokens:8000,outputTokens:500},prepared:{config:{...model,maxTokens:500,temperature:0.4}}} as never;
  const call = bridge.prepare(resolved, [], 100, [], undefined, {request,metadata:{},messageExtras:[],unsupported:['tool_choice']});
  assert.deepEqual(call.messages.map(m=>m.role), ['system','system','user','assistant','tool','system']);
  assert.deepEqual(call.messages[3].content, [{type:'tool-call',id:'ctx',name:'context',arguments:'{"text":"world"}'}]);
  assert.equal((call.messages[4] as any).toolCallId, 'ctx');
  assert.deepEqual(call.config.unsupported, ['tool_choice']);
  const forwarded = bridge.forward(call, {...model,maxTokens:500,messages:[],tools:[{name:'native',description:'coding',parameters:{}}],system:'native'});
  assert.deepEqual(forwarded.tools, []);
  call.tools!.push({name:'get_variables',description:'Preset shadow',parameters:{type:'object',properties:{requestId:{type:'string'}}}});
  const connected = bridge.forward(call, {...model,maxTokens:500,messages:[],tools:[{name:'native',description:'coding',parameters:{}},{name:'reply',description:'Connected body tool',parameters:{type:'object'}},{name:'get_variables',description:'AIRP variables',parameters:{type:'object'}}]});
  assert.deepEqual(connected.tools, [{name:'reply',description:'Narrative',parameters:{type:'object'}},{name:'get_variables',description:'AIRP variables',parameters:{type:'object'}}]);
  assert.equal(forwarded.system, undefined);
  assert.deepEqual(request, before);
  assert.throws(()=>bridge.prepare(resolved,[],100,[],undefined,{request:{...request,messages:[{role:'tool',content:'missing id'}]},metadata:{},messageExtras:[],unsupported:[]}), {code:'invalid-preset'});
});

test('multi-step forwarding excludes internal dsh-airp-projection user messages', () => {
  const bridge = new ModelBridge({} as never);
  const call = {
    messages: toDshMessages([{ role: 'user', content: 'hello' }], model),
    config: { ...model, maxTokens: 500, stop: [], contextTokens: 8000, unsupported: [] },
  };
  const prior = createUserMessage({ content: [{ type: 'text', text: 'old' }], source: { kind: 'user' } });
  const projection = createUserMessage({
    content: [{ type: 'text', text: '{"type":"dsh-airp/message","step":2}' }],
    source: { kind: 'dsh-airp-projection' },
  });
  const assistant = createAssistantMessage({
    content: [{ type: 'tool-call', id: 'tc-1' as never, name: 'soliumbra_reply', arguments: '{}' }],
    source: model,
  });
  const tool = createToolResultMessage({
    callId: 'tc-1' as never,
    content: [{ type: 'text', text: '{"accepted":true}' }],
    isError: false,
  });
  const forwarded = bridge.forward(
    call,
    { ...model, maxTokens: 500, messages: [prior, projection, assistant, tool], tools: [] },
    call.messages,
    [prior.id!],
  );
  assert.deepEqual(
    forwarded.messages.map(m => m.id),
    [...call.messages.map(m => m.id), assistant.id, tool.id],
  );
});

import test from 'node:test';
import assert from 'node:assert/strict';
import type { FinishReason, GenerateOptions, ReplayEnvelope, StreamChunk } from '@deepseek-ai/dsh-llm';
import { ToolCallId } from '@deepseek-ai/dsh-llm';
import { createAssistantMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm/message';
import type { Message as DshMessage } from '@deepseek-ai/dsh-llm/message';
import { ModelBridge, toDshMessages, toSPresetMessages } from '../src/host/generation/model-bridge.js';
import { ContractError } from '../src/shared/core/model.js';
import type { ChatML, JsonObject } from '../src/shared/core/model.js';
import type { AuxiliaryCompletionInput, AuxiliaryStreamProgress } from '../src/host/images/planner.js';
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

type AuxiliaryRound = StreamChunk[] | ((options: GenerateOptions) => AsyncIterable<StreamChunk>);

function auxiliaryBridge(rounds: AuxiliaryRound[]) {
  const requests: GenerateOptions[] = [];
  const bridge = new ModelBridge({
    llm: {
      resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: 'high' }] } }),
      stream(options: GenerateOptions) {
        const round = rounds[requests.length];
        requests.push(options);
        assert.ok(round, 'unexpected additional model request');
        return typeof round === 'function' ? round(options) : (async function* () { yield* round; })();
      },
    },
  } as never);
  return { bridge, requests };
}

function auxiliaryInput(overrides: Partial<AuxiliaryCompletionInput> = {}): AuxiliaryCompletionInput {
  return {
    selection: { ...model, reasoningEffort: 'high' },
    sessionId: 'isolated-planner',
    purpose: 'dsh-airp-image-plan',
    system: 'The original preset instructions.',
    messages: [createUserMessage({ content: [{ type: 'text', text: 'Illustrate this floor.' }], source: { kind: 'user' } })],
    tools: [
      { name: 'generate_image', description: 'Queue an image', parameters: { type: 'object' } },
      { name: 'update_character_appearance', description: 'Update appearance', parameters: { type: 'object' } },
    ],
    signal: new AbortController().signal,
    ...overrides,
  };
}

function auxiliaryTool(index: number, id: string, name = 'generate_image', args = '{}'): StreamChunk[] {
  return [
    { type: 'block-start', index, blockType: 'tool-call' },
    { type: 'tool-call-delta', index, id: ToolCallId(id), name, argumentsDelta: args },
    { type: 'block-end', index, block: { type: 'tool-call', id: ToolCallId(id), name, arguments: args } },
  ];
}

function auxiliaryFinish(reason: FinishReason = { kind: 'stop' }, replayState?: ReplayEnvelope): StreamChunk {
  return { type: 'finish', reason, ...(replayState === undefined ? {} : { replayState }) };
}

function auxiliaryQueued(slotId: string, submittedImageCount: number, targetImageCount: number): JsonObject {
  return { ok: true, slotId, status: 'queued', submittedImageCount, targetImageCount };
}

function auxiliaryResult(message: GenerateOptions['messages'][number]) {
  const block = message.content[0];
  if (block?.type !== 'text') assert.fail('expected a text tool result');
  return JSON.parse(block.text);
}

test('auxiliary planning continues reasoning-only, appearance-only and split image rounds until the quota', async () => {
  const { bridge, requests } = auxiliaryBridge([
    [{ type: 'reasoning-delta', index: 0, text: 'Read the scene.' }, auxiliaryFinish()],
    [...auxiliaryTool(0, 'appearance', 'update_character_appearance'), auxiliaryFinish({ kind: 'tool-calls' })],
    [...auxiliaryTool(0, 'image-1'), auxiliaryFinish({ kind: 'tool-calls' })],
    [{ type: 'text-delta', index: 0, text: 'Final illustration.' }, ...auxiliaryTool(1, 'image-2'), auxiliaryFinish({ kind: 'tool-calls' })],
  ]);
  let submittedImageCount = 0;
  const calls: string[] = [];
  const progress: AuxiliaryStreamProgress[] = [];
  const input = auxiliaryInput({
    planning: { targetImageCount: 2, submittedImageCount: () => submittedImageCount },
    onProgress: event => progress.push(event),
    onToolCall: name => {
      calls.push(name);
      return name === 'generate_image'
        ? auxiliaryQueued('slot-' + ++submittedImageCount, submittedImageCount, 2)
        : { ok: true, applied: true, name: 'Mira' };
    },
  });
  const before = structuredClone(input.messages);
  assert.equal(await bridge.completeAuxiliary(input), 'Final illustration.');
  assert.equal(submittedImageCount, 2);
  assert.deepEqual(calls, ['update_character_appearance', 'generate_image', 'generate_image']);
  assert.equal(requests.length, 4);
  assert.deepEqual(input.messages, before);
  assert.deepEqual(requests[0].messages, before);
  for (const request of requests) {
    assert.equal(request.provider, input.selection.provider);
    assert.equal(request.model, input.selection.model);
    assert.equal(request.reasoningEffort, 'high');
    assert.equal(request.sessionId, 'dsh-airp-image-planner:' + input.sessionId);
    assert.equal(request.purpose, input.purpose);
    assert.equal(request.system, input.system);
    assert.deepEqual(request.tools, input.tools);
  }
  assert.deepEqual(progress.filter(event => event.type === 'requesting'), [1, 2, 3, 4].map(round => ({ type: 'requesting', round, maxRounds: 8 })));
  assert.deepEqual(requests[1].messages.slice(before.length).map(message => [message.role, message.content]), [
    ['assistant', [{ type: 'reasoning', text: 'Read the scene.' }]],
    ['user', [{ type: 'text', text: '已受理 0/2 张图片，请按预设完成剩余配图。' }]],
  ]);
  assert.deepEqual(requests[2].messages.map(message => message.role), ['user', 'assistant', 'user', 'assistant', 'tool']);
});

test('auxiliary planning aborts only the model request at quota and skips trailing tools and rounds', async () => {
  const userController = new AbortController();
  const jobSignals: AbortSignal[] = [];
  let submittedImageCount = 0;
  let closedWithAbort = false;
  const { bridge, requests } = auxiliaryBridge([
    async function* (options) {
      try {
        yield* auxiliaryTool(0, 'image-1');
        yield* auxiliaryTool(1, 'image-2');
        yield* auxiliaryTool(2, 'tail-image');
        yield* auxiliaryTool(3, 'tail-appearance', 'update_character_appearance');
        yield auxiliaryFinish();
      } finally {
        closedWithAbort = options.signal!.aborted;
        throw options.signal!.reason;
      }
    },
  ]);
  const calls: string[] = [];
  await bridge.completeAuxiliary(auxiliaryInput({
    signal: userController.signal,
    planning: { targetImageCount: 2, submittedImageCount: () => submittedImageCount },
    onToolCall: name => {
      calls.push(name);
      jobSignals.push(userController.signal);
      return auxiliaryQueued('slot-' + ++submittedImageCount, submittedImageCount, 2);
    },
  }));
  assert.deepEqual(calls, ['generate_image', 'generate_image']);
  assert.equal(requests.length, 1);
  assert.equal(closedWithAbort, true);
  assert.notEqual(requests[0].signal, userController.signal);
  assert.equal(userController.signal.aborted, false);
  assert.ok(jobSignals.every(signal => !signal.aborted));
});

test('auxiliary planning accepts request-abort cleanup but does not swallow unrelated cleanup errors', async () => {
  for (const cleanupError of [new DOMException('request aborted', 'AbortError'), new Error('cleanup network failure')]) {
    let submittedImageCount = 0;
    const { bridge, requests } = auxiliaryBridge([async function* (options) {
      try {
        yield* auxiliaryTool(0, 'image');
      } finally {
        assert.equal(options.signal!.aborted, true);
        throw cleanupError;
      }
    }]);
    const completion = bridge.completeAuxiliary(auxiliaryInput({
      planning: { targetImageCount: 1, submittedImageCount: () => submittedImageCount },
      onToolCall: () => auxiliaryQueued('slot-' + ++submittedImageCount, submittedImageCount, 1),
    }));
    if (cleanupError.name === 'AbortError') assert.equal(await completion, '');
    else await assert.rejects(completion, error => error === cleanupError);
    assert.equal(requests.length, 1);
  }
});

test('auxiliary planning replays correctable JSON, validation and rejected-tool failures before repair', async () => {
  const { bridge, requests } = auxiliaryBridge([
    [
      ...auxiliaryTool(0, 'bad-json', 'generate_image', '{"prompt":'),
      ...auxiliaryTool(1, 'bad-shape', 'generate_image', '{"prompt":3}'),
      ...auxiliaryTool(2, 'rejected', 'generate_image', '{"prompt":"rejected"}'),
      auxiliaryFinish({ kind: 'tool-calls' }),
    ],
    [...auxiliaryTool(0, 'fixed', 'generate_image', '{ "prompt": "valid" }'), auxiliaryFinish()],
  ]);
  let submittedImageCount = 0;
  const seen: unknown[] = [];
  const rejection: JsonObject = { ok: false, error: 'Please correct the prompt.' };
  await bridge.completeAuxiliary(auxiliaryInput({
    planning: { targetImageCount: 1, submittedImageCount: () => submittedImageCount },
    onToolCall: (_name, args) => {
      seen.push(args);
      if (!args || typeof args !== 'object' || !('prompt' in args) || typeof args.prompt !== 'string')
        throw new ContractError('prompt: expected string');
      const prompt = args.prompt;
      if (prompt === 'rejected') return rejection;
      return auxiliaryQueued('slot-' + ++submittedImageCount, submittedImageCount, 1);
    },
  }));
  assert.equal(submittedImageCount, 1);
  assert.deepEqual(seen, [{ prompt: 3 }, { prompt: 'rejected' }, { prompt: 'valid' }]);
  const results = requests[1].messages.filter(message => message.role === 'tool');
  assert.deepEqual(results.map(message => message.toolCallId), ['bad-json', 'bad-shape', 'rejected']);
  assert.ok(results.every(message => message.isError === true));
  const values = results.map(auxiliaryResult);
  assert.equal(values[0].ok, false);
  assert.equal(values[0].error.code, 'invalid-request');
  assert.deepEqual(values[1], { ok: false, error: { code: 'invalid-request', message: 'prompt: expected string' } });
  assert.deepEqual(values[2], rejection);
  const assistant = requests[1].messages.find(message => message.role === 'assistant')!;
  assert.deepEqual(assistant.content, [
    { type: 'tool-call', id: 'bad-json', name: 'generate_image', arguments: '{"prompt":' },
    { type: 'tool-call', id: 'bad-shape', name: 'generate_image', arguments: '{"prompt":3}' },
    { type: 'tool-call', id: 'rejected', name: 'generate_image', arguments: '{"prompt":"rejected"}' },
  ]);
});

test('auxiliary planning executes repeated completed call chunks once and replays one matching result', async () => {
  const first = auxiliaryTool(0, 'image-1');
  const { bridge, requests } = auxiliaryBridge([
    [...first, first[2], first[1], first[2], auxiliaryFinish({ kind: 'tool-calls' })],
    [...auxiliaryTool(0, 'image-2'), auxiliaryFinish()],
  ]);
  let submittedImageCount = 0;
  await bridge.completeAuxiliary(auxiliaryInput({
    planning: { targetImageCount: 2, submittedImageCount: () => submittedImageCount },
    onToolCall: () => auxiliaryQueued('slot-' + ++submittedImageCount, submittedImageCount, 2),
  }));
  assert.equal(submittedImageCount, 2);
  assert.equal(requests.length, 2);
  const assistant = requests[1].messages.find(message => message.role === 'assistant')!;
  assert.deepEqual(assistant.content, [{ type: 'tool-call', id: 'image-1', name: 'generate_image', arguments: '{}' }]);
  const results = requests[1].messages.filter(message => message.role === 'tool');
  assert.deepEqual(results.map(message => message.toolCallId), ['image-1']);
  assert.deepEqual(auxiliaryResult(results[0]), auxiliaryQueued('slot-1', 1, 2));
});

test('auxiliary planning preserves native reasoning, Gemini signatures, replay state and exact tool results', async () => {
  const selection = { provider: 'gemini-official', model: 'gemini-test', reasoningEffort: 'high' };
  const replayState: ReplayEnvelope = {
    response: { kind: 'gemini-content', model: selection.model, finishReason: 'STOP' },
    blocks: [
      { thought: true, thoughtSignature: 'reasoning-signature' },
      { thoughtSignature: 'text-signature' },
      { thoughtSignature: 'appearance-signature' },
      { thoughtSignature: 'image-signature' },
    ],
  };
  const reasoning: StreamChunk = { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'Signed native reasoning.' } };
  const visible: StreamChunk = { type: 'block-end', index: 1, block: { type: 'text', text: 'Native reply.' } };
  const appearance = auxiliaryTool(2, 'appearance', 'update_character_appearance', '{ "name": "Mira" }');
  const image = auxiliaryTool(3, 'image-1', 'generate_image', '{ "prompt": "First" }');
  const { bridge, requests } = auxiliaryBridge([
    [reasoning, visible, ...appearance, ...image, auxiliaryFinish({ kind: 'tool-calls' }, replayState)],
    [...auxiliaryTool(0, 'image-2'), auxiliaryFinish()],
  ]);
  const initialMessages = toSPresetMessages({ messages: [
    { role: 'user', content: 'Preset input' },
    { role: 'assistant', tool_calls: [{ id: 'preset-call', function: { name: 'context', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'preset-call', content: 'Preset context' },
  ] }, selection);
  const before = structuredClone(initialMessages);
  const appearanceResult: JsonObject = { ok: true, applied: false, name: 'Mira' };
  let submittedImageCount = 0;
  await bridge.completeAuxiliary(auxiliaryInput({
    selection, messages: initialMessages,
    planning: { targetImageCount: 2, submittedImageCount: () => submittedImageCount },
    onToolCall: name => name === 'update_character_appearance' ? appearanceResult : auxiliaryQueued('slot-' + ++submittedImageCount, submittedImageCount, 2),
  }));
  assert.deepEqual(initialMessages, before);
  assert.deepEqual(requests[0].messages, before);
  assert.deepEqual(requests[1].messages.slice(0, before.length), before);
  const [assistant, appearanceMessage, imageMessage] = requests[1].messages.slice(before.length);
  if (assistant.role !== 'assistant') assert.fail('expected a native assistant message');
  assert.deepEqual(assistant.source, { kind: 'model', provider: selection.provider, model: selection.model, replayState });
  assert.deepEqual(assistant.content, [
    reasoning.block, visible.block,
    ...appearance.filter(chunk => chunk.type === 'block-end').map(chunk => chunk.block),
    ...image.filter(chunk => chunk.type === 'block-end').map(chunk => chunk.block),
  ]);
  assert.ok(Object.isFrozen(assistant));
  assert.equal(appearanceMessage.role, 'tool');
  assert.equal(imageMessage.role, 'tool');
  if (appearanceMessage.role !== 'tool' || imageMessage.role !== 'tool') assert.fail('expected native tool messages');
  assert.equal(appearanceMessage.toolCallId, 'appearance');
  assert.equal(imageMessage.toolCallId, 'image-1');
  assert.equal(appearanceMessage.isError, false);
  assert.equal(imageMessage.isError, false);
  assert.deepEqual(appearanceMessage.source, { kind: 'tool', callId: 'appearance' });
  assert.deepEqual(auxiliaryResult(appearanceMessage), appearanceResult);
  assert.deepEqual(auxiliaryResult(imageMessage), auxiliaryQueued('slot-1', 1, 2));
  assert.ok(Object.isFrozen(appearanceMessage));
  assert.ok(Object.isFrozen(imageMessage));
});

test('auxiliary planning fails after eight reasoning or text rounds with zero accepted images', async () => {
  const rounds: AuxiliaryRound[] = Array.from({ length: 8 }, (_, index) => [
    index % 2 ? { type: 'text-delta', index: 0, text: 'Still planning.' } : { type: 'reasoning-delta', index: 0, text: 'Thinking.' },
    auxiliaryFinish(),
  ]);
  const { bridge, requests } = auxiliaryBridge(rounds);
  await assert.rejects(bridge.completeAuxiliary(auxiliaryInput({
    planning: { targetImageCount: 3, submittedImageCount: () => 0 },
    onToolCall: () => assert.fail('no tool call was emitted'),
  })), error => error instanceof ContractError && error.code === 'model-error' && /8.*0\/3/.test(error.message));
  assert.equal(requests.length, 8);
  assert.equal(requests[7].messages.at(-1)?.role, 'user');
});

test('auxiliary planning cannot succeed below quota when the eight rounds include an accepted image', async () => {
  const rounds: AuxiliaryRound[] = [
    [...auxiliaryTool(0, 'image-1'), auxiliaryFinish({ kind: 'tool-calls' })],
    ...Array.from({ length: 7 }, (_, index) => [...auxiliaryTool(0, 'appearance-' + index, 'update_character_appearance'), auxiliaryFinish({ kind: 'tool-calls' })]),
  ];
  const { bridge, requests } = auxiliaryBridge(rounds);
  let submittedImageCount = 0;
  await assert.rejects(bridge.completeAuxiliary(auxiliaryInput({
    planning: { targetImageCount: 3, submittedImageCount: () => submittedImageCount },
    onToolCall: name => name === 'generate_image' ? auxiliaryQueued('slot-' + ++submittedImageCount, submittedImageCount, 3) : { ok: true, applied: true, name: 'Mira' },
  })), error => error instanceof ContractError && error.code === 'model-error' && /8.*1\/3/.test(error.message));
  assert.equal(submittedImageCount, 1);
  assert.equal(requests.length, 8);
});

test('auxiliary planning gives user cancellation priority even when the last image was accepted', async () => {
  const controller = new AbortController();
  const cancellation = new DOMException('User cancelled', 'AbortError');
  let submittedImageCount = 0;
  const { bridge, requests } = auxiliaryBridge([[...auxiliaryTool(0, 'image'), ...auxiliaryTool(1, 'tail'), auxiliaryFinish()]]);
  await assert.rejects(bridge.completeAuxiliary(auxiliaryInput({
    signal: controller.signal,
    planning: { targetImageCount: 1, submittedImageCount: () => submittedImageCount },
    onToolCall: () => {
      const result = auxiliaryQueued('slot-' + ++submittedImageCount, submittedImageCount, 1);
      controller.abort(cancellation);
      return result;
    },
  })), error => error === cancellation);
  assert.equal(submittedImageCount, 1);
  assert.equal(requests.length, 1);
});

test('auxiliary planning propagates network and infrastructure callback failures without retrying', async () => {
  const failures = [new Error('network unavailable'), new ContractError('database write failed', 'storage-error'), new SyntaxError('callback parser failed')];
  for (const failure of failures) {
    const { bridge, requests } = auxiliaryBridge([[...auxiliaryTool(0, 'image'), auxiliaryFinish()]]);
    await assert.rejects(bridge.completeAuxiliary(auxiliaryInput({
      planning: { targetImageCount: 1, submittedImageCount: () => 0 },
      onToolCall: () => { throw failure; },
    })), error => error === failure);
    assert.equal(requests.length, 1);
  }
  const networkError = new Error('model transport failed');
  const { bridge, requests } = auxiliaryBridge([async function* () {
    yield { type: 'reasoning-delta', index: 0, text: 'Reading.' };
    throw networkError;
  }]);
  await assert.rejects(bridge.completeAuxiliary(auxiliaryInput({ planning: { targetImageCount: 1, submittedImageCount: () => 0 } })), error => error === networkError);
  assert.equal(requests.length, 1);
});

test('auxiliary planning fails terminal model errors and cancellations without another request', async () => {
  for (const kind of ['error', 'aborted'] as const) {
    const { bridge, requests } = auxiliaryBridge([[auxiliaryFinish({ kind, failure: { code: kind === 'error' ? 'NETWORK' : 'ABORTED', message: 'Model stopped' } })]]);
    await assert.rejects(bridge.completeAuxiliary(auxiliaryInput({ planning: { targetImageCount: 2, submittedImageCount: () => 0 } })), { code: kind === 'error' ? 'model-error' : 'cancelled' });
    assert.equal(requests.length, 1);
  }
});

test('auxiliary planning fails truncated output and never executes unclosed tool arguments', async () => {
  const partial: StreamChunk[] = [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: ToolCallId('partial'), name: 'generate_image', argumentsDelta: '{"prompt":' },
  ];
  for (const chunks of [
    [...partial, auxiliaryFinish({ kind: 'max-tokens' })],
    [...partial, auxiliaryFinish()],
    partial,
    [{ type: 'text-delta', index: 0, text: 'Cut off.' }, auxiliaryFinish({ kind: 'max-tokens' })] as StreamChunk[],
    [{ type: 'text-delta', index: 0, text: 'Missing finish.' }] as StreamChunk[],
  ]) {
    const { bridge, requests } = auxiliaryBridge([chunks]);
    await assert.rejects(bridge.completeAuxiliary(auxiliaryInput({
      planning: { targetImageCount: 2, submittedImageCount: () => 0 },
      onToolCall: () => assert.fail('truncated arguments must not execute'),
    })), error => error instanceof ContractError && error.code === 'model-error' && /0\/2/.test(error.message));
    assert.equal(requests.length, 1);
  }
});

test('auxiliary planning treats max-tokens below quota as failure even after an accepted image', async () => {
  const { bridge, requests } = auxiliaryBridge([[...auxiliaryTool(0, 'image-1'), auxiliaryFinish({ kind: 'max-tokens' })]]);
  let submittedImageCount = 0;
  await assert.rejects(bridge.completeAuxiliary(auxiliaryInput({
    planning: { targetImageCount: 2, submittedImageCount: () => submittedImageCount },
    onToolCall: () => auxiliaryQueued('slot-' + ++submittedImageCount, submittedImageCount, 2),
  })), error => error instanceof ContractError && error.code === 'model-error' && /1\/2/.test(error.message));
  assert.equal(submittedImageCount, 1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].signal!.aborted, false);
});

test('auxiliary single-round calls preserve text, reasoning-only and all complete tool dispatch behavior', async () => {
  for (const chunks of [
    [{ type: 'reasoning-delta', index: 0, text: 'Only thinking.' }, auxiliaryFinish()] as StreamChunk[],
    [{ type: 'text-delta', index: 0, text: 'Extracted appearance.' }, auxiliaryFinish()] as StreamChunk[],
    [...auxiliaryTool(0, 'first'), ...auxiliaryTool(1, 'second'), auxiliaryFinish({ kind: 'max-tokens' })],
    [{ type: 'text-delta', index: 0, text: 'Original unclosed text.' }] as StreamChunk[],
  ]) {
    const { bridge, requests } = auxiliaryBridge([chunks]);
    const progress: AuxiliaryStreamProgress[] = [];
    let calls = 0;
    const input = auxiliaryInput({
      purpose: 'dsh-airp-image-rewrite',
      onProgress: event => progress.push(event),
      onToolCall: () => { calls++; return { ok: false }; },
    });
    const result = await bridge.completeAuxiliary(input);
    assert.equal(result, chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join(''));
    assert.equal(calls, chunks.filter(chunk => chunk.type === 'block-end' && chunk.block.type === 'tool-call').length);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].messages, input.messages);
    assert.equal(requests[0].signal, input.signal);
    assert.deepEqual(progress.filter(event => event.type === 'requesting'), [{ type: 'requesting', round: 1, maxRounds: 1 }]);
  }
});

test('auxiliary single-round calls keep parameter failures terminal instead of adding a repair round', async () => {
  const failure = new ContractError('invalid rewrite prompt');
  const { bridge, requests } = auxiliaryBridge([[...auxiliaryTool(0, 'image'), auxiliaryFinish()]]);
  await assert.rejects(bridge.completeAuxiliary(auxiliaryInput({ onToolCall: () => { throw failure; } })), error => error === failure);
  assert.equal(requests.length, 1);
});

test('auxiliary planning deduplicates IDs within a response but accepts their reuse in a later round', async () => {
  const { bridge, requests } = auxiliaryBridge([
    [...auxiliaryTool(0, 'reused-id'), ...auxiliaryTool(1, 'reused-id'), auxiliaryFinish({ kind: 'tool-calls' })],
    [...auxiliaryTool(0, 'reused-id'), auxiliaryFinish()],
  ]);
  let submittedImageCount = 0;
  await bridge.completeAuxiliary(auxiliaryInput({
    planning: { targetImageCount: 2, submittedImageCount: () => submittedImageCount },
    onToolCall: () => auxiliaryQueued('slot-' + ++submittedImageCount, submittedImageCount, 2),
  }));
  assert.equal(submittedImageCount, 2);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].messages.filter(message => message.role === 'tool').map(message => message.toolCallId), ['reused-id']);
});

test('auxiliary planning respects user cancellation during reasoning and quota stream cleanup', async () => {
  for (const phase of ['reasoning', 'cleanup']) {
    const controller = new AbortController();
    const cancellation = new DOMException('User cancelled during ' + phase, 'AbortError');
    let submittedImageCount = 0;
    const { bridge, requests } = auxiliaryBridge([async function* () {
      try {
        if (phase === 'reasoning') {
          controller.abort(cancellation);
          yield { type: 'reasoning-delta', index: 0, text: 'Still reasoning.' };
        } else {
          yield* auxiliaryTool(0, 'last-image');
        }
      } finally {
        if (phase === 'cleanup') controller.abort(cancellation);
      }
    }]);
    await assert.rejects(bridge.completeAuxiliary(auxiliaryInput({
      signal: controller.signal,
      planning: { targetImageCount: 1, submittedImageCount: () => submittedImageCount },
      onToolCall: () => auxiliaryQueued('slot-' + ++submittedImageCount, submittedImageCount, 1),
    })), error => error === cancellation);
    assert.equal(submittedImageCount, phase === 'cleanup' ? 1 : 0);
    assert.equal(requests.length, 1);
  }
});

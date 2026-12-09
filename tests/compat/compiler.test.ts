import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Tokenizer } from '@agnai/web-tokenizers';
import { compilePrompt, processMessage, renderMessages } from '../../src/compat/luker/compiler.js';
import { createEvaluationEnv, evaluateMacros } from '../../src/compat/luker/macros.js';
import { initializeTokenizer, countMessageTokens, countTextTokens, countingPrompt } from '../../src/compat/luker/tokenizer.js';
import { DEFAULT_PRESET } from '../../src/shared/preset/preset-default.js';
import type { CompileInput } from '../../src/shared/core/compat.js';
import { validateCompileInput } from '../../src/shared/core/compat.js';
import { imageTaskMacros } from '../../src/shared/images/tool-schema.js';
import type { Asset, AssetKind, JsonObject, RegexRule, ResourceSnapshot } from '../../src/shared/core/model.js';

before(async () => {
  const data = await readFile(new URL('../../assets/tokenizers/deepseek.json', import.meta.url));
  await initializeTokenizer(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
});
const stamp = { nowMs: 1704067200000, randomSeed: 'compiler-consumer' };
function asset(kind: AssetKind, data: JsonObject, suffix: string): Asset {
  return { id: `00000000-0000-4000-8000-${suffix.padStart(12, '0')}`, revision: 1, kind, name: String(data.name ?? kind), image: null, contentHash: '', data, bindings: { primaryWorldbookId: null, auxiliaryWorldbookIds: [], personaWorldbookId: null, selectedOrder: null, unresolved: [] } };
}
function input(): CompileInput {
  return {
    sessionId: '00000000-0000-4000-8000-000000000090', messages: [{ id: '00000000-0000-4000-8000-000000000010', role: 'user', speaker: 'Iyana', text: 'Breakwater', legacyExtra: {} }],
    metadata: { title: 'Harbor', worldbookIds: [], legacy: {} },
    state: { values: {}, worldInfoTiming: {} }, globals: {},
    character: asset('character', { spec: 'chara_card_v3', spec_version: '3.0', data: { name: 'Mira', description: '港口守望者', personality: '', scenario: '', mes_example: '', extensions: {} } }, '1'),
    persona: asset('persona', { name: 'Iyana', description: 'Iyana is a sailor.', position: 0, depth: 2, role: 0 }, '2'),
    preset: asset('preset', structuredClone(DEFAULT_PRESET), '3'), worldbooks: [],
    settings: { contentHash: '', revision: 1, data: { worldInfo: { depth: 2, budgetPercent: 25, budgetCap: 0, recursive: false, maxRecursion: 0, minActivations: 0, minActivationsDepthMax: 0, caseSensitive: false, matchWholeWords: false, useGroupScoring: false, characterStrategy: 0, includeNames: false, overflowAlert: false }, globalWorldbookIds: [], characterWorldbookIds: {}, defaultPersonaId: null, defaultPresetId: null, allowCharacterRegex: false, allowPresetRegex: false, globalRegex: [], authorsNote: { text: '', interval: 1, depth: 4, role: 'system', position: 'replace' }, powerUser: {}, customStoppingStrings: '', customStoppingStringsMacro: true } },
    action: 'normal', budget: { contextTokens: 4095, outputTokens: 300 }, view: { isMobile: false, firstDisplayedMessageId: null, inputText: 'Breakwater' },
  };
}
function resources(value: CompileInput): ResourceSnapshot {
  return { character: value.character, persona: value.persona, preset: value.preset, worldbooks: value.worldbooks, settings: value.settings };
}
function compile(value: CompileInput) { return compilePrompt(value, createEvaluationEnv(stamp, value.state, value.globals)); }
function setPrompts(value: CompileInput, prompts: JsonObject[], order = prompts.map(prompt => ({ identifier: prompt.identifier, enabled: true }))) {
  value.preset.data.prompts = prompts;
  value.preset.data.prompt_order = [{ character_id: 100001, order }];
  value.preset.data.new_chat_prompt = '';
}
function rule(changes: Partial<RegexRule>): RegexRule {
  return { id: 'rule', scriptName: 'rule', findRegex: '/blue/g', replaceString: 'cyan', trimStrings: [], placement: [1, 2], disabled: false, markdownOnly: false, promptOnly: false, runOnEdit: false, substituteRegex: 0, minDepth: null, maxDepth: null, pluginOnly: false, extensions: {}, ...changes };
}

for (const task of ['background-plan', 'rewrite-slot', 'foreground'] as const) test(`ordinary image macros expose ${task} data without evaluating injected text`, async () => {
  const value = input();
  value.imageMacros = imageTaskMacros({ task, backend: 'nai', targetImageCount: 5, instruction: '  Focus {{setvar::instructionLeak::yes}}  ' });
  const existingSlot = { prompt: 'silver hair', negative: 'fog', characters: [{ name: 'Mira', prompt: 'silver hair' }] };
  if (task !== 'foreground') value.imageTargetStory = { task, text: 'DROP\n\nblue harbor {{setvar::storyLeak::yes}}', ...(task === 'rewrite-slot' ? { slot: existingSlot } : {}) };
  value.settings.data.globalRegex = [rule({ findRegex: 'DROP', replaceString: '', placement: [2], promptOnly: true }), rule({ promptOnly: true })];
  setPrompts(value, [
    { identifier: 'my-mode', role: 'system', content: '{{char}}: {{task}}/{{backend}}/{{targetImageCount}}/{{supportsCharacters}}/{{supportsNegative}}' },
    { identifier: 'my-story', role: 'user', content: 'STORY={{story}};RAW={{rawStory}}' },
    { identifier: 'my-edit', role: 'user', content: '{{#isRewrite}}PROMPT={{prompt}};NEG={{negative}};CHARS={{characters}};SLOT={{slot}}{{/isRewrite}}{{^isRewrite}}not-rewriting{{/isRewrite}}' },
    { identifier: 'my-instruction', role: 'system', content: '{{#instruction}}{{instruction}}{{/instruction}}{{#supportsNegative}}{{setvar::wrongBranch::yes}}{{/supportsNegative}}' },
  ]);
  const result = await compile(value);
  const processed = task === 'foreground' ? '' : '\n\ncyan harbor {{setvar::storyLeak::yes}}';
  const story = task === 'background-plan' ? 'cyan harbor {{setvar::storyLeak::yes}}⟦P1⟧' : processed;
  assert.deepEqual(result.chatml, [
    { role: 'system', content: `Mira: ${task}/nai/${task === 'background-plan' ? 5 : 1}/true/false` },
    { role: 'user', content: `STORY=${story};RAW=${processed}` },
    { role: 'user', content: task === 'rewrite-slot' ? `PROMPT=silver hair;NEG=fog;CHARS=${JSON.stringify(existingSlot.characters)};SLOT=${JSON.stringify(existingSlot)}` : 'not-rewriting' },
    { role: 'system', content: 'Focus {{setvar::instructionLeak::yes}}' },
  ]);
  assert.deepEqual(result.nextState.values, {});
  if (task !== 'foreground') assert.equal(result.imageTargetStory, processed);
});

test('ordinary image macro conditions stay silent when image generation is disabled', async () => {
  const value = input();
  setPrompts(value, [
    { identifier: 'plain', role: 'system', content: '{{char}} {{#task}}image {{targetImageCount}}{{/task}}{{#isForeground}}{{setvar::disabledLeak::yes}}{{/isForeground}}{{^isForeground}}ordinary chat{{/isForeground}}' },
  ]);
  const result = await compile(value);
  assert.deepEqual(result.chatml, [{ role: 'system', content: 'Mira ordinary chat' }]);
  assert.deepEqual(result.nextState.values, {});
});

test('default 100001 order includes persona, canonical character and immutable inputs', async () => {
  const value = input(), original = structuredClone(value);
  const result = await compile(value);
  assert.deepEqual(result.chatml.map(message => message.content), ["Write Mira's next reply in a fictional chat between Mira and Iyana.", 'Iyana is a sailor.', '港口守望者', '[Start a new Chat]', 'Breakwater']);
  assert.deepEqual(value, original);
  assert.deepEqual(await compile(value), result);
});
test('disabled and forbidden overrides do not execute character instructions', async () => {
  const value = input();
  (value.character.data.data as JsonObject).system_prompt = '{{setvar::overridden::yes}}override';
  setPrompts(value, [{ identifier: 'main', role: 'system', content: 'Original', forbid_overrides: true }, { identifier: 'chatHistory', marker: true }]);
  let result = await compile(value);
  assert.equal(result.chatml[0].content, 'Original');
  assert.equal(result.nextState.values.overridden, undefined);
  (value.preset.data.prompts as JsonObject[])[0].forbid_overrides = false;
  (value.preset.data.prompt_order as JsonObject[])[0].order = [{ identifier: 'main', enabled: false }, { identifier: 'chatHistory', enabled: true }];
  result = await compile(value);
  assert.deepEqual(result.chatml.map(message => message.content), ['Breakwater']);
  assert.equal(result.nextState.values.overridden, undefined);
});
test('original is expanded only for the enabled overridden node', async () => {
  const value = input();
  (value.character.data.data as JsonObject).system_prompt = '{{original}} + override';
  setPrompts(value, [{ identifier: 'main', role: 'system', content: 'base {{char}}' }, { identifier: 'chatHistory', marker: true }]);
  assert.equal((await compile(value)).chatml[0].content, 'base Mira + override');
});
test('ambiguous orders and duplicate identifiers remain unsendable until selected/repaired', async () => {
  const value = input();
  value.preset.data.prompt_order = [{ character_id: 7, order: [{ identifier: 'main', enabled: true }] }, { character_id: 8, order: [{ identifier: 'personaDescription', enabled: true }] }];
  await assert.rejects(compile(value), { code: 'invalid-preset' });
  value.preset.bindings.selectedOrder = 1;
  assert.deepEqual((await compile(value)).chatml.map(message => message.content), ['Iyana is a sailor.']);
  (value.preset.data.prompts as JsonObject[]).push({ identifier: 'main', role: 'system', content: 'duplicate' });
  await assert.rejects(compile(value), { code: 'invalid-preset' });
});
test('attachment indices target original role turns before depth insertions', async () => {
  const value = input();
  value.messages.push({ id: '00000000-0000-4000-8000-000000000011', role: 'assistant', speaker: 'Mira', text: 'Answer', legacyExtra: {} }, { id: '00000000-0000-4000-8000-000000000012', role: 'user', speaker: 'Iyana', text: 'Newest', legacyExtra: {} });
  setPrompts(value, [
    { identifier: 'chatHistory', marker: true },
    { identifier: 'first', role: 'system', content: 'FIRST', injection_position: 2, attach_role: 'user', attach_index: 0, attach_side: 'start' },
    { identifier: 'last', role: 'system', content: 'LAST', injection_position: 2, attach_role: 'user', attach_index: -1, attach_side: 'end' },
    { identifier: 'depth', role: 'system', content: 'DEPTH', injection_position: 1, injection_depth: 1 },
  ]);
  assert.deepEqual((await compile(value)).chatml.map(message => message.content), ['FIRST\n\nBreakwater', 'Answer', 'DEPTH', 'Newest\n\nLAST']);
});
test('depth roles/orders are stable and sparse depths clamp without losing anchors', async () => {
  const value = input();
  setPrompts(value, [{ identifier: 'chatHistory', marker: true }, ...[
    ['asst', 'assistant', 100], ['sys', 'system', 100], ['user', 'user', 100], ['high', 'system', 200],
  ].map(([identifier, role, injection_order]) => ({ identifier, role, content: identifier, injection_order, injection_position: 1, injection_depth: 9999 }))]);
  assert.deepEqual((await compile(value)).chatml.map(message => message.content), ['high', 'sys', 'user', 'asst', 'Breakwater']);
});
test('WI wrappers surround only first/last entry and outlets exist before templates', async () => {
  const value = input();
  const book = asset('worldbook', { entries: {
    a: { uid: 0, key: ['Breakwater'], content: 'harbor-code=blue', position: 0, order: 100 },
    b: { uid: 1, constant: true, content: 'second', position: 0, order: 90 },
    c: { uid: 2, constant: true, content: 'outlet-value', position: 7, outletName: 'signals', order: 80 },
  } }, '4');
  value.worldbooks = [book]; value.settings.data.globalWorldbookIds = [book.id]; value.preset.data.wi_format = '<lore>{0}</lore>';
  setPrompts(value, [{ identifier: 'worldInfoBefore', marker: true }, { identifier: 'main', role: 'system', content: '{{outlet::signals}}' }, { identifier: 'chatHistory', marker: true }]);
  const contents = (await compile(value)).chatml.map(message => message.content);
  assert.equal(contents.filter(text => text.includes('<lore>')).length, 1);
  assert.equal(contents.filter(text => text.includes('</lore>')).length, 1);
  assert.ok(contents.includes('outlet-value'));
  assert.ok(contents.some(text => text.includes('harbor-code=blue')));
});
test('disabled WI positions do not commit entry macro effects', async () => {
  const value = input();
  const book = asset('worldbook', { entries: { a: { uid: 0, constant: true, content: '{{setglobalvar::hidden::1}}hidden', position: 0, order: 100 } } }, '4');
  value.worldbooks = [book]; value.settings.data.globalWorldbookIds = [book.id];
  setPrompts(value, [{ identifier: 'chatHistory', marker: true }]);
  const result = await compile(value);
  assert.equal(result.nextGlobals.hidden, undefined);
  assert.deepEqual(result.chatml.map(message => message.content), ['Breakwater']);
});
test('fixed prompt overflow is an explicit error, optional rejected text cannot change variables', async () => {
  const value = input();
  value.budget = { contextTokens: 60, outputTokens: 10 };
  setPrompts(value, [{ identifier: 'main', role: 'system', content: 'large '.repeat(200) }]);
  await assert.rejects(compile(value), { code: 'context-overflow' });
  setPrompts(value, [{ identifier: 'main', role: 'system', content: 'Required' }, { identifier: 'optional', role: 'system', system_prompt: false, content: '{{setvar::bad::yes}}' + 'large '.repeat(200) }]);
  const result = await compile(value);
  assert.deepEqual(result.chatml.map(message => message.content), ['Required']);
  assert.equal(result.nextState.values.bad, undefined);
});
test('pin examples changes whole-message retention without changing preset order', async () => {
  const value = input();
  const historyText = 'current history '.repeat(15), exampleText = 'old example '.repeat(15);
  value.messages[0].text = historyText;
  (value.character.data.data as JsonObject).mes_example = `<START>\nMira: ${exampleText}`;
  value.preset.data.new_example_chat_prompt = '';
  setPrompts(value, [{ identifier: 'dialogueExamples', marker: true }, { identifier: 'chatHistory', marker: true }]);
  const capacity = Math.max(countMessageTokens({ role: 'user', content: historyText }), countMessageTokens({ role: 'system', name: 'example_assistant', content: exampleText.trim() })) + 14;
  value.budget = { contextTokens: capacity, outputTokens: 10 };
  let result = await compile(value);
  assert.deepEqual(result.chatml.map(message => message.content), [historyText]);
  value.settings.data.powerUser.pin_examples = true;
  result = await compile(value);
  assert.deepEqual(result.chatml.map(message => message.content), [exampleText.trim()]);
});
test('processing owns macro effects, edits and displays never reapply the message macros', async () => {
  const value = input();
  value.settings.data.globalRegex = [rule({ markdownOnly: true }), rule({ id: 'edit', findRegex: '/blue/g', replaceString: 'edited{{setvar::discard::yes}}', runOnEdit: true })];
  const accepted = await processMessage({ text: 'A {{setvar::test::4}}{{getvar::test}} B {{setvar::test::2}}{{getvar::test}} C', role: 'user', mode: 'accept', state: value.state, globals: value.globals, resources: resources(value), view: value.view }, createEvaluationEnv(stamp, value.state, value.globals));
  assert.equal(accepted.text, 'A 4 B 2 C');
  const edited = await processMessage({ text: 'blue{{setvar::body::bad}}', role: 'user', mode: 'edit', state: accepted.nextState, globals: {}, resources: resources(value), view: value.view }, createEvaluationEnv(stamp, accepted.nextState, {}));
  assert.equal(edited.text, 'edited{{setvar::body::bad}}'); assert.equal(edited.nextState.values.discard, undefined); assert.equal(edited.nextState.values.body, undefined);
  value.messages[0].text = 'blue{{setvar::historical::bad}}';
  const display = await renderMessages({ messages: value.messages, state: value.state, globals: {}, resources: resources(value), view: value.view }, createEvaluationEnv(stamp, value.state, {}));
  assert.equal(display[0].text, 'cyan{{setvar::historical::bad}}'); assert.equal(value.messages[0].text, 'blue{{setvar::historical::bad}}');
  const compiled = await compile(value); assert.ok(compiled.chatml.some(message => message.content === value.messages[0].text)); assert.equal(compiled.nextState.values.historical, undefined);
});
test('display skips variable bindings for inapplicable rules and preserves canonical text and reasoning', async () => {
  const value = input();
  value.messages[0].depth = 3;
  value.messages[0].text = 'blue {{getvar::historical}}';
  value.messages[0].legacyExtra.reasoning = 'blue';
  value.settings.data.globalRegex = [
    rule({ markdownOnly: true, disabled: true }),
    rule({ promptOnly: true }),
    rule({ markdownOnly: true, placement: [2] }),
    rule({ markdownOnly: true, placement: [1], minDepth: 4 }),
    rule({ markdownOnly: true, placement: [6], maxDepth: 2 }),
  ];
  value.preset.data.extensions = { regex_scripts: [rule({ markdownOnly: true, placement: [1, 6] })] };
  const env = createEvaluationEnv(stamp, value.state, value.globals);
  let bindings = 0;
  env.bindVariables = () => { bindings++; };
  const display = { messages: value.messages, state: value.state, globals: value.globals, resources: resources(value), view: value.view };
  assert.deepEqual(await renderMessages(display, env), [{ messageId: value.messages[0].id, text: 'blue {{getvar::historical}}', reasoning: 'blue' }]);
  assert.equal(bindings, 0);
  value.settings.data.globalRegex.push(rule({ markdownOnly: true, placement: [6], minDepth: 3, maxDepth: 3 }));
  assert.deepEqual(await renderMessages(display, env), [{ messageId: value.messages[0].id, text: 'blue {{getvar::historical}}', reasoning: 'cyan' }]);
  assert.equal(bindings, 1);
});
test('imported model budgets and stopping macros cannot override the host request', async () => {
  const value = input();
  const expected = await compile(value);
  value.preset.data.openai_max_context = 1;
  value.preset.data.openai_max_tokens = 999999;
  value.settings.data.customStoppingStrings = JSON.stringify(['{{incvar::stops}}END']);
  value.settings.data.customStoppingStringsMacro = true;
  const result = await compile(value);
  assert.deepEqual(result.chatml, expected.chatml);
  assert.deepEqual(result.tokenCounts, expected.tokenCounts);
  assert.equal(result.nextState.values.stops, undefined);
});
test('prompt history forks only for applicable rules and keeps their effects local to the row', async () => {
  const value = input();
  setPrompts(value, [{ identifier: 'chatHistory', marker: true }]);
  value.settings.data.globalRegex = [rule({ markdownOnly: true }), rule({ promptOnly: true, placement: [2] })];
  const measure = async () => {
    const env = createEvaluationEnv(stamp, value.state, value.globals);
    let bindings = 0;
    env.bindVariables = () => { bindings++; };
    return { result: await compilePrompt(value, env), bindings };
  };
  const baseline = await measure();
  const first = value.messages[0];
  value.messages = Array.from({length: 20}, () => ({ ...first, id: crypto.randomUUID(), text: 'bl\rue' }));
  assert.equal((await measure()).bindings, baseline.bindings);
  value.messages.at(-1)!.text = 'blue';
  value.settings.data.globalRegex.push(rule({ promptOnly: true, placement: [1], maxDepth: 0, replaceString: '{{setvar::tint::green}}cyan' }),
    rule({ promptOnly: true, placement: [1], maxDepth: 0, findRegex: '/cyan/g', replaceString: '{{getvar::tint}}' }));
  const active = await measure();
  assert.equal(active.bindings, baseline.bindings + 1);
  assert.deepEqual(active.result.chatml.map(message => message.content), [...Array(19).fill('blue'), 'green']);
  assert.deepEqual(active.result.nextState.values, {});
  assert.deepEqual(active.result.warnings, []);
});
test('uncapped output survives worker validation and keeps context overflow checks', async () => {
  const value = input();
  value.budget.outputTokens = 0;
  assert.deepEqual(validateCompileInput(value).budget, value.budget);
  const result = await compile(value);
  assert.equal(result.tokenCounts.output, 0);
  assert.equal(result.tokenCounts.remaining, value.budget.contextTokens - Number(result.tokenCounts.prompt));
  value.budget.contextTokens = 10;
  await assert.rejects(compile(value), {code:'context-overflow'});
});
test('native macro separators and object loops retain their meaning', () => {
  const value = input(), env = createEvaluationEnv(stamp, value.state, value.globals);
  const context = { resources: resources(value), messages: value.messages, view: value.view, warnings: [], sessionId: value.sessionId };
  assert.equal(evaluateMacros('{{reverse:abc::def}}', context, env), 'fed::cba');
  assert.equal(evaluateMacros('{{each::{"alice":{"hp":50},"bob":{"hp":30}}}}{{loop_key}}@{{loop_value::hp}};{{/each}}', context, env), 'alice@50;bob@30;');
});
test('tokenizer uses native browser single-item conversion and adjustment', () => {
  for (const text of ['港口守望者', 'The breakwater is blue.', 'const answer = 42;\nconsole.log(answer)']) {
    const message = { role: 'assistant' as const, content: text };
    assert.equal(countMessageTokens(message), countTextTokens(`\n\nHuman: ${text}`) - 3);
  }
  assert.equal(countingPrompt([{ role: 'system', content: 'A' }, { role: 'user', content: 'B' }, { role: 'assistant', content: 'C' }]), '\n\nHuman: A\n\nFirst message: B\n\nAssistant: C');
});
test('budget, final validation and history accounting encode each unchanged input once per compile', async context => {
  const value = input(), encode = context.mock.method(Tokenizer.prototype, 'encode');
  setPrompts(value, [{ identifier: 'chatHistory', marker: true }]);
  value.messages[0].text = '港口，旧稿';
  const calls = (content: string) => encode.mock.calls.filter(call => call.arguments[0] === `\n\nHuman: ${content}`).length;
  const first = await compile(value);
  assert.equal(calls('港口，旧稿'), 1);
  assert.equal(first.tokenCounts.prompt, Number(first.tokenCounts.history) + 3);
  value.messages[0].text += '，新版本';
  await compile(value);
  assert.equal(calls('港口，旧稿，新版本'), 1);
  value.messages[0].text = '港口，旧稿';
  assert.deepEqual(await compile(value), first);
  assert.equal(calls('港口，旧稿'), 2);
});

test('display failures return unchanged canonical text and a warning', async () => {
  const value = input();
  value.settings.data.globalRegex = [rule({ markdownOnly: true, findRegex: '/[/g' })];
  value.messages[0].text = 'blue';
  const result = await renderMessages({ messages: value.messages, state: value.state, globals: {}, resources: resources(value), view: value.view }, createEvaluationEnv(stamp, value.state, {}));
  assert.equal(result[0].text, 'blue');
  assert.ok(result[0].warnings?.some(warning => warning.includes('rule')));
});
test('malformed legacy regex sources remain row warnings and preserve raw reasoning', async () => {
  const value = input();
  value.preset.data.prompts = [{ identifier: 'SPresetSettings', content: '{invalid' }];
  value.messages[0].legacyExtra.reasoning = 'raw';
  const result = await renderMessages({ messages: value.messages, state: value.state, globals: {}, resources: resources(value), view: value.view }, createEvaluationEnv(stamp, value.state, {}));
  assert.equal(result[0].text, value.messages[0].text);
  assert.equal(result[0].reasoning, 'raw');
  assert.match(result[0].warnings?.[0] ?? '', /SPresetSettings/);
});
test('global and character author notes work without a main prompt', async () => {
  const value = input();
  value.settings.data.authorsNote = { text: 'GLOBAL NOTE', interval: 1, depth: 1, role: 'system', position: 'before' };
  (value.character.data.data as JsonObject).extensions = { author_note: { useChara: true, prompt: 'CARD NOTE' } };
  setPrompts(value, [{ identifier: 'main', role: 'system', content: '{{setvar::disabled::yes}}MAIN' }, { identifier: 'chatHistory', marker: true }], [{ identifier: 'main', enabled: false }, { identifier: 'chatHistory', enabled: true }]);
  const result = await compile(value);
  assert.deepEqual(result.chatml.map(message => message.content), ['CARD NOTE\nGLOBAL NOTE', 'Breakwater']);
  assert.equal(result.nextState.values.disabled, undefined);
});
test('accepted escaped macros stay literal in later requests and displays', async () => {
  const value = input();
  const processed = await processMessage({ text: '\\{{setvar::never::yes}}', role: 'user', mode: 'accept', state: value.state, globals: {}, resources: resources(value), view: value.view }, createEvaluationEnv(stamp, value.state, {}));
  assert.equal(processed.text, '{{setvar::never::yes}}');
  value.messages[0].text = processed.text;
  const result = await compile(value);
  assert.ok(result.chatml.some(message => message.content === '{{setvar::never::yes}}'));
  assert.equal(result.nextState.values.never, undefined);
});
test('regeneration excludes only the final assistant and normal retains all history', async () => {
  const value = input();
  setPrompts(value, [{ identifier: 'chatHistory', marker: true }]);
  value.messages.push({ id: '00000000-0000-4000-8000-000000000011', role: 'assistant', speaker: 'Mira', text: 'first assistant', legacyExtra: {} }, { id: '00000000-0000-4000-8000-000000000012', role: 'assistant', speaker: 'Mira', text: 'second assistant', legacyExtra: {} });
  value.action = 'regenerate';
  assert.deepEqual((await compile(value)).chatml.map(message => message.content), ['Breakwater', 'first assistant']);
  value.action = 'normal';
  assert.deepEqual((await compile(value)).chatml.map(message => message.content), ['Breakwater', 'first assistant', 'second assistant']);
});
test('compiler rejects removed executable actions even when historical preset fields exist', async () => {
  const value = input();
  value.preset.data.continue_nudge_prompt = '{{setvar::obsolete::continue}}';
  value.preset.data.impersonation_prompt = '{{setvar::obsolete::impersonate}}';
  for (const action of ['swipe', 'continue', 'impersonate']) {
    await assert.rejects(compile({ ...value, action } as unknown as CompileInput), { code: 'invalid-request' });
  }
  assert.deepEqual(value.state.values, {});
});

test('regex permissions and pipeline order are global then preset then character', async () => {
  const value = input();
  value.settings.data.globalRegex = [rule({ findRegex: '/blue/g', replaceString: 'global' })];
  value.preset.data.extensions = { regex_scripts: [rule({ findRegex: '/global/g', replaceString: 'preset' }) as unknown as JsonObject] };
  (value.character.data.data as JsonObject).extensions = { regex_scripts: [rule({ findRegex: '/preset/g', replaceString: 'character' }) as unknown as JsonObject] };
  const process = () => processMessage({ text: 'blue', role: 'user', mode: 'accept', resources: resources(value), state: value.state, globals: {}, view: value.view }, createEvaluationEnv(stamp, value.state, {}));
  assert.equal((await process()).text, 'global');
  value.settings.data.allowPresetRegex = true;
  assert.equal((await process()).text, 'preset');
  value.settings.data.allowCharacterRegex = true;
  assert.equal((await process()).text, 'character');
});
test('Tavern display and prompt flags still apply when legacy pluginOnly is also selected', async () => {
 const value = input(); value.messages[0].text = 'blue';
 value.settings.data.globalRegex = [rule({ pluginOnly: true, markdownOnly: true, promptOnly: true })];
 const result = await compile(value);
 assert.equal(result.chatml.at(-1)?.content, 'cyan');
 const displayed = await renderMessages({ messages: value.messages, resources: resources(value), state: value.state, globals: {}, view: value.view }, createEvaluationEnv(stamp, value.state, {}));
 assert.equal(displayed[0].text, 'cyan'); assert.equal(value.messages[0].text, 'blue');
});
test('one invalid display rule does not discard replacements from valid later rules', async () => {
 const value = input(); value.messages[0].text = 'blue';
 value.settings.data.globalRegex = [rule({ findRegex: '/[/g', markdownOnly: true }), rule({ id: 'valid', markdownOnly: true })];
 const displayed = await renderMessages({ messages: value.messages, resources: resources(value), state: value.state, globals: {}, view: value.view }, createEvaluationEnv(stamp, value.state, {}));
 assert.equal(displayed[0].text, 'cyan'); assert.equal(displayed[0].warnings?.length, 1);
});
test('Tavern captures, match macro and trimming alter captured text rather than the whole replacement', async () => {
 const value = input(); value.settings.data.globalRegex = [rule({ findRegex: '/(?<body>!blue!)/g', replaceString: '!{{$0}}!/$<body>/{{match}}', trimStrings: ['!'] })];
 const result = await processMessage({ text: '!blue!', role: 'assistant', mode: 'accept', resources: resources(value), state: value.state, globals: {}, view: value.view }, createEvaluationEnv(stamp, value.state, {}));
 assert.equal(result.text, '!{{blue}}!/blue/blue');
});
test('reasoning placement can replace accepted reasoning without touching the reply body', async () => {
 const value = input(); value.settings.data.globalRegex = [rule({ placement: [6] })];
 const processed = await processMessage({ text: 'blue reply', reasoning: 'blue thought', role: 'assistant', mode: 'accept', resources: resources(value), state: value.state, globals: {}, view: value.view }, createEvaluationEnv(stamp, value.state, {}));
 assert.equal(processed.text, 'blue reply'); assert.equal(processed.reasoning, 'cyan thought');
});
test('regex escaped macro substitution affects only macro output, with capture trimming', async () => {
  const value = input();
  (value.character.data.data as JsonObject).name = 'M.ira';
  value.settings.data.globalRegex = [rule({ findRegex: '/^{{char}}:(?<body>.*)$/g', substituteRegex: 2, replaceString: '[$<body>]', trimStrings: ['!'] })];
  const process = (text: string) => processMessage({ text, role: 'user', mode: 'accept', resources: resources(value), state: value.state, globals: {}, view: value.view }, createEvaluationEnv(stamp, value.state, {}));
  assert.equal((await process('M.ira:!hello!')).text, '[hello]');
  assert.equal((await process('MZira:!hello!')).text, 'MZira:!hello!');
});
test('regex prompt/display depth filters never change the stored variant', async () => {
  const value = input();
  value.messages[0].text = 'blue';
  value.messages.push({ id: '00000000-0000-4000-8000-000000000011', role: 'assistant', speaker: 'Mira', text: 'blue', legacyExtra: {} });
  value.settings.data.globalRegex = [rule({ promptOnly: true, minDepth: 1, maxDepth: 1 })];
  const result = await compile(value);
  assert.deepEqual(result.chatml.slice(-2).map(message => message.content), ['cyan', 'blue']);
  assert.deepEqual(value.messages.map(message => message.text), ['blue', 'blue']);
});

test('original inside an unselected lazy branch does not initialize variables', async () => {
  const value = input();
  (value.character.data.data as JsonObject).system_prompt = '{{if false}}{{original}}{{else}}chosen{{/if}}';
  setPrompts(value, [{ identifier: 'main', role: 'system', content: '{{setvar::unselectedOriginal::yes}}base' }]);
  const result = await compile(value);
  assert.deepEqual(result.chatml.map(message => message.content), ['chosen']);
  assert.equal(result.nextState.values.unselectedOriginal, undefined);
});

test('acceptance uses real prior history and the global author note without replay', async () => {
  const value = input();
  value.settings.data.authorsNote = { text: 'storm warning', interval: 1, depth: 4, role: 'system', position: 'replace' };
  const result = await processMessage({ text: '{{lastUserMessage}} / {{authorsNote}}', role: 'assistant', mode: 'accept', resources: resources(value), state: value.state, globals: {}, view: value.view, sessionId: value.sessionId, messages: value.messages, metadata: value.metadata }, createEvaluationEnv(stamp, value.state, {}));
  assert.equal(result.text, 'Breakwater / storm warning');
  assert.deepEqual(result.nextState.values, {});
});

test('dynamicMarkers expand verbatim in order, stay silent when omitted, and worldInfoScanText triggers worldbook without altering chatHistory', async () => {
  const value = input();
  const book = asset('worldbook', {
    name: 'DynamicBook',
    entries: {
      '0': { uid: 0, comment: 'Storm', key: ['thunder'], keysecondary: ['lantern'], selective: true, selectiveLogic: 0, constant: false, position: 7, outletName: 'scene_tags', content: 'stormy_sky, wet_cloak' },
      '1': { uid: 1, comment: 'Miss', key: ['desert'], keysecondary: [], selective: false, constant: false, position: 7, outletName: 'scene_tags', content: 'sand_dunes' },
    },
  }, '9');
  value.preset.bindings.auxiliaryWorldbookIds = [book.id];
  value.worldbooks = [book];
  setPrompts(value, [
    { identifier: 'rules', role: 'system', content: 'OUTLET={{outlet::scene_tags}}' },
    { identifier: 'imageAppearances', name: '角色形象档案', role: 'user', marker: true },
    { identifier: 'chatHistory', marker: true },
    { identifier: 'imageTargetStory', name: '目标剧情正文', role: 'user', marker: true },
  ]);
  // Feature off: no dynamicMarkers supplied -> no injected text and no spurious unknown-marker warnings.
  const disabled = await compile(value);
  assert.deepEqual(disabled.chatml.map(message => message.content), ['OUTLET=', 'Breakwater']);
  assert.deepEqual(disabled.warnings, []);

  // Feature on: dynamicMarkers expand verbatim (no macro evaluation inside them) and worldInfoScanText triggers keyword + AND worldbook entries.
  value.dynamicMarkers = {
    imageAppearances: 'Mira: {{char}} silver hair',
    imageTargetStory: 'Thunder shakes the lantern.⟦P1⟧',
  };
  value.worldInfoScanText = ['Thunder shakes the lantern.'];
  assert.ok(validateCompileInput(value));
  const enabled = await compile(value);
  assert.deepEqual(enabled.chatml.map(message => message.content), [
    'OUTLET=stormy_sky, wet_cloak',
    'Mira: {{char}} silver hair',
    'Breakwater',
    'Thunder shakes the lantern.⟦P1⟧',
  ]);
  assert.deepEqual(enabled.warnings, []);
});

test('dynamic marker source roles select prompt regexes without changing output roles or other markers', async () => {
  const value = input();
  value.messages = [];
  value.dynamicMarkers = { imageAppearances: 'blue {{char}}', imageTargetStory: 'blue {{char}}⟦P2⟧' };
  value.dynamicMarkerRoles = { imageTargetStory: 'assistant' };
  value.settings.data.globalRegex = [
    rule({ id: 'assistant', findRegex: 'blue', replaceString: 'cyan', placement: [2], promptOnly: true, minDepth: 0, maxDepth: 0 }),
    rule({ id: 'user', findRegex: 'cyan', replaceString: 'WRONG_USER_RULE', placement: [1], promptOnly: true }),
    rule({ id: 'display', findRegex: 'cyan', replaceString: 'WRONG_DISPLAY_RULE', placement: [2], markdownOnly: true }),
  ];
  setPrompts(value, [
    { identifier: 'imageAppearances', role: 'user', marker: true },
    { identifier: 'imageTargetStory', role: 'user', marker: true },
  ]);
  assert.ok(validateCompileInput(value));
  const result = await compile(value);
  assert.deepEqual(result.chatml, [
    { role: 'user', content: 'blue {{char}}' },
    { role: 'user', content: 'cyan {{char}}⟦P2⟧' },
  ]);
});

test('regexPreset overrides preset regex rules for history and world info, and null disables preset regexes', async () => {
  const value = input();
  value.settings.data.allowPresetRegex = true;
  const book = asset('worldbook', { entries: { '0': { uid: 0, constant: true, position: 0, order: 100, content: 'LORE_IMG LORE_GLOBAL' } } }, '9');
  value.worldbooks = [book];
  value.settings.data.globalWorldbookIds = [book.id];
  value.messages = [{ ...value.messages[0], role: 'assistant', speaker: 'Mira', text: 'HIST_IMG HIST_GLOBAL' }];
  value.preset.data.extensions = {
    regex_scripts: [
      { id: 'img-hist', findRegex: 'HIST_IMG', replaceString: 'BAD_IMG_HIST', placement: [2], promptOnly: true },
      { id: 'img-wi', findRegex: 'LORE_IMG', replaceString: 'BAD_IMG_WI', placement: [5], promptOnly: true },
    ],
  };
  const globalPreset = asset('preset', {
    ...structuredClone(DEFAULT_PRESET),
    extensions: {
      regex_scripts: [
        { id: 'glob-hist', findRegex: 'HIST_GLOBAL', replaceString: 'OK_GLOBAL_HIST', placement: [2], promptOnly: true },
        { id: 'glob-wi', findRegex: 'LORE_GLOBAL', replaceString: 'OK_GLOBAL_WI', placement: [5], promptOnly: true },
      ],
    },
  }, 'a');
  setPrompts(value, [
    { identifier: 'worldInfoBefore', marker: true },
    { identifier: 'chatHistory', marker: true },
  ]);
  value.regexPreset = globalPreset;
  assert.ok(validateCompileInput(value));
  const withOverride = await compile(value);
  assert.deepEqual(withOverride.chatml.map(message => message.content), ['LORE_IMG OK_GLOBAL_WI', 'HIST_IMG OK_GLOBAL_HIST']);

  value.regexPreset = null;
  assert.ok(validateCompileInput(value));
  const withNull = await compile(value);
  assert.deepEqual(withNull.chatml.map(message => message.content), ['LORE_IMG LORE_GLOBAL', 'HIST_IMG HIST_GLOBAL']);
});

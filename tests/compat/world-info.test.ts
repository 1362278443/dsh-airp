import test from 'node:test';
import assert from 'node:assert/strict';
import type { Asset, AssetKind, JsonObject } from '../../src/shared/core/model.js';
import type { CompileInput } from '../../src/shared/core/compat.js';
import { createEvaluationEnv } from '../../src/compat/luker/macros.js';
import type { MacroContext } from '../../src/compat/luker/macros.js';
import { evaluateWorldInfo } from '../../src/compat/luker/world-info.js';

function fixture(rows: JsonObject[], text = 'dragon red') {
  const asset = (kind: AssetKind): Asset => ({ id: kind, kind, name: kind, revision: 1, image: null, contentHash: '', data: {}, bindings: { primaryWorldbookId: null, auxiliaryWorldbookIds: [], personaWorldbookId: null, selectedOrder: null, unresolved: [] } });
  const book = asset('worldbook');
  book.data.entries = rows.map((row, uid) => ({ uid, order: 100 - uid, key: ['dragon'], content: `entry-${uid}`, ...row }));
  const compile: CompileInput = {
    sessionId: 'session', character: asset('character'), persona: null, preset: asset('preset'), worldbooks: [book],
    metadata: { title: '', worldbookIds: [], legacy: {} },
    state: { values: {}, worldInfoTiming: {} }, globals: {}, messages: [{ id: 'm1', role: 'user', speaker: 'Reader', text, legacyExtra: {} }],
    settings: { contentHash: '', revision: 1, data: { worldInfo: { depth: 2, budgetPercent: 100, budgetCap: 0, recursive: false, maxRecursion: 0, minActivations: 0, minActivationsDepthMax: 0, caseSensitive: false, matchWholeWords: false, useGroupScoring: false, characterStrategy: 1, includeNames: false, overflowAlert: false }, globalWorldbookIds: [book.id], characterWorldbookIds: {}, defaultPersonaId: null, defaultPresetId: null, allowCharacterRegex: false, allowPresetRegex: false, globalRegex: [], authorsNote: { text: '', interval: 1, depth: 4, role: 'system', position: 'after' }, powerUser: {}, customStoppingStrings: '', customStoppingStringsMacro: false } },
    action: 'normal', budget: { contextTokens: 1000, outputTokens: 0 }, view: { isMobile: false, firstDisplayedMessageId: null, inputText: '' },
  };
  const env = createEvaluationEnv({ nowMs: 0, randomSeed: 'wi-tests' }, compile.state, {});
  const context: MacroContext = { resources: compile, messages: compile.messages, metadata: compile.metadata, sessionId: compile.sessionId, view: compile.view, warnings: [] };
  const input = { compile, context, scanFields: {} as Record<string, string>, contextTokens: 1000, countTokens: (value: string) => value.length, enabledPositions: undefined as readonly number[] | undefined };
  return { compile, env, context, input, run: () => evaluateWorldInfo(input, env) };
}

test('preset-only inherited books remain in generation without session attachment', () => {
 const f = fixture([{ constant: true, content: 'preset lore' }]);
 f.compile.settings.data.globalWorldbookIds = [];
 f.compile.preset.bindings.auxiliaryWorldbookIds = ['worldbook'];
 assert.deepEqual(f.run().insertions.map(entry => entry.content), ['preset lore']);
});

test('all four selective logics preserve primary gating', () => {
  const f = fixture([0, 1, 2, 3].map(selectiveLogic => ({ selective: true, selectiveLogic, keysecondary: ['red', 'blue'] })));
  assert.deepEqual(f.run().insertions.map(x => x.entryId).sort(), ['worldbook.0', 'worldbook.1']);
  f.compile.messages[0]!.text = 'dragon red blue';
  assert.deepEqual(f.run().insertions.map(x => x.entryId).sort(), ['worldbook.0', 'worldbook.3']);
  f.compile.messages[0]!.text = 'dragon';
  assert.deepEqual(f.run().insertions.map(x => x.entryId).sort(), ['worldbook.1', 'worldbook.2']);
  f.compile.messages[0]!.text = 'red blue';
  assert.deepEqual(f.run().insertions, []);
});

test('recursive bodies execute once and excluded entries do not join recursion', () => {
  const f = fixture([{ content: '{{incvar::seen}}signal' }, { key: ['signal'], content: 'child', delayUntilRecursion: true }, { key: ['signal'], content: 'excluded', excludeRecursion: true }]);
  f.compile.settings.data.worldInfo.recursive = true;
  assert.deepEqual(f.run().insertions.map(x => x.entryId).sort(), ['worldbook.0', 'worldbook.1']);
  assert.equal(f.env.state.values.seen, 1);
});

test('prevent recursion, delayed levels, and minimum activation depth remain distinct', () => {
  const f = fixture([{ content: 'signal', preventRecursion: true }, { key: ['signal'], content: 'child' }]);
  f.compile.settings.data.worldInfo.recursive = true;
  assert.deepEqual(f.run().insertions.map(x => x.entryId), ['worldbook.0']);
  const delayed = fixture([{ constant: true, delayUntilRecursion: 1 }, { constant: true, delayUntilRecursion: 3 }]);
  assert.deepEqual(delayed.run().insertions.map(x => x.entryId).sort(), ['worldbook.0', 'worldbook.1']);
  const deep = fixture([{ key: ['old'], content: 'found' }], 'new');
  deep.compile.messages.unshift({ id: 'older', role: 'user', speaker: 'Reader', text: 'old', legacyExtra: {} });
  deep.compile.settings.data.worldInfo.depth = 1;
  deep.compile.settings.data.worldInfo.minActivations = 1;
  assert.equal(deep.run().insertions[0]?.content, 'found');
});

test('equal budget is full, rejected bodies do not commit, and ignoreBudget bypasses cap', () => {
  const f = fixture([{ content: '{{setvar::rejected::yes}}abcd' }, { content: '{{setvar::accepted::yes}}free', ignoreBudget: true }]);
  f.compile.settings.data.worldInfo.budgetCap = 5;
  f.compile.settings.data.worldInfo.overflowAlert = true;
  const result = f.run();
  assert.deepEqual(result.insertions.map(x => x.entryId), ['worldbook.1']);
  assert.equal(f.env.state.values.rejected, undefined);
  assert.equal(f.env.state.values.accepted, 'yes');
  assert.ok(result.activated.some(entry => entry.entryId === 'worldbook.0' && entry.reason === 'budget-overflow'));
  assert.ok(result.warnings.some(warning => warning.includes('budget')));
});

test('scoring precedes group override, which precedes probability without fallback', () => {
  const f = fixture([{ group: 'g', key: ['dragon', 'red'], useGroupScoring: true }, { group: 'g', groupOverride: true, useGroupScoring: true }]);
  assert.deepEqual(f.run().insertions.map(x => x.entryId), ['worldbook.0']);
  const probability = fixture([{ group: 'g', groupOverride: true, useProbability: true, probability: -1 }, { group: 'g' }]);
  assert.deepEqual(probability.run().insertions, []);
  const weighted = fixture([{ group: 'g', groupWeight: 0 }, { group: 'g', groupWeight: 100 }]);
  assert.deepEqual(weighted.run().insertions.map(x => x.entryId), ['worldbook.1']);
});

test('timers use message count, repeat preparations do not refresh and changed fingerprints invalidate', () => {
  const f = fixture([{ sticky: 2, cooldown: 2, content: 'timed' }]);
  assert.equal(f.run().insertions[0]?.content, 'timed');
  const timing = structuredClone(f.env.state.worldInfoTiming);
  f.compile.messages[0]!.text = 'no key';
  assert.equal(f.run().insertions[0]?.content, 'timed');
  assert.deepEqual(f.env.state.worldInfoTiming, timing);
  f.compile.messages.push({ id: 'm2', role: 'assistant', speaker: 'character', text: 'none', legacyExtra: {} });
  assert.equal(f.run().insertions[0]?.content, 'timed');
  f.compile.messages.push({ id: 'm3', role: 'user', speaker: 'Reader', text: 'dragon', legacyExtra: {} });
  assert.deepEqual(f.run().insertions, []);
  f.compile.messages.push({ id: 'm4', role: 'assistant', speaker: 'character', text: 'dragon', legacyExtra: {} });
  assert.deepEqual(f.run().insertions, []);
  f.compile.messages.push({ id: 'm5', role: 'user', speaker: 'Reader', text: 'dragon', legacyExtra: {} });
  assert.equal(f.run().insertions[0]?.content, 'timed');
  const rows = f.compile.worldbooks[0]!.data.entries as JsonObject[];
  rows[0]!.content = 'changed'; f.compile.messages.forEach(m => { m.text = 'none'; });
  assert.deepEqual(f.run().insertions, []);
  const delay = fixture([{ constant: true, delay: 2 }]);
  assert.deepEqual(delay.run().insertions, []);
  delay.compile.messages.push({ id: 'next', role: 'assistant', speaker: '', text: '', legacyExtra: {} });
  assert.equal(delay.run().insertions[0]?.entryId, 'worldbook.0');
});

test('all insertion positions retain depth role outlet and reverse order; disabled sinks discard effects', () => {
  const f = fixture(Array.from({ length: 8 }, (_, position) => ({ constant: true, position, depth: 7, role: 2, outletName: 'side', content: `p${position}` })));
  assert.deepEqual(f.run().insertions.map(x => [x.position, x.depth, x.role, x.outlet]), [7, 6, 5, 4, 3, 2, 1, 0].map(position => [position, 7, 'assistant', 'side']));
  const disabled = fixture([{ constant: true, position: 2, content: '{{setvar::bad::yes}}note' }]);
  disabled.input.enabledPositions = [0, 1, 4, 5, 6, 7];
  const result = disabled.run();
  assert.deepEqual(result.insertions, []);
  assert.equal(disabled.env.state.values.bad, undefined);
  assert.equal(result.activated[0]?.reason, 'disabled-position');
});

test('regex keys override casing; prepared fields and accepted history are not re-evaluated', () => {
  const f = fixture([{ key: ['/DRAGON/i'], caseSensitive: true, matchWholeWords: true }, { key: ['secret'], matchScenario: true }, { key: ['{{setvar::bad::yes}}dragon'] }]);
  f.input.scanFields.scenario = '{{setvar::scanned::yes}}secret';
  f.compile.messages[0]!.text += '{{setvar::history::bad}}';
  assert.deepEqual(f.run().insertions.map(x => x.entryId).sort(), ['worldbook.0', 'worldbook.1', 'worldbook.2']);
  assert.equal(f.env.state.values.bad, undefined);
  assert.equal(f.env.state.values.scanned, undefined);
  assert.equal(f.env.state.values.history, undefined);
});

test('global duplicate ownership does not duplicate chat/persona/character book entries', () => {
  const f = fixture([{ constant: true }]);
  f.compile.metadata.worldbookIds = ['worldbook', 'worldbook'];
  f.compile.character.bindings.primaryWorldbookId = 'worldbook';
  const result = f.run();
  assert.deepEqual(result.insertions.map(x => x.entryId), ['worldbook.0']);
  assert.equal(result.activated.find(x => x.activated)?.source, 'global');
});

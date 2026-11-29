import test from 'node:test';
import assert from 'node:assert/strict';
import { importRegexRules, appendRegexRules, moveRegexRule, reorderRegexRules, characterRegexes, writeCharacterRegexes } from '../src/shared/resources/regex-management.js';
import { presetRegexes, writePresetRegexes } from '../src/shared/preset/preset-edit.js';
import { validateRegexRule } from '../src/shared/core/model.js';
import type { JsonObject } from '../src/shared/core/model.js';

const rule = { id: 'a', scriptName: '捕获', findRegex: '/(hello)/g', replaceString: '[$1]', vendor: { retained: 42 } };
test('Tavern rule imports accept single, array and wrapped sources, retaining vendor data', () => {
 for (const input of [rule, [rule], { regex: [rule] }, { regex_scripts: [rule] }, { format: 'airp-regex-v1', sources: [{ kind: 'global', name: '全局', rules: [rule] }] }]) {
  assert.deepEqual(importRegexRules(input).map(row => row.vendor), [{ retained: 42 }]);
 }
 assert.throws(() => importRegexRules({ scriptName: 'not a regex' }));
 assert.throws(() => importRegexRules([rule, null]));
});
test('adding colliding IDs and moving rules preserve order and unknown fields', () => {
 const appended = appendRegexRules([rule], [rule, { ...rule, id: 'b' }]);
 assert.equal(appended.length, 3); assert.equal(appended[0].id, 'a'); assert.notEqual(appended[1].id, 'a'); assert.equal(appended[2].id, 'b');
 const sources = [{ kind: 'global' as const, id: 'global', name: '全局', revision: 1, rules: [rule, { ...rule, id: 'b' }] }, { kind: 'preset' as const, id: 'preset', name: '预设', revision: 1, rules: [rule] }];
 const moved = moveRegexRule(sources, 'global', 0, 'preset');
 assert.deepEqual(moved[0].rules.map(row => row.id), ['b']); assert.equal(moved[1].rules.length, 2); assert.notEqual(moved[1].rules[1].id, 'a'); assert.deepEqual(moved[1].rules[1].vendor, { retained: 42 });
 assert.deepEqual(sources[0].rules.map(row => row.id), ['a', 'b']);
 assert.deepEqual(reorderRegexRules(appended, 2, 0).map(row => row.id), ['b', 'a', appended[1].id]);
});
test('source writes preserve card fields and ordinary presets do not acquire SPreset', () => {
 const card: JsonObject = { spec: 'chara_card_v3', data: { name: 'Mira', description: 'keep', extensions: { vendor: true, regex_scripts: [rule] } } };
 const next = writeCharacterRegexes(card, []);
 assert.equal((next.data as JsonObject).description, 'keep'); assert.equal(((next.data as JsonObject).extensions as JsonObject).vendor, true); assert.equal(characterRegexes(next).length, 0); assert.equal(characterRegexes(card).length, 1);
 const preset = writePresetRegexes({ prompts: [], extensions: { vendor: true } }, [rule]);
 assert.deepEqual(presetRegexes(preset), [rule]); assert.equal((preset.extensions as JsonObject).SPreset, undefined);
});
test('global rule validation accepts Tavern depth -1 and preserves unknown keys', () => {
 const imported = importRegexRules({ ...rule, minDepth: -1, maxDepth: -1 })[0];
 const parsed = validateRegexRule(imported);
 assert.equal(parsed.minDepth, -1); assert.equal(parsed.maxDepth, -1); assert.deepEqual((parsed as unknown as JsonObject).vendor, { retained: 42 });
});

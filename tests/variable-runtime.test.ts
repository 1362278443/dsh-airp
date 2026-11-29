import test from 'node:test';
import assert from 'node:assert/strict';
import { diffVariableState, applyVariableStatePatch } from '../src/shared/variables/variable-runtime.js';
import { toMvuPacket, fromMvuPacket } from '../src/shared/mvu/mvu-packet.js';
import { validateLocalState, validateVariableRuntimeState } from '../src/shared/core/model.js';

test('local execution consumes separated business values and MVU state', () => {
 const state = { values: { hp: 80, stat_data: { bond: 5 }, display_data: 'native business' }, mvu: { schema: { type: 'object' }, display_data: { bond: '4->5' }, initialized_lorebooks: { Book: [] } }, worldInfoTiming: {} };
 assert.deepEqual(validateLocalState(state), state);
 assert.throws(() => validateLocalState({ variables: { hp: 80, stat_data: { bond: 5 }, display_data: {} }, worldInfoTiming: {} }));
});

test('original MVU API projection retains auxiliary data without mixing internal state', () => {
 const packet = { hp: 80, stat_data: { bond: 5 }, schema: { type: 'object' }, display_data: null, initialized_lorebooks: { Book: [] } };
 const state = fromMvuPacket(packet);
 assert.deepEqual(state.values, { hp: 80, stat_data: { bond: 5 } });
 assert.deepEqual(state.mvu, { schema: { type: 'object' }, display_data: null, initialized_lorebooks: { Book: [] } });
 assert.deepEqual(toMvuPacket(state), packet);
 assert.equal(Object.hasOwn(state.values, 'display_data'), false);
 assert.equal(Object.hasOwn(state.mvu!, 'delta_data'), false);
});

test('native fields with auxiliary names remain business variables in the new state', () => {
 const values = { schema: 'business', display_data: 3, delta_data: false, initialized_lorebooks: ['own'], stat_data: { own: 1 } };
 assert.deepEqual(validateVariableRuntimeState({ values }), { values });
 const baseline = { values, mvu: { display_data: { own: '0->1' } } };
 const restored = fromMvuPacket(toMvuPacket(baseline), baseline);
 assert.deepEqual(restored.values, values);
 assert.deepEqual(restored.mvu, baseline.mvu);
});

test('untouched projected native metadata names do not create auxiliary state', () => {
 const baseline = { values: { schema: 7, delta_data: { native: true } }, mvu: { display_data: {} } };
 assert.deepEqual(fromMvuPacket(structuredClone(toMvuPacket(baseline)), baseline), baseline);
 const changed = { ...toMvuPacket(baseline), schema: { type: 'object' } };
 const result = fromMvuPacket(changed, baseline);
 assert.equal(result.values.schema, 7);
 assert.deepEqual(result.mvu?.schema, { type: 'object' });
});

test('confirmed deltas include derived fields and metadata while sharing untouched branches', () => {
 const bag = { items: ['key'] }, before = { values: { hp: 20, status: 'healthy', bag }, mvu: { display_data: { hp: '10->20' } }, revision: 1 };
 const after = { values: { hp: 0, status: 'defeated', bag }, mvu: { display_data: { hp: '20->0' } }, revision: 2 };
 const delta = diffVariableState(before, after), applied = applyVariableStatePatch(before, delta);
 assert.deepEqual(delta, [{ op: 'set', path: ['values', 'hp'], value: 0 }, { op: 'set', path: ['values', 'status'], value: 'defeated' }, { op: 'set', path: ['mvu', 'display_data', 'hp'], value: '20->0' }]);
 assert.deepEqual(applied.values, after.values);
 assert.deepEqual(applied.mvu, after.mvu);
 assert.equal(applied.values.bag, bag);
 assert.equal(before.values.hp, 20);
 assert.equal(before.mvu.display_data.hp, '10->20');
});

test('state patch handles array replacement, deleted metadata and literal prototype keys', () => {
 const before = { values: { bag: ['a', 'b'], ['__proto__']: { kept: true } }, mvu: { schema: { type: 'object' } } };
 const after = { values: { bag: ['b'], ['__proto__']: { kept: false } } };
 const applied = applyVariableStatePatch(before, diffVariableState(before, after));
 assert.deepEqual(applied, after);
 assert.deepEqual(before.values.bag, ['a', 'b']);
 assert.equal(before.values.__proto__.kept, true);
 assert.equal(Object.getPrototypeOf(applied.values), Object.prototype);
 assert.throws(() => applyVariableStatePatch(before, [{ op: 'remove', path: ['values'] }]));
});

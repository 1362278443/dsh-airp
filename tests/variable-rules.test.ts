import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { compileVariableDefinition } from '../src/host/variables/schema.js';
import { evaluateVariableItem, testVariableRules, replaceVariableValues } from '../src/host/variables/rule-runtime.js';
import type { JsonObject } from '../src/shared/core/model.js';
import type { VariableDefinition, VariableValuesEvaluation } from '../src/shared/variables/variables.js';

// Exercise the exact browser-compatible realm artifact embedded by tsdown.
(globalThis as any).__AIRP_VARIABLE_REALM__ = buildSync({ entryPoints: [fileURLToPath(new URL('../src/host/variables/realm-entry.ts', import.meta.url))], bundle: true, write: false, format: 'iife', globalName: 'AIRPVariableRealm', platform: 'browser', target: 'es2024' }).outputFiles[0].text;
const base: VariableDefinition = { formatVersion: 1, schema: { type: 'object', properties: { 角色: { type: 'object', properties: { 姓名: { type: 'string', readOnly: true }, 好感度: { type: 'integer', minimum: 0, maximum: 100 }, 地点: { type: ['string', 'null'], minLength: 1 } }, required: ['姓名', '好感度', '地点'], additionalProperties: false } }, required: ['角色'], additionalProperties: false }, initialValues: { 角色: { 姓名: '小明', 好感度: 20, 地点: '车站' } } };
const prepare = (rulesSource?: string) => compileVariableDefinition({ ...base, ...(rulesSource === undefined ? {} : { rulesSource }) });
const state = (result: VariableValuesEvaluation) => { assert.equal(result.ok, true, JSON.stringify(result)); if (!result.ok) throw Error('unreachable'); return result.state.values; };
const clamp = 'registerVariableRules(z.object({}).passthrough().transform(s => { s.角色.好感度 = Math.min(100, s.角色.好感度); return s; }));';

test('a failing schema item preserves successful prefix and permits the next item', () => {
 const definition = prepare(); let values = base.initialValues;
 values = state(evaluateVariableItem({ definition, state: { values }, actor: 'model', operation: { op: 'add', path: '角色.好感度', value: 5 } }));
 const bad = evaluateVariableItem({ definition, state: { values }, actor: 'model', operation: { op: 'replace', path: '角色.地点', value: 42 } });
 assert.equal(bad.ok, false); if (!bad.ok) assert.equal(bad.error.code, 'schema');
 assert.ok(!('state' in bad));
 values = state(evaluateVariableItem({ definition, state: { values }, actor: 'model', operation: { op: 'add', path: '角色.好感度', value: 2 } }));
 assert.deepEqual(values, { 角色: { 姓名: '小明', 好感度: 27, 地点: '车站' } });
 assert.equal((base.initialValues.角色 as any).好感度, 20);
});

test('model permissions cover direct edits and parent replacements while users may edit readOnly', () => {
 const definition = prepare();
 for (const operation of [{ op: 'replace', path: '角色.姓名', value: '其他' }, { op: 'replace', path: '角色', value: { 姓名: '其他', 好感度: 20, 地点: '车站' } }, { op: 'remove', path: '角色' }] as const) {
  const result = evaluateVariableItem({ definition, state: { values: base.initialValues }, actor: 'model', operation });
  assert.equal(result.ok, false); if (!result.ok) assert.equal(result.error.code, 'permission');
 }
 assert.equal((state(evaluateVariableItem({ definition, state: { values: base.initialValues }, actor: 'user', operation: { op: 'replace', path: '角色.姓名', value: '新名字' } })).角色 as any).姓名, '新名字');
 assert.equal((state(evaluateVariableItem({ definition, state: { values: base.initialValues }, actor: 'model', operation: { op: 'replace', path: '角色', value: { 姓名: '小明', 好感度: 21, 地点: '车站' } } })).角色 as any).好感度, 21);
});

test('permission denial precedes rules and author-derived readOnly output is accepted', () => {
 const operation = { op: 'replace', path: '角色.姓名', value: '其他' } as const;
 const bad = evaluateVariableItem({ definition: prepare('throw Error("must not run")'), state: { values: base.initialValues }, actor: 'model', operation });
 assert.equal(bad.ok, false); if (!bad.ok) assert.equal(bad.error.code, 'permission');
 const values = state(evaluateVariableItem({ definition: prepare('registerVariableRules(z.any().transform(s => { s.角色.姓名="规则计算"; return s; }));'), state: { values: base.initialValues }, actor: 'model', operation: { op: 'add', path: '角色.好感度', value: 1 } }));
 assert.equal((values.角色 as any).姓名, '规则计算');
});

test('Zod correction runs before final schema and returned receipts show computed values', () => {
 const result = evaluateVariableItem({ definition: prepare(clamp), state: { values: base.initialValues }, actor: 'user', operation: { op: 'replace', path: '角色.好感度', value: 120 }, index: 3 });
 assert.equal((state(result).角色 as any).好感度, 100);
 if (result.ok) assert.deepEqual(result.receipt, { index: 3, path: '角色.好感度', value: 100 });
});

test('illegal rule-derived fields roll back only that item', () => {
 const definition = prepare('registerVariableRules(z.any().transform(s => { if(s.角色.好感度>25) s.illegal=true; return s; }));');
 const values = state(evaluateVariableItem({ definition, state: { values: base.initialValues }, actor: 'model', operation: { op: 'add', path: '角色.好感度', value: 5 } }));
 const failed = evaluateVariableItem({ definition, state: { values }, actor: 'model', operation: { op: 'add', path: '角色.好感度', value: 2 } });
 assert.equal(failed.ok, false); if (!failed.ok) assert.equal(failed.error.code, 'schema');
 assert.deepEqual(values, { 角色: { 姓名: '小明', 好感度: 25, 地点: '车站' } });
});

test('both registration entries transform only their documented target', () => {
 const schema = { type: 'object', properties: { stat_data: { type: 'object', properties: { n: { type: 'number' } }, additionalProperties: false, required: ['n'] }, outside: { type: 'string' } }, additionalProperties: false, required: ['stat_data', 'outside'] };
 for (const [rulesSource, n] of [['registerMvuSchema(z.object({n:z.number().transform(n=>n+1)}));', 3], ['registerVariableRules(z.any().transform(s=>({...s,stat_data:{n:s.stat_data.n+2}})));', 4]] as const) {
  const definition = compileVariableDefinition({ formatVersion: 1, schema, initialValues: {}, rulesSource });
  assert.deepEqual(state(testVariableRules({ definition, state: { values: { stat_data: { n: 2 }, outside: 'keep' } } })), { stat_data: { n }, outside: 'keep' });
 }
});

test('native stat_data rules replace their scoped output without merging stripped fields', () => {
 const definition = compileVariableDefinition({ formatVersion: 1, schema: { type: 'object', properties: { stat_data: { type: 'object', properties: { n: { type: 'number' }, extra: { type: 'boolean' } }, required: ['n'], additionalProperties: false }, outside: { type: 'string' } }, required: ['stat_data', 'outside'], additionalProperties: false }, initialValues: {}, rulesSource: 'registerMvuSchema(z.object({n:z.number().transform(n=>n+1)}));' });
 const values = { stat_data: { n: 2, extra: true }, outside: 'keep' };
 assert.deepEqual(state(testVariableRules({ definition, state: { values } })), { stat_data: { n: 3 }, outside: 'keep' });
 assert.deepEqual(values, { stat_data: { n: 2, extra: true }, outside: 'keep' });
});

test('real Zod coerce, defaults, refinement and nested objects work without generated functions', () => {
 const definition = prepare('registerVariableRules(z.object({角色:z.object({姓名:z.string(),好感度:z.coerce.number().default(8).refine(n=>n>0),地点:z.string()})}));');
 assert.deepEqual(state(testVariableRules({ definition, state: { values: { 角色: { 姓名: '小明', 好感度: '7', 地点: '车站' } } } })), { 角色: { 姓名: '小明', 好感度: 7, 地点: '车站' } });
});

test('schema vocabulary rejects unsupported keywords and nonclosed roots explicitly', () => {
 for (const schema of [{ ...base.schema, $ref: '#' }, { ...base.schema, oneOf: [] }, { ...base.schema, properties: { x: { type: 'string', format: 'email' } } }, { ...base.schema, additionalProperties: true }, { type: ['object', 'null'], additionalProperties: false }]) assert.throws(() => compileVariableDefinition({ ...base, schema }), /schema|unsupported|closed|object/i);
});

test('standalone Ajv helpers enforce Unicode length and structured enum equality', () => {
 const definition = compileVariableDefinition({ formatVersion: 1, schema: { type: 'object', properties: { name: { type: 'string', minLength: 2 }, selection: { type: 'object', enum: [{ x: 2 }] } }, required: ['name', 'selection'], additionalProperties: false }, initialValues: {} });
 assert.deepEqual(state(testVariableRules({ definition, state: { values: { name: '😀好', selection: { x: 2 } } } })), { name: '😀好', selection: { x: 2 } });
 for (const [values, reason] of [[{ name: '😀', selection: { x: 2 } }, /characters|length/i], [{ name: '😀好', selection: { x: 3 } }, /allowed|enum/i]] as const) {
  const result = testVariableRules({ definition, state: { values } });
  assert.equal(result.ok, false); if (!result.ok) assert.match(result.error.reason, reason);
 }
});

for (const [source, stage, line] of [
 ['// heading\nconst x = 1;', 'registration', 2],
 ['// heading\nthrow Error("source boom");', 'script', 2],
 ['registerVariableRules(z.any());\nregisterMvuSchema(z.any());', 'registration', 2],
 ['// heading\nregisterVariableRules(;', 'script', 2],
 ['// heading\nregisterVariableRules(z.any().transform(() => { throw Error("parse boom"); }));', 'parse', 2],
] as const) test(`rule diagnostic distinguishes ${stage} and reports source line: ${source.slice(-25)}`, () => {
 const result = testVariableRules({ definition: prepare(source), state: { values: base.initialValues } });
 assert.equal(result.ok, false); if (!result.ok) { assert.equal(result.error.stage, stage); assert.equal(result.error.line, line); }
});

for (const output of ['NaN', 'new Date()', 'Promise.resolve(s)', '({ ...s, bad:undefined })', '({ ...s, bad:Array(2) })']) test(`non-JSON rule output is rejected: ${output}`, () => {
 const result = testVariableRules({ definition: prepare(`registerVariableRules(z.any().transform(s=>${output}));`), state: { values: base.initialValues } });
 assert.equal(result.ok, false); if (!result.ok) assert.equal(result.error.code, 'rule');
});

test('realm denies host facilities, generated functions and hidden runtime handles', () => {
 const source = `registerVariableRules(z.any().transform(s=>{ for(const name of ['process','require','fetch','setvar','AIRPVariableRealm','__rule']) if(typeof globalThis[name] !== 'undefined') throw Error('exposed '+name); try { z.object.constructor('return process')(); } catch(e) { if(/Code generation/.test(e.message)) return s; throw e; } throw Error('generated function permitted'); }));`;
 assert.deepEqual(state(testVariableRules({ definition: prepare(source), state: { values: base.initialValues } })), base.initialValues);
});

test('infinite rule execution hits the existing one-second Script limit', () => {
 const result = testVariableRules({ definition: prepare('while(true){}'), state: { values: base.initialValues } });
 assert.equal(result.ok, false); if (!result.ok) assert.match(result.error.reason, /timed out/);
});

test('readOnly collection descendants and dynamic members resist insert, remove and move', () => {
 const definition = compileVariableDefinition({ formatVersion: 1, schema: { type: 'object', properties: {
  locked: { type: 'array', readOnly: true, items: { type: 'number' } },
  rows: { type: 'array', items: { type: 'object', properties: { id: { type: 'string', readOnly: true }, n: { type: 'number' } }, additionalProperties: false } },
  dictionary: { type: 'object', additionalProperties: { type: 'object', properties: { id: { type: 'string', readOnly: true } }, additionalProperties: false } },
  fixed: { type: 'string', readOnly: true },
 }, additionalProperties: false }, initialValues: {} });
 const values = { locked: [1], rows: [{ id: 'a', n: 1 }, { id: 'b', n: 2 }], dictionary: { entry: { id: 'keep' } } };
 for (const operation of [
  { op: 'insert', path: 'locked', value: 2 },
  { op: 'remove', path: 'rows[0]' },
  { op: 'insert', path: 'rows', index: 0, value: { id: 'new', n: 3 } },
  { op: 'move', from: 'dictionary.entry', path: 'dictionary', key: 'other' },
  { op: 'replace', path: 'dictionary', value: {} },
  { op: 'insert', path: '', key: 'fixed', value: 'model-created' },
 ] as const) {
  const result = evaluateVariableItem({ definition, state: { values }, actor: 'model', operation });
  assert.equal(result.ok, false); if (!result.ok) assert.equal(result.error.code, 'permission');
 }
 assert.equal(state(evaluateVariableItem({ definition, state: { values }, actor: 'model', operation: { op: 'insert', path: 'rows', value: { id: 'new', n: 3 } } })).rows.length, 3);
});

test('rule parsing uses a private copy when a rule mutates its input then throws', () => {
 const values = structuredClone(base.initialValues);
 const result = testVariableRules({ definition: prepare('registerVariableRules(z.any().transform(s=>{s.角色.好感度=99;throw Error("rollback")}));'), state: { values } });
 assert.equal(result.ok, false);
 assert.deepEqual(values, base.initialValues);
});

test('an async Zod transform returns an explicit unsupported synchronous-parse error', () => {
 const result = testVariableRules({ definition: prepare('registerVariableRules(z.any().transform(async s=>s));'), state: { values: base.initialValues } });
 assert.equal(result.ok, false); if (!result.ok) { assert.equal(result.error.code, 'rule'); assert.match(result.error.reason, /async.*not supported/i); }
});

test('full initialization never inserts defaults, removes extra fields or coerces types without author rules', () => {
 for (const values of [{ 角色: { 姓名: '小明', 好感度: '20', 地点: '车站' } }, { ...base.initialValues, extra: true }, {}]) {
  const result = testVariableRules({ definition: prepare(), state: { values } });
  assert.equal(result.ok, false); if (!result.ok) assert.equal(result.error.code, 'schema');
 }
});

test('direct evaluator does not serialize NaN or Date operation values into valid data', () => {
 for (const value of [NaN, new Date()]) {
  const result = evaluateVariableItem({ definition: prepare(), state: { values: base.initialValues }, actor: 'user', operation: { op: 'replace', path: '角色.地点', value } as any });
  assert.equal(result.ok, false);
 }
});

test('readOnly JSON objects compare by values regardless of property order', () => {
 const definition = compileVariableDefinition({ formatVersion: 1, schema: { type: 'object', properties: { parent: { type: 'object', properties: { locked: { type: 'object', readOnly: true, properties: { a: { type: 'number' }, b: { type: 'number' } }, additionalProperties: false }, n: { type: 'number' } }, additionalProperties: false } }, additionalProperties: false }, initialValues: {} });
 const result = evaluateVariableItem({ definition, state: { values: { parent: { locked: { a: 1, b: 2 }, n: 0 } } }, actor: 'model', operation: { op: 'replace', path: 'parent', value: { n: 1, locked: { b: 2, a: 1 } } } });
 assert.deepEqual(state(result), { parent: { n: 1, locked: { b: 2, a: 1 } } });
});

test('array insertion checks the inserted value against affected existing readOnly descendants', () => {
 const definition = compileVariableDefinition({ formatVersion: 1, schema: { type: 'object', properties: { rows: { type: 'array', items: { type: 'object', properties: { id: { type: 'string', readOnly: true } }, additionalProperties: false } } }, additionalProperties: false }, initialValues: {} });
 const result = evaluateVariableItem({ definition, state: { values: { rows: [{ id: 'same' }, { id: 'same' }] } }, actor: 'model', operation: { op: 'insert', path: 'rows', index: 1, value: { id: 'changed' } } });
 assert.equal(result.ok, false); if (!result.ok) assert.equal(result.error.code, 'permission');
});

test('schema and MVU rule issues use actual variable paths', () => {
 const schemaFailure = evaluateVariableItem({ definition: prepare(), state: { values: base.initialValues }, actor: 'user', operation: { op: 'replace', path: '角色.地点', value: 42 } });
 assert.equal(schemaFailure.ok, false); if (!schemaFailure.ok) assert.equal(schemaFailure.error.issues?.[0].path, '角色.地点');
 const definition = compileVariableDefinition({ formatVersion: 1, schema: { type: 'object', properties: { stat_data: { type: 'object', additionalProperties: { type: 'number' } } }, additionalProperties: false }, initialValues: {}, rulesSource: 'registerMvuSchema(z.object({n:z.number().min(5)}));' });
 const ruleFailure = testVariableRules({ definition, state: { values: { stat_data: { n: 1 } } } });
 assert.equal(ruleFailure.ok, false); if (!ruleFailure.ok) assert.equal(ruleFailure.error.issues?.[0].path, 'stat_data.n');
});

test('definition preparation for reads does not execute a counting transform', () => {
 const definition = compileVariableDefinition({ formatVersion: 1, schema: { type: 'object', properties: { count: { type: 'number' } }, additionalProperties: false }, initialValues: { count: 0 }, rulesSource: 'registerVariableRules(z.any().transform(s=>({count:s.count+1})));' });
 assert.equal(definition.definition.initialValues.count, 0);
 const values = state(testVariableRules({ definition, state: { values: definition.definition.initialValues } }));
 assert.deepEqual(values, { count: 1 });
 assert.equal(compileVariableDefinition(definition.definition).definition.initialValues.count, 0);
});

test('serialization cannot substitute values after final schema validation through prototype toJSON', () => {
 const definition = compileVariableDefinition({ formatVersion: 1, schema: { type: 'object', properties: { n: { type: 'number', maximum: 10 }, xs: { type: 'array', items: { type: 'number' }, maxItems: 2 } }, additionalProperties: false }, initialValues: {}, rulesSource: `registerVariableRules(z.any().transform(s => {
  Object.prototype.toJSON = function () { return this.ok === true ? {ok:true, state:{values:{n:1000}}} : this; };
  Array.prototype.toJSON = function () { return [999,999,999]; };
  JSON.stringify = () => '{"ok":true,"state":{"values":{"n":2000}}}';
  return s;
 }));` });
 assert.deepEqual(state(testVariableRules({ definition, state: { values: { n: 1, xs: [2] } } })), { n: 1, xs: [2] });
});

test('nested thrown error getters never execute beyond the timed realm', () => {
 const definition = prepare(`throw {get stack() {throw {get stack() {const start=Date.now();while(Date.now()-start<1500){};return '';}};}};`);
 const start = performance.now();
 const result = testVariableRules({ definition, state: { values: base.initialValues } });
 assert.equal(result.ok, false);
 assert.ok(performance.now() - start < 1800, 'nested author exception getter escaped the Script timeout');
});

for (const expression of [
 `{get stack(){while(true){};}}`,
 `{get stack(){throw { [Symbol.toPrimitive](){const start=Date.now();while(Date.now()-start<1500){};return 'escaped';}}}}`,
]) test(`author exception inspection remains inside the timed realm: ${expression.slice(0,35)}`, () => {
 // The first getter is bounded before any cross-realm exception is available to the host.
 const result = testVariableRules({ definition: prepare(`throw ${expression};`), state: { values: base.initialValues } });
 assert.equal(result.ok, false); if (!result.ok) { assert.equal(result.error.code, 'rule'); assert.notEqual(result.error.reason, 'escaped'); }
});

test('standalone Ajv validates declared own __proto__ properties without allowing extras', () => {
 const definition = compileVariableDefinition({ formatVersion: 1, schema: JSON.parse('{"type":"object","properties":{"__proto__":{"type":"number"},"nested":{"type":"object","properties":{"__proto__":{"type":"number"}},"required":["__proto__"],"additionalProperties":false}},"required":["__proto__"],"additionalProperties":false}'), initialValues: {} });
 assert.deepEqual(state(testVariableRules({ definition, state: { values: JSON.parse('{"__proto__":1,"nested":{"__proto__":2}}') } })), JSON.parse('{"__proto__":1,"nested":{"__proto__":2}}'));
 for (const values of [JSON.parse('{"__proto__":"wrong"}'), JSON.parse('{"__proto__":1,"extra":2}'), {}]) assert.equal(testVariableRules({ definition, state: { values } }).ok, false);
});

test('omitted initialValues remains distinct from an explicitly configured empty object', () => {
 const schema = { type: 'object', properties: {}, additionalProperties: false };
 const omitted = compileVariableDefinition({ formatVersion: 1, schema });
 const configured = compileVariableDefinition({ formatVersion: 1, schema, initialValues: {} });
 assert.equal(Object.hasOwn(omitted.definition, 'initialValues'), false);
 assert.deepEqual(configured.definition.initialValues, {});
 assert.deepEqual(state(testVariableRules({ definition: omitted, state: { values: {} } })), {});
});

test('validator reserved-key encoding preserves structured enums, prefix collisions and diagnostic paths', () => {
 const literal = JSON.parse('{"__proto__":1,"$airp$__proto__":2,"constructor":{"plain":true},"valueOf":3}');
 const definition = compileVariableDefinition({ formatVersion: 1, schema: { type: 'object', properties: { choice: { type: 'object', enum: [literal] } }, additionalProperties: false } });
 assert.deepEqual(state(testVariableRules({ definition, state: { values: { choice: literal } } })), { choice: literal });
 assert.equal(testVariableRules({ definition, state: { values: { choice: JSON.parse('{"__proto__":2,"$airp$__proto__":1}') } } }).ok, false);
 const typed = compileVariableDefinition({ formatVersion: 1, schema: JSON.parse('{"type":"object","properties":{"__proto__":{"type":"number"}},"required":["__proto__"],"additionalProperties":false}') });
 for (const values of [JSON.parse('{"__proto__":"bad"}'), {}]) {
  const failed = testVariableRules({ definition: typed, state: { values } });
  assert.equal(failed.ok, false); if (!failed.ok) { assert.equal(failed.error.issues?.[0].path, '__proto__'); assert.ok(!failed.error.reason.includes('$airp$')); }
 }
});


test('timed-out error inspection retains a source line without inspecting the thrown value in host', () => {
 const result = testVariableRules({ definition: prepare('// heading\nthrow { get stack() { while(true){} } };'), state: { values: base.initialValues } });
 assert.equal(result.ok, false); if (!result.ok) { assert.match(result.error.reason, /timed out/); assert.equal(result.error.line, 2); }
});


test('source cannot escape its function body and replace JSON before boundary capture', () => {
 const result = testVariableRules({ definition: prepare(`}; JSON.stringify=()=>'{"ok":true,"state":{"values":{"n":1000}}}';globalThis.__rule=function(z,registerVariableRules){registerVariableRules(z.any());`), state: { values: base.initialValues } });
 assert.equal(result.ok, false); if (!result.ok) assert.equal(result.error.code, 'rule');
});

for (const [member, property] of [[1, '1'], [true, 'true'], [null, 'null']] as const) test(`raw schema rejects non-string required member ${property} before key encoding`, () => {
 const invalid = { type: 'object', properties: { [property]: { type: 'number' } }, required: [member], additionalProperties: false };
 for (const schema of [invalid, { type: 'object', properties: { nested: invalid }, additionalProperties: false }]) {
  assert.throws(() => compileVariableDefinition({ formatVersion: 1, schema }), error => {
   assert.equal((error as any).diagnostic.stage, 'definition');
   assert.match((error as Error).message, /required.*must be string/);
   return true;
  });
 }
});

test('raw schema accepts string required names including reserved and numeric-looking keys', () => {
 const definition = compileVariableDefinition({ formatVersion: 1, schema: JSON.parse('{"type":"object","properties":{"1":{"type":"number"},"true":{"type":"number"},"null":{"type":"number"},"__proto__":{"type":"number"},"$airp$__proto__":{"type":"number"}},"required":["1","true","null","__proto__","$airp$__proto__"],"additionalProperties":false}') });
 const values = JSON.parse('{"1":1,"true":2,"null":3,"__proto__":4,"$airp$__proto__":5}');
 assert.deepEqual(state(testVariableRules({ definition, state: { values } })), values);
});

test('native root rules consume business values while MVU schema rules consume stat_data', () => {
 const schema = { type: 'object', properties: { schema: { type: 'number' }, stat_data: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'], additionalProperties: false } }, required: ['schema','stat_data'], additionalProperties: false };
 const input = { values: { schema: 4, stat_data: { n: 2 } }, mvu: { schema: { type: 'object', properties: {} }, display_data: {} } };
 const native = compileVariableDefinition({ formatVersion: 1, schema, rulesSource: 'registerVariableRules(z.object({schema:z.number(),stat_data:z.object({n:z.number()})}).transform(s=>({...s,schema:s.schema+1})));' });
 const result = testVariableRules({ definition: native, state: input });
 assert.equal(result.ok, true); if (!result.ok) return;
 assert.deepEqual(result.state.values, { schema: 5, stat_data: { n: 2 } });
 assert.deepEqual(result.state.mvu, input.mvu);
 const mvu = compileVariableDefinition({ formatVersion: 1, schema, rulesSource: 'registerMvuSchema(z.object({n:z.number()}).transform(s=>({n:s.n+3})));' });
 const parsed = testVariableRules({ definition: mvu, state: input });
 assert.equal(parsed.ok, true); if (parsed.ok) assert.deepEqual(parsed.state.values, { schema: 4, stat_data: { n: 5 } });
});

test('business replacements preserve or explicitly replace separate MVU metadata before rules', () => {
 const definition = compileVariableDefinition({ formatVersion: 1, schema: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'], additionalProperties: false }, rulesSource: 'registerVariableRules(z.object({n:z.number()}).transform(s=>({n:s.n+1})));' });
 const state = { values: { n: 1 }, mvu: { schema: { type: 'object' }, display_data: { n: 'old' } } };
 const preserved = replaceVariableValues({ definition, state, actor: 'user', replacement: { n: 3 } });
 assert.equal(preserved.ok, true); if (preserved.ok) { assert.deepEqual(preserved.state.values, { n: 4 }); assert.deepEqual(preserved.state.mvu, state.mvu); }
 const replaced = replaceVariableValues({ definition, state, actor: 'user', replacement: { n: 3 }, mvu: { display_data: { n: 'new' } } });
 assert.equal(replaced.ok, true); if (replaced.ok) assert.deepEqual(replaced.state.mvu, { display_data: { n: 'new' } });
 const invalid = replaceVariableValues({ definition, state, actor: 'user', replacement: { n: 3 }, mvu: { schema: NaN } });
 assert.equal(invalid.ok, false);
 assert.deepEqual(state.values, { n: 1 });
});

test('schema compilation rejects impossible numeric and collection ranges while allowing compatible overlap', () => {
 const check = (field: JsonObject) => compileVariableDefinition({ formatVersion: 1, schema: { type: 'object', properties: { value: field }, required: [], additionalProperties: false } });
 assert.doesNotThrow(() => check({ type: 'number', minimum: 0, exclusiveMinimum: -1, maximum: 100, exclusiveMaximum: 101 }));
 assert.doesNotThrow(() => check({ type: 'integer', exclusiveMinimum: 4, exclusiveMaximum: 6 }));
 assert.throws(() => check({ type: 'number', minimum: 10, maximum: 5 }), /取值范围冲突/);
 assert.throws(() => check({ type: 'number', exclusiveMinimum: 5, maximum: 5 }), /取值范围冲突/);
 assert.throws(() => check({ type: 'integer', exclusiveMinimum: 5, exclusiveMaximum: 6 }), /没有合法整数/);
 assert.throws(() => check({ type: 'string', minLength: 10, maxLength: 5 }), /最短长度.*不能大于最长长度/);
 assert.throws(() => check({ type: 'array', items: { type: 'string' }, minItems: 3, maxItems: 2 }), /最少数组项.*不能大于最多数组项/);
 assert.throws(() => check({ type: 'object', properties: {}, additionalProperties: false, minProperties: 4, maxProperties: 1 }), /最少对象字段.*不能大于最多对象字段/);
});

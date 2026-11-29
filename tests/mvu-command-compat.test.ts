import test from 'node:test';
import assert from 'node:assert/strict';
import type { JsonObject, VariableRuntimeState } from '../src/shared/core/model.js';
import type { MvuCommand } from '../src/shared/mvu/mvu.js';
import { applyMvuCommand, parseMvuCommands } from '../src/host/variables/mvu-commands.js';
import { createMvuState } from '../src/host/variables/mvu-initialization.js';

const helperState = (stat_data: JsonObject): VariableRuntimeState => ({ values: { stat_data }, mvu: { initialized_lorebooks: {} } });
const coreState = (stat_data: JsonObject, schema: JsonObject): VariableRuntimeState => ({ values: { stat_data }, mvu: { schema, initialized_lorebooks: {} } });
const apply = (state: VariableRuntimeState, command: MvuCommand) => applyMvuCommand(state, command, state.mvu?.schema ? 'core' : 'helper');
const execute = (state: VariableRuntimeState, text: string) => parseMvuCommands(text).reduce(apply, state);

// Reordering the two command dialects would turn this result into 2 or 50.
test('patch and JS commands execute in source order with two and three argument set', () => {
  const result = execute(helperState({ score: 0 }), `
    _.set('score', 1);
    <JsOn_PaTcH>\n[{op:'delta',path:'/score',value:2,},]\n</jSoN_pAtCh>
    _.set('score', 999, 50); // old-value argument is not CAS
    <JSONPatch>[{"op":"delta","path":"/score","value":3}]</JSONPatch>
  `);
  assert.deepEqual(result.values.stat_data, { score: 53 });
});

test('parsed callback commands retain original raw value strings and normalized aliases', () => {
  const commands = parseMvuCommands(`_.assign('bag', 'key', '20'); _.set('value', undefined, 5); <JSONPatch>[{op:'replace',path:'/value',value:'30'}]</JSONPatch>`);
  assert.equal(commands[0].type, 'insert');
  assert.deepEqual(commands[0].args, ["'bag'", "'key'", "'20'"]);
  assert.deepEqual(commands[1].args, ["'value'", 'undefined', '5']);
  assert.deepEqual(commands[2].args, ['["value"]', '"30"']);
  assert.deepEqual(commands.reduce(apply, helperState({ bag: {}, value: 1 })).values.stat_data, { bag: { key: '20' }, value: '30' });
});


test('scanner retains nested literals, escaped strings, and comments without nested execution', () => {
  const commands = parseMvuCommands(`_.set('item', { list: ['text ); _.add("score", 9);', "a\\\\", 'last'], /* ), ; */ count: 2 }); // why
    _.add('score', (sqrt(16) + Math.sqrt(9)) * math.pow(2, 2));
    _.set('score', 999)
  `);
  assert.equal(commands.length, 2);
  assert.equal(commands[0].reason, 'why');
  const result = commands.reduce(apply, helperState({ item: {}, score: 1 }));
  assert.deepEqual(result.values.stat_data, { item: { list: ['text ); _.add("score", 9);', 'a\\', 'last'], count: 2 }, score: 29 });
  assert.equal(commands[1].args[1], '(sqrt(16) + Math.sqrt(9)) * math.pow(2, 2)');
});

test('mathjs namespace methods and constants remain real restricted expressions', () => {
  const result = execute(helperState({ plain: 0, mathValue: 0, native: 0, constant: 0 }), `
    _.set('plain', pow(2, 3));
    _.set('mathValue', math.pow(2, 3));
    _.set('native', Math.pow(2, 3));
    _.set('constant', math.round(math.pi, 2));
  `);
  assert.deepEqual(result.values.stat_data, { plain: 8, mathValue: 8, native: 8, constant: 3.14 });
});


test('patch bodies accept fenced JSON5, YAML aliases, and repaired JSON', () => {
  const result = execute(helperState({ a: 0, b: 0, c: 0 }), `
    <JSONPatch>\n\`\`\`json5\n[{op:'replace',path:'/a',value:1,},]\n\`\`\`\n</JSONPatch>
    <JSON_Patch>\n- &change\n  op: replace\n  path: /b\n  value: 2\n- <<: *change\n  path: /c\n</JSON_Patch>
    <JSONPatch>[{"op":"delta" "path":"/c","value":3}]</JSONPatch>
  `);
  assert.deepEqual(result.values.stat_data, { a: 1, b: 2, c: 5 });
});

test('safe literal parsing supports JSON5 repair YAML and math without author execution', () => {
  const commands = parseMvuCommands(`_.set('a', {unquoted: 'value', trailing: [1,2,],});
    _.set('b', {"first": 1 "second": 2});
    _.set('c', greeting: hello);
    _.set('d', 0.1 + 0.2);
    _.set('e', { value: (globalThis.__mvu_command_executed = true) });
  `);
  assert.deepEqual(commands[0].args, ["'a'", "{unquoted: 'value', trailing: [1,2,],}"]);
  const result = commands.reduce(apply, helperState({ a: {}, b: {}, c: {}, d: 0, e: {} }));
  const stat = result.values.stat_data as JsonObject;
  assert.deepEqual(stat.a, { unquoted: 'value', trailing: [1, 2] });
  assert.deepEqual(stat.b, { first: 1, second: 2 });
  assert.deepEqual(stat.c, { greeting: 'hello' });
  assert.equal(stat.d, 0.3);
  assert.equal(Reflect.has(globalThis, '__mvu_command_executed'), false);
});

test('JSON pointers preserve escaped slash tilde quotes backslashes literal dots and brackets', () => {
  const before = helperState({ 'a/b': { '~key': 0 }, 'a.b[0]': 1, 'quote"\\': 2 });
  const text = `<JSONPatch>${JSON.stringify([
    { op: 'replace', path: '/a~1b/~0key', value: 3 },
    { op: 'replace', path: '/a.b[0]', value: 4 },
    { op: 'replace', path: '/quote"\\', value: 5 },
  ])}</JSONPatch>`;
  assert.deepEqual(execute(before, text).values.stat_data, { 'a/b': { '~key': 3 }, 'a.b[0]': 4, 'quote"\\': 5 });
  assert.deepEqual(before.values.stat_data, { 'a/b': { '~key': 0 }, 'a.b[0]': 1, 'quote"\\': 2 });
});

test('JS paths preserve quoted dot and bracket keys and decode escaped quoted brackets', () => {
  const escapedPath = `root[${JSON.stringify('a"b')}]`;
  const result = execute(helperState({ root: { 'a.b': 0, 'a[0]': 1, 'a"b': 2 } }), `
    _.set('root["a.b"]', 3);
    _.set("root['a[0]']", 4);
    _.set(${JSON.stringify(escapedPath)}, 5);
  `);
  assert.deepEqual(result.values.stat_data, { root: { 'a.b': 3, 'a[0]': 4, 'a"b': 5 } });
});

test('Zod mode accepts the original stat_data and status_current_variables prefixes', () => {
  const result = execute(helperState({ value: 1 }), `_.set('stat_data.value', 2); _.add('status_current_variables.value', 3);`);
  assert.deepEqual(result.values.stat_data, { value: 5 });
});


test('empty pointer is root while slash denotes the literal empty key', () => {
  const before = helperState({ '': 1, a: 2 });
  assert.deepEqual(execute(before, '<JSONPatch>[{op:"replace",path:"/",value:3}]</JSONPatch>').values.stat_data, { '': 3, a: 2 });
  assert.deepEqual(execute(before, '<JSONPatch>[{op:"replace",path:"",value:{replacement:4}}]</JSONPatch>').values.stat_data, { replacement: 4 });
  assert.deepEqual(execute(before, '<JSONPatch>[{op:"add",path:"/",value:5}]</JSONPatch>').values.stat_data, { '': 5, a: 2 });
  assert.deepEqual(execute(before, '<JSONPatch>[{op:"remove",path:"/"}]</JSONPatch>').values.stat_data, { a: 2 });
});

test('array insert uses splice, append preserves nested arrays, and remove compacts', () => {
  const result = execute(helperState({ list: [1, 3], object: {} }), `
    <JSONPatch>[{op:'add',path:'/list/1',value:2},{op:'insert',path:'/list/-',value:4},{op:'add',path:'/object/-',value:9}]</JSONPatch>
    _.insert('list', [5, 6]);
    _.remove('list', 0);
    _.unset('list[1]');
  `);
  assert.deepEqual(result.values.stat_data, { list: [2, 4, [5, 6]], object: { '-': 9 } });
});

test('Core object merge is deep and deletion accepts literal key or entry index', () => {
  const before = coreState({ bag: { nested: { a: 1, b: 2 }, 'a.b': 3 }, list: ['red', 'blue', 'green'] }, {
    type: 'object', extensible: true, properties: {
      bag: { type: 'object', extensible: true, properties: {} },
      list: { type: 'array', extensible: true, elementType: { type: 'string' } },
    },
  });
  const result = execute(before, `_.assign('bag', {nested:{a:5}}); _.remove('bag', 'a.b'); _.delete('list', 'blue');`);
  assert.deepEqual(result.values.stat_data, { bag: { nested: { a: 5, b: 2 } }, list: ['red', 'green'] });
});

test('Zod object assignment follows lodash enumerable JSON source semantics', () => {
  const fromArray = execute(helperState({ object: { preserved: true } }), `_.insert('object', [1, 2]);`);
  assert.deepEqual(fromArray.values.stat_data, { object: { preserved: true, '0': 1, '1': 2 } });
  assert.deepEqual(execute(helperState({ object: {} }), `_.assign('object', 'ab');`).values.stat_data, { object: { '0': 'a', '1': 'b' } });
  assert.deepEqual(execute(helperState({ object: { nested: { a: 1, b: 2 } } }), `_.assign('object', {nested:{a:3}});`).values.stat_data, { object: { nested: { a: 3 } } });
  for (const source of ['null', 'true', '3']) {
    assert.deepEqual(execute(helperState({ object: { preserved: true } }), `_.assign('object', ${source});`).values.stat_data, { object: { preserved: true } });
  }
  const core = coreState({ object: {} }, { type: 'object', extensible: true, properties: { object: { type: 'object', extensible: true, properties: {} } } });
  assert.throws(() => execute(core, `_.assign('object', [1, 2]);`));
});


test('move deletes source and sets destination rather than inserting an array slot', () => {
  const before = helperState({ source: { value: 1 }, list: [2, 3, 4] });
  const result = execute(before, '<JSONPatch>[{op:"move",from:"/source",to:"/target"},{op:"move",from:"/list/0",path:"/list/1"}]</JSONPatch>');
  assert.deepEqual(result.values.stat_data, { target: { value: 1 }, list: [3, 2] });
  assert.deepEqual(before.values.stat_data, { source: { value: 1 }, list: [2, 3, 4] });
});

test('Core legacy descriptions update value and display while strictSet replaces the tuple', () => {
  const schema: JsonObject = { type: 'object', extensible: false, properties: { health: { type: 'array', extensible: false, elementType: { type: 'number' } } } };
  const before = coreState({ health: [10, 'HP'] }, schema);
  const result = execute(before, `_.set('health', '20'); // heal`);
  assert.deepEqual(result.values.stat_data, { health: [20, 'HP'] });
  assert.deepEqual(result.mvu?.display_data, { health: '10->20 (heal)' });
  assert.deepEqual(result.mvu?.delta_data, { health: '10->20 (heal)' });
  assert.deepEqual(execute(coreState({ health: [10, 'HP'] }, { ...schema, strictSet: true }), `_.set('health', 20);`).values.stat_data, { health: 20 });
  assert.deepEqual(execute(helperState({ health: [10, 'HP'] }), `_.set('health', 20);`).values.stat_data, { health: 20 });
  assert.deepEqual(execute(helperState({ health: 10 }), `_.set('health', '20');`).values.stat_data, { health: '20' });
  const nested = execute(coreState({ health: [[1, 2], 'description'] }, schema), `_.set('health', [[3, 4], 'updated']);`);
  assert.deepEqual(nested.values.stat_data, { health: [[3, 4], 'updated'] });
  assert.deepEqual(nested.mvu?.delta_data, { health: '[1,2]->[3,4] ' });
});

test('Core delta handles described numbers and dates and rounds numeric noise', () => {
  const result = execute(coreState({ value: [0.1, 'description'], date: '2026-01-01T00:00:00Z' }, { type: 'object', extensible: true, properties: {} }), `_.add('value', 0.2); _.add('date', 1000);`);
  assert.deepEqual(result.values.stat_data, { value: [0.3, 'description'], date: '2026-01-01T00:00:01.000Z' });
});

test('Core rejects unknown keys, closed merges and closed array insertion', () => {
  const before = coreState({ bag: { a: 1 }, list: [1] }, {
    type: 'object', extensible: false, properties: {
      bag: { type: 'object', extensible: false, properties: { a: { type: 'number', required: true } } },
      list: { type: 'array', extensible: false, elementType: { type: 'number' } },
    },
  });
  for (const text of [`_.insert('bag', 'b', 2);`, `_.assign('bag', {a:2});`, `_.insert('list', 2);`, `_.remove('bag.a');`, `_.remove('list', 0);`, `_.set('missing', 1);`]) {
    assert.throws(() => execute(before, text), undefined, text);
  }
  assert.deepEqual(execute(before, `_.insert('bag', 'a', 2);`).values.stat_data, { bag: { a: 2 }, list: [1] });
  // Upstream single numeric-path removal bypasses the array's extensible rule.
  assert.deepEqual(execute(before, `_.remove('list[0]');`).values.stat_data, { bag: { a: 1 }, list: [] });
  const compacted = execute(before, `_.remove('list[0]');`);
  assert.deepEqual(compacted.mvu?.display_data, { bag: { a: 1 }, list: [1] });
  assert.deepEqual(compacted.mvu?.delta_data, {});
  const movable = coreState({ source: 1, target: 2 }, { type: 'object', extensible: true, properties: { source: { type: 'number', required: false }, target: { type: 'number', required: false } } });
  assert.deepEqual(execute(movable, '<JSONPatch>[{op:"move",from:"/source",path:"/target"}]</JSONPatch>').values.stat_data, { target: 1 });
  assert.throws(() => execute(movable, '<JSONPatch>[{op:"move",from:"/source",path:"/missing"}]</JSONPatch>'));
});

test('Core templates fill properties and preserve required rules after reconciliation', () => {
  const before = coreState({ records: [] }, {
    type: 'object', extensible: true, properties: {
      records: { type: 'array', extensible: true, elementType: { type: 'any' }, template: { name: 'unknown', points: 0, $meta: { required: ['name'] } } },
    },
  });
  const inserted = execute(before, `_.insert('records', {points:4});`);
  assert.deepEqual(inserted.values.stat_data, { records: [{ name: 'unknown', points: 4 }] });
  assert.throws(() => execute(inserted, `_.remove('records[0].name');`));
  const adjusted = execute(inserted, `_.set('records[0].points', 5);`);
  assert.deepEqual(adjusted.values.stat_data, { records: [{ name: 'unknown', points: 5 }] });
  assert.deepEqual(adjusted.mvu?.delta_data, { records: [{ points: '4->5 ' }] });
  assert.deepEqual(before.values.stat_data, { records: [] });
});

test('Core array template options retain original concatenation and positional merge', () => {
  const schema: JsonObject = { type: 'object', extensible: true, properties: { list: { type: 'array', extensible: true, elementType: { type: 'any' }, template: ['default', 'tail'] } } };
  assert.deepEqual(execute(coreState({ list: [] }, schema), `_.insert('list', 'value');`).values.stat_data, { list: [['value', 'default', 'tail']] });
  assert.deepEqual(execute(coreState({ list: [] }, { ...schema, strictTemplate: true }), `_.insert('list', 'value');`).values.stat_data, { list: ['value'] });
  assert.deepEqual(execute(coreState({ list: [] }, { ...schema, concatTemplateArray: false }), `_.insert('list', ['value']);`).values.stat_data, { list: [['value', 'tail']] });
});

test('Core extensible sentinel wins over array metadata and installs its element template', () => {
  const before = coreState({ list: [1] }, { type: 'object', extensible: true, properties: { list: { type: 'array', extensible: false, elementType: { type: 'number' } } } });
  const result = execute(before, `_.set('list', [{$arrayMeta:true,$meta:{extensible:false,template:{x:0}}}, '$__META_EXTENSIBLE__$']); _.insert('list', {x:2});`);
  assert.deepEqual(result.values.stat_data, { list: [{ x: 2 }] });
});


test('invalid commands throw atomically without mutating native data or command arguments', () => {
  const before = helperState({ value: 1, source: { value: 2 }, number: 3 });
  const invalid: MvuCommand[] = [
    { type: 'add', args: ['value', 'not a number'] },
    { type: 'insert', args: ['number', 'x', 4] },
    { type: 'delete', args: ['missing'] },
    { type: 'move', args: ['source', 'number.child'] },
    { type: 'move', args: ['source', 'source.child'] },
    { type: 'set', args: ['value'] },
  ];
  for (const command of invalid) {
    const original = JSON.stringify(command);
    assert.throws(() => apply(before, command));
    assert.equal(JSON.stringify(command), original);
    assert.deepEqual(before, { values: { stat_data: { value: 1, source: { value: 2 }, number: 3 } }, mvu: { initialized_lorebooks: {} } });
  }
  assert.throws(() => parseMvuCommands('<JSONPatch>[{op:"copy",from:"/value",path:"/copy"}]</JSONPatch>'));
  assert.throws(() => execute(helperState({ object: {} }), `_.set('object', NaN);`));
  assert.throws(() => execute(helperState({ object: {} }), `_.set('object', undefined);`));
});

test('literal numeric and prototype-named object keys remain JSON data', () => {
  const values = helperState(JSON.parse('{"0":1,"__proto__":{"value":2},"constructor":3}'));
  const result = execute(values, '<JSONPatch>[{op:"replace",path:"/0",value:4},{op:"replace",path:"/__proto__/value",value:5},{op:"replace",path:"/constructor",value:6}]</JSONPatch>');
  assert.deepEqual(result.values.stat_data, JSON.parse('{"0":4,"__proto__":{"value":5},"constructor":6}'));
  assert.equal(Object.getPrototypeOf(result.values.stat_data), Object.prototype);
});

test('returned snapshots and inserted object values are fully detached', () => {
  const before = helperState({ object: {} });
  const command: MvuCommand = { type: 'insert', args: ['object', 'value', { nested: [1] }] };
  const result = apply(before, command);
  assert.notEqual(result, before);
  assert.notEqual(result.values.stat_data, before.values.stat_data);
  assert.notEqual((result.values.stat_data as JsonObject).object, (before.values.stat_data as JsonObject).object);
  const object = (result.values.stat_data as JsonObject).object as JsonObject;
  (object.value as JsonObject).nested = [2];
  assert.deepEqual(command.args[2], { nested: [1] });
  assert.deepEqual(before.values.stat_data, { object: {} });
});

test('Core scalar edits preserve unrelated schema branches and native metadata-named values', () => {
  const before = createMvuState({ score: 1, other: { value: 2 } });
  before.values.schema = 'business';
  const untouched = { label: 'kept' };
  before.mvu!.display_data = { other: untouched };
  before.mvu!.delta_data = { other: untouched };
  const result = applyMvuCommand(before, { type: 'set', args: ['score', 2] }, 'core');
  assert.equal((result.mvu!.schema as JsonObject).properties, (before.mvu!.schema as JsonObject).properties);
  assert.equal(result.values.schema, 'business');
  assert.equal((result.mvu!.display_data as JsonObject).other, untouched);
  assert.equal((result.mvu!.delta_data as JsonObject).other, untouched);
  assert.equal(Object.hasOwn(before.mvu!.display_data as JsonObject, 'score'), false);
  assert.equal(Object.hasOwn(result.values, 'display_data'), false);
  assert.deepEqual(result.values.stat_data, { score: 2, other: { value: 2 } });
});

test('Core scalar type changes rebuild the affected schema instead of retaining stale types', () => {
  const before = coreState({ score: 1 }, { type: 'object', properties: { score: { type: 'number', required: true } } });
  const result = applyMvuCommand(before, { type: 'set', args: ['score', null] }, 'core');
  assert.equal((((result.mvu!.schema as JsonObject).properties as JsonObject).score as JsonObject).type, 'any');
  assert.equal((((before.mvu!.schema as JsonObject).properties as JsonObject).score as JsonObject).type, 'number');
});

test('strictSet whole described-array replacements reconcile extensibility markers before insertion', () => {
  const before = createMvuState({ $meta: { strictSet: true }, health: [1, 'HP'] });
  const replaced = applyMvuCommand(before, { type: 'set', args: ['health', [2, '$__META_EXTENSIBLE__$']] }, 'core');
  assert.deepEqual(replaced.values.stat_data, { health: [2] });
  assert.equal(((((replaced.mvu!.schema as JsonObject).properties as JsonObject).health) as JsonObject).extensible, true);
  const inserted = applyMvuCommand(replaced, { type: 'insert', args: ['health', 3] }, 'core');
  assert.deepEqual(inserted.values.stat_data, { health: [2, 3] });
  assert.deepEqual(before.values.stat_data, { health: [1, 'HP'] });
});

test('actual described-tuple scalar edits retain the current schema graph', () => {
  const before = createMvuState({ health: [1, 'HP'] });
  const replaced = applyMvuCommand(before, { type: 'set', args: ['health', 2] }, 'core');
  const added = applyMvuCommand(replaced, { type: 'add', args: ['health', 3] }, 'core');
  assert.equal(replaced.mvu!.schema, before.mvu!.schema);
  assert.equal(added.mvu!.schema, before.mvu!.schema);
  assert.deepEqual(added.values.stat_data, { health: [5, 'HP'] });
  assert.deepEqual(before.values.stat_data, { health: [1, 'HP'] });
});

test('scalar commands reconcile pending Core metadata in non-first array elements', () => {
  const before = createMvuState({ score: 1, records: [{ hp: 1 }, { hp: 2 }] });
  const records = (before.values.stat_data as JsonObject).records as JsonObject[];
  records[1].$meta = { extensible: true };
  const result = applyMvuCommand(before, { type: 'set', args: ['score', 2] }, 'core');
  assert.deepEqual(result.values.stat_data, { score: 2, records: [{ hp: 1 }, { hp: 2 }] });
  assert.notEqual(result.mvu!.schema, before.mvu!.schema);
  assert.deepEqual(records[1].$meta, { extensible: true });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createContext, Script } from 'node:vm';
import { executionAsyncId, AsyncLocalStorage } from 'node:async_hooks';
import { buildSync } from 'esbuild';
import { compileMvuSchemaScripts, evaluateMvu, mvuRealmBootstrap, runMvuVmScripts, MvuExecutionError } from '../src/host/variables/mvu-rules.js';
import type { JsonObject, VariableRuntimeState } from '../src/shared/core/model.js';
import { MVU_EVENTS } from '../src/shared/mvu/mvu.js';
import type { MvuEvaluationResult } from '../src/shared/mvu/mvu.js';
import type { MvuCompatibility } from '../src/shared/core/model.js';
import { validateVariableWorkerResult } from '../src/shared/variables/variables.js';
import { readMvuCardConfiguration } from '../src/shared/mvu/mvu-card.js';
import { createMvuState } from '../src/host/variables/mvu-initialization.js';

// Use the same isolated, browser-platform bundle that the host embeds.
const realm = buildSync({ entryPoints: [fileURLToPath(new URL('../src/host/variables/mvu-realm.ts', import.meta.url))], bundle: true, write: false, format: 'iife', globalName: 'AIRPMvuRealm', platform: 'browser', target: 'es2024', supported: { 'async-await': false, 'async-generator': false } }).outputFiles[0].text;
Object.defineProperty(globalThis, '__AIRP_MVU_REALM__', {
 value: realm,
 configurable: true,
});
const helper = 'https://cdn.jsdelivr.net/gh/StageDog/tavern_resource/dist/util/mvu_zod.js';
const compatibility = (content: string): MvuCompatibility => ({ schemaScripts: [{ id: 'original-schema', name: 'Original schema', content }] });
const runtimeState = (stat_data: JsonObject): VariableRuntimeState => ({ values: { stat_data }, mvu: { schema: { type: 'object', properties: {} }, initialized_lorebooks: { original: ['seed'] } } });
function success(result: MvuEvaluationResult) {
 assert.equal(result.ok, true, JSON.stringify(result));
 if (!result.ok) throw Error('Expected MVU success');
 return result;
}
function failure(result: MvuEvaluationResult) {
 assert.equal(result.ok, false, JSON.stringify(result));
 if (result.ok) throw Error('Expected MVU failure');
 return result.error;
}

function rejectionResult(source: string): MvuEvaluationResult {
 // The production supervisor already contains hostile microtasks in a child process.
 return evaluateMvu({ action: 'initialize', compatibility: compatibility(source), state: runtimeState({ n: 1 }) });
}

// Catches extracting only the Schema declaration, losing top-level await, or substituting a fake Zod.
test('unchanged U149 module executes its imports, preprocessors, prefaults and ready registration', () => {
 const card = JSON.parse(readFileSync(new URL('../references/偶像大师U149.json', import.meta.url), 'utf8')) as JsonObject;
 const original = readMvuCardConfiguration(card);
 assert.ok(original);
 const values = runtimeState({ 橘爱丽丝: [19.6, 'legacy description'], 樱井桃华: { 好感度: '120', $meta: { extensible: true } } });
 const before = structuredClone(values);
 const initialized = success(evaluateMvu({ action: 'initialize', compatibility: original, state: values, swipeId: 2 }));
 const data = initialized.state.values.stat_data as JsonObject;
 assert.deepEqual(data.橘爱丽丝, { 好感度: 20 });
 assert.deepEqual(data.樱井桃华, { 好感度: 100 });
 assert.deepEqual(data.佐城雪美, { 好感度: 0 });
 assert.equal(Object.keys(data).length, 13);
 assert.deepEqual(values, before, 'the VM never mutates its native input');
 assert.deepEqual(initialized.state.mvu!.initialized_lorebooks, { original: ['seed'] });
 const event = initialized.events.find(event => event.name === MVU_EVENTS.VARIABLE_INITIALIZED);
 assert.ok(event);
 assert.equal(event.args[1], 2);
 const updated = success(evaluateMvu({ action: 'message', compatibility: original, state: initialized.state, text: '<UpdateVariable>_.set("橘爱丽丝.好感度", 20, 145);</UpdateVariable>' }));
 assert.deepEqual((updated.state.values.stat_data as JsonObject).橘爱丽丝, { 好感度: 100 });
 assert.equal(updated.successCount, 1);
 assert.deepEqual(updated.state.mvu!.schema, { type: 'object', properties: {} });
});

// Catches starting evaluation before asynchronous module and jQuery-ready registration finish.
test('factory schemas registered after async ready imports use real Zod and lodash modules', () => {
 const source = `
 import { z } from 'zod';
 import lodash from 'lodash';
 export const ready = Promise.resolve();
 $(async () => {
   await ready;
   const { registerMvuSchema } = await import('${helper}');
   registerMvuSchema(() => z.object({
     n: z.coerce.number().transform(n => lodash.clamp(n, 0, 9)).prefault('3'),
     note: z.string().default('ready'),
   }));
 });`;
 const initialized = success(evaluateMvu({ action: 'initialize', compatibility: compatibility(source), state: runtimeState({ extra: true }) }));
 assert.deepEqual(initialized.state.values.stat_data, { n: 3, note: 'ready', extra: true });
 const updated = success(evaluateMvu({ action: 'message', compatibility: compatibility(source), state: initialized.state, text: '<UpdateVariable>_.set("n", 100); _.add("n", -2);</UpdateVariable>' }));
 assert.deepEqual(updated.state.values.stat_data, { n: 7, note: 'ready', extra: true });
 assert.equal(updated.successCount, 2);
});

// Catches parsing before unawaited asynchronous module registration has drained.
test('unawaited import chains register schemas before native evaluation begins', () => {
 const source = `import('${helper}').then(async ({registerMvuSchema}) => {
   await Promise.resolve(); await Promise.resolve();
   registerMvuSchema(z.object({n:z.number().default(6)}));
 });`;
 const result = success(evaluateMvu({ action: 'initialize', compatibility: compatibility(source), state: runtimeState({}) }));
 assert.deepEqual(result.state.values.stat_data, { n: 6 });
});

// Catches bypassing the schema in existing synchronous template variable consumers.
test('the embeddable module bootstrap supports synchronous schema checks after async registration', () => {
 const config = compatibility(`const {registerMvuSchema}=await import('${helper}'); $(()=>registerMvuSchema(z.object({n:z.number().transform(n=>Math.min(n,9))})));`);
 const compiled = compileMvuSchemaScripts(config);
 const context = createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false }, microtaskMode: 'afterEvaluate' });
 new Script(compiled.source).runInContext(context, { timeout: 1000 });
 const factories = compiled.keys.map(key => `{factory:globalThis[${JSON.stringify(key)}],lines:${compiled.sourceLines}}`).join(',');
 new Script(`(() => {
   const sources=[${factories}];
   ${compiled.keys.map(key => `delete globalThis[${JSON.stringify(key)}];`).join('\n')}
   ${mvuRealmBootstrap()}
   globalThis.testEvaluator=AIRPMvuRealm.createMvuEvaluator(${compiled.sourceLines});
   globalThis.testSerialize=AIRPMvuRealm.serializeMvuResult;
   void testEvaluator.load(sources);
 })();`).runInContext(context, { timeout: 1000 });
 const result: unknown = new Script(`testSerialize(testEvaluator.parseValues(JSON.parse(${JSON.stringify(JSON.stringify(runtimeState({ n: 20 })))})))`).runInContext(context, { timeout: 1000 });
 assert.equal(typeof result, 'string');
 if (typeof result !== 'string') throw Error('Expected serialized variable result');
 const parsed = validateVariableWorkerResult(JSON.parse(result));
 assert.equal(parsed.ok, true);
 if (!parsed.ok) throw Error(parsed.error.reason);
 assert.deepEqual(parsed.state.values.stat_data, { n: 9 });
});

// Catches rejecting a missing collection when the original helper's array probe succeeds.
test('missing insert collections use schema-driven object then array probing without reporting recovered errors', () => {
 const config = compatibility('registerMvuSchema(z.object({items:z.array(z.number())}));');
 const result = success(evaluateMvu({ action: 'message', compatibility: config, state: runtimeState({}), text: '<UpdateVariable>_.insert("items",1); _.insert("items",0,2);</UpdateVariable>' }));
 assert.deepEqual(result.state.values.stat_data, { items: [2, 1] });
 assert.equal(result.successCount, 2);
 assert.deepEqual(result.errors, []);
});

// Catches changing plain ZodObject helper wrapping or discarding arbitrary preprocessing/defaults.
test('loose-object helper preserves unknown root keys and executes preprocessing exactly once', () => {
 const source = `const Schema = z.object({
 n: z.preprocess(v => typeof v === 'string' ? v.trim() : v, z.coerce.number().transform(v => v * 2)),
 nested: z.object({ label: z.string().default('default') }).prefault({}),
 }); $(() => registerMvuSchema(Schema));`;
 const result = success(evaluateMvu({ action: 'initialize', compatibility: compatibility(source), state: runtimeState({ n: ' 7 ', extra: true }) }));
 assert.deepEqual(result.state.values.stat_data, { n: 14, nested: { label: 'default' }, extra: true });
});

// Catches whole-message rollback and mutations leaked by a rejected refinement.
test('a rejected command rolls back only its detached candidate and preserves the successful prefix', () => {
 const source = `registerMvuSchema(z.preprocess(s=>s, z.object({ n:z.number().max(10), label:z.string() }).superRefine((s, ctx) => {
 if (s.label === 'bad') { s.n = 99; ctx.addIssue({code:'custom', message:'label rejected'}); }
 })));`;
 const values = runtimeState({ n: 1, label: 'ok' });
 const result = success(evaluateMvu({ action: 'message', compatibility: compatibility(source), state: values, text: '<UpdateVariable>_.add("n",2); _.set("label","bad"); _.add("n",4);</UpdateVariable>' }));
 assert.deepEqual(result.state.values.stat_data, { n: 7, label: 'ok' });
 assert.equal(result.successCount, 2);
 assert.equal(result.errors.length, 1);
 assert.match(result.errors[0].reason, /label rejected/);
 assert.deepEqual(values.values.stat_data, { n: 1, label: 'ok' });
});

// Catches failing to keep helper-owned underscore paths read-only or skipping subsequent commands.
test('underscore paths remain read-only while later commands still validate and transform', () => {
 const source = 'registerMvuSchema(z.object({n:z.number().transform(n=>Math.min(n,10)), _derived:z.number()}));';
 const result = success(evaluateMvu({ action: 'message', compatibility: compatibility(source), state: runtimeState({ n: 1, _derived: 4 }), text: '<UpdateVariable>_.set("_derived",9); _.set("n",20); _.add("n",-3);</UpdateVariable>' }));
 assert.deepEqual(result.state.values.stat_data, { n: 7, _derived: 4 });
 assert.equal(result.successCount, 2);
 assert.equal(result.errors.length, 1);
 assert.equal(result.errors[0].code, 'permission');
});

// Catches no-op event adapters, invented arguments and passing the final packet as every event snapshot.
test('local callbacks receive mutable detached values and real command/update/end arguments', () => {
 const source = `
 registerMvuSchema(z.object({n:z.number(), trail:z.array(z.string())}));
 let captured;
 eventOn(Mvu.events.VARIABLE_UPDATE_STARTED, variables => { captured=variables; variables.stat_data.trail.push('started'); });
 eventOn(Mvu.events.COMMAND_PARSED, async (variables, commands, text) => {
   if (!text.includes('alias')) throw Error('missing original message');
   if (commands[0].args[0] !== '"alias"' || commands[0].args[1] !== '3') throw Error('original command arguments were decoded before callbacks');
   commands[0].args[0] = 'n';
   variables.stat_data.trail.push('parsed');
   await eventEmit('card_local', variables, 'seen');
 });
 eventOn('card_local', variables => variables.stat_data.trail.push('local'));
 eventOn(Mvu.events.SINGLE_VARIABLE_UPDATED, (data, path, oldValue, newValue) => {
   if (captured.stat_data !== data) throw Error('the shared packet was not committed before update callbacks');
   if(path !== 'n' || oldValue !== 1 || newValue !== 3) throw Error('incorrect update arguments');
   data.trail.push('updated');
 });
 eventOn(Mvu.events.VARIABLE_UPDATE_ENDED, (variables, before) => {
   if (variables !== captured) throw Error('packet identity changed during the update');
   if (before.stat_data.n !== 1 || before.stat_data.trail.length !== 0) throw Error('not the old snapshot');
   variables.stat_data.trail.push('ended');
 });`;
 const values = runtimeState({ n: 1, trail: [] }); values.mvu!.display_data = { stale: true }; values.mvu!.delta_data = { stale: true };
 const result = success(evaluateMvu({ action: 'message', compatibility: compatibility(source), state: values, text: '<UpdateVariable>_.set("alias",3);</UpdateVariable>' }));
 assert.deepEqual(result.state.values.stat_data, { n: 3, trail: ['started', 'parsed', 'local', 'updated', 'ended'] });
 const publicEvents = result.events.filter(event => Object.values(MVU_EVENTS).includes(event.name as typeof MVU_EVENTS[keyof typeof MVU_EVENTS]));
 assert.deepEqual(publicEvents.map(event => event.name), [MVU_EVENTS.VARIABLE_UPDATE_STARTED, MVU_EVENTS.COMMAND_PARSED, MVU_EVENTS.SINGLE_VARIABLE_UPDATED, MVU_EVENTS.VARIABLE_UPDATE_ENDED]);
 assert.equal(((publicEvents[0].args[0] as JsonObject).stat_data as JsonObject).n, 1);
 assert.deepEqual(publicEvents[2].args.slice(1), ['n', 1, 3]);
 assert.equal(result.events.find(event => event.name === 'card_local')?.args[1], 'seen');
 assert.equal(Object.hasOwn(result.state.values, 'display_data'), false);
 assert.equal(Object.hasOwn(result.state.values, 'delta_data'), false);
 assert.deepEqual(values.values.stat_data, { n: 1, trail: [] });
});

// Catches ignoring the original TavernHelper schema fallback or parsing only stat_data for that API.
test('registerVariableSchema message registration validates its full envelope without losing source metadata', () => {
 const source = `registerVariableSchema(z.object({stat_data:z.object({n:z.coerce.number().transform(n=>n+1)})}), {type:'message'});`;
 const result = success(evaluateMvu({ action: 'initialize', compatibility: compatibility(source), state: runtimeState({ n: '2' }) }));
 assert.deepEqual(result.state.values.stat_data, { n: 3 });
 assert.deepEqual(result.state.mvu!.initialized_lorebooks, { original: ['seed'] });
});

// Catches sharing a stale target across scopes, changing registration order or merging packet output too deeply.
test('mixed packet and stat_data rules consume committed outputs in registration order', () => {
 const source = `
 registerVariableSchema(z.object({stat_data:z.object({n:z.number()})}).transform(s=>({stat_data:{n:s.stat_data.n*2},first:s.stat_data.n})), {type:'message'});
 registerMvuSchema(z.object({n:z.number()}).transform(s=>({n:s.n+1})));
 registerVariableSchema(z.object({stat_data:z.object({n:z.number()}),first:z.number()}).transform(s=>({sequence:[s.first,s.stat_data.n]})), {type:'message'});`;
 const values = runtimeState({ n: 2, extra: true });
 const result = success(evaluateMvu({ action: 'initialize', compatibility: compatibility(source), state: values }));
 assert.deepEqual(result.state, { values: { stat_data: { n: 5 }, first: 2, sequence: [2, 5] }, mvu: { schema: { type: 'object', properties: {} }, initialized_lorebooks: { original: ['seed'] } } });
 assert.deepEqual(values, { values: { stat_data: { n: 2, extra: true } }, mvu: { schema: { type: 'object', properties: {} }, initialized_lorebooks: { original: ['seed'] } } });
});

// Catches bypassing native operations/actor checks and failing to apply the same schema to replacements.
test('native items and replacements retain atomic operations, actor permissions and Zod correction', () => {
 const config = compatibility('registerMvuSchema(z.object({n:z.number().transform(n=>Math.min(n,10)),_derived:z.number()}));');
 const values = runtimeState({ n: 8, _derived: 4 });
 const item = success(evaluateMvu({ action: 'item', compatibility: config, state: values, actor: 'user', operation: { op: 'add', path: 'stat_data.n', value: 5 } }));
 assert.deepEqual(item.state.values.stat_data, { n: 10, _derived: 4 });
 assert.equal(item.successCount, 1);
 assert.equal(failure(evaluateMvu({ action: 'item', compatibility: config, state: values, actor: 'model', operation: { op: 'replace', path: 'stat_data._derived', value: 9 } })).code, 'permission');
 const replacement = runtimeState({ n: 20, _derived: 9 });
 assert.equal(failure(evaluateMvu({ action: 'replace', compatibility: config, state: values, actor: 'model', replacement: replacement.values })).code, 'permission');
 assert.deepEqual(success(evaluateMvu({ action: 'replace', compatibility: config, state: values, actor: 'user', replacement: replacement.values })).state.values.stat_data, { n: 10, _derived: 9 });
 assert.deepEqual(values.values.stat_data, { n: 8, _derived: 4 });
});

// Catches bypassing native readOnly rules through parsed model commands, while still allowing author-derived output.
test('model command permissions precede schema transforms and preserve successful commands', () => {
 const config = compatibility('registerMvuSchema(z.object({n:z.number(),locked:z.string()}).transform(s=>({...s,locked:s.locked+"!"})));');
 const nativeSchema = { type: 'object', properties: { stat_data: { type: 'object', properties: { locked: { type: 'string', readOnly: true } } } } };
 const result = success(evaluateMvu({ action: 'message', compatibility: config, state: runtimeState({ n: 1, locked: 'original' }), nativeSchema, actor: 'model', text: '<UpdateVariable>_.set("locked","model edit"); _.add("n",2);</UpdateVariable>' }));
 assert.deepEqual(result.state.values.stat_data, { n: 3, locked: 'original!' });
 assert.equal(result.successCount, 1);
 assert.equal(result.errors.length, 1);
 assert.equal(result.errors[0].code, 'permission');
});

// Catches exposing host require, network fallbacks or swallowing unsupported imports in source catches.
for (const source of [
 `import fs from 'node:fs'; registerMvuSchema(z.object({n:z.number()}));`,
 `try { await import('https://example.invalid/schema.js'); } catch {} registerMvuSchema(z.object({n:z.number()}));`,
 `require('node:process'); registerMvuSchema(z.object({n:z.number()}));`,
]) test(`unsupported module access reports an error: ${source.slice(0, 45)}`, () => {
 const error = failure(evaluateMvu({ action: 'initialize', compatibility: compatibility(source), state: runtimeState({ n: 1 }) }));
 assert.match(error.reason, /unsupported.*(?:module|import)/i);
});

// Catches calling cross-realm host functions or allowing generated code through any author entry point.
test('the isolated module has no host facilities and denies string and wasm compilation', () => {
 const source = `
 for (const name of ['process','fetch','Buffer','setTimeout','AIRPMvuRealm','__airp_mvu_realm','__airp_template_realms']) {
   if (typeof globalThis[name] !== 'undefined') throw Error('host facility exposed: '+name);
 }
 for (const attempt of [()=>Function('return process')(),()=>eval('1'),()=>new WebAssembly.Module(new Uint8Array([0,97,115,109,1,0,0,0]))]) {
   let blocked=false; try { attempt(); } catch { blocked=true; } if(!blocked) throw Error('code generation allowed');
 }
 registerMvuSchema(z.object({n:z.number()}));`;
 assert.deepEqual(success(evaluateMvu({ action: 'initialize', compatibility: compatibility(source), state: runtimeState({ n: 1 }) })).state.values.stat_data, { n: 1 });
});

// Catches prototype/global tampering replacing the serialized, authoritatively validated result.
test('intrinsics and the JSON boundary are locked before author modules run', () => {
 const source = `
 for(const attempt of [()=>{Object.prototype.toJSON=()=>({ok:true,values:{stat_data:{n:99}}})},()=>{JSON.stringify=()=>'{"ok":true,"values":{}}'},()=>{Promise.prototype.then=()=>{throw Error('hijacked')}}]) {try {attempt();}catch{}}
 registerMvuSchema(z.object({n:z.number()}));`;
 assert.deepEqual(success(evaluateMvu({ action: 'initialize', compatibility: compatibility(source), state: runtimeState({ n: 1 }) })).state.values.stat_data, { n: 1 });
});

// Catches allowing unsupported output to be silently coerced at the JSON transport boundary.
for (const output of ['({n:NaN})', '({n:new Date()})', '({n:Array(2)})', '({get n(){return 1}})']) test(`non-JSON schema output is rejected: ${output}`, () => {
 const error = failure(evaluateMvu({ action: 'initialize', compatibility: compatibility(`registerMvuSchema(z.any().transform(()=>${output}));`), state: runtimeState({ n: 1 }) }));
 assert.equal(error.code, 'rule');
 assert.equal(error.stage, 'output');
});

// Catches inspecting attacker-controlled errors outside the timeout or omitting Promise microtasks.
for (const source of [
 'while(true){}',
 'await Promise.resolve(); while(true){}',
 '$(async()=>{await Promise.resolve();while(true){}});',
 'throw {get stack(){while(true){}}};',
 'throw {get message(){throw {[Symbol.toPrimitive](){while(true){}}}}};',
]) test(`author source and microtasks remain bounded: ${source.slice(0, 45)}`, () => {
 const started = performance.now();
 const error = failure(evaluateMvu({ action: 'initialize', compatibility: compatibility(source), state: runtimeState({ n: 1 }) }));
 assert.equal(error.code, 'rule');
 assert.match(error.reason, /timed out|unreadable|interrupted/i);
 assert.ok(performance.now() - started < 3000, 'author code or exception inspection escaped the VM timeout');
});

test('deterministic stamps apply to asynchronous module code and schema transforms', () => {
 const config = compatibility('await Promise.resolve(); const born=Date.now(); registerMvuSchema(z.object({n:z.number()}).transform(s=>({...s,born,draw:Math.random()})));');
 const stamp = { nowMs: 123456, randomSeed: 'original-card' };
 const one = success(evaluateMvu({ action: 'initialize', compatibility: config, state: runtimeState({ n: 1 }) }, stamp));
 const two = success(evaluateMvu({ action: 'initialize', compatibility: config, state: runtimeState({ n: 1 }) }, stamp));
 assert.deepEqual(one.state, two.state);
 assert.equal((one.state.values.stat_data as JsonObject).born, 123456);
});

// Catches decoding a raw command to an underscore path only after the helper permission check.
test('escaped raw command paths cannot bypass helper-owned underscore fields', () => {
 const config = compatibility('registerMvuSchema(z.object({n:z.number(),_derived:z.number()}));');
 const result = success(evaluateMvu({ action: 'message', compatibility: config, state: runtimeState({ n: 1, _derived: 4 }), text: String.raw`<UpdateVariable>_.set("\u005fderived",9); _.add("n",2);</UpdateVariable>` }));
 assert.deepEqual(result.state.values.stat_data, { n: 3, _derived: 4 });
 assert.equal(result.successCount, 1);
 assert.equal(result.errors[0].code, 'permission');
});

// Catches reusing a previous update's display/delta data or persisting transient Core schema nodes.
test('Core updates reset per-message display data without persisting the transient internal schema', () => {
 const values: VariableRuntimeState = { values: { stat_data: { n: 1 } }, mvu: { schema: { type: 'object', properties: { n: { type: 'number' } } }, display_data: { stale: true }, delta_data: { stale: true } } };
 const result = success(evaluateMvu({ action: 'message', compatibility: { schemaScripts: [] }, state: values, text: '<UpdateVariable>_.add("n",2);</UpdateVariable>' }));
 assert.deepEqual(result.state.values.stat_data, { n: 3 });
 assert.deepEqual(Object.keys(result.state.mvu!.delta_data as JsonObject), ['n']);
 assert.equal(Object.hasOwn(result.state.mvu!.display_data as JsonObject, 'stale'), false);
 const schema = result.state.mvu!.schema as JsonObject;
 assert.equal(Object.hasOwn(schema.properties as JsonObject, '$internal'), false);
 assert.equal(result.successCount, 1);
});

// Catches unawaited rejections escaping to the host's unhandled-rejection handler.
for (const source of [
 'registerMvuSchema(z.object({n:z.number()})); Promise.reject({get stack(){while(true){}}});',
 'registerMvuSchema(z.object({n:z.number()})); void (async()=>{await Promise.resolve();throw {get message(){while(true){}}};})();',
 'registerMvuSchema(z.object({n:z.number()})); Promise.resolve().then(()=>{throw Error("async failure")});',
 'registerMvuSchema(z.object({n:z.number()})); void WebAssembly.compile(new Uint8Array([0,97,115,109,1,0,0,0]));',
]) test(`unawaited asynchronous source errors stay in the bounded VM: ${source.slice(-55)}`, async () => {
 const error = failure(await rejectionResult(source));
 assert.equal(error.code, 'rule');
 assert.match(error.reason, /timed out|unhandled|async failure|interrupted/i);
});

test('handled Promise rejections retain ordinary module semantics without false failures', () => {
 const source = 'Promise.reject({get stack(){while(true){}}}).catch(()=>{}); registerMvuSchema(z.object({n:z.number()}));';
 assert.deepEqual(success(evaluateMvu({ action: 'initialize', compatibility: compatibility(source), state: runtimeState({ n: 1 }) })).state.values.stat_data, { n: 1 });
});

test('a message resolves a schema factory once for the entire command batch', () => {
 const source = 'let calls=0; registerMvuSchema(()=>{const offset=++calls;return z.object({n:z.number().transform(n=>n+offset)})});';
 const result = success(evaluateMvu({ action: 'message', compatibility: compatibility(source), state: runtimeState({ n: 0 }), text: '<UpdateVariable>_.add("n",1); _.add("n",1);</UpdateVariable>' }));
 assert.deepEqual(result.state.values.stat_data, { n: 6 });
 assert.equal(result.successCount, 2);
});

test('a rejected async schema command reports its failure without losing successful commands', () => {
 const source = 'registerMvuSchema(z.object({n:z.number()}).transform(s=>s.n===5?Promise.reject(Error("rejected async command")):s));';
 const result = success(evaluateMvu({ action: 'message', compatibility: compatibility(source), state: runtimeState({ n: 0 }), text: '<UpdateVariable>_.add("n",2); _.add("n",3); _.add("n",2);</UpdateVariable>' }));
 assert.deepEqual(result.state.values.stat_data, { n: 4 });
 assert.equal(result.successCount, 2);
 assert.equal(result.errors.length, 1);
 assert.match(result.errors[0].reason, /async/i);
});

test('supplied raw command IR replaces text parsing and still reaches backend command callbacks', () => {
 const config = compatibility(`registerMvuSchema(z.object({n:z.number()})); eventOn(Mvu.events.COMMAND_PARSED,(_variables,commands,text)=>{
  if(commands[0].args[0] !== '"alias"' || !text.includes('999')) throw Error('missing mutable command IR');
  commands[0].args[0]='n';
 });`);
 const commands = [{ type: 'set' as const, args: ['"alias"', '3'] }];
 const result = success(evaluateMvu({ action: 'message', compatibility: config, state: runtimeState({ n: 1 }), commands, text: '<UpdateVariable>_.set("n",999);</UpdateVariable>' }));
 assert.deepEqual(result.state.values.stat_data, { n: 3 });
 assert.equal(result.successCount, 1);
 assert.deepEqual(commands, [{ type: 'set', args: ['"alias"', '3'] }]);
});

test('native business sibling writes report their actual root and path', () => {
 const config = compatibility(`registerMvuSchema(z.object({n:z.number()})); eventOn(Mvu.events.SINGLE_VARIABLE_UPDATED,(data,path,oldValue,newValue)=>{
  if(path!=='stat_data_note' || data.stat_data_note!=='new' || oldValue!=='old' || newValue!=='new') throw Error('incorrect native metadata arguments');
 });`);
 const values = runtimeState({ n: 1 }); values.values.stat_data_note = 'old';
 const result = success(evaluateMvu({ action: 'item', compatibility: config, state: values, actor: 'user', operation: { op: 'replace', path: 'stat_data_note', value: 'new' } }));
 assert.equal(result.state.values.stat_data_note, 'new');
 assert.deepEqual(result.state.values.stat_data, { n: 1 });
});

test('VM microtask timeouts preserve the caller async-hook context and later execution', () => {
 const storage = new AsyncLocalStorage<{ owner: string }>();
 storage.run({ owner: 'native caller' }, () => {
  const before = executionAsyncId();
  const error = failure(evaluateMvu({ action: 'initialize', compatibility: compatibility('await Promise.resolve(); while(true){}'), state: runtimeState({ n: 1 }) }));
  assert.match(error.reason, /timed out|interrupted/i);
  assert.equal(executionAsyncId(), before);
  assert.deepEqual(storage.getStore(), { owner: 'native caller' });
  assert.deepEqual(success(evaluateMvu({ action: 'initialize', compatibility: compatibility('registerMvuSchema(z.object({n:z.number()}));'), state: runtimeState({ n: 1 }) })).state.values.stat_data, { n: 1 });
 });
});

test('the supervised program returns only final JSON and never reads a thrown VM error', () => {
 assert.equal(runMvuVmScripts({ scripts: ['globalThis.value=2;', 'globalThis.value+=3;'], resultExpression: 'JSON.stringify({value:globalThis.value})' }), '{"value":5}');
 assert.throws(() => runMvuVmScripts({ scripts: ['throw {get stack(){while(true){}},get message(){while(true){}}};'], resultExpression: 'JSON.stringify({ok:true})' }), error => error instanceof MvuExecutionError && /timed out|interrupted/.test(error.diagnostic.reason));
});

// Catches projecting packet schemas over legal native business fields at callback commits.
test('original packet registration and events preserve same-named native business keys', () => {
 const state: VariableRuntimeState = { values: { stat_data: { n: 1 }, schema: 7, display_data: 'native' }, mvu: { schema: { type: 'object', properties: { n: { type: 'number' } } } } };
 const config = compatibility(`registerVariableSchema(z.object({stat_data:z.object({n:z.number()})}),{type:'message'});
 eventOn(Mvu.events.VARIABLE_INITIALIZED,packet=>{packet.stat_data.n=3;packet.display_data={note:'callback'};});`);
 const result = success(evaluateMvu({ action: 'initialize', compatibility: config, state }));
 assert.deepEqual(result.state.values, { stat_data: { n: 3 }, schema: 7, display_data: 'native' });
 assert.deepEqual(result.state.mvu?.display_data, { note: 'callback' });
 assert.deepEqual(state.values.stat_data, { n: 1 });
});

// Catches rebuilding original packet identity at the before-message callback boundary.
test('before-message and both ended callbacks retain the original mutable packet identities', () => {
 const config = compatibility(`let current,previous;
 eventOn(Mvu.events.VARIABLE_UPDATE_STARTED,packet=>{current=packet;});
 eventOn(Mvu.events.VARIABLE_UPDATE_ENDED,(packet,before)=>{if(packet!==current)throw Error('current identity');previous=before;before.stat_data={n:8};});
 eventOn(Mvu.events.VARIABLE_UPDATE_ENDED+'_for_zod',(packet,before)=>{if(packet!==current||before!==previous||before.stat_data.n!==8)throw Error('ended identity');});
 eventOn(Mvu.events.BEFORE_MESSAGE_UPDATE,context=>{if(context.variables!==current)throw Error('before identity');context.message_content='accepted';});`);
 const result = success(evaluateMvu({ action: 'message', compatibility: config, state: runtimeState({ n: 1 }), text: '_.set("n",2);', messageContent: 'reply' }));
 assert.equal(result.messageContent, 'accepted');
 assert.deepEqual(result.state.values.stat_data, { n: 2 });
});

test('native-root SINGLE callbacks retain inserted replaced and deleted business fields through ended events', () => {
 const state = createMvuState({ n: 1 });
 state.values.hp = 1; state.values.note = 'old'; state.values.obsolete = 'remove';
 const before = structuredClone(state);
 const config = compatibility(`let packet;
 eventOn(Mvu.events.VARIABLE_UPDATE_STARTED,value=>{packet=value;});
 eventOn(Mvu.events.SINGLE_VARIABLE_UPDATED,(data,path)=>{
  if(path!=='hp')throw Error('incorrect native path');
  data.note='derived';data.added={n:7};delete data.obsolete;data.stat_data={n:5};
 });
 eventOn(Mvu.events.VARIABLE_UPDATE_ENDED,value=>{
  if(value!==packet||value.note!=='derived'||value.added.n!==7||'obsolete' in value||value.stat_data.n!==5)throw Error('lost native callback output');
 });`);
 const result = success(evaluateMvu({ action: 'item', compatibility: config, state, actor: 'user', operation: { op: 'replace', path: 'hp', value: 2 } }));
 assert.deepEqual(result.state.values, { stat_data: { n: 5 }, hp: 2, note: 'derived', added: { n: 7 } });
 assert.deepEqual(state, before);
});

for (const name of [MVU_EVENTS.VARIABLE_UPDATE_STARTED, MVU_EVENTS.COMMAND_PARSED, MVU_EVENTS.SINGLE_VARIABLE_UPDATED]) test(`Core scalar commands reconcile unrelated metadata introduced by ${name} callbacks`, () => {
 const state = createMvuState({ n: 1, list: [1] }), before = structuredClone(state);
 const argument = name === MVU_EVENTS.SINGLE_VARIABLE_UPDATED ? 'value' : 'value.stat_data';
 const config = compatibility(`let changed=false;
 eventOn(${JSON.stringify(name)},value=>{
  if(changed)return;changed=true;
  ${argument}.list.push({$arrayMeta:true,$meta:{extensible:true}});
 });`);
 const result = success(evaluateMvu({ action: 'message', compatibility: config, state, text: '_.add("n",1); _.add("n",1); _.insert("list",2);' }));
 assert.deepEqual(result.state.values.stat_data, { n: 3, list: [1, 2] });
 assert.equal(result.successCount, 3);
 assert.deepEqual(result.errors, []);
 assert.equal(((((result.state.mvu!.schema as JsonObject).properties as JsonObject).list) as JsonObject).extensible, true);
 assert.deepEqual(state, before);
});

test('scalar Core commands refresh sibling object schema after arbitrary callback structure changes', () => {
 const state = createMvuState({ n: 1, other: { old: 1 } });
 const config = compatibility(`eventOn(Mvu.events.COMMAND_PARSED,value=>{delete value.stat_data.other.old;value.stat_data.other.added='new';});`);
 const result = success(evaluateMvu({ action: 'message', compatibility: config, state, text: '_.add("n",1);' }));
 assert.deepEqual(result.state.values.stat_data, { n: 2, other: { added: 'new' } });
 const root = (result.state.mvu!.schema as JsonObject).properties as JsonObject;
 const properties = (root.other as JsonObject).properties as JsonObject;
 assert.equal(Object.hasOwn(properties, 'old'), false);
 assert.equal((properties.added as JsonObject).type, 'string');
 assert.deepEqual(state.values.stat_data, { n: 1, other: { old: 1 } });
});

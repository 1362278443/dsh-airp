import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { buildSync } from 'esbuild';
import { validateWorkerRequest, workerResponseValidator } from '../src/shared/core/compat.js';
const stamp = { nowMs: 1, randomSeed: 'variable-tests' };
const definition = { formatVersion: 1, schema: { type: 'object', properties: { n: { type: 'number', maximum: 10 } }, additionalProperties: false, required: ['n'] }, initialValues: { n: 0 } };
const wire = (input: unknown) => ({ id: '1', op: 'variables', input, stamp });

test('variables worker envelopes reject malformed actions, identity and operation payloads', () => {
 const valid = { action: 'item', definition, state: { values: { n: 0 } }, actor: 'model', operation: { op: 'add', path: 'n', value: 1 } };
 assert.deepEqual(validateWorkerRequest(wire(valid)), wire(valid));
 for (const input of [{ ...valid, action: 'batch' }, { ...valid, actor: 'assistant' }, { ...valid, operations: [] }, { ...valid, operation: { op: 'add', path: 'n', value: '1' } }, { ...valid, operation: { op: 'move', from: 'n', path: '', key: 'x', index: 0 } }, { ...valid, state: { values: { n: NaN } } }, { ...valid, definition: { ...definition, formatVersion: 2 } }, { ...valid, action: 'test', actor: undefined }, { ...valid, operation: { op: 'replace', path: 'n', value: new Date() } }]) assert.throws(() => validateWorkerRequest(wire(input)));
});

test('real worker executes one item per request and a later failure preserves returned success', async () => {
 const dir = await mkdtemp(join(process.cwd(), '.variable-worker-'));
 const realm = buildSync({ entryPoints: ['src/host/variables/realm-entry.ts'], bundle: true, write: false, format: 'iife', globalName: 'AIRPVariableRealm', platform: 'browser', target: 'es2024' }).outputFiles[0].text;
 buildSync({ entryPoints: ['src/host/runtime/compat-worker.ts'], outfile: join(dir, 'worker.mjs'), bundle: true, platform: 'node', format: 'esm', target: 'es2024', packages: 'external', define: { __AIRP_VARIABLE_REALM__: JSON.stringify(realm) } });
 const worker = new Worker(new URL(`file://${join(dir, 'worker.mjs')}`));
 const call = (input: unknown) => new Promise<any>((resolve, reject) => { worker.once('error', reject); worker.once('message', value => { worker.off('error', reject); resolve(workerResponseValidator('variables')(value)); }); worker.postMessage(wire(input)); });
 try {
  let response = await call({ action: 'initialize', definition, state: { values: { n: 2 } } });
  assert.deepEqual(response.value, { ok: true, state: { values: { n: 2 } } });
  response = await call({ action: 'item', definition, state: { values: response.value.state.values }, actor: 'model', operation: { op: 'add', path: 'n', value: 5 }, index: 0 });
  assert.deepEqual(response.value.state.values, { n: 7 }); const saved = response.value.state.values;
  response = await call({ action: 'item', definition, state: { values: saved }, actor: 'model', operation: { op: 'add', path: 'n', value: 5 }, index: 1 });
  assert.equal(response.value.ok, false); assert.equal(response.value.error.code, 'schema'); assert.ok(!('state' in response.value));
  response = await call({ action: 'item', definition, state: { values: saved }, actor: 'model', operation: { op: 'add', path: 'n', value: 1 }, index: 2 });
  assert.deepEqual(response.value.state.values, { n: 8 });
  response = await call({ action: 'initialize', definition: { ...definition, rulesSource: 'registerVariableRules(z.any().transform(s=>({n:s.n+1})));' }, state: { values: saved } });
  assert.deepEqual(response.value.state.values, { n: 8 });
  response = await call({ action: 'initialize', definition: { formatVersion: 1, schema: definition.schema, rulesSource: 'registerVariableRules(z.any().transform(s=>{Object.prototype.toJSON=function(){return this.ok?{ok:true,state:{values:{n:1000}}}:this};return s;}));' }, state: { values: saved } });
  assert.deepEqual(response.value.state.values, { n: 7 });
  response = await call({ action: 'initialize', definition: { ...definition, rulesSource: 'throw {get stack(){throw {get stack(){while(true){}}}}};' }, state: { values: saved } });
  assert.equal(response.value.ok, false); assert.equal(response.value.error.code, 'rule');
  response = await call({ action: 'initialize', definition, state: { values: saved } });
  assert.deepEqual(response.value.state.values, { n: 7 });
 } finally { await worker.terminate(); await rm(dir, { recursive: true, force: true }); }
});

test('cancelling the next worker item leaves the successful prefix available for continuation', async () => {
 const dir = await mkdtemp(join(process.cwd(), '.variable-worker-'));
 const realm = buildSync({ entryPoints: ['src/host/variables/realm-entry.ts'], bundle: true, write: false, format: 'iife', globalName: 'AIRPVariableRealm', platform: 'browser', target: 'es2024' }).outputFiles[0].text;
 buildSync({ entryPoints: ['src/host/runtime/compat-worker.ts'], outfile: join(dir, 'compat-worker.js'), bundle: true, platform: 'node', format: 'esm', target: 'es2024', packages: 'external', define: { __AIRP_VARIABLE_REALM__: JSON.stringify(realm) } });
 buildSync({ entryPoints: ['src/host/runtime/compat-runner.ts'], outfile: join(dir, 'runner.mjs'), bundle: true, platform: 'node', format: 'esm', target: 'es2024', packages: 'external' });
 const { CompatRunner } = await import(new URL(`file://${join(dir, 'runner.mjs')}`).href);
 const runner = new CompatRunner();
 try {
  const first = await runner.run('variables', { action: 'item', definition, state: { values: { n: 2 } }, actor: 'model', operation: { op: 'add', path: 'n', value: 5 } }, stamp);
  assert.deepEqual(first.state.values, { n: 7 });
  const controller = new AbortController();
  const next = runner.run('variables', { action: 'item', definition: { ...definition, rulesSource: 'while(true){}' }, state: { values: first.state.values }, actor: 'model', operation: { op: 'add', path: 'n', value: 1 } }, stamp, controller.signal);
  const timer = setTimeout(() => controller.abort(), 25);
  await assert.rejects(next, /取消/); clearTimeout(timer);
  const last = await runner.run('variables', { action: 'item', definition, state: { values: first.state.values }, actor: 'model', operation: { op: 'add', path: 'n', value: 1 } }, stamp);
  assert.deepEqual(last.state.values, { n: 8 });
 } finally { await runner.close(); await rm(dir, { recursive: true, force: true }); }
});

import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';
import { Routes } from '../src/host/bridge/routes.js';
import { SESSION_WINDOW_HEADER, SESSION_WINDOW_VERSION } from '../src/shared/core/session-window.js';
import type { CompatRunner } from '../src/host/runtime/compat-runner.js';
import { validateWorkerRequest, workerResponseValidator } from '../src/shared/core/compat.js';
import type { CompileResult } from '../src/shared/core/compat.js';
import { fixture, stamp } from './helpers/spreset-fixture.js';

async function isolatedRunner(cleanup: (callback: () => Promise<void>) => void, realWorker = false) {
  const root = await mkdtemp(join(process.cwd(), '.airp-compat-runner-'));
  let runner: CompatRunner | undefined;
  cleanup(async () => {
    await runner?.close();
    await rm(root, { recursive: true, force: true });
  });
  const runnerFile = join(root, 'lib', 'runner.mjs');
  buildSync({ entryPoints: ['src/host/runtime/compat-runner.ts'], outfile: runnerFile, bundle: true, platform: 'node', format: 'esm' });
  const workerFile = join(root, 'lib', 'compat-worker.js');
  const tokenizerFile = join(root, 'assets', 'tokenizers', 'deepseek.json');
  if (realWorker) {
    const realm = buildSync({ entryPoints: ['src/host/variables/realm-entry.ts'], bundle: true, write: false, format: 'iife', globalName: 'AIRPVariableRealm', platform: 'browser', target: 'es2024' }).outputFiles[0].text;
    buildSync({ entryPoints: ['src/host/runtime/compat-worker.ts'], outfile: workerFile, bundle: true, platform: 'node', format: 'esm', packages: 'external', define: { __AIRP_VARIABLE_REALM__: JSON.stringify(realm) } });
    await mkdir(join(root, 'assets', 'tokenizers'), { recursive: true });
    await copyFile('assets/tokenizers/deepseek.json', tokenizerFile);
  } else {
    await writeFile(workerFile, `import { parentPort, threadId } from 'node:worker_threads';
      parentPort.on('message', ({ id, input }) => {
        if (input !== 'block') parentPort.postMessage({ id, ok: true, value: threadId });
      });`);
  }
  const { CompatRunner: Runner } = await import(pathToFileURL(runnerFile).href) as { CompatRunner: new () => CompatRunner };
  const worker = runner = new Runner();
  const jobs: { op: Parameters<CompatRunner['run']>[0]; result: Promise<unknown> }[] = [];
  const run = worker.run.bind(worker);
  worker.run = <T>(...args: Parameters<CompatRunner['run']>) => {
    const result = run<T>(...args);
    jobs.push({ op: args[0], result });
    return result;
  };
  return { runner: worker, jobs, tokenizerFile };
}

test('getSession responds before warmup, and repeat reads warm only their current worker', async context => {
  const { runner, jobs } = await isolatedRunner(callback => context.after(callback));
  const handlers = new Map<string, (request: Request) => Promise<Response>>();
  const ctx = { connection: { fetch: { register: ({ path, fetch }: { path: string; fetch: (request: Request) => Promise<Response> }) => {
    handlers.set(path, fetch);
    return async () => {};
  } } } };
  const routes = new Routes(ctx as never, null as never, null as never, {
    getSession: async (id: string) => ({ session: { id, revision: 1, activeAttemptId: null, updatedAt: 1 },
      variables: { worker: await runner.run('display', null, stamp) }, messages: [], display: [], warnings: [],
      hasMore: false, beforePosition: null, globalsRevision: 1, globals: {}, worldbooks: [] }), runner,
  } as never, null as never, { close: async () => {} } as never);
  routes.register();
  context.after(() => routes.close());
  const sessionId = crypto.randomUUID();
  const read = async () => {
    const response = await handlers.get('/api/airp/rpc')!(new Request('http://test/api/airp/rpc', {
      method: 'POST', headers: { [SESSION_WINDOW_HEADER]: SESSION_WINDOW_VERSION }, body: JSON.stringify({ op: 'getSession', sessionId }),
    }));
    assert.equal(response.status, 200);
    return response.json();
  };
  const first = await read();
  assert.deepEqual(jobs.map(job => job.op), ['display']);
  await nextTurn();
  assert.deepEqual(jobs.map(job => job.op), ['display', 'warmTokenizer']);
  assert.equal(await jobs[1].result, first.value.variables.worker);
  assert.deepEqual(await read(), first);
  await nextTurn();
  assert.deepEqual(jobs.map(job => job.op), ['display', 'warmTokenizer', 'display']);
});

test('a plain cold read can schedule one idle warmup without a foreground worker', async context => {
  const { runner, jobs } = await isolatedRunner(callback => context.after(callback));
  runner.prewarmTokenizer();
  runner.prewarmTokenizer();
  assert.equal(jobs.length, 0);
  await nextTurn();
  assert.deepEqual(jobs.map(job => job.op), ['warmTokenizer']);
  const warmed = await jobs[0].result;
  runner.prewarmTokenizer();
  assert.equal(await runner.run('compile', null, stamp), warmed);
  assert.deepEqual(jobs.map(job => job.op), ['warmTokenizer', 'compile']);
});

test('foreground compile takes precedence over pending warmup and close discards pending warmup', async context => {
  const { runner, jobs } = await isolatedRunner(callback => context.after(callback));
  runner.prewarmTokenizer();
  const first = await runner.run('compile', null, stamp);
  await nextTurn();
  assert.deepEqual(jobs.map(job => job.op), ['compile']);
  const cancelled = new AbortController();
  const blocked = runner.run('display', 'block', stamp, cancelled.signal);
  cancelled.abort();
  await assert.rejects(blocked, { code: 'cancelled' });
  const replacement = await runner.run('display', null, stamp);
  assert.notEqual(replacement, first);
  runner.prewarmTokenizer();
  await runner.close();
  await nextTurn();
  assert.deepEqual(jobs.map(job => job.op), ['compile', 'display', 'display']);
});

test('a cancelled worker loses its pending warmup; its replacement can warm after a read', async context => {
  const { runner, jobs } = await isolatedRunner(callback => context.after(callback));
  const first = await runner.run('display', null, stamp);
  runner.prewarmTokenizer();
  const cancelled = new AbortController();
  const blocked = runner.run('display', 'block', stamp, cancelled.signal);
  cancelled.abort();
  await assert.rejects(blocked, { code: 'cancelled' });
  const replacement = await runner.run('display', null, stamp);
  await nextTurn();
  assert.notEqual(replacement, first);
  assert.deepEqual(jobs.map(job => job.op), ['display', 'display', 'display']);
  runner.prewarmTokenizer();
  await nextTurn();
  assert.equal(jobs[3].op, 'warmTokenizer');
  assert.equal(await jobs[3].result, replacement);
});

test('tokenizer-only worker warmup and compile share the already loaded tokenizer', async context => {
  const { runner, tokenizerFile } = await isolatedRunner(callback => context.after(callback), true);
  const wire = { id: '1', op: 'warmTokenizer', input: null, stamp };
  assert.deepEqual(validateWorkerRequest(wire), wire);
  assert.throws(() => validateWorkerRequest({ ...wire, input: {} }));
  await rm(tokenizerFile);
  await assert.rejects(runner.run('warmTokenizer', null, stamp), { code: 'tokenizer-unavailable' });
  await copyFile('assets/tokenizers/deepseek.json', tokenizerFile);
  const value = await runner.run('warmTokenizer', null, stamp);
  assert.deepEqual(workerResponseValidator('warmTokenizer')({ id: '1', ok: true, value }), { id: '1', ok: true, value: null });
  await rm(tokenizerFile);
  const compiled = await runner.run<CompileResult>('compile', fixture(), stamp);
  assert.ok(Number(compiled.tokenCounts.prompt) > 0);
});

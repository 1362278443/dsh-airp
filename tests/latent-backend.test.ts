import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { once } from 'node:events';
import { LatentBackend, cancelLatentGeneration } from '../src/host/images/backends/latent.js';
import { ImageBackendError } from '../src/host/images/backends/types.js';
import type { ImageGenerateInput, ImageProgress } from '../src/host/images/backends/types.js';
import type { LatentConfig } from '../src/shared/images/index.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN2QAAAAASUVORK5CYII=', 'base64');
const secret = 'lat_sk_private/+key';
const config: LatentConfig = { resolution: 'portrait', steps: 8, sampler: 'euler', scheduler: 'sgm_uniform', promptPresetId: '' };
const signal = () => new AbortController().signal;
function job(status: string, overrides: Record<string, unknown> = {}) {
  return { id: 'remote-job', status, prompt: 'native prompt', negativePrompt: 'native negative', seed: 241, width: 920, height: 1536, steps: 12, sampler: 'er_sde', scheduler: 'beta57', progress: null, artworkId: status === 'succeeded' ? 'native-artwork' : null, errorCode: null, ...overrides };
}
function json(res: ServerResponse, value: unknown, status = 200) { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); }
async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
}
async function httpFixture(handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>) {
  const server = createServer((req, res) => { void Promise.resolve().then(() => handler(req, res)).catch(error => { res.statusCode = 500; res.end(String(error)); }); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  return { url: `http://127.0.0.1:${address.port}`, async dispose() { server.closeAllConnections(); const { promise, resolve, reject } = Promise.withResolvers<void>(); server.close(error => error ? reject(error) : resolve()); await promise; } };
}

test('Latent submits native weighted prompts, reports remote progress and downloads authenticated real bytes', async () => {
  const progress: ImageProgress[] = []; let polls = 0, submissions = 0;
  const http = await httpFixture(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer ' + secret);
    if (req.url === '/api/generate/status') { assert.equal(req.method, 'GET'); json(res, { workersOnline: 2, queued: 3 }); }
    else if (req.url === '/api/generate') {
      assert.equal(req.method, 'POST'); assert.equal(req.headers['content-type'], 'application/json');
      assert.match(String(req.headers['idempotency-key']), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
      assert.deepEqual(await body(req), { prompt: '(harbor:1.5)', negativePrompt: '(fog:0.5)', seed: 42, resolution: 'portrait', steps: 8, sampler: 'euler', scheduler: 'sgm_uniform' });
      submissions++; json(res, job('queued'), 202);
    } else if (req.url === '/api/generate/remote-job') {
      assert.equal(req.method, 'GET'); polls++;
      json(res, polls === 1 ? job('leased') : polls === 2 ? job('running', { progress: 37 }) : job('succeeded'));
    } else if (req.url === '/api/media/native-artwork?size=preview') {
      assert.equal(req.method, 'GET'); res.writeHead(200, { 'content-type': 'image/png' }); res.end(png);
    } else assert.fail('Unexpected request: ' + req.method + ' ' + req.url);
  });
  try {
    const output = await new LatentBackend(config, secret, http.url, 1).generate({ prompt: '1.5::harbor::', negative: '0.5::fog::', seed: 42, signal: signal(), onProgress: value => progress.push(value) });
    assert.deepEqual(Buffer.from(output.bytes.buffer, output.bytes.byteOffset, output.bytes.byteLength), png); assert.equal(output.mediaType, 'image/png');
    assert.equal(output.width, 1); assert.equal(output.height, 1); assert.equal(output.seed, 241);
    const { model: _model, createdAt: _createdAt, ...nativeMeta } = output.meta;
    assert.deepEqual(nativeMeta, { backend: 'latent', width: 1, height: 1, seed: 241, prompt: 'native prompt', negative: 'native negative', steps: 12, sampler: 'er_sde', scheduler: 'beta57' });
    assert.deepEqual(progress, [
      { phase: 'queued-remote', remoteTaskId: 'remote-job' },
      { phase: 'queued-remote', remoteTaskId: 'remote-job' },
      { phase: 'generating', percent: 37, remoteTaskId: 'remote-job' },
      { phase: 'generating', percent: 100, remoteTaskId: 'remote-job' },
    ]);
    assert.equal(submissions, 1); assert.equal(polls, 3);
  } finally { await http.dispose(); }
});

test('Latent applies configured positivePrefix, positiveSuffix and negativePrefix before weight conversion', async () => {
  let submitted: Record<string, unknown> | undefined;
  const http = await httpFixture(async (req, res) => {
    if (req.url === '/api/generate/status') json(res, { workersOnline: 1, queued: 0 });
    else if (req.url === '/api/generate') { submitted = await body(req); json(res, job('succeeded'), 202); }
    else if (req.url === '/api/media/native-artwork?size=preview') { res.writeHead(200, { 'content-type': 'image/png' }); res.end(png); }
    else assert.fail('Unexpected request: ' + req.method + ' ' + req.url);
  });
  try {
    await new LatentBackend(config, secret, http.url, 1).generate({ prompt: '1.2::harbor::', negative: 'fog', positivePrefix: 'watercolor', positiveSuffix: 'masterpiece', negativePrefix: 'lowres', signal: signal() });
    assert.equal(submitted?.prompt, 'watercolor, (harbor:1.2), masterpiece');
    assert.equal(submitted?.negativePrompt, 'lowres, fog');
  } finally { await http.dispose(); }
});

test('Latent resume queries the original job without capacity checks or resubmission', async () => {
  const requests: string[] = [], progress: ImageProgress[] = []; let polls = 0;
  const http = await httpFixture((req, res) => {
    requests.push(req.method + ' ' + req.url); assert.equal(req.headers.authorization, 'Bearer ' + secret);
    if (req.url === '/api/generate/original-job') json(res, ++polls === 1 ? job('running', { id: 'original-job', progress: null }) : job('succeeded', { id: 'original-job' }));
    else if (req.url === '/api/media/native-artwork?size=preview') res.end(png);
    else assert.fail('Resume must not submit or check worker capacity');
  });
  try {
    const output = await new LatentBackend(config, secret, http.url, 1).resume({ prompt: '', signal: signal(), onProgress: value => progress.push(value) }, 'original-job');
    assert.deepEqual(Buffer.from(output.bytes.buffer, output.bytes.byteOffset, output.bytes.byteLength), png);
    assert.deepEqual(requests, ['GET /api/generate/original-job', 'GET /api/generate/original-job', 'GET /api/media/native-artwork?size=preview']);
    assert.deepEqual(progress[0], { phase: 'generating', remoteTaskId: 'original-job' });
    assert.ok(progress.every(value => value.remoteTaskId === 'original-job'));
  } finally { await http.dispose(); }
});

test('Latent queued and running jobs fail with a redacted native error code', async () => {
  let polls = 0; const progress: ImageProgress[] = [];
  const variants = [secret, encodeURIComponent(secret), Buffer.from(secret).toString('base64')];
  const http = await httpFixture((req, res) => {
    if (req.url === '/api/generate/status') json(res, { workersOnline: 1, queued: 0 });
    else if (req.url === '/api/generate') json(res, job('queued'), 202);
    else if (req.url === '/api/generate/remote-job') json(res, ++polls === 1 ? job('running', { progress: 58 }) : job('failed', { errorCode: 'out_of_memory ' + variants.join(' ') }));
    else assert.fail('Failed job must not download media');
  });
  try {
    await assert.rejects(new LatentBackend(config, secret, http.url, 1).generate({ prompt: 'harbor', signal: signal(), onProgress: value => progress.push(value) }), error => {
      assert.ok(error instanceof ImageBackendError); assert.equal(error.code, 'backend_error'); assert.match(error.message, /out_of_memory/);
      for (const value of variants) assert.ok(!error.message.includes(value));
      return true;
    });
    assert.deepEqual(progress, [{ phase: 'queued-remote', remoteTaskId: 'remote-job' }, { phase: 'generating', percent: 58, remoteTaskId: 'remote-job' }]);
  } finally { await http.dispose(); }
});

test('Latent remotely cancelled jobs surface aborted without further submission', async () => {
  const http = await httpFixture((req, res) => { assert.equal(req.method, 'GET'); assert.equal(req.url, '/api/generate/remote-job'); json(res, job('cancelled')); });
  try { await assert.rejects(new LatentBackend(config, secret, http.url, 1).resume({ prompt: 'harbor', signal: signal() }, 'remote-job'), { code: 'aborted' }); }
  finally { await http.dispose(); }
});

test('Latent offline generation never submits', async () => {
  const requests: string[] = [];
  const http = await httpFixture((req, res) => { requests.push(req.method + ' ' + req.url); assert.equal(req.headers.authorization, 'Bearer ' + secret); json(res, { workersOnline: 0, queued: 7 }); });
  try {
    await assert.rejects(new LatentBackend(config, secret, http.url, 1).generate({ prompt: 'harbor', signal: signal() }), error => { assert.ok(error instanceof ImageBackendError); assert.equal(error.code, 'backend_error'); assert.match(error.message, /No Latent GPU workers.*not submitted/); return true; });
    assert.deepEqual(requests, ['GET /api/generate/status']);
  } finally { await http.dispose(); }
});

test('Latent cancellation authenticates its endpoint and only accepts terminal not_cancellable conflicts', async () => {
  let responseStatus = 200, errorCode = ''; const requests: string[] = [];
  const http = await httpFixture((req, res) => {
    requests.push(req.method + ' ' + req.url); assert.equal(req.headers.authorization, 'Bearer ' + secret);
    json(res, responseStatus === 200 ? { ok: true } : { error: errorCode, message: secret }, responseStatus);
  });
  try {
    await cancelLatentGeneration('remote-job', secret, signal(), http.url);
    responseStatus = 409; errorCode = 'not_cancellable'; await cancelLatentGeneration('remote-job', secret, undefined, http.url);
    errorCode = 'unexpected_conflict';
    await assert.rejects(cancelLatentGeneration('remote-job', secret, signal(), http.url), error => { assert.ok(error instanceof ImageBackendError); assert.equal(error.code, 'backend_error'); assert.match(error.message, /unexpected_conflict/); assert.ok(!error.message.includes(secret)); return true; });
    responseStatus = 500; errorCode = 'cancel_failed';
    await assert.rejects(cancelLatentGeneration('remote-job', secret, signal(), http.url), { code: 'backend_error' });
    assert.deepEqual(requests, Array(4).fill('POST /api/generate/remote-job/cancel'));
  } finally { await http.dispose(); }
});

test('Latent rejects invalid prompts, converted lengths, seeds, settings and unsupported inputs before network access', async () => {
  let requests = 0; const http = await httpFixture((_req, res) => { requests++; json(res, { workersOnline: 1, queued: 0 }); });
  const invalidInputs: Array<Partial<ImageGenerateInput>> = [
    { prompt: '' }, { prompt: 'a'.repeat(2001) }, { negative: 'a'.repeat(2001) },
    { prompt: '{' + 'a'.repeat(1998) + '}' }, { negative: '{' + 'a'.repeat(1998) + '}' },
    ...[-1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity].map(seed => ({ seed })),
    { referenceImages: [{ bytes: png, mediaType: 'image/png', name: 'reference' }] },
    { characters: [{ name: 'Mira', prompt: 'silver hair' }] },
  ];
  const invalidConfigs: LatentConfig[] = [
    ...[7, 13, 8.5, NaN].map(steps => ({ ...config, steps })),
    { ...config, resolution: 'wide' as LatentConfig['resolution'] },
    { ...config, sampler: 'euler_a' as LatentConfig['sampler'] },
    { ...config, scheduler: 'normal' as LatentConfig['scheduler'] },
  ];
  try {
    for (const invalid of invalidInputs) await assert.rejects(new LatentBackend(config, secret, http.url, 1).generate({ prompt: 'harbor', signal: signal(), ...invalid }), { code: 'invalid_args' });
    for (const invalid of invalidConfigs) await assert.rejects(new LatentBackend(invalid, secret, http.url, 1).generate({ prompt: 'harbor', signal: signal() }), { code: 'invalid_args' });
    await assert.rejects(new LatentBackend(config, secret, http.url, 1).resume({ prompt: 'harbor', signal: signal() }, ''), { code: 'invalid_args' });
    await assert.rejects(cancelLatentGeneration('', secret, signal(), http.url), { code: 'invalid_args' });
    assert.equal(requests, 0);
  } finally { await http.dispose(); }
});

test('Latent requires a key for generation, resume and cancellation', async () => {
  let requests = 0; const http = await httpFixture((_req, res) => { requests++; res.end(); });
  try {
    for (const missing of ['', '   ']) {
      const backend = new LatentBackend(config, missing, http.url, 1), input = { prompt: 'harbor', signal: signal() };
      await assert.rejects(backend.generate(input), { code: 'not_configured' });
      await assert.rejects(backend.resume(input, 'remote-job'), { code: 'not_configured' });
      await assert.rejects(cancelLatentGeneration('remote-job', missing, signal(), http.url), { code: 'not_configured' });
    }
    assert.equal(requests, 0);
  } finally { await http.dispose(); }
});

test('Latent accepts boundary values, omits random seed and legacy fields, and uses a fresh submission key', async () => {
  const bodies: Array<Record<string, unknown>> = [], keys: string[] = [];
  const http = await httpFixture(async (req, res) => {
    if (req.url === '/api/generate/status') json(res, { workersOnline: 1, queued: 0 });
    else if (req.url === '/api/generate') { bodies.push(await body(req)); keys.push(String(req.headers['idempotency-key'])); json(res, job('succeeded'), 202); }
    else if (req.url === '/api/media/native-artwork?size=preview') res.end(png);
    else assert.fail('Unexpected request');
  });
  const cases: Array<{ settings: LatentConfig; prompt: string; negative?: string; seed?: number }> = [
    { settings: config, prompt: 'a', seed: 0 },
    { settings: { ...config, resolution: 'square', steps: 12, sampler: 'res_multistep', scheduler: 'beta' }, prompt: 'a'.repeat(2000), negative: 'b'.repeat(2000), seed: Number.MAX_SAFE_INTEGER },
    { settings: { ...config, resolution: 'landscape', sampler: 'er_sde', scheduler: 'beta57' }, prompt: 'harbor' },
    { settings: { ...config, scheduler: 'linear_quadratic', promptPresetId: 'local-prompt-preset' }, prompt: 'harbor', negative: '' },
  ];
  try {
    for (const value of cases) await new LatentBackend(value.settings, secret, http.url, 1).generate({ prompt: value.prompt, negative: value.negative, seed: value.seed, signal: signal() });
    for (let i = 0; i < cases.length; i++) {
      const value = cases[i];
      assert.deepEqual(bodies[i], { prompt: value.prompt, negativePrompt: value.negative ?? '', ...(value.seed === undefined ? {} : { seed: value.seed }), resolution: value.settings.resolution, steps: value.settings.steps, sampler: value.settings.sampler, scheduler: value.settings.scheduler });
    }
    assert.equal(new Set(keys).size, cases.length);
    for (const key of keys) assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  } finally { await http.dispose(); }
});

test('Latent quota, queue and unrelated conflict errors preserve retry details, redact keys and do not resubmit', async () => {
  for (const [status, code] of [[429, 'quota_exhausted'], [503, 'queue_full'], [409, 'unexpected_conflict']] as const) {
    let submissions = 0;
    const variants = [secret, encodeURIComponent(secret), Buffer.from(secret).toString('base64')];
    const http = await httpFixture((req, res) => {
      if (req.url === '/api/generate/status') json(res, { workersOnline: 1, queued: 0 });
      else { submissions++; res.setHeader('retry-after', '3'); json(res, { error: code, message: variants.join(' ') }, status); }
    });
    try {
      await assert.rejects(new LatentBackend(config, secret, http.url, 1).generate({ prompt: 'harbor', signal: signal() }), error => {
        assert.ok(error instanceof ImageBackendError); assert.equal(error.code, status === 409 ? 'backend_error' : 'rate_limited'); assert.equal(error.retryAfterMs, 3000); assert.match(error.message, new RegExp(code));
        for (const value of variants) assert.ok(!error.message.includes(value));
        return true;
      });
      assert.equal(submissions, 1);
    } finally { await http.dispose(); }
  }
});

test('Latent network failures are uncertain and never resubmit an accepted or ambiguous job', async () => {
  for (const disconnectAt of ['submit', 'poll']) {
    let submissions = 0; const progress: ImageProgress[] = [];
    const http = await httpFixture((req, res) => {
      if (req.url === '/api/generate/status') json(res, { workersOnline: 1, queued: 0 });
      else if (req.url === '/api/generate') { submissions++; if (disconnectAt === 'submit') req.socket.destroy(); else json(res, job('queued'), 202); }
      else if (req.url === '/api/generate/remote-job') req.socket.destroy();
      else assert.fail('Network failure must not cancel or download');
    });
    try {
      await assert.rejects(new LatentBackend(config, secret, http.url, 1).generate({ prompt: 'harbor', signal: signal(), onProgress: value => progress.push(value) }), { code: 'uncertain' });
      assert.equal(submissions, 1);
      if (disconnectAt === 'poll') assert.deepEqual(progress, [{ phase: 'queued-remote', remoteTaskId: 'remote-job' }]);
    } finally { await http.dispose(); }
  }
});

test('Latent aborting local generate or resume preserves the remote task and never calls cancellation', async () => {
  for (const mode of ['generate', 'resume'] as const) {
    const controller = new AbortController(), requests: string[] = [], progress: ImageProgress[] = [];
    const http = await httpFixture((req, res) => {
      requests.push(req.method + ' ' + req.url);
      if (req.url === '/api/generate/status') json(res, { workersOnline: 1, queued: 0 });
      else if (req.url === '/api/generate') json(res, job('queued'), 202);
      else if (req.url === '/api/generate/remote-job') json(res, job('running', { progress: 50 }));
      else assert.fail('Local abort must not cancel the remote task');
    });
    try {
      const backend = new LatentBackend(config, secret, http.url, 1), input = { prompt: 'harbor', signal: controller.signal, onProgress: (value: ImageProgress) => { progress.push(value); if (value.phase === 'generating') controller.abort(); } };
      await assert.rejects(mode === 'generate' ? backend.generate(input) : backend.resume(input, 'remote-job'), { code: 'aborted' });
      assert.ok(progress.every(value => value.remoteTaskId === 'remote-job'));
      assert.deepEqual(requests, mode === 'generate' ? ['GET /api/generate/status', 'POST /api/generate', 'GET /api/generate/remote-job'] : ['GET /api/generate/remote-job']);
    } finally { await http.dispose(); }
  }
});

test('Latent rejects media redirects without forwarding its bearer key or resubmitting', async () => {
  let redirectedRequests = 0, submissions = 0;
  const http = await httpFixture((req, res) => {
    if (req.url === '/api/generate/status') json(res, { workersOnline: 1, queued: 0 });
    else if (req.url === '/api/generate') { submissions++; json(res, job('succeeded'), 202); }
    else if (req.url === '/api/media/native-artwork?size=preview') { res.writeHead(302, { location: '/unexpected-download' }); res.end(); }
    else { redirectedRequests++; res.end(png); }
  });
  try {
    await assert.rejects(new LatentBackend(config, secret, http.url, 1).generate({ prompt: 'harbor', signal: signal() }), { code: 'uncertain' });
    assert.equal(redirectedRequests, 0); assert.equal(submissions, 1);
  } finally { await http.dispose(); }
});

test('Latent instances sharing an account submit FIFO only after the previous remote job finishes', { timeout: 3000 }, async t => {
  const finishFirst = Promise.withResolvers<void>(), acceptedFirst = Promise.withResolvers<void>(), queuedSecond = Promise.withResolvers<void>();
  const submissions: string[] = [], progress: ImageProgress[] = [];
  let active: string | null = null, overlappingSubmission = false;
  t.after(() => finishFirst.resolve());
  const http = await httpFixture(async (req, res) => {
    if (req.url === '/api/generate/status') json(res, { workersOnline: 1, queued: 0 });
    else if (req.url === '/api/generate') {
      const prompt = String((await body(req)).prompt);
      submissions.push(prompt);
      if (active !== null) { overlappingSubmission = true; json(res, { error: 'too_many_active' }, 409); return; }
      active = prompt;
      json(res, job('queued', { id: prompt, prompt }), 202);
      if (prompt === 'first') acceptedFirst.resolve();
    } else if (req.url === '/api/generate/first' || req.url === '/api/generate/second') {
      const prompt = req.url.endsWith('/first') ? 'first' : 'second';
      if (prompt === 'first') await finishFirst.promise;
      active = null;
      json(res, job('succeeded', { id: prompt, prompt }));
    } else if (req.url === '/api/media/native-artwork?size=preview') res.end(png);
    else assert.fail('Unexpected request');
  });
  try {
    const first = new LatentBackend(config, secret, http.url, 1).generate({ prompt: 'first', signal: t.signal });
    const second = new LatentBackend(config, secret, http.url + '/', 1).generate({ prompt: 'second', signal: t.signal, onProgress: value => { progress.push(value); if (value.phase === 'queued') queuedSecond.resolve(); } });
    const outputs = Promise.all([first, second]);
    await Promise.race([Promise.all([acceptedFirst.promise, queuedSecond.promise]), outputs]);
    assert.deepEqual(submissions, ['first']);
    assert.deepEqual(progress[0], { phase: 'queued', ahead: 1 });
    finishFirst.resolve();
    assert.deepEqual((await outputs).map(output => output.meta.prompt), ['first', 'second']);
    assert.deepEqual(submissions, ['first', 'second']);
    assert.equal(overlappingSubmission, false);
  } finally { finishFirst.resolve(); await http.dispose(); }
});

test('Latent different accounts and backend endpoints can process remote jobs in parallel', { timeout: 3000 }, async t => {
  for (const partition of ['account', 'endpoint']) {
    const bothAccepted = Promise.withResolvers<void>(), active = new Set<string>();
    let submissions = 0, maximumActive = 0;
    t.after(() => bothAccepted.resolve());
    const handler = async (req: IncomingMessage, res: ServerResponse) => {
      if (req.url === '/api/generate/status') json(res, { workersOnline: 2, queued: 0 });
      else if (req.url === '/api/generate') {
        const prompt = String((await body(req)).prompt);
        active.add(prompt); maximumActive = Math.max(maximumActive, active.size);
        if (++submissions === 2) bothAccepted.resolve();
        json(res, job('queued', { id: prompt, prompt }), 202);
      } else if (req.url === '/api/generate/first' || req.url === '/api/generate/second') {
        await bothAccepted.promise;
        const prompt = req.url.endsWith('/first') ? 'first' : 'second';
        active.delete(prompt); json(res, job('succeeded', { id: prompt, prompt }));
      } else if (req.url === '/api/media/native-artwork?size=preview') res.end(png);
      else assert.fail('Unexpected request');
    };
    const firstHttp = await httpFixture(handler), secondHttp = partition === 'endpoint' ? await httpFixture(handler) : firstHttp;
    try {
      const outputs = await Promise.all([
        new LatentBackend(config, secret, firstHttp.url, 1).generate({ prompt: 'first', signal: t.signal }),
        new LatentBackend(config, partition === 'account' ? secret + '-other' : secret, secondHttp.url, 1).generate({ prompt: 'second', signal: t.signal }),
      ]);
      assert.deepEqual(outputs.map(output => output.meta.prompt), ['first', 'second']);
      assert.equal(submissions, 2); assert.equal(maximumActive, 2);
    } finally { bothAccepted.resolve(); await firstHttp.dispose(); if (secondHttp !== firstHttp) await secondHttp.dispose(); }
  }
});

test('Latent cancels a FIFO waiter without posting and lets the next waiter finish', { timeout: 3000 }, async t => {
  const finishFirst = Promise.withResolvers<void>(), acceptedFirst = Promise.withResolvers<void>();
  const waiter = new AbortController(), submissions: string[] = [];
  const tailProgress: ImageProgress[] = [];
  t.after(() => finishFirst.resolve());
  const http = await httpFixture(async (req, res) => {
    if (req.url === '/api/generate/status') json(res, { workersOnline: 1, queued: 0 });
    else if (req.url === '/api/generate') {
      const prompt = String((await body(req)).prompt); submissions.push(prompt);
      json(res, job('queued', { id: prompt, prompt }), 202);
      if (prompt === 'first') acceptedFirst.resolve();
    } else if (req.url === '/api/generate/first') { await finishFirst.promise; json(res, job('succeeded', { prompt: 'first' })); }
    else if (req.url === '/api/generate/tail') json(res, job('succeeded', { prompt: 'tail' }));
    else if (req.url === '/api/media/native-artwork?size=preview') res.end(png);
    else assert.fail('Cancelled waiter must not access the backend');
  });
  try {
    const first = new LatentBackend(config, secret, http.url, 1).generate({ prompt: 'first', signal: t.signal });
    const waiting = new LatentBackend(config, secret, http.url, 1).generate({ prompt: 'cancelled', signal: AbortSignal.any([waiter.signal, t.signal]) });
    const cancelled = assert.rejects(waiting, { code: 'aborted' });
    const tail = new LatentBackend(config, secret, http.url, 1).generate({ prompt: 'tail', signal: t.signal, onProgress: value => tailProgress.push(value) });
    const outputs = Promise.all([first, tail]);
    await Promise.race([acceptedFirst.promise, outputs]);
    assert.deepEqual(tailProgress[0], { phase: 'queued', ahead: 2 });
    waiter.abort(); await cancelled;
    assert.deepEqual(submissions, ['first']);
    finishFirst.resolve();
    assert.deepEqual((await outputs).map(output => output.meta.prompt), ['first', 'tail']);
    assert.deepEqual(submissions, ['first', 'tail']);
  } finally { waiter.abort(); finishFirst.resolve(); await http.dispose(); }
});

test('Latent waits after explicit too_many_active rejection without losing FIFO order', { timeout: 3000 }, async t => {
  const submissions: string[] = [], progress: ImageProgress[] = [];
  let externallyActive = true;
  const http = await httpFixture(async (req, res) => {
    if (req.url === '/api/generate/status') json(res, { workersOnline: 1, queued: 1 });
    else if (req.url === '/api/generate') {
      const prompt = String((await body(req)).prompt); submissions.push(prompt);
      if (externallyActive) json(res, { error: 'too_many_active' }, 409);
      else json(res, job('succeeded', { prompt }), 202);
    } else if (req.url === '/api/media/native-artwork?size=preview') res.end(png);
    else assert.fail('Unexpected request');
  });
  try {
    const outputs = await Promise.all([
      new LatentBackend(config, secret, http.url, 1).generate({ prompt: 'first', signal: t.signal, onProgress: value => { progress.push(value); if (value.phase === 'queued') externallyActive = false; } }),
      new LatentBackend(config, secret, http.url, 1).generate({ prompt: 'second', signal: t.signal }),
    ]);
    assert.deepEqual(outputs.map(output => output.meta.prompt), ['first', 'second']);
    assert.deepEqual(submissions, ['first', 'first', 'second']);
    assert.deepEqual(progress[0], { phase: 'queued', ahead: 1 });
  } finally { await http.dispose(); }
});

test('Latent cancellation during too_many_active waiting releases the account without another POST', { timeout: 3000 }, async t => {
  const controller = new AbortController(); let externallyActive = true, submissions = 0;
  const http = await httpFixture((req, res) => {
    if (req.url === '/api/generate/status') json(res, { workersOnline: 1, queued: 1 });
    else if (req.url === '/api/generate') { submissions++; json(res, externallyActive ? { error: 'too_many_active' } : job('succeeded'), externallyActive ? 409 : 202); }
    else if (req.url === '/api/media/native-artwork?size=preview') res.end(png);
    else assert.fail('Unexpected request');
  });
  try {
    await assert.rejects(new LatentBackend(config, secret, http.url, 1).generate({ prompt: 'cancelled', signal: AbortSignal.any([controller.signal, t.signal]), onProgress: value => { if (value.phase === 'queued') controller.abort(); } }), { code: 'aborted' });
    assert.equal(submissions, 1);
    externallyActive = false;
    const output = await new LatentBackend(config, secret, http.url, 1).generate({ prompt: 'next', signal: t.signal });
    assert.deepEqual(Buffer.from(output.bytes), png); assert.equal(submissions, 2);
  } finally { controller.abort(); await http.dispose(); }
});

test('Latent queued work survives accepted or ambiguous disconnects without reposting the failed task', { timeout: 3000 }, async t => {
  for (const disconnectAt of ['submit', 'poll', 'conflict-body']) {
    const submissions: string[] = [];
    const http = await httpFixture(async (req, res) => {
      if (req.url === '/api/generate/status') json(res, { workersOnline: 1, queued: 0 });
      else if (req.url === '/api/generate') {
        const prompt = String((await body(req)).prompt); submissions.push(prompt);
        if (prompt === 'next') json(res, job('succeeded', { prompt }), 202);
        else if (disconnectAt === 'poll') json(res, job('queued'), 202);
        else {
          if (disconnectAt === 'conflict-body') { res.writeHead(409, { 'content-type': 'application/json' }); res.write('{"error":"too_many_active"'); }
          req.socket.destroy();
        }
      } else if (req.url === '/api/generate/remote-job') req.socket.destroy();
      else if (req.url === '/api/media/native-artwork?size=preview') res.end(png);
      else assert.fail('Disconnect must not cancel or resubmit the failed task');
    });
    try {
      const failed = new LatentBackend(config, secret, http.url, 1).generate({ prompt: 'failed', signal: t.signal });
      const next = new LatentBackend(config, secret, http.url, 1).generate({ prompt: 'next', signal: t.signal });
      const [failure, output] = await Promise.allSettled([failed, next]);
      assert.equal(failure.status, 'rejected');
      if (failure.status === 'rejected') { assert.ok(failure.reason instanceof ImageBackendError); assert.equal(failure.reason.code, 'uncertain'); }
      assert.equal(output.status, 'fulfilled');
      if (output.status === 'fulfilled') assert.deepEqual(Buffer.from(output.value.bytes), png);
      assert.deepEqual(submissions, ['failed', 'next']);
    } finally { await http.dispose(); }
  }
});

test('Latent resumed remote work holds the account queue without resubmitting', { timeout: 3000 }, async t => {
  const finishResume = Promise.withResolvers<void>(), resumed = Promise.withResolvers<void>(), queuedNext = Promise.withResolvers<void>();
  let polls = 0, submissions = 0;
  t.after(() => finishResume.resolve());
  const http = await httpFixture(async (req, res) => {
    if (req.url === '/api/generate/original-job') {
      if (++polls === 1) json(res, job('running', { id: 'original-job' }));
      else { await finishResume.promise; json(res, job('succeeded', { id: 'original-job', prompt: 'resumed' })); }
    } else if (req.url === '/api/generate/status') json(res, { workersOnline: 1, queued: 0 });
    else if (req.url === '/api/generate') { submissions++; json(res, job('succeeded', { prompt: 'next' }), 202); }
    else if (req.url === '/api/media/native-artwork?size=preview') res.end(png);
    else assert.fail('Unexpected request');
  });
  try {
    const original = new LatentBackend(config, secret, http.url, 1).resume({ prompt: '', signal: t.signal, onProgress: value => { if (value.phase === 'generating') resumed.resolve(); } }, 'original-job');
    const next = new LatentBackend(config, secret, http.url, 1).generate({ prompt: 'next', signal: t.signal, onProgress: value => { if (value.phase === 'queued') queuedNext.resolve(); } });
    const outputs = Promise.all([original, next]);
    await Promise.race([Promise.all([resumed.promise, queuedNext.promise]), outputs]);
    assert.equal(submissions, 0);
    finishResume.resolve();
    assert.deepEqual((await outputs).map(output => output.meta.prompt), ['resumed', 'next']);
    assert.equal(submissions, 1);
  } finally { finishResume.resolve(); await http.dispose(); }
});

test('Latent remote cancellation is not blocked by the active account queue', { timeout: 3000 }, async t => {
  const finishCancellation = Promise.withResolvers<void>(), accepted = Promise.withResolvers<void>();
  let submissions = 0, cancellations = 0;
  t.after(() => finishCancellation.resolve());
  const http = await httpFixture(async (req, res) => {
    if (req.url === '/api/generate/status') json(res, { workersOnline: 1, queued: 0 });
    else if (req.url === '/api/generate') {
      if (++submissions === 1) json(res, job('queued'), 202);
      else json(res, job('succeeded', { prompt: 'next' }), 202);
    } else if (req.url === '/api/generate/remote-job') { await finishCancellation.promise; json(res, job('cancelled')); }
    else if (req.url === '/api/generate/remote-job/cancel') { cancellations++; finishCancellation.resolve(); json(res, { ok: true }); }
    else if (req.url === '/api/media/native-artwork?size=preview') res.end(png);
    else assert.fail('Unexpected request');
  });
  try {
    const first = new LatentBackend(config, secret, http.url, 1).generate({ prompt: 'first', signal: t.signal, onProgress: value => { if (value.remoteTaskId) accepted.resolve(); } });
    const cancelled = assert.rejects(first, { code: 'aborted' });
    const next = new LatentBackend(config, secret, http.url, 1).generate({ prompt: 'next', signal: t.signal });
    await Promise.race([accepted.promise, next]);
    assert.equal(submissions, 1);
    await cancelLatentGeneration('remote-job', secret, t.signal, http.url);
    await cancelled;
    assert.equal((await next).meta.prompt, 'next');
    assert.equal(cancellations, 1); assert.equal(submissions, 2);
  } finally { finishCancellation.resolve(); await http.dispose(); }
});

test('Latent locally aborted active work releases FIFO while the next task waits for remote completion', { timeout: 3000 }, async t => {
  const controller = new AbortController(), rejectedNext = Promise.withResolvers<void>();
  const submissions: string[] = []; let remotelyActive = false, busyRejections = 0, cancellations = 0;
  const http = await httpFixture(async (req, res) => {
    if (req.url === '/api/generate/status') json(res, { workersOnline: 1, queued: 0 });
    else if (req.url === '/api/generate') {
      const prompt = String((await body(req)).prompt); submissions.push(prompt);
      if (prompt === 'first') { remotelyActive = true; json(res, job('queued'), 202); }
      else if (remotelyActive) { busyRejections++; json(res, { error: 'too_many_active' }, 409); }
      else json(res, job('succeeded', { prompt }), 202);
    } else if (req.url?.endsWith('/cancel')) { cancellations++; json(res, { ok: true }); }
    else if (req.url === '/api/media/native-artwork?size=preview') res.end(png);
    else assert.fail('Local abort must stop polling without cancelling or resubmitting');
  });
  try {
    const first = new LatentBackend(config, secret, http.url, 1).generate({ prompt: 'first', signal: AbortSignal.any([controller.signal, t.signal]), onProgress: value => { if (value.remoteTaskId) controller.abort(); } });
    const aborted = assert.rejects(first, { code: 'aborted' });
    const next = new LatentBackend(config, secret, http.url, 1).generate({ prompt: 'next', signal: t.signal, onProgress: value => { if (value.phase === 'queued' && busyRejections > 0) rejectedNext.resolve(); } });
    await Promise.all([aborted, Promise.race([rejectedNext.promise, next])]);
    assert.deepEqual(submissions, ['first', 'next']);
    remotelyActive = false;
    assert.equal((await next).meta.prompt, 'next');
    assert.deepEqual(submissions, ['first', 'next', 'next']);
    assert.equal(cancellations, 0);
  } finally { controller.abort(); await http.dispose(); }
});

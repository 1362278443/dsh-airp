import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiFailure, generate } from '../src/client/core/api.js';

const id = '00000000-0000-4000-8000-000000000001';
const request = { sessionId: id, expectedRevision: 1, requestId: id, action: 'normal' as const, input: '港口', view: { isMobile: false, firstDisplayedMessageId: null, inputText: '港口' } };

test('generation posts one command and reads the HTTP acceptance receipt', async t => {
  const signal = new AbortController().signal;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'api/airp/generate');
    assert.deepEqual(JSON.parse(options.body), request);
    assert.equal(options.signal, signal);
    return Response.json({ ok: true, value: { attemptId: id, status: 'running' } }, { status: 202 });
  });
  assert.deepEqual(await generate(request, signal), { attemptId: id, status: 'running' });
});

test('unaccepted requests retain the server reason and unrelated receipts are not treated as success', async t => {
  const signal = new AbortController().signal;
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: false, error: { code: 'busy', message: '正在生成' } }, { status: 409 }));
  await assert.rejects(generate(request, signal), (error: unknown) => error instanceof ApiFailure && error.detail.code === 'busy');
  fetch.mock.mockImplementation(async () => Response.json({ ok: true, value: { attemptId: crypto.randomUUID(), status: 'running' } }, { status: 202 }));
  await assert.rejects(generate(request, signal), /生成回执与请求不符/);
});

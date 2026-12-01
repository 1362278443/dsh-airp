import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { Context } from '@deepseek-ai/cordis';
import { installConnection, type ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client';
import { installNativePromptRecovery } from '../src/client/chat/native-prompt-recovery.js';

test('the native prompt carrier recovers a lost receipt after reconnect and accepts the next prompt', async t => {
  const ctx = new Context();
  const sessionId = crypto.randomUUID();
  const deliveries: string[] = [];
  const inbox = new Map<string, string>();
  installConnection(ctx, { transport: { fetch: async (path, options) => {
    assert.equal(path, 'api/session/prompt');
    const { rpcId, payload: { args: { request } } } = JSON.parse(String(options.body));
    deliveries.push(request.requestId);
    if (!inbox.has(request.requestId)) inbox.set(request.requestId, request.content[0].text);
    if (deliveries.length === 1) {
      return new Promise((_, reject) => {
        options.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true });
      });
    }
    return Response.json({ type: 'server-response', rpcId, result: { ok: true, value: { accepted: true } } });
  } } });
  const connection = ctx.get('connection') as ConnectionHandle;
  const stopSource = connection.registerGenerationSource(async (signal, ready) => {
    ready({ home: '/fixture' });
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  });
  const started = Promise.withResolvers<void>(), resumed = Promise.withResolvers<void>();
  const loop = connection.start({ onConnected: () => {
    if (connection.generation.getSnapshot()?.id === 1) started.resolve();
    else resumed.resolve();
  } });
  const dispose = installNativePromptRecovery(connection, id => id === sessionId);
  t.after(() => { dispose(); loop.stop(); stopSource(); });
  await started.promise;

  const prompt = (requestId: string, text: string) => connection.rpc.call('/api', 'session/prompt', {
    args: { request: { sessionId, requestId, mode: 'queue', content: [{ type: 'text', text }] } },
  });
  const firstId = crypto.randomUUID(), nextId = crypto.randomUUID();
  const pending = prompt(firstId, 'sent before reconnect');
  void pending.catch(() => {});
  assert.deepEqual(deliveries, [firstId]);
  connection.reconnect();
  await resumed.promise;
  await flush();
  assert.deepEqual(deliveries, [firstId, firstId]);
  assert.deepEqual(await pending, { ok: true, value: { accepted: true } });
  assert.deepEqual(await prompt(nextId, 'sent after reconnect'), { ok: true, value: { accepted: true } });
  assert.deepEqual([...inbox], [[firstId, 'sent before reconnect'], [nextId, 'sent after reconnect']]);
});

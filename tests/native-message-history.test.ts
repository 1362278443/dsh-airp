import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { Controller } from '../src/client/core/controller.js';
import type { rpc } from '../src/client/core/api.js';
import type { SessionView } from '../src/shared/core/protocol.js';

test('an unloaded native row fetches canonical history only after entering the visible viewport', async t => {
 const module = await import('../src/client/chat/native-message-history.js').catch(() => null);
 assert.ok(module, 'native rows must connect visibility to canonical message paging');
 const dom = new JSDOM('<div id="row"></div>'), element = dom.window.document.getElementById('row')!;
 let delivery!: IntersectionObserverCallback;
 class RowObserver {
  constructor(callback: IntersectionObserverCallback) { delivery = callback; }
  observe() {} disconnect() {}
 }
 const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver');
 Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, value: RowObserver });
 t.after(() => { if (descriptor) Object.defineProperty(globalThis, 'IntersectionObserver', descriptor); else delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver; dom.window.close(); });
 const message = (position: number) => ({ id: `message-${position}`, sessionId: 'a', position, revision: 1, role: 'user' as const, speaker: 'User', text: `body ${position}`, extra: {} });
 const page = (position: number): SessionView => ({ session: { id: 'a', revision: 1, metadata: { title: 'History', worldbookIds: [], legacy: {} }, characterId: null, model: { provider: 'test', model: 'test' }, activeAttemptId: null, createdAt: 1, updatedAt: 1, variableDefinition: { formatVersion: 1, schema: { type: 'object', properties: {}, required: [], additionalProperties: false } }, initialization: { sharedSource: 'empty', sharedState: { values: {} }, openings: [], openingId: null, stamp: { nowMs: 1, randomSeed: 'fixture' } } }, messages: [message(position)], display: [{ messageId: `message-${position}`, text: `body ${position}` }], variables: {}, globals: {}, globalsRevision: 1, warnings: [], worldbooks: [], hasMore: position > 0, beforePosition: position });
 const loaded = Promise.withResolvers<void>(), reads: number[] = [];
 const api = (async (op: string, input: { beforePosition?: number }) => {
  if (op === 'getSession') return page(50);
  assert.equal(op, 'getMessagesPage'); reads.push(input.beforePosition!);
  return page(0);
 }) as typeof rpc;
 const controller = new Controller(async id => id, async () => {}, () => false, api);
 await controller.select('a');
 const stop = controller.subscribe(() => { if (controller.snapshot().current?.messages.some(message => message.id === 'message-0')) loaded.resolve(); });
 const disconnect = module.observeNativeMessageHistory(element, controller, 'a', 'message-0', 0);
 assert.deepEqual(reads, []);
 delivery([{ target: element, isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver);
 assert.deepEqual(reads, []);
 delivery([{ target: element, isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
 await loaded.promise;
 assert.deepEqual(reads, [50]);
 assert.deepEqual(controller.snapshot().current?.messages.map(message => message.position), [0, 50]);
 disconnect(); stop();
});

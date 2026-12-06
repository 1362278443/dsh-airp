import test from 'node:test';
import assert from 'node:assert/strict';
import { AttachmentId, type ImageAttachmentRef } from '@deepseek-ai/dsh-attachment';
import type { AssistantBlock } from '@deepseek-ai/dsh-client-ui-conversation/client';
import { ImageController, type ImageRpc } from '../src/client/images/image-controller.js';
import { imageAttachmentTarget, illustrationBlock, localIllustrationBlock, projectIllustrations, runtimeIllustrations } from '../src/client/images/image-projection.js';
import { validateIllustrationRenderRef, validateImagePromptPreset } from '../src/shared/images/validators.js';
import type { IllustrationSlot, ImageJobStatus } from '../src/shared/images/types.js';

const target = { sessionId: 'session', messageId: 'message', candidateId: 'candidate' };
const renderId = '3a095f2e-83f7-4c2f-9828-c80ca70e7f92';
function slot(patch: Partial<IllustrationSlot> = {}): IllustrationSlot {
  return { id: 'slot', anchorText: '', paragraphIndex: 0, prompt: 'private image prompt', status: 'pending', currentRenderId: null, renders: [], ...patch };
}
function prose(blocks: readonly AssistantBlock[]): string {
  return blocks.flatMap(block => block.kind === 'text' ? [block.text] : []).join('');
}

test('ready native images use exact disk metadata and leave ordinary DSH references unowned', () => {
  const render = validateIllustrationRenderRef({ renderId, promptHash: 'hash', backend: 'nai', createdAt: 1, mediaType: 'image/webp', bytes: 3872, width: 832, height: 1216 });
  const blocks = projectIllustrations('Story.', [slot({ status: 'ready', currentRenderId: renderId, renders: [render] })], target);
  const block = blocks.find(block => block.kind === 'image');
  assert.ok(block?.kind === 'image');
  assert.deepEqual(block.attachment, { attachmentId: AttachmentId(renderId), mediaType: 'image/webp', bytes: 3872, width: 832, height: 1216 });
  assert.deepEqual(imageAttachmentTarget(block.attachment), { ...target, slotId: 'slot' });
  const ordinary: ImageAttachmentRef = { attachmentId: AttachmentId('ordinary-image'), mediaType: 'image/png', bytes: 77, width: 3, height: 4 };
  assert.equal(imageAttachmentTarget(ordinary), undefined);
  assert.equal(prose(blocks), 'Story.');
  assert.ok(!prose(blocks).includes('private image prompt'));
});

test('pending, missing, and old refs without raster metadata use local cards rather than invented attachments', () => {
  const old = { renderId, promptHash: 'hash', backend: 'nai' as const, createdAt: 1 };
  for (const item of [slot(), slot({ status: 'error', error: 'rejected' }), slot({ status: 'ready', currentRenderId: renderId, renders: [old] })]) {
    const block = illustrationBlock(item, { ...target, slotId: item.id }, new Set());
    assert.equal(block.kind, 'other');
    if (block.kind === 'other') assert.equal(localIllustrationBlock(block.block)?.slot, item);
  }
  const ready = slot({ status: 'ready', currentRenderId: renderId, renders: [{ ...old, mediaType: 'image/png', bytes: 77, width: 3, height: 4 }] });
  const missing = illustrationBlock(ready, { ...target, slotId: ready.id }, new Set([renderId]));
  assert.equal(missing.kind, 'other');
});

test('repeated anchors choose the specified physical paragraph and preserve exact prose', () => {
  const text = 'Same ending.\n\nMiddle.\n\nSame ending.\n\nAfter.';
  const blocks = projectIllustrations(text, [slot({ anchorText: 'Same ending.', paragraphIndex: 2 })], target);
  assert.equal(blocks[0].kind, 'text');
  if (blocks[0].kind === 'text') assert.equal(blocks[0].text.trimEnd(), 'Same ending.\n\nMiddle.\n\nSame ending.');
  assert.equal(blocks[1].kind, 'other');
  assert.equal(prose(blocks), text);
});

test('Markdown fences, loose lists, quotes, and tables are never split inside their grammar blocks', () => {
  const cases = [
    { text: 'Before\n\n````js\nfirst\n\nanchor\n\nlast\n````\n\nAfter', anchor: 'anchor', end: '````\n' },
    { text: 'Before\n\n- anchor\n\n  continuation\n\n- second\n\nAfter', anchor: '- anchor', end: '- second\n\n' },
    { text: 'Before\n\n> anchor\n>\n> continuation\n\nAfter', anchor: '> anchor', end: '> continuation\n\n' },
    { text: 'Before\n\n| head |\n| --- |\n| anchor |\n| tail |\n\nAfter', anchor: '| anchor |', end: '| tail |\n\n' },
  ];
  for (const { text, anchor, end } of cases) {
    const blocks = projectIllustrations(text, [slot({ anchorText: anchor, paragraphIndex: 1 })], target);
    assert.equal(blocks[0].kind, 'text');
    if (blocks[0].kind === 'text') assert.ok(blocks[0].text.trimEnd().endsWith(end.trimEnd()), blocks[0].text);
    assert.equal(blocks[1].kind, 'other');
    assert.equal(prose(blocks), text);
  }
});

test('wrapped HTML and interactive documents stay whole, while invalid anchors append at the end', () => {
  for (const text of [
    'Before\n\n<div><details><summary>anchor</summary>\n\nbody</details></div>\n\nAfter',
    'Before\n\n````html\n<html><body><button>anchor</button></body></html>\n````\n\nAfter',
  ]) {
    const blocks = projectIllustrations(text, [slot({ anchorText: 'anchor', paragraphIndex: 1 })], target);
    assert.deepEqual(blocks[0], { kind: 'text', text });
    assert.equal(blocks[1].kind, 'other');
  }
  const text = 'First\r\n\r\nSecond';
  const blocks = projectIllustrations(text, [slot({ anchorText: 'removed', paragraphIndex: 90 })], target);
  assert.deepEqual(blocks[0], { kind: 'text', text });
  assert.equal(blocks[1].kind, 'other');
});

test('worldbook exclusion filters survive editable preset validation', () => {
  const preset = validateImagePromptPreset({ id: 'preset', name: 'Rules', blocks: [{ id: 'world', name: 'Worldbook', role: 'user', enabled: true, content: '', slot: 'worldbook', worldbookExcludeRegex: '^private', entryExcludeRegex: 'spoiler' }] });
  assert.equal(preset.blocks[0].worldbookExcludeRegex, '^private');
  assert.equal(preset.blocks[0].entryExcludeRegex, 'spoiler');
});

test('equal-revision live checkpoints are usable, but stale persisted snapshots cannot replace newer canonical slots', () => {
  const slots = [slot()];
  const snapshots = [{ ...target, sessionRevision: 4, slots }];
  assert.equal(runtimeIllustrations(snapshots, target, 4), slots);
  assert.equal(runtimeIllustrations(snapshots, target, 5), undefined);
  assert.equal(runtimeIllustrations(snapshots, { ...target, candidateId: 'other' }, 4), undefined);
});

function clock() {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const timers = new Map<number, () => void>();
  let next = 0;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    setTimeout: (callback: () => void) => { timers.set(++next, callback); return next; },
    clearTimeout: (id: number) => timers.delete(id),
  } });
  return { timers, tick() { const pending = [...timers.values()]; timers.clear(); for (const callback of pending) callback(); }, restore() { if (descriptor) Object.defineProperty(globalThis, 'window', descriptor); else Reflect.deleteProperty(globalThis, 'window'); } };
}
const active: ImageJobStatus = { key: 'job', kind: 'slot', ...target, slotId: 'slot', phase: 'generating', startedAt: 1 };

test('native runs discover checkpoint slots, observe completion, and stop polling with no active jobs', async () => {
  const timer = clock();
  let completed = false;
  let reads = 0;
  const rpc: ImageRpc = async (_op, input) => { reads++; assert.equal('sessionId' in input ? input.sessionId : undefined, target.sessionId); return { jobs: completed ? [] : [active], slots: [{ ...target, sessionRevision: 1, slots: [slot({ status: completed ? 'ready' : 'pending' })] }] } as never; };
  const controller = new ImageController(rpc);
  const unsubscribe = controller.subscribe(() => {});
  try {
    controller.observeNativeRun(target.sessionId, true);
    await controller.refreshRuntime(target.sessionId);
    assert.equal(controller.snapshot().slots[0].slots[0].status, 'pending');
    assert.equal(timer.timers.size, 1);
    completed = true;
    timer.tick();
    await controller.refreshRuntime(target.sessionId);
    assert.equal(controller.snapshot().slots[0].slots[0].status, 'ready');
    controller.observeNativeRun(target.sessionId, false);
    await controller.refreshRuntime(target.sessionId);
    assert.equal(controller.snapshot().jobs.length, 0);
    assert.equal(timer.timers.size, 0);
    const settledReads = reads;
    timer.tick();
    assert.equal(reads, settledReads);
  } finally { unsubscribe(); controller.dispose(); timer.restore(); }
});

test('runtime failure is handled and does not poll indefinitely', async () => {
  const timer = clock();
  const controller = new ImageController(async () => { throw new Error('network unavailable'); });
  const unsubscribe = controller.subscribe(() => {});
  try {
    controller.observeNativeRun(target.sessionId, true);
    await controller.refreshRuntime();
    assert.equal(controller.snapshot().error, 'network unavailable');
    assert.equal(timer.timers.size, 0);
  } finally { unsubscribe(); controller.dispose(); timer.restore(); }
});

test('only explicit missing responses hide images; generic network and server errors preserve references', async () => {
  const original = globalThis.fetch;
  const controller = new ImageController();
  try {
    globalThis.fetch = async () => new Response(null, { status: 503 });
    await controller.checkRenderMissing('server-error');
    globalThis.fetch = async () => { throw new TypeError('offline'); };
    await controller.checkRenderMissing('network-error');
    assert.equal(controller.snapshot().missingRenders.size, 0);
    globalThis.fetch = async () => new Response(null, { status: 404 });
    await controller.checkRenderMissing(renderId);
    assert.deepEqual([...controller.snapshot().missingRenders], [renderId]);
  } finally { globalThis.fetch = original; }
});

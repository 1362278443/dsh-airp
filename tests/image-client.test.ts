import test from 'node:test';
import assert from 'node:assert/strict';
import { AttachmentId, type ImageAttachmentRef } from '@deepseek-ai/dsh-attachment';
import type { AssistantBlock } from '@deepseek-ai/dsh-client-ui-conversation/client';
import { ImageController, imageTargetKey, type ImageRpc, type ImageStreamOpener } from '../src/client/images/image-controller.js';
import { imageAttachmentTarget, illustrationBlock, localIllustrationBlock, localPlanBlock, planStatusBlock, projectIllustrations, runtimeIllustrations } from '../src/client/images/image-projection.js';
import { validateIllustrationRenderRef } from '../src/shared/images/validators.js';
import type { IllustrationSlot, ImageJobStatus } from '../src/shared/images/types.js';
import type { ImageStreamEvent } from '../src/shared/core/protocol.js';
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
  const blocks = projectIllustrations(text, [
    slot({ anchorText: 'Same ending.', paragraphIndex: 2 }),
    slot({ id: 'second-slot', anchorText: 'Same ending.', paragraphIndex: 2 }),
  ], target);
  assert.equal(blocks[0].kind, 'text');
  if (blocks[0].kind === 'text') assert.equal(blocks[0].text.trimEnd(), 'Same ending.\n\nMiddle.\n\nSame ending.');
  assert.equal(blocks[1].kind, 'other');
  assert.equal(blocks[2].kind, 'other');
  assert.deepEqual(blocks.flatMap(block => block.kind === 'other' ? [localIllustrationBlock(block.block)?.slot.id] : []), ['slot', 'second-slot']);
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

test('native HTML containers and interactive frames move internal anchors only after their own block', () => {
  const atomicBlocks = [
    '<div><details><summary>anchor</summary>\n\nbody</details></div>',
    '<section data-label="a > b">\n\n<div>anchor</div>\n\ncontinuation\n\n</section>',
    '<div>\n\nanchor\n\n<div>nested</div>\n\n</div>',
    '<summary>anchor\n\nsummary body</summary>',
    '<iframe src="about:blank">anchor\n\nfallback</iframe>',
    '<!doctype html><html>\n<head><title>Example</title></head>\n\n<body><button>anchor</button></body></html>',
    '````html\n<html><body><button>anchor</button></body></html>\n````',
    '~~~html\n<html><body><button>anchor</button></body></html>\n~~~',
    '<script>const text = "<div>anchor";\n\nwindow.example = text;</script>',
    '<style>.example{color:red}</style>\n\n<script>window.example="anchor";</script>\n\n<div class="example">ready</div>',
  ];
  for (const atomic of atomicBlocks) {
    const before = `Before\n\n${atomic}`;
    const text = `${before}\n\nAfter`;
    const blocks = projectIllustrations(text, [slot({ anchorText: 'anchor', paragraphIndex: 1 })], target);
    assert.equal(blocks[0].kind, 'text');
    if (blocks[0].kind === 'text') assert.equal(blocks[0].text.trimEnd(), before);
    assert.equal(blocks[1].kind, 'other');
    assert.equal(blocks[2].kind, 'text');
    if (blocks[2].kind === 'text') assert.equal(blocks[2].text.trimStart(), 'After');
    assert.equal(prose(blocks), text);
  }
});

test('mixed HTML before and after prose does not displace a prose anchor to the message tail', () => {
  const before = '<div>Before panel.</div>\n\nAnchor.';
  const after = '<details><summary>Later panel</summary>Body.</details>\n\nAfter.';
  const text = `${before}\n\n${after}`;
  const blocks = projectIllustrations(text, [slot({ anchorText: 'Anchor.', paragraphIndex: 1 })], target);
  assert.equal(blocks[0].kind, 'text');
  if (blocks[0].kind === 'text') assert.equal(blocks[0].text.trimEnd(), before);
  assert.equal(blocks[1].kind, 'other');
  assert.equal(blocks[2].kind, 'text');
  if (blocks[2].kind === 'text') assert.equal(blocks[2].text.trimStart(), after);
  assert.equal(prose(blocks), text);
});

test('custom wrappers allow paragraph placement and plain anchors match visible inline HTML text', () => {
  const before = '<think_nya>Thoughts.</think_nya>\n\n<game>\n\nFirst.\n\nAnchor with <em data-note="a > b">inline detail</em>.';
  const after = 'After.\n\n</game>\n\n<summary>Summary.</summary>';
  const text = `${before}\n\n${after}`;
  const blocks = projectIllustrations(text, [slot({ anchorText: 'Anchor with inline detail.', paragraphIndex: 0 })], target);
  assert.equal(blocks[0].kind, 'text');
  if (blocks[0].kind === 'text') assert.equal(blocks[0].text.trimEnd(), before);
  assert.equal(blocks[1].kind, 'other');
  assert.equal(blocks[2].kind, 'text');
  if (blocks[2].kind === 'text') assert.equal(blocks[2].text.trimStart(), after);
  assert.equal(prose(blocks), text);
});

test('appending a summary does not change the insertion point of the same prose anchor', () => {
  const text = '<game>\n\nBefore.\n\nAnchor.\n\nAfter.\n\n</game>';
  const slots = [slot({ anchorText: 'Anchor.', paragraphIndex: 2 })];
  const original = projectIllustrations(text, slots, target);
  const extended = projectIllustrations(`${text}\n\n<summary>Later summary.</summary>`, slots, target);
  assert.equal(original[0].kind, 'text');
  if (original[0].kind === 'text') assert.equal(original[0].text.trimEnd(), '<game>\n\nBefore.\n\nAnchor.');
  assert.deepEqual(extended[0], original[0]);
  assert.equal(extended[1].kind, 'other');
  assert.equal(prose(extended), `${text}\n\n<summary>Later summary.</summary>`);
});

test('CRLF anchors preserve source offsets and absent paragraphs append at the end', () => {
  const text = 'First\r\n\r\nSecond\r\n\r\nAfter';
  const anchored = projectIllustrations(text, [slot({ anchorText: 'Second', paragraphIndex: 1 })], target);
  assert.equal(anchored[0].kind, 'text');
  if (anchored[0].kind === 'text') assert.equal(anchored[0].text.trimEnd(), 'First\r\n\r\nSecond');
  assert.equal(anchored[1].kind, 'other');
  assert.equal(prose(anchored), text);
  const blocks = projectIllustrations(text, [slot({ anchorText: 'removed', paragraphIndex: 90 })], target);
  assert.deepEqual(blocks[0], { kind: 'text', text });
  assert.equal(blocks[1].kind, 'other');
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

test('SSE stream drives live plan progress, auto-closes when idle, falls back to polling on error, and re-opens on new wakeup', async () => {
  const timer = clock();
  let opened = 0, closed = 0, rpcReads = 0;
  let pushEvent: ((event: ImageStreamEvent) => void) | undefined;
  let failStream: (() => void) | undefined;
  const opener: ImageStreamOpener = (_sessionId, onEvent, onError) => {
    opened++;
    pushEvent = onEvent;
    failStream = onError;
    return () => { closed++; };
  };
  const rpc: ImageRpc = async () => {
    rpcReads++;
    return { jobs: [], slots: [], planResults: [] } as never;
  };
  const controller = new ImageController(rpc, opener);
  const unsubscribe = controller.subscribe(() => {});
  try {
    // Wakeup opens SSE without hitting RPC.
    controller.observeSessionActivity(target.sessionId);
    assert.equal(opened, 1);
    assert.equal(rpcReads, 0);

    // Initial snapshot with an active planning job cancels idle auto-close.
    const planJob: ImageJobStatus = {
      key: 'plan-key', kind: 'plan', ...target, phase: 'analyzing', startedAt: 100,
      plan: { stage: 'reasoning', presetName: 'V89', modelLabel: 'p/m', submittedImageCount: 0, targetImageCount: 2, appearanceOps: 0, reasoningChars: 12, textChars: 0, reasoningTail: 'Thinking...', events: [] },
    };
    pushEvent!({ type: 'snapshot', status: { jobs: [planJob], slots: [], planResults: [] } });
    assert.equal(controller.snapshot().jobs.length, 1);
    assert.equal(controller.snapshot().jobs[0].plan?.stage, 'reasoning');
    assert.equal(timer.timers.size, 0);

    // Live incremental update + plan completion + job removal schedules idle auto-close.
    pushEvent!({ type: 'job', job: { ...planJob, plan: { ...planJob.plan!, stage: 'tool-calling', submittedImageCount: 1, activeTool: 'generate_image' } } });
    assert.equal(controller.snapshot().jobs[0].plan?.submittedImageCount, 1);
    pushEvent!({ type: 'plan-result', result: { ...target, key: 'plan-key', slotIds: ['submitted-slot'], targetImageCount: 2, completedAt: 500, outcome: 'error', error: '后台规划未完成：已受理 1/2 张图片', elapsedMs: 400 } });
    pushEvent!({ type: 'job-removed', key: 'plan-key', sessionId: target.sessionId });
    assert.equal(controller.snapshot().jobs.length, 0);
    assert.equal(controller.snapshot().planResults[0].outcome, 'error');
    assert.equal(timer.timers.size, 1);

    // Idle timer fires -> closes stream (zero open connections while idle).
    timer.tick();
    assert.equal(closed, 1);

    // Dismissal scopes to stamp; a new completion stamp un-dismisses automatically.
    controller.dismissPlan(target, 500);
    assert.equal(controller.isPlanDismissed(target, 500), true);
    assert.equal(controller.isPlanDismissed(target, 900), false);
    controller.togglePlanExpanded(target);
    assert.equal(controller.snapshot().expandedPlans.has(imageTargetKey(target)), true);

    // Fresh wakeup re-opens SSE; stream error falls back to RPC runtimeStatus.
    controller.observeSessionActivity(target.sessionId);
    assert.equal(opened, 2);
    failStream!();
    assert.equal(closed, 2);
    await Promise.resolve();
    assert.equal(rpcReads, 1);

    // localPlanBlock WeakMap projection round-trips target and persistedError.
    const block = planStatusBlock(target, 'old failure');
    assert.equal(block.kind, 'other');
    if (block.kind === 'other') assert.deepEqual(localPlanBlock(block.block), { type: 'airp-image-plan', target, persistedError: 'old failure' });
  } finally { unsubscribe(); controller.dispose(); timer.restore(); }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { createElement, act, Profiler, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createRequire } from 'node:module';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Controller } from '../src/client/core/controller.js';
import type { SessionEventLikeEntry, SessionEventSource, SessionEventWindow } from '@deepseek-ai/dsh-api-session-controller/client';
import { SessionSeq } from '@deepseek-ai/dsh-session';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import type { StoredEntry } from '@deepseek-ai/dsh-client-ui-slots';
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { NativeMessageMarker, NativeProjectionRevision } from '../src/shared/core/protocol.js';

const require = createRequire(import.meta.url);

test('regeneration removes obsolete native output while preserving inputs, other turns and other sessions', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'airp-native-projection-'));
  const dom = new JSDOM('<!doctype html><main></main>', { url: 'http://localhost/', pretendToBeVisual: true });
  dom.window.matchMedia = ((media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} })) as typeof dom.window.matchMedia;
  const globals = new Map<string, PropertyDescriptor | undefined>();
  let root: Root | undefined;
  const disposers: (() => void)[] = [];
  try {
    for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame']) {
      globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      const value = Reflect.get(dom.window, name);
      Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: typeof value === 'function' && name.endsWith('AnimationFrame') ? value.bind(dom.window) : value });
    }
    globals.set('IS_REACT_ACT_ENVIRONMENT', Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT'));
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: true });
    const bundled = await build({
      stdin: { contents: `export { installNativeProjection, useNativeMarkers, useNativeRevision } from ${JSON.stringify(resolve('src/client/chat/NativeProjection.tsx'))};`, resolveDir: process.cwd(), loader: 'ts' },
      bundle: true, write: false, outfile: join(directory, 'projection.cjs'), format: 'cjs', platform: 'node', jsx: 'automatic',
      loader: { '.css': 'local-css', '.svg': 'dataurl', '.png': 'dataurl' },
      define: { 'process.env.NODE_ENV': '"test"', '__AIRP_FRAME_LIBRARIES__': '""' },
      plugins: [
        { name: 'shared-react-runtime', setup(builder) { builder.onResolve({ filter: /^react(?:-dom)?(?:\/.*)?$/ }, args => ({ path: require.resolve(args.path), external: true })); } },
        { name: 'native-node-fixture', setup(builder) {
          // DSH owns Markdown and controls; this test exercises the native node seat.
          builder.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({ path: 'primitives', namespace: 'fixture' }));
          builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'const outsideFixture = () => { throw Error("Unexpected Markdown or control rendering in native projection fixture"); }; export { outsideFixture as Button, outsideFixture as Modal, outsideFixture as IconBranchOutlineRegular, outsideFixture as IconEditOutlineRegular, outsideFixture as IconChevronLeftOutlineRegular, outsideFixture as IconChevronRightOutlineRegular, outsideFixture as MarkdownText, outsideFixture as UserMessageBubble, outsideFixture as IconPlusOutlineRegular, outsideFixture as IconRefreshOutlineRegular, outsideFixture as Tooltip, outsideFixture as StateDot, outsideFixture as DisclosureRow, outsideFixture as IconChevronDownOutlineRegular };', loader: 'js' }));
        } },
      ],
    });
    for (const file of bundled.outputFiles) await writeFile(file.path, file.contents);
    const { installNativeProjection, useNativeMarkers, useNativeRevision } = require(join(directory, 'projection.cjs'));
    const listeners = new Set<() => void>();
    let eventWindow: SessionEventWindow = { entries: [], hasMore: false, revision: 0, change: { kind: 'replace', entries: [] } };
    const source: SessionEventSource = { getSnapshot: () => eventWindow, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } };
    const publish = (entries: readonly SessionEventLikeEntry[], kind: 'append' | 'prepend' | 'replace') => {
      const window = kind === 'append' ? [...eventWindow.entries, ...entries] : kind === 'prepend' ? [...entries, ...eventWindow.entries] : entries;
      eventWindow = { entries: window, hasMore: false, revision: eventWindow.revision + 1, change: { kind, entries } };
      for (const listener of listeners) listener();
    };
    const marker = { type: 'dsh-airp/message', sessionId: 'story', messageId: 'replacement-run', role: 'assistant', text: '', reasoning: '', time: 1, turn: 3, step: 1, status: 'streaming', deleted: false, action: 'regenerate', targetMessageId: 'canonical-reply', nativeMessageIds: [], supersededTurnStart: 2 };
    const projection = (seq: number, value: object): SessionEventLikeEntry => ({ type: 'event', event: { type: 'user/message', seq: SessionSeq(seq), time: seq, surfaceOp: { op: 'replace', startSeq: SessionSeq(0), endSeq: SessionSeq(0) }, data: createUserMessage({ source: { kind: 'dsh-airp-projection' }, content: [{ type: 'text', text: JSON.stringify(value) }] }) } });
    publish([projection(1, marker)], 'replace');
    const lifecycle = { running: false, awaitingFirstTurn: false, pendingSubmissions: [] };
    const session = { subscribe: () => () => {}, getSnapshot: () => lifecycle };
    const kinds = ['user', 'steering', 'assistant-step', 'tool-call', 'model-retry', 'turn-error', 'turn-max-tokens', 'unknown', 'turn-tail', 'turn-process', 'context', 'turn-trigger'];
    const Original = ({ node }: { node: { id: string } }) => createElement('p', { 'data-native-id': node.id }, node.id);
    const entries = kinds.map(key => ({ options: { key, priority: 0 }, locale: key === 'tool-call' ? 'conversation' : 'chat', ...(['assistant-step', 'turn-tail', 'tool-call', 'steering'].includes(key) ? { inject: () => ({}) } : {}), component: Original } satisfies StoredEntry));
    const definitions: ConversationNodeDefinition<NativeMessageMarker>[] = [];
    const ctx = {
      uiConversation: { events: { register: (definition: ConversationNodeDefinition<NativeMessageMarker>) => definitions.push(definition) } },
      sessions: { binding: () => ({ session, eventSource: source }) },
      slots: { entries: () => entries, subscribe: () => () => {}, register: () => () => {}, inject: (_name: string, install: () => () => void) => { disposers.push(install()); } },
      root: { get: () => undefined },
    };
    const controller = new Controller(async id => id, async () => {}, () => false);
    installNativeProjection(ctx, controller);
    let observedRevision: NativeProjectionRevision | null = null;
    let observedMarkers: readonly NativeMessageMarker[] = [];
    const ObserveProjection = () => {
      observedRevision = useNativeRevision(ctx, 'story');
      observedMarkers = useNativeMarkers(ctx, 'story');
      assert.equal(useNativeRevision(ctx, 'other'), null);
      return null;
    };
    const nodes = kinds.flatMap(kind => [1, 2, 3].map(turn => ({ kind, turn, id: `${turn}:${kind}`, sessionId: 'story' })));
    nodes.push({ kind: 'tool-call', turn: 2, id: 'other-session-tool', sessionId: 'other' });
    const draftListeners = new Set<() => void>();
    let draft = '';
    const rowCommits = new Set<string>();
    const props = ({ kind, turn, id, sessionId }: typeof nodes[number]) => ({
      sessionId,
      node: { id, key: id, kind, target: 'chat', anchorSeq: turn * 100, visibility: 'visible', location: { kind: 'step', turn: { turn, status: 'closed', start: { seq: turn * 100, time: 1 }, end: { seq: turn * 100 + 99, time: 2 } }, step: { step: 4, status: 'closed', data: new Map(), start: { seq: turn * 100 + 1, time: 1 }, end: { seq: turn * 100 + 98, time: 2 } } }, data: { kind: kind === 'user' || kind === 'steering' ? kind : 'context', seq: turn * 100, messageId: id, time: 1, turn, step: 4, status: 'interrupted', blocks: [{ kind: 'reasoning', text: 'old reasoning without a message ID' }], source: { kind: kind === 'user' || kind === 'steering' ? 'user' : 'retry' }, content: [{ type: 'text', text: id }], closing: null } },
      useInput: (select: (input: { draft: string }) => unknown) => useSyncExternalStore(listener => {
        draftListeners.add(listener); return () => { draftListeners.delete(listener); };
      }, () => select({ draft })), t: (key: string) => key,
    });
    root = createRoot(dom.window.document.querySelector('main')!);
    const render = () => root!.render(createElement('div', {}, createElement(ObserveProjection), nodes.map(node => createElement(Profiler,
      { key: node.id, id: node.id, onRender: id => rowCommits.add(id) }, createElement(entries.find(entry => entry.options.key === node.kind)!.component, props(node))))));
    const present = (id: string) => dom.window.document.querySelector(`[data-native-id="${id}"]`) !== null;
    await act(async () => render());
    rowCommits.clear();
    await act(async () => { draft = '新'; for (const listener of draftListeners) listener(); });
    assert.equal(rowCommits.size, 0, `typing must not commit unrelated AIRP rows: ${[...rowCommits].join(', ')}`);
    for (const kind of ['assistant-step', 'tool-call', 'model-retry', 'turn-error', 'turn-max-tokens', 'unknown', 'turn-tail', 'context', 'turn-trigger']) {
      assert.equal(present(`2:${kind}`), false, `obsolete ${kind} must be removed`);
      assert.equal(present(`1:${kind}`), true, `earlier ${kind} must remain`);
      assert.equal(present(`3:${kind}`), true, `current ${kind} must remain`);
    }
    for (const kind of ['user', 'steering']) for (const turn of [1, 2, 3]) assert.equal(present(`${turn}:${kind}`), true, 'human inputs must remain');
    assert.equal(present('other-session-tool'), true, 'another session must not inherit this replacement');
    const settled = projection(2, { ...marker, status: 'interrupted', deleted: true });
    await act(async () => publish([settled], 'append'));
    assert.equal(present('2:tool-call'), false, 'a failed replacement must not resurrect the old result');
    assert.equal(present('3:turn-error'), true, 'the replacement failure must remain visible');
    await act(async () => publish([settled], 'replace'));
    assert.equal(present('2:assistant-step'), false, 'reloading markers must not resurrect an old interrupted step');
    assert.equal(present('2:tool-call'), false, 'reloading markers must not resurrect an old result');
    assert.equal(present('3:tool-call'), true);

    const markersBefore = observedMarkers;
    const revision = { type: 'dsh-airp/revision', sessionId: 'story', sessionRevision: 12, globalsRevision: 4 };
    await act(async () => publish([projection(3, revision)], 'append'));
    assert.deepEqual(observedRevision, revision);
    assert.strictEqual(observedMarkers, markersBefore, 'a revision-only append must not invalidate the message markers');
    await act(async () => publish([projection(1, { ...revision, sessionRevision: 10, globalsRevision: 3 })], 'prepend'));
    assert.deepEqual(observedRevision, revision, 'backfilled history must not supplant the latest revision');
    await act(async () => publish([projection(4, { ...revision, globalsRevision: 5 })], 'replace'));
    assert.deepEqual(observedRevision, { ...revision, globalsRevision: 5 });
    assert.deepEqual(observedMarkers, [], 'an empty canonical story still has durable revision metadata');

    const sharedAnchor = 1_000_000;
    const nodeFor = (value: object, role: 'user' | 'assistant') => {
      const definition = definitions.find(definition => definition.kind === `dsh-airp-${role}`)!;
      const entry = projection(sharedAnchor + 1, { ...marker, role, status: 'settled', anchorSeq: sharedAnchor, ...value });
      const state = definition.start({} as never, { event: entry.event } as never)!;
      return definition.buildViewNode({ state, start: { event: entry.event } } as never) as { anchorSeq: number; data: { seq?: number; finalNode?: { seq: number } } };
    };
    const older = nodeFor({ storyIndex: 50_000, storyCount: 50_002 }, 'user');
    const nextAnchor = nodeFor({ messagePosition: 50_001 }, 'assistant');
    const newer = nodeFor({ messagePosition: 50_001, storyIndex: 50_001, storyCount: 90_000 }, 'assistant');
    assert.ok(sharedAnchor < older.anchorSeq && older.anchorSeq < nextAnchor.anchorSeq && nextAnchor.anchorSeq < sharedAnchor + 0.5);
    assert.equal(newer.anchorSeq, nextAnchor.anchorSeq, 'story size and historical encoding must not move an existing scroll anchor');
    assert.equal(older.data.seq, sharedAnchor);
    assert.equal(nextAnchor.data.finalNode?.seq, sharedAnchor);
    assert.equal(nodeFor({ messagePosition: 50_001, nativeMessageIds: ['native'] }, 'assistant').anchorSeq, sharedAnchor);
  } finally {
    if (root) await act(async () => root!.unmount());
    for (const dispose of disposers) dispose();
    for (const [name, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    dom.window.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('turn-tail synthesizes closing action row when assistant reply used body tools without native text', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'airp-native-tail-'));
  const dom = new JSDOM('<!doctype html><main></main>', { url: 'http://localhost/', pretendToBeVisual: true });
  dom.window.matchMedia = ((media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} })) as typeof dom.window.matchMedia;
  const globals = new Map<string, PropertyDescriptor | undefined>();
  let root: Root | undefined;
  const disposers: (() => void)[] = [];
  try {
    for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame']) {
      globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      const value = Reflect.get(dom.window, name);
      Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: typeof value === 'function' && name.endsWith('AnimationFrame') ? value.bind(dom.window) : value });
    }
    globals.set('IS_REACT_ACT_ENVIRONMENT', Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT'));
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: true });
    const bundled = await build({
      stdin: {
        contents: `
          import { createElement } from 'react';
          import { MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives';
          export { installNativeProjection } from ${JSON.stringify(resolve('src/client/chat/NativeProjection.tsx'))};
          export { MessageActionIcons } from ${JSON.stringify(resolve('src/client/chat/MessageActions.tsx'))};
          export { TurnTailNodeView } from '@deepseek-ai/dsh-client-ui-chat/src/client/chat/TurnTailNodeView.tsx';
          function AssistantBody({ node }) {
            return createElement('article', { 'data-assistant-body': true }, node.data.blocks.map((block, index) =>
              block.kind === 'text' ? createElement(MarkdownText, { key: index, text: block.text })
                : createElement('aside', { key: index }, block.text)));
          }
          export function AssistantView(props) { return createElement(AssistantBody, props); }
          function UserBody({ node, renderFactorySlot }) {
            const text = node.data.content.find(part => part.type === 'text').text;
            const attachments = node.data.content.filter(part => part.type === 'image');
            return createElement('article', { 'data-user-body': true },
              renderFactorySlot('conversation.chat.user.content', { content: { text, attachments } }));
          }
          export function UserView(props) { return createElement(UserBody, { ...props, actions: () => null }); }
        `,
        resolveDir: process.cwd(),
        loader: 'ts',
      },
      bundle: true, write: false, outfile: join(directory, 'tail.cjs'), format: 'cjs', platform: 'node', jsx: 'automatic',
      loader: { '.css': 'local-css', '.svg': 'dataurl', '.png': 'dataurl' },
      define: { 'process.env.NODE_ENV': '"test"', '__AIRP_FRAME_LIBRARIES__': '""' },
      plugins: [
        { name: 'shared-react-runtime', setup(builder) { builder.onResolve({ filter: /^react(?:-dom)?(?:\/.*)?$/ }, args => ({ path: require.resolve(args.path), external: true })); } },
        { name: 'primitives-fixture', setup(builder) {
          builder.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({ path: 'primitives', namespace: 'fixture' }));
          builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents: `
              import React from 'react';
              export const Button = ({ children, ...props }) => React.createElement('button', props, children);
              export const Modal = () => null;
              export const Tooltip = ({ children }) => children;
              export const useClipboardCopy = (text) => { globalThis.__copiedText = text; return { copied: false, onCopy: () => {} }; };
              export const useDismissOnOutsidePointer = () => {};
              export const StateDot = () => null;
              export const DisclosureRow = () => null;
              export const IconChevronDownOutlineRegular = () => null;
              export const IconDatabaseOutlineRegular = () => 'DB';
              export const IconEditOutlineRegular = () => 'Edit';
              export const IconChevronLeftOutlineRegular = () => 'Prev';
              export const IconChevronRightOutlineRegular = () => 'Next';
              export const IconPlusOutlineRegular = () => 'Add';
              export const IconRefreshOutlineRegular = () => 'Regen';
              export const IconBranchOutlineRegular = () => 'Branch';
              export const IconCheckOutlineRegular = () => 'Check';
              export const IconCopyOutlineRegular = () => 'Copy';
              export const MarkdownText = ({ text }) => React.createElement('div', { 'data-md': true }, text);
              export const UserMessageBubble = ({ children, ...props }) => React.createElement('div', props, children);
            `,
            loader: 'js',
            resolveDir: process.cwd(),
          }));
        } },
      ],
    });
    for (const file of bundled.outputFiles) await writeFile(file.path, file.contents);
    const { installNativeProjection, MessageActionIcons, TurnTailNodeView, AssistantView, UserView } = require(join(directory, 'tail.cjs'));
    const projection = (seq: number, value: object): SessionEventLikeEntry => ({
      type: 'event',
      event: {
        type: 'user/message',
        seq: SessionSeq(seq),
        time: seq,
        surfaceOp: { op: 'replace', startSeq: SessionSeq(0), endSeq: SessionSeq(0) },
        data: createUserMessage({ source: { kind: 'dsh-airp-projection' }, content: [{ type: 'text', text: JSON.stringify(value) }] }),
      },
    });
    const marker = {
      type: 'dsh-airp/message',
      sessionId: 'story',
      messageId: 'canonical-reply',
      role: 'assistant',
      text: 'Before panel\n\n```html\n<html><body>rendered panel</body></html>\n```\n\nAfter panel\n\n```js\nconst sample = 1;\n```',
      reasoning: 'Native reasoning',
      time: 1000,
      turn: 3,
      step: 1,
      status: 'settled',
      deleted: false,
      anchorSeq: 40,
      nativeMessageIds: ['native-tool-step-1', 'native-tool-step-2'],
    };
    const userMarker = { ...marker, messageId: 'canonical-input', role: 'user', nativeMessageIds: ['native-input'] };
    const projected = [projection(50, marker), projection(51, userMarker)];
    const eventWindow: SessionEventWindow = {
      entries: projected,
      hasMore: false,
      revision: 1,
      change: { kind: 'replace', entries: projected },
    };
    const source: SessionEventSource = { getSnapshot: () => eventWindow, subscribe: () => () => {} };
    const lifecycle = { running: false, awaitingFirstTurn: false, pendingSubmissions: [] };
    const session = { subscribe: () => () => {}, getSnapshot: () => lifecycle };
    const kinds = ['user', 'steering', 'assistant-step', 'tool-call', 'model-retry', 'turn-error', 'turn-max-tokens', 'unknown', 'turn-tail', 'turn-process', 'context', 'turn-trigger'];
    const Original = ({ node }: { node: { id: string } }) => createElement('p', { 'data-native-id': node.id }, node.id);
    const entries = kinds.map(key => ({
      options: { key, priority: 0 },
      locale: key === 'tool-call' ? 'conversation' : 'chat',
      ...(['assistant-step', 'turn-tail', 'tool-call', 'steering'].includes(key) ? { inject: () => ({}) } : {}),
      component: key === 'turn-tail' ? TurnTailNodeView : key === 'assistant-step' ? AssistantView : key === 'user' ? UserView : Original,
    } satisfies StoredEntry));
    const ctx = {
      uiConversation: { events: { register: () => {} } },
      sessions: { binding: () => ({ session, eventSource: source }) },
      slots: { entries: () => entries, subscribe: () => () => {}, register: () => () => {}, inject: (_name: string, install: () => () => void) => { disposers.push(install()); } },
      root: { get: () => undefined },
    };
    const controller = new Controller(async id => id, async () => {}, () => false);
    Reflect.set(controller, 'selectedId', 'story');
    controller.update({
      bootstrap: { sessions: [{ id: 'story' }] } as never,
      current: {
        session: { id: 'story', revision: 5, activeAttemptId: null, characterId: 'char', metadata: { title: 'Story' } },
        messages: [
          {
            id: 'canonical-reply',
            sessionId: 'story',
            position: 1,
            revision: 1,
            role: 'assistant',
            speaker: 'Mira',
            selectedCandidateId: 'cand-1',
            candidates: [{ id: 'cand-1', source: 'model', text: 'raw canonical text', createdAt: 1000, stateAfter: { values: {} }, worldInfoTiming: {} }],
          },
        ],
        display: [{ messageId: 'canonical-reply', text: '<html><body>rendered panel</body></html>' }],
        warnings: [],
      } as never,
    });
    installNativeProjection(ctx, controller);

    const tailEntry = entries.find(entry => entry.options.key === 'turn-tail')!;
    const snap = {
      timeline: { turnOrder: [3] },
      locations: { getTurn: () => ['turn-tail:3'] },
      nodes: new Map(),
    };
    const turnTailProps = {
      sessionId: 'story',
      node: {
        id: '3',
        key: 'turn-tail:3',
        kind: 'turn-tail',
        target: 'chat',
        anchorSeq: 55.1,
        visibility: 'visible',
        location: { kind: 'turn', turn: { turn: 3, status: 'closed', start: { seq: 30, time: 1 }, end: { seq: 55, time: 2 } } },
        data: { turn: 3, seq: 55, time: 2, closing: null, branchUnavailable: true },
      },
      useInput: (select: (input: { draft: string }) => unknown) => select({ draft: '' }),
      useAccess: () => true,
      useChat: (select: (snapshot: typeof snap) => unknown) => select(snap),
      usePerformanceUsage: (select: (mode: string) => unknown) => select('compact'),
      renderSlot: (name: string, owner: { messageId?: string }) =>
        name === 'conversation.chat.assistant-actions'
          ? createElement('span', { 'data-airp-assistant-actions': owner.messageId }, createElement(MessageActionIcons, {
              controller, ctx, sessionId: 'story', message: controller.snapshot().current!.messages[0], nativeRunning: false,
            }))
          : null,
      openFile: () => {},
      forkAt: () => {},
      t: (key: string) => key,
    };
    root = createRoot(dom.window.document.querySelector('main')!);
    await act(async () => {
      root!.render(createElement(tailEntry.component as never, turnTailProps as never));
    });
    const copiedText = String(Reflect.get(globalThis, '__copiedText') ?? '');
    Reflect.deleteProperty(globalThis, '__copiedText');

    const actionsSlot = dom.window.document.querySelector('[data-airp-assistant-actions="canonical-reply"]');
    assert.ok(actionsSlot, 'tool-only assistant turn-tail must render AIRP assistant-actions');
    const copyButton = dom.window.document.querySelector('button[aria-label="copy"]');
    assert.ok(copyButton, 'tool-only assistant turn-tail must render native copy action');
    const forkButton = dom.window.document.querySelector<HTMLButtonElement>('button[aria-label="从这里分支"]');
    assert.ok(forkButton && !forkButton.disabled, 'tool-only assistant reply must allow AIRP branching');
    assert.equal(dom.window.document.querySelector('button[aria-label="message.branch"]'), null, 'AIRP turns must not fork native logs alone');
    const tailRoot = dom.window.document.querySelector('.airp-native-message-tail[data-airp-last-assistant="true"]');
    assert.ok(tailRoot, 'last assistant turn-tail must keep its actions visible');
    assert.equal(copiedText, 'raw canonical text', 'copy action must copy canonical message text rather than rendered HTML');

    const assistant = entries.find(entry => entry.options.key === 'assistant-step')!;
    const user = entries.find(entry => entry.options.key === 'user')!;
    await act(async () => {
      controller.update({ current: null });
      root!.render(createElement('div', {},
        createElement(assistant.component as never, {
          ...turnTailProps,
          node: { ...turnTailProps.node, id: marker.messageId, kind: 'assistant-step',
            data: { turn: marker.turn, step: marker.step, status: 'settled', blocks: [
              { kind: 'reasoning', text: marker.reasoning }, { kind: 'text', text: marker.text },
            ] } },
        } as never),
        createElement(user.component as never, {
          ...turnTailProps,
          node: { ...turnTailProps.node, id: 'native-input', kind: 'user', data: { content: [
            { type: 'text', text: userMarker.text }, { type: 'image' },
          ] } },
          renderFactorySlot: (_name: string, { content }: { content: { text: string; attachments: unknown[] } }) =>
            createElement('div', { 'data-native-user-factory': true }, content.text,
              content.attachments.length > 0 && createElement('span', { 'data-pending-attachment': true }, 'Attachment')),
        } as never),
      ));
    });
    const pendingParts = (body: string) => Array.from(
      dom.window.document.querySelectorAll(`${body} [data-md], ${body} [role="status"]`),
      element => element.getAttribute('aria-label') ?? element.textContent?.trim(),
    );
    const expectedParts = ['Before panel', '正在读取页面消息', 'After panel\n\n```js\nconst sample = 1;\n```'];
    assert.deepEqual(pendingParts('[data-assistant-body]'), expectedParts, 'only the assistant HTML block waits in place');
    assert.deepEqual(pendingParts('[data-user-body]'), expectedParts, 'only the user HTML block waits in place');
    assert.equal(dom.window.document.querySelector('[data-assistant-body] aside')?.textContent, marker.reasoning);
    assert.ok(dom.window.document.querySelector('[data-pending-attachment]'), 'the native attachment factory is still used');
    assert.equal(dom.window.document.querySelectorAll('iframe').length, 0, 'without history, the HTML is not executed');
  } finally {
    if (root) await act(async () => root!.unmount());
    for (const dispose of disposers) dispose();
    for (const [name, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    dom.window.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('user message rollback button deletes the turn and restores original text into the composer draft', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'airp-user-rollback-ui-'));
  const dom = new JSDOM('<!doctype html><main></main>', { url: 'http://localhost/', pretendToBeVisual: true });
  dom.window.matchMedia = ((media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} })) as typeof dom.window.matchMedia;
  const globals = new Map<string, PropertyDescriptor | undefined>();
  let root: Root | undefined;
  const disposers: (() => void)[] = [];
  try {
    for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame']) {
      globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      const value = Reflect.get(dom.window, name);
      Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: typeof value === 'function' && name.endsWith('AnimationFrame') ? value.bind(dom.window) : value });
    }
    globals.set('IS_REACT_ACT_ENVIRONMENT', Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT'));
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: true });
    const bundled = await build({
      stdin: { contents: `export { installNativeProjection } from ${JSON.stringify(resolve('src/client/chat/NativeProjection.tsx'))};`, resolveDir: process.cwd(), loader: 'ts' },
      bundle: true, write: false, outfile: join(directory, 'user-rollback.cjs'), format: 'cjs', platform: 'node', jsx: 'automatic',
      loader: { '.css': 'local-css', '.svg': 'dataurl', '.png': 'dataurl' },
      define: { 'process.env.NODE_ENV': '"test"', '__AIRP_FRAME_LIBRARIES__': '""' },
      plugins: [
        { name: 'shared-react-runtime', setup(builder) { builder.onResolve({ filter: /^react(?:-dom)?(?:\/.*)?$/ }, args => ({ path: require.resolve(args.path), external: true })); } },
        {
          name: 'primitives-stub',
          setup(builder) {
            builder.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({ path: 'primitives', namespace: 'stub' }));
            builder.onLoad({ filter: /^primitives$/, namespace: 'stub' }, () => ({
              contents: `
                import React from 'react';
                export const Button = ({ children, ...p }) => React.createElement('button', { type: 'button', ...p }, children);
                export const Modal = ({ open, title, footer, children }) => open ? React.createElement('div', { role: 'dialog', 'aria-label': title }, children, footer) : null;
                export const Tooltip = ({ children }) => children;
                export const IconBranchOutlineRegular = () => 'Branch';
                export const IconEditOutlineRegular = () => 'E';
                export const IconChevronLeftOutlineRegular = () => '<';
                export const IconChevronRightOutlineRegular = () => '>';
                export const IconPlusOutlineRegular = () => '+';
                export const IconRefreshOutlineRegular = () => 'R';
                export const StateDot = () => null;
                export const DisclosureRow = () => null;
                export const IconChevronDownOutlineRegular = () => null;
                export const MarkdownText = ({ text }) => React.createElement('div', null, text);
                export const UserMessageBubble = ({ children, ...p }) => React.createElement('div', p, children);
              `,
              loader: 'js',
              resolveDir: process.cwd(),
            }));
          },
        },
      ],
    });
    for (const file of bundled.outputFiles) await writeFile(file.path, file.contents);
    const { installNativeProjection } = require(join(directory, 'user-rollback.cjs'));
    const projection = (seq: number, value: object): SessionEventLikeEntry => ({ type: 'event', event: { type: 'user/message', seq: SessionSeq(seq), time: seq, surfaceOp: { op: 'replace', startSeq: SessionSeq(0), endSeq: SessionSeq(0) }, data: createUserMessage({ source: { kind: 'dsh-airp-projection' }, content: [{ type: 'text', text: JSON.stringify(value) }] }) } });
    let eventWindow: SessionEventWindow = {
      entries: [
        projection(1, { type: 'dsh-airp/message', sessionId: 'story', messageId: 'user-msg', role: 'user', text: 'formatted prompt', reasoning: '', time: 1, turn: 2, step: 1, status: 'settled', deleted: false, nativeMessageIds: ['user-msg'] }),
      ],
      hasMore: false, revision: 1, change: { kind: 'replace', entries: [] },
    };
    const listeners = new Set<() => void>();
    const source: SessionEventSource = { getSnapshot: () => eventWindow, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } };
    const lifecycle = { running: false, awaitingFirstTurn: false, pendingSubmissions: [] };
    const session = { subscribe: () => () => {}, getSnapshot: () => lifecycle };
    let restoredDraft = '';
    let focused = false;
    const IconRow = ({ extraActions }: { text?: string; extraActions?: unknown }) =>
      createElement('div', { 'data-clock': 'start' }, createElement('button', { type: 'button', 'aria-label': 'copy' }, 'CP'), extraActions as never);
    const UserRenderer = ({ actions }: { actions?: (text: string) => unknown }) =>
      createElement('div', { 'data-user-row': true }, actions?.('text') as never);
    const OriginalUser = ({ node }: { node: { data: { content: { text: string }[] } } }) =>
      createElement(UserRenderer, {
        actions: (text: string) => createElement(IconRow, { text }),
        node,
      } as never);
    const Original = ({ node }: { node: { id: string } }) => createElement('p', { 'data-native-id': node.id }, node.id);
    const kinds = ['user', 'steering', 'assistant-step', 'tool-call', 'model-retry', 'turn-error', 'turn-max-tokens', 'unknown', 'turn-tail', 'turn-process', 'context', 'turn-trigger'];
    const entries = kinds.map(key => ({
      options: { key, priority: 0 },
      locale: key === 'tool-call' ? 'conversation' : 'chat',
      ...(['assistant-step', 'turn-tail', 'tool-call', 'steering'].includes(key) ? { inject: () => ({}) } : {}),
      component: key === 'user' ? OriginalUser : Original,
    } satisfies StoredEntry));
    const bindingCtx = { id: 'story-ctx' };
    const ctx = {
      uiConversation: { events: { register: () => {} } },
      sessions: { binding: () => ({ session, eventSource: source, ctx: bindingCtx }) },
      conversation: {
        input: {
          for: (targetCtx: unknown) => {
            assert.equal(targetCtx, bindingCtx);
            return {
              setDraft: (text: string) => { restoredDraft = text; },
              focus: () => { focused = true; },
            };
          },
        },
      },
      slots: { entries: () => entries, subscribe: () => () => {}, register: () => () => {}, inject: (_name: string, install: () => () => void) => { disposers.push(install()); } },
      root: { get: () => undefined },
    };
    const rollbackRequests: unknown[] = [], forkRequests: unknown[] = [], opened: string[] = [];
    const baseCurrent = {
      session: { id: 'story', revision: 4, activeAttemptId: null, characterId: 'char', metadata: { title: 'Story' } },
      messages: [
        { id: 'user-msg', sessionId: 'story', position: 0, revision: 1, role: 'user', speaker: 'User', text: 'formatted prompt', sourceText: 'raw user input', extra: {} },
        { id: 'reply-msg', sessionId: 'story', position: 1, revision: 1, role: 'assistant', speaker: 'Mira', selectedCandidateId: 'cand-1', candidates: [{ id: 'cand-1', source: 'model', text: 'reply', createdAt: 2, stateAfter: { values: {} }, worldInfoTiming: {} }] },
      ],
      display: [{ messageId: 'user-msg', text: 'formatted prompt' }, { messageId: 'reply-msg', text: 'reply' }],
      warnings: [],
      globalsRevision: 1,
      globals: {},
    };
    const controller = new Controller(
      async id => { opened.push(id); return id; },
      async () => {},
      () => false,
      (async (op: string, input: unknown) => {
        if (op === 'rollbackTo') {
          rollbackRequests.push(input);
          return { ...baseCurrent, session: { ...baseCurrent.session, revision: 5 }, messages: [], display: [] };
        }
        if (op === 'forkSessionAtMessage') {
          forkRequests.push(input);
          return { id: 'child' };
        }
        if (op === 'getSession' && (input as { sessionId: string }).sessionId === 'child')
          return { ...baseCurrent, session: { ...baseCurrent.session, id: 'child' }, messages: [], display: [] };
        return baseCurrent;
      }) as never,
    );
    Reflect.set(controller, 'selectedId', 'story');
    controller.update({ bootstrap: { sessions: [{ id: 'story' }] } as never, current: baseCurrent as never });
    installNativeProjection(ctx, controller);

    const userEntry = entries.find(entry => entry.options.key === 'user')!;
    const toolEntry = entries.find(entry => entry.options.key === 'tool-call')!;
    const userProps = {
      sessionId: 'story',
      node: {
        id: 'user-msg', key: 'user-msg', kind: 'user', target: 'chat', anchorSeq: 1, visibility: 'visible',
        location: { kind: 'turn', turn: { turn: 2, status: 'closed', start: { seq: 1, time: 1 }, end: { seq: 10, time: 2 } } },
        data: { kind: 'user', seq: 1, time: 1, source: { kind: 'user' }, content: [{ type: 'text', text: 'formatted prompt' }] },
      },
      useInput: (select: (input: { draft: string }) => unknown) => select({ draft: '' }),
      renderFactorySlot: () => null,
      t: (key: string) => key,
    };
    const toolProps = {
      sessionId: 'story',
      node: {
        id: 'tool-2', key: 'tool-2', kind: 'tool-call', target: 'chat', anchorSeq: 2, visibility: 'visible',
        location: { kind: 'step', turn: { turn: 2, status: 'closed', start: { seq: 1, time: 1 }, end: { seq: 10, time: 2 } }, step: { step: 1, status: 'closed', data: new Map(), start: { seq: 2, time: 1 }, end: { seq: 9, time: 2 } } },
        data: {},
      },
      useInput: (select: (input: { draft: string }) => unknown) => select({ draft: '' }),
      t: (key: string) => key,
    };
    root = createRoot(dom.window.document.querySelector('main')!);
    await act(async () => {
      root!.render(createElement('div', {}, createElement(userEntry.component as never, userProps as never), createElement(toolEntry.component as never, toolProps as never)));
    });
    const forkButton = dom.window.document.querySelector<HTMLButtonElement>('button[aria-label="从这里分支"]');
    assert.ok(forkButton && !forkButton.disabled, 'a historical user message must allow branching');
    await act(async () => { forkButton.click(); });
    assert.deepEqual(forkRequests, [{ sessionId: 'story', expectedRevision: 4, messageId: 'user-msg' }]);
    assert.deepEqual(opened, ['child']);
    assert.equal(controller.snapshot().current?.session.id, 'child');
    assert.equal(controller.owns('child'), true);
    await act(async () => { await controller.select('story'); });
    const rollbackButton = dom.window.document.querySelector('button[aria-label="回退到此处"]') as HTMLButtonElement | null;
    assert.ok(rollbackButton && !rollbackButton.disabled, 'user message must render an enabled rollback button');
    await act(async () => { rollbackButton.click(); });
    const confirmButton = [...dom.window.document.querySelectorAll('button')].find(button => button.textContent === '回退') as HTMLButtonElement | undefined;
    assert.ok(confirmButton, 'clicking rollback on a user message must open the rollback confirmation dialog');
    await act(async () => { confirmButton.click(); });
    assert.deepEqual(rollbackRequests, [{ sessionId: 'story', expectedRevision: 4, messageId: 'user-msg' }]);
    assert.equal(restoredDraft, 'raw user input', 'user rollback must restore sourceText into the composer draft');
    assert.equal(focused, true, 'user rollback must focus the composer');
    assert.ok(dom.window.document.querySelector('[data-native-id="tool-2"]'), 'tool-call remains before tombstone publication');
    eventWindow = {
      entries: [
        projection(2, { type: 'dsh-airp/message', sessionId: 'story', messageId: 'user-msg', role: 'user', text: 'formatted prompt', reasoning: '', time: 1, turn: 2, step: 1, status: 'settled', deleted: true, nativeMessageIds: ['user-msg'] }),
      ],
      hasMore: false, revision: 2, change: { kind: 'replace', entries: [] },
    };
    await act(async () => { for (const listener of listeners) listener(); });
    assert.equal(dom.window.document.querySelector('[data-native-id="tool-2"]'), null, 'deleted user turn must also suppress native tool-call rows for that turn');
  } finally {
    if (root) await act(async () => root!.unmount());
    for (const dispose of disposers) dispose();
    for (const [name, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    dom.window.close();
    await rm(directory, { recursive: true, force: true });
  }
});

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
import { Context } from '@deepseek-ai/cordis';
import { Controller } from '../src/client/core/controller.js';
import { ImageController } from '../src/client/images/image-controller.js';
import type { SessionEventLikeEntry, SessionEventSource, SessionEventWindow } from '@deepseek-ai/dsh-api-session-controller/client';
import { SessionSeq } from '@deepseek-ai/dsh-session';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import type { StoredEntry } from '@deepseek-ai/dsh-client-ui-slots';
import type { ChatViewSlotProps, ChatFlowSlotProps, ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client';
import { mergeTurnRailItems } from '@deepseek-ai/dsh-client-ui-chat/src/client/chat/turn-rail-items.ts';
import type { NativeMessageMarker, NativeProjectionRevision, SessionView } from '../src/shared/core/protocol.js';
import { airpRowKey, buildTurnOutlineFromMessages } from '../src/shared/core/turn-outline.js';

const require = createRequire(import.meta.url);

function installDomGlobals(dom: JSDOM): () => void {
  const globals = new Map<string, PropertyDescriptor | undefined>();
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    const value = Reflect.get(dom.window, name);
    Object.defineProperty(globalThis, name, {
      configurable: true,
      writable: true,
      value: typeof value === 'function' && name.endsWith('AnimationFrame') ? value.bind(dom.window) : value,
    });
  }
  globals.set('IS_REACT_ACT_ENVIRONMENT', Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT'));
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: true });
  return () => {
    for (const [name, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  };
}

async function bundleProjection(directory: string, filename: string, primitivesCode: string) {
  const bundled = await build({
    stdin: {
      contents: `export { installNativeProjection, useNativeMarkers, useNativeRevision } from ${JSON.stringify(resolve('src/client/chat/NativeProjection.tsx'))}; export { MessageActionIcons } from ${JSON.stringify(resolve('src/client/chat/MessageActions.tsx'))}; export { MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives';`,
      resolveDir: process.cwd(),
      loader: 'ts',
    },
    bundle: true,
    write: false,
    outfile: join(directory, filename),
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    loader: { '.css': 'local-css', '.svg': 'dataurl', '.png': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"test"', '__AIRP_FRAME_LIBRARIES__': '""' },
    plugins: [
      { name: 'shared-react-runtime', setup(builder) { builder.onResolve({ filter: /^react(?:-dom)?(?:\/.*)?$/ }, args => ({ path: require.resolve(args.path), external: true })); } },
      {
        name: 'primitives-stub',
        setup(builder) {
          builder.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({ path: 'primitives', namespace: 'stub' }));
          builder.onLoad({ filter: /^primitives$/, namespace: 'stub' }, () => ({
            contents: primitivesCode,
            loader: 'js',
            resolveDir: process.cwd(),
          }));
        },
      },
    ],
  });
  for (const file of bundled.outputFiles) await writeFile(file.path, file.contents);
  return require(join(directory, filename));
}

const basicPrimitives = `
  import React from 'react';
  export const Button = ({ children, ...p }) => React.createElement('button', { type: 'button', ...p }, children);
  export const Modal = ({ open, title, footer, children }) => open ? React.createElement('div', { role: 'dialog', 'aria-label': title }, children, footer) : null;
  export const Tooltip = ({ children }) => children;
  export const Input = (p) => React.createElement('input', p);
  export const TextShimmer = ({ children }) => React.createElement('span', null, children);
  export const useClipboardCopy = () => ({ copied: false, onCopy: () => {} });
  export const IconBranchOutlineRegular = () => 'Branch';
  export const IconEditOutlineRegular = () => 'E';
  export const IconChevronLeftOutlineRegular = () => '<';
  export const IconChevronRightOutlineRegular = () => '>';
  export const IconCloseOutlineRegular = () => 'X';
  export const IconCopyOutlineRegular = () => 'C';
  export const IconDownloadOutlineRegular = () => 'D';
  export const IconInfoOutlineRegular = () => 'I';
  export const IconPlusOutlineRegular = () => '+';
  export const IconRefreshOutlineRegular = () => 'R';
  export const IconSparkleRegular = () => '*';
  export const IconTrashOutlineRegular = () => 'T';
  export const StateDot = () => null;
  export const DisclosureRow = () => null;
  export const IconChevronDownOutlineRegular = () => null;
  export const MarkdownText = ({ text }) => React.createElement('div', { 'data-md': true }, text);
  export const JsonBlock = ({ payload }) => React.createElement('pre', null, JSON.stringify(payload));
  export const UserMessageBubble = ({ children, ...p }) => React.createElement('div', p, children);
`;

function createEmptyNativeChatSnapshot(extra: Partial<ChatSnapshot> = {}): ChatSnapshot {
  const nodesMap = new Map<string, unknown>();
  return {
    order: [],
    nodes: {
      get: (key: string) => nodesMap.get(key) as never,
      source: () => ({ getSnapshot: () => undefined, subscribe: () => () => {} }),
      bottomSource: () => ({ getSnapshot: () => false, subscribe: () => () => {} }),
      turnDataSource: () => ({ getSnapshot: () => [], subscribe: () => () => {} }),
      processSource: () => ({ getSnapshot: () => undefined, subscribe: () => () => {} }),
      values: () => [...nodesMap.values()] as never,
    },
    timeline: { turnOrder: [], turns: new Map() },
    locations: {
      getTurn: () => [],
      getStep: () => [],
      getSession: () => [],
      getUnresolved: () => [],
    },
    navigation: { items: () => [] },
    legacy: { partial: null, runningCalls: [] },
    ...extra,
  } as unknown as ChatSnapshot;
}

test('AirpChatView drives native TurnNavigator from canonical turnOutline across rollback, regeneration, branch and unloaded jumps', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'airp-turn-nav-'));
  const dom = new JSDOM('<!doctype html><main></main>', { url: 'http://localhost/', pretendToBeVisual: true });
  dom.window.matchMedia = ((media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} })) as typeof dom.window.matchMedia;
  const restoreGlobals = installDomGlobals(dom);
  let root: Root | undefined;
  const disposers: (() => void)[] = [];
  try {
    const { installNativeProjection, useNativeMarkers, useNativeRevision } = await bundleProjection(directory, 'nav.cjs', basicPrimitives);
    const listeners = new Set<() => void>();
    let eventWindow: SessionEventWindow = { entries: [], hasMore: false, revision: 0, change: { kind: 'replace', entries: [] } };
    const source: SessionEventSource = {
      getSnapshot: () => eventWindow,
      subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
    const publish = (entries: readonly SessionEventLikeEntry[], kind: 'append' | 'prepend' | 'replace') => {
      const window = kind === 'append' ? [...eventWindow.entries, ...entries] : kind === 'prepend' ? [...entries, ...eventWindow.entries] : entries;
      eventWindow = { entries: window, hasMore: false, revision: eventWindow.revision + 1, change: { kind, entries } };
      for (const listener of listeners) listener();
    };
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

    const allMessages = [
      { id: 'msg-0', sessionId: 'story', position: 0, revision: 1, role: 'assistant' as const, speaker: 'Mira', selectedCandidateId: 'c0', candidates: [{ id: 'c0', source: 'greeting' as const, text: 'Opening scene', createdAt: 1, stateAfter: { values: {} }, worldInfoTiming: {} }] },
      { id: 'msg-1', sessionId: 'story', position: 1, revision: 1, role: 'user' as const, speaker: 'User', text: 'First question', extra: {} },
      { id: 'msg-2', sessionId: 'story', position: 2, revision: 1, role: 'assistant' as const, speaker: 'Mira', selectedCandidateId: 'c2', candidates: [{ id: 'c2', source: 'model' as const, text: 'First answer', createdAt: 2, stateAfter: { values: {} }, worldInfoTiming: {} }] },
      { id: 'msg-3', sessionId: 'story', position: 3, revision: 1, role: 'user' as const, speaker: 'User', text: 'Second question', extra: {} },
      { id: 'msg-4', sessionId: 'story', position: 4, revision: 1, role: 'assistant' as const, speaker: 'Mira', selectedCandidateId: 'c4', candidates: [{ id: 'c4', source: 'model' as const, text: 'Regenerated answer', createdAt: 3, stateAfter: { values: {} }, worldInfoTiming: {} }] },
    ];
    const fullOutline = buildTurnOutlineFromMessages(allMessages);
    const pageRequests: Array<{ beforePosition?: number; limit?: number }> = [];

    const makeView = (messages: typeof allMessages, revision: number, hasMore: boolean, beforePosition: number | null, outline = fullOutline): SessionView => ({
      session: {
        id: 'story', revision, activeAttemptId: null, characterId: 'char',
        metadata: { title: 'Story', worldbookIds: [], legacy: {} },
        model: { provider: 'test', model: 'test' }, createdAt: 1, updatedAt: 1,
        variableDefinition: { formatVersion: 1, schema: { type: 'object' } },
        initialization: { sharedSource: 'empty', sharedState: { values: {} }, openings: [], openingId: null, stamp: { nowMs: 1, randomSeed: 't' } },
      },
      messages,
      display: messages.map(m => ({ messageId: m.id, text: m.role === 'user' ? m.text : m.candidates[0]!.text })),
      variables: {},
      globals: {},
      globalsRevision: 1,
      warnings: [],
      worldbooks: [],
      hasMore,
      beforePosition,
      turnOutline: outline,
    });

    const controller = new Controller(
      async id => id,
      async () => {},
      () => false,
      (async (op: string, input: { beforePosition?: number; limit?: number }) => {
        if (op === 'getMessagesPage') {
          pageRequests.push(input);
          const before = input.beforePosition ?? allMessages.length;
          const older = allMessages.filter(m => m.position < before);
          return makeView(older, 5, false, 0);
        }
        return makeView(allMessages.slice(3), 5, true, 3);
      }) as never,
    );
    Reflect.set(controller, 'selectedId', 'story');
    // Start with only the last turn loaded (positions 3..4), turns 1..2 unloaded in turnOutline.
    controller.update({
      bootstrap: { sessions: [{ id: 'story' }] } as never,
      current: makeView(allMessages.slice(3), 5, true, 3),
    });

    const capturedViewProps: {
      railItems?: ReturnType<typeof mergeTurnRailItems>;
      loadThrough?: ChatViewSlotProps['loadThrough'];
      hasMore?: boolean;
      firstSeq?: number | null;
      otherPassedThrough?: boolean;
    } = {};

    const NativeChatView = (props: ChatViewSlotProps) => {
      const loaded = props.useChat(s => s.navigation.items());
      const outline = props.useProjection('turnOutline');
      const order = props.useChat(s => s.order);
      const nodes = props.useChat(s => s.nodes);
      const hasMore = props.useSession(s => s.hasMore);
      if (props.sessionId === 'story') {
        capturedViewProps.railItems = mergeTurnRailItems(loaded, outline);
        capturedViewProps.loadThrough = props.loadThrough;
        capturedViewProps.hasMore = hasMore;
        capturedViewProps.firstSeq = order[0] ? (nodes.get(order[0])?.anchorSeq ?? null) : null;
      } else {
        capturedViewProps.otherPassedThrough = outline === 'native-other-outline';
      }
      return createElement('div', { 'data-chat-view': props.sessionId });
    };

    const viewEntries: StoredEntry[] = [{ options: { id: 'chat', order: 0 }, component: NativeChatView }];
    const flowEntries: StoredEntry[] = [{ options: { priority: 0 }, component: () => null }];
    const slotMap: Record<string, StoredEntry[]> = {
      'conversation.view': viewEntries,
      'conversation.chat.flow': flowEntries,
      'conversation.chat.node': [],
    };
    const ctx = {
      sessions: { binding: () => ({ session: { subscribe: () => () => {}, getSnapshot: () => ({ running: false, awaitingFirstTurn: false, pendingSubmissions: [], openState: 'open', hasMore: false, loadingOlder: false, historyLoadStatus: 'idle', historyWasPartial: false }) }, eventSource: source }) },
      slots: {
        entries: (name: string) => slotMap[name] ?? [],
        subscribe: () => () => {},
        register: () => () => {},
        spec: () => true,
        inject: (_name: string, install: () => () => void) => { disposers.push(install()); },
      },
      [Context.root]: { get: () => undefined },
    };

    installNativeProjection(ctx, controller, new ImageController(async () => ({ jobs: [], slots: [] }) as never));

    // Native DSH has 9 polluted turns from regenerations & rollbacks, but AIRP should override them cleanly.
    const pollutedNativeChat = createEmptyNativeChatSnapshot({
      navigation: {
        items: () => Array.from({ length: 9 }, (_, i) => ({ turn: i + 1, anchorKey: `native:${i}`, prompt: 'AIRP regenerate', response: 'stale' })),
      },
    });
    const nativeSession = { running: false, awaitingFirstTurn: false, pendingSubmissions: [], openState: 'open', openError: null, hasMore: false, loadingOlder: false, historyLoadStatus: 'idle', historyWasPartial: false };
    let observedRevision: NativeProjectionRevision | null = null;
    let observedMarkers: readonly NativeMessageMarker[] = [];
    const Observe = () => {
      observedRevision = useNativeRevision(ctx, 'story');
      observedMarkers = useNativeMarkers(ctx, 'story');
      return null;
    };

    const makeViewProps = (sessionId: string) => ({
      sessionId,
      useSession: (sel: (s: typeof nativeSession) => unknown) => sel(nativeSession),
      useChat: (sel: (s: ChatSnapshot) => unknown) => sel(pollutedNativeChat),
      useConversation: () => undefined,
      useProjection: (key: string) => (sessionId === 'other' && key === 'turnOutline' ? 'native-other-outline' : [{ turn: 99, seq: 999, prompt: 'polluted', response: 'ghost' }]),
      loadOlder: () => {},
      consumeOlder: () => true,
      loadThrough: async () => {},
    });

    root = createRoot(dom.window.document.querySelector('main')!);
    const ViewComponent = viewEntries[0]!.component as never;
    const render = () => root!.render(createElement('div', {},
      createElement(Observe),
      createElement(ViewComponent, makeViewProps('story') as never),
      createElement(ViewComponent, makeViewProps('other') as never),
    ));

    await act(async () => render());
    assert.equal(capturedViewProps.otherPassedThrough, true, 'non-AIRP sessions must keep native turnOutline untouched');
    assert.equal(capturedViewProps.hasMore, true);
    assert.equal(capturedViewProps.firstSeq, 3);
    assert.deepEqual(
      capturedViewProps.railItems?.map(item => ({ turn: item.turn, kind: item.anchor.kind, prompt: item.prompt, response: item.response })),
      [
        { turn: 1, kind: 'unloaded', prompt: '', response: 'Opening scene' },
        { turn: 2, kind: 'unloaded', prompt: 'First question', response: 'First answer' },
        { turn: 3, kind: 'loaded', prompt: 'Second question', response: 'Regenerated answer' },
      ],
      'rail must merge AIRP full outline with loaded window and suppress polluted native turns',
    );
    assert.deepEqual(capturedViewProps.railItems?.[2]?.anchor, { kind: 'loaded', key: airpRowKey('msg-3') });

    // Clicking unloaded turn 1 invokes loadThrough(0) -> controller.loadThroughPosition -> all 3 turns become loaded.
    await act(async () => {
      await capturedViewProps.loadThrough!(SessionSeq(0));
    });
    assert.equal(pageRequests.length, 1);
    assert.equal(pageRequests[0]?.beforePosition, 3);
    assert.equal(capturedViewProps.hasMore, false);
    assert.equal(capturedViewProps.firstSeq, 0);
    assert.deepEqual(
      capturedViewProps.railItems?.map(item => ({ turn: item.turn, anchor: item.anchor })),
      [
        { turn: 1, anchor: { kind: 'loaded', key: airpRowKey('msg-0') } },
        { turn: 2, anchor: { kind: 'loaded', key: airpRowKey('msg-1') } },
        { turn: 3, anchor: { kind: 'loaded', key: airpRowKey('msg-3') } },
      ],
    );

    // Rolling back turn 3 immediately shrinks native TurnNavigator ticks from 3 to 2 with zero ghosts.
    const rolledBack = allMessages.slice(0, 3);
    await act(async () => {
      controller.update({ current: makeView(rolledBack, 6, false, 0, buildTurnOutlineFromMessages(rolledBack)) });
    });
    assert.deepEqual(
      capturedViewProps.railItems?.map(item => item.turn),
      [1, 2],
      'rollback must remove rolled-back turns from native TurnNavigator immediately',
    );

    // Revision-only append updates revision without invalidating markers reference.
    const markersBefore = observedMarkers;
    const rev = { type: 'dsh-airp/revision', sessionId: 'story', sessionRevision: 12, globalsRevision: 4 };
    await act(async () => publish([projection(3, rev)], 'append'));
    assert.deepEqual(observedRevision, rev);
    assert.strictEqual(observedMarkers, markersBefore);
    await act(async () => publish([projection(1, { ...rev, sessionRevision: 10, globalsRevision: 3 })], 'prepend'));
    assert.deepEqual(observedRevision, rev);
  } finally {
    if (root) await act(async () => root!.unmount());
    for (const dispose of disposers) dispose();
    restoreGlobals();
    dom.window.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('AirpChatFlow renders canonical rows with data-chat-turn/anchor keys, assistant turn-tail actions, and user rollback draft restoration', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'airp-flow-ui-'));
  const dom = new JSDOM('<!doctype html><main></main>', { url: 'http://localhost/', pretendToBeVisual: true });
  dom.window.matchMedia = ((media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} })) as typeof dom.window.matchMedia;
  const restoreGlobals = installDomGlobals(dom);
  let root: Root | undefined;
  const disposers: (() => void)[] = [];
  try {
    const { installNativeProjection, MessageActionIcons, MarkdownText } = await bundleProjection(directory, 'flow.cjs', basicPrimitives);
    const source: SessionEventSource = {
      getSnapshot: () => ({ entries: [], hasMore: false, revision: 1, change: { kind: 'replace', entries: [] } }),
      subscribe: () => () => {},
    };
    const lifecycle = { running: false, awaitingFirstTurn: false, pendingSubmissions: [] };
    const session = { subscribe: () => () => {}, getSnapshot: () => lifecycle };
    let restoredDraft = '';
    let focused = false;
    let copiedText = '';

    const IconRow = ({ extraActions, text }: { text?: string; extraActions?: unknown }) =>
      createElement('div', { 'data-clock': 'start' },
        createElement('button', { type: 'button', 'aria-label': 'copy', onClick: () => { copiedText = text ?? ''; } }, 'CP'),
        extraActions as never);
    const UserRenderer = ({ actions }: { actions?: (text: string) => unknown }) =>
      createElement('div', { 'data-user-row': true }, actions?.('text') as never);
    const OriginalUser = ({ node }: { node: { data: { content: { text: string }[] } } }) =>
      createElement(UserRenderer, { actions: (text: string) => createElement(IconRow, { text }), node } as never);
    const AssistantBody = ({ blocks }: { blocks: Array<{ kind: string; text: string }> }) =>
      createElement('div', { 'data-assistant-body': true }, blocks.map((b, i) => createElement(MarkdownText, { key: i, text: b.text })));
    const OriginalAssistant = ({ node }: { node: { data: { blocks: Array<{ kind: string; text: string }> } } }) =>
      createElement(AssistantBody, { blocks: node.data.blocks });
    const OriginalTail = ({ node, useAccess, renderSlot }: {
      node: { data: { closing?: { finalNode: { messageId: string }; blocks: Array<{ text: string }> } } };
      useAccess: (action: string) => boolean;
      renderSlot: (name: string, owner: { messageId?: string }) => unknown;
    }) => createElement(
      'div',
      { 'data-tail-rendered': node.data.closing?.finalNode.messageId },
      useAccess('session/fork') ? createElement('button', { type: 'button', 'aria-label': 'message.branch' }, 'NativeFork') : null,
      createElement('button', { type: 'button', 'aria-label': 'copy', onClick: () => { copiedText = node.data.closing?.blocks[0]?.text ?? ''; } }, 'Copy'),
      renderSlot('conversation.chat.assistant-actions', { messageId: node.data.closing?.finalNode.messageId }) as never,
    );
    const OriginalNode = ({ node }: { node: { id: string } }) => createElement('p', { 'data-native-id': node.id }, node.id);

    const kinds = ['user', 'steering', 'assistant-step', 'tool-call', 'model-retry', 'turn-error', 'turn-max-tokens', 'unknown', 'turn-tail', 'turn-process', 'context', 'turn-trigger'];
    const nodeEntries: StoredEntry[] = kinds.map(key => ({
      options: { key, priority: 0 },
      locale: key === 'tool-call' ? 'conversation' : 'chat',
      ...(['assistant-step', 'turn-tail', 'tool-call', 'steering'].includes(key) ? { inject: () => ({}) } : {}),
      component: key === 'user' ? OriginalUser : key === 'assistant-step' ? OriginalAssistant : key === 'turn-tail' ? OriginalTail : OriginalNode,
    }));

    let nativeFlowEntriesCount = -1;
    const OriginalFlow = (props: ChatFlowSlotProps) => {
      nativeFlowEntriesCount = props.entries.length;
      return createElement('div', { 'data-native-flow-tail': props.entries.length });
    };
    const flowEntries: StoredEntry[] = [{ options: { priority: 0 }, component: OriginalFlow }];
    const slotMap: Record<string, StoredEntry[]> = {
      'conversation.view': [],
      'conversation.chat.flow': flowEntries,
      'conversation.chat.node': nodeEntries,
    };
    const bindingCtx = { id: 'story-ctx' };
    const ctx = {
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
      slots: {
        entries: (name: string) => slotMap[name] ?? [],
        subscribe: () => () => {},
        register: () => () => {},
        spec: () => true,
        inject: (_name: string, install: () => () => void) => { disposers.push(install()); },
      },
      [Context.root]: { get: () => undefined },
    };

    const rollbackRequests: unknown[] = [];
    const forkRequests: unknown[] = [];
    const opened: string[] = [];
    const baseMessages = [
      { id: 'opening-msg', sessionId: 'story', position: 0, revision: 1, role: 'assistant' as const, speaker: 'Mira', selectedCandidateId: 'c0', candidates: [{ id: 'c0', source: 'greeting' as const, text: 'Opening text', createdAt: 1, stateAfter: { values: {} }, worldInfoTiming: {} }] },
      { id: 'user-msg', sessionId: 'story', position: 1, revision: 1, role: 'user' as const, speaker: 'User', text: 'formatted prompt', sourceText: 'raw user input', extra: {} },
      { id: 'reply-msg', sessionId: 'story', position: 2, revision: 1, role: 'assistant' as const, speaker: 'Mira', selectedCandidateId: 'cand-1', candidates: [{ id: 'cand-1', source: 'model' as const, text: 'raw canonical text', createdAt: 2, stateAfter: { values: {} }, worldInfoTiming: {} }] },
    ];
    const baseCurrent: SessionView = {
      session: {
        id: 'story', revision: 4, activeAttemptId: null, characterId: 'char',
        metadata: { title: 'Story', worldbookIds: [], legacy: {} },
        model: { provider: 'test', model: 'test' }, createdAt: 1, updatedAt: 1,
        variableDefinition: { formatVersion: 1, schema: { type: 'object' } },
        initialization: { sharedSource: 'empty', sharedState: { values: {} }, openings: [], openingId: null, stamp: { nowMs: 1, randomSeed: 't' } },
      },
      messages: baseMessages,
      display: [
        { messageId: 'opening-msg', text: 'Opening text' },
        { messageId: 'user-msg', text: 'formatted prompt' },
        { messageId: 'reply-msg', text: 'rendered reply' },
      ],
      variables: {},
      globals: {},
      globalsRevision: 1,
      warnings: [],
      worldbooks: [],
      hasMore: false,
      beforePosition: 0,
      turnOutline: buildTurnOutlineFromMessages(baseMessages),
    };

    const controller = new Controller(
      async id => { opened.push(id); return id; },
      async () => {},
      () => false,
      (async (op: string, input: unknown) => {
        if (op === 'rollbackTo') {
          rollbackRequests.push(input);
          const remaining = baseMessages.slice(0, 1);
          return {
            ...baseCurrent,
            session: { ...baseCurrent.session, revision: 5 },
            messages: remaining,
            display: baseCurrent.display.slice(0, 1),
            turnOutline: buildTurnOutlineFromMessages(remaining),
          };
        }
        if (op === 'forkSessionAtMessage') {
          forkRequests.push(input);
          return { id: 'child' };
        }
        if (op === 'getSession' && (input as { sessionId: string }).sessionId === 'child')
          return { ...baseCurrent, session: { ...baseCurrent.session, id: 'child' }, messages: [], display: [], turnOutline: [] };
        return baseCurrent;
      }) as never,
    );
    Reflect.set(controller, 'selectedId', 'story');
    controller.update({ bootstrap: { sessions: [{ id: 'story' }], settings: { data: {} } } as never, current: baseCurrent });
    installNativeProjection(ctx, controller, new ImageController(async () => ({ jobs: [], slots: [] }) as never));

    const nativeSnap = createEmptyNativeChatSnapshot();
    const renderNodeSlot = (_slot: string, owner: { node: { kind: string; id: string } }, opts: { entryKey: string }) => {
      const entry = nodeEntries.find(e => e.options.key === opts.entryKey)!;
      return createElement(entry.component as never, {
        ...owner,
        sessionId: 'story',
        useAccess: () => true,
        renderFactorySlot: () => null,
        renderSlot: (name: string, childOwner: { messageId?: string }) =>
          name === 'conversation.chat.assistant-actions'
            ? createElement('span', { 'data-airp-assistant-actions': childOwner.messageId },
                createElement(MessageActionIcons, {
                  controller,
                  ctx,
                  sessionId: 'story',
                  message: controller.snapshot().current!.messages.find(m => m.id === childOwner.messageId)!,
                  nativeRunning: false,
                }))
            : null,
        t: (key: string) => key,
      } as never);
    };

    const FlowComponent = flowEntries[0]!.component as never;
    const flowProps = {
      sessionId: 'story',
      entries: [{ kind: 'node', key: 'stale-native-1' }, { kind: 'node', key: 'stale-native-2' }],
      pendingInputs: [],
      useSession: (sel: (s: typeof lifecycle) => unknown) => sel(lifecycle),
      useChat: (sel: (s: ChatSnapshot) => unknown) => sel(nativeSnap),
      renderSlot: renderNodeSlot,
      useGroupAction: () => ({ current: null }),
    };

    const rowCommits = new Set<string>();
    root = createRoot(dom.window.document.querySelector('main')!);
    await act(async () => {
      root!.render(createElement(Profiler, { id: 'flow', onRender: id => rowCommits.add(id) },
        createElement('div', { 'data-slot': 'conversation.chat.flow' }, createElement(FlowComponent, flowProps as never))));
    });

    assert.equal(nativeFlowEntriesCount, 0, 'idle canonical flow must not mount stale native history entries');
    const rows = [...dom.window.document.querySelectorAll('[data-slot="conversation.chat.flow"] > .airp-flow-item')];
    assert.deepEqual(
      rows.map(el => ({ key: el.getAttribute('data-chat-anchor-key'), turn: el.getAttribute('data-chat-turn'), kind: el.getAttribute('data-chat-flow-kind') })),
      [
        { key: 'airp:opening-msg', turn: '1', kind: 'assistant-step' },
        { key: 'airp:opening-msg:tail', turn: '1', kind: 'turn-tail' },
        { key: 'airp:user-msg', turn: '2', kind: 'user' },
        { key: 'airp:reply-msg', turn: '2', kind: 'assistant-step' },
        { key: 'airp:reply-msg:tail', turn: '2', kind: 'turn-tail' },
      ],
    );
    assert.equal(dom.window.document.querySelector('button[aria-label="message.branch"]'), null, 'AIRP turns must disable native session/fork');
    assert.ok(dom.window.document.querySelector('[data-airp-assistant-actions="reply-msg"]'), 'assistant turn-tail must render AIRP actions');
    assert.ok(dom.window.document.querySelector('.airp-native-message-tail[data-airp-last-assistant="true"]'));

    // Copy on last assistant copies raw canonical text.
    const tailCopy = dom.window.document.querySelector('[data-tail-rendered="reply-msg"] button[aria-label="copy"]') as HTMLButtonElement;
    await act(async () => { tailCopy.click(); });
    assert.equal(copiedText, 'raw canonical text');

    // Fork on user message creates child branch, then switch back and rollback user-msg.
    const userRow = dom.window.document.querySelector('[data-chat-anchor-key="airp:user-msg"]')!;
    const forkButton = userRow.querySelector<HTMLButtonElement>('button[aria-label="从这里分支"]')!;
    await act(async () => { forkButton.click(); });
    assert.deepEqual(forkRequests, [{ sessionId: 'story', expectedRevision: 4, messageId: 'user-msg' }]);
    assert.deepEqual(opened, ['child']);
    await act(async () => { await controller.select('story'); });

    const rollbackButton = dom.window.document.querySelector('[data-chat-anchor-key="airp:user-msg"] button[aria-label="回退到此处"]') as HTMLButtonElement;
    await act(async () => { rollbackButton.click(); });
    const confirmButton = [...dom.window.document.querySelectorAll('button')].find(button => button.textContent === '回退') as HTMLButtonElement;
    await act(async () => { confirmButton.click(); });
    assert.deepEqual(rollbackRequests, [{ sessionId: 'story', expectedRevision: 4, messageId: 'user-msg' }]);
    assert.equal(restoredDraft, 'raw user input');
    assert.equal(focused, true);

    const remainingRows = [...dom.window.document.querySelectorAll('[data-slot="conversation.chat.flow"] > .airp-flow-item')];
    assert.deepEqual(
      remainingRows.map(el => ({ key: el.getAttribute('data-chat-anchor-key'), turn: el.getAttribute('data-chat-turn') })),
      [
        { key: 'airp:opening-msg', turn: '1' },
        { key: 'airp:opening-msg:tail', turn: '1' },
      ],
      'rollback must immediately drop deleted rows from ChatFlow without waiting for native tombstones',
    );
  } finally {
    if (root) await act(async () => root!.unmount());
    for (const dispose of disposers) dispose();
    restoreGlobals();
    dom.window.close();
    await rm(directory, { recursive: true, force: true });
  }
});

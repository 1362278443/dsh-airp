import { UserMessageBubble } from '@deepseek-ai/dsh-client-ui-primitives';
import { cloneElement, useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import type { ComponentType, ReactElement } from 'react';
import { Context } from '@deepseek-ai/cordis';
import type { SessionEventLike, SessionEventSource, SessionSnapshot } from '@deepseek-ai/dsh-api-session-controller/client';
import type {
  AssistantChatData,
  ChatFlowSlotProps,
  ChatNode,
  ChatNodeHookContext,
  ChatNodeOwnerProps,
  ChatNodeViewProps,
  ChatSnapshot,
  ChatViewSlotProps,
  FinalAssistantChatData,
} from '@deepseek-ai/dsh-client-ui-chat/client';
import type { AssistantBlock, ConversationSnapshot } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { StoredEntry } from '@deepseek-ai/dsh-client-ui-slots';
import type { MessageId } from '@deepseek-ai/dsh-llm';
import type { SessionId, SessionSeq } from '@deepseek-ai/dsh-session/types';
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment';
import type { RuntimeSnapshot } from '../../shared/core/message-runtime.js';
import type { DisplayMessage } from '../../shared/core/compat.js';
import type { NativeMessageMarker, NativeProjectionRevision, SessionView } from '../../shared/core/protocol.js';
import { validateNativeGenerationSettlement } from '../../shared/core/protocol.js';
import { actionValue } from '../../shared/core/model.js';
import type { Message } from '../../shared/core/model.js';
import { messageText, selectedCandidate } from '../../shared/core/message.js';
import { airpRowKey } from '../../shared/core/turn-outline.js';
import type { Controller, PageState } from '../core/controller.js';
import { NativeMessageContent } from './NativeMessageContent.js';
import { MessageContent } from './MessageContent.js';
import { composeNativeUserFactory } from './native-content-composer.js';
import { MessageActions, MessageActionIcons } from './MessageActions.js';
import { insertNativeActions, nativeUserBubble } from './native-user-actions.js';
import { imageAttachmentTarget, illustrationBlock, illustrationSlots, planStatusBlock, projectIllustrations, runtimeIllustrations } from '../images/image-projection.js';
import { generatedImageUrl, imageTargetKey, useImageState, type ImageController, type ImageMessageTarget } from '../images/image-controller.js';
import {
  EMPTY_NAVIGATION_MODEL,
  activeStreamingMarker,
  buildCanonicalNavigation,
  buildCanonicalStubNodes,
  createChatSnapshotAdapter,
  createSessionSnapshotAdapter,
  latestSettlementRevision,
  selectLiveNativeEntries,
  syntheticTurnLocation,
} from './canonical-chat-adapter.js';

const AIRP_ROW_PREFIX = 'airp:';
const staticDisclosureReset = {
  getSnapshot: () => 0,
  subscribe: () => () => {},
};
const EMPTY_STRING_LIST: readonly string[] = [];
const EMPTY_STUB_NODES: ReadonlyMap<string, ChatNode> = new Map();
const liveIllustrationTargets = new WeakMap<ChatNode, ImageMessageTarget>();

function restoreComposerDraft(ctx: Context, sessionId: string, text: string): void {
  const binding = ctx.sessions.binding(sessionId as SessionId);
  const input = binding ? ctx.conversation?.input.for(binding.ctx) : undefined;
  if (!input) return;
  input.setDraft(text);
  input.focus();
}

function projectionText(event: SessionEventLike): string | undefined {
  if (event.type !== 'user/message' || event.surfaceOp === 'append' || event.data.source.kind !== 'dsh-airp-projection')
    return;
  const content = event.data.content;
  if (content.length === 1 && content[0]?.type === 'text') return content[0].text;
}

/** Only this plugin's valid, replacement-only marker may alter native Chat. */
function projectionMessage(event: SessionEventLike): NativeMessageMarker | null {
  const text = projectionText(event);
  if (!text?.startsWith('{"type":"dsh-airp/message"')) return null;
  let value: Partial<NativeMessageMarker>;
  try {
    value = JSON.parse(text) as Partial<NativeMessageMarker>;
  } catch {
    return null;
  }
  if (
    value.type !== 'dsh-airp/message' ||
    typeof value.sessionId !== 'string' ||
    typeof value.messageId !== 'string' ||
    (value.role !== 'user' && value.role !== 'assistant') ||
    typeof value.text !== 'string' ||
    typeof value.reasoning !== 'string' ||
    !Number.isFinite(value.time) ||
    !Number.isInteger(value.turn) ||
    !Number.isInteger(value.step) ||
    !['streaming', 'settled', 'interrupted'].includes(value.status ?? '') ||
    typeof value.deleted !== 'boolean'
  )
    return null;
  for (const id of [value.nativeAttemptId, value.attemptId, value.targetMessageId, value.targetCandidateId])
    if (id !== undefined && typeof id !== 'string') return null;
  if (value.action !== undefined) {
    try {
      actionValue(value.action);
    } catch {
      return null;
    }
  }
  for (const field of ['textHash', 'reasoningHash'] as const)
    if (typeof value[field] !== 'string' || !/^[0-9a-f]{64}$/.test(value[field])) delete value[field];
  if (value.settlement !== undefined) {
    try {
      if (value.deleted && value.role === 'assistant' && value.attemptId)
        value.settlement = validateNativeGenerationSettlement(value.settlement);
      else delete value.settlement;
    } catch {
      delete value.settlement;
    }
  }
  return value as NativeMessageMarker;
}

function projectionRevision(event: SessionEventLike): NativeProjectionRevision | null {
  const text = projectionText(event);
  if (!text?.startsWith('{"type":"dsh-airp/revision"')) return null;
  try {
    const value = JSON.parse(text) as Partial<NativeProjectionRevision>;
    if (
      typeof value.sessionId !== 'string' ||
      typeof value.sessionRevision !== 'number' ||
      !Number.isSafeInteger(value.sessionRevision) ||
      value.sessionRevision < 0 ||
      typeof value.globalsRevision !== 'number' ||
      !Number.isSafeInteger(value.globalsRevision) ||
      value.globalsRevision < 0
    )
      return null;
    return value as NativeProjectionRevision;
  } catch {
    return null;
  }
}

const emptyMarkers: readonly NativeMessageMarker[] = [];
interface NativeProjectionWindow {
  revision: number;
  markers: readonly NativeMessageMarker[];
  storyRevisions: Map<string, NativeProjectionRevision>;
}
const markerWindows = new WeakMap<SessionEventSource, NativeProjectionWindow>();

/** Transient native chunks do not invalidate the canonical marker projection. */
function projectionFor(source: SessionEventSource): NativeProjectionWindow {
  const window = source.getSnapshot(),
    previous = markerWindows.get(source);
  if (previous && previous.revision === window.revision) return previous;
  const incremental = previous && window.revision === previous.revision + 1 && window.change.kind === 'append';
  const entries = incremental && window.change.kind === 'append' ? window.change.entries : window.entries;
  let byId = incremental ? undefined : new Map<string, NativeMessageMarker>();
  let storyRevisions = incremental ? previous.storyRevisions : new Map<string, NativeProjectionRevision>();
  for (const entry of entries) {
    const marker = projectionMessage(entry.event);
    if (marker) {
      byId ??= new Map(previous?.markers.map(marker => [marker.messageId, marker]));
      byId.set(marker.messageId, marker);
    } else {
      const revision = projectionRevision(entry.event);
      if (!revision) continue;
      const prior = previous?.storyRevisions.get(revision.sessionId);
      const latest =
        prior?.sessionRevision === revision.sessionRevision && prior.globalsRevision === revision.globalsRevision
          ? prior
          : revision;
      if (storyRevisions.get(revision.sessionId) === latest) continue;
      if (storyRevisions === previous?.storyRevisions) storyRevisions = new Map(storyRevisions);
      storyRevisions.set(revision.sessionId, latest);
    }
  }
  const result: NativeProjectionWindow = {
    revision: window.revision,
    markers: byId ? [...byId.values()] : previous?.markers ?? emptyMarkers,
    storyRevisions,
  };
  markerWindows.set(source, result);
  return result;
}

export function useNativeMarkers(ctx: Context, sessionId: string): readonly NativeMessageMarker[] {
  const source = ctx.sessions.binding(sessionId as SessionId)?.eventSource;
  const subscribe = useCallback((listener: () => void) => source?.subscribe(listener) ?? (() => {}), [source]);
  const snapshot = useCallback(() => (source ? projectionFor(source).markers : emptyMarkers), [source]);
  return useSyncExternalStore(subscribe, snapshot);
}

export function useNativeRevision(ctx: Context, sessionId: string): NativeProjectionRevision | null {
  const source = ctx.sessions.binding(sessionId as SessionId)?.eventSource;
  const subscribe = useCallback((listener: () => void) => source?.subscribe(listener) ?? (() => {}), [source]);
  const snapshot = useCallback(
    () => (source ? (projectionFor(source).storyRevisions.get(sessionId) ?? null) : null),
    [source, sessionId],
  );
  return useSyncExternalStore(subscribe, snapshot);
}

function decorateChatView(ctx: Context, controller: Controller): void {
  ctx.slots.inject('conversation.view', () => {
    let installed: { entry: StoredEntry; original: unknown; component: unknown } | null = null;
    const refresh = (owner = ctx) => {
      if ((owner !== ctx && !owner.get?.('slots')) || !owner.slots?.spec?.('conversation.view')) return;
      owner.slots.register(
        { name: 'conversation.view', id: 'dsh-airp:chat-refresh', order: 9999, label: '' },
        () => null,
      )();
    };
    const reconcile = () => {
      const entry = ctx.slots.entries('conversation.view').find(candidate => candidate.options.id === 'chat');
      if (installed?.entry === entry) return;
      if (installed && installed.entry.component === installed.component) installed.entry.component = installed.original;
      installed = null;
      if (!entry) return;
      const Original = entry.component as ComponentType<ChatViewSlotProps>;
      const Component = (props: ChatViewSlotProps) => {
        const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
        if (!controller.owns(props.sessionId)) return <Original {...props} />;
        return <AirpChatView {...props} Original={Original} controller={controller} state={state} />;
      };
      entry.component = Component;
      installed = { entry, original: Original, component: Component };
      refresh();
    };
    const unsubscribe = ctx.slots.subscribe('conversation.view', reconcile);
    reconcile();
    return () => {
      unsubscribe();
      if (installed && installed.entry.component === installed.component) {
        installed.entry.component = installed.original;
        installed = null;
        refresh(ctx[Context.root]);
      } else {
        installed = null;
      }
    };
  });
}

function decorateChatFlow(ctx: Context, controller: Controller, imageController: ImageController): void {
  ctx.slots.inject('conversation.chat.flow', () => {
    let installed: { entry: StoredEntry; original: unknown; component: unknown } | null = null;
    const refresh = (owner = ctx) => {
      if ((owner !== ctx && !owner.get?.('slots')) || !owner.slots?.spec?.('conversation.chat.flow')) return;
      const entries = owner.slots.entries('conversation.chat.flow');
      const priority = Math.max(0, ...entries.map(entry => entry.options.priority ?? 0)) + 1;
      owner.slots.register({ name: 'conversation.chat.flow', priority }, () => null)();
    };
    const reconcile = () => {
      const entries = ctx.slots.entries('conversation.chat.flow');
      const entry = entries
        .filter(candidate => candidate.component)
        .sort((a, b) => (a.options.priority ?? 0) - (b.options.priority ?? 0))[0];
      if (installed?.entry === entry) return;
      if (installed && installed.entry.component === installed.component) installed.entry.component = installed.original;
      installed = null;
      if (!entry) return;
      const Original = entry.component as ComponentType<ChatFlowSlotProps>;
      const Component = (props: ChatFlowSlotProps) => {
        const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
        if (!controller.owns(props.sessionId)) return <Original {...props} />;
        return <AirpChatFlow {...props} Original={Original} controller={controller} imageController={imageController} ctx={ctx} state={state} />;
      };
      entry.component = Component;
      installed = { entry, original: Original, component: Component };
      refresh();
    };
    const unsubscribe = ctx.slots.subscribe('conversation.chat.flow', reconcile);
    reconcile();
    return () => {
      unsubscribe();
      if (installed && installed.entry.component === installed.component) {
        installed.entry.component = installed.original;
        installed = null;
        refresh(ctx[Context.root]);
      } else {
        installed = null;
      }
    };
  });
}

/**
 * Canonical AIRP messages render directly inside native ChatFlow and drive
 * DSH's native TurnNavigator via ChatView; DSH owns live streaming chunks.
 */
export function installNativeProjection(ctx: Context, controller: Controller, imageController: ImageController): void {
  decorateChatView(ctx, controller);
  decorateChatFlow(ctx, controller, imageController);
  // Decorate native renderers without replacing their icon rows or child slots.
  ctx.slots.inject('conversation.chat.node', () => {
    const installed = new Map<string, { entry: StoredEntry; original: unknown; component: unknown }>();
    const refresh = (owner = ctx) => {
      const entries = ctx.slots.entries('conversation.chat.node');
      const priority = Math.max(0, ...entries.map(entry => entry.options.priority ?? 0)) + 1;
      const context = entries.find(entry => entry.options.key === 'context');
      if (context) {
        const Original = context.component as ComponentType<ChatNodeViewProps>;
        owner.slots.register(
          { name: 'conversation.chat.node', key: 'context', priority, locale: 'chat' },
          (props: ChatNodeViewProps<'context'>) => <Original {...props} />,
        )();
      }
    };
    const reconcile = () => {
      let changed = false;
      const entries = ctx.slots.entries('conversation.chat.node');
      for (const key of [
        'user',
        'turn-process',
        'assistant-step',
        'turn-tail',
        'context',
        'turn-trigger',
        'tool-call',
        'model-retry',
        'turn-error',
        'turn-max-tokens',
        'unknown',
      ] as const) {
        const active = installed.get(key);
        const entry = entries
          .filter(entry => entry.options.key === key)
          .sort((a, b) => (a.options.priority ?? 0) - (b.options.priority ?? 0))[0];
        if (active?.entry === entry) continue;
        if (active && active.entry.component === active.component) {
          active.entry.component = active.original;
          changed = true;
        }
        installed.delete(key);
        if (!entry) continue;
        const injected = key === 'assistant-step' || key === 'turn-tail' || key === 'tool-call';
        const passthrough =
          key === 'tool-call' || key === 'model-retry' || key === 'turn-error' || key === 'turn-max-tokens' || key === 'unknown';
        if (
          entry.store ||
          entry.locale !== (key === 'tool-call' ? 'conversation' : 'chat') ||
          (injected ? !entry.inject : !!entry.inject)
        )
          throw new Error(`DSH ${key} renderer contract changed; AIRP cannot safely compose this renderer`);
        const Original = entry.component as ComponentType<ChatNodeViewProps>;
        const Component = (props: ChatNodeViewProps) => {
          if (passthrough) return <Original {...props} />;
          return <CanonicalNode {...props} controller={controller} imageController={imageController} Original={Original} ctx={ctx} />;
        };
        entry.component = Component;
        installed.set(key, { entry, original: Original, component: Component });
        changed = true;
      }
      if (changed) refresh();
    };
    const unsubscribe = ctx.slots.subscribe('conversation.chat.node', reconcile);
    reconcile();
    return () => {
      unsubscribe();
      let changed = false;
      for (const { entry, original, component } of installed.values())
        if (entry.component === component) {
          entry.component = original;
          changed = true;
        }
      installed.clear();
      if (changed && ctx[Context.root].get('slots') && ctx[Context.root].slots.spec('conversation.chat.node')) refresh(ctx[Context.root]);
    };
  });
}

function AirpChatView({
  Original,
  controller,
  state,
  ...props
}: ChatViewSlotProps & {
  Original: ComponentType<ChatViewSlotProps>;
  controller: Controller;
  state: PageState;
}) {
  const current: SessionView | null = state.current?.session.id === props.sessionId ? state.current : null;
  const nativeRunning = props.useSession(
    (session: SessionSnapshot) => session.running || session.awaitingFirstTurn || session.pendingSubmissions.length > 0,
  );
  const nav = useMemo(
    () => (current ? buildCanonicalNavigation(current.messages, current.display, current.turnOutline) : EMPTY_NAVIGATION_MODEL),
    [current],
  );
  const canonicalOrder = useMemo(
    () => (current ? current.messages.map((message: Message) => airpRowKey(message.id)) : EMPTY_STRING_LIST),
    [current],
  );
  const canonicalStubNodes = useMemo(
    () => (current ? buildCanonicalStubNodes(current.messages, current.session.createdAt) : EMPTY_STUB_NODES),
    [current],
  );
  const adaptSession = useMemo(
    () =>
      createSessionSnapshotAdapter({
        currentLoaded: current !== null,
        hasMore: current?.hasMore ?? false,
        loadingOlder: state.loading,
        historyWasPartial: current ? current.hasMore || (current.beforePosition ?? 0) > 0 : false,
        hasError: Boolean(state.error),
      }),
    [current, state.loading, state.error],
  );
  const adaptChat = useMemo(
    () => createChatSnapshotAdapter(canonicalOrder, canonicalStubNodes, nav.loadedTurns, nativeRunning),
    [canonicalOrder, canonicalStubNodes, nav.loadedTurns, nativeRunning],
  );

  const useAirpSession = useCallback<ChatViewSlotProps['useSession']>(
    <T,>(selector: (snapshot: SessionSnapshot) => T): T =>
      props.useSession((native: SessionSnapshot) => selector(adaptSession(native))),
    [props.useSession, adaptSession],
  );
  const useAirpChat = useCallback<ChatViewSlotProps['useChat']>(
    <T,>(selector: (snapshot: ChatSnapshot) => T): T =>
      props.useChat((native: ChatSnapshot) => selector(adaptChat(native))),
    [props.useChat, adaptChat],
  );
  const useAirpConversation = useCallback<ChatViewSlotProps['useConversation']>(
    <T,>(selector: (snapshot: ConversationSnapshot) => T): T => {
      props.useConversation(selector);
      return undefined as T;
    },
    [props.useConversation],
  );
  const useAirpProjection = useCallback<ChatViewSlotProps['useProjection']>(
    ((key: Parameters<ChatViewSlotProps['useProjection']>[0]) => {
      const nativeValue = props.useProjection(key);
      // The installed ChatView requests turnOutline, which its published projection map omits.
      const projectionName: string = key;
      return projectionName === 'turnOutline' ? nav.wireOutline : nativeValue;
    }) as ChatViewSlotProps['useProjection'],
    [props.useProjection, nav.wireOutline],
  );
  const loadOlder = useCallback(() => {
    void controller.loadOlder();
  }, [controller]);
  const consumeOlder = useCallback(() => true, []);
  const loadThrough = useCallback(
    (seq: SessionSeq) => controller.loadThroughPosition(props.sessionId, Number(seq)),
    [controller, props.sessionId],
  );

  return (
    <Original
      {...props}
      useSession={useAirpSession}
      useChat={useAirpChat}
      useConversation={useAirpConversation}
      useProjection={useAirpProjection}
      loadOlder={loadOlder}
      consumeOlder={consumeOlder}
      loadThrough={loadThrough}
    />
  );
}


function AirpChatFlow({
  Original,
  controller,
  imageController,
  ctx,
  state,
  ...props
}: ChatFlowSlotProps & {
  Original: ComponentType<ChatFlowSlotProps>;
  controller: Controller;
  imageController: ImageController;
  ctx: Context;
  state: PageState;
}) {
  const current: SessionView | null = state.current?.session.id === props.sessionId ? state.current : null;
  const imageState = useImageState(imageController);
  const markers = useNativeMarkers(ctx, props.sessionId);
  const nativeRevision = useNativeRevision(ctx, props.sessionId);
  const nativeSnapshot = props.useChat((snapshot: ChatSnapshot) => snapshot);
  const nativeRunning = props.useSession(
    (session: SessionSnapshot) => session.running || session.awaitingFirstTurn || session.pendingSubmissions.length > 0,
  );
  useEffect(() => {
    imageController.observeNativeRun(props.sessionId, nativeRunning);
    return () => imageController.observeNativeRun(props.sessionId, false);
  }, [imageController, props.sessionId, nativeRunning]);
  const streaming = useMemo(() => activeStreamingMarker(markers, props.sessionId), [markers, props.sessionId]);
  const settledRev = useMemo(() => latestSettlementRevision(markers, props.sessionId), [markers, props.sessionId]);
  useEffect(() => {
    imageController.observeSessionActivity(props.sessionId);
  }, [imageController, props.sessionId, current?.session.revision, settledRev, nativeRevision?.sessionRevision]);
  const awaitingCanonicalCatchup =
    settledRev !== undefined && (!current || current.session.revision < settledRev);
  const showLive = nativeRunning || awaitingCanonicalCatchup;
  const liveTurn = streaming?.turn ?? nativeSnapshot.timeline.turnOrder.at(-1);

  const nav = useMemo(
    () => (current ? buildCanonicalNavigation(current.messages, current.display, current.turnOutline) : EMPTY_NAVIGATION_MODEL),
    [current],
  );
  const displayById = useMemo(
    () => new Map<string, DisplayMessage>(current?.display.map((item: DisplayMessage) => [item.messageId, item]) ?? []),
    [current],
  );
  const canonicalIds = useMemo(
    () => new Set<string>(current?.messages.map((message: Message) => message.id) ?? []),
    [current],
  );
  const nativeUserTimes = useMemo(() => {
    const times = new Map<string, number>();
    for (const node of nativeSnapshot.nodes.values()) {
      const chatNode = node as ChatNode;
      if (chatNode.kind === 'user') times.set(chatNode.id, chatNode.data.time);
    }
    return times;
  }, [nativeSnapshot]);

  const liveEntries = useMemo(
    () => selectLiveNativeEntries(nativeSnapshot, liveTurn, canonicalIds, showLive),
    [nativeSnapshot, liveTurn, canonicalIds, showLive],
  );

  const nodeOwner = useMemo<ChatNodeOwnerProps>(
    () => ({
      cwd: props.cwd,
      openFile: props.openFile,
      inspectCall: props.inspectCall,
      inspectRequest: props.inspectRequest,
      forkAt: props.forkAt,
      loadImage: Object.assign(
        (attachment: ImageAttachmentRef) => imageAttachmentTarget(attachment) ? Promise.resolve(generatedImageUrl(attachment.attachmentId)) : props.loadImage(attachment),
        { peek: (attachment: ImageAttachmentRef) => imageAttachmentTarget(attachment) ? generatedImageUrl(attachment.attachmentId) : props.loadImage.peek?.(attachment) },
      ),
    }),
    [props.cwd, props.openFile, props.inspectCall, props.inspectRequest, props.forkAt, props.loadImage],
  );

  const canonicalRows: ReactElement[] = [];
  if (current) {
    for (const message of current.messages) {
      const turnIndex = nav.turnByMessageId.get(message.id) ?? 1;
      const rowKey = airpRowKey(message.id);
      const display = displayById.get(message.id);

      if (message.role === 'user') {
        const text = display?.text ?? message.text;
        const userNode: ChatNode<'user'> = {
          key: rowKey,
          id: message.id,
          kind: 'user',
          target: 'chat',
          anchorSeq: message.position,
          location: { kind: 'session' },
          visibility: 'visible',
          data: {
            kind: 'user',
            seq: message.position,
            time: nativeUserTimes.get(message.id) ?? current.session.createdAt,
            source: { kind: 'user' },
            content: [{ type: 'text', text }],
          },
        };
        const hookContext: ChatNodeHookContext = {
          turnData: undefined,
          disclosureReset: staticDisclosureReset,
          useGroupAction: props.useGroupAction,
          usePresentation: props.usePresentation,
        };
        canonicalRows.push(
          <div
            key={rowKey}
            className="airp-flow-item"
            data-chat-anchor-key={rowKey}
            data-chat-flow-key={rowKey}
            data-chat-paging-anchor=""
            data-chat-node-key={rowKey}
            data-chat-flow-kind="user"
            data-chat-turn={turnIndex}
          >
            {props.renderSlot('conversation.chat.node', { ...nodeOwner, node: userNode }, { entryKey: 'user', hookContext })}
          </div>,
        );
        continue;
      }

      if (showLive && streaming?.targetMessageId === message.id) continue;

      const candidate = selectedCandidate(message);
      const text = display?.text ?? candidate.text;
      const reasoning = display?.reasoning ?? candidate.reasoning ?? '';
      const blocks: AssistantBlock[] = [];
      if (reasoning) blocks.push({ kind: 'reasoning', text: reasoning });
      const target = { sessionId: props.sessionId, messageId: message.id, candidateId: candidate.id };
      const slots = runtimeIllustrations(imageState.slots, target, current.session.revision) ?? illustrationSlots(candidate.extra?.airpImages);
      blocks.push(...projectIllustrations(text, slots, target, imageState.missingRenders));
      const persistedPlan = candidate.extra?.airpImagePlan;
      const persistedError = persistedPlan && typeof persistedPlan === 'object' && 'error' in persistedPlan &&
        typeof persistedPlan.error === 'string' && persistedPlan.error.trim() ? persistedPlan.error : undefined;
      const planJob = imageState.jobs.find(item => item.kind === 'plan' && item.sessionId === target.sessionId && item.messageId === target.messageId && item.candidateId === target.candidateId);
      const planResult = imageState.planResults.find(item => item.sessionId === target.sessionId && item.messageId === target.messageId && item.candidateId === target.candidateId);
      const planOutcome = planResult?.outcome ?? (planResult?.error ? 'error' : planResult?.slotIds.length ? 'planned' : 'empty');
      if (planJob || (planResult && !imageController.isPlanDismissed(target, planResult.completedAt) &&
        (planOutcome !== 'planned' || imageState.expandedPlans.has(imageTargetKey(target)))) ||
        (!planResult && persistedError && !imageController.isPlanDismissed(target, 0))) {
        blocks.push(planStatusBlock(target, persistedError));
      }

      const turnLocation = syntheticTurnLocation(turnIndex);
      const finalNode = {
        kind: 'assistant' as const,
        seq: message.position,
        messageId: message.id as MessageId,
        time: candidate.createdAt,
        turn: turnIndex,
        step: 1,
        blocks,
      };
      const assistantData: AssistantChatData = {
        status: 'settled',
        turn: turnIndex,
        step: 1,
        blocks,
        time: candidate.createdAt,
        finalNode,
      };
      const assistantNode: ChatNode<'assistant-step'> = {
        key: rowKey,
        id: message.id,
        kind: 'assistant-step',
        target: 'chat',
        anchorSeq: message.position,
        location: { kind: 'turn', turn: turnLocation },
        visibility: 'visible',
        data: assistantData,
      };
      const closing: FinalAssistantChatData = {
        status: 'settled',
        turn: turnIndex,
        step: 1,
        blocks: [{ kind: 'text', text: messageText(message) }],
        time: candidate.createdAt,
        finalNode: {
          ...finalNode,
          blocks: [{ kind: 'text', text: messageText(message) }],
        },
      };
      const tailKey = `${rowKey}:tail`;
      const tailNode: ChatNode<'turn-tail'> = {
        key: tailKey,
        id: `${message.id}:tail`,
        kind: 'turn-tail',
        target: 'chat',
        anchorSeq: message.position,
        location: { kind: 'turn', turn: turnLocation },
        visibility: 'visible',
        data: {
          turn: turnIndex,
          seq: message.position,
          time: candidate.createdAt,
          closing,
          branchUnavailable: true,
        },
      };
      const hookContext: ChatNodeHookContext = {
        turnData: turnLocation.data,
        disclosureReset: staticDisclosureReset,
        useGroupAction: props.useGroupAction,
        usePresentation: props.usePresentation,
      };
      canonicalRows.push(
        <div
          key={rowKey}
          className="airp-flow-item"
          data-chat-anchor-key={rowKey}
          data-chat-flow-key={rowKey}
          data-chat-paging-anchor=""
          data-chat-node-key={rowKey}
          data-chat-flow-kind="assistant-step"
          data-chat-turn={turnIndex}
        >
          {props.renderSlot(
            'conversation.chat.node',
            { ...nodeOwner, node: assistantNode },
            { entryKey: 'assistant-step', hookContext },
          )}
        </div>,
        <div
          key={tailKey}
          className="airp-flow-item"
          data-chat-anchor-key={tailKey}
          data-chat-flow-key={tailKey}
          data-chat-paging-anchor=""
          data-chat-node-key={tailKey}
          data-chat-flow-kind="turn-tail"
          data-chat-turn={turnIndex}
        >
          {props.renderSlot(
            'conversation.chat.node',
            { ...nodeOwner, node: tailNode },
            { entryKey: 'turn-tail', hookContext },
          )}
        </div>,
      );
    }
  }

  return (
    <>
      {canonicalRows}
      <Original {...props} entries={liveEntries} />
      {imageState.slots.filter(item => item.sessionId === props.sessionId && showLive && streaming?.targetMessageId === item.messageId && streaming?.targetCandidateId === item.candidateId).map(item => {
        const turn = liveTurn ?? 1;
        const turnLocation = syntheticTurnLocation(turn);
        const node: ChatNode<'assistant-step'> = {
          key: `airp-illustrations:${item.messageId}:${item.candidateId}`, id: item.messageId,
          kind: 'assistant-step', target: 'chat', anchorSeq: 0,
          location: { kind: 'turn', turn: turnLocation }, visibility: 'visible',
          data: {
            status: 'settled', turn, step: 1, time: current?.session.createdAt ?? 0,
            blocks: item.slots.map(slot => illustrationBlock(slot, { ...item, slotId: slot.id }, imageState.missingRenders)),
          },
        };
        liveIllustrationTargets.set(node, item);
        const hookContext: ChatNodeHookContext = { turnData: turnLocation.data, disclosureReset: staticDisclosureReset, useGroupAction: props.useGroupAction, usePresentation: props.usePresentation };
        return <div key={`${item.messageId}:${item.candidateId}`} data-airp-live-illustrations>
          {props.renderSlot('conversation.chat.node', { ...nodeOwner, node }, { entryKey: 'assistant-step', hookContext })}
        </div>;
      })}
    </>
  );
}

function CanonicalNode(
  props: ChatNodeViewProps & {
    controller: Controller;
    imageController: ImageController;
    Original: ComponentType<ChatNodeViewProps>;
    ctx: Context;
  },
) {
  const { controller, imageController, Original, ctx, ...nativeProps } = props;
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const owned = controller.owns(props.sessionId);
  const native: ChatNodeViewProps =
    owned && nativeProps.node.kind === 'turn-tail'
      ? { ...nativeProps, useAccess: action => nativeProps.useAccess(action) && action !== 'session/fork' }
      : nativeProps;
  const session = ctx.sessions.binding(props.sessionId as SessionId)?.session;
  const subscribe = useCallback((listener: () => void) => session?.subscribe(listener) ?? (() => {}), [session]);
  const snapshot = useCallback(() => session?.getSnapshot(), [session]);
  const lifecycle = useSyncExternalStore(subscribe, snapshot);
  const nativeRunning =
    !!lifecycle && (lifecycle.running || lifecycle.awaitingFirstTurn || lifecycle.pendingSubmissions.length > 0);
  const current = state.current?.session.id === props.sessionId ? state.current : null;

  if (
    (native.node.kind === 'context' || native.node.kind === 'turn-trigger') &&
    ['dsh-airp-operation', 'dsh-airp-projection'].includes(
      (native.node.data.source as { kind?: string } | null)?.kind ?? '',
    )
  )
    return null;
  if (!owned) return <Original {...native} />;
  if (native.node.kind === 'turn-process') return null;
  const liveTarget = liveIllustrationTargets.get(native.node);
  if (liveTarget) return <NativeMessageContent Original={Original} controller={controller} imageController={imageController}
    sessionId={liveTarget.sessionId} messageId={liveTarget.messageId} candidateId={liveTarget.candidateId} native={native} />;

  const isCanonicalRow = native.node.key.startsWith(AIRP_ROW_PREFIX);

  if (native.node.kind === 'turn-tail') {
    if (!isCanonicalRow) return null;
    const messageId = native.node.data.closing?.finalNode.messageId;
    const message = messageId ? current?.messages.find(item => item.id === messageId) : undefined;
    if (!message) return null;
    const lastAssistant = current?.messages.at(-1)?.id === message.id;
    return (
      <div data-airp data-airp-last-assistant={lastAssistant || undefined} className="airp-native-message-tail">
        <Original {...native} />
      </div>
    );
  }

  if (native.node.kind === 'assistant-step') {
    if (!isCanonicalRow) return <Original {...native} />;
    const message = current?.messages.find(item => item.id === native.node.id);
    if (!message || message.role !== 'assistant') return null;
    const body = (
      <NativeMessageContent
        Original={Original}
        controller={controller}
        imageController={imageController}
        sessionId={props.sessionId}
        messageId={message.id}
        candidateId={message.selectedCandidateId}
        snapshot={current?.runtime}
        native={native}
      />
    );
    return (
      <MessageActions
        controller={controller}
        sessionId={props.sessionId}
        message={message}
        nativeRunning={nativeRunning}
      >
        {body}
      </MessageActions>
    );
  }

  if (native.node.kind !== 'user') return <Original {...native} />;
  if (!isCanonicalRow) {
    const sourceKind = (native.node.data.source as { kind?: string } | null)?.kind;
    if (sourceKind === 'dsh-airp-operation' || sourceKind === 'dsh-airp-projection') return null;
    return <Original {...native} />;
  }
  const message = current?.messages.find(item => item.id === native.node.id);
  if (!message || message.role !== 'user') return null;
  const display = current?.display.find(item => item.messageId === message.id);
  const text = display?.text ?? message.text;
  return (
    <ProjectedUserMessage
      Original={Original}
      native={native}
      controller={controller}
      ctx={ctx}
      messageId={message.id}
      message={message}
      text={text}
      snapshot={current?.runtime}
      nativeRunning={nativeRunning}
    />
  );
}

function ProjectedUserMessage({
  Original,
  native,
  controller,
  ctx,
  messageId,
  message,
  text,
  snapshot,
  nativeRunning,
}: {
  Original: ComponentType<ChatNodeViewProps>;
  native: ChatNodeViewProps;
  controller: Controller;
  ctx: Context;
  messageId: string;
  message?: Message;
  text: string;
  snapshot?: RuntimeSnapshot;
  nativeRunning: boolean;
}) {
  const { sessionId } = native;
  const bubble = nativeUserBubble(Original, native);
  const richText = (
    <UserMessageBubble data-message-bubble="" data-text-interaction-source="">
      <MessageContent
        text={text}
        labels={{ code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '脚注' }}
        controller={controller}
        sessionId={sessionId}
        messageId={messageId}
        candidateId={messageId}
        snapshot={snapshot}
      />
    </UserMessageBubble>
  );
  const richFactory = composeNativeUserFactory(
    native.renderFactorySlot as Function,
    richText,
  ) as typeof native.renderFactorySlot;
  const actions = bubble.props.actions;
  const body = cloneElement(bubble, {
    ...{ renderFactorySlot: richFactory },
    actions: message
      ? () =>
          insertNativeActions(
            actions(messageText(message)),
            <MessageActionIcons
              controller={controller}
              sessionId={sessionId}
              message={message}
              nativeRunning={nativeRunning}
              ctx={ctx}
              onRestoreDraft={value => restoreComposerDraft(ctx, sessionId, value)}
            />,
          )
      : actions,
  });
  return message ? (
    <MessageActions controller={controller} sessionId={sessionId} message={message} nativeRunning={nativeRunning}>
      {body}
    </MessageActions>
  ) : (
    body
  );
}

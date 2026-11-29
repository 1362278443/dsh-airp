import { UserMessageBubble } from '@deepseek-ai/dsh-client-ui-primitives';
import { cloneElement, useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { ComponentType, ReactNode } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type { SessionEventLike, SessionEventSource } from '@deepseek-ai/dsh-api-session-controller/client';
import type { ChatNode, ChatNodeViewProps, AssistantChatData, FinalAssistantChatData } from '@deepseek-ai/dsh-client-ui-chat/client';
import type { AssistantBlock, ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { StoredEntry } from '@deepseek-ai/dsh-client-ui-slots';
import type { MessageId } from '@deepseek-ai/dsh-llm/brand';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { RuntimeSnapshot } from '../../shared/core/message-runtime.js';
import type { NativeMessageMarker, NativeProjectionRevision } from '../../shared/core/protocol.js';
import { validateNativeGenerationSettlement } from '../../shared/core/protocol.js';
import type { Controller } from '../core/controller.js';
import { NativeMessageContent } from './NativeMessageContent.js';
import { MessageContent } from './MessageContent.js';
import { splitMessageContent } from './message-parts.js';
import { observeNativeMessageHistory } from './native-message-history.js';
import { composeNativeUserFactory } from './native-content-composer.js';
import { MessageActions, MessageActionIcons } from './MessageActions.js';
import { actionValue } from '../../shared/core/model.js';
import { selectedCandidate, messageText } from '../../shared/core/message.js';
import { insertNativeActions, nativeUserBubble } from './native-user-actions.js';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { Message } from '../../shared/core/model.js';

const nativeUserRenderers = new WeakMap<Context, ComponentType<ChatNodeViewProps>>();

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
  if (
    value.messagePosition !== undefined &&
    (!Number.isSafeInteger(value.messagePosition) || value.messagePosition < 0)
  )
    return null;
  if (value.anchorSeq !== undefined && (!Number.isSafeInteger(value.anchorSeq) || value.anchorSeq < 0)) return null;
  if ((value.storyIndex === undefined) !== (value.storyCount === undefined)) return null;
  if (
    value.storyIndex !== undefined &&
    (!Number.isSafeInteger(value.storyIndex) ||
      value.storyIndex < 0 ||
      !Number.isSafeInteger(value.storyCount) ||
      value.storyCount! <= value.storyIndex)
  )
    return null;
  if (
    value.supersededTurnStart !== undefined &&
    (!Number.isSafeInteger(value.supersededTurnStart) ||
      value.supersededTurnStart < 0 ||
      value.supersededTurnStart > value.turn! ||
      value.action !== 'regenerate')
  )
    return null;
  for (const ids of [value.nativeMessageIds, value.nativeInputMessageIds])
    if (ids !== undefined && (!Array.isArray(ids) || !ids.every(id => typeof id === 'string'))) return null;
  for (const id of [value.nativeAttemptId, value.attemptId, value.targetMessageId])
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

function visualAnchor(message: NativeMessageMarker, seq: number): number {
  const position = message.messagePosition ?? message.storyIndex;
  if (position === undefined || message.nativeMessageIds?.length) return seq;
  const order = position + 1;
  return seq + (order / (order + 1_000_000)) * 0.5;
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
    () => source ? (projectionFor(source).storyRevisions.get(sessionId) ?? null) : null,
    [source, sessionId],
  );
  return useSyncExternalStore(subscribe, snapshot);
}

/** Final canonical content uses native assistant rendering; DSH alone renders live chunks. */
export function installNativeProjection(ctx: Context, controller: Controller): void {
  const userDefinition: ConversationNodeDefinition<NativeMessageMarker> = {
    kind: 'dsh-airp-user',
    target: 'chat',
    match(event) {
      const message = projectionMessage(event);
      return message?.role === 'user' ? { id: message.messageId, role: 'start' } : null;
    },
    start(_context, match) {
      return projectionMessage(match.event)!;
    },
    update(_context, match) {
      return projectionMessage(match.event)!;
    },
    buildViewNode(context) {
      const message = context.state;
      if (!message || !context.start) return null;
      const seq = message.anchorSeq ?? context.start.event.seq;
      const node: ChatNode<'user'> = {
        key: context.key,
        id: context.id,
        kind: 'user',
        target: 'chat',
        anchorSeq: visualAnchor(message, seq),
        location: { kind: 'session' },
        visibility: message.deleted || !!message.nativeMessageIds?.length ? 'hidden' : 'visible',
        data: {
          kind: 'user',
          seq,
          time: message.time,
          source: { kind: 'user' },
          content: [{ type: 'text', text: message.text }],
        },
      };
      return node;
    },
  };
  ctx.uiConversation.events.register(userDefinition as ConversationNodeDefinition);
  {
    const definition: ConversationNodeDefinition<NativeMessageMarker> = {
      kind: 'dsh-airp-assistant',
      target: 'chat',
      match(event) {
        const message = projectionMessage(event);
        return message?.role === 'assistant' ? { id: message.messageId, role: 'start' } : null;
      },
      start(_context, match) {
        return projectionMessage(match.event)!;
      },
      update(_context, match) {
        return projectionMessage(match.event)!;
      },
      buildViewNode(context) {
        const message = context.state,
          first = context.start;
        if (!message || !first) return null;
        const anchorSeq = message.anchorSeq ?? first.event.seq;
        const blocks: AssistantBlock[] = [];
        if (message.reasoning) blocks.push({ kind: 'reasoning', text: message.reasoning });
        blocks.push({ kind: 'text', text: message.text });
        const finalNode = {
          kind: 'assistant' as const,
          seq: anchorSeq,
          messageId: message.messageId as MessageId,
          time: message.time,
          turn: message.turn,
          step: message.step,
          blocks,
          ...(message.status === 'interrupted' ? { interrupted: true as const } : {}),
        };
        const data: AssistantChatData = {
          status: message.status === 'interrupted' ? 'interrupted' : 'settled',
          turn: message.turn,
          step: message.step,
          blocks,
          time: message.time,
          finalNode,
        };
        const hidden = message.deleted || message.status === 'streaming';
        const node: ChatNode<'assistant-step'> = {
          key: context.key,
          id: context.id,
          target: 'chat',
          kind: 'assistant-step',
          anchorSeq: visualAnchor(message, anchorSeq),
          location: { kind: 'session' },
          visibility: hidden ? 'hidden' : 'visible',
          data,
        };
        return node;
      },
    };
    ctx.uiConversation.events.register(definition as ConversationNodeDefinition);
  }
  // Decorate native renderers without replacing their icon rows or child slots.
  ctx.slots.inject('conversation.chat.node', () => {
    const installed = new Map<string, { entry: StoredEntry; original: unknown; component: unknown }>();
    const refresh = (owner = ctx) => {
      // StoredEntry has no update API. A non-winning registration/disposal
      // publishes its component change without taking any child-slot authority.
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
      for (const key of ['user', 'turn-process', 'assistant-step', 'turn-tail', 'context', 'turn-trigger', 'tool-call', 'model-retry', 'turn-error', 'turn-max-tokens', 'unknown'] as const) {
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
        const passthrough = key === 'tool-call' || key === 'model-retry' || key === 'turn-error' || key === 'turn-max-tokens' || key === 'unknown';
        if (
          entry.store ||
          entry.locale !== (key === 'tool-call' ? 'conversation' : 'chat') ||
          (injected ? !entry.inject : !!entry.inject)
        )
          throw new Error(`DSH ${key} renderer contract changed; AIRP cannot safely compose this renderer`);
        const Original = entry.component as ComponentType<ChatNodeViewProps>;
        if (key === 'user') nativeUserRenderers.set(ctx, Original);
        const Component = (props: ChatNodeViewProps) => {
          const markers = useNativeMarkers(ctx, props.sessionId).filter(marker => marker.sessionId === props.sessionId);
          const location = props.node.location;
          const turn = location.kind === 'turn' || location.kind === 'step' ? location.turn.turn : undefined;
          if (
            props.node.kind !== 'user' &&
            props.node.kind !== 'steering' &&
            turn !== undefined &&
            markers.some(
              marker =>
                (marker.supersededTurnStart !== undefined && turn >= marker.supersededTurnStart && turn < marker.turn) ||
                (marker.deleted && !!marker.nativeMessageIds?.length && marker.turn === turn),
            )
          )
            return null;
          if (passthrough) return <Original {...props} />;
          return (
            <CanonicalNode
              {...props}
              controller={controller}
              Original={Original}
              ctx={ctx}
              markers={markers}
              userRenderer={() => installed.get('user')?.original as ComponentType<ChatNodeViewProps> | undefined}
            />
          );
        };
        // Decorate only the component: DSH assembles the native entry's exact
        // child render methods, session injection and presentation hooks.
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
      if (changed && ctx.root.get('slots') && ctx.root.slots.spec('conversation.chat.node')) refresh(ctx.root);
    };
  });
}

export function NativeOpeningActions({
  ctx,
  controller,
  sessionId,
  message,
  nativeRunning,
  t,
}: PropsLocale<'chat'> & {
  ctx: Context;
  controller: Controller;
  sessionId: string;
  message: Message;
  nativeRunning: boolean;
}) {
  const Renderer = nativeUserRenderers.get(ctx);
  if (!Renderer) return null;
  const text = messageText(message);
  const props = {
    sessionId,
    t,
    node: {
      kind: 'user',
      data: {
        time: message.role === 'assistant' ? selectedCandidate(message).createdAt : Date.now(),
        content: [{ type: 'text', text }],
      },
    },
  } as ChatNodeViewProps;
  const row = nativeUserBubble(Renderer, props).props.actions(text);
  return insertNativeActions(
    cloneElement(row, { clock: 'end' }),
    <MessageActionIcons
      controller={controller}
      sessionId={sessionId}
      message={message}
      nativeRunning={nativeRunning}
      ctx={ctx}
      onRestoreDraft={value => restoreComposerDraft(ctx, sessionId, value)}
    />,
  );
}

function PendingNativeBody({ text, fallback, children }: { text: string; fallback: ReactNode; children: ReactNode }) {
  const hasFrame = useMemo(() => text.includes('<') && splitMessageContent(text).some(part => part.kind === 'frame'), [text]);
  return hasFrame ? children : fallback;
}

function NativeHistoryRow({
  controller,
  marker,
  beforePosition,
  children,
}: {
  controller: Controller;
  marker: NativeMessageMarker;
  beforePosition: number | null;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current || marker.messagePosition === undefined) return;
    return observeNativeMessageHistory(
      ref.current,
      controller,
      marker.sessionId,
      marker.messageId,
      marker.messagePosition,
    );
  }, [controller, marker.sessionId, marker.messageId, marker.messagePosition, beforePosition]);
  return (
    <div ref={ref} data-airp-history-row>
      {children}
    </div>
  );
}

function CanonicalNode(
  props: ChatNodeViewProps & {
    controller: Controller;
    Original: ComponentType<ChatNodeViewProps>;
    ctx: Context;
    userRenderer: () => ComponentType<ChatNodeViewProps> | undefined;
    markers: readonly NativeMessageMarker[];
  },
) {
  const { controller, Original, ctx, userRenderer, markers, ...nativeProps } = props;
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const owned = controller.owns(props.sessionId) || markers.length > 0;
  const native: ChatNodeViewProps = owned && nativeProps.node.kind === 'turn-tail'
    ? { ...nativeProps, useAccess: action => nativeProps.useAccess(action) && action !== 'session/fork' }
    : nativeProps;
  const session = ctx.sessions.binding(props.sessionId as SessionId)?.session;
  const subscribe = useCallback((listener: () => void) => session?.subscribe(listener) ?? (() => {}), [session]);
  const snapshot = useCallback(() => session?.getSnapshot(), [session]);
  const lifecycle = useSyncExternalStore(subscribe, snapshot);
  const nativeRunning =
    !!lifecycle && (lifecycle.running || lifecycle.awaitingFirstTurn || lifecycle.pendingSubmissions.length > 0);
  const current = state.current?.session.id === props.sessionId ? state.current : null;
  const unloaded = (marker: NativeMessageMarker, content: ReactNode = <Original {...native} />) =>
    current && marker.messagePosition !== undefined ? (
      <NativeHistoryRow controller={controller} marker={marker} beforePosition={current.beforePosition}>
        {content}
      </NativeHistoryRow>
    ) : (
      content
    );
  const unloadedBody = (marker: NativeMessageMarker, content: ReactNode) => unloaded(marker, (
    <PendingNativeBody text={marker.text} fallback={<Original {...native} />}>{content}</PendingNativeBody>
  ));
  if (
    (native.node.kind === 'context' || native.node.kind === 'turn-trigger') &&
    ['dsh-airp-operation', 'dsh-airp-projection'].includes(
      (native.node.data.source as { kind?: string } | null)?.kind ?? '',
    )
  )
    return null;
  if (!owned) return <Original {...native} />;
  if (native.node.kind === 'turn-process') return null;
  if (native.node.kind === 'turn-tail') {
    const data = native.node.data;
    const id = data.closing?.finalNode.messageId;
    const marker =
      (id !== undefined
        ? markers.find(
            marker => marker.role === 'assistant' && (marker.messageId === id || marker.nativeMessageIds?.includes(id)),
          )
        : undefined) ??
      markers.find(
        marker =>
          marker.role === 'assistant' &&
          !marker.deleted &&
          marker.status === 'settled' &&
          marker.turn === data.turn &&
          !!marker.nativeMessageIds?.length,
      );
    if (!marker) return <Original {...native} />;
    if (
      marker.deleted ||
      marker.turn !== data.turn ||
      marker.status !== 'settled' ||
      markers.some(candidate => candidate.status === 'streaming' && candidate.targetMessageId === marker.messageId)
    )
      return null;
    const message = current?.messages.find(message => message.id === marker.messageId);
    if (!message) return unloaded(marker);
    const text = messageText(message);
    const blocks: AssistantBlock[] = [{ kind: 'text', text }];
    const closing: FinalAssistantChatData = data.closing
      ? { ...data.closing, blocks, finalNode: { ...data.closing.finalNode, blocks } }
      : {
          status: 'settled',
          turn: data.turn,
          step: marker.step,
          blocks,
          time: marker.time,
          finalNode: {
            kind: 'assistant',
            seq: marker.anchorSeq ?? data.seq,
            messageId: marker.messageId as MessageId,
            time: marker.time,
            turn: data.turn,
            step: marker.step,
            blocks,
          },
        };
    const lastAssistant = current?.messages.at(-1)?.id === message.id;
    return (
      <div data-airp data-airp-last-assistant={lastAssistant || undefined} className="airp-native-message-tail">
        <Original {...native} node={{ ...native.node, data: { ...data, closing } }} />
      </div>
    );
  }
  if (native.node.kind === 'assistant-step') {
    const marker = markers.find(marker => marker.messageId === native.node.id);
    if (marker) {
      if (markers.some(marker => marker.status === 'streaming' && marker.targetMessageId === native.node.id))
        return null;
      const message = current?.messages.find(message => message.id === marker.messageId);
      if (marker.status !== 'settled' || (!message && marker.deleted)) return <Original {...native} />;
      const display = message ? current?.display.find(item => item.messageId === marker.messageId) : undefined;
      const blocks: AssistantBlock[] = [];
      const reasoning = display?.reasoning ?? marker.reasoning;
      if (reasoning) blocks.push({ kind: 'reasoning', text: reasoning });
      blocks.push({ kind: 'text', text: display?.text ?? marker.text });
      const data = native.node.data;
      const rendered = {
        ...native,
        node: {
          ...native.node,
          data: { ...data, blocks, ...(data.finalNode ? { finalNode: { ...data.finalNode, blocks } } : {}) },
        },
      };
      const body = (
        <NativeMessageContent
          Original={Original}
          controller={controller}
          sessionId={props.sessionId}
          messageId={marker.messageId}
          candidateId={message?.role === 'assistant' ? message.selectedCandidateId : marker.messageId}
          snapshot={message ? current?.runtime : undefined}
          native={rendered}
        />
      );
      if (!message) return unloadedBody(marker, body);
      const Renderer = userRenderer();
      const opening =
        Renderer && !marker.nativeMessageIds?.length && native.node.location.kind === 'session';
      const actions = opening ? (
        <NativeOpeningActions
          ctx={ctx}
          controller={controller}
          sessionId={props.sessionId}
          message={message}
          nativeRunning={nativeRunning}
          t={native.t}
        />
      ) : null;
      return (
        <>
          <MessageActions
            controller={controller}
            sessionId={props.sessionId}
            message={message}
            nativeRunning={nativeRunning}
          >
            {body}
          </MessageActions>
          {actions && <div className="airp-opening-actions">{actions}</div>}
        </>
      );
    }
    const data = native.node.data;
    const nativeMessageId = data.finalNode?.messageId;
    if (
      markers.some(
        marker =>
          marker.role === 'assistant' &&
          ((nativeMessageId !== undefined && marker.nativeMessageIds?.includes(nativeMessageId)) ||
            (!!marker.nativeMessageIds?.length &&
              marker.status !== 'streaming' &&
              marker.nativeAttemptId !== undefined &&
              marker.turn === data.turn &&
              marker.step === data.step)),
      )
    )
      return null;
    return <Original {...native} />;
  }
  if (native.node.kind !== 'user') return <Original {...native} />;
  if (markers.some(marker => marker.nativeInputMessageIds?.includes(native.node.id))) return null;
  const marker = markers.find(
    marker =>
      marker.role === 'user' &&
      (marker.messageId === native.node.id || marker.nativeMessageIds?.includes(native.node.id)),
  );
  if (marker?.deleted) return null;
  if (!marker) return <Original {...native} />;
  const message = current?.messages.find(message => message.id === marker.messageId);
  const display = message ? current?.display.find(item => item.messageId === marker.messageId) : undefined;
  const text = display?.text ?? marker.text;
  const node = message
    ? { ...native.node, data: { ...native.node.data, content: [{ type: 'text' as const, text }] } }
    : native.node;
  const body = (
    <ProjectedUserMessage
      Original={Original}
      native={{ ...native, node }}
      controller={controller}
      ctx={ctx}
      messageId={marker.messageId}
      message={message}
      text={text}
      snapshot={message ? current?.runtime : undefined}
      nativeRunning={nativeRunning}
    />
  );
  return message ? body : unloadedBody(marker, body);
}

function ProjectedUserMessage({
  Original, native, controller, ctx, messageId, message, text, snapshot, nativeRunning,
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
  ) : body;
}

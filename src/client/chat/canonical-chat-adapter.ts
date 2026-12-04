import type {
  ChatConversationViewNode,
  ChatNode,
  ChatNodeStore,
  ChatSnapshot,
  TurnNavigationItem,
} from '@deepseek-ai/dsh-client-ui-chat/client';
import type { SessionSnapshot } from '@deepseek-ai/dsh-api-session-controller/client';
import type {
  ConversationLocationDataStore,
  ConversationTurnDataMap,
  RenderEntry,
  StepLocation,
  TurnLocation,
} from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { DisplayMessage } from '../../shared/core/compat.js';
import type { Message } from '../../shared/core/model.js';
import { messageText } from '../../shared/core/message.js';
import type { NativeMessageMarker, SessionTurnOutlineEntry } from '../../shared/core/protocol.js';
import {
  PROMPT_PREVIEW_LIMIT,
  RESPONSE_PREVIEW_LIMIT,
  airpRowKey,
  buildTurnOutlineFromMessages,
  turnForPosition,
  turnPreviewText,
} from '../../shared/core/turn-outline.js';

export interface WireTurnOutlineEntry {
  readonly turn: number;
  readonly seq: number;
  readonly prompt: string;
  readonly response: string;
}

export interface CanonicalNavigationModel {
  readonly outline: readonly SessionTurnOutlineEntry[];
  readonly wireOutline: readonly WireTurnOutlineEntry[];
  readonly loadedTurns: readonly TurnNavigationItem[];
  readonly turnByMessageId: ReadonlyMap<string, number>;
}

const EMPTY_OUTLINE: readonly SessionTurnOutlineEntry[] = [];
const EMPTY_WIRE_OUTLINE: readonly WireTurnOutlineEntry[] = [];
const EMPTY_TURNS: readonly TurnNavigationItem[] = [];
const EMPTY_TURN_MAP: ReadonlyMap<string, number> = new Map();
const EMPTY_ENTRIES: readonly RenderEntry[] = [];
const EMPTY_STEPS: readonly StepLocation[] = [];

export const EMPTY_NAVIGATION_MODEL: CanonicalNavigationModel = {
  outline: EMPTY_OUTLINE,
  wireOutline: EMPTY_WIRE_OUTLINE,
  loadedTurns: EMPTY_TURNS,
  turnByMessageId: EMPTY_TURN_MAP,
};

const emptyTurnDataStore: ConversationLocationDataStore<ConversationTurnDataMap> = {
  get: () => undefined,
  source: () => ({
    getSnapshot: () => undefined,
    subscribe: () => () => {},
  }),
};

export function syntheticTurnLocation(turn: number): TurnLocation {
  return {
    turn,
    start: undefined,
    end: undefined,
    status: 'closed',
    steps: EMPTY_STEPS,
    data: emptyTurnDataStore,
  };
}

export function buildCanonicalNavigation(
  messages: readonly Message[],
  display: readonly DisplayMessage[],
  sourceOutline?: readonly SessionTurnOutlineEntry[],
): CanonicalNavigationModel {
  const outline = sourceOutline ?? buildTurnOutlineFromMessages(messages);
  if (!outline.length && !messages.length) return EMPTY_NAVIGATION_MODEL;

  const displayById = new Map(display.map(item => [item.messageId, item]));
  const loadedByTurn = new Map<number, Message[]>();
  const turnByMessageId = new Map<string, number>();

  for (const message of messages) {
    const turn = turnForPosition(message.position, outline) ?? 1;
    turnByMessageId.set(message.id, turn);
    const group = loadedByTurn.get(turn);
    if (group) group.push(message);
    else loadedByTurn.set(turn, [message]);
  }

  const wireOutline: WireTurnOutlineEntry[] = outline.map(entry => ({
    turn: entry.turn,
    seq: entry.seq,
    prompt: entry.prompt,
    response: entry.response,
  }));

  const loadedTurns: TurnNavigationItem[] = [];
  for (const entry of outline) {
    const group = loadedByTurn.get(entry.turn);
    if (!group?.length) continue;
    const anchor = group.find(message => message.id === entry.anchorMessageId) ?? group[0]!;
    const userMessage = group.find(message => message.role === 'user');
    const prompt = userMessage
      ? turnPreviewText(displayById.get(userMessage.id)?.text ?? messageText(userMessage), PROMPT_PREVIEW_LIMIT)
      : entry.prompt;
    let response = '';
    for (let index = group.length - 1; index >= 0; index--) {
      const candidate = group[index]!;
      if (candidate.role !== 'assistant') continue;
      const preview = turnPreviewText(
        displayById.get(candidate.id)?.text ?? messageText(candidate),
        RESPONSE_PREVIEW_LIMIT,
      );
      if (preview) {
        response = preview;
        break;
      }
    }
    loadedTurns.push({
      turn: entry.turn,
      anchorKey: airpRowKey(anchor.id),
      prompt: prompt || entry.prompt,
      response: response || entry.response,
    });
  }

  return { outline, wireOutline, loadedTurns, turnByMessageId };
}

export interface SessionViewOverrides {
  readonly currentLoaded: boolean;
  readonly hasMore: boolean;
  readonly loadingOlder: boolean;
  readonly historyWasPartial: boolean;
  readonly hasError: boolean;
}

export function createSessionSnapshotAdapter(overrides: SessionViewOverrides): (native: SessionSnapshot) => SessionSnapshot {
  const cache = new WeakMap<SessionSnapshot, SessionSnapshot>();
  return native => {
    const cached = cache.get(native);
    if (cached) return cached;
    const openState =
      native.openState === 'error'
        ? 'error'
        : overrides.currentLoaded
          ? 'open'
          : overrides.hasError
            ? native.openState
            : 'loading';
    const adapted: SessionSnapshot = {
      ...native,
      openState,
      hasMore: overrides.currentLoaded ? overrides.hasMore : false,
      loadingOlder: overrides.loadingOlder,
      historyLoadStatus: overrides.loadingOlder ? 'loading' : 'idle',
      historyWasPartial: overrides.currentLoaded ? overrides.historyWasPartial : false,
    };
    cache.set(native, adapted);
    return adapted;
  };
}

export function buildCanonicalStubNodes(
  messages: readonly Message[],
  sessionCreatedAt: number,
): ReadonlyMap<string, ChatConversationViewNode> {
  const map = new Map<string, ChatConversationViewNode>();
  for (const message of messages) {
    const key = airpRowKey(message.id);
    if (message.role === 'user') {
      const node: ChatNode<'user'> = {
        key,
        id: message.id,
        kind: 'user',
        target: 'chat',
        anchorSeq: message.position,
        location: { kind: 'session' },
        visibility: 'visible',
        data: {
          kind: 'user',
          seq: message.position,
          time: sessionCreatedAt,
          source: { kind: 'user' },
          content: [{ type: 'text', text: message.text }],
        },
      };
      map.set(key, node);
    } else {
      const node: ChatNode<'assistant-step'> = {
        key,
        id: message.id,
        kind: 'assistant-step',
        target: 'chat',
        anchorSeq: message.position,
        location: { kind: 'session' },
        visibility: 'visible',
        data: {
          status: 'settled',
          turn: 1,
          step: 1,
          blocks: [],
          time: sessionCreatedAt,
        },
      };
      map.set(key, node);
    }
  }
  return map;
}

export function createChatSnapshotAdapter(
  canonicalOrder: readonly string[],
  canonicalNodes: ReadonlyMap<string, ChatConversationViewNode>,
  loadedTurns: readonly TurnNavigationItem[],
  includeNativeTail: boolean,
): (native: ChatSnapshot) => ChatSnapshot {
  const cache = new WeakMap<ChatSnapshot, ChatSnapshot>();
  const navigation = { items: () => loadedTurns };
  return native => {
    const cached = cache.get(native);
    if (cached) return cached;
    let order: readonly string[] = canonicalOrder;
    if (includeNativeTail && native.order.length > 0) {
      const liveTailKeys: string[] = [];
      const activeTurn = native.timeline.turnOrder.at(-1);
      if (activeTurn !== undefined) {
        for (const key of native.locations.getTurn(activeTurn)) {
          const node = native.nodes.get(key) as ChatNode | undefined;
          if (!node || canonicalNodes.has(key)) continue;
          if (node.kind === 'user' || node.kind === 'assistant-step') liveTailKeys.push(key);
        }
      }
      if (liveTailKeys.length > 0) order = [...canonicalOrder, ...liveTailKeys];
    }
    const nodes: ChatNodeStore = {
      get: key => canonicalNodes.get(key) ?? native.nodes.get(key),
      source: key => native.nodes.source(key),
      bottomSource: key => native.nodes.bottomSource(key),
      turnDataSource: (turn, kind) => native.nodes.turnDataSource(turn, kind),
      processSource: key => native.nodes.processSource(key),
      values: () => native.nodes.values(),
    };
    const adapted: ChatSnapshot = {
      ...native,
      order,
      nodes,
      navigation,
    };
    cache.set(native, adapted);
    return adapted;
  };
}

function isAirpControlSource(source: unknown): boolean {
  const kind = (source as { kind?: string } | null | undefined)?.kind;
  return kind === 'dsh-airp-operation' || kind === 'dsh-airp-projection';
}

export function activeStreamingMarker(
  markers: readonly NativeMessageMarker[],
  sessionId: string,
): NativeMessageMarker | undefined {
  for (let index = markers.length - 1; index >= 0; index--) {
    const marker = markers[index]!;
    if (marker.sessionId === sessionId && marker.status === 'streaming' && !marker.deleted) return marker;
  }
  return undefined;
}

export function latestSettlementRevision(
  markers: readonly NativeMessageMarker[],
  sessionId: string,
): number | undefined {
  let latest: number | undefined;
  for (const marker of markers) {
    if (marker.sessionId !== sessionId || !marker.settlement) continue;
    latest = latest === undefined ? marker.settlement.sessionRevision : Math.max(latest, marker.settlement.sessionRevision);
  }
  return latest;
}

/**
 * Keep only native entries from the currently active live turn while streaming
 * (or briefly until the settled canonical revision arrives), suppressing
 * AIRP control/operation messages and already-canonicalized user inputs.
 */
export function selectLiveNativeEntries(
  nativeSnapshot: ChatSnapshot,
  liveTurn: number | undefined,
  canonicalIds: ReadonlySet<string>,
  showLive: boolean,
): readonly RenderEntry[] {
  if (!showLive || liveTurn === undefined) return EMPTY_ENTRIES;
  const turnKeys = nativeSnapshot.locations.getTurn(liveTurn);
  if (!turnKeys.length) return EMPTY_ENTRIES;
  const result: RenderEntry[] = [];
  for (const key of turnKeys) {
    const node = nativeSnapshot.nodes.get(key) as ChatNode | undefined;
    if (!node || node.visibility === 'hidden') continue;
    if (node.kind === 'turn-process' || node.kind === 'turn-tail' || node.kind === 'system-prompt') continue;
    if ((node.kind === 'context' || node.kind === 'turn-trigger') && isAirpControlSource(node.data.source)) continue;
    if (node.kind === 'user') {
      if (isAirpControlSource(node.data.source)) continue;
      if (canonicalIds.has(node.id)) continue;
    }
    result.push({ kind: 'node', key: key as RenderEntry extends { kind: 'node'; key: infer K } ? K : never });
  }
  return result.length ? result : EMPTY_ENTRIES;
}

import type { DisplayMessage } from './compat.js';
import { selectedCandidate } from './message.js';
import { projectRuntimeMessage } from './message-runtime.js';
import type { RuntimeMessage, RuntimeSnapshot } from './message-runtime.js';
import type { AssistantMessage, Candidate, JsonObject, Message, MvuRuntimeMetadata, Session, UserMessage } from './model.js';
import { SESSION_CANDIDATE_CACHE_LIMIT, SESSION_WINDOW_LIMIT } from './protocol.js';
import type { KnownCandidate, KnownMessage, SessionView, SessionWindowBase, SessionWorldbook } from './protocol.js';
import { mergeTurnOutlineWithMessages } from './turn-outline.js';
import type { SessionTurnOutlineEntry } from './turn-outline.js';

export const SESSION_WINDOW_HEADER = 'X-Airp-Session-Window';
export const SESSION_WINDOW_VERSION = '2';
export const SESSION_WINDOW_FORMAT = 'airp-session-window-2';
type State = Pick<RuntimeMessage, 'variables' | 'mvu'>;
type WindowRuntimeResources = Pick<RuntimeSnapshot, 'characterData' | 'presetData' | 'resourceVariables' | 'worldbooks'>;
type WindowDisplay = Omit<DisplayMessage, 'text'> & { text?: string };
type WindowAssistant = Omit<AssistantMessage, 'candidates'> & { candidates: Array<KnownCandidate & { value?: Candidate }> };
type WindowEntry = UserMessage | WindowAssistant | Pick<KnownMessage, 'id' | 'revision'>;

export interface SessionWindow {
  format: typeof SESSION_WINDOW_FORMAT;
  meta: SessionWindowBase;
  session?: Session;
  sessionPatch?: Pick<Session, 'revision' | 'activeAttemptId' | 'updatedAt'>;
  hasMore: boolean;
  beforePosition: number | null;
  variables?: JsonObject;
  mvu?: MvuRuntimeMetadata | null;
  globalsRevision: number;
  globals?: JsonObject;
  warnings: string[];
  worldbooks?: SessionWorldbook[];
  messages?: WindowEntry[];
  messagesDelta?: { upserted: Array<UserMessage | WindowAssistant>; removedIds?: string[] };
  display?: WindowDisplay[];
  displayRaw?: true;
  displayUnchanged?: true;
  runtime?: WindowRuntimeResources;
  runtimeUnchanged?: true;
  variableSource?: RuntimeSnapshot['variableSource'];
  userStates?: Array<[string, State]>;
  turnOutline?: SessionTurnOutlineEntry[];
}
const viewOperations = new Set(['getSession', 'getMessagesPage', 'createSession', 'updateSessionResources', 'editMessage', 'rollbackTo', 'selectVariant']);
export const usesSessionWindow = (operation: string): boolean => viewOperations.has(operation);
const candidateHashes = new WeakMap<Candidate, string>();
const viewBaseMeta = new WeakMap<SessionView, {
  base: SessionWindowBase;
  messages: Message[];
  normalizedDisplay: WindowDisplay[];
  explicitStates: Map<string, State>;
}>();

function runtimeResources({ characterData, presetData, resourceVariables, worldbooks }: WindowRuntimeResources): WindowRuntimeResources {
  return { characterData, presetData, resourceVariables, worldbooks };
}

export function knownDisplayHashes(view: SessionView, cache: ReadonlyMap<string, unknown>): string[] {
  const fields = new Set<string>();
  for (const row of viewBaseMeta.get(view)?.normalizedDisplay ?? []) {
    if (row.text) fields.add(row.text);
    if (row.reasoning) fields.add(row.reasoning);
  }
  return [...cache].flatMap(([hash, value]) => typeof value === 'string' && fields.has(value) ? [hash] : []);
}

export function knownSessionBase(view: SessionView): SessionWindowBase | undefined {
  return viewBaseMeta.get(view)?.base;
}

export function carrySessionBase(source: SessionView, target: SessionView): void {
  const meta = viewBaseMeta.get(source);
  if (meta && source.session.id === target.session.id && source.session.revision === target.session.revision &&
    source.globalsRevision === target.globalsRevision)
    viewBaseMeta.set(target, meta);
}
function knownCandidates(message: AssistantMessage): KnownCandidate[] {
  return message.candidates.slice(0, SESSION_CANDIDATE_CACHE_LIMIT).flatMap(candidate => {
    const hash = candidateHashes.get(candidate);
    return hash ? [{ id: candidate.id, hash }] : [];
  });
}

export function knownMessageCandidates(view: SessionView, messageId: string): KnownMessage[] {
  const message = view.messages.find(item => item.id === messageId);
  if (message?.role !== 'assistant') return [];
  const candidates = knownCandidates(message);
  return candidates.length ? [{ id: message.id, revision: message.revision, candidates }] : [];
}

export function knownSessionMessages(view: SessionView): KnownMessage[] {
  const messages = (viewBaseMeta.get(view)?.messages ?? view.messages).slice(-SESSION_WINDOW_LIMIT);
  return messages.map((message, index) => {
    const candidates = index === messages.length - 1 && message.role === 'assistant' ? knownCandidates(message) : [];
    return { id: message.id, revision: message.revision, ...(candidates.length ? { candidates } : {}) };
  });
}

export interface PackSessionWindowOptions {
  known?: readonly KnownMessage[];
  base?: SessionWindowBase;
  mutatedMessageId?: string;
}

export function packSessionWindow(
  view: SessionView,
  hashValue: (serialized: string) => string,
  options: PackSessionWindowOptions = {},
): SessionWindow {
  const known = options.known ?? [];
  const base = options.base;
  const mutatedMessageId = options.mutatedMessageId;
  const { session, messages, display, runtime, variables, mvu, globals, globalsRevision, warnings, worldbooks, hasMore, beforePosition, turnOutline } = view;
  const sameBase = base?.sessionId === session.id ? base : undefined;
  const { revision, activeAttemptId, updatedAt, ...envelope }: Session = session;
  const envelopeHash = hashValue(JSON.stringify({ envelope, worldbooks }));
  const variablesHash = hashValue(JSON.stringify({ variables, mvu: mvu ?? null }));
  const globalsHash = hashValue(JSON.stringify(globals));
  const cached = new Map(known.map(message => [message.id, message]));
  const texts = new Map(messages.map(message => [message.id, message.role === 'user' ? message.text : selectedCandidate(message).text]));
  const normalizedDisplay: WindowDisplay[] = display.map(({ text, ...entry }) =>
    texts.get(entry.messageId) === text ? entry : { ...entry, text },
  );
  const messagesHash = hashValue(JSON.stringify(messages.map(message => [message.id, message.revision])));
  const displayHash = hashValue(JSON.stringify(normalizedDisplay));
  const unloadedTurnOutline =
    turnOutline && hasMore && beforePosition !== null
      ? turnOutline.filter(entry => entry.seq < beforePosition)
      : undefined;
  const turnOutlineHash =
    unloadedTurnOutline && unloadedTurnOutline.length > 0
      ? hashValue(JSON.stringify(unloadedTurnOutline))
      : undefined;
  let runtimeHash: string | undefined;
  let userStatesHash: string | undefined;
  let variableSourceHash: string | undefined;
  let packedRuntimeResources: WindowRuntimeResources | undefined;
  let variableSource: RuntimeSnapshot['variableSource'] | undefined;
  let nonDerivableUserStates: Array<[string, State]> | undefined;
  if (runtime) {
    packedRuntimeResources = runtimeResources(runtime);
    variableSource = runtime.variableSource;
    nonDerivableUserStates = [];
    let prevAssistantState: State | undefined;
    for (const entry of runtime.messages) {
      if (entry.role === 'assistant') {
        prevAssistantState = { variables: entry.variables, ...(entry.mvu === undefined ? {} : { mvu: entry.mvu }) };
      } else if (entry.role === 'user') {
        const state: State = { variables: entry.variables, ...(entry.mvu === undefined ? {} : { mvu: entry.mvu }) };
        if (!prevAssistantState || ((prevAssistantState.variables !== state.variables || prevAssistantState.mvu !== state.mvu) &&
          JSON.stringify(prevAssistantState) !== JSON.stringify(state)))
          nonDerivableUserStates.push([entry.id, state]);
      }
    }
    runtimeHash = hashValue(JSON.stringify(packedRuntimeResources));
    userStatesHash = hashValue(JSON.stringify(nonDerivableUserStates));
    variableSourceHash = hashValue(JSON.stringify(variableSource));
  }

  const meta: SessionWindowBase = {
    sessionId: session.id,
    envelopeHash,
    ...(runtimeHash ? { runtimeHash } : {}),
    messagesHash,
    displayHash,
    ...(userStatesHash ? { userStatesHash } : {}),
    ...(variableSourceHash ? { variableSourceHash } : {}),
    variablesHash,
    globalsHash,
    ...(turnOutlineHash ? { turnOutlineHash } : {}),
  };

  const packChangedMessage = (message: SessionView['messages'][number]): UserMessage | WindowAssistant => {
    if (message.role === 'user') return message;
    const old = cached.get(message.id);
    const hashes = new Map(old?.candidates?.map(candidate => [candidate.id, candidate.hash]));
    const candidates = message.candidates.map(candidate => {
      const { modelMessage: _hostReplay, ...value } = candidate;
      const hash = hashValue(JSON.stringify(value));
      return { id: value.id, hash, ...(hash === hashes.get(value.id) ? {} : { value }) };
    });
    return { ...message, candidates };
  };

  let messagesField: { messages?: WindowEntry[]; messagesDelta?: SessionWindow['messagesDelta'] };
  if (sameBase && sameBase.messagesHash === messagesHash) {
    messagesField = { messagesDelta: { upserted: [] } };
  } else if (
    sameBase &&
    mutatedMessageId &&
    messages.some(message => message.id === mutatedMessageId && message.revision > 1) &&
    sameBase.messagesHash === hashValue(JSON.stringify(
      messages.map(message => [message.id, message.id === mutatedMessageId ? message.revision - 1 : message.revision]),
    ))
  ) {
    const target = messages.find(message => message.id === mutatedMessageId)!;
    messagesField = { messagesDelta: { upserted: [packChangedMessage(target)] } };
  } else {
    const packedEntries: WindowEntry[] = messages.map(message => cached.get(message.id)?.revision === message.revision
      ? { id: message.id, revision: message.revision } : packChangedMessage(message));
    const currentIds = new Set(messages.map(message => message.id));
    const canUseMessageDelta = sameBase !== undefined && known.length > 0 &&
      sameBase.messagesHash === hashValue(JSON.stringify(known.map(message => [message.id, message.revision])));
    if (canUseMessageDelta) {
      const upserted = packedEntries.filter((entry): entry is UserMessage | WindowAssistant => 'role' in entry);
      const removedIds = known.filter(message => !currentIds.has(message.id)).map(message => message.id);
      messagesField = {
        messagesDelta: {
          upserted,
          ...(removedIds.length ? { removedIds } : {}),
        },
      };
    } else {
      messagesField = { messages: packedEntries };
    }
  }

  const envelopeUnchanged = sameBase?.envelopeHash === envelopeHash;
  const variablesUnchanged = sameBase?.variablesHash === variablesHash;
  const globalsUnchanged = sameBase?.globalsHash === globalsHash;
  const runtimeDataUnchanged = Boolean(runtimeHash && sameBase?.runtimeHash === runtimeHash);
  const userStatesUnchanged = Boolean(userStatesHash && sameBase?.userStatesHash === userStatesHash);

  const displayIsRaw = display.length === messages.length && display.every((entry, index) => {
    const message = messages[index];
    if (entry.messageId !== message.id || entry.warnings?.length) return false;
    const expectedText = texts.get(message.id);
    const expectedReasoning = message.role === 'assistant' ? (selectedCandidate(message).reasoning || undefined) : undefined;
    return entry.text === expectedText && entry.reasoning === expectedReasoning;
  });
  let displayField: Pick<SessionWindow, 'display' | 'displayRaw' | 'displayUnchanged'>;
  if (displayIsRaw) {
    displayField = { displayRaw: true };
  } else if (sameBase && sameBase.displayHash === displayHash) {
    displayField = { displayUnchanged: true };
  } else {
    displayField = { display: normalizedDisplay };
  }

  const runtimeField: Pick<SessionWindow, 'runtime' | 'runtimeUnchanged' | 'variableSource' | 'userStates'> = packedRuntimeResources && variableSource ? {
    ...(runtimeDataUnchanged ? { runtimeUnchanged: true } : { runtime: packedRuntimeResources }),
    ...(sameBase?.variableSourceHash === variableSourceHash ? {} : { variableSource }),
    ...(userStatesUnchanged ? {} : { userStates: nonDerivableUserStates }),
  } : {};
  return {
    format: SESSION_WINDOW_FORMAT,
    meta,
    ...(envelopeUnchanged
      ? { sessionPatch: { revision, activeAttemptId, updatedAt } }
      : { session, worldbooks }),
    hasMore,
    beforePosition,
    ...(variablesUnchanged ? {} : { variables, ...(mvu === undefined ? { mvu: null } : { mvu }) }),
    globalsRevision,
    ...(globalsUnchanged ? {} : { globals }),
    warnings,
    ...messagesField,
    ...displayField,
    ...runtimeField,
    ...(unloadedTurnOutline && unloadedTurnOutline.length > 0 && sameBase?.turnOutlineHash !== turnOutlineHash
      ? { turnOutline: unloadedTurnOutline }
      : {}),
  };
}

export function unpackSessionWindow(window: SessionWindow, base?: SessionView): SessionView {
  if (window?.format !== SESSION_WINDOW_FORMAT) throw new Error('会话窗口协议版本不匹配，请刷新页面');
  const matchingBase = base?.session.id === window.meta.sessionId ? base : undefined;
  const cachedWindow = matchingBase && viewBaseMeta.get(matchingBase);
  const session: Session = window.session
    ? window.session
    : (() => {
        if (!matchingBase || !window.sessionPatch) throw new Error('聊天会话缓存不匹配');
        return { ...matchingBase.session, ...window.sessionPatch };
      })();
  const worldbooks = window.worldbooks ?? matchingBase?.worldbooks;
  if (!worldbooks) throw new Error('聊天世界书缓存缺失');
  const variables = window.variables ?? matchingBase?.variables;
  if (!variables) throw new Error('聊天变量缓存缺失');
  const mvu = window.variables !== undefined
    ? (window.mvu === null ? undefined : window.mvu)
    : matchingBase?.mvu;
  const globals = window.globals ?? matchingBase?.globals;
  if (!globals) throw new Error('全局变量缓存缺失');

  const known = new Map(matchingBase ? matchingBase.messages.map(message => [message.id, message]) : []);
  const unpackEntry = (entry: WindowEntry): Message => {
    const cached = known.get(entry.id);
    if (!('role' in entry)) {
      if (!cached || cached.revision !== entry.revision) throw new Error('聊天消息缓存版本不匹配');
      return cached;
    }
    if (entry.role === 'user') return entry;
    const candidatesById = new Map(cached?.role === 'assistant' ? cached.candidates.map(candidate => [candidate.id, candidate]) : []);
    const candidates = entry.candidates.map(({ id, hash, value }) => {
      if (value) {
        candidateHashes.set(value, hash);
        return value;
      }
      const previous = candidatesById.get(id);
      if (!previous || candidateHashes.get(previous) !== hash) throw new Error('聊天候选缓存版本不匹配');
      return previous;
    });
    return { ...entry, candidates };
  };

  let messages: Message[];
  if (window.messages) {
    messages = window.messages.map(unpackEntry);
  } else if (window.messagesDelta && cachedWindow) {
    const removed = new Set(window.messagesDelta.removedIds ?? []);
    const baseWindow = cachedWindow.messages.filter(message => !removed.has(message.id));
    const byId = new Map(baseWindow.map(message => [message.id, message]));
    for (const entry of window.messagesDelta.upserted) {
      const unpacked = unpackEntry(entry);
      byId.set(unpacked.id, unpacked);
    }
    messages = [...byId.values()].sort((left, right) => left.position - right.position);
  } else {
    throw new Error('聊天消息缓存不匹配');
  }

  const texts = new Map(messages.map(message => [message.id, message.role === 'user' ? message.text : selectedCandidate(message).text]));
  let normalizedDisplay: WindowDisplay[];
  let display: DisplayMessage[];
  if (window.displayRaw) {
    normalizedDisplay = messages.map(message => {
      const reasoning = message.role === 'assistant' ? (selectedCandidate(message).reasoning || undefined) : undefined;
      return { messageId: message.id, ...(reasoning ? { reasoning } : {}) };
    });
    display = normalizedDisplay.map(entry => ({ ...entry, text: texts.get(entry.messageId) ?? '' }));
  } else if (window.displayUnchanged && cachedWindow) {
    normalizedDisplay = cachedWindow.normalizedDisplay;
    display = normalizedDisplay.map(entry => ({ ...entry, text: entry.text ?? texts.get(entry.messageId) ?? '' }));
  } else if (window.display) {
    normalizedDisplay = window.display;
    display = normalizedDisplay.map(entry => ({ ...entry, text: entry.text ?? texts.get(entry.messageId) ?? '' }));
  } else {
    throw new Error('聊天显示缓存不匹配');
  }

  const explicitStates = window.userStates ? new Map(window.userStates) : cachedWindow?.explicitStates ?? new Map<string, State>();
  let snapshot: RuntimeSnapshot | undefined;
  if (window.runtime || window.runtimeUnchanged) {
    const baseRuntime = matchingBase?.runtime;
    const variableSource = window.variableSource ?? baseRuntime?.variableSource;
    const resources = window.runtime ?? baseRuntime;
    if (!variableSource || !resources) throw new Error('聊天运行时缓存缺失');
    let prevAssistantState: State | undefined;
    snapshot = {
      ...runtimeResources(resources),
      variableSource,
      sessionId: session.id,
      revision: session.revision,
      variables,
      ...(mvu === undefined ? {} : { mvu }),
      variableSchema: session.variableDefinition.schema,
      globals,
      globalsRevision: window.globalsRevision,
      messages: messages.map(message => {
        if (message.role === 'assistant') {
          const candidate = selectedCandidate(message);
          prevAssistantState = {
            variables: candidate.stateAfter.values,
            ...(candidate.stateAfter.mvu === undefined ? {} : { mvu: candidate.stateAfter.mvu }),
          };
          return projectRuntimeMessage(message, prevAssistantState);
        }
        const state = explicitStates.get(message.id) ?? prevAssistantState;
        if (!state) throw new Error('聊天消息缺少变量状态');
        return projectRuntimeMessage(message, state);
      }),
    };
  }

  const result: SessionView = {
    session,
    messages,
    hasMore: window.hasMore,
    beforePosition: window.beforePosition,
    variables,
    ...(mvu === undefined ? {} : { mvu }),
    display,
    globalsRevision: window.globalsRevision,
    globals,
    warnings: window.warnings,
    worldbooks,
    ...(snapshot ? { runtime: snapshot } : {}),
    turnOutline: mergeTurnOutlineWithMessages(
      window.turnOutline ??
        (window.meta.turnOutlineHash && matchingBase?.turnOutline && window.beforePosition !== null
          ? matchingBase.turnOutline.filter(entry => entry.seq < window.beforePosition!)
          : []),
      messages,
    ),
  };
  viewBaseMeta.set(result, { base: window.meta, messages, normalizedDisplay, explicitStates });
  return result;
}

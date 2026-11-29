import type { DisplayMessage } from './compat.js';
import { selectedCandidate } from './message.js';
import { projectRuntimeMessage } from './message-runtime.js';
import type { RuntimeMessage, RuntimeSnapshot } from './message-runtime.js';
import type { AssistantMessage, Candidate, UserMessage } from './model.js';
import { SESSION_CANDIDATE_CACHE_LIMIT, SESSION_WINDOW_LIMIT } from './protocol.js';
import type { KnownCandidate, KnownMessage, SessionView } from './protocol.js';

export const SESSION_WINDOW_HEADER = 'X-Airp-Session-Window';
type State = Pick<RuntimeMessage, 'variables' | 'mvu'>;
type WindowRuntime = Omit<RuntimeSnapshot, 'sessionId' | 'revision' | 'messages' | 'variables' | 'mvu' | 'variableSchema' | 'globals' | 'globalsRevision'>;
type WindowDisplay = Omit<DisplayMessage, 'text'> & { text?: string };
type WindowAssistant = Omit<AssistantMessage, 'candidates'> & { candidates: Array<KnownCandidate & { value?: Candidate }> };
type WindowEntry = UserMessage | WindowAssistant | Pick<KnownMessage, 'id' | 'revision'>;

export interface SessionWindow extends Omit<SessionView, 'messages' | 'display' | 'runtime'> {
  format: 'airp-session-window-1';
  messages: WindowEntry[];
  display: WindowDisplay[];
  runtime?: WindowRuntime & { userStates: Array<[string, State]> };
}

const viewOperations = new Set(['getSession', 'getMessagesPage', 'createSession', 'updateSessionResources', 'editMessage', 'rollbackTo', 'selectVariant']);
export const usesSessionWindow = (operation: string): boolean => viewOperations.has(operation);
const candidateHashes = new WeakMap<Candidate, string>();

export function knownSessionMessages(view: SessionView): KnownMessage[] {
  const messages = view.messages.slice(-SESSION_WINDOW_LIMIT);
  return messages.map((message, index) => {
    const candidates = index === messages.length - 1 && message.role === 'assistant'
      ? message.candidates.slice(0, SESSION_CANDIDATE_CACHE_LIMIT).flatMap(candidate => {
          const hash = candidateHashes.get(candidate);
          return hash ? [{ id: candidate.id, hash }] : [];
        }) : [];
    return { id: message.id, revision: message.revision, ...(candidates.length ? { candidates } : {}) };
  });
}

export function packSessionWindow(
  view: SessionView,
  hashCandidate: (candidate: Candidate) => string,
  known: readonly KnownMessage[] = [],
): SessionWindow {
  const { messages, display, runtime, ...session } = view;
  const cached = new Map(known.map(message => [message.id, message]));
  const texts = new Map(messages.map(message => [message.id, message.role === 'user' ? message.text : selectedCandidate(message).text]));
  let packedRuntime: SessionWindow['runtime'];
  if (runtime) {
    const { messages: entries, sessionId: _sessionId, revision: _revision, variables: _variables, mvu: _mvu,
      variableSchema: _schema, globals: _globals, globalsRevision: _globalsRevision, ...data } = runtime;
    packedRuntime = {
      ...data,
      userStates: entries.filter(entry => entry.role === 'user').map(({ id, variables, mvu }) => [id, { variables, ...(mvu === undefined ? {} : { mvu }) }]),
    };
  }
  return {
    format: 'airp-session-window-1',
    ...session,
    messages: messages.map(message => {
      const old = cached.get(message.id);
      if (old?.revision === message.revision) return { id: message.id, revision: message.revision };
      if (message.role === 'user') return message;
      const hashes = new Map(old?.candidates?.map(candidate => [candidate.id, candidate.hash]));
      const candidates = message.candidates.map(candidate => {
        const { modelMessage: _hostReplay, ...value } = candidate;
        const hash = hashCandidate(value);
        return { id: value.id, hash, ...(hash === hashes.get(value.id) ? {} : { value }) };
      });
      return { ...message, candidates };
    }),
    display: display.map(({ text, ...entry }) => texts.get(entry.messageId) === text ? entry : { ...entry, text }),
    ...(packedRuntime ? { runtime: packedRuntime } : {}),
  };
}

export function unpackSessionWindow(window: SessionWindow, base?: SessionView): SessionView {
  const { format: _format, messages: entries, display, runtime, ...view } = window;
  const known = new Map(base?.session.id === view.session.id ? base.messages.map(message => [message.id, message]) : []);
  const messages = entries.map(entry => {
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
  });
  const texts = new Map(messages.map(message => [message.id, message.role === 'user' ? message.text : selectedCandidate(message).text]));
  let snapshot: RuntimeSnapshot | undefined;
  if (runtime) {
    const { userStates, ...data } = runtime;
    const states = new Map(userStates);
    snapshot = {
      ...data,
      sessionId: view.session.id,
      revision: view.session.revision,
      variables: view.variables,
      ...(view.mvu === undefined ? {} : { mvu: view.mvu }),
      variableSchema: view.session.variableDefinition.schema,
      globals: view.globals,
      globalsRevision: view.globalsRevision,
      messages: messages.map(message => {
        const candidate = message.role === 'assistant' ? selectedCandidate(message) : null;
        const state = candidate ? { variables: candidate.stateAfter.values, mvu: candidate.stateAfter.mvu } : states.get(message.id);
        if (!state) throw new Error('聊天消息缺少变量状态');
        return projectRuntimeMessage(message, state);
      }),
    };
  }
  return {
    ...view,
    messages,
    display: display.map(entry => ({ ...entry, text: entry.text ?? texts.get(entry.messageId) ?? '' })),
    ...(snapshot ? { runtime: snapshot } : {}),
  };
}

import type { SessionView } from '../../shared/core/protocol.js';
import { carrySessionBase } from '../../shared/core/session-window.js';

export interface SessionEditState {
  dirty: boolean;
  busy: boolean;
}
export function mergeSessionView(current: SessionView, incoming: SessionView): SessionView {
  if (current.session.id !== incoming.session.id) return current;
  const next = incoming.session.revision >= current.session.revision ? incoming : current;
  const globals = incoming.globalsRevision >= current.globalsRevision ? incoming : current;
  if (next === globals) return next;
  const shared = { globalsRevision: globals.globalsRevision, globals: globals.globals };
  const merged = { ...next, ...shared, ...(next.runtime ? { runtime: { ...next.runtime, ...shared } } : {}) };
  carrySessionBase(next, merged);
  return merged;
}

export function mergeSessionPage(latest: SessionView, older: SessionView, beforePosition: number): SessionView {
  const ids = new Set(latest.messages.map(message => message.id));
  const messages = [...older.messages.filter(message => !ids.has(message.id)), ...latest.messages].sort(
    (left, right) => left.position - right.position,
  );
  const displayById = new Map([...older.display, ...latest.display].map(message => [message.messageId, message]));
  const runtimeMessages = older.runtime
    ? [...older.runtime.messages.filter(message => !ids.has(message.id)), ...(latest.runtime?.messages ?? [])].sort(
        (left, right) => left.message_id - right.message_id,
      )
    : null;
  const extendsRecentPage = beforePosition === latest.beforePosition;
  const completeHistory = messages.length > 0 && messages.every((message, index) => message.position === index);
  const merged: SessionView = {
    ...latest,
    messages,
    display: messages.flatMap(message => {
      const rendered = displayById.get(message.id);
      return rendered ? [rendered] : [];
    }),
    ...(completeHistory
      ? { hasMore: false, beforePosition: 0 }
      : extendsRecentPage
        ? { hasMore: older.hasMore, beforePosition: older.beforePosition }
        : {}),
    runtime: latest.runtime && runtimeMessages ? { ...latest.runtime, messages: runtimeMessages } : latest.runtime,
  };
  carrySessionBase(latest, merged);
  return merged;
}

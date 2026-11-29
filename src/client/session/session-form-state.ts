import type { SessionView } from '../../shared/core/protocol.js';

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
  return { ...next, ...shared, ...(next.runtime ? { runtime: { ...next.runtime, ...shared } } : {}) };
}

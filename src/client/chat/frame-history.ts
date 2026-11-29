import type { SessionView } from '../../shared/core/protocol.js';
import type { RuntimeSnapshot } from '../../shared/core/message-runtime.js';
import type { FrameIdentity } from './frame-runtime.js';

const ownsHistory = (identity: FrameIdentity, snapshot: RuntimeSnapshot): boolean => {
  if (snapshot.sessionId !== identity.sessionId) return false;
  if (identity.messageId === 'status-bar' && snapshot.messages.length === 0) return true;
  return snapshot.messages.some(
    message =>
      message.id === identity.messageId &&
      (message.role === 'user' ? message.id : message.activeCandidateId) === identity.candidateId,
  );
};
/** A pending page may boot authored code only for the current session revision and candidate. */
export function isCurrentFrameHistory(
  identity: FrameIdentity,
  history: RuntimeSnapshot,
  current: SessionView | null,
): boolean {
  return (
    !!current?.runtime &&
    current.session.id === identity.sessionId &&
    current.session.revision === history.revision &&
    history.globalsRevision >= current.globalsRevision &&
    ownsHistory(identity, history) &&
    ownsHistory(identity, current.runtime)
  );
}

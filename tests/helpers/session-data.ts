import type { Session, SessionData } from '../../src/shared/core/model.js';
export function sessionData(session: Session): SessionData {
 const { id: _id, revision: _revision, activeAttemptId: _activeAttemptId, updatedAt: _updatedAt, ...data } = session;
 return structuredClone(data);
}

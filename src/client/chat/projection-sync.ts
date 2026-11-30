import type { NativeMessageMarker, NativeProjectionRevision, SessionView } from '../../shared/core/protocol.js';
import type { Controller } from '../core/controller.js';

export function matchesNativeProjection(view: SessionView, markers: readonly NativeMessageMarker[], revision: NativeProjectionRevision | null): boolean {
  if (revision && (revision.sessionRevision > view.session.revision || revision.globalsRevision > view.globalsRevision)) return false;
  const messages = new Map(view.messages.map(message => [message.id, message.revision]));
  return markers.every(marker => {
    if (marker.sessionId !== view.session.id) return true;
    if ((marker.sessionRevision ?? 0) > view.session.revision || (marker.globalsRevision ?? 0) > view.globalsRevision) return false;
    if (marker.deleted) return !messages.has(marker.messageId);
    if (marker.messageRevision === undefined) return true;
    const loaded = messages.get(marker.messageId);
    if (loaded !== undefined) return loaded >= marker.messageRevision;
    return view.hasMore && marker.messagePosition !== undefined && view.beforePosition !== null && marker.messagePosition < view.beforePosition;
  });
}

export function syncNativeProjection(controller: Controller, id: string, markers: readonly NativeMessageMarker[],
  revision: NativeProjectionRevision | null, running: boolean, previousRunning?: boolean): Promise<void> {
  controller.observeGeneration(id, running, markers);
  const current = controller.snapshot().current;
  if (running && previousRunning !== undefined && current?.session.id === id) return Promise.resolve();
  const ended = previousRunning === true && !running;
  const attempt = !running && current?.session.id === id ? current.session.activeAttemptId : null;
  return controller.refreshProjection(id, revision, view =>
    (!attempt || view.session.activeAttemptId !== attempt) && matchesNativeProjection(view, markers, revision),
    ended && !revision && !attempt);
}

import type { NativeMessageMarker, NativeProjectionRevision, SessionView } from '../../shared/core/protocol.js';
import type { Controller } from '../core/controller.js';

export function matchesNativeProjection(view: SessionView, revision: NativeProjectionRevision | null): boolean {
  return !revision || (revision.sessionRevision <= view.session.revision && revision.globalsRevision <= view.globalsRevision);
}

export function syncNativeProjection(controller: Controller, id: string, markers: readonly NativeMessageMarker[],
  revision: NativeProjectionRevision | null, running: boolean, previousRunning?: boolean): Promise<void> {
  controller.observeGeneration(id, running, markers);
  const current = controller.snapshot().current;
  if (running && previousRunning !== undefined && current?.session.id === id) return Promise.resolve();
  const ended = previousRunning === true && !running;
  const attempt = !running && current?.session.id === id ? current.session.activeAttemptId : null;
  return controller.refreshProjection(id, revision, view =>
    (!attempt || view.session.activeAttemptId !== attempt) && matchesNativeProjection(view, revision),
    ended && !revision && !attempt);
}

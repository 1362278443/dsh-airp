import type { NativeMessageMarker, NativeProjectionRevision, SessionView } from '../../shared/core/protocol.js';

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

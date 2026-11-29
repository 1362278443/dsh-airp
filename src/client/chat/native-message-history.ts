import type { Controller } from '../core/controller.js';

/** DSH keeps transcript rows mounted; only a visible missing row requests canonical bodies. */
export function observeNativeMessageHistory(
  element: Element,
  controller: Controller,
  sessionId: string,
  messageId: string,
  position: number,
): () => void {
  const observer = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.target === element && entry.isIntersecting))
      void controller.loadMessagePage(sessionId, messageId, position);
  });
  observer.observe(element);
  return () => observer.disconnect();
}

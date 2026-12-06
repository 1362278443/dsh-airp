import type { ImageProgress } from './types.js';

export interface ComfyProgressWatcher { bindPrompt(promptId: string): void; close(): void }
export function watchComfyProgress(baseUrl: string, clientId: string, signal: AbortSignal, onProgress?: (progress: ImageProgress) => void): ComfyProgressWatcher {
  let socket: WebSocket | undefined, promptId = '', executingId = '';
  const close = () => { signal.removeEventListener('abort', close); socket?.close(); socket = undefined; };
  const watcher = { bindPrompt(id: string) { promptId = id; }, close };
  if (signal.aborted || typeof WebSocket === 'undefined') return watcher;
  try {
    const url = new URL(baseUrl.replace(/\/$/, '') + '/ws');
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'; url.searchParams.set('clientId', clientId);
    socket = new WebSocket(url);
    socket.addEventListener('error', close);
    socket.addEventListener('message', event => {
      if (typeof event.data !== 'string') return;
      let message: { type?: string; data?: { prompt_id?: string; value?: number; max?: number; node?: string | null } };
      try { message = JSON.parse(event.data); } catch { return; }
      const data = message.data;
      if (!data || !promptId) return;
      if (message.type === 'executing' && data.prompt_id === promptId) { executingId = promptId; onProgress?.({ phase: 'generating' }); }
      if (message.type === 'progress' && (data.prompt_id === promptId || !data.prompt_id && executingId === promptId) && typeof data.value === 'number' && typeof data.max === 'number' && data.max > 0) {
        onProgress?.({ phase: 'generating', percent: Math.max(0, Math.min(99, data.value / data.max * 100)) });
      }
    });
    signal.addEventListener('abort', close, { once: true });
  } catch { close(); }
  return watcher;
}

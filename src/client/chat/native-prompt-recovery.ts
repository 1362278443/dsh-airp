import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client';

export function installNativePromptRecovery(connection: ConnectionHandle, ownsSession: (id: string) => boolean): () => void {
  const { rpc, generation } = connection;
  const original = rpc.call;
  let generationId = generation.getSnapshot()?.id;
  let transport = new AbortController();
  let disposed = false;
  const unsubscribe = generation.subscribe(() => {
    const ready = generation.getSnapshot();
    if (!ready || ready.id === generationId) return;
    generationId = ready.id;
    const previous = transport;
    transport = new AbortController();
    previous.abort();
  });
  const call: typeof original = async (channel, endpoint, payload, signal) => {
    if (channel !== '/api' || endpoint !== 'session/prompt') return original.call(rpc, channel, endpoint, payload, signal);
    const request = (payload as { args?: { request?: { sessionId?: unknown; requestId?: unknown } } } | null)?.args?.request;
    if (typeof request?.sessionId !== 'string' || typeof request.requestId !== 'string' || !ownsSession(request.sessionId))
      return original.call(rpc, channel, endpoint, payload, signal);

    const send = (generationSignal: AbortSignal) => original.call(rpc, channel, endpoint, payload, AbortSignal.any([
      generationSignal, AbortSignal.timeout(30_000), ...(signal ? [signal] : []),
    ]));
    const first = transport.signal;
    try {
      return await send(first);
    } catch (error) {
      if (!first.aborted || disposed || signal?.aborted) throw error;
      // DSH reconciles the original prompt by requestId before admitting another inbox entry.
      return send(transport.signal);
    }
  };
  rpc.call = call;
  return () => {
    disposed = true;
    unsubscribe();
    transport.abort();
    if (rpc.call === call) rpc.call = original;
  };
}

import { abortableDelay, ImageBackendError, retryAfterMs } from './types.js';
import type { ImageProgress } from './types.js';

interface EndpointState { active: number; nextStart: number; cooldownUntil: number; waiters: Set<() => void> }
interface RateLimitClock { now?: () => number; sleep?: (ms: number, signal: AbortSignal) => Promise<void>; random?: () => number }
export class NaiRateLimiter {
  private readonly endpoints = new Map<string, EndpointState>();
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly random: () => number;
  constructor(clock: RateLimitClock = {}) { this.now = clock.now ?? Date.now; this.sleep = clock.sleep ?? abortableDelay; this.random = clock.random ?? Math.random; }
  private state(endpointId: string): EndpointState {
    let state = this.endpoints.get(endpointId);
    if (!state) { state = { active: 0, nextStart: 0, cooldownUntil: 0, waiters: new Set() }; this.endpoints.set(endpointId, state); }
    return state;
  }
  extendCooldown(endpointId: string, durationMs = 15_000): number {
    const state = this.state(endpointId);
    state.cooldownUntil = Math.max(state.cooldownUntil, this.now() + Math.max(15_000, durationMs));
    return state.cooldownUntil;
  }
  async acquireSlot(endpointId: string, concurrency: number, signal: AbortSignal): Promise<() => void> {
    const state = this.state(endpointId), limit = Math.max(1, Math.min(4, Math.floor(concurrency)));
    for (;;) {
      if (signal.aborted) throw new ImageBackendError('aborted', 'Image generation cancelled');
      if (state.active >= limit) {
        const { promise, resolve, reject } = Promise.withResolvers<void>();
        const wake = () => { state.waiters.delete(wake); signal.removeEventListener('abort', abort); resolve(); };
        const abort = () => { state.waiters.delete(wake); reject(new ImageBackendError('aborted', 'Image generation cancelled')); };
        state.waiters.add(wake); signal.addEventListener('abort', abort, { once: true });
        await promise; continue;
      }
      const remaining = Math.max(state.nextStart, state.cooldownUntil) - this.now();
      if (remaining > 0) { await this.sleep(remaining, signal); continue; }
      state.active++; state.nextStart = this.now() + 1500;
      let released = false;
      return () => {
        if (released) return;
        released = true; state.active--;
        for (const wake of state.waiters) wake();
      };
    }
  }
  async execute(endpointId: string, concurrency: number, signal: AbortSignal, operation: () => Promise<Response>, onProgress?: (progress: ImageProgress) => void): Promise<Response> {
    for (let attempt = 1; attempt <= 4; attempt++) {
      onProgress?.({ phase: attempt === 1 ? 'queued' : 'retrying', ...(attempt > 1 ? { retry: { attempt, max: 4 } } : {}) });
      const release = await this.acquireSlot(endpointId, concurrency, signal);
      let response: Response;
      try {
        onProgress?.({ phase: 'generating' });
        response = await operation();
      } catch (error) {
        if (error instanceof ImageBackendError) throw error;
        throw new ImageBackendError(signal.aborted ? 'aborted' : 'uncertain', signal.aborted ? 'Image generation cancelled' : 'Image request disconnected; it may have been charged');
      } finally { release(); }
      if (response.status !== 429 && response.status !== 503) return response;
      const delay = Math.max(retryAfterMs(response.headers.get('retry-after'), this.now()), 15_000 * 2 ** (attempt - 1) * (0.5 + this.random() * 0.5));
      this.extendCooldown(endpointId, delay);
      await response.body?.cancel();
      if (attempt === 4) throw new ImageBackendError('rate_limited', 'NovelAI rate limit; retry later', Math.max(15_000, delay));
    }
    throw new ImageBackendError('rate_limited', 'NovelAI rate limit');
  }
}
export const naiRateLimiter = new NaiRateLimiter();
export function acquireSlot(endpointId: string, concurrency: number, signal: AbortSignal): Promise<() => void> { return naiRateLimiter.acquireSlot(endpointId, concurrency, signal); }

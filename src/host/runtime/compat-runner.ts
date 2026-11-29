import { Worker } from 'node:worker_threads';
import { ContractError, errorCodeValue } from '../../shared/core/model.js';
import type { ErrorCode } from '../../shared/core/model.js';
import type { CompatOperation } from '../../shared/core/compat.js';

export class CompatFailure extends ContractError {
  constructor(code: string, message: string) {
    super(
      message,
      code === 'cancelled' || code === 'interrupted'
        ? 'cancelled'
        : code === 'compat-timeout'
          ? 'timeout'
          : 'worker-error',
    );
    this.name = 'CompatFailure';
  }
}
interface Job {
  id: string;
  op: CompatOperation;
  input: unknown;
  stamp: { nowMs: number; randomSeed: string };
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
}
/** One CPU worker; cancelling a queued caller never interrupts another caller. */
export class CompatRunner {
  private worker: Worker | undefined;
  private active: Job | undefined;
  private queue: Job[] = [];
  private sequence = 0;
  private closed = false;
  private timer: NodeJS.Timeout | undefined;
  private terminating: Promise<number> | undefined;
  private tokenizerWarmup: 'idle' | 'requested' | 'started' = 'idle';
  private warmupImmediate: NodeJS.Immediate | undefined;

  prewarmTokenizer(): void {
    if (this.closed || this.tokenizerWarmup !== 'idle') return;
    this.tokenizerWarmup = 'requested';
    this.pump();
  }

  run<T>(op: Job['op'], input: unknown, stamp: Job['stamp'], signal?: AbortSignal): Promise<T> {
    if (this.closed) return Promise.reject(new CompatFailure('interrupted', '兼容引擎已关闭'));
    if (signal?.aborted) return Promise.reject(new CompatFailure('cancelled', '操作已取消'));
    return new Promise<T>((resolve, reject) => {
      const job: Job = {
        id: String(++this.sequence),
        op,
        input,
        stamp,
        resolve: value => resolve(value as T),
        reject,
        cleanup: () => signal?.removeEventListener('abort', abort),
      };
      const abort = () => {
        if (this.active === job) this.failActive(new CompatFailure('cancelled', '操作已取消'));
        else {
          const index = this.queue.indexOf(job);
          if (index !== -1) {
            this.queue.splice(index, 1);
            job.cleanup();
            job.reject(new CompatFailure('cancelled', '操作已取消'));
          }
        }
      };
      signal?.addEventListener('abort', abort, { once: true });
      this.queue.push(job);
      this.pump();
    });
  }

  private pump(): void {
    if (this.closed || this.active || this.terminating) return;
    if (!this.queue.length) {
      this.scheduleTokenizerWarmup();
      return;
    }
    if (!this.worker) {
      // The worker's reusable variable VM is a build artifact. Source host runs
      // use that same packaged worker rather than a worker missing its realm bundle.
      const worker = new Worker(
        new URL(import.meta.url.endsWith('.ts') ? '../../../lib/compat-worker.js' : './compat-worker.js', import.meta.url),
        { resourceLimits: { maxOldGenerationSizeMb: 256 } },
      );
      this.worker = worker;
      worker.on(
        'message',
        (message: { id: string; ok: boolean; value?: unknown; error?: { code: string; message: string } }) => {
          if (this.worker !== worker || !this.active || message.id !== this.active.id) return;
          const job = this.active;
          this.active = undefined;
          clearTimeout(this.timer);
          job.cleanup();
          if (message.ok) job.resolve(message.value);
          else {
            let code: ErrorCode = 'worker-error';
            try {
              code = errorCodeValue(message.error?.code);
            } catch {
              /* Malformed worker error remains a worker failure. */
            }
            job.reject(new ContractError(message.error?.message ?? '兼容引擎计算失败', code));
          }
          this.pump();
        },
      );
      worker.on('error', error => {
        if (this.worker === worker) this.failActive(new CompatFailure('compat-error', error.message));
      });
      worker.on('exit', code => {
        if (this.worker === worker) this.failActive(new CompatFailure('interrupted', `兼容引擎退出 (${code})`));
      });
    }
    this.active = this.queue.shift()!;
    this.timer = setTimeout(() => this.failActive(new CompatFailure('compat-timeout', '兼容计算超过30秒')), 30_000);
    try {
      const { id, op, input, stamp } = this.active;
      if (op === 'warmTokenizer' || op === 'compile' || op === 'output') this.tokenizerWarmup = 'started';
      this.worker.postMessage({ id, op, input, stamp });
    } catch (error) {
      this.failActive(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private scheduleTokenizerWarmup(): void {
    if (this.tokenizerWarmup !== 'requested' || this.warmupImmediate) return;
    this.warmupImmediate = setImmediate(async () => {
      this.warmupImmediate = undefined;
      if (this.closed || this.active || this.queue.length || this.tokenizerWarmup !== 'requested')
        return;
      this.tokenizerWarmup = 'started';
      try {
        await this.run('warmTokenizer', null, { nowMs: 0, randomSeed: 'warmTokenizer' });
      } catch {}
    }).unref();
  }

  private failActive(error: Error): void {
    clearTimeout(this.timer);
    if (this.warmupImmediate) clearImmediate(this.warmupImmediate);
    this.warmupImmediate = undefined;
    this.tokenizerWarmup = 'idle';
    const job = this.active;
    this.active = undefined;
    const worker = this.worker;
    this.worker = undefined;
    if (worker) {
      this.terminating = worker.terminate();
      void this.terminating.finally(() => {
        this.terminating = undefined;
        this.pump();
      });
    }
    if (job) {
      job.cleanup();
      job.reject(error);
    }
    if (!worker) this.pump();
  }

  async close(): Promise<void> {
    this.closed = true;
    const error = new CompatFailure('interrupted', '兼容引擎已关闭');
    for (const job of this.queue.splice(0)) {
      job.cleanup();
      job.reject(error);
    }
    this.failActive(error);
    await this.terminating;
  }
}

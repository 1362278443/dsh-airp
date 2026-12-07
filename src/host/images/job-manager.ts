import type { ImageJobStatus } from '../../shared/images/index.js';

interface ActiveJob { token: number; controller: AbortController; status: ImageJobStatus }
export class ImageJobManager {
  private nextToken = 0;
  private readonly jobs = new Map<string, ActiveJob>();
  startJob(status: Omit<ImageJobStatus, 'startedAt'> & { startedAt?: number }): { token: number; signal: AbortSignal } {
    this.cancelJob(status.key);
    const controller = new AbortController(), token = ++this.nextToken;
    this.jobs.set(status.key, { token, controller, status: { ...status, startedAt: status.startedAt ?? Date.now() } });
    return { token, signal: controller.signal };
  }
  isCurrent(key: string, token: number): boolean { const job = this.jobs.get(key); return job?.token === token && !job.controller.signal.aborted; }
  updateJob(key: string, token: number, update: Partial<Pick<ImageJobStatus, 'phase' | 'percent' | 'ahead' | 'retry' | 'error' | 'plan'>>): void {
    if (!this.isCurrent(key, token)) return;
    Object.assign(this.jobs.get(key)!.status, update);
  }
  finishJob(key: string, token: number): void { if (this.isCurrent(key, token)) this.jobs.delete(key); }
  getJob(key: string): ImageJobStatus | undefined { const job = this.jobs.get(key); return job ? structuredClone(job.status) : undefined; }
  listJobs(sessionId?: string): ImageJobStatus[] { return [...this.jobs.values()].filter(j => !sessionId || j.status.sessionId === sessionId).map(j => structuredClone(j.status)); }
  cancelJob(key: string): boolean { const job = this.jobs.get(key); if (!job) return false; this.jobs.delete(key); job.controller.abort(); return true; }
  cancelSession(sessionId: string): void { for (const [key, job] of this.jobs) if (job.status.sessionId === sessionId) this.cancelJob(key); }
}

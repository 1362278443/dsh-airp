import { randomUUID } from 'node:crypto';
import { convertWeights } from '../../../shared/images/index.js';
import type { LatentConfig } from '../../../shared/images/index.js';
import { redactSecrets } from '../credential-store.js';
import { abortableDelay, assertBackendResponse, imageOutput, ImageBackendError, readBackendBytes, requestBackend, retryAfterMs } from './types.js';
import type { ImageBackendAdapter, ImageGenerateInput, ImageGenerateOutput } from './types.js';

const officialUrl = 'https://latent.moe';
interface LatentQueueEntry { notify(ahead: number): void }
const accountQueues = new Map<string, Map<string, LatentQueueEntry[]>>();
async function withLatentQueue<T>(baseUrl: string, secret: string, input: ImageGenerateInput, action: () => Promise<T>, remoteTaskId?: string): Promise<T> {
  if (input.signal.aborted) throw new ImageBackendError('aborted', 'Image generation cancelled');
  const endpoint = baseUrl.replace(/\/$/, '');
  let accounts = accountQueues.get(endpoint);
  if (!accounts) { accounts = new Map(); accountQueues.set(endpoint, accounts); }
  let queue = accounts.get(secret);
  if (!queue) { queue = []; accounts.set(secret, queue); }
  const ready = Promise.withResolvers<void>();
  let previousAhead = -1;
  const entry: LatentQueueEntry = { notify(ahead) {
    if (ahead === 0) { ready.resolve(); return; }
    if (ahead === previousAhead) return;
    previousAhead = ahead;
    try { input.onProgress?.({ phase: 'queued', ahead, ...(remoteTaskId ? { remoteTaskId } : {}) }); }
    catch (error) { ready.reject(error); }
  } };
  const abort = () => ready.reject(new ImageBackendError('aborted', 'Image generation cancelled'));
  queue.push(entry);
  input.signal.addEventListener('abort', abort, { once: true });
  try {
    entry.notify(queue.length - 1);
    await ready.promise;
    if (input.signal.aborted) throw new ImageBackendError('aborted', 'Image generation cancelled');
    return await action();
  } finally {
    input.signal.removeEventListener('abort', abort);
    queue.splice(queue.indexOf(entry), 1);
    if (queue.length === 0) {
      accounts.delete(secret);
      if (accounts.size === 0) accountQueues.delete(endpoint);
    } else queue.forEach((waiting, ahead) => waiting.notify(ahead));
  }
}
interface LatentJob {
  id: string;
  status: 'queued' | 'leased' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  prompt: string;
  negativePrompt?: string | null;
  seed: number;
  width: number;
  height: number;
  steps: number;
  sampler?: string;
  scheduler?: string;
  progress?: number | null;
  artworkId?: string | null;
  errorCode?: string | null;
}
function authHeaders(secret: string): Record<string, string> {
  if (!secret.trim()) throw new ImageBackendError('not_configured', 'Latent API key is not configured');
  return { authorization: 'Bearer ' + secret };
}
async function readLatentJson<T>(response: Response, signal: AbortSignal): Promise<T> {
  const bytes = await readBackendBytes(response, signal);
  try { return JSON.parse(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')) as T; }
  catch { throw new ImageBackendError('backend_error', 'Invalid Latent response'); }
}
async function latentJson<T>(baseUrl: string, path: string, secret: string, signal: AbortSignal): Promise<T> {
  const response = await requestBackend(baseUrl.replace(/\/$/, '') + path, { headers: authHeaders(secret) }, signal, [secret]);
  await assertBackendResponse(response, [secret]);
  return readLatentJson<T>(response, signal);
}
async function getLatentCapacity(secret: string, signal: AbortSignal, baseUrl: string): Promise<{ workersOnline: number; queued: number }> {
  const status = await latentJson<{ workersOnline: number; queued: number }>(baseUrl, '/api/generate/status', secret, signal);
  if (!status || !Number.isSafeInteger(status.workersOnline) || status.workersOnline < 0 || !Number.isSafeInteger(status.queued) || status.queued < 0) throw new ImageBackendError('backend_error', 'Invalid Latent worker status');
  return { workersOnline: status.workersOnline, queued: status.queued };
}
export async function cancelLatentGeneration(remoteTaskId: string, secret: string, signal: AbortSignal = new AbortController().signal, baseUrl = officialUrl): Promise<void> {
  const headers = authHeaders(secret);
  if (!remoteTaskId.trim()) throw new ImageBackendError('invalid_args', 'Missing Latent task identifier');
  const response = await requestBackend(baseUrl.replace(/\/$/, '') + '/api/generate/' + encodeURIComponent(remoteTaskId) + '/cancel', { method: 'POST', headers }, signal, [secret]);
  if (response.status === 409) {
    const result = await readLatentJson<{ error?: string; message?: string }>(response, signal);
    if (result?.error === 'not_cancellable') return;
    throw new ImageBackendError('backend_error', redactSecrets('Latent cancellation HTTP 409: ' + JSON.stringify(result), [secret]).slice(0, 2000));
  }
  await assertBackendResponse(response, [secret]);
}
function generationBody(config: LatentConfig, input: ImageGenerateInput) {
  if (input.referenceImages?.length) throw new ImageBackendError('invalid_args', 'Latent does not support reference images');
  if (input.characters?.length) throw new ImageBackendError('invalid_args', 'Latent does not support character-specific prompts');
  if (typeof input.prompt !== 'string' || !input.prompt.trim() || (input.negative !== undefined && typeof input.negative !== 'string')) throw new ImageBackendError('invalid_args', 'Latent prompt must be non-empty text');
  const prompt = convertWeights([input.positivePrefix, input.prompt, input.positiveSuffix].map(value => value?.trim()).filter(Boolean).join(', '), 'comfyui');
  const negativePrompt = convertWeights([input.negativePrefix, input.negative].map(value => value?.trim()).filter(Boolean).join(', '), 'comfyui');
  if (!prompt.length || prompt.length > 2000) throw new ImageBackendError('invalid_args', 'Latent prompt must contain 1–2000 characters after weight conversion');
  if (negativePrompt.length > 2000) throw new ImageBackendError('invalid_args', 'Latent negative prompt must contain at most 2000 characters after weight conversion');
  if (input.seed !== undefined && (!Number.isSafeInteger(input.seed) || input.seed < 0)) throw new ImageBackendError('invalid_args', 'Latent seed must be an integer from 0 to Number.MAX_SAFE_INTEGER');
  if (!['square', 'portrait', 'landscape'].includes(config.resolution)) throw new ImageBackendError('invalid_args', 'Unsupported Latent resolution');
  if (!Number.isInteger(config.steps) || config.steps < 8 || config.steps > 12) throw new ImageBackendError('invalid_args', 'Latent steps must be an integer from 8 to 12');
  if (!['euler', 'res_multistep', 'er_sde'].includes(config.sampler)) throw new ImageBackendError('invalid_args', 'Unsupported Latent sampler');
  if (!['sgm_uniform', 'beta', 'beta57', 'linear_quadratic'].includes(config.scheduler)) throw new ImageBackendError('invalid_args', 'Unsupported Latent scheduler');
  return { prompt, negativePrompt, seed: input.seed, resolution: config.resolution, steps: config.steps, sampler: config.sampler, scheduler: config.scheduler };
}
export class LatentBackend implements ImageBackendAdapter {
  constructor(private config: LatentConfig, private secret: string, private baseUrl = officialUrl, private pollIntervalMs = 2000) {}
  private async awaitResult(input: ImageGenerateInput, remoteTaskId: string, initial: LatentJob): Promise<ImageGenerateOutput> {
    let job = initial;
    for (;;) {
      switch (job?.status) {
        case 'queued': case 'leased':
          input.onProgress?.({ phase: 'queued-remote', remoteTaskId });
          break;
        case 'running':
          input.onProgress?.({ phase: 'generating', ...(job.progress == null ? {} : { percent: job.progress }), remoteTaskId });
          break;
        case 'succeeded': {
          input.onProgress?.({ phase: 'generating', percent: 100, remoteTaskId });
          if (!job.artworkId) throw new ImageBackendError('backend_error', 'Latent completed without an artwork identifier');
          const response = await requestBackend(this.baseUrl.replace(/\/$/, '') + '/api/media/' + encodeURIComponent(job.artworkId) + '?size=preview', { headers: authHeaders(this.secret) }, input.signal, [this.secret]);
          await assertBackendResponse(response, [this.secret]);
          return imageOutput(await readBackendBytes(response, input.signal), {
            backend: 'latent', model: '', width: job.width, height: job.height, seed: job.seed,
            prompt: job.prompt, negative: job.negativePrompt ?? undefined, steps: job.steps,
            sampler: job.sampler, scheduler: job.scheduler, createdAt: Date.now(),
          });
        }
        case 'failed':
          throw new ImageBackendError('backend_error', redactSecrets('Latent generation failed' + (job.errorCode ? ': ' + job.errorCode : ''), [this.secret]));
        case 'cancelled':
          throw new ImageBackendError('aborted', 'Latent generation cancelled');
        default:
          throw new ImageBackendError('backend_error', 'Invalid Latent job status');
      }
      await abortableDelay(this.pollIntervalMs, input.signal);
      job = await latentJson<LatentJob>(this.baseUrl, '/api/generate/' + encodeURIComponent(remoteTaskId), this.secret, input.signal);
    }
  }
  async resume(input: ImageGenerateInput, remoteTaskId: string): Promise<ImageGenerateOutput> {
    authHeaders(this.secret);
    if (!remoteTaskId.trim()) throw new ImageBackendError('invalid_args', 'Missing Latent task identifier');
    return withLatentQueue(this.baseUrl, this.secret, input, async () => {
      const job = await latentJson<LatentJob>(this.baseUrl, '/api/generate/' + encodeURIComponent(remoteTaskId), this.secret, input.signal);
      return this.awaitResult(input, remoteTaskId, job);
    }, remoteTaskId);
  }
  async generate(input: ImageGenerateInput): Promise<ImageGenerateOutput> {
    authHeaders(this.secret);
    const body = generationBody(this.config, input);
    return withLatentQueue(this.baseUrl, this.secret, input, async () => {
      const status = await getLatentCapacity(this.secret, input.signal, this.baseUrl);
      if (status.workersOnline === 0) throw new ImageBackendError('backend_error', 'No Latent GPU workers are online; generation was not submitted');
      const init: RequestInit = {
        method: 'POST',
        headers: { ...authHeaders(this.secret), 'content-type': 'application/json', 'idempotency-key': randomUUID() },
        body: JSON.stringify(body),
      };
      for (;;) {
        const response = await requestBackend(this.baseUrl.replace(/\/$/, '') + '/api/generate', init, input.signal, [this.secret]);
        if (response.status === 409) {
          const result = await readLatentJson<{ error?: string }>(response, input.signal);
          if (result?.error === 'too_many_active') {
            input.onProgress?.({ phase: 'queued', ahead: 1 });
            await abortableDelay(this.pollIntervalMs, input.signal);
            continue;
          }
          throw new ImageBackendError('backend_error', redactSecrets('Latent generation HTTP 409: ' + JSON.stringify(result), [this.secret]).slice(0, 2000), retryAfterMs(response.headers.get('retry-after')));
        }
        await assertBackendResponse(response, [this.secret]);
        const job = await readLatentJson<LatentJob>(response, input.signal);
        if (!job || typeof job.id !== 'string' || !job.id) throw new ImageBackendError('backend_error', 'Latent accepted no task identifier');
        return this.awaitResult(input, job.id, job);
      }
    });
  }
}

import type { GenerationMeta, ImageJobPhase, ImageMediaType } from '../../../shared/images/index.js';
import { redactSecrets } from '../credential-store.js';

export type ImageBackendErrorCode = 'aborted' | 'not_configured' | 'invalid_args' | 'rate_limited' | 'uncertain' | 'backend_error';
export class ImageBackendError extends Error {
  constructor(readonly code: ImageBackendErrorCode, message: string, readonly retryAfterMs?: number) { super(message); this.name = 'ImageBackendError'; }
}
export interface ImageProgress { phase: ImageJobPhase; percent?: number; ahead?: number; retry?: { attempt: number; max: number }; remoteTaskId?: string }
export interface ImageGenerateInput {
  prompt: string; negative?: string; characters?: Array<{ name: string; prompt: string }>;
  referenceImages?: Array<{ bytes: Uint8Array; mediaType: string; name: string }>;
  seed?: number; signal: AbortSignal; onProgress?: (progress: ImageProgress) => void;
}
export interface ImageGenerateOutput { bytes: Uint8Array; mediaType: string; seed?: number; width: number; height: number; meta: GenerationMeta }
export interface ImageBackendAdapter { generate(input: ImageGenerateInput): Promise<ImageGenerateOutput>; resume?(input: ImageGenerateInput, remoteTaskId: string): Promise<ImageGenerateOutput> }
export const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
export function detectImageMediaType(bytes: Uint8Array): ImageMediaType | null {
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => bytes[i] === byte)) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, 12)).toString('ascii');
  if (bytes.length >= 12 && head.startsWith('RIFF') && head.slice(8) === 'WEBP') return 'image/webp';
  if (head.startsWith('GIF87a') || head.startsWith('GIF89a')) return 'image/gif';
  return null;
}
export function imageDimensions(bytes: Uint8Array): { width?: number; height?: number } {
  const type = detectImageMediaType(bytes), b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (type === 'image/png' && b.length >= 24) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (type === 'image/gif' && b.length >= 10) return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
  if (type === 'image/webp' && b.length >= 30) {
    const chunk = b.toString('ascii', 12, 16);
    if (chunk === 'VP8X') return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
    if (chunk === 'VP8 ' && b[23] === 157 && b[24] === 1 && b[25] === 42) return { width: b.readUInt16LE(26) & 16383, height: b.readUInt16LE(28) & 16383 };
    if (chunk === 'VP8L' && b[20] === 47) return { width: 1 + ((b[21] | b[22] << 8) & 16383), height: 1 + ((b[22] >> 6 | b[23] << 2 | b[24] << 10) & 16383) };
  }
  if (type === 'image/jpeg') {
    for (let i = 2; i + 8 < b.length;) {
      if (b[i++] !== 255) break;
      while (b[i] === 255) i++;
      const marker = b[i++];
      if (marker === 217 || marker === 218) break;
      if (marker === 1 || marker >= 208 && marker <= 215) continue;
      if (i + 2 > b.length) break;
      const length = b.readUInt16BE(i);
      if (length < 2 || i + length > b.length) break;
      if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker) && length >= 7) return { width: b.readUInt16BE(i + 5), height: b.readUInt16BE(i + 3) };
      i += length;
    }
  }
  return {};
}
export function retryAfterMs(value: string | null, now = Date.now()): number {
  if (!value) return 0;
  const seconds = Number(value);
  return Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : Math.max(0, Date.parse(value) - now) || 0;
}
export async function requestBackend(url: string, init: RequestInit, signal: AbortSignal, secrets: readonly string[] = [], timeoutMs = 120_000): Promise<Response> {
  try {
    return await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) });
  } catch (error) {
    if (signal.aborted) throw new ImageBackendError('aborted', 'Image generation cancelled');
    throw new ImageBackendError('uncertain', redactSecrets(error instanceof Error ? error.message : String(error), secrets));
  }
}
export async function assertBackendResponse(response: Response, secrets: readonly string[] = []): Promise<void> {
  if (response.ok) return;
  const detail = redactSecrets(Buffer.from(await readBoundedBytes(response, new AbortController().signal, 64 * 1024)).toString('utf8'), secrets).slice(0, 2000);
  throw new ImageBackendError(response.status === 429 || response.status === 503 ? 'rate_limited' : 'backend_error', `Image channel HTTP ${response.status}: ${detail}`, retryAfterMs(response.headers.get('retry-after')));
}
export async function readBoundedBytes(response: Response, signal: AbortSignal, maxBytes = MAX_IMAGE_BYTES): Promise<Uint8Array> {
  if (Number(response.headers.get('content-length')) > maxBytes) { await response.body?.cancel(); throw new ImageBackendError('backend_error', 'Image exceeds size limit'); }
  const reader = response.body?.getReader();
  if (!reader) throw new ImageBackendError('backend_error', 'Empty image response');
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel(); throw new ImageBackendError('backend_error', 'Image exceeds size limit'); }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof ImageBackendError) throw error;
    throw new ImageBackendError(signal.aborted ? 'aborted' : 'uncertain', signal.aborted ? 'Image generation cancelled' : 'Image response disconnected');
  } finally { reader.releaseLock(); }
  return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size);
}
export async function fetchRemoteImageSafe(url: string, signal: AbortSignal): Promise<{ bytes: Uint8Array; mediaType: string }> {
  const parsed = new URL(url);
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new ImageBackendError('backend_error', 'Unsupported image URL');
  parsed.username = ''; parsed.password = '';
  const response = await requestBackend(parsed.toString(), { headers: {} }, signal);
  await assertBackendResponse(response);
  const bytes = await readBoundedBytes(response, signal), mediaType = detectImageMediaType(bytes);
  if (!mediaType) throw new ImageBackendError('backend_error', 'Remote response is not a supported image');
  return { bytes, mediaType };
}
export function imageOutput(bytes: Uint8Array, meta: GenerationMeta): ImageGenerateOutput {
  const mediaType = detectImageMediaType(bytes);
  if (!mediaType || bytes.byteLength > MAX_IMAGE_BYTES) throw new ImageBackendError('backend_error', 'Invalid generated image');
  const dimensions = imageDimensions(bytes), width = dimensions.width ?? meta.width, height = dimensions.height ?? meta.height;
  return { bytes, mediaType, seed: meta.seed, width, height, meta: { ...meta, width, height } };
}
export async function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw new ImageBackendError('aborted', 'Image generation cancelled');
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const onAbort = () => { clearTimeout(timer); reject(new ImageBackendError('aborted', 'Image generation cancelled')); };
  const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
  signal.addEventListener('abort', onAbort, { once: true });
  await promise;
}

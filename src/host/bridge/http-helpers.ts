import { ContractError } from '../../shared/core/model.js';
import type { ApiError } from '../../shared/core/model.js';
import { MAX_IMPORT_BYTES } from '../../shared/core/protocol.js';

const statusByCode: Record<string, number> = {
  'not-found': 404,
  'revision-conflict': 409,
  'request-id-conflict': 409,
  'following-messages-exist': 409,
  busy: 409,
  'asset-in-use': 409,
  'run-owned-by-other-process': 409,
  'recovery-blocked': 409,
  'payload-too-large': 413,
  'invalid-preset': 422,
  'context-overflow': 422,
  'tokenizer-unavailable': 422,
  'storage-error': 500,
  'model-error': 502,
  'worker-error': 500,
};

export const RESPONSE_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

export function failureResponse(error: unknown): { error: ApiError; status: number } {
  const code = error instanceof ContractError ? error.code : 'storage-error';
  const message = error instanceof Error ? error.message : String(error);
  const actualRevision =
    error && typeof error === 'object' && 'actualRevision' in error && typeof error.actualRevision === 'number'
      ? error.actualRevision
      : undefined;
  return {
    error: { code, message, ...(actualRevision === undefined ? {} : { actualRevision }) },
    status: statusByCode[code] ?? 400,
  };
}

export async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new ContractError('请求必须为JSON');
  }
}

export async function readUploadBody(request: Request, limitMessage: string): Promise<Uint8Array | null> {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_IMPORT_BYTES) throw new ContractError(limitMessage, 'payload-too-large');
      chunks.push(next.value);
    }
  } catch (error) {
    await reader.cancel();
    throw error;
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

import { lstatSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { ContractError } from '../../shared/core/model.js';
import { readRegularFile } from '../storage/file-json.js';

export function assertSafeImageId(id: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id)) throw new ContractError('Invalid image identifier');
}
export function readJsonMissing<T>(path: string, fallback: T): T {
  try { return JSON.parse(readRegularFile(path).toString('utf8')) as T; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fallback; throw error; }
}
export function readBytesMissing(path: string): Uint8Array | null {
  try { return readRegularFile(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}
export async function ensureImageDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (!lstatSync(path).isDirectory() || lstatSync(path).isSymbolicLink()) throw new ContractError('Image directory must not be a symbolic link');
}
export function imageExtension(mediaType: string): string {
  const ext = ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' } as Record<string, string>)[mediaType];
  if (!ext) throw new ContractError('Unsupported image format');
  return ext;
}

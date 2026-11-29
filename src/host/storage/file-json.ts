import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { ContractError, revisionValue } from '../../shared/core/model.js';

export class RevisionConflict extends ContractError {
  readonly actualRevision: number;
  constructor(actualRevision: number) {
    super('资料已被其他操作修改，请重载后重试', 'revision-conflict');
    this.actualRevision = actualRevision;
  }
}
export const contentHash = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
export function fileError(error: unknown): never {
  if (error instanceof ContractError) throw error;
  throw new ContractError(error instanceof Error ? error.message : String(error), 'storage-error');
}
export function readRegularFile(path: string): Buffer {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
    throw new ContractError('数据文件必须是独立普通文件', 'storage-error');
  return readFileSync(path);
}
export function assertIdentity(
  actualRevision: number,
  actualHash: string,
  expectedRevision: number,
  expectedContentHash: string,
): void {
  revisionValue(expectedRevision);
  if (actualRevision !== expectedRevision || actualHash !== expectedContentHash)
    throw new RevisionConflict(actualRevision);
}
export const formattedJson = (value: unknown): string => JSON.stringify(value, null, 2) + '\n';

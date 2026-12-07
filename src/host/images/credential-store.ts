import { mkdir, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import type { CredentialProvider, CredentialRef } from '@deepseek-ai/dsh-credentials';
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';
import { formattedJson } from '../storage/file-json.js';
import { readJsonMissing } from './image-files.js';

export type CredentialVault = Pick<CredentialProvider, 'resolve' | 'set' | 'unset'>;
export function imageCredentialRef(kind: 'nai' | 'comfyui' | 'online' | 'latent', id = ''): string {
  return 'DSH_AIRP_IMAGE_' + kind.toUpperCase() + (id ? '_' + Buffer.from(id).toString('hex').toUpperCase() : '');
}
export class CredentialStore {
  private vault?: CredentialVault;
  private readonly filename: string;
  constructor(private readonly root: string) { this.filename = join(root, 'image-secrets.json'); }
  connect(vault?: CredentialVault | null): void { this.vault = vault ?? undefined; }
  async getSecret(ref: string): Promise<string | undefined> {
    if (this.vault) {
      try { const resolved = await this.vault.resolve(ref as CredentialRef); if (resolved?.value) return resolved.value; }
      catch { this.vault = undefined; }
    }
    const values = readJsonMissing<Record<string, string>>(this.filename, {});
    return Object.hasOwn(values, ref) ? values[ref] : undefined;
  }
  private async patch(ref: string, value?: string): Promise<void> {
    await mkdir(this.root, { recursive: true });
    await withFileLock(this.filename, async () => {
      const values = readJsonMissing<Record<string, string>>(this.filename, {});
      if (value === undefined) delete values[ref]; else Object.defineProperty(values, ref, { value, enumerable: true, configurable: true, writable: true });
      await writeFileAtomic(this.filename, formattedJson(values), { mode: 0o600 });
      await chmod(this.filename, 0o600);
    });
  }
  async setSecret(ref: string, value: string): Promise<void> {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(ref)) throw new Error('Invalid credential reference');
    if (!value) throw new Error('A secret must not be empty');
    if (this.vault) {
      try { await this.vault.set(ref as CredentialRef, value); }
      catch { this.vault = undefined; await this.patch(ref, value); return; }
      const fallback = readJsonMissing<Record<string, string>>(this.filename, {});
      if (Object.hasOwn(fallback, ref)) await this.patch(ref);
      return;
    }
    await this.patch(ref, value);
  }
  async deleteSecret(ref: string): Promise<void> {
    if (this.vault) await this.vault.unset(ref as CredentialRef);
    await this.patch(ref);
  }
  async hasSecret(ref: string): Promise<boolean> { return Boolean(await this.getSecret(ref)); }
  maskSecret(value: string): string { return value ? (value.length > 8 ? '••••' + value.slice(-4) : '••••') : ''; }
}
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let result = text;
  const variants = new Set<string>();
  for (const secret of secrets) {
    if (!secret) continue;
    variants.add(secret); variants.add(encodeURIComponent(secret));
    variants.add(Buffer.from(secret).toString('base64')); variants.add(Buffer.from(secret).toString('base64url'));
  }
  for (const value of [...variants].sort((a, b) => b.length - a.length)) result = result.split(value).join('[redacted]');
  return result.replace(/https?:\/\/[^\s<>"']+|file:\/\/[^\s<>"']+|[A-Za-z]:[\\/][^\s<>"']+|\/(?:[^\s<>"':,;]+\/)+[^\s<>"':,;]*/gi, value => {
    if (/^https?:\/\//i.test(value)) return /[?&][^=&]*(?:sig|token|credential|key|auth)[^=&]*=/i.test(value) || /^https?:\/\/[^/]*@/i.test(value) ? '[redacted-url]' : value;
    return '[redacted-path]';
  });
}

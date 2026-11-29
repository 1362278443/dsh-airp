import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';
import { ContractError, validateSettings } from '../../shared/core/model.js';
import type { Settings, SettingsData } from '../../shared/core/model.js';
import { assertIdentity, contentHash, fileError, formattedJson, readRegularFile } from './file-json.js';

export class SettingsFile {
  private value!: Settings;
  private constructor(private readonly filename: string) {}
  static async open(root: string, defaults: SettingsData): Promise<SettingsFile> {
    const file = new SettingsFile(join(root, 'settings.json'));
    try {
      await withFileLock(file.filename, async () => {
        if (!existsSync(file.filename))
          await writeFileAtomic(file.filename, formattedJson({ revision: 1, data: defaults }), { mode: 0o600 });
        file.refresh();
      });
      return file;
    } catch (error) {
      return fileError(error);
    }
  }
  refresh(): void {
    try {
      const bytes = readRegularFile(this.filename),
        json = JSON.parse(bytes.toString('utf8'));
      if ('json' in json || 'schemaVersion' in json || 'schemaVersion' in json.data)
        throw new ContractError('设置工作文件格式不正确', 'storage-error');
      this.value = validateSettings({ ...json, contentHash: contentHash(bytes) });
    } catch (error) {
      fileError(error);
    }
  }
  assertCurrent(revision: number, hash: string): void {
    const bytes = readRegularFile(this.filename),
      current = JSON.parse(bytes.toString('utf8'));
    assertIdentity(current.revision, contentHash(bytes), revision, hash);
  }
  read(): Settings {
    return structuredClone(this.value);
  }
  async save(expectedRevision: number, expectedContentHash: string, data: SettingsData): Promise<Settings> {
    try {
      return await withFileLock(this.filename, async () => {
        this.refresh();
        assertIdentity(this.value.revision, this.value.contentHash, expectedRevision, expectedContentHash);
        const validated = validateSettings({ revision: this.value.revision + 1, data, contentHash: '' });
        const json = formattedJson({ revision: validated.revision, data: validated.data });
        await writeFileAtomic(this.filename, json, { mode: 0o600 });
        this.value = { ...validated, contentHash: contentHash(json) };
        return this.read();
      });
    } catch (error) {
      return fileError(error);
    }
  }
}

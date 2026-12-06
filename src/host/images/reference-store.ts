import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';
import type { ReferenceImageEntry } from '../../shared/images/index.js';
import { formattedJson } from '../storage/file-json.js';
import { assertSafeImageId, ensureImageDirectory, imageExtension, readBytesMissing, readJsonMissing } from './image-files.js';
import { inspectRaster } from './raster.js';

export class ReferenceStore {
  private readonly directory: string;
  private readonly index: string;
  constructor(root: string) { this.directory = join(root, 'image-references'); this.index = join(this.directory, 'index.json'); }
  private records(): ReferenceImageEntry[] { return readJsonMissing(this.index, []); }
  private path(record: ReferenceImageEntry): string { assertSafeImageId(record.id); return join(this.directory, record.id + '.' + imageExtension(record.mediaType)); }
  async saveReference(input: { bytes: Uint8Array; mediaType: string; name: string; group: string; tags: string[] }): Promise<ReferenceImageEntry> {
    const dimensions = await inspectRaster(input.bytes);
    if (dimensions.mediaType !== input.mediaType) throw new Error('Image media type does not match its bytes');
    const record: ReferenceImageEntry = { id: randomUUID(), name: input.name, group: input.group, tags: input.tags, mediaType: input.mediaType, bytes: input.bytes.byteLength, createdAt: Date.now(), width: dimensions.width, height: dimensions.height };
    await ensureImageDirectory(this.directory);
    await withFileLock(this.index, async () => {
      const records = this.records();
      await writeFileAtomic(this.path(record), input.bytes, { mode: 0o600 });
      try { await writeFileAtomic(this.index, formattedJson([...records, record]), { mode: 0o600 }); }
      catch (error) { await rm(this.path(record), { force: true }); throw error; }
    });
    return structuredClone(record);
  }
  listReferences({ group, query }: { group?: string; query?: string } = {}): ReferenceImageEntry[] {
    const search = query?.trim().toLocaleLowerCase();
    return this.records().filter(r => (group === undefined || r.group === group) && (!search || [r.name, r.group, ...r.tags].join(' ').toLocaleLowerCase().includes(search))).sort((a, b) => b.createdAt - a.createdAt);
  }
  getReference(id: string): ReferenceImageEntry | null { assertSafeImageId(id); return this.records().find(r => r.id === id) ?? null; }
  readReferenceBytes(id: string): Uint8Array | null { const record = this.getReference(id); return record ? readBytesMissing(this.path(record)) : null; }
  async deleteReference(id: string): Promise<void> {
    assertSafeImageId(id); await ensureImageDirectory(this.directory);
    await withFileLock(this.index, async () => {
      const records = this.records(), record = records.find(r => r.id === id);
      if (record) await rm(this.path(record), { force: true });
      await writeFileAtomic(this.index, formattedJson(records.filter(r => r.id !== id)), { mode: 0o600 });
    });
  }
}

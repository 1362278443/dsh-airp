import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';
import type { GalleryRenderRecord, GenerationMeta } from '../../shared/images/index.js';
import { formattedJson } from '../storage/file-json.js';
import { assertSafeImageId, ensureImageDirectory, imageExtension, readBytesMissing, readJsonMissing } from './image-files.js';
import { inspectRaster } from './raster.js';

export interface SaveRenderInput {
  bytes: Uint8Array; mediaType: string; characterId: string; characterName: string;
  sessionId?: string; messageId?: string; candidateId?: string; slotId?: string; meta: GenerationMeta;
}
export class GalleryStore {
  private readonly directory: string;
  private readonly index: string;
  constructor(root: string) { this.directory = join(root, 'generated-images'); this.index = join(this.directory, 'index.json'); }
  private records(): GalleryRenderRecord[] { return readJsonMissing(this.index, []); }
  private path(record: GalleryRenderRecord): string {
    assertSafeImageId(record.characterId); assertSafeImageId(record.renderId);
    if (record.ext !== imageExtension(record.mediaType)) throw new Error('Invalid image extension');
    return join(this.directory, record.characterId, record.renderId + '.' + record.ext);
  }
  async saveRender(input: SaveRenderInput): Promise<GalleryRenderRecord> {
    assertSafeImageId(input.characterId);
    const dimensions = await inspectRaster(input.bytes);
    if (dimensions.mediaType !== input.mediaType) throw new Error('Image media type does not match its bytes');
    const { bytes, ...fields } = input;
    const record: GalleryRenderRecord = { ...fields, renderId: randomUUID(), mediaType: dimensions.mediaType, ext: imageExtension(input.mediaType), bytes: bytes.byteLength, width: dimensions.width, height: dimensions.height, createdAt: Date.now(), meta: { ...input.meta, width: dimensions.width, height: dimensions.height } };
    await ensureImageDirectory(this.directory);
    await ensureImageDirectory(join(this.directory, input.characterId));
    await withFileLock(this.index, async () => {
      const records = this.records();
      await writeFileAtomic(this.path(record), bytes, { mode: 0o600 });
      try { await writeFileAtomic(this.index, formattedJson([...records, record]), { mode: 0o600 }); }
      catch (error) { await rm(this.path(record), { force: true }); throw error; }
    });
    return structuredClone(record);
  }
  getRenderMeta(renderId: string): GalleryRenderRecord | null { assertSafeImageId(renderId); return this.records().find(r => r.renderId === renderId) ?? null; }
  readRenderBytes(renderId: string): Uint8Array | null { const record = this.getRenderMeta(renderId); return record ? readBytesMissing(this.path(record)) : null; }
  listGallery({ characterId, query }: { characterId?: string; query?: string } = {}): GalleryRenderRecord[] {
    if (characterId) assertSafeImageId(characterId);
    const search = query?.trim().toLocaleLowerCase();
    return this.records().filter(r => (!characterId || r.characterId === characterId) && (!search || [r.characterName, r.meta.prompt, r.meta.model, r.meta.presetName ?? ''].join(' ').toLocaleLowerCase().includes(search))).sort((a, b) => b.createdAt - a.createdAt);
  }
  async deleteRenders(renderIds: string[]): Promise<void> {
    renderIds.forEach(assertSafeImageId);
    const ids = new Set(renderIds);
    await ensureImageDirectory(this.directory);
    await withFileLock(this.index, async () => {
      const records = this.records();
      for (const record of records) if (ids.has(record.renderId)) await rm(this.path(record), { force: true });
      await writeFileAtomic(this.index, formattedJson(records.filter(r => !ids.has(r.renderId))), { mode: 0o600 });
    });
  }
}

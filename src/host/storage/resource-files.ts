import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, type Stats } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';
import { ContractError, assetKindValue, uuidValue, validateAsset, validateAssetData } from '../../shared/core/model.js';
import type { Asset, AssetData, AssetKind, AssetSummary } from '../../shared/core/model.js';
import { assertIdentity, contentHash, fileError, formattedJson, readRegularFile } from './file-json.js';

const directories: Record<AssetKind, string> = {
  character: 'characters',
  worldbook: 'worldbooks',
  preset: 'presets',
  persona: 'personas',
};
type ResourceInput = AssetData & { name: string };
function directory(path: string): Stats {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new ContractError('资源目录必须是普通目录', 'storage-error');
  return stat;
}
function createdTimestamp(stat: Stats): number {
  const ms = stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs;
  return Number.isFinite(ms) && ms > 0 ? Math.trunc(ms) : 0;
}
/** Files are the sole source; cached reads change on open, writes and explicit refresh. */
export class ResourceFiles {
  private resources = new Map<string, Asset>();
  private createdAt = new Map<string, number>();
  private constructor(private readonly root: string) {}
  static async open(root: string): Promise<ResourceFiles> {
    try {
      await mkdir(join(root, 'resources'), { recursive: true, mode: 0o700 });
      directory(root);
      directory(join(root, 'resources'));
      for (const name of Object.values(directories)) {
        const path = join(root, 'resources', name);
        await mkdir(path, { recursive: true, mode: 0o700 });
        directory(path);
      }
      const files = new ResourceFiles(root);
      files.refresh();
      return files;
    } catch (error) {
      return fileError(error);
    }
  }
  private dir(kind: AssetKind, id: string): string {
    return join(this.root, 'resources', directories[kind], id);
  }
  private load(kind: AssetKind, id: string): Asset {
    const dir = this.dir(kind, id);
    directory(dir);
    const bytes = readRegularFile(join(dir, 'resource.json')),
      json = JSON.parse(bytes.toString('utf8'));
    if (json.id !== id || json.kind !== kind || 'json' in json || 'schemaVersion' in json || 'hasImage' in json)
      throw new ContractError('资源工作文件格式不正确', 'storage-error');
    const resource = validateAsset({ ...json, contentHash: contentHash(bytes) });
    if (resource.image !== null) this.imagePath(resource);
    return resource;
  }
  private imagePath(resource: Asset): string {
    if (!resource.image || !/^images\/[0-9a-f-]+\.png$/i.test(resource.image))
      throw new ContractError('图片必须位于对应资源目录内', 'storage-error');
    const images = join(this.dir(resource.kind, resource.id), 'images');
    if (existsSync(images)) directory(images);
    return join(this.dir(resource.kind, resource.id), resource.image);
  }
  refresh(): void {
    try {
      const next = new Map<string, Asset>();
      const nextCreated = new Map<string, number>();
      for (const kind of Object.keys(directories) as AssetKind[]) {
        const parent = join(this.root, 'resources', directories[kind]);
        directory(parent);
        for (const id of readdirSync(parent)) {
          uuidValue(id);
          const stat = directory(this.dir(kind, id));
          if (!existsSync(join(this.dir(kind, id), 'resource.json'))) continue;
          if (next.has(id)) throw new ContractError('重复资源 ID', 'storage-error');
          next.set(id, this.load(kind, id));
          nextCreated.set(id, createdTimestamp(stat));
        }
      }
      this.resources = next;
      this.createdAt = nextCreated;
    } catch (error) {
      fileError(error);
    }
  }
  get(id: string, kind?: AssetKind): Asset {
    uuidValue(id);
    if (kind !== undefined) assetKindValue(kind);
    const resource = this.resources.get(id);
    if (!resource || (kind !== undefined && resource.kind !== kind))
      throw new ContractError('资源不存在或类型不匹配', 'not-found');
    return structuredClone(resource);
  }
  assertCurrent(id: string, revision: number, hash: string): void {
    const original = this.get(id);
    try {
      const current = this.load(original.kind, id);
      assertIdentity(current.revision, current.contentHash, revision, hash);
    } catch (error) {
      fileError(error);
    }
  }
  list(kind?: AssetKind): AssetSummary[] {
    if (kind !== undefined) assetKindValue(kind);
    return [...this.resources.values()]
      .filter(resource => kind === undefined || resource.kind === kind)
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .map(resource => ({
        id: resource.id,
        kind: resource.kind,
        name: resource.name,
        revision: resource.revision,
        hasImage: resource.image !== null && existsSync(this.imagePath(resource)),
        createdAt: this.createdAt.get(resource.id),
      }));
  }
  image(id: string): Uint8Array | null {
    try {
      const resource = this.get(id);
      if (resource.image === null) return null;
      const path = this.imagePath(resource);
      return existsSync(path) ? new Uint8Array(readRegularFile(path)) : null;
    } catch (error) {
      return fileError(error);
    }
  }
  private async write(resource: Asset, bytes?: Uint8Array | null): Promise<Asset> {
    const dir = this.dir(resource.kind, resource.id),
      previousImage = resource.image;
    let nextImage: string | null = previousImage;
    if (bytes !== undefined) {
      nextImage = bytes === null ? null : `images/${randomUUID()}.png`;
      if (bytes !== null) {
        await mkdir(join(dir, 'images'), { recursive: true, mode: 0o700 });
        directory(join(dir, 'images'));
        await writeFileAtomic(join(dir, nextImage!), bytes, { mode: 0o600 });
      }
    }
    const json = formattedJson({
      id: resource.id,
      kind: resource.kind,
      name: resource.name,
      revision: resource.revision,
      data: resource.data,
      bindings: resource.bindings,
      image: nextImage,
    });
    try {
      await writeFileAtomic(join(dir, 'resource.json'), json, { mode: 0o600 });
    } catch (error) {
      if (bytes && nextImage) await rm(join(dir, nextImage), { force: true }).catch(() => {});
      throw error;
    }
    const saved = { ...resource, image: nextImage, contentHash: contentHash(json) };
    this.resources.set(resource.id, saved);
    if (!this.createdAt.has(resource.id)) this.createdAt.set(resource.id, createdTimestamp(directory(dir)));
    if (previousImage && previousImage !== nextImage) await rm(join(dir, previousImage), { force: true });
    return structuredClone(saved);
  }
  async create(kind: AssetKind, name: string, data: AssetData, image: Uint8Array | null = null): Promise<Asset> {
    assetKindValue(kind);
    const validated = validateAssetData(data);
    if (!name.trim()) throw new ContractError('请填写资源名称');
    const id = randomUUID(),
      dir = this.dir(kind, id);
    try {
      await mkdir(dir, { mode: 0o700 });
      return await withFileLock(join(dir, 'resource.json'), () =>
        this.write({ id, kind, name: name.trim(), revision: 1, ...validated, image: null, contentHash: '' }, image),
      );
    } catch (error) {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      return fileError(error);
    }
  }
  async save(
    id: string,
    expectedRevision: number,
    expectedContentHash: string,
    input: ResourceInput,
    image?: Uint8Array | null,
  ): Promise<Asset> {
    const original = this.get(id),
      data = validateAssetData({ data: input.data, bindings: input.bindings });
    if (!input.name.trim()) throw new ContractError('请填写资源名称');
    try {
      return await withFileLock(join(this.dir(original.kind, id), 'resource.json'), async () => {
        const current = this.load(original.kind, id);
        assertIdentity(current.revision, current.contentHash, expectedRevision, expectedContentHash);
        return this.write({ ...current, ...data, name: input.name.trim(), revision: current.revision + 1 }, image);
      });
    } catch (error) {
      return fileError(error);
    }
  }
  async duplicate(id: string, name: string): Promise<Asset> {
    const original = this.get(id);
    try {
      return await withFileLock(join(this.dir(original.kind, id), 'resource.json'), async () => {
        const source = this.load(original.kind, id),
          { importedWorldbookIds: _imported, ...bindings } = source.bindings;
        this.resources.set(id, source);
        return this.create(source.kind, name, { data: source.data, bindings }, this.image(id));
      });
    } catch (error) {
      return fileError(error);
    }
  }
  async delete(id: string, expectedRevision?: number, expectedContentHash?: string): Promise<void> {
    uuidValue(id);
    const original = this.resources.get(id);
    if (!original) return;
    const dir = this.dir(original.kind, id);
    if (!existsSync(dir)) {
      this.resources.delete(id);
      this.createdAt.delete(id);
      return;
    }
    try {
      await withFileLock(join(dir, 'resource.json'), async () => {
        const current = this.load(original.kind, id);
        if (expectedRevision !== undefined)
          assertIdentity(
            current.revision,
            current.contentHash,
            expectedRevision,
            expectedContentHash ?? original.contentHash,
          );
        await rm(join(dir, 'resource.json'));
        this.resources.delete(id);
        this.createdAt.delete(id);
      });
      await rm(dir, { recursive: true, force: true });
    } catch (error) {
      return fileError(error);
    }
  }
}

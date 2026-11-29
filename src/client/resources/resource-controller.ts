import type { Asset, AssetData, AssetSummary } from '../../shared/core/model.js';
import { rpc } from '../core/api.js';
import { createResourceData } from './resource-edit.js';
import type { ManagedKind, WorldbookSort } from './resource-edit.js';
import { PresetHistory } from './preset/preset-history.js';
import { copyPresetPrompts, presetDefinitions } from '../../shared/preset/preset-edit.js';
import type { PresetCopyOptions } from '../../shared/preset/preset-edit.js';
export interface ResourceDraft {
  key: string;
  kind: ManagedKind;
  assetId: string | null;
  revision: number | null;
  contentHash: string | null;
  name: string;
  data: AssetData;
  dirty: boolean;
  saving: boolean;
  error: string;
  canUndo: boolean;
  canRedo: boolean;
}
export interface CatalogResult {
  succeeded: number;
  failures: { id: string; name: string; reason: string }[];
}
export interface CatalogScreen {
  editingKey: string | null;
  opening: boolean;
  openingId: string | null;
  query: string;
  page: number;
  pageSize: 10 | 25 | 50;
  scrollTop: number;
  managing: boolean;
  selected: ReadonlyMap<string, AssetSummary>;
  busy: boolean;
  operation: 'import' | 'duplicate' | 'export' | 'delete' | 'rename' | null;
  operationAssetId: string | null;
  result: CatalogResult | null;
  error: string;
}
export interface ResourceScreen {
  query: string;
  page: number;
  pageSize: 10 | 25 | 50;
  expanded: ReadonlySet<string>;
  selected: ReadonlySet<string>;
  editing: ReadonlySet<string>;
  scrollTop: number;
  mode: 'all' | 'constant' | 'conditional';
  status: 'all' | 'enabled' | 'disabled';
  worldbookSort: WorldbookSort;
  section: 'prompts' | 'formats' | 'extensions';
  presetList: 'order' | 'unused' | 'hidden';
  showHidden: boolean;
  rowKeys: WeakMap<object, string>;
}
export interface ResourceState {
  catalogs: Partial<Record<ManagedKind, AssetSummary[]>>;
  catalogViews: Record<ManagedKind, CatalogScreen>;
  drafts: ReadonlyMap<string, ResourceDraft>;
  screens: ReadonlyMap<string, ResourceScreen>;
  loading: ReadonlySet<ManagedKind>;
  errors: Partial<Record<ManagedKind, string>>;
}
const catalog = (): CatalogScreen => ({
  editingKey: null,
  opening: false,
  openingId: null,
  query: '',
  page: 0,
  pageSize: 25,
  scrollTop: 0,
  managing: false,
  selected: new Map(),
  busy: false,
  operation: null,
  operationAssetId: null,
  result: null,
  error: '',
});
const screen = (): ResourceScreen => ({
  query: '',
  page: 0,
  pageSize: 25,
  expanded: new Set(),
  selected: new Set(),
  editing: new Set(),
  scrollTop: 0,
  mode: 'all',
  status: 'all',
  worldbookSort: 'original',
  section: 'prompts',
  presetList: 'order',
  showHidden: false,
  rowKeys: new WeakMap(),
});
function migratePromptKeys(before: AssetData, after: AssetData, identities: WeakMap<object, string>) {
  const previous = presetDefinitions(before.data);
  for (const [index, prompt] of presetDefinitions(after.data).entries()) {
    if (identities.has(prompt)) continue;
    const matches = previous.filter(old => old.identifier === prompt.identifier);
    const old =
      matches.length === 1
        ? matches[0]
        : previous[index]?.identifier === prompt.identifier
          ? previous[index]
          : undefined;
    const key = old && identities.get(old);
    if (key) identities.set(prompt, key);
  }
}
export class ResourceController {
  private state: ResourceState = {
    catalogs: {},
    catalogViews: { worldbook: catalog(), preset: catalog(), persona: catalog() },
    drafts: new Map(),
    screens: new Map(),
    loading: new Set(),
    errors: {},
  };
  private listeners = new Set<() => void>();
  private epochs = { worldbook: 0, preset: 0, persona: 0 };
  private histories = new Map<string, PresetHistory>();
  private disposed = false;
  private beforeUnload = (event: BeforeUnloadEvent) => {
    if ([...this.state.drafts.values()].some(draft => draft.dirty)) {
      event.preventDefault();
      event.returnValue = '';
    }
  };
  constructor(private readonly api: { rpc: typeof rpc; onDelete?: () => Promise<void> } = { rpc }) {
    if (typeof window !== 'undefined') window.addEventListener('beforeunload', this.beforeUnload);
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = () => this.state;
  private publish(patch: Partial<ResourceState>) {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  setCatalogScreen(kind: ManagedKind, patch: Partial<CatalogScreen>) {
    const current = this.state.catalogViews[kind];
    if (current.busy && ['query', 'selected', 'managing', 'page', 'pageSize', 'editingKey'].some(key => key in patch))
      return;
    this.publish({
      catalogViews: {
        ...this.state.catalogViews,
        [kind]: {
          ...current,
          ...patch,
          ...(patch.query !== undefined && patch.query !== current.query ? { selected: new Map() } : {}),
        },
      },
    });
  }
  beginCatalogOperation(
    kind: ManagedKind,
    operation: CatalogScreen['operation'] = null,
    operationAssetId: string | null = null,
  ): boolean {
    if (this.state.catalogViews[kind].busy || this.state.catalogViews[kind].opening) return false;
    this.setCatalogScreen(kind, { busy: true, operation, operationAssetId, result: null, error: '' });
    return true;
  }
  finishCatalogOperation(
    kind: ManagedKind,
    patch: Pick<Partial<CatalogScreen>, 'selected' | 'result' | 'error'> = {},
  ): void {
    this.publish({
      catalogViews: {
        ...this.state.catalogViews,
        [kind]: { ...this.state.catalogViews[kind], ...patch, busy: false, operation: null, operationAssetId: null },
      },
    });
  }
  setScreen(key: string, patch: Partial<ResourceScreen>) {
    const screens = new Map(this.state.screens);
    screens.set(key, { ...(screens.get(key) ?? screen()), ...patch });
    this.publish({ screens });
  }
  async load(kind: ManagedKind): Promise<void> {
    this.publish({ loading: new Set([...this.state.loading, kind]), errors: { ...this.state.errors, [kind]: '' } });
    try {
      const assets = await this.api.rpc('listAssets', { kind, refresh: true });
      this.publish({ catalogs: { ...this.state.catalogs, [kind]: assets } });
    } catch (error) {
      this.publish({ errors: { ...this.state.errors, [kind]: String(error) } });
    } finally {
      const loading = new Set(this.state.loading);
      loading.delete(kind);
      this.publish({ loading });
    }
  }
  async open(kind: ManagedKind, id?: string): Promise<string> {
    const epoch = ++this.epochs[kind];
    this.setCatalogScreen(kind, { opening: true, openingId: id ?? null, error: '' });
    try {
      const draft = await this.loadDraft(kind, id);
      if (epoch === this.epochs[kind])
        this.setCatalogScreen(kind, { editingKey: draft.key, opening: false, openingId: null });
      return draft.key;
    } catch (error) {
      if (epoch === this.epochs[kind])
        this.setCatalogScreen(kind, { opening: false, openingId: null, error: String(error) });
      throw error;
    }
  }
  async loadDraft(kind: ManagedKind, id?: string): Promise<ResourceDraft> {
    const key =
      (id ? [...this.state.drafts.values()].find(draft => draft.kind === kind && draft.assetId === id)?.key : undefined) ??
      id ??
      crypto.randomUUID();
    if (!this.state.drafts.has(key)) {
      const asset = id ? await this.api.rpc('getAsset', { kind, id }) : null;
      if (!this.state.drafts.has(key)) {
        const drafts = new Map(this.state.drafts);
        const draft: ResourceDraft = {
          key,
          kind,
          assetId: asset?.id ?? null,
          revision: asset?.revision ?? null,
          contentHash: asset?.contentHash ?? null,
          name: asset?.name ?? '未命名',
          data: asset ? structuredClone({ data: asset.data, bindings: asset.bindings }) : createResourceData(kind),
          dirty: !asset,
          saving: false,
          error: '',
          canUndo: false,
          canRedo: false,
        };
        drafts.set(key, draft);
        if (kind === 'preset') this.histories.set(key, new PresetHistory({ name: draft.name, data: draft.data }));
        this.publish({ drafts });
        this.setScreen(key, {});
      }
    }
    return this.state.drafts.get(key)!;
  }
  edit(key: string, update: { name?: string; data?: AssetData }, group?: string): void {
    const draft = this.state.drafts.get(key);
    if (!draft || draft.saving) return;
    const next = { ...draft, ...update },
      history = this.histories.get(key);
    const identities = this.state.screens.get(key)?.rowKeys;
    if (draft.kind === 'preset' && update.data && identities) migratePromptKeys(draft.data, update.data, identities);
    history?.record({ name: next.name, data: next.data }, group);
    const drafts = new Map(this.state.drafts);
    drafts.set(key, {
      ...next,
      dirty: draft.assetId === null || (history ? history.dirty(next) : true),
      error: '',
      canUndo: history?.canUndo ?? false,
      canRedo: history?.canRedo ?? false,
    });
    this.publish({ drafts });
  }
  breakEditGroup(key: string) {
    this.histories.get(key)?.breakGroup();
  }
  undo(key: string) {
    this.restoreHistory(key, false);
  }
  redo(key: string) {
    this.restoreHistory(key, true);
  }
  private restoreHistory(key: string, redo: boolean) {
    const draft = this.state.drafts.get(key),
      history = this.histories.get(key);
    if (!draft || draft.saving || !history) return;
    const restored = redo ? history.redo() : history.undo();
    if (!restored) return;
    const drafts = new Map(this.state.drafts);
    drafts.set(key, {
      ...draft,
      ...restored,
      dirty: draft.assetId === null || history.dirty(restored),
      error: '',
      canUndo: history.canUndo,
      canRedo: history.canRedo,
    });
    this.publish({ drafts });
  }
  async loadPresetDraft(id: string): Promise<ResourceDraft> {
    return this.loadDraft('preset', id);
  }
  async copyPreset(
    sourceKey: string,
    targetId: string,
    indices: readonly number[],
    options: PresetCopyOptions,
  ): Promise<string> {
    const source = this.state.drafts.get(sourceKey);
    if (!source || source.kind !== 'preset' || source.saving) throw new Error('来源预设不可编辑');
    const target = await this.loadPresetDraft(targetId);
    if (target.saving) throw new Error('目标预设正在保存');
    const sourceOrders = Array.isArray(source.data.data.prompt_order) ? source.data.data.prompt_order : [];
    const preferred = sourceOrders.findIndex(
      order => order && typeof order === 'object' && !Array.isArray(order) && order.character_id === 100001,
    );
    const next = copyPresetPrompts(source.data.data, target.data.data, indices, {
      ...options,
      sourceOrderIndex: source.data.bindings.selectedOrder ?? (preferred >= 0 ? preferred : 0),
    });
    this.edit(target.key, { data: { ...target.data, data: next.data } });
    return target.key;
  }
  async save(key: string): Promise<Asset> {
    const draft = this.state.drafts.get(key);
    if (!draft || draft.saving) throw new Error('资源正在保存或已关闭');
    const set = (patch: Partial<ResourceDraft>) => {
      const drafts = new Map(this.state.drafts);
      drafts.set(key, { ...draft, ...patch });
      this.publish({ drafts });
    };
    set({ saving: true, error: '' });
    try {
      const asset = await this.api.rpc('saveAsset', {
        kind: draft.kind,
        ...(draft.assetId
          ? { id: draft.assetId, expectedRevision: draft.revision!, expectedContentHash: draft.contentHash! }
          : {}),
        name: draft.name,
        data: draft.data,
      });
      if (draft.kind === 'preset') {
        const identities = this.state.screens.get(key)?.rowKeys;
        if (identities) migratePromptKeys(draft.data, { data: asset.data, bindings: asset.bindings }, identities);
        const before = draft.data.data.prompt_order,
          after = asset.data.prompt_order;
        if (identities && Array.isArray(before) && Array.isArray(after))
          after.forEach((order, index) => {
            const old = before[index];
            if (
              !order ||
              typeof order !== 'object' ||
              Array.isArray(order) ||
              !old ||
              typeof old !== 'object' ||
              Array.isArray(old) ||
              !Array.isArray(order.order) ||
              !Array.isArray(old.order)
            )
              return;
            const previousRows = old.order;
            order.order.forEach((row, position) => {
              const previous = previousRows[position];
              if (row && typeof row === 'object' && previous && typeof previous === 'object') {
                const identity = identities.get(previous);
                if (identity) identities.set(row, identity);
              }
            });
          });
      }
      const history = this.histories.get(key);
      history?.saved({ name: asset.name, data: { data: asset.data, bindings: asset.bindings } });
      set({
        assetId: asset.id,
        revision: asset.revision,
        contentHash: asset.contentHash,
        name: asset.name,
        data: { data: asset.data, bindings: asset.bindings },
        saving: false,
        dirty: false,
        canUndo: history?.canUndo ?? false,
        canRedo: history?.canRedo ?? false,
      });
      await this.load(draft.kind);
      return asset;
    } catch (error) {
      set({ saving: false, error: String(error) });
      throw error;
    }
  }
  async deleteResource(kind: ManagedKind, asset: AssetSummary): Promise<void> {
    const drafts = [...this.state.drafts.values()].filter(draft => draft.kind === kind && draft.assetId === asset.id);
    if (drafts.some(draft => draft.saving)) throw new Error('草稿保存中，请稍后操作');
    if (drafts.some(draft => draft.dirty)) throw new Error('有未保存的草稿，请先保存或放弃修改');
    await this.api.rpc('deleteAsset', { kind, id: asset.id, expectedRevision: asset.revision });
    for (const draft of drafts) this.discard(draft.key);
    await this.api.onDelete?.();
  }
  discard(key: string): void {
    const draft = this.state.drafts.get(key);
    if (!draft || draft.saving) return;
    this.histories.delete(key);
    const drafts = new Map(this.state.drafts),
      screens = new Map(this.state.screens);
    drafts.delete(key);
    screens.delete(key);
    this.publish({ drafts, screens });
    if (this.state.catalogViews[draft.kind].editingKey === key) this.setCatalogScreen(draft.kind, { editingKey: null });
  }
  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
    if (typeof window !== 'undefined') window.removeEventListener('beforeunload', this.beforeUnload);
  }
}

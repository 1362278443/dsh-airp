import { rpc } from '../core/api.js';
import type { JsonObject } from '../../shared/core/model.js';
import type { RegexCatalog, RegexSaveInput, RegexSource } from '../../shared/resources/regex-management.js';
import { moveRegexRule } from '../../shared/resources/regex-management.js';

export interface RegexManagerState {
  catalog: RegexCatalog | null;
  loading: boolean;
  saving: boolean;
  dirty: boolean;
  error: string;
  saved: boolean;
}
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export class RegexManagerController {
  private state: RegexManagerState = {
    catalog: null,
    loading: false,
    saving: false,
    dirty: false,
    error: '',
    saved: false,
  };
  private original: RegexCatalog | null = null;
  private listeners = new Set<() => void>();
  private epoch = 0;
  private beforeUnload = (event: BeforeUnloadEvent) => {
    if (this.state.dirty) {
      event.preventDefault();
      event.returnValue = '';
    }
  };
  constructor(private api: { rpc: typeof rpc } = { rpc }) {
    if (typeof window !== 'undefined') window.addEventListener('beforeunload', this.beforeUnload);
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = () => this.state;
  private publish(patch: Partial<RegexManagerState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  async load() {
    if (this.state.saving || this.state.loading || this.state.dirty) return;
    const epoch = ++this.epoch;
    this.publish({ loading: true, error: '' });
    try {
      const catalog = await this.api.rpc('regexCatalog', {});
      if (epoch !== this.epoch) return;
      this.original = structuredClone(catalog);
      this.publish({ catalog, dirty: false, saved: false });
    } catch (error) {
      if (epoch === this.epoch) this.publish({ error: String(error) });
    } finally {
      if (epoch === this.epoch) this.publish({ loading: false });
    }
  }
  private edit(catalog: RegexCatalog) {
    if (this.state.saving || this.state.loading) return;
    this.publish({ catalog, dirty: !equal(catalog, this.original), error: '', saved: false });
  }
  setRules(id: string, rules: JsonObject[]) {
    const catalog = this.state.catalog;
    if (catalog)
      this.edit({
        ...catalog,
        sources: catalog.sources.map(source => (source.id === id ? { ...source, rules } : source)),
      });
  }
  setPermission(kind: 'preset' | 'character', enabled: boolean) {
    const catalog = this.state.catalog;
    if (catalog)
      this.edit({
        ...catalog,
        settings: {
          ...catalog.settings,
          data: { ...catalog.settings.data, [kind === 'preset' ? 'allowPresetRegex' : 'allowCharacterRegex']: enabled },
        },
      });
  }
  move(from: string, index: number, to: string) {
    const catalog = this.state.catalog;
    if (catalog) this.edit({ ...catalog, sources: moveRegexRule(catalog.sources, from, index, to) });
  }
  reset() {
    if (!this.state.saving && this.original)
      this.publish({ catalog: structuredClone(this.original), dirty: false, error: '', saved: false });
  }
  private saveInput(): RegexSaveInput {
    const catalog = this.state.catalog!,
      original = this.original!;
    const changed = catalog.sources.filter(
      source => !equal(source.rules, original.sources.find(item => item.id === source.id)?.rules),
    );
    const global = catalog.sources.find(source => source.kind === 'global')!;
    const permissionsChanged =
      catalog.settings.data.allowPresetRegex !== original.settings.data.allowPresetRegex ||
      catalog.settings.data.allowCharacterRegex !== original.settings.data.allowCharacterRegex;
    return {
      ...(changed.some(source => source.kind === 'global') || permissionsChanged
        ? {
            settings: {
              expectedRevision: original.settings.revision,
              expectedContentHash: original.settings.contentHash,
              globalRegex: global.rules,
              allowPresetRegex: catalog.settings.data.allowPresetRegex,
              allowCharacterRegex: catalog.settings.data.allowCharacterRegex,
            },
          }
        : {}),
      sources: changed
        .filter((source): source is RegexSource & { kind: 'preset' | 'character' } => source.kind !== 'global')
        .map(source => ({
          kind: source.kind,
          id: source.id,
          expectedRevision: source.revision,
          expectedContentHash: source.contentHash,
          rules: source.rules,
        })),
    };
  }
  async save(): Promise<boolean> {
    if (this.state.saving || !this.state.dirty || !this.state.catalog) return false;
    this.publish({ saving: true, error: '' });
    try {
      const catalog = await this.api.rpc('saveRegexes', this.saveInput());
      this.original = structuredClone(catalog);
      this.publish({ catalog, dirty: false, saved: true });
      return true;
    } catch (error) {
      this.publish({ error: String(error) });
      return false;
    } finally {
      this.publish({ saving: false });
    }
  }
  dispose() {
    this.epoch++;
    this.listeners.clear();
    if (typeof window !== 'undefined') window.removeEventListener('beforeunload', this.beforeUnload);
  }
}

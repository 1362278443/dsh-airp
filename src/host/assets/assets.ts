import { readMvuCardConfiguration } from '../../shared/mvu/mvu-card.js';
import { randomUUID } from 'node:crypto';
import { ContractError, validateAssetData } from '../../shared/core/model.js';
import type {
  Asset,
  AssetBindings,
  AssetData,
  AssetKind,
  AssetSummary,
  FrozenVariableConfig,
  JsonObject,
  JsonValue,
  VariableRuntimeState,
} from '../../shared/core/model.js';
import type { CharacterVariablePreview, ImportResult, RpcOperations } from '../../shared/core/protocol.js';
import { MAX_IMPORT_BYTES } from '../../shared/core/protocol.js';
import {
  exportCharacter,
  extractCharacterImage,
  normalizeCharacter,
  normalizePersona,
  normalizePreset,
  normalizeWorldbook,
  parseCharacter,
  parseJson,
  parsePngChunks,
  parsePersonas,
  stripInternalMetadata,
  toCharacterBook,
} from '../../compat/luker/formats.js';
import { DEFAULT_PRESET } from '../../shared/preset/preset-default.js';
import { Storage } from '../storage/storage.js';
import { CompatRunner } from '../runtime/compat-runner.js';
import type { InitialVariablesResult } from '../../shared/core/compat.js';
import { validateVariableValues } from '../../shared/variables/variables.js';
import {
  characterVariableDefinition,
  freezeVariableConfiguration,
  initializeOpening,
  normalizeCharacterOpenings,
} from '../variables/initialization.js';
import { initializationState } from '../../shared/core/message.js';
import { characterDefinitionView } from '../../shared/variables/character-variable-definition.js';

export interface AssetExport {
  bytes: Uint8Array;
  contentType: string;
  filename: string;
}
export function emptyBindings(): AssetBindings {
  return {
    primaryWorldbookId: null,
    auxiliaryWorldbookIds: [],
    personaWorldbookId: null,
    selectedOrder: null,
    unresolved: [],
    importedWorldbookIds: [],
  };
}
const NORMALIZE: Record<AssetKind, (value: unknown) => JsonObject> = {
  character: normalizeCharacter,
  worldbook: normalizeWorldbook,
  preset: normalizePreset,
  persona: normalizePersona,
};
function nativeObject(value: JsonValue | undefined): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

export class AssetService {
  constructor(
    private readonly storage: Storage,
    private readonly previewRunner?: CompatRunner,
  ) {}
  private async withRunner<T>(operation: (runner: CompatRunner) => Promise<T>): Promise<T> {
    if (this.previewRunner) return operation(this.previewRunner);
    const runner = new CompatRunner();
    try {
      return await operation(runner);
    } finally {
      await runner.close();
    }
  }
  private libraryEdit<T>(operation: () => Promise<T>): Promise<T> {
    return this.storage.withResourceEditLock(operation);
  }

  /** Empty libraries remain empty of characters; only the native default preset is installed. */
  ensureDefaults(): Promise<{ presetId: string }> {
    return this.libraryEdit(async () => {
      const settings = this.storage.getSettings();
      if (!settings.data.defaultPresetId) {
        const preset = await this.storage.createAsset('preset', this.availableName('preset', 'Default'), {
          data: normalizePreset(DEFAULT_PRESET),
          bindings: emptyBindings(),
        });
        settings.data.defaultPresetId = preset.id;
        await this.storage.saveSettings(settings.revision, settings.contentHash, settings.data);
      }
      return { presetId: settings.data.defaultPresetId! };
    });
  }
  private availableName(kind: AssetKind, requested: string): string {
    const name = requested.trim();
    if (!name) throw new ContractError('请填写资源名称', 'invalid-import');
    const names = new Set(this.storage.listAssets(kind).map(asset => asset.name));
    if (!names.has(name)) return name;
    let index = 2;
    while (names.has(`${name} (${index})`)) index++;
    return `${name} (${index})`;
  }
  private bindings(kind: AssetKind, data: JsonObject, bindings = emptyBindings()): AssetBindings {
    const result = structuredClone(bindings);
    const books = this.storage.listAssets('worldbook');
    const resolve = (field: string, value: JsonValue | undefined): string | null => {
      if (typeof value !== 'string' || !value.trim()) return null;
      const matches = books.filter(book => book.name === value).map(book => book.id);
      if (matches.length === 1) return matches[0];
      result.unresolved = result.unresolved.filter(binding => binding.field !== field);
      result.unresolved.push({ field, name: value, candidates: matches });
      return null;
    };
    if (kind === 'character' && !result.primaryWorldbookId)
      result.primaryWorldbookId = resolve(
        'data.extensions.world',
        nativeObject(nativeObject(data.data).extensions).world,
      );
    if (kind === 'persona' && !result.personaWorldbookId)
      result.personaWorldbookId = resolve('lorebook', data.lorebook);
    if (kind === 'preset' && Array.isArray(data.prompt_order)) {
      const orders = data.prompt_order.map(nativeObject);
      if (result.selectedOrder === null && orders.length > 1 && !orders.some(order => order.character_id === 100001)) {
        result.unresolved = result.unresolved.filter(binding => binding.field !== 'prompt_order');
        result.unresolved.push({ field: 'prompt_order', name: '请选择本会话使用的提示词顺序', candidates: [] });
      }
    }
    result.unresolved = result.unresolved.filter(
      binding =>
        !(binding.field === 'data.extensions.world' && result.primaryWorldbookId) &&
        !(binding.field === 'lorebook' && result.personaWorldbookId) &&
        !(binding.field === 'prompt_order' && result.selectedOrder !== null),
    );
    return result;
  }
  listAssets(kind?: AssetKind) {
    return this.storage.listAssets(kind);
  }
  getAsset(kind: AssetKind, id: string): Asset {
    return this.storage.getAsset(id, kind);
  }
  async renameAsset(request: RpcOperations['renameAsset']['request']): Promise<AssetSummary> {
    const asset = this.storage.getAsset(request.id, request.kind);
    const { id, kind, name, revision, image } = await this.saveAsset({
      ...request,
      expectedContentHash: asset.contentHash,
      data: { data: asset.data, bindings: asset.bindings },
    });
    return { id, kind, name, revision, hasImage: image !== null };
  }
  saveAsset(request: RpcOperations['saveAsset']['request']): Promise<Asset> {
    return this.libraryEdit(async () => {
      const json = validateAssetData(request.data);
      if (request.id !== undefined && request.expectedContentHash === undefined)
        throw new ContractError('覆盖保存需要文件内容标识');
      json.data = NORMALIZE[request.kind](json.data);
      if (request.kind === 'character') {
        nativeObject(json.data.data).name = request.name;
        json.data = normalizeCharacterOpenings(json.data);
        await this.validateCharacterDraft(json, request.id, request.name);
      }
      if (request.kind === 'persona') json.data.name = request.name;
      if ((request.id === undefined) !== (request.expectedRevision === undefined))
        throw new ContractError('覆盖保存需要 id 和 revision');
      if (request.id !== undefined) {
        this.storage.getAsset(request.id, request.kind);
        // Explicit UUID/null bindings remain authoritative on edit, including unbinding.
        return this.storage.saveAsset(
          request.id,
          request.expectedRevision!,
          request.expectedContentHash!,
          request.name,
          json,
        );
      }
      if (request.kind === 'character' && !json.bindings.primaryWorldbookId)
        await this.importEmbeddedBook(json, request.name);
      json.bindings = this.bindings(request.kind, json.data, json.bindings);
      return this.storage.createAsset(request.kind, this.availableName(request.kind, request.name), json);
    });
  }
  /** Validate draft sources and every opening without adopting or saving evaluated values. */
  private async validateCharacterDraft(json: AssetData, id: string | undefined, name: string): Promise<void> {
    const body = nativeObject(json.data.data ?? json.data),
      airp = nativeObject(nativeObject(body.extensions).dsh_airp);
    if (
      !readMvuCardConfiguration(json.data) &&
      !Object.hasOwn(airp, 'state') &&
      !(airp.openings as JsonObject[]).some(row => Object.hasOwn(row, 'initialOverrides'))
    )
      return;
    await this.withRunner(async runner => {
      const { config } = await this.resolveCharacterDraft(json, id, name, runner);
      for (const [index, opening] of config.initialization.openings.entries()) {
        try {
          await initializeOpening(config, opening.id, runner);
        } catch (error) {
          throw new ContractError(`第 ${index + 1} 条开场：${error instanceof Error ? error.message : String(error)}`);
        }
      }
      // Creation validates the common-only start only when no greeting is usable.
      if (config.initialization.openingId === null) await initializeOpening(config, null, runner);
    });
  }
  /** Evaluate one composed draft start, using Save's sources without importing or persisting them. */
  async previewOpening(
    request: RpcOperations['variables.previewOpening']['request'],
    signal?: AbortSignal,
  ): Promise<VariableRuntimeState> {
    signal?.throwIfAborted();
    if (request.id !== undefined) this.storage.getAsset(request.id, 'character');
    const json = validateAssetData(request.data);
    json.data = normalizeCharacterOpenings(normalizeCharacter(json.data));
    nativeObject(json.data.data).name = request.name;
    return this.withRunner(async runner => {
      const { config } = await this.resolveCharacterDraft(json, request.id, request.name, runner, signal);
      if (request.sourceOnly) return initializationState(config, request.openingId);
      return await initializeOpening(config, request.openingId, runner, signal);
    });
  }
  /** Read common source values and source candidates without checked opening evaluation. */
  async previewCharacter(
    request: RpcOperations['variables.previewCharacter']['request'],
    signal?: AbortSignal,
  ): Promise<CharacterVariablePreview> {
    signal?.throwIfAborted();
    if (request.id !== undefined) this.storage.getAsset(request.id, 'character');
    const json = validateAssetData(request.data);
    json.data = normalizeCharacterOpenings(normalizeCharacter(json.data));
    nativeObject(json.data.data).name = request.name;
    return this.withRunner(async runner => {
      const { config, worldbooks } = await this.resolveCharacterDraft(json, request.id, request.name, runner, signal);
      const sources = worldbooks.map(book => {
        const raw = book.data.entries;
        const entries: CharacterVariablePreview['sources'][number]['entries'] = [];
        for (const [key, value] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
          const entry = nativeObject(value),
            title = String(entry.comment ?? entry.name ?? ''),
            content = String(entry.content ?? '');
          if (
            /\[InitVar\]/i.test(title) ||
            /^\[InitialVariables\]/i.test(title) ||
            /^@@initial_variables\b/m.test(content)
          )
            entries.push({ key, title });
        }
        return { id: book.id, name: book.name, entries };
      });
      const compatibility = config.variableDefinition.mvu;
      const state = initializationState(config, null);
      const body = nativeObject(json.data.data ?? json.data);
      const nativeSchema = nativeObject(
        nativeObject(nativeObject(nativeObject(body.extensions).dsh_airp).state).schema,
      );
      const definition = characterDefinitionView(nativeSchema, state, compatibility);
      return { state, definition, sources };
    });
  }
  private async resolveCharacterDraft(
    json: AssetData,
    id: string | undefined,
    name: string,
    runner: CompatRunner,
    signal?: AbortSignal,
  ): Promise<{ config: FrozenVariableConfig; worldbooks: Asset[] }> {
    const body = nativeObject(json.data.data ?? json.data);
    const snapshot = (kind: AssetKind, data: JsonObject, bindings = emptyBindings()): Asset => ({
      id: randomUUID(),
      kind,
      name,
      revision: 1,
      contentHash: '',
      image: null,
      data,
      bindings,
    });
    const character: Asset = {
      ...snapshot('character', json.data, id ? json.bindings : this.bindings('character', json.data, json.bindings)),
      ...(id ? { id } : {}),
    };
    const definition = characterVariableDefinition(character),
      settings = this.storage.getSettings(),
      stamp = { nowMs: Date.now(), randomSeed: randomUUID() };
    let resolved: InitialVariablesResult | undefined;
    let sourceWorldbooks: Asset[] = [];
    if (definition.mvu || !Object.hasOwn(definition, 'initialValues')) {
      const preset = settings.data.defaultPresetId
        ? this.storage.getAsset(settings.data.defaultPresetId, 'preset')
        : snapshot('preset', normalizePreset(DEFAULT_PRESET));
      const persona = settings.data.defaultPersonaId
        ? this.storage.getAsset(settings.data.defaultPersonaId, 'persona')
        : null;
      const ids = [
        ...new Set(
          [
            persona?.bindings.personaWorldbookId,
            character.bindings.primaryWorldbookId,
            ...character.bindings.auxiliaryWorldbookIds,
            ...(id ? (settings.data.characterWorldbookIds[id] ?? []) : []),
            ...preset.bindings.auxiliaryWorldbookIds,
            ...settings.data.globalWorldbookIds,
          ].filter((value): value is string => !!value),
        ),
      ];
      const worldbooks = ids.map(bookId => this.storage.getAsset(bookId, 'worldbook'));
      sourceWorldbooks = worldbooks;
      if (
        id === undefined &&
        !character.bindings.primaryWorldbookId &&
        body.character_book &&
        typeof body.character_book === 'object'
      ) {
        // An unsaved embedded snapshot has no source asset that the editor can open.
        sourceWorldbooks = worldbooks.slice();
        const embedded = snapshot('worldbook', normalizeWorldbook(body.character_book));
        worldbooks.splice(persona?.bindings.personaWorldbookId ? 1 : 0, 0, embedded);
        character.bindings = { ...character.bindings, primaryWorldbookId: embedded.id };
      }
      resolved = await runner.run<InitialVariablesResult>(
        'initialization',
        {
          resources: { character, preset, persona, worldbooks, settings },
          metadata: {
            title: name,
            worldbookIds: [],
            legacy: {},
          },
          globals: this.storage.getGlobals().values,
        },
        stamp,
        signal,
      );
    }
    return { config: freezeVariableConfiguration(character, [], stamp, resolved), worldbooks: sourceWorldbooks };
  }
  /** Resource dictionaries have file CAS and never adopt a session's frozen configuration. */
  replaceVariableDictionary(
    kind: 'preset' | 'character',
    id: string,
    expectedRevision: number,
    expectedContentHash: string,
    values: unknown,
  ): Promise<Asset> {
    return this.libraryEdit(async () => {
      const asset = this.storage.getAsset(id, kind),
        data = structuredClone(asset.data);
      const container = kind === 'character' ? nativeObject(data.data) : data;
      const extensions = nativeObject(container.extensions),
        helper = nativeObject(extensions.tavern_helper);
      helper.variables = validateVariableValues(values, 'values');
      extensions.tavern_helper = helper;
      container.extensions = extensions;
      return this.storage.saveAsset(id, expectedRevision, expectedContentHash, asset.name, {
        data,
        bindings: asset.bindings,
      });
    });
  }
  deleteAsset(
    kind: AssetKind,
    id: string,
    expectedRevision: number,
    options: { deleteChats?: boolean; deleteImportedWorldbooks?: boolean; expectedContentHash?: string } = {},
  ): Promise<{ deleted: true }> {
    return this.libraryEdit(async () => {
      const existing = this.storage.listAssets().find(resource => resource.id === id);
      if (existing && existing.kind !== kind) throw new ContractError('资源类型不匹配', 'not-found');
      let importedWorldbookIds: string[] | undefined;
      if (kind === 'character' && options.deleteImportedWorldbooks) {
        try {
          importedWorldbookIds = this.importedWorldbookIds(this.storage.getAsset(id, 'character'));
        } catch (error) {
          if (!(error instanceof ContractError) || error.code !== 'not-found') throw error;
        }
      }
      await this.storage.deleteAsset(id, expectedRevision, { ...options, kind, importedWorldbookIds });
      return { deleted: true };
    });
  }
  /** Older cards carry the embedded book without ownership metadata; exact content proves it was imported. */
  private importedWorldbookIds(character: Asset): string[] {
    const ids = new Set(character.bindings.importedWorldbookIds ?? []);
    const primary = character.bindings.primaryWorldbookId,
      embedded = nativeObject(nativeObject(character.data.data).character_book);
    if (!primary || ids.has(primary) || !Object.keys(embedded).length) return [...ids];
    try {
      const book = this.storage.getAsset(primary, 'worldbook');
      if (JSON.stringify(normalizeWorldbook(embedded)) === JSON.stringify(book.data)) ids.add(primary);
    } catch (error) {
      if (!(error instanceof ContractError) || error.code !== 'not-found') throw error;
    }
    return [...ids];
  }
  private async importEmbeddedBook(json: AssetData, characterName: string): Promise<Asset | null> {
    const data = nativeObject(json.data.data);
    const book = data.character_book;
    if (book === undefined || book === null) return null;
    const normalized = normalizeWorldbook(book);
    const originalName =
      typeof normalized.name === 'string' && normalized.name.trim() ? normalized.name : `${characterName} 世界书`;
    const asset = await this.storage.createAsset('worldbook', this.availableName('worldbook', originalName), {
      data: normalized,
      bindings: emptyBindings(),
    });
    json.bindings.primaryWorldbookId = asset.id;
    json.bindings.importedWorldbookIds = [...new Set([...(json.bindings.importedWorldbookIds ?? []), asset.id])];
    json.bindings.unresolved = json.bindings.unresolved.filter(item => item.field !== 'data.extensions.world');
    return asset;
  }
  importAsset(
    kind: AssetKind,
    bytes: Uint8Array,
    format: 'png' | 'json',
    name?: string,
    filename?: string,
  ): Promise<ImportResult> {
    return this.libraryEdit(async () => {
      if (bytes.byteLength > MAX_IMPORT_BYTES) throw new ContractError('导入文件超过 32 MiB', 'payload-too-large');
      if (format !== 'json' && kind !== 'character')
        throw new ContractError('该资源只支持 JSON', 'unsupported-content');
      const input = kind === 'character' ? parseCharacter(bytes, format) : parseJson(bytes);
      const assets: Asset[] = [];
      const warnings: string[] = [];
      if (kind === 'persona') {
        const personas = parsePersonas(input);
        if (!personas.length) throw new ContractError('人设备份为空', 'invalid-import');
        let defaultId: string | null = null;
        for (const imported of personas) {
          const selectedName = name && personas.length === 1 ? name : String(imported.data.name ?? '');
          const avatarId = `${randomUUID()}.png`;
          const backup: JsonObject = {
            ...imported.backup,
            personas: { [avatarId]: selectedName },
            persona_descriptions: { [avatarId]: imported.data },
          };
          if (imported.isDefault) backup.default_persona = avatarId;
          else delete backup.default_persona;
          const data: JsonObject = { ...backup, ...imported.data, name: selectedName };
          const json: AssetData = { data, bindings: this.bindings('persona', data) };
          const asset = await this.storage.createAsset('persona', this.availableName('persona', selectedName), json);
          assets.push(asset);
          if (imported.isDefault) defaultId = asset.id;
          for (const item of json.bindings.unresolved)
            warnings.push(`${selectedName}: ${item.name} 未绑定，请选择目标`);
        }
        if (defaultId) {
          const settings = this.storage.getSettings();
          settings.data.defaultPersonaId = defaultId;
          await this.storage.saveSettings(settings.revision, settings.contentHash, settings.data);
        }
      } else {
        const normalized = NORMALIZE[kind](input),
          data = kind === 'character' ? normalizeCharacterOpenings(normalized) : normalized;
        const nativeName = kind === 'character' ? nativeObject(data.data).name : data.name;
        const fileBase = typeof filename === 'string' && filename.trim() ? filename.trim().replace(/\.[^.]*$/, '') : '';
        const selectedName =
          name ??
          (typeof nativeName === 'string' && nativeName.trim()
            ? nativeName
            : fileBase || (kind === 'preset' ? '导入预设' : ''));
        if (!selectedName.trim()) throw new ContractError('请填写资源名称后再导入', 'invalid-import');
        const json: AssetData = { data, bindings: emptyBindings() };
        if (kind === 'character') {
          if (name !== undefined) nativeObject(data.data).name = name;
          const embedded = await this.importEmbeddedBook(json, selectedName);
          if (embedded) assets.push(embedded);
        }
        json.bindings = this.bindings(kind, data, json.bindings);
        const asset = await this.storage.createAsset(
          kind,
          this.availableName(kind, selectedName),
          json,
          format === 'png' ? extractCharacterImage(bytes) : null,
        );
        assets.push(asset);
        for (const item of json.bindings.unresolved) warnings.push(`${item.field}: ${item.name} 未绑定或待选择`);
      }
      return { assets, warnings };
    });
  }
  exportAsset(kind: AssetKind, id: string, format: 'png' | 'json'): AssetExport {
    if (format !== 'json' && kind !== 'character') throw new ContractError('该资源只支持 JSON', 'unsupported-content');
    const asset = this.storage.getAsset(id, kind);
    const data = stripInternalMetadata(asset.data);
    const bindings = asset.bindings;
    if (kind === 'character') {
      const character = nativeObject(data.data);
      character.name = asset.name;
      const extensions = nativeObject(character.extensions);
      character.extensions = extensions;
      if (bindings.primaryWorldbookId) {
        const book = this.storage.getAsset(bindings.primaryWorldbookId, 'worldbook');
        extensions.world = book.name;
        character.character_book = toCharacterBook(book.data, book.name);
      } else if (!bindings.unresolved.some(binding => binding.field === 'data.extensions.world')) {
        delete extensions.world;
        delete character.character_book;
      }
      const bytes = exportCharacter(data, format, this.storage.getAssetImage(id));
      return {
        bytes,
        contentType: format === 'png' ? 'image/png' : 'application/json; charset=utf-8',
        filename: `${asset.name}.${format}`,
      };
    }
    let exported = data;
    if (kind === 'preset') exported = normalizePreset(data);
    if (kind === 'worldbook') {
      exported = normalizeWorldbook(data);
      exported.name = asset.name;
      if (exported.originalData !== undefined) exported.originalData = toCharacterBook(exported, asset.name);
    }
    if (kind === 'persona') {
      const persona = normalizePersona(data);
      persona.name = asset.name;
      if (bindings.personaWorldbookId)
        persona.lorebook = this.storage.getAsset(bindings.personaWorldbookId, 'worldbook').name;
      else if (!bindings.unresolved.some(binding => binding.field === 'lorebook')) persona.lorebook = '';
      const avatar = Object.keys(nativeObject(data.personas))[0] ?? `${asset.id}.png`;
      const backup = { ...persona };
      for (const key of ['personas', 'persona_descriptions', 'default_persona']) delete persona[key];
      exported = { ...backup, personas: { [avatar]: asset.name }, persona_descriptions: { [avatar]: persona } };
      for (const key of ['name', 'description', 'position', 'depth', 'role', 'lorebook', 'title']) delete exported[key];
      if (this.storage.getSettings().data.defaultPersonaId === id) exported.default_persona = avatar;
      else delete exported.default_persona;
    }
    return {
      bytes: new TextEncoder().encode(JSON.stringify(exported, null, 2)),
      contentType: 'application/json; charset=utf-8',
      filename: `${asset.name}.json`,
    };
  }
  image(id: string): Uint8Array {
    this.storage.getAsset(id, 'character');
    const image = this.storage.getAssetImage(id);
    if (!image) throw new ContractError('该角色没有图片', 'not-found');
    return image;
  }
  /**
   * Store a character's cover. Character-card exports embed the card JSON into
   * this PNG's `tEXt` chunks, so the bytes must already be a PNG; the browser
   * converts whatever the user picked before it gets here.
   */
  setCover(
    id: string,
    expectedRevision: number,
    expectedContentHash: string,
    bytes: Uint8Array | null,
  ): Promise<Asset> {
    return this.libraryEdit(async () => {
      if (bytes !== null) {
        if (bytes.byteLength > MAX_IMPORT_BYTES) throw new ContractError('图片超过 32 MiB', 'payload-too-large');
        parsePngChunks(bytes);
      }
      const asset = this.storage.getAsset(id, 'character');
      return this.storage.setAssetImage(asset.id, expectedRevision, expectedContentHash, bytes);
    });
  }
  /** Copy a card, its cover, and its bindings; sessions and workspaces are not copied. */
  duplicate(kind: AssetKind, id: string): Promise<Asset> {
    return this.libraryEdit(async () => {
      const source = this.storage.getAsset(id, kind);
      return this.storage.duplicateAsset(source.id, this.availableName(kind, source.name));
    });
  }
}

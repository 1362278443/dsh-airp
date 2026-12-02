import type { Context } from '@deepseek-ai/cordis';
import { ContractError, revisionValue, uuidValue } from '../../shared/core/model.js';
import type {
  Asset,
  AssetData,
  AssetKind,
  AssetSummary,
  Attempt,
  Session,
  SessionData,
  SessionSummary,
  Settings,
  SettingsData,
} from '../../shared/core/model.js';
import { emptyCharacter } from '../../shared/resources/empty-character.js';
import { DEFAULT_PRESET } from '../../shared/preset/preset-default.js';
import { RevisionConflict } from './file-json.js';
import { normalizeCharacterOrganization } from '../../shared/resources/character-organization.js';

export interface DeleteAssetOptions {
  deleteChats?: boolean;
  deleteImportedWorldbooks?: boolean;
  importedWorldbookIds?: string[];
  kind?: AssetKind;
  expectedContentHash?: string;
}

interface DeleteTarget {
  id: string;
  expectedRevision: number;
  expectedContentHash?: string;
  kind?: AssetKind;
}

export interface ResourceDeletionStore {
  readonly resourceFiles: {
    delete(id: string, expectedRevision: number, expectedContentHash?: string): Promise<void>;
  };
  withResourceEditLock<T>(operation: () => Promise<T>): Promise<T>;
  withRunLock<T>(sessionId: string, operation: () => Promise<T>): Promise<T>;
  transaction<T>(operation: () => T): T;
  getAsset(id: string, kind?: AssetKind): Asset;
  listAssets(kind?: AssetKind): AssetSummary[];
  createAsset(kind: AssetKind, name: string, data: AssetData, image?: Uint8Array | null): Promise<Asset>;
  saveAsset(
    id: string,
    expectedRevision: number,
    expectedContentHash: string,
    name: string,
    data: AssetData,
    image?: Uint8Array | null,
  ): Promise<Asset>;
  getSettings(): Settings;
  saveSettings(expectedRevision: number, expectedContentHash: string, data: SettingsData): Promise<Settings>;
  listSessions(): SessionSummary[];
  getSession(id: string): Session;
  getAttempt(sessionId: string, attemptId: string): Attempt | null;
  saveSession(id: string, expectedRevision: number, data: Session, options?: { allowActiveAttempt?: boolean }): Session;
  deleteSession(id: string, expectedRevision: number): void;
}

function checkRevision(actual: number, expected: number): void {
  revisionValue(expected);
  if (actual !== expected) throw new RevisionConflict(actual);
}

function sessionNeedsResourceCleanup(data: SessionData, present: ReadonlySet<string>): boolean {
  return (
    (data.characterId !== null && !present.has(data.characterId)) ||
    data.metadata.worldbookIds.some(id => !present.has(id))
  );
}

function worldbookReferencedOutside(store: ResourceDeletionStore, id: string, deletingCharacterId: string): boolean {
  const settings = store.getSettings().data;
  if (settings.globalWorldbookIds.includes(id)) return true;
  for (const [characterId, books] of Object.entries(settings.characterWorldbookIds))
    if (characterId !== deletingCharacterId && books.includes(id)) return true;
  return store.listAssets().some(summary => {
    if (summary.id === deletingCharacterId) return false;
    const { bindings } = store.getAsset(summary.id);
    return (
      bindings.primaryWorldbookId === id ||
      bindings.personaWorldbookId === id ||
      bindings.auxiliaryWorldbookIds.includes(id) ||
      (bindings.importedWorldbookIds ?? []).includes(id)
    );
  });
}

function appendImportedWorldbooks(
  store: ResourceDeletionStore,
  character: Asset,
  targets: DeleteTarget[],
  importedWorldbookIds: readonly string[] | undefined,
): void {
  const imported = new Set(importedWorldbookIds ?? character.bindings.importedWorldbookIds ?? []);
  for (const bookId of imported) {
    if (bookId === character.id || targets.some(target => target.id === bookId)) continue;
    let book: Asset;
    try {
      book = store.getAsset(bookId, 'worldbook');
    } catch (error) {
      if (error instanceof ContractError && error.code === 'not-found') continue;
      throw error;
    }
    if (worldbookReferencedOutside(store, bookId, character.id)) continue;
    targets.push({
      id: bookId,
      expectedRevision: book.revision,
      expectedContentHash: book.contentHash,
      kind: 'worldbook',
    });
  }
}

async function deleteTargetFiles(
  store: ResourceDeletionStore,
  targets: readonly DeleteTarget[],
  deleteChats: boolean | undefined,
  lockedSessionIds: ReadonlySet<string>,
): Promise<void> {
  const ids = new Set(targets.map(target => target.id));
  const assets = new Map<string, Asset>();
  for (const target of targets) {
    let asset: Asset | null = null;
    try {
      asset = store.getAsset(target.id);
    } catch (error) {
      if (!(error instanceof ContractError) || error.code !== 'not-found') throw error;
    }
    if (asset) {
      checkRevision(asset.revision, target.expectedRevision);
      if (target.kind !== undefined && asset.kind !== target.kind)
        throw new ContractError('资源类型不匹配', 'not-found');
      assets.set(target.id, asset);
    }
  }
  if (deleteChats && !targets.some(target => (assets.get(target.id)?.kind ?? target.kind) === 'character'))
    throw new ContractError('只有删除角色时可以同时删除关联聊天');
  let settings = store.getSettings();
  const sessions = store.listSessions().map(summary => store.getSession(summary.id));
  for (const session of sessions) {
    if (!session.activeAttemptId) continue;
    const attempt = store.getAttempt(session.id, session.activeAttemptId);
    if (
      lockedSessionIds.has(session.id) ||
      (session.characterId !== null && ids.has(session.characterId)) ||
      (settings.data.defaultPresetId !== null && ids.has(settings.data.defaultPresetId)) ||
      (settings.data.defaultPersonaId !== null && ids.has(settings.data.defaultPersonaId)) ||
      session.metadata.worldbookIds.some(id => ids.has(id)) ||
      (attempt && [...ids].some(id => attempt.revisions.assets[id]))
    )
      throw new ContractError('相关聊天正在生成中，请先停止生成再删除资源', 'busy');
  }
  for (const target of targets)
    await store.resourceFiles.delete(
      target.id,
      target.expectedRevision,
      target.expectedContentHash ?? assets.get(target.id)?.contentHash,
    );
  const originalSettings = JSON.stringify(settings.data);
  const present = new Set(store.listAssets().map(resource => resource.id));
  if (settings.data.defaultPersonaId && !present.has(settings.data.defaultPersonaId))
    settings.data.defaultPersonaId = null;
  if (
    (settings.data.defaultPresetId && !present.has(settings.data.defaultPresetId)) ||
    (!settings.data.defaultPresetId && sessions.length > 0)
  ) {
    const names = new Set(store.listAssets('preset').map(preset => preset.name));
    let name = 'Default';
    let suffix = 2;
    while (names.has(name)) name = `Default (${suffix++})`;
    const preset = await store.createAsset('preset', name, {
      data: structuredClone(DEFAULT_PRESET),
      bindings: emptyCharacter().bindings,
    });
    settings.data.defaultPresetId = preset.id;
    present.add(preset.id);
  }
  settings.data.globalWorldbookIds = settings.data.globalWorldbookIds.filter(book => present.has(book));
  for (const [character, books] of Object.entries(settings.data.characterWorldbookIds)) {
    if (!present.has(character)) delete settings.data.characterWorldbookIds[character];
    else settings.data.characterWorldbookIds[character] = books.filter(book => present.has(book));
  }
  if (settings.data.characterOrganization)
    settings.data.characterOrganization = normalizeCharacterOrganization(settings.data.characterOrganization, present);
  if (JSON.stringify(settings.data) !== originalSettings)
    settings = await store.saveSettings(settings.revision, settings.contentHash, settings.data);
  for (const summary of store.listAssets()) {
    const resource = store.getAsset(summary.id);
    const binding = resource.bindings;
    const original = JSON.stringify(binding);
    if (binding.primaryWorldbookId && !present.has(binding.primaryWorldbookId)) binding.primaryWorldbookId = null;
    if (binding.personaWorldbookId && !present.has(binding.personaWorldbookId)) binding.personaWorldbookId = null;
    binding.auxiliaryWorldbookIds = binding.auxiliaryWorldbookIds.filter(book => present.has(book));
    if (binding.importedWorldbookIds)
      binding.importedWorldbookIds = binding.importedWorldbookIds.filter(book => present.has(book));
    for (const unresolved of binding.unresolved)
      unresolved.candidates = unresolved.candidates.filter(candidate => present.has(candidate));
    if (JSON.stringify(binding) !== original)
      await store.saveAsset(resource.id, resource.revision, resource.contentHash, resource.name, {
        data: resource.data,
        bindings: binding,
      });
  }
  store.transaction(() => {
    for (const current of store.listSessions()) {
      const session = store.getSession(current.id);
      const deleteChat = deleteChats === true && session.characterId !== null && ids.has(session.characterId);
      if (!deleteChat && !sessionNeedsResourceCleanup(session, present)) continue;
      if (!lockedSessionIds.has(session.id))
        throw new ContractError('资源清理涉及的聊天已变化，请重试', 'revision-conflict');
      if (deleteChat) {
        store.deleteSession(session.id, session.revision);
        continue;
      }
      const original = JSON.stringify(session);
      if (session.characterId && !present.has(session.characterId)) session.characterId = null;
      session.metadata.worldbookIds = session.metadata.worldbookIds.filter(book => present.has(book));
      if (JSON.stringify(session) !== original) store.saveSession(session.id, session.revision, session);
    }
  });
}

function deleteTargets(
  store: ResourceDeletionStore,
  targets: readonly DeleteTarget[],
  deleteChats?: boolean,
): Promise<void> {
  const ids = new Set(targets.map(target => target.id));
  const settings = store.getSettings().data;
  const presentAfterRemoval = new Set(store.listAssets().map(resource => resource.id));
  for (const id of ids) presentAfterRemoval.delete(id);
  const related = store
    .listSessions()
    .filter(summary => {
      const session = store.getSession(summary.id);
      const attempt = session.activeAttemptId ? store.getAttempt(summary.id, session.activeAttemptId) : null;
      if (sessionNeedsResourceCleanup(session, presentAfterRemoval)) return true;
      if (
        (session.characterId !== null && ids.has(session.characterId)) ||
        (settings.defaultPresetId !== null && ids.has(settings.defaultPresetId)) ||
        (settings.defaultPersonaId !== null && ids.has(settings.defaultPersonaId)) ||
        session.metadata.worldbookIds.some(id => ids.has(id))
      )
        return true;
      if (
        settings.globalWorldbookIds.some(id => ids.has(id)) ||
        (session.characterId !== null &&
          (settings.characterWorldbookIds[session.characterId] ?? []).some(id => ids.has(id)))
      )
        return true;
      if (attempt && [...ids].some(id => attempt.revisions.assets[id])) return true;
      return [session.characterId, settings.defaultPresetId, settings.defaultPersonaId].some(resourceId => {
        if (!resourceId) return false;
        try {
          const { bindings } = store.getAsset(resourceId);
          return (
            (bindings.primaryWorldbookId !== null && ids.has(bindings.primaryWorldbookId)) ||
            (bindings.personaWorldbookId !== null && ids.has(bindings.personaWorldbookId)) ||
            bindings.auxiliaryWorldbookIds.some(id => ids.has(id)) ||
            (bindings.importedWorldbookIds ?? []).some(id => ids.has(id))
          );
        } catch (error) {
          if (error instanceof ContractError && error.code === 'not-found') return false;
          throw error;
        }
      });
    })
    .sort((a, b) => a.id.localeCompare(b.id));
  const lockedSessionIds = new Set(related.map(session => session.id));
  const remove = (index: number): Promise<void> =>
    index === related.length
      ? deleteTargetFiles(store, targets, deleteChats, lockedSessionIds)
      : store.withRunLock(related[index].id, () => remove(index + 1));
  return remove(0);
}

/** Removal is the durable fact; later reference cleanup is safe to repeat for a missing ID. */
export function deleteAssetWithCleanup(
  store: ResourceDeletionStore,
  id: string,
  expectedRevision: number,
  options: DeleteAssetOptions = {},
): Promise<void> {
  return store.withResourceEditLock(() => {
    uuidValue(id);
    const targets: DeleteTarget[] = [
      { id, expectedRevision, expectedContentHash: options.expectedContentHash, kind: options.kind },
    ];
    if (options.deleteImportedWorldbooks) {
      if (options.kind !== undefined && options.kind !== 'character')
        throw new ContractError('只有删除角色时可以同时删除随角色卡导入的世界书');
      let character: Asset | undefined;
      try {
        character = store.getAsset(id);
      } catch (error) {
        if (!(error instanceof ContractError) || error.code !== 'not-found') throw error;
      }
      if (character) {
        if (character.kind !== 'character') throw new ContractError('只有删除角色时可以同时删除随角色卡导入的世界书');
        appendImportedWorldbooks(store, character, targets, options.importedWorldbookIds);
      }
    }
    return deleteTargets(store, targets, options.deleteChats);
  });
}

export async function deleteAssetWithNativeArchive(
  deps: {
    ctx: Context;
    storage: Pick<ResourceDeletionStore, 'listAssets' | 'listSessions'>;
    assets: {
      getAsset(kind: AssetKind, id: string): Asset;
      deleteAsset(
        kind: AssetKind,
        id: string,
        expectedRevision: number,
        options?: { deleteChats?: boolean; deleteImportedWorldbooks?: boolean; expectedContentHash?: string },
      ): Promise<{ deleted: true }>;
    };
  },
  request: {
    kind: AssetKind;
    id: string;
    expectedRevision: number;
    deleteChats?: boolean;
    deleteImportedWorldbooks?: boolean;
  },
): Promise<{ deleted: true }> {
  const chats =
    request.kind === 'character' && request.deleteChats
      ? deps.storage.listSessions().filter(session => session.characterId === request.id)
      : [];
  const newlyArchived: string[] = [];
  try {
    let asset: Asset | undefined;
    try {
      asset = deps.assets.getAsset(request.kind, request.id);
    } catch (error) {
      if (
        !(error instanceof ContractError) ||
        error.code !== 'not-found' ||
        deps.storage.listAssets().some(resource => resource.id === request.id)
      )
        throw error;
    }
    if (asset && asset.revision !== request.expectedRevision)
      throw new ContractError('资源已修改，请重载后重试', 'revision-conflict');
    if (chats.some(chat => chat.activeAttemptId))
      throw new ContractError('相关聊天正在生成中，请先停止生成再删除资源', 'busy');
    for (const chat of chats) {
      try {
        await deps.ctx.sessionQuery.readSession(chat.id as never);
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') continue;
        throw error;
      }
      const wasArchived = deps.ctx.workspaceRegistry.archivedSessionIds.includes(chat.id as never);
      await deps.ctx.workspaceRegistry.archiveSession(chat.id as never);
      if (!wasArchived) newlyArchived.push(chat.id);
    }
    if (request.kind === 'character' && request.deleteChats) {
      const current = deps.storage.listSessions().filter(session => session.characterId === request.id);
      if (
        current.length !== chats.length ||
        current.some(session => !chats.some(chat => chat.id === session.id && chat.revision === session.revision))
      )
        throw new ContractError('关联聊天已更新，请重试删除', 'revision-conflict');
    }
    return await deps.assets.deleteAsset(request.kind, request.id, request.expectedRevision, {
      deleteChats: request.deleteChats,
      deleteImportedWorldbooks: request.deleteImportedWorldbooks,
    });
  } catch (error) {
    for (const id of newlyArchived.reverse()) await deps.ctx.workspaceRegistry.unarchiveSession(id as never);
    throw error;
  }
}

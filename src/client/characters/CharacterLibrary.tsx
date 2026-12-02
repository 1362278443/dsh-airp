import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  AnimatedRows,
  Button,
  Checkbox,
  IconCheckOutlineRegular,
  IconChecklistOutlineRegular,
  IconCopyOutlineRegular,
  IconEllipsisOutlineRegular,
  IconEditOutlineRegular,
  IconNewChatOutlineRegular,
  IconPlusOutlineRegular,
  Menu,
  Modal,
  Toast,
  StateDot,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client';
import type { Controller } from '../core/controller.js';
import type { Asset, AssetSummary, CharacterOrganization } from '../../shared/core/model.js';
import { ApiFailure, rpc, importFile } from '../core/api.js';
import {
  createCharacterTag,
  deleteCharacterTag,
  filterAndSortCharacters,
  isCharacterSort,
  normalizeCharacterOrganization,
  renameCharacterTag,
  toggleCharacterFavorites,
  updateCharacterTags,
  type CharacterFilter,
  type CharacterSort,
} from '../../shared/resources/character-organization.js';
import {
  CharacterOrgBar,
  CharacterTagAssignModal,
  CharacterTagManagerModal,
  StarIcon,
} from './CharacterOrganization.js';
import { CharacterEditor } from './CharacterEditor.js';
import { OpeningPicker } from './OpeningPicker.js';
import type { ResourceController } from '../resources/resource-controller.js';
import { PersonaManager } from './PersonaManager.js';
import { FailureNotice } from '../ui/Notice.js';
import { PageEmpty, PageHeader, PageSearch, PageShell, PageToolbar } from '../ui/PageLayout.js';
import { Collapsible } from '../ui/Collapsible.js';
import { LoadingSkeleton } from '../ui/LoadingSkeleton.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { formatUserError } from '../ui/error-copy.js';
import { API_PATHS, COVER_THUMBNAIL_SIZES } from '../../shared/core/protocol.js';
export const landingId = 'dsh-airp:characters' as MainPanelId;

async function download(characters: readonly AssetSummary[], format: 'json' | 'png', many = false) {
  const response = await fetch(
    many
      ? API_PATHS.exportMany
      : `${API_PATHS.export}?${new URLSearchParams({ kind: 'character', id: characters[0].id, format })}`,
    many
      ? {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind: 'character', format, ids: characters.map(character => character.id) }),
        }
      : { credentials: 'same-origin' },
  );
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error?.message ?? `下载失败（HTTP ${response.status}）`);
  }
  const blob = await response.blob(),
    url = URL.createObjectURL(blob),
    link = document.createElement('a');
  link.href = url;
  link.download = many ? `角色导出 (${characters.length}).zip` : `${characters[0].name}.${format}`;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

const CHARACTER_SORT_STORAGE_KEY = 'airp:character-sort';

function readSavedCharacterSort(): CharacterSort {
  try {
    const saved = window.localStorage.getItem(CHARACTER_SORT_STORAGE_KEY);
    return isCharacterSort(saved) ? saved : 'auto';
  } catch {
    return 'auto';
  }
}

export function AirpLanding({ controller, resources }: { controller: Controller; resources: ResourceController }) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const [personas, setPersonas] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<CharacterFilter>('');
  const [sort, setSortState] = useState<CharacterSort>(readSavedCharacterSort);
  const [opening, setOpening] = useState<AssetSummary | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ character: AssetSummary | null } | null>(null);
  const [taggingIds, setTaggingIds] = useState<readonly string[] | null>(null);
  const [managingTags, setManagingTags] = useState(false);
  const [orgBusy, setOrgBusy] = useState(false);
  const [deleting, setDeleting] = useState<Asset | null>(null);
  const [deleteError, setDeleteError] = useState(''),
    [deleteBusy, setDeleteBusy] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [managing, setManaging] = useState(false);
  const [busy, setBusy] = useState('');
  const [busyLabel, setBusyLabel] = useState('');
  const [batchDelete, setBatchDelete] = useState(false);
  const [deleteChats, setDeleteChats] = useState(false);
  const [deleteImportedWorldbooks, setDeleteImportedWorldbooks] = useState(false);
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
  const creating = useRef(false),
    operation = useRef(false),
    deleteInFlight = useRef(false),
    orgQueue = useRef(Promise.resolve()),
    file = useRef<HTMLInputElement>(null);
  const locked = opening !== null || busy !== '' || deleteBusy;
  const characters = state.bootstrap?.assets.filter(asset => asset.kind === 'character') ?? [];
  const presentIds = new Set(characters.map(character => character.id));
  const organization = normalizeCharacterOrganization(state.bootstrap?.settings.data.characterOrganization, presentIds);
  const favorites = new Set(organization.favorites);
  const activeFilter: CharacterFilter =
    filter.startsWith('tag:') && !organization.tags.includes(filter.slice(4)) ? '' : filter;
  const query = search.trim().toLocaleLowerCase();
  const visible = filterAndSortCharacters(characters, {
    organization,
    sessions: state.bootstrap?.sessions,
    filter: activeFilter,
    query,
    sort,
  });
  const picked = characters.filter(character => selected.has(character.id));
  const allPickedStarred = picked.length > 0 && picked.every(character => favorites.has(character.id));
  const untaggedCount = characters.filter(character => (organization.characterTags[character.id]?.length ?? 0) === 0).length;
  const taggingTargets = taggingIds ? characters.filter(character => taggingIds.includes(character.id)) : [];
  const isFiltered = query !== '' || activeFilter !== '';
  const embeddedBook =
    deleting && deleting.data.data && typeof deleting.data.data === 'object' && !Array.isArray(deleting.data.data)
      ? deleting.data.data.character_book
      : undefined;
  const hasImportedWorldbooks = Boolean(
    deleting &&
    ((deleting.bindings.importedWorldbookIds ?? []).length > 0 ||
      (embeddedBook && deleting.bindings.primaryWorldbookId)),
  );
  function setSort(next: CharacterSort) {
    setSortState(next);
    try {
      window.localStorage.setItem(CHARACTER_SORT_STORAGE_KEY, next);
    } catch {
      /* Storage may be unavailable in restricted contexts. */
    }
  }
  function mutateOrganization(
    transform: (current: CharacterOrganization) => CharacterOrganization,
    onSaved?: (next: CharacterOrganization) => void,
  ): Promise<void> {
    const run = orgQueue.current.then(async () => {
      const saveAttempt = async (retryOnConflict: boolean): Promise<void> => {
        const latest = controller.snapshot().bootstrap;
        if (!latest) return;
        const current = normalizeCharacterOrganization(latest.settings.data.characterOrganization);
        const nextOrg = transform(current);
        try {
          const saved = await rpc('saveSettings', {
            expectedRevision: latest.settings.revision,
            expectedContentHash: latest.settings.contentHash,
            settings: { ...latest.settings.data, characterOrganization: nextOrg },
          });
          const refreshed = controller.snapshot().bootstrap;
          if (refreshed) controller.update({ bootstrap: { ...refreshed, settings: saved } });
          onSaved?.(nextOrg);
        } catch (error) {
          if (retryOnConflict && error instanceof ApiFailure && error.detail.code === 'revision-conflict') {
            await controller.load();
            return saveAttempt(false);
          }
          throw error;
        }
      };
      setOrgBusy(true);
      try {
        await saveAttempt(true);
      } finally {
        setOrgBusy(false);
      }
    });
    orgQueue.current = run.catch(() => {});
    return run;
  }
  function toggleFavorite(ids: readonly string[], starred: boolean) {
    if (ids.length === 0 || locked) return;
    void mutateOrganization(current => toggleCharacterFavorites(current, ids, starred)).catch(error =>
      controller.fail(error),
    );
  }
  function start(character: AssetSummary) {
    if (creating.current || operation.current || deleteInFlight.current) return;
    creating.current = true;
    setOpening(character);
  }
  function beginOperation(key: string, label: string) {
    if (operation.current || creating.current || deleteInFlight.current) return false;
    operation.current = true;
    setBusy(key);
    setBusyLabel(label);
    return true;
  }
  function finishOperation() {
    operation.current = false;
    setBusy('');
    setBusyLabel('');
  }
  async function importCharacter(file: File) {
    if (!beginOperation('import', '正在导入角色卡…')) return;
    try {
      await importFile(
        { kind: 'character', format: file.name.toLowerCase().endsWith('.png') ? 'png' : 'json', filename: file.name },
        file,
      );
      await controller.load();
      setToast({ id: Date.now(), text: `已导入「${file.name.replace(/\.[^.]*$/, '')}」` });
    } catch (error) {
      controller.fail(error);
    } finally {
      finishOperation();
    }
  }
  function openEditor(character: AssetSummary | null) {
    if (operation.current || creating.current || deleteInFlight.current) return;
    setMenu(null);
    setEditing(current => current ?? { character });
  }
  async function act(action: string, character: AssetSummary) {
    if (action === 'favorite') {
      setMenu(null);
      toggleFavorite([character.id], !favorites.has(character.id));
      return;
    }
    if (action === 'tags') {
      setMenu(null);
      setTaggingIds([character.id]);
      return;
    }
    if (action === 'edit') {
      openEditor(character);
      return;
    }
    const label = action === 'duplicate' ? '正在复制角色…'
      : action === 'json' || action === 'png' ? '正在导出角色…' : '正在读取待删除角色…';
    if (!beginOperation(character.id, label)) return;
    setMenu(null);
    try {
      if (action === 'json' || action === 'png') await download([character], action);
      else if (action === 'duplicate') {
        await rpc('duplicateAsset', { kind: 'character', id: character.id });
        await controller.load();
      } else {
        const asset = await rpc('getAsset', { kind: 'character', id: character.id });
        setDeleteChats(false);
        setDeleteImportedWorldbooks(false);
        setDeleteError('');
        setDeleting(asset);
      }
    } catch (error) {
      controller.fail(error);
    } finally {
      finishOperation();
    }
  }
  function toggle(id: string, on: boolean) {
    setSelected(old => {
      const next = new Set(old);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }
  async function duplicateSelected() {
    if (!picked.length || !beginOperation('many', '正在复制所选角色…')) return [];
    const failed: string[] = [],
      remaining = new Set(picked.map(character => character.id));
    try {
      for (const character of picked) {
        try {
          await rpc('duplicateAsset', { kind: 'character', id: character.id });
          remaining.delete(character.id);
        } catch {
          failed.push(character.name);
        }
      }
      await controller.load();
    } finally {
      finishOperation();
      setSelected(remaining);
      setManaging(failed.length > 0);
    }
    return failed;
  }
  async function exportSelected(format: 'json' | 'png') {
    if (!picked.length || !beginOperation(`export-${format}`, '正在导出所选角色…')) return;
    try {
      await download(picked, format, true);
    } catch (error) {
      controller.fail(error);
    } finally {
      finishOperation();
    }
  }
  return (
    <PageShell className="airp-landing">
      <PageHeader title="角色库" description="选一个角色开始新的故事，管理你的角色卡与人设。" />
      <PageToolbar
        search={<PageSearch disabled={locked} label="搜索角色" placeholder="搜索角色名称" value={search} onChange={setSearch} />}
        actions={
          <>
            <Button variant="outline" disabled={locked} onClick={() => setPersonas(true)}>
              管理人设
            </Button>
            <input
              hidden
              ref={file}
              type="file"
              accept=".png,.json"
              onChange={event => {
                const picked = event.target.files?.[0] ?? null;
                event.target.value = '';
                if (picked) void importCharacter(picked);
              }}
            />
            {managing ? (
              <Button
                variant="outline"
                disabled={locked}
                onClick={() => {
                  setManaging(false);
                  setSelected(new Set());
                }}
              >
                完成管理
              </Button>
            ) : (
              <>
                {characters.length > 1 && (
                  <Button
                    variant="outline"
                    icon={<IconChecklistOutlineRegular size={16} />}
                    disabled={!state.bootstrap || locked}
                    onClick={() => setManaging(true)}
                  >
                    批量管理
                  </Button>
                )}
                <Button
                  variant="outline"
                  icon={busy === 'import' ? <StateDot state="ongoing" size={16} /> : <IconPlusOutlineRegular size={16} />}
                  disabled={!state.bootstrap || locked}
                  onClick={() => file.current?.click()}
                >
                  {busy === 'import' ? '导入中…' : '导入角色卡'}
                </Button>
                <Button
                  variant="primary"
                  icon={<IconPlusOutlineRegular size={16} />}
                  disabled={!state.bootstrap || locked}
                  onClick={() => openEditor(null)}
                >
                  新建角色
                </Button>
              </>
            )}
          </>
        }
        status={state.bootstrap ? (isFiltered ? `找到 ${visible.length} / ${characters.length} 个角色` : `${characters.length} 个角色`) : undefined}
      />
      {state.bootstrap && (characters.length > 0 || organization.tags.length > 0) && (
        <CharacterOrgBar
          organization={organization}
          filter={activeFilter}
          sort={sort}
          disabled={locked}
          favoriteCount={favorites.size}
          untaggedCount={untaggedCount}
          onFilter={setFilter}
          onSort={setSort}
          onManageTags={() => setManagingTags(true)}
        />
      )}
      <div className="airp-page-body">
        <Collapsible open={managing}>
          <div className="airp-batch" role="region" aria-label="批量操作">
            <Checkbox
              label={`全选本页（${visible.length}）`}
              checked={visible.length > 0 && visible.every(character => selected.has(character.id))}
              disabled={locked}
              onChange={next => setSelected(next ? new Set(visible.map(character => character.id)) : new Set())}
            />
            <span className="airp-batch-count" role="status">
              已选 {picked.length} 个角色
            </span>
            <div className="airp-batch-actions">
              <Button
                size="sm"
                variant="outline"
                disabled={picked.length === 0 || locked || orgBusy}
                icon={<StarIcon filled={allPickedStarred} size={14} />}
                onClick={() => toggleFavorite(picked.map(character => character.id), !allPickedStarred)}
              >
                {allPickedStarred ? '取消收藏' : '收藏'}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={picked.length === 0 || locked || orgBusy}
                onClick={() => setTaggingIds(picked.map(character => character.id))}
              >
                标签
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={picked.length === 0 || locked}
                icon={busy === 'many' ? <StateDot state="ongoing" size={14} /> : undefined}
                onClick={() =>
                  void duplicateSelected().then(failed => {
                    if (failed.length) controller.fail(new Error(`以下角色未能复制：${failed.join('、')}`));
                  })
                }
              >
                {busy === 'many' ? '复制中…' : '复制'}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={picked.length === 0 || locked}
                icon={busy === 'export-json' ? <StateDot state="ongoing" size={14} /> : undefined}
                onClick={() => void exportSelected('json')}
              >
                {busy === 'export-json' ? '导出中…' : '导出 JSON'}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={picked.length === 0 || locked}
                icon={busy === 'export-png' ? <StateDot state="ongoing" size={14} /> : undefined}
                onClick={() => void exportSelected('png')}
              >
                {busy === 'export-png' ? '导出中…' : '导出角色卡包'}
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="airp-danger-action"
                disabled={picked.length === 0 || locked}
                onClick={() => {
                  setDeleteChats(false);
                  setDeleteImportedWorldbooks(false);
                  setBatchDelete(true);
                  setDeleteError('');
                }}
              >
                删除
              </Button>
            </div>
          </div>
        </Collapsible>
        <FailureNotice
          error={state.error}
          text="操作未能完成，请重试。"
          clear={() => controller.update({ error: '' })}
          reload={() => {
            void controller.load();
          }}
        />
        {toast && <Toast key={toast.id} tone="success" text={toast.text} onDone={() => setToast(null)} />}
        {!state.bootstrap ? (
          !state.error && <LoadingSkeleton variant="cards" rows={6} label="正在加载角色" />
        ) : visible.length > 0 ? (
          <AnimatedRows
            className="airp-character-picker"
            role="list"
            label="角色列表"
            rowKeys={visible.map(character => character.id)}
            ready
            resetKey={`${query}|${activeFilter}|${sort}`}
          >
            {visible.map(character => {
              const starred = favorites.has(character.id);
              const tags = organization.characterTags[character.id] ?? [];
              return (
                <div className="airp-character-item" role="listitem" data-row-key={character.id} key={character.id}>
                  <button
                    className="airp-character-card"
                    data-selected={managing && selected.has(character.id) ? '' : undefined}
                    data-opening={opening?.id === character.id ? '' : undefined}
                    aria-busy={busy === character.id}
                    disabled={locked}
                    aria-pressed={managing ? selected.has(character.id) : undefined}
                    aria-label={
                      managing
                        ? `${selected.has(character.id) ? '取消选择' : '选择'} ${character.name}`
                        : `与${character.name}开始聊天`
                    }
                    onClick={() =>
                      managing ? toggle(character.id, !selected.has(character.id)) : start(character)
                    }
                  >
                    <CharacterCover key={`${character.id}:${character.revision}`} character={character} />
                    {managing && (
                      <span className="airp-card-check" aria-hidden="true">
                        {selected.has(character.id) && <IconCheckOutlineRegular size={14} />}
                      </span>
                    )}
                    <span className="airp-character-caption">
                      <strong>{character.name}</strong>
                      {tags.length > 0 && (
                        <span className="airp-character-tags" aria-label={`标签：${tags.join('、')}`}>
                          {tags.slice(0, 3).map(tag => (
                            <span key={tag} className="airp-character-tag">
                              {tag}
                            </span>
                          ))}
                          {tags.length > 3 && <span className="airp-character-tag">+{tags.length - 3}</span>}
                        </span>
                      )}
                      <span className="airp-character-action">
                        {managing
                          ? selected.has(character.id)
                            ? '已选择'
                            : '点击选择'
                          : '开始聊天'}
                        {!managing && <IconNewChatOutlineRegular size={16} />}
                      </span>
                    </span>
                  </button>
                  {!managing && (
                    <button
                      type="button"
                      className="airp-character-star"
                      data-starred={starred ? 'true' : undefined}
                      aria-pressed={starred}
                      aria-label={starred ? `取消收藏 ${character.name}` : `收藏 ${character.name}`}
                      disabled={locked || orgBusy}
                      onClick={() => toggleFavorite([character.id], !starred)}
                    >
                      <StarIcon filled={starred} size={14} />
                    </button>
                  )}
                  {!managing && (
                    <Menu
                      className="airp-character-more"
                      portal
                      align="end"
                      open={menu === character.id}
                      onClose={() => setMenu(null)}
                      anchor={
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`${character.name}：${busy === character.id ? busyLabel : '编辑、导出或删除'}`}
                          aria-busy={busy === character.id}
                          disabled={locked}
                          icon={busy === character.id ? <StateDot state="ongoing" size={16} /> : <IconEllipsisOutlineRegular size={16} />}
                          onClick={() => setMenu(menu === character.id ? null : character.id)}
                        />
                      }
                      items={[
                        { id: 'favorite', label: starred ? '取消收藏' : '收藏', icon: <StarIcon filled={starred} size={15} /> },
                        { id: 'tags', label: '设置标签…', icon: <IconPlusOutlineRegular size={15} /> },
                        { type: 'separator', id: 'org-end' },
                        { id: 'edit', label: '编辑角色', icon: <IconEditOutlineRegular size={16} /> },
                        { id: 'duplicate', label: '创建副本', icon: <IconCopyOutlineRegular size={16} /> },
                        { id: 'json', label: '导出 JSON' },
                        { id: 'png', label: '导出角色卡 (PNG)' },
                        { type: 'separator', id: 'actions-end' },
                        { id: 'delete', label: '删除', danger: true },
                      ]}
                      onSelect={action => void act(action, character)}
                    />
                  )}
                </div>
              );
            })}
          </AnimatedRows>
        ) : (
          <PageEmpty
            title={isFiltered ? '没有找到匹配的角色' : '添加你的第一个角色'}
            description={
              isFiltered
                ? '换个关键词或筛选条件，或清空筛选查看全部角色。'
                : '用右上角的「导入角色卡」导入 PNG / JSON，或用「新建角色」从空白开始写。'
            }
            actions={
              isFiltered ? (
                <Button
                  variant="outline"
                  onClick={() => {
                    setSearch('');
                    setFilter('');
                  }}
                >
                  清空筛选
                </Button>
              ) : undefined
            }
          />
        )}
        {opening && (
          <OpeningPicker character={opening} controller={controller} close={() => {
            creating.current = false;
            setOpening(null);
          }} />
        )}
        {personas && <PersonaManager controller={resources} close={() => setPersonas(false)} />}
        {editing && (
          <CharacterEditor
            key={editing.character?.id ?? 'new'}
            {...(editing.character ? { character: editing.character } : { asset: null })}
            close={() => setEditing(null)}
            saved={() => controller.load()}
          />
        )}
        {taggingIds !== null && taggingTargets.length > 0 && (
          <CharacterTagAssignModal
            targets={taggingTargets}
            organization={organization}
            busy={orgBusy}
            onToggleTag={(tag, add) =>
              mutateOrganization(current =>
                updateCharacterTags(
                  current,
                  taggingTargets.map(target => target.id),
                  add ? { add: [tag] } : { remove: [tag] },
                ),
              )
            }
            onCreateAndAdd={name =>
              mutateOrganization(current => {
                const { organization: next, tag } = createCharacterTag(current, name);
                return updateCharacterTags(
                  next,
                  taggingTargets.map(target => target.id),
                  { add: [tag] },
                );
              })
            }
            onOpenManager={() => {
              setTaggingIds(null);
              setManagingTags(true);
            }}
            onClose={() => setTaggingIds(null)}
          />
        )}
        {managingTags && (
          <CharacterTagManagerModal
            organization={organization}
            busy={orgBusy}
            onCreate={name => mutateOrganization(current => createCharacterTag(current, name).organization)}
            onRename={(oldTag, newName) =>
              mutateOrganization(
                current => renameCharacterTag(current, oldTag, newName),
                () => {
                  setFilter(current => (current === `tag:${oldTag}` ? `tag:${newName}` : current));
                },
              )
            }
            onDelete={tag =>
              mutateOrganization(
                current => deleteCharacterTag(current, tag),
                () => {
                  setFilter(current => (current === `tag:${tag}` ? '' : current));
                },
              )
            }
            onClose={() => setManagingTags(false)}
          />
        )}
        {(batchDelete || deleting) && (
          <Modal
            open
            tone="warning"
            title={batchDelete ? `删除所选的 ${picked.length} 个角色？` : `删除「${deleting!.name}」？`}
            closeLabel="关闭"
            onClose={() => {
              if (deleteInFlight.current) return;
              setBatchDelete(false);
              setDeleting(null);
              setDeleteError('');
            }}
            className="airp-modal airp-modal-sm"
            contentClassName="airp-modal-content"
            footer={
              <>
                <Button
                  variant="ghost"
                  disabled={deleteBusy}
                  onClick={() => {
                    setBatchDelete(false);
                    setDeleting(null);
                    setDeleteError('');
                  }}
                >
                  取消
                </Button>
                <Button
                  variant="primary"
                  className="airp-danger-action"
                  disabled={deleteBusy}
                  icon={deleteBusy ? <StateDot state="ongoing" size={14} /> : undefined}
                  onClick={() =>
                    void (async () => {
                      if (deleteInFlight.current) return;
                      deleteInFlight.current = true;
                      setDeleteBusy(true);
                      setDeleteError('');
                      try {
                        if (batchDelete) {
                          const failed: string[] = [],
                            remaining = new Set(picked.map(character => character.id));
                          let removed = 0;
                          for (const character of picked) {
                            try {
                              const asset = await rpc('getAsset', { kind: 'character', id: character.id });
                              await rpc('deleteAsset', {
                                kind: 'character',
                                id: character.id,
                                expectedRevision: asset.revision,
                                deleteChats,
                                deleteImportedWorldbooks,
                              });
                              removed++;
                              remaining.delete(character.id);
                            } catch {
                              failed.push(character.name);
                            }
                          }
                          await controller.load();
                          setBatchDelete(false);
                          setSelected(remaining);
                          if (failed.length) {
                            controller.fail(
                              new Error(`已删除 ${removed} 个，${failed.length} 个未能删除：${failed.join('、')}`),
                            );
                          } else if (removed > 0) {
                            setToast({ id: Date.now(), text: `已删除 ${removed} 个角色` });
                          }
                        } else if (deleting) {
                          await rpc('deleteAsset', {
                            kind: 'character',
                            id: deleting.id,
                            expectedRevision: deleting.revision,
                            deleteChats,
                            deleteImportedWorldbooks,
                          });
                          const removedName = deleting.name;
                          await controller.load();
                          setDeleting(null);
                          setToast({ id: Date.now(), text: `已删除「${removedName}」` });
                        }
                      } catch (reason) {
                        setDeleteError(formatUserError(reason, '删除未能完成，请重试。').message);
                      } finally {
                        deleteInFlight.current = false;
                        setDeleteBusy(false);
                      }
                    })()
                  }
                >
                  {deleteBusy ? '删除中…' : '删除'}
                </Button>
              </>
            }
          >
            {deleteError && <NoticeBar tone="error" message={deleteError} />}
            <p className="airp-confirm-note">
              {batchDelete
                ? `将移除这 ${picked.length} 个角色，未删除的聊天仍会保留。`
                : '删除后无法恢复，未删除的聊天仍会保留。'}
            </p>
            <Checkbox
              label={batchDelete ? '同时删除关联聊天记录' : '同时删除该角色的聊天记录'}
              checked={deleteChats}
              disabled={deleteBusy}
              onChange={setDeleteChats}
            />
            <Collapsible open={deleteChats}>
              <p className="airp-field-hint">关联聊天与记录将删除，原有聊天记录将移至归档。</p>
            </Collapsible>
            {(batchDelete || hasImportedWorldbooks) && (
              <>
                <Checkbox
                  label="同时删除随角色卡导入的世界书"
                  checked={deleteImportedWorldbooks}
                  disabled={deleteBusy}
                  onChange={setDeleteImportedWorldbooks}
                />
                <Collapsible open={deleteImportedWorldbooks}>
                  <p className="airp-field-hint">仅删除未被其他角色或全局设置使用的世界书。</p>
                </Collapsible>
              </>
            )}
          </Modal>
        )}
      </div>
    </PageShell>
  );
}

function CharacterCover({ character }: { character: AssetSummary }) {
  const [failed, setFailed] = useState(false),
    [loaded, setLoaded] = useState(false);
  const image = useRef<HTMLImageElement>(null);
  const coverUrl = `${API_PATHS.asset}?id=${character.id}&revision=${character.revision}&thumbnail=`;
  useLayoutEffect(() => {
    if (!image.current?.complete) return;
    if (image.current.naturalWidth > 0) setLoaded(true);
    else setFailed(true);
  }, []);
  return (
    <span className="airp-character-cover" data-tone={(character.name.codePointAt(0) ?? 0) % 3} aria-hidden="true">
      {character.hasImage && !failed ? (
        <img
          ref={image}
          data-loaded={loaded ? '' : undefined}
          alt=""
          loading="lazy"
          decoding="async"
          sizes="auto, (max-width: 400px) 100vw, 400px"
          srcSet={COVER_THUMBNAIL_SIZES.map(size => `${coverUrl}${size} ${size}w`).join(', ')}
          src={`${coverUrl}${COVER_THUMBNAIL_SIZES[0]}`}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
        />
      ) : null}
      <span className="airp-character-monogram">{Array.from(character.name)[0]}</span>
    </span>
  );
}

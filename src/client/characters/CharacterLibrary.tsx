import { useRef, useState, useSyncExternalStore } from 'react';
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
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client';
import type { Controller } from '../core/controller.js';
import type { Asset, AssetSummary } from '../../shared/core/model.js';
import { rpc, importFile } from '../core/api.js';
import { CharacterEditor } from './CharacterEditor.js';
import type { ResourceController } from '../resources/resource-controller.js';
import { PersonaManager } from './PersonaManager.js';
import { FailureNotice } from '../ui/Notice.js';
import { PageEmpty, PageHeader, PageSearch, PageShell, PageToolbar } from '../ui/PageLayout.js';
import { Collapsible } from '../ui/Collapsible.js';
import { LoadingSkeleton } from '../ui/LoadingSkeleton.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { formatUserError } from '../ui/error-copy.js';
export const landingId = 'dsh-airp:characters' as MainPanelId;

function download(selection: string | readonly string[], format: 'json' | 'png') {
  const link = document.createElement('a');
  link.href =
    typeof selection === 'string'
      ? `api/airp/export?kind=character&id=${selection}&format=${format}`
      : `api/airp/export-many?format=${format}&ids=${selection.join(',')}`;
  if (typeof selection === 'string') link.download = '';
  document.body.append(link);
  link.click();
  link.remove();
}

export function AirpLanding({ controller, resources }: { controller: Controller; resources: ResourceController }) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const [personas, setPersonas] = useState(false);
  const [search, setSearch] = useState('');
  const [opening, setOpening] = useState<string | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ asset: Asset | null } | null>(null);
  const [deleting, setDeleting] = useState<Asset | null>(null);
  const [deleteError, setDeleteError] = useState(''),
    [deleteBusy, setDeleteBusy] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [managing, setManaging] = useState(false);
  const [busy, setBusy] = useState('');
  const [batchDelete, setBatchDelete] = useState(false);
  const [deleteChats, setDeleteChats] = useState(false);
  const [deleteImportedWorldbooks, setDeleteImportedWorldbooks] = useState(false);
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
  const creating = useRef(false),
    file = useRef<HTMLInputElement>(null);
  const characters = state.bootstrap?.assets.filter(asset => asset.kind === 'character') ?? [];
  const query = search.trim().toLocaleLowerCase();
  const visible = characters.filter(character => character.name.toLocaleLowerCase().includes(query));
  const picked = characters.filter(character => selected.has(character.id));
  const embeddedBook =
    deleting && deleting.data.data && typeof deleting.data.data === 'object' && !Array.isArray(deleting.data.data)
      ? deleting.data.data.character_book
      : undefined;
  const hasImportedWorldbooks = Boolean(
    deleting &&
    ((deleting.bindings.importedWorldbookIds ?? []).length > 0 ||
      (embeddedBook && deleting.bindings.primaryWorldbookId)),
  );
  async function start(characterId: string) {
    if (creating.current) return;
    creating.current = true;
    setOpening(characterId);
    try {
      await controller.create(characterId);
    } catch (error) {
      controller.fail(error);
    } finally {
      creating.current = false;
      setOpening(null);
    }
  }
  async function importCharacter(file: File) {
    setBusy('import');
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
      setBusy('');
    }
  }
  async function act(action: string, character: AssetSummary) {
    setMenu(null);
    if (action === 'json' || action === 'png') {
      download(character.id, action);
      return;
    }
    if (action === 'duplicate') {
      setBusy(character.id);
      try {
        await rpc('duplicateAsset', { kind: 'character', id: character.id });
        await controller.load();
      } catch (error) {
        controller.fail(error);
      } finally {
        setBusy('');
      }
      return;
    }
    try {
      const asset = await rpc('getAsset', { kind: 'character', id: character.id });
      if (action === 'edit') setEditing({ asset });
      else {
        setDeleteChats(false);
        setDeleteImportedWorldbooks(false);
        setDeleting(asset);
      }
    } catch (error) {
      controller.fail(error);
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
    setBusy('many');
    const failed: string[] = [];
    try {
      for (const character of picked) {
        try {
          await rpc('duplicateAsset', { kind: 'character', id: character.id });
        } catch {
          failed.push(character.name);
        }
      }
      await controller.load();
    } finally {
      setBusy('');
      setSelected(new Set());
      setManaging(false);
    }
    return failed;
  }
  return (
    <PageShell className="airp-landing">
      <PageHeader title="角色库" description="选一个角色开始新的故事，管理你的角色卡与人设。" />
      <PageToolbar
        search={<PageSearch label="搜索角色" placeholder="搜索角色名称" value={search} onChange={setSearch} />}
        actions={
          <>
            <Button variant="outline" onClick={() => setPersonas(true)}>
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
                disabled={busy !== ''}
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
                    disabled={!state.bootstrap || busy !== ''}
                    onClick={() => setManaging(true)}
                  >
                    批量管理
                  </Button>
                )}
                <Button
                  variant="outline"
                  icon={<IconPlusOutlineRegular size={16} />}
                  disabled={!state.bootstrap}
                  onClick={() => file.current?.click()}
                >
                  导入角色卡
                </Button>
                <Button
                  variant="primary"
                  icon={<IconPlusOutlineRegular size={16} />}
                  disabled={!state.bootstrap}
                  onClick={() => setEditing({ asset: null })}
                >
                  新建角色
                </Button>
              </>
            )}
          </>
        }
        status={state.bootstrap ? (query ? `找到 ${visible.length} 个角色` : `${characters.length} 个角色`) : undefined}
      />
      <div className="airp-page-body">
        <Collapsible open={managing}>
          <div className="airp-batch" role="region" aria-label="批量操作">
            <Checkbox
              label={`全选本页（${visible.length}）`}
              checked={visible.length > 0 && visible.every(character => selected.has(character.id))}
              disabled={busy !== ''}
              onChange={next => setSelected(next ? new Set(visible.map(character => character.id)) : new Set())}
            />
            <span className="airp-batch-count" role="status">
              已选 {picked.length} 个角色
            </span>
            <div className="airp-batch-actions">
              <Button
                size="sm"
                variant="outline"
                disabled={picked.length === 0 || busy !== ''}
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
                disabled={picked.length === 0 || busy !== ''}
                onClick={() =>
                  download(
                    picked.map(character => character.id),
                    'json',
                  )
                }
              >
                导出 JSON
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={picked.length === 0 || busy !== ''}
                onClick={() =>
                  download(
                    picked.map(character => character.id),
                    'png',
                  )
                }
              >
                导出角色卡包
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="airp-danger-action"
                disabled={picked.length === 0 || busy !== ''}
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
            resetKey={query}
          >
            {visible.map(character => (
              <div className="airp-character-item" role="listitem" data-row-key={character.id} key={character.id}>
                <button
                  className="airp-character-card"
                  data-selected={managing && selected.has(character.id) ? '' : undefined}
                  disabled={opening !== null}
                  aria-pressed={managing ? selected.has(character.id) : undefined}
                  aria-label={
                    managing
                      ? `${selected.has(character.id) ? '取消选择' : '选择'} ${character.name}`
                      : `与${character.name}开始聊天`
                  }
                  onClick={() =>
                    managing ? toggle(character.id, !selected.has(character.id)) : void start(character.id)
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
                    <span className="airp-character-action">
                      {opening === character.id
                        ? '正在打开…'
                        : managing
                          ? selected.has(character.id)
                            ? '已选择'
                            : '点击选择'
                          : '开始聊天'}
                      {!managing && <IconNewChatOutlineRegular size={16} />}
                    </span>
                  </span>
                </button>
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
                        aria-label={`${character.name}：编辑、导出或删除`}
                        icon={<IconEllipsisOutlineRegular size={16} />}
                        onClick={() => setMenu(menu === character.id ? null : character.id)}
                      />
                    }
                    items={[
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
            ))}
          </AnimatedRows>
        ) : (
          <PageEmpty
            title={query ? '没有找到匹配的角色' : '添加你的第一个角色'}
            description={
              query
                ? '换个名字搜索，或清空搜索查看全部角色。'
                : '用右上角的「导入角色卡」导入 PNG / JSON，或用「新建角色」从空白开始写。'
            }
            actions={
              query ? (
                <Button variant="outline" onClick={() => setSearch('')}>
                  清空搜索
                </Button>
              ) : undefined
            }
          />
        )}
        {personas && <PersonaManager controller={resources} close={() => setPersonas(false)} />}
        {editing && (
          <CharacterEditor asset={editing.asset} close={() => setEditing(null)} saved={() => controller.load()} />
        )}
        {(batchDelete || deleting) && (
          <Modal
            open
            tone="warning"
            title={batchDelete ? `删除所选的 ${picked.length} 个角色？` : `删除「${deleting!.name}」？`}
            closeLabel="关闭"
            onClose={() => {
              if (deleteBusy) return;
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
                  onClick={() =>
                    void (async () => {
                      setDeleteBusy(true);
                      setDeleteError('');
                      try {
                        if (batchDelete) {
                          const failed: string[] = [];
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
                            } catch {
                              failed.push(character.name);
                            }
                          }
                          setBatchDelete(false);
                          setSelected(new Set());
                          await controller.load();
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
                          setDeleting(null);
                          await controller.load();
                          setToast({ id: Date.now(), text: `已删除「${removedName}」` });
                        }
                      } catch (reason) {
                        setDeleteError(formatUserError(reason, '删除未能完成，请重试。').message);
                      } finally {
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
  const [failed, setFailed] = useState(false);
  return (
    <span className="airp-character-cover" data-tone={(character.name.codePointAt(0) ?? 0) % 3} aria-hidden="true">
      {character.hasImage && !failed ? (
        <img
          src={`api/airp/asset?id=${character.id}&revision=${character.revision}`}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="airp-character-monogram">{Array.from(character.name)[0]}</span>
      )}
    </span>
  );
}

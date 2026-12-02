import { useState } from 'react';
import {
  Button,
  IconCheckOutlineRegular,
  IconEditOutlineRegular,
  IconPlusOutlineRegular,
  IconTrashOutlineRegular,
  Input,
  Modal,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { AssetSummary, CharacterOrganization } from '../../shared/core/model.js';
import {
  CHARACTER_SORT_OPTIONS,
  CHARACTER_TAG_MAX_LENGTH,
  batchTagState,
  cleanTagName,
  type CharacterFilter,
  type CharacterSort,
} from '../../shared/resources/character-organization.js';
import { SelectMenu } from '../ui/SelectMenu.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { formatUserError } from '../ui/error-copy.js';

export function StarIcon({ filled, size = 14 }: { filled: boolean; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={filled ? 1 : 1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 1.9l1.85 3.76 4.15.6-3 2.93.71 4.13L8 11.37l-3.71 1.95.71-4.13-3-2.93 4.15-.6L8 1.9z" />
    </svg>
  );
}

export function CharacterOrgBar({
  organization,
  filter,
  sort,
  disabled,
  favoriteCount,
  untaggedCount,
  onFilter,
  onSort,
  onManageTags,
}: {
  organization: CharacterOrganization;
  filter: CharacterFilter;
  sort: CharacterSort;
  disabled: boolean;
  favoriteCount: number;
  untaggedCount: number;
  onFilter: (next: CharacterFilter) => void;
  onSort: (next: CharacterSort) => void;
  onManageTags: () => void;
}) {
  return (
    <div className="airp-character-org-bar" role="region" aria-label="筛选与排序">
      <div className="airp-character-filters" role="group" aria-label="角色筛选">
        <button
          type="button"
          className="airp-filter-chip"
          aria-pressed={filter === ''}
          disabled={disabled}
          onClick={() => onFilter('')}
        >
          全部
        </button>
        <button
          type="button"
          className="airp-filter-chip"
          aria-pressed={filter === 'favorites'}
          disabled={disabled}
          onClick={() => onFilter(filter === 'favorites' ? '' : 'favorites')}
        >
          <StarIcon filled={filter === 'favorites' || favoriteCount > 0} size={13} />
          <span>收藏</span>
          {favoriteCount > 0 && <span className="airp-filter-chip-count">{favoriteCount}</span>}
        </button>
        {organization.tags.length > 0 && (
          <button
            type="button"
            className="airp-filter-chip"
            aria-pressed={filter === 'untagged'}
            disabled={disabled}
            onClick={() => onFilter(filter === 'untagged' ? '' : 'untagged')}
          >
            <span>未打标签</span>
            {untaggedCount > 0 && <span className="airp-filter-chip-count">{untaggedCount}</span>}
          </button>
        )}
        {organization.tags.map(tag => {
          const active = filter === `tag:${tag}`;
          return (
            <button
              key={tag}
              type="button"
              className="airp-filter-chip"
              aria-pressed={active}
              disabled={disabled}
              onClick={() => onFilter(active ? '' : `tag:${tag}`)}
            >
              <span># {tag}</span>
            </button>
          );
        })}
        <button
          type="button"
          className="airp-filter-chip airp-filter-chip-manage"
          disabled={disabled}
          onClick={onManageTags}
        >
          <IconPlusOutlineRegular size={13} />
          <span>{organization.tags.length > 0 ? '管理标签' : '新建标签'}</span>
        </button>
      </div>
      <div className="airp-character-sort">
        <SelectMenu
          ariaLabel="角色排序"
          value={sort}
          options={CHARACTER_SORT_OPTIONS}
          disabled={disabled}
          align="end"
          onChange={value => onSort(value as CharacterSort)}
        />
      </div>
    </div>
  );
}

export function CharacterTagAssignModal({
  targets,
  organization,
  busy,
  onToggleTag,
  onCreateAndAdd,
  onOpenManager,
  onClose,
}: {
  targets: readonly AssetSummary[];
  organization: CharacterOrganization;
  busy: boolean;
  onToggleTag: (tag: string, add: boolean) => Promise<void>;
  onCreateAndAdd: (name: string) => Promise<void>;
  onOpenManager: () => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const ids = targets.map(target => target.id);
  const title = targets.length === 1 ? `设置「${targets[0].name}」的标签` : `为所选的 ${targets.length} 个角色设置标签`;

  async function addNewTag() {
    const cleaned = cleanTagName(draft);
    if (!cleaned || busy) return;
    setError('');
    try {
      await onCreateAndAdd(cleaned);
      setDraft('');
    } catch (reason) {
      setError(formatUserError(reason, '未能添加标签，请重试。').message);
    }
  }

  return (
    <Modal
      open
      title={title}
      closeLabel="关闭"
      onClose={onClose}
      className="airp-modal airp-modal-sm"
      contentClassName="airp-modal-content"
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onOpenManager}>
            管理全部标签
          </Button>
          <Button variant="primary" disabled={busy} onClick={onClose}>
            完成
          </Button>
        </>
      }
    >
      <div className="airp-tag-modal">
        {error && <NoticeBar tone="error" message={error} onDismiss={() => setError('')} />}
        <div className="airp-tag-create-row">
          <Input
            aria-label="新建标签"
            placeholder="输入新标签名，回车直接添加"
            value={draft}
            maxLength={CHARACTER_TAG_MAX_LENGTH}
            disabled={busy}
            onChange={event => setDraft(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && draft.trim()) {
                event.preventDefault();
                void addNewTag();
              }
            }}
          />
          <Button variant="outline" size="sm" disabled={busy || !draft.trim()} onClick={() => void addNewTag()}>
            添加
          </Button>
        </div>
        {organization.tags.length > 0 ? (
          <div className="airp-tag-checklist" role="group" aria-label="标签列表">
            {organization.tags.map(tag => {
              const state = batchTagState(organization, ids, tag);
              return (
                <button
                  key={tag}
                  type="button"
                  role="checkbox"
                  aria-checked={state === 'mixed' ? 'mixed' : state}
                  className="airp-tag-check-row"
                  disabled={busy}
                  onClick={() => {
                    setError('');
                    void onToggleTag(tag, state !== true).catch(reason =>
                      setError(formatUserError(reason, '未能更新标签，请重试。').message),
                    );
                  }}
                >
                  <span className="airp-tag-check-box" data-state={String(state)} aria-hidden="true">
                    {state === true ? <IconCheckOutlineRegular size={12} /> : state === 'mixed' ? '–' : null}
                  </span>
                  <span className="airp-tag-check-name">{tag}</span>
                  {state === 'mixed' && <span className="airp-tag-check-hint">部分已选</span>}
                </button>
              );
            })}
          </div>
        ) : (
          <p className="airp-field-hint">还没有标签，在上方输入名称即可新建并应用到所选角色。</p>
        )}
      </div>
    </Modal>
  );
}

export function CharacterTagManagerModal({
  organization,
  busy,
  onCreate,
  onRename,
  onDelete,
  onClose,
}: {
  organization: CharacterOrganization;
  busy: boolean;
  onCreate: (name: string) => Promise<void>;
  onRename: (oldTag: string, newName: string) => Promise<void>;
  onDelete: (tag: string) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<{ tag: string; value: string } | null>(null);
  const [error, setError] = useState('');

  async function submitCreate() {
    const cleaned = cleanTagName(draft);
    if (!cleaned || busy) return;
    setError('');
    try {
      await onCreate(cleaned);
      setDraft('');
    } catch (reason) {
      setError(formatUserError(reason, '未能新建标签，请重试。').message);
    }
  }

  async function submitRename() {
    if (!editing || busy) return;
    const cleaned = cleanTagName(editing.value);
    if (!cleaned) {
      setError('请输入标签名称');
      return;
    }
    setError('');
    try {
      await onRename(editing.tag, cleaned);
      setEditing(null);
    } catch (reason) {
      setError(formatUserError(reason, '未能重命名标签，请重试。').message);
    }
  }

  function countFor(tag: string): number {
    let count = 0;
    for (const tags of Object.values(organization.characterTags)) {
      if (tags.includes(tag)) count++;
    }
    return count;
  }

  return (
    <Modal
      open
      title="管理标签"
      description="标签只用于整理角色库，删除标签不会删除角色卡。"
      closeLabel="关闭"
      onClose={onClose}
      className="airp-modal airp-modal-sm"
      contentClassName="airp-modal-content"
      footer={
        <Button variant="primary" disabled={busy} onClick={onClose}>
          完成
        </Button>
      }
    >
      <div className="airp-tag-modal">
        {error && <NoticeBar tone="error" message={error} onDismiss={() => setError('')} />}
        <div className="airp-tag-create-row">
          <Input
            aria-label="新建标签名称"
            placeholder="输入标签名，回车新建"
            value={draft}
            maxLength={CHARACTER_TAG_MAX_LENGTH}
            disabled={busy}
            onChange={event => setDraft(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && draft.trim()) {
                event.preventDefault();
                void submitCreate();
              }
            }}
          />
          <Button variant="outline" size="sm" disabled={busy || !draft.trim()} onClick={() => void submitCreate()}>
            新建
          </Button>
        </div>
        {organization.tags.length > 0 ? (
          <div className="airp-tag-manager-list" role="list" aria-label="全部标签">
            {organization.tags.map(tag => {
              const isEditing = editing?.tag === tag;
              const usage = countFor(tag);
              return (
                <div key={tag} className="airp-tag-manager-row" role="listitem">
                  {isEditing ? (
                    <>
                      <Input
                        aria-label={`重命名标签 ${tag}`}
                        value={editing.value}
                        maxLength={CHARACTER_TAG_MAX_LENGTH}
                        disabled={busy}
                        onChange={event => setEditing({ tag, value: event.target.value })}
                        onKeyDown={event => {
                          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                            event.preventDefault();
                            void submitRename();
                          } else if (event.key === 'Escape') {
                            setEditing(null);
                          }
                        }}
                      />
                      <Button size="sm" variant="primary" disabled={busy} onClick={() => void submitRename()}>
                        保存
                      </Button>
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(null)}>
                        取消
                      </Button>
                    </>
                  ) : (
                    <>
                      <span className="airp-tag-manager-label">
                        <span># {tag}</span>
                        <span className="airp-tag-manager-usage">{usage} 个角色</span>
                      </span>
                      <div className="airp-tag-manager-actions">
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`重命名标签：${tag}`}
                          disabled={busy}
                          icon={<IconEditOutlineRegular size={14} />}
                          onClick={() => {
                            setError('');
                            setEditing({ tag, value: tag });
                          }}
                        />
                        <Button
                          size="sm"
                          variant="ghost"
                          className="airp-danger-action"
                          aria-label={`删除标签：${tag}`}
                          disabled={busy}
                          icon={<IconTrashOutlineRegular size={14} />}
                          onClick={() => {
                            setError('');
                            void onDelete(tag).catch(reason =>
                              setError(formatUserError(reason, '未能删除标签，请重试。').message),
                            );
                          }}
                        />
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <p className="airp-field-hint">还没有标签。创建标签后，可在角色卡片菜单或批量管理中为角色分类。</p>
        )}
      </div>
    </Modal>
  );
}

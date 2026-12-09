import { useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react';
import {
  Button,
  Checkbox,
  DisclosureRow,
  IconChevronDownOutlineRegular,
  IconEditOutlineRegular,
  IconPlusOutlineRegular,
  IconRightUpOutlineRegular,
  IconSparkleRegular,
  IconTrashOutlineRegular,
  Input,
  Modal,
  StateDot,
  Switch,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type {
  CharacterAppearanceEntry,
  CharacterAppearanceFields,
  GlobalCharacterAppearanceEntry,
  ReferenceImageEntry,
} from '../../shared/images/index.js';
import { deriveAppearances } from '../../shared/images/index.js';
import { imageAssetUrl, useImageState, type AppearanceLayers, type ImageController } from './image-controller.js';
import { useConfirmDialog } from '../ui/ConfirmModal.js';
import type { Controller } from '../core/controller.js';
import { PageEmpty, PageSearch, PageToolbar } from '../ui/PageLayout.js';
import { SelectMenu } from '../ui/SelectMenu.js';
import { Collapsible } from '../ui/Collapsible.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { LoadingSkeleton } from '../ui/LoadingSkeleton.js';

export const APPEARANCE_FIELDS: ReadonlyArray<readonly [keyof CharacterAppearanceFields, string, string]> = [
  ['fandom', '身份与出处', '例如：高中生、森林精灵，或所属作品名'],
  ['sex', '性别与年龄感', '例如：少女、成年男性'],
  ['hair', '发型与发色', '例如：银白色及腰长发，空气刘海'],
  ['eyes', '眼睛特征', '例如：琥珀色眼瞳，眼尾微挑'],
  ['skin', '肤色', '例如：白皙肤色'],
  ['body', '体型特征', '例如：高挑纤细'],
  ['extra', '标志配饰与特征', '例如：左眼泪痣、银色细框眼镜'],
  ['outfit', '常穿服装', '例如：深蓝色立领风衣，白衬衫'],
];

function emptyEntry(scope: 'global' | 'session'): CharacterAppearanceEntry {
  return {
    name: '',
    fields: {},
    referenceImageIds: [],
    scope,
    ...(scope === 'global' ? { enabled: true } : {}),
    locked: scope === 'global',
    updatedAt: Date.now(),
  };
}

export interface AppearanceEditorModalProps {
  controller: ImageController;
  initial: CharacterAppearanceEntry;
  isEditingExisting: boolean;
  sessionId?: string;
  references: ReferenceImageEntry[];
  onSaved: () => Promise<void> | void;
  onClose: () => void;
}

export function AppearanceEditorModal({
  controller,
  initial,
  isEditingExisting,
  sessionId,
  references,
  onSaved,
  onClose,
}: AppearanceEditorModalProps) {
  const nameId = useId();
  const aliasId = useId();
  const [draft, setDraft] = useState<CharacterAppearanceEntry>(() => ({
    ...initial,
    fields: { ...initial.fields },
    referenceImageIds: [...(initial.referenceImageIds ?? [])],
  }));
  const [extractId, setExtractId] = useState(initial.referenceImageIds?.[0] ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = async (operation: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await operation();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title={
        isEditingExisting
          ? `编辑角色形象 · ${draft.name}`
          : draft.scope === 'global'
            ? '新建全局角色形象'
            : '新建本局角色形象'
      }
      description={
        draft.scope === 'global'
          ? '启用后，所有会话共享这套固定形象，AI 不会在剧情中擅自覆盖它。'
          : '仅在当前对话及后续分支中生效，可随剧情自动更新服装。'
      }
      closeLabel="关闭"
      onClose={() => {
        if (!busy) onClose();
      }}
      className="airp-modal airp-modal-lg"
      contentClassName="airp-modal-content"
      footer={
        <div className="airp-editor-footer">
          <span className="airp-editor-footer-status" role="status">
            {busy && (
              <>
                <StateDot state="ongoing" size={14} />
                <span>正在处理…</span>
              </>
            )}
          </span>
          <div className="airp-editor-footer-actions">
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button
              variant="primary"
              disabled={busy || !draft.name.trim()}
              onClick={() =>
                void run(async () => {
                  await controller.callRpc('image.saveAppearance', {
                    ...(draft.scope === 'session' ? { sessionId } : {}),
                    entry: {
                      ...draft,
                      name: draft.name.trim(),
                      locked: draft.scope === 'global',
                      updatedAt: Date.now(),
                    },
                  });
                  await onSaved();
                  onClose();
                })
              }
            >
              保存角色形象
            </Button>
          </div>
        </div>
      }
    >
      <div className="airp-studio-stack" data-airp-swipe-ignore="true">
        {error && <NoticeBar tone="error" message={error} onDismiss={() => setError('')} />}

        {draft.scope === 'global' && (
          <div className="airp-studio-section-box airp-studio-toggle-row">
            <div className="airp-studio-toggle-text">
              <span className="airp-studio-label">启用全局形象</span>
              <span className="airp-field-hint">
                开启后会自动注入各会话的生图提示词与参考图；停用后仅保留档案，不影响本局独立形象。
              </span>
            </div>
            <Switch
              label="启用全局形象"
              checked={Boolean(draft.enabled)}
              disabled={busy}
              onChange={enabled => setDraft({ ...draft, enabled })}
            />
          </div>
        )}

        <div className="airp-resource-fields">
          <div className="airp-studio-field">
            <label className="airp-studio-label" htmlFor={nameId}>
              角色姓名
            </label>
            <Input
              id={nameId}
              className="airp-studio-input"
              value={draft.name}
              disabled={busy || isEditingExisting}
              placeholder="与对话中出现的角色名字保持一致"
              onChange={event => setDraft({ ...draft, name: event.target.value })}
            />
          </div>
          <div className="airp-studio-field">
            <label className="airp-studio-label" htmlFor={aliasId}>
              其他称呼（可选，逗号分隔）
            </label>
            <Input
              id={aliasId}
              className="airp-studio-input"
              value={(draft.aliases ?? []).join(', ')}
              disabled={busy}
              placeholder="例如：小名、外号、英文名"
              onChange={event =>
                setDraft({
                  ...draft,
                  aliases: event.target.value
                    .split(/[,，]/)
                    .map(value => value.trim())
                    .filter(Boolean),
                })
              }
            />
          </div>
        </div>

        {references.length > 0 && (
          <div className="airp-studio-section-box airp-studio-stack">
            <div className="airp-studio-section-head">
              <div>
                <span className="airp-studio-label">从参考图自动填写外观</span>
                <span className="airp-field-hint">识别选定参考图中的发型、瞳色与服装，填入下方表单供你确认。</span>
              </div>
            </div>
            <div className="airp-studio-inline-row">
              <div className="airp-studio-flex-1">
                <SelectMenu
                  ariaLabel="选择用于提取外观的参考图"
                  disabled={busy}
                  placeholder="选择一张参考图"
                  value={extractId}
                  options={[
                    { value: '', label: '请选择参考图' },
                    ...references.map(ref => ({ value: ref.id, label: ref.name, description: ref.group || undefined })),
                  ]}
                  onChange={setExtractId}
                />
              </div>
              <Button
                variant="outline"
                disabled={busy || !extractId}
                icon={<IconSparkleRegular size={14} />}
                onClick={() =>
                  void run(async () => {
                    const result = await controller.callRpc('image.extractAppearanceFromReference', {
                      referenceId: extractId,
                      name: draft.name || undefined,
                    });
                    setDraft(current => ({
                      ...current,
                      fields: { ...current.fields, ...result.fields },
                      referenceImageIds: [...new Set([...(current.referenceImageIds ?? []), extractId])],
                    }));
                  })
                }
              >
                自动填写外观
              </Button>
            </div>
          </div>
        )}

        <div className="airp-resource-fields">
          {APPEARANCE_FIELDS.map(([key, label, placeholder]) => (
            <div className="airp-studio-field" key={key}>
              <label className="airp-studio-label" htmlFor={`app-field-${key}`}>
                {label}
              </label>
              <textarea
                id={`app-field-${key}`}
                rows={2}
                disabled={busy}
                placeholder={placeholder}
                value={draft.fields[key] ?? ''}
                onChange={event => setDraft({ ...draft, fields: { ...draft.fields, [key]: event.target.value } })}
              />
            </div>
          ))}
        </div>

        {references.length > 0 && (
          <div className="airp-studio-stack">
            <div>
              <span className="airp-studio-label">绑定角色参考图（可选）</span>
              <span className="airp-field-hint">生图服务支持参考图时，会自动传入已勾选的图片保持人物形象一致。</span>
            </div>
            <div className="airp-studio-ref-picker">
              {references.map(reference => {
                const checked = draft.referenceImageIds?.includes(reference.id) ?? false;
                return (
                  <div
                    key={reference.id}
                    className="airp-studio-ref-option"
                    data-checked={checked ? 'true' : undefined}
                  >
                    <img src={imageAssetUrl('reference', reference.id)} alt={reference.name} loading="lazy" />
                    <Checkbox
                      label={reference.name}
                      checked={checked}
                      disabled={busy}
                      onChange={next =>
                        setDraft({
                          ...draft,
                          referenceImageIds: next
                            ? [...new Set([...(draft.referenceImageIds ?? []), reference.id])]
                            : draft.referenceImageIds?.filter(id => id !== reference.id),
                        })
                      }
                    />
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

type GlobalSessionStatus =
  | { key: 'active'; label: '生效中'; tone: 'success' }
  | { key: 'overridden'; label: '本局覆盖'; tone: 'warning' }
  | { key: 'removed'; label: '本局已移除'; tone: 'neutral' }
  | { key: 'disabled'; label: '已停用'; tone: 'neutral' };

function resolveGlobalSessionStatus(
  entry: GlobalCharacterAppearanceEntry,
  derived: Record<string, CharacterAppearanceEntry>,
): GlobalSessionStatus {
  if (!entry.enabled) return { key: 'disabled', label: '已停用', tone: 'neutral' };
  const names = new Set([entry.name, ...(entry.aliases ?? [])]);
  const match = Object.values(derived).find(
    item => names.has(item.name) || item.aliases?.some(alias => names.has(alias)),
  );
  if (match?.scope === 'global') return { key: 'active', label: '生效中', tone: 'success' };
  if (match) return { key: 'overridden', label: '本局覆盖', tone: 'warning' };
  return { key: 'removed', label: '本局已移除', tone: 'neutral' };
}

function summarizeTraits(entry: CharacterAppearanceEntry): string {
  return APPEARANCE_FIELDS.map(([key]) => entry.fields[key]?.trim())
    .filter((value): value is string => Boolean(value))
    .slice(0, 3)
    .join(' · ');
}

function AppearanceSummaryCard({
  entry,
  references,
  busy,
  onEnabledChange,
  onEdit,
  onPromote,
  onDelete,
}: {
  entry: CharacterAppearanceEntry;
  references: ReferenceImageEntry[];
  busy: boolean;
  onEnabledChange?: (enabled: boolean) => void;
  onEdit?: () => void;
  onPromote?: () => void;
  onDelete?: () => void;
}) {
  const populated = APPEARANCE_FIELDS.filter(([key]) => entry.fields[key]?.trim());
  const linkedRefs = references.filter(ref => entry.referenceImageIds?.includes(ref.id));
  const isGlobal = entry.scope === 'global';
  const isDisabled = isGlobal && !entry.enabled;

  return (
    <article
      className="airp-entry airp-studio-profile-card"
      data-disabled={isDisabled ? 'true' : undefined}
    >
      <div className="airp-studio-profile-head">
        <div className="airp-studio-profile-identity">
          {linkedRefs[0] && (
            <img
              className="airp-studio-profile-avatar"
              src={imageAssetUrl('reference', linkedRefs[0].id)}
              alt={linkedRefs[0].name}
              loading="lazy"
            />
          )}
          <div className="airp-studio-profile-meta">
            <div className="airp-studio-profile-title">
              <strong>{entry.name}</strong>
              {isGlobal ? (
                <Tag tone={entry.enabled ? 'success' : 'neutral'}>
                  {entry.enabled ? '已启用' : '已停用'}
                </Tag>
              ) : (
                <Tag tone="info">本局形象</Tag>
              )}
            </div>
            {(entry.aliases?.length ?? 0) > 0 && (
              <span className="airp-studio-profile-aliases">称呼：{entry.aliases!.join('、')}</span>
            )}
          </div>
        </div>
        <div className="airp-studio-profile-actions">
          {onEnabledChange && (
            <Switch
              label={`启用 ${entry.name} 的全局形象`}
              checked={Boolean(entry.enabled)}
              disabled={busy}
              onChange={onEnabledChange}
            />
          )}
          {onPromote && (
            <Button size="sm" variant="outline" disabled={busy} onClick={onPromote}>
              存为全局
            </Button>
          )}
          {onEdit && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              icon={<IconEditOutlineRegular size={14} />}
              onClick={onEdit}
            >
              编辑
            </Button>
          )}
          {onDelete && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              aria-label={`删除 ${entry.name}`}
              icon={<IconTrashOutlineRegular size={14} />}
              onClick={onDelete}
            />
          )}
        </div>
      </div>

      <div className="airp-studio-profile-body">
        {populated.length > 0 ? (
          <dl className="airp-studio-trait-grid">
            {populated.map(([key, label]) => (
              <div key={key}>
                <dt>{label}</dt>
                <dd>{entry.fields[key]}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="airp-field-hint">尚未填写具体外观特征。</p>
        )}

        {linkedRefs.length > 0 && (
          <div className="airp-studio-linked-refs">
            {linkedRefs.map(ref => (
              <span key={ref.id} className="airp-studio-linked-ref">
                <img src={imageAssetUrl('reference', ref.id)} alt={ref.name} loading="lazy" />
                <span>{ref.name}</span>
              </span>
            ))}
          </div>
        )}
      </div>
    </article>
  );
}

/** Global Character Appearance Manager hosted inside ImageStudioPage. */
export function GlobalAppearanceManager({ controller }: { controller: ImageController }) {
  const state = useImageState(controller);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'enabled' | 'disabled'>('all');
  const [references, setReferences] = useState<ReferenceImageEntry[]>([]);
  const [editing, setEditing] = useState<{ entry: CharacterAppearanceEntry; existing: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { confirm, dialog } = useConfirmDialog();

  useEffect(() => {
    if (!state.settings && !state.loading) {
      void controller.loadSettings().catch(() => {});
    }
    const abort = new AbortController();
    void controller
      .callRpc('image.listReferences', {}, abort.signal)
      .then(result => {
        if (!abort.signal.aborted) setReferences(result.references);
      })
      .catch(() => {});
    return () => abort.abort();
  }, [controller]);

  const allEntries = useMemo(
    () => Object.values(state.settings?.globalAppearances ?? {}),
    [state.settings?.globalAppearances],
  );
  const enabledCount = useMemo(() => allEntries.filter(entry => entry.enabled).length, [allEntries]);
  const disabledCount = allEntries.length - enabledCount;
  const entries = useMemo(() => {
    const byStatus =
      statusFilter === 'all'
        ? allEntries
        : allEntries.filter(entry => (statusFilter === 'enabled' ? entry.enabled : !entry.enabled));
    const query = search.trim().toLowerCase();
    if (!query) return byStatus;
    return byStatus.filter(entry =>
      [entry.name, ...(entry.aliases ?? []), ...Object.values(entry.fields)].some(
        value => value && value.toLowerCase().includes(query),
      ),
    );
  }, [allEntries, statusFilter, search]);

  return (
    <div className="airp-studio-stack" data-airp-swipe-ignore="true">
      <PageToolbar
        search={
          <PageSearch
            label="搜索角色形象"
            placeholder="搜索角色姓名、称呼或外观特征"
            value={search}
            onChange={setSearch}
          />
        }
        actions={
          <Button
            size="sm"
            variant="primary"
            icon={<IconPlusOutlineRegular size={14} />}
            onClick={() => setEditing({ entry: emptyEntry('global'), existing: false })}
          >
            新建角色形象
          </Button>
        }
      />

      {allEntries.length > 0 && (
        <div className="airp-studio-filter-bar" role="group" aria-label="按启用状态筛选">
          {(
            [
              ['all', `全部（${allEntries.length}）`],
              ['enabled', `已启用（${enabledCount}）`],
              ['disabled', `已停用（${disabledCount}）`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className="airp-studio-filter-chip"
              aria-pressed={statusFilter === key}
              onClick={() => setStatusFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {error && <NoticeBar tone="error" message={error} onDismiss={() => setError('')} />}

      {!state.settings && state.loading ? (
        <LoadingSkeleton variant="form" rows={3} label="正在加载角色形象" />
      ) : entries.length === 0 ? (
        <PageEmpty
          title={
            allEntries.length === 0
              ? '还没有全局角色形象'
              : search.trim()
                ? '没有匹配的角色形象'
                : statusFilter === 'enabled'
                  ? '当前没有已启用的全局形象'
                  : '当前没有已停用的全局形象'
          }
          description={
            allEntries.length === 0
              ? '为常驻角色或主角建立固定外观档案，启用后即可在各会话生图时保持一致的发色、瞳色与穿搭。'
              : '可以切换上方状态筛选或调整搜索关键词。'
          }
          actions={
            allEntries.length === 0 ? (
              <Button
                variant="primary"
                icon={<IconPlusOutlineRegular size={14} />}
                onClick={() => setEditing({ entry: emptyEntry('global'), existing: false })}
              >
                新建第一个角色形象
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="airp-studio-stack">
          {entries.map(entry => (
            <AppearanceSummaryCard
              key={entry.name}
              entry={entry}
              references={references}
              busy={busy}
              onEnabledChange={enabled => {
                setBusy(true);
                setError('');
                void controller
                  .callRpc('image.saveAppearance', { entry: { ...entry, enabled, updatedAt: Date.now() } })
                  .then(() => controller.loadSettings())
                  .catch(reason => setError(reason instanceof Error ? reason.message : String(reason)))
                  .finally(() => setBusy(false));
              }}
              onEdit={() => setEditing({ entry, existing: true })}
              onDelete={() =>
                confirm({
                  title: '删除全局角色形象',
                  message: `确定删除「${entry.name}」的全局形象档案？`,
                  danger: true,
                  confirmLabel: '删除',
                  onConfirm: () => {
                    setBusy(true);
                    setError('');
                    void controller
                      .callRpc('image.deleteAppearance', { scope: 'global', name: entry.name })
                      .then(() => controller.loadSettings())
                      .catch(reason => setError(reason instanceof Error ? reason.message : String(reason)))
                      .finally(() => setBusy(false));
                  },
                })
              }
            />
          ))}
        </div>
      )}

      {editing && (
        <AppearanceEditorModal
          controller={controller}
          initial={editing.entry}
          isEditingExisting={editing.existing}
          references={references}
          onSaved={() => controller.loadSettings()}
          onClose={() => setEditing(null)}
        />
      )}
      {dialog}
    </div>
  );
}

export interface AppearancePanelProps {
  controller: ImageController;
  sessionController: Controller;
  sessionId: string;
  onOpenGlobalStudio?: () => void;
}

/** Session-scoped right-sidebar tab focused on the current conversation's appearance state. */
export function AppearancePanel({
  controller,
  sessionController,
  sessionId,
  onOpenGlobalStudio,
}: AppearancePanelProps) {
  const imageState = useImageState(controller);
  const sessionState = useSyncExternalStore(sessionController.subscribe, sessionController.snapshot);
  const revision = sessionState.current?.session.id === sessionId ? sessionState.current.session.revision : undefined;
  const [layers, setLayers] = useState<AppearanceLayers | null>(null);
  const [references, setReferences] = useState<ReferenceImageEntry[]>([]);
  const [editing, setEditing] = useState<{ entry: CharacterAppearanceEntry; existing: boolean } | null>(null);
  const [openSections, setOpenSections] = useState({ session: true, deltas: true, global: true });
  const [expandedGlobals, setExpandedGlobals] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { confirm, dialog } = useConfirmDialog();

  const refresh = async () => {
    const result = await controller.callRpc('image.listAppearances', { sessionId });
    setLayers(result);
  };

  useEffect(() => {
    const abort = new AbortController();
    setLayers(null);
    setEditing(null);
    setError('');
    void controller
      .callRpc('image.listReferences', {}, abort.signal)
      .then(library => {
        if (!abort.signal.aborted) setReferences(library.references);
      })
      .catch(reason => {
        if (!abort.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => abort.abort();
  }, [controller, sessionId]);

  useEffect(() => {
    const abort = new AbortController();
    void controller
      .callRpc('image.listAppearances', { sessionId }, abort.signal)
      .then(result => {
        if (!abort.signal.aborted) setLayers(result);
      })
      .catch(reason => {
        if (!abort.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => abort.abort();
  }, [controller, sessionId, revision, imageState.settings?.globalAppearances]);

  const runAction = async (operation: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await operation();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const sessionEntries = layers ? Object.values(layers.baseline.entries) : [];
  const allGlobalEntries = useMemo(() => (layers ? Object.values(layers.global) : []), [layers]);
  const enabledGlobalCount = useMemo(() => allGlobalEntries.filter(entry => entry.enabled).length, [allGlobalEntries]);
  const derivedEntries = useMemo(
    () =>
      layers
        ? deriveAppearances(
            layers.global,
            layers.baseline,
            layers.deltas.map(floor => floor.delta),
          )
        : {},
    [layers],
  );
  const deltas = useMemo(() => layers?.deltas.filter(floor => floor.delta.ops.length > 0) ?? [], [layers]);

  const toggleGlobal = (entry: GlobalCharacterAppearanceEntry, enabled: boolean) => {
    void runAction(async () => {
      await controller.callRpc('image.saveAppearance', {
        entry: { ...entry, enabled, updatedAt: Date.now() },
      });
      await controller.loadSettings();
      await refresh();
    });
  };

  return (
    <aside data-airp className="airp-session-resource" aria-label="配图角色形象" data-airp-swipe-ignore="true">
      <div className="airp-session-resource-scroll airp-studio-stack">
        <div className="airp-studio-section-head">
          <p className="airp-session-resource-hint">查看并调整本场对话中用于生图的角色形象与换装变化</p>
          <div className="airp-studio-toolbar-btns">
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              icon={<IconPlusOutlineRegular size={14} />}
              onClick={() => setEditing({ entry: emptyEntry('session'), existing: false })}
            >
              新建本局形象
            </Button>
            {onOpenGlobalStudio && (
              <Button
                size="sm"
                variant="ghost"
                icon={<IconRightUpOutlineRegular size={14} />}
                onClick={onOpenGlobalStudio}
              >
                全局形象库
              </Button>
            )}
          </div>
        </div>

        {error && <NoticeBar tone="error" message={error} onDismiss={() => setError('')} />}
        {!layers && !error && <LoadingSkeleton variant="form" rows={3} label="正在加载角色形象" />}

        {layers && (
          <>
            <div className="airp-studio-collapsible-group">
              <DisclosureRow
                icon={<IconChevronDownOutlineRegular size={14} />}
                title={`本局专属形象（${sessionEntries.length}）`}
                open={openSections.session}
                expandable
                expandOnRowClick
                onToggle={() => setOpenSections(prev => ({ ...prev, session: !prev.session }))}
              />
              <Collapsible open={openSections.session}>
                <div className="airp-studio-stack airp-studio-group-pad">
                  {sessionEntries.length === 0 ? (
                    <p className="airp-field-hint">当前对话还没有单独设置的角色形象。</p>
                  ) : (
                    sessionEntries.map(entry => (
                      <AppearanceSummaryCard
                        key={entry.name}
                        entry={entry}
                        references={references}
                        busy={busy}
                        onEdit={() => setEditing({ entry, existing: true })}
                        onPromote={() =>
                          confirm({
                            title: '保存为全局形象',
                            message: `将「${entry.name}」当前的形象保存到全局角色形象库？如果已有同名全局档案会被更新。`,
                            confirmLabel: '保存为全局',
                            onConfirm: () => {
                              void runAction(async () => {
                                await controller.callRpc('image.promoteAppearance', { sessionId, name: entry.name });
                                await controller.loadSettings().catch(() => {});
                                await refresh();
                              });
                            },
                          })
                        }
                        onDelete={() =>
                          confirm({
                            title: '删除本局形象',
                            message: `从当前对话中删除「${entry.name}」的形象设定？`,
                            danger: true,
                            confirmLabel: '删除',
                            onConfirm: () => {
                              void runAction(async () => {
                                await controller.callRpc('image.deleteAppearance', {
                                  sessionId,
                                  scope: 'session',
                                  name: entry.name,
                                });
                                await refresh();
                              });
                            },
                          })
                        }
                      />
                    ))
                  )}
                </div>
              </Collapsible>
            </div>

            <div className="airp-studio-collapsible-group">
              <DisclosureRow
                icon={<IconChevronDownOutlineRegular size={14} />}
                title={`剧情换装与外观变化（${deltas.length}）`}
                open={openSections.deltas}
                expandable
                expandOnRowClick
                onToggle={() => setOpenSections(prev => ({ ...prev, deltas: !prev.deltas }))}
              />
              <Collapsible open={openSections.deltas}>
                <div className="airp-studio-stack airp-studio-group-pad">
                  {deltas.length === 0 ? (
                    <p className="airp-field-hint">对话推进过程中发生的新角色登场或换装记录会显示在这里。</p>
                  ) : (
                    deltas.map((floor, floorIndex) => (
                      <div className="airp-entry airp-studio-profile-card" key={`${floor.messageId}:${floor.candidateId}`}>
                        <span className="airp-field-hint">第 {floorIndex + 1} 处剧情变化</span>
                        {floor.delta.ops.map((op, opIndex) => (
                          <div className="airp-studio-delta-item" key={opIndex}>
                            <div className="airp-studio-profile-head">
                              <div className="airp-studio-profile-title">
                                <strong>{op.name}</strong>
                                <Tag tone="neutral">{op.op === 'new' ? '首次登场' : '外观更新'}</Tag>
                              </div>
                              <div className="airp-studio-toolbar-btns">
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={busy}
                                  onClick={() =>
                                    confirm({
                                      title: '撤销这次外观变化',
                                      message: `移除本条回复对「${op.name}」记录的外观变化？`,
                                      confirmLabel: '撤销变化',
                                      onConfirm: () => {
                                        void runAction(async () => {
                                          await controller.callRpc('image.rollbackAppearance', {
                                            sessionId,
                                            messageId: floor.messageId,
                                            candidateId: floor.candidateId,
                                            opIndex,
                                          });
                                          await refresh();
                                        });
                                      },
                                    })
                                  }
                                >
                                  撤销
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={busy}
                                  onClick={() =>
                                    confirm({
                                      title: '保存为全局形象',
                                      message: `将「${op.name}」合并后的最新形象保存为全局固定形象？`,
                                      confirmLabel: '保存为全局',
                                      onConfirm: () => {
                                        void runAction(async () => {
                                          await controller.callRpc('image.promoteAppearance', {
                                            sessionId,
                                            name: op.name,
                                          });
                                          await controller.loadSettings().catch(() => {});
                                          await refresh();
                                        });
                                      },
                                    })
                                  }
                                >
                                  存为全局
                                </Button>
                              </div>
                            </div>
                            <dl className="airp-studio-trait-grid">
                              {APPEARANCE_FIELDS.filter(([key]) => op.fields[key]).map(([key, label]) => (
                                <div key={key}>
                                  <dt>{label}</dt>
                                  <dd>{op.fields[key]}</dd>
                                </div>
                              ))}
                            </dl>
                          </div>
                        ))}
                      </div>
                    ))
                  )}
                </div>
              </Collapsible>
            </div>

            <div className="airp-studio-collapsible-group">
              <DisclosureRow
                icon={<IconChevronDownOutlineRegular size={14} />}
                title={
                  allGlobalEntries.length > 0
                    ? `全局形象（已启用 ${enabledGlobalCount}/${allGlobalEntries.length}）`
                    : '全局形象（0）'
                }
                open={openSections.global}
                expandable
                expandOnRowClick
                onToggle={() => setOpenSections(prev => ({ ...prev, global: !prev.global }))}
              />
              <Collapsible open={openSections.global}>
                <div className="airp-studio-stack airp-studio-group-pad">
                  {allGlobalEntries.length === 0 ? (
                    <p className="airp-field-hint">尚未添加全局角色形象。</p>
                  ) : (
                    allGlobalEntries.map(entry => {
                      const status = resolveGlobalSessionStatus(entry, derivedEntries);
                      const expanded = expandedGlobals.has(entry.name);
                      const linkedRefs = references.filter(ref => entry.referenceImageIds?.includes(ref.id));
                      const populated = APPEARANCE_FIELDS.filter(([key]) => entry.fields[key]?.trim());
                      const preview = summarizeTraits(entry);
                      return (
                        <article
                          key={entry.name}
                          className="airp-entry airp-studio-global-row"
                          data-disabled={!entry.enabled ? 'true' : undefined}
                        >
                          <div className="airp-studio-global-row-head">
                            <button
                              type="button"
                              className="airp-entry-open"
                              aria-expanded={expanded}
                              onClick={() =>
                                setExpandedGlobals(prev => {
                                  const next = new Set(prev);
                                  if (next.has(entry.name)) next.delete(entry.name);
                                  else next.add(entry.name);
                                  return next;
                                })
                              }
                            >
                              <IconChevronDownOutlineRegular size={14} className="airp-entry-chevron" />
                              {linkedRefs[0] && (
                                <img
                                  className="airp-studio-profile-avatar airp-studio-profile-avatar-sm"
                                  src={imageAssetUrl('reference', linkedRefs[0].id)}
                                  alt={linkedRefs[0].name}
                                  loading="lazy"
                                />
                              )}
                              <span className="airp-entry-identity">
                                <span className="airp-studio-global-row-title">
                                  <strong>{entry.name}</strong>
                                  <Tag tone={status.tone}>{status.label}</Tag>
                                </span>
                                <span className="airp-entry-subtitle">{preview || '尚未填写具体外观特征'}</span>
                              </span>
                            </button>
                            <Switch
                              label={`启用 ${entry.name} 的全局形象`}
                              checked={Boolean(entry.enabled)}
                              disabled={busy}
                              onChange={enabled => toggleGlobal(entry, enabled)}
                            />
                          </div>
                          <Collapsible open={expanded}>
                            <div className="airp-studio-global-row-body">
                              {status.key === 'overridden' && (
                                <p className="airp-field-hint">本局已有独立形象，优先于全局档案生效。</p>
                              )}
                              {status.key === 'removed' && (
                                <p className="airp-field-hint">本局已移除该角色，不会自动注入生图。</p>
                              )}
                              {(entry.aliases?.length ?? 0) > 0 && (
                                <span className="airp-studio-profile-aliases">称呼：{entry.aliases!.join('、')}</span>
                              )}
                              {populated.length > 0 ? (
                                <dl className="airp-studio-trait-grid">
                                  {populated.map(([key, label]) => (
                                    <div key={key}>
                                      <dt>{label}</dt>
                                      <dd>{entry.fields[key]}</dd>
                                    </div>
                                  ))}
                                </dl>
                              ) : (
                                <p className="airp-field-hint">尚未填写具体外观特征。</p>
                              )}
                              {linkedRefs.length > 0 && (
                                <div className="airp-studio-linked-refs">
                                  {linkedRefs.map(ref => (
                                    <span key={ref.id} className="airp-studio-linked-ref">
                                      <img src={imageAssetUrl('reference', ref.id)} alt={ref.name} loading="lazy" />
                                      <span>{ref.name}</span>
                                    </span>
                                  ))}
                                </div>
                              )}
                              <div className="airp-studio-toolbar-btns">
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={busy}
                                  icon={<IconEditOutlineRegular size={14} />}
                                  onClick={() => setEditing({ entry, existing: true })}
                                >
                                  编辑全局档案
                                </Button>
                              </div>
                            </div>
                          </Collapsible>
                        </article>
                      );
                    })
                  )}
                </div>
              </Collapsible>
            </div>
          </>
        )}

        {editing && (
          <AppearanceEditorModal
            controller={controller}
            initial={editing.entry}
            isEditingExisting={editing.existing}
            sessionId={sessionId}
            references={references}
            onSaved={async () => {
              if (editing.entry.scope === 'global') await controller.loadSettings().catch(() => {});
              await refresh();
            }}
            onClose={() => setEditing(null)}
          />
        )}
        {dialog}
      </div>
    </aside>
  );
}

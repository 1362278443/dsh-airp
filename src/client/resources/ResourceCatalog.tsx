import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  AnimatedRows,
  Button,
  Checkbox,
  Input,
  Menu,
  Modal,
  IconPlusOutlineRegular,
  IconChecklistOutlineRegular,
  IconEllipsisOutlineRegular,
  IconGlobeOutlineRegular,
  IconAgentPresetOutlineRegular,
  IconUsersOutlineRegular,
  IconChevronRightOutlineRegular,
  StateDot,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { AssetSummary } from '../../shared/core/model.js';
import { API_PATHS } from '../../shared/core/protocol.js';
import { rpc, importFile } from '../core/api.js';
import type { CatalogResult, CatalogScreen, ResourceController } from './resource-controller.js';
import type { ManagedKind } from './resource-edit.js';
import { ResourceField, ResourcePagination } from './ResourceControls.js';
import { PageEmpty, PageSearch, PageToolbar } from '../ui/PageLayout.js';
import { useConfirmDialog } from '../ui/ConfirmModal.js';
import { Collapsible } from '../ui/Collapsible.js';
import { LoadingSkeleton } from '../ui/LoadingSkeleton.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { formatUserError } from '../ui/error-copy.js';
export const resourceLabels = { worldbook: '世界书', preset: '预设', persona: '人设' };
const resourceIcons = {
  worldbook: IconGlobeOutlineRegular,
  preset: IconAgentPresetOutlineRegular,
  persona: IconUsersOutlineRegular,
};

export function ResourceCatalog({
  kind,
  controller,
  onOpen,
  actions,
}: {
  kind: ManagedKind;
  controller: ResourceController;
  onOpen: (id?: string) => void;
  actions?: ReactNode;
}) {
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot),
    view = state.catalogViews[kind];
  const { busy, result: results, error } = view;
  const setError = (error: string) => controller.setCatalogScreen(kind, { error });
  const setResults = (result: CatalogResult | null) => controller.setCatalogScreen(kind, { result });
  const [rename, setRename] = useState<AssetSummary | null>(null),
    [name, setName] = useState(''),
    [menu, setMenu] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<AssetSummary | null>(null);
  const [deleteMany, setDeleteMany] = useState(false);
  const input = useRef<HTMLInputElement>(null),
    scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    void controller.load(kind);
  }, [controller, kind]);
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = view.scrollTop;
  }, [kind]);
  const assets = state.catalogs[kind],
    Icon = resourceIcons[kind];
  const matches = (assets ?? [])
    .filter(asset => asset.name.toLocaleLowerCase().includes(view.query.toLocaleLowerCase()))
    .sort((a, b) => a.name.localeCompare(b.name));
  const pages = Math.max(1, Math.ceil(matches.length / view.pageSize)),
    page = Math.min(view.page, pages - 1);
  const pageAssets = matches.slice(page * view.pageSize, (page + 1) * view.pageSize);
  const locked = busy || deleteMany;
  const controlsLocked = locked || view.opening;
  const operationLabel = {
    import: '正在导入…',
    duplicate: '正在复制…',
    export: '正在导出…',
    delete: '正在删除…',
    rename: '正在保存名称…',
  };
  function select(items: AssetSummary[], toggle = false) {
    if (locked) return;
    const selected = new Map(view.selected);
    for (const asset of items) {
      if (toggle && selected.has(asset.id)) selected.delete(asset.id);
      else if (!selected.has(asset.id)) selected.set(asset.id, asset);
    }
    controller.setCatalogScreen(kind, { selected });
  }
  async function download(items: AssetSummary[], many: boolean) {
    const response = await fetch(
      many
        ? API_PATHS.exportMany
        : `${API_PATHS.export}?${new URLSearchParams({ kind, id: items[0].id, format: 'json' })}`,
      many
        ? {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ kind, format: 'json', ids: items.map(asset => asset.id) }),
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
    link.download = many ? `${resourceLabels[kind]}导出 (${items.length}).zip` : `${items[0].name}.json`;
    document.body.append(link);
    try {
      link.click();
    } finally {
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
  }
  async function bulk(operation: 'duplicate' | 'export' | 'delete') {
    if (!view.selected.size || !controller.beginCatalogOperation(kind, operation)) return;
    const items = [...view.selected.values()],
      selected = new Map(view.selected),
      failures: CatalogResult['failures'] = [];
    try {
      if (operation === 'export') {
        try {
          await download(items, true);
          selected.clear();
        } catch (error) {
          for (const asset of items) failures.push({ id: asset.id, name: asset.name, reason: String(error) });
        }
      } else
        for (const asset of items) {
          try {
            if (operation === 'delete') await controller.deleteResource(kind, asset);
            else await rpc('duplicateAsset', { kind, id: asset.id });
            selected.delete(asset.id);
          } catch (error) {
            failures.push({ id: asset.id, name: asset.name, reason: String(error) });
          }
        }
      await controller.load(kind);
    } finally {
      controller.finishCatalogOperation(kind, {
        selected,
        result: { succeeded: items.length - failures.length, failures },
      });
      setDeleteMany(false);
    }
  }
  const run = async (
    operation: () => Promise<unknown>,
    label: CatalogScreen['operation'],
    assetId: string | null = null,
  ) => {
    if (!controller.beginCatalogOperation(kind, label, assetId)) return;
    let error = '';
    try {
      await operation();
      await controller.load(kind);
    } catch (reason) {
      error = String(reason);
    } finally {
      controller.finishCatalogOperation(kind, { error });
    }
  };
  function action(action: string, asset: AssetSummary) {
    if (controlsLocked) return;
    setMenu(null);
    setError('');
    if (action === 'rename') {
      setRename(asset);
      setName(asset.name);
    }
    if (action === 'duplicate') void run(() => rpc('duplicateAsset', { kind, id: asset.id }), 'duplicate', asset.id);
    if (action === 'delete') setDeleting(asset);
    if (action === 'export') void run(() => download([asset], false), 'export', asset.id);
  }
  return (
    <>
      <PageToolbar
        search={
          <PageSearch
            disabled={controlsLocked}
            label={`搜索${resourceLabels[kind]}`}
            placeholder={`搜索${resourceLabels[kind]}名称`}
            value={view.query}
            onChange={query => {
              controller.setCatalogScreen(kind, { query, page: 0 });
              setResults(null);
            }}
          />
        }
        actions={
          <>
            {actions}
            <Button
              variant="outline"
              icon={<IconChecklistOutlineRegular size={16} />}
              disabled={controlsLocked}
              onClick={() => {
                controller.setCatalogScreen(kind, { managing: !view.managing, selected: new Map() });
                setResults(null);
                setMenu(null);
              }}
            >
              {view.managing ? '完成管理' : '批量管理'}
            </Button>
            <Button
              variant="outline"
              icon={busy && view.operation === 'import' ? <StateDot state="ongoing" size={16} /> : <IconPlusOutlineRegular size={16} />}
              disabled={controlsLocked}
              onClick={() => input.current?.click()}
            >
              {busy && view.operation === 'import' ? '导入中…' : '导入'}
            </Button>
            <Button
              variant="primary"
              icon={view.opening && view.openingId === null ? <StateDot state="ongoing" size={16} /> : <IconPlusOutlineRegular size={16} />}
              disabled={controlsLocked}
              onClick={() => onOpen()}
            >
              {view.opening && view.openingId === null ? '正在新建…' : `新建${resourceLabels[kind]}`}
            </Button>
            <input
              hidden
              ref={input}
              type="file"
              accept=".json"
              onChange={event => {
                const file = event.target.files?.[0] ?? null;
                event.target.value = '';
                if (file)
                  void run(
                    () => importFile(
                      { kind, format: file.name.toLowerCase().endsWith('.png') ? 'png' : 'json', filename: file.name },
                      file,
                    ),
                    'import',
                  );
              }}
            />
          </>
        }
      />
      <Collapsible open={view.managing}>
        <div className="airp-batch" role="region" aria-label="批量操作">
          <span className="airp-batch-count" role="status">
            已选 {view.selected.size} 个{resourceLabels[kind]}
          </span>
          <div className="airp-batch-actions">
            <Button size="sm" variant="outline" disabled={controlsLocked || !pageAssets.length} onClick={() => select(pageAssets)}>
              全选本页
            </Button>
            <Button size="sm" variant="outline" disabled={controlsLocked || !matches.length} onClick={() => select(matches)}>
              选择全部（{matches.length}）
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={controlsLocked || !view.selected.size}
              onClick={() => controller.setCatalogScreen(kind, { selected: new Map() })}
            >
              清空
            </Button>
            <Button size="sm" variant="outline" icon={busy && view.operation === 'duplicate' ? <StateDot state="ongoing" size={14} /> : undefined} disabled={controlsLocked || !view.selected.size} onClick={() => void bulk('duplicate')}>
              {busy && view.operation === 'duplicate' ? '复制中…' : '复制'}
            </Button>
            <Button size="sm" variant="outline" icon={busy && view.operation === 'export' ? <StateDot state="ongoing" size={14} /> : undefined} disabled={controlsLocked || !view.selected.size} onClick={() => void bulk('export')}>
              {busy && view.operation === 'export' ? '导出中…' : '导出 ZIP'}
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="airp-danger-action"
              disabled={controlsLocked || !view.selected.size}
              onClick={() => setDeleteMany(true)}
            >
              删除
            </Button>
          </div>
        </div>
      </Collapsible>
      {busy && (
        <div className="airp-editor-footer-status" role="status" aria-live="polite">
          <StateDot state="ongoing" size={14} />
          <span>{view.operation ? operationLabel[view.operation] : '正在执行操作…'}</span>
        </div>
      )}
      {results && (
        <NoticeBar
          tone={results.failures.length ? 'error' : 'info'}
          message={
            results.failures.length
              ? `已完成 ${results.succeeded} 项，${results.failures.length} 项失败（失败项已保持选中）。`
              : `已完成 ${results.succeeded} 项。`
          }
          detail={results.failures.map(item => `「${item.name}」：${formatUserError(item.reason).message}`)}
          onDismiss={() => setResults(null)}
        />
      )}
      {(error || state.errors[kind]) && !rename && !deleting && (() => {
        const formatted = formatUserError(error || state.errors[kind]);
        return (
          <NoticeBar
            tone="error"
            message={formatted.message}
            detail={formatted.detail}
            action={{ label: '重新加载', onClick: () => void controller.load(kind) }}
          />
        );
      })()}
      <div
        className="airp-resource-scroll"
        ref={scroll}
        onScroll={event => controller.setCatalogScreen(kind, { scrollTop: event.currentTarget.scrollTop })}
      >
        {[...state.drafts.values()]
          .filter(draft => draft.kind === kind && draft.dirty)
          .map(draft => (
            <NoticeBar
              key={draft.key}
              tone="warning"
              message={`「${draft.name}」有未保存的修改`}
              action={{
                label: '继续编辑',
                onClick: () => controller.setCatalogScreen(kind, { editingKey: draft.key }),
              }}
              onDismiss={() =>
                confirm({
                  title: '放弃未保存草稿',
                  message: `放弃「${draft.name}」未保存的修改？`,
                  confirmLabel: '放弃修改',
                  danger: true,
                  onConfirm: () => controller.discard(draft.key),
                })
              }
            />
          ))}
        {!assets ? (
          <LoadingSkeleton variant="list" rows={5} label={`正在加载${resourceLabels[kind]}`} />
        ) : (
          <div>
            <div className="airp-catalog-caption">
              <span>{`${matches.length} 个${resourceLabels[kind]}`}</span>
              <span>按名称排序</span>
            </div>
            {matches.length === 0 ? (
              <PageEmpty
                title={view.query ? '没有匹配的资源' : `还没有${resourceLabels[kind]}`}
                description={view.query ? '换个名称搜索，或清空搜索。' : '导入 JSON 文件，或新建一份开始编辑。'}
              />
            ) : (
              <AnimatedRows
                className="airp-catalog-list"
                role="list"
                label={`${resourceLabels[kind]}列表`}
                rowKeys={pageAssets.map(asset => asset.id)}
                ready
                resetKey={`${kind}:${view.query}:${page}:${view.pageSize}`}
              >
                {pageAssets.map(asset => (
                  <div className="airp-catalog-row" role="listitem" aria-busy={view.openingId === asset.id || (busy && view.operationAssetId === asset.id)} data-row-key={asset.id} key={asset.id}>
                    {view.managing && (
                      <Checkbox
                        className="airp-catalog-select airp-visually-hidden-label"
                        label={`选择 ${asset.name}`}
                        checked={view.selected.has(asset.id)}
                        disabled={locked}
                        onChange={() => select([asset], true)}
                      />
                    )}
                    <button
                      className="airp-catalog-open"
                      aria-pressed={view.managing ? view.selected.has(asset.id) : undefined}
                      disabled={locked || (view.opening && view.openingId === asset.id)}
                      onClick={() => (view.managing ? select([asset], true) : onOpen(asset.id))}
                    >
                      <span className="airp-resource-icon">
                        <Icon size={20} />
                      </span>
                      <span className="airp-catalog-name">{asset.name}</span>
                      {!view.managing && (view.opening && view.openingId === asset.id ? <StateDot state="ongoing" size={16} /> : <IconChevronRightOutlineRegular size={16} />)}
                    </button>
                    {!view.managing && (
                      <Menu
                        portal
                        align="end"
                        open={menu === asset.id}
                        onClose={() => setMenu(null)}
                        anchor={
                          <Button
                            size="sm"
                            aria-label={`${asset.name}：更多操作`}
                            disabled={controlsLocked}
                            icon={busy && view.operationAssetId === asset.id ? <StateDot state="ongoing" size={16} /> : <IconEllipsisOutlineRegular size={16} />}
                            onClick={() => setMenu(menu === asset.id ? null : asset.id)}
                          />
                        }
                        items={[
                          { id: 'rename', label: '重命名' },
                          { id: 'duplicate', label: '复制' },
                          { id: 'export', label: '导出 JSON' },
                          { type: 'separator', id: 'separator' },
                          { id: 'delete', label: '删除', danger: true },
                        ]}
                        onSelect={id => action(id, asset)}
                      />
                    )}
                  </div>
                ))}
              </AnimatedRows>
            )}
          </div>
        )}
      </div>
      <fieldset disabled={controlsLocked} className="airp-catalog-pagination">
        <ResourcePagination
          page={page}
          pages={pages}
          pageSize={view.pageSize}
          onPage={page => {
            if (!locked) controller.setCatalogScreen(kind, { page });
          }}
          onPageSize={pageSize => {
            if (!locked) controller.setCatalogScreen(kind, { pageSize, page: 0 });
          }}
        />
      </fieldset>
      {rename && (
        <Modal
          open
          title="重命名"
          closeLabel="关闭"
          className="airp-modal airp-modal-sm"
          contentClassName="airp-modal-content"
          onClose={() => {
            if (!busy) setRename(null);
          }}
          footer={
            <Button
              variant="primary"
              disabled={busy || !name.trim()}
              icon={busy ? <StateDot state="ongoing" size={14} /> : undefined}
              onClick={() =>
                void run(async () => {
                  const asset = await rpc('getAsset', { kind, id: rename.id });
                  await rpc('saveAsset', {
                    kind,
                    id: asset.id,
                    expectedRevision: rename.revision,
                    expectedContentHash: asset.contentHash,
                    name,
                    data: { data: asset.data, bindings: asset.bindings },
                  });
                  setRename(null);
                }, 'rename', rename.id)
              }
            >
              {busy ? '保存中…' : '保存'}
            </Button>
          }
        >
          <ResourceField label="名称">
            <Input value={name} disabled={busy} onChange={event => setName(event.target.value)} />
          </ResourceField>
          {error && <NoticeBar tone="error" message={formatUserError(error).message} detail={formatUserError(error).detail} />}
        </Modal>
      )}
      {deleting && (
        <Modal
          open
          tone="warning"
          title={`删除「${deleting.name}」？`}
          closeLabel="关闭"
          className="airp-modal airp-modal-sm"
          contentClassName="airp-modal-content"
          onClose={() => {
            if (!busy) setDeleting(null);
          }}
          footer={
            <>
              <Button variant="ghost" disabled={busy} onClick={() => setDeleting(null)}>
                取消
              </Button>
              <Button
                variant="primary"
                className="airp-danger-action"
                disabled={busy}
                icon={busy ? <StateDot state="ongoing" size={14} /> : undefined}
                onClick={() =>
                  void run(async () => {
                    await controller.deleteResource(kind, deleting);
                    setDeleting(null);
                  }, 'delete', deleting.id)
                }
              >
                {busy ? '删除中…' : '删除'}
              </Button>
            </>
          }
        >
          <p className="airp-confirm-note">
            删除后无法恢复，
            {kind === 'preset' ? '正在使用的聊天将改用默认预设，' : '相关绑定会自动解除，'}聊天记录会保留。
          </p>
          {error && <NoticeBar tone="error" message={formatUserError(error).message} detail={formatUserError(error).detail} />}
        </Modal>
      )}
      {deleteMany && (
        <Modal
          open
          tone="warning"
          title={`删除 ${view.selected.size} 个${resourceLabels[kind]}？`}
          closeLabel="关闭"
          className="airp-modal airp-modal-sm"
          contentClassName="airp-modal-content"
          onClose={() => {
            if (!busy) setDeleteMany(false);
          }}
          footer={
            <>
              <Button variant="ghost" disabled={busy} onClick={() => setDeleteMany(false)}>
                取消
              </Button>
              <Button variant="primary" className="airp-danger-action" icon={busy ? <StateDot state="ongoing" size={14} /> : undefined} disabled={busy} onClick={() => void bulk('delete')}>
                {busy ? '删除中…' : `删除 ${view.selected.size} 项`}
              </Button>
            </>
          }
        >
          <p className="airp-confirm-note">
            删除后无法恢复，聊天记录会保留。正在生成或存在未保存修改的项目会自动跳过。
          </p>
        </Modal>
      )}
      {confirmDialog}
    </>
  );
}

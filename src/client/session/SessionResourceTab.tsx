import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type { SessionSnapshot } from '@deepseek-ai/dsh-api-session-controller/client';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import {
  Button,
  IconAgentPresetOutlineRegular,
  IconGlobeOutlineRegular,
  Switch,
  StateDot,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { AssetData, JsonObject } from '../../shared/core/model.js';
import { DEFAULT_PRESET } from '../../shared/preset/preset-default.js';
import { orderRows, presetDefinitions, presetOrders, presetPromptItems } from '../../shared/preset/preset-edit.js';
import type { SessionView } from '../../shared/core/protocol.js';
import type { Controller } from '../core/controller.js';
import type { ResourceController, ResourceDraft, ResourceScreen } from '../resources/resource-controller.js';
import {
  filterWorldbookEntries,
  object,
  patchPresetOrderRows,
  patchWorldbookEntry,
  setPresetOrderRows,
  worldbookEntryPriority,
} from '../resources/resource-edit.js';
import type { WorldbookSort } from '../resources/resource-edit.js';
import { ResourcePagination } from '../resources/ResourceControls.js';
import { WorldbookSortMenu } from '../resources/WorldbookSortMenu.js';
import { LoadingSkeleton } from '../ui/LoadingSkeleton.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { PageSearch } from '../ui/PageLayout.js';
import { SelectMenu } from '../ui/SelectMenu.js';
import { DragHandle, SortableList } from '../ui/SortableList.js';
import { formatUserError } from '../ui/error-copy.js';
import { installSessionSidebarTab } from './session-sidebar-tabs.js';

const resourceTabs = {
  preset: { id: 'dsh-airp/preset', title: '预设', icon: IconAgentPresetOutlineRegular },
  worldbook: { id: 'dsh-airp/worldbook', title: '世界书', icon: IconGlobeOutlineRegular },
} as const;
export const PRESET_SIDEBAR_TAB = resourceTabs.preset.id;
export const WORLDBOOK_SIDEBAR_TAB = resourceTabs.worldbook.id;

export interface SessionResourceTabProps {
  kind: keyof typeof resourceTabs;
  sessionId: string;
  controller: Controller;
  resources: ResourceController;
  openEditor: (id: string) => Promise<void>;
  nativeSession?: { getSnapshot(): SessionSnapshot; subscribe(listener: () => void): () => void };
}

export function SessionResourceTab(props: SessionResourceTabProps) {
  const state = useSyncExternalStore(props.controller.subscribe, props.controller.snapshot);
  const nativeRunning = useSyncExternalStore(
    listener => props.nativeSession?.subscribe(listener) ?? (() => {}),
    () => {
      const snapshot = props.nativeSession?.getSnapshot();
      return Boolean(snapshot && (snapshot.running || snapshot.awaitingFirstTurn || snapshot.pendingSubmissions.length));
    },
  );
  const session = state.current?.session.id === props.sessionId ? state.current : null;
  if (!props.controller.owns(props.sessionId)) return <p className="airp-status-sidebar-empty" data-airp>当前不是 AIRP 聊天。</p>;
  if (!session) return <LoadingSkeleton variant="form" rows={3} label="正在加载聊天资源" />;
  return (
    <ResourcePanel
      key={`${props.kind}:${props.sessionId}`}
      {...props}
      session={session}
      presetId={state.bootstrap?.settings.data.defaultPresetId ?? ''}
      locked={nativeRunning || state.running || state.settingsBusy || state.messageBusy || Boolean(session.session.activeAttemptId)}
    />
  );
}

function ResourcePanel({
  kind, sessionId, controller, resources, openEditor, session, presetId, locked,
}: SessionResourceTabProps & { session: SessionView; presetId: string; locked: boolean }) {
  const state = useSyncExternalStore(resources.subscribe, resources.snapshot);
  const [bookId, setBookId] = useState('');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const choices = state.catalogs[kind] ?? [];
  const assetsLoading = state.loading.has(kind);
  const assetsError = state.errors[kind];
  const id = kind === 'preset' ? presetId
    : choices.some(asset => asset.id === bookId) ? bookId
      : session.worldbooks.find(book => choices.some(asset => asset.id === book.id))?.id ?? choices[0]?.id ?? '';
  const draft = [...state.drafts.values()].find(draft => draft.kind === kind && draft.assetId === id);
  const screen = draft && state.screens.get(draft.key);
  const selected = id ? session.worldbooks.find(book => book.id === id) : undefined;
  const ids = session.session.metadata.worldbookIds;
  const attached = ids.includes(id);

  useEffect(() => { void resources.load(kind); }, [kind, resources]);
  useEffect(() => {
    if (!id || draft) return;
    let active = true;
    setError('');
    void resources.loadDraft(kind, id).catch(reason => {
      if (active) setError(formatUserError(reason).message);
    });
    return () => { active = false; };
  }, [kind, id, draft?.key, resources, retry]);

  const run = (operation: () => Promise<unknown>) => {
    setError('');
    void operation().catch(reason => setError(formatUserError(reason).message));
  };
  const change = (data: JsonObject) => {
    if (draft && !locked) resources.edit(draft.key, { data: { ...draft.data, data } });
  };
  const save = async (draft: ResourceDraft) => {
    await resources.save(draft.key);
    if (controller.snapshot().current?.session.id === sessionId) await controller.select(sessionId, false);
  };
  const editable = !locked && !draft?.saving;
  const editorOpening = state.catalogViews[kind].opening;
  const message = error || assetsError || draft?.error;

  return (
    <aside data-airp className="airp-session-resource" aria-label={resourceTabs[kind].title}>
      <div className="airp-session-resource-scroll">
        {kind === 'preset' && <p className="airp-session-resource-hint">全局预设 · 切换后影响所有 AIRP 聊天</p>}
        <div className="airp-session-resource-options">
          <SelectMenu
            value={id}
            ariaLabel={kind === 'preset' ? '全局预设' : '选择世界书'}
            placeholder={kind === 'preset' ? '选择全局预设' : '选择世界书'}
            searchable
            disabled={assetsLoading || (kind === 'preset' && !editable)}
            options={choices.map(asset => ({ value: asset.id, label: asset.name, description:
              kind === 'worldbook' && session.worldbooks.some(book => book.id === asset.id) ? '本局已关联' : undefined,
            }))}
            onChange={next => {
              setError('');
              if (kind === 'worldbook') setBookId(next);
              else run(() => controller.changeGlobalPreset(next));
            }}
          />
          {id && <Button size="sm" variant="outline" disabled={draft?.saving || editorOpening} aria-busy={editorOpening}
            icon={editorOpening ? <StateDot state="ongoing" size={14} /> : undefined}
            onClick={() => run(() => openEditor(id))}>{editorOpening ? '正在打开…' : '完整编辑'}</Button>}
        </div>
        {kind === 'worldbook' && id && (
          <div className="airp-session-resource-attachment">
            <span>本局挂载</span>
            <Switch label="本局挂载" checked={attached} disabled={locked} onChange={on => run(() =>
              controller.changeSessionResources(sessionId, {
                worldbookIds: on ? [...new Set([...ids, id])] : ids.filter(value => value !== id),
              }),
            )} />
            {selected?.sources.some(source => source !== 'session') && <small>此书也由其他设置继承；取消本局挂载不会关闭继承。</small>}
          </div>
        )}
        {message && (
          <>
            <NoticeBar tone="error" message={formatUserError(message).message} />
            {!draft && <Button size="sm" onClick={() => {
              if (assetsError) void resources.load(kind);
              setRetry(value => value + 1);
            }}>重新加载</Button>}
          </>
        )}
        {!draft && !message && (assetsLoading || id) && <LoadingSkeleton variant="form" rows={3} label="正在加载资源" />}
        {!draft && !message && !assetsLoading && !id && <p>还没有可选的{resourceTabs[kind].title}。</p>}
        {draft && screen && (
          <fieldset key={draft.key} className="airp-resource-fieldset" disabled={!editable}>
            {kind === 'preset'
              ? <PresetArrangement draft={draft.data} screen={screen} change={change} disabled={!editable} />
              : <WorldbookArrangement data={draft.data.data} change={change} disabled={!editable} />}
          </fieldset>
        )}
      </div>
      {draft && (
        <footer className="airp-session-resource-footer">
          <span role="status" className="airp-editor-footer-status">
            <StateDot state={draft.saving ? 'ongoing' : draft.dirty ? 'warning' : 'done'} size={draft.saving ? 14 : 8} />
            {draft.saving ? '保存中…' : draft.dirty ? '未保存' : '已保存'} · 修改共享资源
          </span>
          <Button size="sm" variant="primary" disabled={!editable || !draft.dirty} aria-busy={draft.saving}
            onClick={() => run(() => save(draft))}>{draft.saving ? '保存中…' : '保存'}</Button>
        </footer>
      )}
    </aside>
  );
}

function PresetArrangement({ draft, screen, change, disabled }: {
  draft: AssetData; screen: ResourceScreen; change: (data: JsonObject) => void; disabled: boolean;
}) {
  const data = draft.data;
  const prompts = Array.isArray(data.prompts) ? presetDefinitions(data) : (DEFAULT_PRESET.prompts as JsonObject[]);
  const orders = Array.isArray(data.prompt_order) && data.prompt_order.length ? presetOrders(data)
    : (DEFAULT_PRESET.prompt_order as JsonObject[]).filter(order => order.character_id === 100001);
  const preferred = orders.findIndex(order => order.character_id === 100001);
  const selected = draft.bindings.selectedOrder ?? (preferred >= 0 ? preferred : orders.length === 1 ? 0 : -1);
  const editable = { ...data, prompts, prompt_order: orders };
  const items = presetPromptItems(editable, selected, 'order', false).map(item => {
    const row = item.row!;
    const key = screen.rowKeys.get(row) ?? crypto.randomUUID();
    screen.rowKeys.set(row, key);
    return { ...item, row, key };
  });
  if (!items.length) return <p>当前没有可编排的提示词，请在完整编辑器中选择或配置顺序方案。</p>;
  const reorder = (from: number, to: number) => {
    if (disabled || !items[from] || !items[to]) return;
    const rows = orderRows(orders[selected]);
    const visibleRows = items.map(item => item.row);
    const [moved] = visibleRows.splice(from, 1);
    visibleRows.splice(to, 0, moved);
    items.forEach(({ rowIndex }, index) => { rows[rowIndex] = visibleRows[index]; });
    change(setPresetOrderRows(editable, selected, rows));
  };
  return (
    <SortableList className="airp-entry-list" rowKeys={items.map(item => item.key)} resetKey={String(selected)} disabled={disabled} onReorder={reorder}>
      {items.map(item => {
        const title = String(item.prompt?.name || item.row.identifier || '未命名提示词');
        return (
          <div className="airp-entry airp-session-resource-row" data-row-key={item.key} key={item.key}>
            <DragHandle rowKey={item.key} label={`拖动排序 ${title}`} />
            <span className="airp-session-resource-name">{title}</span>
            <Switch label={`启用 ${title}`} checked={Boolean(item.row.enabled)} disabled={disabled} onChange={enabled => {
              const next = patchPresetOrderRows(editable, selected, new Set([item.rowIndex]), { enabled });
              screen.rowKeys.set(orderRows(presetOrders(next)[selected])[item.rowIndex], item.key);
              change(next);
            }} />
          </div>
        );
      })}
    </SortableList>
  );
}

function WorldbookArrangement({ data, change, disabled }: { data: JsonObject; change: (data: JsonObject) => void; disabled: boolean }) {
  const [sort, setSort] = useState<WorldbookSort>('original');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState<10 | 25 | 50>(25);
  const entries = object(data.entries);
  const results = filterWorldbookEntries(data, query, 'all', 'all', sort);
  const pages = Math.max(1, Math.ceil(results.length / pageSize));
  const current = Math.min(page, pages - 1);
  return (
    <>
      <div className="airp-session-resource-options">
        <PageSearch label="搜索世界书条目" placeholder="搜索条目" value={query} onChange={value => { setQuery(value); setPage(0); }} />
        <WorldbookSortMenu sort={sort} onChange={value => { setSort(value); setPage(0); }} />
      </div>
      <div className="airp-entry-list">
        {results.slice(current * pageSize, (current + 1) * pageSize).map(key => {
          const entry = object(entries[key]);
          const title = String(entry.comment || `条目 ${key}`);
          return (
            <div className="airp-entry airp-session-resource-row" key={key}>
              <span className="airp-session-resource-name">{title}</span>
              <Tag tone="quiet">优先级 {worldbookEntryPriority(entry)}</Tag>
              <Switch label={`启用 ${title}`} checked={!entry.disable} disabled={disabled} onChange={enabled =>
                change(patchWorldbookEntry(data, key, { disable: !enabled }))
              } />
            </div>
          );
        })}
        {!results.length && <p>没有匹配的条目。</p>}
      </div>
      {pages > 1 && <ResourcePagination page={current} pages={pages} pageSize={pageSize} onPage={setPage} onPageSize={size => { setPageSize(size); setPage(0); }} />}
    </>
  );
}

export function installSessionResourceTabs(
  ctx: Context,
  controller: Controller,
  resources: ResourceController,
  openEditors: Record<keyof typeof resourceTabs, (id: string) => Promise<void>>,
): void {
  for (const kind of ['preset', 'worldbook'] as const) {
    const tab = resourceTabs[kind];
    installSessionSidebarTab(ctx, {
      ...tab,
      kind: tab.id,
      order: kind === 'preset' ? 26 : 27,
      description: kind === 'preset' ? '切换全局预设并快速编排提示词' : '管理本局挂载并快速开关世界书条目',
      body: ({ sessionId }) => (
        <SessionResourceTab
          kind={kind}
          sessionId={sessionId}
          controller={controller}
          resources={resources}
          openEditor={openEditors[kind]}
          nativeSession={ctx.sessions.binding(sessionId as SessionId)?.session}
        />
      ),
    });
  }
}

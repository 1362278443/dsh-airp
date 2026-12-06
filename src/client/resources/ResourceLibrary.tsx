import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button, Input, IconChevronLeftOutlineRegular, StateDot } from '@deepseek-ai/dsh-client-ui-primitives';
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client';
import type { Controller } from '../core/controller.js';
import type { ResourceController } from './resource-controller.js';
import { ResourceCatalog, resourceLabels } from './ResourceCatalog.js';
import { WorldbookEditor } from './WorldbookEditor.js';
import { PresetEditor } from './preset/PresetEditor.js';
import type { DynamicMarkerGroup } from './preset/PresetPromptCard.js';
import { GlobalSettings } from '../core/GlobalSettings.js';
import { PageHeader, PageShell } from '../ui/PageLayout.js';
import { PresetCopyDialog } from './preset/PresetCopyDialog.js';
import { useDirtyGuard } from '../ui/EditorFooter.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { formatUserError } from '../ui/error-copy.js';
export const worldbooksId = 'dsh-airp:worldbooks' as MainPanelId;
export const presetsId = 'dsh-airp:presets' as MainPanelId;
export function ResourceLibrary({
  kind,
  controller,
  sessionController,
  extraMarkerGroups,
}: {
  kind: 'worldbook' | 'preset';
  controller: ResourceController;
  sessionController: Controller;
  extraMarkerGroups?: readonly DynamicMarkerGroup[];
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot),
    [error, setError] = useState('');
  const sessionState = useSyncExternalStore(sessionController.subscribe, sessionController.snapshot),
    [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const key = state.catalogViews[kind].editingKey,
    draft = key ? state.drafts.get(key) : undefined,
    screen = key ? state.screens.get(key) : undefined;
  const { guard, dialog: confirmDialog } = useDirtyGuard(Boolean(draft?.dirty), Boolean(draft?.saving));
  const [copying, setCopying] = useState<{ sourceKey: string; indices: number[] } | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const settingsRequest = useRef(false);
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = screen?.scrollTop ?? 0;
  }, [key]);
  useEffect(() => {
    if (kind !== 'preset' || !key) return;
    const shortcut = (event: KeyboardEvent) => {
      if (
        !(event.ctrlKey || event.metaKey) ||
        (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable]'))
      )
        return;
      const value = event.key.toLowerCase();
      if (value !== 'z' && value !== 'y') return;
      event.preventDefault();
      if (value === 'y' || event.shiftKey) controller.redo(key);
      else controller.undo(key);
    };
    scroll.current?.closest('main')?.addEventListener('keydown', shortcut);
    const main = scroll.current?.closest('main');
    return () => main?.removeEventListener('keydown', shortcut);
  }, [kind, key, controller]);
  const open = (id?: string) => {
    setError('');
    void controller.open(kind, id).catch(() => {});
  };
  const back = () => {
    if (!draft) return;
    guard(() => controller.discard(draft.key), {
      title: '放弃未保存的修改',
      message: '返回目录后将丢失当前未保存的修改，确认放弃？',
      confirmLabel: '放弃并返回',
    });
  };
  return (
    <PageShell className="airp-resource-library">
      {draft ? (
        <header className="airp-page-header airp-resource-header">
          <div className="airp-resource-heading">
            <Button
              className="airp-resource-back"
              aria-label="返回目录"
              icon={<IconChevronLeftOutlineRegular size={20} />}
              disabled={draft.saving}
              onClick={back}
            />
            <div className="airp-resource-heading-text">
              <span className="airp-resource-breadcrumb">{resourceLabels[kind]}</span>
              <Input
                className="airp-resource-name-input"
                aria-label="资源名称"
                value={draft.name}
                disabled={draft.saving}
                onBlur={() => controller.breakEditGroup(draft.key)}
                onChange={event => controller.edit(draft.key, { name: event.target.value }, 'name')}
              />
            </div>
          </div>
          <div className="airp-resource-save">
            {kind === 'preset' && (
              <div className="airp-preset-history">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={draft.saving || !draft.canUndo}
                  title="撤销（Ctrl/Cmd+Z）"
                  onClick={() => controller.undo(draft.key)}
                >
                  撤销
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={draft.saving || !draft.canRedo}
                  title="重做（Ctrl/Cmd+Shift+Z）"
                  onClick={() => controller.redo(draft.key)}
                >
                  重做
                </Button>
              </div>
            )}
            <span className="airp-editor-footer-status" role="status">
              <StateDot
                state={draft.saving ? 'ongoing' : draft.dirty ? 'warning' : 'done'}
                size={draft.saving ? 14 : 8}
              />
              <span>{draft.saving ? '保存中…' : draft.dirty ? '未保存' : '已保存'}</span>
            </span>
            <Button
              variant="primary"
              disabled={draft.saving || !draft.name.trim() || (!draft.dirty && !!draft.assetId)}
              onClick={() => void controller.save(draft.key).catch(() => {})}
            >
              {draft.saving ? '保存中…' : '保存'}
            </Button>
          </div>
        </header>
      ) : (
        <PageHeader
          title={resourceLabels[kind]}
          description={
            kind === 'worldbook' ? '管理世界书条目，在聊天中按需触发。' : '设置提示词顺序与格式，调整对话风格。'
          }
        />
      )}
      {(error || draft?.error || (draft && state.catalogViews[kind].error)) && (() => {
        const formatted = formatUserError(error || draft?.error || state.catalogViews[kind].error);
        return <NoticeBar tone="error" message={formatted.message} detail={formatted.detail} />;
      })()}
      {settingsOpen && sessionState.bootstrap && (
        <GlobalSettings
          scope="worldbook"
          state={sessionState}
          controller={sessionController}
          close={() => setSettingsOpen(false)}
          onWorldbookCreated={() => void controller.load('worldbook')}
        />
      )}
      {draft && screen ? (
        <div
          key={draft.key}
          className="airp-resource-scroll"
          ref={scroll}
          onScroll={event => controller.setScreen(draft.key, { scrollTop: event.currentTarget.scrollTop })}
        >
          <fieldset disabled={draft.saving} className="airp-resource-fieldset">
            {kind === 'worldbook' ? (
              <WorldbookEditor
                data={draft.data.data}
                change={data => controller.edit(draft.key, { data: { ...draft.data, data } })}
                screen={screen}
                updateScreen={patch => controller.setScreen(draft.key, patch)}
              />
            ) : (
              <PresetEditor
                data={draft.data.data}
                selectedOrder={draft.data.bindings.selectedOrder}
                selectOrder={selectedOrder =>
                  controller.edit(draft.key, {
                    data: {
                      ...draft.data,
                      bindings: {
                        ...draft.data.bindings,
                        selectedOrder,
                        unresolved: draft.data.bindings.unresolved.filter(binding => binding.field !== 'prompt_order'),
                      },
                    },
                  })
                }
                change={(data, group) => controller.edit(draft.key, { data: { ...draft.data, data } }, group)}
                breakGroup={() => controller.breakEditGroup(draft.key)}
                copy={indices => setCopying({ sourceKey: draft.key, indices })}
                screen={screen}
                updateScreen={patch => controller.setScreen(draft.key, patch)}
                extraMarkerGroups={extraMarkerGroups}
              />
            )}
          </fieldset>
        </div>
      ) : (
        <ResourceCatalog
          kind={kind}
          controller={controller}
          onOpen={open}
          actions={
            kind === 'worldbook' ? (
              <Button
                variant="outline"
                disabled={settingsLoading || state.catalogViews[kind].busy || state.catalogViews[kind].opening}
                icon={settingsLoading ? <StateDot state="ongoing" size={14} /> : undefined}
                onClick={() => {
                  if (settingsRequest.current) return;
                  settingsRequest.current = true;
                  setSettingsLoading(true);
                  setError('');
                  void sessionController.load()
                    .then(() => {
                      const failure = sessionController.snapshot().error;
                      if (failure) setError(formatUserError(failure, '读取设置失败，请重试。').message);
                      else setSettingsOpen(true);
                    })
                    .catch(reason => setError(formatUserError(reason, '读取设置失败，请重试。').message))
                    .finally(() => {
                      settingsRequest.current = false;
                      setSettingsLoading(false);
                    });
                }}
              >
                {settingsLoading ? '读取设置中…' : '世界书设置'}
              </Button>
            ) : undefined
          }
        />
      )}
      {copying && (
        <PresetCopyDialog
          controller={controller}
          sourceKey={copying.sourceKey}
          indices={copying.indices}
          close={() => setCopying(null)}
        />
      )}
      {confirmDialog}
    </PageShell>
  );
}

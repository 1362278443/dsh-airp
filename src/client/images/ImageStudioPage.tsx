import { useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client';
import { useImageState, type ImageController, type ImageStudioTab } from './image-controller.js';
import { ImageSettingsPanel, useImageSettingsDraft } from './ImageSettingsPanel.js';
import { ArtistPresetEditor } from './ArtistPresetEditor.js';
import { GlobalAppearanceManager } from './AppearancePanel.js';
import { ReferenceLibraryPanel } from './ReferenceLibraryPanel.js';
import { ImageGalleryPage } from './ImageGalleryPage.js';
import { PageHeader, PageShell, PageTabs } from '../ui/PageLayout.js';
import { EditorFooter, useDirtyGuard, type SaveStatus } from '../ui/EditorFooter.js';
import { NoticeBar } from '../ui/NoticeBar.js';

export const imageStudioId = 'dsh-airp:images' as MainPanelId;

const STUDIO_TABS = [
  { value: 'settings', label: '生图设置' },
  { value: 'presets', label: '配图预设' },
  { value: 'appearances', label: '角色形象' },
  { value: 'references', label: '参考图库' },
  { value: 'gallery', label: '作品图库' },
] as const;

export function ImageStudioPage({
  controller,
  presets,
  worldbooks,
  onOpenPresets,
}: {
  controller: ImageController;
  presets?: readonly { id: string; name: string }[];
  worldbooks?: readonly { id: string; name: string }[];
  onOpenPresets?: () => void;
}) {
  const state = useImageState(controller);
  const bindings = useImageSettingsDraft(controller);
  const [saveError, setSaveError] = useState('');
  const tab = state.studioTab;
  const { guard, dialog } = useDirtyGuard(bindings.dirty, bindings.saving);

  const selectTab = (next: ImageStudioTab) => {
    if (next === tab) return;
    if (bindings.dirty && next === 'appearances') {
      guard(
        () => {
          bindings.resetDraft();
          controller.setStudioTab(next);
        },
        {
          title: '有未保存的设置修改',
          message: '切换去管理角色形象前，需要先保存或放弃当前未保存的生图设置。是否放弃未保存修改？',
          confirmLabel: '放弃并切换',
        },
      );
      return;
    }
    controller.setStudioTab(next);
  };

  const showSettingsFooter = Boolean(bindings.draft && (tab === 'settings' || tab === 'presets'));
  const saveStatus: SaveStatus = bindings.saving
    ? 'saving'
    : bindings.dirty
      ? 'dirty'
      : bindings.saved
        ? 'saved'
        : 'idle';

  return (
    <PageShell className="airp-image-studio">
      <PageHeader
        title="剧情配图"
        description="统一配置绘图服务与画面规格，管理配图预设、角色形象、参考图与作品图库。"
      />

      <PageTabs
        items={STUDIO_TABS}
        value={tab}
        onChange={selectTab}
        label="剧情配图管理分区"
        className="airp-studio-tabs-shell"
      >
        <div className="airp-page-body airp-studio-page-body">
          {state.settings && !state.settings.enabled && (
            <NoticeBar
              tone="info"
              message="剧情配图当前处于关闭状态，开启后即可在聊天中自动或手动生成配图。"
              action={{
                label: '立即开启',
                onClick: () => {
                  void controller.toggleEnabled(true).catch(() => {});
                },
              }}
              className="airp-studio-banner"
            />
          )}

          {saveError && <NoticeBar tone="error" message={saveError} onDismiss={() => setSaveError('')} />}

          {tab === 'settings' && (
            <ImageSettingsPanel controller={controller} bindings={bindings} presets={presets} worldbooks={worldbooks} />
          )}

          {tab === 'presets' && bindings.draft && (
            <ArtistPresetEditor
              dynamicTemplates={bindings.draft.dynamicTemplates}
              onDynamicTemplatesChange={dynamicTemplates => bindings.updateDraft({ dynamicTemplates })}
              promptPrefixPresets={bindings.draft.promptPrefixPresets}
              activePromptPrefixPresetId={bindings.draft.activePromptPrefixPresetId}
              onPromptPrefixPresetsChange={promptPrefixPresets => bindings.updateDraft({ promptPrefixPresets })}
              onActivePromptPrefixPresetIdChange={activePromptPrefixPresetId =>
                bindings.updateDraft({ activePromptPrefixPresetId })
              }
              onOpenPresets={onOpenPresets}
            />
          )}

          {tab === 'appearances' && <GlobalAppearanceManager controller={controller} />}
          {tab === 'references' && <ReferenceLibraryPanel controller={controller} />}
          {tab === 'gallery' && <ImageGalleryPage controller={controller} embedded />}
        </div>
      </PageTabs>

      {showSettingsFooter && saveStatus !== 'idle' && (
        <footer className="airp-settings-page-footer airp-studio-footer">
          <EditorFooter
            status={saveStatus}
            compact
            canSave={bindings.dirty}
            saveLabel="保存设置"
            onSave={() => {
              setSaveError('');
              void bindings.saveDraft().catch(reason => {
                setSaveError(reason instanceof Error ? reason.message : String(reason));
              });
            }}
            extra={
              <Button size="sm" variant="ghost" disabled={bindings.saving || !bindings.dirty} onClick={bindings.resetDraft}>
                撤销修改
              </Button>
            }
          />
        </footer>
      )}

      {dialog}
    </PageShell>
  );
}

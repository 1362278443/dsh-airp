import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  Button,
  Checkbox,
  DisclosureRow,
  IconChevronDownOutlineRegular,
  Input,
  Modal,
  Switch,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { SettingsData, TextColorSettings } from '../../shared/core/model.js';
import { QUOTE_COLOR_PRESETS, resolveTextColorSettings } from '../../shared/core/text-colors.js';
import type { Controller, PageState } from './controller.js';
import { rpc } from './api.js';
import { PageSearch, PageTabs } from '../ui/PageLayout.js';
import { SelectMenu, type SelectOption } from '../ui/SelectMenu.js';
import { HelpTip } from '../ui/HelpTip.js';
import { Collapsible } from '../ui/Collapsible.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { EditorFooter, useDirtyGuard, type SaveStatus } from '../ui/EditorFooter.js';
import { formatUserError, type UserError } from '../ui/error-copy.js';
import { createResourceData } from '../resources/resource-edit.js';
import { useImageState, type ImageController } from '../images/image-controller.js';

type WorldInfoKey = keyof SettingsData['worldInfo'];

interface WorldInfoFieldSpec {
  key: WorldInfoKey;
  label: string;
  help?: string;
  unit?: string;
  options?: readonly SelectOption[];
}

const CHARACTER_STRATEGY_OPTIONS: readonly SelectOption[] = [
  { value: '0', label: '按顺序混排' },
  { value: '1', label: '角色书优先' },
  { value: '2', label: '全局书优先' },
];

const COMMON_WORLD_FIELDS: readonly WorldInfoFieldSpec[] = [
  { key: 'depth', label: '扫描深度', unit: '条', help: '每轮向上扫描最近多少条消息以匹配关键词。' },
  { key: 'budgetPercent', label: '上下文占比', unit: '%', help: '世界书内容最多占用上下文长度的比例。' },
  { key: 'budgetCap', label: '字数上限', help: '世界书内容的绝对上限，设为 0 表示仅按上下文占比限制。' },
  { key: 'recursive', label: '递归扫描', help: '允许已激活条目的正文继续触发其他条目。' },
];

const ADVANCED_WORLD_FIELDS: readonly WorldInfoFieldSpec[] = [
  { key: 'maxRecursion', label: '最大递归次数', unit: '层', help: '递归触发允许的最大层数，0 表示不限制。' },
  { key: 'minActivations', label: '最少激活条目', unit: '条', help: '每轮至少尝试激活的条目数，设为 0 关闭。' },
  { key: 'minActivationsDepthMax', label: '扩深上限', unit: '条', help: '为凑够最少条目，最多继续向前扫描的消息条数。' },
  { key: 'caseSensitive', label: '区分大小写' },
  { key: 'matchWholeWords', label: '全词匹配', help: '关键词必须整词命中，例如 cat 不会命中 category。' },
  { key: 'useGroupScoring', label: '分组评分', help: '同一分组内的条目按权重竞争，仅保留得分最高的条目。' },
  {
    key: 'characterStrategy',
    label: '角色书优先策略',
    options: CHARACTER_STRATEGY_OPTIONS,
    help: '决定角色自带世界书与全局世界书的排序方式。',
  },
  { key: 'includeNames', label: '扫描包含名字', help: '扫描关键词时同时检查发言角色的名称。' },
  { key: 'overflowAlert', label: '预算溢出提示', help: '世界书内容超出预算上限时给出提醒。' },
];

/** Shared AIRP settings for all chats. */
function ImageModuleToggleRow({
  imageController,
  disabled,
  onOpenStudio,
  onError,
}: {
  imageController: ImageController;
  disabled: boolean;
  onOpenStudio?: () => void;
  onError: (error: UserError) => void;
}) {
  const imageState = useImageState(imageController);
  const [toggling, setToggling] = useState(false);
  useEffect(() => {
    if (!imageState.settings && !imageState.loading) {
      void imageController.loadSettings().catch(() => {});
    }
  }, [imageController, imageState.settings, imageState.loading]);
  const enabled = imageState.settings?.enabled ?? false;
  return (
    <div className="airp-setting-toggle">
      <div className="airp-setting-text">
        <span className="airp-setting-title">剧情配图</span>
        <span className="airp-setting-desc">开启后可在左侧「剧情配图」统一管理绘图服务、配图预设、角色形象、参考图与作品图库。</span>
      </div>
      <div className="airp-setting-inline-actions">
        {enabled && onOpenStudio && (
          <Button size="sm" variant="ghost" disabled={disabled || toggling} onClick={onOpenStudio}>
            打开配图管理
          </Button>
        )}
        <Switch
          label="剧情配图"
          checked={enabled}
          disabled={disabled || toggling || (!imageState.settings && imageState.loading)}
          onChange={next => {
            setToggling(true);
            void imageController
              .toggleEnabled(next)
              .catch(reason => onError(formatUserError(reason, '无法更新剧情配图开关，请重试。')))
              .finally(() => setToggling(false));
          }}
        />
      </div>
    </div>
  );
}

export function GlobalSettings({
  state,
  controller,
  imageController,
  onOpenImageStudio,
  close,
  inline = false,
  scope = 'plugin',
  onWorldbookCreated,
}: {
  state: PageState;
  controller: Controller;
  imageController?: ImageController;
  onOpenImageStudio?: () => void;
  close: () => void;
  inline?: boolean;
  scope?: 'plugin' | 'worldbook';
  onWorldbookCreated?: (id: string) => void;
}) {
  const liveState = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const bootstrap = liveState.bootstrap ?? state.bootstrap!;
  const [original, setOriginal] = useState(() => bootstrap.settings);
  const [settings, setSettings] = useState(() => structuredClone(original.data));
  const [error, setError] = useState<UserError | null>(null);
  const [saving, setSaving] = useState(false);
  const [section, setSection] = useState('bindings');
  const [query, setQuery] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [newBookName, setNewBookName] = useState('');
  const [creatingBook, setCreatingBook] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const { guard, dialog: confirmDialog } = useDirtyGuard(dirty, saving || creatingBook);
  const dismiss = () => guard(close);

  const books = bootstrap.assets.filter(asset => asset.kind === 'worldbook');
  const filteredBooks = books.filter(book => book.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  const presetOptions: SelectOption[] = bootstrap.assets
    .filter(asset => asset.kind === 'preset')
    .map(asset => ({ value: asset.id, label: asset.name }));
  const personaOptions: SelectOption[] = [
    { value: '', label: '内置默认' },
    ...bootstrap.assets
      .filter(asset => asset.kind === 'persona')
      .map(asset => ({ value: asset.id, label: asset.name })),
  ];

  const write = (update: Partial<typeof settings>) => {
    if (saving) return;
    setDirty(true);
    setSaved(false);
    setSettings(old => ({ ...old, ...update }));
  };
  const reset = () => {
    setSettings(structuredClone(original.data));
    setDirty(false);
    setSaved(false);
    setError(null);
  };

  async function createWorldbook() {
    const trimmed = newBookName.trim();
    if (!trimmed || saving || creatingBook) return;
    setCreatingBook(true);
    setError(null);
    try {
      const created = await rpc('saveAsset', {
        kind: 'worldbook',
        name: trimmed,
        data: createResourceData('worldbook'),
      });
      const latestBootstrap = await rpc('bootstrap', {});
      controller.update({ bootstrap: latestBootstrap });
      setNewBookName('');
      setDirty(true);
      setSaved(false);
      setSettings(old => ({
        ...old,
        globalWorldbookIds: old.globalWorldbookIds.includes(created.id)
          ? old.globalWorldbookIds
          : [...old.globalWorldbookIds, created.id],
      }));
      onWorldbookCreated?.(created.id);
    } catch (reason) {
      setError(formatUserError(reason, '无法新建世界书，请重试。'));
    } finally {
      setCreatingBook(false);
    }
  }

  async function save() {
    if (saving || creatingBook || !dirty) return;
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const result = await rpc('saveSettings', {
        expectedRevision: original.revision,
        expectedContentHash: original.contentHash,
        settings,
      });
      setOriginal(result);
      setSettings(structuredClone(result.data));
      setDirty(false);
      setSaved(true);
      const latestBootstrap = controller.snapshot().bootstrap;
      if (latestBootstrap) controller.update({ bootstrap: { ...latestBootstrap, settings: result } });
      if (!inline) {
        await controller.load();
        close();
      } else if (result.data.defaultPersonaId !== original.data.defaultPersonaId) {
        const sessionId = controller.snapshot().current?.session.id;
        if (sessionId) void controller.select(sessionId, false);
      }
    } catch (reason) {
      setError(formatUserError(reason, '无法保存设置，请重试。'));
    } finally {
      setSaving(false);
    }
  }

  const renderWorldField = (field: WorldInfoFieldSpec) => {
    const value = settings.worldInfo[field.key];
    const title = (
      <div className="airp-setting-text">
        <div className="airp-setting-title-row">
          <span className="airp-setting-title">{field.label}</span>
          {field.help && <HelpTip label={`${field.label}说明`}>{field.help}</HelpTip>}
        </div>
      </div>
    );
    if (typeof value === 'boolean') {
      return (
        <div className="airp-setting-toggle" key={field.key}>
          {title}
          <Switch
            label={field.label}
            checked={value}
            disabled={saving}
            onChange={next => write({ worldInfo: { ...settings.worldInfo, [field.key]: next } })}
          />
        </div>
      );
    }
    if (field.options) {
      return (
        <div className="airp-setting" key={field.key}>
          {title}
          <div className="airp-global-settings-control">
            <SelectMenu
              ariaLabel={field.label}
              value={String(value)}
              options={field.options}
              disabled={saving}
              align="end"
              onChange={next => write({ worldInfo: { ...settings.worldInfo, [field.key]: Number(next) } })}
            />
          </div>
        </div>
      );
    }
    return (
      <div className="airp-setting" key={field.key}>
        {title}
        <div className="airp-setting-number-field">
          <Input
            className="airp-setting-number-input"
            type="number"
            min={0}
            aria-label={field.label}
            value={value}
            onChange={event =>
              write({ worldInfo: { ...settings.worldInfo, [field.key]: Number(event.target.value) } })
            }
          />
          {field.unit && <span className="airp-setting-unit">{field.unit}</span>}
        </div>
      </div>
    );
  };

  const saveStatus: SaveStatus = saving ? 'saving' : dirty ? 'dirty' : saved ? 'saved' : 'idle';
  const footer = (
    <EditorFooter
      status={saveStatus}
      compact={inline}
      canSave={dirty && !creatingBook}
      onSave={() => void save()}
      onCancel={inline ? undefined : dismiss}
      extra={
        inline ? (
          <Button size="sm" variant="ghost" onClick={reset} disabled={saving || !dirty}>
            撤销修改
          </Button>
        ) : undefined
      }
    />
  );

  const fields = (
    <fieldset disabled={saving} className="airp-resource-fieldset">
      {error && (
        <NoticeBar
          tone="error"
          message={error.message}
          detail={error.detail}
          onDismiss={() => setError(null)}
          className="airp-global-settings-notice"
        />
      )}
      {scope === 'plugin' && (
        <>
          <div className="airp-setting">
            <div className="airp-setting-text">
              <span className="airp-setting-title">当前预设</span>
              <span className="airp-setting-desc">所有聊天统一使用此预设，切换后用于后续生成。</span>
            </div>
            <div className="airp-global-settings-control">
              <SelectMenu
                ariaLabel="当前预设"
                value={settings.defaultPresetId ?? ''}
                options={presetOptions}
                placeholder="请选择预设"
                searchPlaceholder="搜索预设"
                emptyLabel="没有匹配的预设"
                disabled={saving}
                align="end"
                onChange={next => write({ defaultPresetId: next || null })}
              />
            </div>
          </div>
          <div className="airp-setting">
            <div className="airp-setting-text">
              <span className="airp-setting-title">全局人设</span>
              <span className="airp-setting-desc">所有 AIRP 聊天中「我」的身份，留空则使用内置人设。</span>
            </div>
            <div className="airp-global-settings-control">
              <SelectMenu
                ariaLabel="全局人设"
                value={settings.defaultPersonaId ?? ''}
                options={personaOptions}
                searchPlaceholder="搜索人设"
                emptyLabel="没有匹配的人设"
                disabled={saving}
                align="end"
                onChange={next => write({ defaultPersonaId: next || null })}
              />
            </div>
          </div>
          {(() => {
            const textColors: TextColorSettings = resolveTextColorSettings(settings.textColors);
            const updateTextColors = (patch: Partial<TextColorSettings>) =>
              write({ textColors: { ...textColors, ...patch } });
            const isPreset = QUOTE_COLOR_PRESETS.some(preset => preset.value === textColors.quoteColor);
            const previewColor =
              textColors.quoteColor || 'var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary, currentColor))';
            return (
              <>
                <div className="airp-setting-toggle">
                  <div className="airp-setting-text">
                    <span className="airp-setting-title">引号染色</span>
                    <span className="airp-setting-desc">为聊天正文中的中英文引号对白自动着色，不修改消息原文。</span>
                  </div>
                  <Switch
                    label="引号染色"
                    checked={textColors.enabled}
                    disabled={saving}
                    onChange={enabled => updateTextColors({ enabled })}
                  />
                </div>
                <Collapsible open={textColors.enabled}>
                  <div className="airp-setting-stacked airp-quote-color-setting">
                    <div className="airp-quote-color-row">
                      <span className="airp-setting-title">引号颜色</span>
                      <div className="airp-quote-color-swatches" role="radiogroup" aria-label="引号颜色预设">
                        {QUOTE_COLOR_PRESETS.map(preset => {
                          const active = textColors.quoteColor === preset.value;
                          return (
                            <button
                              key={preset.label}
                              type="button"
                              role="radio"
                              aria-checked={active}
                              className="airp-quote-swatch"
                              data-active={active ? 'true' : undefined}
                              disabled={saving}
                              onClick={() => updateTextColors({ quoteColor: preset.value })}
                            >
                              <span
                                className="airp-quote-swatch-dot"
                                style={{ backgroundColor: preset.swatch }}
                                aria-hidden="true"
                              />
                              <span>{preset.label}</span>
                            </button>
                          );
                        })}
                        <label className="airp-quote-swatch airp-quote-swatch-custom" data-active={!isPreset ? 'true' : undefined}>
                          <input
                            type="color"
                            aria-label="自定义引号颜色"
                            value={/^#[0-9a-fA-F]{6}$/.test(textColors.quoteColor) ? textColors.quoteColor : '#4d6bfe'}
                            disabled={saving}
                            onChange={event => updateTextColors({ quoteColor: event.target.value })}
                          />
                          <span>自定义</span>
                        </label>
                      </div>
                    </div>
                    <p className="airp-quote-color-preview" aria-label="引号染色效果预览">
                      她抬头看了你一眼，轻声说：
                      <span style={{ color: previewColor }}>“今天的风有点凉，要不要进去坐会儿？”</span>
                    </p>
                  </div>
                </Collapsible>
              </>
            );
          })()}
          {imageController && (
            <ImageModuleToggleRow
              imageController={imageController}
              disabled={saving}
              onOpenStudio={onOpenImageStudio}
              onError={setError}
            />
          )}
        </>
      )}
      {scope === 'worldbook' && (
        <>
          <div hidden={section !== 'bindings'}>
            <div className="airp-setting-stacked">
              <span className="airp-setting-title">全局世界书</span>
              <span className="airp-setting-desc">每个聊天都会加载的设定集，适合放跨角色的世界观。</span>
              <PageSearch label="搜索全局世界书" placeholder="搜索世界书名称" value={query} onChange={setQuery} />
              <div className="airp-check-list" role="group" aria-label="全局世界书">
                {books.length === 0 ? (
                  <div className="airp-worldbook-empty-create">
                    <p className="airp-setting-desc">还没有世界书，可以直接新建并自动勾选。</p>
                    <div className="airp-worldbook-quick-create">
                      <Input
                        aria-label="新世界书名称"
                        placeholder="输入世界书名称"
                        value={newBookName}
                        disabled={saving || creatingBook}
                        onChange={event => setNewBookName(event.target.value)}
                        onKeyDown={event => {
                          if (event.key === 'Enter' && newBookName.trim() && !saving && !creatingBook) {
                            event.preventDefault();
                            void createWorldbook();
                          }
                        }}
                      />
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={saving || creatingBook || !newBookName.trim()}
                        onClick={() => void createWorldbook()}
                      >
                        {creatingBook ? '创建中…' : '新建世界书'}
                      </Button>
                    </div>
                  </div>
                ) : filteredBooks.length === 0 ? (
                  <p className="airp-setting-desc">没有匹配「{query}」的世界书。</p>
                ) : (
                  filteredBooks.map(book => (
                    <Checkbox
                      key={book.id}
                      label={book.name}
                      checked={settings.globalWorldbookIds.includes(book.id)}
                      onChange={next =>
                        write({
                          globalWorldbookIds: next
                            ? [...settings.globalWorldbookIds, book.id]
                            : settings.globalWorldbookIds.filter(id => id !== book.id),
                        })
                      }
                    />
                  ))
                )}
              </div>
            </div>
          </div>
          <div hidden={section !== 'scan'}>
            {COMMON_WORLD_FIELDS.map(renderWorldField)}
            <div className="airp-settings-advanced">
              <DisclosureRow
                icon={<IconChevronDownOutlineRegular size={16} />}
                title="高级设置"
                open={advancedOpen}
                expandable
                expandOnRowClick
                onToggle={() => setAdvancedOpen(open => !open)}
                rowClassName="airp-settings-advanced-row"
              />
              <Collapsible open={advancedOpen} className="airp-settings-advanced-body">
                {ADVANCED_WORLD_FIELDS.map(renderWorldField)}
              </Collapsible>
            </div>
          </div>
        </>
      )}
    </fieldset>
  );

  const content = (
    <div className="airp-global-settings">
      {scope === 'worldbook' ? (
        <PageTabs
          items={[
            { value: 'bindings', label: '世界书绑定' },
            { value: 'scan', label: '扫描参数' },
          ]}
          value={section}
          onChange={setSection}
          label="世界书设置分区"
        >
          {fields}
        </PageTabs>
      ) : (
        fields
      )}
    </div>
  );

  if (inline)
    return (
      <section data-airp className="airp-settings-page">
        {content}
        {saveStatus !== 'idle' && <footer className="airp-settings-page-footer">{footer}</footer>}
      </section>
    );

  return (
    <Modal
      open
      title={scope === 'worldbook' ? '世界书设置' : 'AIRP 全局设置'}
      closeLabel="关闭"
      onClose={dismiss}
      className={
        scope === 'worldbook'
          ? 'airp-modal airp-modal-md airp-settings-dialog'
          : 'airp-modal airp-resource-dialog airp-settings-dialog'
      }
      contentClassName="airp-modal-content"
      description={
        scope === 'worldbook'
          ? '选择全局世界书，调整关键词扫描与内容预算。'
          : '当前预设和全局人设用于所有 AIRP 聊天。'
      }
      footer={footer}
    >
      {content}
      {confirmDialog}
    </Modal>
  );
}

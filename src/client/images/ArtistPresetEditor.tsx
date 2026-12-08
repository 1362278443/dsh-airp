import { useState } from 'react';
import {
  Button,
  IconChevronRightOutlineRegular,
  IconCopyOutlineRegular,
  IconPlusOutlineRegular,
  IconTrashOutlineRegular,
  Input,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives';
import { DEFAULT_IMAGE_DYNAMIC_TEMPLATES, type ImageDynamicMarkerTemplates, type PromptPrefixPreset } from '../../shared/images/index.js';

export interface ArtistPresetEditorProps {
  dynamicTemplates: ImageDynamicMarkerTemplates;
  onDynamicTemplatesChange: (templates: ImageDynamicMarkerTemplates) => void;
  promptPrefixPresets: PromptPrefixPreset[];
  activePromptPrefixPresetId: string;
  onPromptPrefixPresetsChange: (presets: PromptPrefixPreset[]) => void;
  onActivePromptPrefixPresetIdChange: (id: string) => void;
  onOpenPresets?: () => void;
}

interface DynamicTemplateField {
  key: keyof ImageDynamicMarkerTemplates;
  label: string;
  hint: string;
  rows: number;
}

const DYNAMIC_TEMPLATE_GROUPS: readonly {
  id: string;
  title: string;
  subtitle: string;
  fields: readonly DynamicTemplateField[];
}[] = [
  {
    id: 'imageAppearances',
    title: '角色形象档案',
    subtitle: 'imageAppearances · 留空则不注入；无角色档案时自动跳过',
    fields: [
      { key: 'appearancesWrapper', label: '外层包裹模板', hint: '可用占位符：{{items}}', rows: 2 },
      {
        key: 'appearanceItem',
        label: '单条角色模板',
        hint: '可用占位符：{{name}}、{{aliases}}、{{locked}}、{{tags}}、{{fandom}}、{{sex}}、{{hair}}、{{eyes}}、{{skin}}、{{body}}、{{extra}}、{{outfit}}，支持 {{#字段}}…{{/字段}} 条件段',
        rows: 3,
      },
    ],
  },
  {
    id: 'imageTargetStory',
    title: '目标剧情正文',
    subtitle: 'imageTargetStory · 后台规划与单图重写各自使用对应模板',
    fields: [
      { key: 'targetStoryPlan', label: '后台规划正文模板', hint: '可用占位符：{{story}}（含 ⟦P1⟧ 段落标记）、{{rawStory}}（原文）', rows: 3 },
      { key: 'targetStoryRewrite', label: '单图重写正文模板', hint: '可用占位符：{{story}}、{{slot}}（槽位 JSON）、{{prompt}}、{{negative}}、{{characters}}', rows: 3 },
    ],
  },
  {
    id: 'imageInstruction',
    title: '生图补充要求',
    subtitle: 'imageInstruction · 仅手动填写补充要求时渲染',
    fields: [{ key: 'instruction', label: '补充要求模板', hint: '可用占位符：{{instruction}}', rows: 2 }],
  },
  {
    id: 'imageConstraints',
    title: '生图运行约束',
    subtitle: 'imageConstraints · 按当前模式、每楼上限与后端能力动态展开',
    fields: [
      {
        key: 'constraints',
        label: '运行约束模板',
        hint: '可用占位符：{{task}}、{{backend}}、{{maxImages}}，条件段：{{#isBackgroundPlan}}、{{#isRewrite}}、{{#isForeground}}、{{#supportsCharacters}}、{{#supportsNegative}}',
        rows: 4,
      },
    ],
  },
];

export function ArtistPresetEditor({
  dynamicTemplates,
  onDynamicTemplatesChange,
  promptPrefixPresets,
  activePromptPrefixPresetId,
  onPromptPrefixPresetsChange,
  onActivePromptPrefixPresetIdChange,
  onOpenPresets,
}: ArtistPresetEditorProps) {
  const [openPresets, setOpenPresets] = useState<Record<string, boolean>>({});
  const [openTemplates, setOpenTemplates] = useState<Record<string, boolean>>({});
  const updateTemplate = (key: keyof ImageDynamicMarkerTemplates, value: string) =>
    onDynamicTemplatesChange({ ...dynamicTemplates, [key]: value });
  return (
    <div className="airp-studio-stack airp-studio-sections" data-airp-swipe-ignore="true">
      <section className="airp-studio-group">
        <div className="airp-studio-group-head">
          <div>
            <h3>生图提示词预设</h3>
            <p>
              生图提示词预设已统一使用 AIRP 预设库。开启剧情配图后，可在预设的「添加提示词 → 剧情配图动态内容」中自由编排角色形象档案、目标剧情正文、生图补充要求、生图运行约束。
            </p>
          </div>
          {onOpenPresets && (
            <Button size="sm" variant="outline" onClick={onOpenPresets}>
              打开预设库
            </Button>
          )}
        </div>
      </section>

      <section className="airp-studio-group">
        <div className="airp-studio-group-head">
          <div>
            <h3>生图动态内容模板</h3>
            <p>自定义 4 个生图动态内容注入到预设时的渲染格式，支持占位符与条件段；留空则该项不输出。已保存的模板保持当前内容，可通过「全部恢复默认」采用新版通用模板。</p>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => onDynamicTemplatesChange({ ...DEFAULT_IMAGE_DYNAMIC_TEMPLATES })}
          >
            全部恢复默认
          </Button>
        </div>

        <div>
          {DYNAMIC_TEMPLATE_GROUPS.map(group => {
            const isOpen = openTemplates[group.id] ?? false;
            return (
              <div key={group.id} className="airp-entry airp-studio-entry">
                <div className="airp-entry-head">
                  <button
                    type="button"
                    className="airp-entry-open"
                    aria-expanded={isOpen}
                    onClick={() => setOpenTemplates(prev => ({ ...prev, [group.id]: !isOpen }))}
                  >
                    <IconChevronRightOutlineRegular
                      size={14}
                      className={isOpen ? 'airp-studio-chevron-open' : undefined}
                    />
                    <div className="airp-entry-identity">
                      <span className="airp-entry-title">{group.title}</span>
                      <span className="airp-entry-subtitle">{group.subtitle}</span>
                    </div>
                  </button>
                  <Tag tone="info">{group.id}</Tag>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      const patch: Partial<ImageDynamicMarkerTemplates> = {};
                      for (const field of group.fields) patch[field.key] = DEFAULT_IMAGE_DYNAMIC_TEMPLATES[field.key];
                      onDynamicTemplatesChange({ ...dynamicTemplates, ...patch });
                    }}
                  >
                    恢复默认
                  </Button>
                </div>

                {isOpen && (
                  <div className="airp-entry-form airp-studio-stack">
                    {group.fields.map(field => (
                      <div key={field.key} className="airp-studio-field">
                        <label className="airp-studio-label" htmlFor={`dyn-tpl-${field.key}`}>
                          {field.label}
                        </label>
                        <textarea
                          id={`dyn-tpl-${field.key}`}
                          className="airp-code"
                          rows={field.rows}
                          value={dynamicTemplates[field.key]}
                          onChange={event => updateTemplate(field.key, event.target.value)}
                        />
                        <span className="airp-field-hint">{field.hint}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <section className="airp-studio-group">
        <div className="airp-studio-group-head">
          <div>
            <h3>提示词前后缀预设</h3>
            <p>全局共享、适用于全部生图服务；保存画风正面前缀、正面后缀（Quality Tags）与负面提示词并随时切换启用。</p>
          </div>
          <Button
            size="sm"
            variant="outline"
            icon={<IconPlusOutlineRegular size={14} />}
            onClick={() => {
              const id = crypto.randomUUID();
              const preset: PromptPrefixPreset = {
                id,
                name: `前后缀预设 ${promptPrefixPresets.length + 1}`,
                positivePrefix: '',
                positiveSuffix: '',
                negativePrefix: '',
              };
              onPromptPrefixPresetsChange([...promptPrefixPresets, preset]);
              if (!activePromptPrefixPresetId) onActivePromptPrefixPresetIdChange(id);
              setOpenPresets(prev => ({ ...prev, [id]: true }));
            }}
          >
            新建前后缀预设
          </Button>
        </div>

        {promptPrefixPresets.length === 0 ? (
          <p className="airp-setting-desc">
            暂无已保存预设，点击右上角「新建前后缀预设」可保存多套画风前后缀，切换生图服务时自动共享。
          </p>
        ) : (
          <div className="airp-studio-entry-list">
            {promptPrefixPresets.map(preset => {
              const isOpen = openPresets[preset.id] ?? false;
              const isActive = preset.id === activePromptPrefixPresetId;
              const updatePreset = (patch: Partial<PromptPrefixPreset>) =>
                onPromptPrefixPresetsChange(promptPrefixPresets.map(item => (item.id === preset.id ? { ...item, ...patch } : item)));
              const summary = [
                preset.positivePrefix.trim() ? `Prefix: ${preset.positivePrefix.trim()}` : '',
                preset.positiveSuffix.trim() ? `Suffix: ${preset.positiveSuffix.trim()}` : '',
                preset.negativePrefix.trim() ? `Negative: ${preset.negativePrefix.trim()}` : '',
              ]
                .filter(Boolean)
                .join(' · ');
              return (
                <div key={preset.id} className="airp-entry airp-studio-entry">
                  <div className="airp-entry-head">
                    <button
                      type="button"
                      className="airp-entry-open"
                      aria-expanded={isOpen}
                      onClick={() => setOpenPresets(prev => ({ ...prev, [preset.id]: !isOpen }))}
                    >
                      <IconChevronRightOutlineRegular
                        size={14}
                        className={isOpen ? 'airp-studio-chevron-open' : undefined}
                      />
                      <div className="airp-entry-identity">
                        <span className="airp-entry-title">{preset.name || '未命名预设'}</span>
                        <span className="airp-entry-subtitle">{summary || '尚未填写前后缀内容'}</span>
                      </div>
                    </button>
                    {isActive ? (
                      <>
                        <Tag tone="info">当前启用</Tag>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => onActivePromptPrefixPresetIdChange('')}
                        >
                          停用
                        </Button>
                      </>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => onActivePromptPrefixPresetIdChange(preset.id)}
                      >
                        启用
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      title="复制预设"
                      aria-label={`复制 ${preset.name}`}
                      icon={<IconCopyOutlineRegular size={14} />}
                      onClick={() => {
                        const id = crypto.randomUUID();
                        onPromptPrefixPresetsChange([
                          ...promptPrefixPresets,
                          {
                            ...preset,
                            id,
                            name: `${preset.name || '未命名预设'}（副本）`,
                          },
                        ]);
                        setOpenPresets(prev => ({ ...prev, [id]: true }));
                      }}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      title="删除预设"
                      aria-label={`删除 ${preset.name}`}
                      icon={<IconTrashOutlineRegular size={14} />}
                      onClick={() => {
                        onPromptPrefixPresetsChange(promptPrefixPresets.filter(item => item.id !== preset.id));
                        if (isActive) onActivePromptPrefixPresetIdChange('');
                      }}
                    />
                  </div>

                  {isOpen && (
                    <div className="airp-entry-form airp-studio-stack">
                      <div className="airp-studio-field">
                        <label className="airp-studio-label" htmlFor={`prefix-name-${preset.id}`}>
                          预设名称
                        </label>
                        <Input
                          id={`prefix-name-${preset.id}`}
                          className="airp-studio-input"
                          value={preset.name}
                          onChange={event => updatePreset({ name: event.target.value })}
                        />
                      </div>
                      <div className="airp-studio-field">
                        <label className="airp-studio-label" htmlFor={`prefix-pos-${preset.id}`}>
                          正面提示词前缀（Positive Prefix，可选）
                        </label>
                        <textarea
                          id={`prefix-pos-${preset.id}`}
                          rows={2}
                          placeholder="拼在正面提示词最前面，例如：artist:..., watercolor, soft lighting"
                          value={preset.positivePrefix}
                          onChange={event => updatePreset({ positivePrefix: event.target.value })}
                        />
                      </div>
                      <div className="airp-resource-fields">
                        <div className="airp-studio-field">
                          <label className="airp-studio-label" htmlFor={`prefix-suf-${preset.id}`}>
                            正面提示词后缀 / Quality Tags（Positive Suffix，可选）
                          </label>
                          <textarea
                            id={`prefix-suf-${preset.id}`}
                            rows={2}
                            placeholder="拼在正面提示词最后；NovelAI 留空时使用模型默认 Quality Tags"
                            value={preset.positiveSuffix}
                            onChange={event => updatePreset({ positiveSuffix: event.target.value })}
                          />
                        </div>
                        <div className="airp-studio-field">
                          <label className="airp-studio-label" htmlFor={`prefix-neg-${preset.id}`}>
                            负面提示词前缀（Negative Prompt，可选）
                          </label>
                          <textarea
                            id={`prefix-neg-${preset.id}`}
                            rows={2}
                            placeholder="拼在负面提示词最前面；NovelAI 会追加在模型默认负面词前（V5 Medium 锁定官方默认）"
                            value={preset.negativePrefix}
                            onChange={event => updatePreset({ negativePrefix: event.target.value })}
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

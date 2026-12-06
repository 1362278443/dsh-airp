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
import { DEFAULT_IMAGE_DYNAMIC_TEMPLATES, type ImageDynamicMarkerTemplates, type NaiArtistPreset } from '../../shared/images/index.js';
import { imageAssetUrl } from './image-controller.js';

export interface ArtistPresetEditorProps {
  dynamicTemplates: ImageDynamicMarkerTemplates;
  onDynamicTemplatesChange: (templates: ImageDynamicMarkerTemplates) => void;
  artistPresets: NaiArtistPreset[];
  onArtistPresetsChange: (presets: NaiArtistPreset[]) => void;
  usedArtistIds?: ReadonlySet<string>;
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
  artistPresets,
  onArtistPresetsChange,
  usedArtistIds,
  onOpenPresets,
}: ArtistPresetEditorProps) {
  const [openArtists, setOpenArtists] = useState<Record<string, boolean>>({});
  const [openTemplates, setOpenTemplates] = useState<Record<string, boolean>>({});
  const updateTemplate = (key: keyof ImageDynamicMarkerTemplates, value: string) =>
    onDynamicTemplatesChange({ ...dynamicTemplates, [key]: value });
  return (
    <div className="airp-studio-stack" data-airp-swipe-ignore="true">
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
            <p>自定义 4 个生图动态内容注入到预设时的渲染格式，支持占位符与条件段；留空则该项不输出。</p>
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
            <h3>画风预设库（NovelAI）</h3>
            <p>保存常用的画风标签、画质增强词与排除词，可在生图方案中直接选用。</p>
          </div>
          <Button
            size="sm"
            variant="outline"
            icon={<IconPlusOutlineRegular size={14} />}
            onClick={() => {
              const id = crypto.randomUUID();
              onArtistPresetsChange([...artistPresets, { id, name: '新建画风预设', prompt: '' }]);
              setOpenArtists(prev => ({ ...prev, [id]: true }));
            }}
          >
            新建画风预设
          </Button>
        </div>

        <div>
          {artistPresets.map(artist => {
            const isOpen = openArtists[artist.id] ?? false;
            const inUse = usedArtistIds?.has(artist.id) ?? false;
            const updateArtist = (patch: Partial<NaiArtistPreset>) =>
              onArtistPresetsChange(artistPresets.map(item => (item.id === artist.id ? { ...item, ...patch } : item)));
            return (
              <div key={artist.id} className="airp-entry airp-studio-entry">
                <div className="airp-entry-head">
                  <button
                    type="button"
                    className="airp-entry-open"
                    aria-expanded={isOpen}
                    onClick={() => setOpenArtists(prev => ({ ...prev, [artist.id]: !isOpen }))}
                  >
                    <IconChevronRightOutlineRegular
                      size={14}
                      className={isOpen ? 'airp-studio-chevron-open' : undefined}
                    />
                    <div className="airp-entry-identity">
                      <span className="airp-entry-title">{artist.name || '未命名画风'}</span>
                      {artist.prompt && <span className="airp-entry-subtitle">{artist.prompt}</span>}
                    </div>
                  </button>
                  {artist.builtin && <Tag tone="neutral">内置</Tag>}
                  {inUse && <Tag tone="info">方案使用中</Tag>}
                  <Button
                    size="sm"
                    variant="ghost"
                    title="复制画风预设"
                    aria-label={`复制 ${artist.name}`}
                    icon={<IconCopyOutlineRegular size={14} />}
                    onClick={() => {
                      const id = crypto.randomUUID();
                      onArtistPresetsChange([
                        ...artistPresets,
                        {
                          ...artist,
                          id,
                          name: `${artist.name}（副本）`,
                          builtin: false,
                          hasPreview: false,
                        },
                      ]);
                      setOpenArtists(prev => ({ ...prev, [id]: true }));
                    }}
                  />
                  {!artist.builtin && (
                    <Button
                      size="sm"
                      variant="ghost"
                      title={inUse ? '当前有方案正在使用此画风' : '删除画风预设'}
                      aria-label={`删除 ${artist.name}`}
                      disabled={inUse}
                      icon={<IconTrashOutlineRegular size={14} />}
                      onClick={() => onArtistPresetsChange(artistPresets.filter(item => item.id !== artist.id))}
                    />
                  )}
                </div>

                {isOpen && (
                  <div className="airp-entry-form airp-studio-stack">
                    {artist.hasPreview && (
                      <img
                        className="airp-img-artist-preview"
                        alt={artist.name}
                        src={imageAssetUrl('artist-preview', artist.id)}
                        loading="lazy"
                      />
                    )}
                    <div className="airp-studio-field">
                      <label className="airp-studio-label" htmlFor={`artist-name-${artist.id}`}>
                        画风名称
                      </label>
                      <Input
                        id={`artist-name-${artist.id}`}
                        className="airp-studio-input"
                        disabled={artist.builtin}
                        value={artist.name}
                        onChange={event => updateArtist({ name: event.target.value })}
                      />
                    </div>
                    <div className="airp-studio-field">
                      <label className="airp-studio-label" htmlFor={`artist-prompt-${artist.id}`}>
                        画风描述词
                      </label>
                      <textarea
                        id={`artist-prompt-${artist.id}`}
                        rows={3}
                        disabled={artist.builtin}
                        placeholder="例如：artist:..., watercolor, soft lighting"
                        value={artist.prompt}
                        onChange={event => updateArtist({ prompt: event.target.value })}
                      />
                    </div>
                    <div className="airp-resource-fields">
                      <div className="airp-studio-field">
                        <label className="airp-studio-label" htmlFor={`artist-quality-${artist.id}`}>
                          画质补充词（留空使用模型默认）
                        </label>
                        <textarea
                          id={`artist-quality-${artist.id}`}
                          rows={2}
                          disabled={artist.builtin}
                          value={artist.quality ?? ''}
                          onChange={event => updateArtist({ quality: event.target.value })}
                        />
                      </div>
                      <div className="airp-studio-field">
                        <label className="airp-studio-label" htmlFor={`artist-neg-${artist.id}`}>
                          画面排除词（留空使用模型默认）
                        </label>
                        <textarea
                          id={`artist-neg-${artist.id}`}
                          rows={2}
                          disabled={artist.builtin}
                          value={artist.negative ?? ''}
                          onChange={event => updateArtist({ negative: event.target.value })}
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

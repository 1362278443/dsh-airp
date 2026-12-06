import { useState } from 'react';
import {
  Button,
  IconChevronRightOutlineRegular,
  IconCopyOutlineRegular,
  IconPlusOutlineRegular,
  IconTrashOutlineRegular,
  Input,
  Switch,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { ImagePromptBlock, ImagePromptPreset, NaiArtistPreset } from '../../shared/images/index.js';
import { imageAssetUrl } from './image-controller.js';
import { DragHandle, SortableList } from '../ui/SortableList.js';
import { SelectMenu, type SelectOption } from '../ui/SelectMenu.js';
import { NoticeBar } from '../ui/NoticeBar.js';

export interface PromptPresetEditorProps {
  presets: ImagePromptPreset[];
  onChange: (presets: ImagePromptPreset[]) => void;
  artistPresets?: NaiArtistPreset[];
  onArtistPresetsChange?: (presets: NaiArtistPreset[]) => void;
  usedArtistIds?: ReadonlySet<string>;
}

const ROLE_OPTIONS: readonly SelectOption[] = [
  { value: 'system', label: '系统说明', description: '作为构思画面的规则与要求发送' },
  { value: 'user', label: '参考内容', description: '作为故事背景或上下文材料提供' },
  { value: 'assistant', label: '助手示例', description: '作为示例回复或前置引导提供' },
];

const SLOT_OPTIONS: readonly SelectOption[] = [
  { value: '', label: '不自动带入（仅使用下方说明）' },
  { value: 'character', label: '当前角色设定' },
  { value: 'persona', label: '我的人设' },
  { value: 'worldbook', label: '已触发的世界书内容' },
  { value: 'appearances', label: '角色形象档案' },
  { value: 'history', label: '最近几轮聊天正文' },
  { value: 'variables', label: '当前故事变量' },
];

const SLOT_LABELS: Record<string, string> = {
  character: '角色设定',
  persona: '我的人设',
  worldbook: '世界书',
  appearances: '角色形象',
  history: '聊天记录',
  variables: '故事变量',
};

const ROLE_LABELS: Record<ImagePromptBlock['role'], string> = {
  system: '系统说明',
  user: '参考内容',
  assistant: '助手示例',
};

export function PromptPresetEditor({
  presets,
  onChange,
  artistPresets,
  onArtistPresetsChange,
  usedArtistIds,
}: PromptPresetEditorProps) {
  const [selectedId, setSelectedId] = useState(presets[0]?.id ?? '');
  const [openBlocks, setOpenBlocks] = useState<Record<string, boolean>>({});
  const [openArtists, setOpenArtists] = useState<Record<string, boolean>>({});
  const preset = presets.find(item => item.id === selectedId) ?? presets[0];
  const locked = Boolean(preset?.builtin);

  const update = (patch: Partial<ImagePromptPreset>) => {
    if (preset && !locked) {
      onChange(presets.map(item => (item.id === preset.id ? { ...item, ...patch } : item)));
    }
  };

  const updateBlock = (id: string, patch: Partial<ImagePromptBlock>) => {
    if (!preset) return;
    update({ blocks: preset.blocks.map(block => (block.id === id ? { ...block, ...patch } : block)) });
  };

  const move = (fromIndex: number, toIndex: number) => {
    if (!preset) return;
    const blocks = [...preset.blocks];
    const [block] = blocks.splice(fromIndex, 1);
    blocks.splice(toIndex, 0, block!);
    update({ blocks });
  };

  const createPreset = (duplicate: boolean) => {
    const blocks =
      duplicate && preset
        ? preset.blocks.map(block => ({ ...block, id: crypto.randomUUID() }))
        : [{ id: crypto.randomUUID(), name: '画面构思说明', role: 'system' as const, enabled: true, content: '' }];
    const next: ImagePromptPreset = {
      id: crypto.randomUUID(),
      name: duplicate && preset ? `${preset.name}（副本）` : '新建配图预设',
      blocks,
    };
    onChange([...presets, next]);
    setSelectedId(next.id);
    if (blocks[0]) setOpenBlocks(prev => ({ ...prev, [blocks[0]!.id]: true }));
  };

  const presetOptions: SelectOption[] = presets.map(item => ({
    value: item.id,
    label: item.builtin ? `${item.name}（内置）` : item.name,
  }));

  return (
    <div className="airp-studio-stack" data-airp-swipe-ignore="true">
      <section className="airp-studio-group">
        <div className="airp-studio-group-head">
          <div>
            <h3>画面构思预设</h3>
            <p>决定 AI 如何挑选剧情片段、读取哪些设定，以及按什么风格写出画面描述。</p>
          </div>
          <div className="airp-studio-toolbar-btns">
            <Button size="sm" variant="outline" icon={<IconPlusOutlineRegular size={14} />} onClick={() => createPreset(false)}>
              新建预设
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!preset}
              icon={<IconCopyOutlineRegular size={14} />}
              onClick={() => createPreset(true)}
            >
              复制预设
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!preset || locked || presets.length <= 1}
              icon={<IconTrashOutlineRegular size={14} />}
              onClick={() => {
                if (!preset) return;
                const remaining = presets.filter(item => item.id !== preset.id);
                onChange(remaining);
                setSelectedId(remaining[0]?.id ?? '');
              }}
            >
              删除预设
            </Button>
          </div>
        </div>

        <div className="airp-resource-fields">
          <div className="airp-studio-field">
            <span className="airp-studio-label">当前编辑预设</span>
            <SelectMenu
              ariaLabel="当前编辑预设"
              value={preset?.id ?? ''}
              options={presetOptions}
              onChange={setSelectedId}
            />
          </div>
          {preset && (
            <div className="airp-studio-field">
              <label className="airp-studio-label" htmlFor={`preset-name-${preset.id}`}>
                预设名称
              </label>
              <Input
                id={`preset-name-${preset.id}`}
                className="airp-studio-input"
                disabled={locked}
                value={preset.name}
                onChange={event => update({ name: event.target.value })}
              />
            </div>
          )}
        </div>

        {preset && locked && (
          <NoticeBar
            tone="info"
            message="内置预设为只读模板，点击右上角「复制预设」即可创建副本自由编辑。"
            action={{ label: '复制为可编辑预设', onClick: () => createPreset(true) }}
          />
        )}

        {preset && (
          <>
            <SortableList
              rowKeys={preset.blocks.map(block => block.id)}
              resetKey={preset.id}
              disabled={locked}
              onReorder={move}
            >
              {preset.blocks.map((block, index) => {
                const isOpen = openBlocks[block.id] ?? !locked;
                return (
                  <div key={block.id} data-row-key={block.id} className="airp-entry airp-studio-entry">
                    <div className="airp-entry-head">
                      <DragHandle rowKey={block.id} disabled={locked} label={`拖动 ${block.name}`} />
                      <button
                        type="button"
                        className="airp-entry-open"
                        aria-expanded={isOpen}
                        onClick={() => setOpenBlocks(prev => ({ ...prev, [block.id]: !isOpen }))}
                      >
                        <IconChevronRightOutlineRegular
                          size={14}
                          className={isOpen ? 'airp-studio-chevron-open' : undefined}
                        />
                        <div className="airp-entry-identity">
                          <span className="airp-entry-title">
                            {index + 1}. {block.name || '未命名条目'}
                          </span>
                        </div>
                      </button>
                      <Tag tone="neutral">{ROLE_LABELS[block.role]}</Tag>
                      {block.slot && <Tag tone="info">{SLOT_LABELS[block.slot] ?? block.slot}</Tag>}
                      <Switch
                        label={`启用 ${block.name || `条目 ${index + 1}`}`}
                        checked={block.enabled}
                        disabled={locked}
                        onChange={enabled => updateBlock(block.id, { enabled })}
                      />
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`删除 ${block.name || `条目 ${index + 1}`}`}
                        title="删除条目"
                        disabled={locked}
                        icon={<IconTrashOutlineRegular size={14} />}
                        onClick={() => update({ blocks: preset.blocks.filter(item => item.id !== block.id) })}
                      />
                    </div>

                    {isOpen && (
                      <div className="airp-entry-form airp-studio-stack">
                        <div className="airp-resource-fields">
                          <div className="airp-studio-field">
                            <label className="airp-studio-label" htmlFor={`block-name-${block.id}`}>
                              条目名称
                            </label>
                            <Input
                              id={`block-name-${block.id}`}
                              className="airp-studio-input"
                              disabled={locked}
                              value={block.name}
                              onChange={event => updateBlock(block.id, { name: event.target.value })}
                            />
                          </div>
                          <div className="airp-studio-field">
                            <span className="airp-studio-label">消息身份</span>
                            <SelectMenu
                              ariaLabel="消息身份"
                              disabled={locked}
                              value={block.role}
                              options={ROLE_OPTIONS}
                              onChange={role => updateBlock(block.id, { role: role as ImagePromptBlock['role'] })}
                            />
                          </div>
                        </div>

                        <div className="airp-studio-field">
                          <span className="airp-studio-label">自动带入内容</span>
                          <SelectMenu
                            ariaLabel="自动带入内容"
                            disabled={locked}
                            value={block.slot ?? ''}
                            options={SLOT_OPTIONS}
                            onChange={slot =>
                              updateBlock(block.id, {
                                slot: slot ? (slot as NonNullable<ImagePromptBlock['slot']>) : undefined,
                              })
                            }
                          />
                        </div>

                        <div className="airp-studio-field">
                          <label className="airp-studio-label" htmlFor={`block-content-${block.id}`}>
                            说明文字
                          </label>
                          <textarea
                            id={`block-content-${block.id}`}
                            rows={4}
                            disabled={locked}
                            placeholder={
                              block.slot
                                ? '可选：在自动带入内容前补充引导说明，留空则直接放入对应内容…'
                                : '填写给画面构思模型的规则、风格要求或示例…'
                            }
                            value={block.content}
                            onChange={event => updateBlock(block.id, { content: event.target.value })}
                          />
                        </div>

                        {block.slot === 'worldbook' && (
                          <div className="airp-resource-fields">
                            <div className="airp-studio-field">
                              <label className="airp-studio-label" htmlFor={`wb-ex-${block.id}`}>
                                排除世界书（按书名匹配，可选）
                              </label>
                              <Input
                                id={`wb-ex-${block.id}`}
                                className="airp-studio-input airp-code-input"
                                disabled={locked}
                                placeholder="支持正则表达式，留空则不排除"
                                value={block.worldbookExcludeRegex ?? ''}
                                onChange={event => updateBlock(block.id, { worldbookExcludeRegex: event.target.value })}
                              />
                            </div>
                            <div className="airp-studio-field">
                              <label className="airp-studio-label" htmlFor={`entry-ex-${block.id}`}>
                                排除条目（按标题匹配，可选）
                              </label>
                              <Input
                                id={`entry-ex-${block.id}`}
                                className="airp-studio-input airp-code-input"
                                disabled={locked}
                                placeholder="例如：状态栏|格式要求"
                                value={block.entryExcludeRegex ?? ''}
                                onChange={event => updateBlock(block.id, { entryExcludeRegex: event.target.value })}
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </SortableList>

            <div>
              <Button
                size="sm"
                variant="outline"
                disabled={locked}
                icon={<IconPlusOutlineRegular size={14} />}
                onClick={() => {
                  const id = crypto.randomUUID();
                  update({
                    blocks: [...preset.blocks, { id, name: '新预设条目', role: 'system', enabled: true, content: '' }],
                  });
                  setOpenBlocks(prev => ({ ...prev, [id]: true }));
                }}
              >
                添加预设条目
              </Button>
            </div>
          </>
        )}
      </section>

      {artistPresets && onArtistPresetsChange && (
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
      )}
    </div>
  );
}

import { useState } from 'react';
import {
  Button,
  Checkbox,
  DisclosureRow,
  Input,
  Menu,
  Switch,
  Tag,
  IconChevronDownOutlineRegular,
  IconEllipsisOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { JsonObject } from '../../../shared/core/model.js';
import type { ResourceScreen } from '../resource-controller.js';
import { updatePresetPrompt } from '../resource-edit.js';
import { deleteDuplicatePresetPrompt, deleteUnusedPresetPrompt, orderRows } from '../../../shared/preset/preset-edit.js';
import { useConfirmDialog } from '../../ui/ConfirmModal.js';
import { PresetToolEditor } from './PresetToolEditor.js';
import { DragHandle } from '../../ui/SortableList.js';
import { Collapsible } from '../../ui/Collapsible.js';
import { SelectMenu } from '../../ui/SelectMenu.js';
import { HelpTip } from '../../ui/HelpTip.js';
import { NoticeBar } from '../../ui/NoticeBar.js';
import { formatUserError } from '../../ui/error-copy.js';

export const PRESET_MARKERS: Record<string, string> = {
  dialogueExamples: '示例对话',
  chatHistory: '聊天历史',
  worldInfoBefore: '角色定义前世界书',
  worldInfoAfter: '角色定义后世界书',
  charDescription: '角色描述',
  charPersonality: '角色性格',
  scenario: '场景',
  personaDescription: '人设描述',
};

export interface DynamicMarkerGroup {
  id: string;
  label: string;
  markers: Record<string, string>;
}

const ROLE_OPTIONS = [
  { value: 'system', label: '系统' },
  { value: 'user', label: '用户' },
  { value: 'assistant', label: '角色' },
] as const;

const INJECTION_POSITION_OPTIONS = [
  { value: '0', label: '按列表顺序' },
  { value: '1', label: '按消息深度插入' },
  { value: '2', label: '附加到指定消息' },
] as const;

const ATTACH_SIDE_OPTIONS = [
  { value: 'end', label: '末尾' },
  { value: 'start', label: '开头' },
] as const;

export interface PresetPromptCardItem {
  row?: JsonObject;
  rowIndex: number;
  prompt?: JsonObject;
  promptIndex: number;
  matches: number;
  key: string;
}

export function PresetPromptCard({
  item,
  data,
  editable,
  prompts,
  orders,
  rows,
  selected,
  selecting,
  reorderDisabled,
  screen,
  menuOpen,
  onToggleMenu,
  onCloseMenu,
  setRows,
  change,
  updateScreen,
  duplicate,
  addReference,
  copy,
  breakGroup,
  setNotice,
  extraMarkers,
}: {
  item: PresetPromptCardItem;
  data: JsonObject;
  editable: JsonObject;
  prompts: JsonObject[];
  orders: JsonObject[];
  rows: JsonObject[];
  selected: number;
  selecting: boolean;
  reorderDisabled: boolean;
  screen: ResourceScreen;
  menuOpen: boolean;
  onToggleMenu: () => void;
  onCloseMenu: () => void;
  setRows: (next: JsonObject[]) => void;
  change: (next: JsonObject, group?: string) => void;
  updateScreen: (patch: Partial<ResourceScreen>) => void;
  duplicate: (indices: number[], afterIdentifier?: string) => void;
  addReference: (prompt: JsonObject) => void;
  copy?: (indices: number[]) => void;
  breakGroup?: () => void;
  setNotice: (notice: string) => void;
  extraMarkers?: Record<string, string>;
}) {
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const { row, rowIndex, prompt, promptIndex, matches, key } = item;
  const expanded = screen.expanded.has(key);
  const id = String(prompt?.identifier ?? row?.identifier);
  const displayName = String(prompt?.name ?? id);
  const canDelete =
    promptIndex >= 0 &&
    !prompt?.marker &&
    !orders.some(o => orderRows(o).some(r => r.identifier === prompt?.identifier));
  const injectionPos = Number(prompt?.injection_position ?? 0);

  const edit = (patch: JsonObject, field?: string) => {
    if (promptIndex >= 0)
      change(updatePresetPrompt(editable, promptIndex, patch), field ? `prompt:${id}:${field}` : undefined);
  };

  const remove = () => {
    setRows(rows.filter((_, i) => i !== rowIndex));
    updateScreen({
      selected: new Set([...screen.selected].filter(k => k !== key)),
      expanded: new Set([...screen.expanded].filter(k => k !== key)),
    });
  };

  const action = (value: string) => {
    onCloseMenu();
    if (value === 'duplicate') duplicate([promptIndex], id);
    if (value === 'copy') copy?.([promptIndex]);
    if (value === 'identifier')
      void navigator.clipboard
        .writeText(id)
        .then(() => setNotice('已复制标识。'))
        .catch(reason => setNotice(formatUserError(reason, '复制失败。').message));
    if (value === 'remove') remove();
    if (value === 'delete') {
      confirm({
        title: '永久删除提示词？',
        message: '将永久删除这条未使用的提示词及其工具绑定（可使用撤销恢复）。',
        confirmLabel: '永久删除',
        danger: true,
        onConfirm: () => {
          try {
            change(deleteUnusedPresetPrompt(editable, promptIndex));
          } catch (reason) {
            setNotice(formatUserError(reason).message);
          }
        },
      });
    }
  };

  const badgeTone = id === 'SPresetSettings' ? 'outline' : prompt?.marker ? 'info' : prompt?.spreset_hidden ? 'warning' : 'neutral';
  const badgeText = id === 'SPresetSettings' ? '扩展配置' : prompt?.marker ? '动态内容' : prompt?.spreset_hidden ? '隐藏' : '提示词';

  return (
    <article className="airp-entry airp-preset-entry" data-expanded={expanded} data-row-key={key}>
      <div className="airp-entry-head">
        {selecting && (
          <Checkbox
            label={`选择 ${displayName}`}
            className="airp-visually-hidden-label"
            checked={screen.selected.has(key)}
            onChange={checked => {
              const next = new Set(screen.selected);
              if (checked) next.add(key);
              else next.delete(key);
              updateScreen({ selected: next });
            }}
          />
        )}
        {screen.presetList === 'order' && (
          <>
            <DragHandle rowKey={key} disabled={reorderDisabled} label={`拖动排序 ${displayName}`} />
            <span className="airp-prompt-number">{rowIndex + 1}</span>
          </>
        )}
        <button
          type="button"
          className="airp-entry-open"
          aria-expanded={expanded}
          onClick={() => {
            const next = new Set(screen.expanded);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            updateScreen({ expanded: next });
          }}
        >
          <IconChevronDownOutlineRegular size={16} className="airp-entry-chevron" />
          <span className="airp-entry-identity">
            <span className="airp-entry-title">{displayName}</span>
          </span>
        </button>
        <Tag tone={badgeTone}>{badgeText}</Tag>
        {row ? (
          <Switch
            label={`启用 ${displayName}`}
            checked={Boolean(row.enabled)}
            onChange={enabled => {
              const next = { ...row, enabled };
              screen.rowKeys.set(next, key);
              setRows(rows.map((r, i) => (i === rowIndex ? next : r)));
            }}
          />
        ) : (
          <Button size="sm" variant="outline" disabled={selected < 0} onClick={() => prompt && addReference(prompt)}>
            加入顺序
          </Button>
        )}
        <Menu
          portal
          align="end"
          open={menuOpen}
          onClose={onCloseMenu}
          onSelect={action}
          anchor={
            <Button
              size="sm"
              variant="ghost"
              aria-label={`更多操作 ${displayName}`}
              onClick={onToggleMenu}
              icon={<IconEllipsisOutlineRegular size={16} />}
            />
          }
          items={[
            ...(promptIndex >= 0 && !prompt?.marker && id !== 'SPresetSettings'
              ? [{ id: 'duplicate', label: '创建副本' }]
              : []),
            ...(promptIndex >= 0 && id !== 'SPresetSettings' && copy
              ? [{ id: 'copy', label: '复制到其他预设' }]
              : []),
            { id: 'identifier', label: '复制标识' },
            ...(row ? [{ id: 'remove', label: '移出当前顺序', danger: true }] : []),
            ...(canDelete ? [{ id: 'delete', label: '永久删除定义', danger: true }] : []),
          ]}
        />
      </div>
      <Collapsible open={expanded}>
        <div className="airp-entry-form" onBlurCapture={breakGroup}>
          {promptIndex < 0 ? (
            <>
              <NoticeBar
                tone="error"
                message={
                  matches > 1
                    ? '存在多条相同标识的定义，请编辑或删除多余条目。'
                    : '引用的提示词不存在，请移出顺序或重新添加。'
                }
              />
              {matches > 1 &&
                prompts.flatMap((definition, index) =>
                  definition.identifier === id
                    ? [
                        <div key={index} className="airp-prompt-duplicate-box">
                          <div className="airp-resource-field">
                            <span className="airp-resource-field-label">重复项 {index + 1} 名称</span>
                            <Input
                              value={String(definition.name ?? '')}
                              onChange={e =>
                                change(
                                  updatePresetPrompt(editable, index, { name: e.target.value }),
                                  `duplicate:${index}:name`,
                                )
                              }
                            />
                          </div>
                          <div className="airp-resource-field">
                            <span className="airp-resource-field-label">重复项 {index + 1} 正文</span>
                            <textarea
                              rows={5}
                              value={String(definition.content ?? '')}
                              onChange={e =>
                                change(
                                  updatePresetPrompt(editable, index, { content: e.target.value }),
                                  `duplicate:${index}:content`,
                                )
                              }
                            />
                          </div>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="airp-danger-action"
                            onClick={() =>
                              confirm({
                                title: '删除重复定义？',
                                message: '将删除这份重复定义，保留同标识的另一份条目。',
                                confirmLabel: '删除',
                                danger: true,
                                onConfirm: () => change(deleteDuplicatePresetPrompt(editable, index)),
                              })
                            }
                          >
                            删除此重复项
                          </Button>
                        </div>,
                      ]
                    : [],
                )}
            </>
          ) : (
            <>
              <div className="airp-prompt-properties">
                <div className="airp-resource-field">
                  <span className="airp-resource-field-label">名称</span>
                  <Input value={String(prompt!.name ?? '')} onChange={e => edit({ name: e.target.value }, 'name')} />
                </div>
                <div className="airp-resource-field">
                  <span className="airp-resource-field-label">身份</span>
                  <SelectMenu
                    ariaLabel="提示词身份"
                    value={String(prompt!.role ?? 'system')}
                    options={ROLE_OPTIONS}
                    onChange={role => edit({ role })}
                  />
                </div>
              </div>
              {prompt!.marker ? (
                <p className="airp-resource-hint">生成时自动填充「{PRESET_MARKERS[id] ?? extraMarkers?.[id] ?? id}」。</p>
              ) : (
                <div className="airp-resource-field">
                  <span className="airp-resource-field-label">
                    正文
                    {id === 'SPresetSettings' && (
                      <HelpTip label="扩展配置说明">此条目保存 SPreset 扩展数据，不会发送给模型，请在「SPreset 扩展」分页修改。</HelpTip>
                    )}
                  </span>
                  <textarea
                    aria-label="提示词正文"
                    rows={8}
                    value={String(prompt!.content ?? '')}
                    onChange={e => edit({ content: e.target.value }, 'content')}
                  />
                </div>
              )}
              <div className="airp-prompt-options">
                <Checkbox
                  label="在列表中隐藏"
                  checked={Boolean(prompt!.spreset_hidden)}
                  onChange={spreset_hidden => edit({ spreset_hidden })}
                />
                <HelpTip label="隐藏说明">仅在列表折叠隐藏，开关仍按原状态生效。</HelpTip>
              </div>
              <div className="airp-resource-group">
                <DisclosureRow
                  icon={<IconChevronDownOutlineRegular size={14} />}
                  title="插入位置与触发条件"
                  open={advancedOpen}
                  expandable
                  expandOnRowClick
                  onToggle={() => setAdvancedOpen(v => !v)}
                />
                <Collapsible open={advancedOpen}>
                    <div className="airp-resource-fields">
                      <div className="airp-resource-field">
                        <span className="airp-resource-field-label">插入方式</span>
                        <SelectMenu
                          ariaLabel="插入方式"
                          value={String([0, 1, 2].includes(injectionPos) ? injectionPos : 0)}
                          options={INJECTION_POSITION_OPTIONS}
                          onChange={next => edit({ injection_position: Number(next) }, 'injection_position')}
                        />
                      </div>
                      {injectionPos === 1 && (
                        <>
                          <div className="airp-resource-field">
                            <span className="airp-resource-field-label">插入深度</span>
                            <Input
                              type="number"
                              min={0}
                              value={prompt!.injection_depth == null ? '' : String(prompt!.injection_depth)}
                              onChange={e =>
                                edit(
                                  { injection_depth: e.target.value === '' ? null : Number(e.target.value) },
                                  'injection_depth',
                                )
                              }
                            />
                          </div>
                          <div className="airp-resource-field">
                            <span className="airp-resource-field-label">同深度排序</span>
                            <Input
                              type="number"
                              value={prompt!.injection_order == null ? '' : String(prompt!.injection_order)}
                              onChange={e =>
                                edit(
                                  { injection_order: e.target.value === '' ? null : Number(e.target.value) },
                                  'injection_order',
                                )
                              }
                            />
                          </div>
                        </>
                      )}
                      {injectionPos === 2 && (
                        <>
                          <div className="airp-resource-field">
                            <span className="airp-resource-field-label">目标消息身份</span>
                            <SelectMenu
                              ariaLabel="目标消息身份"
                              value={String(prompt!.attach_role ?? 'user')}
                              options={ROLE_OPTIONS}
                              onChange={attach_role => edit({ attach_role }, 'attach_role')}
                            />
                          </div>
                          <div className="airp-resource-field">
                            <span className="airp-resource-field-label">目标消息序号</span>
                            <Input
                              type="number"
                              value={prompt!.attach_index == null ? '' : String(prompt!.attach_index)}
                              onChange={e =>
                                edit(
                                  { attach_index: e.target.value === '' ? null : Number(e.target.value) },
                                  'attach_index',
                                )
                              }
                            />
                          </div>
                          <div className="airp-resource-field">
                            <span className="airp-resource-field-label">附加位置</span>
                            <SelectMenu
                              ariaLabel="附加位置"
                              value={String(prompt!.attach_side ?? 'end')}
                              options={ATTACH_SIDE_OPTIONS}
                              onChange={attach_side => edit({ attach_side }, 'attach_side')}
                            />
                          </div>
                        </>
                      )}
                      <div className="airp-resource-field">
                        <span className="airp-resource-field-label">
                          触发动作
                          <HelpTip label="触发动作说明">多个动作使用英文逗号分隔；留空表示所有生成均触发。</HelpTip>
                        </span>
                        <Input
                          placeholder="留空表示全部触发"
                          value={Array.isArray(prompt!.injection_trigger) ? prompt!.injection_trigger.join(',') : ''}
                          onChange={e => edit({ injection_trigger: e.target.value.split(',').filter(Boolean) }, 'triggers')}
                        />
                      </div>
                    </div>
                    <Checkbox
                      label="禁止角色卡覆盖"
                      checked={Boolean(prompt!.forbid_overrides)}
                      onChange={forbid_overrides => edit({ forbid_overrides })}
                    />
                </Collapsible>
              </div>
              {!prompt!.marker && id !== 'SPresetSettings' && (
                <PresetToolEditor data={data} identifier={id} change={change} />
              )}
            </>
          )}
        </div>
      </Collapsible>
      {confirmDialog}
    </article>
  );
}

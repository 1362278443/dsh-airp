import { useId, useLayoutEffect, useState } from 'react';
import {
  Button,
  Checkbox,
  IconPlusOutlineRegular,
  Menu,
  Modal,
  SegmentedControl,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { JsonObject } from '../../../shared/core/model.js';
import type { ResourceScreen } from '../resource-controller.js';
import { patchPresetOrderRows, removePresetOrderRows, reorderPromptRows, setPresetOrderRows } from '../resource-edit.js';
import {
  copyPresetPrompts,
  presetToolNameCollisions,
  presetDefinitions,
  presetOrders,
  presetPromptItems,
  orderRows,
} from '../../../shared/preset/preset-edit.js';
import { PresetFormatEditor } from './PresetFormatEditor.js';
import { DEFAULT_PRESET } from '../../../shared/preset/preset-default.js';
import { PresetExtensionsEditor } from './PresetExtensionsEditor.js';
import { PageEmpty, PageSearch, PageTabs, PageToolbar } from '../../ui/PageLayout.js';
import { PRESET_MARKERS as markers, PresetPromptCard } from './PresetPromptCard.js';
import type { DynamicMarkerGroup } from './PresetPromptCard.js';
import { Collapsible } from '../../ui/Collapsible.js';
import { NoticeBar } from '../../ui/NoticeBar.js';
import { SelectMenu } from '../../ui/SelectMenu.js';
import { SortableList } from '../../ui/SortableList.js';
import { formatUserError } from '../../ui/error-copy.js';

interface Props {
  data: JsonObject;
  selectedOrder: number | null;
  change: (next: JsonObject, group?: string) => void;
  selectOrder: (index: number) => void;
  screen: ResourceScreen;
  updateScreen: (patch: Partial<ResourceScreen>) => void;
  copy?: (indices: number[]) => void;
  breakGroup?: () => void;
  extraMarkerGroups?: readonly DynamicMarkerGroup[];
}

const STATUS_OPTIONS = [
  { value: 'all', label: '全部状态' },
  { value: 'enabled', label: '已启用' },
  { value: 'disabled', label: '已停用' },
] as const;

export function PresetEditor({
  data,
  selectedOrder,
  change,
  selectOrder,
  screen,
  updateScreen,
  copy,
  breakGroup,
  extraMarkerGroups,
}: Props) {
  const viewId = useId();
  const extraMarkers: Record<string, string> = {};
  for (const group of extraMarkerGroups ?? []) Object.assign(extraMarkers, group.markers);
  const allMarkers = { ...markers, ...extraMarkers };
  const prompts = Array.isArray(data.prompts) ? presetDefinitions(data) : (DEFAULT_PRESET.prompts as JsonObject[]);
  const orders =
    Array.isArray(data.prompt_order) && data.prompt_order.length
      ? presetOrders(data)
      : (DEFAULT_PRESET.prompt_order as JsonObject[]).filter(order => order.character_id === 100001);
  const preferred = orders.findIndex(order => order.character_id === 100001),
    selected = selectedOrder ?? (preferred >= 0 ? preferred : orders.length === 1 ? 0 : -1);
  const rows = orderRows(orders[selected]),
    editable = { ...data, prompts, prompt_order: orders };
  const [selecting, setSelecting] = useState(false),
    [removing, setRemoving] = useState<string[] | null>(null),
    [menu, setMenu] = useState<string | null>(null),
    [addMenuOpen, setAddMenuOpen] = useState(false),
    [notice, setNotice] = useState('');

  const keyFor = (value: object) => {
    let key = screen.rowKeys.get(value);
    if (!key) {
      key = crypto.randomUUID();
      screen.rowKeys.set(value, key);
    }
    return key;
  };
  const rowKeys = rows.map(keyFor),
    items = presetPromptItems(
      editable,
      selected,
      screen.presetList,
      screen.showHidden,
      screen.query,
      screen.status,
    ).map(item => ({ ...item, key: keyFor(item.row ?? item.prompt!) }));

  useLayoutEffect(() => {
    updateScreen({ selected: new Set() });
    setRemoving(null);
    setMenu(null);
  }, [selected, screen.query, screen.status, screen.presetList, screen.showHidden]);

  const setRows = (next: JsonObject[]) => change(setPresetOrderRows(editable, selected, next));
  const chosen = items.filter(item => screen.selected.has(item.key)),
    copyIndices = (selection = chosen, includeMarkers = false) =>
      selection
        .filter(
          item =>
            item.promptIndex >= 0 &&
            (includeMarkers || !item.prompt?.marker) &&
            item.prompt?.identifier !== 'SPresetSettings',
        )
        .map(item => item.promptIndex);

  let toolCollisions: string[] = [];
  try {
    toolCollisions = presetToolNameCollisions(data, selected);
  } catch {
    /* Invalid legacy settings are shown in the extensions section. */
  }

  const duplicate = (indices: number[], afterIdentifier?: string) => {
    try {
      change(
        copyPresetPrompts(editable, editable, indices, {
          mode: 'duplicate',
          orderIndex: screen.presetList === 'order' ? selected : null,
          sourceOrderIndex: selected,
          afterIdentifier,
        }).data,
      );
      setNotice(`已创建 ${indices.length} 个副本。`);
    } catch (reason) {
      setNotice(formatUserError(reason).message);
    }
  };

  const addReference = (prompt: JsonObject) => {
    if (selected < 0 || rows.some(row => row.identifier === prompt.identifier)) return;
    setRows([...rows, { identifier: prompt.identifier!, enabled: true }]);
  };

  const bulkToggle = (enabled: boolean) => {
    const indices = new Set(chosen.filter(item => item.rowIndex >= 0).map(item => item.rowIndex));
    const next = patchPresetOrderRows(editable, selected, indices, { enabled });
    orderRows(presetOrders(next)[selected]).forEach((row, index) => screen.rowKeys.set(row, rowKeys[index]));
    change(next);
  };

  const addPrompt = (addition: string) => {
    setAddMenuOpen(false);
    let nextPrompts = prompts,
      prompt: JsonObject | undefined;
    if (addition.startsWith('existing:')) prompt = prompts[Number(addition.slice(9))];
    else if (addition === 'custom') {
      prompt = { identifier: crypto.randomUUID(), name: '新提示词', content: '', role: 'system' };
      nextPrompts = [...prompts, prompt];
    } else {
      prompt = prompts.find(p => p.identifier === addition) ?? {
        identifier: addition,
        name: allMarkers[addition],
        marker: true,
      };
      if (!prompts.includes(prompt)) nextPrompts = [...prompts, prompt];
    }
    if (!prompt || prompt.identifier === 'SPresetSettings' || rows.some(row => row.identifier === prompt.identifier))
      return;
    change(
      setPresetOrderRows({ ...editable, prompts: nextPrompts }, selected, [
        ...rows,
        { identifier: prompt.identifier!, enabled: true },
      ]),
    );
  };

  const reorderDisabled =
    screen.presetList !== 'order' ||
    !!screen.query ||
    screen.status !== 'all' ||
    (!screen.showHidden && rows.some(row => prompts.some(p => p.identifier === row.identifier && p.spreset_hidden)));

  const counts = {
    order: presetPromptItems(editable, selected, 'order', true).length,
    unused: presetPromptItems(editable, selected, 'unused', true).length,
    hidden: presetPromptItems(editable, selected, 'hidden', true).length,
  };

  const schemeOptions = orders.map((order, index) => ({
    value: String(index),
    label: order.character_id === 100001 ? '默认顺序方案' : `方案 ${String(order.character_id ?? index)}`,
  }));

  const existingUnused = prompts
    .map((prompt, index) => ({ prompt, index }))
    .filter(
      ({ prompt }) =>
        prompt.identifier !== 'SPresetSettings' && !rows.some(row => row.identifier === prompt.identifier),
    );

  return (
    <div className="airp-preset-editor">
      <PageTabs
        items={[
          { value: 'prompts', label: '提示词顺序' },
          { value: 'formats', label: '格式设置' },
          { value: 'extensions', label: 'SPreset 扩展' },
        ]}
        value={screen.section}
        onChange={section => updateScreen({ section })}
        label="预设分区"
      >
        {screen.section === 'formats' ? (
          <div>
            <PresetFormatEditor data={data} change={change} />
          </div>
        ) : screen.section === 'extensions' ? (
          <div>
            <PresetExtensionsEditor data={editable} selectedOrder={selected} change={change} />
          </div>
        ) : (
          <div>
            <div className="airp-preset-controls">
              <div className="airp-preset-list-heading">
                <SegmentedControl
                  id={viewId}
                  label="提示词视图"
                  value={screen.presetList}
                  onChange={next => updateScreen({ presetList: next as ResourceScreen['presetList'], status: 'all' })}
                  options={[
                    { value: 'order', label: `当前顺序 ${counts.order}` },
                    { value: 'unused', label: `未使用 ${counts.unused}` },
                    { value: 'hidden', label: `隐藏 ${counts.hidden}` },
                  ]}
                />
                {orders.length > 1 && (
                  <SelectMenu
                    ariaLabel="顺序方案"
                    size="sm"
                    placeholder="选择顺序方案"
                    value={selected >= 0 ? String(selected) : ''}
                    options={schemeOptions}
                    onChange={next => selectOrder(Number(next))}
                  />
                )}
              </div>
              <PageToolbar
                search={
                  <PageSearch
                    label="搜索提示词"
                    placeholder="搜索名称或正文"
                    value={screen.query}
                    onChange={query => updateScreen({ query })}
                  />
                }
                actions={
                  <div className="airp-preset-filter-actions">
                    <SelectMenu
                      ariaLabel="提示词状态"
                      size="sm"
                      value={screen.status}
                      options={STATUS_OPTIONS}
                      onChange={status => updateScreen({ status: status as ResourceScreen['status'] })}
                    />
                    {screen.presetList !== 'hidden' && (
                      <Checkbox
                        label="显示隐藏项"
                        checked={screen.showHidden}
                        onChange={showHidden => updateScreen({ showHidden })}
                      />
                    )}
                    <Button
                      className="airp-preset-batch-control"
                      size="sm"
                      variant="outline"
                      aria-pressed={selecting}
                      onClick={() => {
                        setSelecting(!selecting);
                        updateScreen({ selected: new Set() });
                      }}
                    >
                      {selecting ? '完成选择' : '批量选择'}
                    </Button>
                    {selected >= 0 && (
                      <Menu
                        portal
                        align="end"
                        open={addMenuOpen}
                        onClose={() => setAddMenuOpen(false)}
                        anchor={
                          <Button
                            size="sm"
                            variant="primary"
                            icon={<IconPlusOutlineRegular size={14} />}
                            onClick={() => setAddMenuOpen(v => !v)}
                          >
                            添加提示词
                          </Button>
                        }
                        items={[
                          { id: 'custom', label: '新建自定义提示词' },
                          { type: 'separator', id: 'markers-sep' },
                          { type: 'label', id: 'markers-label', text: '动态内容' },
                          ...Object.entries(markers).map(([id, label]) => ({
                            id,
                            label: rows.some(row => row.identifier === id) ? `${label}（已加入）` : label,
                            disabled: rows.some(row => row.identifier === id),
                          })),
                          ...(extraMarkerGroups ?? []).flatMap(group => {
                            const entries = Object.entries(group.markers);
                            if (!entries.length) return [];
                            return [
                              { type: 'separator' as const, id: `extra-markers-sep-${group.id}` },
                              { type: 'label' as const, id: `extra-markers-label-${group.id}`, text: group.label },
                              ...entries.map(([id, label]) => ({
                                id,
                                label: rows.some(row => row.identifier === id) ? `${label}（已加入）` : label,
                                disabled: rows.some(row => row.identifier === id),
                              })),
                            ];
                          }),
                          ...(existingUnused.length
                            ? [
                                { type: 'separator' as const, id: 'unused-sep' },
                                { type: 'label' as const, id: 'unused-label', text: '已有未加入条目' },
                                ...existingUnused.map(({ prompt, index }) => ({
                                  id: `existing:${index}`,
                                  label: String(prompt.name ?? prompt.identifier),
                                })),
                              ]
                            : []),
                        ]}
                        onSelect={addPrompt}
                      />
                    )}
                  </div>
                }
              />
            </div>
            {toolCollisions.length > 0 && (
              <NoticeBar
                tone="error"
                message={`工具名称重复：${toolCollisions.join('、')}。生成时仅使用首个同名工具，请修改或停用多余项。`}
              />
            )}
            {notice && <NoticeBar tone="info" message={notice} onDismiss={() => setNotice('')} />}
            <Collapsible open={selecting}>
              <div className="airp-selection-bar">
                <span>已选 {screen.selected.size} 项</span>
                <div className="airp-batch-actions">
                  <Button size="sm" variant="outline" onClick={() => updateScreen({ selected: new Set(items.map(i => i.key)) })}>
                    全选匹配
                  </Button>
                  <Button size="sm" variant="ghost" disabled={!chosen.length} onClick={() => updateScreen({ selected: new Set() })}>
                    清空
                  </Button>
                  {screen.presetList !== 'unused' &&
                    [true, false].map(enabled => (
                      <Button
                        size="sm"
                        variant="outline"
                        key={String(enabled)}
                        disabled={!chosen.some(i => i.row)}
                        onClick={() => bulkToggle(enabled)}
                      >
                        {enabled ? '启用' : '停用'}
                      </Button>
                    ))}
                  <Button size="sm" variant="outline" disabled={!copyIndices().length} onClick={() => duplicate(copyIndices())}>
                    创建副本
                  </Button>
                  {copy && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!copyIndices(chosen, true).length}
                      onClick={() => copy(copyIndices(chosen, true))}
                    >
                      复制到其他预设
                    </Button>
                  )}
                  {screen.presetList === 'order' && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="airp-danger-action"
                      disabled={!chosen.length}
                      onClick={() => setRemoving([...screen.selected])}
                    >
                      移出顺序
                    </Button>
                  )}
                </div>
              </div>
            </Collapsible>
            <div className="airp-catalog-caption">
              <span>共 {items.length} 项</span>
              {screen.presetList === 'order' && (
                <span>{reorderDisabled ? '显示全部条目后可拖动排序' : '拖动左侧手柄调整顺序'}</span>
              )}
            </div>
            {items.length > 0 ? (
              <SortableList
                className="airp-entry-list"
                rowKeys={items.map(item => item.key)}
                resetKey={`${selected}:${screen.presetList}:${screen.query}:${screen.status}:${screen.showHidden}`}
                disabled={reorderDisabled}
                onReorder={(from, to) => {
                  const sourceRow = items[from]?.rowIndex ?? -1;
                  const targetRow = items[to]?.rowIndex ?? -1;
                  if (sourceRow >= 0 && targetRow >= 0) {
                    change(reorderPromptRows(editable, selected, sourceRow, targetRow, sourceRow < targetRow ? 'after' : 'before'));
                  }
                }}
              >
                {items.map(item => (
                  <PresetPromptCard
                    key={item.key}
                    item={item}
                    data={data}
                    editable={editable}
                    prompts={prompts}
                    orders={orders}
                    rows={rows}
                    selected={selected}
                    selecting={selecting}
                    reorderDisabled={reorderDisabled}
                    screen={screen}
                    menuOpen={menu === item.key}
                    onToggleMenu={() => setMenu(menu === item.key ? null : item.key)}
                    onCloseMenu={() => setMenu(null)}
                    setRows={setRows}
                    change={change}
                    updateScreen={updateScreen}
                    duplicate={duplicate}
                    addReference={addReference}
                    copy={copy}
                    breakGroup={breakGroup}
                    setNotice={setNotice}
                    extraMarkers={extraMarkers}
                  />
                ))}
              </SortableList>
            ) : (
              <PageEmpty
                title={
                  screen.query
                    ? '没有匹配的提示词'
                    : screen.presetList === 'unused'
                      ? '所有条目都已加入当前顺序'
                      : screen.presetList === 'hidden'
                        ? '没有隐藏条目'
                        : '还没有提示词'
                }
                description={screen.query ? '换个关键词试试。' : '点击右上角「添加提示词」开始创建。'}
              />
            )}
          </div>
        )}
      </PageTabs>
      {removing !== null && (
        <Modal
          open
          tone="warning"
          title="移出当前顺序？"
          closeLabel="关闭"
          className="airp-modal airp-modal-sm"
          contentClassName="airp-modal-content"
          onClose={() => setRemoving(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setRemoving(null)}>
                取消
              </Button>
              <Button
                variant="primary"
                className="airp-danger-action"
                onClick={() => {
                  const selectedKeys = new Set(removing),
                    indices = new Set(rowKeys.flatMap((key, i) => (selectedKeys.has(key) ? [i] : [])));
                  change(removePresetOrderRows(editable, selected, indices));
                  updateScreen({ selected: new Set() });
                  setRemoving(null);
                }}
              >
                移出 {removing.length} 项
              </Button>
            </>
          }
        >
          <p className="airp-confirm-note">将从当前顺序移出这 {removing.length} 项，提示词定义仍保留在「未使用」中。</p>
        </Modal>
      )}
    </div>
  );
}

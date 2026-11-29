import { useRef, useState, type ReactNode } from 'react';
import {
  AnimatedRows,
  Button,
  Checkbox,
  DisclosureRow,
  Input,
  Modal,
  Switch,
  Tag,
  IconPlusOutlineRegular,
  IconChevronDownOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { JsonObject, JsonValue } from '../../shared/core/model.js';
import type { ResourceScreen } from './resource-controller.js';
import {
  addWorldbookEntry,
  filterWorldbookEntries,
  leasedWorldbookResults,
  object,
  patchWorldbookEntry,
  patchWorldbookEntries,
  removeWorldbookEntries,
  worldbookEntryPriority,
} from './resource-edit.js';
import { ResourceField, ResourcePagination } from './ResourceControls.js';
import { WorldbookSortMenu } from './WorldbookSortMenu.js';
import { PageEmpty, PageSearch, PageToolbar } from '../ui/PageLayout.js';
import { Collapsible } from '../ui/Collapsible.js';
import { SelectMenu } from '../ui/SelectMenu.js';
import { NoticeBar } from '../ui/NoticeBar.js';

const MODE_FILTER_OPTIONS = [
  { value: 'all', label: '全部模式' },
  { value: 'constant', label: '常驻' },
  { value: 'conditional', label: '关键词触发' },
] as const;
const STATUS_FILTER_OPTIONS = [
  { value: 'all', label: '全部状态' },
  { value: 'enabled', label: '已启用' },
  { value: 'disabled', label: '已停用' },
] as const;
const ENTRY_MODE_OPTIONS = [
  { value: 'conditional', label: '关键词触发' },
  { value: 'constant', label: '常驻' },
] as const;
const FLAG_OPTIONS = [
  { value: '', label: '沿用全局' },
  { value: 'true', label: '开启' },
  { value: 'false', label: '关闭' },
] as const;

function WorldbookGroup({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="airp-resource-group">
      <DisclosureRow
        icon={<IconChevronDownOutlineRegular size={14} />}
        title={title}
        open={open}
        expandable
        expandOnRowClick
        onToggle={() => setOpen(prev => !prev)}
      />
      <Collapsible open={open}>{children}</Collapsible>
    </div>
  );
}
const numbers: Record<string, string> = {
  order: '优先级',
  depth: '深度',
  scanDepth: '扫描深度',
  probability: '触发概率 %',
  groupWeight: '分组权重',
  sticky: '粘滞轮数',
  cooldown: '冷却轮数',
  delay: '延迟轮数',
  delayUntilRecursion: '递归阶段',
};
const flags: Record<string, string> = {
  selective: '使用辅助关键词',
  caseSensitive: '区分大小写',
  matchWholeWords: '全词匹配',
  useProbability: '启用概率',
  excludeRecursion: '不参与递归匹配',
  preventRecursion: '不触发递归',
  ignoreBudget: '忽略预算',
  groupOverride: '分组覆盖',
  useGroupScoring: '分组评分',
  matchPersonaDescription: '扫描人设描述',
  matchCharacterDescription: '扫描角色描述',
  matchCharacterPersonality: '扫描角色性格',
  matchCharacterDepthPrompt: '扫描深度提示',
  matchScenario: '扫描场景',
  matchCreatorNotes: '扫描作者备注',
};
export function WorldbookEditor({
  data,
  change,
  screen,
  updateScreen,
}: {
  data: JsonObject;
  change: (next: JsonObject) => void;
  screen: ResourceScreen;
  updateScreen: (patch: Partial<ResourceScreen>) => void;
}) {
  const entries = object(data.entries),
    previous = useRef<string[]>([]),
    [large, setLarge] = useState<string | null>(null),
    [selecting, setSelecting] = useState(false);
  const [deleting, setDeleting] = useState<string[] | null>(null);
  const matches = filterWorldbookEntries(data, screen.query, screen.mode, screen.status, screen.worldbookSort);
  const results = leasedWorldbookResults(matches, previous.current, screen.editing, screen.worldbookSort !== 'original').filter(key =>
    Object.hasOwn(entries, key),
  );
  previous.current = results;
  const pages = Math.max(1, Math.ceil(results.length / screen.pageSize)),
    page = Math.min(screen.page, pages - 1),
    visible = results.slice(page * screen.pageSize, (page + 1) * screen.pageSize);
  const set = (key: string, field: string, value: JsonValue) =>
    change(patchWorldbookEntry(data, key, { [field]: value }));
  const toggle = (field: 'expanded' | 'selected', key: string) => {
    const values = new Set(screen[field]);
    if (values.has(key)) values.delete(key);
    else values.add(key);
    const editing = new Set(screen.editing);
    if (field === 'expanded' && !values.has(key)) editing.delete(key);
    updateScreen({ [field]: values, editing });
  };
  const add = (source?: string) => {
    const next = addWorldbookEntry(data, source);
    const index = filterWorldbookEntries(next.data, '', 'all', 'all', screen.worldbookSort).indexOf(next.key);
    change(next.data);
    updateScreen({
      query: '',
      mode: 'all',
      status: 'all',
      page: Math.floor(index / screen.pageSize),
      expanded: new Set([...screen.expanded, next.key]),
      selected: new Set(),
      editing: new Set(),
    });
  };
  const filter = (patch: Partial<ResourceScreen>) =>
    updateScreen({ ...patch, page: 0, selected: new Set(), editing: new Set() });
  const remove = () => {
    if (!deleting) return;
    const removed = new Set(deleting),
      next = removeWorldbookEntries(data, deleting);
    const remaining = results.filter(key => !removed.has(key));
    previous.current = remaining;
    change(next);
    updateScreen({
      selected: new Set([...screen.selected].filter(key => !removed.has(key))),
      expanded: new Set([...screen.expanded].filter(key => !removed.has(key))),
      editing: new Set([...screen.editing].filter(key => !removed.has(key))),
      page: Math.min(page, Math.max(0, Math.ceil(remaining.length / screen.pageSize) - 1)),
    });
    if (large !== null && removed.has(large)) setLarge(null);
    setDeleting(null);
  };
  const allExpanded = visible.length > 0 && visible.every(key => screen.expanded.has(key));
  return (
    <section className="airp-worldbook-editor">
      <PageToolbar
        search={
          <PageSearch
            label="搜索条目"
            placeholder="搜索标题、关键词或正文"
            value={screen.query}
            onChange={query => filter({ query })}
          />
        }
        actions={
          <Button variant="primary" icon={<IconPlusOutlineRegular size={16} />} onClick={() => add()}>
            添加条目
          </Button>
        }
      />
      <div className="airp-filter-bar">
        <div className="airp-filter-controls">
          <WorldbookSortMenu sort={screen.worldbookSort} onChange={worldbookSort => filter({ worldbookSort })} />
          <SelectMenu
            ariaLabel="触发模式筛选"
            size="sm"
            value={screen.mode}
            options={MODE_FILTER_OPTIONS}
            onChange={mode => filter({ mode: mode as ResourceScreen['mode'] })}
          />
          <SelectMenu
            ariaLabel="条目状态筛选"
            size="sm"
            value={screen.status}
            options={STATUS_FILTER_OPTIONS}
            onChange={status => filter({ status: status as ResourceScreen['status'] })}
          />
        </div>
        <div className="airp-resource-actions">
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              updateScreen({
                expanded: allExpanded
                  ? new Set([...screen.expanded].filter(key => !visible.includes(key)))
                  : new Set([...screen.expanded, ...visible]),
                ...(allExpanded ? { editing: new Set() } : {}),
              })
            }
          >
            {allExpanded ? '收起本页' : '展开本页'}
          </Button>
          <Button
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
        </div>
      </div>
      <Collapsible open={selecting}>
        <div className="airp-selection-bar">
          <Checkbox
            label="全选本页"
            checked={visible.length > 0 && visible.every(key => screen.selected.has(key))}
            onChange={checked =>
              updateScreen({
                selected: checked
                  ? new Set([...screen.selected, ...visible])
                  : new Set([...screen.selected].filter(key => !visible.includes(key))),
              })
            }
          />
          <span>已选 {screen.selected.size} 条</span>
          <div className="airp-batch-actions">
            <Button size="sm" variant="outline" disabled={!matches.length} onClick={() => updateScreen({ selected: new Set(matches) })}>
              选择全部（{matches.length}）
            </Button>
            <Button size="sm" variant="ghost" disabled={!screen.selected.size} onClick={() => updateScreen({ selected: new Set() })}>
              清空
            </Button>
            {[false, true].map(disable => (
              <Button
                size="sm"
                variant="outline"
                key={String(disable)}
                disabled={!screen.selected.size}
                onClick={() => change(patchWorldbookEntries(data, [...screen.selected], { disable }))}
              >
                {disable ? '停用' : '启用'}
              </Button>
            ))}
            <Button
              size="sm"
              variant="outline"
              className="airp-danger-action"
              disabled={!screen.selected.size}
              onClick={() => setDeleting([...screen.selected])}
            >
              删除
            </Button>
          </div>
        </div>
      </Collapsible>
      <div className="airp-catalog-caption">
        {screen.query || screen.mode !== 'all' || screen.status !== 'all'
          ? `匹配 ${matches.length} / 总计 ${Object.keys(entries).length} 条`
          : `${Object.keys(entries).length} 条世界书条目`}
      </div>
      <AnimatedRows
        className="airp-entry-list"
        rowKeys={visible}
        ready
        resetKey={`${screen.query}:${screen.mode}:${screen.status}:${screen.worldbookSort}:${page}:${screen.pageSize}`}
      >
        {visible.map(key => {
          const entry = object(entries[key]),
            expanded = screen.expanded.has(key),
            title = String(entry.comment || `条目 ${key}`);
          return (
            <article className="airp-entry" data-expanded={expanded} data-row-key={key} key={key}>
              <div className="airp-entry-head">
                {selecting && (
                  <Checkbox
                    label={`选择 ${title}`}
                    className="airp-visually-hidden-label"
                    checked={screen.selected.has(key)}
                    onChange={() => toggle('selected', key)}
                  />
                )}
                <button className="airp-entry-open" aria-expanded={expanded} onClick={() => toggle('expanded', key)}>
                  <IconChevronDownOutlineRegular size={16} className="airp-entry-chevron" />
                  <span className="airp-entry-identity">
                    <span className="airp-entry-title">{title}</span>
                    <span className="airp-entry-subtitle">
                      {entry.constant
                        ? '常驻生效'
                        : Array.isArray(entry.key) && entry.key.length
                          ? entry.key.join('、')
                          : '未设置关键词'}
                    </span>
                    <span className="airp-entry-subtitle">优先级 {worldbookEntryPriority(entry)}</span>
                  </span>
                </button>
                <Tag tone={entry.constant ? 'info' : 'neutral'}>{entry.constant ? '常驻' : '关键词'}</Tag>
                <Switch
                  label={`启用 ${title}`}
                  checked={!entry.disable}
                  onChange={checked => set(key, 'disable', !checked)}
                />
              </div>
              <Collapsible open={expanded}>
                <div
                  className="airp-entry-form"
                  onFocusCapture={() => {
                    if (!screen.editing.has(key)) updateScreen({ editing: new Set([...screen.editing, key]) });
                  }}
                >
                  {!matches.includes(key) && (
                    <NoticeBar tone="info" message="当前条目已不再符合筛选条件，收起后将移出筛选列表。" />
                  )}
                  <div className="airp-resource-fields">
                    <ResourceField label="标题">
                      <Input
                        aria-label="条目标题"
                        value={String(entry.comment ?? '')}
                        onChange={event => set(key, 'comment', event.target.value)}
                      />
                    </ResourceField>
                    <ResourceField label="触发模式">
                      <SelectMenu
                        ariaLabel="触发模式"
                        value={entry.constant ? 'constant' : 'conditional'}
                        options={ENTRY_MODE_OPTIONS}
                        onChange={next => set(key, 'constant', next === 'constant')}
                      />
                    </ResourceField>
                    {(['key', 'keysecondary'] as const).map((field, index) => (
                      <ResourceField key={field} label={index ? '辅助关键词' : '关键词'} help="每行填写一个关键词。">
                        <textarea
                          aria-label={index ? '辅助关键词' : '关键词'}
                          rows={2}
                          placeholder="每行一个关键词"
                          value={Array.isArray(entry[field]) ? entry[field].join('\n') : ''}
                          onChange={event => set(key, field, event.target.value.split('\n'))}
                        />
                      </ResourceField>
                    ))}
                  </div>
                  <div className="airp-body-label">
                    <span>正文</span>
                    <Button size="sm" onClick={() => setLarge(key)}>
                      放大编辑
                    </Button>
                  </div>
                  <textarea
                    aria-label="条目正文"
                    rows={7}
                    value={String(entry.content ?? '')}
                    onChange={event => set(key, 'content', event.target.value)}
                  />
                  <WorldbookGroup title="插入位置与身份">
                    <div className="airp-resource-fields">
                      {[
                        {
                          field: 'position',
                          label: '插入位置',
                          values: [
                            '角色定义前',
                            '角色定义后',
                            '作者注前',
                            '作者注后',
                            '按消息深度插入',
                            '示例对话前',
                            '示例对话后',
                            '出口',
                          ],
                        },
                        { field: 'role', label: '插入身份', values: ['系统', '用户', '角色'] },
                        {
                          field: 'selectiveLogic',
                          label: '辅助关键词逻辑',
                          values: ['任一命中', '非全部命中', '全部不命中', '全部命中'],
                        },
                      ].map(({ field, label, values }) => (
                        <ResourceField key={field} label={label}>
                          <SelectMenu
                            ariaLabel={label}
                            value={entry[field] == null ? '' : String(entry[field])}
                            options={[
                              { value: '', label: '沿用默认' },
                              ...values.map((value, index) => ({ value: String(index), label: value })),
                            ]}
                            onChange={next => set(key, field, next === '' ? null : Number(next))}
                          />
                        </ResourceField>
                      ))}
                    </div>
                  </WorldbookGroup>
                  <WorldbookGroup title="触发、递归与预算">
                    <div className="airp-resource-fields">
                      {Object.entries(numbers).map(([field, label]) => (
                        <ResourceField key={field} label={label}>
                          <Input
                            type="number"
                            value={entry[field] == null ? '' : String(entry[field])}
                            onChange={event =>
                              set(key, field, event.target.value === '' ? null : Number(event.target.value))
                            }
                          />
                        </ResourceField>
                      ))}
                      {Object.entries(flags).map(([field, label]) => (
                        <ResourceField key={field} label={label}>
                          <SelectMenu
                            ariaLabel={label}
                            value={entry[field] == null ? '' : String(entry[field])}
                            options={FLAG_OPTIONS}
                            onChange={next => set(key, field, next === '' ? null : next === 'true')}
                          />
                        </ResourceField>
                      ))}
                      {[
                        ['group', '分组'],
                        ['outletName', '出口名称'],
                      ].map(([field, label]) => (
                        <ResourceField key={field} label={label}>
                          <Input
                            value={String(entry[field] ?? '')}
                            onChange={event => set(key, field, event.target.value)}
                          />
                        </ResourceField>
                      ))}
                      <ResourceField label="触发动作" help="多个动作使用英文逗号分隔。">
                        <Input
                          placeholder="例如 normal, continue"
                          value={Array.isArray(entry.triggers) ? entry.triggers.join(',') : ''}
                          onChange={event => set(key, 'triggers', event.target.value.split(',').filter(Boolean))}
                        />
                      </ResourceField>
                    </div>
                  </WorldbookGroup>
                  <div className="airp-entry-footer">
                    <Button size="sm" variant="outline" onClick={() => add(key)}>
                      复制条目
                    </Button>
                    <Button size="sm" variant="ghost" className="airp-danger-action" onClick={() => setDeleting([key])}>
                      删除条目
                    </Button>
                  </div>
                </div>
              </Collapsible>
            </article>
          );
        })}
      </AnimatedRows>
      {!results.length && (
        <PageEmpty
          title="没有匹配条目"
          description={screen.query || screen.mode !== 'all' || screen.status !== 'all' ? '调整搜索或筛选条件后重试。' : '点击上方按钮添加第一条世界书设定。'}
        />
      )}
      <ResourcePagination
        page={page}
        pages={pages}
        pageSize={screen.pageSize}
        onPage={page => updateScreen({ page, editing: new Set() })}
        onPageSize={pageSize => updateScreen({ pageSize, page: 0, editing: new Set() })}
      />
      {large !== null && (
        <Modal
          open
          title="编辑正文"
          closeLabel="关闭"
          className="airp-modal airp-modal-lg airp-prose-dialog"
          contentClassName="airp-modal-content"
          onClose={() => setLarge(null)}
        >
          <textarea
            aria-label="放大正文"
            rows={18}
            value={String(object(entries[large]).content ?? '')}
            onChange={event => set(large, 'content', event.target.value)}
          />
        </Modal>
      )}
      {deleting !== null && (
        <Modal
          open
          tone="warning"
          title="删除条目？"
          closeLabel="关闭"
          className="airp-modal airp-modal-sm"
          contentClassName="airp-modal-content"
          onClose={() => setDeleting(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setDeleting(null)}>
                取消
              </Button>
              <Button variant="primary" className="airp-danger-action" onClick={remove}>
                删除 {deleting.length} 条
              </Button>
            </>
          }
        >
          <p className="airp-confirm-note">将移除所选 {deleting.length} 条世界书条目，未选中条目保持不变。</p>
        </Modal>
      )}
    </section>
  );
}

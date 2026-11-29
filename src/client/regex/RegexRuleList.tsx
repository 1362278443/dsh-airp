import { useRef, useState } from 'react';
import {
  Button,
  IconEllipsisOutlineRegular,
  Menu,
  Switch,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { JsonObject } from '../../shared/core/model.js';
import {
  appendRegexRules,
  importRegexRules,
  newRegexRule,
  regexRuleView,
  reorderRegexRules,
} from '../../shared/resources/regex-management.js';
import { RegexRuleDialog } from './RegexRuleDialog.js';
import { PageEmpty } from '../ui/PageLayout.js';
import { DragHandle, SortableList } from '../ui/SortableList.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { useConfirmDialog } from '../ui/ConfirmModal.js';
import { formatUserError } from '../ui/error-copy.js';

export function downloadRegex(value: unknown, filename: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' })),
    anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename.replace(/[\\/:*?"<>|]/g, '_');
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const placementNames: Record<number, string> = { 1: '用户', 2: '角色', 5: '世界书', 6: '思维链' };

export function RegexRuleList({
  rules,
  change,
  source,
  query = '',
  move,
}: {
  rules: JsonObject[];
  change: (rules: JsonObject[]) => void;
  source: string;
  query?: string;
  move?: (index: number) => void;
}) {
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const [editing, setEditing] = useState<{ index: number | null; rule: JsonObject } | null>(null),
    [menuId, setMenuId] = useState<string | null>(null),
    [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const currentRules = useRef(rules);
  currentRules.current = rules;

  const trimmedQuery = query.trim();
  const visible = rules
    .map((rule, index) => ({ rule, index, key: String(rule.id || `idx-${index}`) }))
    .filter(({ rule }) =>
      !trimmedQuery ||
      `${rule.scriptName ?? ''}\n${rule.findRegex ?? ''}\n${rule.replaceString ?? ''}`
        .toLocaleLowerCase()
        .includes(trimmedQuery.toLocaleLowerCase()),
    );

  const update = (index: number, rule: JsonObject) => change(rules.map((old, i) => (i === index ? rule : old)));

  const importFiles = async (files: FileList | null) => {
    setError('');
    if (!files?.length) return;
    try {
      const additions: JsonObject[] = [];
      for (const file of Array.from(files)) {
        if (file.size > 32 * 1024 * 1024) throw Error('文件大小不能超过 32 MB。');
        additions.push(...importRegexRules(JSON.parse(await file.text())));
      }
      const next = appendRegexRules(currentRules.current, additions);
      currentRules.current = next;
      change(next);
    } catch (reason) {
      setError(formatUserError(reason, '导入正则文件失败，请确认文件为有效的 JSON 格式。').message);
    }
  };

  return (
    <div className="airp-regex-rule-list">
      <div className="airp-regex-list-toolbar">
        <span>
          {rules.length} 条规则{trimmedQuery ? `，匹配 ${visible.length} 条` : ''}
        </span>
        <div>
          <Button size="sm" variant="ghost" onClick={() => input.current?.click()}>
            导入
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!rules.length}
            onClick={() => downloadRegex(rules, `${source}-正则.json`)}
          >
            导出
          </Button>
          <Button size="sm" variant="outline" onClick={() => setEditing({ index: null, rule: newRegexRule() })}>
            添加规则
          </Button>
        </div>
      </div>
      <input
        ref={input}
        type="file"
        accept=".json,application/json"
        multiple
        hidden
        aria-label={`导入${source}正则`}
        onChange={event => {
          void importFiles(event.target.files);
          event.target.value = '';
        }}
      />
      {error && <NoticeBar tone="error" message={error} onDismiss={() => setError('')} />}
      {visible.length > 0 ? (
        <SortableList
          className="airp-regex-rows"
          rowKeys={visible.map(item => item.key)}
          resetKey={`${source}:${trimmedQuery}`}
          disabled={Boolean(trimmedQuery)}
          onReorder={(from, to) => change(reorderRegexRules(rules, from, to))}
        >
          {visible.map(({ rule, index, key }) => {
            const view = regexRuleView(rule);
            const scope =
              view.markdownOnly && view.promptOnly
                ? '显示与发送'
                : view.markdownOnly
                  ? '仅显示'
                  : view.promptOnly
                    ? '仅发送'
                    : view.pluginOnly || (Array.isArray(rule.pluginLanes) && rule.pluginLanes.length)
                      ? '其他工具专用'
                      : '保存正文';
            const placementText =
              view.placement.map(position => placementNames[position] ?? `位置 ${position}`).join(' / ') || '未设位置';
            const ruleTitle = view.scriptName || '未命名规则';
            return (
              <article
                className={`airp-regex-row${view.disabled ? ' is-disabled' : ''}`}
                key={key}
                data-row-key={key}
                aria-label={`正则 ${ruleTitle}`}
              >
                <DragHandle rowKey={key} disabled={Boolean(trimmedQuery)} label={`拖动排序 ${ruleTitle}`} />
                <span className="airp-regex-order">{index + 1}</span>
                <div className="airp-regex-row-content">
                  <strong title={`${ruleTitle}\n${view.findRegex}`}>{ruleTitle}</strong>
                  <div className="airp-regex-row-meta">
                    <Tag tone="neutral">{scope}</Tag>
                    <Tag tone="outline">{placementText}</Tag>
                    {view.minDepth !== null && view.minDepth >= 0 && <Tag tone="quiet">深度 ≥ {view.minDepth}</Tag>}
                    {view.maxDepth !== null && view.maxDepth >= 0 && <Tag tone="quiet">深度 ≤ {view.maxDepth}</Tag>}
                  </div>
                </div>
                <div className="airp-regex-row-actions">
                  <Switch
                    label={`启用${ruleTitle}`}
                    checked={!view.disabled}
                    onChange={enabled => update(index, { ...rule, disabled: !enabled })}
                  />
                  <Button size="sm" variant="outline" onClick={() => setEditing({ index, rule })}>
                    编辑
                  </Button>
                  <Menu
                    portal
                    align="end"
                    open={menuId === key}
                    onClose={() => setMenuId(null)}
                    anchor={
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`${ruleTitle}更多操作`}
                        icon={<IconEllipsisOutlineRegular size={16} />}
                        onClick={() => setMenuId(menuId === key ? null : key)}
                      />
                    }
                    items={[
                      ...(move ? [{ id: 'move', label: '移动到…' }] : []),
                      { id: 'export', label: '导出规则' },
                      { type: 'separator' as const, id: 'sep' },
                      { id: 'delete', label: '删除', danger: true },
                    ]}
                    onSelect={action => {
                      setMenuId(null);
                      if (action === 'move') move?.(index);
                      if (action === 'export') downloadRegex(rule, `${ruleTitle}.json`);
                      if (action === 'delete') {
                        confirm({
                          title: '删除正则？',
                          message: `将从${source}移除「${ruleTitle}」。`,
                          confirmLabel: '删除',
                          danger: true,
                          onConfirm: () => change(rules.filter((_, i) => i !== index)),
                        });
                      }
                    }}
                  />
                </div>
              </article>
            );
          })}
        </SortableList>
      ) : (
        <PageEmpty
          title={trimmedQuery ? '没有匹配的规则' : '还没有正则规则'}
          description={trimmedQuery ? '换个名称或表达式试试。' : '导入酒馆正则，或添加一条新规则。'}
        />
      )}
      {editing && (
        <RegexRuleDialog
          key={`${editing.index}:${String(editing.rule.id)}`}
          rule={editing.rule}
          source={source}
          close={() => setEditing(null)}
          apply={next =>
            editing.index === null ? change(appendRegexRules(rules, [next])) : update(editing.index, next)
          }
        />
      )}
      {confirmDialog}
    </div>
  );
}

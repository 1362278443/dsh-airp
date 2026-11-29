import { useState } from 'react';
import {
  Button,
  Checkbox,
  DisclosureRow,
  IconChevronDownOutlineRegular,
  Input,
  Modal,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { JsonObject, JsonValue, RegexRule } from '../../shared/core/model.js';
import { regexRuleView } from '../../shared/resources/regex-management.js';
import { HelpTip } from '../ui/HelpTip.js';
import { Collapsible } from '../ui/Collapsible.js';
import { SelectMenu } from '../ui/SelectMenu.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { useDirtyGuard } from '../ui/EditorFooter.js';
import { formatUserError } from '../ui/error-copy.js';

const placements: [number, string][] = [
  [1, '用户消息'],
  [2, '角色消息'],
  [5, '世界书'],
  [6, '思维链'],
];

const MACRO_OPTIONS = [
  { value: '0', label: '不展开宏' },
  { value: '1', label: '直接展开宏' },
  { value: '2', label: '展开宏并转义' },
] as const;

export function RegexRuleDialog({
  rule,
  source,
  apply,
  close,
}: {
  rule: JsonObject;
  source: string;
  apply: (next: JsonObject) => void;
  close: () => void;
}) {
  const initial = regexRuleView(rule),
    [draft, setDraft] = useState(initial),
    [error, setError] = useState<{ message: string; detail?: string } | null>(null),
    [trimOpen, setTrimOpen] = useState(initial.trimStrings.length > 0);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const { guard, dialog: confirmDialog } = useDirtyGuard(dirty, false);

  const update = <K extends keyof RegexRule>(key: K, value: RegexRule[K]) => {
    setDraft(old => ({ ...old, [key]: value }));
    setError(null);
  };

  const dismiss = () =>
    guard(close, {
      title: '放弃未应用的修改',
      message: '关闭后将丢弃对这条正则的修改，确认放弃？',
      confirmLabel: '放弃修改',
    });

  const save = () => {
    if (!draft.scriptName.trim()) {
      setError({ message: '请填写规则名称。' });
      return;
    }
    if (!draft.findRegex.trim()) {
      setError({ message: '请填写查找表达式。' });
      return;
    }
    if (!(draft.substituteRegex && draft.findRegex.includes('{{'))) {
      try {
        const literal = draft.findRegex.match(/^\/(.*)\/([a-z]*)$/s);
        if (literal) new RegExp(literal[1], literal[2]);
        else new RegExp(draft.findRegex);
      } catch (reason) {
        setError(formatUserError(reason, '正则表达式格式有误，请检查括号与转义符。'));
        return;
      }
    }
    for (const depth of [draft.minDepth, draft.maxDepth])
      if (depth !== null && (!Number.isSafeInteger(depth) || depth < -1)) {
        setError({ message: '深度需要填写 -1 或非负整数。' });
        return;
      }
    if (draft.minDepth !== null && draft.maxDepth !== null && draft.maxDepth >= 0 && draft.minDepth > draft.maxDepth) {
      setError({ message: '最大深度不能小于最小深度。' });
      return;
    }
    const patch: JsonObject = {};
    for (const [key, value] of Object.entries(draft))
      if (JSON.stringify(value) !== JSON.stringify(initial[key as keyof RegexRule])) patch[key] = value as JsonValue;
    apply({ ...rule, ...patch });
    close();
  };

  const unsupported = draft.placement.filter(value => !placements.some(([id]) => id === value));
  const hasPluginOnly = draft.pluginOnly || (Array.isArray(rule.pluginLanes) && rule.pluginLanes.length > 0);

  return (
    <>
      <Modal
        open
        closeLabel="关闭"
        title={`编辑正则 · ${source}`}
        onClose={dismiss}
        className="airp-modal airp-modal-lg airp-regex-dialog"
        contentClassName="airp-modal-content"
        footer={
          <>
            <Button variant="ghost" onClick={dismiss}>
              取消
            </Button>
            <Button variant="primary" onClick={save}>
              应用修改
            </Button>
          </>
        }
      >
        <div data-airp className="airp-regex-edit-body">
          <div className="airp-regex-field">
            <span className="airp-regex-field-label">规则名称</span>
            <Input
              aria-label="规则名称"
              placeholder="给规则起一个易辨认的名称"
              value={draft.scriptName}
              onChange={event => update('scriptName', event.target.value)}
            />
          </div>
          <div className="airp-regex-edit-grid">
            <section className="airp-regex-expressions">
              <div className="airp-regex-field">
                <span className="airp-regex-field-label">
                  查找表达式
                  <HelpTip label="查找表达式说明">
                    支持 /表达式/标志 写法：g 表示全部匹配，i 忽略大小写，s 让点号匹配换行。
                  </HelpTip>
                </span>
                <textarea
                  className="airp-code"
                  aria-label="查找表达式"
                  rows={5}
                  spellCheck={false}
                  placeholder="/(需要匹配的内容)/g"
                  value={draft.findRegex}
                  onChange={event => update('findRegex', event.target.value)}
                />
              </div>
              <div className="airp-regex-field">
                <span className="airp-regex-field-label">
                  替换内容
                  <HelpTip label="替换内容说明">
                    $1 引用捕获组，$&lt;名称&gt; 引用命名组，{'{{match}}'} 引用完整匹配；留空则删除匹配内容。
                  </HelpTip>
                </span>
                <textarea
                  className="airp-code"
                  aria-label="替换内容"
                  rows={5}
                  spellCheck={false}
                  placeholder="留空则删除匹配内容"
                  value={draft.replaceString}
                  onChange={event => update('replaceString', event.target.value)}
                />
              </div>
              <div className="airp-regex-advanced">
                <DisclosureRow
                  icon={<IconChevronDownOutlineRegular size={14} />}
                  title="裁剪捕获内容"
                  open={trimOpen}
                  expandable
                  expandOnRowClick
                  onToggle={() => setTrimOpen(v => !v)}
                />
                <Collapsible open={trimOpen}>
                  <div className="airp-regex-field">
                      <span className="airp-regex-field-label">
                        裁剪字符串
                        <HelpTip label="裁剪字符串说明">每行填写一个，仅从替换引用的捕获内容中移除。</HelpTip>
                      </span>
                      <textarea
                        aria-label="裁剪字符串"
                        rows={3}
                        placeholder="每行一个"
                        value={draft.trimStrings.join('\n')}
                        onChange={event => update('trimStrings', event.target.value.split('\n').filter(Boolean))}
                      />
                    </div>
                </Collapsible>
              </div>
            </section>
            <aside className="airp-regex-options">
              <section>
                <div className="airp-regex-option-head">
                  <h3>生效位置</h3>
                  <HelpTip label="生效位置说明">
                    世界书仅处理发送给模型的内容；思维链同时支持保存与页面显示。
                    {unsupported.length > 0 ? ` 原文件包含其他位置（${unsupported.join('、')}），已自动保留。` : ''}
                  </HelpTip>
                </div>
                <div className="airp-regex-checks">
                  {placements.map(([id, label]) => (
                    <Checkbox
                      key={id}
                      label={label}
                      checked={draft.placement.includes(id)}
                      onChange={enabled =>
                        update(
                          'placement',
                          enabled ? [...draft.placement, id] : draft.placement.filter(value => value !== id),
                        )
                      }
                    />
                  ))}
                </div>
              </section>
              <section>
                <div className="airp-regex-option-head">
                  <h3>处理范围</h3>
                  <HelpTip label="处理范围说明">
                    两项都不勾选时直接修改保存的正文；同时勾选则分别处理页面显示与发送内容。
                    {hasPluginOnly ? ' 原文件含其他工具专用范围（已保留），不参与 AIRP 生成。' : ''}
                  </HelpTip>
                </div>
                <div className="airp-regex-checks">
                  <Checkbox
                    label="仅改变显示"
                    checked={draft.markdownOnly}
                    onChange={enabled => update('markdownOnly', enabled)}
                  />
                  <Checkbox
                    label="仅改变发送内容"
                    checked={draft.promptOnly}
                    onChange={enabled => update('promptOnly', enabled)}
                  />
                  <Checkbox
                    label="编辑消息时运行"
                    checked={draft.runOnEdit}
                    onChange={enabled => update('runOnEdit', enabled)}
                  />
                </div>
              </section>
              <section>
                <div className="airp-regex-option-head">
                  <h3>消息深度</h3>
                  <HelpTip label="消息深度说明">最新一条消息深度为 0，向上逐条递增；留空或填 -1 表示不限。</HelpTip>
                </div>
                <div className="airp-regex-depth">
                  {(['minDepth', 'maxDepth'] as const).map(key => (
                    <div key={key} className="airp-regex-field">
                      <span className="airp-regex-field-label">{key === 'minDepth' ? '最小深度' : '最大深度'}</span>
                      <Input
                        type="number"
                        min={-1}
                        step={1}
                        aria-label={key === 'minDepth' ? '最小深度' : '最大深度'}
                        value={draft[key] ?? ''}
                        placeholder="不限"
                        onChange={event => update(key, event.target.value === '' ? null : Number(event.target.value))}
                      />
                    </div>
                  ))}
                </div>
              </section>
              <section>
                <div className="airp-regex-field">
                  <span className="airp-regex-field-label">查找表达式中的宏</span>
                  <SelectMenu
                    ariaLabel="宏替换模式"
                    value={String(draft.substituteRegex)}
                    options={MACRO_OPTIONS}
                    onChange={next => update('substituteRegex', Number(next))}
                  />
                </div>
              </section>
            </aside>
          </div>
          {error && <NoticeBar tone="error" message={error.message} detail={error.detail} />}
        </div>
      </Modal>
      {confirmDialog}
    </>
  );
}

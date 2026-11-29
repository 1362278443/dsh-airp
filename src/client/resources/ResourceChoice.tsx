import { useId, useState } from 'react';
import {
  Button,
  Checkbox,
  DisclosureRow,
  Modal,
  SegmentedControl,
  StateDot,
  Tag,
  IconCheckOutlineRegular,
  IconEditOutlineRegular,
  IconChevronDownOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { AssetSummary } from '../../shared/core/model.js';
import type { SessionWorldbook, WorldbookSource } from '../../shared/core/protocol.js';
import { PageEmpty, PageSearch } from '../ui/PageLayout.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { Collapsible } from '../ui/Collapsible.js';
import { formatUserError } from '../ui/error-copy.js';
const labels: Record<WorldbookSource, string> = {
  session: '本局附加',
  persona: '人设',
  'character-primary': '主世界书',
  'character-auxiliary': '角色附加',
  'character-settings': '角色全局',
  preset: '预设',
  global: '全局',
};
type Common = {
  title: string;
  options: AssetSummary[];
  query: string;
  onQueryChange: (value: string) => void;
  busy: boolean;
  error: string;
  onClearError: () => void;
  onRetry?: () => void;
  onClose: () => void;
  worldbooks?: SessionWorldbook[];
  onManage?: (id?: string) => void;
};
export type ResourceChoiceProps = Common &
  (
    | { mode: 'single'; value: string | null; allowEmpty?: boolean; onSelect: (id: string | null) => Promise<void> }
    | { mode: 'multi'; values: ReadonlySet<string>; onToggle: (id: string, on: boolean) => Promise<void> }
  );
function InheritedSources({ sources }: { sources: WorldbookSource[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <DisclosureRow
        icon={<IconChevronDownOutlineRegular size={14} />}
        title="继承来源"
        open={open}
        expandable
        expandOnRowClick
        onToggle={() => setOpen(!open)}
      />
      <Collapsible open={open}>
        <small>取消本局附加后，仍由{sources.map(source => labels[source]).join('、')}纳入。</small>
      </Collapsible>
    </>
  );
}
export function ResourceChoice(props: ResourceChoiceProps) {
  const [filter, setFilter] = useState('all');
  const filterId = useId();
  const sourceMap = new Map(props.worldbooks?.map(book => [book.id, book.sources]));
  const options = props.options.filter(
    option =>
      option.name.toLocaleLowerCase().includes(props.query.toLocaleLowerCase()) &&
      (filter === 'all' ||
        (filter === 'session'
          ? sourceMap.get(option.id)?.includes('session')
          : sourceMap.get(option.id)?.some(source => source !== 'session'))),
  );
  const formattedError = props.error ? formatUserError(props.error) : null;
  const footer =
    props.onRetry || props.busy ? (
      <div className="airp-choice-footer">
        {props.busy && (
          <span className="airp-choice-status" role="status">
            <StateDot state="ongoing" size={14} /> 正在更新…
          </span>
        )}
        {props.onRetry && (
          <Button size="sm" variant="outline" disabled={props.busy} onClick={props.onRetry}>
            重新加载
          </Button>
        )}
      </div>
    ) : undefined;
  return (
    <Modal
      open
      title={props.title}
      closeLabel="关闭"
      className="airp-modal airp-modal-md airp-choice-dialog"
      contentClassName="airp-modal-content"
      footer={footer}
      onClose={props.onClose}
    >
      <div className="airp-choice-search">
        <PageSearch label="搜索资源" placeholder="搜索名称" value={props.query} onChange={props.onQueryChange} />
      </div>
      {props.mode === 'multi' && (
        <div className="airp-choice-toolbar">
          <SegmentedControl
            id={filterId}
            label="世界书来源筛选"
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: '全部' },
              { value: 'session', label: '本局附加' },
              { value: 'inherited', label: '继承来源' },
            ]}
          />
          <Tag tone="neutral">{`已关联 ${props.worldbooks?.length ?? 0} 本`}</Tag>
        </div>
      )}
      {formattedError && (
        <NoticeBar
          tone="error"
          message={formattedError.message}
          detail={formattedError.detail}
          onDismiss={props.onClearError}
        />
      )}
      <div className="airp-choice-list" aria-busy={props.busy}>
        {props.mode === 'single' && props.allowEmpty && (
          <button
            type="button"
            className="airp-choice-option"
            disabled={props.busy}
            aria-pressed={props.value === null}
            onClick={() => void props.onSelect(null)}
          >
            <span>不使用人设</span>
            {props.value === null && <IconCheckOutlineRegular size={18} />}
          </button>
        )}
        {options.map(option => {
          const sources = sourceMap.get(option.id) ?? [],
            inherited = sources.filter(source => source !== 'session');
          return props.mode === 'single' ? (
            <button
              key={option.id}
              type="button"
              className="airp-choice-option"
              disabled={props.busy}
              aria-pressed={props.value === option.id}
              onClick={() => void props.onSelect(option.id)}
            >
              <span>{option.name}</span>
              {props.value === option.id && <IconCheckOutlineRegular size={18} />}
            </button>
          ) : (
            <div className="airp-choice-book" key={option.id}>
              <Checkbox
                label={`本局附加：${option.name}`}
                className="airp-visually-hidden-label"
                checked={props.values.has(option.id)}
                disabled={props.busy}
                onChange={on => void props.onToggle(option.id, on)}
              />
              <div className="airp-choice-book-text">
                <strong>{option.name}</strong>
                <div className="airp-choice-tags">
                  {sources.length > 0 ? (
                    sources.map(source => (
                      <Tag key={source} tone={source === 'session' ? 'info' : 'neutral'}>
                        {labels[source]}
                      </Tag>
                    ))
                  ) : (
                    <Tag tone="quiet">未启用</Tag>
                  )}
                </div>
                {inherited.length > 0 && <InheritedSources sources={inherited} />}
              </div>
              {props.onManage && (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`编辑 ${option.name}`}
                  disabled={props.busy}
                  icon={<IconEditOutlineRegular size={16} />}
                  onClick={() => props.onManage?.(option.id)}
                />
              )}
            </div>
          );
        })}
        {!options.length && !props.busy && <PageEmpty title="没有匹配项" description="换个关键词试试。" />}
      </div>
    </Modal>
  );
}

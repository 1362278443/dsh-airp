import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Button,
  DisclosureRow,
  SegmentedControl,
  StateDot,
  Tag,
  IconChevronDownOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { JsonObject } from '../../shared/core/model.js';
import type { AttemptRecordHeader, PreviewResult, SentAttemptRecord, WorldbookAttemptRecord } from '../../shared/core/protocol.js';
import type { PageState } from '../core/controller.js';
import { rpc } from '../core/api.js';
import { PageSearch } from '../ui/PageLayout.js';
import { JsonInspector } from '../ui/JsonInspector.js';
import { Collapsible } from '../ui/Collapsible.js';
import { HelpTip } from '../ui/HelpTip.js';
import { LoadingSkeleton } from '../ui/LoadingSkeleton.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { formatUserError } from '../ui/error-copy.js';
import {
  diagnosticRows,
  messageParts,
  positionLabel,
  recordStatus,
  type DiagnosticRow,
} from './session-record-display.js';
type RecordsProps = { state: PageState; draft: string; kind: 'worldbook' | 'sent' };
const PAGE_SIZE = 25;
const roleLabels: Record<string, string> = { system: '系统', user: '用户', assistant: '助手', tool: '工具' };

function RecordDisclosure({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <DisclosureRow
        className="airp-record-disclosure"
        rowClassName="airp-record-disclosure-heading"
        titleClassName="airp-record-disclosure-title"
        contentClassName="airp-record-disclosure-content"
        icon={<IconChevronDownOutlineRegular size={14} />}
        previewChevron={false}
        title={title}
        open={open}
        expandable
        expandOnRowClick
        onToggle={() => setOpen(!open)}
      />
      <Collapsible open={open}>{children}</Collapsible>
    </>
  );
}

function Pagination({
  count,
  page,
  onChange,
  label,
}: {
  count: number;
  page: number;
  onChange: (page: number) => void;
  label: string;
}) {
  const pages = Math.max(1, Math.ceil(count / PAGE_SIZE));
  if (pages === 1) return null;
  return (
    <nav className="airp-record-pages" aria-label={`${label}分页`}>
      <Button size="sm" disabled={page === 0} onClick={() => onChange(page - 1)}>
        上一页
      </Button>
      <span>
        第 {page + 1} / {pages} 页，共 {count} 条
      </span>
      <Button size="sm" disabled={page + 1 >= pages} onClick={() => onChange(page + 1)}>
        下一页
      </Button>
    </nav>
  );
}

function RecordWarnings({ title, warnings, excluded }: { title: string; warnings: readonly string[]; excluded?: string }) {
  const repeatedError = excluded?.trim();
  const unique = [...new Set(warnings.map(warning => warning.trim()).filter(warning => warning && warning !== repeatedError))];
  if (!unique.length) return null;
  return (
    <RecordDisclosure title={`${title}（${unique.length}）`}>
      <ul className="airp-notice-details">
        {unique.map(warning => <li key={warning}>{warning}</li>)}
      </ul>
    </RecordDisclosure>
  );
}

function CopyText({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const [copying, setCopying] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      window.clearTimeout(timer.current);
    };
  }, []);
  async function copy() {
    if (pending.current) return;
    pending.current = true;
    setCopying(true);
    setError('');
    setCopied(false);
    try {
      await navigator.clipboard.writeText(text);
      if (mounted.current) {
        setCopied(true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), 2000);
      }
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      pending.current = false;
      if (mounted.current) setCopying(false);
    }
  }
  const parsedError = error ? formatUserError(error, '复制未成功，可以选择原文手动复制。') : null;
  return (
    <div className="airp-record-copy">
      <Button
        size="sm"
        disabled={copying}
        aria-busy={copying}
        icon={copying ? <StateDot state="ongoing" size={14} /> : undefined}
        onClick={() => void copy()}
      >
        {copying ? '正在复制…' : copied ? '已复制' : '复制原文'}
      </Button>
      {parsedError && (
        <NoticeBar
          tone="error"
          message={parsedError.message}
          detail={parsedError.detail}
          onDismiss={() => setError('')}
        />
      )}
    </div>
  );
}

function MessageDetail({ message, ordinal }: { message: JsonObject; ordinal: number }) {
  const parts = messageParts(message);
  return (
    <section className="airp-record-message-detail" aria-label={`第 ${ordinal} 条消息原文`}>
      {parts.length === 0 && <p className="airp-record-muted">无正文内容。</p>}
      {parts.map(part => (
        <div className="airp-record-part" key={part.index}>
          {part.text === null ? (
            <p className="airp-record-muted">非文本内容（{part.type}），见下方原始数据。</p>
          ) : part.text.length === 0 ? (
            <p className="airp-record-muted">空文本</p>
          ) : (
            <pre className="airp-record-original">{part.text}</pre>
          )}
        </div>
      ))}
    </section>
  );
}

function MessageList({ messages }: { messages: JsonObject[] }) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<number | null>(null);
  const rows = useMemo(
    () =>
      messages.map((message, index) => {
        const role = typeof message.role === 'string' ? message.role : '未记录角色';
        const roleName = Object.hasOwn(roleLabels, role) ? roleLabels[role]! : role;
        const parts = messageParts(message);
        const summary = parts
          .map(part => part.text ?? `非文本内容（${part.type}）`)
          .join(' ')
          .replace(/\s+/g, ' ');
        return {
          message,
          index,
          roleName,
          summary,
          search: `${role} ${roleName} ${String(message.name ?? '')} ${summary}`.toLocaleLowerCase(),
        };
      }),
    [messages],
  );
  const filtered = useMemo(() => rows.filter(row => row.search.includes(query.toLocaleLowerCase())), [rows, query]);
  const currentPage = Math.min(page, Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1));
  const visible = filtered.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  return (
    <div className="airp-record-messages">
      <PageSearch
        label="搜索消息"
        placeholder="搜索角色或消息正文"
        value={query}
        onChange={query => {
          setQuery(query);
          setPage(0);
          setSelected(null);
        }}
      />
      {query && (
        <p className="airp-record-caption">
          匹配 {filtered.length} / {messages.length} 条消息
        </p>
      )}
      {messages.length === 0 ? (
        <p className="airp-record-empty">没有消息内容。</p>
      ) : filtered.length === 0 ? (
        <p className="airp-record-empty">没有匹配的消息。试试其他关键词。</p>
      ) : (
        <ol className="airp-record-message-list" aria-label="消息列表">
          {visible.map(row => (
            <li key={row.index}>
              <DisclosureRow
                className="airp-record-message"
                rowClassName="airp-record-message-row"
                titleClassName="airp-record-role"
                contentClassName="airp-record-message-content"
                contentLayoutClassName="airp-record-message-heading"
                icon={<IconChevronDownOutlineRegular size={14} />}
                previewChevron={false}
                title={row.roleName}
                open={selected === row.index}
                expandable
                expandOnRowClick
                keepContentWhenOpen
                collapsedContent={<span className="airp-record-summary">{row.summary || '空正文'}</span>}
                onToggle={() => setSelected(selected === row.index ? null : row.index)}
              />
              <Collapsible open={selected === row.index}>
                <MessageDetail message={row.message} ordinal={row.index + 1} />
              </Collapsible>
            </li>
          ))}
        </ol>
      )}
      <Pagination
        count={filtered.length}
        page={currentPage}
        onChange={value => {
          setPage(value);
          setSelected(null);
        }}
        label="消息"
      />
    </div>
  );
}

function WorldbookDetail({ row }: { row: DiagnosticRow }) {
  return (
    <div className="airp-record-world-detail">
      <dl className="airp-record-facts">
        <div>
          <dt>结果</dt>
          <dd>
            {row.activated === true
              ? '已激活；未记录具体命中路径'
              : row.activated === false
                ? row.reason
                : '未记录激活结果'}
          </dd>
        </div>
        <div>
          <dt>注入位置</dt>
          <dd>
            {positionLabel(row.raw.position ?? row.config?.position)}
            {row.raw.position === undefined && row.config?.position !== undefined ? '（快照配置）' : ''}
          </dd>
        </div>
        {row.bookRevision !== null && (
          <div>
            <dt>世界书版本</dt>
            <dd>{row.bookRevision}（发送时快照）</dd>
          </div>
        )}
      </dl>
      {row.activated === true && (
        <>
          <h4>记录的激活内容</h4>
          {typeof row.raw.content === 'string' ? (
            row.raw.content.length ? (
              <>
                <CopyText text={row.raw.content} />
                <pre className="airp-record-original">{row.raw.content}</pre>
              </>
            ) : (
              <p className="airp-record-muted">激活内容为空。</p>
            )
          ) : (
            <p className="airp-record-muted">这条诊断未保存激活内容。</p>
          )}
        </>
      )}
      {!row.config && (
        <p className="airp-record-muted">快照中没有可唯一对应的条目配置，不使用当前资源替代。</p>
      )}
      <RecordDisclosure title="查看原始数据">
        <JsonInspector
          data={row.config ? { diagnostic: row.raw, config: row.config } : row.raw}
          label="原始世界书数据"
        />
      </RecordDisclosure>
    </div>
  );
}

function WorldbookRecords({ attempt }: { attempt: WorldbookAttemptRecord }) {
  const filterId = useId();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState<number | null>(null);
  const rows = useMemo(() => diagnosticRows(attempt.worldbooks, attempt.activatedWorldInfo), [attempt]);
  const activeCount = rows.filter(row => row.activated === true).length;
  const inactiveCount = rows.filter(row => row.activated === false).length;
  const filtered = useMemo(
    () =>
      rows.filter(
        row =>
          (filter === 'all' || row.activated === (filter === 'active')) &&
          `${row.title} ${row.book} ${row.source} ${row.reason} ${String(row.raw.content ?? '')} ${String(row.config?.content ?? '')}`
            .toLocaleLowerCase()
            .includes(query.toLocaleLowerCase()),
      ),
    [rows, query, filter],
  );
  const currentPage = Math.min(page, Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1));
  return (
    <section className="airp-record-worldbook">
      <div className="airp-record-heading">
        <div className="airp-record-title-row">
          <h3>条目激活结果</h3>
          <HelpTip label="世界书记录说明">
            名称、配置和内容来自最近一次发送时的资源快照。已激活不等于最终进入模型请求，最终内容请查看“发送记录”。
          </HelpTip>
        </div>
      </div>
      <PageSearch
        label="搜索世界书记录"
        placeholder="搜索条目、世界书或内容"
        value={query}
        onChange={query => {
          setQuery(query);
          setPage(0);
        }}
      />
      <div className="airp-record-filters">
        <SegmentedControl<'all' | 'active' | 'inactive'>
          id={filterId}
          label="激活结果筛选"
          value={filter}
          options={[
            { value: 'all', label: `全部 ${rows.length}` },
            { value: 'active', label: `已激活 ${activeCount}` },
            { value: 'inactive', label: `未激活 ${inactiveCount}` },
          ]}
          onChange={next => {
            setFilter(next);
            setPage(0);
            setExpanded(null);
          }}
        />
      </div>
      {rows.length === 0 ? (
        <p className="airp-record-empty">最近一次发送没有保存世界书记录，不能据此判断是否激活。</p>
      ) : (
        <>
          {activeCount === 0 && <p className="airp-record-caption">最近一次发送没有已激活条目。</p>}
          {filtered.length === 0 ? (
            <p className="airp-record-empty">没有符合筛选条件的条目。</p>
          ) : (
            <>
              <div className="airp-record-world-columns" aria-hidden="true">
                <span>条目</span>
                <span>世界书</span>
                <span>来源</span>
                <span>结果</span>
              </div>
              <ul className="airp-record-world-list">
                {filtered.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE).map(row => {
                  const isOpen = expanded === row.key;
                  return (
                    <li key={row.key}>
                      <button
                        type="button"
                        className="airp-record-world-row"
                        aria-expanded={isOpen}
                        onClick={() => setExpanded(isOpen ? null : row.key)}
                      >
                        <span className="airp-record-world-title">
                          <IconChevronDownOutlineRegular
                            size={14}
                            className="airp-record-world-chevron"
                            aria-hidden="true"
                          />
                          <span>{row.title}</span>
                        </span>
                        <span>{row.book}</span>
                        <span className="airp-record-muted">{row.source}</span>
                        <span data-activated={row.activated}>
                          {row.activated === true ? (
                            <Tag tone="success">已激活</Tag>
                          ) : row.activated === false ? (
                            <Tag tone="neutral">未激活</Tag>
                          ) : (
                            <Tag tone="quiet">未记录</Tag>
                          )}
                        </span>
                      </button>
                      <Collapsible open={isOpen}>
                        <WorldbookDetail row={row} />
                      </Collapsible>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </>
      )}
      <Pagination count={filtered.length} page={currentPage} onChange={setPage} label="世界书记录" />
      <RecordDisclosure title="查看原始数据">
        <JsonInspector
          data={{
            diagnostics: attempt.activatedWorldInfo,
            worldInfoSettings: attempt.worldInfoSettings,
          }}
          label="原始世界书数据"
        />
      </RecordDisclosure>
    </section>
  );
}

function RequestSummary({ attempt: data }: { attempt: SentAttemptRecord }) {
  const parsedError = data.error ? formatUserError(data.error.message, '本次请求未能完成') : null;
  return (
    <div className="airp-record-request-summary">
      <dl className="airp-record-facts">
        <div>
          <dt>模型</dt>
          <dd>{data.effectiveCallConfig.model || '未记录'}</dd>
        </div>
        <div>
          <dt>消息</dt>
          <dd>{data.preparedMessages.length} 条</dd>
        </div>
        <div>
          <dt>估算上下文</dt>
          <dd>
            {typeof data.tokenCounts.prompt === 'number'
              ? `约 ${data.tokenCounts.prompt.toLocaleString()} token`
              : '未记录'}
          </dd>
        </div>
      </dl>
      {parsedError && (
        <NoticeBar
          tone="error"
          message={parsedError.message}
          detail={parsedError.detail}
          className="airp-record-notice"
        />
      )}
      <RecordWarnings title="发送警告" warnings={data.warnings} excluded={data.error?.message} />
    </div>
  );
}

interface PreviewSnapshot {
  result: PreviewResult;
  draft: string;
  revision: number;
  globalsRevision: number;
}
function Preview({ state, draft }: { state: PageState; draft: string }) {
  const [snapshot, setSnapshot] = useState<PreviewSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const current = state.current;
  if (!current) return null;
  const stale =
    snapshot !== null &&
    (snapshot.draft !== draft ||
      snapshot.revision !== current.session.revision ||
      snapshot.globalsRevision !== current.globalsRevision);
  async function preview() {
    if (!current || pending.current || state.running || state.settingsBusy || state.messageBusy) return;
    pending.current = true;
    setBusy(true);
    setError('');
    const capture = { draft, revision: current.session.revision, globalsRevision: current.globalsRevision };
    try {
      const result = await rpc('preview', {
        sessionId: current.session.id,
        expectedRevision: capture.revision,
        action: 'normal',
        input: draft,
        view: {
          isMobile: window.innerWidth < 900,
          firstDisplayedMessageId: current.messages[0]?.id ?? null,
          inputText: draft,
        },
      });
      if (mounted.current) setSnapshot({ ...capture, result });
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  const parsedError = error ? formatUserError(error, '预览未能完成，草稿仍保留，可以重试。') : null;
  return (
    <section className="airp-record-preview" aria-label="下一次发送预览" aria-busy={busy}>
      <div className="airp-record-heading">
        <h3>下一次发送预览</h3>
        <Button
          disabled={busy || state.running || state.settingsBusy || state.messageBusy}
          aria-busy={busy}
          icon={busy ? <StateDot state="ongoing" size={14} /> : undefined}
          onClick={() => void preview()}
        >
          {busy ? '正在预览…' : snapshot ? '重新预览' : '预览当前草稿'}
        </Button>
      </div>
      {parsedError && (
        <NoticeBar
          tone="error"
          message={parsedError.message}
          detail={parsedError.detail}
          className="airp-record-notice"
          onDismiss={() => setError('')}
        />
      )}
      {busy && !snapshot && <LoadingSkeleton variant="list" rows={3} label="正在生成发送预览" />}
      {snapshot && (
        <div className="airp-record-preview-result" aria-busy={busy}>
          <div className="airp-record-preview-status" role="status">
            <Tag tone="neutral">尚未发送</Tag>
            {stale && <Tag tone="warning">预览已过期</Tag>}
            {busy && <Tag tone="info">正在更新</Tag>}
            <span className="airp-record-caption">
              {snapshot.result.messages.length} 条消息
              {typeof snapshot.result.compiled.tokenCounts.prompt === 'number'
                ? ` · 约 ${snapshot.result.compiled.tokenCounts.prompt.toLocaleString()} 上下文 token`
                : ''}
            </span>
          </div>
          <RecordWarnings title="预览警告" warnings={snapshot.result.compiled.warnings} />
          <MessageList key={snapshot.result.stamp.randomSeed} messages={snapshot.result.messages} />
          <RecordDisclosure key={`technical-${snapshot.result.stamp.randomSeed}`} title="查看原始数据">
            <JsonInspector
              data={{
                messages: snapshot.result.messages,
                tokenCounts: snapshot.result.compiled.tokenCounts,
                warnings: snapshot.result.warnings,
                input: snapshot.draft,
                sessionRevision: snapshot.revision,
                globalsRevision: snapshot.globalsRevision,
                stamp: snapshot.result.stamp,
              }}
              label="预览原始数据（未发送）"
              copyable={false}
            />
          </RecordDisclosure>
        </div>
      )}
    </section>
  );
}

function RecordsContent({ state, draft, kind }: RecordsProps) {
  const { id: sessionId, revision } = state.current!.session;
  const modeId = useId();
  const [record, setRecord] = useState<{ header: AttemptRecordHeader; details: SentAttemptRecord | WorldbookAttemptRecord } | null>(null);
  const cached = useRef<{ key: string; details: SentAttemptRecord | WorldbookAttemptRecord } | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [attemptError, setAttemptError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [previewOpen, setPreviewOpen] = useState(false);
  useEffect(() => {
    if (previewOpen) return;
    const abort = new AbortController();
    setLoading(true);
    setAttemptError('');
    void rpc('getAttemptHeader', { sessionId }, abort.signal)
      .then(async header => {
        if (abort.signal.aborted) return;
        if (!header) {
          cached.current = undefined;
          setRecord(null);
          setHasLoaded(true);
          return;
        }
        if (header.sessionId !== sessionId) throw Error('服务返回了不匹配的请求记录');
        const key = JSON.stringify([header.id, header.status, header.completedAt, header.forwarded, kind, refresh]);
        const details = cached.current?.key === key ? cached.current.details
          : await rpc('getAttemptDetails', { sessionId, attemptId: header.id, kind }, abort.signal);
        if (abort.signal.aborted) return;
        if (details.kind !== kind) throw Error('服务返回了不匹配的记录类型');
        cached.current = { key, details };
        setRecord({ header, details });
        setHasLoaded(true);
      })
      .catch(failure => {
        if (!abort.signal.aborted) setAttemptError(failure instanceof Error ? failure.message : String(failure));
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [sessionId, revision, state.running, refresh, kind, previewOpen]);
  const attempt = record?.details;
  const parsedRecordError = attemptError
    ? formatUserError(attemptError, '发送记录未能读取，可以刷新后再试。')
    : null;
  return (
    <div className="airp-session-records">
      <section className="airp-record-selector" aria-label="最近一次发送">
        <div className="airp-record-toolbar">
          {kind === 'sent' && (
            <SegmentedControl<'sent' | 'preview'>
              id={modeId}
              label="发送记录模式"
              className="airp-record-mode-switch"
              value={previewOpen ? 'preview' : 'sent'}
              options={[
                { value: 'sent', label: '已发送' },
                { value: 'preview', label: '下一次预览' },
              ]}
              onChange={mode => setPreviewOpen(mode === 'preview')}
            />
          )}
          {!previewOpen && record && (
            <p className="airp-record-latest" role="status">
              {new Date(record.header.createdAt).toLocaleString()} · {recordStatus(record.header.status, record.header.forwarded ?? undefined)}
            </p>
          )}
          {!previewOpen && (
            <Button
              size="sm"
              disabled={loading}
              aria-busy={loading}
              icon={loading ? <StateDot state="ongoing" size={14} /> : undefined}
              onClick={() => setRefresh(value => value + 1)}
            >
              刷新记录
            </Button>
          )}
        </div>
      </section>
      {!previewOpen && parsedRecordError && (
        <NoticeBar tone="error" message={parsedRecordError.message} detail={parsedRecordError.detail}
          className="airp-record-notice" />
      )}
      <Collapsible open={!previewOpen} keepMounted className="airp-record-history">
        <div aria-busy={loading}>
        {record && attempt ? (
          attempt.kind === 'worldbook' ? <WorldbookRecords key={record.header.id} attempt={attempt} /> : (
            <section key={record.header.id}>
              <RequestSummary attempt={attempt} />
              <MessageList messages={attempt.preparedMessages} />
              <RecordDisclosure title="查看原始数据">
                <JsonInspector
                  data={{
                    action: attempt.action,
                    config: attempt.effectiveCallConfig,
                    tokenCounts: attempt.tokenCounts,
                    messages: attempt.preparedMessages,
                    forwarded: record.header.forwarded,
                    warnings: attempt.warnings,
                    error: attempt.error,
                  }}
                  label="发送原始数据"
                  copyable={false}
                />
              </RecordDisclosure>
            </section>
          )
        ) : loading && !hasLoaded ? (
          <LoadingSkeleton variant="list" rows={4} label="正在读取发送记录" />
        ) : !parsedRecordError && <p className="airp-record-empty">暂无发送记录。</p>}
        </div>
      </Collapsible>
      {kind === 'sent' && (
        <Collapsible open={previewOpen} keepMounted>
          <Preview state={state} draft={draft} />
        </Collapsible>
      )}
    </div>
  );
}

export function SessionRecords(props: RecordsProps) {
  const { state, kind } = props;
  if (!state.current) return null;
  return <RecordsContent key={`${state.current.session.id}:${kind}`} {...props} />;
}

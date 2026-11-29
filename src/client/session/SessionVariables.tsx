import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button, SegmentedTabs } from '@deepseek-ai/dsh-client-ui-primitives';
import type { AssistantMessage } from '../../shared/core/model.js';
import type { SessionView } from '../../shared/core/protocol.js';
import type { VariableFullRead, VariableOperation, VariableRevision, VariableTarget } from '../../shared/variables/variables.js';
import type { Controller, PageState } from '../core/controller.js';
import { getVariables, rpc, updateVariables } from '../core/api.js';
import type { SessionEditState } from './session-form-state.js';
import { VariableTree } from '../variables/variable-tree.js';
import { SelectMenu, type SelectOption } from '../ui/SelectMenu.js';
import { HelpTip } from '../ui/HelpTip.js';
import { LoadingSkeleton } from '../ui/LoadingSkeleton.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { formatUserError } from '../ui/error-copy.js';

type Scope = 'global' | 'session' | 'message';
const labels: Record<Scope, string> = { global: '全局', session: '当前聊天', message: '历史回复' };
type Props = { state: PageState; controller: Controller; onEditState: (state: SessionEditState) => void };
export function SessionVariables(props: Props) {
  return props.state.current ? (
    <VariableManager key={props.state.current.session.id} {...props} current={props.state.current} />
  ) : null;
}
/** Refresh the loaded history window, so a variable acknowledgement cannot collapse earlier pages. */
async function refreshLoadedView(sessionId: string, controller: Controller): Promise<SessionView | null> {
  let refreshed = await rpc('getSession', { sessionId });
  const earliest = controller.snapshot().current?.messages[0]?.position;
  if (earliest !== undefined) {
    while (refreshed.hasMore && refreshed.beforePosition !== null && refreshed.beforePosition > earliest) {
      const page = await rpc('getMessagesPage', { sessionId, beforePosition: refreshed.beforePosition });
      if (page.session.revision !== refreshed.session.revision) return null;
      const ids = new Set(refreshed.messages.map(message => message.id));
      refreshed = {
        ...refreshed,
        messages: [...page.messages.filter(message => !ids.has(message.id)), ...refreshed.messages],
        display: [...page.display.filter(message => !ids.has(message.messageId)), ...refreshed.display],
        hasMore: page.hasMore,
        beforePosition: page.beforePosition,
        ...(refreshed.runtime && page.runtime
          ? {
              runtime: {
                ...refreshed.runtime,
                messages: [
                  ...page.runtime.messages.filter(message => !ids.has(message.id)),
                  ...refreshed.runtime.messages,
                ],
              },
            }
          : {}),
      };
    }
  }
  return refreshed;
}
function VariableManager({ state, controller, onEditState, current }: Props & { current: SessionView }) {
  const id = useId(),
    sessionId = current.session.id;
  const [selectedMessage, setSelectedMessage] = useState<AssistantMessage | null>(null);
  const [scope, setScope] = useState<Scope>('session'),
    [messageId, setMessageId] = useState(''),
    [candidateId, setCandidateId] = useState('');
  const [read, setRead] = useState<{ key: string; snapshot: VariableFullRead } | null>(null),
    [error, setError] = useState('');
  const readEpoch = useRef(0),
    busy = useRef(false);
  const messages = useMemo(() => {
    const loaded = current.messages.filter(message => message.role === 'assistant');
    return selectedMessage && selectedMessage.id === messageId && !loaded.some(item => item.id === messageId)
      ? [selectedMessage, ...loaded].sort((a, b) => a.position - b.position)
      : loaded;
  }, [current.messages, selectedMessage, messageId]);
  const message = messages.find(item => item.id === messageId);
  const messageOptions = useMemo<SelectOption[]>(
    () =>
      messages.map(item => {
        const preview = (
          item.candidates.find(candidate => candidate.id === item.selectedCandidateId)?.text ?? ''
        )
          .replace(/\s+/g, ' ')
          .trim();
        return {
          value: item.id,
          label: `${item.position + 1} · ${item.speaker} · ${preview || '无正文'}`,
        };
      }),
    [messages],
  );
  const candidateOptions = useMemo<SelectOption[]>(
    () =>
      (message?.candidates ?? []).map((candidate, index) => {
        const preview = candidate.text.replace(/\s+/g, ' ').trim();
        return {
          value: candidate.id,
          label: `备选 ${index + 1}${candidate.id === message?.selectedCandidateId ? '（当前）' : ''} · ${preview || '无正文'}`,
        };
      }),
    [message],
  );
  const target = useMemo<VariableTarget | null>(
    () =>
      scope === 'message'
        ? messageId && candidateId
          ? { type: 'message', messageId, candidateId }
          : null
        : { type: scope },
    [scope, messageId, candidateId],
  );
  const targetKey = JSON.stringify([sessionId, target]);
  const stamp = scope === 'global' ? current.globalsRevision : current.session.revision;
  const active = read?.key === targetKey ? read.snapshot : null;
  const generation = state.running || !!current.session.activeAttemptId;
  const locked =
    state.loading ||
    state.settingsBusy ||
    state.messageBusy ||
    (scope !== 'global' && generation) ||
    active?.source.type === 'initialization';
  async function reload() {
    if (!target) return;
    const epoch = ++readEpoch.current;
    const snapshot = await getVariables({ sessionId, target });
    if (
      epoch !== readEpoch.current ||
      snapshot.kind !== 'all' ||
      controller.snapshot().current?.session.id !== sessionId
    )
      return;
    setRead({ key: targetKey, snapshot });
    setError('');
  }
  useEffect(() => {
    setError('');
    if (!target) {
      setRead(null);
      return;
    }
    const abort = new AbortController(),
      epoch = ++readEpoch.current;
    void getVariables({ sessionId, target }, abort.signal)
      .then(snapshot => {
        if (epoch === readEpoch.current && snapshot.kind === 'all') setRead({ key: targetKey, snapshot });
      })
      .catch(reason => {
        if (!abort.signal.aborted && epoch === readEpoch.current) {
          setRead(null);
          setError(reason instanceof Error ? reason.message : String(reason));
        }
      });
    return () => {
      abort.abort();
      readEpoch.current++;
    };
  }, [targetKey, stamp]);
  useEffect(() => {
    return () => {
      readEpoch.current++;
      onEditState({ dirty: false, busy: false });
    };
  }, [onEditState]);
  async function write(operations: VariableOperation[], expectedRevision: VariableRevision) {
    const live = controller.snapshot();
    if (
      !target ||
      busy.current ||
      live.current?.session.id !== sessionId ||
      live.settingsBusy ||
      live.messageBusy ||
      live.loading ||
      (scope !== 'global' && (live.running || live.current.session.activeAttemptId || generation))
    )
      throw Error('当前正在处理聊天，请稍后编辑。');
    busy.current = true;
    controller.update({ settingsBusy: true });
    try {
      const result = await updateVariables({ sessionId, target }, operations, expectedRevision);
      // The durable acknowledgement is independent of the fallible native history refresh.
      if (controller.snapshot().current?.session.id === sessionId) {
        for (const warning of result.warnings ?? []) controller.notices.record(warning);
        if (result.warnings?.length) controller.notices.notify('变量已保存，页面显示未能刷新。', undefined, true);
        if (scope === 'global' && result.revision.type === 'global') {
          const latest = controller.snapshot().current!;
          controller.update({
            current: { ...latest, globals: result.values, globalsRevision: result.revision.revision },
          });
        } else if (result.succeeded.length) {
          try {
            const refreshed = await refreshLoadedView(sessionId, controller);
            if (refreshed && controller.snapshot().current?.session.id === sessionId)
              controller.update({ current: refreshed });
          } catch (reason) {
            controller.notify('变量已保存，消息显示未能刷新。', reason, true);
          }
        }
      }
      return result;
    } finally {
      busy.current = false;
      controller.update({ settingsBusy: false });
    }
  }
  const parsedError = error ? formatUserError(error, '变量未能读取，请重试。') : null;
  return (
    <section className="airp-session-variables" aria-label="会话变量">
      <div className="airp-variable-toolbar">
        <SegmentedTabs<Scope>
          label="变量作用域"
          value={scope}
          onChange={setScope}
          items={[
            { value: 'global', label: labels.global, id: `${id}-global`, panelId: `${id}-tree` },
            { value: 'session', label: labels.session, id: `${id}-session`, panelId: `${id}-tree` },
            { value: 'message', label: labels.message, id: `${id}-message`, panelId: `${id}-tree` },
          ]}
        />
        <HelpTip label="变量作用域说明">
          {scope === 'global'
            ? '所有聊天共享，不随回退撤销。'
            : scope === 'message'
              ? '仅修改所选历史回复的记录，不影响后续消息。'
              : '跟随当前聊天最新有效回复。'}
        </HelpTip>
      </div>
      {scope === 'message' && (
        <div className="airp-variable-target">
          <div className="airp-variable-picker">
            <span className="airp-variable-picker-label">历史回复</span>
            <SelectMenu
              ariaLabel="历史回复"
              value={messageId}
              options={messageOptions}
              placeholder="选择历史回复"
              searchable
              searchPlaceholder="搜索历史回复"
              emptyLabel="没有匹配的历史回复"
              onChange={nextId => {
                setMessageId(nextId);
                setSelectedMessage(messages.find(item => item.id === nextId) ?? null);
                setCandidateId('');
              }}
            />
          </div>
          <div className="airp-variable-picker">
            <span className="airp-variable-picker-label">备选回复</span>
            <SelectMenu
              ariaLabel="备选回复"
              value={candidateId}
              options={candidateOptions}
              placeholder="选择备选回复"
              disabled={!message}
              searchable
              searchPlaceholder="搜索备选回复"
              emptyLabel="没有匹配的备选回复"
              onChange={setCandidateId}
            />
          </div>
          {current.hasMore && (
            <Button size="sm" disabled={state.loading} onClick={() => void controller.loadOlder()}>
              加载更早消息
            </Button>
          )}
        </div>
      )}
      {scope !== 'global' && generation && (
        <NoticeBar
          tone="info"
          message="正在生成回复，当前聊天和历史回复暂不可编辑。"
          className="airp-variable-notice"
        />
      )}
      {active?.source.type === 'initialization' && (
        <NoticeBar
          tone="info"
          message="尚无可编辑的历史记录；生成回复后即可修改。"
          className="airp-variable-notice"
        />
      )}
      {parsedError && (
        <NoticeBar
          tone="error"
          message={parsedError.message}
          detail={parsedError.detail}
          action={target ? { label: '重试', onClick: () => void reload() } : undefined}
          className="airp-variable-notice"
        />
      )}
      <div id={`${id}-tree`} role="tabpanel" aria-labelledby={`${id}-${scope}`}>
        {active ? (
          <VariableTree
            key={targetKey}
            value={active.values}
            schema={active.schema}
            targetKey={targetKey}
            revision={active.revision}
            readOnly={!!locked}
            onOperations={write}
            onReload={reload}
            onEditState={onEditState}
          />
        ) : target ? (
          parsedError ? null : (
            <LoadingSkeleton variant="list" rows={5} label="正在读取变量" />
          )
        ) : (
          <p className="airp-variable-hint" role="status">
            选择历史回复与备选回复以查看快照。
          </p>
        )}
      </div>
    </section>
  );
}

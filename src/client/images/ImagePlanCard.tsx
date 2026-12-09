import { useEffect, useRef, useState } from 'react';
import { Button, StateDot, TextShimmer } from '@deepseek-ai/dsh-client-ui-primitives';
import type { ImagePlanProgress } from '../../shared/images/index.js';
import { imageTargetKey, useImageState, type ImageController, type ImageMessageTarget } from './image-controller.js';

function stageLabel(plan?: ImagePlanProgress): string {
  switch (plan?.stage) {
    case 'compiling': return `正在编译预设${plan.presetName ? `「${plan.presetName}」` : ''}…`;
    case 'requesting': return '等待规划模型响应…';
    case 'reasoning': return `正在思考构思${plan.reasoningChars ? ` · ${plan.reasoningChars} 字` : ''}`;
    case 'writing': return `正在输出构思${plan.textChars ? ` · ${plan.textChars} 字` : ''}`;
    case 'tool-calling':
      return `正在生成${plan.activeTool === 'update_character_appearance' ? '角色外貌' : '画面提示词'}参数${plan.activeTool !== 'update_character_appearance' && plan.submittedImageCount < plan.targetImageCount ? `（第 ${plan.submittedImageCount + 1}/${plan.targetImageCount} 张）` : ''}…`;
    default: return '正在构思画面…';
  }
}

export function ImagePlanCard({ controller, target, persistedError }: {
  controller: ImageController;
  target: ImageMessageTarget;
  persistedError?: string;
}) {
  const state = useImageState(controller);
  const job = state.jobs.find(item => item.kind === 'plan' && item.sessionId === target.sessionId && item.messageId === target.messageId && item.candidateId === target.candidateId);
  const result = state.planResults.find(item => item.sessionId === target.sessionId && item.messageId === target.messageId && item.candidateId === target.candidateId);
  const expanded = state.expandedPlans.has(imageTargetKey(target));
  const stamp = result?.completedAt ?? 0;
  const dismissed = !job && controller.isPlanDismissed(target, stamp);
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const reasoningRef = useRef<HTMLPreElement>(null);
  const textRef = useRef<HTMLPreElement>(null);
  const followStream = useRef({ reasoning: true, text: true });
  const plan = job?.plan;
  const trace = plan ?? result;
  const submittedImageCount = plan?.submittedImageCount ?? result?.slotIds.length ?? 0;
  const quotaLabel = trace?.targetImageCount !== undefined ? `已受理 ${submittedImageCount}/${trace.targetImageCount} 张` : '';
  const startedAt = job?.startedAt ?? result?.startedAt ?? trace?.events?.[0]?.at;
  const elapsedMs = job ? Math.max(0, now - job.startedAt) : result?.elapsedMs ??
    (result?.startedAt !== undefined ? Math.max(0, result.completedAt - result.startedAt) : undefined);
  const outcome = result?.outcome ?? 'error';
  const hasDetails = Boolean(trace?.events?.length || trace?.reasoningTail || trace?.textTail);

  useEffect(() => {
    if (!job) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [job?.key, job?.startedAt]);

  useEffect(() => {
    if (!expanded) {
      followStream.current.reasoning = true;
      followStream.current.text = true;
      return;
    }
    if (reasoningRef.current && followStream.current.reasoning) reasoningRef.current.scrollTop = reasoningRef.current.scrollHeight;
    if (textRef.current && followStream.current.text) textRef.current.scrollTop = textRef.current.scrollHeight;
  }, [expanded, trace?.reasoningChars, trace?.textChars, trace?.reasoningTail, trace?.textTail]);

  const action = async (operation: () => Promise<void>) => {
    setBusy(true);
    setActionError('');
    try { await operation(); }
    catch (error) { setActionError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };

  if (!job && (dismissed || (!result && !persistedError) || (result && outcome === 'planned' && !expanded))) return null;

  const elapsedLabel = result?.elapsedMs !== undefined ? `（${(result.elapsedMs / 1000).toFixed(1)}s）` : '';
  const summary = job ? stageLabel(plan) : result ?
    outcome === 'error' ? `配图规划失败：${result.error ?? '未完成目标张数'}${quotaLabel ? `（${quotaLabel}）` : ''}` :
    outcome === 'cancelled' ? `已取消配图规划${quotaLabel ? `（${quotaLabel}）` : ''}` :
    `配图规划完成：已提交 ${result.slotIds.length}${result.targetImageCount !== undefined ? `/${result.targetImageCount}` : ''} 张${elapsedLabel}` : `配图规划失败：${persistedError}`;
  const showDetails = Boolean(job || (result && (outcome === 'planned' || hasDetails || expanded)));

  return (
    <div
      data-airp
      data-airp-image-plan={imageTargetKey(target)}
      data-stage={job ? plan?.stage ?? 'planning' : undefined}
      data-outcome={job ? undefined : outcome}
      data-airp-swipe-ignore="true"
      className="airp-img-plan-card"
    >
      <div className="airp-img-status-strip airp-img-plan-strip" data-tone={job ? 'pending' : outcome}>
        <div className="airp-img-status-main" role={!job && outcome === 'error' ? 'alert' : 'status'}>
          {job ? <><StateDot state="ongoing" size={14} /><TextShimmer active>{summary}</TextShimmer></> :
            <>{outcome === 'error' && <StateDot state="error" size={8} />}<span>{summary}</span></>}
        </div>
        {job && <div className="airp-img-plan-meta">
          {plan && <span>{quotaLabel}</span>}
          {plan && plan.appearanceOps > 0 && <span>外貌 +{plan.appearanceOps}</span>}
          <span>{Math.floor((elapsedMs ?? 0) / 1000)}s</span>
        </div>}
        <div className="airp-img-status-actions">
          {showDetails && <Button size="sm" variant="ghost" aria-expanded={expanded} onClick={() => controller.togglePlanExpanded(target)}>
            {expanded ? '收起' : '详情'}
          </Button>}
          {job ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => void action(() => controller.cancelJob(job.key))}>取消</Button> : <>
            {outcome !== 'planned' && <Button size="sm" variant="outline" disabled={busy} onClick={() => void action(() => controller.planMessage(target))}>
              重试
            </Button>}
            <Button size="sm" variant="ghost" onClick={() => controller.dismissPlan(target, stamp)}>关闭</Button>
          </>}
        </div>
        {job && <div className="airp-img-status-track" aria-hidden="true">
          {plan && plan.submittedImageCount > 0 && plan.targetImageCount > 0 ?
            <div className="airp-img-status-fill" style={{ width: `${Math.min(100, plan.submittedImageCount / plan.targetImageCount * 100)}%` }} /> :
            <div className="airp-img-status-fill airp-img-status-fill-indeterminate" />}
        </div>}
      </div>
      {actionError && <div className="airp-img-inline-error" role="alert">{actionError}</div>}
      {expanded && trace && <div className="airp-img-plan-drawer">
        <dl className="airp-img-plan-info">
          <div><dt>预设名</dt><dd>{trace.presetName || '—'}</dd></div>
          <div><dt>模型</dt><dd>{trace.modelLabel || '—'}</dd></div>
          <div><dt>耗时</dt><dd>{elapsedMs !== undefined ? `${(elapsedMs / 1000).toFixed(1)}s` : '—'}</dd></div>
          {trace.targetImageCount !== undefined && <div><dt>已受理张数</dt><dd>{submittedImageCount}/{trace.targetImageCount} 张</dd></div>}
          <div><dt>外貌变更计数</dt><dd>{trace.appearanceOps ?? 0}</dd></div>
        </dl>
        {!!trace.events?.length && <ol className="airp-img-plan-events" aria-label="规划事件">
          {trace.events.map((event, index) => <li className="airp-img-plan-event" key={`${event.at}:${index}`}>
            <time>+{(Math.max(0, event.at - (startedAt ?? event.at)) / 1000).toFixed(1)}s</time>
            <span className="airp-img-plan-event-kind">{event.kind === 'stage' ? '阶段' : event.kind === 'slot' ? '配图' : event.kind === 'appearance' ? '外貌' : '记录'}</span>
            <span>{event.summary}</span>
          </li>)}
        </ol>}
        {trace.reasoningTail && <section className="airp-img-plan-stream-block">
          <h4>思考过程（{trace.reasoningChars ?? 0} 字）</h4>
          <pre className="airp-img-plan-stream" ref={reasoningRef} tabIndex={0} aria-label="思考过程" onScroll={event => {
            const element = event.currentTarget;
            followStream.current.reasoning = element.scrollHeight - element.scrollTop - element.clientHeight < 32;
          }}>{trace.reasoningTail}</pre>
        </section>}
        {trace.textTail && <section className="airp-img-plan-stream-block">
          <h4>模型输出（{trace.textChars ?? 0} 字）</h4>
          <pre className="airp-img-plan-stream" ref={textRef} tabIndex={0} aria-label="模型输出" onScroll={event => {
            const element = event.currentTarget;
            followStream.current.text = element.scrollHeight - element.scrollTop - element.clientHeight < 32;
          }}>{trace.textTail}</pre>
        </section>}
      </div>}
    </div>
  );
}

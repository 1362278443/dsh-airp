import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent, type ReactNode } from 'react';
import {
  Button,
  IconBranchOutlineRegular,
  IconEditOutlineRegular,
  IconChevronLeftOutlineRegular,
  IconChevronRightOutlineRegular,
  IconSparkleRegular,
  Modal,
  StateDot,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { Context } from '@deepseek-ai/cordis';
import type { Message } from '../../shared/core/model.js';
import { selectedCandidate, messageText } from '../../shared/core/message.js';
import type { Controller } from '../core/controller.js';
import { isMessageSwipeControl, messageSwipeAbandoned, messageSwipeDirection } from './message-swipe.js';
import { useMessageInteractionState } from './message-interaction-state.js';
import { ReplyGenerationButton } from './ReplyGenerationButton.js';
import { useReducedMotion } from '../ui/motion.js';
import type { ImageController } from '../images/image-controller.js';
import { NoticeBar } from '../ui/NoticeBar.js';

export interface MessageActionsProps {
  controller: Controller;
  sessionId: string;
  message: Message;
  nativeRunning: boolean;
  children: ReactNode;
}

export interface MessageActionIconsProps extends Omit<MessageActionsProps, 'children'> {
  ctx: Context;
  onRestoreDraft?: (text: string) => void;
  imageController?: ImageController;
}

export function MessageActions(props: MessageActionsProps) {
  return <MessageInteraction key={`${props.sessionId}:${props.message.id}`} {...props} />;
}

type Gesture = {
  pointerId: number;
  x: number;
  y: number;
  startedAt: number;
  mouse: boolean;
  expectedRevision: number;
  variantId: string;
};

function useMessageInteraction({
  controller,
  sessionId,
  message,
  nativeRunning,
}: Omit<MessageActionsProps, 'children'>) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const current = state.current?.session.id === sessionId ? state.current : null;
  const canonical = current?.messages.find(candidate => candidate.id === message.id);
  const actual = canonical ?? message;
  const variant = actual.role === 'assistant' ? selectedCandidate(actual) : null;
  const variantIndex = actual.role === 'assistant' && variant ? actual.candidates.indexOf(variant) : 0;
  const locked =
    !canonical ||
    nativeRunning ||
    state.running ||
    !!current?.session.activeAttemptId ||
    state.settingsBusy ||
    state.messageBusy;
  const interaction = useMessageInteractionState(sessionId, message.id);
  const { draft, confirmation, pending } = interaction.state;

  async function perform<Result>(
    request: () => Promise<Result | null>,
    success: Partial<typeof interaction.state> = {},
    onSuccess?: () => void,
  ) {
    if (locked) return;
    const finish = interaction.beginRequest();
    if (!finish) return;
    try {
      const result = await request();
      if (result) {
        finish(success);
        onSuccess?.();
      }
    } catch (failure) {
      if (controller.snapshot().current?.session.id === sessionId) {
        controller.notify(draft ? '没能保存，修改的文字还在。' : '操作未能完成，原消息保持不变。', failure, true);
      }
    } finally {
      finish({ pending: false });
    }
  }

  function selectCandidate(direction: -1 | 1) {
    if (
      locked ||
      pending ||
      draft ||
      confirmation ||
      !canonical ||
      !current ||
      canonical.role !== 'assistant' ||
      current.messages.at(-1)?.id !== canonical.id
    )
      return;
    const candidate = canonical.candidates[variantIndex + direction];
    if (!candidate) return;
    const input = {
      sessionId,
      expectedRevision: current.session.revision,
      messageId: canonical.id,
      variantId: candidate.id,
    };
    void perform(() => controller.selectVariant(input));
  }

  return {
    ...interaction,
    canonical,
    current,
    variant,
    variantIndex,
    locked,
    disabled: locked || pending,
    draft,
    confirmation,
    pending,
    perform,
    selectCandidate,
  };
}

function MessageInteraction(props: MessageActionsProps) {
  const { controller, sessionId, message, children } = props;
  const {
    canonical,
    current,
    variant,
    variantIndex,
    locked,
    disabled,
    draft,
    confirmation,
    pending,
    update,
    perform,
    selectCandidate,
  } = useMessageInteraction(props);
  const gesture = useRef<Gesture | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const motion = useRef<Animation | null>(null);
  const paint = useRef(0);
  const pressTimer = useRef<number | undefined>(undefined);
  const previousVariant = useRef({ id: variant?.id, index: variantIndex });
  const reducedMotion = useReducedMotion();

  function resetGesture() {
    gesture.current = null;
    clearTimeout(pressTimer.current);
    cancelAnimationFrame(paint.current);
    if (content.current) {
      content.current.removeAttribute('data-swiping');
      content.current.style.removeProperty('transform');
    }
  }

  function isGestureControl(event: PointerEvent<HTMLDivElement>) {
    return event.nativeEvent.composedPath().some(target =>
      isMessageSwipeControl(target) ||
      (target instanceof Element && !!target.closest('iframe,[data-airp-frame]')),
    );
  }
  useEffect(
    () => () => {
      clearTimeout(pressTimer.current);
      cancelAnimationFrame(paint.current);
      motion.current?.cancel();
      gesture.current = null;
    },
    [],
  );
  useEffect(() => {
    if (locked || pending || draft || confirmation ||
      (gesture.current && (gesture.current.expectedRevision !== current?.session.revision ||
        gesture.current.variantId !== variant?.id))) resetGesture();
  }, [locked, pending, draft, confirmation, current?.session.revision, variant?.id]);
  useEffect(() => {
    const previous = previousVariant.current;
    previousVariant.current = { id: variant?.id, index: variantIndex };
    if (!previous.id || !variant || previous.id === variant.id || !content.current || reducedMotion) return;
    motion.current?.cancel();
    // Only a confirmed candidate change animates; pending requests keep the original subtree.
    motion.current = content.current.animate(
      [{ opacity: 0.65, transform: `translateX(${variantIndex > previous.index ? 12 : -12}px)` },
        { opacity: 1, transform: 'translateX(0)' }],
      { duration: 180, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    );
  }, [variant?.id, variantIndex, reducedMotion]);
  useEffect(() => {
    if (!reducedMotion) return;
    resetGesture();
    motion.current?.cancel();
  }, [reducedMotion]);

  function beginGesture(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary) {
      resetGesture();
      return;
    }
    if (
      locked ||
      pending ||
      draft ||
      confirmation ||
      canonical?.role !== 'assistant' ||
      canonical.candidates.length < 2 ||
      current?.messages.at(-1)?.id !== canonical.id ||
      event.button !== 0 ||
      event.defaultPrevented ||
      isGestureControl(event) ||
      window.getSelection()?.isCollapsed === false
    )
      return;
    resetGesture();
    motion.current?.cancel();
    gesture.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      startedAt: event.timeStamp,
      mouse: event.pointerType === 'mouse',
      expectedRevision: current!.session.revision,
      variantId: variant!.id,
    };
    pressTimer.current = window.setTimeout(resetGesture, 600);
  }

  function moveGesture(event: PointerEvent<HTMLDivElement>) {
    const start = gesture.current;
    if (!start || start.pointerId !== event.pointerId) return;
    const deltaX = event.clientX - start.x,
      deltaY = event.clientY - start.y;
    // Abandon a scroll/selection permanently, even if its last segment is horizontal.
    if (
      messageSwipeAbandoned({
        deltaX,
        deltaY,
        selected: window.getSelection()?.isCollapsed === false,
        interactive: isGestureControl(event),
      })
    ) {
      resetGesture();
      return;
    }
    if (event.timeStamp - start.startedAt > 600) {
      resetGesture();
      return;
    }
    if (Math.abs(deltaX) < 8 || Math.abs(deltaX) < Math.abs(deltaY) * 1.5 || reducedMotion) return;
    const direction = deltaX < 0 ? 1 : -1;
    const boundary = canonical?.role !== 'assistant' || variantIndex + direction < 0 ||
      variantIndex + direction >= canonical.candidates.length;
    const limit = boundary ? 18 : 72;
    const offset = Math.sign(deltaX) * limit * (1 - Math.exp(-Math.abs(deltaX) / (boundary ? 120 : 150)));
    cancelAnimationFrame(paint.current);
    paint.current = requestAnimationFrame(() => {
      if (gesture.current !== start || !content.current) return;
      content.current.dataset.swiping = '';
      content.current.style.transform = `translateX(${offset}px)`;
    });
  }

  function finishGesture(event: PointerEvent<HTMLDivElement>) {
    const start = gesture.current;
    resetGesture();
    // Short gestures only: sustained presses/drags belong to text selection.
    if (
      !start ||
      start.pointerId !== event.pointerId ||
      locked ||
      pending ||
      draft ||
      confirmation ||
      current?.session.revision !== start.expectedRevision ||
      variant?.id !== start.variantId ||
      event.timeStamp - start.startedAt > 600
    )
      return;
    const direction = messageSwipeDirection({
      deltaX: event.clientX - start.x,
      deltaY: event.clientY - start.y,
      selected: window.getSelection()?.isCollapsed === false,
      interactive: isGestureControl(event),
      variantIndex,
      variantCount: canonical?.role === 'assistant' ? canonical.candidates.length : 0,
    });
    if (direction) selectCandidate(direction);
  }

  return (
    <div data-airp data-role={message.role} data-message-id={message.id} className="airp-message-interaction">
      <div
        ref={content}
        className={`airp-message-content${canonical?.role === 'assistant' && !draft ? ' airp-message-swipe' : ''}`}
        onPointerDown={beginGesture}
        onPointerMove={moveGesture}
        onPointerUp={finishGesture}
        onPointerCancel={resetGesture}
        onPointerLeave={() => {
          if (gesture.current?.mouse) resetGesture();
        }}
      >
        {draft ? (
          <div className="airp-message-editor">
            <textarea
              aria-label="编辑消息正文"
              rows={5}
              value={draft.text}
              disabled={disabled}
              onChange={event => update({ draft: { ...draft, text: event.target.value } })}
            />
            <div className="airp-message-editor-actions">
              <Button size="sm" disabled={pending} onClick={() => update({ draft: null })}>
                取消
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={disabled}
                onClick={() =>
                  void perform(
                    () =>
                      controller.editMessage({
                        sessionId,
                        expectedRevision: draft.expectedRevision,
                        messageId: message.id,
                        text: draft.text,
                      }),
                    { draft: null },
                  )
                }
              >
                {pending ? '保存中…' : '保存'}
              </Button>
            </div>
          </div>
        ) : (
          children
        )}
      </div>
      {pending && !draft && (
        <span className="airp-message-operation-status" role="status">
          <StateDot state="ongoing" size={14} />
          <span>正在处理消息操作…</span>
        </span>
      )}
    </div>
  );
}

export function MessageActionIcons(props: MessageActionIconsProps) {
  const { controller, imageController, sessionId, message, ctx, onRestoreDraft } = props;
  const imageEnabled = useSyncExternalStore(
    imageController ? imageController.subscribe : () => () => {},
    () => imageController?.snapshot().settings?.enabled ?? false,
  );
  const [imagePlanning, setImagePlanning] = useState(false);
  const [imageInstruction, setImageInstruction] = useState('');
  const [imageError, setImageError] = useState('');
  const {
    canonical,
    current,
    variantIndex,
    disabled,
    draft,
    confirmation,
    pending,
    update,
    perform,
    selectCandidate,
  } = useMessageInteraction(props);
  const actionDisabled = disabled || !!draft || !!confirmation;
  const isUser = canonical?.role === 'user';
  const lastAssistant = canonical?.role === 'assistant' && current?.messages.at(-1)?.id === canonical.id;
  const canRollback = isUser || canonical?.role === 'assistant';
  return (
    <>
      <button
        type="button"
        data-airp-message-action
        className="airp-message-action-icon"
        aria-label="编辑"
        title="编辑"
        disabled={actionDisabled}
        onClick={() =>
          update({ draft: { text: messageText(canonical ?? message), expectedRevision: current!.session.revision } })
        }
      >
        <IconEditOutlineRegular size={16} />
      </button>
      {imageController && imageEnabled && canonical?.role === 'assistant' && (
        <button
          type="button"
          data-airp-message-action
          className="airp-message-action-icon"
          aria-label="生成配图"
          title="为这条回复生成配图"
          disabled={actionDisabled}
          onClick={() => {
            setImageInstruction('');
            setImageError('');
            setImagePlanning(true);
          }}
        >
          <IconSparkleRegular size={16} />
        </button>
      )}
      <button
        type="button"
        data-airp-message-action
        className="airp-message-action-icon"
        aria-label="从这里分支"
        title="从这里分支：建立新会话，保留截至这条消息的剧情"
        disabled={actionDisabled}
        onClick={() => {
          if (!canonical || !current) return;
          const input = { sessionId, messageId: canonical.id, expectedRevision: current.session.revision };
          void perform(() => controller.forkAtMessage(input));
        }}
      >
        <IconBranchOutlineRegular size={16} />
      </button>
      <button
        type="button"
        data-airp-message-action
        className="airp-message-action-icon"
        aria-label="回退到此处"
        title={isUser ? '回退：删除这条消息及之后的所有消息，并将原文填回输入框' : '回退：删除这条助手消息及之后的所有消息'}
        disabled={actionDisabled || !canRollback}
        onClick={() =>
          update({
            confirmation: {
              kind: 'rollback',
              input: { sessionId, expectedRevision: current!.session.revision, messageId: message.id },
            },
          })
        }
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M9 4 4 9l5 5M4 9h9a7 7 0 0 1 7 7v4" />
        </svg>
      </button>
      {lastAssistant && (
        <>
          <ReplyGenerationButton
            controller={controller}
            sessionId={sessionId}
            ctx={ctx}
            action="regenerate"
            disabled={actionDisabled}
            iconOnly
          />
          <ReplyGenerationButton
            controller={controller}
            sessionId={sessionId}
            ctx={ctx}
            action="candidate"
            disabled={actionDisabled}
            iconOnly
          />
        </>
      )}
      {lastAssistant && canonical?.role === 'assistant' && (
        <>
          <button
            type="button"
            data-airp-message-action
            className="airp-message-action-icon"
            aria-label="上一条备选回复"
            title="上一条备选回复"
            disabled={actionDisabled || variantIndex === 0}
            onClick={() => selectCandidate(-1)}
          >
            <IconChevronLeftOutlineRegular size={16} />
          </button>
          <span className="airp-message-candidate-index" aria-label="备选回复" aria-live="polite">
            {variantIndex + 1} / {canonical.candidates.length}
            {pending && <StateDot state="ongoing" size={12} />}
          </span>
          <button
            type="button"
            data-airp-message-action
            className="airp-message-action-icon"
            aria-label="下一条备选回复"
            title="下一条备选回复"
            disabled={actionDisabled || variantIndex + 1 >= canonical.candidates.length}
            onClick={() => selectCandidate(1)}
          >
            <IconChevronRightOutlineRegular size={16} />
          </button>
        </>
      )}
      {imageController && (
        <Modal
          open={imagePlanning}
          title="生成配图"
          description="AI 会根据本条剧情挑选画面并开始生图，也可指定想画的内容。"
          closeLabel="关闭"
          onClose={() => {
            if (!pending) setImagePlanning(false);
          }}
          className="airp-modal airp-modal-sm"
          contentClassName="airp-modal-content"
          footer={
            <>
              <Button variant="ghost" disabled={pending} onClick={() => setImagePlanning(false)}>
                取消
              </Button>
              <Button
                variant="primary"
                disabled={disabled}
                onClick={() => {
                  if (canonical?.role !== 'assistant') return;
                  setImageError('');
                  void perform(async () => {
                    try {
                      await imageController.planMessage(
                        {
                          sessionId,
                          messageId: canonical.id,
                          candidateId: selectedCandidate(canonical).id,
                        },
                        imageInstruction.trim() || undefined,
                      );
                      setImagePlanning(false);
                      return true;
                    } catch (reason) {
                      setImageError(reason instanceof Error ? reason.message : String(reason));
                      return false;
                    }
                  });
                }}
              >
                {pending ? '正在构思…' : '开始配图'}
              </Button>
            </>
          }
        >
          <div className="airp-studio-stack">
            {imageError && <NoticeBar tone="error" message={imageError} onDismiss={() => setImageError('')} />}
            <div className="airp-studio-field">
              <label className="airp-studio-label" htmlFor={`airp-plan-${message.id}`}>
                补充画面要求（可选）
              </label>
              <textarea
                id={`airp-plan-${message.id}`}
                rows={3}
                placeholder="留空则自动挑选画面；也可写“画两人靠在窗边交谈的半身特写”…"
                value={imageInstruction}
                disabled={pending}
                onChange={event => setImageInstruction(event.target.value)}
              />
            </div>
          </div>
        </Modal>
      )}
      <Modal
        open={!!confirmation}
        tone="warning"
        title="回退到这条消息？"
        closeLabel="关闭"
        onClose={() => {
          if (!pending) update({ confirmation: null });
        }}
        className="airp-modal airp-modal-sm"
        contentClassName="airp-modal-content"
        footer={
          <>
            <Button variant="ghost" disabled={pending} onClick={() => update({ confirmation: null })}>
              取消
            </Button>
            <Button
              variant="primary"
              className="airp-danger-action"
              disabled={disabled}
              onClick={() => {
                if (!confirmation) return;
                const confirmed = confirmation;
                const restoredText =
                  isUser && canonical?.role === 'user' ? (canonical.sourceText ?? canonical.text) : null;
                void perform(
                  () => controller.rollbackTo(confirmed.input),
                  { confirmation: null },
                  restoredText !== null ? () => onRestoreDraft?.(restoredText) : undefined,
                );
              }}
            >
              {pending ? '回退中…' : '回退'}
            </Button>
          </>
        }
      >
        <p className="airp-confirm-note">
          将删除这条消息及其之后的所有消息{isUser ? '，并把这条消息填入输入框' : ''}，无法撤销。
        </p>
      </Modal>
    </>
  );
}

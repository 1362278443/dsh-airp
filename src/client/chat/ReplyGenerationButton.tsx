import { useSyncExternalStore } from 'react';
import { Button, IconPlusOutlineRegular, IconRefreshOutlineRegular, StateDot, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives';
import type { Context } from '@deepseek-ai/cordis';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { Controller } from '../core/controller.js';

export function ReplyGenerationButton({
  controller,
  sessionId,
  ctx,
  action,
  label = action === 'candidate' ? '再生成一条' : '重新生成',
  disabled,
  iconOnly = false,
}: {
  controller: Controller;
  sessionId: string;
  ctx: Context;
  action: 'regenerate' | 'candidate';
  label?: string;
  disabled: boolean;
  iconOnly?: boolean;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const current = state.current?.session.id === sessionId ? state.current : null;
  const running = !!current && (state.running || !!current.session.activeAttemptId);
  const busyLabel = running ? '正在生成回复…' : label;
  const icon = running ? <StateDot state="ongoing" size={16} /> :
    action === 'candidate' ? <IconPlusOutlineRegular size={16} /> : <IconRefreshOutlineRegular size={16} />;
  function generate() {
    const current = controller.snapshot().current;
    if (disabled || running || current?.session.id !== sessionId) return;
    const last = current.messages.at(-1);
    if (!last || (action === 'candidate' && last.role !== 'assistant')) return;
    const binding = ctx.sessions.binding(sessionId as SessionId);
    if (!binding) return;
    const view = {
      isMobile: window.innerWidth < 900,
      firstDisplayedMessageId: current.messages[0]?.id ?? null,
      inputText: ctx.conversation.input.for(binding.ctx).state.getSnapshot().draft,
    };
    void (action === 'candidate' ? controller.generateCandidate(view) : controller.regenerate(view));
  }
  return iconOnly ? (
    <Tooltip label={busyLabel} side="top" portal>
      <button
        type="button"
        data-airp-message-action
        className="airp-message-action-icon"
        aria-label={busyLabel}
        aria-busy={running}
        disabled={disabled || running}
        onClick={generate}
      >
        {icon}
      </button>
    </Tooltip>
  ) : (
    <Button variant="outline" size="sm" icon={icon} disabled={disabled || running} aria-busy={running} onClick={generate}>
      {busyLabel}
    </Button>
  );
}

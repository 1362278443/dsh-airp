import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import { IconRefreshOutlineRegular, StateDot } from '@deepseek-ai/dsh-client-ui-primitives';
import { LoadingSkeleton } from '../ui/LoadingSkeleton.js';
import type { Context } from '@deepseek-ai/cordis';
import type { Controller } from '../core/controller.js';
import type { RuntimeSnapshot } from '../../shared/core/message-runtime.js';
import { readCharacterStatusBar } from '../../shared/resources/character-status-bar.js';
import type { CharacterStatusBar } from '../../shared/resources/character-status-bar.js';
import { MessageFrame } from '../chat/MessageFrame.js';
import { installSessionSidebarTab } from './session-sidebar-tabs.js';

export const STATUS_BAR_TAB_ID = 'dsh-airp/status-bar';
export const STATUS_BAR_TAB_KIND = 'dsh-airp-status-bar';

export function StatusBarGlyph({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M15 4v16" />
      <path d="M7 9h4M7 13h4" />
    </svg>
  );
}

function useStatusFrameIdentity(sessionId: string, snapshot: RuntimeSnapshot) {
  const last = snapshot.messages.at(-1);
  // Reuse the existing message bridge; an empty chat still renders authored HTML.
  return useMemo(
    () => ({
      token: crypto.randomUUID(),
      sessionId,
      messageId: last?.id ?? 'status-bar',
      candidateId: last?.role === 'user' ? last.id : (last?.activeCandidateId ?? 'status-bar'),
      part: 1,
    }),
    [sessionId, last?.id, last?.activeCandidateId],
  );
}

function StatusBarSidebarFrame({
  controller,
  sessionId,
  snapshot,
  status,
}: {
  controller: Controller;
  sessionId: string;
  snapshot: RuntimeSnapshot;
  status: CharacterStatusBar;
}) {
  const [reloadNonce, setReloadNonce] = useState(0);
  const [refreshSnapshot, setRefreshSnapshot] = useState<{ source: RuntimeSnapshot; value: RuntimeSnapshot } | null>(null);
  const frameSnapshot = refreshSnapshot?.source === snapshot ? refreshSnapshot.value : snapshot;
  const identity = useStatusFrameIdentity(sessionId, snapshot);
  const [frameState, setFrameState] = useState<{ identity: typeof identity; status: 'loading' | 'ready' | 'error' } | null>(null);
  const frameStatus = frameState?.identity === identity ? frameState.status : 'loading';
  const onFrameStatus = useCallback((status: 'loading' | 'ready' | 'error') => {
    setFrameState({ identity, status });
  }, [identity]);
  const title = status.title.trim() || '角色状态';
  const characterName =
    typeof snapshot.characterData.name === 'string'
      ? snapshot.characterData.name
      : typeof (snapshot.characterData.data as { name?: unknown } | undefined)?.name === 'string'
        ? String((snapshot.characterData.data as { name?: unknown }).name)
        : '';
  return (
    <aside data-airp data-airp-status-sidebar className="airp-status-sidebar">
      <header className="airp-status-sidebar-head">
        <div className="airp-status-sidebar-meta">
          <h2 className="airp-status-sidebar-title">{title}</h2>
          {characterName && characterName !== title && (
            <span className="airp-status-sidebar-role">{characterName}</span>
          )}
        </div>
        <button
          type="button"
          className="airp-status-sidebar-action"
          aria-label="刷新状态栏"
          title="重新加载状态栏"
          aria-busy={frameStatus === 'loading'}
          disabled={frameStatus === 'loading'}
          onClick={() => {
            setFrameState({ identity, status: 'loading' });
            setRefreshSnapshot({ source: snapshot, value: { ...snapshot } });
            setReloadNonce(value => value + 1);
          }}
        >
          {frameStatus === 'loading' ? <StateDot state="ongoing" size={14} /> : <IconRefreshOutlineRegular size={14} />}
        </button>
      </header>
      <div className="airp-status-sidebar-scroll">
        <section className="airp-status-sidebar-runtime">
          <MessageFrame
            key={reloadNonce}
            controller={controller}
            text={status.html}
            identity={identity}
            snapshot={frameSnapshot}
            title={title}
            transparent
            hideScrollbars
            inheritFont
            onStatusChange={onFrameStatus}
          />
        </section>
      </div>
    </aside>
  );
}

export function StatusBarSidebarTab({
  controller,
  sessionId,
}: {
  controller: Controller;
  sessionId: string;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const current = state.current?.session.id === sessionId ? state.current : null;
  const owned = controller.owns(sessionId);
  if (!owned) {
    return (
      <div data-airp data-airp-status-sidebar className="airp-status-sidebar-empty">
        <p>当前会话不是 AIRP 角色聊天。</p>
      </div>
    );
  }
  if (!current || !current.runtime) {
    return (
      <div data-airp data-airp-status-sidebar className="airp-status-sidebar-empty">
        {state.error ? <p role="alert">角色状态读取失败：{state.error}</p> :
          <LoadingSkeleton variant="form" rows={3} label="正在加载角色状态" />}
      </div>
    );
  }
  const status = readCharacterStatusBar(current.runtime.characterData);
  if (!status?.html.trim() || !current.session.characterId) {
    return (
      <div data-airp data-airp-status-sidebar className="airp-status-sidebar-empty">
        <p>当前角色未配置状态栏。</p>
      </div>
    );
  }
  return (
    <StatusBarSidebarFrame
      key={`${sessionId}:${current.session.characterId}`}
      controller={controller}
      sessionId={sessionId}
      snapshot={current.runtime}
      status={status}
    />
  );
}

export function StatusBarSidebarTitle({
  controller,
  sessionId,
}: {
  controller: Controller;
  sessionId: string;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const current = state.current?.session.id === sessionId ? state.current : null;
  const status = current?.runtime ? readCharacterStatusBar(current.runtime.characterData) : null;
  const title = status?.title.trim() || '角色状态';
  return (
    <>
      <StatusBarGlyph size={14} className="airp-status-tab-icon" />
      <span>{title}</span>
    </>
  );
}

export function installStatusBarSidebarTab(ctx: Context, controller: Controller): void {
  installSessionSidebarTab(ctx, {
    id: STATUS_BAR_TAB_ID,
    kind: STATUS_BAR_TAB_KIND,
    keepMounted: true,
    title: '角色状态',
    order: 25,
    guideId: 'status-bar',
    description: '在侧边栏中查看当前角色状态栏',
    icon: StatusBarGlyph,
    body: ({ sessionId }) => <StatusBarSidebarTab controller={controller} sessionId={sessionId} />,
    tabTitle: ({ sessionId }) => <StatusBarSidebarTitle controller={controller} sessionId={sessionId} />,
  });
}

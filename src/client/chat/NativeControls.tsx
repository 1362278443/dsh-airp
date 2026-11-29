import { MessageContent } from './MessageContent.js';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Button,
  DisclosureRow,
  IconChevronDownOutlineRegular,
  IconEllipsisOutlineRegular,
  Menu,
  MenuItemButton,
  Modal,
  StateDot,
} from '@deepseek-ai/dsh-client-ui-primitives';
import { Collapsible } from '../ui/Collapsible.js';
import { ConfirmModal } from '../ui/ConfirmModal.js';
import { LoadingSkeleton } from '../ui/LoadingSkeleton.js';
import type { PropsRuntime, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { Context } from '@deepseek-ai/cordis';
import type { InputState } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type {} from '@deepseek-ai/dsh-client-ui-chat/client';
import type {} from '@deepseek-ai/dsh-client-ui-session/client';
import type { SessionListState, SessionSnapshot } from '@deepseek-ai/dsh-api-session-controller/client';
import { SessionPanel, sessionPanelTitles, type SessionPanelKind } from '../session/SessionPanel.js';
import type { SessionEditState } from '../session/session-form-state.js';
import { NativeOpeningActions, useNativeMarkers, useNativeRevision } from './NativeProjection.js';
import { matchesNativeProjection } from './projection-sync.js';
import type { SessionView } from '../../shared/core/protocol.js';
import { BlankSessionSwitchers } from '../session/SessionSwitchers.js';
import type { Controller } from '../core/controller.js';
import { rpc } from '../core/api.js';
import { MessageActions } from './MessageActions.js';
import { ConversationNoticeHost } from '../ui/Notice.js';
import { ReplyGenerationButton } from './ReplyGenerationButton.js';
import { CharacterRecovery } from '../characters/CharacterRecovery.js';
import { readCharacterStatusBar } from '../../shared/resources/character-status-bar.js';
import { PRESET_SIDEBAR_TAB, WORLDBOOK_SIDEBAR_TAB } from '../session/SessionResourceTab.js';
import { STATUS_BAR_TAB_KIND } from '../session/StatusBar.js';
import { sessionSidebar } from '../session/session-sidebar-tabs.js';

const previewMarkdownLabels = { code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '脚注' };

type SessionPanelRequest = { sessionId: string; kind: SessionPanelKind };
type SessionActionContext = { controller: Controller; ctx: Context; sessionPanelRequests: EventTarget };
type HeaderProps = PropsRuntime<'conversation.session.header.utilities'> & SessionActionContext;
export function NativeSessionActions({ controller, sessionId, useInput, useSession, ctx, sessionPanelRequests }: HeaderProps) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const [panel, setPanel] = useState<SessionPanelKind | null>(null);
  const draft = useInput((input: InputState) => panel === 'sent' ? input.draft : '');
  const nativeRunning = useSession(
    (session: SessionSnapshot) => session.running || session.awaitingFirstTurn || session.pendingSubmissions.length > 0,
  );
  const [menu, setMenu] = useState(false);
  const [discard, setDiscard] = useState(false);
  const editState = useRef<SessionEditState>({ dirty: false, busy: false });
  const onEditState = useCallback((next: SessionEditState) => {
    editState.current = next;
  }, []);
  const openPanel = useCallback((kind: SessionPanelKind) => {
    if (!controller.owns(sessionId)) return;
    setPanel(current => current ?? kind);
    if (controller.snapshot().current?.session.id !== sessionId) void controller.select(sessionId);
  }, [controller, sessionId]);
  useEffect(() => {
    editState.current = { dirty: false, busy: false };
    setPanel(null);
    setMenu(false);
    setDiscard(false);
    const onOpen = (event: Event) => {
      const request = (event as CustomEvent<SessionPanelRequest>).detail;
      if (request.sessionId === sessionId) openPanel(request.kind);
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (editState.current.dirty || editState.current.busy) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    sessionPanelRequests.addEventListener('open', onOpen);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      sessionPanelRequests.removeEventListener('open', onOpen);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [sessionId, sessionPanelRequests, openPanel]);
  const closePanel = () => {
    if (editState.current.busy) return;
    if (editState.current.dirty) {
      setDiscard(true);
      return;
    }
    editState.current = { dirty: false, busy: false };
    setPanel(null);
  };
  const current = state.current?.session.id === sessionId ? state.current : null;
  if (!controller.owns(sessionId)) return null;
  const scoped = { ...state, current, running: state.running || nativeRunning || !!current?.session.activeAttemptId };
  return (
    <div data-airp className="airp-session-actions">
      <Button size="sm" variant="ghost" aria-label={sessionPanelTitles.variables} aria-haspopup="dialog"
        onClick={() => openPanel('variables')}>
        变量
      </Button>
      <Menu
        open={menu}
        onClose={() => setMenu(false)}
        portal
        autoFocus
        anchor={<Button size="sm" variant="ghost" className="airp-session-menu-trigger" aria-label="AIRP 会话操作" aria-haspopup="menu" aria-expanded={menu}
          icon={<IconEllipsisOutlineRegular size={16} />} onClick={() => setMenu(value => !value)} />}
      >
        <SessionMenuItems ctx={ctx} controller={controller} sessionId={sessionId} sessionPanelRequests={sessionPanelRequests} onDismiss={() => setMenu(false)} />
      </Menu>
      {panel !== null && <Modal
        open
        title={sessionPanelTitles[panel]}
        closeLabel="关闭"
        onClose={closePanel}
        className="airp-modal airp-modal-xl airp-session-modal"
        contentClassName="airp-modal-content airp-session-modal-content"
      >
        {current ? (
            <SessionPanel key={`${sessionId}:${panel}`} kind={panel} state={scoped} controller={controller}
              draft={draft} onEditState={onEditState} />
          ) : state.error ? (
            <Button size="sm" variant="outline" onClick={() => void controller.select(sessionId)}>重新加载聊天</Button>
          ) : (
            <LoadingSkeleton variant="form" rows={3} label={`正在加载${sessionPanelTitles[panel]}`} />
          )
        }
      </Modal>}
      <ConfirmModal
        request={
          discard
            ? {
                title: '放弃未保存的修改',
                message: '关闭后将丢失当前未保存的修改，确认放弃？',
                confirmLabel: '放弃修改',
                cancelLabel: '继续编辑',
                danger: true,
                onConfirm: () => {
                  editState.current = { dirty: false, busy: false };
                  setDiscard(false);
                  setPanel(null);
                },
              }
            : null
        }
        onClose={() => setDiscard(false)}
      />
    </div>
  );
}

export const AIRP_VIEW_ACTIONS_ID = 'dsh-airp:session';

export function NativeSessionMenuEntries({ ctx, controller, sessionPanelRequests, entries, onOpen, onDismiss }:
  PropsRuntime<'conversation.session.header.views.actions'> & SessionActionContext) {
  const list = useSyncExternalStore<SessionListState>(
    listener => ctx.sessions.list.subscribe(listener),
    () => ctx.sessions.list.getSnapshot(),
  );
  const sessionId = Object.values(list.byId).find(session => (session.retainedBy.mainView ?? 0) > 0)?.id;
  const hasNativeRows = ctx.slots.entries('conversation.session.header.views.actions').some(entry => entry.options.id === 'entry-customization');
  return (
    <>
      {!hasNativeRows && entries.map(entry => <MenuItemButton key={entry.id} current={entry.active} onSelect={() => {
        onOpen(entry.id);
        onDismiss();
      }}>{entry.label}</MenuItemButton>)}
      {sessionId && <SessionMenuItems ctx={ctx} controller={controller} sessionId={sessionId} sessionPanelRequests={sessionPanelRequests} onDismiss={onDismiss} />}
    </>
  );
}

function SessionMenuItems({ ctx, controller, sessionId, sessionPanelRequests, onDismiss }:
  SessionActionContext & { sessionId: string; onDismiss(): void }) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const current = state.current?.session.id === sessionId ? state.current : null;
  if (!controller.owns(sessionId)) return null;
  const sidebar = sessionSidebar(ctx);
  const status = current?.runtime && readCharacterStatusBar(current.runtime.characterData);
  const openPanel = (kind: SessionPanelKind) => {
    onDismiss();
    sessionPanelRequests.dispatchEvent(new CustomEvent<SessionPanelRequest>('open', { detail: { sessionId, kind } }));
  };
  const openTab = (tab: string) => {
    onDismiss();
    sidebar?.openTab(tab);
  };
  return (
    <>
      <MenuItemButton separatorBefore onSelect={() => openPanel('worldbook')}>{sessionPanelTitles.worldbook}</MenuItemButton>
      <MenuItemButton onSelect={() => openPanel('sent')}>{sessionPanelTitles.sent}</MenuItemButton>
      {sidebar && <MenuItemButton onSelect={() => openTab(PRESET_SIDEBAR_TAB)}>预设</MenuItemButton>}
      {sidebar && <MenuItemButton onSelect={() => openTab(WORLDBOOK_SIDEBAR_TAB)}>世界书</MenuItemButton>}
      {sidebar && status?.html.trim() && <MenuItemButton onSelect={() => openTab(STATUS_BAR_TAB_KIND)}>角色状态</MenuItemButton>}
    </>
  );
}

type DockProps = PropsRuntime<'conversation.input.dock'> &
  PropsLocale<'chat'> & { controller: Controller; ctx: Context; openWorldbook: (id?: string) => Promise<void> };
export function NativeStoryDock({ controller, ctx, sessionId, useSession, openWorldbook, t }: DockProps) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const nativeRunning = useSession(
      (session: SessionSnapshot) =>
        session.running || session.awaitingFirstTurn || session.pendingSubmissions.length > 0,
    );
  const accepted = useSession((session: SessionSnapshot) => !session.promptError && !session.lastAgentError && (
    session.pendingSubmissions.some(item => item.placement === 'transcript') ||
    (session.promptAttempted && (session.running || session.awaitingFirstTurn))
  ));
  const blank = useSession((session: SessionSnapshot) => session.blank);
  const historyOpen = useSession((session: SessionSnapshot) => session.openState === 'open');
  const markers = useNativeMarkers(ctx, sessionId);
  const revision = useNativeRevision(ctx, sessionId);
  const [previewOpen, setPreviewOpen] = useState(false);
  const owned = controller.owns(sessionId);
  useEffect(() => setPreviewOpen(false), [sessionId]);
  useEffect(() => () => controller.release(sessionId), [controller, sessionId]);
  const prevSelectRef = useRef<{
    sessionId: string;
    owned: boolean;
    nativeRunning: boolean;
  } | null>(null);
  useEffect(() => {
    const prev = prevSelectRef.current;
    prevSelectRef.current = { sessionId, owned, nativeRunning };
    if (!owned) {
      if (revision || markers.some(marker => marker.sessionId === sessionId)) void controller.load();
      return;
    }
    controller.observeGeneration(sessionId, nativeRunning, markers);
    const current = controller.snapshot().current;
    const matches = (view: SessionView) => matchesNativeProjection(view, markers, revision);
    if (prev?.sessionId === sessionId && prev.owned && current?.session.id === sessionId && matches(current) &&
      (prev.nativeRunning === nativeRunning || nativeRunning || (revision && !current.session.activeAttemptId))) return;
    void controller.refreshProjection(sessionId, revision, matches);
  }, [controller, sessionId, owned, markers, revision, nativeRunning]);
  const current = state.current?.session.id === sessionId ? state.current : null;
  const forked = !!current?.session.forkedFrom;
  const projectedIds = useMemo(() => new Set(markers.flatMap(marker =>
    marker.sessionId === sessionId && (marker.status !== 'streaming' || marker.deleted) ? [marker.messageId] : [],
  )), [markers, sessionId]);
  const restoreBranch = forked && !!current?.messages.length && !projectedIds.size && !revision && historyOpen && !nativeRunning;
  useEffect(() => {
    if (!restoreBranch) return;
    let active = true;
    void rpc('nativeOpen', { sessionId }).catch(error => {
      if (active) controller.notify('未能加载分支历史，请重新打开聊天。', error, true);
    });
    return () => { active = false; };
  }, [controller, restoreBranch, sessionId]);
  const lastPreview = useRef<SessionView | null>(null);
  const retained = lastPreview.current?.session.id === sessionId ? lastPreview.current : null;
  const preview = forked ? null : !projectedIds.size && !accepted && !nativeRunning ? current : retained;
  const previewRows = projectedIds.size ? preview?.display.filter(row => !projectedIds.has(row.messageId)) : preview?.display;
  const preparing = accepted && (!projectedIds.size || !!previewRows?.length);
  useEffect(() => {
    if (forked || !current || (projectedIds.size && !previewRows?.length)) lastPreview.current = null;
    else if (!projectedIds.size && !nativeRunning && !accepted) lastPreview.current = current;
  }, [forked, projectedIds, previewRows?.length, current, nativeRunning, accepted]);
  const loading = !current && owned ? (
      <div data-airp className="airp-dock-loading">
        {state.error ? (
          <Button size="sm" variant="outline" onClick={() => void controller.select(sessionId)}>
            重新加载
          </Button>
        ) : (
          <span className="airp-editor-footer-status" role="status">
            <StateDot state="ongoing" size={14} />
            <span>{preparing ? '已发送，正在准备回复…' : '正在加载聊天…'}</span>
          </span>
        )}
      </div>
    ) : null;
  const scoped = { ...state, current, running: state.running || nativeRunning || !!current?.session.activeAttemptId };
  const messages = current?.messages ?? [];
  const canRegenerate = messages.length > 0 && Boolean(current?.session.characterId);
  const canCandidate = messages.at(-1)?.role === 'assistant' && Boolean(current?.session.characterId);
  const dockBusy = scoped.running || state.settingsBusy || state.messageBusy;
  return (
    <>
      {owned && <ConversationNoticeHost controller={controller} sessionId={sessionId} />}
      {owned && (current ? (
    <section data-airp className="airp-native-dock" aria-label="角色聊天操作">
      {preparing && (
        <span role="status" className="airp-editor-footer-status">
          <StateDot state="ongoing" size={14} />
          <span>已发送，正在准备回复…</span>
        </span>
      )}
      {current.hasMore && (
        <Button size="sm" variant="ghost" disabled={state.loading} aria-busy={state.loading}
          icon={state.loading ? <StateDot state="ongoing" size={14} /> : undefined}
          onClick={() => void controller.loadOlder()}>
          {state.loading ? '正在加载…' : '加载更早消息'}
        </Button>
      )}
      {!current.session.characterId && (
        <CharacterRecovery state={scoped} controller={controller} sessionId={sessionId} />
      )}
      {blank && !forked && (
        <BlankSessionSwitchers
          state={scoped}
          controller={controller}
          sessionId={sessionId}
          openWorldbook={openWorldbook}
        />
      )}
      {preview && !!previewRows?.length && (
        <div className="airp-preturn-preview">
          <DisclosureRow
            icon={<IconChevronDownOutlineRegular size={14} />}
            title="开场与已有剧情"
            open={previewOpen}
            expandable
            expandOnRowClick
            onToggle={() => setPreviewOpen(!previewOpen)}
          />
          <Collapsible open={previewOpen}>
            <div className="airp-preturn-preview-body">
                {previewRows.map(display => {
            const message = preview.messages.find(message => message.id === display.messageId);
            return (
              <article key={display.messageId}>
                <strong>{message?.speaker || (message?.role === 'user' ? '我' : '角色')}</strong>
                {message ? (
                  <>
                    <MessageActions
                      controller={controller}
                      sessionId={sessionId}
                      message={message}
                      nativeRunning={nativeRunning}
                    >
                      <MessageContent
                        text={display.text}
                        labels={previewMarkdownLabels}
                        controller={controller}
                        sessionId={sessionId}
                        messageId={display.messageId}
                        candidateId={message?.role === 'assistant' ? message.selectedCandidateId : display.messageId}
                        snapshot={current.runtime}
                      />
                    </MessageActions>
                    <NativeOpeningActions
                      ctx={ctx}
                      controller={controller}
                      sessionId={sessionId}
                      message={message}
                      nativeRunning={nativeRunning}
                      t={t}
                    />
                  </>
                ) : (
                  <MessageContent
                    text={display.text}
                    labels={previewMarkdownLabels}
                    controller={controller}
                    sessionId={sessionId}
                    messageId={display.messageId}
                    candidateId={display.messageId}
                    snapshot={current.runtime}
                  />
                )}
              </article>
                  );
                })}
              </div>
          </Collapsible>
        </div>
      )}
      {(canRegenerate || canCandidate) && (
        <div className="airp-story-toolbar">
          {canRegenerate && (
            <ReplyGenerationButton
              controller={controller}
              sessionId={sessionId}
              ctx={ctx}
              action="regenerate"
              label={forked && messages.at(-1)?.role === 'user' ? '继续回复' : undefined}
              disabled={dockBusy}
            />
          )}
          {canCandidate && (
            <ReplyGenerationButton
              controller={controller}
              sessionId={sessionId}
              ctx={ctx}
              action="candidate"
              disabled={dockBusy}
            />
          )}
        </div>
      )}
    </section>
      ) : loading)}
    </>
  );
}

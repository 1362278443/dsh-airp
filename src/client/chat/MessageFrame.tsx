import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Controller } from '../core/controller.js';
import type { RuntimeSnapshot } from '../../shared/core/message-runtime.js';
import { buildFrameDocument, toFrameSnapshot } from './frame-runtime.js';
import type { FrameIdentity, FrameRequest } from './frame-runtime.js';
import { isCurrentFrameHistory } from './frame-history.js';
import { ApiFailure } from '../core/api.js';
import {
  getFrameHistory,
  handleFrameRequest,
  registerFrameEvents,
  sameHistory,
  variableChanges,
} from './message-runtime-controller.js';
import { DisclosureRow, IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives';
import { Collapsible } from '../ui/Collapsible.js';
import { LoadingSkeleton } from '../ui/LoadingSkeleton.js';

function declaredColorScheme(value: string): 'light' | 'dark' | undefined {
  const schemes = value.split(/\s+/);
  const light = schemes.includes('light');
  const dark = schemes.includes('dark');
  if (light !== dark) return dark ? 'dark' : 'light';
}

function hostColorScheme(): 'light' | 'dark' {
  const theme = document.documentElement.dataset.theme;
  if (document.body.hasAttribute('data-ds-dark-theme')) return 'dark';
  if (theme === 'dark' || theme === 'light') return theme;
  return declaredColorScheme(getComputedStyle(document.body).colorScheme) ??
    (matchMedia('(prefers-color-scheme:dark)').matches ? 'dark' : 'light');
}

const unchanged = (left: unknown, right: unknown) => left === right || JSON.stringify(left) === JSON.stringify(right);
const initialFrameHeight = 160;
const FRAME_PRELOAD_MARGIN_PX = 400;
const FRAME_MOUNT_YIELD_CAP_MS = 200;

interface QueuedFrameMount {
  element: HTMLElement;
  scroller: HTMLElement | null;
  activate: (release: () => void) => void;
}

const pendingFrameMounts = new Set<QueuedFrameMount>();
let frameMountScheduled = false;
let frameMountInFlight = false;

function viewportBounds(scroller: HTMLElement | null): { top: number; bottom: number } {
  if (scroller && scroller.isConnected) {
    const rect = scroller.getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom };
  }
  return { top: 0, bottom: window.innerHeight };
}

function scheduleFrameMountDrain(): void {
  if (frameMountScheduled || frameMountInFlight || pendingFrameMounts.size === 0) return;
  frameMountScheduled = true;
  const run = () => {
    frameMountScheduled = false;
    drainFrameMountQueue();
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else setTimeout(run, 0);
}

function drainFrameMountQueue(): void {
  if (frameMountInFlight || pendingFrameMounts.size === 0) return;
  let best: QueuedFrameMount | null = null;
  let bestInView = false;
  let bestScore = Infinity;
  for (const entry of [...pendingFrameMounts]) {
    if (!entry.element.isConnected) {
      pendingFrameMounts.delete(entry);
      continue;
    }
    const { top: rootTop, bottom: rootBottom } = viewportBounds(entry.scroller);
    const rect = entry.element.getBoundingClientRect();
    // Skip zero-sized hidden elements or entries that scrolled past before their turn.
    if (
      (rect.width === 0 && rect.height === 0) ||
      rect.bottom < rootTop - FRAME_PRELOAD_MARGIN_PX ||
      rect.top > rootBottom + FRAME_PRELOAD_MARGIN_PX
    ) {
      pendingFrameMounts.delete(entry);
      continue;
    }
    const inView = rect.bottom > rootTop && rect.top < rootBottom;
    // Prefer visible frames (bottom-most first in chat), then closest preload-band frame.
    const score = inView
      ? -rect.bottom
      : rect.bottom < rootTop
        ? rootTop - rect.bottom
        : rect.top - rootBottom;
    if (!best || (inView && !bestInView) || (inView === bestInView && score < bestScore)) {
      best = entry;
      bestInView = inView;
      bestScore = score;
    }
  }
  if (!best) return;
  pendingFrameMounts.delete(best);
  frameMountInFlight = true;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    clearTimeout(timer);
    frameMountInFlight = false;
    scheduleFrameMountDrain();
  };
  const timer = setTimeout(release, FRAME_MOUNT_YIELD_CAP_MS);
  best.activate(release);
}


/** Shared sandbox page renderer for message HTML and explicitly configured status HTML. */
function ReadyMessageFrame({
  text,
  identity,
  identityKey,
  snapshot,
  controller,
  title = '消息中的交互页面',
  animate = false,
  transparent = false,
  hideScrollbars = false,
  inheritFont = false,
  onStatusChange,
  onSettled,
}: {
  text: string;
  identity: FrameIdentity;
  identityKey: string;
  snapshot: RuntimeSnapshot;
  controller: Controller;
  title?: string;
  animate?: boolean;
  transparent?: boolean;
  hideScrollbars?: boolean;
  inheritFont?: boolean;
  onStatusChange?: (status: 'loading' | 'ready' | 'error') => void;
  onSettled?: () => void;
}) {
  const ref = useRef<HTMLIFrameElement>(null),
    snapshotRef = useRef(snapshot),
    synchronizeSnapshot = useRef<(() => void) | undefined>(undefined),
    [height, setHeight] = useState(initialFrameHeight),
    [error, setError] = useState(''),
    [errorOpen, setErrorOpen] = useState(false),
    [ready, setReady] = useState(false);
  const statusRef = useRef(onStatusChange);
  statusRef.current = onStatusChange;
  const settledRef = useRef(onSettled);
  settledRef.current = onSettled;
  // Snapshot changes travel through the bridge and preserve the page's JavaScript state.
  const page = useMemo(() => {
    const frameIdentity = { ...identity, token: crypto.randomUUID() };
    return {
      identity: frameIdentity,
      initial: toFrameSnapshot(snapshot),
      srcDoc: buildFrameDocument(text, frameIdentity, snapshot, undefined, {
        transparent,
        hideScrollbars,
        inheritFont,
        colorScheme: transparent ? hostColorScheme() : undefined,
      }),
    };
  }, [text, identityKey, transparent, hideScrollbars, inheritFont]);
  useLayoutEffect(() => {
    const frame = ref.current!;
    const { identity } = page;
    let receivedHeight = false;
    let failed = false;
    let settled = false;
    const markSettled = () => {
      if (settled) return;
      settled = true;
      settledRef.current?.();
    };
    setReady(false);
    setHeight(initialFrameHeight);
    setError('');
    setErrorOpen(false);
    statusRef.current?.('loading');
    let port: MessagePort | undefined;
    let sentSnapshot = page.initial;
    let sentViewport: number | undefined;
    let sentTheme: Record<string, unknown> | undefined;
    const post = (data: Record<string, unknown>) =>
      port?.postMessage({ ...data, token: identity.token });
    const updateSnapshot = (full = false) => {
      const next = toFrameSnapshot(snapshotRef.current);
      if (!port || sentSnapshot === next) return;
      const before = sentSnapshot;
      sentSnapshot = next;
      if (
        before.revision === next.revision &&
        before.globalsRevision === next.globalsRevision &&
        unchanged(before, next)
      )
        return;
      if (
        !full &&
        sameHistory(before, next) &&
        unchanged(before.variableSchema, next.variableSchema) &&
        unchanged(before.resourceVariables, next.resourceVariables) &&
        unchanged(before.characterData, next.characterData) &&
        unchanged(before.worldbooks, next.worldbooks)
      ) {
        const changes = variableChanges(before, next);
        if (changes.length) {
          for (const delta of changes) post({ type: 'airp:variables', delta });
          return;
        }
      }
      post({ type: 'airp:snapshot', snapshot: next });
    };
    synchronizeSnapshot.current = updateSnapshot;
    const colorScheme = matchMedia('(prefers-color-scheme:dark)');
    const updateTheme = () => {
      if (transparent) {
        const nearest = declaredColorScheme(getComputedStyle(frame.parentElement!).colorScheme);
        const scheme = nearest ?? hostColorScheme();
        if (frame.style.colorScheme !== scheme) frame.style.colorScheme = scheme;
      }
      if (!port) return;
      const style = getComputedStyle(frame);
      const nextScheme = transparent
        ? declaredColorScheme(style.colorScheme) ?? (style.colorScheme !== 'normal' && colorScheme.matches ? 'dark' : 'light')
        : hostColorScheme();
      const theme = {
        type: 'airp:theme',
        dark: nextScheme === 'dark',
        background: transparent ? 'transparent' : getComputedStyle(document.body).backgroundColor,
        color: style.color,
        ...(inheritFont ? { fontFamily: style.fontFamily } : {}),
      };
      if (!unchanged(sentTheme, theme)) {
        sentTheme = theme;
        post(theme);
      }
    };
    const updateViewport = () => {
      if (!port) return;
      if (window.innerHeight !== sentViewport) {
        sentViewport = window.innerHeight;
        post({ type: 'airp:viewport', height: sentViewport });
      }
      updateTheme();
    };
    const connect = (event: MessageEvent) => {
      const nextPort = event.ports[0];
      if (
        !nextPort ||
        event.source !== frame.contentWindow ||
        event.origin !== 'null' ||
        event.data?.type !== 'airp:ready' ||
        event.data.token !== identity.token
      )
        return;
      port?.close();
      port = nextPort;
      sentSnapshot = page.initial;
      sentViewport = undefined;
      sentTheme = undefined;
      nextPort.onmessage = ({ data }) => {
        if (port !== nextPort || data?.token !== identity.token) return;
        if (data.type === 'airp:close') {
          port = undefined;
          nextPort.close();
        } else if (data.type === 'airp:height' && Number.isFinite(data.height) && data.height >= 0) {
          setHeight(data.height === 0 ? initialFrameHeight : Math.max(32, Math.ceil(data.height)));
          if (!receivedHeight) {
            receivedHeight = true;
            setReady(true);
            if (!failed) statusRef.current?.('ready');
            markSettled();
          }
        } else if (data.type === 'airp:error') {
          failed = true;
          setError(String(data.message));
          statusRef.current?.('error');
          markSettled();
        } else if (data.type === 'airp:request') {
          const reply = (result: Record<string, unknown>) => {
            if (port === nextPort) post({ type: 'airp:result', requestId: data.requestId, ...result });
          };
          void handleFrameRequest(controller, identity, data as FrameRequest).then(reply, error =>
            reply({
              error: error instanceof Error ? error.message : String(error),
              errorCode:
                error instanceof ApiFailure
                  ? error.detail.code
                  : typeof error?.code === 'string'
                    ? error.code
                    : undefined,
            }),
          );
        }
      };
      updateSnapshot(true);
      updateViewport();
    };
    addEventListener('resize', updateViewport);
    addEventListener('message', connect);
    const unsubscribe = registerFrameEvents(controller, identity, (event, args) =>
      post({ type: 'airp:event', event, args }),
    );
    const observer = new MutationObserver(updateTheme);
    observer.observe(document.documentElement, { attributes: true });
    observer.observe(document.body, { attributes: true });
    colorScheme.addEventListener('change', updateTheme);
    updateTheme();
    return () => {
      markSettled();
      removeEventListener('resize', updateViewport);
      removeEventListener('message', connect);
      synchronizeSnapshot.current = undefined;
      port?.close();
      port = undefined;
      unsubscribe();
      observer.disconnect();
      colorScheme.removeEventListener('change', updateTheme);
    };
  }, [controller, page, transparent, inheritFont]);
  useLayoutEffect(() => {
    snapshotRef.current = snapshot;
    synchronizeSnapshot.current?.();
  }, [snapshot]);
  return (
    <div data-airp-frame>
      <div
        className="airp-frame-viewport"
        data-ready={ready || undefined}
        data-animate={animate || undefined}
        style={animate ? { height } : undefined}
      >
        {!ready && (
          <div className="airp-frame-loading">
            <LoadingSkeleton variant="form" rows={2} label="正在初始化交互页面" />
          </div>
        )}
        <iframe
          ref={ref}
          title={title}
          className="airp-frame-document"
          aria-hidden={!ready}
          tabIndex={ready ? undefined : -1}
          sandbox="allow-scripts allow-forms allow-modals allow-downloads"
          srcDoc={page.srcDoc}
          style={{
            width: '100%',
            height,
            border: 0,
            display: 'block',
            background: transparent ? 'transparent' : undefined,
            colorScheme: transparent ? undefined : 'normal',
          }}
        />
      </div>
      {error && (
        <div className="airp-message-render-error">
          <DisclosureRow icon={<IconChevronDownOutlineRegular size={14} />} title="页面运行出现问题"
            open={errorOpen} expandable expandOnRowClick onToggle={() => setErrorOpen(value => !value)} />
          <Collapsible open={errorOpen}><pre>{error}</pre></Collapsible>
        </div>
      )}
    </div>
  );
}

/** Authored synchronous history helpers receive an explicit full-history read before their page starts. */
export function MessageFrame(props: {
  text: string;
  identity: FrameIdentity;
  snapshot: RuntimeSnapshot;
  controller: Controller;
  title?: string;
  animate?: boolean;
  transparent?: boolean;
  hideScrollbars?: boolean;
  inheritFont?: boolean;
  deferOffscreen?: boolean;
  onStatusChange?: (status: 'loading' | 'ready' | 'error') => void;
}) {
  const { controller, deferOffscreen = false, identity, snapshot, text } = props;
  const identityKey = JSON.stringify([
    identity.token,
    identity.sessionId,
    identity.messageId,
    identity.candidateId,
    identity.part,
  ]);
  const [activated, setActivated] = useState(
    () => !deferOffscreen || typeof IntersectionObserver === 'undefined',
  );
  const placeholderRef = useRef<HTMLDivElement>(null);
  const releaseMountRef = useRef<(() => void) | null>(null);
  const [history, setHistory] = useState<{
    controller: Controller;
    identityKey: string;
    text: string;
    snapshot: RuntimeSnapshot;
  } | null>(null);
  const [error, setError] = useState('');
  const statusRef = useRef(props.onStatusChange);
  statusRef.current = props.onStatusChange;
  const releaseMount = () => {
    const release = releaseMountRef.current;
    if (!release) return;
    releaseMountRef.current = null;
    release();
  };
  useEffect(() => () => releaseMount(), []);
  useEffect(() => {
    if (!deferOffscreen) {
      setActivated(true);
      return;
    }
    if (activated) return;
    const element = placeholderRef.current;
    if (!element) return;
    if (typeof IntersectionObserver === 'undefined') {
      setActivated(true);
      return;
    }
    const scroller = element.closest<HTMLElement>('[data-conversation-scroll]');
    const entry: QueuedFrameMount = {
      element,
      scroller,
      activate: release => {
        releaseMountRef.current = release;
        setActivated(true);
      },
    };
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(item => item.isIntersecting)) {
          pendingFrameMounts.add(entry);
          scheduleFrameMountDrain();
        } else {
          pendingFrameMounts.delete(entry);
        }
      },
      { root: scroller, rootMargin: `${FRAME_PRELOAD_MARGIN_PX}px 0px` },
    );
    observer.observe(element);
    return () => {
      pendingFrameMounts.delete(entry);
      observer.disconnect();
    };
  }, [deferOffscreen, activated]);
  useLayoutEffect(() => {
    setError('');
    statusRef.current?.('loading');
  }, [controller, identityKey, text]);
  useEffect(() => {
    if (!activated) return;
    let active = true;
    getFrameHistory(controller, snapshot).then(
      value => {
        if (active && isCurrentFrameHistory(identity, value, controller.snapshot().current)) {
          setHistory({ controller, identityKey, text, snapshot: value });
          setError('');
        } else if (active) {
          releaseMount();
        }
      },
      reason => {
        if (active) {
          setError(reason instanceof Error ? reason.message : String(reason));
          statusRef.current?.('error');
          releaseMount();
        }
      },
    );
    return () => {
      active = false;
    };
  }, [activated, controller, snapshot, identityKey, text]);
  const failure = error && <p role="alert">页面消息读取失败：{error}</p>;
  if (!activated) {
    return (
      <div ref={placeholderRef} data-airp-frame>
        <div className="airp-frame-viewport" style={{ minHeight: initialFrameHeight }}>
          <div className="airp-frame-loading">
            <LoadingSkeleton variant="form" rows={2} label="正在读取页面消息" />
          </div>
        </div>
      </div>
    );
  }
  if (!history || history.controller !== controller || history.identityKey !== identityKey)
    return failure || <LoadingSkeleton variant="form" rows={2} label="正在读取页面消息" />;
  // Body changes replace the document only together with validated current history.
  return (
    <>
      <ReadyMessageFrame
        key={identityKey}
        {...props}
        identityKey={identityKey}
        text={history.text}
        snapshot={history.snapshot}
        onSettled={releaseMount}
      />
      {failure}
    </>
  );
}

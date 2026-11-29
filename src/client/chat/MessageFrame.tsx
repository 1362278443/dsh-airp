import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Controller } from '../core/controller.js';
import type { RuntimeSnapshot } from '../../shared/core/message-runtime.js';
import { buildFrameDocument } from './frame-runtime.js';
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

function hostColorScheme(): 'light' | 'dark' {
  const theme = document.documentElement.dataset.theme;
  if (document.body.hasAttribute('data-ds-dark-theme')) return 'dark';
  if (theme === 'dark' || theme === 'light') return theme;
  const schemes = getComputedStyle(document.body).colorScheme.split(/\s+/);
  const light = schemes.includes('light');
  const dark = schemes.includes('dark');
  if (light !== dark) return dark ? 'dark' : 'light';
  return matchMedia('(prefers-color-scheme:dark)').matches ? 'dark' : 'light';
}

const unchanged = (left: unknown, right: unknown) => left === right || JSON.stringify(left) === JSON.stringify(right);

/** Shared sandbox page renderer for message HTML and explicitly configured status HTML. */
function ReadyMessageFrame({
  text,
  identity,
  identityKey,
  snapshot,
  controller,
  title = '消息中的交互页面',
  transparent = false,
  hideScrollbars = false,
  inheritFont = false,
}: {
  text: string;
  identity: FrameIdentity;
  identityKey: string;
  snapshot: RuntimeSnapshot;
  controller: Controller;
  title?: string;
  transparent?: boolean;
  hideScrollbars?: boolean;
  inheritFont?: boolean;
}) {
  const ref = useRef<HTMLIFrameElement>(null),
    snapshotRef = useRef(snapshot),
    synchronizeSnapshot = useRef<() => void>(),
    [height, setHeight] = useState(160),
    [scheme, setScheme] = useState<'light' | 'dark'>(hostColorScheme),
    [error, setError] = useState('');
  // Snapshot changes travel through the bridge and preserve the page's JavaScript state.
  const page = useMemo(() => {
    const frameIdentity = { ...identity, token: crypto.randomUUID() };
    return {
      identity: frameIdentity,
      initial: snapshot,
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
    let port: MessagePort | undefined;
    let sentSnapshot = page.initial;
    let sentViewport: number | undefined;
    let sentTheme: Record<string, unknown> | undefined;
    const post = (data: Record<string, unknown>) =>
      port?.postMessage({ ...data, token: identity.token });
    const updateSnapshot = (full = false) => {
      const next = snapshotRef.current;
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
        unchanged(before.presetData, next.presetData) &&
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
    const updateTheme = () => {
      if (!port) return;
      const style = getComputedStyle(frame);
      const nextScheme = hostColorScheme();
      const theme = {
        type: 'airp:theme',
        dark: nextScheme === 'dark',
        background: transparent ? 'transparent' : getComputedStyle(document.body).backgroundColor,
        color: style.color,
        ...(inheritFont ? { fontFamily: style.fontFamily } : {}),
      };
      if (!unchanged(sentTheme, theme)) {
        sentTheme = theme;
        setScheme(nextScheme);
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
        } else if (data.type === 'airp:height' && Number.isFinite(data.height) && data.height > 0)
          setHeight(Math.max(32, Math.ceil(data.height)));
        else if (data.type === 'airp:error') setError(String(data.message));
        else if (data.type === 'airp:request') {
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
    const colorScheme = matchMedia('(prefers-color-scheme:dark)');
    colorScheme.addEventListener('change', updateTheme);
    return () => {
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
      <iframe
        ref={ref}
        title={title}
        sandbox="allow-scripts allow-forms allow-modals allow-downloads"
        srcDoc={page.srcDoc}
        style={{
          width: '100%',
          height,
          border: 0,
          display: 'block',
          background: transparent ? 'transparent' : undefined,
          colorScheme: transparent ? scheme : 'normal',
        }}
      />
      {error && (
        <details className="airp-message-render-error">
          <summary>页面运行出现问题</summary>
          <pre>{error}</pre>
        </details>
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
  transparent?: boolean;
  hideScrollbars?: boolean;
  inheritFont?: boolean;
}) {
  const { controller, identity, snapshot, text } = props;
  const identityKey = JSON.stringify([
    identity.token,
    identity.sessionId,
    identity.messageId,
    identity.candidateId,
    identity.part,
  ]);
  const [history, setHistory] = useState<{
    controller: Controller;
    identityKey: string;
    text: string;
    snapshot: RuntimeSnapshot;
  } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    getFrameHistory(controller, snapshot).then(
      value => {
        if (active && isCurrentFrameHistory(identity, value, controller.snapshot().current)) {
          setHistory({ controller, identityKey, text, snapshot: value });
          setError('');
        }
      },
      reason => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      },
    );
    return () => {
      active = false;
    };
  }, [controller, snapshot, identityKey, text]);
  if (!history || history.controller !== controller || history.identityKey !== identityKey)
    return error ? <p role="alert">页面消息读取失败：{error}</p> : <p role="status">正在加载页面…</p>;
  // Body changes replace the document only together with validated current history.
  return (
    <ReadyMessageFrame key={identityKey} {...props} identityKey={identityKey} text={history.text} snapshot={history.snapshot} />
  );
}

import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives';
import type { ComponentProps, ReactNode } from 'react';
import type { Controller } from '../core/controller.js';
import type { TextColorSettings } from '../../shared/core/model.js';
import type { RuntimeSnapshot } from '../../shared/core/message-runtime.js';
import { resolveTextColorSettings } from '../../shared/core/text-colors.js';
import { LoadingSkeleton } from '../ui/LoadingSkeleton.js';
import { splitMessageContent } from './message-parts.js';
import { renderMessageHtml, messageBaseCss } from './message-html.js';
import { MessageFrame } from './MessageFrame.js';
import { installQuoteColors, type QuoteColorHandle } from './text-colors.js';
type MarkdownProps = ComponentProps<typeof MarkdownText>;
export interface MessageContentProps extends MarkdownProps {
  controller: Controller;
  sessionId: string;
  messageId: string;
  candidateId: string;
  snapshot?: RuntimeSnapshot;
}
function HtmlFragment({ text, textColors }: { text: string; textColors: TextColorSettings }) {
  const ref = useRef<HTMLDivElement>(null);
  const handle = useRef<QuoteColorHandle | null>(null);
  useLayoutEffect(() => {
    const element = ref.current!;
    const shadow = element.shadowRoot ?? element.attachShadow({ mode: 'open' });
    shadow.innerHTML = `<style>${messageBaseCss}</style>${renderMessageHtml(text, window)}`;
    const installed = installQuoteColors(shadow, textColors);
    handle.current = installed;
    return () => {
      installed.dispose();
      handle.current = null;
    };
  }, [text]);
  useLayoutEffect(() => {
    handle.current?.update(textColors);
  }, [textColors.enabled, textColors.quoteColor]);
  return <div ref={ref} data-airp-html />;
}
function ContentFrame({ part, text, ...props }: MessageContentProps & { part: number }) {
  const identity = useMemo(
    () => ({
      token: crypto.randomUUID(),
      sessionId: props.sessionId,
      messageId: props.messageId,
      candidateId: props.candidateId,
      part,
    }),
    [props.sessionId, props.messageId, props.candidateId, part],
  );
  if (!props.snapshot) return <LoadingSkeleton variant="form" rows={2} label="正在读取页面消息" />;
  return (
    <MessageFrame
      controller={props.controller}
      text={text}
      identity={identity}
      snapshot={props.snapshot}
      animate
      transparent
      inheritFont
      deferOffscreen
    />
  );
}
const noopSubscribe = () => () => {};

function useQuoteColors(controller?: Controller): TextColorSettings {
  const raw = useSyncExternalStore(
    controller?.subscribe ?? noopSubscribe,
    () => controller?.snapshot?.()?.bootstrap?.settings.data.textColors,
  );
  return useMemo(() => resolveTextColorSettings(raw), [raw?.enabled, raw?.quoteColor]);
}

function ColoredMarkdown({ textColors, ...markdown }: MarkdownProps & { textColors: TextColorSettings }) {
  const root = useRef<HTMLDivElement>(null);
  const handle = useRef<QuoteColorHandle | null>(null);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    if (!root.current) return;
    const installed = installQuoteColors(root.current, textColors);
    handle.current = installed;
    return () => {
      installed.dispose();
      handle.current = null;
      mounted.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    handle.current?.update(textColors);
  }, [textColors.enabled, textColors.quoteColor]);
  useLayoutEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (markdown.streaming) handle.current?.schedule();
    else handle.current?.refresh();
  }, [markdown.text, markdown.streaming]);
  return (
    <div ref={root} className="airp-colored-markdown">
      <MarkdownText {...markdown} />
    </div>
  );
}

export function MessageContent(props: MessageContentProps) {
  const { controller, sessionId, messageId, candidateId, snapshot, ...markdown } = props;
  const textColors = useQuoteColors(controller);
  return (
    <MessageParts
      markdown={markdown}
      textColors={textColors}
      frame={(text, index) => <ContentFrame key={`${candidateId}:${index}`} {...props} text={text} part={index} />}
    />
  );
}
export function MessagePreview({ textColors, ...props }: MarkdownProps & { textColors?: TextColorSettings }) {
  const resolved = useMemo(() => resolveTextColorSettings(textColors), [textColors?.enabled, textColors?.quoteColor]);
  return <MessageParts markdown={props} textColors={resolved} />;
}
function MessageParts({
  markdown,
  textColors,
  frame,
}: {
  markdown: MarkdownProps;
  textColors: TextColorSettings;
  frame?: (text: string, index: number) => ReactNode;
}) {
  const parts = useMemo(
    () => splitMessageContent(markdown.text, markdown.streaming),
    [markdown.text, markdown.streaming],
  );
  return (
    <>
      {parts.map((part, index) =>
        part.kind === 'frame' && frame ? (
          frame(part.text, index)
        ) : part.kind !== 'markdown' ? (
          <HtmlFragment key={index} text={part.text} textColors={textColors} />
        ) : (
          <ColoredMarkdown key={index} {...markdown} text={part.text} textColors={textColors} />
        ),
      )}
    </>
  );
}

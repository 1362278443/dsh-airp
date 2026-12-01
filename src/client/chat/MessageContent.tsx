import { useEffect, useMemo, useRef } from 'react';
import { MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives';
import type { ComponentProps, ReactNode } from 'react';
import type { Controller } from '../core/controller.js';
import type { RuntimeSnapshot } from '../../shared/core/message-runtime.js';
import { LoadingSkeleton } from '../ui/LoadingSkeleton.js';
import { splitMessageContent } from './message-parts.js';
import { renderMessageHtml, messageBaseCss } from './message-html.js';
import { MessageFrame } from './MessageFrame.js';

type MarkdownProps = ComponentProps<typeof MarkdownText>;
export interface MessageContentProps extends MarkdownProps {
  controller: Controller;
  sessionId: string;
  messageId: string;
  candidateId: string;
  snapshot?: RuntimeSnapshot;
}
function HtmlFragment({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = ref.current!;
    const shadow = element.shadowRoot ?? element.attachShadow({ mode: 'open' });
    shadow.innerHTML = `<style>${messageBaseCss}</style>${renderMessageHtml(text, window)}`;
  }, [text]);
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
    />
  );
}
export function MessageContent(props: MessageContentProps) {
  const { controller, sessionId, messageId, candidateId, snapshot, ...markdown } = props;
  return (
    <MessageParts
      markdown={markdown}
      frame={(text, index) => <ContentFrame key={`${candidateId}:${index}`} {...props} text={text} part={index} />}
    />
  );
}
export function MessagePreview(props: MarkdownProps) {
  return <MessageParts markdown={props} />;
}
function MessageParts({ markdown, frame }: { markdown: MarkdownProps; frame?: (text: string, index: number) => ReactNode }) {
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
          <HtmlFragment key={index} text={part.text} />
        ) : (
          <MarkdownText key={index} {...markdown} text={part.text} />
        ),
      )}
    </>
  );
}

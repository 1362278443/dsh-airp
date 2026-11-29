import type { ComponentType, ComponentProps } from 'react';
import type { ChatNodeViewProps } from '@deepseek-ai/dsh-client-ui-chat/client';
import { MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives';
import type { Controller } from '../core/controller.js';
import type { RuntimeSnapshot } from '../../shared/core/message-runtime.js';
import { composeNativeContent } from './native-content-composer.js';
import { MessageContent } from './MessageContent.js';
export function NativeMessageContent({
  Original,
  controller,
  sessionId,
  messageId,
  candidateId,
  snapshot,
  native,
}: {
  Original: ComponentType<ChatNodeViewProps>;
  controller: Controller;
  sessionId: string;
  messageId: string;
  candidateId: string;
  snapshot?: RuntimeSnapshot;
  native: ChatNodeViewProps;
}) {
  return composeNativeContent(Original, native, node =>
    node.type === MarkdownText ? (
      <MessageContent
        key={node.key}
        {...(node.props as ComponentProps<typeof MarkdownText>)}
        controller={controller}
        sessionId={sessionId}
        messageId={messageId}
        candidateId={candidateId}
        snapshot={snapshot}
      />
    ) : (
      node
    ),
  );
}

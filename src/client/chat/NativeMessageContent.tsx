import type { ComponentType, ComponentProps } from 'react';
import type { ChatNodeViewProps } from '@deepseek-ai/dsh-client-ui-chat/client';
import { JsonBlock, MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives';
import type { Controller } from '../core/controller.js';
import type { RuntimeSnapshot } from '../../shared/core/message-runtime.js';
import { composeNativeContent } from './native-content-composer.js';
import { MessageContent } from './MessageContent.js';
import type { ImageController } from '../images/image-controller.js';
import { ImageSlotCard } from '../images/ImageSlotCard.js';
import { localIllustrationBlock, localPlanBlock } from '../images/image-projection.js';
import { ImagePlanCard } from '../images/ImagePlanCard.js';
export function NativeMessageContent({
  Original,
  controller,
  imageController,
  sessionId,
  messageId,
  candidateId,
  snapshot,
  native,
}: {
  Original: ComponentType<ChatNodeViewProps>;
  controller: Controller;
  imageController: ImageController;
  sessionId: string;
  messageId: string;
  candidateId: string;
  snapshot?: RuntimeSnapshot;
  native: ChatNodeViewProps;
}) {
  return composeNativeContent(Original, native, node => {
    if (node.type === JsonBlock) {
      const payload = (node.props as ComponentProps<typeof JsonBlock>).payload;
      const local = localIllustrationBlock(payload);
      if (local) return <ImageSlotCard key={node.key} controller={imageController} target={local.target} slot={local.slot} />;
      const plan = localPlanBlock(payload);
      if (plan) return <ImagePlanCard key={node.key} controller={imageController} target={plan.target} persistedError={plan.persistedError} />;
    }
    return node.type === MarkdownText ? (
      <MessageContent
        key={node.key}
        {...(node.props as ComponentProps<typeof MarkdownText>)}
        controller={controller}
        sessionId={sessionId}
        messageId={messageId}
        candidateId={candidateId}
        snapshot={snapshot}
      />
    ) : node;
  });
}

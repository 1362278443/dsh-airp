import { useSyncExternalStore, type ComponentType, type ReactElement } from 'react';
import type { MessageImagesProps } from '@deepseek-ai/dsh-client-ui-chat/client';
import type { MessageImageSource } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { Controller } from '../core/controller.js';
import type { ImageController } from './image-controller.js';
import { imageAttachmentTarget, illustrationSlots, runtimeIllustrations } from './image-projection.js';
import { ImageSlotCard } from './ImageSlotCard.js';

export function NativeMessageImages({ Original, controller, imageController, ...props }: MessageImagesProps & {
  Original: ComponentType<MessageImagesProps>;
  controller: Controller;
  imageController: ImageController;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const imageState = useSyncExternalStore(imageController.subscribe, imageController.snapshot);
  const rendered: ReactElement[] = [];
  let originals: MessageImageSource[] = [];
  const flushOriginals = () => {
    if (!originals.length) return;
    rendered.push(<Original key={`native:${rendered.length}`} {...props} images={originals} />);
    originals = [];
  };
  for (const image of props.images) {
    const target = 'attachment' in image ? imageAttachmentTarget(image.attachment) : undefined;
    if (!target) { originals.push(image); continue; }
    flushOriginals();
    const current = state.current?.session.id === target.sessionId ? state.current : null;
    const message = current?.messages.find(item => item.id === target.messageId);
    const candidate = message?.role === 'assistant' ? message.candidates.find(item => item.id === target.candidateId) : null;
    const slots = runtimeIllustrations(imageState.slots, target, current?.session.revision ?? 0) ?? illustrationSlots(candidate?.extra?.airpImages);
    const slot = slots.find(item => item.id === target.slotId);
    if (slot) rendered.push(<ImageSlotCard key={target.slotId} controller={imageController} target={target} slot={slot} />);
  }
  flushOriginals();
  return <>{rendered}</>;
}

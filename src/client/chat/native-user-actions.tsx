import { cloneElement, isValidElement, type ComponentType, type ReactElement, type ReactNode } from 'react';
import type { ChatNodeViewProps } from '@deepseek-ai/dsh-client-ui-chat/client';

type NativeIconProps = { text: string; extraActions?: ReactNode; clock?: 'start' | 'end' };
type NativeBubbleProps = { actions: (text: string) => ReactElement<NativeIconProps> };

/** DSH 0.2.2's user renderer exposes its native icon row through the bubble's actions prop. */
export function nativeUserBubble(
  renderer: ComponentType<ChatNodeViewProps>,
  props: ChatNodeViewProps,
): ReactElement<NativeBubbleProps> {
  const component = renderer as unknown as { type?: unknown };
  const render = component.type ?? renderer;
  if (typeof render !== 'function') throw new Error('DSH user renderer composition contract changed');
  const bubble = render(props);
  if (!isValidElement<NativeBubbleProps>(bubble) || typeof bubble.props.actions !== 'function')
    throw new Error('DSH user message action contract changed');
  return bubble;
}

export function insertNativeActions(
  row: ReactElement<NativeIconProps>,
  actions: ReactNode,
): ReactElement<NativeIconProps> {
  return cloneElement(row, {
    extraActions: (
      <>
        {row.props.extraActions}
        {actions}
      </>
    ),
  });
}

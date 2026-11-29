export interface MessageSwipe {
  deltaX: number;
  deltaY: number;
  selected: boolean;
  interactive: boolean;
  variantIndex: number;
  variantCount: number;
}

export function messageSwipeAbandoned({
  deltaX,
  deltaY,
  selected,
  interactive,
}: Pick<MessageSwipe, 'deltaX' | 'deltaY' | 'selected' | 'interactive'>): boolean {
  return selected || interactive || (Math.abs(deltaY) > 12 && Math.abs(deltaY) >= Math.abs(deltaX));
}

/** At least 48px and 1.5:1 horizontal intent; boundaries never wrap or generate. */
export function messageSwipeDirection({
  deltaX,
  deltaY,
  selected,
  interactive,
  variantIndex,
  variantCount,
}: MessageSwipe): -1 | 1 | null {
  if (selected || interactive || Math.abs(deltaX) < 48 || Math.abs(deltaX) < Math.abs(deltaY) * 1.5 || variantCount < 2)
    return null;
  const direction = deltaX < 0 ? 1 : -1;
  return variantIndex + direction < 0 || variantIndex + direction >= variantCount ? null : direction;
}

export function isMessageSwipeControl(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    !!target.closest(
      'a,button,input,textarea,select,summary,label,pre,code,video,audio,[contenteditable],[role="button"],[role="link"],[role="slider"],[role="textbox"],[role="menuitem"],[tabindex],[data-airp-message-actions]',
    )
  );
}

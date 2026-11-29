import { useLayoutEffect, useState, useSyncExternalStore } from 'react';

const EXIT_DURATION_MS = 180;
const reducedMotionQuery = '(prefers-reduced-motion: reduce)';
const subscribeMotion = (listener: () => void) => {
  const query = window.matchMedia(reducedMotionQuery);
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
};
const motionSnapshot = () => window.matchMedia(reducedMotionQuery).matches;

export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribeMotion, motionSnapshot, () => true);
}

/** Keep an exiting tree alive; reopening cancels its removal. */
export function useExitPresence(open: boolean): boolean {
  const reduced = useReducedMotion();
  const [present, setPresent] = useState(open);
  useLayoutEffect(() => {
    if (open) {
      setPresent(true);
      return;
    }
    if (reduced) {
      setPresent(false);
      return;
    }
    const timer = window.setTimeout(() => setPresent(false), EXIT_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [open, reduced]);
  return open || (present && !reduced);
}

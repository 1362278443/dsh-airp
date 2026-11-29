import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { useExitPresence } from './motion.js';

export interface CollapsibleProps {
  open: boolean;
  keepMounted?: boolean;
  className?: string;
  id?: string;
  children: ReactNode;
}

/** Smooth CSS grid-row expand/collapse wrapper; `keepMounted` preserves iframe/DOM state while marking hidden content `inert`. */
export function Collapsible({ open, keepMounted = false, className = '', id, children }: CollapsibleProps) {
  const innerRef = useRef<HTMLDivElement>(null);
  const present = useExitPresence(open);
  const mounted = keepMounted || present;

  useLayoutEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    el.inert = !open;
  }, [open, mounted]);


  return (
    <div id={id} className={`airp-collapsible${className ? ` ${className}` : ''}`} data-open={open ? 'true' : 'false'}>
      <div ref={innerRef} className="airp-collapsible-inner" aria-hidden={!open || undefined}>
        {mounted ? children : null}
      </div>
    </div>
  );
}

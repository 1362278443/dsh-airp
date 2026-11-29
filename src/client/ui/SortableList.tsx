import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  type AriaRole,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { AnimatedRows, IconDragHandleOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives';

interface SortableContextValue {
  disabled: boolean;
  startPointerDrag: (rowKey: string, handle: HTMLButtonElement, event: ReactPointerEvent<HTMLButtonElement>) => void;
  movePointerDrag: (pointerId: number, clientX: number, clientY: number) => void;
  finishPointerDrag: (pointerId: number, commit: boolean) => void;
}

const SortableContext = createContext<SortableContextValue | null>(null);

export interface SortableListProps {
  rowKeys: readonly string[];
  resetKey: string;
  className?: string;
  role?: AriaRole;
  label?: string;
  disabled?: boolean;
  onReorder: (fromIndex: number, toIndex: number) => void;
  children: ReactNode;
}

interface ActiveDrag {
  rowKey: string;
  resetKey: string;
  pointerId: number;
  handle: HTMLButtonElement;
  sourceEl: HTMLElement;
  scrollEl: HTMLElement | null;
  rows: HTMLElement[];
  rowsDirty: boolean;
  startX: number;
  startY: number;
  pointerX: number;
  pointerY: number;
  offsetX: number;
  offsetY: number;
  active: boolean;
  targetKey: string;
  side: 'before' | 'after';
  ghost: HTMLDivElement | null;
  line: HTMLDivElement | null;
}

interface DroppingGhost {
  ghost: HTMLDivElement;
  sourceEl: HTMLElement;
  pointerId: number;
  fromX: number;
  fromY: number;
  startedAt: number | null;
}

function findScrollParent(node: HTMLElement | null): HTMLElement | null {
  let current = node?.parentElement ?? null;
  while (current && current !== document.body) {
    const style = getComputedStyle(current);
    if (/(auto|scroll)/.test(style.overflowY) && current.scrollHeight > current.clientHeight + 2) return current;
    current = current.parentElement;
  }
  return document.scrollingElement instanceof HTMLElement ? document.scrollingElement : null;
}

function createGhost(source: HTMLElement, rect: DOMRect, style: CSSStyleDeclaration, x: number, y: number): HTMLDivElement {
  const ghost = document.createElement('div');
  ghost.className = 'airp-drag-ghost';
  ghost.setAttribute('data-airp', '');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.inert = true;
  const clone = source.cloneNode(true) as HTMLElement;
  clone.removeAttribute('data-row-key');
  clone.removeAttribute('data-dragging');
  clone.style.margin = '0';
  for (const el of clone.querySelectorAll<HTMLElement>('button, input, select, textarea, a, [tabindex]')) {
    el.tabIndex = -1;
  }
  Object.assign(ghost.style, {
    width: `${rect.width}px`,
    maxHeight: `${Math.min(rect.height, 96)}px`,
    font: style.font,
    color: style.color,
    transform: `translate3d(${x}px, ${y}px, 0)`,
  });
  ghost.append(clone);
  document.body.append(ghost);
  return ghost;
}

function createDropLine(): HTMLDivElement {
  const line = document.createElement('div');
  line.className = 'airp-drop-line';
  line.setAttribute('data-airp', '');
  line.setAttribute('aria-hidden', 'true');
  document.body.append(line);
  return line;
}

/** Pointer-only sortable list powered by DSH native AnimatedRows for 200ms FLIP glide on drop. */
export function SortableList({
  rowKeys,
  resetKey,
  className = '',
  role,
  label,
  disabled = false,
  onReorder,
  children,
}: SortableListProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<ActiveDrag | null>(null);
  const dropRef = useRef<DroppingGhost | null>(null);
  const frameRef = useRef(0);
  const focusRef = useRef<HTMLElement | null>(null);
  const latest = useRef({ rowKeys, onReorder });
  latest.current = { rowKeys, onReorder };

  const syncVisuals = useCallback((cur: ActiveDrag, autoScroll: boolean) => {
    const container = hostRef.current;
    if (!container) return;
    if (!cur.active && Math.hypot(cur.pointerX - cur.startX, cur.pointerY - cur.startY) < 4) return;

    // Cache membership, but read current geometry each frame: disclosure changes,
    // native row glides and scrolling can all move rows without a React render.
    if (cur.rowsDirty) {
      cur.rows = [...container.querySelectorAll<HTMLElement>(':scope > [data-row-key], :scope > * > [data-row-key]')]
        .filter(el => el.closest('.airp-sortable-host') === container);
      cur.rowsDirty = false;
    }
    if (!cur.rows.length) return;
    let scrollTop = 0;
    let scrollDelta = 0;
    if (autoScroll && cur.scrollEl) {
      const bounds = cur.scrollEl === document.scrollingElement
        ? { top: 0, bottom: window.innerHeight }
        : cur.scrollEl.getBoundingClientRect();
      scrollTop = cur.scrollEl.scrollTop;
      const maxScroll = Math.max(0, cur.scrollEl.scrollHeight - cur.scrollEl.clientHeight);
      const edge = 48;
      let step = 0;
      if (cur.pointerY < bounds.top + edge) {
        step = -Math.ceil(14 * Math.min(1, (bounds.top + edge - cur.pointerY) / edge));
      } else if (cur.pointerY > bounds.bottom - edge) {
        step = Math.ceil(14 * Math.min(1, (cur.pointerY - (bounds.bottom - edge)) / edge));
      }
      scrollDelta = Math.max(0, Math.min(maxScroll, scrollTop + step)) - scrollTop;
    }

    let hit = cur.rows[0]!;
    let box = hit.getBoundingClientRect();
    let side: 'before' | 'after' = 'after';
    for (let index = 0; index < cur.rows.length; index++) {
      hit = cur.rows[index]!;
      if (index !== 0) box = hit.getBoundingClientRect();
      if (cur.pointerY < box.bottom - scrollDelta) {
        side = cur.pointerY < box.top + box.height / 2 - scrollDelta ? 'before' : 'after';
        break;
      }
    }
    const sourceRect = cur.active ? null : cur.sourceEl.getBoundingClientRect();
    const sourceStyle = cur.active ? null : getComputedStyle(cur.sourceEl);
    // Finish all layout reads before creating or positioning either overlay.
    const x = cur.pointerX - cur.offsetX;
    const y = cur.pointerY - cur.offsetY;
    if (!cur.active && sourceRect && sourceStyle) {
      cur.active = true;
      cur.ghost = createGhost(cur.sourceEl, sourceRect, sourceStyle, x, y);
      cur.line = createDropLine();
      cur.sourceEl.setAttribute('data-dragging', 'true');
      document.documentElement.classList.add('airp-dragging-active');
    }
    const key = hit.dataset.rowKey;
    if (key) {
      cur.targetKey = key;
      cur.side = side;
    }
    if (cur.ghost) cur.ghost.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    if (cur.line) {
      const width = `${box.width}px`;
      if (cur.line.style.width !== width) cur.line.style.width = width;
      cur.line.style.transform = `translate3d(${box.left}px, ${(side === 'before' ? box.top : box.bottom) - scrollDelta - 1}px, 0)`;
    }
    // Project the hit test and line into the impending scroll, avoiding a
    // write/read layout flush and a one-frame lag at the scrolling edge.
    if (scrollDelta && cur.scrollEl) cur.scrollEl.scrollTop = scrollTop + scrollDelta;
  }, []);

  const tick = useCallback(function frame(time: number) {
    frameRef.current = 0;
    const cur = dragRef.current;
    const drop = dropRef.current;
    if (cur) {
      syncVisuals(cur, true);
    } else if (drop) {
      if (!drop.sourceEl.isConnected || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        drop.ghost.remove();
        dropRef.current = null;
      } else {
        const box = drop.sourceEl.getBoundingClientRect();
        drop.startedAt ??= time;
        const progress = Math.min(1, (time - drop.startedAt) / 140);
        const eased = 1 - (1 - progress) ** 3;
        const x = drop.fromX + (box.left - drop.fromX) * eased;
        const y = drop.fromY + (box.top - drop.fromY) * eased;
        drop.ghost.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        drop.ghost.style.scale = `${1.01 - 0.01 * eased}`;
        drop.ghost.style.opacity = `${0.96 * (1 - eased)}`;
        if (progress === 1) {
          drop.ghost.remove();
          dropRef.current = null;
        }
      }
    }
    if (dragRef.current || dropRef.current) frameRef.current = requestAnimationFrame(frame);
  }, [syncVisuals]);

  const cleanup = useCallback((commit: boolean) => {
    focusRef.current = null;
    cancelAnimationFrame(frameRef.current);
    frameRef.current = 0;
    dropRef.current?.ghost.remove();
    dropRef.current = null;
    const state = dragRef.current;
    if (!state) return;
    // Pointerup may arrive before the queued frame. Resolve its final coordinates
    // synchronously, without adding another auto-scroll step.
    if (commit) syncVisuals(state, false);
    dragRef.current = null;
    state.sourceEl.removeAttribute('data-dragging');
    state.line?.remove();
    document.documentElement.classList.remove('airp-dragging-active');
    if (state.handle.hasPointerCapture(state.pointerId)) {
      try {
        state.handle.releasePointerCapture(state.pointerId);
      } catch {
        /* Capture may already be released on blur/cancel. */
      }
    }
    const keys = latest.current.rowKeys;
    const from = keys.indexOf(state.rowKey);
    const target = keys.indexOf(state.targetKey);
    if (!commit || !state.active || from < 0 || target < 0) {
      state.ghost?.remove();
      return;
    }
    const rawSlot = state.side === 'before' ? target : target + 1;
    const to = from < rawSlot ? rawSlot - 1 : rawSlot;
    if (state.ghost && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      dropRef.current = {
        ghost: state.ghost,
        sourceEl: state.sourceEl,
        pointerId: state.pointerId,
        fromX: state.pointerX - state.offsetX,
        fromY: state.pointerY - state.offsetY,
        startedAt: null,
      };
      frameRef.current = requestAnimationFrame(tick);
    } else {
      state.ghost?.remove();
    }
    if (to !== from) {
      const focused = document.activeElement;
      focusRef.current = focused instanceof HTMLElement && state.sourceEl.contains(focused) ? focused : null;
      latest.current.onReorder(from, to);
    }
  }, [syncVisuals, tick]);

  const movePointerDrag = useCallback((pointerId: number, clientX: number, clientY: number) => {
    const state = dragRef.current;
    if (!state || pointerId !== state.pointerId) return;
    state.pointerX = clientX;
    state.pointerY = clientY;
  }, []);

  const finishPointerDrag = useCallback((pointerId: number, commit: boolean) => {
    if (dragRef.current?.pointerId === pointerId || (!commit && dropRef.current?.pointerId === pointerId)) cleanup(commit);
  }, [cleanup]);

  useEffect(() => {
    const onMove = (event: PointerEvent) => movePointerDrag(event.pointerId, event.clientX, event.clientY);
    const onUp = (event: PointerEvent) => {
      movePointerDrag(event.pointerId, event.clientX, event.clientY);
      finishPointerDrag(event.pointerId, true);
    };
    const onCancel = (event: PointerEvent) => finishPointerDrag(event.pointerId, false);
    const onBlur = () => cleanup(false);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (dragRef.current) {
        event.preventDefault();
        event.stopPropagation();
        cleanup(false);
      } else if (dropRef.current) {
        cleanup(false);
      }
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onBlur);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('keydown', onKeyDown, true);
      cleanup(false);
    };
  }, [cleanup, movePointerDrag, finishPointerDrag]);

  useLayoutEffect(() => {
    const focused = focusRef.current;
    focusRef.current = null;
    if (focused?.isConnected && document.activeElement === document.body) focused.focus({ preventScroll: true });
    const state = dragRef.current;
    if (!state) {
      if (disabled) cleanup(false);
      return;
    }
    if (disabled || resetKey !== state.resetKey || !rowKeys.includes(state.rowKey)) cleanup(false);
    else state.rowsDirty = true;
  });

  const startPointerDrag = useCallback(
    (rowKey: string, handle: HTMLButtonElement, event: ReactPointerEvent<HTMLButtonElement>) => {
      if (disabled || event.button !== 0) return;
      const container = hostRef.current;
      if (!container) return;
      const sourceEl = handle.closest<HTMLElement>('[data-row-key]');
      if (!sourceEl || !container.contains(sourceEl) || !latest.current.rowKeys.includes(rowKey)) return;

      cleanup(false);
      event.preventDefault();
      try {
        handle.setPointerCapture(event.pointerId);
      } catch {
        /* Some synthetic environments skip capture; window listeners still track pointer. */
      }

      const rect = sourceEl.getBoundingClientRect();
      dragRef.current = {
        rowKey,
        resetKey,
        pointerId: event.pointerId,
        handle,
        sourceEl,
        scrollEl: findScrollParent(container),
        rows: [],
        rowsDirty: true,
        startX: event.clientX,
        startY: event.clientY,
        pointerX: event.clientX,
        pointerY: event.clientY,
        offsetX: event.clientX - rect.left,
        offsetY: event.clientY - rect.top,
        active: false,
        targetKey: rowKey,
        side: 'before',
        ghost: null,
        line: null,
      };
      frameRef.current = requestAnimationFrame(tick);
    },
    [disabled, resetKey, cleanup, tick],
  );

  return (
    <SortableContext.Provider value={{ disabled, startPointerDrag, movePointerDrag, finishPointerDrag }}>
      <div ref={hostRef} className="airp-sortable-host">
        <AnimatedRows
          className={`airp-sortable-list${className ? ` ${className}` : ''}`}
          role={role}
          label={label}
          rowKeys={rowKeys}
          ready
          resetKey={resetKey}
        >
          {children}
        </AnimatedRows>
      </div>
    </SortableContext.Provider>
  );
}

/** Tactile drag grip; strictly pointer-driven with zero keyboard reorder mode. */
export function DragHandle({
  rowKey,
  disabled: localDisabled = false,
  label = '拖动排序',
}: {
  rowKey: string;
  disabled?: boolean;
  label?: string;
}) {
  const ctx = useContext(SortableContext);
  const isDisabled = localDisabled || !ctx || ctx.disabled;
  return (
    <button
      type="button"
      className="airp-drag-handle"
      aria-label={label}
      title={isDisabled ? undefined : label}
      disabled={isDisabled}
      onPointerDown={event => {
        if (!isDisabled) ctx?.startPointerDrag(rowKey, event.currentTarget, event);
      }}
      onPointerMove={event => ctx?.movePointerDrag(event.pointerId, event.clientX, event.clientY)}
      onPointerUp={event => {
        ctx?.movePointerDrag(event.pointerId, event.clientX, event.clientY);
        ctx?.finishPointerDrag(event.pointerId, true);
      }}
      onPointerCancel={event => ctx?.finishPointerDrag(event.pointerId, false)}
    >
      <IconDragHandleOutlineRegular size={16} />
    </button>
  );
}

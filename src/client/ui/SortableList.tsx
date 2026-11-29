import {
  createContext,
  useCallback,
  useContext,
  useEffect,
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
  fromIndex: number;
  pointerId: number;
  handle: HTMLButtonElement;
  sourceEl: HTMLElement;
  scrollEl: HTMLElement | null;
  startX: number;
  startY: number;
  pointerX: number;
  pointerY: number;
  offsetX: number;
  offsetY: number;
  active: boolean;
  targetKey: string;
  side: 'before' | 'after';
  frame: number;
  ghost: HTMLDivElement | null;
  line: HTMLDivElement | null;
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

function createGhost(source: HTMLElement, x: number, y: number): HTMLDivElement {
  const rect = source.getBoundingClientRect();
  const style = getComputedStyle(source);
  const ghost = document.createElement('div');
  ghost.className = 'airp-drag-ghost';
  ghost.setAttribute('data-airp', '');
  ghost.setAttribute('aria-hidden', 'true');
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
    transform: `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0) scale(1.01)`,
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
  const latest = useRef({ rowKeys, onReorder });
  latest.current = { rowKeys, onReorder };

  const syncVisuals = useCallback((cur: ActiveDrag) => {
    const container = hostRef.current;
    if (!container || !cur.active) return;
    if (cur.ghost) {
      const x = Math.round(cur.pointerX - cur.offsetX);
      const y = Math.round(cur.pointerY - cur.offsetY);
      cur.ghost.style.transform = `translate3d(${x}px, ${y}px, 0) scale(1.01)`;
    }
    const rows = [
      ...container.querySelectorAll<HTMLElement>(':scope > [data-row-key], :scope > * > [data-row-key]'),
    ].filter(el => el.closest('.airp-sortable-host') === container);
    if (!rows.length) return;
    let hit = rows[rows.length - 1]!;
    let side: 'before' | 'after' = 'after';
    for (const row of rows) {
      const box = row.getBoundingClientRect();
      if (cur.pointerY < box.bottom) {
        hit = row;
        side = cur.pointerY < box.top + box.height / 2 ? 'before' : 'after';
        break;
      }
    }
    const key = hit.dataset.rowKey;
    if (key) {
      cur.targetKey = key;
      cur.side = side;
    }
    if (cur.line) {
      const box = hit.getBoundingClientRect();
      cur.line.style.left = `${box.left}px`;
      cur.line.style.width = `${box.width}px`;
      cur.line.style.top = `${side === 'before' ? box.top : box.bottom}px`;
    }
  }, []);

  const cleanup = useCallback(
    (commit: boolean) => {
      const state = dragRef.current;
      if (!state) return;
      if (commit && state.active) syncVisuals(state);
      dragRef.current = null;
      cancelAnimationFrame(state.frame);
      state.sourceEl.removeAttribute('data-dragging');
      state.ghost?.remove();
      state.line?.remove();
      document.documentElement.classList.remove('airp-dragging-active');
      if (state.handle.hasPointerCapture(state.pointerId)) {
        try {
          state.handle.releasePointerCapture(state.pointerId);
        } catch {
          /* Capture may already be released on blur/cancel. */
        }
      }
      if (!commit || !state.active) return;
      const keys = latest.current.rowKeys;
      const from = keys.indexOf(state.rowKey);
      const target = keys.indexOf(state.targetKey);
      if (from < 0 || target < 0) return;
      const rawSlot = state.side === 'before' ? target : target + 1;
      const to = from < rawSlot ? rawSlot - 1 : rawSlot;
      if (to !== from) latest.current.onReorder(from, to);
    },
    [syncVisuals],
  );

  const movePointerDrag = useCallback(
    (pointerId: number, clientX: number, clientY: number) => {
      const state = dragRef.current;
      if (!state || pointerId !== state.pointerId) return;
      state.pointerX = clientX;
      state.pointerY = clientY;
      if (!state.active && Math.hypot(clientX - state.startX, clientY - state.startY) >= 4) {
        state.active = true;
        state.sourceEl.setAttribute('data-dragging', 'true');
        state.ghost = createGhost(state.sourceEl, state.pointerX - state.offsetX, state.pointerY - state.offsetY);
        state.line = createDropLine();
        document.documentElement.classList.add('airp-dragging-active');
      }
      if (state.active) syncVisuals(state);
    },
    [syncVisuals],
  );

  const finishPointerDrag = useCallback(
    (pointerId: number, commit: boolean) => {
      if (dragRef.current?.pointerId === pointerId) cleanup(commit);
    },
    [cleanup],
  );

  useEffect(() => {
    const onMove = (event: PointerEvent) => movePointerDrag(event.pointerId, event.clientX, event.clientY);
    const onUp = (event: PointerEvent) => finishPointerDrag(event.pointerId, true);
    const onCancel = (event: PointerEvent) => finishPointerDrag(event.pointerId, false);
    const onBlur = () => cleanup(false);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && dragRef.current) {
        event.preventDefault();
        event.stopPropagation();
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

  const startPointerDrag = useCallback(
    (rowKey: string, handle: HTMLButtonElement, event: ReactPointerEvent<HTMLButtonElement>) => {
      if (disabled || event.button !== 0) return;
      const container = hostRef.current;
      if (!container) return;
      const sourceEl = handle.closest<HTMLElement>('[data-row-key]');
      if (!sourceEl || !container.contains(sourceEl)) return;
      const fromIndex = latest.current.rowKeys.indexOf(rowKey);
      if (fromIndex < 0) return;

      cleanup(false);
      event.preventDefault();
      try {
        handle.setPointerCapture(event.pointerId);
      } catch {
        /* Some synthetic environments skip capture; window listeners still track pointer. */
      }

      const rect = sourceEl.getBoundingClientRect();
      const scrollEl = findScrollParent(container);
      const state: ActiveDrag = {
        rowKey,
        fromIndex,
        pointerId: event.pointerId,
        handle,
        sourceEl,
        scrollEl,
        startX: event.clientX,
        startY: event.clientY,
        pointerX: event.clientX,
        pointerY: event.clientY,
        offsetX: event.clientX - rect.left,
        offsetY: event.clientY - rect.top,
        active: false,
        targetKey: rowKey,
        side: 'before',
        frame: 0,
        ghost: null,
        line: null,
      };
      dragRef.current = state;

      const tick = () => {
        const cur = dragRef.current;
        if (!cur) return;
        if (cur.active && cur.scrollEl) {
          const bounds =
            cur.scrollEl === document.scrollingElement
              ? { top: 0, bottom: window.innerHeight }
              : cur.scrollEl.getBoundingClientRect();
          const edge = 48;
          let scrolled = false;
          if (cur.pointerY < bounds.top + edge) {
            const ratio = Math.min(1, (bounds.top + edge - cur.pointerY) / edge);
            cur.scrollEl.scrollTop -= Math.ceil(14 * ratio);
            scrolled = true;
          } else if (cur.pointerY > bounds.bottom - edge) {
            const ratio = Math.min(1, (cur.pointerY - (bounds.bottom - edge)) / edge);
            cur.scrollEl.scrollTop += Math.ceil(14 * ratio);
            scrolled = true;
          }
          if (scrolled) syncVisuals(cur);
        }
        cur.frame = requestAnimationFrame(tick);
      };
      state.frame = requestAnimationFrame(tick);
    },
    [disabled, cleanup, syncVisuals],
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
      onPointerUp={event => ctx?.finishPointerDrag(event.pointerId, true)}
      onPointerCancel={event => ctx?.finishPointerDrag(event.pointerId, false)}
    >
      <IconDragHandleOutlineRegular size={16} />
    </button>
  );
}

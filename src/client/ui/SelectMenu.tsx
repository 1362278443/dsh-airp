import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  Menu,
  MenuItemButton,
  MenuSurface,
  useDismissOnOutsidePointer,
} from '@deepseek-ai/dsh-client-ui-primitives';
import { PageSearch } from './PageLayout.js';

export interface SelectOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

export interface SelectMenuProps {
  value: string;
  options: readonly SelectOption[];
  onChange: (value: string) => void;
  ariaLabel: string;
  placeholder?: string;
  disabled?: boolean;
  size?: 'md' | 'sm';
  searchable?: boolean;
  searchPlaceholder?: string;
  emptyLabel?: string;
  className?: string;
  align?: 'start' | 'end';
}

interface PortalBox {
  top?: number;
  bottom?: number;
  left: number;
  minWidth: number;
  maxHeight: number;
}

/** DSH PreferenceRow-style selector pill backed by native Menu (or MenuSurface + PageSearch for searchable lists). */
export function SelectMenu({
  value,
  options,
  onChange,
  ariaLabel,
  placeholder = '请选择',
  disabled = false,
  size = 'md',
  searchable,
  searchPlaceholder = '搜索选项',
  emptyLabel = '没有匹配项',
  className = '',
  align = 'start',
}: SelectMenuProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [box, setBox] = useState<PortalBox | null>(null);
  const rootRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const useSearchSurface = searchable ?? options.length > 8;
  const expanded = open && !disabled;

  const selected = useMemo(() => options.find(option => option.value === value), [options, value]);
  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) return options;
    return options.filter(
      option =>
        option.label.toLocaleLowerCase().includes(needle) ||
        (option.description && option.description.toLocaleLowerCase().includes(needle)),
    );
  }, [options, query]);

  useDismissOnOutsidePointer(rootRef, useSearchSurface && expanded, setOpen, surfaceRef);

  const closeAndFocus = () => {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  };

  const commit = (next: string) => {
    closeAndFocus();
    if (next !== value) onChange(next);
  };

  useLayoutEffect(() => {
    if (!useSearchSurface || !expanded) return;
    const update = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const margin = 12;
      const spaceBelow = window.innerHeight - rect.bottom - margin;
      const spaceAbove = rect.top - margin;
      const openUp = spaceBelow < 220 && spaceAbove > spaceBelow;
      const minWidth = Math.max(rect.width, 220);
      const left =
        align === 'end'
          ? Math.max(margin, Math.min(window.innerWidth - minWidth - margin, rect.right - minWidth))
          : Math.max(margin, Math.min(window.innerWidth - minWidth - margin, rect.left));
      const maxHeight = Math.max(140, Math.min(340, openUp ? spaceAbove - 4 : spaceBelow - 4));
      setBox(
        openUp
          ? { bottom: window.innerHeight - rect.top + 4, left, minWidth, maxHeight }
          : { top: rect.bottom + 4, left, minWidth, maxHeight },
      );
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [useSearchSurface, expanded, align]);

  useEffect(() => {
    if (!useSearchSurface || !expanded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeAndFocus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [useSearchSurface, expanded]);

  useEffect(() => {
    if (!expanded) setQuery('');
  }, [expanded]);

  const trigger = (
    <button
      ref={triggerRef}
      type="button"
      role="combobox"
      aria-label={ariaLabel}
      aria-haspopup="menu"
      aria-expanded={expanded}
      data-value={value}
      data-size={size}
      disabled={disabled}
      className={`airp-select-trigger${selected ? '' : ' is-placeholder'}${className ? ` ${className}` : ''}`}
      onClick={() => {
        if (!disabled) {
          if (!expanded) setQuery('');
          setOpen(!expanded);
        }
      }}
    >
      <span className="airp-select-label">{selected ? selected.label : placeholder}</span>
      <IconChevronDownOutlineRegular size={14} className="airp-select-chevron" />
    </button>
  );

  if (!useSearchSurface) {
    return (
      <Menu
        open={expanded}
        onClose={() => setOpen(false)}
        items={options.map(option => ({
          id: option.value,
          label: option.label,
          disabled: option.disabled,
        }))}
        selectedId={value}
        onSelect={id => {
          triggerRef.current?.focus({ preventScroll: true });
          setOpen(false);
          if (id !== value) onChange(id);
        }}
        align={align}
        portal
        minWidthFromAnchor
        compact={size === 'sm'}
        anchor={trigger}
      />
    );
  }

  return (
    <span ref={rootRef} className="airp-select-wrap">
      {trigger}
      {expanded &&
        box &&
        createPortal(
          <MenuSurface
            ref={surfaceRef}
            data-airp=""
            role="menu"
            aria-label={ariaLabel}
            compact={size === 'sm'}
            className="airp-select-surface"
            onClick={event => event.stopPropagation()}
            style={{
              position: 'fixed',
              top: box.top,
              bottom: box.bottom,
              left: box.left,
              minWidth: box.minWidth,
              maxWidth: 'min(420px, calc(100vw - 24px))',
              maxHeight: box.maxHeight,
              zIndex: 1200,
            }}
          >
            <div className="airp-select-search">
              <PageSearch
                label={`搜索${ariaLabel}`}
                placeholder={searchPlaceholder}
                value={query}
                onChange={setQuery}
              />
            </div>
            <div className="airp-select-options">
              {filtered.length === 0 ? (
                <div className="airp-select-empty">{emptyLabel}</div>
              ) : (
                filtered.map(option => {
                  const isCurrent = option.value === value;
                  return (
                    <MenuItemButton
                      key={option.value}
                      current={isCurrent}
                      disabled={option.disabled}
                      onSelect={() => commit(option.value)}
                    >
                      <span className="airp-select-option-row">
                        <span className="airp-select-option-text">
                          <span className="airp-select-option-label">{option.label}</span>
                          {option.description && <span className="airp-select-option-desc">{option.description}</span>}
                        </span>
                        {isCurrent && <IconCheckOutlineRegular size={14} className="airp-select-option-check" />}
                      </span>
                    </MenuItemButton>
                  );
                })
              )}
            </div>
          </MenuSurface>,
          document.body,
        )}
    </span>
  );
}

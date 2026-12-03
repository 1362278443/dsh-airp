import type { TextColorSettings } from '../../shared/core/model.js';
import { findQuoteRanges, isSafeCssColor, resolveTextColorSettings } from '../../shared/core/text-colors.js';

export interface QuoteColorHandle {
  refresh(): void;
  schedule(): void;
  update(settings: TextColorSettings): void;
  dispose(): void;
}

interface PaletteEntry {
  key: string;
  name: string;
  style: HTMLStyleElement;
  highlight: Highlight;
  users: number;
}

interface DocumentRegistry {
  palettes: Map<string, PaletteEntry>;
  themeKey: string;
  themeListeners: Set<() => void>;
  themeObserver: MutationObserver | null;
}

interface DocumentBatchQueue {
  items: Set<ScheduledHighlighter>;
  timer: number | null;
}

interface ScheduledHighlighter {
  markRun(): void;
  collect(): Range[] | null;
  apply(ranges: Range[]): void;
}

const EXCLUDED_SELECTOR =
  'script,style,textarea,input,select,button,a,code,pre,kbd,samp,svg,math,[hidden],[contenteditable]:not([contenteditable="false"]),[role="button"],[role="textbox"]';
const BLOCK_SELECTOR = 'p,div,li,td,th,blockquote,section,article,h1,h2,h3,h4,h5,h6';
const DEFAULT_QUOTE_COLOR = 'var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary, currentColor))';

const registries = new WeakMap<Document, DocumentRegistry>();
const queues = new WeakMap<Document, DocumentBatchQueue>();
type BrowserWindow = Window & typeof globalThis;

function resolveCssColor(win: BrowserWindow, color: string): string {
  const trimmed = color.trim();
  if (!trimmed || !isSafeCssColor(trimmed)) return DEFAULT_QUOTE_COLOR;
  if (typeof win.CSS?.supports === 'function' && !win.CSS.supports('color', trimmed)) return DEFAULT_QUOTE_COLOR;
  return trimmed;
}

function getRegistry(doc: Document, win: BrowserWindow): DocumentRegistry {
  let registry = registries.get(doc);
  if (!registry) {
    const readThemeKey = () =>
      `${win.getComputedStyle(doc.documentElement).colorScheme}|${win.getComputedStyle(doc.body || doc.documentElement).color}`;
    registry = {
      palettes: new Map(),
      themeKey: readThemeKey(),
      themeListeners: new Set(),
      themeObserver: null,
    };
    const current = registry;
    const observer = new win.MutationObserver(() => {
      const nextKey = readThemeKey();
      if (nextKey === current.themeKey) return;
      current.themeKey = nextKey;
      for (const listener of current.themeListeners) listener();
    });
    const config: MutationObserverInit = {
      attributes: true,
      attributeFilter: ['style', 'class', 'data-theme', 'data-ds-dark-theme', 'data-ds-theme-source'],
    };
    observer.observe(doc.documentElement, config);
    if (doc.body) observer.observe(doc.body, config);
    registry.themeObserver = observer;
    registries.set(doc, registry);
  }
  return registry;
}

/**
 * Highlight quoted dialogue inside `root` using the CSS Custom Highlight API without mutating DOM text nodes.
 * Falls back to a no-op handle when the browser does not support `CSS.highlights`.
 */
export function installQuoteColors(root: HTMLElement | ShadowRoot, initial?: TextColorSettings): QuoteColorHandle {
  const doc = root.ownerDocument;
  const win = doc.defaultView as BrowserWindow | null;
  if (!win || typeof win.CSS === 'undefined' || !win.CSS.highlights || typeof win.Highlight !== 'function') {
    return { refresh() {}, schedule() {}, update() {}, dispose() {} };
  }

  const isShadow = typeof win.ShadowRoot === 'function' && root instanceof win.ShadowRoot;
  const hostElement: HTMLElement = isShadow ? ((root as ShadowRoot).host as HTMLElement) : (root as HTMLElement);
  const registry = getRegistry(doc, win);
  const ownedRanges = new Set<Range>();
  let palette: PaletteEntry | null = null;
  let shadowStyle: HTMLStyleElement | null = null;
  let currentSettings = resolveTextColorSettings(initial);
  let disposed = false;
  let scheduled = false;

  function syncShadowStyle(): void {
    if (!isShadow) return;
    if (!palette || disposed) {
      shadowStyle?.remove();
      shadowStyle = null;
      return;
    }
    if (!shadowStyle || shadowStyle.parentNode !== root) {
      shadowStyle = doc.createElement('style');
      shadowStyle.setAttribute('data-airp-quote-color', '');
      root.appendChild(shadowStyle);
    }
    shadowStyle.textContent = `::highlight(${palette.name}){color:${palette.key}}`;
  }

  function releasePalette(): void {
    if (!palette) return;
    for (const range of ownedRanges) palette.highlight.delete(range);
    palette.users--;
    if (palette.users <= 0) {
      win!.CSS.highlights.delete(palette.name);
      palette.style.remove();
      registry.palettes.delete(palette.key);
    }
    palette = null;
    syncShadowStyle();
  }

  function acquirePalette(colorValue: string): void {
    if (disposed) return;
    const cssColor = resolveCssColor(win!, colorValue);
    if (palette && palette.key === cssColor) {
      syncShadowStyle();
      return;
    }
    releasePalette();
    let entry = registry.palettes.get(cssColor);
    if (!entry) {
      const suffix = Math.random().toString(36).slice(2, 10);
      const name = `airp-quote-${suffix}`;
      const style = doc.createElement('style');
      style.setAttribute('data-airp-quote-color', '');
      style.textContent = `::highlight(${name}){color:${cssColor}}`;
      const highlight = new win!.Highlight();
      highlight.priority = 2;
      win!.CSS.highlights.set(name, highlight);
      doc.head.appendChild(style);
      entry = { key: cssColor, name, style, highlight, users: 0 };
      registry.palettes.set(cssColor, entry);
    }
    entry.users++;
    palette = entry;
    syncShadowStyle();
    for (const range of ownedRanges) palette.highlight.add(range);
  }

  function clearRanges(): void {
    if (palette) {
      for (const range of ownedRanges) palette.highlight.delete(range);
    }
    ownedRanges.clear();
  }
  acquirePalette(currentSettings.quoteColor);

  function collect(): Range[] | null {
    if (disposed || !currentSettings.enabled) return null;
    const computedColors = new WeakMap<Element, string>();
    const explicitColors = new WeakMap<Element, boolean>();
    const readColor = (element: Element): string => {
      let color = computedColors.get(element);
      if (color === undefined) {
        color = win!.getComputedStyle(element).color;
        computedColors.set(element, color);
      }
      return color;
    };
    const hasExplicitColor = (element: Element): boolean => {
      const cached = explicitColors.get(element);
      if (cached !== undefined) return cached;
      const html = element as HTMLElement;
      const parent = element.parentElement ?? (isShadow ? hostElement : null);
      const own =
        element.hasAttribute('color') ||
        Boolean(html.style?.color || html.style?.webkitTextFillColor) ||
        (element.matches('span,font,q,em,i,b,strong,u,mark') &&
          parent !== null &&
          readColor(element) !== readColor(parent));
      const result = Boolean(own || (element !== root && element.parentElement && hasExplicitColor(element.parentElement)));
      explicitColors.set(element, result);
      return result;
    };

    const ranges: Range[] = [];
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let group: Array<{ node: Text; offset: number }> = [];
    let currentBlock: Node | null = null;
    let combinedText = '';

    const pushRange = (node: Text, start: number, end: number) => {
      if (start >= end) return;
      const range = doc.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      ranges.push(range);
    };

    const flush = () => {
      if (combinedText) {
        for (const [start, end] of findQuoteRanges(combinedText)) {
          for (const entry of group) {
            const from = Math.max(start, entry.offset);
            const to = Math.min(end, entry.offset + entry.node.length);
            if (from < to) pushRange(entry.node, from - entry.offset, to - entry.offset);
          }
        }
      }
      group = [];
      combinedText = '';
    };

    for (let current = walker.nextNode(); current; current = walker.nextNode()) {
      const node = current as Text;
      const parentElement = node.parentElement;
      if (!parentElement && !isShadow) {
        flush();
        currentBlock = null;
        continue;
      }
      if (parentElement && (parentElement.closest(EXCLUDED_SELECTOR) || hasExplicitColor(parentElement))) {
        flush();
        currentBlock = null;
        continue;
      }
      const owner: Node = parentElement?.closest(BLOCK_SELECTOR) ?? root;
      if (owner !== currentBlock || (node.previousSibling && node.previousSibling.nodeName === 'BR')) flush();
      currentBlock = owner;
      const entry = { node, offset: combinedText.length };
      group.push(entry);
      combinedText += node.data;
      if (parentElement?.closest('q')) pushRange(node, 0, node.length);
    }
    flush();
    return ranges;
  }

  function apply(batch: Range[]): void {
    clearRanges();
    if (!palette || disposed || !currentSettings.enabled) return;
    for (const range of batch) {
      ownedRanges.add(range);
      palette.highlight.add(range);
    }
  }

  function runImmediate(): void {
    const batch = collect();
    if (batch) apply(batch);
    else if (!disposed) clearRanges();
  }

  const scroller = hostElement.closest('[data-conversation-scroll]');
  let near = true;
  let dirty = false;
  let nearObserver: IntersectionObserver | null = null;
  if (scroller && typeof win.IntersectionObserver === 'function') {
    near = false;
    nearObserver = new win.IntersectionObserver(
      entries => {
        const next = entries[entries.length - 1]?.isIntersecting ?? true;
        if (next === near) return;
        near = next;
        if (near && dirty) {
          dirty = false;
          schedule();
        }
      },
      { root: scroller, rootMargin: '1200px 0px' },
    );
    nearObserver.observe(hostElement);
  }

  const item: ScheduledHighlighter = {
    markRun() {
      scheduled = false;
    },
    collect,
    apply,
  };

  function unschedule(): void {
    if (!scheduled) return;
    scheduled = false;
    const queue = queues.get(doc);
    if (!queue) return;
    queue.items.delete(item);
    if (queue.items.size === 0) {
      if (queue.timer !== null) win!.clearTimeout(queue.timer);
      queues.delete(doc);
    }
  }

  function schedule(): void {
    if (disposed || !currentSettings.enabled || scheduled) return;
    if (!near) {
      dirty = true;
      return;
    }
    let queue = queues.get(doc);
    if (!queue) {
      queue = { items: new Set(), timer: null };
      queues.set(doc, queue);
      const currentQueue = queue;
      queue.timer = win!.setTimeout(() => {
        if (queues.get(doc) === currentQueue) queues.delete(doc);
        const batchItems = [...currentQueue.items];
        for (const entry of batchItems) entry.markRun();
        const collected = batchItems.map(entry => entry.collect());
        batchItems.forEach((entry, index) => {
          const ranges = collected[index];
          if (ranges) entry.apply(ranges);
        });
      }, 32);
    }
    queue.items.add(item);
    scheduled = true;
  }

  const observer = new win.MutationObserver(records => {
    const changed = records.some(
      record =>
        record.type !== 'attributes' ||
        record.oldValue !== (record.target as Element).getAttribute(record.attributeName ?? ''),
    );
    if (changed) schedule();
  });
  observer.observe(root, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeOldValue: true,
    attributeFilter: ['style', 'class', 'color', 'hidden'],
  });

  registry.themeListeners.add(schedule);
  if (currentSettings.enabled) schedule();

  return {
    refresh() {
      if (disposed) return;
      unschedule();
      observer.takeRecords();
      if (!currentSettings.enabled) {
        clearRanges();
        return;
      }
      if (!near) {
        dirty = true;
        return;
      }
      runImmediate();
    },
    schedule() {
      if (disposed) return;
      observer.takeRecords();
      if (!currentSettings.enabled) {
        clearRanges();
        return;
      }
      if (!near) {
        dirty = true;
        return;
      }
      schedule();
    },
    update(next) {
      if (disposed) return;
      const resolved = resolveTextColorSettings(next);
      const enabledChanged = resolved.enabled !== currentSettings.enabled;
      const colorChanged = resolved.quoteColor !== currentSettings.quoteColor;
      currentSettings = resolved;
      if (colorChanged) acquirePalette(currentSettings.quoteColor);
      if (enabledChanged) {
        unschedule();
        if (currentSettings.enabled) schedule();
        else clearRanges();
      }
    },
    dispose() {
      if (disposed) return;
      unschedule();
      disposed = true;
      observer.disconnect();
      nearObserver?.disconnect();
      registry.themeListeners.delete(schedule);
      if (registry.themeListeners.size === 0) {
        registry.themeObserver?.disconnect();
        registry.themeObserver = null;
        if (registry.palettes.size === 0) registries.delete(doc);
      }
      clearRanges();
      releasePalette();
      if (registry.themeListeners.size === 0 && registry.palettes.size === 0) registries.delete(doc);
    },
  };
}

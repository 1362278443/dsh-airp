import type { TextColorSettings } from './model.js';

export interface QuoteColorPreset {
  value: string;
  label: string;
  swatch: string;
}

export const DEFAULT_TEXT_COLOR_SETTINGS: TextColorSettings = {
  enabled: true,
  quoteColor: '',
};

export const QUOTE_COLOR_PRESETS: readonly QuoteColorPreset[] = [
  { value: '', label: '跟随主题', swatch: 'var(--dsw-alias-state-business-primary, #4d6bfe)' },
  { value: '#d97706', label: '琥珀', swatch: '#d97706' },
  { value: '#0d9488', label: '青碧', swatch: '#0d9488' },
  { value: '#e11d48', label: '绯红', swatch: '#e11d48' },
  { value: '#7c3aed', label: '靛紫', swatch: '#7c3aed' },
  { value: '#16a34a', label: '翠绿', swatch: '#16a34a' },
];

const SAFE_CSS_COLOR_RE = /^[#(),.\s%a-zA-Z0-9/_-]+$/;

export function isSafeCssColor(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (trimmed.length > 64) return false;
  return SAFE_CSS_COLOR_RE.test(trimmed);
}

export function resolveTextColorSettings(value?: TextColorSettings): TextColorSettings {
  if (!value) return { ...DEFAULT_TEXT_COLOR_SETTINGS };
  const quoteColor = typeof value.quoteColor === 'string' && isSafeCssColor(value.quoteColor)
    ? value.quoteColor.trim()
    : '';
  return {
    enabled: value.enabled !== false,
    quoteColor,
  };
}

/** Match complete same-line quotation pairs including delimiters across CJK and Western quotes. */
const QUOTE_PAIR_RE = /"[^"\r\n]+"|“[^”\r\n]+”|「[^」\r\n]+」|『[^』\r\n]+』|«[^»\r\n]+»|＂[^＂\r\n]+＂/g;

export function findQuoteRanges(text: string): [number, number][] {
  if (!text) return [];
  const ranges: [number, number][] = [];
  for (const match of text.matchAll(QUOTE_PAIR_RE)) {
    const start = match.index ?? 0;
    ranges.push([start, start + match[0].length]);
  }
  return ranges;
}

import type { Message } from './model.js';
import { messageText } from './message.js';

export const PROMPT_PREVIEW_LIMIT = 50;
export const RESPONSE_PREVIEW_LIMIT = 120;

export interface SessionTurnOutlineEntry {
  turn: number;
  /** Anchor message SQLite position (non-negative safe integer, used as DSH turnOutline seq). */
  seq: number;
  anchorMessageId: string;
  prompt: string;
  response: string;
}

export interface TurnOutlineRow {
  id: string;
  position: number;
  role: 'user' | 'assistant';
  text: string;
}

export function airpRowKey(messageId: string): string {
  return `airp:${messageId}`;
}

export function turnPreviewText(raw: string, limit: number): string {
  if (!raw) return '';
  const unread = raw.length > limit * 2;
  const chunk = unread ? raw.slice(0, limit * 2) : raw;
  const normalized = chunk.replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  if (normalized.length > limit - 1) return `${normalized.slice(0, limit - 1).trimEnd()}…`;
  return unread ? `${normalized}…` : normalized;
}

/**
 * Group canonical ordered messages into 1-based turns for native TurnNavigator:
 * - Each user message opens a new turn.
 * - Leading assistant message(s) before the first user message (e.g. character opening) form turn 1.
 * - Assistant messages attach their latest non-empty response preview to the current turn.
 */
export function buildTurnOutline(rows: readonly TurnOutlineRow[]): SessionTurnOutlineEntry[] {
  const entries: SessionTurnOutlineEntry[] = [];
  let current: SessionTurnOutlineEntry | null = null;
  for (const row of rows) {
    if (row.role === 'user') {
      current = {
        turn: entries.length + 1,
        seq: row.position,
        anchorMessageId: row.id,
        prompt: turnPreviewText(row.text, PROMPT_PREVIEW_LIMIT),
        response: '',
      };
      entries.push(current);
      continue;
    }
    const response = turnPreviewText(row.text, RESPONSE_PREVIEW_LIMIT);
    if (!current) {
      current = {
        turn: entries.length + 1,
        seq: row.position,
        anchorMessageId: row.id,
        prompt: '',
        response,
      };
      entries.push(current);
    } else if (response) {
      current.response = response;
    }
  }
  return entries;
}

export function buildTurnOutlineFromMessages(messages: readonly Message[]): SessionTurnOutlineEntry[] {
  return buildTurnOutline(
    messages.map(message => ({
      id: message.id,
      position: message.position,
      role: message.role,
      text: messageText(message),
    })),
  );
}

export function mergeTurnOutlineWithMessages(
  unloadedPrefix: readonly SessionTurnOutlineEntry[],
  messages: readonly Message[],
): SessionTurnOutlineEntry[] {
  if (!unloadedPrefix.length) return buildTurnOutlineFromMessages(messages);
  const entries: SessionTurnOutlineEntry[] = unloadedPrefix.map(entry => ({ ...entry }));
  let current: SessionTurnOutlineEntry | null = entries.at(-1) ?? null;
  for (const message of messages) {
    if (message.role === 'user') {
      current = {
        turn: entries.length + 1,
        seq: message.position,
        anchorMessageId: message.id,
        prompt: turnPreviewText(message.text, PROMPT_PREVIEW_LIMIT),
        response: '',
      };
      entries.push(current);
      continue;
    }
    const response = turnPreviewText(messageText(message), RESPONSE_PREVIEW_LIMIT);
    if (!current) {
      current = {
        turn: entries.length + 1,
        seq: message.position,
        anchorMessageId: message.id,
        prompt: '',
        response,
      };
      entries.push(current);
    } else if (response) {
      current.response = response;
    }
  }
  return entries;
}

/** Binary-search the canonical turn owning `position` (largest entry with seq <= position). */
export function turnForPosition(position: number, outline: readonly SessionTurnOutlineEntry[]): number | undefined {
  let low = 0;
  let high = outline.length;
  let found: number | undefined;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const entry = outline[mid]!;
    if (entry.seq <= position) {
      found = entry.turn;
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return found;
}

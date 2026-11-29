import { Lexer, type Token } from 'marked';

export interface MessagePart {
  kind: 'markdown' | 'html' | 'frame';
  text: string;
  offset: number;
}
const documentStart = /<!doctype\s+html\b|<html\b|<(?:head|body)\b/i;
function completeDocument(text: string): boolean {
  return /^\s*(?:<!doctype\s+html\b|<html\b|<(?:head|body)\b)/i.test(text) && /<\/(?:html|body)\s*>/i.test(text);
}
function containsMarkup(token: Token): boolean {
  if (token.type === 'html') return true;
  if ('tokens' in token && Array.isArray(token.tokens)) return token.tokens.some(containsMarkup);
  if ('items' in token && Array.isArray(token.items)) return token.items.some(containsMarkup);
  return false;
}
function documentTokens(tokens: Token[]): Token[] {
  const result: Token[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.type !== 'html' || !/^\s*(?:<!doctype\s+html\b|<html\b|<(?:head|body)\b)/i.test(token.raw)) {
      result.push(token);
      continue;
    }
    const end = /^\s*(?:<!doctype\s+html\b|<html\b)/i.test(token.raw) ? /<\/html\s*>/i : /<\/body\s*>/i;
    let final = index,
      raw = token.raw;
    while (!end.test(raw) && final + 1 < tokens.length) raw += tokens[++final].raw;
    // An unfinished document must retain Markdown's original boundaries.
    if (!end.test(raw)) {
      result.push(token);
      continue;
    }
    result.push({ ...token, raw, text: raw });
    index = final;
  }
  return result;
}
/** Parse fences through Markdown's grammar, never by matching a fixed fence length. */
export function splitMessageContent(text: string, streaming = false): MessagePart[] {
  const tokens = documentTokens(Lexer.lex(text, { gfm: true }));
  const parts: MessagePart[] = [];
  let offset = 0,
    previousHtml = false;
  for (const token of tokens) {
    let kind: MessagePart['kind'] = 'markdown',
      source = token.raw;
    if (
      token.type === 'code' &&
      /^(?:html|htm)?$/i.test(token.lang?.split(/\s/)[0] ?? '') &&
      completeDocument(token.text)
    ) {
      // A streaming fence must be closed before its JavaScript can execute.
      const opening = /^ {0,3}(`{3,}|~{3,})[^\n]*\n/.exec(token.raw);
      const closed =
        opening && new RegExp(`\\n {0,3}${opening[1][0]}{${opening[1].length},}[ \\t]*(?:\\n)?$`).test(token.raw);
      if (!streaming || closed) {
        kind = 'frame';
        source = token.text;
      }
    } else if (containsMarkup(token)) {
      kind = 'html';
      if (completeDocument(token.raw) || (!streaming && /<script\b/i.test(token.raw))) kind = 'frame';
    }
    if (streaming && kind === 'html' && documentStart.test(token.raw) && !completeDocument(token.raw))
      kind = 'markdown';
    const previous = parts.at(-1);
    if (
      token.type === 'html' &&
      previousHtml &&
      previous &&
      !completeDocument(previous.text) &&
      !completeDocument(source)
    ) {
      previous.text += source;
      if (kind === 'frame') previous.kind = 'frame';
    } else if (token.type === 'space' && previous && (previous.kind !== 'frame' || previousHtml))
      previous.text += source;
    else if (previous?.kind === kind && kind !== 'frame') previous.text += source;
    else if (source.trim()) parts.push({ kind, text: source, offset });
    if (token.type !== 'space') previousHtml = token.type === 'html';
    offset += token.raw.length;
  }
  return parts;
}

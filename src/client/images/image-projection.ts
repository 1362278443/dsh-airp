import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment';
import type { AssistantBlock } from '@deepseek-ai/dsh-client-ui-conversation/client';
import { Lexer, type Token } from 'marked';
import { validateIllustrationSlot, type IllustrationSlot } from '../../shared/images/index.js';
import { splitMessageContent } from '../chat/message-parts.js';
import type { ImageMessageTarget, ImageSlotTarget, ImageSlotSnapshot } from './image-controller.js';

export interface LocalIllustrationBlock {
  type: 'airp-illustration';
  target: ImageSlotTarget;
  slot: IllustrationSlot;
}
export interface LocalPlanBlock {
  type: 'airp-image-plan';
  target: ImageMessageTarget;
  persistedError?: string;
}
const localBlocks = new WeakMap<object, LocalIllustrationBlock>();
const localPlanBlocks = new WeakMap<object, LocalPlanBlock>();
const ownedAttachments = new WeakMap<ImageAttachmentRef, ImageSlotTarget>();

export function illustrationSlots(value: unknown): IllustrationSlot[] {
  return Array.isArray(value) ? value.map(slot => validateIllustrationSlot(slot)) : [];
}
export function imageAttachmentTarget(attachment: ImageAttachmentRef): ImageSlotTarget | undefined {
  return ownedAttachments.get(attachment);
}
export function localIllustrationBlock(value: unknown): LocalIllustrationBlock | undefined {
  return typeof value === 'object' && value !== null ? localBlocks.get(value) : undefined;
}
export function localPlanBlock(value: unknown): LocalPlanBlock | undefined {
  return typeof value === 'object' && value !== null ? localPlanBlocks.get(value) : undefined;
}
export function planStatusBlock(target: ImageMessageTarget, persistedError?: string): AssistantBlock {
  const block: LocalPlanBlock = { type: 'airp-image-plan', target, persistedError };
  localPlanBlocks.set(block, block);
  return { kind: 'other', block };
}
export function runtimeIllustrations(snapshots: readonly ImageSlotSnapshot[], target: ImageMessageTarget, sessionRevision: number): IllustrationSlot[] | undefined {
  return snapshots.find(item => item.sessionId === target.sessionId && item.messageId === target.messageId && item.candidateId === target.candidateId && item.sessionRevision >= sessionRevision)?.slots;
}
export function illustrationBlock(slot: IllustrationSlot, target: ImageSlotTarget, missing: ReadonlySet<string>): AssistantBlock {
  const render = slot.renders.find(item => item.renderId === slot.currentRenderId);
  if (render && !missing.has(render.renderId) && render.mediaType !== undefined &&
    render.bytes !== undefined && render.width !== undefined && render.height !== undefined) {
    // The validated, persisted render ID is an opaque attachment identifier; the brand is type-only.
    const attachmentId = render.renderId as ImageAttachmentRef['attachmentId'];
    const attachment: ImageAttachmentRef = {
      attachmentId, mediaType: render.mediaType,
      bytes: render.bytes, width: render.width, height: render.height,
    };
    ownedAttachments.set(attachment, target);
    return { kind: 'image', attachment };
  }
  const block: LocalIllustrationBlock = { type: 'airp-illustration', target, slot };
  localBlocks.set(block, block);
  return { kind: 'other', block };
}

const htmlMarkup = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<\/?([A-Za-z][\w:-]*)(?:[^"'<>]|"[^"]*"|'[^']*')*>/g;
// Unknown wrappers are stripped by the rich renderer; native containers must stay intact.
const htmlContainers: Record<string, true> = {
  a: true, abbr: true, address: true, article: true, aside: true, audio: true, b: true, bdi: true, bdo: true,
  blockquote: true, body: true, button: true, canvas: true, caption: true, cite: true, code: true, colgroup: true,
  data: true, datalist: true, dd: true, del: true, details: true, dfn: true, dialog: true, div: true, dl: true, dt: true,
  em: true, fieldset: true, figcaption: true, figure: true, footer: true, form: true,
  h1: true, h2: true, h3: true, h4: true, h5: true, h6: true, head: true, header: true, hgroup: true, html: true,
  i: true, iframe: true, ins: true, kbd: true, label: true, legend: true, li: true, main: true, map: true, mark: true,
  math: true, menu: true, meter: true, nav: true, noembed: true, noframes: true, noscript: true, object: true,
  ol: true, optgroup: true, option: true, output: true, p: true, picture: true, pre: true, progress: true,
  q: true, rp: true, rt: true, ruby: true, s: true, samp: true, script: true, search: true, section: true, select: true,
  slot: true, small: true, span: true, strong: true, style: true, sub: true, summary: true, sup: true, svg: true,
  table: true, tbody: true, td: true, template: true, textarea: true, tfoot: true, th: true, thead: true,
  time: true, title: true, tr: true, u: true, ul: true, var: true, video: true, xmp: true,
};
const rawTextContainers: Record<string, true> = {
  script: true, style: true, textarea: true, title: true, iframe: true, xmp: true, noembed: true, noframes: true,
};

function safeContentBoundaries(text: string): number[] {
  const parts = splitMessageContent(text);
  const frames: Array<{ start: number; end: number }> = [];
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]!;
    if (part.kind === 'frame') frames.push({ start: part.offset, end: parts[index + 1]?.offset ?? text.length });
  }
  const containers: string[] = [];
  function visitMarkup(token: Token): void {
    if (token.type === 'html') {
      for (const match of token.raw.matchAll(htmlMarkup)) {
        const name = match[1]?.toLowerCase();
        if (!name) continue;
        const closing = match[0].startsWith('</');
        const rawText = containers.at(-1);
        if (rawText && rawTextContainers[rawText] === true && !(closing && name === rawText)) continue;
        if (closing) {
          const opened = containers.lastIndexOf(name);
          if (opened >= 0) containers.length = opened;
        } else if (htmlContainers[name] === true && !(/\/>$/.test(match[0]) && (name === 'svg' || name === 'math'))) {
          containers.push(name);
        }
      }
    } else {
      if ('tokens' in token && Array.isArray(token.tokens)) for (const child of token.tokens) visitMarkup(child);
      if ('items' in token && Array.isArray(token.items)) for (const child of token.items) visitMarkup(child);
      if (token.type === 'table') {
        for (const cell of token.header) for (const child of cell.tokens) visitMarkup(child);
        for (const row of token.rows) for (const cell of row) for (const child of cell.tokens) visitMarkup(child);
      }
    }
  }
  const boundaries: number[] = [];
  const hasCarriageReturns = text.includes('\r');
  let offset = 0, sourceOffset = 0, frameIndex = 0;
  for (const token of Lexer.lex(text, { gfm: true })) {
    offset += token.raw.length;
    if (hasCarriageReturns) {
      // Marked normalizes CRLF; translate token ends back into the untouched source.
      for (let remaining = token.raw.length; remaining > 0; remaining--) {
        if (text[sourceOffset] === '\r' && text[sourceOffset + 1] === '\n') sourceOffset++;
        sourceOffset++;
      }
    } else sourceOffset = offset;
    visitMarkup(token);
    let frameEnded = false;
    while (frames[frameIndex] && offset >= frames[frameIndex]!.end) {
      frameEnded = offset === frames[frameIndex]!.end;
      frameIndex++;
    }
    const frame = frames[frameIndex];
    if (!containers.length && (token.type !== 'space' || frameEnded) && !(frame && offset > frame.start && offset < frame.end))
      boundaries.push(sourceOffset);
  }
  return boundaries;
}

/** Keep physical paragraph anchors, inserting only between intact Markdown and native HTML blocks. */
export function projectIllustrations(
  text: string, slots: readonly IllustrationSlot[], target: ImageMessageTarget,
  missing: ReadonlySet<string> = new Set(),
): AssistantBlock[] {
  if (!slots.length) return [{ kind: 'text', text }];
  const image = (slot: IllustrationSlot) => illustrationBlock(slot, { ...target, slotId: slot.id }, missing);
  const paragraphs: Array<{ text: string; end: number; visibleText?: string }> = [];
  let physicalOffset = 0;
  const physical = text.split(/(\r?\n[\t ]*\r?\n(?:[\t ]*\r?\n)*)/);
  for (let index = 0; index < physical.length; index += 2) {
    const paragraph = physical[index]!;
    if (paragraph.trim()) paragraphs.push({ text: paragraph, end: physicalOffset + paragraph.length });
    physicalOffset += paragraph.length + (physical[index + 1]?.length ?? 0);
  }
  const boundaries = safeContentBoundaries(text);
  const groups = new Map<number, IllustrationSlot[]>();
  for (const slot of slots) {
    const anchor = slot.anchorText.trim();
    const matches = anchor ? paragraphs.flatMap((paragraph, index) => {
      const matches = paragraph.text.includes(anchor) || (paragraph.text.includes('<') &&
        (paragraph.visibleText ??= paragraph.text.replace(htmlMarkup, '')).includes(anchor));
      return matches ? [index] : [];
    }) : [];
    const matched = matches.reduce((best, index) => best < 0 || Math.abs(index - slot.paragraphIndex) < Math.abs(best - slot.paragraphIndex) ? index : best, -1);
    const paragraph = paragraphs[matched >= 0 ? matched : slot.paragraphIndex];
    const end = paragraph ? boundaries.find(boundary => boundary >= paragraph.end) ?? text.length : text.length;
    const group = groups.get(end);
    if (group) group.push(slot); else groups.set(end, [slot]);
  }
  const blocks: AssistantBlock[] = [];
  let offset = 0;
  for (const [end, group] of [...groups].sort(([a], [b]) => a - b)) {
    if (end > offset) blocks.push({ kind: 'text', text: text.slice(offset, end) });
    for (const slot of group) blocks.push(image(slot));
    offset = end;
  }
  if (offset < text.length) blocks.push({ kind: 'text', text: text.slice(offset) });
  return blocks;
}

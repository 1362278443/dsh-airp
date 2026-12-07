import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment';
import type { AssistantBlock } from '@deepseek-ai/dsh-client-ui-conversation/client';
import { Lexer } from 'marked';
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

/** Keep physical paragraph anchors, but insert only at whole Markdown-token boundaries. */
export function projectIllustrations(
  text: string, slots: readonly IllustrationSlot[], target: ImageMessageTarget,
  missing: ReadonlySet<string> = new Set(),
): AssistantBlock[] {
  if (!slots.length) return [{ kind: 'text', text }];
  const image = (slot: IllustrationSlot) => illustrationBlock(slot, { ...target, slotId: slot.id }, missing);
  if (splitMessageContent(text).some(part => part.kind !== 'markdown')) {
    return [{ kind: 'text', text }, ...slots.map(image)];
  }
  const paragraphs: Array<{ text: string; end: number }> = [];
  let physicalOffset = 0;
  const physical = text.split(/(\r?\n[\t ]*\r?\n(?:[\t ]*\r?\n)*)/);
  for (let index = 0; index < physical.length; index += 2) {
    const paragraph = physical[index]!;
    if (paragraph.trim()) paragraphs.push({ text: paragraph, end: physicalOffset + paragraph.length });
    physicalOffset += paragraph.length + (physical[index + 1]?.length ?? 0);
  }
  const boundaries: number[] = [];
  let offset = 0;
  for (const token of Lexer.lex(text, { gfm: true })) {
    offset += token.raw.length;
    if (token.type !== 'space') boundaries.push(offset);
  }
  const groups = new Map<number, IllustrationSlot[]>();
  for (const slot of slots) {
    const anchor = slot.anchorText.trim();
    const matches = anchor ? paragraphs.flatMap((paragraph, index) => paragraph.text.includes(anchor) ? [index] : []) : [];
    const matched = matches.reduce((best, index) => best < 0 || Math.abs(index - slot.paragraphIndex) < Math.abs(best - slot.paragraphIndex) ? index : best, -1);
    const index = matched >= 0 ? matched : slot.paragraphIndex;
    const paragraph = paragraphs[index];
    const end = paragraph ? boundaries.find(boundary => boundary >= paragraph.end) ?? text.length : text.length;
    const group = groups.get(end);
    if (group) group.push(slot); else groups.set(end, [slot]);
  }
  const blocks: AssistantBlock[] = [];
  offset = 0;
  for (const [end, group] of [...groups].sort(([a], [b]) => a - b)) {
    if (end > offset) blocks.push({ kind: 'text', text: text.slice(offset, end) });
    for (const slot of group) blocks.push(image(slot));
    offset = end;
  }
  if (offset < text.length) blocks.push({ kind: 'text', text: text.slice(offset) });
  return blocks;
}

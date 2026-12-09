import type { GenerateOptions, ToolSchema } from '@deepseek-ai/dsh-llm';
import type { ImageAttachmentRef, SaveImageAttachment } from '@deepseek-ai/dsh-attachment';
import { ContractError } from '../../shared/core/model.js';
import { randomUUID } from 'node:crypto';
import type { JsonObject, ModelSelection } from '../../shared/core/model.js';
import type { ImageAuxiliaryPurpose } from '../../shared/core/protocol.js';
import {
  buildGenerateImageToolSchema, buildUpdateAppearanceToolSchema, validateGenerateImageArgs,
  validateUpdateAppearanceArgs, validateCharacterAppearanceFields,
} from '../../shared/images/index.js';
import type { CharacterAppearanceFields, CharAppearanceOp, GenerateImageArgs, ImageBackendKind } from '../../shared/images/index.js';

export type AuxiliaryStreamProgress =
  | { type: 'requesting'; round: number; maxRounds: number }
  | { type: 'reasoning-delta'; text: string }
  | { type: 'text-delta'; text: string }
  | { type: 'tool-call-start'; name?: string }
  | { type: 'tool-call-delta'; name?: string; text: string }
  | { type: 'tool-call-end'; name: string };

export interface AuxiliaryCompletionInput {
  selection: ModelSelection; sessionId: string; purpose?: ImageAuxiliaryPurpose; system?: string;
  messages: GenerateOptions['messages']; tools?: ToolSchema[]; signal: AbortSignal;
  onToolCall?: (name: string, args: unknown) => JsonObject | Promise<JsonObject>;
  onProgress?: (event: AuxiliaryStreamProgress) => void;
  planning?: { targetImageCount: number; submittedImageCount: () => number };
}
export type CompleteAuxiliary = (input: AuxiliaryCompletionInput) => Promise<string>;
export interface PlannerContext {
  sessionId: string;
  selection: ModelSelection;
  backend: ImageBackendKind;
  messages: GenerateOptions['messages'];
  text: string;
  targetImageCount: number;
  signal: AbortSignal;
}
export interface ImageAnchor { paragraphIndex: number; anchorText: string; sceneText?: string }
export class StreamingPlanner {
  constructor(private readonly completeAuxiliary: CompleteAuxiliary, private readonly saveAttachmentImage?: (input: SaveImageAttachment) => Promise<ImageAttachmentRef>) {}
  async planMessage(context: PlannerContext, onGenerateImage: (args: GenerateImageArgs, anchor: ImageAnchor) => JsonObject | Promise<JsonObject>, onAppearanceOp: (op: CharAppearanceOp) => JsonObject | Promise<JsonObject>, onProgress?: (event: AuxiliaryStreamProgress) => void): Promise<void> {
    const paragraphs = context.text.split(/\n\s*\n/).map(value => value.trim()).filter(Boolean);
    if (!paragraphs.length) throw new ContractError('目标剧情正文为空', 'empty-input');
    let submittedImageCount = 0;
    await this.completeAuxiliary({ selection: context.selection, sessionId: context.sessionId + ':' + randomUUID(), purpose: 'dsh-airp-image-plan', messages: context.messages, tools: [buildGenerateImageToolSchema(context.backend, 'background'), buildUpdateAppearanceToolSchema()], signal: context.signal, onProgress,
      planning: { targetImageCount: context.targetImageCount, submittedImageCount: () => submittedImageCount },
      onToolCall: async (name, value) => {
        context.signal.throwIfAborted();
        if (submittedImageCount >= context.targetImageCount) return { ok: false, error: '本次规划目标已经完成' };
        if (name === 'generate_image') {
          const args = validateGenerateImageArgs(value, context.backend, 'background');
          const index = Number(args.paragraph!.slice(1)) - 1;
          if (!paragraphs[index]) throw new ContractError('规划引用了不存在的段落');
          const result = await onGenerateImage(args, { paragraphIndex: index, anchorText: paragraphs[index].slice(-120), sceneText: paragraphs.slice(0, index + 1).join('\n\n') });
          if (result.ok === true) submittedImageCount++;
          return { ...result, submittedImageCount, targetImageCount: context.targetImageCount };
        }
        if (name === 'update_character_appearance') return onAppearanceOp({ ...validateUpdateAppearanceArgs(value), createdAt: Date.now() });
        throw new ContractError('未知的生图规划工具：' + name);
      },
    });
    context.signal.throwIfAborted();
    if (submittedImageCount !== context.targetImageCount) throw new ContractError(`后台规划未完成：已受理 ${submittedImageCount}/${context.targetImageCount} 张图片`, 'model-error');
  }
  async rewriteSlotPrompt(context: PlannerContext): Promise<GenerateImageArgs> {
    let result: GenerateImageArgs | undefined;
    await this.completeAuxiliary({ selection: context.selection, sessionId: context.sessionId + ':' + randomUUID(), purpose: 'dsh-airp-image-rewrite', messages: context.messages, tools: [buildGenerateImageToolSchema(context.backend, 'foreground')], signal: context.signal,
      onToolCall: (name, args): JsonObject => {
        if (name !== 'generate_image') return { ok: false, error: '未知的重写工具：' + name };
        if (result) return { ok: false, error: '本次重写提示词已经提交' };
        result = validateGenerateImageArgs(args, context.backend, 'foreground');
        return { ok: true };
      },
    });
    if (!result) throw new ContractError('模型没有返回重写提示词', 'model-error');
    return result;
  }
  async extractAppearanceFromReference(input: { sessionId: string; selection: ModelSelection; bytes: Uint8Array; mediaType: SaveImageAttachment['mediaType']; name: string; signal: AbortSignal }): Promise<CharacterAppearanceFields> {
    if (!this.saveAttachmentImage) throw new ContractError('DSH 图片附件服务不可用', 'model-unavailable');
    const attachment = await this.saveAttachmentImage({ data: input.bytes, mediaType: input.mediaType, name: input.name });
    let fields: CharacterAppearanceFields | undefined;
    const text = await this.completeAuxiliary({ selection: input.selection, sessionId: input.sessionId + ':' + randomUUID(), purpose: 'dsh-airp-image-appearance-extraction', system: 'Extract the character features visible in the reference image. Return a JSON object containing the observed fields fandom, sex, hair, eyes, skin, body, extra, and outfit, or submit those fields through update_character_appearance. Base each field on visible evidence.', messages: [{ role: 'user', content: [{ type: 'text', text: 'Extract appearance for ' + input.name }, { type: 'image', attachment }] }], tools: [buildUpdateAppearanceToolSchema()], signal: input.signal,
      onToolCall: (name, args): JsonObject => {
        if (name !== 'update_character_appearance') return { ok: false, error: '未知的外观提取工具：' + name };
        fields = validateUpdateAppearanceArgs(args).fields;
        return { ok: true };
      },
    });
    return fields ?? validateCharacterAppearanceFields(JSON.parse(text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, '')));
  }
}

import type { Context } from '@deepseek-ai/cordis';
import { VARIABLE_TOOL_NAMES } from '../../shared/variables/variables.js';
import type {} from '@deepseek-ai/dsh-agent-default-model';
import type {} from '@deepseek-ai/dsh-api-session-controller';
import { SessionId } from '@deepseek-ai/dsh-session';
import { SessionQueryError } from '@deepseek-ai/dsh-session-query';
import { BlockAssembler, ToolCallId, ReasoningEffortId, expandAssistantStream } from '@deepseek-ai/dsh-llm';
import type {
  GenerateOptions,
  LlmResolvedModelInfo,
  PreparedLlmCall,
  ToolSchema,
  ContentBlock,
} from '@deepseek-ai/dsh-llm';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import {
  createAssistantMessage,
  createSystemMessage,
  createUserMessage,
  createToolResultMessage,
  freezeMessage,
} from '@deepseek-ai/dsh-llm/message';
import type { Message as DshMessage } from '@deepseek-ai/dsh-llm/message';
import { ContractError, jsonObject, validateModelSelection } from '../../shared/core/model.js';
import type { ChatML, EffectiveCallConfig, GenerationFinish, JsonObject, ModelSelection } from '../../shared/core/model.js';
import { replayableText } from '../../shared/core/message.js';

import { asObject } from '../../shared/preset/spreset.js';
import type { SPresetPrepared } from '../../shared/preset/spreset.js';

import type { AuxiliaryCompletionInput } from '../images/planner.js';
/** SPreset final requests own their role order, boundaries and synthetic tool history. */
export function toSPresetMessages(
  request: JsonObject,
  selection: ModelSelection,
  history: JsonObject[] = [],
): DshMessage[] {
  if (!Array.isArray(request.messages)) throw new ContractError('SPreset 请求缺少 messages', 'invalid-preset');
  const replays = replayMessages(history, selection);
  return request.messages.map(raw => {
    const message = asObject(raw);
    const content: ContentBlock[] = [];
    if (typeof message.content === 'string') content.push({ type: 'text', text: message.content });
    else if (Array.isArray(message.content)) {
      for (const rawBlock of message.content) {
        const block = asObject(rawBlock);
        if ((block.type !== 'text' && block.type !== 'reasoning') || typeof block.text !== 'string')
          throw new ContractError('SPreset 消息包含不支持的正文类型', 'unsupported-content');
        content.push({ type: block.type, text: block.text });
      }
    } else if (message.content != null) throw new ContractError('SPreset 消息正文无效', 'invalid-preset');
    if (message.role === 'assistant') {
      if (message.tool_calls === undefined || (Array.isArray(message.tool_calls) && !message.tool_calls.length)) {
        const text = content
          .filter(block => block.type === 'text')
          .map(block => block.text)
          .join('');
        const suppliedReasoning =
          typeof message.reasoning_content === 'string'
            ? message.reasoning_content
            : content.some(block => block.type === 'reasoning')
              ? content
                  .filter(block => block.type === 'reasoning')
                  .map(block => block.text)
                  .join('')
              : undefined;
        const replay = replays.get(text);
        const reasoning =
          replay && Array.isArray(replay.content)
            ? replay.content
                .map(asObject)
                .filter(block => block.type === 'reasoning')
                .map(block => block.text)
                .join('')
            : '';
        if (replay && (suppliedReasoning === undefined || suppliedReasoning === reasoning)) {
          replays.delete(text);
          return freezeMessage(replay as unknown as DshMessage);
        }
      }
      if (typeof message.reasoning_content === 'string')
        content.unshift({ type: 'reasoning', text: message.reasoning_content });
      if (message.tool_calls !== undefined && !Array.isArray(message.tool_calls))
        throw new ContractError('SPreset tool_calls 必须为数组', 'invalid-preset');
      for (const rawCall of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
        const call = asObject(rawCall),
          fn = asObject(call.function);
        if (
          typeof call.id !== 'string' ||
          !call.id ||
          typeof fn.name !== 'string' ||
          !fn.name ||
          typeof fn.arguments !== 'string'
        )
          throw new ContractError('SPreset 工具历史需要 id、name 和 arguments', 'invalid-preset');
        content.push({ type: 'tool-call', id: ToolCallId(call.id), name: fn.name, arguments: fn.arguments });
      }
      return createAssistantMessage({ content, source: selection });
    }
    if (message.role === 'system')
      return createSystemMessage(
        content
          .map(block => {
            if (block.type !== 'text') throw new ContractError('SPreset system 消息只支持文本', 'unsupported-content');
            return block.text;
          })
          .join(''),
      );
    if (message.role === 'user') return createUserMessage({ content, source: { kind: 'user' } });
    if (message.role === 'tool') {
      if (typeof message.tool_call_id !== 'string' || !message.tool_call_id)
        throw new ContractError('SPreset 工具结果缺少 tool_call_id', 'invalid-preset');
      return createToolResultMessage({ callId: ToolCallId(message.tool_call_id), content, isError: false });
    }
    throw new ContractError('SPreset 请求角色无效', 'invalid-preset');
  });
}

function replayMessages(history: JsonObject[], selection: ModelSelection): Map<string, JsonObject | null> {
  const replays = new Map<string, JsonObject | null>();
  for (const raw of history) {
    const text = replayableText(raw),
      source = asObject(raw.source);
    if (text === null) continue;
    if (source.kind !== 'model' || source.provider !== selection.provider || source.model !== selection.model) continue;
    replays.set(text, replays.has(text) ? null : raw);
  }
  return replays;
}
function presetTools(request: JsonObject): ToolSchema[] {
  if (!Array.isArray(request.tools)) throw new ContractError('SPreset 请求缺少 tools', 'invalid-preset');
  return request.tools.map(raw => {
    const tool = asObject(raw),
      fn = asObject(tool.function);
    if (
      tool.type !== 'function' ||
      typeof fn.name !== 'string' ||
      !fn.name ||
      typeof fn.description !== 'string' ||
      !fn.parameters ||
      typeof fn.parameters !== 'object' ||
      Array.isArray(fn.parameters)
    )
      throw new ContractError('SPreset 工具 schema 无效', 'invalid-preset');
    return { name: fn.name, description: fn.description, parameters: fn.parameters };
  });
}

/** Merge owned text messages in place, including Luker's empty-message boundaries. */
function mergeTextMessages(messages: ChatML[]): void {
  let size = 0;
  for (const message of messages) {
    const previous = messages[size - 1];
    if (previous?.role === message.role && message.content) previous.content += `\n\n${message.content}`;
    else messages[size++] = message;
  }
  messages.length = size;
}

/** Text-only Luker strict_tools: one leading system, user first, merged alternating turns. */
export function toDshMessages(
  chatml: ChatML[],
  selection: ModelSelection,
  history: JsonObject[] = [],
  names: { user: string; character: string } = { user: 'User', character: 'Assistant' },
): DshMessage[] {
  const messages = chatml.map(message => {
    const name =
      message.role === 'system'
        ? message.name === 'example_user'
          ? names.user
          : message.name === 'example_assistant'
            ? names.character
            : ''
        : message.name;
    const content = name && !message.content.startsWith(`${name}: `) ? `${name}: ${message.content}` : message.content;
    return { role: message.role, content };
  });
  mergeTextMessages(messages);
  const placeholder = { role: 'user' as const, content: "Let's get started." };
  if (messages.length === 0) messages.push(placeholder);
  for (let index = 1; index < messages.length; index++)
    if (messages[index].role === 'system') messages[index].role = 'user';
  if (messages[0].role === 'system') {
    if (messages[1]?.role !== 'user') messages.splice(1, 0, placeholder);
  } else if (messages[0].role !== 'user') messages.unshift(placeholder);
  mergeTextMessages(messages);

  // Replay is only valid for a unique, unchanged message from this exact model.
  const replays = replayMessages(history, selection);
  return messages.map(message => {
    if (message.role === 'system') return createSystemMessage(message.content);
    const content = [{ type: 'text' as const, text: message.content }];
    if (message.role === 'user') return createUserMessage({ content, source: { kind: 'user' } });
    const raw = replays.get(message.content);
    if (raw) {
      replays.delete(message.content);
      return freezeMessage(raw as unknown as DshMessage);
    }
    return createAssistantMessage({ content, source: { provider: selection.provider, model: selection.model } });
  });
}
export interface BridgeCall {
  messages: DshMessage[];
  config: EffectiveCallConfig;
  tools?: ToolSchema[];
}
export interface ResolvedModelCall {
  prepared: PreparedLlmCall;
  selection: ModelSelection;
  budget: { contextTokens: number; outputTokens: number };
}
export interface BridgeResult {
  text: string;
  reasoning: string;
  rawReply: JsonObject;
  usage: JsonObject | null;
  finish: GenerationFinish;
}
export class ModelBridge {
  constructor(private readonly ctx: Context) {}
  async listAvailableModels(): Promise<Array<{ provider: string; model: string; label?: string }>> {
    const groups = await Promise.all(this.ctx.llm.listProviders().map(async provider =>
      (await this.ctx.llm.listModels(provider.id)).map(model => ({ provider: provider.id, model: model.id, label: model.name }))));
    return groups.flat();
  }
  async completeAuxiliary(input: AuxiliaryCompletionInput): Promise<string> {
    const planning = input.planning;
    if (planning) input.signal.throwIfAborted();
    const info = await this.ctx.llm.resolveModelInfo(input.selection.provider, input.selection.model, input.signal);
    const effort = input.selection.reasoningEffort;
    const supportsEffort = effort !== undefined && info.reasoning?.efforts.some(value => value.id === effort);
    const maxRounds = planning ? 8 : 1;
    let messages = input.messages;
    let text = '';
    for (let round = 1; round <= maxRounds; round++) {
      const assembler = planning ? new BlockAssembler() : undefined;
      const completedCalls = new Set<string>();
      const closedBlocks = planning ? new Set<number>() : undefined;
      const openToolCalls = planning ? new Set<number>() : undefined;
      const toolNames = new Map<number, string>();
      const toolResults: DshMessage[] = [];
      const requestController = planning ? new AbortController() : undefined;
      const signal = requestController ? AbortSignal.any([input.signal, requestController.signal]) : input.signal;
      let quotaStop: DOMException | undefined;
      let finished = false;
      input.onProgress?.({ type: 'requesting', round, maxRounds });
      try {
        if (planning) input.signal.throwIfAborted();
        for await (const chunk of this.ctx.llm.stream({
          provider: input.selection.provider, model: input.selection.model,
          sessionId: SessionId('dsh-airp-image-planner:' + input.sessionId), purpose: input.purpose ?? 'dsh-airp-image-plan',
          ...(input.system ? { system: input.system } : {}), messages, tools: input.tools, signal,
          ...(supportsEffort ? { reasoningEffort: ReasoningEffortId(effort!) } : {}),
        })) {
          if (planning) input.signal.throwIfAborted();
          if (chunk.type === 'block-end' && closedBlocks?.has(chunk.index)) continue;
          assembler?.push(chunk);
          if (chunk.type === 'block-end') {
            closedBlocks?.add(chunk.index);
            openToolCalls?.delete(chunk.index);
          }
          if (chunk.type === 'reasoning-delta') input.onProgress?.({ type: 'reasoning-delta', text: chunk.text });
          else if (chunk.type === 'text-delta') {
            text += chunk.text;
            input.onProgress?.({ type: 'text-delta', text: chunk.text });
          } else if (chunk.type === 'block-start' && chunk.blockType === 'tool-call') {
            if (!closedBlocks?.has(chunk.index)) openToolCalls?.add(chunk.index);
            toolNames.delete(chunk.index);
            input.onProgress?.({ type: 'tool-call-start' });
          } else if (chunk.type === 'tool-call-delta') {
            if (!closedBlocks?.has(chunk.index)) openToolCalls?.add(chunk.index);
            if (chunk.name) toolNames.set(chunk.index, chunk.name);
            input.onProgress?.({ type: 'tool-call-delta', name: chunk.name ?? toolNames.get(chunk.index), text: chunk.argumentsDelta });
          } else if (chunk.type === 'block-end' && chunk.block.type === 'tool-call' && !completedCalls.has(chunk.block.id)) {
            completedCalls.add(chunk.block.id);
            toolNames.delete(chunk.index);
            input.onProgress?.({ type: 'tool-call-end', name: chunk.block.name });
            if (!planning) {
              await input.onToolCall?.(chunk.block.name, JSON.parse(chunk.block.arguments));
              continue;
            }
            let args: unknown;
            let result: JsonObject | undefined;
            try {
              args = JSON.parse(chunk.block.arguments);
            } catch (error) {
              if (!(error instanceof SyntaxError)) throw error;
              result = { ok: false, error: { code: 'invalid-request', message: error.message } };
            }
            if (result === undefined) {
              if (!input.onToolCall) throw new ContractError('规划工具处理器不可用', 'model-error');
              try {
                result = await input.onToolCall(chunk.block.name, args);
              } catch (error) {
                if (!(error instanceof ContractError) || error.code !== 'invalid-request') throw error;
                result = { ok: false, error: { code: error.code, message: error.message } };
              }
            }
            input.signal.throwIfAborted();
            if (planning.submittedImageCount() >= planning.targetImageCount) {
              quotaStop = new DOMException('图片提交目标已完成', 'AbortError');
              requestController!.abort(quotaStop);
              break;
            }
            toolResults.push(createToolResultMessage({
              callId: chunk.block.id,
              content: [{ type: 'text', text: JSON.stringify(result) }],
              isError: result.ok === false,
            }));
          } else if (chunk.type === 'finish') {
            finished = true;
            if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted')
              throw new ContractError(chunk.reason.failure.message, chunk.reason.kind === 'aborted' ? 'cancelled' : 'model-error');
            if (planning && chunk.reason.kind === 'max-tokens')
              throw new ContractError(`图片规划输出被截断：已受理 ${planning.submittedImageCount()}/${planning.targetImageCount} 张图片`, 'model-error');
          }
        }
      } catch (error) {
        if (planning) input.signal.throwIfAborted();
        // Closing the iterator may reject after our request-only abort. Other cleanup failures remain failures.
        if (!(quotaStop && (error === quotaStop || (error instanceof Error && error.name === 'AbortError')))) throw error;
      }
      if (planning) input.signal.throwIfAborted();
      if (quotaStop || !planning) return text;
      if (!finished || openToolCalls!.size)
        throw new ContractError(`图片规划流未完整结束：已受理 ${planning.submittedImageCount()}/${planning.targetImageCount} 张图片`, 'model-error');
      if (round === maxRounds) break;
      messages = [
        ...messages,
        assembler!.message({ provider: input.selection.provider, model: input.selection.model, replayState: assembler!.replayState }),
        ...toolResults,
      ];
      if (!completedCalls.size) messages.push(createUserMessage({
        content: [{ type: 'text', text: `已受理 ${planning.submittedImageCount()}/${planning.targetImageCount} 张图片，请按预设完成剩余配图。` }],
        source: { kind: 'user' },
      }));
    }
    throw new ContractError(`图片规划未完成：${maxRounds} 轮后已受理 ${planning!.submittedImageCount()}/${planning!.targetImageCount} 张图片`, 'model-error');
  }
  defaultSelection(): ModelSelection {
    try {
      return validateModelSelection(this.ctx.agentDefaultModel.currentSelection());
    } catch {
      throw new ContractError('请在 DSH 中选择模型', 'model-unavailable');
    }
  }
  async validate(selection: ModelSelection, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    validateModelSelection(selection);
    return this.ctx.llm.resolveModelInfo(selection.provider, selection.model, signal);
  }
  async resolve(sessionId: string, signal: AbortSignal): Promise<ResolvedModelCall> {
    let selection: ModelSelection | undefined;
    try {
      using observation = await this.ctx.sessionQuery.observeSession(SessionId(sessionId), {
        signal,
        projectionMode: 'all',
      });
      const projection = observation.projections?.values.modelSelection;
      if (!projection) throw new ContractError('DSH 会话模型信息不可用', 'model-unavailable');
      if (projection.next) selection = validateModelSelection(projection.next);
    } catch (error) {
      if (!(error instanceof SessionQueryError) || error.code !== 'SESSION_QUERY_SESSION_NOT_FOUND') throw error;
    }
    selection ??= this.defaultSelection();
    const maxTokens = this.ctx.agents.get(SessionId(sessionId))?.options.maxTokens;
    const prepared = await this.ctx.llm.prepareCall(
      {
        provider: selection.provider,
        model: selection.model,
        ...(selection.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: ReasoningEffortId(selection.reasoningEffort) }),
        ...(maxTokens === undefined ? {} : { maxTokens }),
      },
      signal,
    );
    const contextTokens = prepared.context?.contextWindow;
    if (contextTokens === undefined)
      throw new ContractError('DSH 模型未提供上下文预算，请检查 DSH 模型设置', 'model-unavailable');
    // An omitted cap leaves output length to the provider; do not invent a request limit.
    const outputTokens = prepared.config.maxTokens ?? 0;
    return { prepared, selection, budget: { contextTokens, outputTokens } };
  }
  prepare(
    resolved: ResolvedModelCall,
    chatml: ChatML[],
    inputTokens: number,
    history: JsonObject[] = [],
    names: { user: string; character: string } = { user: 'User', character: 'Assistant' },
    spreset?: SPresetPrepared,
  ): BridgeCall {
    const { prepared, selection, budget } = resolved;
    if (inputTokens + budget.outputTokens > budget.contextTokens)
      throw new ContractError('固定提示词超过上下文预算', 'context-overflow');
    return {
      messages: spreset
        ? toSPresetMessages(
            spreset.request,
            { ...selection, reasoningEffort: prepared.config.reasoningEffort },
            history,
          )
        : toDshMessages(chatml, selection, history, names),
      ...(spreset ? { tools: presetTools(spreset.request) } : {}),
      config: {
        provider: prepared.config.provider,
        model: prepared.config.model,
        ...(prepared.config.reasoningEffort === undefined ? {} : { reasoningEffort: prepared.config.reasoningEffort }),
        ...(prepared.config.temperature === undefined ? {} : { temperature: prepared.config.temperature }),
        maxTokens: prepared.config.maxTokens,
        stop: prepared.config.stop ? [...prepared.config.stop] : [],
        contextTokens: budget.contextTokens,
        unsupported: spreset?.unsupported ?? [],
      },
    };
  }
  forward(
    call: BridgeCall,
    native: GenerateOptions,
    firstMessages?: GenerateOptions['messages'],
    nativeMessageIds: string[] = [],
  ): GenerateOptions {
    if (
      native.provider !== call.config.provider ||
      native.model !== call.config.model ||
      native.maxTokens !== call.config.maxTokens ||
      native.reasoningEffort !== call.config.reasoningEffort
    )
      throw new ContractError('原生模型配置在编译后变化，请重新提交', 'model-unavailable');
    // The frozen native trajectory is audit history, not this compiled request.
    // Re-enter the public stream waterfall with an identity-guarded clone.
    const { system: _system, toolHistory, tools: nativeTools, ...options } = native;
    const connected = new Set(nativeTools?.map(tool => tool.name));
    const isVariableTool = (name: string) => VARIABLE_TOOL_NAMES.some(variableName => variableName === name) || name === 'generate_image' || name === 'update_character_appearance';
    const tools = [
      ...(call.tools ?? []).filter(tool => !isVariableTool(tool.name) && connected.has(tool.name)),
      ...(nativeTools ?? []).filter(tool => isVariableTool(tool.name)),
    ];
    // The native suffix contains this turn's actual assistant/tool results and admitted input.
    const boundary = new Set(nativeMessageIds);
    const messages =
      firstMessages === undefined
        ? call.messages
        : [
            ...firstMessages,
            ...native.messages.filter(
              message =>
                (message.id === undefined || !boundary.has(message.id)) &&
                !(message.role === 'user' && message.source?.kind === 'dsh-airp-projection'),
            ),
          ];
    return {
      ...options,
      messages,
      tools,
      ...(firstMessages === undefined || toolHistory === undefined ? {} : { toolHistory }),
    };
  }
  /** Only explicit complete tool blocks qualify; interrupted deltas are diagnostic. */
  bodyBlocks(event: SessionEvent<'assistant/message' | 'assistant/attempt'>): ContentBlock[] {
    if (event.type === 'assistant/message') return [...event.data.message.content];
    const partial = new Map<number, ContentBlock>();
    for (const { chunk } of expandAssistantStream(event.data.stream)) {
      if (chunk.type === 'text-delta') {
        const previous = partial.get(chunk.index);
        partial.set(chunk.index, { type: 'text', text: (previous?.type === 'text' ? previous.text : '') + chunk.text });
      } else if (chunk.type === 'block-end' && (chunk.block.type === 'text' || chunk.block.type === 'tool-call'))
        partial.set(chunk.index, chunk.block);
    }
    return [...partial.entries()].sort(([a], [b]) => a - b).map(([, block]) => block);
  }
  result(event: SessionEvent<'assistant/message' | 'assistant/attempt'>, bodyText?: string): BridgeResult {
    const assembler = new BlockAssembler();
    let finished = false;
    for (const { chunk } of expandAssistantStream(event.data.stream)) {
      assembler.push(chunk);
      if (chunk.type === 'finish') finished = true;
    }
    if (!finished) throw new ContractError('原生模型流缺少 finish', 'model-error');
    const finish = assembler.finish;
    if (finish.kind === 'error' || finish.kind === 'aborted') {
      const code = finish.failure.code;
      const category =
        finish.kind === 'aborted'
          ? 'cancelled'
          : /AUTH|CREDENTIAL|API_KEY/.test(code)
            ? 'authentication-required'
            : /QUOTA|BALANCE|CREDIT/.test(code)
              ? 'quota-exceeded'
              : 'model-error';
      throw new ContractError(`${code}: ${finish.failure.message}`, category);
    }
    if (event.type !== 'assistant/message' || event.data.interrupted)
      throw new ContractError('原生助手消息未成功结算', 'model-error');
    const raw = event.data.message;
    const text =
      bodyText ??
      raw.content
        .filter(block => block.type === 'text')
        .map(block => block.text)
        .join('');
    const reasoning = raw.content
      .filter(block => block.type === 'reasoning')
      .map(block => block.text)
      .join('');
    if (bodyText === undefined && !text.trim()) throw new ContractError('模型返回空正文', 'model-error');
    return {
      text,
      reasoning,
      rawReply: jsonObject(JSON.parse(JSON.stringify(raw))),
      usage: event.data.usage ? jsonObject(JSON.parse(JSON.stringify(event.data.usage))) : null,
      finish: { kind: finish.kind, detail: jsonObject(JSON.parse(JSON.stringify(finish))) },
    };
  }
}

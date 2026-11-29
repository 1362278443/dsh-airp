import { ContractError, jsonObject } from '../../shared/core/model.js';
import type { EvaluationStamp, JsonObject, JsonValue } from '../../shared/core/model.js';
import type { CompileInput, CompileResult } from '../../shared/core/compat.js';
import { resourceVariablesFromAsset } from '../../shared/core/message-runtime.js';
import { createScriptContext } from '../variables/script-context.js';
import { asObject, spresetSettings, spresetBodyToolNames } from '../../shared/preset/spreset.js';
import { buildTemplateSnapshot } from '../runtime/template-pipeline.js';
import { SPresetRuntime } from './spreset-runtime.js';

export function validateSPresetRequest(request: JsonObject, model: string, source: string): void {
  if (request.model !== model || request.stream !== true || request.chat_completion_source !== source)
    throw new ContractError('SPreset 最终请求处理不能改变模型、来源或 stream', 'invalid-preset');
  if (!Array.isArray(request.messages) || !Array.isArray(request.tools))
    throw new ContractError('SPreset 请求 messages / tools 必须为数组', 'invalid-preset');
  for (const value of request.messages) {
    const m = asObject(value);
    if (
      !['system', 'user', 'assistant', 'tool'].includes(String(m.role)) ||
      (m.content != null && typeof m.content !== 'string' && !Array.isArray(m.content))
    )
      throw new ContractError('SPreset 请求消息格式无效', 'invalid-preset');
  }
}

export interface SPresetRequestHelpers {
  substituteParams?: (
    text: string,
    state: { values: JsonObject; mvu?: JsonObject },
    globals: JsonObject,
  ) => string;
}

const DYNAMIC_WI_SYNTAX =
  /<%|(?:\{\{(?:(?:get|format)_(?:message|chat|character|preset|global)_variable(?:_quoted)?|getvar|getglobalvar|setvar|addvar|incvar|decvar|random|roll|pick)::)/i;

export async function prepareSPresetRequest(
  input: CompileInput,
  compiled: CompileResult,
  stamp: EvaluationStamp,
  countText: (text: string) => number,
  helpers?: SPresetRequestHelpers,
): Promise<CompileResult> {
  const settings = spresetSettings(input.preset.data);
  if (!settings) return compiled;
  const bodyNames = spresetBodyToolNames(input.preset.data);
  const messages =
    input.action !== 'normal' && input.messages.at(-1)?.role === 'assistant'
      ? input.messages.slice(0, -1)
      : input.messages;
  const metadata = structuredClone(input.metadata.legacy);
  const snapshot: JsonObject = {
    context: {
      chatId: input.sessionId,
      chatMetadata: metadata,
      chatCompletionSettings: input.preset.data,
      name1: input.persona?.name ?? 'User',
      name2: input.character.name,
      chat: messages.map(m => ({
        mes: m.text,
        name: m.speaker,
        is_user: m.role === 'user',
        is_system: m.role === 'system',
        extra: m.legacyExtra,
      })),
    },
  };
  const activatedWorldInfo: JsonObject[] = compiled.activatedWorldInfo
    .filter(entry => entry.activated === true)
    .map(entry => {
      const rawContent = typeof entry.rawContent === 'string' ? entry.rawContent : '';
      const renderedContent = typeof entry.content === 'string' ? entry.content : '';
      return {
        uid: entry.uid ?? null,
        world: entry.world ?? '',
        comment: String(entry.comment ?? ''),
        content: rawContent && DYNAMIC_WI_SYNTAX.test(rawContent) ? rawContent : renderedContent || rawContent,
        constant: Boolean(entry.constant),
        position: Number(entry.position ?? 0),
        depth: Number(entry.depth ?? 4),
        order: Number(entry.order ?? 100),
        role: Number(entry.role ?? 0),
      };
    });
  const templateSnapshot = buildTemplateSnapshot(
    {
      character: input.character,
      persona: input.persona,
      preset: input.preset,
      worldbooks: input.worldbooks,
      settings: input.settings,
    },
    input,
  );
  const variableInput = createScriptContext({
    sessionId: input.sessionId,
    sessionRevision: input.sessionRevision,
    globalsRevision: input.globalsRevision,
    messageRevisions: input.messageRevisions as Record<string, number> | undefined,
    state: {
      values: compiled.nextState.values,
      ...(compiled.nextState.mvu === undefined ? {} : { mvu: compiled.nextState.mvu }),
    },
    globals: compiled.nextGlobals,
    configuration: input.variableConfiguration,
    messages: input.messages,
    templateState: compiled.templateState,
    targetMessageId: input.targetMessageId,
    targetCandidateId: input.targetCandidateId,
    resourceVariables: {
      character: resourceVariablesFromAsset(input.character),
      preset: resourceVariablesFromAsset(input.preset),
    },
    actor: 'user',
  });
  const runtime = new SPresetRuntime(snapshot, stamp.nowMs, {
    stamp,
    variables: variableInput,
    activatedWorldInfo,
    templateSnapshot,
    ...(helpers?.substituteParams ? { substituteParams: helpers.substituteParams } : {}),
  });
  try {
  const orders = Array.isArray(input.preset.data.prompt_order) ? input.preset.data.prompt_order.map(asObject) : [];
  const order =
    input.preset.bindings.selectedOrder === null
      ? (orders.find(o => Number(o.character_id) === 100001) ?? orders[0])
      : orders[input.preset.bindings.selectedOrder];
  const active = new Set(
    (Array.isArray(order?.order) ? order.order.map(asObject) : [])
      .filter(row => row.enabled)
      .map(row => row.identifier),
  );
  const tools: JsonObject[] = [];
  const bindings = asObject(settings.ToolBindings);
  for (const identifier of active) {
    const binding = asObject(bindings[String(identifier)]);
    if (!binding.enabled || !binding.valid) continue;
    if (typeof binding.code !== 'string') throw new ContractError('SPreset 工具定义缺少 code', 'invalid-preset');
    const tool = asObject((await runtime.run(binding.code, {}, '工具定义', true)).value);
    if (
      typeof tool.name !== 'string' ||
      !tool.name.trim() ||
      typeof tool.description !== 'string' ||
      !tool.parameters ||
      Array.isArray(tool.parameters) ||
      typeof tool.parameters !== 'object'
    )
      throw new ContractError('SPreset 工具定义需要 name、description、parameters', 'invalid-preset');
    if (!tools.some(t => asObject(t.function).name === tool.name))
      tools.push({
        type: 'function',
        function: { name: tool.name, description: tool.description, parameters: tool.parameters },
      });
  }
  const model = input.model?.model ?? '';
  const source = input.model?.provider ?? '';
  let request: JsonObject = {
    messages: compiled.chatml.map(m => ({ ...m })),
    tools,
    model,
    stream: true,
    chat_completion_source: source,
  };
  const processor = asObject(settings.FinalRequestProcessing);
  if (!processor.enabled && !tools.length && !asObject(settings.ForcedPostProcessing).enabled && !bodyNames.length)
    return compiled;
  let returnedSnapshot = snapshot;
  if (processor.enabled) {
    if (typeof processor.script !== 'string' || !processor.script.trim())
      throw new ContractError('SPreset 最终请求处理脚本为空', 'invalid-preset');
    const output = await runtime.run(
      processor.script,
      { request, provider: { model, source, adapter: 'openai' }, model, source, stream: true, preview: false },
      '最终请求处理',
    );
    request = jsonObject(output.value ?? asObject(output.args).request);
    returnedSnapshot = asObject(output.snapshot);
  }
  validateSPresetRequest(request, model, source);
  for (const name of bodyNames)
    if (!(request.tools as JsonObject[]).some(tool => asObject(tool.function).name === name))
      throw new ContractError(`SPreset 正文工具 ${name} 未声明在当前预设请求中`, 'invalid-preset');
  const unsupported = new Set<string>();
  for (const key of Object.keys(request))
    if (!['messages', 'tools', 'model', 'stream', 'chat_completion_source'].includes(key)) unsupported.add(key);
  const visit = (value: JsonValue): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (['signature', 'thoughtSignature', 'extra_content'].includes(key)) unsupported.add(key);
      visit(child);
    }
  };
  visit(request.messages);
  const promptTokens = countText(JSON.stringify(request.messages)) + countText(JSON.stringify(request.tools)) + 3;
  if (promptTokens + input.budget.outputTokens > input.budget.contextTokens)
    throw new ContractError('SPreset 最终请求超过上下文预算', 'context-overflow');
  const context = asObject(returnedSnapshot.context);
  const returnedChat = Array.isArray(context.chat) ? context.chat.map(asObject) : [];
  const variables = runtime.variableSnapshot();
  const nextState = {
    ...compiled.nextState,
    values: variables.state.values,
    ...(variables.state.mvu === undefined ? {} : { mvu: variables.state.mvu }),
  };
  if (variables.state.mvu === undefined) delete nextState.mvu;
  return {
    ...compiled,
    nextState,
    nextGlobals: variables.globals,
    templateState: variables.runtime,
    variableSuccessCount: variables.runtime.storyWrites,
    ...(variables.resourceWrites?.length
      ? {
          resourceWrites: variables.resourceWrites,
          resourceSuccessCount: variables.resourceSuccessCount ?? 0,
        }
      : {}),
    spreset: {
      request,
      metadata: asObject(context.chatMetadata),
      messageExtras: messages.map((m, index) => ({ id: m.id, extra: asObject(returnedChat[index]?.extra) })),
      unsupported: [...unsupported],
    },
    warnings: [...compiled.warnings, ...[...unsupported].map(key => `DSH 当前模型接口不能透传 SPreset 字段：${key}`)],
    tokenCounts: {
      ...compiled.tokenCounts,
      prompt: promptTokens,
      remaining: input.budget.contextTokens - input.budget.outputTokens - promptTokens,
      tools: countText(JSON.stringify(request.tools)),
    },
  };
  } finally {
    runtime.dispose();
  }
}

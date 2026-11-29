import type { StreamChunk } from '@deepseek-ai/dsh-llm';
import { ContractError, jsonValue } from '../../shared/core/model.js';
import type { EvaluationStamp, JsonValue } from '../../shared/core/model.js';
import { asObject, spresetSettings, spresetBodyToolNames } from '../../shared/preset/spreset.js';
import type { SPresetOutputInput, SPresetOutputResult, SPresetToolCall } from '../../shared/preset/spreset.js';
import { SPresetRuntime } from './spreset-runtime.js';

function outputText(value: JsonValue | undefined): string {
  if (typeof value === 'string') return value;
  const result = asObject(value);
  const key = ['output', 'emit', 'text', 'content'].find(key => Object.hasOwn(result, key));
  if (!key) throw new ContractError('SPreset 输出脚本缺少 output', 'invalid-preset');
  return result[key] == null ? '' : String(result[key]);
}
function parseArguments(text: string): JsonValue {
  if (!text.trim()) return '';
  try {
    return jsonValue(JSON.parse(text));
  } catch {
    if (/^[[{"]/.test(text.trim())) throw new ContractError('SPreset 工具参数 JSON 不完整', 'model-error');
    return text;
  }
}
function argumentText(value: JsonValue): string {
  if (typeof value === 'string') return value;
  const object = asObject(value),
    keys = Object.keys(object);
  if (keys.length === 1) {
    const only = object[keys[0]];
    if (typeof only === 'string') return only;
    if (['text', 'content', 'message', 'response', 'output', 'answer'].includes(keys[0])) return JSON.stringify(only);
  }
  return JSON.stringify(value);
}

export async function processSPresetOutput(
  input: SPresetOutputInput,
  stamp: EvaluationStamp,
): Promise<SPresetOutputResult> {
  const settings = asObject(spresetSettings(input.preset.data)?.OutputPreprocessing);
  const names = spresetBodyToolNames(input.preset.data);
  const tools = input.tools.filter(call => names.includes(call.name));
  if (input.final && tools.length) {
    // Tool text is a normal chunk; buffered processors release it on the next,
    // empty final call, matching SPreset's streaming session contract.
    const step = await processSPresetOutput({ ...input, final: false }, stamp);
    const eofInput: SPresetOutputInput = {
      ...input,
      chunk: '',
      tools: [],
      session: step.session,
      ...(input.variableContext && step.variables
        ? {
            variableContext: {
              ...input.variableContext,
              state: step.variables.state,
              globals: step.variables.globals,
              runtime: step.variables.runtime,
              sessionRevision: step.variables.sessionRevision,
              globalsRevision: step.variables.globalsRevision,
              ...(step.variables.messageRevisions ? { messageRevisions: step.variables.messageRevisions } : {}),
              ...(step.variables.resourceVariables ? { resourceVariables: step.variables.resourceVariables } : {}),
              ...(step.variables.resourceWrites ? { resourceWrites: step.variables.resourceWrites } : {}),
              ...(step.variables.resourceSuccessCount !== undefined
                ? { resourceSuccessCount: step.variables.resourceSuccessCount }
                : {}),
            },
          }
        : {}),
    };
    const eof = await processSPresetOutput(eofInput, stamp);
    const variables = eof.variables ?? step.variables;
    return { emitted: step.emitted + eof.emitted, session: eof.session, ...(variables ? { variables } : {}) };
  }
  const runtime = new SPresetRuntime({ context: {} }, stamp.nowMs, {
    stamp,
    ...(input.variableContext ? { variables: input.variableContext } : {}),
  });
  try {
  let incoming = names.length ? '' : input.chunk;
  if (tools.length) {
    const formatter = asObject(settings.toolCallFormatter);
    const calls = tools.map(call => ({ ...call, arguments: parseArguments(call.arguments), signature: '' }));
    const defaultText = calls.map(call => argumentText(call.arguments)).join('\n');
    const formatted = formatter.enabled
      ? (
          await runtime.run(
            String(formatter.script ?? ''),
            {
              calls,
              defaultText,
              stream: input.stream,
              final: true,
              channel: 'main',
              provider: { model: input.model?.model ?? '', source: input.model?.provider ?? '', adapter: 'openai' },
            },
            '工具调用格式化',
          )
        ).value
      : defaultText;
    const toolText = outputText(formatted);
    incoming += toolText;
  }
  const raw = input.session.raw + incoming;
  if (!settings.enabled) {
    const variables = tools.length && input.variableContext ? runtime.variableSnapshot() : undefined;
    return {
      emitted: incoming,
      session: { ...input.session, raw, output: input.session.output + incoming },
      ...(variables ? { variables } : {}),
    };
  }
  const result = await runtime.run(
    String(settings.script ?? ''),
    {
      buffer: input.session.hold + incoming,
      chunk: incoming,
      hold: input.session.hold,
      output: input.session.output,
      raw,
      final: input.final,
      stream: input.stream,
      state: input.session.state,
      channel: 'main',
    },
    '输出预处理',
  );
  let emitted = outputText(result.value);
  const output = asObject(result.value);
  let hold = String(output.hold ?? '');
  if (input.final && hold) {
    emitted += hold;
    hold = '';
  }
  const state = output.state !== undefined ? output.state : (asObject(result.args).state ?? input.session.state);
  const variables = input.variableContext ? runtime.variableSnapshot() : undefined;
  return {
    emitted,
    session: { raw, output: input.session.output + emitted, hold, state },
    ...(variables ? { variables } : {}),
  };
  } finally {
    runtime.dispose();
  }
}

/** Observe diagnostics beside the raw native stream; protocol blocks remain untouched. */
export async function* consumeSPresetStream(
  stream: AsyncIterable<StreamChunk>,
  signal: AbortSignal,
  record: (calls: SPresetToolCall[]) => unknown,
): AsyncGenerator<StreamChunk> {
  const calls = new Map<number, SPresetToolCall>();
  try {
    for await (const chunk of stream) {
      signal.throwIfAborted();
      if (chunk.type === 'tool-call-delta') {
        const previous = calls.get(chunk.index);
        calls.set(chunk.index, {
          id: chunk.id,
          name: chunk.name ?? previous?.name ?? '',
          arguments: (previous?.arguments ?? '') + chunk.argumentsDelta,
        });
      } else if (chunk.type === 'block-end' && chunk.block.type === 'tool-call') {
        calls.set(chunk.index, { id: chunk.block.id, name: chunk.block.name, arguments: chunk.block.arguments });
      }
      yield chunk;
    }
  } finally {
    record([...calls.values()]);
  }
}

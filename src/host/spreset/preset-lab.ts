import { Script } from 'node:vm';
import { jsonObject } from '../../shared/core/model.js';
import type { Asset, EvaluationStamp, JsonObject, JsonValue } from '../../shared/core/model.js';
import type { PresetLabInput, PresetLabResult } from '../../shared/preset/preset-lab.js';
import type { SPresetOutputSession, SPresetToolCall } from '../../shared/preset/spreset.js';
import { asObject } from '../../shared/preset/spreset.js';
import { SPresetRuntime } from './spreset-runtime.js';
import { processSPresetOutput } from './spreset-output.js';
import { validateSPresetRequest } from './spreset-request.js';
import { createScriptContext } from '../variables/script-context.js';
import type { ScriptVariableInput } from '../../shared/variables/script-variable-context.js';

function checkFunction(source: string) {
  let clean = source.trim().replace(/;+\s*$/, '');
  if (!clean) throw new Error('脚本不能为空');
  new Script(`const processor = (${clean}\n);`);
  // Compile only. Do not evaluate the expression or invoke user code here.
  // Parentheses around an entire expression are harmless. Compilation decides
  // whether removing one pair still leaves a complete expression, without eval.
  while (clean.startsWith('(') && clean.endsWith(')')) {
    const inner = clean.slice(1, -1).trim();
    try {
      new Script(`const processor = ${inner}\n;`);
      clean = inner;
    } catch {
      break;
    }
  }
  // Let the JS compiler parse parameter defaults, including regexes and nested
  // functions. Neither compilation probe evaluates the supplied expression.
  let callable = false;
  if (/^(?:async\s+)?function\b/.test(clean)) {
    const declaration = clean.replace(/^((?:async\s+)?function\s*\*?\s*)(?=\()/, '$1 __presetCheck');
    try {
      new Script(declaration);
      callable = true;
    } catch {
      /* A call suffix is not a declaration. */
    }
  } else {
    for (let index = clean.indexOf('=>'); index >= 0; index = clean.indexOf('=>', index + 2)) {
      try {
        new Script(`const processor = (${clean.slice(0, index)}=>{});`);
        callable = true;
        break;
      } catch {
        /* Not the outer arrow. */
      }
    }
  }
  if (!callable) throw new Error('脚本必须是函数表达式');
}
function labVariables(sample: JsonObject): ScriptVariableInput | undefined {
  const raw = sample.variables;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const values = raw.values && typeof raw.values === 'object' && !Array.isArray(raw.values) ? raw.values : undefined;
  const stateObj = raw.state && typeof raw.state === 'object' && !Array.isArray(raw.state) ? raw.state : undefined;
  const state = stateObj
    ? { values: asObject(stateObj.values), ...(stateObj.mvu === undefined ? {} : { mvu: asObject(stateObj.mvu) }) }
    : values
      ? { values: asObject(values), ...(raw.mvu === undefined ? {} : { mvu: asObject(raw.mvu) }) }
      : { values: {} };
  const globals = raw.globals && typeof raw.globals === 'object' && !Array.isArray(raw.globals) ? raw.globals : {};
  const resourceVariables =
    raw.resourceVariables && typeof raw.resourceVariables === 'object' && !Array.isArray(raw.resourceVariables)
      ? {
          preset: {
            id: (asObject(raw.resourceVariables.preset).id as string | null | undefined) ?? null,
            revision: Number(asObject(raw.resourceVariables.preset).revision ?? 1),
            contentHash: String(asObject(raw.resourceVariables.preset).contentHash ?? ''),
            values: asObject(asObject(raw.resourceVariables.preset).values),
          },
          character: {
            id: (asObject(raw.resourceVariables.character).id as string | null | undefined) ?? null,
            revision: Number(asObject(raw.resourceVariables.character).revision ?? 1),
            contentHash: String(asObject(raw.resourceVariables.character).contentHash ?? ''),
            values: asObject(asObject(raw.resourceVariables.character).values),
          },
        }
      : undefined;
  return createScriptContext({
    state,
    globals,
    ...(resourceVariables ? { resourceVariables } : {}),
    dryRun: false,
  });
}
async function validateTool(source: string, stamp: EvaluationStamp): Promise<JsonValue> {
  const runtime = new SPresetRuntime(
    { context: { chat: [], chatMetadata: {}, chatCompletionSettings: {}, chatId: 'preview' } },
    stamp.nowMs,
    { stamp },
  );
  try {
    const result = await runtime.run(
      `const tool = (function(){\n${source}\n})();
 if (!tool || typeof tool !== 'object' || typeof tool.name !== 'string' || !tool.name.trim() || typeof tool.description !== 'string' || !tool.parameters || typeof tool.parameters !== 'object' || Array.isArray(tool.parameters) || typeof tool.action !== 'function') throw new Error('工具定义需要 name、description、parameters 和 action 函数');
 return {name:tool.name,description:tool.description,parameters:tool.parameters};`,
      {},
      '工具定义校验',
      true,
    );
    return jsonObject(result.value);
  } finally {
    runtime.dispose();
  }
}
function previewPreset(settings: JsonObject): Asset {
  return {
    id: crypto.randomUUID(),
    kind: 'preset',
    name: '编辑样例',
    revision: 1,
    image: null,
    contentHash: '',
    data: { extensions: { SPreset: { OutputPreprocessing: settings } } },
    bindings: {
      primaryWorldbookId: null,
      auxiliaryWorldbookIds: [],
      personaWorldbookId: null,
      selectedOrder: null,
      unresolved: [],
    },
  };
}
export async function runPresetLab(input: PresetLabInput, stamp: EvaluationStamp): Promise<PresetLabResult> {
  try {
    if (input.kind === 'tool') return { valid: true, value: await validateTool(input.source, stamp) };
    checkFunction(input.source);
    if (!input.preview) return { valid: true };
    if (input.kind === 'request') {
      const sample = input.input,
        request = jsonObject({
          model: '',
          stream: true,
          chat_completion_source: '',
          ...jsonObject(sample.request ?? sample),
        });
      const model = String(request.model),
        source = String(request.chat_completion_source);
      const context: JsonObject = {
        chat: [],
        chatMetadata: {},
        chatCompletionSettings: {},
        chatId: 'preview',
        ...asObject(sample.context),
      };
      const variables = labVariables(sample);
      const activatedWorldInfo = Array.isArray(sample.activatedWorldInfo)
        ? sample.activatedWorldInfo.map(asObject)
        : undefined;
      const templateSnapshot =
        sample.templateSnapshot && typeof sample.templateSnapshot === 'object' && !Array.isArray(sample.templateSnapshot)
          ? sample.templateSnapshot
          : {
              char: String(context.name2 ?? ''),
              user: String(context.name1 ?? 'User'),
              chat: Array.isArray(context.chat) ? context.chat : [],
              worldInfo: [],
            };
      const runtime = new SPresetRuntime({ context }, stamp.nowMs, {
        stamp,
        ...(variables ? { variables } : {}),
        ...(activatedWorldInfo ? { activatedWorldInfo } : {}),
        templateSnapshot,
      });
      try {
        const result = await runtime.run(
          input.source,
          { request, model, source, provider: { adapter: 'openai', model, source }, stream: true, preview: true },
          '最终请求预览',
        );
        const value = jsonObject(result.value ?? asObject(result.args).request);
        validateSPresetRequest(value, model, source);
        return { valid: true, value };
      } finally {
        runtime.dispose();
      }
    }
    const preset = previewPreset({
      enabled: true,
      script: input.kind === 'output' ? input.source : '({buffer})=>buffer',
      consumeToolCalls: input.kind === 'formatter',
      toolCallFormatter: { enabled: input.kind === 'formatter', script: input.source },
    });
    let variables = labVariables(input.input);
    const nextContext = (stepVariables: ReturnType<typeof labVariables>, output: Awaited<ReturnType<typeof processSPresetOutput>>['variables']) =>
      stepVariables && output
        ? {
            ...stepVariables,
            state: output.state,
            globals: output.globals,
            runtime: output.runtime,
            sessionRevision: output.sessionRevision,
            globalsRevision: output.globalsRevision,
            ...(output.messageRevisions ? { messageRevisions: output.messageRevisions } : {}),
            ...(output.resourceVariables ? { resourceVariables: output.resourceVariables } : {}),
            ...(output.resourceWrites ? { resourceWrites: output.resourceWrites } : {}),
            ...(output.resourceSuccessCount !== undefined ? { resourceSuccessCount: output.resourceSuccessCount } : {}),
          }
        : stepVariables;
    let session: SPresetOutputSession = { raw: '', output: '', hold: '', state: {} };
    if (input.kind === 'output') {
      const chunks = input.input.chunks ?? [String(input.input.text ?? '')];
      if (!Array.isArray(chunks) || chunks.some(chunk => typeof chunk !== 'string'))
        throw new Error('chunks 必须是字符串数组');
      for (const chunk of chunks) {
        const step = await processSPresetOutput(
          {
            preset,
            chunk: chunk as string,
            final: false,
            stream: true,
            session,
            tools: [],
            ...(variables ? { variableContext: variables } : {}),
          },
          stamp,
        );
        session = step.session;
        variables = nextContext(variables, step.variables);
      }
      session = (
        await processSPresetOutput(
          {
            preset,
            chunk: '',
            final: true,
            stream: true,
            session,
            tools: [],
            ...(variables ? { variableContext: variables } : {}),
          },
          stamp,
        )
      ).session;
    } else {
      if (!Array.isArray(input.input.calls)) throw new Error('calls 必须是工具调用数组');
      const tools: SPresetToolCall[] = input.input.calls.map(value => {
        const call = asObject(value),
          fn = asObject(call.function),
          name = call.name ?? fn.name,
          args = call.arguments ?? fn.arguments ?? {};
        if (typeof name !== 'string' || !name.trim()) throw new Error('工具调用缺少名称');
        return {
          id: String(call.id ?? crypto.randomUUID()),
          name,
          arguments: typeof args === 'string' ? args : JSON.stringify(args),
        };
      });
      asObject(asObject(asObject(preset.data.extensions).SPreset).OutputPreprocessing).bodyToolNames = [
        ...new Set(tools.map(tool => tool.name)),
      ];
      session = (
        await processSPresetOutput(
          {
            preset,
            chunk: '',
            final: true,
            stream: true,
            session,
            tools,
            ...(variables ? { variableContext: variables } : {}),
          },
          stamp,
        )
      ).session;
    }
    return { valid: true, value: { ...session } };
  } catch (error) {
    return { valid: false, error: error instanceof Error ? error.message : String(error) };
  }
}

import { evaluateMvu } from '../variables/mvu-rules.js';
import { executeVariableRequest, validateNativeVariables } from '../variables/rule-runtime.js';
import { parseMvuCommands } from '../variables/mvu-commands.js';
import { compileVariableDefinition } from '../variables/schema.js';
import { parentPort } from 'node:worker_threads';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { ContractError } from '../../shared/core/model.js';
import type { JsonObject } from '../../shared/core/model.js';
import { validateWorkerRequest } from '../../shared/core/compat.js';
import type { WorkerResponse } from '../../shared/core/compat.js';
import { compilePrompt, processMessage, renderMessages } from '../../compat/luker/compiler.js';
import { selectDisplayRegex } from '../../shared/core/regex-selection.js';
import { createEvaluationEnv, evaluateMacros, forkEnvironment } from '../../compat/luker/macros.js';
import { processSPresetOutput } from '../spreset/spreset-output.js';
import { prepareSPresetRequest } from '../spreset/spreset-request.js';
import { initializeTokenizer, countTextTokens } from '../../compat/luker/tokenizer.js';
import { runPresetLab } from '../spreset/preset-lab.js';
import { configureTemplateEnvironment, templateVariableContext } from './template-runtime.js';
import {
  prepareTemplateCompile,
  processTemplateMessage,
  renderTemplateDisplay,
  resolveTemplateInitialVariables,
} from './template-pipeline.js';

const port = parentPort;
if (!port) throw new Error('AIRP compatibility engine requires a worker parent');
// Packaged and direct-source worker URLs are independent of the process cwd.
const tokenizerUrl = new URL(
  import.meta.url.endsWith('.ts') ? '../../assets/tokenizers/deepseek.json' : '../assets/tokenizers/deepseek.json',
  import.meta.url,
);
let tokenizerReady: Promise<void> | undefined;
function ensureTokenizer(): Promise<void> {
  return (tokenizerReady ??= readFile(fileURLToPath(tokenizerUrl))
    .then(bytes =>
      initializeTokenizer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer),
    )
    .catch(error => {
      tokenizerReady = undefined;
      if (error instanceof ContractError) throw error;
      throw new ContractError(
        `DeepSeek tokenizer 无法读取：${error instanceof Error ? error.message : String(error)}`,
        'tokenizer-unavailable',
      );
    }));
}

let queue = Promise.resolve();
port.on('message', (wire: unknown) => {
  queue = queue.then(async () => {
    const id = wire && typeof wire === 'object' && 'id' in wire && typeof wire.id === 'string' ? wire.id : '';
    let response: WorkerResponse;
    try {
      const request = validateWorkerRequest(wire);
      if (request.op === 'variables') {
        port.postMessage({ id: request.id, ok: true, value: executeVariableRequest(request.input, request.stamp) });
        return;
      }
      if (request.op === 'mvu') {
        const value =
          request.input.action === 'commands'
            ? {
                ok: true as const,
                state: request.input.state,
                events: [],
                successCount: 0,
                errors: [],
                commands: parseMvuCommands(request.input.text ?? ''),
              }
            : evaluateMvu(request.input, request.stamp);
        if (value.ok && request.input.nativeSchema) {
          const checked = validateNativeVariables({
            definition: compileVariableDefinition({
              formatVersion: 1,
              schema: request.input.nativeSchema,
              mvu: request.input.compatibility,
              ...(request.input.nativeRulesSource ? { rulesSource: request.input.nativeRulesSource } : {}),
            }),
            state: value.state,
            stamp: request.stamp,
          });
          if (!checked.ok) {
            port.postMessage({ id: request.id, ok: true, value: checked });
            return;
          }
          value.state = checked.state;
        }
        port.postMessage({ id: request.id, ok: true, value });
        return;
      }
      if (request.op === 'initialization') {
        const env = createEvaluationEnv(request.stamp, { values: {}, worldInfoTiming: {} }, request.input.globals);
        const context = {
          resources: request.input.resources,
          messages: [],
          view: { isMobile: false, firstDisplayedMessageId: null, inputText: '' },
          warnings: [],
          sessionId: '',
          metadata: request.input.metadata,
        };
        port.postMessage({
          id: request.id,
          ok: true,
          value: resolveTemplateInitialVariables(request.input, env, text => evaluateMacros(text, context, env)),
        });
        return;
      }
      if (request.op === 'lab') {
        port.postMessage({ id: request.id, ok: true, value: await runPresetLab(request.input, request.stamp) });
        return;
      }
      if (request.op === 'process') {
        const value = await processTemplateMessage(request.input, request.stamp, (prepared, env) =>
          processMessage(prepared, env),
        );
        response = { id: request.id, ok: true, value };
      } else if (request.op === 'display') {
        const env = createEvaluationEnv(request.stamp, request.input.state, request.input.globals);
        const regex = selectDisplayRegex(request.input);
        if (Array.isArray(regex) && regex.some(Boolean)) {
          const variables = templateVariableContext(
            env,
            request.input.variableConfiguration,
            request.input.variableMessages ?? request.input.messages,
            'user',
          );
          variables.dryRun = true;
          variables.freezeSnapshots = true;
          configureTemplateEnvironment(env, variables);
        }
        const messages = await renderMessages(request.input, env, regex);
        const value = renderTemplateDisplay(request.input, request.stamp, messages);
        response = { id: request.id, ok: true, value };
      } else {
        await ensureTokenizer();
        if (request.op === 'warmTokenizer') {
          port.postMessage({ id: request.id, ok: true, value: null });
          return;
        }
        if (request.op === 'output') {
          port.postMessage({ id: request.id, ok: true, value: await processSPresetOutput(request.input, request.stamp) });
          return;
        }
        const prepared = prepareTemplateCompile(request.input, request.stamp);
        const env = createEvaluationEnv(request.stamp, prepared.input.state, prepared.input.globals);
        const variables = templateVariableContext(
          env,
          prepared.input.variableConfiguration,
          prepared.input.messages,
          'user',
          prepared.input.templateState,
        );
        variables.targetMessageId = prepared.input.targetMessageId;
        variables.targetCandidateId = prepared.input.targetCandidateId;
        variables.freezeSnapshots = true;
        configureTemplateEnvironment(env, variables);
        const compiled = await compilePrompt(prepared.input, env, prepared.renderTemplate);
        compiled.warnings.push(...prepared.warnings);
        const substituteParams = (
          text: string,
          state: { values: JsonObject; mvu?: JsonObject },
          globals: JsonObject,
        ): string => {
          const working = forkEnvironment(env);
          working.state = {
            ...working.state,
            values: structuredClone(state.values),
            ...(state.mvu === undefined ? {} : { mvu: structuredClone(state.mvu) }),
          };
          if (state.mvu === undefined) delete working.state.mvu;
          working.globals = structuredClone(globals);
          if (working.templateContext) {
            working.templateContext.runtime.cache = structuredClone(working.state.values);
            if (working.state.mvu === undefined) delete working.templateContext.runtime.cacheMvu;
            else working.templateContext.runtime.cacheMvu = structuredClone(working.state.mvu);
            working.bindVariables?.(working);
          }
          return evaluateMacros(
            text,
            {
              resources: {
                character: prepared.input.character,
                persona: prepared.input.persona,
                preset: prepared.input.preset,
                worldbooks: prepared.input.worldbooks,
                settings: prepared.input.settings,
              },
              messages: prepared.input.messages,
              metadata: prepared.input.metadata,
              view: prepared.input.view,
              sessionId: prepared.input.sessionId,
              action: prepared.input.action,
              warnings: [],
            },
            working,
          );
        };
        response = {
          id: request.id,
          ok: true,
          value: await prepareSPresetRequest(prepared.input, compiled, request.stamp, countTextTokens, {
            substituteParams,
          }),
        };
      }
    } catch (error) {
      response = {
        id,
        ok: false,
        error: {
          code: error instanceof ContractError ? error.code : 'worker-error',
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
    port.postMessage(response);
  });
});

import { compileFunction, createContext, Script } from 'node:vm';
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import type { Context } from 'node:vm';
import { validateVariableRuntimeState } from '../../shared/core/model.js';
import type { EvaluationStamp, JsonObject, JsonValue, VariableRuntimeState } from '../../shared/core/model.js';
import {
  validateVariableOperation,
  validateVariableValues,
  validateVariableWorkerResult,
} from '../../shared/variables/variables.js';
import type {
  ItemEvaluation,
  VariableActor,
  VariableDiagnostic,
  VariableOperation,
  VariableValuesEvaluation,
  VariableWorkerInput,
  VariableWorkerResult,
} from '../../shared/variables/variables.js';
import { compileVariableDefinition, VariableEvaluationError } from './schema.js';
import type { PreparedDefinition } from './schema.js';
import { evaluateMvu } from './mvu-rules.js';
import { applyOperation, assertModelPermission, assertModelReplacement } from './machine.js';
import { parseVariablePath } from '../../shared/variables/variable-path.js';
import { variableStampScript } from './clock.js';

declare const __AIRP_VARIABLE_REALM__: string;
export interface VariableItemInput {
  definition: PreparedDefinition;
  state: VariableRuntimeState;
  actor: VariableActor;
  operation: VariableOperation;
  index?: number;
  stamp?: EvaluationStamp;
}
export interface VariableInitializationInput {
  definition: PreparedDefinition;
  state: VariableRuntimeState;
  stamp?: EvaluationStamp;
}
export interface VariableReplacementInput extends VariableInitializationInput {
  actor: VariableActor;
  replacement: JsonObject;
  mvu?: VariableRuntimeState['mvu'];
}
/** The rule function's global lexical environment has no access to evaluator internals. */
export function variableRuleScript(source: string): Script {
  // Parse as a function body first: source cannot close the wrapper and execute early.
  compileFunction(source, ['z', 'registerVariableRules', 'registerMvuSchema'], { filename: 'variable-rules.js' });
  return new Script(`globalThis.__rule = function(z, registerVariableRules, registerMvuSchema) {\n${source}\n};`, {
    filename: 'variable-rules.js',
    lineOffset: -1,
  });
}
/** Embeddable bootstrap for synchronous variable functions in the template VM. */
let fallbackVariableRealm: string | undefined;
export function variableRealmBootstrap(): string {
  if (typeof __AIRP_VARIABLE_REALM__ === 'string') return __AIRP_VARIABLE_REALM__;
  fallbackVariableRealm ??= buildSync({
    entryPoints: [fileURLToPath(new URL('./realm-entry.ts', import.meta.url))],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'AIRPVariableRealm',
    platform: 'browser',
    target: 'es2024',
  }).outputFiles[0].text;
  return fallbackVariableRealm;
}
// Only errors from host validation/compilation or our own timeout wrapper reach here.
function failure(error: unknown, stage: 'script' | 'operation', source = ''): VariableDiagnostic {
  if (error instanceof VariableEvaluationError) return error.diagnostic;
  const message = error instanceof Error ? error.message : String(error);
  const stack = error && typeof error === 'object' && 'stack' in error ? String(error.stack) : '';
  const match = stack.match(/variable-rules\.js:(\d+)(?::(\d+))?/);
  return {
    code: stage === 'script' ? 'rule' : 'operation',
    stage,
    reason: message,
    ...(stage === 'script'
      ? {
          line: match ? Number(match[1]) : Math.max(1, source.split('\n').length),
          ...(match?.[2] ? { column: Number(match[2]) } : {}),
        }
      : {}),
  };
}
function runTimed(script: Script, context: Context, sourceLines: number): unknown {
  try {
    return script.runInContext(context, { timeout: 1000 });
  } catch {
    // A thrown VM value is never inspected in the host, including its stack or coercion hooks.
    throw new VariableEvaluationError({
      code: 'rule',
      stage: 'script',
      reason: 'Variable rule execution timed out or VM execution was interrupted',
      line: sourceLines,
    });
  }
}
function run(
  input: VariableInitializationInput | VariableItemInput | VariableReplacementInput,
  action: 'initialize' | 'item' | 'replace',
): VariableWorkerResult {
  const item = action === 'item';
  const source = input.definition.definition.rulesSource;
  const sourceLines = Math.max(1, (source ?? '').split('\n').length);
  let stage: 'script' | 'operation' = 'operation';
  try {
    // Validate before serialization: JSON.stringify must never coerce NaN, Date or holes.
    const state = validateVariableRuntimeState(input.state);
    if (item) validateVariableOperation((input as VariableItemInput).operation);
    if (action === 'replace') {
      const replacement = input as VariableReplacementInput;
      validateVariableRuntimeState({
        values: replacement.replacement,
        ...(replacement.mvu === undefined ? {} : { mvu: replacement.mvu }),
      });
    }
    stage = 'script';
    const context = createContext(Object.create(null), {
      codeGeneration: { strings: false, wasm: false },
      microtaskMode: 'afterEvaluate',
    });
    if (input.stamp) runTimed(variableStampScript(input.stamp), context, sourceLines);
    if (source?.trim()) runTimed(variableRuleScript(source), context, sourceLines);
    const payload = JSON.stringify(JSON.stringify({ ...input, state }));
    const script = `(() => {
      const ruleSource = globalThis.__rule; delete globalThis.__rule;
      ${variableRealmBootstrap()}
      const input = JSON.parse(${payload});
      const module = { exports: {} };
      ((module, exports, require) => { ${input.definition.validatorSource}\n })(module, module.exports, AIRPVariableRealm.validatorHelper);
      const evaluator = AIRPVariableRealm.createEvaluator(input.definition, module.exports, ruleSource);
      try { return AIRPVariableRealm.serializeVariableResult(evaluator.${item ? 'evaluateItem(input)' : action === 'replace' ? 'replace(input)' : 'initialize(input.state)'}); }
      catch { return AIRPVariableRealm.serializeVariableResult({ ok: false, error: { code: 'rule', stage: 'script', reason: 'Rule evaluation could not produce a JSON result', line: ${sourceLines}${item ? ', index: input.index ?? 0, path: input.operation.path' : ''} } }); }
    })()`;
    const serialized = runTimed(new Script(script, { filename: 'variable-runtime.js' }), context, sourceLines);
    if (typeof serialized !== 'string') throw new Error('Variable VM did not return serialized JSON');
    return validateVariableWorkerResult(JSON.parse(serialized));
  } catch (error) {
    const diagnostic = failure(error, stage, source);
    if (item)
      return {
        ok: false,
        error: {
          ...diagnostic,
          index: (input as VariableItemInput).index ?? 0,
          path: (input as VariableItemInput).operation.path,
        },
      };
    return { ok: false, error: diagnostic };
  }
}
function runWithMvu(
  input: VariableInitializationInput | VariableItemInput | VariableReplacementInput,
  action: 'initialize' | 'item' | 'replace',
): VariableWorkerResult {
  const compatibility = input.definition.definition.mvu;
  if (!compatibility) return run(input, action);
  const item = action === 'item' ? (input as VariableItemInput) : undefined;
  const replacement = action === 'replace' ? (input as VariableReplacementInput) : undefined;
  let stage: 'operation' | 'permission' = 'operation';
  try {
    validateVariableRuntimeState(input.state);
    if (item) {
      validateVariableOperation(item.operation);
      if (item.actor === 'model') {
        stage = 'permission';
        assertModelPermission(item.state.values, item.definition.definition.schema, item.operation);
        stage = 'operation';
      }
    }
    if (replacement) {
      validateVariableValues(replacement.replacement);
      if (replacement.actor === 'model') {
        stage = 'permission';
        assertModelReplacement(
          replacement.state.values,
          replacement.definition.definition.schema,
          replacement.replacement,
        );
        stage = 'operation';
      }
    }
    const evaluated = evaluateMvu(
      {
        action,
        compatibility,
        state: input.state,
        ...(item ? { actor: item.actor, operation: item.operation, index: item.index } : {}),
        ...(replacement
          ? {
              actor: replacement.actor,
              replacement: replacement.replacement,
              ...(replacement.mvu !== undefined ? { mvu: replacement.mvu } : {}),
            }
          : {}),
      },
      input.stamp,
    );
    if (!evaluated.ok)
      return item
        ? { ok: false, error: { ...evaluated.error, index: item.index ?? 0, path: item.operation.path } }
        : evaluated;
    const checked = run({ definition: input.definition, state: evaluated.state, stamp: input.stamp }, 'initialize');
    if (!checked.ok)
      return item
        ? { ok: false, error: { ...checked.error, index: item.index ?? 0, path: item.operation.path } }
        : checked;
    if (!item) return { ok: true, state: checked.state };
    let value: JsonValue | undefined = checked.state.values;
    for (const key of parseVariablePath(item.operation.path))
      value = value && typeof value === 'object' && Object.hasOwn(value, key) ? (value as JsonObject)[key] : undefined;
    return {
      ok: true,
      state: checked.state,
      receipt: { index: item.index ?? 0, path: item.operation.path, ...(value === undefined ? {} : { value }) },
    };
  } catch (error) {
    const errorDetail = failure(error, 'operation');
    const diagnostic = stage === 'permission' ? { ...errorDetail, code: 'permission' as const, stage } : errorDetail;
    return item
      ? { ok: false, error: { ...diagnostic, index: item.index ?? 0, path: item.operation.path } }
      : { ok: false, error: diagnostic };
  }
}
export function evaluateVariableItem(input: VariableItemInput): ItemEvaluation {
  return runWithMvu(input, 'item') as ItemEvaluation;
}
export function testVariableRules(input: VariableInitializationInput): VariableValuesEvaluation {
  return runWithMvu(input, 'initialize') as VariableValuesEvaluation;
}
export function replaceVariableValues(input: VariableReplacementInput): VariableValuesEvaluation {
  return runWithMvu(input, 'replace') as VariableValuesEvaluation;
}
/** Compatibility adapters still finish at the native JSON/schema boundary. */
export function validateNativeVariables(input: VariableInitializationInput): VariableValuesEvaluation {
  return run(input, 'initialize') as VariableValuesEvaluation;
}
/** Exactly one operation per transport request: callers checkpoint success before sending another. */
export function executeVariableRequest(input: VariableWorkerInput, stamp?: EvaluationStamp): VariableWorkerResult {
  try {
    if (input.action === 'global-replace')
      return { ok: true, state: { ...input.state, values: validateVariableValues(input.replacement) } };
    if (input.action === 'global-item') {
      const values = applyOperation(input.state.values, input.operation);
      let value: JsonValue | undefined = values;
      for (const key of parseVariablePath(input.operation.path))
        value =
          value && typeof value === 'object' && Object.hasOwn(value, key) ? (value as JsonObject)[key] : undefined;
      return {
        ok: true,
        state: { ...input.state, values },
        receipt: { index: input.index ?? 0, path: input.operation.path, ...(value === undefined ? {} : { value }) },
      };
    }
    const definition = compileVariableDefinition(input.definition);
    return input.action === 'item'
      ? evaluateVariableItem({ ...input, definition, stamp })
      : input.action === 'replace'
        ? replaceVariableValues({ ...input, definition, stamp })
        : testVariableRules({ definition, state: input.state, stamp });
  } catch (error) {
    const diagnostic = failure(error, 'operation');
    if (input.action === 'item' || input.action === 'global-item')
      return { ok: false, error: { ...diagnostic, index: input.index ?? 0, path: input.operation.path } };
    return { ok: false, error: diagnostic };
  }
}

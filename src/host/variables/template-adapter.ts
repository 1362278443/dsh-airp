import { toMvuPacket, fromMvuPacket } from '../../shared/mvu/mvu-packet.js';
import { validateVariableValues, validateVariableOperation } from '../../shared/variables/variables.js';
import { MVU_METADATA_KEYS } from '../../shared/mvu/mvu-card.js';
import { applyOperation, assertModelReplacement } from './machine.js';
import { parseVariablePath, formatVariablePath } from '../../shared/variables/variable-path.js';
import type { TemplateVariableMessage, TemplateVariableContext, TemplateVariableState } from '../../shared/variables/script-variable-context.js';
import type { JsonObject, JsonValue, VariableRuntimeState } from '../../shared/core/model.js';
import type {
  VariableActor,
  VariableOperation,
  VariableValuesEvaluation,
  ItemEvaluation,
} from '../../shared/variables/variables.js';
import type { VariableTarget, VariableSource, OperationSuccess, OperationFailure } from '../../shared/variables/variables.js';

const ViewProxy = Proxy,
  viewHasOwn = Object.hasOwn,
  viewDefine = Object.defineProperty;
type Scope = 'global' | 'local' | 'message' | 'cache' | 'initial';
export interface TemplateOptions {
  scope?: Scope;
  inscope?: Scope;
  outscope?: Scope;
  index?: number | string;
  flags?: 'nx' | 'xx' | 'n' | 'nxs' | 'xxs';
  results?: 'old' | 'new' | 'fullcache';
  withMsg?: { role?: 'system' | 'user' | 'assistant' | 'any'; id?: number; swipe_id?: number };
  defaults?: JsonValue;
  clone?: boolean;
  merge?: boolean;
  dryRun?: boolean;
  noCache?: boolean;
  min?: number;
  max?: number;
}
export type TemplateOption = TemplateOptions | string | boolean;
export interface TemplateVariablesContext extends TemplateVariableContext {
  state: VariableRuntimeState;
  globals: JsonObject;
  clone<T>(value: T): T;
  evaluate(state: VariableRuntimeState, actor: VariableActor, operation: VariableOperation): ItemEvaluation;
  replace(
    state: VariableRuntimeState,
    actor: VariableActor,
    replacement: JsonObject,
    mvu?: VariableRuntimeState['mvu'],
  ): VariableValuesEvaluation;
}
export interface TemplateVariables {
  getvar(key: string | null, options?: TemplateOption): JsonValue | undefined;
  setvar(key: string | null, value: JsonValue | undefined, options?: TemplateOption): JsonValue | undefined;
  incvar(key: string, value?: number, options?: TemplateOption): JsonValue | undefined;
  decvar(key: string, value?: number, options?: TemplateOption): JsonValue | undefined;
  reloadCache(): JsonObject;
  reloadInitial(): JsonObject;
  snapshot(): { state: VariableRuntimeState; globals: JsonObject; runtime: TemplateVariableState };
  readTarget(target: VariableTarget): { state: VariableRuntimeState; source: VariableSource };
  updateTarget(target: VariableTarget, operations: VariableOperation[]): { succeeded: OperationSuccess[]; failed: OperationFailure[] };
  replaceTarget(target: VariableTarget, replacement: JsonObject, mvu?: VariableRuntimeState['mvu']): VariableValuesEvaluation;
  subscribeWrites(listener: (target: VariableTarget) => void): () => void;
}
export function templateOptions(value: TemplateOption = {}): TemplateOptions {
  if (typeof value === 'boolean') return { dryRun: value };
  if (typeof value !== 'string') return value;
  if (['old', 'new', 'fullcache'].includes(value)) return { results: value as TemplateOptions['results'] };
  if (['nx', 'xx', 'n', 'nxs', 'xxs'].includes(value)) return { flags: value as TemplateOptions['flags'] };
  if (['global', 'local', 'message', 'cache', 'initial'].includes(value))
    return { scope: value as Scope, inscope: value as Scope, outscope: value as Scope };
  throw Error(`Unsupported template variable option: ${value}`);
}
function read(root: JsonObject | JsonValue[], key: string | null): JsonValue | undefined {
  if (key === null) return root;
  let value: JsonValue | undefined = root;
  for (const part of parseVariablePath(key)) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, part)) return undefined;
    value = (value as JsonObject)[part];
  }
  return value;
}
/** Like the reference path getter: an existing literal key wins over path syntax. */
function indexPath(root: JsonObject | JsonValue[], index: string | number): string {
  const number = Number(index),
    key = Number.isNaN(number) ? String(index) : String(number);
  return Object.hasOwn(root, key) ? formatVariablePath([key]) : key;
}
function modify(
  root: JsonObject,
  key: string | null,
  value: JsonValue | undefined,
  clone: TemplateVariablesContext['clone'],
): JsonObject {
  if (key === null) {
    if (value === undefined) return {};
    if (value === null || typeof value !== 'object' || Array.isArray(value))
      throw Error('Variables must be a JSON object');
    const merged = clone(root);
    for (const [key, child] of Object.entries(clone(value)))
      Object.defineProperty(merged, key, { value: child, enumerable: true, writable: true, configurable: true });
    return merged;
  }
  const result = clone(root),
    parts = parseVariablePath(key);
  let node: JsonObject | JsonValue[] = result;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    let child = Object.hasOwn(node, part) ? (node as JsonObject)[part] : undefined;
    if (child === null || typeof child !== 'object') {
      child = typeof parts[i + 1] === 'number' ? [] : {};
      Object.defineProperty(node, part, { value: child, enumerable: true, writable: true, configurable: true });
    }
    node = child as JsonObject | JsonValue[];
  }
  const last = parts.at(-1)!;
  if (Array.isArray(node)) {
    const index = typeof last === 'number' ? last : /^\d+$/.test(last) ? Number(last) : NaN;
    if (!Number.isSafeInteger(index) || index < 0 || index > node.length) throw Error('Invalid variable array index');
    if (value === undefined) {
      if (index < node.length) node.splice(index, 1);
    } else node[index] = clone(value);
  } else if (value === undefined) delete node[last];
  else Object.defineProperty(node, last, { value: clone(value), enumerable: true, writable: true, configurable: true });
  return result;
}
function mergeValue(old: JsonValue | undefined, value: JsonValue, clone: TemplateVariablesContext['clone']): JsonValue {
  if (Array.isArray(value) && (old === undefined || Array.isArray(old)))
    return [...((old as JsonValue[]) ?? []), ...clone(value)];
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const result: JsonObject = old !== null && typeof old === 'object' && !Array.isArray(old) ? clone(old) : {};
    for (const [key, child] of Object.entries(value))
      Object.defineProperty(result, key, {
        value:
          child !== null && typeof child === 'object' && !Array.isArray(child)
            ? mergeValue(result[key], child, clone)
            : clone(child),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    return result;
  }
  return clone(value);
}
/** Synchronous adapter. Only the read/write closures receive private story objects. */
export function createTemplateVariables(context: TemplateVariablesContext): TemplateVariables {
  const copy = context.clone;
  context = {
    ...context,
    messages: copy(context.messages),
    ...(context.configuration === undefined ? {} : { configuration: copy(context.configuration) }),
  };
  const listeners = new Set<(target: VariableTarget) => void>();
  const notify = (target: VariableTarget) => {
    for (const listener of [...listeners]) listener(copy(target));
  };
  let state = copy(context.state),
    values = state.values,
    globals = copy(context.globals),
    runtime = copy(context.runtime);
  let cache = runtime.cache,
    initial = runtime.initial;
  function selectedMessage(
    options: TemplateOptions,
    getter: boolean,
  ): { message: TemplateVariableMessage; candidateId: string; state: VariableRuntimeState; current: boolean } {
    const filter = options.withMsg;
    let message: TemplateVariableMessage | undefined;
    if (filter?.id !== undefined) {
      const count = Math.max(0, ...context.messages.map((m, i) => (m.position ?? i) + 1));
      const position = filter.id < 0 ? count + filter.id : filter.id;
      message = context.messages.find((m, i) => (m.position ?? i) === position);
    } else if (filter?.role) message = context.messages.findLast(m => filter.role === 'any' || m.role === filter.role);
    else message = context.messages.findLast((m, i) => (m.position ?? i) <= context.position);
    if (!message) throw Error('No variable message target');
    if (message.role !== 'assistant') {
      if (!getter) throw Error('Variable message target has no assistant snapshot');
      const position = message.position ?? context.messages.indexOf(message);
      message = context.messages.findLast((m, i) => m.role === 'assistant' && (m.position ?? i) < position);
      if (!message) throw Error('No variable message snapshot');
    }
    const candidates =
      message.candidateVariables ??
      (message.variables
        ? [{ id: message.candidateId ?? message.id, values: message.variables, mvu: message.mvu }]
        : []);
    let candidateIndex = filter?.swipe_id ?? message.variantIndex ?? 0;
    if (candidateIndex < 0) candidateIndex = candidates.length + candidateIndex;
    const candidate = candidates[candidateIndex];
    if (!candidate) throw Error('No variable candidate target');
    const current =
      message.id === context.targetMessageId && candidate.id === (context.targetCandidateId ?? message.candidateId);
    const written = runtime.messageWrites.find(
      item => item.messageId === message!.id && item.candidateId === candidate.id,
    );
    const mvu = written?.mvu ?? candidate.mvu;
    return {
      message,
      candidateId: candidate.id,
      state: current ? state : { values: written?.values ?? candidate.values, ...(mvu === undefined ? {} : { mvu }) },
      current,
    };
  }
  function nativeTarget(target: VariableTarget) {
    if (target.type !== 'message') return undefined;
    const messageIndex = context.messages.findIndex(message => message.id === target.messageId);
    const message = context.messages[messageIndex];
    if (!message) throw Error('No variable message target');
    const candidates = message.candidateVariables ??
      (message.variables ? [{ id: message.candidateId ?? message.id, values: message.variables, mvu: message.mvu }] : []);
    const candidateIndex = candidates.findIndex(candidate => candidate.id === target.candidateId);
    if (candidateIndex < 0) throw Error('No variable candidate target');
    return selectedMessage({ withMsg: { id: message.position ?? messageIndex, swipe_id: candidateIndex } }, false);
  }
  function commit(target: VariableTarget, next: VariableRuntimeState, message = nativeTarget(target)) {
    const accepted = copy(next);
    if (target.type === 'global') {
      globals = accepted.values;
      runtime.globalWrites++;
    } else {
      runtime.storyWrites++;
      if (message && !message.current) {
        const prior = runtime.messageWrites.find(item => item.messageId === message.message.id && item.candidateId === message.candidateId);
        if (prior) {
          prior.values = accepted.values;
          if (accepted.mvu === undefined) delete prior.mvu;
          else prior.mvu = accepted.mvu;
        } else runtime.messageWrites.push({ messageId: message.message.id, candidateId: message.candidateId, ...accepted });
      } else {
        state = accepted;
        values = state.values;
        if (state.mvu === undefined) delete runtime.cacheMvu;
        else runtime.cacheMvu = copy(state.mvu);
      }
    }
  }
  function writableTarget(target: VariableTarget) {
    const message = nativeTarget(target);
    if (context.freezeSnapshots && message && !message.current)
      throw Error('permission: Saved message snapshots are frozen during template execution');
    return { message, state: target.type === 'global' ? { values: globals } : message?.state ?? state };
  }
  function synchronizeNativeCache(target: VariableTarget, accepted: VariableRuntimeState) {
    cache = target.type === 'global' ? modify(cache, null, accepted.values, copy) : copy(accepted.values);
    runtime.cache = cache;
    if (target.type !== 'global') {
      if (accepted.mvu === undefined) delete runtime.cacheMvu;
      else runtime.cacheMvu = copy(accepted.mvu);
    }
  }
  function source(scope: Scope, options: TemplateOptions): JsonObject {
    if (scope === 'cache') return cache;
    if (scope === 'initial') return initial;
    if (scope === 'global') return globals;
    if (scope === 'message' && options.withMsg) return selectedMessage(options, true).state.values;
    // Explicit message reads without a filter retain reference cache semantics.
    return scope === 'message' ? cache : values;
  }
  // Original EJS packet views are lazy and live only at the public accessor.
  // Cache root writes still update its business object and separate metadata.
  function metadata(scope: Scope, options: TemplateOptions): VariableRuntimeState['mvu'] {
    if (scope === 'global') return undefined;
    if (scope === 'initial') return runtime.initialMvu;
    if (scope === 'message' && options.withMsg) return selectedMessage(options, true).state.mvu;
    return scope === 'cache' || scope === 'message' ? runtime.cacheMvu : state.mvu;
  }
  function scriptView(root: JsonObject, mvu: VariableRuntimeState['mvu'], editable: boolean): JsonObject {
    if (!mvu) return root;
    const packet = toMvuPacket({ values: root, mvu });
    if (!editable) return packet;
    return new ViewProxy(packet, {
      set(target, key, value) {
        const owner = typeof key === 'string' && MVU_METADATA_KEYS.includes(key) ? mvu : root;
        viewDefine(owner, key, { value, enumerable: true, writable: true, configurable: true });
        viewDefine(target, key, { value, enumerable: true, writable: true, configurable: true });
        return true;
      },
      defineProperty(target, key, descriptor) {
        const owner = typeof key === 'string' && MVU_METADATA_KEYS.includes(key) ? mvu : root;
        viewDefine(owner, key, descriptor);
        viewDefine(target, key, descriptor);
        return true;
      },
      deleteProperty(target, key) {
        const owner = typeof key === 'string' && MVU_METADATA_KEYS.includes(key) ? mvu : root;
        delete (owner as JsonObject)[key as string];
        delete target[key as string];
        return true;
      },
    });
  }
  const api: TemplateVariables = {
    reloadCache() {
      cache = copy(values);
      runtime.cache = cache;
      if (state.mvu === undefined) delete runtime.cacheMvu;
      else runtime.cacheMvu = copy(state.mvu);
      return cache;
    },
    reloadInitial() {
      initial = copy(runtime.initialSource);
      runtime.initial = initial;
      if (runtime.initialSourceMvu === undefined) delete runtime.initialMvu;
      else runtime.initialMvu = copy(runtime.initialSourceMvu);
      return copy(initial);
    },
    getvar(key, raw = {}) {
      const options = templateOptions(raw);
      if (options.noCache) api.reloadCache();
      const scope = options.scope ?? 'cache',
        root = source(scope, options),
        mvu = metadata(scope, options);
      const parts = key === null ? [] : parseVariablePath(key);
      let value =
        key === null
          ? scriptView(root, mvu, scope === 'cache')
          : read(mvu && viewHasOwn(mvu, String(parts[0])) ? (mvu as JsonObject) : root, key);
      if (options.index != null) {
        const container = JSON.parse(String(value ?? '{}') || '{}') as JsonObject;
        value = read(container, indexPath(container, options.index));
      }
      value = value === undefined ? options.defaults : value;
      // Cache is intentionally editable; every other object read is a detached copy.
      return value !== undefined && (options.clone || (options.scope && options.scope !== 'cache'))
        ? copy(value)
        : value;
    },
    setvar(key, value, raw = {}) {
      const options = templateOptions(raw);
      if (options.noCache) api.reloadCache();
      if (context.dryRun && !options.dryRun) return undefined;
      const indexed = options.index != null;
      const cacheRoot =
        key !== null && runtime.cacheMvu && MVU_METADATA_KEYS.includes(String(parseVariablePath(key)[0]))
          ? (runtime.cacheMvu as JsonObject)
          : cache;
      const cacheContainer = indexed ? JSON.parse(String(read(cacheRoot, key) ?? '{}') || '{}') : cacheRoot;
      const index = indexed ? indexPath(cacheContainer, options.index!) : key;
      const old = index === null ? scriptView(cache, runtime.cacheMvu, true) : read(cacheContainer, index),
        exists = index === null ? Object.keys(cacheContainer).length > 0 : old !== undefined;
      if ((options.flags === 'nx' && exists) || (options.flags === 'xx' && !exists)) return undefined;
      if (
        (options.flags === 'nxs' && api.getvar(key, options) !== undefined) ||
        (options.flags === 'xxs' && api.getvar(key, options) === undefined)
      )
        return undefined;
      let next = value;
      if (options.merge && value !== undefined) next = mergeValue(old, value, copy);
      let cached = next;
      if (indexed) cached = JSON.stringify(modify(cacheContainer, index, next, copy));
      const scope = options.scope ?? 'message';
      let target = scope === 'global' ? globals : scope === 'initial' ? initial : scope === 'cache' ? cache : values;
      const message = scope === 'message' && options.withMsg ? selectedMessage(options, false) : undefined;
      if (message) {
        if (context.freezeSnapshots && !message.current)
          throw Error('permission: Saved message snapshots are frozen during template execution');
        target = message.state.values;
      }
      const targetState = message?.state ?? state;
      const targetMvu =
        scope === 'global'
          ? undefined
          : scope === 'cache'
            ? runtime.cacheMvu
            : scope === 'initial'
              ? runtime.initialMvu
              : targetState.mvu;
      const metadataPath =
        key !== null && targetMvu !== undefined && MVU_METADATA_KEYS.includes(String(parseVariablePath(key)[0]));
      if (metadataPath) target = targetMvu as JsonObject;
      let replacement: JsonObject;
      if (indexed) {
        const container = JSON.parse(String(read(target, key) ?? '{}') || '{}');
        replacement = modify(
          target,
          key,
          JSON.stringify(modify(container, indexPath(container, options.index!), next, copy)),
          copy,
        );
      } else replacement = modify(target, key, next, copy);
      if (scope === 'cache' || scope === 'initial') {
        if (metadataPath) {
          if (scope === 'cache') runtime.cacheMvu = replacement as VariableRuntimeState['mvu'];
          else runtime.initialMvu = replacement as VariableRuntimeState['mvu'];
        } else {
          if (key === null && targetMvu) {
            const baseline = { values: target, mvu: targetMvu };
            const projected = fromMvuPacket({ ...toMvuPacket(baseline), ...replacement }, baseline);
            replacement = projected.values;
            cached = next === undefined ? undefined : replacement;
            if (scope === 'cache') runtime.cacheMvu = projected.mvu;
            else {
              runtime.initialMvu = projected.mvu;
              runtime.cacheMvu = copy(projected.mvu!);
            }
          }
          if (scope === 'cache') cache = replacement;
          else initial = replacement;
        }
      } else {
        let result: VariableValuesEvaluation;
        if (scope === 'global') result = { ok: true, state: { values: validateVariableValues(replacement) } };
        else if (metadataPath || (key === null && targetState.mvu)) {
          const projected: VariableRuntimeState = metadataPath
            ? { values: targetState.values, mvu: replacement as VariableRuntimeState['mvu'] }
            : fromMvuPacket({ ...toMvuPacket(targetState), ...replacement }, targetState);
          if (context.actor === 'model') {
            try {
              assertModelReplacement(targetState.mvu as JsonObject, { readOnly: true }, projected.mvu as JsonObject);
            } catch (error) {
              throw Error(`permission: ${error instanceof Error ? error.message : String(error)}`);
            }
          }
          result = context.replace(targetState, context.actor, projected.values, projected.mvu);
        } else if (key === null) result = context.replace(targetState, context.actor, replacement);
        else {
          const present = read(target, key) !== undefined;
          const parts = parseVariablePath(key),
            final = parts.at(-1)!;
          const operation: VariableOperation =
            !indexed && next === undefined
              ? { op: 'remove', path: key }
              : present
                ? { op: 'replace', path: key, value: read(replacement, key)! }
                : {
                    op: 'insert',
                    path: formatVariablePath(parts.slice(0, -1)),
                    ...(typeof final === 'number' ? { index: final } : { key: final }),
                    value: read(replacement, key)!,
                  };
          // Generic compatibility has no authored definition; deep setters retain its public semantics.
          result = context.configuration
            ? context.evaluate(targetState, context.actor, operation)
            : context.replace(targetState, context.actor, replacement);
        }
        if (!result.ok) throw Error(`${result.error.code}: ${result.error.reason}`);
        commit(scope === 'global' ? { type: 'global' } : message
          ? { type: 'message', messageId: message.message.id, candidateId: message.candidateId }
          : { type: 'session' }, result.state, message);
        cached = read(metadataPath ? ((result.state.mvu ?? {}) as JsonObject) : result.state.values, key);
        if (metadataPath) {
          if (result.state.mvu === undefined) delete runtime.cacheMvu;
          else runtime.cacheMvu = copy(result.state.mvu);
        }
      }
      if (metadataPath && scope === 'initial')
        runtime.cacheMvu = modify(
          (runtime.cacheMvu ?? {}) as JsonObject,
          key,
          cached,
          copy,
        ) as VariableRuntimeState['mvu'];
      if (!metadataPath && scope !== 'cache')
        cache =
          key === null && value === undefined && !indexed
            ? cached === undefined
              ? {}
              : (copy(cached) as JsonObject)
            : modify(cache, key, cached, copy);
      runtime.cache = cache;
      runtime.initial = initial;
      if (scope !== 'cache' && scope !== 'initial') notify(scope === 'global' ? { type: 'global' } : message
        ? { type: 'message', messageId: message.message.id, candidateId: message.candidateId }
        : { type: 'session' });
      if (options.results === 'old') return old;
      if (options.results === 'fullcache') return scriptView(cache, runtime.cacheMvu, true);
      return next;
    },
    incvar(key, value = 1, raw = {}) {
      const options = templateOptions(raw);
      if (options.noCache) api.reloadCache();
      const existing = read(cache, key) !== undefined;
      const current = api.getvar(key, {
        scope: options.inscope,
        index: options.index,
        withMsg: options.withMsg,
        defaults: options.defaults || 0,
      });
      if (
        (options.flags === 'nx' && existing) ||
        (options.flags === 'xx' && !existing) ||
        (options.flags === 'nxs' &&
          api.getvar(key, { scope: options.inscope, index: options.index, withMsg: options.withMsg }) !== undefined) ||
        (options.flags === 'xxs' &&
          api.getvar(key, { scope: options.inscope, index: options.index, withMsg: options.withMsg }) === undefined)
      )
        return undefined;
      let next = (current as number) + value;
      if (options.min != null) next = Math.max(next, options.min);
      if (options.max != null) next = Math.min(next, options.max);
      return api.setvar(key, next, {
        index: options.index,
        scope: options.outscope,
        results: options.results,
        withMsg: options.withMsg,
        dryRun: options.dryRun,
        flags: 'n',
      });
    },
    decvar(key, value = 1, options = {}) {
      return api.incvar(key, -value, options);
    },
    readTarget(target) {
      const message = nativeTarget(target);
      const source: VariableSource = target.type === 'global' ? { type: 'global' }
        : target.type === 'message' ? target
        : context.targetMessageId && context.targetCandidateId
          ? { type: 'message', messageId: context.targetMessageId, candidateId: context.targetCandidateId }
          : { type: 'initialization', openingId: context.configuration?.initialization.openingId ?? null };
      return copy({ state: target.type === 'global' ? { values: globals } : message?.state ?? state, source });
    },
    updateTarget(target, operations) {
      const succeeded: OperationSuccess[] = [], failed: OperationFailure[] = [];
      for (let index = 0; index < operations.length; index++) {
        let operation = operations[index];
        let result: ItemEvaluation;
        try {
          operation = validateVariableOperation(copy(operation));
          const selected = writableTarget(target);
          if (context.dryRun) break;
          result = target.type === 'global' || !context.configuration
            ? { ok: true, state: { ...selected.state, values: applyOperation(selected.state.values, operation) }, receipt: { index, path: operation.path } }
            : context.evaluate(copy(selected.state), context.actor, operation);
          if (result.ok) {
            commit(target, result.state, selected.message);
            synchronizeNativeCache(target, result.state);
            succeeded.push({ ...copy(result.receipt), index });
            notify(target);
          } else failed.push({ ...copy(result.error), index });
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          const permission = reason.startsWith('permission:');
          failed.push({ index, path: typeof operation?.path === 'string' ? operation.path : '', code: permission ? 'permission' : 'operation', stage: permission ? 'permission' : 'operation', reason });
        }
        if (failed.length) break;
      }
      return { succeeded, failed };
    },
    replaceTarget(target, replacement, replacementMvu) {
      const selected = writableTarget(target);
      if (context.dryRun) return { ok: true, state: copy(selected.state) };
      const replacementValues = validateVariableValues(copy(replacement));
      if (context.actor === 'model' && replacementMvu !== undefined) {
        try {
          assertModelReplacement((selected.state.mvu ?? {}) as JsonObject, { readOnly: true }, replacementMvu as JsonObject);
        } catch (error) {
          return { ok: false, error: { code: 'permission', stage: 'permission', reason: error instanceof Error ? error.message : String(error) } };
        }
      }
      const result: VariableValuesEvaluation = target.type === 'global'
        ? { ok: true, state: { values: replacementValues } }
        : context.replace(copy(selected.state), context.actor, replacementValues, replacementMvu === undefined ? undefined : copy(replacementMvu));
      if (result.ok) {
        commit(target, result.state, selected.message);
        synchronizeNativeCache(target, result.state);
        notify(target);
      }
      return copy(result);
    },
    subscribeWrites(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot() {
      return { state: copy(state), globals: copy(globals), runtime: copy(runtime) };
    },
  };
  return api;
}

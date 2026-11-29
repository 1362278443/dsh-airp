import type { RuntimeSnapshot } from '../../shared/core/message-runtime.js';
import type { VariableBindingsBridge, VariableScriptApi } from '../../shared/variables/script-variable-bindings.js';
import type {
  VariableFullRead,
  VariableRead,
  VariableSource,
  VariableTarget,
  VariableWrite,
  VariableWriteResult,
  VariableStateDelta,
  VariableNotification,
} from '../../shared/variables/variables.js';
import type { applyVariableStatePatch, diffVariableState } from '../../shared/variables/variable-runtime.js';
import type { sameVariableRevision } from '../../shared/variables/variables.js';

export interface FrameVariableBridge extends VariableBindingsBridge {
  snapshot(): RuntimeSnapshot;
  confirm(write: VariableWrite): void;
  patch: typeof applyVariableStatePatch;
  diff: typeof diffVariableState;
  sameRevision: typeof sameVariableRevision;
}
/** All runtime dependencies are arguments: this factory is serialized into the iframe. */
export function createFrameVariables(bridge: FrameVariableBridge) {
  const subscriptions = new Set<{
    target: VariableTarget;
    listener: (event: VariableNotification) => void;
    previous?: VariableFullRead;
  }>();
  const reads = new Map<string, VariableFullRead>();
  const validateJson = (value: unknown): void => {
    const seen = new Set<object>();
    const visit = (item: unknown): void => {
      if (
        item === null ||
        typeof item === 'string' ||
        typeof item === 'boolean' ||
        (typeof item === 'number' && Number.isFinite(item))
      )
        return;
      if (!item || typeof item !== 'object' || seen.has(item)) throw new Error('变量必须是有限、无环的 JSON 数据');
      const prototype = Object.getPrototypeOf(item);
      if (
        !Array.isArray(item) &&
        prototype !== Object.prototype &&
        prototype !== null &&
        !(
          Object.getPrototypeOf(prototype) === null &&
          Object.hasOwn(prototype, 'constructor') &&
          prototype.constructor.name === 'Object'
        )
      )
        throw new Error('变量必须是 JSON 对象');
      seen.add(item);
      if (Array.isArray(item))
        for (let index = 0; index < item.length; index++) {
          if (!Object.hasOwn(item, index)) throw new Error('变量数组不能包含空位');
          visit(item[index]);
        }
      else for (const child of Object.values(item)) visit(child);
      seen.delete(item);
    };
    visit(value);
  };
  const validateTarget = (target: VariableTarget): void => {
    if (!target || typeof target !== 'object' || !['session', 'global', 'message'].includes(target.type))
      throw new Error('不支持的原生变量目标');
    const keys = target.type === 'message' ? ['type', 'messageId', 'candidateId'] : ['type'];
    if (
      Object.keys(target).some(key => !keys.includes(key)) ||
      (target.type === 'message' &&
        (typeof target.messageId !== 'string' ||
          !target.messageId ||
          typeof target.candidateId !== 'string' ||
          !target.candidateId))
    )
      throw new Error('无效的原生变量目标');
  };
  const readSnapshot = (target: VariableTarget): VariableFullRead => {
    validateTarget(target);
    const snapshot = bridge.snapshot();
    if (target.type === 'global')
      return bridge.clone({
        kind: 'all',
        values: snapshot.globals,
        source: { type: 'global' },
        revision: { type: 'global', revision: snapshot.globalsRevision },
      });
    const source: VariableSource = target.type === 'message' ? target : snapshot.variableSource;
    const message =
      source.type === 'message' ? snapshot.messages.find(message => message.id === source.messageId) : undefined;
    const candidate =
      source.type === 'message'
        ? message?.candidates.find(candidate => candidate.id === source.candidateId)
        : undefined;
    if (source.type === 'message' && !candidate) throw new Error('消息候选已不可用');
    const state =
      target.type === 'session'
        ? { values: snapshot.variables, ...(snapshot.mvu === undefined ? {} : { mvu: snapshot.mvu }) }
        : candidate!.stateAfter;
    return bridge.clone({
      kind: 'all',
      ...state,
      schema: snapshot.variableSchema,
      source,
      revision: {
        type: 'session',
        sessionRevision: snapshot.revision,
        source,
        ...(message ? { messageRevision: message.revision } : {}),
      },
    });
  };
  const editTarget = (read: VariableFullRead, target: VariableTarget): VariableTarget =>
    target.type === 'session' && read.source.type === 'message' ? bridge.clone(read.source) : bridge.clone(target);
  const publish = (subscription: {
    target: VariableTarget;
    listener: (event: VariableNotification) => void;
    previous?: VariableFullRead;
  }) => {
    let event: VariableNotification;
    try {
      const snapshot = readSnapshot(subscription.target),
        previous = subscription.previous;
      if (
        previous &&
        bridge.sameRevision(previous.revision, snapshot.revision) &&
        JSON.stringify(previous.schema) === JSON.stringify(snapshot.schema)
      )
        return;
      const sameSource =
        previous &&
        !bridge.sameRevision(previous.revision, snapshot.revision) &&
        JSON.stringify(previous.source) === JSON.stringify(snapshot.source);
      event = sameSource
        ? {
            type: 'delta',
            delta: {
              kind: 'delta',
              baseRevision: previous.revision,
              revision: snapshot.revision,
              source: snapshot.source,
              patches: bridge.diff(previous, snapshot),
              ...(JSON.stringify(previous.schema) === JSON.stringify(snapshot.schema)
                ? {}
                : { schema: snapshot.schema }),
            },
          }
        : { type: 'snapshot', snapshot };
      subscription.previous = snapshot;
    } catch (error) {
      if (subscription.target.type !== 'message') {
        bridge.report(error);
        return;
      }
      event = { type: 'unavailable', source: subscription.target };
      subscriptions.delete(subscription);
    }
    try {
      const result = subscription.listener(bridge.clone(event)) as unknown;
      if (result && typeof (result as Promise<unknown>).then === 'function')
        void Promise.resolve(result).catch(bridge.report);
    } catch (error) {
      bridge.report(error);
    }
  };
  const reconstruct = async (result: VariableWriteResult): Promise<VariableWrite> => {
    if (result.kind === 'all') return result;
    const target: VariableTarget = result.source.type === 'initialization' ? { type: 'session' } : result.source;
    let read: VariableFullRead | undefined;
    try {
      read = readSnapshot(target);
    } catch {
      /* A full read below diagnoses a removed candidate. */
    }
    if (read && bridge.sameRevision(read.revision, result.revision))
      return {
        ...read,
        succeeded: result.succeeded,
        failed: result.failed,
        ...(result.warnings ? { warnings: result.warnings } : {}),
      };
    if (!read || !bridge.sameRevision(read.revision, result.baseRevision))
      read = reads.get(JSON.stringify(result.source));
    let state: VariableFullRead;
    if (read && bridge.sameRevision(read.revision, result.baseRevision)) {
      const { values: _values, mvu: _mvu, ...envelope } = read;
      state = { ...envelope, ...bridge.patch(read, result.patches), revision: result.revision };
    } else {
      const recovered: VariableRead = await api.get({ target });
      if (recovered.kind !== 'all') throw new Error('无效的变量快照');
      state = recovered;
    }
    return {
      ...state,
      succeeded: result.succeeded,
      failed: result.failed,
      ...(result.warnings ? { warnings: result.warnings } : {}),
    };
  };
  const applyDelta = async (delta: VariableStateDelta) => {
    const read = await reconstruct({ ...delta, succeeded: [], failed: [] });
    bridge.confirm(read);
  };
  const api: VariableScriptApi = {
    async get(query) {
      // The host validates the native variable response before sending it to this bridge.
      const read = bridge.clone(
        (await bridge.request('variables.get', { ...query, includeSchema: query.includeSchema ?? false })) as VariableRead,
      );
      if (read.kind === 'all') reads.set(JSON.stringify(read.source), bridge.clone(read));
      return read;
    },
    async update(input) {
      validateJson(input.operations);
      const operations = bridge.clone(input.operations);
      const target = bridge.clone(input.target),
        expectedRevision = bridge.clone(input.expectedRevision ?? (await api.get({ target })).revision);
      const result = await reconstruct(
        (await bridge.request('variables.update', { target, operations, expectedRevision, responseMode: 'delta' })) as VariableWriteResult,
      );
      bridge.confirm(result);
      return bridge.clone(result);
    },
    async replace(input) {
      validateJson(input.values);
      if (!input.values || typeof input.values !== 'object' || Array.isArray(input.values))
        throw new Error('变量根必须是 JSON 对象');
      const target = bridge.clone(input.target),
        values = bridge.clone(input.values),
        expectedRevision = bridge.clone(input.expectedRevision ?? (await api.get({ target })).revision);
      const result = await reconstruct(
        (await bridge.request('variables.replace', {
          target,
          values,
          expectedRevision,
          responseMode: 'delta',
          ...(input.mvu === undefined ? {} : { mvu: bridge.clone(input.mvu) }),
        })) as VariableWriteResult,
      );
      bridge.confirm(result);
      return bridge.clone(result);
    },
    subscribe(query, listener) {
      validateTarget(query.target);
      const subscription = { target: bridge.clone(query.target), listener };
      subscriptions.add(subscription);
      publish(subscription);
      return () => {
        subscriptions.delete(subscription);
      };
    },
  };
  return {
    api,
    readSnapshot,
    editTarget,
    validateJson,
    applyDelta,
    refresh: () => {
      for (const subscription of [...subscriptions]) publish(subscription);
    },
    dispose: () => {
      subscriptions.clear();
      reads.clear();
    },
  };
}

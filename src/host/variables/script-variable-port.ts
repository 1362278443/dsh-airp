import { createTemplateVariables } from './template-adapter.js';
import type { TemplateVariables, TemplateVariablesContext } from './template-adapter.js';
import { createVariableBindings } from '../../shared/variables/script-variable-bindings.js';
import type { VariableBindings, VariableBindingsSnapshot, VariableScriptApi, VariableBindingsHooks } from '../../shared/variables/script-variable-bindings.js';
import { parseVariablePath } from '../../shared/variables/variable-path.js';
import { sameVariableRevision, validateVariableJson, validateVariableTarget, validateVariableValues } from '../../shared/variables/variables.js';
import type { VariableFullRead, VariableNotification, VariableQuery, VariableRead, VariableTarget } from '../../shared/variables/variables.js';
import type { JsonObject, JsonValue } from '../../shared/core/model.js';
import type { RuntimeResourceVariables } from '../../shared/core/message-runtime.js';
import { MVU_EVENTS } from '../../shared/mvu/mvu.js';
import { toMvuPacket, fromMvuPacket } from '../../shared/mvu/mvu-packet.js';
import type { ScriptVariableInput, ScriptVariableResult, ScriptResourceWrite } from '../../shared/variables/script-variable-context.js';

export interface ScriptVariableContext extends ScriptVariableInput, Pick<TemplateVariablesContext, 'clone' | 'evaluate' | 'replace'> {
  request?(method: string, args: Record<string, unknown>): Promise<unknown>;
  report?(error: unknown): void;
  hooks?: VariableBindingsHooks;
}
export interface ScriptVariableSnapshot extends ScriptVariableResult {
  messageRevisions: Record<string, number>;
  resourceVariables: { preset: RuntimeResourceVariables; character: RuntimeResourceVariables };
  resourceWrites: ScriptResourceWrite[];
  resourceSuccessCount: number;
}
export interface ScriptVariablePort {
  bindings: VariableBindings;
  templateApi: TemplateVariables;
  snapshot(): ScriptVariableSnapshot;
  dispose(): void;
}

/** Constructed inside the author realm: only detached data cross its public facade. */
export function createScriptVariableBindings(context: ScriptVariableContext): ScriptVariablePort {
  const clone = context.clone;
  const templateApi = createTemplateVariables(context);
  const messages = clone(context.messages);
  const messageRevisions = clone(context.messageRevisions ?? {});
  let sessionRevision = context.sessionRevision, globalsRevision = context.globalsRevision;
  let disposed = false;
  let resourceSuccessCount = context.resourceSuccessCount ?? 0;
  const resourceVariables = clone(context.resourceVariables ?? {
    preset: { id: null, revision: 0, contentHash: '', values: {} },
    character: { id: null, revision: 0, contentHash: '', values: {} },
  });
  const resourceWrites = clone(context.resourceWrites ?? []);
  const report = (error: unknown) => { try { context.report?.(error); } catch { /* Diagnostics never roll back accepted writes. */ } };
  const subscriptions = new Set<{ target: VariableTarget; listener: (event: VariableNotification) => void; previous?: VariableFullRead }>();
  const assertLive = () => { if (disposed) throw Error('Variable bindings have been disposed'); };
  const readSnapshot = (raw: VariableTarget): VariableFullRead => {
    assertLive();
    const target = validateVariableTarget(clone(raw));
    const selected = templateApi.readTarget(target);
    const source = selected.source;
    return clone({
      kind: 'all', ...selected.state, source,
      ...(target.type === 'global' || !context.configuration ? {} : { schema: context.configuration.variableDefinition.schema }),
      revision: target.type === 'global' ? { type: 'global', revision: globalsRevision }
        : { type: 'session', sessionRevision, source,
            ...(source.type === 'message' ? { messageRevision: messageRevisions[source.messageId] ?? 0 } : {}) },
    });
  };
  const publish = (subscription: { target: VariableTarget; listener: (event: VariableNotification) => void; previous?: VariableFullRead }) => {
    const snapshot = readSnapshot(subscription.target);
    if (subscription.previous && sameVariableRevision(subscription.previous.revision, snapshot.revision)) return;
    subscription.previous = clone(snapshot);
    try {
      const returned = subscription.listener(clone({ type: 'snapshot', snapshot })) as unknown;
      if (returned && typeof (returned as Promise<unknown>).then === 'function') void Promise.resolve(returned).catch(report);
    } catch (error) { report(error); }
  };
  const stopWrites = templateApi.subscribeWrites(target => {
    if (target.type === 'global') globalsRevision++;
    else {
      sessionRevision++;
      if (target.type === 'message') messageRevisions[target.messageId] = (messageRevisions[target.messageId] ?? 0) + 1;
      else if (context.targetMessageId) messageRevisions[context.targetMessageId] = (messageRevisions[context.targetMessageId] ?? 0) + 1;
    }
    for (const subscription of [...subscriptions]) {
      try { publish(subscription); } catch (error) { report(error); }
    }
  });
  const revision = (target: VariableTarget, expected?: VariableFullRead['revision']) => {
    const read = readSnapshot(target);
    if (expected !== undefined && !sameVariableRevision(clone(expected), read.revision))
      throw Error('conflict: Variable revision changed');
    return read;
  };
  const queryRead = (query: VariableQuery): VariableRead => {
    const read = readSnapshot(query.target);
    if (!query.includeSchema) delete read.schema;
    if (!query.paths) return read;
    return {
      kind: 'paths', source: read.source, revision: read.revision,
      entries: query.paths.map(path => {
        let value: JsonValue = read.values;
        let schema = read.schema;
        for (const key of parseVariablePath(path)) {
          if (schema) {
            const child = Array.isArray(value) ? schema.items
              : schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties)
                ? schema.properties[String(key)] ?? schema.additionalProperties : schema.additionalProperties;
            schema = child !== null && typeof child === 'object' && !Array.isArray(child) ? child : undefined;
          }
          if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key))
            return { path, found: false as const, ...(schema === undefined ? {} : { schema }) };
          value = (value as JsonObject)[key];
        }
        return { path, found: true as const, value: clone(value), ...(schema === undefined ? {} : { schema }) };
      }),
    };
  };
  const api: VariableScriptApi = {
    async get(query) { return queryRead(clone(query)); },
    async update(input) {
      const target = validateVariableTarget(clone(input.target));
      revision(target, input.expectedRevision);
      validateVariableJson(input.operations);
      if (!Array.isArray(input.operations)) throw Error('Variable operations must be an array');
      const result = templateApi.updateTarget(target, clone(input.operations));
      return clone({ ...readSnapshot(target), ...result });
    },
    async replace(input) {
      const target = validateVariableTarget(clone(input.target));
      revision(target, input.expectedRevision);
      validateVariableJson(input.values);
      if (input.mvu !== undefined) validateVariableJson(input.mvu);
      if (target.type === 'global' && input.mvu !== undefined) throw Error('Global variables cannot own MVU metadata');
      const result = templateApi.replaceTarget(target, clone(input.values), input.mvu === undefined ? undefined : clone(input.mvu));
      return clone({ ...readSnapshot(target),
        succeeded: result.ok && !context.dryRun ? [{ index: 0, path: '' }] : [],
        failed: result.ok ? [] : [{ ...result.error, index: 0, path: '' }],
      });
    },
    subscribe(query, listener) {
      assertLive();
      const subscription = { target: validateVariableTarget(clone(query.target)), listener };
      subscriptions.add(subscription);
      try { publish(subscription); } catch (error) { subscriptions.delete(subscription); throw error; }
      return () => subscriptions.delete(subscription);
    },
  };
  const bindingSnapshot = (): VariableBindingsSnapshot => {
    const work = templateApi.snapshot();
    const current = templateApi.readTarget({ type: 'session' });
    const runtimeMessages = messages.map((message, index) => {
      const candidates = message.candidateVariables ?? (message.variables
        ? [{ id: message.candidateId ?? message.id, values: message.variables, ...(message.mvu === undefined ? {} : { mvu: message.mvu }) }] : []);
      const accepted = message.role === 'assistant' ? candidates.map(candidate => ({
        id: candidate.id, stateAfter: templateApi.readTarget({ type: 'message', messageId: message.id, candidateId: candidate.id }).state,
      })) : [];
      const activeCandidateId = message.candidateId ?? accepted[message.variantIndex ?? 0]?.id ?? null;
      const state = accepted.find(candidate => candidate.id === activeCandidateId)?.stateAfter ?? { values: message.variables ?? {}, ...(message.mvu === undefined ? {} : { mvu: message.mvu }) };
      return { id: message.id, message_id: message.position ?? index, revision: messageRevisions[message.id] ?? 0,
        role: message.role, variables: state.values, ...(state.mvu === undefined ? {} : { mvu: state.mvu }), activeCandidateId, candidates: accepted };
    });
    return clone({ sessionId: context.sessionId, revision: sessionRevision, globalsRevision,
      globals: work.globals, variables: work.state.values, ...(work.state.mvu === undefined ? {} : { mvu: work.state.mvu }),
      variableSource: current.source,
      ...(context.configuration ? { variableSchema: context.configuration.variableDefinition.schema } : {}),
      messages: runtimeMessages, resourceVariables,
    });
  };
  const request = async (method: string, args: Record<string, unknown>) => {
    assertLive();
    if (method !== 'replaceResourceVariables') {
      if (!context.request) throw Error(`Unsupported variable request: ${method}`);
      return clone(await context.request(method, clone(args)));
    }
    const type = args.type as 'preset' | 'character';
    if (type !== 'preset' && type !== 'character') throw Error('Unsupported resource variable scope');
    const resource = resourceVariables[type];
    if (!context.resourceVariables || !resource.id || resource.id !== args.id) throw Error('permission: No writable resource variable target');
    if (resource.revision !== args.expectedRevision || resource.contentHash !== args.expectedContentHash)
      throw Error('conflict: Resource variable revision changed');
    const values = validateVariableValues(args.values);
    if (context.dryRun) return clone(resource);
    const prior = resourceWrites.find(write => write.type === type);
    if (prior) prior.values = clone(values);
    else resourceWrites.push({ type, id: resource.id, expectedRevision: resource.revision, expectedContentHash: resource.contentHash, values: clone(values) });
    resource.values = clone(values);
    resource.revision++;
    resourceSuccessCount++;
    return clone(resource);
  };
  const bindings = createVariableBindings({
    bridge: { snapshot: bindingSnapshot, request, clone, report, confirmResource(type, saved) {
      const accepted = resourceVariables[type];
      if (accepted.id !== saved.id || accepted.revision < saved.revision)
        throw Error('conflict: Resource variable acknowledgement does not match staged state');
    } },
    native: { api, readSnapshot, editTarget: (read, target) => target.type === 'session' && read.source.type === 'message' ? clone(read.source) : clone(target), validateJson: value => { validateVariableJson(value); } },
    identity: { messageId: context.targetMessageId ?? messages.at(-1)?.id ?? '', candidateId: context.targetCandidateId ?? messages.at(-1)?.candidateId ?? '' },
    parsePath: parseVariablePath, eventNames: MVU_EVENTS, toMvuPacket, fromMvuPacket, hooks: context.hooks,
  });
  return {
    bindings, templateApi,
    snapshot() { return clone({ ...templateApi.snapshot(), sessionRevision, globalsRevision, messageRevisions, resourceVariables, resourceWrites, resourceSuccessCount }); },
    dispose() { if (disposed) return; disposed = true; stopWrites(); subscriptions.clear(); },
  };
}

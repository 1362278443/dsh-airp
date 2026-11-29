import type { RuntimeResourceVariables, RuntimeResourceVariableWrite } from '../core/message-runtime.js';
import type { JsonObject, JsonValue, MessageRole, MvuRuntimeMetadata, VariableRuntimeState } from '../core/model.js';
import type { MvuCommand, MvuEvaluationResult, MVU_EVENTS } from '../mvu/mvu.js';
import type {
  VariableFullRead,
  VariableNotification,
  VariableOperation,
  VariableQuery,
  VariableRead,
  VariableRevision,
  VariableSource,
  VariableTarget,
  VariableWrite,
} from './variables.js';
import type { toMvuPacket as ToMvuPacket, fromMvuPacket as FromMvuPacket } from '../mvu/mvu-packet.js';

export interface VariableScriptApi {
  get(query: VariableQuery & { includeSchema?: boolean }): Promise<VariableRead>;
  update(input: {
    target: VariableTarget;
    operations: VariableOperation[];
    expectedRevision?: VariableRevision;
  }): Promise<VariableWrite>;
  replace(input: {
    target: VariableTarget;
    values: JsonObject;
    mvu?: MvuRuntimeMetadata;
    expectedRevision?: VariableRevision;
  }): Promise<VariableWrite>;
  subscribe(query: { target: VariableTarget }, listener: (event: VariableNotification) => void): () => void;
}

/** Only variable state and binding identities cross the script-port boundary. */
export interface VariableBindingsSnapshot {
  sessionId: string;
  revision: number;
  globalsRevision: number;
  globals: JsonObject;
  variables: JsonObject;
  mvu?: MvuRuntimeMetadata;
  variableSource: VariableSource;
  variableSchema?: JsonObject;
  messages: Array<{
    id: string;
    message_id: number;
    revision: number;
    role: MessageRole;
    variables: JsonObject;
    mvu?: MvuRuntimeMetadata;
    activeCandidateId: string | null;
    candidates: Array<{ id: string; stateAfter: VariableRuntimeState }>;
  }>;
  resourceVariables: { preset: RuntimeResourceVariables; character: RuntimeResourceVariables };
}

export interface VariableBindingsBridge {
  snapshot(): VariableBindingsSnapshot;
  request(method: string, args: Record<string, unknown>): Promise<unknown>;
  clone<T>(value: T): T;
  report(error: unknown): void;
  confirmResource(type: 'preset' | 'character', resource: RuntimeResourceVariables): void;
}

interface CompatVariableOptions {
  type?: 'chat' | 'local' | 'global' | 'message' | 'preset' | 'character' | 'script' | 'extension';
  message_id?: string | number;
  swipe_id?: number;
  candidate_id?: string;
}
export interface VariableSchemaOptions {
  type: 'chat' | 'global' | 'message';
}
export interface VariableBindingsHooks {
  emit?(event: string, ...args: unknown[]): Promise<unknown>;
  registerVariableSchema?(schema: unknown, options: VariableSchemaOptions): void;
}
export interface VariableBindingsNative {
  api: VariableScriptApi;
  readSnapshot(target: VariableTarget): VariableFullRead;
  editTarget(read: VariableFullRead, target: VariableTarget): VariableTarget;
  validateJson(value: unknown): void;
}
export interface TavernVariableApi {
  getVariables(options?: CompatVariableOptions): JsonObject;
  getAllVariables(): JsonObject;
  replaceVariables(values: JsonObject, options?: CompatVariableOptions): Promise<void>;
  updateVariablesWith(
    updater: (values: JsonObject) => JsonObject | Promise<JsonObject>,
    options?: CompatVariableOptions,
  ): Promise<JsonObject>;
  insertOrAssignVariables(values: JsonObject, options?: CompatVariableOptions): Promise<JsonObject>;
  insertVariables(values: JsonObject, options?: CompatVariableOptions): Promise<JsonObject>;
  deleteVariable(path: string, options?: CompatVariableOptions): Promise<{ variables: JsonObject; delete_occurred: boolean }>;
  registerVariableSchema(schema: unknown, options: VariableSchemaOptions): void;
}
export interface MvuVariableApi {
  events: typeof MVU_EVENTS;
  parseMessage(message: string, oldData: JsonObject): Promise<JsonObject>;
  getMvuData(options?: CompatVariableOptions): JsonObject;
  replaceMvuData(values: JsonObject, options?: CompatVariableOptions): Promise<void>;
  getCurrentMvuData(): JsonObject;
  replaceCurrentMvuData(values: JsonObject): Promise<void>;
}
export interface VariableBindings {
  api: VariableScriptApi & { registerVariableSchema?: TavernVariableApi['registerVariableSchema'] };
  tavern: TavernVariableApi;
  mvu: MvuVariableApi;
}

export interface VariableBindingsOptions {
  bridge: VariableBindingsBridge;
  native: VariableBindingsNative;
  identity: { messageId: string; candidateId: string };
  parsePath: (path: string) => Array<string | number>;
  eventNames: typeof MVU_EVENTS;
  toMvuPacket: typeof ToMvuPacket;
  fromMvuPacket: typeof FromMvuPacket;
  hooks?: VariableBindingsHooks;
}

/** Self-contained for serialization; all APIs share the supplied native backend. */
export function createVariableBindings({
  bridge,
  native,
  identity,
  parsePath,
  eventNames,
  toMvuPacket,
  fromMvuPacket,
  hooks = {},
}: VariableBindingsOptions): VariableBindings {
  const object = (value: unknown): value is JsonObject => !!value && typeof value === 'object' && !Array.isArray(value);
  const merge = (current: JsonObject, patch: JsonObject, assign: boolean): JsonObject => {
    const result = bridge.clone(current);
    for (const [key, value] of Object.entries(patch)) {
      const existing = Object.hasOwn(result, key) ? result[key] : undefined;
      if (object(existing) && object(value))
        Object.defineProperty(result, key, {
          value: merge(existing, value, assign),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      else if (assign || existing === undefined)
        Object.defineProperty(result, key, {
          value: bridge.clone(value),
          enumerable: true,
          writable: true,
          configurable: true,
        });
    }
    return result;
  };
  const messageAt = (id: string | number = 'latest') => {
    const messages = bridge.snapshot().messages;
    return id === 'latest'
      ? messages.at(-1)
      : typeof id === 'number' && id < 0
        ? messages.at(id)
        : messages.find(message => message.id === id || message.message_id === Number(id));
  };
  const bind = (options: CompatVariableOptions = {}, writing = false) => {
    const snapshot = bridge.snapshot(),
      type = options.type ?? 'chat';
    if (type === 'preset' || type === 'character') {
      const resource = bridge.clone(snapshot.resourceVariables[type]);
      if (writing && !resource.id) throw new Error('当前会话没有可写角色资源');
      return {
        values: resource.values,
        save: async (values: JsonObject) => {
          // The runtime port validates resource-write responses before resolving the request.
          const saved = (await bridge.request('replaceResourceVariables', {
            type,
            id: resource.id,
            expectedRevision: resource.revision,
            expectedContentHash: resource.contentHash,
            values,
          })) as RuntimeResourceVariableWrite;
          bridge.confirmResource(type, saved);
          return bridge.clone(saved.values);
        },
      };
    }
    let target: VariableTarget;
    if (type === 'global') target = { type: 'global' };
    else if (type === 'chat' || type === 'local') target = { type: 'session' };
    else if (type === 'message') {
      const message = messageAt(options.message_id);
      if (!message) throw new Error('消息不存在');
      if (message.role === 'user') {
        if (writing) throw new Error('用户消息没有可写候选快照');
        return {
          values: bridge.clone(
            toMvuPacket({ values: message.variables, ...(message.mvu === undefined ? {} : { mvu: message.mvu }) }),
          ),
          save: async (): Promise<JsonObject> => {
            throw new Error('用户消息没有可写候选快照');
          },
        };
      }
      const candidateId =
        options.candidate_id ??
        (options.swipe_id !== undefined ? message.candidates[options.swipe_id]?.id : message.activeCandidateId);
      if (!candidateId || !message.candidates.some(candidate => candidate.id === candidateId))
        throw new Error('消息候选不存在');
      target = { type: 'message', messageId: message.id, candidateId };
    } else throw new Error(`不支持的变量作用域：${type}`);
    const read = native.readSnapshot(target),
      bound = native.editTarget(read, target);
    return {
      values: toMvuPacket(read),
      save: async (values: JsonObject) => {
        const replacement = read.mvu === undefined ? { values } : fromMvuPacket(values, read);
        const result = await native.api.replace({ target: bound, ...replacement, expectedRevision: read.revision });
        if (result.failed.length) throw new Error(result.failed.map(failure => failure.reason).join('; '));
        return bridge.clone(toMvuPacket(result));
      },
    };
  };
  const getVariables = (options: CompatVariableOptions = {}) => bridge.clone(bind(options).values);
  const replaceVariables = async (values: JsonObject, options: CompatVariableOptions = {}) => {
    const binding = bind(options, true);
    native.validateJson(values);
    await binding.save(bridge.clone(values));
  };
  const updateVariablesWith = async (
    updater: (values: JsonObject) => JsonObject | Promise<JsonObject>,
    options: CompatVariableOptions = {},
  ) => {
    const binding = bind(options, true),
      result = updater(bridge.clone(binding.values)),
      values = typeof (result as Promise<JsonObject>)?.then === 'function' ? await result : (result as JsonObject);
    native.validateJson(values);
    return binding.save(bridge.clone(values));
  };
  const insertOrAssignVariables = async (values: JsonObject, options: CompatVariableOptions = {}) => {
    native.validateJson(values);
    return updateVariablesWith(current => merge(current, values, true), options);
  };
  const insertVariables = async (values: JsonObject, options: CompatVariableOptions = {}) => {
    native.validateJson(values);
    return updateVariablesWith(current => merge(current, values, false), options);
  };
  const deleteVariable = async (path: string, options: CompatVariableOptions = {}) => {
    let deleted = false;
    const variables = await updateVariablesWith(values => {
      const parts = parsePath(path);
      if (!parts.length) throw new Error('不能删除变量根');
      let parent: any = values;
      for (const part of parts.slice(0, -1)) {
        if (!parent || typeof parent !== 'object' || !Object.hasOwn(parent, part)) {
          deleted = true;
          return values;
        }
        parent = parent[part];
      }
      let key = parts.at(-1)!;
      if (
        Array.isArray(parent) &&
        typeof key === 'string' &&
        /^(0|[1-9][0-9]*)$/.test(key) &&
        Number.isSafeInteger(Number(key))
      )
        key = Number(key);
      if (parent && typeof parent === 'object') {
        if (Array.isArray(parent) && typeof key === 'number' && Object.hasOwn(parent, key)) parent.splice(key, 1);
        else delete parent[key];
      }
      deleted = true;
      return values;
    }, options);
    return { variables, delete_occurred: deleted };
  };
  const getAllVariables = () => {
    const snapshot = bridge.snapshot();
    // Reference aggregation: global, character, chat, then selected message dictionaries in history order.
    const result: JsonObject = {};
    for (const dictionary of [
      snapshot.globals,
      snapshot.resourceVariables.character.values,
      toMvuPacket({ values: snapshot.variables, ...(snapshot.mvu === undefined ? {} : { mvu: snapshot.mvu }) }),
      ...snapshot.messages
        .filter(message => message.role === 'assistant')
        .map(message =>
          toMvuPacket({ values: message.variables, ...(message.mvu === undefined ? {} : { mvu: message.mvu }) }),
        ),
    ])
      for (const [key, value] of Object.entries(dictionary))
        Object.defineProperty(result, key, {
          value: bridge.clone(value),
          enumerable: true,
          writable: true,
          configurable: true,
        });
    return result;
  };
  const currentOptions = (): CompatVariableOptions =>
    identity.messageId && identity.candidateId
      ? { type: 'message', message_id: identity.messageId, candidate_id: identity.candidateId }
      : { type: 'chat' };
  const registerVariableSchema = (schema: unknown, options: VariableSchemaOptions) => {
    if (!hooks.registerVariableSchema) throw new Error('当前环境不支持变量 UI 结构注册');
    hooks.registerVariableSchema(schema, options);
  };
  const parseMessage = async (message: string, oldData: JsonObject): Promise<JsonObject> => {
    native.validateJson(oldData);
    if (!object(oldData)) throw new Error('变量根必须是 JSON 对象');
    const before = bridge.clone(oldData),
      working = bridge.clone(before);
    await hooks.emit?.(eventNames.VARIABLE_UPDATE_STARTED, working);
    native.validateJson(working);
    // MVU runtime ports return the evaluator's validated result contract.
    const parsed = (await bridge.request('mvuParseCommands', {
      text: message,
      state: fromMvuPacket(bridge.clone(working)),
    })) as MvuEvaluationResult;
    if (!parsed.ok) {
      const error = Object.assign(new Error(parsed.error.reason), parsed.error);
      bridge.report(error);
      throw error;
    }
    for (const diagnostic of parsed.errors) bridge.report(Object.assign(new Error(diagnostic.reason), diagnostic));
    const parsedPacket = toMvuPacket(parsed.state);
    for (const key of Object.keys(working)) if (!Object.hasOwn(parsedPacket, key)) delete working[key];
    for (const [key, value] of Object.entries(bridge.clone(parsedPacket)))
      Object.defineProperty(working, key, { value, enumerable: true, writable: true, configurable: true });
    const commands = bridge.clone(parsed.commands ?? []);
    await hooks.emit?.(eventNames.COMMAND_PARSED, working, commands, message);
    native.validateJson(working);
    native.validateJson(commands);
    const evaluateStage = async (messagePhase: 'begin' | 'command' | 'end', stageCommands: MvuCommand[]) => {
      const result = (await bridge.request('mvuParseMessage', {
        text: message,
        state: fromMvuPacket(bridge.clone(working)),
        commands: bridge.clone(stageCommands),
        messagePhase,
        messageBefore: fromMvuPacket(bridge.clone(before)),
      })) as MvuEvaluationResult;
      if (!result.ok) {
        const error = Object.assign(new Error(result.error.reason), result.error);
        bridge.report(error);
        throw error;
      }
      const packet = toMvuPacket(result.state);
      for (const key of Object.keys(working)) if (!Object.hasOwn(packet, key)) delete working[key];
      for (const [key, value] of Object.entries(bridge.clone(packet)))
        Object.defineProperty(working, key, { value, enumerable: true, writable: true, configurable: true });
      if (messagePhase === 'begin' && result.commands)
        commands.splice(0, commands.length, ...bridge.clone(result.commands));
      for (const diagnostic of result.errors) bridge.report(Object.assign(new Error(diagnostic.reason), diagnostic));
      for (const event of result.events) {
        if (event.name === eventNames.VARIABLE_UPDATE_STARTED || event.name === eventNames.COMMAND_PARSED) continue;
        const args: unknown[] = bridge.clone(event.args);
        if (event.name === eventNames.SINGLE_VARIABLE_UPDATED) args[0] = working.stat_data;
        else if (event.name === eventNames.COMMAND_PARSED + '_for_zod') {
          args[0] = working;
          args[1] = commands;
        } else if (
          event.name === eventNames.VARIABLE_UPDATE_ENDED ||
          event.name === eventNames.VARIABLE_UPDATE_ENDED + '_for_zod'
        ) {
          args[0] = working;
          args[1] = bridge.clone(before);
        } else if (event.name === eventNames.BEFORE_MESSAGE_UPDATE && object(args[0]))
          args[0] = { ...args[0], variables: working };
        else if (object(args[0]) && Object.hasOwn(args[0], 'stat_data')) args[0] = working;
        await hooks.emit?.(event.name, ...args);
      }
      native.validateJson(working);
      native.validateJson(commands);
    };
    await evaluateStage('begin', commands);
    // Never evaluate the next command until mutable browser callbacks have settled.
    for (const command of commands) await evaluateStage('command', [command]);
    await evaluateStage('end', commands);
    native.validateJson(working);
    return working;
  };
  const mvu = {
    events: bridge.clone(eventNames),
    parseMessage,
    getMvuData: (options: CompatVariableOptions = {}) => getVariables(options),
    replaceMvuData: (values: JsonObject, options: CompatVariableOptions = {}) => replaceVariables(values, options),
    getCurrentMvuData: () => getVariables(currentOptions()),
    replaceCurrentMvuData: async (values: JsonObject) => {
      await replaceVariables(values, currentOptions());
    },
  };
  return {
    api: Object.assign(native.api, hooks.registerVariableSchema ? { registerVariableSchema } : {}),
    tavern: {
      getVariables,
      getAllVariables,
      replaceVariables,
      insertOrAssignVariables,
      insertVariables,
      updateVariablesWith,
      deleteVariable,
      registerVariableSchema,
    },
    mvu,
  };
}

export interface VariableBindingsTemplateApi<Options> {
  getvar(key: string | null, options?: Options): JsonValue | undefined;
  setvar(key: string | null, value: JsonValue | undefined, options?: Options): JsonValue | undefined;
  incvar(key: string, value?: number, options?: Options): JsonValue | undefined;
  decvar(key: string, value?: number, options?: Options): JsonValue | undefined;
  reloadCache(): JsonObject;
  reloadInitial(): JsonObject;
}

/** Sole variable-global installer, also serialized into authored-script realms. */
export function installVariableBindings<Options>(
  root: Record<string, unknown>,
  bindings: VariableBindings,
  templateApi?: VariableBindingsTemplateApi<Options>,
): void {
  const object = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);
  const canAssign = (key: string) => {
    const descriptor = Object.getOwnPropertyDescriptor(root, key);
    return !descriptor || descriptor.writable || descriptor.configurable;
  };
  root.airp = { ...(object(root.airp) ? root.airp : {}), variables: bindings.api };
  for (const [key, value] of Object.entries(bindings.tavern)) if (canAssign(key)) root[key] = value;
  if (canAssign('TavernHelper')) {
    const existing = object(root.TavernHelper) ? root.TavernHelper : {};
    root.TavernHelper = {
      ...bindings.tavern,
      ...existing,
      ...Object.fromEntries(
        Object.entries(bindings.tavern).filter(([key]) => !Object.hasOwn(existing, key) || key !== 'registerVariableSchema'),
      ),
    };
  }
  if (canAssign('Mvu')) root.Mvu = bindings.mvu;
  if (templateApi) {
    root.getvar = templateApi.getvar;
    root.setvar = templateApi.setvar;
    root.incvar = templateApi.incvar;
    root.decvar = templateApi.decvar;
    root.reloadVariables = templateApi.reloadCache;
    root.reloadInitialVariables = templateApi.reloadInitial;
    Object.defineProperty(root, 'variables', { get: () => templateApi.getvar(null), configurable: true });
  }
}

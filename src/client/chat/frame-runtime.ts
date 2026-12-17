import { createFrameVariables } from './frame-variables.js';
import { createVariableBindings, installVariableBindings } from '../../shared/variables/script-variable-bindings.js';
import type { VariableSchemaOptions } from '../../shared/variables/script-variable-bindings.js';
import { MVU_EVENTS } from '../../shared/mvu/mvu.js';
import type { RuntimeResourceVariables, RuntimeSnapshot } from '../../shared/core/message-runtime.js';
import type { VariableRead, VariableSource, VariableWrite } from '../../shared/variables/variables.js';
import type { JsonObject, JsonValue } from '../../shared/core/model.js';
import { applyVariableStatePatch, diffVariableState } from '../../shared/variables/variable-runtime.js';
import { toMvuPacket, fromMvuPacket } from '../../shared/mvu/mvu-packet.js';
import type {
  applyVariableStatePatch as ApplyVariableStatePatch,
  diffVariableState as DiffVariableState,
} from '../../shared/variables/variable-runtime.js';
import type { toMvuPacket as ToMvuPacket, fromMvuPacket as FromMvuPacket } from '../../shared/mvu/mvu-packet.js';
import { sameVariableRevision, sameVariableSource } from '../../shared/variables/variables.js';
import type {
  sameVariableRevision as SameVariableRevision,
  sameVariableSource as SameVariableSource,
} from '../../shared/variables/variables.js';
import { confirmRuntimeVariableWrite } from '../../shared/core/message-runtime.js';
import type { confirmRuntimeVariableWrite as ConfirmRuntimeVariableWrite } from '../../shared/core/message-runtime.js';

export interface FrameIdentity {
  token: string;
  sessionId: string;
  messageId: string;
  candidateId: string;
  part: number;
}
export interface FrameRequest {
  type: 'airp:request';
  token: string;
  requestId: number;
  method: string;
  args: JsonObject;
  revision: number;
}
declare const __AIRP_FRAME_LIBRARIES__: string;

/** Self-contained: serialized into a separate browser realm before authored scripts. */
function bootstrapFrame(
  identity: FrameIdentity,
  initial: RuntimeSnapshot,
  variableFactory: typeof createFrameVariables,
  bindingsFactory: typeof createVariableBindings,
  installBindings: typeof installVariableBindings,
  mvuEvents: typeof MVU_EVENTS,
  patchFactory: (clone: <T>(value: T) => T) => {
    patch: typeof ApplyVariableStatePatch;
    diff: typeof DiffVariableState;
  },
  toMvuPacket: typeof ToMvuPacket,
  fromMvuPacket: typeof FromMvuPacket,
  sameVariableRevision: typeof SameVariableRevision,
  sameVariableSource: typeof SameVariableSource,
  confirmFactory: (same: typeof SameVariableSource) => typeof ConfirmRuntimeVariableWrite,
) {
  const root = window as unknown as Record<string, any>;
  const channel = parent === window ? undefined : new MessageChannel();
  const post = (data: Record<string, unknown>) => {
    const message = { ...data, token: identity.token };
    if (channel) channel.port1.postMessage(message);
    else parent.postMessage(message, '*');
  };
  let snapshot = initial,
    sequence = 0;
  const pending = new Map<
    number,
    { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> | undefined }
  >();
  const events = new Map<string, Set<(...args: any[]) => any>>();
  const clone = (value: any) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  const { patch: applyVariableStatePatch, diff: diffVariableState } = patchFactory(clone);
  const confirmRuntimeVariableWrite = confirmFactory(sameVariableSource);
  const request = (method: string, args: Record<string, any> = {}) =>
    new Promise<any>((resolve, reject) => {
      const requestId = ++sequence;
      // Generation follows the host's completion/cancellation lifecycle, which can exceed 30 seconds.
      const timer =
        method === 'generate'
          ? undefined
          : setTimeout(() => {
              pending.delete(requestId);
              reject(new Error(`AIRP ${method}请求超时`));
            }, 30000);
      pending.set(requestId, { resolve, reject, timer });
      post({ type: 'airp:request', requestId, method, args, revision: snapshot.revision });
    });
  const emitLocal = (event: string, ...args: any[]) =>
    Promise.all([...(events.get(event) ?? [])].map(fn => Promise.resolve().then(() => fn(...args))));
  const uiSchemas: Partial<Record<VariableSchemaOptions['type'], JsonObject>> = {};
  const queuedMvu: Array<Array<{ name: string; args: unknown[] }>> = [];
  let mvuReady = false,
    mvuNotifications: Promise<void> = Promise.resolve();
  const jsonObject = (value: unknown): value is JsonObject =>
    !!value && typeof value === 'object' && !Array.isArray(value);
  function equalJson(a: JsonValue | undefined, b: JsonValue | undefined): boolean {
    if (a === b) return true;
    if (Array.isArray(a) && Array.isArray(b))
      return a.length === b.length && a.every((value, index) => equalJson(value, b[index]));
    if (!jsonObject(a) || !jsonObject(b)) return false;
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && equalJson(a[key], b[key]))
    );
  }
  function queueMvu(notifications: Array<{ name: string; args: unknown[] }>) {
    if (!mvuReady) {
      queuedMvu.push(notifications);
      return;
    }
    mvuNotifications = mvuNotifications
      .then(async () => {
        for (const notification of notifications)
          await emitLocal(notification.name, ...notification.args.map(value => clone(value)));
      })
      .catch(reportError);
  }
  function notifyMvu(before: JsonObject, after: JsonObject) {
    if ((!Object.hasOwn(before, 'stat_data') && !Object.hasOwn(after, 'stat_data')) || equalJson(before, after)) return;
    const previous: JsonObject = clone(before),
      next: JsonObject = clone(after);
    const notifications: Array<{ name: string; args: unknown[] }> = [
      { name: mvuEvents.VARIABLE_UPDATE_STARTED, args: [previous] },
    ];
    const visit = (oldValue: JsonValue | undefined, newValue: JsonValue | undefined, path: string): void => {
      if (equalJson(oldValue, newValue)) return;
      if (jsonObject(oldValue) || jsonObject(newValue)) {
        if ((oldValue === undefined || jsonObject(oldValue)) && (newValue === undefined || jsonObject(newValue))) {
          const keys = new Set([...Object.keys(oldValue ?? {}), ...Object.keys(newValue ?? {})]);
          if (keys.size) {
            for (const key of keys) {
              const child =
                /^[^\s.\[\]"\\\u0000-\u001f]+$/u.test(key) && !/^[0-9]+$/.test(key)
                  ? `${path ? `${path}.` : ''}${key}`
                  : `${path}[${JSON.stringify(key)}]`;
              visit(
                oldValue && Object.hasOwn(oldValue, key) ? oldValue[key] : undefined,
                newValue && Object.hasOwn(newValue, key) ? newValue[key] : undefined,
                child,
              );
            }
            return;
          }
        }
      }
      notifications.push({ name: mvuEvents.SINGLE_VARIABLE_UPDATED, args: [next.stat_data, path, oldValue, newValue] });
    };
    visit(previous.stat_data, next.stat_data, '');
    notifications.push({ name: mvuEvents.VARIABLE_UPDATE_ENDED, args: [next, previous] });
    queueMvu(notifications);
  }
  function notifyMvuSnapshot(before: RuntimeSnapshot) {
    const previous = new Map(before.messages.map(message => [message.id, message]));
    let effectiveCovered = false;
    const notify = (oldValues: JsonObject, newValues: JsonObject) => {
      if (
        equalJson(oldValues, toMvuPacket({ values: before.variables, mvu: before.mvu })) &&
        equalJson(newValues, toMvuPacket({ values: snapshot.variables, mvu: snapshot.mvu }))
      )
        effectiveCovered = true;
      notifyMvu(oldValues, newValues);
    };
    for (const message of snapshot.messages) {
      if (message.role !== 'assistant') continue;
      const old = previous.get(message.id),
        switched = old?.activeCandidateId !== message.activeCandidateId;
      if (!old || switched)
        notify(
          toMvuPacket(old ? { values: old.variables, mvu: old.mvu } : { values: before.variables, mvu: before.mvu }),
          toMvuPacket({ values: message.variables, mvu: message.mvu }),
        );
      for (const candidate of message.candidates) {
        if ((!old || switched) && candidate.id === message.activeCandidateId) continue;
        const oldCandidate = old?.candidates.find(item => item.id === candidate.id);
        notify(
          toMvuPacket(
            oldCandidate?.stateAfter ??
              (old ? { values: old.variables, mvu: old.mvu } : { values: before.variables, mvu: before.mvu }),
          ),
          toMvuPacket(candidate.stateAfter),
        );
      }
    }
    if (!effectiveCovered)
      notifyMvu(
        toMvuPacket({ values: before.variables, mvu: before.mvu }),
        toMvuPacket({ values: snapshot.variables, mvu: snapshot.mvu }),
      );
    notifyMvu(before.globals, snapshot.globals);
    for (const type of ['preset', 'character'] as const)
      notifyMvu(before.resourceVariables[type].values, snapshot.resourceVariables[type].values);
    return previous;
  }
  function uiSchema(source: VariableSource): JsonObject | undefined {
    return source.type === 'global'
      ? uiSchemas.global
      : source.type === 'message'
        ? (uiSchemas.message ?? uiSchemas.chat)
        : uiSchemas.chat;
  }
  function withUiSchema(read: VariableRead): VariableRead {
    const registered = uiSchema(read.source);
    if (!registered) return read;
    if (read.kind === 'all') return { ...read, schema: clone(registered) };
    return {
      ...read,
      entries: read.entries.map(entry => {
        let schema: JsonObject | undefined = registered;
        for (const key of parsePath(entry.path)) {
          if (!schema) break;
          const properties: JsonValue | undefined = schema.properties;
          const child: JsonValue | undefined =
            schema.type === 'array'
              ? Array.isArray(schema.prefixItems)
                ? (schema.prefixItems[Number(key)] ?? schema.items)
                : schema.items
              : jsonObject(properties) && Object.hasOwn(properties, key)
                ? properties[key]
                : schema.additionalProperties;
          schema = jsonObject(child) ? child : undefined;
        }
        const result = { ...entry };
        delete result.schema;
        if (schema) result.schema = clone(schema);
        return result;
      }),
    };
  }
  function registerVariableSchema(schema: unknown, options: VariableSchemaOptions) {
    if (!options || !['chat', 'global', 'message'].includes(options.type))
      throw new Error('不支持的变量 UI 结构作用域');
    let registered: unknown = schema;
    if (schema && typeof schema === 'object' && 'safeParse' in schema && typeof schema.safeParse === 'function') {
      const convert: unknown = root.z?.toJSONSchema;
      if (typeof convert !== 'function') throw new Error('Zod UI 结构转换库尚未加载');
      registered = convert(schema, { io: 'input', unrepresentable: 'any' });
    }
    variables.validateJson(registered);
    if (!jsonObject(registered)) throw new Error('变量 UI 结构必须是 JSON 对象或 Zod 结构');
    uiSchemas[options.type] = clone(registered);
    variables.refresh();
  }
  const floor = (id: any = identity.messageId) => {
    if (id === 'latest' || id === -1) return snapshot.messages.at(-1);
    if (typeof id === 'number')
      return id < 0 ? snapshot.messages.at(id) : snapshot.messages.find(message => message.message_id === id);
    return (
      snapshot.messages.find(message => message.id === id) ??
      (/^\d+$/.test(String(id)) ? snapshot.messages.find(message => message.message_id === Number(id)) : undefined)
    );
  };
  const current = () => floor(identity.messageId);
  const toPath = root._?.toPath;
  const parsePath = (path: string): Array<string | number> => {
    if (!toPath) throw new Error('酒馆变量路径库尚未加载');
    return toPath(path);
  };
  const variableBridge = {
    snapshot: () => {
      const schema = uiSchema(snapshot.variableSource);
      return schema ? { ...snapshot, variableSchema: schema } : snapshot;
    },
    request: async (method: string, args: Record<string, unknown>) => {
      const result: unknown = await request(method, args);
      return method === 'variables.get' && args.includeSchema === true ? withUiSchema(result as VariableRead) : result;
    },
    clone,
    report: reportError,
    confirm: confirmVariables,
    confirmResource,
    patch: applyVariableStatePatch,
    diff: diffVariableState,
    sameRevision: sameVariableRevision,
  };
  const variables = variableFactory(variableBridge),
    bindings = bindingsFactory({
      bridge: variableBridge,
      native: variables,
      identity,
      parsePath,
      eventNames: mvuEvents,
      toMvuPacket,
      fromMvuPacket,
      hooks: { emit: emitLocal, registerVariableSchema },
    });
  installBindings(root, bindings);
  root.getCurrentMessageId = () => current()?.message_id ?? -1;
  root.getScriptId = () => identity.messageId;
  root.getCurrentScriptId = root.getScriptId;
  root.getChatMessages = (range: any = 'latest', options: any = {}) => {
    let list: RuntimeSnapshot['messages'];
    if (typeof range === 'string' && range.includes('-') && /^\d+-\d+$/.test(range)) {
      const [start, end] = range.split('-').map(Number);
      list = snapshot.messages.filter(message => message.message_id >= start && message.message_id <= end);
    } else {
      const message = floor(range);
      list = message ? [message] : [];
    }
    return clone(
      list
        .filter(message => !options.role || options.role === 'all' || options.role === message.role)
        .map(message => ({
          ...message,
          variables: toMvuPacket({ values: message.variables, mvu: message.mvu }),
          swipe_id: message.activeCandidateIndex,
          swipes: message.candidates?.map(item => item.text) ?? [],
        })),
    );
  };
  root.setChatMessages = async (messages: any[]) => {
    for (const item of messages) {
      const message = floor(item.message_id);
      if (!message) throw new Error('消息不存在');
      await request('editMessage', {
        messageId: message.id,
        ...(message.activeCandidateId ? { candidateId: message.activeCandidateId } : {}),
        text: item.message,
      });
    }
  };
  root.eventOn = (event: string, listener: (...args: any[]) => any) => {
    let listeners = events.get(event);
    if (!listeners) {
      listeners = new Set();
      events.set(event, listeners);
    }
    listeners.add(listener);
    return { stop: () => listeners!.delete(listener) };
  };
  root.eventOnce = (event: string, listener: (...args: any[]) => any) => {
    const subscription = root.eventOn(event, (...args: any[]) => {
      subscription.stop();
      return listener(...args);
    });
    return subscription;
  };
  root.eventRemoveListener = (event: string, listener: (...args: any[]) => any) => events.get(event)?.delete(listener);
  root.eventClearAll = () => events.clear();
  root.eventEmit = async (event: string, ...args: any[]) => {
    await emitLocal(event, ...args);
    await request('emitEvent', { event, args });
  };
  root.waitGlobalInitialized = async (name: string) => {
    if (root[name] !== undefined) return root[name];
    return new Promise(resolve => {
      const interval = setInterval(() => {
        if (root[name] !== undefined) {
          clearInterval(interval);
          resolve(root[name]);
        }
      }, 50);
      addEventListener('pagehide', () => clearInterval(interval), { once: true });
    });
  };
  root.getWorldbookNames = () => snapshot.worldbooks.map(book => book.name);
  root.getWorldbook = (name: string) => request('getWorldbook', { name });
  root.getCharWorldbookNames = () => ({
    primary: snapshot.worldbooks.find(book => book.sources.includes('character-primary'))?.name ?? null,
    additional: snapshot.worldbooks.filter(book => book.sources.includes('character-auxiliary')).map(book => book.name),
  });
  root.triggerSlash = (command: string) => request('executeSlash', { command });
  root.triggerSlashWithOptions = root.triggerSlash;
  root.generate = (config: any = {}) => request('generate', { config });
  root.generateRaw = async () => {
    throw new Error('generateRaw 的独立提示词请求尚未接入；generate 使用 user_input 并保存到聊天。');
  };
  root.getInputText = () => request('getInput');
  root.setInputText = (text: string) => request('setInput', { text });
  root.triggerGeneration = () => request('generate', { config: {} });
  root.TavernHelper = {
    ...root.TavernHelper,
    getScriptId: root.getScriptId,
    getCurrentScriptId: root.getCurrentScriptId,
    getChatMessages: root.getChatMessages,
    getCurrentMessageId: root.getCurrentMessageId,
    eventOn: root.eventOn,
    eventOnce: root.eventOnce,
    eventEmit: root.eventEmit,
    eventRemoveListener: root.eventRemoveListener,
    eventClearAll: root.eventClearAll,
    waitGlobalInitialized: root.waitGlobalInitialized,
    generate: root.generate,
    generateRaw: root.generateRaw,
    triggerSlash: root.triggerSlash,
    getWorldbook: root.getWorldbook,
    getWorldbookNames: root.getWorldbookNames,
    getCharWorldbookNames: root.getCharWorldbookNames,
  };
  const tavernEvents = {
    MESSAGE_RECEIVED: 'message_received',
    MESSAGE_SENT: 'message_sent',
    MESSAGE_UPDATED: 'message_updated',
    MESSAGE_SWIPED: 'message_swiped',
    CHAT_CHANGED: 'chat_id_changed',
    GENERATION_STARTED: 'generation_started',
    GENERATION_ENDED: 'generation_ended',
  };
  root.tavern_events = tavernEvents;
  root.SillyTavern = {
    getContext: () => ({
      chat: clone(
        snapshot.messages.map(message => ({
          ...message,
          variables: toMvuPacket({ values: message.variables, mvu: message.mvu }),
        })),
      ),
      chatId: snapshot.sessionId,
      chatMetadata: { variables: clone(toMvuPacket({ values: snapshot.variables, mvu: snapshot.mvu })) },
      characters: [snapshot.characterData],
      characterId: 0,
      name2: current()?.name ?? '',
      eventTypes: tavernEvents,
      eventSource: {
        on: root.eventOn,
        once: root.eventOnce,
        removeListener: root.eventRemoveListener,
        emit: root.eventEmit,
      },
      getCurrentChatId: () => snapshot.sessionId,
    }),
  };
  const receive = ({ data }: MessageEvent) => {
    if (!data || data.token !== identity.token) return;
    if (data.type === 'airp:result') {
      const operation = pending.get(data.requestId);
      if (!operation) return;
      clearTimeout(operation.timer);
      pending.delete(data.requestId);
      if (data.snapshot?.sessionId === identity.sessionId) applySnapshot(data.snapshot);
      if (data.error)
        operation.reject(
          Object.assign(new Error(data.error), typeof data.errorCode === 'string' ? { code: data.errorCode } : {}),
        );
      else operation.resolve(data.result);
    } else if (data.type === 'airp:snapshot' && data.snapshot?.sessionId === identity.sessionId) {
      applySnapshot(data.snapshot);
    } else if (data.type === 'airp:variables') void variables.applyDelta(data.delta).catch(reportError);
    else if (data.type === 'airp:event') {
      if (data.event === 'airp:variables') void variables.applyDelta(data.args[0]).catch(reportError);
      else void emitLocal(data.event, ...(data.args ?? [])).catch(reportError);
    } else if (data.type === 'airp:viewport')
      document.documentElement.style.setProperty('--TH-viewport-height', `${data.height}px`);
    else if (data.type === 'airp:theme') {
      document.documentElement.style.colorScheme = data.dark ? 'dark' : 'light';
      document.documentElement.style.setProperty('--airp-host-background', data.background ?? 'transparent');
      document.documentElement.style.setProperty('--airp-host-color', data.color);
      if (typeof data.fontFamily === 'string')
        document.documentElement.style.setProperty('--airp-host-font-family', data.fontFamily);
    }
  };
  if (channel) channel.port1.onmessage = receive;
  else addEventListener('message', event => {
    if (event.source === parent) receive(event);
  });
  function applySnapshot(next: RuntimeSnapshot) {
    const before = snapshot;
    const globals =
      next.globalsRevision >= snapshot.globalsRevision
        ? { globals: next.globals, globalsRevision: next.globalsRevision }
        : { globals: snapshot.globals, globalsRevision: snapshot.globalsRevision };
    const resourceVariables = { ...snapshot.resourceVariables };
    for (const type of ['preset', 'character'] as const) {
      const incoming = next.resourceVariables[type],
        current = snapshot.resourceVariables[type];
      if (incoming.id === current.id ? incoming.revision >= current.revision : next.revision >= snapshot.revision)
        resourceVariables[type] = incoming;
    }
    snapshot = { ...(next.revision >= snapshot.revision ? next : snapshot), ...globals, resourceVariables };
    const previous = notifyMvuSnapshot(before);
    variables.refresh();
    for (const message of snapshot.messages) {
      const old = previous.get(message.id);
      if (!old)
        void emitLocal(
          message.role === 'user' ? tavernEvents.MESSAGE_SENT : tavernEvents.MESSAGE_RECEIVED,
          message.message_id,
        ).catch(reportError);
      else if (message.activeCandidateId !== old.activeCandidateId)
        void emitLocal(tavernEvents.MESSAGE_SWIPED, message.message_id).catch(reportError);
      else if (message.message !== old.message)
        void emitLocal(tavernEvents.MESSAGE_UPDATED, message.message_id).catch(reportError);
    }
  }
  function confirmResource(type: 'preset' | 'character', resource: RuntimeResourceVariables) {
    const current = snapshot.resourceVariables[type];
    // Equal revisions can carry an external file edit; preserve its different content identity.
    if (
      resource.id === current.id &&
      (resource.revision > current.revision ||
        (resource.revision === current.revision && resource.contentHash === current.contentHash))
    )
      snapshot = {
        ...snapshot,
        resourceVariables: {
          ...snapshot.resourceVariables,
          [type]: {
            id: resource.id,
            revision: resource.revision,
            contentHash: resource.contentHash,
            values: clone(resource.values),
          },
        },
      };
    notifyMvu(current.values, snapshot.resourceVariables[type].values);
  }
  function confirmVariables(write: VariableWrite) {
    const before = snapshot;
    snapshot = confirmRuntimeVariableWrite(snapshot, write);
    const source = write.source;
    if (source.type === 'global') notifyMvu(before.globals, snapshot.globals);
    else if (source.type === 'message') {
      const previous = before.messages
        .find(message => message.id === source.messageId)
        ?.candidates.find(candidate => candidate.id === source.candidateId)?.stateAfter;
      const next = snapshot.messages
        .find(message => message.id === source.messageId)
        ?.candidates.find(candidate => candidate.id === source.candidateId)?.stateAfter;
      if (previous && next) notifyMvu(toMvuPacket(previous), toMvuPacket(next));
    } else
      notifyMvu(
        toMvuPacket({ values: before.variables, mvu: before.mvu }),
        toMvuPacket({ values: snapshot.variables, mvu: snapshot.mvu }),
      );
    variables.refresh();
  }
  function reportError(error: any) {
    post({ type: 'airp:error', message: String(error?.message ?? error) });
  }
  addEventListener('error', event => reportError(event.error ?? event.message));
  addEventListener('unhandledrejection', event => reportError(event.reason));
  addEventListener(
    'pagehide',
    () => {
      if (channel) {
        post({ type: 'airp:close' });
        channel.port1.close();
      }
      for (const operation of pending.values()) {
        clearTimeout(operation.timer);
        operation.reject(new Error('页面已卸载'));
      }
      pending.clear();
      events.clear();
      variables.dispose();
    },
    { once: true },
  );
  const measure = () => {
    const height = Math.ceil(
      Math.max(document.body?.scrollHeight ?? 0, document.body?.getBoundingClientRect().height ?? 0),
    );
    post({ type: 'airp:height', height });
  };
  const loaded = () => {
    const waiting = queuedMvu.splice(0);
    mvuReady = true;
    queueMvu([{ name: 'global_Mvu_initialized', args: [] }]);
    const message = initial.messages.find(item => item.id === identity.messageId),
      candidate = message?.candidates.find(item => item.id === identity.candidateId);
    const values = toMvuPacket(candidate?.stateAfter ?? { values: initial.variables, mvu: initial.mvu });
    if (Object.hasOwn(values, 'stat_data')) {
      queueMvu([
        {
          name: mvuEvents.VARIABLE_INITIALIZED,
          args: [clone(values), candidate ? message!.candidates.indexOf(candidate) : 0],
        },
      ]);
      notifyMvu({}, values);
    }
    for (const notifications of waiting) queueMvu(notifications);
    const scopeViewport = (rules: CSSRuleList) => {
      for (const rule of Array.from(rules)) {
        if ('cssRules' in rule) scopeViewport((rule as CSSGroupingRule).cssRules);
        if ('style' in rule) {
          const style = (rule as CSSStyleRule).style;
          for (const property of [
            'height',
            'min-height',
            'max-height',
            'block-size',
            'min-block-size',
            'max-block-size',
          ]) {
            const value = style.getPropertyValue(property);
            if (/100(?:d|s|l)?vh/i.test(value))
              style.setProperty(
                property,
                value.replace(/100(?:d|s|l)?vh/gi, 'var(--TH-viewport-height)'),
                style.getPropertyPriority(property),
              );
          }
        }
      }
    };
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        scopeViewport(sheet.cssRules);
      } catch {}
    }
    for (const element of document.querySelectorAll<HTMLElement>('[style]'))
      for (const property of ['height', 'min-height', 'max-height']) {
        const value = element.style.getPropertyValue(property);
        if (/100(?:d|s|l)?vh/i.test(value))
          element.style.setProperty(property, value.replace(/100(?:d|s|l)?vh/gi, 'var(--TH-viewport-height)'));
      }
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(measure);
      observer.observe(document.body);
      addEventListener('pagehide', () => observer.disconnect(), { once: true });
    }
    measure();
  };
  if (channel) parent.postMessage({ type: 'airp:ready', token: identity.token }, '*', [channel.port2]);
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', loaded, { once: true });
  else loaded();
}
const scriptJson = (value: unknown) =>
  JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
const frameSnapshots = new WeakMap<RuntimeSnapshot, RuntimeSnapshot>();
/** Strips host-only resource blobs never read synchronously inside an iframe. */
export function toFrameSnapshot(snapshot: RuntimeSnapshot): RuntimeSnapshot {
  let trimmed = frameSnapshots.get(snapshot);
  if (!trimmed) {
    trimmed = {
      ...snapshot,
      presetData: {},
      worldbooks: snapshot.worldbooks.map(({ data: _data, ...book }) => ({ ...book, data: {} })),
    };
    frameSnapshots.set(snapshot, trimmed);
  }
  return trimmed;
}
const serializedHistory = new WeakMap<RuntimeSnapshot, string>();
export function createFrameBootstrap(identity: FrameIdentity, snapshot: RuntimeSnapshot): string {
  let history = serializedHistory.get(snapshot);
  if (history === undefined) {
    history = scriptJson(toFrameSnapshot(snapshot));
    serializedHistory.set(snapshot, history);
  }
  return `(function(){const __name=(fn)=>fn;return (${bootstrapFrame.toString()})(${scriptJson(identity)},${history},(${createFrameVariables.toString()}),(${createVariableBindings.toString()}),(${installVariableBindings.toString()}),${scriptJson(MVU_EVENTS)},((structuredClone)=>({patch:(${applyVariableStatePatch.toString()}),diff:(${diffVariableState.toString()})})),(${toMvuPacket.toString()}),(${fromMvuPacket.toString()}),(${sameVariableRevision.toString()}),(${sameVariableSource.toString()}),((sameVariableSource)=>(${confirmRuntimeVariableWrite.toString()})));})();`;
}
export interface FrameDocumentOptions {
  transparent?: boolean;
  hideScrollbars?: boolean;
  inheritFont?: boolean;
  colorScheme?: 'light' | 'dark';
}
const inlineScript = (source: string) => `<script>${source.replace(/<\/script/gi, '<\\/script')}</script>`;
let bundledLibraryScript: string | undefined;
export function buildFrameDocument(
  source: string,
  identity: FrameIdentity,
  snapshot: RuntimeSnapshot,
  libraries?: string,
  options: FrameDocumentOptions = {},
): string {
  const scheme = options.colorScheme ?? 'light dark';
  const htmlBg = options.transparent ? 'transparent' : 'var(--airp-host-background,transparent)';
  const scrollbarCss = options.hideScrollbars
    ? 'html,body,*{scrollbar-width:none;scrollbar-gutter:auto}*::-webkit-scrollbar{display:none;width:0;height:0}'
    : '';
  const fontCss = options.inheritFont
    ? ':where(html){font-family:var(--airp-host-font-family,system-ui,sans-serif)}:where(button,input,select,textarea){font-family:inherit}'
    : '';
  const css = `<style>${scrollbarCss}${fontCss}html{color:var(--airp-host-color,inherit);background:${htmlBg};color-scheme:${scheme}}body{margin:0;padding:0;max-width:100%}*,*::before,*::after{box-sizing:border-box}</style>`;
  const libraryScript = libraries === undefined
    ? (bundledLibraryScript ??= inlineScript(typeof __AIRP_FRAME_LIBRARIES__ === 'undefined' ? '' : __AIRP_FRAME_LIBRARIES__))
    : inlineScript(libraries);
  const bootstrap = `${css}${libraryScript}<script>${createFrameBootstrap(identity, snapshot)}</script>`;
  if (/<head\b[^>]*>/i.test(source)) return source.replace(/<head\b[^>]*>/i, tag => `${tag}${bootstrap}`);
  if (/<html\b[^>]*>/i.test(source))
    return source.replace(/<html\b[^>]*>/i, tag => `${tag}<head><meta charset="utf-8">${bootstrap}</head>`);
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${bootstrap}</head><body>${source}</body></html>`;
}

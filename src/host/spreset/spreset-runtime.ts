import { createContext, Script } from 'node:vm';
import { ContractError, jsonObject } from '../../shared/core/model.js';
import type { EvaluationStamp, JsonObject } from '../../shared/core/model.js';
import type { ScriptVariableInput, ScriptVariableResult } from '../../shared/variables/script-variable-context.js';
import { variableStampSource } from '../variables/clock.js';
import { compileMvuSchemaScripts, mvuRealmBootstrap } from '../variables/mvu-rules.js';
import { variableRealmBootstrap, variableRuleScript } from '../variables/rule-runtime.js';
import { compileVariableDefinition } from '../variables/schema.js';
import { createScriptContext } from '../variables/script-context.js';
import { compileEjsSource } from '../runtime/template-runtime.js';

export interface SPresetRuntimeOptions {
  stamp?: EvaluationStamp;
  variables?: ScriptVariableInput;
  report?: (error: unknown) => void;
  /** Activated worldbook entries exposed to SillyTavern WORLD_INFO_ACTIVATED listeners. */
  activatedWorldInfo?: JsonObject[];
  /** Template snapshot globals exposed to ST-Prompt-Template EjsTemplate.prepareContext. */
  templateSnapshot?: JsonObject;
  /** Standard SillyTavern ctx.substituteParams macro evaluator. */
  substituteParams?: (
    text: string,
    state: { values: JsonObject; mvu?: JsonObject },
    globals: JsonObject,
  ) => string;
}
interface RuntimePort {
  ready: Promise<void>;
  arm(fn: unknown, argsJson: string, definition: boolean): string;
  settle(): Promise<string>;
  snapshot(): string;
  dispose(): void;
}

/** JSON-only script realm. It owns cloned browser data, never host callbacks or storage. */
export class SPresetRuntime {
  private readonly context;
  private readonly port: RuntimePort;

  constructor(snapshot: JsonObject, nowMs: number, options: SPresetRuntimeOptions = {}) {
    this.context = createContext(Object.create(null), { name: 'AIRP SPreset' });
    const variables = options.variables ?? createScriptContext();
    const prepared = variables.configuration
      ? compileVariableDefinition(variables.configuration.variableDefinition)
      : undefined;
    const rules = prepared?.definition.rulesSource;
    const compatibility = prepared?.definition.mvu;
    const compiledMvu = compatibility ? compileMvuSchemaScripts(compatibility) : undefined;
    const stampSource = options.stamp
      ? variableStampSource(options.stamp)
      : `(() => {
          const NativeDate = Date;
          globalThis.Date = class extends NativeDate {
            constructor(...args) { super(...(args.length ? args : [${nowMs}])); }
            static now() { return ${nowMs}; }
          };
        })();`;
    new Script(stampSource).runInContext(this.context, { timeout: 1000 });
    const data = JSON.stringify(JSON.stringify(snapshot));
    new Script(`
      globalThis.snapshot = JSON.parse(${data});
      globalThis.window = globalThis;
      globalThis.parent = globalThis;
      globalThis.top = globalThis;
      globalThis.SillyTavern = { getContext: () => snapshot.context };
      globalThis.console = { log() {}, debug() {}, info() {}, warn() {}, error() {} };
      globalThis.dispatchEvent = () => true;
      globalThis.CustomEvent = class { constructor(type, options) { this.type=type; this.detail=options?.detail; } };
      snapshot.context.getCurrentChatId = () => snapshot.context.chatId;
      snapshot.context.saveMetadataDebounced = () => {};
    `).runInContext(this.context, { timeout: 1000 });
    // Transient primitive-only host bridges, captured and deleted inside the bootstrap IIFE.
    (this.context as Record<string, unknown>).__airp_compile_ejs = (rawText: string): string => {
      try {
        return JSON.stringify({ ok: true, source: compileEjsSource(String(rawText ?? ''), true) });
      } catch (error) {
        return JSON.stringify({ ok: false, message: error instanceof Error ? error.message : String(error) });
      }
    };
    if (options.substituteParams) {
      const substitute = options.substituteParams;
      (this.context as Record<string, unknown>).__airp_substitute = (rawText: string, snapshotJson: string): string => {
        try {
          const snap = JSON.parse(String(snapshotJson ?? '{}')) as {
            state?: { values?: JsonObject; mvu?: JsonObject };
            globals?: JsonObject;
          };
          const state = {
            values: snap.state?.values ?? {},
            ...(snap.state?.mvu === undefined ? {} : { mvu: snap.state.mvu }),
          };
          return JSON.stringify({ ok: true, text: substitute(String(rawText ?? ''), state, snap.globals ?? {}) });
        } catch (error) {
          return JSON.stringify({ ok: false, message: error instanceof Error ? error.message : String(error) });
        }
      };
    }
    if (rules?.trim()) variableRuleScript(rules).runInContext(this.context, { timeout: 1000 });
    if (compiledMvu) {
      new Script(compiledMvu.source).runInContext(this.context, { timeout: 1000 });
      new Script(mvuRealmBootstrap()).runInContext(this.context, { timeout: 10000 });
    }
    new Script(variableRealmBootstrap()).runInContext(this.context, { timeout: 10000 });
    const modules = compiledMvu
      ? compiledMvu.keys
          .map(
            (key, index) =>
              `({factory:globalThis[${JSON.stringify(key)}],lines:${Math.max(1, compatibility!.schemaScripts[index].content.split('\n').length)}})`,
          )
          .join(',')
      : '';
    const variablePayload = JSON.stringify(JSON.stringify(variables));
    const preparedPayload = JSON.stringify(JSON.stringify(prepared ?? null));
    const compatibilityPayload = JSON.stringify(JSON.stringify(compatibility ?? null));
    const activatedWiPayload = JSON.stringify(JSON.stringify(options.activatedWorldInfo ?? null));
    const templateSnapshotPayload = JSON.stringify(JSON.stringify(options.templateSnapshot ?? {}));
    const bootstrapPort = `(() => {
      const native = globalThis.AIRPVariableRealm;
      const mvuRealm = globalThis.AIRPMvuRealm;
      delete globalThis.AIRPVariableRealm;
      const hostCompileEjs = globalThis.__airp_compile_ejs;
      const hostSubstitute = globalThis.__airp_substitute;
      delete globalThis.__airp_compile_ejs;
      delete globalThis.__airp_substitute;
      delete globalThis.AIRPMvuRealm;
      const ruleSource = globalThis.__rule;
      delete globalThis.__rule;
      const sources = [${modules}];
      for (const key of ${JSON.stringify(compiledMvu?.keys ?? [])}) delete globalThis[key];
      const input = JSON.parse(${variablePayload});
      const prepared = JSON.parse(${preparedPayload});
      const compatibility = JSON.parse(${compatibilityPayload});
      const mvu = mvuRealm && compatibility ? mvuRealm.createMvuEvaluator(${compiledMvu?.sourceLines ?? 1}, true) : undefined;
      let ready = Promise.resolve();
      if (mvu) {
        const initFailure = mvu.prepare({
          action: 'initialize',
          compatibility,
          state: input.state,
          actor: input.actor,
          nativeSchema: prepared.definition.schema,
        });
        if (initFailure) ready = Promise.reject(new Error(initFailure.reason));
        else ready = mvu.load(sources).then(() => {
          const auditFailure = mvu.audit();
          if (auditFailure) throw new Error(auditFailure.reason);
        });
      }
      let evaluator;
      if (prepared) {
        const module = { exports: {} };
        ((module, exports, require) => { ${prepared?.validatorSource ?? ''}\n })(module, module.exports, native.validatorHelper);
        evaluator = native.createEvaluator(
          prepared,
          module.exports,
          ruleSource,
          mvu ? state => mvu.parseValues(state) : undefined,
        );
      }
      const evaluate = (state, actor, operation) => {
        if (mvu) {
          const failure = mvu.prepare({ action: 'item', compatibility, state, actor, operation });
          if (failure) return { ok: false, error: { ...failure, index: 0, path: operation.path } };
        }
        return evaluator
          ? evaluator.evaluateItem({ state, actor, operation })
          : { ok: false, error: { code: 'operation', stage: 'operation', reason: 'Missing variable evaluator', index: 0, path: operation.path } };
      };
      const replace = (state, actor, replacement, replacementMvu) => {
        if (mvu) {
          const failure = mvu.prepare({
            action: 'replace',
            compatibility,
            state,
            actor,
            replacement,
            ...(replacementMvu === undefined ? {} : { mvu: replacementMvu }),
          });
          if (failure) return { ok: false, error: failure };
        }
        return evaluator
          ? evaluator.replace({ state, actor, replacement, ...(replacementMvu === undefined ? {} : { mvu: replacementMvu }) })
          : { ok: true, state: { ...state, values: replacement, ...(replacementMvu === undefined ? {} : { mvu: replacementMvu }) } };
      };
      const request = mvu
        ? async (method, args) => {
            await ready;
            const auditFailure = mvu.audit();
            if (auditFailure) return { ok: false, error: auditFailure };
            if (method === 'mvuParseCommands') {
              const failure = mvu.prepare({
                action: 'commands',
                compatibility,
                state: args.state,
                text: args.text,
                nativeSchema: prepared.definition.schema,
              });
              if (failure) return { ok: false, error: failure };
              const parsed = await mvu.evaluate({
                action: 'commands',
                compatibility,
                state: args.state,
                text: args.text,
                nativeSchema: prepared.definition.schema,
              });
              if (!parsed.ok) return parsed;
              const checked = evaluator.initialize(parsed.state);
              return checked.ok ? { ...parsed, state: checked.state } : checked;
            }
            if (method === 'mvuParseMessage') {
              const evalInput = {
                action: 'message',
                compatibility,
                state: args.state,
                text: args.text,
                actor: 'user',
                nativeSchema: prepared.definition.schema,
                ...(args.commands === undefined ? {} : { commands: args.commands }),
                ...(args.messagePhase === undefined ? {} : { messagePhase: args.messagePhase }),
                ...(args.messageBefore === undefined ? {} : { messageBefore: args.messageBefore }),
              };
              const failure = mvu.prepare(evalInput);
              if (failure) return { ok: false, error: failure };
              const evaluated = await mvu.evaluate(evalInput);
              if (!evaluated.ok) return evaluated;
              const checked = evaluator.initialize(evaluated.state);
              return checked.ok ? { ...evaluated, state: checked.state } : checked;
            }
            throw new Error('Unsupported variable request: ' + method);
          }
        : undefined;
      const variablePort = native.createScriptVariableBindings({
        ...input,
        clone: native.cloneVariableData,
        evaluate,
        replace,
        ...(request ? { request } : {}),
      });
      native.installVariableBindings(globalThis, variablePort.bindings);
      const cloneData = value => native.cloneVariableData(value);
      const activatedWi = JSON.parse(${activatedWiPayload});
      const templateSnapshot = JSON.parse(${templateSnapshotPayload});
      const eventTypes = {
        GENERATION_STARTED: 'generation_started',
        WORLD_INFO_ACTIVATED: 'world_info_activated',
      };
      const eventListeners = new Map();
      const removeEventListener = (event, fn) => {
        const list = eventListeners.get(event);
        if (!list) return snapshot.context.eventSource;
        eventListeners.set(event, list.filter(entry => entry.fn !== fn));
        return snapshot.context.eventSource;
      };
      const addEventListener = (event, fn, once = false) => {
        if (typeof event !== 'string' || typeof fn !== 'function') return snapshot.context.eventSource;
        const list = eventListeners.get(event) || [];
        const entry = { fn, once };
        list.push(entry);
        eventListeners.set(event, list);
        if (event === eventTypes.WORLD_INFO_ACTIVATED && Array.isArray(activatedWi) && activatedWi.length > 0) {
          if (once) removeEventListener(event, fn);
          fn(cloneData(activatedWi));
        }
        return snapshot.context.eventSource;
      };
      snapshot.context.eventTypes = eventTypes;
      snapshot.context.event_types = eventTypes;
      snapshot.context.eventSource = {
        on: (event, fn) => addEventListener(event, fn, false),
        once: (event, fn) => addEventListener(event, fn, true),
        off: removeEventListener,
        removeListener: removeEventListener,
        emit: (event, ...args) => {
          const list = [...(eventListeners.get(event) || [])];
          for (const entry of list) {
            if (entry.once) removeEventListener(event, entry.fn);
            entry.fn(...args);
          }
          return list.length > 0;
        },
      };
      snapshot.context.substituteParams = (rawText) => {
        const text = String(rawText ?? '');
        if (!text.includes('{{')) return text;
        if (typeof hostSubstitute === 'function') {
          const res = JSON.parse(hostSubstitute(text, JSON.stringify(variablePort.snapshot())));
          if (!res.ok) throw new Error(res.message);
          return String(res.text ?? '');
        }
        const user = String(snapshot.context.name1 ?? templateSnapshot.user ?? 'User');
        const char = String(snapshot.context.name2 ?? templateSnapshot.char ?? '');
        return text.replace(/\\{\\{\\s*user\\s*\\}\\}/gi, user).replace(/\\{\\{\\s*char\\s*\\}\\}/gi, char);
      };
      const pathParts = value => {
        const parts = Array.isArray(value)
          ? value
          : String(value).startsWith('/')
            ? String(value).slice(1).split('/').map(x => x.replaceAll('~1', '/').replaceAll('~0', '~'))
            : String(value).replace(/\\[(?:"([^"]+)"|'([^']+)'|(\\d+))\\]/g, (_, a, b, c) => '.' + (a ?? b ?? c)).split('.').filter(Boolean);
        if (parts.some(x => ['__proto__', 'prototype', 'constructor'].includes(x))) throw new Error('Unsafe variable path');
        return parts;
      };
      const getPath = (root, key, fallback) => {
        let value = root;
        for (const part of pathParts(key)) {
          if (value == null || typeof value !== 'object' || !Object.hasOwn(value, part)) return fallback;
          value = value[part];
        }
        return value;
      };
      const setPath = (root, key, value) => {
        const parts = pathParts(key);
        if (!parts.length) throw new Error('Empty variable path');
        let node = root;
        for (let i = 0; i < parts.length - 1; i++) {
          if (!Object.hasOwn(node, parts[i]) || node[parts[i]] == null || typeof node[parts[i]] !== 'object')
            node[parts[i]] = /^\\d+$/.test(parts[i + 1]) ? [] : {};
          node = node[parts[i]];
        }
        node[parts.at(-1)] = value;
        return value;
      };
      const lodashHelper = globalThis._ || {
        get: getPath,
        set: setPath,
        has: (root, key) => getPath(root, key) !== undefined,
        cloneDeep: cloneData,
        isArray: Array.isArray,
        isObject: value => value !== null && typeof value === 'object',
      };
      const escapeFn = value =>
        String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&#34;', "'": '&#39;' }[c]));
      const includeFn = () => { throw new Error('Template file includes are unavailable'); };
      const getwi = (bookOrTitle, title) => {
        const book = title === undefined ? undefined : bookOrTitle;
        const key = title === undefined ? bookOrTitle : title;
        const entry = (templateSnapshot.worldInfo ?? []).find(
          value => (book === undefined || value.world === book || value.book === book) && (value.uid === key || value.comment === key),
        );
        return entry ? String(entry.content ?? '') : '';
      };
      const getMessageVariable = (key, opts) =>
        variablePort.templateApi.getvar(key, { ...(opts && typeof opts === 'object' ? opts : {}), scope: 'message' });
      const makeEjsEnv = extraEnv => {
        const env = Object.assign(Object.create(null), cloneData(templateSnapshot));
        env._ = lodashHelper;
        env.escapeFn = escapeFn;
        env.include = includeFn;
        env.getwi = getwi;
        env.getWorldInfo = getwi;
        env.getMessageVariable = getMessageVariable;
        env.addvar = variablePort.templateApi.incvar;
        env.getChatVar = key => variablePort.templateApi.getvar(key, 'local');
        env.setChatVar = (key, val) => variablePort.templateApi.setvar(key, val, 'local');
        env.getGlobalVar = key => variablePort.templateApi.getvar(key, 'global');
        env.setGlobalVar = (key, val) => variablePort.templateApi.setvar(key, val, 'global');
        env.getLocalVariable = env.getChatVar;
        env.setLocalVariable = env.setChatVar;
        env.getGlobalVariable = env.getGlobalVar;
        env.setGlobalVariable = env.setGlobalVar;
        native.installVariableBindings(env, variablePort.bindings, variablePort.templateApi);
        if (extraEnv && typeof extraEnv === 'object') Object.assign(env, extraEnv);
        return env;
      };
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
      globalThis.EjsTemplate = {
        async prepareContext(extraEnv = {}, _lastMessageIndex = -1) {
          return makeEjsEnv(extraEnv);
        },
        async evalTemplate(rawText, context) {
          const text = String(rawText ?? '');
          if (!text.includes('<%')) return text;
          const compiled = JSON.parse(hostCompileEjs(text));
          if (!compiled.ok) throw new Error(compiled.message);
          const evalEnv = context && typeof context === 'object' ? context : makeEjsEnv();
          const fn = new AsyncFunction(
            '__env',
            '__escapeFn',
            '__include',
            'with (__env) {\\n' +
              '  const escapeFn = typeof __env.escapeFn === "function" ? __env.escapeFn : __escapeFn;\\n' +
              '  const include = typeof __env.include === "function" ? __env.include : __include;\\n' +
              '  let __output = "";\\n' +
              '  function __append(value) { if (value !== undefined && value !== null) __output += value; }\\n' +
              compiled.source +
              '\\n  return __output;\\n}',
          );
          return String(await fn(evalEnv, escapeFn, includeFn));
        },
      };
      let pendingArgs;
      let pendingResult;
      let seq = 0;
      return {
        ready,
        arm(fn, argsJson, definition) {
          const key = '__airp_spreset_exec_' + (++seq);
          pendingArgs = definition ? undefined : JSON.parse(argsJson);
          pendingResult = undefined;
          Object.defineProperty(globalThis, key, {
            configurable: true,
            value: () => {
              delete globalThis[key];
              pendingResult = fn(pendingArgs);
            },
          });
          return key;
        },
        async settle() {
          const value = await pendingResult;
          return JSON.stringify({ value, args: pendingArgs, snapshot });
        },
        snapshot() {
          return JSON.stringify(variablePort.snapshot());
        },
        dispose() {
          variablePort.dispose();
        },
      };
    })()`;
    this.port = new Script(bootstrapPort).runInContext(this.context, { timeout: 10000 }) as RuntimePort;
  }

  async run(source: string, args: JsonObject, label: string, definition = false): Promise<JsonObject> {
    try {
      await this.port.ready;
      const functionSource = source.trim().replace(/;+\s*$/, '');
      const expression = definition ? `(function(){\n${source}\n})` : `(${functionSource}\n)`;
      const fn = new Script(expression).runInContext(this.context, { timeout: 1000 }) as unknown;
      if (typeof fn !== 'function') throw new Error('脚本必须是函数表达式');
      const key = this.port.arm(fn, JSON.stringify(args), definition);
      new Script(`${key}()`).runInContext(this.context, { timeout: 1000 });
      const value = await this.port.settle();
      return jsonObject(JSON.parse(value));
    } catch (error) {
      throw new ContractError(
        `SPreset ${label}失败：${error instanceof Error ? error.message : String(error)}`,
        'invalid-preset',
      );
    }
  }

  variableSnapshot(): ScriptVariableResult {
    return JSON.parse(this.port.snapshot()) as ScriptVariableResult;
  }

  dispose(): void {
    this.port.dispose();
  }
}

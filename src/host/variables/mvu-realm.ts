import { z } from 'zod';
import lodash from 'lodash';
import JSON5 from 'json5';
import { MVU_EVENTS } from '../../shared/mvu/mvu.js';
import { toMvuPacket, fromMvuPacket } from '../../shared/mvu/mvu-packet.js';
import type {
  MvuCommand,
  MvuEvaluationInput,
  MvuEvaluationResult,
  MvuEvent,
  MvuMessageUpdateContext,
} from '../../shared/mvu/mvu.js';
import type { JsonObject, JsonValue, VariableRuntimeState } from '../../shared/core/model.js';
import type { VariableDiagnostic, VariableErrorStage, VariableValuesEvaluation } from '../../shared/variables/variables.js';
import { parseVariablePath, formatVariablePath } from '../../shared/variables/variable-path.js';
import { applyMvuCommand, parseMvuCommands } from './mvu-commands.js';
import { applyOperation, assertModelPermission, assertModelReplacement } from './machine.js';
import { cloneVariableData, diagnostic } from './realm-entry.js';

export { serializeVariableResult as serializeMvuResult } from './realm-entry.js';
const define = Object.defineProperty,
  freeze = Object.freeze;

type PromiseObservation = { handled: boolean; reported: boolean; rejected: boolean; reason?: unknown };
const NativePromise = Promise;
const nativeThen = NativePromise.prototype.then;
const observations = new WeakMap<Promise<unknown>, PromiseObservation>();
const promiseObservations: PromiseObservation[] = [];
const observerResolved = freeze(() => undefined);
/** A real Promise observer; neither callbacks nor errors ever enter the host. */
function observePromise(promise: Promise<unknown>): PromiseObservation {
  const existing = observations.get(promise);
  if (existing) return existing;
  const observation: PromiseObservation = { handled: false, reported: false, rejected: false };
  observations.set(promise, observation);
  promiseObservations.push(observation);
  // A private native species prevents observer recursion/subclass side effects.
  const constructor = Object.getOwnPropertyDescriptor(promise, 'constructor');
  define(promise, 'constructor', { value: NativePromise, configurable: true, writable: true });
  try {
    nativeThen.call(promise, observerResolved, reason => {
      observation.rejected = true;
      observation.reason = reason;
    });
  } finally {
    if (constructor) define(promise, 'constructor', constructor);
    else Reflect.deleteProperty(promise, 'constructor');
  }
  return observation;
}
const RealmPromise = new Proxy(NativePromise, {
  construct(target, argumentsList, newTarget) {
    // The captured native constructor guarantees the returned Promise brand.
    const promise = Reflect.construct(target, argumentsList, newTarget) as Promise<unknown>;
    observePromise(promise);
    return promise;
  },
});
const realmThen = function (
  this: Promise<unknown>,
  onfulfilled?: ((value: unknown) => unknown) | null,
  onrejected?: ((reason: unknown) => unknown) | null,
): Promise<unknown> {
  const result = nativeThen.call(this, onfulfilled, onrejected);
  // Any .then/.catch handles the parent; rejection may propagate into the child.
  observePromise(this).handled = true;
  observePromise(result);
  return result;
};
define(NativePromise.prototype, 'constructor', { value: RealmPromise, configurable: true, writable: true });
define(NativePromise.prototype, 'then', { value: realmThen, configurable: true, writable: true });
define(globalThis, 'Promise', { value: RealmPromise, configurable: true, writable: true });
// Native async APIs create intrinsic promises even with esbuild's async lowering.
// Delegate to each real API and observe its result without enabling wasm codegen.
const asyncOwners: Array<[object, string[]]> = [[Array, ['fromAsync']]];
const wasm: unknown = Reflect.get(globalThis, 'WebAssembly');
if (wasm && typeof wasm === 'object')
  asyncOwners.push([wasm, ['compile', 'instantiate', 'compileStreaming', 'instantiateStreaming']]);
for (const [owner, names] of asyncOwners) {
  for (const name of names) {
    const descriptor = Object.getOwnPropertyDescriptor(owner, name),
      callable: unknown = descriptor?.value;
    if (typeof callable !== 'function') continue;
    define(owner, name, {
      ...descriptor,
      value: freeze(function (this: unknown, ...args: unknown[]) {
        const promise = Reflect.apply(callable, this, args) as Promise<unknown>;
        observePromise(promise);
        return promise;
      }),
    });
  }
}
freeze(observePromise);
freeze(realmThen);
const descriptors = Object.getOwnPropertyDescriptors,
  ownKeys = Reflect.ownKeys;
const bindings = {
  Object,
  Array,
  Function,
  String,
  Number,
  Boolean,
  Set,
  Map,
  WeakSet,
  WeakMap,
  RegExp,
  JSON,
  Math,
  Reflect,
  Promise,
  Symbol,
  BigInt,
  Date,
  Error,
  EvalError,
  TypeError,
  RangeError,
  ReferenceError,
  SyntaxError,
  URIError,
};
const intrinsics = [
  ...Object.values(bindings),
  Object.prototype,
  Array.prototype,
  Function.prototype,
  String.prototype,
  Number.prototype,
  Boolean.prototype,
  Set.prototype,
  Map.prototype,
  WeakSet.prototype,
  WeakMap.prototype,
  RegExp.prototype,
  Promise.prototype,
  Symbol.prototype,
  BigInt.prototype,
  Date.prototype,
  Error.prototype,
  EvalError.prototype,
  TypeError.prototype,
  RangeError.prototype,
  ReferenceError.prototype,
  SyntaxError.prototype,
  URIError.prototype,
  Object.getPrototypeOf([][Symbol.iterator]()),
  Object.getPrototypeOf(new Set()[Symbol.iterator]()),
  Object.getPrototypeOf(new Map()[Symbol.iterator]()),
  Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())),
  Object.getPrototypeOf(async function () {}),
  Object.getPrototypeOf(function* () {}),
];
let locked = false;
function lockIntrinsics(): void {
  if (locked) return;
  // Error subclasses (including ZodError) assign inherited name/message fields.
  // Keep prototypes immutable without turning those instance writes into errors.
  for (const prototype of [
    Error.prototype,
    EvalError.prototype,
    TypeError.prototype,
    RangeError.prototype,
    ReferenceError.prototype,
    SyntaxError.prototype,
    URIError.prototype,
  ]) {
    for (const key of ['name', 'message']) {
      const descriptor = Object.getOwnPropertyDescriptor(prototype, key);
      if (!descriptor || !('value' in descriptor)) continue;
      define(prototype, key, {
        enumerable: descriptor.enumerable,
        configurable: true,
        get: () => descriptor.value,
        set(this: object, value: unknown) {
          define(this, key, { value, enumerable: true, writable: true, configurable: true });
        },
      });
    }
  }
  for (const intrinsic of intrinsics) {
    for (const descriptor of Object.values(descriptors(intrinsic))) {
      for (const value of [descriptor.value, descriptor.get, descriptor.set])
        if (typeof value === 'function') freeze(value);
    }
    freeze(intrinsic);
  }
  for (const [name, value] of Object.entries(bindings))
    define(globalThis, name, { value, configurable: false, writable: false });
  locked = true;
}
z.config({ jitless: true });

type SchemaInput = z.ZodType | (() => z.ZodType);
type Registration = { target: 'stat_data' | 'packet'; resolve: () => z.ZodType };
type ActiveSchema = { target: Registration['target']; schema: z.ZodType };
type ModuleRequire = (specifier: string) => object;
type ModuleFactory = (require: ModuleRequire) => (exports: object) => Promise<void>;
type EventCallback = (...args: unknown[]) => unknown;
type Listener = { callback: EventCallback; active: boolean };
class MvuRuleFailure extends Error {
  constructor(readonly detail: VariableDiagnostic) {
    super(detail.reason);
  }
}

/** All callbacks, package functions, mutable packets and error inspection stay in this VM. */
export function createMvuEvaluator(sourceLines = 1, writableCompat = false) {
  lockIntrinsics();
  const registrations: Registration[] = [],
    ready: Array<() => unknown> = [];
  const eventViews = new WeakMap<VariableRuntimeState, JsonObject>();
  const listeners = new Map<string, Listener[]>(),
    events: MvuEvent[] = [];
  let registrationFailure: VariableDiagnostic | undefined, moduleFailure: VariableDiagnostic | undefined;
  let callbackFailure: VariableDiagnostic | undefined;
  let lines = sourceLines;
  let prepared: VariableRuntimeState | undefined;
  const detail = (error: unknown, stage: VariableErrorStage, target?: Registration['target']): VariableDiagnostic => {
    try {
      if (error instanceof MvuRuleFailure) return error.detail;
      const result = diagnostic(error, stage, lines);
      if (target === 'stat_data' && result.issues)
        result.issues = result.issues.map(issue => ({
          ...issue,
          path: formatVariablePath(['stat_data', ...parseVariablePath(issue.path)]),
        }));
      return result;
    } catch {
      return { code: 'rule', stage, reason: 'Rule threw an unreadable exception', line: lines };
    }
  };
  const audit = (): VariableDiagnostic | undefined => {
    const failure = moduleFailure ?? registrationFailure ?? callbackFailure;
    if (failure) return failure;
    for (const observation of promiseObservations) {
      if (observation.rejected && !observation.handled && !observation.reported) {
        const result = detail(observation.reason, 'script');
        return { ...result, reason: `Unhandled MVU Promise rejection: ${result.reason}` };
      }
    }
    return undefined;
  };
  const reportFailedPromises = (start: number): void => {
    // A rejected candidate already has a diagnostic. Its discarded async work
    // must not undo earlier successful commands or escape as a host rejection.
    for (let index = start; index < promiseObservations.length; index++) promiseObservations[index].reported = true;
  };
  const registerMvuSchema = (input: SchemaInput): void => {
    try {
      const resolve = (): z.ZodType => {
        const original = typeof input === 'function' ? input() : input;
        if (!(original instanceof z.ZodType)) throw Error('registerMvuSchema requires a Zod schema or schema factory');
        // The official helper wraps only plain ZodObject roots, not preprocess/pipe
        // roots; arbitrary preprocess/coerce/transform/prefault remain executable.
        return original instanceof z.ZodObject ? z.looseObject(original.shape) : original;
      };
      resolve();
      registrations.push({ target: 'stat_data', resolve });
    } catch (error) {
      registrationFailure = detail(error, 'registration');
      throw error;
    }
  };
  const registerVariableSchema = (schema: z.ZodType, options: { type: string }): void => {
    try {
      if (!(schema instanceof z.ZodType)) throw Error('registerVariableSchema requires a Zod schema');
      if (!options || options.type !== 'message')
        throw Error('MVU supports registerVariableSchema only for message variables');
      registrations.push({ target: 'packet', resolve: () => schema });
    } catch (error) {
      registrationFailure = detail(error, 'registration');
      throw error;
    }
  };
  const eventOn = (name: string, callback: EventCallback): { stop: () => void } => {
    if (typeof name !== 'string' || typeof callback !== 'function')
      throw Error('eventOn requires an event name and callback');
    const listener = { callback, active: true };
    const collection = listeners.get(name) ?? [];
    collection.push(listener);
    listeners.set(name, collection);
    return freeze({
      stop: freeze(() => {
        listener.active = false;
      }),
    });
  };
  const emit = async (name: string, ...args: unknown[]): Promise<void> => {
    if (typeof name !== 'string') throw Error('eventEmit requires an event name');
    const event: MvuEvent = { name, args: cloneVariableData(args) as JsonValue[] };
    events.push(event);
    for (const listener of (listeners.get(name) ?? []).slice()) if (listener.active) await listener.callback(...args);
    event.args = cloneVariableData(args) as JsonValue[];
  };
  const eventEmit = async (name: string, ...args: unknown[]): Promise<void> => {
    try {
      await emit(name, ...args);
    } catch (error) {
      callbackFailure ??= detail(error, 'script');
    }
  };
  const jqueryReady = (callback: unknown): { ready: (handler: unknown) => unknown } => {
    if (typeof callback !== 'function')
      throw Error('DOM selection is unsupported in the isolated MVU schema evaluator');
    ready.push(callback as () => unknown);
    return freeze({ ready: jqueryReady });
  };
  const mvu = freeze({ events: freeze({ ...MVU_EVENTS }) });
  const waitGlobalInitialized = async (name: string): Promise<object> => {
    if (name !== 'Mvu') throw Error(`Unsupported MVU global: ${name}`);
    return mvu;
  };
  const helperModule = freeze({ registerMvuSchema, __esModule: true });
  const zodModule = freeze({ ...z, z, default: z, __esModule: true });
  const lodashModule = freeze({ ...lodash, default: lodash, __esModule: true });
  const requireModule: ModuleRequire = specifier => {
    if (typeof specifier === 'string') {
      if (
        ['zod', 'zod/v4', 'zod/v4/classic'].includes(specifier) ||
        /^https:\/\/(?:cdn|testingcf|fastly|gcore)\.jsdelivr\.net\/npm\/zod(?:@(?:4(?:\.[\w.-]+)?|latest))?(?:\/v4)?\/\+esm(?:\?[^#]*)?$/.test(
          specifier,
        ) ||
        /^https:\/\/esm\.sh\/zod(?:@(?:4(?:\.[\w.-]+)?|latest))?(?:\/v4)?(?:\?[^#]*)?$/.test(specifier)
      )
        return zodModule;
      if (
        ['lodash', 'lodash-es'].includes(specifier) ||
        /^https:\/\/(?:cdn|testingcf|fastly|gcore)\.jsdelivr\.net\/npm\/lodash(?:-es)?(?:@(?:4(?:\.[\w.-]+)?|latest))?\/\+esm(?:\?[^#]*)?$/.test(
          specifier,
        ) ||
        /^https:\/\/esm\.sh\/lodash(?:-es)?(?:@(?:4(?:\.[\w.-]+)?|latest))?(?:\?[^#]*)?$/.test(specifier)
      )
        return lodashModule;
      if (
        ['@util/mvu_zod', '@util/mvu_zod.js'].includes(specifier) ||
        /^https:\/\/(?:cdn|testingcf|fastly|gcore)\.jsdelivr\.net\/gh\/StageDog\/tavern_resource(?:@[\w.-]+)?\/dist\/util\/mvu_zod\.js(?:\?[^#]*)?$/.test(
          specifier,
        ) ||
        /^https:\/\/(?:cdn|testingcf|fastly|gcore)\.jsdelivr\.net\/gh\/MagicalAstrogy\/MagVarUpdate(?:@[\w.-]+)?\/artifact\/mvu_zod\.js(?:\?[^#]*)?$/.test(
          specifier,
        )
      )
        return helperModule;
    }
    moduleFailure ??= {
      code: 'rule',
      stage: 'script',
      reason: `Unsupported MVU module import: ${typeof specifier === 'string' ? specifier : '(non-string specifier)'}`,
      line: lines,
    };
    throw new MvuRuleFailure(moduleFailure);
  };
  // These are in-realm compatibility APIs, never injected host callbacks. Keep
  // bindings and callable properties stable before any original module executes.
  for (const callable of [
    registerMvuSchema,
    registerVariableSchema,
    eventOn,
    eventEmit,
    jqueryReady,
    waitGlobalInitialized,
    requireModule,
    cloneVariableData,
  ])
    freeze(callable);
  freeze(lodash);
  for (const key of ownKeys(lodash)) {
    const value = Object.getOwnPropertyDescriptor(lodash, key)?.value;
    if (typeof value === 'function') freeze(value);
  }
  const lodashPrototype: unknown = Object.getOwnPropertyDescriptor(lodash, 'prototype')?.value;
  if (lodashPrototype && typeof lodashPrototype === 'object') freeze(lodashPrototype);
  const api = {
    z,
    _: lodash,
    $: jqueryReady,
    eventOn,
    eventEmit,
    registerMvuSchema,
    registerVariableSchema,
    Mvu: mvu,
    waitGlobalInitialized,
    klona: cloneVariableData,
    TavernHelper: freeze({ registerVariableSchema, eventOn, eventEmit }),
    window: globalThis,
  };
  for (const [name, value] of Object.entries(api)) {
    const unlock = writableCompat && (name === 'Mvu' || name === 'TavernHelper');
    define(globalThis, name, { value, configurable: unlock, writable: unlock });
  }

  const assertCallbacks = (): void => {
    if (callbackFailure) throw new MvuRuleFailure(callbackFailure);
  };
  const resolveSchemas = (): ActiveSchema[] =>
    registrations.map(registration => ({ target: registration.target, schema: registration.resolve() }));
  const parseCandidate = (candidate: VariableRuntimeState, schemas: ActiveSchema[]): VariableRuntimeState => {
    if (!schemas.length) return candidate;
    let next = cloneVariableData(candidate);
    for (const { target, schema } of schemas) {
      let parsed: unknown;
      try {
        const input = target === 'packet' ? toMvuPacket(next) : next.values.stat_data;
        parsed = schema.parse(cloneVariableData(input), { jitless: true, reportInput: true });
      } catch (error) {
        throw new MvuRuleFailure(detail(error, 'parse', target));
      }
      try {
        const json = cloneVariableData(parsed);
        if (json === null || typeof json !== 'object' || Array.isArray(json))
          throw Error('MVU schema output must be a JSON object');
        if (target === 'stat_data')
          next.values.stat_data = { ...(next.values.stat_data as JsonObject), ...(json as JsonObject) };
        else next = fromMvuPacket({ ...toMvuPacket(next), ...(json as JsonObject) }, next);
      } catch (error) {
        throw new MvuRuleFailure(detail(error, 'output', target));
      }
    }
    return cloneVariableData(next);
  };
  const commitState = (target: VariableRuntimeState, source: VariableRuntimeState): void => {
    target.values = source.values;
    if (source.mvu === undefined) delete target.mvu;
    else target.mvu = source.mvu;
    const view = eventViews.get(target);
    if (view) {
      const projected = toMvuPacket(target);
      for (const key of Object.keys(view)) if (!Object.hasOwn(projected, key)) delete view[key];
      for (const [key, value] of Object.entries(projected))
        define(view, key, { value, enumerable: true, writable: true, configurable: true });
    }
  };
  // Only original mutable packet callback boundaries project metadata into the
  // upstream packet shape; the engine commits the callback's confirmed state.
  const emitPacket = async (name: string, state: VariableRuntimeState, ...args: unknown[]): Promise<void> => {
    let packet = eventViews.get(state);
    if (!packet) {
      packet = toMvuPacket(state);
      eventViews.set(state, packet);
    }
    await emit(name, packet, ...args);
    assertCallbacks();
    commitState(state, fromMvuPacket(packet, state));
  };
  const parseValues = (state: VariableRuntimeState): VariableValuesEvaluation => {
    const failure = audit();
    if (failure) return { ok: false, error: failure };
    const promiseStart = promiseObservations.length;
    try {
      const next = parseCandidate(state, resolveSchemas());
      if (registrations.some(registration => registration.target === 'stat_data') && next.mvu) {
        delete next.mvu.display_data;
        delete next.mvu.delta_data;
      }
      return { ok: true, state: next };
    } catch (error) {
      reportFailedPromises(promiseStart);
      return { ok: false, error: detail(error, 'registration') };
    }
  };
  const commandCandidate = (
    state: VariableRuntimeState,
    command: MvuCommand,
    helper: boolean,
    schemas: ActiveSchema[],
    input: MvuEvaluationInput,
    permissionBefore = state,
  ): VariableRuntimeState => {
    const candidate = applyMvuCommand(state, command, helper ? 'helper' : 'core');
    if (input.actor === 'model' && input.nativeSchema) {
      try {
        assertModelReplacement(permissionBefore.values, input.nativeSchema, {
          ...permissionBefore.values,
          stat_data: candidate.values.stat_data,
        });
      } catch (error) {
        throw new MvuRuleFailure(detail(error, 'permission'));
      }
    }
    return parseCandidate(candidate, schemas);
  };
  const commandPath = (argument: JsonValue | undefined, helper: boolean): string => {
    if (typeof argument !== 'string') throw Error('MVU command requires a string path');
    let path = argument.trim();
    if ((path.startsWith('"') && path.endsWith('"')) || (path.startsWith("'") && path.endsWith("'"))) {
      const decoded: unknown = JSON5.parse(path);
      if (typeof decoded !== 'string') throw Error('MVU command requires a string path');
      path = decoded;
    } else if (path.startsWith('`') && path.endsWith('`')) path = path.slice(1, -1);
    return helper ? path.replace(/^(?:stat_data|status_current_variables)\./, '') : path;
  };
  const readCommandValue = (state: VariableRuntimeState, path: string): JsonValue => {
    const value = path === '' ? state.values.stat_data : lodash.get(state.values.stat_data, lodash.toPath(path));
    return value === undefined ? null : (cloneVariableData(value) as JsonValue);
  };
  const mergeReadOnlySchema = (target: JsonObject, source: JsonObject): void => {
    if (source.readOnly === true) target.readOnly = true;
    if (source.properties) {
      const properties = (target.properties ??= {}) as JsonObject;
      for (const [key, value] of Object.entries(source.properties as JsonObject)) {
        if (!Object.hasOwn(properties, key))
          define(properties, key, { value: {}, enumerable: true, writable: true, configurable: true });
        mergeReadOnlySchema(properties[key] as JsonObject, value as JsonObject);
      }
    }
    if (source.items) mergeReadOnlySchema((target.items ??= {}) as JsonObject, source.items as JsonObject);
  };
  const readOnlySchema = (value: JsonValue): JsonObject => {
    if (Array.isArray(value)) {
      const items: JsonObject = {};
      for (const child of value) mergeReadOnlySchema(items, readOnlySchema(child));
      return { items };
    }
    if (value && typeof value === 'object') {
      const properties: JsonObject = {};
      for (const [key, child] of Object.entries(value))
        define(properties, key, {
          value: key.startsWith('_') ? { readOnly: true } : readOnlySchema(child),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      return { properties };
    }
    return {};
  };
  const modelReadOnlySchema = (values: JsonObject): JsonObject => {
    return readOnlySchema(values);
  };
  const prepare = (input: MvuEvaluationInput): VariableDiagnostic | undefined => {
    let stage: VariableErrorStage = 'operation';
    try {
      if (
        !input.state.values.stat_data ||
        typeof input.state.values.stat_data !== 'object' ||
        Array.isArray(input.state.values.stat_data)
      )
        throw Error('MVU data requires a stat_data object');
      if (input.action === 'item') {
        if (!input.operation) throw Error('MVU native item requires an operation');
        stage = 'path';
        const paths = [
          parseVariablePath(input.operation.path),
          ...(input.operation.op === 'move' ? [parseVariablePath(input.operation.from)] : []),
        ];
        stage = 'permission';
        if (input.actor === 'model') {
          if (
            paths.some(path => path.some(part => typeof part === 'string' && part.startsWith('_'))) ||
            ('key' in input.operation && input.operation.key?.startsWith('_'))
          )
            throw Error('Model cannot modify a readOnly underscore path');
          assertModelPermission(input.state.values, modelReadOnlySchema(input.state.values), input.operation);
        }
        stage = 'operation';
        prepared = { ...cloneVariableData(input.state), values: applyOperation(input.state.values, input.operation) };
      } else if (input.action === 'replace') {
        if (!input.replacement) throw Error('MVU native replacement requires replacement values');
        stage = 'permission';
        if (input.actor === 'model')
          assertModelReplacement(input.state.values, modelReadOnlySchema(input.state.values), input.replacement);
        prepared = {
          ...cloneVariableData(input.state),
          values: cloneVariableData(input.replacement),
          ...(input.mvu !== undefined ? { mvu: cloneVariableData(input.mvu) } : {}),
        };
      } else prepared = cloneVariableData(input.state);
      return undefined;
    } catch (error) {
      return detail(error, stage);
    }
  };
  const load = async (sources: Array<{ factory: ModuleFactory; lines: number }>): Promise<void> => {
    for (const source of sources) {
      lines = source.lines;
      try {
        await source.factory(requireModule)(Object.create(null));
      } catch (error) {
        registrationFailure ??= detail(error, 'script');
        return;
      }
    }
    for (let index = 0; index < ready.length; index++) {
      try {
        await ready[index]();
      } catch (error) {
        registrationFailure ??= detail(error, 'registration');
        return;
      }
    }
    lines = sourceLines;
  };
  const evaluate = async (input: MvuEvaluationInput): Promise<MvuEvaluationResult> => {
    events.length = 0;
    const failure = audit();
    if (failure) return { ok: false, error: failure };
    const errors: VariableDiagnostic[] = [];
    let stage: VariableErrorStage = 'script';
    try {
      if (!prepared) throw Error('MVU input was not prepared');
      const state = prepared;
      if (input.action === 'load') {
        const parsed = parseValues(state);
        return parsed.ok ? { ok: true, state: parsed.state, events, successCount: 0, errors } : parsed;
      }
      if (input.action === 'commands')
        return {
          ok: true,
          state: cloneVariableData(state),
          events: [],
          successCount: 0,
          errors: [],
          commands: parseMvuCommands(input.text ?? ''),
        };
      if (input.action === 'initialize') {
        const index = events.length;
        await emitPacket(MVU_EVENTS.VARIABLE_INITIALIZED, state, input.swipeId ?? 0);
        assertCallbacks();
        commitState(state, parseCandidate(state, resolveSchemas()));
        events[index].args = cloneVariableData([toMvuPacket(state), input.swipeId ?? 0]);
        return { ok: true, state, events, successCount: 0, errors };
      }
      const messagePhase = input.action === 'message' ? input.messagePhase : undefined;
      const before = cloneVariableData(messagePhase ? (input.messageBefore ?? input.state) : input.state);
      const commands =
        input.action === 'message'
          ? input.commands === undefined
            ? messagePhase === 'command' || messagePhase === 'end'
              ? []
              : parseMvuCommands(input.text ?? '')
            : cloneVariableData(input.commands)
          : [];
      if (input.action === 'message' && (messagePhase === undefined || messagePhase === 'begin')) {
        state.mvu ??= {};
        state.mvu.display_data = cloneVariableData(state.values.stat_data);
        state.mvu!.delta_data = {};
      }
      if (messagePhase === undefined || messagePhase === 'begin') {
        await emitPacket(MVU_EVENTS.VARIABLE_UPDATE_STARTED, state);
        assertCallbacks();
      }
      let successCount = 0;
      if (input.action === 'message') {
        if (messagePhase === undefined || messagePhase === 'begin') {
          await emitPacket(MVU_EVENTS.COMMAND_PARSED, state, commands, input.text ?? '');
          assertCallbacks();
          await emitPacket(MVU_EVENTS.COMMAND_PARSED + '_for_zod', state, commands, input.text ?? '');
          assertCallbacks();
        }
        if (messagePhase === 'begin')
          return {
            ok: true,
            state: cloneVariableData(state),
            events,
            commands: cloneVariableData(commands),
            successCount: 0,
            errors,
          };
        const schemas = resolveSchemas(),
          helper = schemas.some(schema => schema.target === 'stat_data');
        if (messagePhase !== 'end')
          for (const command of commands) {
            stage = 'operation';
            const promiseStart = promiseObservations.length;
            let checkpoint: VariableRuntimeState | undefined;
            try {
              let path = commandPath(command.args[0], helper);
              const paths = [path];
              if (command.type === 'delete' && command.args.length > 1 && helper) {
                path = [path, ...command.args.slice(1).map(argument => commandPath(argument, helper))].join('.');
                paths[0] = path;
              }
              if (command.type === 'move') paths.push(commandPath(command.args[1], helper));
              stage = 'permission';
              if (helper && paths.some(target => lodash.toPath(target).some(part => part.startsWith('_'))))
                throw Error('MVU commands cannot modify readOnly underscore paths');
              const oldValue = readCommandValue(state, path);
              stage = 'operation';
              const missingCollection =
                helper &&
                (command.type === 'insert' || command.type === 'assign') &&
                lodash.get(state.values.stat_data, lodash.toPath(path)) == null;
              let candidate: VariableRuntimeState;
              if (missingCollection) {
                const objectSeed = cloneVariableData(state);
                lodash.set(objectSeed.values.stat_data as JsonObject, lodash.toPath(path), {});
                try {
                  candidate = commandCandidate(objectSeed, command, helper, schemas, input, state);
                } catch (error) {
                  if (error instanceof MvuRuleFailure && error.detail.stage === 'permission') throw error;
                  reportFailedPromises(promiseStart);
                  const arraySeed = cloneVariableData(state);
                  lodash.set(arraySeed.values.stat_data as JsonObject, lodash.toPath(path), []);
                  candidate = commandCandidate(arraySeed, command, helper, schemas, input, state);
                }
              } else candidate = commandCandidate(state, command, helper, schemas, input);
              if (helper) {
                // The original helper shallow-merges root outputs. Only delete/move
                // explicitly remove old paths; a root set must not erase unrelated keys.
                const previous = cloneVariableData(state.values.stat_data) as JsonObject;
                if (
                  (command.type === 'delete' || command.type === 'move') &&
                  !lodash.has(candidate.values.stat_data, lodash.toPath(path))
                )
                  lodash.unset(previous, lodash.toPath(path));
                candidate.values.stat_data = { ...previous, ...(candidate.values.stat_data as JsonObject) };
              }
              const updatedPath = command.type === 'move' ? paths[1] : path;
              checkpoint = cloneVariableData(state);
              commitState(state, candidate);
              await emit(
                MVU_EVENTS.SINGLE_VARIABLE_UPDATED,
                state.values.stat_data,
                updatedPath,
                oldValue,
                readCommandValue(state, updatedPath),
              );
              assertCallbacks();
              commitState(state, cloneVariableData(state));
              successCount++;
            } catch (error) {
              reportFailedPromises(promiseStart);
              if (checkpoint) commitState(state, checkpoint);
              const failure = detail(error, stage);
              errors.push({
                ...failure,
                reason: command.full_match ? `${command.full_match}\n${failure.reason}` : failure.reason,
              });
            }
          }
        if (messagePhase === 'command')
          return { ok: true, state: cloneVariableData(state), events, successCount, errors };
        if (helper) commands.length = 0;
        await emitPacket(MVU_EVENTS.COMMAND_PARSED + '_ended_for_zod', state, commands, input.text ?? '');
        assertCallbacks();
      } else {
        commitState(state, parseCandidate(state, resolveSchemas()));
        if (input.action === 'item' && input.operation) {
          const path = parseVariablePath(input.operation.path);
          const oldValue = lodash.get(input.state.values, path),
            newValue = lodash.get(state.values, path);
          const statTarget = path[0] === 'stat_data';
          await emit(
            MVU_EVENTS.SINGLE_VARIABLE_UPDATED,
            statTarget ? state.values.stat_data : state.values,
            statTarget ? formatVariablePath(path.slice(1)) : input.operation.path,
            oldValue === undefined ? null : oldValue,
            newValue === undefined ? null : newValue,
          );
          assertCallbacks();
          commitState(state, cloneVariableData(state));
        }
        successCount = 1;
      }
      const beforePacket = toMvuPacket(before);
      await emitPacket(MVU_EVENTS.VARIABLE_UPDATE_ENDED, state, beforePacket);
      assertCallbacks();
      commitState(before, fromMvuPacket(beforePacket, before));
      const hasVariableModified = !lodash.isEqual(state.values.stat_data, before.values.stat_data);
      if (registrations.some(registration => registration.target === 'stat_data') && state.mvu) {
        delete state.mvu.display_data;
        delete state.mvu.delta_data;
        commitState(state, state);
      }
      await emitPacket(MVU_EVENTS.VARIABLE_UPDATE_ENDED + '_for_zod', state, beforePacket);
      assertCallbacks();
      stage = 'output';
      let messageContent = input.messageContent;
      if (
        input.action === 'message' &&
        messagePhase === undefined &&
        messageContent !== undefined &&
        hasVariableModified
      ) {
        const context: MvuMessageUpdateContext = {
          variables: eventViews.get(state) ?? toMvuPacket(state),
          message_content: messageContent,
        };
        await emit(MVU_EVENTS.BEFORE_MESSAGE_UPDATE, context);
        assertCallbacks();
        if (typeof context.message_content !== 'string') throw Error('MVU message_content must be a string');
        commitState(state, fromMvuPacket(context.variables, state));
        messageContent = context.message_content;
      }
      return {
        ok: true,
        state: cloneVariableData(state),
        events,
        successCount,
        errors,
        ...(messageContent !== undefined ? { messageContent } : {}),
      };
    } catch (error) {
      return { ok: false, error: detail(error, stage) };
    }
  };
  for (const callable of [
    prepare,
    load,
    evaluate,
    parseValues,
    audit,
    reportFailedPromises,
    emit,
    assertCallbacks,
    resolveSchemas,
    parseCandidate,
    commitState,
    emitPacket,
    commandCandidate,
    commandPath,
    readCommandValue,
    mergeReadOnlySchema,
    readOnlySchema,
    modelReadOnlySchema,
  ])
    freeze(callable);
  return freeze({ prepare, load, evaluate, parseValues, audit });
}

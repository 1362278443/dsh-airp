// SPDX-License-Identifier: AGPL-3.0-only
// Native AIRP bindings for Luker's Macros2 engine (see grammar/ provenance).
import { seededCursor, replayCursor } from './grammar/random.js';
import type { ActiveMessage, EvaluationEnv } from '../../shared/core/compat.js';
import type {
  BrowserView,
  EvaluationStamp,
  GenerationAction,
  JsonObject,
  JsonValue,
  LocalState,
  ResourceSnapshot,
  SessionMetadata,
} from '../../shared/core/model.js';
import { createEvaluator } from './grammar/evaluator.js';
import type { MacroEnv } from './grammar/MacroEnv.types.js';
import { getStringHash } from './grammar/utils.js';
export { unescapeMacroBraces } from './grammar/escape.js';

export interface MacroContext {
  resources: ResourceSnapshot;
  messages: ActiveMessage[];
  metadata?: SessionMetadata;
  view: BrowserView;
  sessionId: string;
  action?: GenerationAction;
  original?: string | (() => string);
  outlets?: Record<string, string>;
  warnings: string[];
  depth?: number;
  messageId?: string;
  values?: Record<string, string>;
  templateValues?: Readonly<Record<string, string | number | boolean | undefined>>;
}
interface RandomSource {
  random(): number;
  clone(): RandomSource;
}
interface RandomCursor {
  source: RandomSource;
}
const cursors = new WeakMap<EvaluationEnv, RandomCursor>();
export function createEvaluationEnv(stamp: EvaluationStamp, state: LocalState, globals: JsonObject): EvaluationEnv {
  const cursor: RandomCursor = { source: seededCursor(stamp.randomSeed) };
  const env: EvaluationEnv = {
    stamp: structuredClone(stamp),
    state: structuredClone(state),
    globals: structuredClone(globals),
    random: () => cursor.source.random(),
    getVariable(scope, name) {
      const source = scope === 'local' ? env.state.values : env.globals;
      return Object.hasOwn(source, name) ? source[name] : undefined;
    },
    setVariable(scope, name, value) {
      Object.defineProperty(scope === 'local' ? env.state.values : env.globals, name, {
        value: structuredClone(value),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    },
    deleteVariable(scope, name) {
      delete (scope === 'local' ? env.state.values : env.globals)[name];
    },
  };
  cursors.set(env, cursor);
  return env;
}
export function forkEnvironment(env: EvaluationEnv): EvaluationEnv {
  const fork = createEvaluationEnv(env.stamp, env.state, env.globals);
  fork.templateContext = env.templateContext ? structuredClone(env.templateContext) : undefined;
  fork.bindVariables = env.bindVariables;
  fork.bindVariables?.(fork);
  let cursor = cursors.get(env);
  if (!cursor) {
    cursor = { source: replayCursor(env.random.bind(env)) };
    cursors.set(env, cursor);
    const attached = cursor;
    env.random = () => attached.source.random();
  }
  cursors.get(fork)!.source = cursor.source.clone();
  return fork;
}
export function commitEnvironment(target: EvaluationEnv, source: EvaluationEnv): void {
  target.state = structuredClone(source.state);
  target.globals = structuredClone(source.globals);
  target.templateContext = source.templateContext ? structuredClone(source.templateContext) : undefined;
  target.bindVariables = source.bindVariables;
  target.bindVariables?.(target);
  let sourceCursor = cursors.get(source);
  if (!sourceCursor) {
    sourceCursor = { source: replayCursor(source.random.bind(source)) };
    cursors.set(source, sourceCursor);
    const attached = sourceCursor;
    source.random = () => attached.source.random();
  }
  const copied = sourceCursor.source.clone();
  let to = cursors.get(target);
  if (!to) {
    to = { source: copied };
    cursors.set(target, to);
    const attached = to;
    target.random = () => attached.source.random();
  } else to.source = copied;
}
function object(value: JsonValue | undefined): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
function text(value: JsonValue | undefined): string {
  return value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
}
export function evaluateMacros(
  input: string,
  context: MacroContext,
  env: EvaluationEnv,
  transform: (value: string) => string = value => value,
): string {
  // Native pre-processing also recognizes legacy angle-bracket aliases.
  if (!input.includes('{{') && !/<(?:USER|BOT|CHAR|GROUP|CHARIFNOTGROUP)>/i.test(input)) return input;
  const engine = createEvaluator(context, env);
  const cardEnvelope = context.resources.character.data;
  const card =
    cardEnvelope.data && typeof cardEnvelope.data === 'object' && !Array.isArray(cardEnvelope.data)
      ? cardEnvelope.data
      : cardEnvelope;
  const persona = context.resources.persona?.data;
  const settings = context.resources.settings.data;
  const extensions = object(card.extensions),
    reasoning = object(settings.powerUser.reasoning);
  const user = text(persona?.name) || context.resources.persona?.name || 'User';
  const char = text(card.name) || context.resources.character.name;
  let original = context.original ?? '';
  const values: Record<string, string | (() => string)> = {
    charIfNotGroup: char,
    authorsNote: settings.authorsNote.text,
    charAuthorsNote: text(extensions.authors_note),
    defaultAuthorsNote: settings.authorsNote.text,
    reasoningPrefix: text(reasoning.prefix),
    reasoningSuffix: text(reasoning.suffix),
    reasoningSeparator: text(reasoning.separator),
    lastChatMessage: context.messages.at(-1)?.text ?? '',
    ...context.values,
  };
  const character = {
    description: text(card.description),
    personality: text(card.personality),
    scenario: text(card.scenario),
    persona: text(persona?.description),
    charPrompt: text(card.system_prompt),
    charInstruction: text(card.post_history_instructions),
    mesExamplesRaw: text(card.mes_example),
    charDepthPrompt: text(object(extensions.depth_prompt).prompt),
    creatorNotes: text(card.creator_notes),
    version: text(card.character_version),
    firstMessage: text(card.first_mes),
    alternateGreetings: Array.isArray(card.alternate_greetings) ? card.alternate_greetings.map(text) : [],
  };
  // Formatting callers override both canonical names and their native aliases.
  for (const [key, value] of Object.entries(context.values ?? {})) {
    if (key in character) (character as Record<string, unknown>)[key] = value;
  }
  const dynamicMacros: MacroEnv['dynamicMacros'] = Object.fromEntries(Object.entries(values).map(([key, value]) => [key.toLowerCase(), value]));
  let templateConditions: Set<string> | undefined;
  if (context.templateValues) {
    templateConditions = new Set<string>();
    for (const [key, value] of Object.entries(context.templateValues)) {
      const name = key.toLowerCase();
      const rendered = value === undefined ? '' : String(value);
      const truthy = typeof value === 'boolean' ? value : value !== undefined && rendered.trim() !== '';
      templateConditions.add(name);
      dynamicMacros[name] = {
        unnamedArgs: [{ name: 'content', optional: true }],
        delayArgResolution: true,
        handler: ({ isScoped, flags, rawArgs, rawOriginal, resolve }) => {
          if (!isScoped) return rendered;
          const active = flags.inverted ? !truthy : truthy;
          return active ? resolve(rawArgs[0] ?? '', { offsetDelta: rawOriginal.length }) : '';
        },
      };
    }
  }
  return engine.evaluate(input, {
    content: input,
    contentHash: getStringHash(input),
    names: { user, char, group: char, groupNotMuted: char, notChar: user },
    character,
    system: { model: context.values?.model ?? text(context.resources.preset.data.model) },
    functions: {
      original: () => {
        const result = original;
        original = '';
        return typeof result === 'function' ? result() : result;
      },
      postProcess: transform,
    },
    dynamicMacros,
    extra: templateConditions ? { templateConditions } : {},
  });
}

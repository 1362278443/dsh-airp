import type {
  CompileInput,
  DisplayInput,
  DisplayMessage,
  EvaluationEnv,
  InitialVariablesInput,
  InitialVariablesResult,
  MessageInput,
  ProcessedMessage,
  TemplateRenderer,
} from '../../shared/core/compat.js';
import { resourceVariablesFromAsset } from '../../shared/core/message-runtime.js';
import { jsonObject } from '../../shared/core/model.js';
import { toMvuPacket } from '../../shared/mvu/mvu-packet.js';
import type {
  EvaluationStamp,
  JsonObject,
  JsonValue,
  LocalState,
  ResourceSnapshot,
  VariableRuntimeState,
} from '../../shared/core/model.js';
import {
  configureTemplateEnvironment,
  templateVariableContext,
  renderTemplate,
  templateRuntimeState,
} from './template-runtime.js';
import { readInitialVariableSources } from '../storage/worldbook-sources.js';
import { readMvuCardConfiguration } from '../../shared/mvu/mvu-card.js';
import { resolveMvuInitialization, resolveMvuOpening, loadMvuInitialVariables } from '../variables/mvu-initialization.js';
import { evaluateMvu } from '../variables/mvu-rules.js';
import { characterOpenings, characterVariableDefinition } from '../variables/initialization.js';
import { compileVariableDefinition } from '../variables/schema.js';
import { validateNativeVariables } from '../variables/rule-runtime.js';
import { mergeInitializationValues, initializationState } from '../../shared/core/message.js';
import { selectDisplayRegex } from '../../shared/core/regex-selection.js';

function object(value: JsonValue | undefined): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
function environment(stamp: EvaluationStamp, state: LocalState, globals: JsonObject): EvaluationEnv {
  const env: EvaluationEnv = {
    stamp,
    state: structuredClone(state),
    globals: structuredClone(globals),
    random: () => 0,
    getVariable: (scope, name) => (scope === 'global' ? env.globals : env.state.values)[name],
    setVariable: (scope, name, value) => {
      Object.defineProperty(scope === 'global' ? env.globals : env.state.values, name, {
        value: structuredClone(value),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    },
    deleteVariable: (scope, name) => {
      delete (scope === 'global' ? env.globals : env.state.values)[name];
    },
  };
  return env;
}
export function buildTemplateSnapshot(
  resources: ResourceSnapshot,
  input: Partial<CompileInput> | MessageInput | DisplayInput,
): JsonObject {
  const card = object(resources.character.data.data);
  const character = Object.keys(card).length ? card : resources.character.data;
  const messages = input.messages ?? [];
  const selected = selectedBooks(resources, input.metadata);
  const worldInfo = resources.worldbooks
    .filter(book => selected.has(book.id))
    .flatMap(book => {
      const raw = book.data.entries;
      const entries = Array.isArray(raw)
        ? raw.map((value, index) => [String(index), value] as const)
        : Object.entries(object(raw));
      return entries.flatMap(([key, value]) => {
        const entry = object(value);
        return entry.disable || entry.enabled === false
          ? []
          : [{ ...entry, uid: entry.uid ?? entry.id ?? key, world: book.id, book: book.name }];
      });
    });
  return {
    worldInfo,
    char: String(character.name ?? resources.character.name),
    user: String(resources.persona?.data.name ?? resources.persona?.name ?? 'User'),
    character,
    persona: resources.persona?.data ?? {},
    metadata: input.metadata ? jsonObject(input.metadata) : {},
    messages: messages.map(message => jsonObject(message)),
    chat: messages.map(message => ({
      mes: message.text,
      name: message.speaker,
      is_user: message.role === 'user',
      extra: message.legacyExtra,
      ...(message.variables
        ? { variables: message.mvu ? toMvuPacket({ values: message.variables, mvu: message.mvu }) : message.variables }
        : {}),
    })),
    sessionId: input.sessionId ?? '',
  };
}
function selectedBooks(resources: ResourceSnapshot, metadata?: CompileInput['metadata']): Set<string> {
  const binding = resources.character.bindings;
  return new Set(
    [
      ...resources.settings.data.globalWorldbookIds,
      ...(metadata?.worldbookIds ?? []),
      ...(resources.settings.data.characterWorldbookIds[resources.character.id] ?? []),
      binding.primaryWorldbookId,
      ...binding.auxiliaryWorldbookIds,
      resources.persona?.bindings.personaWorldbookId,
      ...resources.preset.bindings.auxiliaryWorldbookIds,
    ].filter((id): id is string => !!id),
  );
}
/** Creation-only source evaluation. The host freezes these parsed values, not template text. */
export function resolveTemplateInitialVariables(
  input: InitialVariablesInput,
  env: EvaluationEnv,
  substitute: (text: string) => string,
): InitialVariablesResult {
  const data = buildTemplateSnapshot(input.resources, { metadata: input.metadata });
  const render = (content: string, state: VariableRuntimeState): string => {
    Object.assign(env.state, structuredClone(state));
    if (state.mvu === undefined) delete env.state.mvu;
    configureTemplateEnvironment(env, templateVariableContext(env));
    return substitute(renderTemplate(content, env, data));
  };
  if (readMvuCardConfiguration(input.resources.character.data)) {
    const definition = characterVariableDefinition(input.resources.character);
    const source = resolveMvuInitialization(input.resources, render, definition.initialValues);
    const native =
      definition.initialValues === undefined
        ? readInitialVariableSources(input.resources.worldbooks, (content, values) =>
            render(content, { ...source.state, values: mergeInitializationValues(source.state.values, values) }),
          )
        : undefined;
    const state = native
      ? { ...source.state, values: mergeInitializationValues(source.state.values, native.values) }
      : source.state;
    const openings = characterOpenings(input.resources.character).map(text =>
      resolveMvuOpening(state, text, input.resources, render),
    );
    return { found: source.found || !!native?.found, state, openings };
  }
  const source = readInitialVariableSources(input.resources.worldbooks, (content, values) =>
    render(content, { values }),
  );
  return { found: source.found, state: { values: source.values } };
}
function initialKind(entry: JsonObject): 'stat_data' | 'local' | undefined {
  const comment = String(entry.comment ?? entry.name ?? '');
  if (/\[InitVar\]/i.test(comment)) return 'stat_data';
  if (/^\[InitialVariables\]/i.test(comment) || /^@@initial_variables\b/m.test(String(entry.content ?? '')))
    return 'local';
}
function renderKind(entry: JsonObject): 'before' | 'after' | undefined {
  const tagged = /^\[RENDER:(BEFORE|AFTER)\]/i.exec(String(entry.comment ?? entry.name ?? ''));
  if (tagged) return tagged[1].toLowerCase() as 'before' | 'after';
  for (const line of String(entry.content ?? '').split('\n')) {
    if (!line.startsWith('@@')) break;
    const decorator = /^@@render_(before|after)\b/i.exec(line);
    if (decorator) return decorator[1].toLowerCase() as 'before' | 'after';
  }
}
function renderLoaders(
  resources: ResourceSnapshot,
  metadata?: CompileInput['metadata'],
): { entry: JsonObject; book: string; kind: 'before' | 'after'; content: string }[] {
  const selected = selectedBooks(resources, metadata);
  return resources.worldbooks
    .filter(book => selected.has(book.id))
    .flatMap(book => {
      const raw = book.data.entries;
      const entries = Array.isArray(raw) ? raw : Object.values(object(raw));
      return entries.flatMap(value => {
        const entry = object(value),
          kind = renderKind(entry);
        if (!kind || entry.disable || entry.enabled === false) return [];
        const content = String(entry.content ?? '').replace(/^@@render_(?:before|after)[^\n]*\n?/i, '');
        return [{ entry, book: book.id, kind, content }];
      });
    })
    .sort(
      (left, right) =>
        Number(left.entry.order ?? 100) - Number(right.entry.order ?? 100) ||
        Number(left.entry.uid ?? left.entry.id ?? 0) - Number(right.entry.uid ?? right.entry.id ?? 0),
    );
}

function hasDisplayTemplate({ text, reasoning }: { text: string; reasoning?: JsonValue }): boolean {
  return text.includes('<%') || (typeof reasoning === 'string' && reasoning.includes('<%'));
}

export function requiresDisplayProcessing(input: Pick<DisplayInput, 'messages' | 'resources' | 'metadata'>): boolean {
  if (!input.messages.length) return false;
  if (input.messages.some(message => hasDisplayTemplate({ text: message.text, reasoning: message.legacyExtra.reasoning })))
    return true;
  const regex = selectDisplayRegex(input);
  return !Array.isArray(regex) || regex.some(Boolean) || renderLoaders(input.resources, input.metadata).length > 0;
}

export function prepareTemplateCompile(
  input: CompileInput,
  stamp: EvaluationStamp,
): { input: CompileInput; renderTemplate: TemplateRenderer; warnings: string[] } {
  const prepared = structuredClone(input),
    warnings: string[] = [];
  const resources: ResourceSnapshot = {
    character: prepared.character,
    persona: prepared.persona,
    preset: prepared.preset,
    worldbooks: prepared.worldbooks,
    settings: prepared.settings,
  };
  const data = buildTemplateSnapshot(resources, input),
    env = environment(stamp, input.state, input.globals);
  const compatibility = input.variableConfiguration?.variableDefinition.mvu;
  if (compatibility) {
    const loaded = loadMvuInitialVariables(resources, templateRuntimeState(env.state), (content, state) => {
      Object.assign(env.state, state);
      if (state.mvu === undefined) delete env.state.mvu;
      const initContext = templateVariableContext(env, input.variableConfiguration, input.messages, 'user', input.templateState);
      initContext.sessionId = input.sessionId;
      initContext.sessionRevision = input.sessionRevision ?? 0;
      initContext.globalsRevision = input.globalsRevision ?? 0;
      initContext.messageRevisions = (input.messageRevisions as Record<string, number> | undefined) ?? {};
      initContext.resourceVariables = {
        character: resourceVariablesFromAsset(input.character),
        preset: resourceVariablesFromAsset(input.preset),
      };
      configureTemplateEnvironment(env, initContext);
      return renderTemplate(content, env, data);
    });
    if (loaded.found) {
      const definition = input.variableConfiguration!.variableDefinition;
      const evaluated = evaluateMvu({ action: 'load', compatibility, state: loaded.state }, stamp);
      if (!evaluated.ok) throw Error(`MVU 初始化失败：${evaluated.error.reason}`);
      const checked = validateNativeVariables({
        definition: compileVariableDefinition(definition),
        state: evaluated.state,
        stamp,
      });
      if (!checked.ok) throw Error(`MVU 变量校验失败：${checked.error.reason}`);
      Object.assign(env.state, checked.state);
      if (checked.state.mvu === undefined) delete env.state.mvu;
    }
  }
  prepared.state = env.state;
  prepared.globals = env.globals;
  // Keep the exchange entries in the cloned snapshot while excluding their
  // initialization documents and display loaders from ordinary prompt insertion.
  for (const book of prepared.worldbooks) {
    const raw = book.data.entries;
    for (const value of Array.isArray(raw) ? raw : Object.values(object(raw))) {
      const entry = object(value);
      if (initialKind(entry) || renderKind(entry)) entry.disable = true;
    }
  }
  return {
    input: prepared,
    warnings,
    renderTemplate: (text, working, readOnly = false) => {
      if (!working.templateContext) {
        const variables = templateVariableContext(
          working,
          input.variableConfiguration,
          input.messages,
          'user',
          input.templateState,
        );
        variables.sessionId = input.sessionId;
        variables.sessionRevision = input.sessionRevision ?? 0;
        variables.globalsRevision = input.globalsRevision ?? 0;
        variables.messageRevisions = (input.messageRevisions as Record<string, number> | undefined) ?? {};
        variables.resourceVariables = {
          character: resourceVariablesFromAsset(input.character),
          preset: resourceVariablesFromAsset(input.preset),
        };
        variables.targetMessageId = input.targetMessageId;
        variables.targetCandidateId = input.targetCandidateId;
        variables.freezeSnapshots = true;
        configureTemplateEnvironment(working, variables);
      }
      return renderTemplate(text, working, data, readOnly);
    },
  };
}

/** Process only the newly accepted text; historical messages are context data. */
export async function processTemplateMessage(
  input: MessageInput,
  stamp: EvaluationStamp,
  process: (input: MessageInput, env: EvaluationEnv) => Promise<ProcessedMessage>,
): Promise<ProcessedMessage> {
  if (input.mode !== 'accept') {
    const env = environment(stamp, input.state, input.globals);
    configureTemplateEnvironment(
      env,
      templateVariableContext(env, input.variableConfiguration, input.messages, 'user'),
    );
    return process(input, env);
  }
  const prepared = structuredClone(input),
    warnings: string[] = [];
  const data = buildTemplateSnapshot(input.resources, input),
    env = environment(stamp, input.state, input.globals);
  const context = templateVariableContext(
    env,
    input.variableConfiguration,
    input.messages,
    input.variableActor ?? (input.role === 'assistant' ? 'model' : 'user'),
    input.templateState,
  );
  context.targetMessageId = input.targetMessageId;
  context.targetCandidateId = input.targetCandidateId;
  context.freezeSnapshots = true;
  context.sessionId = input.sessionId ?? '';
  context.resourceVariables = {
    character: resourceVariablesFromAsset(input.resources.character),
    preset: resourceVariablesFromAsset(input.resources.preset),
  };
  configureTemplateEnvironment(env, context);
  prepared.text = input.skipTemplate ? input.text : renderTemplate(input.text, env, data);
  const definition = input.variableConfiguration?.variableDefinition;
  prepared.state = env.state;
  prepared.globals = env.globals;
  prepared.templateState = env.templateContext!.runtime;
  const result = await process(prepared, env);
  if (definition?.mvu && !input.deferMvu) {
    const evaluated = evaluateMvu(
      {
        action: 'message',
        compatibility: definition.mvu,
        state: templateRuntimeState(env.state),
        text: result.mvuSource ?? prepared.text,
        actor: context.actor,
        nativeSchema: definition.schema,
        ...(input.role === 'assistant' ? { messageContent: result.text } : {}),
      },
      stamp,
    );
    if (!evaluated.ok) throw Error(`MVU 变量更新失败：${evaluated.error.reason}`);
    const checked = validateNativeVariables({
      definition: compileVariableDefinition(definition),
      state: evaluated.state,
      stamp,
    });
    if (!checked.ok) throw Error(`MVU 变量校验失败：${checked.error.reason}`);
    Object.assign(env.state, checked.state);
    if (checked.state.mvu === undefined) delete env.state.mvu;
    Object.assign(result.nextState, checked.state);
    if (checked.state.mvu === undefined) delete result.nextState.mvu;
    if (evaluated.messageContent !== undefined) result.text = evaluated.messageContent;
    env.templateContext!.runtime.storyWrites += evaluated.successCount;
    env.templateContext!.runtime.cache = structuredClone(checked.state.values);
    if (checked.state.mvu === undefined) delete env.templateContext!.runtime.cacheMvu;
    else env.templateContext!.runtime.cacheMvu = structuredClone(checked.state.mvu);
    env.bindVariables!(env);
    warnings.push(...evaluated.errors.map(error => `MVU ${error.stage}：${error.reason}`));
    result.templateState = structuredClone(env.templateContext!.runtime);
  }
  result.templateState ??= structuredClone(env.templateContext!.runtime);
  result.variableSuccessCount = result.templateState.storyWrites;
  result.warnings.push(...warnings);
  return result;
}

/** Display regex output is already prepared; templates see immutable candidate state. */
export function renderTemplateDisplay(
  input: DisplayInput,
  stamp: EvaluationStamp,
  messages: DisplayMessage[],
): DisplayMessage[] {
  const loaders = renderLoaders(input.resources, input.metadata);
  if (!messages.length || (!loaders.length && !messages.some(hasDisplayTemplate))) return messages;
  const data = buildTemplateSnapshot(input.resources, input);
  return messages.map(display => {
    if (!loaders.length && !hasDisplayTemplate(display)) return display;
    const message = input.messages.find(value => value.id === display.messageId);
    const available = input.variableMessages ?? input.messages;
    const prior = available.findLast(
      (value, index) =>
        value.role === 'assistant' &&
        (value.position ?? index) <
          (message?.position ?? input.messages.findIndex(value => value.id === display.messageId)),
    );
    const source = message?.variables ? message : prior?.variables ? prior : undefined;
    const initial = source
      ? undefined
      : input.variableConfiguration
        ? initializationState(input.variableConfiguration)
        : templateRuntimeState(input.state);
    const values = source?.variables ?? initial!.values,
      mvu = source ? source.mvu : initial!.mvu;
    const env = environment(
      stamp,
      { values, ...(mvu === undefined ? {} : { mvu }), worldInfoTiming: input.state.worldInfoTiming },
      input.globals,
    );
    const variables = templateVariableContext(env, input.variableConfiguration, available, 'user');
    variables.position = message?.position ?? input.messages.findIndex(value => value.id === display.messageId);
    variables.targetMessageId = message?.id;
    variables.targetCandidateId = message?.candidateId;
    variables.freezeSnapshots = true;
    variables.sessionId = input.sessionId;
    variables.resourceVariables = {
      character: resourceVariablesFromAsset(input.resources.character),
      preset: resourceVariablesFromAsset(input.resources.preset),
    };
    configureTemplateEnvironment(env, variables);
    const context = { ...data, message_id: variables.position, message: message ? jsonObject(message) : {} };
    const result = { ...display, ...(display.warnings ? { warnings: display.warnings.slice() } : {}) };
    const warn = (error: unknown, label: string) => {
      result.warnings = [
        ...(result.warnings ?? []),
        `${label}处理失败：${error instanceof Error ? error.message : String(error)}`,
      ];
    };
    try {
      result.text = renderTemplate(display.text, env, context, true);
      if (display.reasoning !== undefined) result.reasoning = renderTemplate(display.reasoning, env, context, true);
    } catch (error) {
      warn(error, '显示模板');
    }
    let prefix = '',
      suffix = '';
    for (const loader of loaders) {
      try {
        const content = renderTemplate(
          loader.content,
          env,
          { ...context, world_info: { ...loader.entry, world: loader.book } },
          true,
        );
        if (loader.kind === 'before') prefix += content;
        else suffix += content;
      } catch (error) {
        warn(error, `显示加载器 ${loader.book}/${String(loader.entry.comment ?? loader.entry.uid ?? '')}`);
      }
    }
    result.text = prefix + result.text + suffix;
    return result;
  });
}

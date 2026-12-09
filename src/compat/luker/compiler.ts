// AGPL-3.0-only. Independent explicit-input compiler implementing Luker 2.7.0
// PromptManager getPromptCollection/preparePrompt, openai.js text prompt assembly,
// prompt-injections.js attachment rules and authors-note.js interval semantics.
// No application globals, prompt class hierarchy, storage, or model calls.
import { ContractError, actionValue } from '../../shared/core/model.js';
import type { Asset, ChatML, JsonObject, JsonValue, MessageRole, ResourceSnapshot } from '../../shared/core/model.js';
import type {
  ActiveMessage,
  CompileInput,
  CompileResult,
  DisplayInput,
  DisplayMessage,
  EvaluationEnv,
  MessageInput,
  ProcessedMessage,
  TemplateRenderer,
} from '../../shared/core/compat.js';
import { DEFAULT_PRESET } from '../../shared/preset/preset-default.js';
import { rawDisplayMessage } from '../../shared/core/compat.js';
import { regexScripts, selectDisplayRegex } from '../../shared/core/regex-selection.js';
import { formatImageTargetStory } from '../../shared/images/tool-schema.js';
import { commitEnvironment, evaluateMacros, forkEnvironment, unescapeMacroBraces } from './macros.js';
import type { MacroContext } from './macros.js';
import { applyRegex, applyRegexSelection } from './regex.js';
import { createMessageTokenCounter, countTextTokens } from './tokenizer.js';
import { evaluateWorldInfo } from './world-info.js';

interface PromptNode {
  identifier: string;
  role: MessageRole;
  template: string;
  original?: string;
  position: number;
  depth: number;
  order: number;
  mandatory: boolean;
  attachRole: MessageRole;
  attachIndex: number;
  attachSide: 'start' | 'end';
  source: string;
  enabled: boolean;
}
interface PromptSegment {
  identifier: string;
  messages: ChatML[];
  mandatory: boolean;
  source: string;
  tokens: number;
}
interface Injection {
  node: PromptNode;
  messages: ChatML[];
}
const markers: Record<string, true> = {
  worldInfoBefore: true,
  worldInfoAfter: true,
  charDescription: true,
  charPersonality: true,
  scenario: true,
  personaDescription: true,
  dialogueExamples: true,
  chatHistory: true,
};

function object(value: JsonValue | undefined): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
function characterData(asset: Asset): JsonObject {
  return asset.data.data && typeof asset.data.data === 'object' && !Array.isArray(asset.data.data)
    ? asset.data.data
    : asset.data;
}
function role(value: JsonValue | undefined): MessageRole {
  return value === 'user' || value === 1 ? 'user' : value === 'assistant' || value === 2 ? 'assistant' : 'system';
}
function finiteInteger(value: JsonValue | undefined, fallback: number, field: string): number {
  if (value === undefined || value === null) return fallback;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0)
    throw new ContractError(`预设 ${field} 必须是非负整数`, 'invalid-preset');
  return number;
}

/** Validate runtime-affecting preset structure without rewriting its exchange JSON. */
function orderedNodes(input: CompileInput, warnings: string[]): PromptNode[] {
  const preset = input.preset.data;
  const prompts = preset.prompts === undefined ? DEFAULT_PRESET.prompts : preset.prompts;
  if (!Array.isArray(prompts)) throw new ContractError('预设 prompts 必须是数组', 'invalid-preset');
  const byId = new Map<string, JsonObject>();
  for (const value of prompts) {
    const prompt = object(value);
    if (typeof prompt.identifier !== 'string' || !prompt.identifier)
      throw new ContractError('提示词缺少 identifier', 'invalid-preset');
    if (byId.has(prompt.identifier))
      throw new ContractError(`提示词 identifier 重复：${prompt.identifier}`, 'invalid-preset');
    byId.set(prompt.identifier, prompt);
  }
  const orders = preset.prompt_order;
  let selected: JsonObject | undefined;
  if (orders === undefined || (Array.isArray(orders) && orders.length === 0)) {
    selected = (DEFAULT_PRESET.prompt_order as JsonObject[]).find(entry => Number(entry.character_id) === 100001)!;
  } else {
    if (!Array.isArray(orders)) throw new ContractError('预设 prompt_order 必须是数组', 'invalid-preset');
    const candidates = orders.map(object);
    const chosen = input.preset.bindings.selectedOrder;
    selected =
      chosen !== null
        ? candidates[chosen]
        : (candidates.find(entry => Number(entry.character_id) === 100001) ??
          (candidates.length === 1 ? candidates[0] : undefined));
    if (!selected) throw new ContractError('预设有多个顺序，请先选择主聊天顺序', 'invalid-preset');
  }
  if (!Array.isArray(selected.order)) throw new ContractError('预设 order 必须是数组', 'invalid-preset');
  const seen = new Set<string>();
  return selected.order.flatMap(value => {
    const entry = object(value);
    const identifier = String(entry.identifier ?? '');
    if (identifier === 'SPresetSettings') return [];
    if (seen.has(identifier)) throw new ContractError(`顺序中 identifier 重复：${identifier}`, 'invalid-preset');
    seen.add(identifier);
    const prompt = byId.get(identifier);
    if (!prompt) {
      warnings.push(`顺序引用了未知提示词：${identifier}`);
      return [];
    }
    const trigger = prompt.injection_trigger;
    if (trigger !== undefined && !Array.isArray(trigger))
      throw new ContractError(`${identifier} 的 injection_trigger 必须是数组`, 'invalid-preset');
    const enabled =
      Boolean(entry.enabled) && (!Array.isArray(trigger) || !trigger.length || trigger.includes(input.action));
    const position = Number(prompt.injection_position ?? 0);
    const index = Number(prompt.attach_index ?? 1);
    if (position === 2 && !Number.isSafeInteger(index))
      throw new ContractError(`${identifier} 的 attach_index 必须是整数`, 'invalid-preset');
    if (prompt.role !== undefined && !['system', 'user', 'assistant'].includes(String(prompt.role)))
      throw new ContractError(`${identifier} 的 role 无效`, 'invalid-preset');
    if (
      position === 2 &&
      prompt.attach_role !== undefined &&
      !['system', 'user', 'assistant'].includes(String(prompt.attach_role))
    )
      throw new ContractError(`${identifier} 的 attach_role 无效`, 'invalid-preset');
    let template = typeof prompt.content === 'string' ? prompt.content : '';
    let original: string | undefined;
    const card = characterData(input.character);
    const override =
      identifier === 'main'
        ? card.system_prompt
        : identifier === 'jailbreak'
          ? card.post_history_instructions
          : undefined;
    if (enabled && prompt.forbid_overrides !== true && typeof override === 'string' && override) {
      original = template;
      template = override;
    }
    const isDynamicMarker =
      Object.hasOwn(markers, identifier) ||
      (input.dynamicMarkers !== undefined && Object.hasOwn(input.dynamicMarkers, identifier));
    if (prompt.marker && !isDynamicMarker && template.trim().length > 0)
      warnings.push(`未知提示词 marker：${identifier}，保留其文本`);
    return [
      {
        identifier,
        role: role(prompt.role),
        template,
        original,
        position: [0, 1, 2].includes(position) ? position : 0,
        depth: finiteInteger(prompt.injection_depth, 4, `${identifier}.injection_depth`),
        order: finiteInteger(prompt.injection_order, 100, `${identifier}.injection_order`),
        mandatory: prompt.system_prompt !== false || isDynamicMarker,
        attachRole: role(prompt.attach_role ?? 'user'),
        attachIndex: index === 0 ? 1 : index,
        attachSide: prompt.attach_side === 'start' ? ('start' as const) : ('end' as const),
        source: isDynamicMarker ? 'marker' : 'preset',
        enabled,
      },
    ];
  });
}

function formatWorldInfo(entries: string[], format: string): string[] {
  if (!entries.length) return [];
  if (!format.trim() || format === '{0}') return entries;
  const pieces = format.split('{0}');
  if (pieces.length !== 2) return [format.replaceAll('{0}', () => entries.join('\n'))];
  return entries.map(
    (entry, index) => `${index === 0 ? pieces[0] : ''}${entry}${index === entries.length - 1 ? pieces[1] : ''}`,
  );
}

function parseExamples(text: string, character: string, persona: string): ChatML[][] {
  const blocks = text.split(/<START>/i).filter(block => block.trim());
  return blocks.map(block => {
    const messages: ChatML[] = [];
    let lines: string[] = [];
    let name: string | undefined;
    const flush = () => {
      if (name && lines.join('\n').trim()) messages.push({ role: 'system', name, content: lines.join('\n').trim() });
      lines = [];
    };
    for (const line of block.replace(/\r/g, '').split('\n')) {
      const speaker = line.startsWith(`${persona}:`)
        ? persona
        : line.startsWith(`${character}:`)
          ? character
          : undefined;
      if (speaker) {
        flush();
        name = speaker === persona ? 'example_user' : 'example_assistant';
        lines.push(line.slice(speaker.length + 1));
      } else if (name) lines.push(line);
    }
    flush();
    // Free-form example material is meaningful, even without named turns.
    if (!messages.length && block.trim()) messages.push({ role: 'system', content: block.trim() });
    return messages;
  });
}

function macroContext(
  resources: ResourceSnapshot,
  messages: ActiveMessage[],
  view: CompileInput['view'],
  warnings: string[],
  input?: Partial<Pick<CompileInput, 'sessionId' | 'metadata' | 'action'>>,
): MacroContext {
  return {
    resources,
    messages,
    view,
    warnings,
    sessionId: input?.sessionId ?? '',
    metadata: input?.metadata,
    action: input?.action,
  };
}

export async function processMessage(input: MessageInput, env: EvaluationEnv): Promise<ProcessedMessage> {
  const working = forkEnvironment(env);
  const warnings: string[] = [];
  const context = macroContext(input.resources, input.messages ?? [], input.view, warnings, input);
  // Already accepted history is never re-expanded by compilePrompt. Edit only runs
  // the selected regex pipeline; user input also accepts macros in the temporary copy.
  const canonicalInput = input.mode === 'accept' || input.canonicalInput === true;
  const accepted = canonicalInput ? evaluateMacros(input.text, context, working) : input.text;
  const replaced = applyRegex(accepted, input.resources, context, working, {
    target: 'stored',
    placement: input.role === 'user' ? 1 : 2,
    isEdit: input.mode === 'edit',
    unescape: input.mode === 'edit',
  });
  const text = canonicalInput ? unescapeMacroBraces(replaced) : replaced;
  const reasoning =
    input.reasoning === undefined
      ? undefined
      : applyRegex(input.reasoning, input.resources, context, working, {
          target: 'stored',
          placement: 6,
          isEdit: input.mode === 'edit',
        });
  if (input.mode === 'accept') commitEnvironment(env, working);
  return {
    text,
    ...(reasoning === undefined ? {} : { reasoning }),
    nextState: structuredClone(env.state),
    nextGlobals: structuredClone(env.globals),
    ...(env.templateContext
      ? {
          templateState: structuredClone(env.templateContext.runtime),
          variableSuccessCount: env.templateContext.runtime.storyWrites,
        }
      : {}),
    ...(input.mode === 'accept' && input.variableConfiguration?.variableDefinition.mvu
      ? { mvuSource: unescapeMacroBraces(accepted) }
      : {}),
    warnings,
  };
}

export async function renderMessages(
  input: DisplayInput,
  env: EvaluationEnv,
  regex = selectDisplayRegex(input),
): Promise<DisplayMessage[]> {
  return input.messages.map((message, index) => {
    const display = rawDisplayMessage(message);
    if ('sourceError' in regex) {
      const error = regex.sourceError;
      display.warnings = [`显示处理失败：${error instanceof Error ? error.message : String(error)}`];
      return display;
    }
    const rules = regex[index];
    if (!rules) return display;
    const working = forkEnvironment(env);
    if (message.variables) {
      working.state.values = structuredClone(message.variables);
      if (message.mvu === undefined) delete working.state.mvu;
      else working.state.mvu = structuredClone(message.mvu);
    } else if (working.templateContext) {
      const available = input.variableMessages ?? input.messages;
      const prior = available.findLast(
        (m, i) => m.role === 'assistant' && (m.position ?? i) < (message.position ?? index),
      );
      working.state.values = structuredClone(prior?.variables ?? working.templateContext.runtime.initialSource);
      const mvu = prior?.variables ? prior.mvu : working.templateContext.runtime.initialSourceMvu;
      if (mvu === undefined) delete working.state.mvu;
      else working.state.mvu = structuredClone(mvu);
    }
    if (working.templateContext) {
      working.templateContext.position = message.position ?? index;
      working.templateContext.targetMessageId = message.id;
      working.templateContext.targetCandidateId = message.candidateId;
      working.templateContext.runtime.cache = structuredClone(working.state.values);
      if (working.state.mvu === undefined) delete working.templateContext.runtime.cacheMvu;
      else working.templateContext.runtime.cacheMvu = structuredClone(working.state.mvu);
      working.bindVariables?.(working);
    }
    const context = {
      ...macroContext(input.resources, input.messages, input.view, [], input),
      messageId: message.id,
      depth: rules.depth,
    };
    try {
      if (rules.text) display.text = applyRegexSelection(message.text, context, working, rules.text);
      if (rules.reasoning && display.reasoning !== undefined)
        display.reasoning = applyRegexSelection(display.reasoning, context, working, rules.reasoning);
    } catch (error) {
      display.text = message.text;
      if (typeof message.legacyExtra.reasoning === 'string') display.reasoning = message.legacyExtra.reasoning;
      context.warnings.push(`显示处理失败：${error instanceof Error ? error.message : String(error)}`);
    }
    if (context.warnings.length) display.warnings = context.warnings;
    return display;
  });
}

export async function compilePrompt(
  input: CompileInput,
  env: EvaluationEnv,
  renderTemplate?: TemplateRenderer,
): Promise<CompileResult> {
  const expand = (text: string, context: MacroContext, working: EvaluationEnv, readOnly = false): string =>
    evaluateMacros(renderTemplate ? renderTemplate(text, working, readOnly) : text, context, working);
  actionValue(input.action);
  const warnings: string[] = [];
  const preset = input.preset.data;
  const { contextTokens, outputTokens } = input.budget;
  if (
    !Number.isSafeInteger(contextTokens) ||
    !Number.isSafeInteger(outputTokens) ||
    outputTokens < 0 ||
    contextTokens <= outputTokens
  )
    throw new ContractError('DSH 模型上下文与输出预算无效', 'model-unavailable');
  const available = contextTokens - outputTokens - 3;
  const countMessagesTokens = createMessageTokenCounter();
  const nodes = orderedNodes(input, warnings);
  const resources: ResourceSnapshot = {
    character: input.character,
    persona: input.persona,
    preset: input.preset,
    ...(input.regexPreset !== undefined ? { regexPreset: input.regexPreset } : {}),
    worldbooks: input.worldbooks,
    settings: input.settings,
  };
  // Both replacement and candidate generation start before the trailing reply.
  const messages =
    (input.action === 'regenerate' || input.action === 'candidate') && input.messages.at(-1)?.role === 'assistant'
      ? input.messages.slice(0, -1)
      : input.messages.slice();
  const context = macroContext(resources, messages, input.view, warnings, input);
  const card = characterData(input.character);
  context.values = { maxContextTokens: String(contextTokens), maxResponseTokens: String(outputTokens) };
  const persona = input.persona?.data ?? {};
  const extensions = object(card.extensions);
  const scenario = String(card.scenario ?? '');
  const examples = String(card.mes_example ?? '');
  const note = input.settings.data.authorsNote;
  const userTurns = messages.filter(message => message.role === 'user').length;
  const enabled = (id: string) => nodes.some(node => node.identifier === id && node.enabled);
  const historyEnabled = enabled('chatHistory');
  const noteEnabled = note.interval === 1 || (note.interval > 1 && userTurns > 0 && userTurns % note.interval === 0);
  const cardNote = object(extensions.author_note);
  const cardNoteText = cardNote.useChara ? String(cardNote.prompt ?? '') : '';
  const noteTemplate = !noteEnabled
    ? ''
    : !cardNoteText
      ? note.text
      : note.position === 'before'
        ? `${cardNoteText}\n${note.text}`
        : note.position === 'after'
          ? `${note.text}\n${cardNoteText}`
          : cardNoteText;
  const scanTemplates: Record<string, string> = {
    characterDescription: String(card.description ?? ''),
    characterPersonality: String(card.personality ?? ''),
    scenario,
    personaDescription: String(persona.description ?? ''),
    characterDepthPrompt: String(object(extensions.depth_prompt).prompt ?? ''),
    authorsNote: noteTemplate,
    creatorNotes: String(card.creator_notes ?? ''),
  };
  const scanFields = Object.fromEntries(
    Object.entries(scanTemplates).map(([key, text]) => [key, expand(text, context, forkEnvironment(env), true)]),
  );
  if (historyEnabled && object(input.settings.data.powerUser.note).allowWIScan)
    scanFields['injection:authorsNote'] = scanFields.authorsNote;
  const enabledPositions = [
    enabled('worldInfoBefore') ? 0 : -1,
    enabled('worldInfoAfter') ? 1 : -1,
    historyEnabled && noteEnabled ? 2 : -1,
    historyEnabled && noteEnabled ? 3 : -1,
    historyEnabled ? 4 : -1,
    enabled('dialogueExamples') ? 5 : -1,
    enabled('dialogueExamples') ? 6 : -1,
    7,
  ];
  const wi = evaluateWorldInfo(
    {
      compile: { ...input, messages },
      context,
      scanFields,
      contextTokens,
      countTokens: countTextTokens,
      enabledPositions,
      renderTemplate,
    },
    env,
  );
  warnings.push(...wi.warnings);
  const at = (position: number) => wi.insertions.filter(entry => entry.position === position);
  context.outlets = {};
  for (const entry of at(7))
    context.outlets[entry.outlet] = [context.outlets[entry.outlet], entry.content].filter(Boolean).join('\n');
  let imageStoryText: string | undefined;
  let imageStoryMarker: string | undefined;
  if (input.imageTargetStory) {
    imageStoryText = applyRegexSelection(
      input.imageTargetStory.text,
      { ...context, depth: 0, messageId: input.targetMessageId },
      () => forkEnvironment(env),
      { rules: regexScripts(resources), options: { target: 'prompt', placement: 2, depth: 0 } },
    );
    imageStoryMarker = formatImageTargetStory({ ...input.imageTargetStory, text: imageStoryText }, {
      targetStoryPlan: input.imageTargetStory.template,
      targetStoryRewrite: input.imageTargetStory.template,
    });
  }
  const segments: PromptSegment[] = [];
  const injected: Injection[] = [];
  const attach: Injection[] = [];
  let used = 0;
  const synthetic = (
    identifier: string,
    template: string,
    depth = 0,
    messageRole: MessageRole = 'system',
    position = 1,
  ): PromptNode => ({
    identifier,
    template,
    depth,
    role: messageRole,
    position,
    order: 100,
    mandatory: true,
    attachRole: 'user',
    attachIndex: 1,
    attachSide: 'end',
    source: 'extension',
    enabled: true,
  });
  const add = (node: PromptNode, content: ChatML[], optional = false): boolean => {
    const visible = content
      .filter(message => message.content.trim())
      .map(message => ({ ...message, content: unescapeMacroBraces(message.content) }));
    const tokens = countMessagesTokens(visible);
    if (used + tokens > available) {
      if (!optional) throw new ContractError('固定提示词超过上下文预算', 'context-overflow');
      warnings.push(`预算不足，未包含 ${node.identifier}`);
      return false;
    }
    used += tokens;
    if (node.position === 1) injected.push({ node, messages: visible });
    else if (node.position === 2) attach.push({ node, messages: visible });
    else
      segments.push({
        identifier: node.identifier,
        messages: visible,
        source: node.source,
        mandatory: node.mandatory,
        tokens,
      });
    return true;
  };
  const expandNode = (node: PromptNode, working: EvaluationEnv): ChatML[] => {
    if (node.identifier === 'imageTargetStory' && imageStoryMarker !== undefined)
      return [{ role: node.role, content: imageStoryMarker }];
    if (input.dynamicMarkers && Object.hasOwn(input.dynamicMarkers, node.identifier))
      return [{ role: node.role, content: input.dynamicMarkers[node.identifier] }];
    const local: MacroContext = {
      ...context,
      original: node.original === undefined ? undefined : () => expand(node.original!, context, working),
    };
    let text = node.template;
    if (node.identifier === 'worldInfoBefore' || node.identifier === 'worldInfoAfter') {
      const entries = at(node.identifier === 'worldInfoBefore' ? 0 : 1).map(entry => entry.content);
      // Entry macros have already been accepted exactly once by the WI engine.
      const format = entries.length ? expand(String(preset.wi_format ?? '{0}'), local, working) : '{0}';
      return formatWorldInfo(entries, format).map(content => ({ role: node.role, content }));
    }
    if (node.identifier === 'charDescription') text = String(card.description ?? '');
    if (node.identifier === 'charPersonality') {
      const personality = expand(String(card.personality ?? ''), local, working);
      return [
        {
          role: node.role,
          content:
            personality && preset.personality_format
              ? expand(
                  String(preset.personality_format),
                  { ...local, values: { ...local.values, personality } },
                  working,
                )
              : personality,
        },
      ];
    }
    if (node.identifier === 'scenario') {
      const value = expand(scenario, local, working);
      return [
        {
          role: node.role,
          content:
            value && preset.scenario_format
              ? expand(
                  String(preset.scenario_format),
                  { ...local, values: { ...local.values, scenario: value } },
                  working,
                )
              : value,
        },
      ];
    }
    if (node.identifier === 'personaDescription')
      text = [0, 1].includes(Number(persona.position ?? 0)) ? String(persona.description ?? '') : '';
    return [{ role: node.role, content: expand(text, local, working) }];
  };
  // Mandatory templates reserve the fixed budget before optional examples/history.
  // The enabled preset order also determines macro evaluation order within a class.
  for (const node of nodes) {
    if (!node.enabled || !node.mandatory || node.identifier === 'chatHistory' || node.identifier === 'dialogueExamples')
      continue;
    if (node.position !== 0 && !historyEnabled) continue;
    if (node.position === 2 && !messages.some(message => message.role === node.attachRole)) {
      warnings.push(`${node.identifier} 找不到可附加的 ${node.attachRole} 消息`);
      continue;
    }
    add(node, expandNode(node, env));
  }
  for (const entry of at(4))
    add(synthetic(`wi:${entry.entryId}`, '', entry.depth, entry.role), [{ role: entry.role, content: entry.content }]);
  let noteText = noteEnabled && historyEnabled ? expand(noteTemplate, context, env) : '';
  if (noteEnabled && historyEnabled) {
    const top = at(2).map(entry => entry.content);
    const bottom = at(3).map(entry => entry.content);
    if (Number(persona.position) === 2) top.push(expand(String(persona.description ?? ''), context, env));
    if (Number(persona.position) === 3) bottom.push(expand(String(persona.description ?? ''), context, env));
    noteText = [...top, noteText, ...bottom].filter(Boolean).join('\n');
  }
  if (noteText) {
    const noteNode = synthetic('authorsNote', '', note.depth, note.role);
    add(noteNode, [{ role: note.role, content: noteText }]);
  }
  if (historyEnabled && Number(persona.position) === 4)
    add(synthetic('personaDepth', '', finiteInteger(persona.depth, 2, 'persona.depth'), role(persona.role)), [
      { role: role(persona.role), content: expand(String(persona.description ?? ''), context, env) },
    ]);
  const depthPrompt = object(extensions.depth_prompt);
  if (historyEnabled && typeof depthPrompt.prompt === 'string' && depthPrompt.prompt)
    add(
      synthetic(
        'characterDepth',
        '',
        finiteInteger(depthPrompt.depth, 4, 'depth_prompt.depth'),
        role(depthPrompt.role),
      ),
      [{ role: role(depthPrompt.role), content: expand(depthPrompt.prompt, context, env) }],
    );
  if (enabled('chatHistory'))
    add(synthetic('newChat', '', 0, 'system', 0), [
      {
        role: 'system',
        content: expand(String(preset.new_chat_prompt ?? DEFAULT_PRESET.new_chat_prompt ?? ''), context, env),
      },
    ]);
  for (const node of nodes) {
    if (!node.enabled || node.mandatory) continue;
    if (node.position !== 0 && !historyEnabled) continue;
    if (node.position === 2 && !messages.some(message => message.role === node.attachRole)) {
      warnings.push(`${node.identifier} 找不到可附加的 ${node.attachRole} 消息`);
      continue;
    }
    const copy = forkEnvironment(env);
    if (add(node, expandNode(node, copy), true)) commitEnvironment(env, copy);
  }
  const historyRules = messages.length ? regexScripts(resources) : [];
  const history = messages.map((message, index) => {
    const depth = messages.length - index - 1;
    let content = applyRegexSelection(
      message.text,
      { ...context, depth, messageId: message.id },
      () => forkEnvironment(env),
      { rules: historyRules, options: { target: 'prompt', placement: message.role === 'user' ? 1 : 2, depth } },
    ).replace(/\r/g, '');
    const behavior = Number(preset.names_behavior ?? 0);
    if (behavior === 2 && message.role !== 'system') content = `${message.speaker}: ${content}`;
    const result: ChatML = { role: message.role, content };
    if (behavior === 1 && message.speaker) result.name = message.speaker.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
    return result;
  });
  // Targets resolve against original chronological role matches, before trimming
  // or synthetic insertion. Positive indices start at oldest; negative at newest.
  let requiredHistoryStart = history.length;
  for (const item of attach) {
    const matches = history.filter(message => message.role === item.node.attachRole);
    const content = item.messages
      .map(message => message.content)
      .join('\n')
      .trim();
    if (!matches.length) {
      warnings.push(`${item.node.identifier} 找不到可附加的 ${item.node.attachRole} 消息`);
      continue;
    }
    const index =
      item.node.attachIndex > 0
        ? Math.min(item.node.attachIndex - 1, matches.length - 1)
        : Math.max(matches.length + item.node.attachIndex, 0);
    const target = matches[index];
    requiredHistoryStart = Math.min(requiredHistoryStart, history.indexOf(target));
    target.content = (item.node.attachSide === 'start' ? [content, target.content] : [target.content, content])
      .filter(Boolean)
      .join('\n\n');
    // Its budget will be included in the full target message, not charged twice.
    used -= countMessagesTokens(item.messages);
  }
  const chosenHistory: ChatML[] = [];
  // Attach-existing instructions are fixed segments. Keep their targeted turn
  // and the newer suffix together so a trimmed target cannot leave committed
  // template effects without the corresponding model-visible instruction.
  const requiredHistory = historyEnabled ? history.slice(Math.max(0, requiredHistoryStart)) : [];
  const requiredHistoryTokens = countMessagesTokens(requiredHistory);
  if (used + requiredHistoryTokens > available)
    throw new ContractError('必需的历史消息超过上下文预算', 'context-overflow');
  used += requiredHistoryTokens;
  chosenHistory.push(...requiredHistory);
  const chosenExamples: ChatML[][] = [];
  const worldExamples = (position: number): ChatML[][] =>
    at(position).map(entry => {
      const parsed = parseExamples(
        unescapeMacroBraces(entry.content),
        String(card.name ?? input.character.name),
        String(persona.name ?? input.persona?.name ?? 'User'),
      ).flat();
      const preamble = unescapeMacroBraces(
        expand(String(preset.new_example_chat_prompt ?? DEFAULT_PRESET.new_example_chat_prompt ?? ''), context, env),
      );
      const block: ChatML[] = [...(preamble ? [{ role: 'system' as const, content: preamble }] : []), ...parsed];
      const tokens = countMessagesTokens(block);
      if (used + tokens > available) throw new ContractError('固定提示词超过上下文预算', 'context-overflow');
      used += tokens;
      return block;
    });
  // WI accepted these bodies transactionally before preset expansion. Retain
  // their complete example blocks, rather than discard text after committing it.
  const worldExamplesBefore = worldExamples(5),
    worldExamplesAfter = worldExamples(6);
  const takeHistory = () => {
    if (!enabled('chatHistory')) return;
    for (let index = Math.min(history.length, requiredHistoryStart) - 1; index >= 0; index--) {
      const message = history[index];
      if (!message.content.trim()) continue;
      const tokens = countMessagesTokens([message]);
      if (used + tokens > available) break;
      used += tokens;
      chosenHistory.unshift(message);
    }
  };
  const takeExamples = () => {
    if (!enabled('dialogueExamples')) return;
    const rawBlocks = examples.split(/(?=<START>)/i).filter(Boolean);
    for (const block of rawBlocks) {
      const copy = forkEnvironment(env);
      const text = unescapeMacroBraces(expand(block, context, copy));
      const parsed = parseExamples(
        text,
        String(card.name ?? input.character.name),
        String(persona.name ?? input.persona?.name ?? 'User'),
      ).flat();
      if (!parsed.length) continue;
      const preamble = unescapeMacroBraces(
        expand(String(preset.new_example_chat_prompt ?? DEFAULT_PRESET.new_example_chat_prompt ?? ''), context, copy),
      );
      const content: ChatML[] = [...(preamble ? [{ role: 'system' as const, content: preamble }] : []), ...parsed];
      const tokens = countMessagesTokens(content);
      if (used + tokens > available) break;
      used += tokens;
      chosenExamples.push(content);
      commitEnvironment(env, copy);
    }
  };
  if (input.settings.data.powerUser.pin_examples ?? preset.pin_examples) {
    takeExamples();
    takeHistory();
  } else {
    takeHistory();
    takeExamples();
  }
  // Sparse depth buckets retain order and role priority without walking empty depths.
  const depths = new Map<number, Injection[]>();
  for (const item of injected) {
    const depth = Math.min(item.node.depth, chosenHistory.length);
    const group = depths.get(depth) ?? [];
    group.push(item);
    depths.set(depth, group);
  }
  const chat: ChatML[] = [];
  for (let index = 0; index <= chosenHistory.length; index++) {
    const group = depths.get(chosenHistory.length - index) ?? [];
    group.sort(
      (left, right) =>
        right.node.order - left.node.order ||
        ['system', 'user', 'assistant'].indexOf(left.node.role) -
          ['system', 'user', 'assistant'].indexOf(right.node.role),
    );
    const merged: ChatML[] = [];
    let previousOrder: number | undefined;
    for (const item of group)
      for (const message of item.messages) {
        const previous = merged.at(-1);
        if (previous && previous.role === message.role && previousOrder === item.node.order)
          previous.content += `\n${message.content}`;
        else merged.push({ ...message });
        previousOrder = item.node.order;
      }
    chat.push(...merged);
    if (index < chosenHistory.length) chat.push(chosenHistory[index]);
  }
  const byId = new Map(segments.map(segment => [segment.identifier, segment.messages]));
  const chatml: ChatML[] = [];
  for (const node of nodes) {
    if (node.identifier === 'chatHistory') {
      if (node.enabled) chatml.push(...(byId.get('newChat') ?? []), ...chat);
    } else if (node.identifier === 'dialogueExamples') {
      if (node.enabled)
        chatml.push(...worldExamplesBefore.flat(), ...chosenExamples.flat(), ...worldExamplesAfter.flat());
    } else if (node.position === 0) {
      if (node.enabled) chatml.push(...(byId.get(node.identifier) ?? []));
    }
  }
  if (!enabled('chatHistory') && injected.length) warnings.push('聊天历史 marker 已禁用，深度提示词未发送');
  if (preset.send_if_empty && chatml.at(-1)?.role === 'assistant') {
    const copy = forkEnvironment(env);
    const message: ChatML = {
      role: 'user',
      content: unescapeMacroBraces(expand(String(preset.send_if_empty), context, copy)),
    };
    const tokens = countMessagesTokens([message]);
    if (used + tokens <= available) {
      chatml.push(message);
      used += tokens;
      commitEnvironment(env, copy);
    }
  }
  if (preset.squash_system_messages) {
    for (let index = chatml.length - 1; index > 0; index--) {
      const current = chatml[index],
        previous = chatml[index - 1];
      if (current.role === 'system' && previous.role === 'system' && !current.name && !previous.name) {
        previous.content += `\n${current.content}`;
        chatml.splice(index, 1);
      }
    }
  }
  const actual = countMessagesTokens(chatml) + 3;
  if (actual + outputTokens > contextTokens) throw new ContractError('固定提示词超过上下文预算', 'context-overflow');
  return {
    chatml,
    ...(imageStoryText === undefined ? {} : { imageTargetStory: imageStoryText }),
    nextState: structuredClone(env.state),
    nextGlobals: structuredClone(env.globals),
    ...(env.templateContext
      ? {
          templateState: structuredClone(env.templateContext.runtime),
          variableSuccessCount: env.templateContext.runtime.storyWrites,
        }
      : {}),
    activatedWorldInfo: wi.activated,
    warnings,
    tokenCounts: {
      context: contextTokens,
      output: outputTokens,
      prompt: actual,
      remaining: contextTokens - outputTokens - actual,
      worldInfo: wi.tokens,
      history: countMessagesTokens(chosenHistory),
      examples: countMessagesTokens([
        ...worldExamplesBefore.flat(),
        ...chosenExamples.flat(),
        ...worldExamplesAfter.flat(),
      ]),
      estimator: 'Luker DeepSeek browser compatibility estimate',
    },
  };
}

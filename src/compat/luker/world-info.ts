// SPDX-License-Identifier: AGPL-3.0-or-later
// Adapted from Luker public/scripts/world-info.js (SillyTavern contributors).
// Snapshot-only extraction: matching, source ordering, timed effects and scan state machine.
import type { CompileInput, EvaluationEnv, TemplateRenderer } from '../../shared/core/compat.js';
import type { JsonObject, JsonValue, MessageRole } from '../../shared/core/model.js';
import { evaluateMacros, forkEnvironment, commitEnvironment } from './macros.js';
import type { MacroContext } from './macros.js';
import { applyRegex } from './regex.js';

export interface WorldInfoInput {
  compile: CompileInput;
  context: MacroContext;
  scanFields: Record<string, string>;
  contextTokens: number;
  countTokens: (text: string) => number;
  enabledPositions?: readonly number[];
  renderTemplate?: TemplateRenderer;
}
export interface WorldInfoInsertion {
  entryId: string;
  content: string;
  position: number;
  depth: number;
  role: MessageRole;
  order: number;
  outlet: string;
}
export interface WorldInfoResult {
  insertions: WorldInfoInsertion[];
  activated: JsonObject[];
  warnings: string[];
  tokens: number;
}
interface Entry {
  id: string;
  book: string;
  uid: JsonValue;
  data: JsonObject;
  content: string;
  decorators: string[];
  fingerprint: string;
  source: string;
}
const object = (value: JsonValue | undefined): JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
const strings = (value: JsonValue | undefined): string[] =>
  Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : [];
const number = (value: JsonValue | undefined, fallback = 0): number =>
  value === null || value === undefined ? fallback : Number(value);
const order = (a: Entry, b: Entry) => number(b.data.order, 100) - number(a.data.order, 100);
const groups = (entry: Entry) =>
  String(entry.data.group ?? '')
    .split(/,\s*/)
    .filter(Boolean);

function decorators(text: string): [string[], string] {
  if (!text.startsWith('@@')) return [[], text];
  const lines = text.split('\n');
  const found: string[] = [];
  let fallback = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.startsWith('@@')) return [found, lines.slice(i).join('\n')];
    if (line.startsWith('@@@') && !fallback) continue;
    const candidate = line.startsWith('@@@') ? line.slice(1) : line;
    if (['@@activate', '@@dont_activate'].some(x => candidate.startsWith(x))) {
      found.push(candidate);
      fallback = false;
    } else fallback = true;
  }
  return [found, text];
}
function entries(input: CompileInput, warnings: string[]): Entry[] {
  const settings = input.settings.data;
  const global = new Set(settings.globalWorldbookIds);
  const chat = new Set(input.metadata.worldbookIds.filter(id => !global.has(id)));
  const personaId = input.persona?.bindings.personaWorldbookId;
  const persona = new Set(personaId && !global.has(personaId) && !chat.has(personaId) ? [personaId] : []);
  const binding = input.character.bindings;
  const character = new Set(
    [
      binding.primaryWorldbookId,
      ...binding.auxiliaryWorldbookIds,
      ...(settings.characterWorldbookIds[input.character.id] ?? []),
    ].filter((id): id is string => !!id && !global.has(id) && !chat.has(id) && !persona.has(id)),
  );
  const preset = new Set(
    input.preset.bindings.auxiliaryWorldbookIds.filter(
      id => !global.has(id) && !chat.has(id) && !persona.has(id) && !character.has(id),
    ),
  );
  const books = new Map(input.worldbooks.map(book => [book.id, book]));
  function load(ids: Set<string>, source: string): Entry[] {
    const result: Entry[] = [];
    for (const id of ids) {
      const book = books.get(id);
      if (!book) {
        warnings.push(`World info book ${id} is absent from the resource snapshot`);
        continue;
      }
      const raw = book.data.entries;
      const rows = Array.isArray(raw)
        ? raw.map((value, index) => [String(index), value] as const)
        : Object.entries(object(raw));
      for (const [key, value] of rows) {
        const data = object(value);
        const uid = data.uid ?? key;
        const [parsed, content] = decorators(String(data.content ?? ''));
        result.push({
          id: `${id}.${String(uid)}`,
          book: id,
          uid,
          data,
          content,
          decorators: parsed,
          fingerprint: JSON.stringify(data),
          source,
        });
      }
    }
    return result.sort(order);
  }
  const g = load(global, 'global'),
    c = load(character, 'character');
  const rest =
    settings.worldInfo.characterStrategy === 1
      ? [...c, ...g]
      : settings.worldInfo.characterStrategy === 2
        ? [...g, ...c]
        : [...g, ...c].sort(order);
  return [...load(chat, 'chat'), ...load(persona, 'persona'), ...load(preset, 'preset'), ...rest];
}

/** Message-count intervals, never wall time or compile count. Repeated prepares do not advance timers. */
function timers(all: Entry[], env: EvaluationEnv, anchor: number) {
  const timing = env.state.worldInfoTiming;
  const sticky = object(timing.sticky),
    cooldown = object(timing.cooldown);
  timing.sticky = sticky;
  timing.cooldown = cooldown;
  const activeSticky = new Set<string>(),
    activeCooldown = new Set<string>();
  const byId = new Map(all.map(entry => [entry.id, entry]));
  for (const [type, effects, active] of [
    ['sticky', sticky, activeSticky],
    ['cooldown', cooldown, activeCooldown],
  ] as const) {
    for (const [id, raw] of Object.entries(effects)) {
      const effect = object(raw),
        entry = byId.get(id);
      if (anchor < number(effect.start) || (entry && (effect.fingerprint !== entry.fingerprint || !entry.data[type]))) {
        delete effects[id];
        continue;
      }
      if (anchor >= number(effect.end)) {
        delete effects[id];
        if (type === 'sticky' && entry?.data.cooldown)
          cooldown[id] = { fingerprint: entry.fingerprint, start: anchor, end: anchor + number(entry.data.cooldown) };
        continue;
      }
      if (entry) active.add(id);
    }
  }
  return {
    sticky: activeSticky,
    cooldown: activeCooldown,
    accept(entry: Entry) {
      // Fetch from env again: committing a body replaces the environment's working state.
      for (const type of ['sticky', 'cooldown'] as const) {
        const effects = object(env.state.worldInfoTiming[type]);
        env.state.worldInfoTiming[type] = effects;
        if (entry.data[type] && !effects[entry.id])
          effects[entry.id] = { fingerprint: entry.fingerprint, start: anchor, end: anchor + number(entry.data[type]) };
      }
    },
  };
}

export function evaluateWorldInfo(input: WorldInfoInput, env: EvaluationEnv): WorldInfoResult {
  const { compile, context } = input,
    settings = compile.settings.data.worldInfo;
  const warnings: string[] = [],
    all = entries(compile, warnings);
  const timing = timers(all, env, compile.messages.length);
  const accepted = new Map<string, { entry: Entry; content: string }>(),
    failed = new Set<string>();
  const diagnostics: JsonObject[] = [];
  const budget = Math.min(
    Math.round((settings.budgetPercent * input.contextTokens) / 100) || 1,
    settings.budgetCap > 0 ? settings.budgetCap : Infinity,
  );
  const messages = [
    ...(compile.worldInfoScanText ?? []).map(text => text.trim()).filter(Boolean),
    ...[...compile.messages]
      .reverse()
      .slice(0, 1000)
      .map(m => (settings.includeNames ? `${m.speaker}: ${m.text}` : m.text).trim()),
  ];
  const recursion: string[] = [];
  let chargedText = '',
    overflow = false,
    depth = settings.depth,
    loops = 0;
  type Scan = 'initial' | 'recursion' | 'minimum';
  let scan: Scan | undefined = 'initial';
  const levels = [...new Set(all.map(e => number(e.data.delayUntilRecursion)).filter(x => x > 0))].sort(
    (a, b) => a - b,
  );
  let level = levels.shift() ?? 0;
  const fields = [
    'personaDescription',
    'characterDescription',
    'characterPersonality',
    'characterDepthPrompt',
    'scenario',
    'creatorNotes',
  ];
  // History and scan fields are already prepared by the compiler; only keys expand here.
  function readOnly(text: string): string {
    const copy = forkEnvironment(env);
    return evaluateMacros(
      input.renderTemplate ? input.renderTemplate(text, copy, true) : text,
      { ...context, warnings },
      copy,
    );
  }
  function buffer(entry: Entry): string {
    const scanDepth = Math.min(1000, number(entry.data.scanDepth, depth));
    if (scanDepth <= 0) return '';
    const parts = messages.slice(0, scanDepth);
    for (const field of fields)
      if (entry.data[`match${field[0]!.toUpperCase()}${field.slice(1)}`] && input.scanFields[field])
        parts.push(input.scanFields[field]!);
    for (const [key, text] of Object.entries(input.scanFields))
      if (key.startsWith('injection:') && text) parts.push(text);
    if (scan !== 'minimum') parts.push(...recursion);
    return '\x01' + parts.join('\n\x01');
  }
  function match(text: string, key: string, entry: Entry): boolean {
    if (!key) return false;
    if (key.startsWith('/')) {
      const end = key.lastIndexOf('/');
      if (end > 0) {
        try {
          return new RegExp(key.slice(1, end), key.slice(end + 1)).test(text);
        } catch {
          /* Native parser falls back to plain text. */
        }
      }
    }
    if (!(entry.data.caseSensitive ?? settings.caseSensitive)) {
      text = text.toLowerCase();
      key = key.toLowerCase();
    }
    if (!(entry.data.matchWholeWords ?? settings.matchWholeWords) || key.split(/\s+/).length > 1)
      return text.includes(key);
    return new RegExp(`(?:^|\\W)(${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?:$|\\W)`).test(text);
  }
  function score(entry: Entry): number {
    const text = buffer(entry),
      primary = strings(entry.data.key),
      secondary = strings(entry.data.keysecondary);
    if (!primary.length) return 0;
    const p = primary.filter(key => match(text, key, entry)).length,
      s = secondary.filter(key => match(text, key, entry)).length;
    return (
      p +
      (number(entry.data.selectiveLogic) === 0 || (number(entry.data.selectiveLogic) === 3 && s === secondary.length)
        ? s
        : 0)
    );
  }
  const rejected = new Map<string, JsonObject>();
  function reject(entry: Entry, reason: string): false {
    rejected.set(entry.id, {
      entryId: entry.id,
      world: entry.book,
      uid: entry.uid,
      source: entry.source,
      activated: false,
      reason,
    });
    return false;
  }
  function eligible(entry: Entry): boolean {
    const e = entry.data,
      sticky = timing.sticky.has(entry.id);
    if (accepted.has(entry.id) || failed.has(entry.id)) return false;
    if (e.disable) return reject(entry, 'disabled');
    if (input.enabledPositions && !input.enabledPositions.includes(number(e.position)))
      return reject(entry, 'disabled-position');
    if (strings(e.triggers).length && !strings(e.triggers).includes(compile.action))
      return reject(entry, 'trigger-mismatch');
    const filter = object(e.characterFilter),
      names = strings(filter.names),
      tags = strings(filter.tags);
    const char = compile.character;
    const filename = String(char.data.avatar ?? char.name).replace(/\.[^.]+$/, '');
    if (names.length && names.includes(filename) === !!filter.isExclude) return reject(entry, 'character-filter');
    const characterData =
      char.data.data && typeof char.data.data === 'object' && !Array.isArray(char.data.data)
        ? char.data.data
        : char.data;
    const charTags = strings(characterData.tags);
    if (tags.length && tags.some(tag => charTags.includes(tag)) === !!filter.isExclude)
      return reject(entry, 'character-filter');
    if (compile.messages.length < number(e.delay) || (timing.cooldown.has(entry.id) && !sticky))
      return reject(entry, 'timing');
    if (!sticky && e.delayUntilRecursion && (scan !== 'recursion' || number(e.delayUntilRecursion) > level))
      return reject(entry, 'recursion');
    if (!sticky && scan === 'recursion' && settings.recursive && e.excludeRecursion) return reject(entry, 'recursion');
    if (entry.decorators.includes('@@activate')) return true;
    if (entry.decorators.includes('@@dont_activate')) return reject(entry, 'decorator');
    if (e.constant || sticky) return true;
    const text = buffer(entry);
    if (!strings(e.key).some(key => match(text, readOnly(key).trim(), entry))) return reject(entry, 'keyword-miss');
    const secondary = strings(e.keysecondary);
    if (!e.selective || !secondary.length) return true;
    const matches = secondary.map(key => match(text, readOnly(key).trim(), entry));
    switch (number(e.selectiveLogic)) {
      case 0:
        return matches.some(Boolean) || reject(entry, 'secondary-miss');
      case 1:
        return !matches.every(Boolean) || reject(entry, 'secondary-miss');
      case 2:
        return !matches.some(Boolean) || reject(entry, 'secondary-miss');
      case 3:
        return matches.every(Boolean) || reject(entry, 'secondary-miss');
      default:
        return reject(entry, 'secondary-miss');
    }
  }
  while (scan && (!settings.maxRecursion || loops < settings.maxRecursion)) {
    loops++;
    const candidates = all
      .filter(eligible)
      .sort((a, b) => Number(timing.sticky.has(b.id)) - Number(timing.sticky.has(a.id)));
    const remaining = new Set(candidates),
      grouped = new Map<string, Entry[]>();
    for (const entry of candidates)
      for (const group of groups(entry)) grouped.set(group, [...(grouped.get(group) ?? []), entry]);
    // Native branch order: timed effects, scoring, override/weight, then probability.
    const stickyGroups = new Set<string>();
    for (const [name, members] of grouped) {
      if (members.some(e => timing.sticky.has(e.id))) {
        stickyGroups.add(name);
        for (const entry of members) if (!timing.sticky.has(entry.id)) remaining.delete(entry);
      }
      for (const entry of members) if (timing.cooldown.has(entry.id)) remaining.delete(entry);
    }
    for (const [name, members] of grouped) {
      if (stickyGroups.has(name) || (!settings.useGroupScoring && !members.some(e => e.data.useGroupScoring))) continue;
      const scores = members.map(score),
        max = Math.max(...scores);
      members.forEach((entry, index) => {
        if ((entry.data.useGroupScoring ?? settings.useGroupScoring) && scores[index]! < max) remaining.delete(entry);
      });
    }
    for (const [name, original] of grouped) {
      if (stickyGroups.has(name)) continue;
      const members = original.filter(e => remaining.has(e));
      if ([...accepted.values()].some(({ entry }) => groups(entry).includes(name))) {
        for (const entry of members) remaining.delete(entry);
        continue;
      }
      if (members.length <= 1) continue;
      let winner: Entry | undefined = members.filter(e => e.data.groupOverride).sort(order)[0];
      if (!winner) {
        const roll = env.random() * members.reduce((sum, e) => sum + number(e.data.groupWeight, 100), 0);
        let total = 0;
        winner = members.find(e => {
          total += number(e.data.groupWeight, 100);
          return roll <= total;
        });
      }
      if (winner) for (const entry of members) if (entry !== winner) remaining.delete(entry);
    }
    const recursiveNow: string[] = [];
    for (const entry of candidates) {
      if (!remaining.has(entry)) {
        reject(entry, 'group-filtered');
        continue;
      }
      if (overflow && !entry.data.ignoreBudget) {
        reject(entry, 'budget-overflow');
        continue;
      }
      const e = entry.data;
      if (
        e.useProbability &&
        number(e.probability, 100) !== 100 &&
        !timing.sticky.has(entry.id) &&
        env.random() * 100 > number(e.probability, 100)
      ) {
        failed.add(entry.id);
        reject(entry, 'probability-failed');
        continue;
      }
      const temporary = forkEnvironment(env);
      const bodyContext = { ...context, warnings };
      const regexed = applyRegex(entry.content, context.resources, bodyContext, temporary, {
        target: 'prompt',
        placement: 5,
        depth: number(e.position) === 4 ? number(e.depth, 4) : undefined,
        unescape: false,
      });
      const content = evaluateMacros(
        input.renderTemplate ? input.renderTemplate(regexed, temporary) : regexed,
        bodyContext,
        temporary,
      );
      const proposed = chargedText + content + '\n';
      if (!e.ignoreBudget && input.countTokens(proposed) >= budget) {
        overflow = true;
        if (settings.overflowAlert) warnings.push(`World info budget ${budget} reached at ${entry.id}`);
        reject(entry, 'budget-overflow');
        continue;
      }
      commitEnvironment(env, temporary);
      chargedText = proposed;
      accepted.set(entry.id, { entry, content });
      timing.accept(entry);
      if (!e.preventRecursion) recursiveNow.push(content);
    }
    let next: Scan | undefined;
    if (settings.recursive && !overflow && (recursiveNow.length || (scan === 'minimum' && recursion.length)))
      next = 'recursion';
    if (
      !next &&
      !overflow &&
      settings.minActivations > accepted.size &&
      depth <= messages.length &&
      (!settings.minActivationsDepthMax || depth <= settings.minActivationsDepthMax)
    ) {
      depth++;
      next = 'minimum';
    }
    if (!next && levels.length) {
      level = levels.shift()!;
      next = 'recursion';
    }
    if (next && recursiveNow.length) recursion.push(recursiveNow.join('\n'));
    scan = next;
  }
  for (const [id, diagnostic] of rejected) if (!accepted.has(id)) diagnostics.push(diagnostic);
  // Native buckets unshift descending insertion orders, including reversed equal-order ties.
  const final = [...accepted.values()].sort((a, b) => order(a.entry, b.entry)).reverse();
  const insertions: WorldInfoInsertion[] = [];
  for (const { entry, content } of final) {
    const e = entry.data,
      position = number(e.position),
      outlet = String(e.outletName ?? '');
    const rawRole = e.role === 'user' || e.role === 1 ? 1 : e.role === 'assistant' || e.role === 2 ? 2 : 0;
    diagnostics.push({
      entryId: entry.id,
      world: entry.book,
      uid: entry.uid,
      source: entry.source,
      activated: true,
      position,
      content,
      rawContent: entry.content,
      comment: String(e.comment ?? ''),
      constant: Boolean(e.constant),
      depth: number(e.depth, 4),
      order: number(e.order ?? e.insertion_order, 100),
      role: rawRole,
    });
    if (!content || (position === 7 && !outlet)) continue;
    const role: MessageRole =
      e.role === 'user' || e.role === 1 ? 'user' : e.role === 'assistant' || e.role === 2 ? 'assistant' : 'system';
    insertions.push({
      entryId: entry.id,
      content,
      position,
      depth: number(e.depth, 4),
      role,
      order: number(e.order, 100),
      outlet,
    });
  }
  return { insertions, activated: diagnostics, warnings, tokens: input.countTokens(chargedText) };
}

// AGPL-3.0-only. Semantics adapted from Luker 2.7.0
// public/scripts/extensions/regex/engine.js getRegexedString/runRegexScript.
// Runtime providers, UI timing and global permission state are deliberately absent.
import type { EvaluationEnv } from '../../shared/core/compat.js';
import type { ResourceSnapshot } from '../../shared/core/model.js';
import { regexApplies, regexScripts } from '../../shared/core/regex-selection.js';
import type { RegexOptions, RegexSelection } from '../../shared/core/regex-selection.js';
import { evaluateMacros, unescapeMacroBraces } from './macros.js';
import type { MacroContext } from './macros.js';

function escapeRegexMacro(value: string): string {
  return value.replace(/[\n\r\t\v\f\0.^$*+?{}[\]\\/|()]/g, character => {
    const control: Record<string, string> = {
      '\n': '\\n',
      '\r': '\\r',
      '\t': '\\t',
      '\v': '\\v',
      '\f': '\\f',
      '\0': '\\0',
    };
    return control[character] ?? `\\${character}`;
  });
}

export function applyRegexSelection(
  text: string,
  context: MacroContext,
  environment: EvaluationEnv | (() => EvaluationEnv),
  { rules, options }: RegexSelection,
): string {
  let result = text;
  let working = environment;
  for (const rule of rules) {
    if (!result) break;
    if (!regexApplies(rule, options)) continue;
    if (typeof working === 'function') working = working();
    const env = working;
    let expression = rule.findRegex;
    if (Number(rule.substituteRegex) === 1) expression = evaluateMacros(expression, context, env);
    if (Number(rule.substituteRegex) === 2) expression = evaluateMacros(expression, context, env, escapeRegexMacro);
    let regex: RegExp;
    try {
      const literal = expression.match(/^\/(.*)\/([a-z]*)$/s);
      regex = literal ? new RegExp(literal[1], literal[2]) : new RegExp(expression);
    } catch (error) {
      context.warnings.push(
        `正则 ${String(rule.scriptName ?? rule.id ?? '')} 无效：${error instanceof Error ? error.message : String(error)}`,
      );
      continue;
    }
    regex.lastIndex = 0;
    result = result.replace(regex, (...args: unknown[]) => {
      const replacement = String(rule.replaceString ?? '').replace(/{{match}}/gi, '$0');
      const expandedGroups = replacement.replace(
        /\$(\d+)|\$<([^>]+)>/g,
        (_whole, index: string | undefined, group: string | undefined) => {
          const groups = args.at(-1);
          const match =
            index !== undefined
              ? args[Number(index)]
              : group && groups && typeof groups === 'object'
                ? (groups as Record<string, unknown>)[group]
                : '';
          if (typeof match !== 'string') return '';
          let filtered = match;
          for (const trim of Array.isArray(rule.trimStrings) ? rule.trimStrings : []) {
            if (typeof trim === 'string') filtered = filtered.replaceAll(evaluateMacros(trim, context, env), '');
          }
          return filtered;
        },
      );
      const evaluated = evaluateMacros(expandedGroups, context, env);
      return options.unescape === false ? evaluated : unescapeMacroBraces(evaluated);
    });
  }
  return result;
}

export function applyRegex(
  text: string,
  resources: ResourceSnapshot,
  context: MacroContext,
  env: EvaluationEnv,
  options: RegexOptions,
): string {
  return applyRegexSelection(text, context, env, { rules: regexScripts(resources), options });
}

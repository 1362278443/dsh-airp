// SPDX-License-Identifier: AGPL-3.0-only
// AIRP snapshot adapter for Luker Macros2. Variable behavior derives from
// public/scripts/variables.js; all state is invocation-local, never browser-backed.
import baseMoment from 'moment';
import baseDroll from 'droll';
import { applyPathOp, splitRootAndPath } from './path-ops.js';
import { resolveVarPath } from './var-path.js';
export function createRuntime(context, env) {

const chat = context.messages;
const chat_metadata = { ...context.metadata?.legacy };
const p = context.resources.settings.data.powerUser;
const power_user = { ...p, instruct: p.instruct ?? {}, sysprompt: p.sysprompt ?? {}, context: p.context ?? {}, reasoning: p.reasoning ?? {} };
const main_api = 'openai';
const textgenerationwebui_banned_in_macros = [];
const inject_ids = { CUSTOM_WI_OUTLET: key => key };
const extension_prompts = Object.fromEntries(Object.entries(context.outlets ?? {}).map(([key, value]) => [key, { value }]));
const currentContext = () => context;
const random = () => env.random();
const getInput = () => context.view.inputText;
const isMobile = () => context.view.isMobile;
const getCurrentChatId = () => context.sessionId;
const firstDisplayedMessageId = () => context.messages.findIndex(m => m.id === context.view.firstDisplayedMessageId);
const getMaxContextTokens = () => Number(context.values?.maxContextTokens ?? context.values?.maxContext ?? 0);
const getMaxResponseTokens = () => Number(context.values?.maxResponseTokens ?? context.values?.maxResponse ?? 0);
const getMaxPromptTokens = () => getMaxContextTokens() - getMaxResponseTokens();
const moment = new Proxy(baseMoment, { apply(target, _, args) { return args.length ? target(...args) : target(env.stamp.nowMs); } });
function timestampToMoment(timestamp) {
    if (typeof timestamp === 'number' || /^\d+$/.test(timestamp)) return baseMoment(Number(timestamp));
    if (baseMoment(timestamp, baseMoment.ISO_8601, true).isValid()) return baseMoment(timestamp);
    return baseMoment(timestamp, ['YYYY-MM-DD@HHhmmmsssSSSms', 'MMMM D, YYYY h:mma', 'YYYY-MM-DD HH:mm:ss'], true);
}
const droll = {
    validate: formula => baseDroll.validate(formula),
    roll(formula) {
        const parsed = baseDroll.parse(formula);
        if (!parsed) return false;
        const rolls = Array.from({ length: parsed.numDice }, () => Math.floor(random() * parsed.numSides) + 1);
        return { rolls, total: rolls.reduce((a, b) => a + b, parsed.modifier) };
    },
};
function store(scope) { return scope === 'local' ? env.state.values : env.globals; }
function numeric(value) { return value?.trim?.() === '' || Number.isNaN(Number(value)) ? (value || '') : Number(value); }
function rawGet(scope, name) { return env.getVariable(scope, name) ?? ''; }
function get(scope, name, args = {}) {
    let value = !env.templateContext?.configuration && name.includes('.') && args.index === undefined ? resolveVarPath(n => rawGet(scope, n), name) : rawGet(scope, name);
    if (args.index !== undefined) {
        try { value = JSON.parse(value)[Number.isNaN(Number(args.index)) ? args.index : Number(args.index)]; if (typeof value === 'object') value = JSON.stringify(value); } catch { /* Native invalid index read preserves the original value. */ }
    }
    return numeric(value);
}
function set(scope, name, value, args = {}) {
    if (!name) throw new Error('Variable name cannot be empty or undefined.');
    if (!env.templateContext?.configuration && scope === 'local' && name.includes('.')) {
        const { root, path } = splitRootAndPath(name);
        const working = { ...store(scope) };
        applyPathOp(working, { op: 'setvar', key: root, path, value: String(value ?? '') });
        env.setVariable(scope, root, working[root]);
    } else if (args.index !== undefined) {
        try {
            const key = Number.isNaN(Number(args.index)) ? args.index : Number(args.index);
            const container = JSON.parse(rawGet(scope, name) || 'null') ?? (typeof key === 'number' ? [] : {});
            Object.defineProperty(container, key, { value, enumerable: true, writable: true, configurable: true });
            env.setVariable(scope, name, JSON.stringify(container));
        } catch { return value; }
    } else env.setVariable(scope, name, value);
    return value;
}
function add(scope, name, value) {
    const actual = env.templateContext?.configuration ? env.getVariable(scope, name) : undefined;
    if (Array.isArray(actual)) { const result = [...actual, value]; set(scope, name, result); return result; }
    const current = get(scope, name) || 0;
    try { const parsed = JSON.parse(current); if (Array.isArray(parsed)) { parsed.push(value); set(scope, name, JSON.stringify(parsed)); return parsed; } } catch { /* Scalar addition. */ }
    const result = Number.isNaN(Number(value)) || Number.isNaN(Number(current)) ? String(current || '') + value : Number(current) + Number(value);
    set(scope, name, result); return result;
}
function pathOp(scope, op, name, value) {
    if (env.templateContext?.configuration) {
        const current = env.getVariable(scope, name);
        if (op === 'deletevar') env.deleteVariable(scope, name);
        else if (op === 'pushvar') { const next = current === undefined ? [] : structuredClone(current); if (!Array.isArray(next)) throw Error('pushvar requires an array'); next.push(value); env.setVariable(scope, name, next); }
        else if (op === 'popvar' && Array.isArray(current) && current.length) { const next = structuredClone(current); next.pop(); env.setVariable(scope, name, next); }
        return;
    }
    const { root, path } = splitRootAndPath(name);
    const working = structuredClone(store(scope));
    const result = applyPathOp(working, { op, key: root, path, value: String(value ?? '') });
    if (Object.hasOwn(working, root)) env.setVariable(scope, root, working[root]); else env.deleteVariable(scope, root);
    return result;
}
const variables = Object.fromEntries(['local', 'global'].map(scope => [scope, {
    get: (name, args) => get(scope, name, args),
    set: (name, value, args) => set(scope, name, value, args),
    add: (name, value) => add(scope, name, value),
    inc: name => add(scope, name, 1), dec: name => add(scope, name, -1),
    has: name => env.getVariable(scope, name) !== undefined,
    del: name => { if (!env.templateContext?.configuration && scope === 'local' && name.includes('.')) return pathOp(scope, 'deletevar', name); env.deleteVariable(scope, name); },
    push: (name, value) => pathOp(scope, 'pushvar', name, value), pop: name => pathOp(scope, 'popvar', name),
}]));
const getContext = () => ({ variables });
// AIRP uses ChatML; native env-macros intentionally chooses the non-instruct
// example route for this backend, while instruct aliases still expose templates.
function parseMesExamples(raw) {
    if (!raw?.trim()) return [];
    const text = /<START>/i.test(raw) ? raw : `<START>\n${raw}`;
    return text.split(/<START>/i).slice(1).map(x => `<START>\n${x.trim()}\n`);
}
return { chat, chat_metadata, power_user, main_api, textgenerationwebui_banned_in_macros, inject_ids, extension_prompts, currentContext, random, getInput, isMobile, getCurrentChatId, firstDisplayedMessageId, getMaxContextTokens, getMaxResponseTokens, getMaxPromptTokens, moment, timestampToMoment, droll, getContext, parseMesExamples };
}

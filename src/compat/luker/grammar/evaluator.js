// SPDX-License-Identifier: AGPL-3.0-only
// Composition root for invocation-bound Luker native grammar and handlers.
import { createMacroEngine } from './MacroEngine.js';
import { createMacroRegistry } from './MacroRegistry.js';
import { createMacroCstWalker } from './MacroCstWalker.js';
import { createDiagnostics } from './MacroDiagnostics.js';
import { createRuntime } from './runtime.js';
import { registerCoreMacros } from './core-macros.js';
import { registerVariableMacros } from './variable-macros.js';
import { registerMessageVariableMacros } from './message-variable-macros.js';
import { registerChatMacros } from './chat-macros.js';
import { registerEnvMacros } from './env-macros.js';
import { registerInstructMacros } from './instruct-macros.js';
import { registerTimeMacros } from './time-macros.js';
import { registerStateMacros } from './state-macros.js';
export function createEvaluator(context, env) {
    const diagnostics = createDiagnostics(context.warnings);
    const runtime = createRuntime(context, env);
    let engine;
    const callbacks = {
        evaluate: (...args) => engine.evaluate(...args),
        normalizeMacroResult: value => engine.normalizeMacroResult(value),
        trimScopedContent: (...args) => engine.trimScopedContent(...args),
    };
    const registry = createMacroRegistry(callbacks, diagnostics);
    const walker = createMacroCstWalker(registry, callbacks, diagnostics);
    engine = createMacroEngine(registry, walker, diagnostics);
    registerCoreMacros(registry, runtime, engine, walker);
    registerVariableMacros(registry, runtime);
    registerMessageVariableMacros(registry, context);
    registerChatMacros(registry, runtime);
    registerEnvMacros(registry, runtime);
    registerInstructMacros(registry, runtime);
    registerTimeMacros(registry, runtime);
    registerStateMacros(registry, runtime);
    for (const name of ['authorsNote', 'charAuthorsNote', 'defaultAuthorsNote', 'reasoningPrefix', 'reasoningSuffix', 'reasoningSeparator', 'lastChatMessage']) {
        registry.registerMacro(name, { category: 'prompts', handler: ({ env }) => env.dynamicMacros[name.toLowerCase()] ?? '' });
    }
    return engine;
}

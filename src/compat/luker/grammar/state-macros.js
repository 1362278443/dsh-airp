// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from Luker public/scripts/macros/definitions/state-macros.js.
import { MacroCategory } from './MacroRegistry.js'

export function registerStateMacros(MacroRegistry, runtime) {
    MacroRegistry.registerMacro('lastGenerationType', { category: MacroCategory.STATE, handler: () => runtime.currentContext().action ?? '' });
    MacroRegistry.registerMacro('hasExtension', { category: MacroCategory.STATE, unnamedArgs: [{ name: 'extensionName', type: 'string' }], handler: ({ unnamedArgs: [name] }) => String(name === 'regex') });
}

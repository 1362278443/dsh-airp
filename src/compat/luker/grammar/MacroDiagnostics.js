// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from Luker public/scripts/macros/engine/MacroDiagnostics.js.
export function createDiagnostics(warnings) {
    const log = ({ message }) => warnings.push(String(message));
    return {
        createMacroRuntimeError({ message }) { const error = new Error(message); error.name = 'MacroRuntimeError'; return error; },
        logMacroRuntimeWarning: log, logMacroInternalError: log,
        logMacroRegisterWarning: log, logMacroRegisterError: log, logMacroGeneralError: log,
        logMacroSyntaxWarning({ phase, errors }) { for (const error of errors ?? []) log({ message: `Macro ${phase}: ${error.message}` }); },
    };
}

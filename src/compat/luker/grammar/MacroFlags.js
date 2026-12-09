// SPDX-License-Identifier: AGPL-3.0-only
// Extracted from Luker public/scripts/macros/engine/MacroFlags.js; SillyTavern/Luker contributors.
// Native Macros2 grammar retained; runtime imports adapted for AIRP.
/**
 * Macro Execution Flags - modifiers that change how macros are resolved at runtime.
 *
 * Flags are special symbols placed between the opening braces `{{` and the macro identifier.
 * Example: `{{!user}}` - the `!` is an "immediate resolve" flag.
 *
 * Multiple flags can be combined: `{{!?myMacro}}` or `{{ ! ? myMacro }}`
 */

/**
 * @typedef {Object} MacroFlags
 * @property {boolean} immediate - Whether the immediate (`!`) flag is set.
 * @property {boolean} delayed - Whether the delayed (`?`) flag is set.
 * @property {boolean} reevaluate - Whether the re-evaluate (`~`) flag is set.
 * @property {boolean} filter - Whether the filter (`>`) flag is set.
 * @property {boolean} closingBlock - Whether the closing block (`/`) flag is set.
 * @property {boolean} preserveWhitespace - Whether the preserve whitespace (`#`) flag is set.
 * @property {boolean} inverted - Whether the inverted condition (`^`) flag is set.
 * @property {string[]} raw - The raw flag symbols in order of appearance.
 */

/**
 * Enum of all recognized macro execution flags.
 *
 * @readonly
 * @enum {string}
 */
export const MacroFlagType = Object.freeze({
    /**
     * Immediate resolve flag (`!`).
     * This macro will be resolved first (in order of appearance) before "normal" macros.
     * @status TBD - Not implemented in v1
     */
    IMMEDIATE: '!',

    /**
     * Delayed resolve flag (`?`).
     * This macro will be resolved last (in order of appearance) after "normal" macros.
     * @status TBD - Not implemented in v1
     */
    DELAYED: '?',

    /**
     * Re-evaluate flag (`~`).
     * Marks a macro for potential re-evaluation.
     * @status TBD - Not implemented in v1
     */
    REEVALUATE: '~',

    /**
     * Filter/pipe flag (`>`).
     * Indicates that this macro should resolve `|` characters as output filters.
     * @status Parsed - Filter feature not yet implemented
     */
    FILTER: '>',

    /**
     * Closing block flag (`/`).
     * Marks this macro as the closing block of a scoped macro with the same identifier.
     * A closing block macro does not support arguments itself.
     * Example: `{{setvar::myvar}}long text{{/setvar}}`
     * @status Implemented - Content between opening and closing tags becomes the last unnamed argument
     */
    CLOSING_BLOCK: '/',

    /**
     * Preserve whitespace flag (`#`).
     * Prevents automatic trimming of scoped content.
     * By default, scoped macro content is trimmed. Use this flag to preserve leading/trailing whitespace.
     * Also provides backwards compatibility with legacy handlebars-style syntax like `{{#if ...}}`.
     * Example: `{{#setvar::myvar}}  content with spaces  {{/setvar}}`
     * @status Implemented - Prevents auto-trim on scoped content
     */
    PRESERVE_WHITESPACE: '#',

    /** Inverts a scoped condition bound to an invocation's template value. */
    INVERTED: '^',

    // Note: Variable shorthand (. and $) are NOT flags - they are special prefixes
    // that trigger the variable expression parsing branch. See MacroLexer.js Var tokens.
});

/**
 * Creates a default MacroFlags object with all flags set to false.
 *
 * @returns {MacroFlags}
 */
export function createEmptyFlags() {
    return {
        immediate: false,
        delayed: false,
        reevaluate: false,
        filter: false,
        closingBlock: false,
        preserveWhitespace: false,
        inverted: false,
        raw: [],
    };
}

/**
 * Parses an array of flag symbols into a MacroFlags object.
 *
 * @param {string[]} flagSymbols - Array of flag symbol strings (e.g., ['!', '?']).
 * @returns {MacroFlags}
 */
export function parseFlags(flagSymbols) {
    const flags = createEmptyFlags();

    for (const symbol of flagSymbols) {
        switch (symbol) {
            case MacroFlagType.IMMEDIATE:
                flags.immediate = true;
                break;
            case MacroFlagType.DELAYED:
                flags.delayed = true;
                break;
            case MacroFlagType.REEVALUATE:
                flags.reevaluate = true;
                break;
            case MacroFlagType.FILTER:
                flags.filter = true;
                break;
            case MacroFlagType.CLOSING_BLOCK:
                flags.closingBlock = true;
                break;
            case MacroFlagType.PRESERVE_WHITESPACE:
                flags.preserveWhitespace = true;
                break;
            case MacroFlagType.INVERTED:
                flags.inverted = true;
                break;
            default:
                console.warn(`Can't parse unknown macro flag: ${symbol}`);
        }
        flags.raw.push(symbol);
    }

    return flags;
}

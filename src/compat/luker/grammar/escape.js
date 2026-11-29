// SPDX-License-Identifier: AGPL-3.0-only
// Extracted from Luker public/scripts/macros/util/escape.js; SillyTavern/Luker contributors.
// Native Macros2 grammar retained; runtime imports adapted for AIRP.
/** Keep escaped braces inert through intermediate macro passes; unescape at canonical input and prompt sinks. */

/**
 * Strip a single leading backslash from any `\{` or `\}` occurrence in the
 * input string. Other characters pass through untouched. Non-string inputs are
 * returned as-is so this can be applied unconditionally to OpenAI-style
 * message content fields (which may legitimately be `null`, an array of
 * content blocks, etc.).
 *
 * @template T
 * @param {T} text
 * @returns {T}
 */
export function unescapeMacroBraces(text) {
    if (typeof text !== 'string') return text;
    return text.replace(/\\([{}])/g, '$1');
}


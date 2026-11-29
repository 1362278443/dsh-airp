import { readFile } from 'node:fs/promises';
import type { CompileInput, CompileResult } from '../../src/shared/core/compat.js';
import type { Asset, JsonObject } from '../../src/shared/core/model.js';
import { initializeTokenizer } from '../../src/compat/luker/tokenizer.js';
import { compilePrompt } from '../../src/compat/luker/compiler.js';
import { createEvaluationEnv } from '../../src/compat/luker/macros.js';

export const stamp = { nowMs: 1704067200000, randomSeed: 'spreset-test' };
export async function tokenizer() {
  const bytes = await readFile(new URL('../../assets/tokenizers/deepseek.json', import.meta.url));
  await initializeTokenizer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
}
export function asset(kind: Asset['kind'], data: JsonObject): Asset {
  return { id: crypto.randomUUID(), kind, name: kind, revision: 1, image: null, contentHash: '', data, bindings: { primaryWorldbookId: null, auxiliaryWorldbookIds: [], personaWorldbookId: null, selectedOrder: null, unresolved: [] } };
}
export function fixture(settings: JsonObject = {}): CompileInput {
  return {
    sessionId: crypto.randomUUID(), model: { provider: 'deepseek-official', model: 'test' },
    messages: [{ id: crypto.randomUUID(), role: 'user', speaker: 'Reader', text: 'next', legacyExtra: {} }],
    metadata: { title: 'test', worldbookIds: [], legacy: {} },
    state: { values: {}, worldInfoTiming: {} }, globals: {}, character: asset('character', { data: { name: 'Mira', description: 'Harbor keeper', extensions: {} } }), persona: asset('persona', { name: 'Reader', description: '' }), worldbooks: [],
    preset: asset('preset', { new_chat_prompt: '', prompts: [{ identifier: 'rule', role: 'system', content: 'rules' }, { identifier: 'chatHistory', marker: true }, { identifier: 'tail', role: 'system', content: 'tail' }], prompt_order: [{ character_id: 100001, order: [{ identifier: 'rule', enabled: true }, { identifier: 'chatHistory', enabled: true }, { identifier: 'tail', enabled: true }] }], extensions: { SPreset: settings } }),
    settings: { contentHash: '', revision: 1, data: { worldInfo: { depth: 2, budgetPercent: 25, budgetCap: 0, recursive: false, maxRecursion: 0, minActivations: 0, minActivationsDepthMax: 0, caseSensitive: false, matchWholeWords: false, useGroupScoring: false, characterStrategy: 0, includeNames: false, overflowAlert: false }, globalWorldbookIds: [], characterWorldbookIds: {}, defaultPersonaId: null, defaultPresetId: null, allowCharacterRegex: false, allowPresetRegex: true, globalRegex: [], authorsNote: { text: '', interval: 1, depth: 4, role: 'system', position: 'replace' }, powerUser: {}, customStoppingStrings: '', customStoppingStringsMacro: true } },
    action: 'normal', budget: { contextTokens: 32768, outputTokens: 2048 }, view: { isMobile: false, firstDisplayedMessageId: null, inputText: 'next' },
  };
}
export function compile(input: CompileInput): Promise<CompileResult> { return compilePrompt(input, createEvaluationEnv(stamp, input.state, input.globals)); }
export const toolCode = 'return { name: "reply", description: "Reply", parameters: { type: "object", properties: { text: { type: "string" } } }, action: async () => "unused" };';

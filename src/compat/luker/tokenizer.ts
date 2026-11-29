// AGPL-3.0-only. Counting conversion adapted from Luker 2.7.0
// public/scripts/client-tokenizers/web-tokenizer-adapter.js:129-169 and
// public/scripts/tokenizers.js:1084-1219. Browser fetching removed; the host
// worker supplies the packaged tokenizer bytes. No provider-precision claim.
import { Tokenizer } from '@agnai/web-tokenizers';
import { ContractError } from '../../shared/core/model.js';
import type { ChatML } from '../../shared/core/model.js';

let loading: Promise<void> | undefined;
let tokenizer: Tokenizer | undefined;

/** The single worker owns one immutable tokenizer, never a session cache. */
export function initializeTokenizer(bytes: ArrayBuffer): Promise<void> {
  return (loading ??= Tokenizer.fromJSON(bytes)
    .then(value => {
      tokenizer = value;
    })
    .catch(error => {
      loading = undefined;
      throw new ContractError(
        `DeepSeek tokenizer 无法加载：${error instanceof Error ? error.message : String(error)}`,
        'tokenizer-unavailable',
      );
    }));
}

function encodeLength(text: string): number {
  if (!tokenizer) throw new ContractError('DeepSeek tokenizer 尚未加载', 'tokenizer-unavailable');
  return tokenizer.encode(text).length;
}

/** Native browser conversion, without mutating the caller's messages. */
export function countingPrompt(messages: readonly ChatML[]): string {
  const firstAssistant = messages.findIndex((message, index) => index > 0 && message.role === 'assistant');
  return messages
    .map((message, index) => {
      const role =
        index === 0
          ? 'user'
          : firstAssistant > 0 && index === firstAssistant - 1 && message.role === 'user'
            ? 'FixHumMsg'
            : message.role;
      const prefix =
        role === 'assistant'
          ? '\n\nAssistant: '
          : role === 'user'
            ? '\n\nHuman: '
            : role === 'FixHumMsg'
              ? '\n\nFirst message: '
              : message.name === 'example_assistant'
                ? '\n\nA: '
                : message.name === 'example_user'
                  ? '\n\nH: '
                  : '\n\n';
      return `${prefix}${message.name && role !== 'system' ? `${message.name}: ` : ''}${message.content}`;
    })
    .join('');
}

/** Native getTokenCount for plain WI text; no invented wrapper tokens. */
export function countTextTokens(text: string): number {
  return encodeLength(text);
}
/** PromptManager counts every item independently with the native -3 adjustment. */
export function countMessageTokens(message: ChatML, count = encodeLength): number {
  return count(countingPrompt([message])) - 3;
}
export function createMessageTokenCounter(): (messages: readonly ChatML[]) => number {
  const lengths = new Map<string, number>();
  const count = (text: string) => {
    let length = lengths.get(text);
    if (length === undefined) {
      length = encodeLength(text);
      lengths.set(text, length);
    }
    return length;
  };
  return messages => messages.reduce((sum, message) => sum + countMessageTokens(message, count), 0);
}

import type { CharacterAppearanceFields, ImageBackendKind } from './types.js';

/** FNV-1a over UTF-16 code units; stable in the host and browser. */
export function promptHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) hash = Math.imul(hash ^ input.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, '0');
}

type WeightedText = { text: string; weight: number };
const numberPattern = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)';
const naiWeight = new RegExp(`^(${numberPattern})::`);
const sdWeight = new RegExp(`:(${numberPattern})$`);

function closingIndex(text: string, start: number, open: string, close: string): number {
  let depth = 1;
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === '\\') { i++; continue; }
    if (text[i] === open) depth++;
    else if (text[i] === close && --depth === 0) return i;
  }
  return -1;
}

function readWeights(text: string, inherited = 1, result: WeightedText[] = []): WeightedText[] {
  const append = (value: string) => {
    if (!value) return;
    const previous = result[result.length - 1];
    if (previous?.weight === inherited) previous.text += value;
    else result.push({ text: value, weight: inherited });
  };
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') { i++; continue; }
    const explicit = (i === 0 || !/[\w.]/.test(text[i - 1]!)) ? naiWeight.exec(text.slice(i)) : null;
    let bodyStart = i + 1;
    let end = -1;
    let bodyEnd = -1;
    let after = -1;
    let weight = 1;
    if (explicit) {
      bodyStart = i + explicit[0].length;
      end = text.indexOf('::', bodyStart);
      bodyEnd = end;
      after = end + 2;
      weight = Number(explicit[1]);
    } else {
      const open = text[i]!;
      const close = open === '{' ? '}' : open === '(' ? ')' : open === '[' ? ']' : '';
      if (!close) continue;
      end = closingIndex(text, i, open, close);
      bodyEnd = end;
      after = end + 1;
      weight = open === '{' ? 1.05 : open === '[' ? 1 / 1.1 : 1.1;
      if (open === '(' && end !== -1) {
        const suffix = sdWeight.exec(text.slice(bodyStart, end));
        if (suffix) { weight = Number(suffix[1]); bodyEnd -= suffix[0].length; }
      }
    }
    if (end === -1 || !Number.isFinite(weight * inherited)) continue;
    append(text.slice(start, i));
    readWeights(text.slice(bodyStart, bodyEnd), inherited * weight, result);
    i = after - 1;
    start = after;
  }
  append(text.slice(start));
  return result;
}

function renderWeight(text: string, weight: number, target: ImageBackendKind): string {
  if (target === 'openai-images' || target === 'gemini' || Math.abs(weight - 1) < 1e-9) return text;
  const value = Number(weight.toFixed(6)).toString();
  return target === 'nai' ? `${value}::${text}::` : `(${text}:${value})`;
}

export function convertWeights(prompt: string, target: ImageBackendKind): string {
  return readWeights(prompt).map(({ text, weight }) => renderWeight(text, weight, target)).join('');
}

function splitTags(prompt: string): string[] {
  const tags: string[] = [];
  const stack: string[] = [];
  let numericDepth = 0;
  let start = 0;
  for (let i = 0; i < prompt.length; i++) {
    const char = prompt[i]!;
    if (char === '\\') { i++; continue; }
    const explicit = naiWeight.exec(prompt.slice(i));
    if (explicit) { numericDepth++; i += explicit[0].length - 1; continue; }
    if (prompt.slice(i, i + 2) === '::' && numericDepth) { numericDepth--; i++; continue; }
    if (char === '(' || char === '{' || char === '[') stack.push(char === '(' ? ')' : char === '{' ? '}' : ']');
    else if (char === stack[stack.length - 1]) stack.pop();
    else if (char === ',' && !stack.length && !numericDepth) { tags.push(prompt.slice(start, i)); start = i + 1; }
  }
  tags.push(prompt.slice(start));
  return tags;
}

/** Earlier specific tags subsume later generic phrases, but never scene/count markers. */
export function dedupeTags(prompt: string): string {
  const seen = new Set<string>();
  const kept: string[] = [];
  const meanings: string[] = [];
  for (const raw of splitTags(prompt)) {
    const tag = raw.trim();
    const meaning = convertWeights(tag, 'openai-images').toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
    if (!meaning || seen.has(meaning)) continue;
    const standalone = /^(?:solo|pov|\d+\s*(?:girls?|boys?|others?|people)|multiple\s+(?:girls|boys|people))$/.test(meaning);
    if (!standalone && meanings.some(previous => ` ${previous} `.includes(` ${meaning} `))) continue;
    seen.add(meaning);
    meanings.push(meaning);
    kept.push(tag);
  }
  return kept.join(', ');
}

const appearanceOrder: readonly (keyof CharacterAppearanceFields)[] = ['fandom', 'sex', 'hair', 'eyes', 'skin', 'body', 'extra', 'outfit'];
export function composeAppearanceTag(fields: CharacterAppearanceFields): string {
  return appearanceOrder.map(key => fields[key]?.trim()).filter(Boolean).join(', ');
}

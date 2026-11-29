import { nonnegativeInteger, stringValue } from '../core/model.js';

const bareKey = /^[^\s.\[\]"\\\u0000-\u001f]+$/u;
const digits = /^(0|[1-9][0-9]*)$/;

/** Empty parts represent the root collection; callers decide whether root access is allowed. */
export function parseVariablePath(path: string): Array<string | number> {
  stringValue(path, 'path');
  const parts: Array<string | number> = [];
  let offset = 0;
  const invalid = (): never => {
    throw new Error(`Invalid variable path at offset ${offset}: ${path}`);
  };
  const readKey = (): void => {
    const start = offset;
    while (offset < path.length && path[offset] !== '.' && path[offset] !== '[') offset++;
    const key = path.slice(start, offset);
    if (!bareKey.test(key)) invalid();
    parts.push(key);
  };
  const readBracket = (): void => {
    offset++;
    if (path[offset] === '"') {
      const start = offset++;
      while (offset < path.length) {
        if (path[offset] === '\\') {
          offset += 2;
          continue;
        }
        if (path[offset] === '"') break;
        offset++;
      }
      if (offset >= path.length) invalid();
      const key = stringValue(JSON.parse(path.slice(start, ++offset)), 'object key');
      if (path[offset] !== ']') invalid();
      parts.push(key);
      offset++;
      return;
    }
    const start = offset;
    while (offset < path.length && path[offset] !== ']') offset++;
    const index = path.slice(start, offset);
    if (path[offset] !== ']' || !digits.test(index)) invalid();
    parts.push(nonnegativeInteger(Number(index), 'array index'));
    offset++;
  };
  if (path.length === 0) return parts;
  if (path[0] === '[') readBracket();
  else readKey();
  while (offset < path.length) {
    if (path[offset] === '[') readBracket();
    else if (path[offset] === '.') {
      offset++;
      readKey();
    } else invalid();
  }
  return parts;
}

export function formatVariablePath(parts: Array<string | number>): string {
  if (!Array.isArray(parts)) throw new Error('Variable path parts must be an array');
  let path = '';
  for (const part of parts) {
    if (typeof part === 'number') path += `[${nonnegativeInteger(part, 'array index')}]`;
    else {
      stringValue(part, 'object key');
      if (bareKey.test(part) && !/^[0-9]+$/.test(part)) path += `${path ? '.' : ''}${part}`;
      else path += `[${JSON.stringify(part)}]`;
    }
  }
  return path;
}

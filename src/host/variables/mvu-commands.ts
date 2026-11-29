// SPDX-License-Identifier: MIT
// Adapted from MagVarUpdate 0a730cd4a9b99689d1135a49b542c780b977c24c:
// native JSON operations replace Tavern globals/storage; see LICENSE for the MagVarUpdate notice.
import JSON5 from 'json5';
import { jsonrepair } from 'jsonrepair';
import * as math from 'mathjs';
import { parseDocument } from 'yaml';
import type { JsonObject, JsonValue, VariableRuntimeState } from '../../shared/core/model.js';
import type { MvuCommand } from '../../shared/mvu/mvu.js';

type Path = string[];
const EXTENSIBLE_MARKER = '$__META_EXTENSIBLE__$';
// mathjs requires ordinary objects for safe method/property access; ESM namespaces
// have a null prototype. Keep the real exports and their read-only scope semantics.
const mathScope = Object.freeze({ ...math });

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function detach(value: unknown): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(detach);
  if (isObject(value)) {
    const result: JsonObject = {};
    for (const [key, item] of Object.entries(value)) {
      Object.defineProperty(result, key, { value: detach(item), enumerable: true, writable: true, configurable: true });
    }
    return result;
  }
  throw new Error('MVU command values must be finite JSON values');
}

function parseYaml(text: string): unknown {
  const document = parseDocument(text, { merge: true });
  if (document.errors.length) throw new Error(document.errors.map(error => error.message).join('\n'));
  return document.toJS();
}

function parseStructured(text: string): JsonValue {
  const jsonFirst = /^[\[{]/s.test(text.trimStart());
  if (!jsonFirst) {
    try {
      return detach(parseYaml(text));
    } catch {
      /* Try the other original formats. */
    }
  }
  try {
    return detach(JSON5.parse(text));
  } catch {
    /* Try repaired JSON. */
  }
  try {
    return detach(JSON.parse(jsonrepair(text)));
  } catch {
    /* Try YAML flow syntax. */
  }
  return detach(parseYaml(text));
}

function parseValue(source: string): JsonValue {
  const text = source.trim();
  if (text === 'undefined' || text === 'NaN' || /^[+-]?Infinity$/.test(text))
    throw new Error('MVU command values must be finite JSON values');
  try {
    return detach(JSON5.parse(text));
  } catch {
    /* Not a JSON5 literal. */
  }
  if (/^[\[{]/.test(text)) {
    try {
      return parseStructured(text);
    } catch {
      /* Preserve unparseable text, never execute it. */
    }
  }
  if (text.startsWith('`') && text.endsWith('`')) return text.slice(1, -1);
  try {
    const result: unknown = math.evaluate(text, { Math, math: mathScope });
    if (math.isComplex(result) || math.isMatrix(result)) return String(result);
    if (typeof result === 'number' && Number.isFinite(result)) return Number(result.toPrecision(12));
  } catch {
    /* Ordinary unquoted strings are not math expressions. */
  }
  try {
    return detach(parseYaml(text));
  } catch {
    /* Retain ordinary text. */
  }
  return text.replace(/^[\\"'` ]*(.*?)[\\"'` ]*$/s, '$1');
}

function commandValue(value: JsonValue): JsonValue {
  return typeof value === 'string' ? parseValue(value) : value;
}

function unquotePath(source: string): string {
  source = source.trim();
  if ((source.startsWith('"') && source.endsWith('"')) || (source.startsWith("'") && source.endsWith("'"))) {
    const path: unknown = JSON5.parse(source);
    if (typeof path !== 'string') throw new Error('MVU command requires a string path');
    return path;
  }
  return source.startsWith('`') && source.endsWith('`') ? source.slice(1, -1) : source;
}

function parsePath(source: string): Path {
  source = unquotePath(source);
  if (source === '') return [];
  const parts: Path = [];
  let index = 0;
  while (index < source.length) {
    if (source[index] === '.') {
      if (!parts.length || index === source.length - 1 || source[index + 1] === '.')
        throw new Error(`Invalid MVU path: ${source}`);
      index++;
    }
    let part: string;
    if (source[index] === '[') {
      index++;
      while (/\s/.test(source[index] ?? '') && index < source.length) index++;
      const start = index;
      if (source[index] === '"' || source[index] === "'") {
        const quote = source[index++];
        let closed = false;
        while (index < source.length) {
          if (source[index] === '\\') {
            index += 2;
            continue;
          }
          if (source[index++] === quote) {
            closed = true;
            break;
          }
        }
        if (!closed) throw new Error(`Invalid MVU path: ${source}`);
        const value: unknown = JSON5.parse(source.slice(start, index));
        if (typeof value !== 'string') throw new Error(`Invalid MVU path: ${source}`);
        part = value;
        while (/\s/.test(source[index] ?? '') && index < source.length) index++;
      } else {
        while (index < source.length && source[index] !== ']') index++;
        part = source.slice(start, index).trim();
        if (!part) throw new Error(`Invalid MVU path: ${source}`);
      }
      if (source[index++] !== ']') throw new Error(`Invalid MVU path: ${source}`);
    } else if (source[index] === '"' || source[index] === "'") {
      const start = index;
      const quote = source[index++];
      while (index < source.length && source[index] !== quote) {
        if (source[index] === '\\') index++;
        index++;
      }
      if (index >= source.length) throw new Error(`Invalid MVU path: ${source}`);
      part = String(JSON5.parse(source.slice(start, ++index)));
    } else {
      const start = index;
      while (index < source.length && source[index] !== '.' && source[index] !== '[') index++;
      part = source.slice(start, index);
      if (!part || part.includes(']')) throw new Error(`Invalid MVU path: ${source}`);
    }
    parts.push(part);
    if (index < source.length && source[index] !== '.' && source[index] !== '[')
      throw new Error(`Invalid MVU path: ${source}`);
  }
  return parts;
}

function pointerPath(value: JsonValue | undefined): string {
  if (typeof value !== 'string') throw new Error('MVU patch path must be a string');
  if (!value) return '';
  return (value.startsWith('/') ? value.slice(1) : value)
    .split('/')
    .map(segment => `[${JSON.stringify(segment.replace(/~1/g, '/').replace(/~0/g, '~'))}]`)
    .join('');
}

function patchCommands(body: string): MvuCommand[] {
  const patch = parseStructured(
    body
      .trim()
      .replace(/^```[^\n]*\n/, '')
      .replace(/\n?```\s*$/, '')
      .trim(),
  );
  if (!Array.isArray(patch)) throw new Error('MVU JSONPatch body must be an array');
  return patch.map(operation => {
    if (!isObject(operation) || typeof operation.op !== 'string') throw new Error('Invalid MVU JSONPatch operation');
    const path = pointerPath(operation.path ?? operation.to);
    const metadata = { reason: 'json_patch', full_match: JSON.stringify(operation) };
    switch (operation.op) {
      case 'replace':
      case 'delta':
        if (!Object.hasOwn(operation, 'value')) throw new Error(`MVU ${operation.op} requires a value`);
        return {
          type: operation.op === 'replace' ? 'set' : 'add',
          args: [path, JSON.stringify(operation.value)],
          ...metadata,
        };
      case 'insert':
      case 'add': {
        if (!Object.hasOwn(operation, 'value')) throw new Error(`MVU ${operation.op} requires a value`);
        const segments = parsePath(path);
        if (!segments.length) return { type: 'set', args: ['', JSON.stringify(operation.value)], ...metadata };
        const key = segments.pop()!;
        return {
          type: 'insert',
          args: [
            segments.map(segment => `[${JSON.stringify(segment)}]`).join(''),
            /^\d+$/.test(key) ? key : JSON.stringify(key),
            JSON.stringify(operation.value),
          ],
          ...metadata,
        };
      }
      case 'remove':
        return { type: 'delete', args: [path], ...metadata };
      case 'move':
        return { type: 'move', args: [pointerPath(operation.from), path], ...metadata };
      default:
        throw new Error(`Unsupported MVU JSONPatch operation: ${operation.op}`);
    }
  });
}

/** Parse arguments with balanced literals and comments, without executing author code. */
function scanArguments(text: string, start: number): { args: string[]; end: number } | undefined {
  const args: string[] = [];
  let argument = '';
  const stack = [')'];
  let quote = '';
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (quote) {
      argument += char;
      if (char === '\\' && index + 1 < text.length) argument += text[++index];
      else if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char;
      argument += char;
      continue;
    }
    if (char === '/' && text[index + 1] === '/') {
      const end = text.indexOf('\n', index + 2);
      if (end < 0) return undefined;
      argument += ' ';
      index = end;
      continue;
    }
    if (char === '/' && text[index + 1] === '*') {
      const end = text.indexOf('*/', index + 2);
      if (end < 0) return undefined;
      argument += ' ';
      index = end + 1;
      continue;
    }
    if (char === '(' || char === '[' || char === '{') stack.push(char === '(' ? ')' : char === '[' ? ']' : '}');
    else if (char === ')' || char === ']' || char === '}') {
      if (stack.pop() !== char) return undefined;
      if (!stack.length) {
        if (argument.trim()) args.push(argument.trim());
        return { args, end: index };
      }
    } else if (char === ',' && stack.length === 1) {
      args.push(argument.trim());
      argument = '';
      continue;
    }
    argument += char;
  }
  return undefined;
}

export function parseMvuCommands(text: string): MvuCommand[] {
  const indexed: Array<{ index: number; command: MvuCommand }> = [];
  const patches: Array<{ start: number; end: number }> = [];
  const patchPattern = /<(json_?patch)>([\s\S]*?)<\/\1>/gi;
  for (const match of text.matchAll(patchPattern)) {
    const index = match.index ?? 0;
    patches.push({ start: index, end: index + match[0].length });
    for (const command of patchCommands(match[2])) indexed.push({ index, command });
  }
  const pattern = /_\.(set|add|insert|assign|remove|unset|delete)\(/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    const patch = patches.find(span => match!.index >= span.start && match!.index < span.end);
    if (patch) {
      pattern.lastIndex = patch.end;
      continue;
    }
    const parsed = scanArguments(text, pattern.lastIndex);
    if (!parsed) continue;
    pattern.lastIndex = parsed.end + 1;
    if (text[parsed.end + 1] !== ';') continue;
    const name = match[1];
    const valid =
      name === 'add'
        ? parsed.args.length === 2
        : name === 'remove' || name === 'unset' || name === 'delete'
          ? parsed.args.length >= 1
          : parsed.args.length >= 2;
    if (!valid) continue;
    let end = parsed.end + 2;
    const comment = /^\s*\/\/([^\n\r]*)/.exec(text.slice(end));
    if (comment) end += comment[0].length;
    const type =
      name === 'remove' || name === 'unset' || name === 'delete'
        ? 'delete'
        : name === 'assign' || name === 'insert'
          ? 'insert'
          : name === 'add'
            ? 'add'
            : 'set';
    indexed.push({
      index: match.index,
      command: { type, args: parsed.args, reason: comment?.[1].trim() ?? '', full_match: text.slice(match.index, end) },
    });
    pattern.lastIndex = end;
  }
  return indexed.sort((left, right) => left.index - right.index).map(item => item.command);
}

function readPath(root: JsonValue, parts: Path): JsonValue | undefined {
  let value: JsonValue | undefined = root;
  for (const part of parts) {
    if (Array.isArray(value)) {
      if (!/^\d+$/.test(part) || !Object.hasOwn(value, part)) return undefined;
      value = value[Number(part)];
    } else if (isObject(value) && Object.hasOwn(value, part)) value = value[part];
    else return undefined;
  }
  return value;
}

function writePath(root: JsonValue, parts: Path, value: JsonValue, create = false, replaceParents = false): JsonValue {
  if (!parts.length) return value;
  if (replaceParents && !Array.isArray(root) && !isObject(root)) root = {};
  let container = root;
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    if (!Array.isArray(container) && !isObject(container))
      throw new Error(`MVU path has a primitive parent: ${parts.join('.')}`);
    if (Array.isArray(container) && (!/^\d+$/.test(part) || !Number.isSafeInteger(Number(part))))
      throw new Error(`Invalid MVU array index: ${part}`);
    if (Array.isArray(container) && Number(part) > container.length) {
      if (!replaceParents) throw new Error(`MVU array index is out of range: ${part}`);
      while (container.length < Number(part)) container.push(null);
    }
    if (index === parts.length - 1) {
      Object.defineProperty(container, part, { value, enumerable: true, writable: true, configurable: true });
    } else {
      let child = readPath(container, [part]);
      if (create && (child === undefined || (replaceParents && !Array.isArray(child) && !isObject(child)))) {
        child = /^\d+$/.test(parts[index + 1]) ? [] : {};
        Object.defineProperty(container, part, { value: child, enumerable: true, writable: true, configurable: true });
      }
      if (child === undefined) throw new Error(`MVU parent path does not exist: ${parts.join('.')}`);
      container = child;
    }
  }
  return root;
}

/** Copy only the display/delta ancestors that this command changes. */
function writeMetadataPath(root: JsonValue, parts: Path, value: JsonValue): JsonValue {
  if (!parts.length) return value;
  const node: JsonObject | JsonValue[] = Array.isArray(root) ? root.slice() : isObject(root) ? { ...root } : {};
  const [part, ...rest] = parts;
  if (Array.isArray(node)) {
    if (!/^\d+$/.test(part) || !Number.isSafeInteger(Number(part))) throw new Error(`Invalid MVU array index: ${part}`);
    while (node.length < Number(part)) node.push(null);
  }
  let child = Object.hasOwn(node, part) ? (node as JsonObject)[part] : null;
  if (rest.length && !Array.isArray(child) && !isObject(child)) child = /^\d+$/.test(rest[0]) ? [] : {};
  Object.defineProperty(node, part, {
    value: writeMetadataPath(child, rest, value),
    enumerable: true,
    writable: true,
    configurable: true,
  });
  return node;
}

function schemaAt(schema: JsonObject | undefined, parts: Path): JsonObject | undefined {
  let node = schema;
  for (const part of parts) {
    if (node?.type === 'array' && /^\d+$/.test(part)) node = isObject(node.elementType) ? node.elementType : undefined;
    else if (node?.type === 'object' && isObject(node.properties) && Object.hasOwn(node.properties, part))
      node = isObject(node.properties[part]) ? node.properties[part] : undefined;
    else return undefined;
  }
  return node;
}

function deepMerge(target: JsonValue, source: JsonValue): JsonValue {
  if (Array.isArray(source)) {
    const result = Array.isArray(target) ? target : [];
    for (let index = 0; index < source.length; index++) result[index] = deepMerge(result[index] ?? null, source[index]);
    return result;
  }
  if (isObject(source)) {
    const result = isObject(target) ? target : {};
    for (const [key, value] of Object.entries(source)) {
      Object.defineProperty(result, key, {
        value: deepMerge(Object.hasOwn(result, key) ? result[key] : null, value),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return result;
  }
  return source;
}

function applyTemplate(value: JsonValue, template: JsonValue | undefined, strict: boolean, concat: boolean): JsonValue {
  if (!template) return value;
  if (isObject(value) && isObject(template)) return deepMerge(detach(template), value);
  if (Array.isArray(template) && Array.isArray(value))
    return concat ? [...value, ...template.map(detach)] : deepMerge(detach(template), value);
  if (Array.isArray(template) && !isObject(value) && !Array.isArray(value) && !strict)
    return concat ? [value, ...template.map(detach)] : deepMerge(detach(template), [value]);
  return value;
}

/** Reconcile Core schemas after structural or type-changing edits. */
function regenerateSchema(data: JsonValue, old: JsonObject | undefined, recursive = false): JsonObject {
  if (Array.isArray(data)) {
    const previous = old?.type === 'array' ? old : undefined;
    let extensible = previous?.extensible === true || recursive;
    const descendantRecursive = previous?.recursiveExtensible === true || recursive;
    let template = previous?.template;
    const markedExtensible = data.includes(EXTENSIBLE_MARKER);
    for (let index = data.length - 1; index >= 0; index--) {
      const item = data[index];
      if (item === EXTENSIBLE_MARKER) {
        extensible = true;
        data.splice(index, 1);
      } else if (isObject(item) && item.$arrayMeta === true && isObject(item.$meta)) {
        if (typeof item.$meta.extensible === 'boolean') extensible = item.$meta.extensible || recursive;
        if (item.$meta.template !== undefined) template = item.$meta.template;
        data.splice(index, 1);
      }
    }
    if (markedExtensible) extensible = true;
    const node: JsonObject = {
      type: 'array',
      extensible,
      recursiveExtensible: descendantRecursive,
      elementType: data.length
        ? regenerateSchema(
            data[0],
            isObject(previous?.elementType) ? previous.elementType : undefined,
            descendantRecursive,
          )
        : { type: 'any' },
    };
    if (template !== undefined) node.template = detach(template);
    // Core has a single element schema, but metadata is stripped from every item.
    for (let index = 1; index < data.length; index++)
      regenerateSchema(data[index], isObject(node.elementType) ? node.elementType : undefined, descendantRecursive);
    return node;
  }
  if (isObject(data)) {
    const previous = old?.type === 'object' ? old : undefined;
    const meta = isObject(data.$meta) ? data.$meta : undefined;
    const extensible =
      previous?.extensible === true || meta?.extensible === true || meta?.recursiveExtensible === true || recursive;
    const descendantRecursive =
      previous?.recursiveExtensible === true || meta?.recursiveExtensible === true || recursive;
    const properties: JsonObject = {};
    const node: JsonObject = { type: 'object', extensible, recursiveExtensible: descendantRecursive, properties };
    const template = meta?.template ?? previous?.template;
    if (template !== undefined) node.template = detach(template);
    delete data.$meta;
    const oldProperties = isObject(previous?.properties) ? previous.properties : {};
    for (const [key, value] of Object.entries(data)) {
      const oldChildValue = Object.hasOwn(oldProperties, key) ? oldProperties[key] : undefined;
      const oldChild = isObject(oldChildValue) ? oldChildValue : undefined;
      const child = regenerateSchema(value, oldChild, extensible && descendantRecursive);
      child.required =
        typeof oldChild?.required === 'boolean'
          ? oldChild.required
          : !extensible || (Array.isArray(meta?.required) && meta.required.includes(key));
      Object.defineProperty(properties, key, { value: child, enumerable: true, writable: true, configurable: true });
    }
    for (const key of ['strictSet', 'strictTemplate', 'concatTemplateArray']) {
      if (meta?.[key] !== undefined) node[key] = meta[key];
      else if (previous?.[key] !== undefined) node[key] = previous[key];
    }
    return node;
  }
  return {
    type: typeof data === 'string' || typeof data === 'number' || typeof data === 'boolean' ? typeof data : 'any',
  };
}

/** Metadata in any array item is consumed even though Core shares one element schema. */
function hasCoreMetadata(data: JsonValue): boolean {
  if (Array.isArray(data)) {
    for (let index = 0; index < data.length; index++)
      if (data[index] === EXTENSIBLE_MARKER || hasCoreMetadata(data[index])) return true;
  } else if (isObject(data)) {
    if (Object.hasOwn(data, '$meta')) return true;
    for (const key in data) if (Object.hasOwn(data, key) && hasCoreMetadata(data[key])) return true;
  }
  return false;
}

/** Check reconciliation's whole-tree invariant without allocating a replacement schema. */
function coreSchemaCurrent(
  data: JsonValue,
  schema: JsonObject | undefined,
  recursive = false,
  property = false,
): boolean {
  if (!schema || (property && typeof schema.required !== 'boolean')) return false;
  const object = isObject(data),
    array = Array.isArray(data);
  for (const key in schema)
    if (Object.hasOwn(schema, key)) {
      if (key === 'type' || (key === 'required' && property)) continue;
      if ((object || array) && (key === 'extensible' || key === 'recursiveExtensible' || key === 'template')) continue;
      if (
        object &&
        (key === 'properties' || key === 'strictSet' || key === 'strictTemplate' || key === 'concatTemplateArray')
      )
        continue;
      if (array && key === 'elementType') continue;
      return false;
    }
  if (object || array) {
    const extensible = schema.extensible === true || recursive;
    const descendantRecursive = schema.recursiveExtensible === true || recursive;
    if (schema.extensible !== extensible || schema.recursiveExtensible !== descendantRecursive) return false;
    if (Array.isArray(data)) {
      if (schema.type !== 'array' || !isObject(schema.elementType)) return false;
      if (
        !coreSchemaCurrent(data.length ? data[0] : null, schema.elementType, data.length ? descendantRecursive : false)
      )
        return false;
      for (let index = 0; index < data.length; index++) {
        if (data[index] === EXTENSIBLE_MARKER || (index > 0 && hasCoreMetadata(data[index]))) return false;
      }
      return true;
    }
    if (!isObject(data) || schema.type !== 'object' || !isObject(schema.properties) || Object.hasOwn(data, '$meta'))
      return false;
    for (const key in data)
      if (Object.hasOwn(data, key)) {
        const child = Object.hasOwn(schema.properties, key) ? schema.properties[key] : undefined;
        if (!isObject(child) || !coreSchemaCurrent(data[key], child, extensible && descendantRecursive, true))
          return false;
      }
    for (const key in schema.properties)
      if (Object.hasOwn(schema.properties, key) && !Object.hasOwn(data, key)) return false;
    return true;
  }
  return (
    schema.type ===
    (typeof data === 'string' || typeof data === 'number' || typeof data === 'boolean' ? typeof data : 'any')
  );
}

function equal(left: JsonValue, right: JsonValue): boolean {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right))
    return left.length === right.length && left.every((value, index) => equal(value, right[index]));
  if (isObject(left) && isObject(right)) {
    const keys = Object.keys(left);
    return (
      keys.length === Object.keys(right).length &&
      keys.every(key => Object.hasOwn(right, key) && equal(left[key], right[key]))
    );
  }
  return false;
}

function deleteAt(
  root: JsonValue,
  parts: Path,
  target: JsonValue | undefined,
  schema: JsonObject | undefined,
): JsonValue {
  if (!parts.length && target === undefined) throw new Error('MVU cannot delete the stat_data root');
  const parentParts = target === undefined ? parts.slice(0, -1) : parts;
  const parent = readPath(root, parentParts);
  if (!Array.isArray(parent) && !isObject(parent)) throw new Error('MVU delete target is not a collection');
  let key: string | number;
  if (target === undefined) key = parts[parts.length - 1];
  else if (Array.isArray(parent))
    key = typeof target === 'number' ? target : parent.findIndex(item => equal(item, target));
  else key = typeof target === 'number' ? Object.keys(parent)[target] : String(target);
  if (key === undefined) throw new Error('MVU delete target does not exist');
  const rule = schemaAt(schema, parentParts);
  // Original Core special-cases one-argument numeric paths before checking schema.
  const numericPath = target === undefined && /^\d+$/.test(String(key)) && Array.isArray(parent);
  if (rule?.type === 'array' && !numericPath && rule.extensible !== true)
    throw new Error('MVU cannot remove from a non-extensible array');
  const property =
    rule?.type === 'object' && isObject(rule.properties) && Object.hasOwn(rule.properties, String(key))
      ? rule.properties[String(key)]
      : undefined;
  if (isObject(property) && property.required === true) throw new Error(`MVU cannot remove required key: ${key}`);
  if (Array.isArray(parent)) {
    const index = Number(key);
    if (!Number.isInteger(index) || index < 0 || index >= parent.length)
      throw new Error('MVU removal index does not exist');
    parent.splice(index, 1);
  } else {
    if (!Object.hasOwn(parent, key)) throw new Error(`MVU removal key does not exist: ${key}`);
    delete parent[String(key)];
  }
  return root;
}

/** Apply one detached, atomic command with an explicitly selected dialect. */
export function applyMvuCommand(
  state: VariableRuntimeState,
  command: MvuCommand,
  mode: 'core' | 'helper',
): VariableRuntimeState {
  const values = detach(state.values) as JsonObject;
  if (!isObject(values.stat_data)) throw new Error('MVU data requires stat_data');
  const core = mode === 'core';
  const schema = core && isObject(state.mvu?.schema) ? state.mvu.schema : undefined;
  const metadata = { ...state.mvu };
  const args = detach(command.args);
  if (!Array.isArray(args) || typeof args[0] !== 'string') throw new Error('MVU command requires a string path');
  const unquoted = unquotePath(args[0]);
  const pathText = !core ? unquoted.replace(/^(?:stat_data|status_current_variables)\./, '') : unquoted;
  const parts = parsePath(pathText);
  const before = readPath(values.stat_data, parts);
  const original = readPath(state.values.stat_data, parts);
  const reason = command.reason ? `(${command.reason})` : '';
  let display = '';
  let tupleValueEdited = false;
  switch (command.type) {
    case 'set': {
      if (args.length < 2) throw new Error('MVU set requires a value');
      if (core && before === undefined && parts.length) throw new Error(`MVU set path does not exist: ${pathText}`);
      let value = commandValue(args[args.length - 1]);
      const tuple =
        core &&
        schema?.strictSet !== true &&
        Array.isArray(before) &&
        before.length === 2 &&
        typeof before[1] === 'string' &&
        !Array.isArray(before[0]);
      let previous = before === undefined ? null : detach(before);
      if (tuple && Array.isArray(before)) {
        previous = detach(before[0]);
        value = typeof before[0] === 'number' && value !== null ? Number(value) : value;
        if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('MVU value must be a finite number');
        before[0] = value;
        tupleValueEdited = true;
      } else {
        if (core && typeof before === 'number' && value !== null && typeof value === 'string') value = Number(value);
        if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('MVU value must be a finite number');
        values.stat_data = writePath(values.stat_data, parts, value, !core);
      }
      if (
        core &&
        schema?.strictSet !== true &&
        Array.isArray(previous) &&
        previous.length === 2 &&
        typeof previous[1] === 'string' &&
        Array.isArray(value)
      ) {
        previous = previous[0];
        value = value[0];
      }
      display = `${JSON.stringify(previous).replace(/^[\\"'` ]*(.*?)[\\"'` ]*$/s, '$1')}->${JSON.stringify(value).replace(/^[\\"'` ]*(.*?)[\\"'` ]*$/s, '$1')} ${reason}`;
      break;
    }
    case 'add': {
      if (args.length !== 2 || before === undefined) throw new Error('MVU add requires an existing path and delta');
      const tuple =
        core &&
        Array.isArray(before) &&
        before.length === 2 &&
        typeof before[1] === 'string' &&
        typeof before[0] !== 'object';
      const original = tuple && Array.isArray(before) ? before[0] : before;
      const deltaValue = commandValue(args[1]);
      const delta = core ? deltaValue : Number(deltaValue);
      if (typeof delta !== 'number' || !Number.isFinite(delta)) throw new Error('MVU delta must be a finite number');
      let updated: JsonValue;
      if (typeof original === 'number') updated = Number((original + delta).toPrecision(12));
      else if (
        core &&
        typeof original === 'string' &&
        Number.isNaN(Number(original)) &&
        !Number.isNaN(Date.parse(original))
      )
        updated = new Date(Date.parse(original) + delta).toISOString();
      else throw new Error('MVU add target must be a number or Core date');
      if (typeof updated === 'number' && !Number.isFinite(updated))
        throw new Error('MVU value must be a finite number');
      if (tuple && Array.isArray(before)) {
        before[0] = updated;
        tupleValueEdited = true;
      } else values.stat_data = writePath(values.stat_data, parts, updated);
      display = `${JSON.stringify(original)}->${JSON.stringify(updated)} ${reason}`;
      break;
    }
    case 'insert':
    case 'assign': {
      if (args.length < 2) throw new Error('MVU insert requires a value');
      if (before !== undefined && before !== null && !Array.isArray(before) && !isObject(before))
        throw new Error('MVU insert target must be an array or object');
      const rule = schemaAt(schema, parts);
      const key = args.length >= 3 ? commandValue(args[1]) : undefined;
      let value = commandValue(args.length === 2 ? args[1] : args[2]);
      if (rule?.type === 'array' && rule.extensible !== true)
        throw new Error('MVU cannot insert into a non-extensible array');
      if (rule?.type === 'object' && rule.extensible === false) {
        if (args.length === 2) throw new Error('MVU cannot merge a non-extensible object');
        if (!isObject(rule.properties) || !Object.hasOwn(rule.properties, String(key)))
          throw new Error(`MVU cannot insert unknown key: ${String(key)}`);
      }
      let collection = before;
      if (collection === undefined || collection === null) {
        if (core && before === undefined) throw new Error(`MVU insert path does not exist: ${pathText}`);
        collection = args.length === 2 && Array.isArray(value) ? [] : {};
        values.stat_data = writePath(values.stat_data, parts, collection, !core);
      }
      if (Array.isArray(collection) || args.length >= 3)
        value = applyTemplate(
          value,
          core ? rule?.template : undefined,
          schema?.strictTemplate === true,
          schema?.concatTemplateArray !== false,
        );
      if (Array.isArray(collection)) {
        if (args.length === 2) {
          collection.push(value);
          display = `ASSIGNED ${JSON.stringify(value)} into array '${pathText}' ${reason}`;
        } else {
          if (typeof key !== 'number' && key !== '-') throw new Error('MVU array insertion requires a number or -');
          if (typeof key === 'number' && !Number.isFinite(key)) throw new Error('Invalid MVU insertion index');
          collection.splice(key === '-' ? collection.length : key, 0, value);
          display = `ASSIGNED ${JSON.stringify(value)} into '${pathText}' at index ${key === '-' || key === -1 ? 'tail' : key} ${reason}`;
        }
      } else if (isObject(collection)) {
        if (args.length === 2) {
          if (core) {
            if (!isObject(value)) throw new Error('MVU object merge requires an object');
            deepMerge(collection, value);
          } else if (value !== null) {
            for (const [key, item] of Object.entries(value))
              Object.defineProperty(collection, key, {
                value: item,
                enumerable: true,
                writable: true,
                configurable: true,
              });
          }
          display = `MERGED object ${JSON.stringify(value)} into object '${pathText}' ${reason}`;
        } else {
          Object.defineProperty(collection, String(key), {
            value,
            enumerable: true,
            writable: true,
            configurable: true,
          });
          display = `ASSIGNED key '${String(key)}' with value ${JSON.stringify(value)} into object '${pathText}' ${reason}`;
        }
      } else throw new Error('MVU insert target must be a collection');
      break;
    }
    case 'delete': {
      if (!parts.length) throw new Error('MVU cannot delete the stat_data root');
      if (before === undefined) throw new Error(`MVU delete path does not exist: ${pathText}`);
      const target = args.length > 1 ? commandValue(args[1]) : undefined;
      const parent = readPath(values.stat_data, parts.slice(0, -1));
      const indexedKey = isObject(before) && typeof target === 'number' ? Object.keys(before)[target] : undefined;
      if (!core && args.length > 1) {
        const extra = typeof target === 'string' ? parsePath(target) : [String(target)];
        values.stat_data = deleteAt(values.stat_data, [...parts, ...extra], undefined, undefined);
      } else values.stat_data = deleteAt(values.stat_data, parts, target, schema);
      if (core && args.length === 1 && Array.isArray(parent) && /^\d+$/.test(parts[parts.length - 1])) display = '';
      else if (args.length === 1) display = `REMOVED path '${pathText}' ${reason}`;
      else if (isObject(before))
        display =
          typeof target === 'number'
            ? `REMOVED ${target + 1}th entry ('${indexedKey}') from object '${pathText}' ${reason}`
            : `REMOVED key '${String(target)}' from object '${pathText}' ${reason}`;
      else display = `REMOVED item from '${pathText}' ${reason}`;
      break;
    }
    case 'move': {
      if (args.length !== 2 || typeof args[1] !== 'string' || before === undefined || !parts.length)
        throw new Error('MVU move requires an existing source and destination');
      const toPath = unquotePath(args[1]);
      const destination = parsePath(core ? toPath : toPath.replace(/^(?:stat_data|status_current_variables)\./, ''));
      if (core && destination.length && readPath(values.stat_data, destination) === undefined)
        throw new Error('MVU Core move destination must exist, like set');
      if (destination.length > parts.length && parts.every((part, index) => destination[index] === part))
        throw new Error('MVU cannot move a value into its own descendant');
      if (destination.length === parts.length && destination.every((part, index) => part === parts[index])) break;
      const value = detach(before);
      values.stat_data = deleteAt(values.stat_data, parts, undefined, schema);
      values.stat_data = writePath(values.stat_data, destination, value, !core);
      display = `MOVED '${pathText}' to '${args[1]}' ${reason}`;
      break;
    }
    default:
      throw new Error(`Unsupported MVU command: ${String(command.type)}`);
  }
  if (core) {
    const after = readPath(values.stat_data, parts);
    // Only actual scalar edits can reuse metadata, and only while every branch
    // is already reconciled. Original callbacks may have changed any branch.
    const scalar =
      original === null
        ? after === null
        : original !== undefined && typeof original !== 'object' && after !== null && typeof after === typeof original;
    const tupleScalar =
      tupleValueEdited &&
      Array.isArray(original) &&
      Array.isArray(after) &&
      original.length === 2 &&
      after.length === 2 &&
      original[1] === after[1] &&
      typeof original[0] !== 'object' &&
      typeof original[0] === typeof after[0];
    const affected = schemaAt(schema, parts);
    const schemaStable =
      ((scalar && affected?.type === (original === null ? 'any' : typeof original)) ||
        (tupleScalar &&
          affected?.type === 'array' &&
          isObject(affected.elementType) &&
          Array.isArray(original) &&
          affected.elementType.type === typeof original[0])) &&
      coreSchemaCurrent(values.stat_data, schema);
    if (!(command.type === 'set' || command.type === 'add') || !schemaStable || !schema) {
      const generated = regenerateSchema(values.stat_data, schema);
      if (generated.type === 'object') metadata.schema = generated;
    }
    const displayData = state.mvu?.display_data === undefined ? detach(state.values.stat_data) : state.mvu.display_data;
    const deltaData = state.mvu?.delta_data ?? {};
    metadata.display_data = display ? writeMetadataPath(displayData, parts, display) : displayData;
    metadata.delta_data = display ? writeMetadataPath(deltaData, parts, display) : deltaData;
  }
  return { values, ...(state.mvu || core ? { mvu: metadata } : {}) };
}

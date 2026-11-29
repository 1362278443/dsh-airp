// SPDX-License-Identifier: MIT
// Adapted from MagVarUpdate 0a730cd4a9b99689d1135a49b542c780b977c24c:
// native resource snapshots replace Tavern globals/storage; see LICENSE for the MagVarUpdate notice.
import JSON5 from 'json5';
import { jsonrepair } from 'jsonrepair';
import { parseDocument } from 'yaml';
import { jsonObject } from '../../shared/core/model.js';
import { mergeInitializationValues } from '../../shared/core/message.js';
import type { Asset, JsonObject, JsonValue, ResourceSnapshot, VariableRuntimeState } from '../../shared/core/model.js';

type Render = (text: string, state: VariableRuntimeState) => string;
const object = (value: JsonValue | undefined): JsonObject | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
const EXTENSIBLE_MARKER = '$__META_EXTENSIBLE__$';

/** Match util/common.ts: YAML first unless the source starts as JSON, then JSON5/repair. */
function parseInitialData(content: string): JsonObject {
  const jsonFirst = /^[\[{]/s.test(content.trimStart());
  let parsed: unknown;
  if (!jsonFirst) {
    try {
      parsed = parseDocument(content, { merge: true }).toJS();
      return jsonObject(parsed);
    } catch {
      /* Try JSON dialects next. */
    }
  }
  try {
    parsed = JSON5.parse(content);
  } catch {
    try {
      parsed = JSON.parse(jsonrepair(content));
    } catch (error) {
      if (!jsonFirst) throw error;
      parsed = parseDocument(content, { merge: true }).toJS();
    }
  }
  return jsonObject(parsed);
}

function stripInitialMarkup(content: string): string {
  const xml = content.trim().match(/<initvar>([\s\S]*?)<\/initvar>/i);
  const body = (xml?.[1] ?? content).trim();
  const fence = body.match(/```[^\n]*\n([\s\S]*?)\n?```/);
  return (fence?.[1] ?? body).trim();
}

/** Later entries overwrite deeply inside one book; arrays are complete replacements. */
function overwrite(target: JsonObject, patch: JsonObject): void {
  for (const [key, value] of Object.entries(patch)) {
    const existing = Object.hasOwn(target, key) ? object(target[key]) : undefined,
      next = object(value);
    if (existing && next) overwrite(existing, next);
    else
      Object.defineProperty(target, key, {
        value: structuredClone(value),
        writable: true,
        configurable: true,
        enumerable: true,
      });
  }
}

/** Core's data-derived schema is distinct from the open native packet-boundary schema. */
function generateSchema(data: JsonValue, old?: JsonValue, recursive = false): JsonObject {
  const previous = object(old);
  if (Array.isArray(data)) {
    const prior = previous?.type === 'array' ? previous : undefined;
    let extensible = prior?.extensible === true,
      template = prior?.template;
    const recursiveExtensible = recursive || prior?.recursiveExtensible === true;
    const carrierIndex = data.findIndex(
      item => object(item)?.$arrayMeta === true && Object.hasOwn(object(item) ?? {}, '$meta'),
    );
    if (carrierIndex >= 0) {
      const meta = object(object(data[carrierIndex])?.$meta);
      if (meta?.extensible !== undefined) extensible = meta.extensible === true;
      if (meta?.template !== undefined) template = meta.template;
      data.splice(carrierIndex, 1);
    }
    const markerIndex = data.indexOf(EXTENSIBLE_MARKER);
    if (markerIndex >= 0) {
      extensible = true;
      data.splice(markerIndex, 1);
    }
    const schema: JsonObject = {
      type: 'array',
      extensible: extensible || recursive,
      recursiveExtensible,
      elementType: data.length ? generateSchema(data[0], prior?.elementType, recursiveExtensible) : { type: 'any' },
    };
    if (template !== undefined) schema.template = structuredClone(template);
    return schema;
  }
  const source = object(data);
  if (source) {
    const prior = previous?.type === 'object' ? previous : undefined,
      priorProperties = object(prior?.properties),
      meta = object(source.$meta);
    const extensible =
      prior?.extensible === true || meta?.extensible === true || meta?.recursiveExtensible === true || recursive;
    const recursiveExtensible = prior?.recursiveExtensible === true || meta?.recursiveExtensible === true || recursive;
    const properties: JsonObject = {},
      schema: JsonObject = { type: 'object', properties, extensible, recursiveExtensible };
    const template = meta?.template !== undefined ? meta.template : prior?.template;
    if (template !== undefined) schema.template = structuredClone(template);
    delete source.$meta;
    for (const [key, value] of Object.entries(source)) {
      const oldChild = priorProperties && Object.hasOwn(priorProperties, key) ? priorProperties[key] : undefined;
      let required = !extensible || (Array.isArray(meta?.required) && meta.required.includes(key));
      if (object(oldChild)?.required === false) required = false;
      else if (object(oldChild)?.required === true) required = true;
      Object.defineProperty(properties, key, {
        value: { ...generateSchema(value, oldChild, extensible && recursiveExtensible), required },
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return schema;
  }
  return {
    type: typeof data === 'string' || typeof data === 'number' || typeof data === 'boolean' ? typeof data : 'any',
  };
}

function cleanMetadata(data: JsonValue): void {
  if (Array.isArray(data)) {
    for (let i = data.length - 1; i >= 0; i--) {
      const item = data[i],
        source = object(item);
      if (item === EXTENSIBLE_MARKER || (source?.$arrayMeta === true && Object.hasOwn(source, '$meta')))
        data.splice(i, 1);
      else cleanMetadata(item);
    }
  } else {
    const source = object(data);
    if (!source) return;
    delete source.$meta;
    for (const value of Object.values(source)) cleanMetadata(value);
  }
}

function refreshSchema(state: VariableRuntimeState): void {
  const statData = object(state.values.stat_data) ?? {},
    meta = object(statData.$meta),
    prior = object(state.mvu?.schema);
  const schema = generateSchema(statData, state.mvu?.schema);
  for (const key of ['strictTemplate', 'concatTemplateArray', 'strictSet']) {
    const flag = meta && Object.hasOwn(meta, key) ? meta[key] : prior?.[key];
    if (flag !== undefined) schema[key] = structuredClone(flag);
  }
  state.values.stat_data = statData;
  if (schema.type === 'object') (state.mvu ??= {}).schema = schema;
  cleanMetadata(statData);
}

/** Build isolated business values and separate Core metadata. */
export function createMvuState(statData: JsonObject): VariableRuntimeState {
  const state: VariableRuntimeState = {
    values: { stat_data: structuredClone(statData) },
    mvu: { display_data: {}, initialized_lorebooks: {}, delta_data: {} },
  };
  refreshSchema(state);
  return state;
}

function selectedBooks(resources: ResourceSnapshot): Asset[] {
  const ids = [...resources.settings.data.globalWorldbookIds];
  const bindings = resources.character.bindings;
  if (bindings.primaryWorldbookId !== null) ids.push(bindings.primaryWorldbookId);
  ids.push(...bindings.auxiliaryWorldbookIds);
  const books = new Map(resources.worldbooks.map(book => [book.id, book]));
  return ids.flatMap(id => {
    const book = books.get(id);
    return book ? [book] : [];
  });
}

/** Reload only uninitialized selected books; existing top-level keys always win. */
export function loadMvuInitialVariables(
  resources: ResourceSnapshot,
  current: VariableRuntimeState,
  render?: Render,
): { found: boolean; state: VariableRuntimeState } {
  const state = structuredClone(current);
  state.values.stat_data = object(state.values.stat_data) ?? {};
  state.mvu ??= {};
  state.mvu.initialized_lorebooks = object(state.mvu.initialized_lorebooks) ?? {};
  const initialized = state.mvu!.initialized_lorebooks,
    statData = state.values.stat_data;
  let found = false;
  for (const book of selectedBooks(resources)) {
    if (Object.hasOwn(initialized, book.name)) continue;
    Object.defineProperty(initialized, book.name, { value: [], enumerable: true, configurable: true, writable: true });
    const raw = book.data.entries,
      entries = Array.isArray(raw) ? raw : Object.values(object(raw) ?? {}),
      merged: JsonObject = {};
    try {
      for (const value of entries) {
        const entry = object(value);
        if (typeof entry?.comment !== 'string' || !/\[initvar\]/i.test(entry.comment)) continue;
        const content = stripInitialMarkup(typeof entry.content === 'string' ? entry.content : '');
        const parsed = parseInitialData(render ? render(content, structuredClone(state)) : content);
        overwrite(merged, parsed);
      }
      // This is deliberately shallow: never fill nested fields of an existing top-level key.
      for (const [key, value] of Object.entries(merged)) {
        if (!Object.hasOwn(statData, key))
          Object.defineProperty(statData, key, { value, enumerable: true, configurable: true, writable: true });
      }
      found = true;
    } catch {
      // Upstream aborts the entire failed book, remembers its key, and continues other books.
    }
  }
  if (found) refreshSchema(state);
  return { found, state };
}

export function resolveMvuInitialization(
  resources: ResourceSnapshot,
  render?: Render,
  nativeValues: JsonObject = {},
): { found: boolean; state: VariableRuntimeState } {
  const native = structuredClone(nativeValues),
    statData = native.stat_data === undefined ? {} : jsonObject(native.stat_data, 'stat_data');
  const { stat_data: _statData, ...roots } = native;
  const state = createMvuState(statData);
  state.values = mergeInitializationValues(state.values, roots);
  return loadMvuInitialVariables(resources, state, render);
}

/** Opening blocks replace the primary seed; command settlement happens after registration. */
export function resolveMvuOpening(
  common: VariableRuntimeState,
  text: string,
  resources: ResourceSnapshot,
  render?: Render,
): VariableRuntimeState {
  const state = structuredClone(common),
    overridden: JsonObject = {};
  let applied = false;
  for (const match of text.matchAll(/<initvar>([\s\S]*?)<\/initvar>/gi)) {
    const content = stripInitialMarkup(match[1]);
    try {
      overwrite(overridden, parseInitialData(render ? render(content, structuredClone(common)) : content));
      applied = true;
    } catch {
      // Invalid opening blocks do not invalidate other successfully parsed blocks.
    }
  }
  if (!applied) return state;
  state.values.stat_data = overridden;
  state.mvu!.initialized_lorebooks = {};
  const primary = resources.worldbooks.find(book => book.id === resources.character.bindings.primaryWorldbookId);
  Object.defineProperty(state.mvu!.initialized_lorebooks, primary?.name ?? 'unknown', {
    value: [],
    enumerable: true,
    configurable: true,
    writable: true,
  });
  const loaded = loadMvuInitialVariables(resources, state, render);
  // Also generate metadata when primary is the only selected (and therefore skipped) book.
  if (!loaded.found) refreshSchema(loaded.state);
  return loaded.state;
}

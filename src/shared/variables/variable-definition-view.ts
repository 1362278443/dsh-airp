import type { JsonObject, JsonValue } from '../core/model.js';
import { formatVariablePath, parseVariablePath } from './variable-path.js';

export interface DefinitionBinding {
  definitionPath: string[];
  origin: 'native' | 'mvu' | 'inherited';
  nativeSchemaPath?: string[];
  notes?: string[];
}
/** A display/index model, never a replacement for authored or MVU validators. */
export interface VariableDefinitionView {
  schema: JsonObject;
  bindings: Record<string, DefinitionBinding>;
}

const object = (value: JsonValue | undefined): JsonObject | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
const set = (target: JsonObject, key: string, value: JsonValue): void => {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
};
const inferredObjects = new WeakMap<object, JsonObject>();
const primitiveSchemas = new Map<string, JsonObject>();
const mergedSchemas = new WeakMap<JsonObject, WeakMap<JsonObject, JsonObject>>();

/** Multiple samples share an items definition; disagreement does not invent a type. */
function inferSamples(samples: JsonValue[]): JsonObject {
  if (!samples.length) return {};
  const single =
    samples.length === 1 && samples[0] !== null && typeof samples[0] === 'object' ? (samples[0] as object) : undefined;
  const cached = single && inferredObjects.get(single);
  if (cached) return cached;
  const remember = (schema: JsonObject) => {
    if (single) inferredObjects.set(single, schema);
    return schema;
  };
  const type = (value: JsonValue): string => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value);
  const kind = type(samples[0]);
  if (samples.some(value => type(value) !== kind)) return {};
  if (kind === 'array')
    return remember({ type: 'array', items: inferSamples(samples.flatMap(value => value as JsonValue[])) });
  if (kind !== 'object') {
    let schema = primitiveSchemas.get(kind);
    if (!schema) {
      schema = { type: kind };
      primitiveSchemas.set(kind, schema);
    }
    return schema;
  }
  const grouped = new Map<string, JsonValue[]>(),
    properties: JsonObject = {};
  for (const sample of samples)
    for (const [key, value] of Object.entries(sample as JsonObject)) {
      const group = grouped.get(key);
      if (group) group.push(value);
      else grouped.set(key, [value]);
    }
  for (const [key, values] of grouped) set(properties, key, inferSamples(values));
  return remember({ type: 'object', properties });
}

/** Preserve authored attributes while adding only display nodes for actual inherited values. */
function mergeSchema(authored: JsonObject | undefined, inferred: JsonObject): JsonObject {
  if (!authored) return inferred;
  const cached = mergedSchemas.get(authored)?.get(inferred);
  if (cached) return cached;
  const result = { ...inferred, ...authored },
    declared = object(authored.properties),
    actual = object(inferred.properties);
  if (declared || actual) {
    const properties: JsonObject = {};
    for (const key of new Set([...Object.keys(declared ?? {}), ...Object.keys(actual ?? {})]))
      set(
        properties,
        key,
        mergeSchema(
          declared && Object.hasOwn(declared, key) ? object(declared[key]) : undefined,
          actual && Object.hasOwn(actual, key) ? (object(actual[key]) ?? {}) : {},
        ),
      );
    result.properties = properties;
  }
  if (object(authored.items) || object(inferred.items))
    result.items = mergeSchema(object(authored.items), object(inferred.items) ?? {});
  let cache = mergedSchemas.get(authored);
  if (!cache) {
    cache = new WeakMap();
    mergedSchemas.set(authored, cache);
  }
  cache.set(inferred, result);
  return result;
}

function indexDefinition(
  schema: JsonObject,
  values: JsonObject,
  native?: JsonObject,
): Record<string, DefinitionBinding> {
  const bindings: Record<string, DefinitionBinding> = {};
  const visit = (
    node: JsonObject,
    value: JsonValue | undefined,
    path: Array<string | number>,
    definitionPath: string[],
    authored?: JsonObject,
    nativeSchemaPath?: string[],
  ): void => {
    const binding: DefinitionBinding = {
      definitionPath,
      origin: authored ? 'native' : 'inherited',
      ...(authored ? { nativeSchemaPath } : {}),
    };
    Object.defineProperty(bindings, formatVariablePath(path), {
      value: binding,
      enumerable: true,
      configurable: true,
      writable: true,
    });
    const properties = object(node.properties),
      declared = object(authored?.properties),
      actual = object(value);
    for (const key of new Set([...Object.keys(properties ?? {}), ...Object.keys(actual ?? {})])) {
      const child = properties && Object.hasOwn(properties, key) ? object(properties[key]) : undefined;
      const owner = declared && Object.hasOwn(declared, key) ? object(declared[key]) : undefined;
      visit(
        child ?? {},
        actual && Object.hasOwn(actual, key) ? actual[key] : undefined,
        [...path, key],
        child ? [...definitionPath, 'properties', key] : definitionPath,
        owner,
        owner ? [...nativeSchemaPath!, 'properties', key] : undefined,
      );
    }
    if (Array.isArray(value))
      for (let i = 0; i < value.length; i++) {
        const items = object(node.items),
          owner = object(authored?.items);
        visit(
          items ?? {},
          value[i],
          [...path, i],
          items ? [...definitionPath, 'items'] : definitionPath,
          owner,
          owner ? [...nativeSchemaPath!, 'items'] : undefined,
        );
      }
  };
  visit(schema, values, [], [], native, native ? [] : undefined);
  return bindings;
}

export function inferDefinitionView(values: JsonObject): VariableDefinitionView {
  const schema = inferSamples([values]);
  return { schema, bindings: indexDefinition(schema, values) };
}

/** Native edit ownership follows original declaration nodes, never merged properties. */
export function combineDefinitionViews(
  nativeSchema: JsonObject,
  values: JsonObject,
  mvuView?: VariableDefinitionView,
): VariableDefinitionView {
  const inferred = inferSamples([values]),
    native = nativeSchema;
  const merged = mergeSchema(native, inferred),
    schema = mvuView ? { ...merged, properties: { ...object(merged.properties) } } : merged;
  const bindings = indexDefinition(schema, values, native);
  if (mvuView) {
    const properties = object(schema.properties)!;
    const authoredStat = object(object(nativeSchema.properties)?.stat_data);
    set(properties, 'stat_data', mergeSchema(mvuView.schema, authoredStat ?? {}));
    const statView = {
      schema: properties.stat_data as JsonObject,
      bindings: indexDefinition(properties.stat_data as JsonObject, object(values.stat_data) ?? {}),
    };
    for (const key of Object.keys(bindings)) if (parseVariablePath(key)[0] === 'stat_data') delete bindings[key];
    for (const [key, binding] of Object.entries(statView.bindings)) {
      const source = Object.hasOwn(mvuView.bindings, key) ? mvuView.bindings[key] : binding;
      const definitionPath = binding.definitionPath,
        notes = [...(source.notes ?? [])];
      let authored: JsonValue | undefined = authoredStat;
      for (const part of definitionPath) authored = object(authored)?.[part];
      if (object(authored)) {
        const attributes = Object.fromEntries(
          Object.entries(authored as JsonObject).filter(([name]) => name !== 'properties' && name !== 'items'),
        );
        if (Object.keys(attributes).length)
          notes.push(`此 MVU 路径另有原生声明约束：${JSON.stringify(attributes)}（仅展示，原有校验保留）。`);
      }
      const path = formatVariablePath(['stat_data', ...parseVariablePath(key)]);
      Object.defineProperty(bindings, path, {
        value: {
          definitionPath: ['properties', 'stat_data', ...definitionPath],
          origin: 'mvu',
          ...(notes.length ? { notes } : {}),
        },
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return { schema, bindings };
}

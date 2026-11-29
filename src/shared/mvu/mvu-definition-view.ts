import type { JsonObject, JsonValue } from '../core/model.js';
import { combineDefinitionViews, inferDefinitionView } from '../variables/variable-definition-view.js';
import type { VariableDefinitionView } from '../variables/variable-definition-view.js';

const object = (value: JsonValue | undefined): JsonObject | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
const nativeAttributes: Readonly<Record<string, true>> = {
  title: true,
  description: true,
  readOnly: true,
  enum: true,
  minimum: true,
  maximum: true,
  exclusiveMinimum: true,
  exclusiveMaximum: true,
  minLength: true,
  maxLength: true,
  minItems: true,
  maxItems: true,
  minProperties: true,
  maxProperties: true,
};
const coreFlags: Readonly<Record<string, true>> = {
  extensible: true,
  template: true,
  recursiveExtensible: true,
  strictSet: true,
  strictTemplate: true,
  concatTemplateArray: true,
};
const types: Readonly<Record<string, true>> = {
  object: true,
  array: true,
  string: true,
  number: true,
  integer: true,
  boolean: true,
  null: true,
};

/** Translate display attributes only; original Core commands and validation stay authoritative. */
export function coreDefinitionView(schema: JsonValue | undefined, statData: JsonObject): VariableDefinitionView {
  const inferred = inferDefinitionView(statData),
    notes = new Map<string, string[]>();
  const convert = (raw: JsonValue | undefined, fallback: JsonObject, path: string[]): JsonObject => {
    const source = object(raw),
      messages: string[] = [],
      result: JsonObject = {};
    if (!source || typeof source.type !== 'string' || !Object.hasOwn(types, source.type)) {
      messages.push(`此字段按业务值推导类型，Core 类型未解析：${JSON.stringify(source?.type ?? raw ?? null)}。`);
      if (source)
        for (const [key, value] of Object.entries(source))
          if (key !== 'type' && key !== 'properties' && key !== 'elementType')
            messages.push(`Core ${key}：${JSON.stringify(value)}（原规则信息）。`);
      notes.set(JSON.stringify(path), messages);
      return fallback;
    }
    result.type = source.type;
    for (const [key, value] of Object.entries(source)) {
      if (Object.hasOwn(nativeAttributes, key)) result[key] = value;
      else if (key === 'required' && typeof value === 'boolean')
        messages.push(`Core required：${value}（${value ? '此字段不可删除' : '此字段允许删除'}）。`);
      else if (Object.hasOwn(coreFlags, key)) messages.push(`Core ${key}：${JSON.stringify(value)}（由 Core 处理）。`);
      else if (key !== 'type' && key !== 'properties' && key !== 'elementType' && key !== 'required')
        messages.push(`Core ${key}：${JSON.stringify(value)}（原规则信息）。`);
    }
    if (source.type === 'object') {
      const declared = object(source.properties),
        actual = object(fallback.properties),
        properties: JsonObject = {},
        required: string[] = [];
      for (const key of new Set([...Object.keys(declared ?? {}), ...Object.keys(actual ?? {})])) {
        const child = declared && Object.hasOwn(declared, key) ? declared[key] : undefined;
        const inferredChild = actual && Object.hasOwn(actual, key) ? (object(actual[key]) ?? {}) : {};
        Object.defineProperty(properties, key, {
          value: convert(child, inferredChild, [...path, 'properties', key]),
          enumerable: true,
          writable: true,
          configurable: true,
        });
        if (object(child)?.required === true) required.push(key);
      }
      result.properties = properties;
      if (required.length) result.required = required;
    } else if (source.type === 'array')
      result.items = convert(source.elementType, object(fallback.items) ?? {}, [...path, 'items']);
    if (messages.length) notes.set(JSON.stringify(path), messages);
    return result;
  };
  const converted = convert(schema, inferred.schema, []),
    view = combineDefinitionViews(converted, statData);
  for (const binding of Object.values(view.bindings)) {
    binding.origin = 'mvu';
    delete binding.nativeSchemaPath;
    const messages = notes.get(JSON.stringify(binding.definitionPath));
    if (messages) binding.notes = messages;
  }
  return view;
}

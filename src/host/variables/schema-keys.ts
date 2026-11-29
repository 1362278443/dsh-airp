import type { JsonObject, JsonValue } from '../../shared/core/model.js';

// Ajv intentionally excludes __proto__ from properties, and JS schema literals
// also treat it specially. Prefix every object key only inside validation: this
// is collision-free and keeps enum keys such as constructor/valueOf ordinary data.
const prefix = '$airp$';
const keysOf = Object.keys;
const define = Object.defineProperty;
const isArray = Array.isArray;
const startsWith = Function.prototype.call.bind(String.prototype.startsWith) as (
  value: string,
  prefix: string,
) => boolean;
const slice = Function.prototype.call.bind(String.prototype.slice) as (value: string, start: number) => string;
const encodeKey = (key: string): string => prefix + key;
export const decodeValidatorKey = (key: string): string => (startsWith(key, prefix) ? slice(key, prefix.length) : key);
function put(target: object, key: string | number, value: JsonValue): void {
  define(target, key, { value, enumerable: true, writable: true, configurable: true });
}
export function encodeValidatorData(value: JsonValue): JsonValue {
  if (value === null || typeof value !== 'object') return value;
  if (isArray(value)) {
    const result: JsonValue[] = [];
    for (let i = 0; i < value.length; i++) put(result, i, encodeValidatorData(value[i]));
    return result;
  }
  const result: JsonObject = {};
  const keys = keysOf(value);
  for (let i = 0; i < keys.length; i++) put(result, encodeKey(keys[i]), encodeValidatorData(value[keys[i]]));
  return result;
}
export function encodeValidatorSchema(schema: JsonObject): JsonObject {
  const result = { ...schema };
  if (schema.properties && typeof schema.properties === 'object' && !isArray(schema.properties)) {
    const properties: JsonObject = {};
    for (const key of keysOf(schema.properties)) {
      const child = schema.properties[key];
      put(properties, encodeKey(key), typeof child === 'boolean' ? child : encodeValidatorSchema(child as JsonObject));
    }
    result.properties = properties;
  }
  if (isArray(schema.required)) result.required = schema.required.map(key => encodeKey(key as string));
  if (isArray(schema.enum)) result.enum = schema.enum.map(encodeValidatorData);
  for (const key of ['items', 'additionalProperties']) {
    const child = schema[key];
    if (child && typeof child === 'object' && !isArray(child)) result[key] = encodeValidatorSchema(child);
  }
  return result;
}
export function decodeValidatorPointer(pointer: string): string {
  return pointer
    .split('/')
    .map((part, index) =>
      index === 0
        ? part
        : decodeValidatorKey(part.replace(/~1/g, '/').replace(/~0/g, '~')).replace(/~/g, '~0').replace(/\//g, '~1'),
    )
    .join('/');
}

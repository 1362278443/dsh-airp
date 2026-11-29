import { encodeValidatorSchema } from './schema-keys.js';
import Ajv2020 from 'ajv/dist/2020.js';
import standaloneCode from 'ajv/dist/standalone/index.js';
import type { JsonObject } from '../../shared/core/model.js';
import { schemaRangeError, validateVariableDefinition } from '../../shared/variables/variables.js';
import { mvuNativeSchema } from '../../shared/mvu/mvu-card.js';
import type { VariableDefinition, VariableDiagnostic } from '../../shared/variables/variables.js';

/** JSON-only preparation; no Ajv or host callbacks enter the realm. */
export interface PreparedDefinition {
  definition: VariableDefinition;
  validatorSource: string;
}
export class VariableEvaluationError extends Error {
  constructor(readonly diagnostic: VariableDiagnostic) {
    super(diagnostic.reason);
    this.name = 'VariableEvaluationError';
  }
}
const keywords = new Set([
  '$schema',
  'type',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'minProperties',
  'maxProperties',
  'title',
  'description',
  'readOnly',
]);
const types = new Set(['string', 'integer', 'number', 'boolean', 'null', 'object', 'array']);
function checkSchema(schema: JsonObject, path = 'schema'): void {
  for (const key of Object.keys(schema))
    if (!keywords.has(key)) throw Error(`${path}: unsupported schema keyword ${key}`);
  if (
    schema.$schema !== undefined &&
    (path !== 'schema' || schema.$schema !== 'https://json-schema.org/draft/2020-12/schema')
  )
    throw Error(`${path}: unsupported schema dialect`);
  const type = schema.type;
  if (
    !(typeof type === 'string' && types.has(type)) &&
    !(
      Array.isArray(type) &&
      type.length === 2 &&
      type.includes('null') &&
      type.every(t => typeof t === 'string' && types.has(t)) &&
      type[0] !== type[1]
    )
  )
    throw Error(`${path}: schema type must be one basic type, optionally nullable`);
  const rangeError = schemaRangeError(schema);
  if (rangeError) throw Error(`${path}: ${rangeError}`);
  if (schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties))
    for (const [key, child] of Object.entries(schema.properties)) {
      if (!child || typeof child !== 'object' || Array.isArray(child))
        throw Error(`${path}.properties.${key}: expected schema object`);
      checkSchema(child, `${path}.properties.${key}`);
    }
  for (const key of ['items', 'additionalProperties']) {
    const child = schema[key];
    if (child && typeof child === 'object' && !Array.isArray(child)) checkSchema(child, `${path}.${key}`);
  }
}
const compiledDefinitionCache = new Map<string, PreparedDefinition>();
const MAX_COMPILED_DEFINITION_CACHE = 64;

export function compileVariableDefinition(input: VariableDefinition): PreparedDefinition {
  try {
    const key = JSON.stringify(input);
    const cached = compiledDefinitionCache.get(key);
    if (cached) return structuredClone(cached);
    const definition = validateVariableDefinition(input);
    if (definition.mvu) definition.schema = mvuNativeSchema(definition.schema);
    checkSchema(definition.schema);
    if (definition.schema.type !== 'object' || (!definition.mvu && definition.schema.additionalProperties !== false))
      throw Error('schema: root must be a closed object');
    const ajv = new Ajv2020({
      strict: true,
      strictRequired: true,
      allErrors: true,
      coerceTypes: false,
      useDefaults: false,
      removeAdditional: false,
      ownProperties: true,
      code: { source: true },
    });
    // Reject malformed author schemas before the internal key encoding changes them.
    ajv.validateSchema(definition.schema, true);
    const validate = ajv.compile(encodeValidatorSchema(definition.schema));
    const prepared: PreparedDefinition = { definition, validatorSource: standaloneCode(ajv, validate) };
    if (compiledDefinitionCache.size >= MAX_COMPILED_DEFINITION_CACHE) {
      const oldest = compiledDefinitionCache.keys().next().value;
      if (oldest !== undefined) compiledDefinitionCache.delete(oldest);
    }
    compiledDefinitionCache.set(key, structuredClone(prepared));
    return prepared;
  } catch (error) {
    throw new VariableEvaluationError({
      code: 'schema',
      stage: 'definition',
      reason: error instanceof Error ? error.message : String(error),
    });
  }
}

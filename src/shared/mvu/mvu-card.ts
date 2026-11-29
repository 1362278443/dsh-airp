import { ContractError } from '../core/model.js';
import type { JsonObject, JsonValue, MvuCompatibility } from '../core/model.js';

const object = (value: JsonValue | undefined): JsonObject | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;

/** Native validation only checks the packet boundary; Core/Zod owns business rules. */
export const mvuVariableSchema: JsonObject = {
  type: 'object',
  properties: { stat_data: { type: 'object', additionalProperties: true } },
  required: ['stat_data'],
  additionalProperties: true,
};
export const MVU_METADATA_KEYS: readonly string[] = ['schema', 'display_data', 'delta_data', 'initialized_lorebooks'];
/** Native fields keep their constraints; stat_data is the separate compatibility namespace. */
export function mvuNativeSchema(schema: JsonObject): JsonObject {
  const properties = schema.properties === undefined ? {} : object(schema.properties);
  if (!properties) throw new ContractError('schema.properties: expected object');
  if (Object.hasOwn(properties, 'stat_data')) return schema;
  if (schema.required !== undefined && !Array.isArray(schema.required))
    throw new ContractError('schema.required: expected array');
  return {
    ...schema,
    properties: { ...properties, stat_data: { type: 'object', additionalProperties: true } },
    required: [...(Array.isArray(schema.required) ? schema.required : []), 'stat_data'],
  };
}

interface CardScript {
  script: JsonObject;
  id: string;
  enabled: boolean;
}
function* scripts(value: JsonValue | undefined, path: string, enabled = true): Generator<CardScript> {
  if (Array.isArray(value)) {
    if (value[0] === 'script' || value[0] === 'scripts') {
      yield* scripts(value[1], `${path}.1`, enabled);
    } else {
      for (let i = 0; i < value.length; i++) {
        const child = value[i];
        // Legacy TavernHelper tuples also carry variables; those are never executable.
        if (Array.isArray(child) && typeof child[0] === 'string' && child[0] !== 'script' && child[0] !== 'scripts')
          continue;
        yield* scripts(child, `${path}.${i}`, enabled);
      }
    }
    return;
  }
  const source = object(value);
  if (!source) return;
  const active = enabled && source.enabled !== false;
  if (source.type === 'folder' || source.scripts !== undefined || source.children !== undefined) {
    yield* scripts(source.scripts, `${path}.scripts`, active);
    yield* scripts(source.children, `${path}.children`, active);
  } else if ((source.type === undefined || source.type === 'script') && typeof source.content === 'string') {
    yield { script: source, id: typeof source.id === 'string' ? source.id : `mvu-script:${path}`, enabled: active };
  }
}

function executableMvuScript(content: string): boolean {
  return (
    /\bregisterMvuSchema\s*\(|\bmvu_zod\.(?:[cm]?js|ts)\b|\bMvu\s*\??\.\s*events\b|\bvariable_events\b|\bmag_(?:variable_initialized|variable_update_started|variable_updated|variable_update_ended|command_parsed|before_message_update)\b/.test(
      content,
    ) ||
    (/\bregisterVariableSchema\s*\(/.test(content) && /\bstat_data\b/.test(content))
  );
}

/** Derive compatibility from original source, without changing external card fields. */
export function readMvuCardConfiguration(data: JsonObject): MvuCompatibility | undefined {
  const fields = object(data.data) ?? data,
    helper = object(fields.extensions)?.tavern_helper;
  const schemaScripts: MvuCompatibility['schemaScripts'] = [];
  let detected = false;
  for (const { script, id, enabled } of scripts(helper, 'tavern_helper')) {
    if (!enabled || typeof script.content !== 'string') continue;
    const executable = executableMvuScript(script.content);
    if (executable)
      schemaScripts.push({ id, name: typeof script.name === 'string' ? script.name : id, content: script.content });
    if (
      executable ||
      /\bMagVarUpdate\b|\bmagvarupdate\b|\bMvu\s*\.\s*(?:getMvuData|parseMessage|reloadInitVar)\b/.test(script.content)
    )
      detected = true;
  }
  const book = object(fields.character_book),
    rawEntries = book?.entries;
  const entries = Array.isArray(rawEntries) ? rawEntries : Object.values(object(rawEntries) ?? {});
  if (
    entries.some(value => {
      const entry = object(value);
      return (
        (typeof entry?.comment === 'string' && /\[initvar\]/i.test(entry.comment)) ||
        (typeof entry?.content === 'string' && /<initvar>[\s\S]*?<\/initvar>/i.test(entry.content))
      );
    })
  )
    detected = true;
  const openings = [fields.first_mes, ...(Array.isArray(fields.alternate_greetings) ? fields.alternate_greetings : [])];
  if (openings.some(text => typeof text === 'string' && /<initvar>[\s\S]*?<\/initvar>/i.test(text))) detected = true;
  return detected ? { schemaScripts } : undefined;
}

/** Write back into the original helper/folder representation, preserving other data. */
export function updateMvuSchemaScript(data: JsonObject, id: string, content: string): JsonObject {
  const result = structuredClone(data),
    fields = object(result.data) ?? result;
  for (const item of scripts(object(fields.extensions)?.tavern_helper, 'tavern_helper')) {
    if (item.id !== id) continue;
    item.script.content = content;
    return result;
  }
  throw new ContractError(`MVU 脚本不存在：${id}`);
}

import type { JsonObject, JsonValue } from '../../shared/core/model.js';
import { objectValue } from '../../shared/core/model.js';
import { validateVariableJson, validateVariableValues } from '../../shared/variables/variables.js';
import type { VariableOperation, VariableWrite } from '../../shared/variables/variables.js';
import { affectedPaths, applyTreeOperation, treeValueAt } from './variable-tree-operations.js';
import { formatVariablePath } from '../../shared/variables/variable-path.js';

export type SchemaPath = string[];
const keywords: Readonly<Record<string, true>> = {
  $schema: true,
  type: true,
  properties: true,
  required: true,
  additionalProperties: true,
  items: true,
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
  title: true,
  description: true,
  readOnly: true,
};
const types = new Set(['string', 'integer', 'number', 'boolean', 'null', 'object', 'array']);
const validatedJsonSchemas = new WeakSet<JsonObject>(),
  validatedSchemaNodes = new WeakSet<JsonObject>(),
  schemaCollections = new WeakSet<object>();
function rememberSchemaCollections(value: JsonValue): void {
  if (!value || typeof value !== 'object' || schemaCollections.has(value)) return;
  schemaCollections.add(value);
  for (const child of Object.values(value)) rememberSchemaCollections(child);
}
function copySchemaValue(value: JsonValue, previous: JsonValue | undefined): JsonValue {
  if (value === previous || (value !== null && typeof value === 'object' && schemaCollections.has(value))) return value;
  if (Array.isArray(value) && Array.isArray(previous)) {
    const next: JsonValue[] = [];
    for (let index = 0; index < value.length; index++) {
      if (!Object.hasOwn(value, index)) throw Error('枚举或约束数组不能包含空项。');
      next.push(copySchemaValue(value[index], previous[index]));
    }
    schemaCollections.add(next);
    return next;
  }
  if (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    previous &&
    typeof previous === 'object' &&
    !Array.isArray(previous)
  ) {
    objectValue(value);
    const next: JsonObject = {};
    for (const [key, child] of Object.entries(value))
      Object.defineProperty(next, key, {
        value: copySchemaValue(child, Object.hasOwn(previous, key) ? previous[key] : undefined),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    schemaCollections.add(next);
    return next;
  }
  const next = validateVariableJson(value);
  rememberSchemaCollections(next);
  return next;
}
export function assertEditableSchema(schema: JsonObject, allowOpenRoot = false): void {
  const check = (node: JsonObject, path: string) => {
    if (
      node.$schema !== undefined &&
      (path !== 'schema' || node.$schema !== 'https://json-schema.org/draft/2020-12/schema')
    )
      throw Error(`${path}: 不支持 schema 方言`);
    if (validatedSchemaNodes.has(node)) return;
    for (const key of Object.keys(node))
      if (!Object.hasOwn(keywords, key)) throw Error(`${path}: 不支持 schema 关键字 ${key}`);
    if (node.enum !== undefined && !Array.isArray(node.enum)) throw Error(`${path}.enum: 枚举值必须是数组`);
    const type = node.type;
    if (
      !(typeof type === 'string' && types.has(type)) &&
      !(
        Array.isArray(type) &&
        type.length === 2 &&
        type.includes('null') &&
        type[0] !== type[1] &&
        type.every(t => typeof t === 'string' && types.has(t))
      )
    )
      throw Error(`${path}: 类型必须是基础类型，可组合 null`);
    if (node.properties !== undefined)
      for (const [key, value] of Object.entries(objectValue(node.properties)))
        check(objectValue(value) as JsonObject, `${path}.properties.${key}`);
    for (const key of ['items', 'additionalProperties'])
      if (node[key] && typeof node[key] === 'object' && !Array.isArray(node[key]))
        check(node[key] as JsonObject, `${path}.${key}`);
    validatedSchemaNodes.add(node);
  };
  if (!validatedJsonSchemas.has(schema)) {
    validateVariableValues(schema);
    validatedJsonSchemas.add(schema);
    rememberSchemaCollections(schema);
  }
  check(schema, 'schema');
  if (schema.type !== 'object' || (!allowOpenRoot && schema.additionalProperties !== false))
    throw Error('schema: 顶层必须为封闭对象 (closed object)');
}
export function schemaAt(schema: JsonObject, path: SchemaPath): JsonObject {
  let node = schema;
  for (const key of path) {
    if (!Object.hasOwn(node, key)) throw Error('定义字段不存在');
    node = objectValue(node[key]) as JsonObject;
  }
  return node;
}
function replaceSchemaNode(
  schema: JsonObject,
  path: SchemaPath,
  replacement: JsonObject,
  allowOpenRoot: boolean,
): JsonObject {
  let next = replacement;
  if (path.length) {
    next = { ...schema };
    let original = schema,
      parent = next;
    for (const [index, key] of path.entries()) {
      const child = index === path.length - 1 ? replacement : { ...(objectValue(original[key]) as JsonObject) };
      Object.defineProperty(parent, key, { value: child, enumerable: true, writable: true, configurable: true });
      original = original[key] as JsonObject;
      parent = child;
    }
  }
  // The original schema and every introduced value are already valid JSON.
  validatedJsonSchemas.add(next);
  rememberSchemaCollections(next);
  assertEditableSchema(next, allowOpenRoot);
  return next;
}
/** Patch only the selected schema node; unrelated keywords stay lossless. */
export function patchVariableSchema(
  schema: JsonObject,
  path: SchemaPath,
  patch: Record<string, JsonValue | undefined>,
  allowOpenRoot = false,
): JsonObject {
  assertEditableSchema(schema, allowOpenRoot);
  const node = { ...schemaAt(schema, path) };
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(keywords, key)) throw Error(`不支持 schema 关键字 ${key}`);
    if (value === undefined) delete node[key];
    else
      Object.defineProperty(node, key, {
        value: copySchemaValue(value, node[key]),
        enumerable: true,
        writable: true,
        configurable: true,
      });
  }
  return replaceSchemaNode(schema, path, node, allowOpenRoot);
}
type DefinitionFieldEdit =
  { type: 'add'; name: string } | { type: 'rename'; name: string; nextName: string } | { type: 'remove'; name: string };
export function editDefinitionField(
  schema: JsonObject,
  path: SchemaPath,
  action: DefinitionFieldEdit,
  allowOpenRoot = false,
): JsonObject {
  assertEditableSchema(schema, allowOpenRoot);
  const node = schemaAt(schema, path),
    properties = { ...objectValue(node.properties ?? {}) } as JsonObject,
    required = Array.isArray(node.required) ? node.required : [];
  if (node.type !== 'object' && !(Array.isArray(node.type) && node.type.includes('object')))
    throw Error('只能为对象添加字段');
  const name = action.type === 'rename' ? action.nextName : action.name;
  if (!name.trim()) throw Error('请填写字段名');
  if (
    action.type !== 'remove' &&
    Object.hasOwn(properties, name) &&
    !(action.type === 'rename' && action.name === name)
  )
    throw Error('字段名已经存在');
  if (action.type === 'add')
    Object.defineProperty(properties, name, {
      value: { type: 'string' },
      enumerable: true,
      writable: true,
      configurable: true,
    });
  else {
    if (!Object.hasOwn(properties, action.name)) throw Error('定义字段不存在');
    const previous = properties[action.name];
    delete properties[action.name];
    if (action.type === 'rename')
      Object.defineProperty(properties, name, {
        value: previous,
        enumerable: true,
        writable: true,
        configurable: true,
      });
  }
  return replaceSchemaNode(
    schema,
    path,
    {
      ...node,
      properties,
      required: required.flatMap(key => (key !== action.name ? [key] : action.type === 'rename' ? [name] : [])),
    },
    allowOpenRoot,
  );
}
export function valueMatchesSchemaType(value: JsonValue, type: JsonValue): boolean {
  const types = Array.isArray(type) ? type : [type];
  return types.some(item =>
    item === 'null'
      ? value === null
      : item === 'array'
        ? Array.isArray(value)
        : item === 'object'
          ? value !== null && typeof value === 'object' && !Array.isArray(value)
          : item === 'integer'
            ? typeof value === 'number' && Number.isInteger(value)
            : typeof value === item,
  );
}
const allRangeKeywords = [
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
] as const;
/** Switch a field's type and drop incompatible owned initial values and enum entries atomically. */
export function applyNativeTypeChange(
  schema: JsonObject,
  values: JsonObject,
  initial: JsonObject | undefined,
  schemaPath: SchemaPath,
  nextBaseType: string,
  mvu: boolean,
): { schema: JsonObject; initialValues?: JsonObject; completeValues: JsonObject } {
  const node = schemaAt(schema, schemaPath);
  const currentBase = Array.isArray(node.type) ? node.type.find(item => item !== 'null') : node.type;
  const nextType: JsonValue =
    Array.isArray(node.type) && nextBaseType !== 'null' ? [nextBaseType, 'null'] : nextBaseType;
  const fields: Record<string, JsonValue | undefined> = { type: nextType };
  if (nextBaseType !== currentBase) {
    const keepRanges =
      nextBaseType === 'number' || nextBaseType === 'integer'
        ? ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum']
        : nextBaseType === 'string'
          ? ['minLength', 'maxLength']
          : nextBaseType === 'array'
            ? ['minItems', 'maxItems']
            : nextBaseType === 'object'
              ? ['minProperties', 'maxProperties']
              : [];
    for (const key of allRangeKeywords) if (!keepRanges.includes(key)) fields[key] = undefined;
    if (nextBaseType !== 'object') {
      fields.properties = undefined;
      fields.required = undefined;
      fields.additionalProperties = undefined;
    } else {
      if (node.properties === undefined) fields.properties = {};
      if (node.required === undefined) fields.required = [];
      if (node.additionalProperties === undefined) fields.additionalProperties = false;
    }
    if (nextBaseType !== 'array') fields.items = undefined;
    else if (node.items === undefined) fields.items = { type: 'string' };
    if (nextBaseType === 'boolean' || nextBaseType === 'null') fields.enum = undefined;
    else if (Array.isArray(node.enum)) {
      const compatible = node.enum.filter(item => valueMatchesSchemaType(item, nextType));
      fields.enum = compatible.length ? compatible : undefined;
    }
  }
  const nextSchema = patchVariableSchema(schema, schemaPath, fields, mvu);
  if (initial === undefined || nextBaseType === currentBase || !schemaPath.length)
    return { schema: nextSchema, initialValues: initial, completeValues: values };
  const at = (root: JsonObject, path: readonly (string | number)[]): JsonValue | undefined =>
    path.reduce<JsonValue | undefined>(
      (item, key) =>
        item && typeof item === 'object' && Object.hasOwn(item, key) ? (item as JsonObject)[String(key)] : undefined,
      root,
    );
  let targets: Array<Array<string | number>> = [[]];
  for (let index = 0; index < schemaPath.length; index++) {
    const key = schemaPath[index];
    if (key === 'properties') {
      const property = schemaPath[++index];
      targets = targets.flatMap(path => {
        const parent = at(initial, path);
        return parent && typeof parent === 'object' && !Array.isArray(parent) && Object.hasOwn(parent, property)
          ? [[...path, property]]
          : [];
      });
    } else if (key === 'items') {
      targets = targets.flatMap(path => {
        const array = at(initial, path);
        return Array.isArray(array) ? array.map((_, item) => [...path, item]) : [];
      });
    } else if (key === 'additionalProperties') {
      const parentProps = objectValue(schemaAt(schema, schemaPath.slice(0, index)).properties ?? {});
      targets = targets.flatMap(path => {
        const parent = at(initial, path);
        return parent && typeof parent === 'object' && !Array.isArray(parent)
          ? Object.keys(parent)
              .filter(name => !Object.hasOwn(parentProps, name))
              .map(name => [...path, name])
          : [];
      });
    } else {
      targets = [];
      break;
    }
  }
  // Remove higher array indices first so earlier removals do not shift later indices.
  targets.sort((a, b) => {
    const length = Math.min(a.length, b.length);
    for (let index = 0; index < length; index++)
      if (a[index] !== b[index]) {
        if (typeof a[index] === 'number' && typeof b[index] === 'number')
          return (b[index] as number) - (a[index] as number);
        return String(a[index]).localeCompare(String(b[index]));
      }
    return b.length - a.length;
  });
  const operations: VariableOperation[] = [];
  for (const targetPath of targets) {
    const existing = at(initial, targetPath);
    if (existing === undefined || valueMatchesSchemaType(existing, nextType)) continue;
    if (isInitialPathReadOnly(values, initial, targetPath, mvu, schema)) continue;
    operations.push({ op: 'remove', path: formatVariablePath(targetPath) });
  }
  if (!operations.length) return { schema: nextSchema, initialValues: initial, completeValues: values };
  const result = applyCardInitialDraft(values, initial, operations, 0, mvu, nextSchema);
  if (result.failed.length) throw Error(result.failed.map(failure => failure.reason).join('；'));
  return { schema: nextSchema, initialValues: result.values, completeValues: result.completeValues };
}
/** A native declaration and its owned values change together; source subtrees never move. */
export function applyNativeFieldEdit(
  schema: JsonObject,
  values: JsonObject,
  initial: JsonObject,
  schemaPath: SchemaPath,
  valuePath: Array<string | number>,
  action: DefinitionFieldEdit,
  mvu: boolean,
): {
  schema: JsonObject;
  initialValues: JsonObject;
  completeValues: JsonObject;
  selectionPath: Array<string | number>;
} {
  const sourceError = () => Error('来源字段只读；不能接管、删除或移动来源子树，请修改原来源。');
  const at = (root: JsonObject, path: readonly (string | number)[]): JsonValue | undefined =>
    path.reduce<JsonValue | undefined>(
      (node, key) =>
        node && typeof node === 'object' && Object.hasOwn(node, key) ? (node as JsonObject)[String(key)] : undefined,
      root,
    );
  const name = action.type === 'rename' ? action.nextName : action.name;
  const reserved = (path: readonly (string | number)[]) => mvu && path[0] === 'stat_data';
  const targets: Array<Array<string | number>> = [[]];
  // An item schema is shared by every concrete array element, not owned by one index.
  for (let index = 0; index < schemaPath.length; index++) {
    const key = schemaPath[index];
    if (key === 'properties') {
      const property = schemaPath[++index];
      targets.forEach(path => path.push(property));
    } else if (key === 'items') {
      const expanded = targets.flatMap(path => {
        const array = at(values, path);
        return Array.isArray(array) ? array.map((_, item) => [...path, item]) : [];
      });
      targets.splice(0, targets.length, ...expanded);
    } else throw Error('只能修改原生对象字段，不能修改其他字段模板。');
  }
  if (reserved([...valuePath, name])) throw sourceError();
  for (const parentPath of targets) {
    if (reserved([...parentPath, name])) throw sourceError();
    // Mixed owned objects may add siblings, but an entirely inherited parent cannot be adopted.
    for (let length = 1; length <= parentPath.length; length++) {
      const path = parentPath.slice(0, length),
        parent = at(values, path);
      if (parent !== undefined && at(initial, path) === undefined) throw sourceError();
    }
    const destination = [...parentPath, name],
      previous = [...parentPath, action.name];
    if (
      action.type !== 'remove' &&
      (action.type !== 'rename' || name !== action.name) &&
      at(values, destination) !== undefined
    ) {
      if (isInitialPathReadOnly(values, initial, destination, mvu, schema)) throw sourceError();
    }
    if (action.type !== 'add' && isInitialPathReadOnly(values, initial, previous, mvu, schema)) throw sourceError();
  }
  const nextSchema = editDefinitionField(schema, schemaPath, action, mvu);
  if (action.type === 'add')
    return { schema: nextSchema, initialValues: initial, completeValues: values, selectionPath: [...valuePath, name] };
  const operations = targets.flatMap<VariableOperation>(parentPath => {
    const path = [...parentPath, action.name];
    if (
      (at(values, path) === undefined && at(initial, path) === undefined) ||
      (action.type === 'rename' && name === action.name)
    )
      return [];
    return action.type === 'remove'
      ? [{ op: 'remove', path: formatVariablePath(path) }]
      : [{ op: 'move', from: formatVariablePath(path), path: formatVariablePath(parentPath), key: name }];
  });
  const result = applyCardInitialDraft(values, initial, operations, 0, mvu, nextSchema);
  if (result.failed.length) throw Error(result.failed.map(failure => failure.reason).join('；'));
  return {
    schema: nextSchema,
    initialValues: result.values,
    completeValues: result.completeValues,
    selectionPath: action.type === 'remove' ? valuePath : [...valuePath, name],
  };
}
/** Card ownership, not the schema's model readOnly flag, controls initial drafts. */
export function isInitialPathReadOnly(
  values: JsonObject,
  initial: JsonObject | undefined,
  path: readonly (string | number)[],
  mvu: boolean,
  schema?: JsonObject,
): boolean {
  if (!path.length) return false;
  const root = String(path[0]);
  if (mvu && root === 'stat_data') return true;
  if (schema && !Object.hasOwn(objectValue(schema.properties ?? {}), root) && !Object.hasOwn(initial ?? {}, root))
    return true;
  let current: JsonValue | undefined = values,
    owned: JsonValue | undefined = initial;
  for (const part of path) {
    if (!current || typeof current !== 'object' || !Object.hasOwn(current, part)) return false;
    if (!owned || typeof owned !== 'object' || !Object.hasOwn(owned, part)) return true;
    current = (current as JsonObject)[String(part)];
    owned = (owned as JsonObject)[String(part)];
  }
  const inherited = (value: JsonValue | undefined, owner: JsonValue | undefined): boolean => {
    if (!value || typeof value !== 'object') return false;
    if (!owner || typeof owner !== 'object') return true;
    return Object.keys(value).some(
      key => !Object.hasOwn(owner, key) || inherited((value as JsonObject)[key], (owner as JsonObject)[key]),
    );
  };
  return inherited(current, owned);
}
function prepareInitialAncestors(value: JsonObject, paths: Array<Array<string | number>>): JsonObject {
  let draft = value;
  for (const parts of paths)
    for (let length = 0; length < parts.length - 1; length++) {
      const parentPath = parts.slice(0, length),
        parent = treeValueAt(draft, parentPath),
        key = parts[length];
      if (!parent || typeof parent !== 'object') throw Error('路径必须指向对象或数组。');
      if (!Object.hasOwn(parent, key))
        draft = applyTreeOperation(draft, {
          op: 'insert',
          path: formatVariablePath(parentPath),
          ...(Array.isArray(parent) ? { index: key as number } : { key: key as string }),
          value: {},
        });
    }
  return draft;
}
export function applyCardInitialDraft(
  values: JsonObject,
  initial: JsonObject,
  operations: VariableOperation[],
  revision: number,
  mvu: boolean,
  schema?: JsonObject,
): VariableWrite & { completeValues: JsonObject } {
  let next = initial,
    current = values;
  const succeeded: VariableWrite['succeeded'] = [],
    failed: VariableWrite['failed'] = [];
  for (const [index, operation] of operations.entries()) {
    try {
      const paths = affectedPaths(operation);
      const rootMutation = paths[0].length === 0 && operation.op !== 'insert' && operation.op !== 'move';
      // Array insertion/removal/reordering also mutates the collection, not just one index.
      const collectionPaths = paths
        .filter(
          parts =>
            parts.length &&
            Array.isArray(
              parts
                .slice(0, -1)
                .reduce<JsonValue | undefined>(
                  (value, key) => (value && typeof value === 'object' ? (value as JsonObject)[String(key)] : undefined),
                  current,
                ),
            ),
        )
        .map(parts => parts.slice(0, -1));
      if (
        rootMutation ||
        [...paths, ...collectionPaths].some(parts => isInitialPathReadOnly(current, next, parts, mvu, schema))
      ) {
        failed.push({
          index,
          path: operation.path,
          code: 'permission',
          stage: 'permission',
          reason: '世界书或兼容层初值只读，请修改原来源。',
        });
        continue;
      }
      // Unset authored object ancestors can be created without copying inherited values.
      const preparedInitial = prepareInitialAncestors(next, paths),
        preparedValues = current === next ? preparedInitial : prepareInitialAncestors(current, paths);
      const updated = applyTreeOperation(preparedInitial, operation),
        complete = preparedValues === preparedInitial ? updated : applyTreeOperation(preparedValues, operation);
      next = updated;
      current = complete;
      succeeded.push({ index, path: operation.path });
    } catch (reason) {
      failed.push({
        index,
        path: operation.path,
        code: 'path',
        stage: 'path',
        reason: reason instanceof Error ? reason.message : String(reason),
      });
    }
  }
  return {
    kind: 'all',
    values: next,
    completeValues: current,
    source: { type: 'global' },
    revision: { type: 'global', revision: revision + (succeeded.length ? 1 : 0) },
    succeeded,
    failed,
  };
}
/** Resource draft receipts only. Final schema/Zod validation belongs to resource save. */
export function applyVariableDraft(
  values: JsonObject,
  operations: VariableOperation[],
  revision: number,
): VariableWrite {
  let next = values;
  const succeeded: VariableWrite['succeeded'] = [],
    failed: VariableWrite['failed'] = [];
  for (const [index, operation] of operations.entries()) {
    try {
      next = applyTreeOperation(next, operation);
      succeeded.push({ index, path: operation.path });
    } catch (error) {
      failed.push({
        index,
        path: operation.path,
        code: 'path',
        stage: 'path',
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return {
    kind: 'all',
    values: next,
    source: { type: 'global' },
    revision: { type: 'global', revision: revision + (succeeded.length ? 1 : 0) },
    succeeded,
    failed,
  };
}

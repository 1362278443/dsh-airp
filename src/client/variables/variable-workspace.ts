import type { JsonObject, JsonValue, VariableDefinition } from '../../shared/core/model.js';
import type { VariableDefinitionView, DefinitionBinding } from '../../shared/variables/variable-definition-view.js';
import { formatVariablePath } from '../../shared/variables/variable-path.js';
import { object } from '../resources/resource-edit.js';
import type { SchemaPath } from './variable-definition-edit.js';

export type ValuePath = Array<string | number>;
export interface WorkspaceField {
  id: string;
  label: string;
  schema: JsonObject;
  schemaPath?: SchemaPath;
  definitionPath?: SchemaPath;
  valuePath?: ValuePath;
  value?: JsonValue;
  native: boolean;
  children: WorkspaceField[];
  foreignChildren: boolean;
  initialReadOnly: boolean;
  templates: WorkspaceField[];
  definitionOrigin?: DefinitionBinding['origin'];
  notes?: string[];
}
const emptyAuthoredSchema: JsonObject = { type: 'object', properties: {}, required: [], additionalProperties: false };
/** Read the authored schema, never the MVU packet or an observed display projection. */
export function authoredVariableSchema(data: JsonObject, definition: VariableDefinition): JsonObject {
  const body = object(data.data ?? data),
    state = object(object(object(body.extensions).dsh_airp).state);
  return Object.hasOwn(state, 'schema')
    ? object(state.schema)
    : definition.mvu
      ? emptyAuthoredSchema
      : definition.schema;
}
interface WorkspaceInputs {
  definition?: JsonObject;
  schemaPath?: SchemaPath;
  valuePath?: ValuePath;
  value?: JsonValue;
  owned?: JsonValue;
  native: boolean;
  sourceLocked: boolean;
  schemaLocked: boolean;
  mvu: boolean;
  binding?: DefinitionBinding;
  observed?: JsonObject;
  scopeNotes?: string[];
  templateOrigin?: DefinitionBinding['origin'];
}
const workspaceInputs = new WeakMap<WorkspaceField, WorkspaceInputs>();
const foreignOwnership = new WeakMap<object, WeakMap<object, boolean>>();
function containsForeign(value: JsonValue | undefined, owned: JsonValue | undefined): boolean {
  if (!value || typeof value !== 'object' || value === owned) return false;
  if (!owned || typeof owned !== 'object') return true;
  let owners = foreignOwnership.get(value);
  if (!owners) {
    owners = new WeakMap();
    foreignOwnership.set(value, owners);
  }
  const cached = owners.get(owned);
  if (cached !== undefined) return cached;
  const result = Object.keys(value).some(
    key => !Object.hasOwn(owned, key) || containsForeign((value as JsonObject)[key], (owned as JsonObject)[key]),
  );
  owners.set(owned, result);
  return result;
}
/** Display paths combine values and schema without giving inferred nodes native ownership. */
export function variableWorkspaceFields(
  schema: JsonObject,
  values: JsonObject,
  initial: JsonObject | undefined,
  mvu: boolean,
  view?: VariableDefinitionView,
  previous?: WorkspaceField,
): WorkspaceField {
  const build = (
    label: string,
    definition: JsonObject | undefined,
    schemaPath: SchemaPath | undefined,
    valuePath: ValuePath | undefined,
    value: JsonValue | undefined,
    owned: JsonValue | undefined,
    native: boolean,
    previous?: WorkspaceField,
    sourceLocked = false,
    schemaLocked = false,
    templateNotes?: string[],
    templateOrigin?: DefinitionBinding['origin'],
  ): WorkspaceField => {
    const binding = valuePath && view?.bindings[formatVariablePath(valuePath)];
    let observed: JsonObject | undefined;
    if (binding && view) {
      let current: JsonValue | undefined = view.schema;
      for (const key of binding.definitionPath)
        current =
          current && typeof current === 'object' && Object.hasOwn(current, key)
            ? (current as JsonObject)[key]
            : undefined;
      if (current && typeof current === 'object' && !Array.isArray(current)) observed = current;
    }
    const scopeNotes = mvu && valuePath?.[0] === 'stat_data' ? view?.bindings.stat_data?.notes : templateNotes;
    const old = previous && workspaceInputs.get(previous);
    const observedInput = native && previous && !previous.foreignChildren ? undefined : observed;
    const currentSchemaPath = schemaPath,
      currentValuePath = valuePath;
    if (
      old?.schemaPath &&
      currentSchemaPath &&
      old.schemaPath.length === currentSchemaPath.length &&
      old.schemaPath.every((key, index) => key === currentSchemaPath[index])
    )
      schemaPath = old.schemaPath;
    if (
      old?.valuePath &&
      currentValuePath &&
      old.valuePath.length === currentValuePath.length &&
      old.valuePath.every((key, index) => key === currentValuePath[index])
    )
      valuePath = old.valuePath;
    if (
      old &&
      previous &&
      previous.label === label &&
      old.definition === definition &&
      old.schemaPath === schemaPath &&
      old.valuePath === valuePath &&
      old.value === value &&
      old.owned === owned &&
      old.native === native &&
      old.sourceLocked === sourceLocked &&
      old.schemaLocked === schemaLocked &&
      old.mvu === mvu &&
      old.binding === binding &&
      old.observed === observedInput &&
      old.scopeNotes === scopeNotes &&
      old.templateOrigin === templateOrigin
    )
      return previous;
    const editable = native && !schemaLocked;
    const display: JsonObject = native
      ? (definition ?? {})
      : (observed ??
        definition ??
        (value === undefined ? {} : { type: value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value }));
    const properties = object(definition?.properties),
      displayedProperties = object(display.properties),
      valueObject = object(value),
      ownedObject = object(owned);
    const notes =
      scopeNotes && binding?.notes && scopeNotes !== binding.notes
        ? [...scopeNotes, ...binding.notes]
        : (binding?.notes ?? scopeNotes);
    const node: WorkspaceField = {
      id: JSON.stringify(valuePath === undefined ? ['schema', ...(schemaPath ?? [])] : ['value', ...valuePath]),
      label,
      schema: display,
      schemaPath: editable ? schemaPath : undefined,
      definitionPath: binding?.definitionPath ?? schemaPath,
      valuePath,
      value,
      native: editable,
      children: [],
      templates: [],
      foreignChildren: false,
      initialReadOnly: false,
      definitionOrigin: binding?.origin ?? templateOrigin,
      notes,
    };
    const array =
      Array.isArray(value) ||
      display.type === 'array' ||
      (Array.isArray(display.type) && display.type.includes('array'));
    const lockedSource = sourceLocked || (!!valuePath?.length && value !== undefined && owned === undefined);
    const arrayForeign = Array.isArray(value) && containsForeign(value, owned);
    if (array) {
      const items =
        display.items && typeof display.items === 'object' && !Array.isArray(display.items)
          ? object(display.items)
          : undefined;
      if (Array.isArray(value))
        node.children = value.map((child, index) =>
          build(
            `[${index}]`,
            items,
            schemaPath && items ? [...schemaPath, 'items'] : undefined,
            valuePath && [...valuePath, index],
            child,
            Array.isArray(owned) ? owned[index] : undefined,
            native && !!items && Array.isArray(owned) && Object.hasOwn(owned, index),
            previous?.children[index],
            lockedSource,
            schemaLocked || arrayForeign,
          ),
        );
      if (items)
        node.templates.push(
          build(
            '数组元素定义',
            items,
            schemaPath && [...schemaPath, 'items'],
            undefined,
            undefined,
            undefined,
            native,
            previous?.templates[0],
            false,
            schemaLocked || arrayForeign,
            scopeNotes,
            node.definitionOrigin,
          ),
        );
    } else {
      const previousChildren = new Map(previous?.children.map(child => [child.label, child]));
      for (const key of new Set([
        ...Object.keys(properties),
        ...Object.keys(displayedProperties),
        ...Object.keys(valueObject),
        ...Object.keys(ownedObject),
      ])) {
        const explicit = Object.hasOwn(properties, key),
          foreignRoot = valuePath?.length === 0 && mvu && key === 'stat_data';
        const childOwned = Object.hasOwn(ownedObject, key) ? ownedObject[key] : undefined,
          childValue = Object.hasOwn(valueObject, key) ? valueObject[key] : childOwned;
        const childNative =
          native && explicit && !foreignRoot && (childValue === undefined || Object.hasOwn(ownedObject, key));
        const undeclaredRoot = valuePath?.length === 0 && !explicit && !Object.hasOwn(ownedObject, key);
        node.children.push(
          build(
            key,
            explicit && !foreignRoot
              ? object(properties[key])
              : !foreignRoot && Object.hasOwn(displayedProperties, key)
                ? object(displayedProperties[key])
                : undefined,
            schemaPath && [...schemaPath, 'properties', key],
            valuePath && [...valuePath, key],
            childValue,
            childOwned,
            childNative,
            previousChildren.get(key),
            lockedSource || foreignRoot || undeclaredRoot,
            schemaLocked,
          ),
        );
      }
    }
    node.foreignChildren = node.children.some(child => {
      const key = child.valuePath?.at(-1);
      return (
        child.foreignChildren ||
        (child.valuePath?.length === 1 && mvu && key === 'stat_data') ||
        (child.value !== undefined &&
          (!owned || typeof owned !== 'object' || key === undefined || !Object.hasOwn(owned, key)))
      );
    });
    if (
      !array &&
      display.additionalProperties &&
      typeof display.additionalProperties === 'object' &&
      !Array.isArray(display.additionalProperties)
    )
      node.templates.push(
        build(
          '其他字段定义',
          object(display.additionalProperties),
          schemaPath && [...schemaPath, 'additionalProperties'],
          undefined,
          undefined,
          undefined,
          native,
          previous?.templates[0],
          false,
          schemaLocked || node.foreignChildren,
          scopeNotes,
          node.definitionOrigin,
        ),
      );
    node.initialReadOnly =
      !valuePath || (!!valuePath.length && (lockedSource || (value !== undefined && node.foreignChildren)));
    if (
      previous &&
      node.children.length === previous.children.length &&
      node.children.every((child, index) => child === previous.children[index])
    )
      node.children = previous.children;
    if (
      previous &&
      node.templates.length === previous.templates.length &&
      node.templates.every((child, index) => child === previous.templates[index])
    )
      node.templates = previous.templates;
    workspaceInputs.set(node, {
      definition,
      schemaPath,
      valuePath,
      value,
      owned,
      native,
      sourceLocked,
      schemaLocked,
      mvu,
      binding,
      observed: native && !node.foreignChildren ? undefined : observed,
      scopeNotes,
      templateOrigin,
    });
    return node;
  };
  return build('顶层对象设置', schema, [], [], values, initial, true, previous);
}
export function findWorkspaceField(root: WorkspaceField, id: string): WorkspaceField | undefined {
  if (root.id === id) return root;
  for (const child of root.children) {
    const found = findWorkspaceField(child, id);
    if (found) return found;
  }
  for (const template of root.templates) {
    const found = findWorkspaceField(template, id);
    if (found) return found;
  }
  return undefined;
}
export function filterWorkspaceFields(node: WorkspaceField, query: string): WorkspaceField | undefined {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return node;
  const text =
    `${node.label} ${node.schema.title ?? ''} ${node.valuePath ? formatVariablePath(node.valuePath) : (node.schemaPath ?? []).join('.')} ${node.value !== undefined && typeof node.value !== 'object' ? String(node.value) : ''}`.toLocaleLowerCase();
  if (text.includes(needle)) return node;
  const children = node.children.flatMap(child => {
    const match = filterWorkspaceFields(child, query);
    return match ? [match] : [];
  });
  return children.length ? { ...node, children } : undefined;
}
export function initialValueForSchema(schema: JsonObject): JsonValue {
  if (Array.isArray(schema.enum) && schema.enum.length) return structuredClone(schema.enum[0]);
  const type = Array.isArray(schema.type) ? schema.type.find(item => item !== 'null') : schema.type;
  return type === 'object'
    ? {}
    : type === 'array'
      ? []
      : type === 'number' || type === 'integer'
        ? 0
        : type === 'boolean'
          ? false
          : type === 'null'
            ? null
            : '';
}

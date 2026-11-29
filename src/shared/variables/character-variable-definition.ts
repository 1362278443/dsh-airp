import type { JsonObject, JsonValue, MvuCompatibility, VariableRuntimeState } from '../core/model.js';
import { combineDefinitionViews, inferDefinitionView } from './variable-definition-view.js';
import type { VariableDefinitionView } from './variable-definition-view.js';
import { coreDefinitionView } from '../mvu/mvu-definition-view.js';
export type CharacterDefinitionProjector = (
  nativeSchema: JsonObject,
  state: VariableRuntimeState,
  compatibility?: MvuCompatibility,
) => VariableDefinitionView;

const object = (value: JsonValue | undefined): JsonObject | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
/** Browsing does not execute or extract registered schemas; unknown/Zod modes infer. */
export function characterDefinitionView(
  nativeSchema: JsonObject,
  state: VariableRuntimeState,
  compatibility?: MvuCompatibility,
): VariableDefinitionView {
  if (!state.mvu && !compatibility) return combineDefinitionViews(nativeSchema, state.values);
  const statData = object(state.values.stat_data) ?? {},
    packetSchema = object(state.mvu?.schema);
  const registration = compatibility?.schemaScripts.some(script =>
    /\bregister(?:Mvu|Variable)Schema\b|\bmvu_zod\b/.test(script.content),
  );
  const reliableCore = !registration && packetSchema?.type === 'object' && !!object(packetSchema.properties);
  const mvu = reliableCore ? coreDefinitionView(packetSchema, statData) : inferDefinitionView(statData);
  if (!reliableCore) {
    for (const binding of Object.values(mvu.bindings)) binding.origin = 'mvu';
    mvu.bindings[''].notes = [
      registration ? '类型按业务值推导，原卡 Zod 规则不在此展开。' : '类型按业务值推导，未提供可确认的 Core 结构定义。',
    ];
  }
  return combineDefinitionViews(nativeSchema, state.values, mvu);
}

/** One editor owns the last projection; immutable scalar edits do not rebuild definitions. */
export function createCharacterDefinitionProjector(): CharacterDefinitionProjector {
  let previous:
    | {
        schema: JsonObject;
        state: VariableRuntimeState;
        compatibility?: MvuCompatibility;
        view: VariableDefinitionView;
      }
    | undefined;
  const shape = (before: JsonValue, after: JsonValue): boolean => {
    if (before === after) return true;
    if (before === null || after === null) return before === after;
    if (Array.isArray(before) || Array.isArray(after))
      return (
        Array.isArray(before) &&
        Array.isArray(after) &&
        before.length === after.length &&
        before.every((value, index) => shape(value, after[index]))
      );
    if (typeof before !== typeof after) return false;
    if (typeof before !== 'object' || typeof after !== 'object') return true;
    const keys = Object.keys(before);
    return (
      keys.length === Object.keys(after).length &&
      keys.every(key => Object.hasOwn(after, key) && shape(before[key], after[key]))
    );
  };
  const equal = (left?: readonly string[], right?: readonly string[]) =>
    left === right ||
    (!!left && !!right && left.length === right.length && left.every((value, index) => value === right[index]));
  return (schema, state, compatibility) => {
    if (
      previous?.schema === schema &&
      previous.compatibility === compatibility &&
      previous.state.mvu?.schema === state.mvu?.schema &&
      !!previous.state.mvu === !!state.mvu &&
      shape(previous.state.values, state.values)
    ) {
      previous.state = state;
      return previous.view;
    }
    const view = characterDefinitionView(schema, state, compatibility);
    if (previous)
      for (const [path, binding] of Object.entries(view.bindings)) {
        const old = previous.view.bindings[path];
        if (
          old &&
          old.origin === binding.origin &&
          equal(old.definitionPath, binding.definitionPath) &&
          equal(old.nativeSchemaPath, binding.nativeSchemaPath) &&
          equal(old.notes, binding.notes)
        )
          view.bindings[path] = old;
      }
    previous = { schema, state, compatibility, view };
    return view;
  };
}

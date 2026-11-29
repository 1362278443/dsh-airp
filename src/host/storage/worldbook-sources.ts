import { ContractError, jsonObject } from '../../shared/core/model.js';
import type { Asset, AssetBindings, JsonObject, SessionData, SettingsData } from '../../shared/core/model.js';
import { mergeInitializationValues } from '../../shared/core/message.js';
import type { WorldbookSource } from '../../shared/core/protocol.js';

export function collectWorldbookSources(
  session: SessionData,
  character: AssetBindings,
  preset: AssetBindings,
  persona: AssetBindings | null,
  settings: SettingsData,
): Map<string, WorldbookSource[]> {
  const result = new Map<string, WorldbookSource[]>();
  const add = (id: string | null | undefined, source: WorldbookSource) => {
    if (!id) return;
    const sources = result.get(id);
    if (!sources) result.set(id, [source]);
    else if (!sources.includes(source)) sources.push(source);
  };
  for (const id of session.metadata.worldbookIds) add(id, 'session');
  add(persona?.personaWorldbookId, 'persona');
  add(character.primaryWorldbookId, 'character-primary');
  for (const id of character.auxiliaryWorldbookIds) add(id, 'character-auxiliary');
  for (const id of (session.characterId ? settings.characterWorldbookIds[session.characterId] : undefined) ?? [])
    add(id, 'character-settings');
  for (const id of preset.auxiliaryWorldbookIds) add(id, 'preset');
  for (const id of settings.globalWorldbookIds) add(id, 'global');
  return result;
}

/** Sources arrive in the same priority order as collectWorldbookSources. Earlier fields win. */
export function readInitialVariableSources(
  selectedWorldbooks: Asset[],
  render?: (content: string, values: JsonObject) => string,
): { found: boolean; values: JsonObject } {
  let found = false,
    values: JsonObject = {};
  for (const book of selectedWorldbooks) {
    const raw = book.data.entries;
    const entries = Array.isArray(raw) ? raw : Object.values(raw && typeof raw === 'object' ? raw : {});
    for (const value of entries) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      const comment = String(value.comment ?? value.name ?? ''),
        content = String(value.content ?? '');
      if (
        value.disable ||
        value.enabled === false ||
        (!/^\[InitialVariables\]/i.test(comment) && !/^@@initial_variables\b/m.test(content))
      )
        continue;
      try {
        const body = content.replace(/^@@initial_variables[^\n]*\n?/im, '');
        const parsed = jsonObject(JSON.parse(render ? render(body, values) : body));
        values = mergeInitializationValues(parsed, values);
        found = true;
      } catch (error) {
        throw new ContractError(
          `初始变量 ${book.name}/${comment} 解析失败：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
  return { found, values };
}

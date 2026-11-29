import type { JsonObject, JsonValue } from '../core/model.js';

export interface CharacterStatusBar {
  title: string;
  html: string;
}
const object = (value: JsonValue | undefined): JsonObject =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : {};

/** Explicit card configuration only; message text and regexes are not status sources. */
export function readCharacterStatusBar(data: JsonObject): CharacterStatusBar | null {
  const card = data.data && typeof data.data === 'object' && !Array.isArray(data.data) ? data.data : data;
  const status = object(object(object(card.extensions).dsh_airp).statusBar);
  return typeof status.html === 'string'
    ? { title: typeof status.title === 'string' ? status.title : '角色状态', html: status.html }
    : null;
}

export function writeCharacterStatusBar(data: JsonObject, patch: Partial<CharacterStatusBar>): JsonObject {
  const nested = data.data && typeof data.data === 'object' && !Array.isArray(data.data);
  const card = nested ? (data.data as JsonObject) : data;
  const extensions = object(card.extensions),
    airp = object(extensions.dsh_airp);
  const next = {
    ...card,
    extensions: {
      ...extensions,
      dsh_airp: { ...airp, statusBar: { title: '角色状态', html: '', ...object(airp.statusBar), ...patch } },
    },
  };
  return nested ? { ...data, data: next } : next;
}

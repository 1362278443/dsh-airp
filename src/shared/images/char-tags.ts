import type { CharacterAppearanceEntry, CharAppearanceFloorDelta, GlobalCharacterAppearanceEntry, ImageDynamicMarkerTemplates, SessionCharAppearanceBaseline } from './types.js';
import { DEFAULT_IMAGE_DYNAMIC_TEMPLATES, renderImageTemplate } from './tool-schema.js';
import { composeAppearanceTag } from './weights.js';

/** Deltas are in physical floor order; floor is an optional inclusive, zero-based cutoff. */
export function deriveAppearances(
  globalMap: Readonly<Record<string, GlobalCharacterAppearanceEntry>>,
  sessionBaseline: SessionCharAppearanceBaseline | null | undefined,
  floorDeltasUpToFloor: readonly (CharAppearanceFloorDelta | null | undefined)[],
  floor = floorDeltasUpToFloor.length - 1,
): Record<string, CharacterAppearanceEntry> {
  const entries = new Map<string, CharacterAppearanceEntry>();
  for (const [name, entry] of Object.entries(globalMap)) {
    if (entry.enabled) entries.set(name, { ...entry, scope: 'global', locked: true });
  }
  const findKey = (name: string): string | undefined => {
    if (entries.has(name)) return name;
    for (const [key, entry] of entries) {
      if (entry.name === name || entry.aliases?.includes(name)) return key;
    }
    return undefined;
  };
  for (const [name, entry] of Object.entries(sessionBaseline?.entries ?? {})) {
    const key = findKey(name) ?? findKey(entry.name) ?? name;
    entries.set(key, { ...entry, scope: 'session', locked: false });
  }
  const deleted = new Set<string>();
  for (const name of sessionBaseline?.deletedNames ?? []) {
    const key = findKey(name) ?? name;
    const entry = entries.get(key);
    deleted.add(name);
    deleted.add(key);
    if (entry) {
      deleted.add(entry.name);
      for (const alias of entry.aliases ?? []) deleted.add(alias);
    }
    entries.delete(key);
  }
  const end = Math.min(floorDeltasUpToFloor.length, floor + 1);
  for (let i = 0; i < end; i++) {
    for (const op of floorDeltasUpToFloor[i]?.ops ?? []) {
      if (deleted.has(op.name)) continue;
      const key = findKey(op.name);
      const previous = key === undefined ? undefined : entries.get(key);
      if (previous?.locked) continue;
      if (op.op === 'new') {
        if (previous) continue;
        entries.set(op.name, {
          name: op.name,
          ...(op.aliases === undefined ? {} : { aliases: op.aliases }),
          fields: { ...op.fields },
          scope: 'floor',
          locked: false,
          updatedAt: op.createdAt,
        });
      } else if (previous && key !== undefined) {
        entries.set(key, {
          ...previous,
          ...(op.aliases === undefined ? {} : { aliases: op.aliases }),
          fields: { ...previous.fields, ...op.fields },
          updatedAt: op.createdAt,
        });
      }
    }
  }
  return Object.fromEntries(entries);
}

export function formatAppearancesForPrompt(
  entries: CharacterAppearanceEntry[],
  templates: Pick<ImageDynamicMarkerTemplates, 'appearancesWrapper' | 'appearanceItem'> = DEFAULT_IMAGE_DYNAMIC_TEMPLATES,
): string {
  if (!entries.length || !templates.appearancesWrapper.trim() || !templates.appearanceItem.trim()) return '';
  const items = entries
    .map(entry =>
      renderImageTemplate(templates.appearanceItem, {
        name: entry.name,
        aliases: entry.aliases?.join(', ') ?? '',
        locked: entry.scope === 'global' || Boolean(entry.locked),
        tags: composeAppearanceTag(entry.fields),
        fandom: entry.fields.fandom ?? '',
        sex: entry.fields.sex ?? '',
        hair: entry.fields.hair ?? '',
        eyes: entry.fields.eyes ?? '',
        skin: entry.fields.skin ?? '',
        body: entry.fields.body ?? '',
        extra: entry.fields.extra ?? '',
        outfit: entry.fields.outfit ?? '',
      }),
    )
    .filter(Boolean)
    .join('\n');
  if (!items) return '';
  return renderImageTemplate(templates.appearancesWrapper, { items });
}

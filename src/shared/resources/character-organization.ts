import type { AssetSummary, CharacterOrganization, SessionSummary } from '../core/model.js';

export const CHARACTER_TAG_MAX_LENGTH = 40;
export const CHARACTER_SORT_VALUES = ['auto', 'played', 'imported', 'name'] as const;
export type CharacterSort = (typeof CHARACTER_SORT_VALUES)[number];
export type CharacterFilter = '' | 'favorites' | 'untagged' | `tag:${string}`;

export interface CharacterSortOption {
  value: CharacterSort;
  label: string;
}

export const CHARACTER_SORT_OPTIONS: readonly CharacterSortOption[] = [
  { value: 'auto', label: '默认（收藏优先）' },
  { value: 'played', label: '最近游玩' },
  { value: 'imported', label: '最新添加' },
  { value: 'name', label: '名称' },
];

export function emptyCharacterOrganization(): CharacterOrganization {
  return { tags: [], favorites: [], characterTags: {} };
}

export function cleanTagName(value: string): string {
  return value.trim().slice(0, CHARACTER_TAG_MAX_LENGTH);
}

export function isCharacterSort(value: unknown): value is CharacterSort {
  return typeof value === 'string' && (CHARACTER_SORT_VALUES as readonly string[]).includes(value);
}

/** Normalize deduplicated tags, favorites and per-character tag bindings without mutating inputs. */
export function normalizeCharacterOrganization(
  raw?: CharacterOrganization,
  presentCharacterIds?: ReadonlySet<string>,
): CharacterOrganization {
  if (!raw) return emptyCharacterOrganization();
  const tags: string[] = [];
  const tagSet = new Set<string>();
  const addTag = (value: string) => {
    const name = cleanTagName(value);
    if (!name || tagSet.has(name)) return;
    tagSet.add(name);
    tags.push(name);
  };
  for (const tag of raw.tags ?? []) addTag(tag);

  const favorites: string[] = [];
  const favoriteSet = new Set<string>();
  for (const id of raw.favorites ?? []) {
    if (presentCharacterIds && !presentCharacterIds.has(id)) continue;
    if (favoriteSet.has(id)) continue;
    favoriteSet.add(id);
    favorites.push(id);
  }

  const characterTags: Record<string, string[]> = {};
  for (const [characterId, assigned] of Object.entries(raw.characterTags ?? {})) {
    if (presentCharacterIds && !presentCharacterIds.has(characterId)) continue;
    const next: string[] = [];
    const seen = new Set<string>();
    for (const tag of assigned ?? []) {
      const name = cleanTagName(tag);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      addTag(name);
      next.push(name);
    }
    if (next.length > 0) characterTags[characterId] = next;
  }

  return { tags, favorites, characterTags };
}

export function toggleCharacterFavorites(
  raw: CharacterOrganization | undefined,
  characterIds: readonly string[],
  starred: boolean,
): CharacterOrganization {
  const org = normalizeCharacterOrganization(raw);
  const targets = new Set(characterIds);
  const favorites = org.favorites.filter(id => !targets.has(id));
  if (starred) {
    for (const id of characterIds) {
      if (!favorites.includes(id)) favorites.push(id);
    }
  }
  return { ...org, favorites };
}

export function createCharacterTag(
  raw: CharacterOrganization | undefined,
  nameInput: string,
): { organization: CharacterOrganization; tag: string; created: boolean } {
  const name = cleanTagName(nameInput);
  if (!name) throw new Error('请输入标签名称');
  const org = normalizeCharacterOrganization(raw);
  if (org.tags.includes(name)) return { organization: org, tag: name, created: false };
  return { organization: { ...org, tags: [...org.tags, name] }, tag: name, created: true };
}

export function renameCharacterTag(
  raw: CharacterOrganization | undefined,
  oldTag: string,
  newNameInput: string,
): CharacterOrganization {
  const nextName = cleanTagName(newNameInput);
  if (!nextName) throw new Error('请输入标签名称');
  const org = normalizeCharacterOrganization(raw);
  if (!org.tags.includes(oldTag)) return org;
  if (nextName === oldTag) return org;
  if (org.tags.includes(nextName)) throw new Error(`标签「${nextName}」已存在`);

  const tags = org.tags.map(tag => (tag === oldTag ? nextName : tag));
  const characterTags: Record<string, string[]> = {};
  for (const [id, assigned] of Object.entries(org.characterTags)) {
    const mapped = assigned.map(tag => (tag === oldTag ? nextName : tag));
    characterTags[id] = [...new Set(mapped)];
  }
  return { ...org, tags, characterTags };
}

export function deleteCharacterTag(
  raw: CharacterOrganization | undefined,
  tagToRemove: string,
): CharacterOrganization {
  const org = normalizeCharacterOrganization(raw);
  const tags = org.tags.filter(tag => tag !== tagToRemove);
  const characterTags: Record<string, string[]> = {};
  for (const [id, assigned] of Object.entries(org.characterTags)) {
    const remaining = assigned.filter(tag => tag !== tagToRemove);
    if (remaining.length > 0) characterTags[id] = remaining;
  }
  return { ...org, tags, characterTags };
}

export function updateCharacterTags(
  raw: CharacterOrganization | undefined,
  characterIds: readonly string[],
  change: { add?: readonly string[]; remove?: readonly string[] },
): CharacterOrganization {
  const org = normalizeCharacterOrganization(raw);
  const tags = [...org.tags];
  const tagSet = new Set(tags);
  const toAdd: string[] = [];
  for (const item of change.add ?? []) {
    const name = cleanTagName(item);
    if (!name) continue;
    if (!tagSet.has(name)) {
      tagSet.add(name);
      tags.push(name);
    }
    if (!toAdd.includes(name)) toAdd.push(name);
  }
  const toRemove = new Set((change.remove ?? []).map(cleanTagName).filter(Boolean));
  const characterTags: Record<string, string[]> = { ...org.characterTags };
  for (const id of characterIds) {
    const current = characterTags[id] ?? [];
    const next = current.filter(tag => !toRemove.has(tag));
    for (const tag of toAdd) {
      if (!next.includes(tag)) next.push(tag);
    }
    if (next.length > 0) characterTags[id] = next;
    else delete characterTags[id];
  }
  return { ...org, tags, characterTags };
}

export function batchTagState(
  raw: CharacterOrganization | undefined,
  characterIds: readonly string[],
  tag: string,
): true | false | 'mixed' {
  if (characterIds.length === 0) return false;
  const org = normalizeCharacterOrganization(raw);
  let count = 0;
  for (const id of characterIds) {
    if ((org.characterTags[id] ?? []).includes(tag)) count++;
  }
  if (count === 0) return false;
  if (count === characterIds.length) return true;
  return 'mixed';
}

export function lastPlayedByCharacter(sessions: readonly SessionSummary[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const session of sessions) {
    if (!session.characterId) continue;
    const prev = map.get(session.characterId) ?? 0;
    if (session.updatedAt > prev) map.set(session.characterId, session.updatedAt);
  }
  return map;
}

export function filterAndSortCharacters(
  characters: readonly AssetSummary[],
  options: {
    organization?: CharacterOrganization;
    sessions?: readonly SessionSummary[];
    filter: CharacterFilter;
    query: string;
    sort: CharacterSort;
  },
): AssetSummary[] {
  const org = normalizeCharacterOrganization(options.organization);
  const favorites = new Set(org.favorites);
  const played = lastPlayedByCharacter(options.sessions ?? []);
  const needle = options.query.trim().toLocaleLowerCase();

  const filtered = characters.filter(character => {
    const tags = org.characterTags[character.id] ?? [];
    if (needle) {
      const nameMatch = character.name.toLocaleLowerCase().includes(needle);
      const tagMatch = tags.some(tag => tag.toLocaleLowerCase().includes(needle));
      if (!nameMatch && !tagMatch) return false;
    }
    if (options.filter === 'favorites') return favorites.has(character.id);
    if (options.filter === 'untagged') return tags.length === 0;
    if (options.filter.startsWith('tag:')) return tags.includes(options.filter.slice(4));
    return true;
  });

  const byName = (a: AssetSummary, b: AssetSummary) =>
    a.name.localeCompare(b.name, 'zh-CN') || a.id.localeCompare(b.id);
  const createdOf = (character: AssetSummary) => character.createdAt ?? 0;
  const playedOf = (character: AssetSummary) => played.get(character.id) ?? 0;

  return filtered.slice().sort((a, b) => {
    if (options.sort === 'name') return byName(a, b);
    if (options.sort === 'played') return playedOf(b) - playedOf(a) || createdOf(b) - createdOf(a) || byName(a, b);
    if (options.sort === 'imported') return createdOf(b) - createdOf(a) || byName(a, b);
    // auto: favorites first, then recently played, then recently added, then name
    const favDelta = Number(favorites.has(b.id)) - Number(favorites.has(a.id));
    if (favDelta !== 0) return favDelta;
    const playedDelta = playedOf(b) - playedOf(a);
    if (playedDelta !== 0) return playedDelta;
    const createdDelta = createdOf(b) - createdOf(a);
    if (createdDelta !== 0) return createdDelta;
    return byName(a, b);
  });
}

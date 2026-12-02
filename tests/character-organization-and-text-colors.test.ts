import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AssetSummary, SessionSummary } from '../src/shared/core/model.js';
import {
  batchTagState,
  createCharacterTag,
  deleteCharacterTag,
  filterAndSortCharacters,
  normalizeCharacterOrganization,
  renameCharacterTag,
  toggleCharacterFavorites,
  updateCharacterTags,
} from '../src/shared/resources/character-organization.js';
import {
  DEFAULT_TEXT_COLOR_SETTINGS,
  findQuoteRanges,
  isSafeCssColor,
  resolveTextColorSettings,
} from '../src/shared/core/text-colors.js';
import { DEFAULT_SETTINGS, Storage } from '../src/host/storage/storage.js';
import { emptyCharacter } from '../src/shared/resources/empty-character.js';

test('character organization manages favorites, tags, batch tri-state, filtering and sorting', () => {
  const chars: AssetSummary[] = [
    { id: 'c1', kind: 'character', name: '林间旅人', revision: 1, hasImage: false, createdAt: 100 },
    { id: 'c2', kind: 'character', name: '晨星', revision: 1, hasImage: false, createdAt: 300 },
    { id: 'c3', kind: 'character', name: '雨夜来客', revision: 1, hasImage: false, createdAt: 200 },
  ];
  const sessions: SessionSummary[] = [
    { id: 's1', revision: 1, title: '旧局', characterId: 'c3', updatedAt: 500, activeAttemptId: null },
    { id: 's2', revision: 1, title: '新局', characterId: 'c1', updatedAt: 900, activeAttemptId: null },
  ];

  let org = toggleCharacterFavorites(undefined, ['c3'], true);
  assert.deepEqual(org.favorites, ['c3']);

  const created = createCharacterTag(org, '  悬疑  ');
  assert.equal(created.created, true);
  assert.equal(created.tag, '悬疑');
  org = createCharacterTag(created.organization, '日常').organization;
  org = updateCharacterTags(org, ['c1', 'c3'], { add: ['悬疑'] });
  org = updateCharacterTags(org, ['c1'], { add: ['日常'] });

  assert.equal(batchTagState(org, ['c1', 'c3'], '悬疑'), true);
  assert.equal(batchTagState(org, ['c1', 'c3'], '日常'), 'mixed');
  assert.equal(batchTagState(org, ['c2'], '悬疑'), false);

  // auto: favorite c3 first, then c1 (played 900), then c2 (unplayed, createdAt 300)
  assert.deepEqual(
    filterAndSortCharacters(chars, { organization: org, sessions, filter: '', query: '', sort: 'auto' }).map(c => c.id),
    ['c3', 'c1', 'c2'],
  );
  // played: c1 (900) -> c3 (500) -> c2 (0)
  assert.deepEqual(
    filterAndSortCharacters(chars, { organization: org, sessions, filter: '', query: '', sort: 'played' }).map(c => c.id),
    ['c1', 'c3', 'c2'],
  );
  // imported: c2 (300) -> c3 (200) -> c1 (100)
  assert.deepEqual(
    filterAndSortCharacters(chars, { organization: org, sessions, filter: '', query: '', sort: 'imported' }).map(c => c.id),
    ['c2', 'c3', 'c1'],
  );
  // name (zh-CN localeCompare)
  const expectedByName = [...chars].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')).map(c => c.id);
  assert.deepEqual(
    filterAndSortCharacters(chars, { organization: org, sessions, filter: '', query: '', sort: 'name' }).map(c => c.id),
    expectedByName,
  );

  // filters: favorites, untagged, tag:X, and search matching tag name
  assert.deepEqual(
    filterAndSortCharacters(chars, { organization: org, sessions, filter: 'favorites', query: '', sort: 'auto' }).map(c => c.id),
    ['c3'],
  );
  assert.deepEqual(
    filterAndSortCharacters(chars, { organization: org, sessions, filter: 'untagged', query: '', sort: 'auto' }).map(c => c.id),
    ['c2'],
  );
  assert.deepEqual(
    filterAndSortCharacters(chars, { organization: org, sessions, filter: 'tag:悬疑', query: '', sort: 'auto' }).map(c => c.id),
    ['c3', 'c1'],
  );
  assert.deepEqual(
    filterAndSortCharacters(chars, { organization: org, sessions, filter: '', query: '日常', sort: 'auto' }).map(c => c.id),
    ['c1'],
  );

  // rename & collision & delete
  assert.throws(() => renameCharacterTag(org, '悬疑', '日常'), /已存在/);
  org = renameCharacterTag(org, '悬疑', '推理');
  assert.deepEqual(org.tags, ['推理', '日常']);
  assert.deepEqual(org.characterTags.c3, ['推理']);
  org = deleteCharacterTag(org, '推理');
  assert.deepEqual(org.tags, ['日常']);
  assert.equal(org.characterTags.c3, undefined);
  assert.deepEqual(org.characterTags.c1, ['日常']);

  // pruning missing character IDs keeps tag catalog intact
  const pruned = normalizeCharacterOrganization(org, new Set(['c2']));
  assert.deepEqual(pruned.tags, ['日常']);
  assert.deepEqual(pruned.favorites, []);
  assert.deepEqual(pruned.characterTags, {});
});

test('storage persists organization and textColors, provides createdAt, and cleans deleted characters', async () => {
  const root = await mkdtemp(join(tmpdir(), 'airp-org-settings-'));
  const storage = await Storage.open(root);
  try {
    const blank = emptyCharacter();
    const first = await storage.createAsset('character', '角色甲', { data: blank.data, bindings: blank.bindings });
    const second = await storage.createAsset('character', '角色乙', { data: blank.data, bindings: blank.bindings });
    const listed = storage.listAssets('character');
    assert.equal(listed.length, 2);
    for (const item of listed) {
      assert.equal(typeof item.createdAt, 'number');
      assert.ok((item.createdAt ?? 0) > 0);
    }

    const settings = storage.getSettings();
    const saved = await storage.saveSettings(settings.revision, settings.contentHash, {
      ...settings.data,
      characterOrganization: {
        tags: ['常用', '奇幻'],
        favorites: [first.id, second.id],
        characterTags: { [first.id]: ['常用'], [second.id]: ['奇幻'] },
      },
      textColors: { enabled: true, quoteColor: '#d97706' },
    });
    assert.deepEqual(saved.data.textColors, { enabled: true, quoteColor: '#d97706' });
    assert.deepEqual(saved.data.characterOrganization?.favorites, [first.id, second.id]);

    // Reject CSS injection in quoteColor
    await assert.rejects(
      () =>
        storage.saveSettings(saved.revision, saved.contentHash, {
          ...saved.data,
          textColors: { enabled: true, quoteColor: 'red; background:url(x)' },
        }),
      { code: 'invalid-request' },
    );

    // Deleting a character removes its ID from favorites and characterTags while keeping tag definitions
    await storage.deleteAsset(first.id, first.revision);
    const afterDelete = storage.getSettings();
    assert.deepEqual(afterDelete.data.characterOrganization, {
      tags: ['常用', '奇幻'],
      favorites: [second.id],
      characterTags: { [second.id]: ['奇幻'] },
    });

    // Legacy settings without optional fields still validate
    const stripped = await storage.saveSettings(afterDelete.revision, afterDelete.contentHash, structuredClone(DEFAULT_SETTINGS));
    assert.equal(stripped.data.characterOrganization, undefined);
    assert.equal(stripped.data.textColors, undefined);
  } finally {
    storage.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('quote range matcher handles CJK/Western quotes and rejects unclosed or cross-line pairs', () => {
  const sample = '他说：“你好，世界。”然后补充了一句 "hello" 和 「欢迎」 与 『测试』 以及 «oui»。';
  const matches = findQuoteRanges(sample).map(([s, e]) => sample.slice(s, e));
  assert.deepEqual(matches, ['“你好，世界。”', '"hello"', '「欢迎」', '『测试』', '«oui»']);

  // Unclosed or broken across lines must NOT highlight
  assert.deepEqual(findQuoteRanges('他说：“忘记闭合了\n下一行才闭合”'), []);
  assert.deepEqual(findQuoteRanges('空引号 "" 和 “” 不染色'), []);

  // Nested quotes stay cohesive inside the outer pair
  const nested = '「他轻声说：“小心点。”」';
  assert.deepEqual(
    findQuoteRanges(nested).map(([s, e]) => nested.slice(s, e)),
    ['「他轻声说：“小心点。”」'],
  );

  // Settings resolution & color validation
  assert.deepEqual(resolveTextColorSettings(undefined), DEFAULT_TEXT_COLOR_SETTINGS);
  assert.deepEqual(resolveTextColorSettings({ enabled: false, quoteColor: '#0d9488' }), {
    enabled: false,
    quoteColor: '#0d9488',
  });
  assert.equal(isSafeCssColor('#d97706'), true);
  assert.equal(isSafeCssColor('rgb(10, 20, 30)'), true);
  assert.equal(isSafeCssColor('red;color:blue'), false);
  assert.equal(resolveTextColorSettings({ enabled: true, quoteColor: 'red;color:blue' }).quoteColor, '');
});

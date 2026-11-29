import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Storage } from '../src/host/storage/storage.js';
import { AssetService } from '../src/host/assets/assets.js';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'airp-character-book-delete-'));
  const storage = await Storage.open(root), assets = new AssetService(storage);
  return { storage, assets, dispose: async () => { storage.close(); await rm(root, { recursive: true, force: true }); } };
}

function card(name: string, bookName = `${name} 世界书`) {
  return new TextEncoder().encode(JSON.stringify({ name, first_mes: 'Hello', character_book: { name: bookName, entries: [{ id: 0, keys: ['harbor'], content: 'blue', enabled: true }] } }));
}

async function importPair(assets: AssetService, name: string) {
  const result = await assets.importAsset('character', card(name), 'json');
  return { character: result.assets.find(asset => asset.kind === 'character')!, book: result.assets.find(asset => asset.kind === 'worldbook')! };
}

test('embedded worldbooks are owned at import and only removed when the deletion requests them', async () => {
  const f = await fixture();
  try {
    const first = await importPair(f.assets, 'Mira');
    assert.deepEqual(first.character.bindings.importedWorldbookIds, [first.book.id]);
    await f.assets.deleteAsset('character', first.character.id, first.character.revision);
    assert.equal(f.storage.getAsset(first.book.id, 'worldbook').name, 'Mira 世界书');

    const second = await importPair(f.assets, 'Ren');
    await f.assets.deleteAsset('character', second.character.id, second.character.revision, { deleteImportedWorldbooks: true });
    assert.throws(() => f.storage.getAsset(second.character.id, 'character'), { code: 'not-found' });
    assert.throws(() => f.storage.getAsset(second.book.id, 'worldbook'), { code: 'not-found' });
  } finally { await f.dispose(); }
});

test('cascade keeps manually linked and shared worldbooks', async () => {
  const f = await fixture();
  try {
    const owned = await importPair(f.assets, 'Mira');
    const manual = (await f.assets.importAsset('worldbook', new TextEncoder().encode('{"name":"Manual","entries":{}}'), 'json')).assets[0];
    const latest = f.storage.getAsset(owned.character.id, 'character');
    await f.storage.saveAsset(latest.id, latest.revision, latest.contentHash, latest.name, { data: latest.data, bindings: { ...latest.bindings, auxiliaryWorldbookIds: [manual.id] } });
    await f.assets.deleteAsset('character', owned.character.id, f.storage.getAsset(owned.character.id).revision, { deleteImportedWorldbooks: true });
    assert.throws(() => f.storage.getAsset(owned.book.id, 'worldbook'), { code: 'not-found' });
    assert.equal(f.storage.getAsset(manual.id, 'worldbook').name, 'Manual');

    const shared = await importPair(f.assets, 'Ren');
    const borrower = await f.assets.importAsset('character', new TextEncoder().encode('{"name":"Borrower"}'), 'json');
    const card = borrower.assets[0];
    await f.storage.saveAsset(card.id, card.revision, card.contentHash, card.name, { data: card.data, bindings: { ...card.bindings, primaryWorldbookId: shared.book.id } });
    await f.assets.deleteAsset('character', shared.character.id, shared.character.revision, { deleteImportedWorldbooks: true });
    assert.equal(f.storage.getAsset(shared.book.id, 'worldbook').name, 'Ren 世界书');
    assert.equal(f.storage.getAsset(card.id, 'character').bindings.primaryWorldbookId, shared.book.id);
  } finally { await f.dispose(); }
});

test('duplicates do not inherit ownership and unedited legacy imports are still recognized', async () => {
  const f = await fixture();
  try {
    const original = await importPair(f.assets, 'Mira');
    const copy = await f.assets.duplicate('character', original.character.id);
    assert.equal(copy.bindings.importedWorldbookIds, undefined);
    await f.assets.deleteAsset('character', copy.id, copy.revision, { deleteImportedWorldbooks: true });
    assert.equal(f.storage.getAsset(original.book.id, 'worldbook').name, 'Mira 世界书');

    const legacy = await importPair(f.assets, 'Legacy');
    const { importedWorldbookIds: _imported, ...bindings } = legacy.character.bindings;
    await f.storage.saveAsset(legacy.character.id, legacy.character.revision, legacy.character.contentHash, legacy.character.name, { data: legacy.character.data, bindings });
    assert.equal(f.storage.getAsset(legacy.character.id, 'character').bindings.importedWorldbookIds, undefined);
    const legacyAsset = f.storage.getAsset(legacy.character.id, 'character');
    await f.storage.saveAsset(legacy.book.id, legacy.book.revision, legacy.book.contentHash, 'Renamed Legacy Book', { data: legacy.book.data, bindings: legacy.book.bindings });
    await f.assets.deleteAsset('character', legacy.character.id, legacyAsset.revision, { deleteImportedWorldbooks: true });
    assert.throws(() => f.storage.getAsset(legacy.book.id, 'worldbook'), { code: 'not-found' });
  } finally { await f.dispose(); }
});

test('imported book deletion is rejected for non-character resources', async () => {
  const f = await fixture();
  try {
    const book = (await f.assets.importAsset('worldbook', new TextEncoder().encode('{"name":"Book","entries":{}}'), 'json')).assets[0];
    await assert.rejects(f.assets.deleteAsset('worldbook', book.id, book.revision, { deleteImportedWorldbooks: true }), { code: 'invalid-request' });
    assert.equal(f.storage.getAsset(book.id, 'worldbook').name, 'Book');
  } finally { await f.dispose(); }
});
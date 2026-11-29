import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { withFileLock } from '@deepseek-ai/dsh-atomic-write';
import { emptyBindings, AssetService } from '../src/host/assets/assets.js';
import { Storage, DEFAULT_SETTINGS } from '../src/host/storage/storage.js';
import { exportCharacter, parseCharacter } from '../src/compat/luker/formats.js';

async function fixture() {
 const root = await mkdtemp(join(tmpdir(), 'airp-resource-files-'));
 const module = await import('../src/host/storage/resource-files.js').catch(() => null);
 assert.ok(module, 'ResourceFiles must provide the file resource store');
 return { root, files: await module.ResourceFiles.open(root), dispose: () => rm(root, { recursive: true, force: true }) };
}

function createChat(storage: Storage, characterId: string, worldbookIds: string[] = []) {
 return storage.createSession({ metadata: { title: 'chat', worldbookIds, legacy: {} }, characterId, model: { provider: 'test', model: 'test' }, createdAt: 1, variableDefinition: { formatVersion: 1, schema: { type: 'object', properties: {}, required: [], additionalProperties: false } }, initialization: { sharedSource: 'empty', sharedState: { values: {} }, openings: [], openingId: null, stamp: { nowMs: 1, randomSeed: 'fixture' } } });
}

test('renaming keeps the UUID directory and persists the direct working format', async () => {
 const f = await fixture();
 try {
  const resource = await f.files.create('character', 'Mira', { data: { custom: 'kept' }, bindings: emptyBindings() });
  const saved = await f.files.save(resource.id, resource.revision, resource.contentHash, { ...resource, name: 'Renamed' });
  const dir = join(f.root, 'resources', 'characters', resource.id);
  const json = JSON.parse(await readFile(join(dir, 'resource.json'), 'utf8'));
  assert.deepEqual(await readdir(join(f.root, 'resources', 'characters')), [resource.id]);
  assert.deepEqual(json, { id: resource.id, kind: 'character', name: 'Renamed', revision: 2, data: { custom: 'kept' }, bindings: emptyBindings(), image: null });
  assert.equal(saved.id, resource.id);
 } finally { await f.dispose(); }
});

test('same-revision external edits reject a stale save and refresh reloads the list', async () => {
 const f = await fixture();
 try {
  const resource = await f.files.create('worldbook', 'Original', { data: {}, bindings: emptyBindings() });
  const file = join(f.root, 'resources', 'worldbooks', resource.id, 'resource.json');
  const json = JSON.parse(await readFile(file, 'utf8')); json.name = 'External';
  await writeFile(file, JSON.stringify(json));
  await assert.rejects(f.files.save(resource.id, resource.revision, resource.contentHash, { ...resource, name: 'Stale' }), { code: 'revision-conflict' });
  f.files.refresh();
  assert.equal(f.files.list()[0].name, 'External');
  assert.equal(f.files.get(resource.id).name, 'External');
 } finally { await f.dispose(); }
});

test('duplicate receives a new UUID and its own copied image', async () => {
 const f = await fixture();
 try {
  const png = exportCharacter({ name: 'Mira' }, 'png');
  const original = await f.files.create('character', 'Mira', { data: {}, bindings: emptyBindings() }, png);
  const copy = await f.files.duplicate(original.id, 'Copy');
  assert.notEqual(copy.id, original.id); assert.notEqual(copy.image, original.image);
  assert.deepEqual(f.files.image(copy.id), png);
  await f.files.delete(original.id, original.revision, original.contentHash);
  assert.deepEqual(f.files.image(copy.id), png);
 } finally { await f.dispose(); }
});

test('a missing image is derived as unavailable while the resource remains readable', async () => {
 const f = await fixture();
 try {
  const resource = await f.files.create('character', 'Mira', { data: {}, bindings: emptyBindings() }, exportCharacter({ name: 'Mira' }, 'png'));
  await rm(join(f.root, 'resources', 'characters', resource.id, 'images'), { recursive: true });
  f.files.refresh();
  assert.equal(f.files.get(resource.id).name, 'Mira');
  assert.equal(f.files.list()[0].hasImage, false);
  assert.equal(f.files.image(resource.id), null);
 } finally { await f.dispose(); }
});

test('file lock gives one winner to concurrent saves from separate stores', async () => {
 const f = await fixture();
 try {
  const original = await f.files.create('preset', 'Preset', { data: {}, bindings: emptyBindings() });
  const { ResourceFiles } = await import('../src/host/storage/resource-files.js');
  const second = await ResourceFiles.open(f.root);
  const result = await Promise.allSettled([f.files.save(original.id, 1, original.contentHash, { ...original, name: 'One' }), second.save(original.id, 1, original.contentHash, { ...original, name: 'Two' })]);
  assert.equal(result.filter(value => value.status === 'fulfilled').length, 1);
  assert.equal((result.find(value => value.status === 'rejected') as PromiseRejectedResult).reason.code, 'revision-conflict');
 } finally { await f.dispose(); }
});

test('resource image paths cannot escape their own directory', async () => {
 const f = await fixture();
 try {
  const original = await f.files.create('character', 'Mira', { data: {}, bindings: emptyBindings() });
  const file = join(f.root, 'resources', 'characters', original.id, 'resource.json');
  const json = JSON.parse(await readFile(file, 'utf8')); json.image = '../../secret.png';
  await writeFile(file, JSON.stringify(json));
  assert.throws(() => f.files.refresh(), { code: 'storage-error' });
 } finally { await f.dispose(); }
});

test('PNG imports split the image and exports include edited external extensions', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-resource-png-')); const storage = await Storage.open(root);
 try {
  const assets = new AssetService(storage); await assets.ensureDefaults();
  const result = await assets.importAsset('character', exportCharacter({ name: 'Mira', extensions: { vendor: { value: 1 } } }, 'png'), 'png');
  const character = result.assets.find(resource => resource.kind === 'character')!;
  assert.ok(character.image);
  assert.throws(() => parseCharacter(storage.getAssetImage(character.id)!, 'png'), { code: 'invalid-import' });
  const edited = structuredClone(character.data); (edited.data as any).extensions.vendor.value = 2;
  await assets.saveAsset({ kind: 'character', id: character.id, expectedRevision: character.revision, expectedContentHash: character.contentHash, name: character.name, data: { data: edited, bindings: character.bindings } });
  const exported = parseCharacter(assets.exportAsset('character', character.id, 'png').bytes, 'png');
  assert.equal(((exported.data as any).extensions.vendor as any).value, 2);
  assert.ok((await readdir(join(root, 'resources', 'characters', character.id, 'images'))).length);
 } finally { storage.close(); await rm(root, { recursive: true, force: true }); }
});

test('settings persist direct data and reject same-revision external changes', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-settings-file-'));
 try {
  const module = await import('../src/host/storage/settings-file.js').catch(() => null);
  assert.ok(module, 'SettingsFile must provide the file settings store');
  const settings = await module.SettingsFile.open(root, DEFAULT_SETTINGS), original = settings.read();
  const json = JSON.parse(await readFile(join(root, 'settings.json'), 'utf8'));
  assert.deepEqual(json, { revision: 1, data: DEFAULT_SETTINGS });
  json.data.worldInfo.depth = 7; await writeFile(join(root, 'settings.json'), JSON.stringify(json));
  await assert.rejects(settings.save(original.revision, original.contentHash, original.data), { code: 'revision-conflict' });
  settings.refresh(); assert.equal(settings.read().data.worldInfo.depth, 7);
 } finally { await rm(root, { recursive: true, force: true }); }
});

test('concurrent imports reserve distinct display names', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-import-names-')), storage = await Storage.open(root);
 try {
  const assets = new AssetService(storage), bytes = new TextEncoder().encode('{"name":"Same"}');
  const imported = await Promise.all([assets.importAsset('character', bytes, 'json'), assets.importAsset('character', bytes, 'json')]);
  assert.deepEqual(imported.map(result => result.assets[0].name).sort(), ['Same', 'Same (2)']);
 } finally { storage.close(); await rm(root, { recursive: true, force: true }); }
});

test('deleting a missing resource retries its remaining reference cleanup', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-delete-retry-')), storage = await Storage.open(root);
 try {
  const assets = new AssetService(storage); await assets.ensureDefaults();
  const book = (await assets.importAsset('worldbook', new TextEncoder().encode('{"name":"Book","entries":{}}'), 'json')).assets[0];
  const settings = storage.getSettings();
  await storage.saveSettings(settings.revision, settings.contentHash, { ...settings.data, globalWorldbookIds: [book.id] });
  await storage.resourceFiles.delete(book.id, book.revision, book.contentHash);
  await assets.deleteAsset('worldbook', book.id, book.revision);
  assert.deepEqual(storage.getSettings().data.globalWorldbookIds, []);
  await assets.deleteAsset('worldbook', book.id, book.revision);
  assert.deepEqual(storage.listAssets('worldbook'), []);
 } finally { storage.close(); await rm(root, { recursive: true, force: true }); }
});

test('refresh treats an already removed resource file as deleted', async () => {
 const f = await fixture();
 try {
  const resource = await f.files.create('worldbook', 'Deleted', { data: {}, bindings: emptyBindings() });
  await unlink(join(f.root, 'resources', 'worldbooks', resource.id, 'resource.json'));
  f.files.refresh();
  assert.deepEqual(f.files.list(), []);
 } finally { await f.dispose(); }
});

test('delete rejects a resource of a different requested kind', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-delete-kind-')), storage = await Storage.open(root);
 try {
  const assets = new AssetService(storage), preset = await assets.ensureDefaults();
  await assert.rejects(assets.deleteAsset('character', preset.presetId, 1), { code: 'not-found' });
  assert.equal(storage.getAsset(preset.presetId).kind, 'preset');
 } finally { storage.close(); await rm(root, { recursive: true, force: true }); }
});

test('snapshot identity detects external resource edits that keep the same revision', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-snapshot-hash-')), storage = await Storage.open(root);
 try {
  const assets = new AssetService(storage); await assets.ensureDefaults();
  const character = (await assets.importAsset('character', new TextEncoder().encode('{"name":"Mira"}'), 'json')).assets[0];
  const session = storage.createSession({ metadata: { title: 'chat', worldbookIds: [], legacy: {} }, characterId: character.id, model: { provider: 'test', model: 'test' }, createdAt: 1, variableDefinition: { formatVersion: 1, schema: { type: 'object', properties: {}, required: [], additionalProperties: false } }, initialization: { sharedSource: 'empty', sharedState: { values: {} }, openings: [], openingId: null, stamp: { nowMs: 1, randomSeed: 'fixture' } } });
  const snapshot = await storage.readSnapshot(session.id), file = join(root, 'resources', 'characters', character.id, 'resource.json');
  const json = JSON.parse(await readFile(file, 'utf8')); json.name = 'External'; await writeFile(file, JSON.stringify(json));
  assert.throws(() => storage.transaction(() => storage.assertRevisions(snapshot.revisions, session.id)), { code: 'revision-conflict' });
  assert.equal(storage.getSession(session.id).revision, 1);
 } finally { storage.close(); await rm(root, { recursive: true, force: true }); }
});

test('deletion rejects a related generation holding its run lock before the attempt is recorded', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-delete-run-lock-')), storage = await Storage.open(root);
 let release!: () => void;
 try {
  const assets = new AssetService(storage); await assets.ensureDefaults();
  const character = (await assets.importAsset('character', new TextEncoder().encode('{"name":"Mira"}'), 'json')).assets[0];
  const session = storage.createSession({ metadata: { title: 'chat', worldbookIds: [], legacy: {} }, characterId: character.id, model: { provider: 'test', model: 'test' }, createdAt: 1, variableDefinition: { formatVersion: 1, schema: { type: 'object', properties: {}, required: [], additionalProperties: false } }, initialization: { sharedSource: 'empty', sharedState: { values: {} }, openings: [], openingId: null, stamp: { nowMs: 1, randomSeed: 'fixture' } } });
  let entered!: () => void; const acquired = new Promise<void>(resolve => { entered = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
  const preparing = storage.withRunLock(session.id, async () => { entered(); await gate; });
  await acquired;
  try { await assert.rejects(assets.deleteAsset('character', character.id, character.revision), { code: 'busy' }); }
  finally { release(); await preparing; }
  assert.equal(storage.getAsset(character.id).name, 'Mira');
  assert.equal(storage.getSession(session.id).characterId, character.id);
 } finally { release?.(); storage.close(); await rm(root, { recursive: true, force: true }); }
});

test('deletion retries clear all already missing references after separate cleanup failures', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-delete-multiple-retry-')), storage = await Storage.open(root);
 const save = storage.settingsFile.save.bind(storage.settingsFile);
 let fail = true;
 try {
  const assets = new AssetService(storage); await assets.ensureDefaults();
  const first = await storage.createAsset('worldbook', 'A', { data: { entries: {} }, bindings: emptyBindings() });
  const second = await storage.createAsset('worldbook', 'B', { data: { entries: {} }, bindings: emptyBindings() });
  const character = await storage.createAsset('character', 'Mira', { data: { name: 'Mira' }, bindings: { ...emptyBindings(), primaryWorldbookId: first.id, auxiliaryWorldbookIds: [second.id], unresolved: [{ field: 'test', name: 'books', candidates: [first.id, second.id] }] } });
  const settings = storage.getSettings();
  await storage.saveSettings(settings.revision, settings.contentHash, { ...settings.data, globalWorldbookIds: [first.id, second.id], characterWorldbookIds: { [character.id]: [first.id, second.id] } });
  storage.settingsFile.save = (...args) => fail ? Promise.reject(new Error('cleanup unavailable')) : save(...args);
  await assert.rejects(assets.deleteAsset('worldbook', first.id, first.revision));
  await assert.rejects(assets.deleteAsset('worldbook', second.id, second.revision));
  assert.deepEqual(storage.listAssets('worldbook'), []);
  fail = false;
  await assets.deleteAsset('worldbook', first.id, first.revision);
  await assets.deleteAsset('worldbook', second.id, second.revision);
  assert.deepEqual(storage.getSettings().data.globalWorldbookIds, []);
  assert.deepEqual(storage.getSettings().data.characterWorldbookIds, { [character.id]: [] });
  assert.deepEqual(storage.getAsset(character.id).bindings, { ...emptyBindings(), unresolved: [{ field: 'test', name: 'books', candidates: [] }] });
 } finally { storage.settingsFile.save = save; storage.close(); await rm(root, { recursive: true, force: true }); }
});

test('a settings writer waiting for its file lock coordinates with resource deletion', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-settings-delete-lock-')), storage = await Storage.open(root);
 let observer: Storage | undefined, held: Promise<void> | undefined, queued: Promise<unknown> | undefined, deletion: Promise<void> | undefined;
 const unlock = Promise.withResolvers<void>();
 try {
  const book = await storage.createAsset('worldbook', 'Book', { data: { entries: {} }, bindings: emptyBindings() });
  observer = await Storage.open(root);
  const settings = observer.getSettings(), locked = Promise.withResolvers<void>(), validated = Promise.withResolvers<void>();
  held = withFileLock(join(root, 'settings.json'), async () => { locked.resolve(); await unlock.promise; });
  await locked.promise;
  const get = observer.getAsset.bind(observer);
  observer.getAsset = (id, kind) => { const resource = get(id, kind); if (id === book.id) validated.resolve(); return resource; };
  queued = observer.saveSettings(settings.revision, settings.contentHash, { ...settings.data, globalWorldbookIds: [book.id] });
  await validated.promise;
  deletion = storage.deleteAsset(book.id, book.revision);
  unlock.resolve();
  await Promise.all([held, queued, deletion]);
  storage.refreshResources();
  assert.deepEqual(storage.getSettings().data.globalWorldbookIds, []);
  assert.throws(() => storage.getAsset(book.id), { code: 'not-found' });
 } finally { unlock.resolve(); await Promise.allSettled([held, queued, deletion].filter((value): value is Promise<unknown> => value !== undefined)); observer?.close(); storage.close(); await rm(root, { recursive: true, force: true }); }
});

test('deletion locks sessions affected by other missing references before removing the requested file', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-delete-cleanup-run-lock-')), storage = await Storage.open(root);
 const release = Promise.withResolvers<void>(), acquired = Promise.withResolvers<void>(), save = storage.settingsFile.save.bind(storage.settingsFile);
 let preparing: Promise<void> | undefined;
 try {
  const assets = new AssetService(storage); await assets.ensureDefaults();
  const character = await storage.createAsset('character', 'A', { data: { name: 'A' }, bindings: emptyBindings() });
  const book = await storage.createAsset('worldbook', 'B', { data: { entries: {} }, bindings: emptyBindings() });
  const session = createChat(storage, character.id), settings = storage.getSettings();
  await storage.saveSettings(settings.revision, settings.contentHash, { ...settings.data, characterWorldbookIds: { [character.id]: [] } });
  storage.settingsFile.save = () => Promise.reject(new Error('cleanup unavailable'));
  await assert.rejects(assets.deleteAsset('character', character.id, character.revision), { code: 'storage-error' });
  storage.settingsFile.save = save;
  assert.throws(() => storage.getAsset(character.id), { code: 'not-found' });
  assert.deepEqual(storage.getSession(session.id), session);
  preparing = storage.withRunLock(session.id, async () => { acquired.resolve(); await release.promise; });
  await acquired.promise;
  await assert.rejects(assets.deleteAsset('worldbook', book.id, book.revision), { code: 'busy' });
  assert.deepEqual(storage.getAsset(book.id), book);
  assert.deepEqual(storage.getSession(session.id), session);
  release.resolve(); await preparing;
  await assets.deleteAsset('worldbook', book.id, book.revision);
  assert.throws(() => storage.getAsset(book.id), { code: 'not-found' });
  assert.equal(storage.getSession(session.id).revision, 2);
  assert.equal(storage.getSession(session.id).characterId, null);
  assert.deepEqual(storage.getSettings().data.characterWorldbookIds, {});
 } finally { release.resolve(); await preparing?.catch(() => {}); storage.settingsFile.save = save; storage.close(); await rm(root, { recursive: true, force: true }); }
});

test('deletion remains independent of a valid unrelated session holding its preparation lock', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-delete-unrelated-run-lock-')), storage = await Storage.open(root);
 const release = Promise.withResolvers<void>(), acquired = Promise.withResolvers<void>();
 let preparing: Promise<void> | undefined;
 try {
  const assets = new AssetService(storage); await assets.ensureDefaults();
  const character = await storage.createAsset('character', 'Mira', { data: { name: 'Mira' }, bindings: emptyBindings() });
  const book = await storage.createAsset('worldbook', 'Unrelated', { data: { entries: {} }, bindings: emptyBindings() });
  const session = createChat(storage, character.id);
  preparing = storage.withRunLock(session.id, async () => { acquired.resolve(); await release.promise; });
  await acquired.promise;
  await assets.deleteAsset('worldbook', book.id, book.revision);
  assert.throws(() => storage.getAsset(book.id), { code: 'not-found' });
  assert.deepEqual(storage.getSession(session.id), session);
 } finally { release.resolve(); await preparing?.catch(() => {}); storage.close(); await rm(root, { recursive: true, force: true }); }
});

test('cleanup rejects a session added during the file await instead of writing it without its run lock', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-delete-late-session-')), storage = await Storage.open(root);
 const remove = storage.resourceFiles.delete.bind(storage.resourceFiles), removing = Promise.withResolvers<void>(), releaseFile = Promise.withResolvers<void>(), acquired = Promise.withResolvers<void>(), releaseRun = Promise.withResolvers<void>();
 let preparing: Promise<void> | undefined, deletion: Promise<unknown> | undefined;
 try {
  const assets = new AssetService(storage); await assets.ensureDefaults();
  const character = await storage.createAsset('character', 'Mira', { data: { name: 'Mira' }, bindings: emptyBindings() });
  const book = await storage.createAsset('worldbook', 'Book', { data: { entries: {} }, bindings: emptyBindings() });
  storage.resourceFiles.delete = (...args) => { removing.resolve(); return releaseFile.promise.then(() => remove(...args)); };
  deletion = assets.deleteAsset('worldbook', book.id, book.revision);
  await removing.promise;
  const session = createChat(storage, character.id, [book.id]);
  preparing = storage.withRunLock(session.id, async () => { acquired.resolve(); await releaseRun.promise; });
  await acquired.promise;
  releaseFile.resolve();
  await assert.rejects(deletion, { code: 'revision-conflict' });
  assert.throws(() => storage.getAsset(book.id), { code: 'not-found' });
  assert.deepEqual(storage.getSession(session.id), session);
  releaseRun.resolve(); await preparing;
  storage.resourceFiles.delete = remove;
  await assets.deleteAsset('worldbook', book.id, book.revision);
  assert.equal(storage.getSession(session.id).revision, 2);
  assert.deepEqual(storage.getSession(session.id).metadata.worldbookIds, []);
 } finally { releaseFile.resolve(); releaseRun.resolve(); await Promise.allSettled([preparing, deletion].filter((value): value is Promise<unknown> => value !== undefined)); storage.resourceFiles.delete = remove; storage.close(); await rm(root, { recursive: true, force: true }); }
});

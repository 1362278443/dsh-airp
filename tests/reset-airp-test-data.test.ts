import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { Storage } from '../src/host/storage/storage.js';
import { AssetService } from '../src/host/assets/assets.js';
import { randomUUID } from 'node:crypto';

const script = new URL('../scripts/reset-airp-test-data.mjs', import.meta.url);
const scriptPath = fileURLToPath(script);

// Catches a reset deleting the whole root, broad lock globs, or startup resetting again.
test('explicit reset removes only AIRP data and ordinary restarts preserve new sessions', async () => {
 const { resetAirpTestData } = await import(script.href);
 const root = await mkdtemp(join(tmpdir(), 'airp-reset-'));
 let storage: Storage | undefined;
 try {
  const preserved = ['logs/host.log', 'workspace-registry.json', 'references/sample.json', 'src/keep.ts', 'codex/sessions/log.jsonl', 'characters/workspace/history.jsonl', 'other.lock', 'not-a-session.run.lock'];
  const removed = ['settings.json', 'airp.sqlite', 'airp.sqlite-wal', 'airp.sqlite-shm', 'airp.sqlite-journal', 'settings.json.lock', 'resource-library.lock', 'globals.eval.lock', `${randomUUID()}.run.lock`, `session-${randomUUID()}.run.lock`, 'resource-library.lock.takeover-0123456789abcdef'];
  for (const filename of [...preserved, ...removed, 'resources/characters/old.json', 'resources/presets/old.json']) {
   await mkdir(join(root, filename, '..'), { recursive: true });
   await writeFile(join(root, filename), filename);
  }
  await symlink(join(root, 'references'), join(root, 'resources', 'reference-link'));
  await resetAirpTestData(root);
  for (const filename of preserved) assert.equal(await readFile(join(root, filename), 'utf8'), filename);
  for (const filename of [...removed, 'resources/characters/old.json']) await assert.rejects(readFile(join(root, filename)), { code: 'ENOENT' });
  storage = await Storage.open(root);
  assert.deepEqual(storage.listSessions(), []);
  assert.deepEqual(storage.getGlobals(), { revision: 1, values: {} });
  assert.deepEqual(storage.listAssets(), []);
  await new AssetService(storage).ensureDefaults();
  const session = storage.createSession({ metadata: { title: 'New', worldbookIds: [], legacy: {} }, characterId: null, model: { provider: 'test', model: 'test' }, createdAt: 1, variableDefinition: { formatVersion: 1, schema: { type: 'object', properties: {}, required: [], additionalProperties: false } }, initialization: { sharedSource: 'empty', sharedState: { values: {} }, openings: [], openingId: null, stamp: { nowMs: 1, randomSeed: 'reset' } } });
  storage.saveGlobals(1, { kept: true });
  storage.close(); storage = await Storage.open(root);
  assert.deepEqual(storage.getSession(session.id), session);
  assert.deepEqual(storage.getGlobals(), { revision: 2, values: { kept: true } });
  for (const filename of preserved) assert.equal(await readFile(join(root, filename), 'utf8'), filename);
 } finally { storage?.close(); await rm(root, { recursive: true, force: true }); }
});

test('reset CLI requires an explicit root and refuses a symlink data root', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-reset-cli-'));
 try {
  const missingRoot = spawnSync(process.execPath, [scriptPath], { encoding: 'utf8' });
  assert.equal(missingRoot.status, 1); assert.match(missingRoot.stderr, /AIRP.*目录/);
  await writeFile(join(root, 'settings.json'), 'old');
  await symlink(root, `${root}-link`);
  const refused = spawnSync(process.execPath, [scriptPath, `${root}-link`], { encoding: 'utf8' });
  assert.equal(refused.status, 1); assert.match(refused.stderr, /符号链接/);
  assert.equal(await readFile(join(root, 'settings.json'), 'utf8'), 'old');
  const reset = spawnSync(process.execPath, [scriptPath, root], { encoding: 'utf8' });
  assert.equal(reset.status, 0, reset.stderr);
  await assert.rejects(readFile(join(root, 'settings.json')), { code: 'ENOENT' });
 } finally { await rm(`${root}-link`, { force: true }); await rm(root, { recursive: true, force: true }); }
});

test('database-only reset clears the old SQLite files without touching resources or settings', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-reset-db-'));
 try {
  const removed = ['airp.sqlite', 'airp.sqlite-wal', 'airp.sqlite-shm', 'airp.sqlite-journal'];
  const preserved = ['resources/characters/card.json', 'settings.json', 'logs/host.log'];
  for (const filename of [...removed, ...preserved]) {
   await mkdir(join(root, filename, '..'), { recursive: true });
   await writeFile(join(root, filename), filename);
  }
  const reset = spawnSync(process.execPath, [scriptPath, root, '--database-only'], { encoding: 'utf8' });
  assert.equal(reset.status, 0, reset.stderr);
  for (const filename of removed) await assert.rejects(readFile(join(root, filename)), { code: 'ENOENT' });
  for (const filename of preserved) assert.equal(await readFile(join(root, filename), 'utf8'), filename);
 } finally { await rm(root, { recursive: true, force: true }); }
});

test('unversioned nonempty storage requires explicit reset without reading old tables', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-reset-old-'));
 try {
  const db = new DatabaseSync(join(root, 'airp.sqlite'));
  db.exec('CREATE TABLE assets(json TEXT); INSERT INTO assets VALUES(\'old\')'); db.close();
  await assert.rejects(Storage.open(root), { code: 'storage-error', message: /显式重置/ });
  const unchanged = new DatabaseSync(join(root, 'airp.sqlite'));
  assert.equal(unchanged.prepare('SELECT json FROM assets').get()!.json, 'old'); unchanged.close();
 } finally { await rm(root, { recursive: true, force: true }); }
});

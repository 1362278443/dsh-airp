import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Storage } from '../src/host/storage/storage.js';
import { AssetService } from '../src/host/assets/assets.js';
import { Routes } from '../src/host/bridge/routes.js';
import { createResourceData } from '../src/client/resources/resource-edit.js';
import { regexCatalog, saveRegexes } from '../src/host/assets/regex-management.js';
import { processMessage } from '../src/compat/luker/compiler.js';
import { createEvaluationEnv } from '../src/compat/luker/macros.js';
import { asset, fixture, stamp } from './helpers/spreset-fixture.js';
import type { JsonObject } from '../src/shared/core/model.js';

test('regex RPC lists every resource and preflights and saves source moves without replacing other fields', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-regex-')), storage = await Storage.open(root), assets = new AssetService(storage);
 const handlers = new Map<string, (req: Request) => Promise<Response>>();
 const ctx = { connection: { fetch: { register: (r: { path: string; fetch: (req: Request) => Promise<Response> }) => { handlers.set(r.path, r.fetch); return async () => {}; } } } };
 const routes = new Routes(ctx as never, storage, assets, null as never, null as never, { syncCharacterWorkspaces: async () => {}, sync: async () => {} } as never); routes.register();
 const call = async (input: unknown) => { const response = await handlers.get('/api/airp/rpc')!(new Request('http://isolated/api/airp/rpc', { method: 'POST', body: JSON.stringify(input) })); return { status: response.status, body: await response.json() }; };
 try {
  const rule: JsonObject = { id: 'a', scriptName: 'source', findRegex: '/hello/g', replaceString: 'hi', vendor: true };
  const data = createResourceData('preset'); data.data.extensions = { regex_scripts: [rule], vendor: 'preset-kept' };
  const preset = await assets.saveAsset({ kind: 'preset', name: '预设', data });
  const card = await assets.saveAsset({ kind: 'character', name: '角色', data: { data: { name: '角色', description: 'keep' }, bindings: data.bindings } });
  const listed = await call({ op: 'regexCatalog' }); assert.equal(listed.status, 200);
  assert.ok(listed.body.value.sources.some((source: { id: string }) => source.id === preset.id)); assert.ok(listed.body.value.sources.some((source: { id: string }) => source.id === card.id));
  const settings = storage.getSettings();
  const updated = await call({ op: 'saveRegexes', settings: { expectedRevision: settings.revision, expectedContentHash: settings.contentHash, globalRegex: [rule], allowCharacterRegex: true, allowPresetRegex: true }, sources: [{ kind: 'preset', id: preset.id, expectedRevision: preset.revision, expectedContentHash: preset.contentHash, rules: [] }] });
  assert.equal(updated.status, 200); assert.equal(storage.getSettings().data.globalRegex[0].scriptName, 'source'); assert.equal((storage.getSettings().data.globalRegex[0] as unknown as JsonObject).vendor, true);
  const saved = assets.getAsset('preset', preset.id); assert.equal((saved.data.extensions as JsonObject).vendor, 'preset-kept'); assert.deepEqual((saved.data.extensions as JsonObject).regex_scripts, []);
  const conflict = await call({ op: 'saveRegexes', settings: { expectedRevision: storage.getSettings().revision, expectedContentHash: storage.getSettings().contentHash, globalRegex: [], allowCharacterRegex: true, allowPresetRegex: true }, sources: [{ kind: 'preset', id: preset.id, expectedRevision: preset.revision, expectedContentHash: preset.contentHash, rules: [rule] }] });
  assert.equal(conflict.status, 409); assert.equal(storage.getSettings().data.globalRegex.length, 1); assert.equal(assets.getAsset('preset', preset.id).revision, saved.revision);
 } finally { storage.close(); await rm(root, { recursive: true, force: true }); }
});
test('catalog reads wait for coordinated regex file moves from another connection', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-regex-snapshot-')), storage = await Storage.open(root);
 let writer: Storage | undefined;
 try {
  const assets = new AssetService(storage), preset = await assets.saveAsset({ kind: 'preset', name: 'target', data: createResourceData('preset') });
  const rule: JsonObject = { id: 'moving', scriptName: 'moving', findRegex: '/x/g', replaceString: 'y' };
  const initial = storage.getSettings();
  await saveRegexes(storage, { settings: { expectedRevision: initial.revision, expectedContentHash: initial.contentHash, globalRegex: [rule], allowPresetRegex: true, allowCharacterRegex: false }, sources: [] });
  writer = await Storage.open(root);
  const settings = writer.getSettings();
  const [catalog] = await Promise.all([
   regexCatalog(storage),
   saveRegexes(writer, { settings: { expectedRevision: settings.revision, expectedContentHash: settings.contentHash, globalRegex: [], allowPresetRegex: true, allowCharacterRegex: false }, sources: [{ kind: 'preset', id: preset.id, expectedRevision: preset.revision, expectedContentHash: preset.contentHash, rules: [rule] }] }),
  ]);
  assert.equal(catalog.sources.flatMap(source => source.rules).filter(row => row.id === 'moving').length, 1);
  const refreshed = await regexCatalog(storage);
  assert.deepEqual(refreshed.sources.find(source => source.id === preset.id)!.rules, [rule]);
  assert.deepEqual(refreshed.settings.data.globalRegex, []);
 } finally { writer?.close(); storage.close(); await rm(root, { recursive: true, force: true }); }
});

test('fresh settings run global, preset and character regexes and persist explicit opt-outs', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-regex-defaults-')); let storage = await Storage.open(root);
 try {
  const settings = storage.getSettings();
  const rule = (id: string, from: string, to: string) => ({ id, scriptName: id, findRegex: `/${from}/g`, replaceString: to, placement: [1], disabled: false, markdownOnly: false, promptOnly: false, runOnEdit: false, substituteRegex: 0, minDepth: null, maxDepth: null, trimStrings: [], pluginOnly: false, extensions: {} });
  settings.data.globalRegex = [rule('global', 'start', 'global')];
  await storage.saveSettings(settings.revision, settings.contentHash, settings.data);
  const input = fixture(), resources = { character: asset('character', { data: { extensions: { regex_scripts: [rule('character', 'preset', 'character')] } } }), preset: asset('preset', { extensions: { regex_scripts: [rule('preset', 'global', 'preset')] } }), persona: input.persona, worldbooks: [], settings: storage.getSettings() };
  const process = async () => (await processMessage({ text: 'start', role: 'user', mode: 'accept', resources: { ...resources, settings: storage.getSettings() }, state: input.state, globals: {}, view: input.view }, createEvaluationEnv(stamp, input.state, {}))).text;
  assert.equal(await process(), 'character');
  const current = storage.getSettings(); current.data.allowCharacterRegex = false; current.data.allowPresetRegex = false;
  await storage.saveSettings(current.revision, current.contentHash, current.data);
  storage.close(); storage = await Storage.open(root);
  assert.equal(await process(), 'global');
 } finally { storage.close(); await rm(root, { recursive: true, force: true }); }
});

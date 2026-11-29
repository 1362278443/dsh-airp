import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Controller } from '../src/client/core/controller.js';
import { Storage } from '../src/host/storage/storage.js';
import { AssetService } from '../src/host/assets/assets.js';
import type { rpc } from '../src/client/core/api.js';

test('preset selection writes global settings with CAS and preserves other global options', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-global-selection-')), storage = await Storage.open(root), assets = new AssetService(storage);
 try {
  const defaults = await assets.ensureDefaults(), preset = await assets.duplicate('preset', defaults.presetId), settings = storage.getSettings();
  const controller = new Controller(async id => id, async () => {}, () => false, (async (op: string, request: { expectedRevision: number; expectedContentHash: string; settings: typeof settings.data }) => {
   assert.equal(op, 'saveSettings'); assert.equal(request.expectedRevision, settings.revision);
   return await storage.saveSettings(request.expectedRevision, request.expectedContentHash, request.settings);
  }) as typeof rpc);
  controller.update({ bootstrap: { defaults: { characterId: null, ...defaults }, assets: assets.listAssets(), sessions: [], settings, globalsRevision: 1, warnings: [] } });
  const changed = await controller.changeGlobalPreset(preset.id);
  assert.equal(changed?.data.defaultPresetId, preset.id); assert.equal(controller.snapshot().bootstrap?.settings.data.defaultPresetId, preset.id);
  assert.deepEqual(changed?.data.worldInfo, settings.data.worldInfo); assert.deepEqual(changed?.data.globalRegex, settings.data.globalRegex);
  assert.equal(storage.listSessions().length, 0);
 } finally { storage.close(); await rm(root, { recursive: true, force: true }); }
});

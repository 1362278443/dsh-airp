import test from 'node:test';
import assert from 'node:assert/strict';
import { RegexManagerController } from '../src/client/regex/regex-manager-controller.js';
import { DEFAULT_SETTINGS } from '../src/host/storage/storage.js';
import type { RegexCatalog } from '../src/shared/resources/regex-management.js';
import { newRegexRule } from '../src/shared/resources/regex-management.js';
test('regex controller sends only changed sources and retains a failed save for retry', async () => {
  const settings = { revision: 1, contentHash: 'fixture', data: structuredClone(DEFAULT_SETTINGS) };
  const catalog: RegexCatalog = { settings, sources: [{ id: 'global', name: '全局', kind: 'global', revision: settings.revision, rules: [] }, { id: 'p', name: '预设', kind: 'preset', revision: 1, rules: [] }] };
  let fail = true; let request: unknown;
  const controller = new RegexManagerController({ rpc: (async (op: string, input: unknown) => {
   if (op === 'regexCatalog') return catalog;
   assert.equal(op, 'saveRegexes'); request = input; if (fail) throw Error('revision conflict');
   return { ...controller.snapshot().catalog!, settings, sources: controller.snapshot().catalog!.sources.map(source => ({ ...source, revision: 2 })) };
  }) as never });
  await controller.load(); controller.setRules('p', [newRegexRule()]); assert.equal(controller.snapshot().dirty, true);
  await controller.save(); assert.match(controller.snapshot().error, /revision conflict/); assert.equal(controller.snapshot().dirty, true); assert.equal(controller.snapshot().catalog!.sources[1].rules.length, 1);
  assert.deepEqual(Object.keys(request as object), ['sources']); assert.equal((request as { sources: { id: string }[] }).sources[0].id, 'p');
  fail = false; await controller.save(); assert.equal(controller.snapshot().dirty, false); assert.equal(controller.snapshot().catalog!.sources[1].rules.length, 1);
  controller.dispose();
});

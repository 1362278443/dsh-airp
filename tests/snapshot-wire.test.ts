import assert from 'node:assert/strict';
import test from 'node:test';
import { contentHash } from '../src/host/storage/file-json.js';
import { packSnapshotFields, SNAPSHOT_WIRE_LIMIT, SnapshotWireCache } from '../src/shared/core/snapshot-wire.js';

const payload = (value: unknown) => JSON.parse(JSON.stringify(value));
const pack = (value: unknown, known: ReadonlyMap<string, unknown>) => packSnapshotFields(value, new Set(known.keys()), contentHash);

test('unchanged resources and rendered text are shared across endpoints without treating a new edit as cached', () => {
  const presetData = { body: 'unmodified preset'.repeat(4096) };
  const text = 'long generated HTML'.repeat(4096);
  const initial = { session: { revision: 1 }, runtime: { presetData }, display: [{ text }] };
  const cache = new SnapshotWireCache();
  const empty = cache.capture();
  assert.deepEqual(cache.unpack(payload(pack(initial, empty)), empty), initial);
  const loaded = cache.capture();
  const updated = { ...initial, session: { revision: 2 }, display: [{ text }, { text: 'A changed reply' }] };
  const delta = pack(updated, loaded);
  assert.ok(JSON.stringify(delta).length < 1024);
  assert.deepEqual(cache.unpack(payload(delta), loaded), updated);
  const snapshot = { snapshot: { presetData } };
  const snapshotWire = pack(snapshot, loaded);
  assert.ok(JSON.stringify(snapshotWire).length < 512);
  assert.deepEqual(cache.unpack(payload(snapshotWire), loaded), snapshot);
  const changed = { snapshot: { presetData: { body: presetData.body + ' new setting' } } };
  const changedWire = pack(changed, loaded);
  assert.ok(JSON.stringify(changedWire).includes('new setting'));
  assert.deepEqual(cache.unpack(payload(changedWire), loaded), changed);
});

test('an in-flight reply can use its announced values after the shared cache evicts them', () => {
  const value = { snapshot: { presetData: { body: 'particular old preset'.repeat(512) } } };
  const cache = new SnapshotWireCache();
  const empty = cache.capture();
  cache.unpack(payload(pack(value, empty)), empty);
  const announced = cache.capture();
  const response = payload(pack(value, announced));
  for (let index = 0; index < SNAPSHOT_WIRE_LIMIT; index++) {
    const newer = { result: `${index} ${'new asset'.repeat(512)}` };
    cache.unpack(payload(pack(newer, empty)), empty);
  }
  assert.equal(cache.capture().has(announced.keys().next().value!), false);
  assert.deepEqual(cache.unpack(response, announced), value);
});

test('one native field can supply both rendered and canonical text, but not different text', () => {
  const text = '<p>generated body</p>'.repeat(3000);
  const cache = new SnapshotWireCache();
  cache.rememberText(contentHash(JSON.stringify(text)), text);
  const known = cache.capture();
  const view = { format: 'airp-session-window-2', session: { revision: 2 }, display: [{ text }], messages: [{ role: 'assistant', candidates: [{ value: { text } }] }] };
  const wire = payload(pack(view, known));
  assert.ok(JSON.stringify(wire).length < 1024);
  assert.deepEqual(cache.unpack(wire, known), view);
  const changed = { ...view, messages: [{ role: 'assistant', candidates: [{ value: { text: text + ' changed' } }] }] };
  assert.deepEqual(cache.unpack(payload(pack(changed, known)), known), changed);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { ContractError } from '../src/shared/core/model.js';
import {
  DEFAULT_IMAGE_SETTINGS, buildGenerateImageToolSchema, buildUpdateAppearanceToolSchema,
  composeAppearanceTag, convertWeights, dedupeTags, deriveAppearances,
  formatAppearancesForPrompt, formatImageConstraints, promptHash, validateCharacterAppearanceFields,
  validateGenerateImageArgs, validateIllustrationSlot, validateImageSettingsData, validateUpdateAppearanceArgs,
} from '../src/shared/images/index.js';
import type { GlobalCharacterAppearanceEntry, CharAppearanceFloorDelta, ImageBackendKind, IllustrationSlot } from '../src/shared/images/index.js';

test('weights convert NAI braces and numeric weights to SD and back', () => {
  assert.equal(convertWeights('{red hair}, {{blue eyes}}, 1.2::smile::', 'comfyui'), '(red hair:1.05), (blue eyes:1.1025), (smile:1.2)');
  assert.equal(convertWeights('(red hair:1.2), (smile:0.8)', 'nai'), '1.2::red hair::, 0.8::smile::');
  assert.equal(convertWeights('((blue eyes:1.2):1.3)', 'comfyui'), '(blue eyes:1.56)');
  assert.equal(convertWeights('(red hair, blue eyes:1.2)', 'nai'), '1.2::red hair, blue eyes::');
  assert.equal(convertWeights('plain tags, 1girl', 'nai'), 'plain tags, 1girl');
  assert.equal(convertWeights('1.2::smile::', 'nai'), '1.2::smile::');
});

test('natural-language backends strip weights without losing scene text', () => {
  for (const backend of ['openai-images', 'gemini'] as const) {
    assert.equal(convertWeights('{red hair}, {{blue eyes}}, 1.2::smile::, (sunlight:0.8)', backend), 'red hair, blue eyes, smile, sunlight');
    assert.equal(convertWeights('(red hair, blue eyes:1.2)', backend), 'red hair, blue eyes');
  }
  assert.equal(convertWeights('unfinished {red hair', 'comfyui'), 'unfinished {red hair');
  assert.equal(convertWeights('literal \\(symbol\\)', 'comfyui'), 'literal \\(symbol\\)');
});

test('tag deduplication ignores case, spacing, underscores, and weights', () => {
  assert.equal(dedupeTags('{Red Hair}, (red_hair:1.2), 1.3::RED HAIR::, smile, SMILE'), '{Red Hair}, smile');
  assert.equal(dedupeTags(' long blonde hair , blonde hair, hair, blue eyes, eyes, green eyes'), 'long blonde hair, blue eyes, green eyes');
  assert.equal(dedupeTags('hair, long blonde hair'), 'hair, long blonde hair');
  assert.equal(dedupeTags(' , , smile, '), 'smile');
  assert.equal(dedupeTags('1.2::red hair, blue eyes::, (red hair, blue eyes:0.9)'), '1.2::red hair, blue eyes::');
});

test('scene and count tags remain standalone even when earlier descriptions contain them', () => {
  assert.equal(dedupeTags('solo focus, solo, pov hands, pov, 1girl sitting, 1girl, 2girls standing, 2girls, SOLO'), 'solo focus, solo, pov hands, pov, 1girl sitting, 1girl, 2girls standing, 2girls');
});

test('appearance tags follow field order and omit blank fields', () => {
  assert.equal(composeAppearanceTag({ outfit: ' dress ', hair: 'red hair', fandom: 'hero', sex: '1girl', eyes: ' ', extra: 'glasses', skin: 'fair skin', body: 'tall' }), 'hero, 1girl, red hair, fair skin, tall, glasses, dress');
});

test('global appearances are locked against both new and set, including aliases', () => {
  const global: Record<string, GlobalCharacterAppearanceEntry> = {
    Alice: { name: 'Alice', aliases: ['Al'], fields: { hair: 'red hair', outfit: 'dress' }, scope: 'global', enabled: true, updatedAt: 1 },
  };
  const deltas: CharAppearanceFloorDelta[] = [{ v: 1, ops: [
    { op: 'new', name: 'Alice', fields: { hair: 'green hair' }, createdAt: 2 },
    { op: 'set', name: 'Al', fields: { outfit: 'coat' }, createdAt: 3 },
  ] }];
  const result = deriveAppearances(global, null, deltas);
  assert.deepEqual(result.Alice!.fields, { hair: 'red hair', outfit: 'dress' });
  assert.equal(result.Alice!.locked, true);
  assert.equal(global.Alice!.locked, undefined);
  assert.match(formatAppearancesForPrompt(Object.values(result)), /Alice \(aliases: Al\): red hair, dress/);
});

test('session overrides unlock globals and floor replay patches only changed fields', () => {
  const global: Record<string, GlobalCharacterAppearanceEntry> = {
    Alice: { name: 'Alice', fields: { hair: 'red hair', eyes: 'blue eyes', outfit: 'dress' }, scope: 'global', enabled: true, updatedAt: 1 },
  };
  const baseline = { v: 1 as const, entries: { Alice: { ...global.Alice!, scope: 'session' as const } } };
  const deltas: CharAppearanceFloorDelta[] = [
    { v: 1, ops: [{ op: 'set', name: 'Alice', fields: { outfit: 'coat' }, createdAt: 20 }] },
    { v: 1, ops: [{ op: 'set', name: 'Alice', fields: { hair: 'black hair' }, createdAt: 10 }] },
  ];
  assert.deepEqual(deriveAppearances(global, baseline, deltas, -1).Alice!.fields, global.Alice!.fields);
  const first = deriveAppearances(global, baseline, deltas, 0);
  assert.deepEqual(first.Alice!.fields, { hair: 'red hair', eyes: 'blue eyes', outfit: 'coat' });
  assert.equal(first.Alice!.locked, false);
  const last = deriveAppearances(global, baseline, deltas, 1);
  assert.deepEqual(last.Alice!.fields, { hair: 'black hair', eyes: 'blue eyes', outfit: 'coat' });
  assert.equal(last.Alice!.updatedAt, 10, 'physical floor order wins over timestamps');
  assert.deepEqual(baseline.entries.Alice.fields, { hair: 'red hair', eyes: 'blue eyes', outfit: 'dress' });
});

test('disabled globals are omitted without locking independent session or floor appearances', () => {
  const global: Record<string, GlobalCharacterAppearanceEntry> = {
    Alice: { name: 'Alice', aliases: ['Al'], fields: { hair: 'global red' }, scope: 'global', enabled: false, updatedAt: 1 },
    Bob: { name: 'Bob', fields: { hair: 'global brown' }, scope: 'global', enabled: true, updatedAt: 1 },
  };
  assert.deepEqual(Object.keys(deriveAppearances(global, null, [])), ['Bob']);
  const baseline = { v: 1 as const, entries: { Alice: { name: 'Alice', fields: { hair: 'session blue' }, scope: 'session' as const, updatedAt: 2 } } };
  const delta: CharAppearanceFloorDelta = { v: 1, ops: [{ op: 'set', name: 'Alice', fields: { outfit: 'coat' }, createdAt: 3 }] };
  const derived = deriveAppearances(global, baseline, [delta]);
  assert.deepEqual(derived.Alice.fields, { hair: 'session blue', outfit: 'coat' });
  assert.equal(derived.Alice.locked, false);
  assert.deepEqual(deriveAppearances(global, null, [{ v: 1, ops: [{ op: 'new', name: 'Al', fields: { hair: 'floor silver' }, createdAt: 3 }] }]).Al.fields, { hair: 'floor silver' });
  assert.deepEqual(Object.keys(deriveAppearances({ ...global, Alice: { ...global.Alice, enabled: true } }, null, [])), ['Alice', 'Bob']);
  assert.deepEqual(deriveAppearances(global, { ...baseline, deletedNames: ['Alice'] }, [delta]).Alice, undefined);
});

test('floor creation, missing floors, alias updates, and manual deletions replay deterministically', () => {
  const deltas: Array<CharAppearanceFloorDelta | null> = [
    { v: 1, ops: [{ op: 'new', name: 'Bob', aliases: ['B'], fields: { hair: 'brown hair', outfit: 'shirt' }, createdAt: 1 }] },
    null,
    { v: 1, ops: [
      { op: 'set', name: 'B', fields: { outfit: '' }, createdAt: 2 },
      { op: 'new', name: 'Bob', fields: { hair: 'white hair' }, createdAt: 3 },
      { op: 'set', name: 'Unknown', fields: { hair: 'pink hair' }, createdAt: 4 },
    ] },
  ];
  const result = deriveAppearances({}, null, deltas);
  assert.deepEqual(result.Bob!.fields, { hair: 'brown hair', outfit: '' });
  assert.equal(result.Bob!.scope, 'floor');
  assert.equal(result.Unknown, undefined);
  assert.deepEqual(deriveAppearances({}, { v: 1, entries: {}, deletedNames: ['Bob'] }, deltas), {});
});

test('generate_image schema has the exact backend matrix and mode-specific paragraph contract', () => {
  for (const backend of ['nai', 'comfyui', 'openai-images', 'gemini', 'latent'] satisfies ImageBackendKind[]) {
    for (const mode of ['foreground', 'background'] as const) {
      const schema = buildGenerateImageToolSchema(backend, mode);
      const keys = ['prompt', ...(backend === 'nai' ? ['characters'] : []), ...(mode === 'background' ? ['paragraph'] : [])];
      assert.deepEqual(Object.keys(schema.parameters.properties).sort(), keys.sort());
      assert.deepEqual(schema.parameters.required, mode === 'background' ? ['prompt', 'paragraph'] : ['prompt']);
      assert.equal(schema.parameters.additionalProperties, false);
      assert.equal(Object.hasOwn(schema.parameters.properties, 'size'), false);
      assert.equal(schema.name, 'generate_image');
    }
  }
});

test('foreground and rewrite image limits stay at one even with a higher configured limit', () => {
  const template = '任务={{task}};上限={{maxImages}}';
  for (const backend of ['nai', 'comfyui', 'openai-images', 'gemini', 'latent'] satisfies ImageBackendKind[]) {
    assert.equal(formatImageConstraints({ task: 'foreground', backend, maxImages: 8 }, template), '任务=foreground;上限=1');
    assert.equal(formatImageConstraints({ task: 'rewrite-slot', backend, maxImages: 8 }, template), '任务=rewrite-slot;上限=1');
    assert.equal(formatImageConstraints({ task: 'background-plan', backend, maxImages: 8 }, template), '任务=background-plan;上限=8');
  }
});

test('appearance tool schema exposes structured fields without a redundant nl field', () => {
  const schema = buildUpdateAppearanceToolSchema();
  assert.equal(schema.name, 'update_character_appearance');
  assert.deepEqual(schema.parameters.required, ['op', 'name', 'fields']);
  assert.deepEqual(Object.keys(schema.parameters.properties.fields!.properties as object), ['fandom', 'sex', 'hair', 'eyes', 'skin', 'body', 'extra', 'outfit']);
});


test('prompt hash is stable and changes with the complete prompt', () => {
  assert.equal(promptHash('hello'), '4f9f2cab');
  assert.match(promptHash('蓝眼睛'), /^[0-9a-f]{8}$/);
  assert.notEqual(promptHash('red hair'), promptHash('red hair, blue eyes'));
});

test('runtime tool validators enforce the same backend and mode matrix', () => {
  for (const backend of ['nai', 'comfyui', 'openai-images', 'gemini', 'latent'] as const) {
    const extra = backend === 'nai' ? { characters: [{ name: 'Alice', prompt: 'red hair' }] } : {};
    assert.deepEqual(validateGenerateImageArgs({ prompt: 'scene', ...extra }, backend, 'foreground'), { prompt: 'scene', ...extra });
    assert.deepEqual(validateGenerateImageArgs({ prompt: 'scene', paragraph: 'P2', ...extra }, backend, 'background'), { prompt: 'scene', paragraph: 'P2', ...extra });
    for (const mode of ['foreground', 'background'] as const) {
      assert.throws(() => validateGenerateImageArgs({ prompt: 'scene', negative: 'blur', ...(mode === 'background' ? { paragraph: 'P2' } : {}) }, backend, mode), ContractError);
    }
    for (const args of [
      { prompt: 'scene', size: '1024x1024' },
      { prompt: 'scene', paragraph: 'P2' },
      { prompt: 'scene', ...(backend === 'nai' ? { negative: 'blur' } : { characters: [] }) },
      { prompt: ' ' },
    ]) assert.throws(() => validateGenerateImageArgs(args, backend, 'foreground'), ContractError);
    for (const paragraph of [undefined, 'P0', 'p1', 'P01', 'P1 trailing']) {
      assert.throws(() => validateGenerateImageArgs({ prompt: 'scene', paragraph }, backend, 'background'), ContractError);
    }
  }
  assert.deepEqual(validateUpdateAppearanceArgs({ op: 'set', name: 'Alice', fields: { outfit: '' } }), { op: 'set', name: 'Alice', fields: { outfit: '' } });
  assert.throws(() => validateCharacterAppearanceFields({ nl: 'red hair' }), ContractError);
  assert.throws(() => validateUpdateAppearanceArgs({ op: 'delete', name: 'Alice', fields: {} }), ContractError);
});

test('settings and slot validation reject malformed persistence and credential leaks', () => {
  assert.deepEqual(validateImageSettingsData(DEFAULT_IMAGE_SETTINGS), DEFAULT_IMAGE_SETTINGS);
  const globalEntry = { name: 'Alice', scope: 'global', fields: {}, updatedAt: 1 };
  assert.throws(() => validateImageSettingsData({ ...DEFAULT_IMAGE_SETTINGS, globalAppearances: { Alice: globalEntry } }), ContractError);
  assert.equal(validateImageSettingsData({ ...DEFAULT_IMAGE_SETTINGS, globalAppearances: { Alice: { ...globalEntry, enabled: false } } }).globalAppearances.Alice.enabled, false);
  const withSecret = structuredClone(DEFAULT_IMAGE_SETTINGS);
  Object.assign(withSecret.nai.endpoints[0]!, { apiKey: 'must not enter shared settings' });
  assert.throws(() => validateImageSettingsData(withSecret), ContractError);
  const invalid = structuredClone(DEFAULT_IMAGE_SETTINGS);
  invalid.nai.endpoints[0]!.concurrency = 5;
  assert.throws(() => validateImageSettingsData(invalid), ContractError);
  invalid.nai.endpoints[0]!.concurrency = 1;
  invalid.nai.plans[0]!.width = 0;
  assert.throws(() => validateImageSettingsData(invalid), ContractError);
  const slot: IllustrationSlot = { id: 'slot', anchorText: 'scene', paragraphIndex: 0, prompt: 'red hair', status: 'pending', currentRenderId: null, renders: [] };
  assert.deepEqual(validateIllustrationSlot(slot), slot);
  assert.throws(() => validateIllustrationSlot({ ...slot, paragraphIndex: -1 }), ContractError);
  assert.throws(() => validateIllustrationSlot({ ...slot, status: 'unknown' }), ContractError);
  assert.throws(() => validateIllustrationSlot({ ...slot, anchorText: 'x'.repeat(121) }), ContractError);
  assert.throws(() => validateIllustrationSlot({ ...slot, renders: Array.from({ length: 9 }, () => ({ renderId: 'render', promptHash: 'hash', backend: 'nai', createdAt: 1 })) }), ContractError);
});

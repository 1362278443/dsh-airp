import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { Asset, JsonObject, JsonValue, ResourceSnapshot, VariableRuntimeState } from '../src/shared/core/model.js';
import { readMvuCardConfiguration, updateMvuSchemaScript, mvuVariableSchema } from '../src/shared/mvu/mvu-card.js';
import { createMvuState, loadMvuInitialVariables, resolveMvuInitialization, resolveMvuOpening } from '../src/host/variables/mvu-initialization.js';
import { CompatRunner } from '../src/host/runtime/compat-runner.js';
import type { CompileResult } from '../src/shared/core/compat.js';
import { fixture, stamp } from './helpers/spreset-fixture.js';
import { applyMvuCommand, parseMvuCommands } from '../src/host/variables/mvu-commands.js';

function asset(id: string, kind: Asset['kind'], data: JsonObject = {}): Asset {
 return { id, kind, name: id, data, revision: 1, contentHash: id, image: null, bindings: { primaryWorldbookId: null, auxiliaryWorldbookIds: [], personaWorldbookId: null, selectedOrder: null, unresolved: [] } };
}
function resources(books: Asset[], globalIds: string[] = [], primary: string | null = null, auxiliary: string[] = []): ResourceSnapshot {
 const character = asset('character', 'character');
 character.bindings.primaryWorldbookId = primary;
 character.bindings.auxiliaryWorldbookIds = auxiliary;
 return { character, persona: null, preset: asset('preset', 'preset'), worldbooks: books, settings: { revision: 1, contentHash: 'settings', data: {
  globalWorldbookIds: globalIds, characterWorldbookIds: {}, defaultPersonaId: null, defaultPresetId: null,
  worldInfo: { depth: 1, budgetPercent: 25, budgetCap: 0, recursive: false, maxRecursion: 0, minActivations: 0, minActivationsDepthMax: 0, caseSensitive: false, matchWholeWords: false, useGroupScoring: false, characterStrategy: 0, includeNames: false, overflowAlert: false },
  allowCharacterRegex: true, allowPresetRegex: true, globalRegex: [], authorsNote: { text: '', interval: 1, depth: 0, role: 'system', position: 'before' }, powerUser: {}, customStoppingStrings: '', customStoppingStringsMacro: false,
 } } };
}
const entry = (comment: string, content: string, extra: JsonObject = {}): JsonObject => ({ comment, content, ...extra });
const stat = (state: VariableRuntimeState): JsonObject => state.values.stat_data as JsonObject;

test('native stat_data seed generates required Core metadata while native siblings remain at root', () => {
 const result = resolveMvuInitialization(resources([]), undefined, { hp: 20, stat_data: { hp: 10 } });
 assert.equal(result.state.values.hp, 20); assert.deepEqual(result.state.values.stat_data, { hp: 10 });
 const properties = (result.state.mvu!.schema as JsonObject).properties as JsonObject;
 assert.ok(properties.hp); assert.equal((properties.hp as JsonObject).required, true);
 assert.throws(() => applyMvuCommand(result.state, parseMvuCommands("_.delete('hp');")[0], 'core'), /required|必需/i);
});

test('disabled title-in-middle InitVar entries parse fenced YAML, YAML merge keys and JSON5 in API order', () => {
 const book = asset('primary', 'worldbook', { entries: [
  entry('System [INITVAR] first', '<initvar>\n```yaml\nbase: &base\n  hp: 10\nplayer:\n  <<: *base\n  mp: 3\nitems: [1, 2, 3]\n```\n</initvar>', { enabled: false, insertion_order: 999 }),
  entry('second [initvar] seed', "{player: {hp: 7}, items: ['replacement'], trailing: true,}", { disable: true, insertion_order: 0 }),
  entry('ordinary entry', '{ignored: true}'),
 ] });
 const snapshot = structuredClone(book);
 const result = resolveMvuInitialization(resources([book], [], book.id));
 assert.equal(result.found, true);
 assert.deepEqual(stat(result.state), { base: { hp: 10 }, player: { hp: 7, mp: 3 }, items: ['replacement'], trailing: true });
 assert.deepEqual(result.state.mvu!.initialized_lorebooks, { primary: [] });
 assert.deepEqual(book, snapshot);
});

test('selected globals precede bound primary and auxiliary books with top-level first-book precedence', () => {
 const global = asset('global', 'worldbook', { entries: [entry('[InitVar]', '{player:{hp:1}, global:true}')] });
 const primary = asset('primary', 'worldbook', { entries: [entry('[InitVar]', '{player:{hp:2,mp:9}, primary:true}')] });
 const auxiliary = asset('auxiliary', 'worldbook', { entries: [entry('[InitVar]', '{player:{hp:3}, primary:false, auxiliary:true}')] });
 const unrelated = asset('unselected', 'worldbook', { entries: [entry('[InitVar]', '{unselected:true}')] });
 const result = resolveMvuInitialization(resources([unrelated, auxiliary, primary, global], ['global'], 'primary', ['auxiliary']));
 assert.deepEqual(stat(result.state), { player: { hp: 1 }, global: true, primary: true, auxiliary: true });
 assert.deepEqual(Object.keys(result.state.mvu!.initialized_lorebooks as JsonObject), ['global', 'primary', 'auxiliary']);
});

test('original entry wrappers extract a fenced seed without treating surrounding annotations as YAML', () => {
 const book = asset('annotated', 'worldbook', { entries: [entry('note [InitVar] seed', 'annotation before\n```json5\n{hp:6}\n```\nannotation after')] });
 assert.deepEqual(stat(resolveMvuInitialization(resources([book], [], 'annotated')).state), { hp: 6 });
});

test('opening InitVar replaces only primary baseline, re-adds selected books and leaves commands for evaluation', () => {
 const global = asset('global', 'worldbook', { entries: [entry('[InitVar]', '{player:{hp:1}, global:true}')] });
 const primary = asset('primary', 'worldbook', { entries: [entry('[InitVar]', '{player:{hp:10}, primaryOnly:true}')] });
 const auxiliary = asset('auxiliary', 'worldbook', { entries: [entry('[InitVar]', '{auxiliary:true}')] });
 const r = resources([primary, auxiliary, global], ['global'], 'primary', ['auxiliary']);
 const common = resolveMvuInitialization(r).state, before = structuredClone(common);
 const opening = resolveMvuOpening(common, '<INITVAR>```json5\n{player:{hp:5}, items:[1,2]}\n```</INITVAR>\n<initvar>{items:[3], opening:true}</initvar>\n<UpdateVariable>_.set("player.hp",5,8);</UpdateVariable>', r);
 assert.deepEqual(stat(opening), { player: { hp: 5 }, items: [3], opening: true, global: true, auxiliary: true });
 assert.deepEqual(opening.mvu!.initialized_lorebooks, { primary: [], global: [], auxiliary: [] });
 assert.deepEqual(common, before);
 assert.deepEqual(stat(resolveMvuOpening(common, '<initvar>{player:{hp:20}}</initvar>', r)).player, { hp: 20 });
 assert.deepEqual(resolveMvuOpening(common, 'No override', r), common);
 assert.notEqual(resolveMvuOpening(common, 'No override', r).values.stat_data, common.values.stat_data);
});

test('Core schema records object and array metadata while actual stat_data has no metadata markers', () => {
 const source: JsonObject = {
  $meta: { recursiveExtensible: true, required: ['player'], strictSet: true, strictTemplate: true, concatTemplateArray: false },
  player: { hp: 10 },
  items: [{ $arrayMeta: true, $meta: { extensible: true, template: { name: '', count: 1 } } }, { name: 'seed', count: 2 }, '$__META_EXTENSIBLE__$'],
  legacy: [5, 'description'],
 };
 const before = structuredClone(source), result = createMvuState(source), schema = result.mvu!.schema as JsonObject, properties = schema.properties as JsonObject;
 assert.deepEqual(stat(result), { player: { hp: 10 }, items: [{ name: 'seed', count: 2 }], legacy: [5, 'description'] });
 assert.equal(schema.extensible, true);
 assert.equal(schema.recursiveExtensible, true);
 assert.equal(schema.strictSet, true);
 assert.equal(schema.strictTemplate, true);
 assert.equal(schema.concatTemplateArray, false);
 assert.equal((properties.player as JsonObject).required, true);
 assert.equal(((((properties.player as JsonObject).properties as JsonObject).hp) as JsonObject).required, false);
 assert.deepEqual((properties.items as JsonObject).template, { name: '', count: 1 });
 assert.equal((properties.items as JsonObject).extensible, true);
 assert.equal(((properties.items as JsonObject).elementType as JsonObject).type, 'object');
 assert.deepEqual((properties.legacy as JsonObject).elementType, { type: 'number' });
 assert.deepEqual(source, before);
});

test('reload honors initialized lorebook keys and keeps existing top-level values isolated', () => {
 const old = asset('old', 'worldbook', { entries: [entry('[InitVar]', '{player:{hp:99},old:true}')] });
 const fresh = asset('fresh', 'worldbook', { entries: [entry('[InitVar]', '{player:{hp:2,mp:3},fresh:true}')] });
 const current = createMvuState({ player: { hp: 7 } });
 current.mvu!.initialized_lorebooks = { old: ['retained metadata'] };
 const before = structuredClone(current), result = loadMvuInitialVariables(resources([fresh, old], ['old', 'fresh']), current);
 assert.deepEqual(stat(result.state), { player: { hp: 7 }, fresh: true });
 assert.deepEqual(result.state.mvu!.initialized_lorebooks, { old: ['retained metadata'], fresh: [] });
 assert.deepEqual(current, before);
});

test('reload marks successfully processed empty books by their original names and does not reload them', () => {
 const empty = asset('empty-id', 'worldbook', { entries: [entry('ordinary', 'not initial variables')] });
 empty.name = 'Original book title';
 const r = resources([empty], ['empty-id']);
 const first = resolveMvuInitialization(r);
 assert.equal(first.found, true);
 assert.deepEqual(first.state.mvu!.initialized_lorebooks, { 'Original book title': [] });
 assert.deepEqual(stat(first.state), {});
 assert.equal(loadMvuInitialVariables(r, first.state).found, false);
});

for (const empty of [false, true]) test(`prompt reload of a newly selected ${empty ? 'empty' : 'InitVar'} book preserves evolved state without creation callbacks`, async t => {
 const runner = new CompatRunner();
 t.after(() => runner.close());
 const input = fixture();
 input.character.data = { name: 'Reload lifecycle', extensions: { tavern_helper: { scripts: [{ id: 'lifecycle', enabled: true, content: `
  import {registerMvuSchema} from '@util/mvu_zod';
  registerMvuSchema(z.object({player:z.object({hp:z.number()}),initialized:z.number(),fresh:z.coerce.number().optional()}));
  eventOn(Mvu.events.VARIABLE_INITIALIZED,values=>{values.stat_data.player.hp=100;values.stat_data.initialized++;});
  eventOn(Mvu.events.VARIABLE_UPDATE_STARTED,values=>{values.stat_data.player.hp=200;});
 ` }] } } };
 const compatibility = readMvuCardConfiguration(input.character.data);
 assert.ok(compatibility);
 const old = asset(crypto.randomUUID(), 'worldbook', { entries: [entry('[InitVar]', '{player:{hp:100},initialized:0}')] });
 const fresh = asset(crypto.randomUUID(), 'worldbook', { entries: empty ? [] : [entry('[InitVar]', '{player:{hp:2,mp:3},fresh:"4"}')] });
 old.name = 'old'; fresh.name = 'fresh';
 input.worldbooks = [old, fresh];
 input.settings.data.globalWorldbookIds = [old.id, fresh.id];
 const current = createMvuState({ player: { hp: 7 }, initialized: 1 });
 current.mvu!.initialized_lorebooks = { [old.name]: [] };
 Object.assign(input.state, current);
 input.variableConfiguration = { variableDefinition: { formatVersion: 1, schema: mvuVariableSchema, mvu: compatibility }, initialization: { sharedSource: 'worldbook', sharedState: createMvuState({ player: { hp: 100 }, initialized: 0 }), openings: [], openingId: null, stamp } };
 const before = structuredClone(input);
 const first = await runner.run<CompileResult>('compile', input, stamp);
 assert.deepEqual(first.nextState.values.stat_data, empty ? { player: { hp: 7 }, initialized: 1 } : { player: { hp: 7 }, initialized: 1, fresh: 4 });
 assert.deepEqual(first.nextState.mvu!.initialized_lorebooks, { [old.name]: [], [fresh.name]: [] });
 assert.deepEqual(input, before, 'reload does not mutate the prior native snapshot');
 const second = await runner.run<CompileResult>('compile', { ...input, state: first.nextState }, stamp);
 assert.deepEqual(second.nextState.values, first.nextState.values, 'the new book marker prevents a repeated load');
});

test('reload retains explicit Core schema metadata and applies JSON repair after JSON5', () => {
 const book = asset('repair', 'worldbook', { entries: [entry('[InitVar]', '{"repaired": true "score": 4}')] });
 const current = createMvuState({});
 current.mvu!.schema = { type: 'object', extensible: true, properties: {} };
 const loaded = loadMvuInitialVariables(resources([book], ['repair']), current);
 assert.deepEqual(stat(loaded.state), { repaired: true, score: 4 });
 assert.equal((loaded.state.mvu!.schema as JsonObject).extensible, true);
});

test('primary-only opening metadata is generated after replacement and rendering cannot mutate the baseline', () => {
 const book = asset('primary', 'worldbook', { entries: [entry('[InitVar]', '{old:true}')] });
 const r = resources([book], [], 'primary'), common = resolveMvuInitialization(r).state, before = structuredClone(common);
 const result = resolveMvuOpening(common, '<initvar>{$meta:{extensible:true,strictSet:true},hp:{{hp}}}</initvar>', r, (text, values) => {
  (values.values.stat_data as JsonObject).old = false;
  return text.replace('{{hp}}', '6');
 });
 assert.deepEqual(stat(result), { hp: 6 });
 assert.equal((result.mvu!.schema as JsonObject).extensible, true);
 assert.equal((result.mvu!.schema as JsonObject).strictSet, true);
 assert.deepEqual(common, before);
});

test('card configuration traverses enabled folders and tuples, excludes core-only loaders and preserves source edits', () => {
 const schema = 'registerMvuSchema(z.object({hp:z.number()}));';
 const events = 'eventOn(Mvu.events.VARIABLE_UPDATE_ENDED, data => { data.stat_data.hp = 1; });';
 const card: JsonObject = { spec: 'chara_card_v2', data: { name: 'Original', first_mes: '', extensions: { unrelated: { preserved: [1, 2] }, tavern_helper: [
  ['script', [
   { type: 'script', id: 'core', content: 'await import("https://cdn.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate/artifact/bundle.js");' },
   { type: 'folder', children: [{ id: 'schema', content: schema, name: 'Schema', extra: { preserved: true } }, { id: 'events', content: events }] },
   { type: 'folder', enabled: false, scripts: [{ id: 'disabled-folder', content: schema }] },
   { id: 'disabled', enabled: false, content: schema },
   { id: 'unrelated', content: 'window.ui = true;' },
  ]], ['variables', { neverExecute: schema }],
 ] } } };
 const before = structuredClone(card), configuration = readMvuCardConfiguration(card);
 assert.deepEqual(configuration?.schemaScripts.map(script => script.id), ['schema', 'events']);
 const changed = updateMvuSchemaScript(card, 'schema', 'registerMvuSchema(z.object({hp:z.coerce.number()}));');
 assert.equal(readMvuCardConfiguration(changed)?.schemaScripts[0].content, 'registerMvuSchema(z.object({hp:z.coerce.number()}));');
 const changedFields = changed.data as JsonObject, changedExtensions = changedFields.extensions as JsonObject;
 assert.deepEqual(changedExtensions.unrelated, { preserved: [1, 2] });
 const unchanged = structuredClone(changed), helper = ((unchanged.data as JsonObject).extensions as JsonObject).tavern_helper as JsonValue[];
 const scriptTuple = helper[0] as JsonValue[], sourceScripts = scriptTuple[1] as JsonObject[];
 ((sourceScripts[1].children as JsonObject[])[0]).content = schema;
 assert.deepEqual(unchanged, before);
 assert.deepEqual(card, before);
 assert.deepEqual(readMvuCardConfiguration({ first_mes: '<initvar>{hp:1}</initvar>' }), { schemaScripts: [] });
 assert.equal(readMvuCardConfiguration({ first_mes: 'ordinary native card', extensions: { tavern_helper: { scripts: [{ id: 'off', enabled: false, content: schema }] } } }), undefined);
});

test('unchanged U149 card sources expose executable schema and original relationship initialization', async () => {
 const card = JSON.parse(await readFile(new URL('../references/偶像大师U149.json', import.meta.url), 'utf8')) as JsonObject;
 const before = structuredClone(card), fields = card.data as JsonObject;
 assert.deepEqual(readMvuCardConfiguration(card)?.schemaScripts.map(script => script.id), ['u149-zod-schema']);
 const book = asset('u149-book', 'worldbook', fields.character_book as JsonObject);
 const result = resolveMvuInitialization(resources([book], [], book.id));
 assert.equal(result.found, true);
 assert.equal(Object.keys(stat(result.state)).length, 13);
 assert.deepEqual(stat(result.state)['橘爱丽丝'], { 好感度: 0 });
 assert.deepEqual(card, before);
});

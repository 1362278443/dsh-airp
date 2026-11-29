import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as checkpoint } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { JSDOM } from 'jsdom';
import { z } from 'zod';
import lodash from 'lodash';
import { createFrameBootstrap } from '../src/client/chat/frame-runtime.js';
import type { FrameRequest } from '../src/client/chat/frame-runtime.js';
import type { VariableScriptApi } from '../src/shared/variables/script-variable-bindings.js';
import type { VariableNotification } from '../src/shared/variables/variables.js';
import type { RuntimeSnapshot } from '../src/shared/core/message-runtime.js';
import { toMvuPacket, fromMvuPacket } from '../src/shared/mvu/mvu-packet.js';
import type { JsonObject, VariableRuntimeState } from '../src/shared/core/model.js';
import type { MvuCommand } from '../src/shared/mvu/mvu.js';
import { applyMvuCommand, parseMvuCommands } from '../src/host/variables/mvu-commands.js';
import { evaluateMvu } from '../src/host/variables/mvu-rules.js';

type SchemaOptions = { type: 'message' | 'chat' | 'global' };
type RegisterSchema = (schema: unknown, options: SchemaOptions) => void;
interface CompatFrame extends Window {
 airp: { variables: VariableScriptApi & { registerVariableSchema: RegisterSchema } };
 z: typeof z;
 _: typeof lodash;
 Mvu: {
  events: Record<string, string>;
  getMvuData(options?: { type?: 'chat' | 'message'; message_id?: number; swipe_id?: number }): JsonObject;
  getCurrentMvuData(): JsonObject;
  replaceMvuData(values: JsonObject, options?: { type?: 'message'; message_id?: number; swipe_id?: number }): Promise<void>;
  parseMessage(message: string, values: JsonObject): Promise<JsonObject>;
 };
 getVariables(options?: { type?: 'message'; message_id?: number; swipe_id?: number }): JsonObject;
 getCharWorldbookNames(character?: 'current'): { primary: string | null; additional: string[] };
 registerVariableSchema: RegisterSchema;
 eventOn(event: string, listener: (...args: unknown[]) => unknown): { stop(): boolean };
 TavernHelper: { registerVariableSchema: RegisterSchema; getCharWorldbookNames: CompatFrame['getCharWorldbookNames']; waitGlobalInitialized(name: string): Promise<unknown> };
}
const copy = <T>(value: T): T => structuredClone(value);
const source = { type: 'message', messageId: 'message', candidateId: 'a' } as const;
const identity = { token: 'token', sessionId: 'chat', messageId: 'message', candidateId: 'a', part: 0 };
const packet = (n: number): JsonObject => ({ stat_data: { n }, schema: {} });
const initial = (): RuntimeSnapshot => ({
 sessionId: 'chat', revision: 3, globalsRevision: 2, globals: { global: 1 },
 variables: fromMvuPacket(packet(2)).values, mvu: fromMvuPacket(packet(2)).mvu, variableSource: source, variableSchema: { type: 'object' },
 resourceVariables: { character: { id: null, revision: 1, contentHash: '', values: {} }, preset: { id: 'preset', revision: 1, contentHash: '', values: {} } },
 messages: [{
  id: 'message', message_id: 0, revision: 1, role: 'assistant', name: 'Mira', message: 'a', extra: {},
  activeCandidateId: 'a', activeCandidateIndex: 0, variables: fromMvuPacket(packet(2)).values, mvu: fromMvuPacket(packet(2)).mvu,
  candidates: [
   { id: 'a', text: 'a', stateAfter: fromMvuPacket(packet(2)), source: 'greeting', createdAt: 1, worldInfoTiming: {} },
   { id: 'b', text: 'b', stateAfter: fromMvuPacket(packet(9)), source: 'model', createdAt: 2, worldInfoTiming: {} },
  ],
 }],
 worldbooks: [], characterData: {}, presetData: {},
});
function fixture(snapshot = initial()) {
 const dom = new JSDOM('', { runScripts: 'dangerously' }), frame = dom.window as unknown as CompatFrame;
 const requests: FrameRequest[] = [], errors: string[] = [];
 let responder: ((request: FrameRequest) => void) | undefined;
 frame.postMessage = (message: unknown) => {
  if (!message || typeof message !== 'object') return;
  const data = message as { type?: string; message?: string };
  if (data.type === 'airp:request') { const request = copy(message as FrameRequest); requests.push(request); responder?.(request); }
  else if (data.type === 'airp:error') errors.push(String(data.message));
 };
 frame.z = z;
 frame._ = lodash;
 dom.window.eval(createFrameBootstrap(identity, snapshot));
 const dispatch = (data: unknown) => frame.dispatchEvent(new dom.window.MessageEvent('message', { source: dom.window.parent, data }));
 return {
  dom, frame, requests, errors,
  respond(fn: (request: FrameRequest) => void) { responder = fn; },
  reply(request: FrameRequest, result: unknown, snapshot?: RuntimeSnapshot) { dispatch({ type: 'airp:result', token: 'token', requestId: request.requestId, result, ...(snapshot ? { snapshot } : {}) }); },
  refresh(next: RuntimeSnapshot) { dispatch({ type: 'airp:snapshot', token: 'token', snapshot: next }); },
  // Advance queued DOM events and listener microtasks without a clock-based sleep.
  flush: () => checkpoint(),
 };
}
function capture(frame: CompatFrame, names = ['VARIABLE_UPDATE_STARTED', 'SINGLE_VARIABLE_UPDATED', 'VARIABLE_UPDATE_ENDED']) {
 const seen: Array<{ name: string; args: unknown[] }> = [];
 for (const name of names) frame.eventOn(frame.Mvu.events[name], (...args) => { seen.push({ name, args: copy(args) }); });
 return seen;
}
function stat(data: JsonObject): JsonObject {
 const value = data.stat_data;
 assert.ok(value && typeof value === 'object' && !Array.isArray(value));
 return value;
}

test('MVU parsing returns an isolated evaluated packet and never saves its input or result', async () => {
 const f = fixture();
 try {
  await f.flush();
  const seen = capture(f.frame, ['VARIABLE_UPDATE_STARTED', 'COMMAND_PARSED', 'VARIABLE_UPDATE_ENDED']);
  f.frame.eventOn('mag_variable_update_started', async () => { await Promise.resolve(); seen.push({ name: 'listener-finished', args: [] }); });
  f.respond(request => {
   if (request.method === 'mvuParseCommands') {
    assert.deepEqual(request.args, { text: "_.set('n', 5)", state: fromMvuPacket(packet(2)) });
    queueMicrotask(() => f.reply(request, { ok: true, state: fromMvuPacket(packet(2)), commands: [{ type: 'set', args: ['n', 5] }], events: [], successCount: 0, errors: [] }));
    return;
   }
   assert.equal(request.method, 'mvuParseMessage');
   const phase = request.args.messagePhase;
   assert.deepEqual(request.args, { text: "_.set('n', 5)", state: fromMvuPacket(packet(phase === 'end' ? 5 : 2)), commands: [{ type: 'set', args: ['n', 5] }], messagePhase: phase, messageBefore: fromMvuPacket(packet(2)) });
   if (phase !== 'end') {
    queueMicrotask(() => f.reply(request, { ok: true, state: fromMvuPacket(packet(phase === 'command' ? 5 : 2)), commands: [{ type: 'set', args: ['n', 5] }], events: [], successCount: phase === 'command' ? 1 : 0, errors: [] }));
    return;
   }
   queueMicrotask(() => f.reply(request, {
    ok: true, state: fromMvuPacket(packet(5)), successCount: 1, errors: [], events: [
     { name: 'mag_variable_update_started', args: [packet(2)] },
     { name: 'mag_command_parsed', args: [packet(2), [{ type: 'set', args: ['n', 5] }], "_.set('n', 5)"] },
     { name: 'mag_variable_update_ended', args: [packet(5), packet(2)] },
    ],
   }));
  });
  const oldData = f.frame.Mvu.getCurrentMvuData(), parsed = await f.frame.Mvu.parseMessage("_.set('n', 5)", oldData);
  assert.deepEqual(copy(oldData), packet(2));
  assert.deepEqual(copy(parsed), packet(5));
  stat(parsed).n = 100;
  assert.equal(stat(f.frame.Mvu.getCurrentMvuData()).n, 2);
  assert.equal(stat(f.frame.getVariables()).n, 2);
  assert.deepEqual(seen.map(event => event.name), ['VARIABLE_UPDATE_STARTED', 'listener-finished', 'COMMAND_PARSED', 'VARIABLE_UPDATE_ENDED']);
  assert.deepEqual(seen.at(-1)?.args, [packet(5), packet(2)]);
  assert.deepEqual(f.requests.map(request => request.method), ['mvuParseCommands', 'mvuParseMessage', 'mvuParseMessage', 'mvuParseMessage']);
 } finally { f.dom.window.close(); }
});

test('MVU evaluator failures reject with the diagnostic and do not pretend to save or update', async () => {
 const f = fixture();
 try {
  await f.flush();
  const seen = capture(f.frame);
  f.respond(request => queueMicrotask(() => f.reply(request, request.method === 'mvuParseCommands'
   ? { ok: true, state: fromMvuPacket(packet(2)), commands: [{ type: 'set', args: ['n', 'bad'] }], events: [], successCount: 0, errors: [] }
   : { ok: false, error: { code: 'schema', stage: 'parse', reason: 'n must be finite', issues: [{ path: 'stat_data.n', message: 'invalid n' }] } })));
  const values = f.frame.Mvu.getCurrentMvuData();
  await assert.rejects(f.frame.Mvu.parseMessage("_.set('n', 'bad')", values), { message: 'n must be finite', code: 'schema', stage: 'parse' });
  assert.deepEqual(copy(values), packet(2));
  assert.equal(stat(f.frame.Mvu.getCurrentMvuData()).n, 2);
  assert.deepEqual(seen, [{ name: 'VARIABLE_UPDATE_STARTED', args: [packet(2)] }]);
  assert.deepEqual(f.errors, ['n must be finite']);
  assert.deepEqual(f.requests.map(request => request.method), ['mvuParseCommands', 'mvuParseMessage']);
 } finally { f.dom.window.close(); }
});

test('initial frame publishes the official global, initialization and ordered update events with detached packets', async () => {
 const f = fixture();
 try {
  const order: string[] = [];
  f.frame.eventOn('global_Mvu_initialized', () => { order.push('global'); });
  const seen = capture(f.frame, ['VARIABLE_INITIALIZED', 'VARIABLE_UPDATE_STARTED', 'SINGLE_VARIABLE_UPDATED', 'VARIABLE_UPDATE_ENDED']);
  for (const name of ['VARIABLE_INITIALIZED', 'VARIABLE_UPDATE_STARTED', 'SINGLE_VARIABLE_UPDATED', 'VARIABLE_UPDATE_ENDED']) f.frame.eventOn(f.frame.Mvu.events[name], () => { order.push(name); });
  f.frame.eventOn('mag_variable_initialized', values => { stat(values as JsonObject).n = 100; });
  await f.flush();
  assert.deepEqual(order, ['global', 'VARIABLE_INITIALIZED', 'VARIABLE_UPDATE_STARTED', 'SINGLE_VARIABLE_UPDATED', 'VARIABLE_UPDATE_ENDED']);
  assert.deepEqual(seen[0].args, [packet(2), 0]);
  assert.deepEqual(seen[1].args, [{}]);
  assert.deepEqual(seen[2].args, [{ n: 2 }, 'n', undefined, 2]);
  assert.deepEqual(seen[3].args, [packet(2), {}]);
  assert.equal(stat(f.frame.Mvu.getCurrentMvuData()).n, 2);
  f.refresh(initial()); await f.flush();
  assert.equal(seen.length, 4);
  assert.equal(f.requests.length, 0);
  assert.equal(await f.frame.TavernHelper.waitGlobalInitialized('Mvu'), f.frame.Mvu);
 } finally { f.dom.window.close(); }
});

test('candidate switches and new assistant snapshots notify actual before/after data without rebinding a fixed candidate', async () => {
 const f = fixture();
 try {
  await f.flush();
  const seen = capture(f.frame), swiped = initial();
  swiped.revision++; swiped.messages[0].revision++; swiped.messages[0].activeCandidateId = 'b'; swiped.messages[0].activeCandidateIndex = 1;
  swiped.variableSource = { ...source, candidateId: 'b' }; swiped.variables = fromMvuPacket(packet(9)).values; swiped.messages[0].variables = fromMvuPacket(packet(9)).values;
  f.refresh(swiped); await f.flush();
  assert.deepEqual(seen.map(event => event.name), ['VARIABLE_UPDATE_STARTED', 'SINGLE_VARIABLE_UPDATED', 'VARIABLE_UPDATE_ENDED']);
  assert.deepEqual(seen[0].args, [packet(2)]);
  assert.deepEqual(seen[1].args, [{ n: 9 }, 'n', 2, 9]);
  assert.deepEqual(seen[2].args, [packet(9), packet(2)]);
  assert.equal(stat(f.frame.Mvu.getMvuData()).n, 9);
  assert.equal(stat(f.frame.Mvu.getCurrentMvuData()).n, 2);
  const received = copy(swiped);
  received.revision++; received.variables = fromMvuPacket(packet(12)).values; received.variableSource = { type: 'message', messageId: 'reply', candidateId: 'reply-a' };
  received.messages.push({ ...copy(received.messages[0]), id: 'reply', message_id: 1, message: 'reply', activeCandidateId: 'reply-a', activeCandidateIndex: 0, variables: fromMvuPacket(packet(12)).values, mvu: fromMvuPacket(packet(12)).mvu, candidates: [{ id: 'reply-a', text: 'reply', stateAfter: fromMvuPacket(packet(12)), source: 'model', createdAt: 3, worldInfoTiming: {} }] });
  f.refresh(received); await f.flush();
  assert.deepEqual(seen.at(-1)?.args, [packet(12), packet(9)]);
  assert.equal(stat(f.frame.Mvu.getCurrentMvuData()).n, 2);
  const unchanged = copy(received); unchanged.revision++;
  unchanged.variables = fromMvuPacket({ schema: {}, stat_data: { n: 12 } }).values; unchanged.messages[1].variables = unchanged.variables; unchanged.messages[1].candidates[0].stateAfter = {values:unchanged.variables,mvu:unchanged.mvu};
  f.refresh(unchanged); f.refresh(copy(unchanged)); await f.flush();
  assert.equal(seen.length, 6);
 } finally { f.dom.window.close(); }
});

for (const includeSnapshot of [true, false]) test(`native replacement emits one confirmed MVU update with${includeSnapshot ? '' : 'out'} its history payload`, async () => {
 const f = fixture();
 try {
  await f.flush();
  const seen = capture(f.frame), next = initial();
  next.revision = 4; next.messages[0].revision = 2; next.variables = fromMvuPacket(packet(5)).values; next.messages[0].variables = fromMvuPacket(packet(5)).values; next.messages[0].candidates[0].stateAfter = fromMvuPacket(packet(5));
  const revision = { type: 'session', sessionRevision: 4, source, messageRevision: 2 };
  f.respond(request => {
   assert.equal(request.method, 'variables.replace');
   assert.deepEqual(request.args.target, source);
   queueMicrotask(() => f.reply(request, { kind: 'all', ...fromMvuPacket(packet(5)), source, revision, succeeded: [{ index: 0, path: '' }], failed: [] }, includeSnapshot ? next : undefined));
  });
  assert.equal(await f.frame.Mvu.replaceMvuData(packet(5), { type: 'message', message_id: 0, swipe_id: 0 }), undefined);
  await f.flush();
  assert.deepEqual(seen.map(event => event.name), ['VARIABLE_UPDATE_STARTED', 'SINGLE_VARIABLE_UPDATED', 'VARIABLE_UPDATE_ENDED']);
  assert.deepEqual(seen.at(-1)?.args, [packet(5), packet(2)]);
  assert.equal(stat(f.frame.Mvu.getCurrentMvuData()).n, 5);
  f.refresh(next); await f.flush(); assert.equal(seen.length, 3);
  f.respond(request => queueMicrotask(() => f.reply(request, { kind: 'all', ...fromMvuPacket(packet(5)), source, revision, succeeded: [], failed: [{ index: 0, path: '', code: 'schema', stage: 'parse', reason: 'rejected' }] }, next)));
  await assert.rejects(f.frame.Mvu.replaceMvuData(packet(99), { type: 'message', message_id: 0 }), /rejected/);
  await f.flush(); assert.equal(seen.length, 3);
  assert.equal(stat(f.frame.Mvu.getCurrentMvuData()).n, 5);
 } finally { f.dom.window.close(); }
});

test('replacing an inactive candidate stays on its native target and leaves current reads unchanged', async () => {
 const f = fixture();
 try {
  await f.flush(); const seen = capture(f.frame);
  f.respond(request => {
   assert.deepEqual(request.args.target, { type: 'message', messageId: 'message', candidateId: 'b' });
   queueMicrotask(() => f.reply(request, { kind: 'all', ...fromMvuPacket(packet(10)), source: { ...source, candidateId: 'b' }, revision: { type: 'session', sessionRevision: 4, source: { ...source, candidateId: 'b' }, messageRevision: 2 }, succeeded: [{ index: 0, path: '' }], failed: [] }));
  });
  await f.frame.Mvu.replaceMvuData(packet(10), { type: 'message', message_id: 0, swipe_id: 1 }); await f.flush();
  assert.equal(stat(f.frame.Mvu.getCurrentMvuData()).n, 2);
  assert.equal(stat(f.frame.Mvu.getMvuData({ type: 'message', message_id: 0, swipe_id: 1 })).n, 10);
  assert.deepEqual(seen.at(-1)?.args, [packet(10), packet(9)]);
 } finally { f.dom.window.close(); }
});

test('registered Zod message schemas feed native tree and path reads without display validation or saving', async () => {
 const f = fixture();
 try {
  await f.flush();
  const subscription: VariableNotification[] = [];
  f.frame.airp.variables.subscribe({ target: source }, event => { subscription.push(copy(event)); });
  let transforms = 0;
  const schema = z.object({ stat_data: z.object({ n: z.number().min(0).describe('Approval').transform(n => { transforms++; return n + 100; }) }) });
  f.frame.TavernHelper.registerVariableSchema(schema, { type: 'message' });
  const latest = subscription.at(-1);
  assert.equal(latest?.type, 'snapshot');
  if (latest?.type !== 'snapshot' || latest.snapshot.kind !== 'all') throw new Error('missing full snapshot');
  const registered = latest.snapshot.schema;
  assert.ok(registered);
  assert.equal(JSON.stringify(registered).includes('Approval'), true);
  f.respond(request => {
   assert.equal(request.method, 'variables.get');
   const read = { source, revision: { type: 'session', sessionRevision: 3, source, messageRevision: 1 } };
   queueMicrotask(() => f.reply(request, request.args.paths ? { ...read, kind: 'paths', entries: [{ path: 'stat_data.n', found: true, value: 2, schema: { type: 'number' } }] } : { ...read, kind: 'all', ...fromMvuPacket(packet(2)), ...(request.args.includeSchema ? { schema: { type: 'object' } } : {}) }));
  });
  const all = await f.frame.airp.variables.get({ target: source, includeSchema: true });
  assert.equal(all.kind, 'all');
  if (all.kind !== 'all') throw new Error('missing full read');
  assert.deepEqual(copy(all.schema), registered);
  assert.equal(stat(all.values).n, 2);
  const paths = await f.frame.airp.variables.get({ target: source, paths: ['stat_data.n'], includeSchema: true });
  assert.equal(paths.kind, 'paths');
  if (paths.kind !== 'paths') throw new Error('missing path read');
  assert.equal(paths.entries[0].schema?.description, 'Approval');
  assert.equal(paths.entries[0].schema?.minimum, 0);
  const plain = await f.frame.airp.variables.get({ target: source });
  if (plain.kind !== 'all') throw new Error('missing plain read');
  assert.equal(plain.schema, undefined);
  f.refresh(initial()); await f.flush();
  assert.equal(transforms, 0);
  assert.equal(stat(f.frame.Mvu.getCurrentMvuData()).n, 2);
  assert.equal(f.requests.every(request => request.method === 'variables.get'), true);
  f.frame.airp.variables.registerVariableSchema({ type: 'object', description: 'native UI' }, { type: 'message' });
  const replaced = subscription.at(-1);
  if (replaced?.type !== 'snapshot' || replaced.snapshot.kind !== 'all') throw new Error('missing replacement schema');
  assert.equal(replaced.snapshot.schema?.description, 'native UI');
 } finally { f.dom.window.close(); }
});

test('character worldbook compatibility uses source labels and never treats a session book as primary', () => {
 const snapshot = initial();
 snapshot.worldbooks = [
  { id: 'session-book', name: 'Session', revision: 1, sources: ['session'], data: {} },
  { id: 'global-book', name: 'Global', revision: 1, sources: ['global'], data: {} },
  { id: 'auxiliary-book', name: 'Auxiliary', revision: 1, sources: ['character-auxiliary', 'global'], data: {} },
  { id: 'primary-book', name: 'Primary', revision: 1, sources: ['character-primary', 'character-auxiliary'], data: {} },
 ];
 const f = fixture(snapshot);
 try {
  assert.deepEqual(copy(f.frame.getCharWorldbookNames('current')), { primary: 'Primary', additional: ['Auxiliary', 'Primary'] });
  assert.deepEqual(copy(f.frame.TavernHelper.getCharWorldbookNames('current')), { primary: 'Primary', additional: ['Auxiliary', 'Primary'] });
  const next = initial(); next.revision++;
  next.worldbooks = [snapshot.worldbooks[0], snapshot.worldbooks[1]]; f.refresh(next);
  assert.deepEqual(copy(f.frame.getCharWorldbookNames()), { primary: null, additional: [] });
 } finally { f.dom.window.close(); }
});

test('snapshot update notifications preserve literal JSON keys, missing values and empty collections', async () => {
 const f = fixture();
 try {
  await f.flush();
  const seen = capture(f.frame), next = initial();
  const values: JsonObject = JSON.parse('{"stat_data":{"n":2,"empty":{},"constructor":7,"__proto__":{"n":3},"odd.key":4,"items":[1,2]},"schema":{}}');
  next.revision++; next.messages[0].revision++; next.variables = fromMvuPacket(values).values; next.messages[0].variables = fromMvuPacket(values).values; next.messages[0].candidates[0].stateAfter = fromMvuPacket(values);
  f.refresh(next); await f.flush();
  assert.deepEqual(seen.filter(event => event.name === 'SINGLE_VARIABLE_UPDATED').map(event => event.args.slice(1)), [
   ['empty', undefined, {}], ['constructor', undefined, 7], ['__proto__.n', undefined, 3], ['["odd.key"]', undefined, 4], ['items', undefined, [1, 2]],
  ]);
  assert.deepEqual(seen.at(-1)?.args, [values, packet(2)]);
  const removed = initial(); removed.revision = 5; removed.messages[0].revision = 3;
  f.refresh(removed); await f.flush();
  assert.deepEqual(seen.filter(event => event.name === 'SINGLE_VARIABLE_UPDATED').slice(5).map(event => event.args.slice(1)), [
   ['empty', {}, undefined], ['constructor', 7, undefined], ['__proto__.n', 3, undefined], ['["odd.key"]', 4, undefined], ['items', [1, 2], undefined],
  ]);
  assert.deepEqual(seen.at(-1)?.args, [packet(2), values]);
  assert.equal(stat(f.frame.Mvu.getCurrentMvuData()).n, 2);
 } finally { f.dom.window.close(); }
});

test('browser command listeners change commands before the read-only native evaluator runs', async () => {
 const f = fixture();
 try {
  await f.flush();
  f.frame.eventOn('mag_variable_update_started', values => { stat(values as JsonObject).n = 3; });
  f.frame.eventOn('mag_command_parsed', (values, commands, text) => {
   assert.equal(stat(values as JsonObject).n, 3);
   assert.equal(text, "_.set('n', 5);");
   (commands as MvuCommand[])[0].args[1] = 7;
  });
  f.respond(request => {
   const text = request.args.text, values = toMvuPacket(request.args.state as unknown as VariableRuntimeState);
   assert.ok(typeof text === 'string');
   assert.ok(values && typeof values === 'object' && !Array.isArray(values));
   assert.equal(stat(values).n, request.args.messagePhase === 'end' ? 7 : 3);
   if (request.method === 'mvuParseCommands') {
    queueMicrotask(() => f.reply(request, { ok: true, state: fromMvuPacket(values), commands: parseMvuCommands(text), events: [], successCount: 0, errors: [] }));
    return;
   }
   assert.equal(request.method, 'mvuParseMessage');
   const commands = request.args.commands as unknown as MvuCommand[];
   const updated = request.args.messagePhase === 'command' ? commands.reduce((current, command) => toMvuPacket(applyMvuCommand(fromMvuPacket(current), command, 'core')), copy(values)) : copy(values);
   const events = request.args.messagePhase === 'end' ? [{ name: 'mag_variable_update_ended', args: [updated, toMvuPacket(request.args.messageBefore as unknown as VariableRuntimeState)] }] : [];
   queueMicrotask(() => f.reply(request, { ok: true, state: fromMvuPacket(updated), commands, events, successCount: request.args.messagePhase === 'command' ? commands.length : 0, errors: [] }));
  });
  const oldData = f.frame.Mvu.getCurrentMvuData();
  const parsed = await f.frame.Mvu.parseMessage("_.set('n', 5);", oldData);
  assert.equal(stat(parsed).n, 7);
  assert.deepEqual(copy(oldData), packet(2));
  assert.equal(stat(f.frame.Mvu.getCurrentMvuData()).n, 2);
  assert.deepEqual(f.requests.map(request => request.method), ['mvuParseCommands', 'mvuParseMessage', 'mvuParseMessage', 'mvuParseMessage']);
 } finally { f.dom.window.close(); }
});

test('asynchronous ended listeners change the returned packet without changing oldData or native storage', async () => {
 const f = fixture();
 try {
  await f.flush();
  f.frame.eventOn('mag_variable_update_ended', async (values, before) => {
   await Promise.resolve();
   assert.equal(stat(values as JsonObject).n, 5);
   assert.equal(stat(before as JsonObject).n, 2);
   stat(values as JsonObject).n = 42;
   stat(before as JsonObject).n = 99;
  });
  f.respond(request => {
   const text = request.args.text, values = toMvuPacket(request.args.state as unknown as VariableRuntimeState);
   assert.ok(typeof text === 'string');
   assert.ok(values && typeof values === 'object' && !Array.isArray(values));
   if (request.method === 'mvuParseCommands') {
    queueMicrotask(() => f.reply(request, { ok: true, state: fromMvuPacket(values), commands: parseMvuCommands(text), events: [], successCount: 0, errors: [] }));
    return;
   }
   assert.equal(request.method, 'mvuParseMessage');
   const commands = request.args.commands as unknown as MvuCommand[];
   const updated = request.args.messagePhase === 'command' ? commands.reduce((current, command) => toMvuPacket(applyMvuCommand(fromMvuPacket(current), command, 'core')), copy(values)) : copy(values);
   const events = request.args.messagePhase === 'end' ? [{ name: 'mag_variable_update_ended', args: [updated, toMvuPacket(request.args.messageBefore as unknown as VariableRuntimeState)] }] : [];
   queueMicrotask(() => f.reply(request, { ok: true, state: fromMvuPacket(updated), commands, events, successCount: request.args.messagePhase === 'command' ? commands.length : 0, errors: [] }));
  });
  const oldData = f.frame.Mvu.getCurrentMvuData();
  const parsed = await f.frame.Mvu.parseMessage("_.set('n', 5);", oldData);
  assert.equal(stat(parsed).n, 42);
  assert.deepEqual(copy(oldData), packet(2));
  assert.equal(stat(f.frame.getVariables()).n, 2);
  assert.deepEqual(f.requests.map(request => request.method), ['mvuParseCommands', 'mvuParseMessage', 'mvuParseMessage', 'mvuParseMessage']);
 } finally { f.dom.window.close(); }
});

interface MvuParseTransport {
 respond(fn: (request: FrameRequest) => void): void;
 reply(request: FrameRequest, result: unknown): void;
}

const mvuRealm = buildSync({ entryPoints: [fileURLToPath(new URL('../src/host/variables/mvu-realm.ts', import.meta.url))], bundle: true, write: false, format: 'iife', globalName: 'AIRPMvuRealm', platform: 'browser', target: 'es2024', supported: { 'async-await': false, 'async-generator': false } }).outputFiles[0].text;
Object.defineProperty(globalThis, '__AIRP_MVU_REALM__', { value: mvuRealm, configurable: true });

// Only the frame RPC transport is replaced; command stages use the actual isolated evaluator.
function respondToMvuParse(f: MvuParseTransport, schemaContent?: string) {
 f.respond(request => {
  const text = request.args.text, values = toMvuPacket(request.args.state as unknown as VariableRuntimeState);
  assert.ok(typeof text === 'string');
  assert.ok(values && typeof values === 'object' && !Array.isArray(values));
  if (request.method === 'mvuParseCommands') {
   queueMicrotask(() => f.reply(request, { ok: true, state: fromMvuPacket(values), commands: parseMvuCommands(text), events: [], successCount: 0, errors: [] }));
   return;
  }
  assert.equal(request.method, 'mvuParseMessage');
  const commands = request.args.commands as unknown as MvuCommand[];
  const messagePhase = request.args.messagePhase;
  assert.ok(messagePhase === 'begin' || messagePhase === 'command' || messagePhase === 'end');
  const messageBefore = request.args.messageBefore;
  assert.ok(messageBefore && typeof messageBefore === 'object' && !Array.isArray(messageBefore));
  const result = evaluateMvu({ action: 'message', compatibility: { schemaScripts: schemaContent ? [{ id: 'phase-regression', name: 'Phase regression', content: schemaContent }] : [] }, state: fromMvuPacket(values), text, commands, messagePhase, messageBefore: messageBefore as unknown as VariableRuntimeState });
  queueMicrotask(() => f.reply(request, result));
 });
}

test('awaited single-variable mutations feed the next command without changing the source packet', async () => {
 const f = fixture();
 try {
  await f.flush();
  respondToMvuParse(f);
  const seen: Array<{ n: unknown; previous: unknown; next: unknown }> = [];
  f.frame.eventOn('mag_variable_updated', async (data, path, previous, next) => {
   assert.equal(path, 'n');
   seen.push({ n: (data as JsonObject).n, previous, next });
   await Promise.resolve();
   if (next === 1) (data as JsonObject).n = 10;
  });
  const oldData: JsonObject = { stat_data: { n: 0 }, schema: { type: 'object', properties: { n: { type: 'number' } } } };
  const result = await f.frame.Mvu.parseMessage("_.set('n', 1); _.add('n', 1);", oldData);
  assert.deepEqual(seen, [{ n: 1, previous: 0, next: 1 }, { n: 11, previous: 10, next: 11 }]);
  assert.equal(stat(result).n, 11);
  assert.deepEqual(oldData, { stat_data: { n: 0 }, schema: { type: 'object', properties: { n: { type: 'number' } } } });
  assert.deepEqual(copy(f.frame.Mvu.getCurrentMvuData()), packet(2));
  assert.deepEqual(f.requests.map(request => request.args.messagePhase ?? request.method), ['mvuParseCommands', 'begin', 'command', 'command', 'end']);
 } finally { f.dom.window.close(); }
});

test('staged parsing awaits mutable pre-command phases and emits each ending only once', async () => {
 const f = fixture();
 try {
  await f.flush();
  respondToMvuParse(f);
  const seen: string[] = [];
  let working: JsonObject | undefined;
  f.frame.eventOn('mag_variable_update_started', values => { working = values as JsonObject; seen.push('started'); });
  f.frame.eventOn('mag_command_parsed', (values, commands) => {
   assert.equal(values, working);
   (commands as MvuCommand[])[0].args[1] = 2;
   seen.push('parsed');
  });
  f.frame.eventOn('mag_command_parsed_for_zod', async (values, commands) => {
   assert.equal(values, working);
   await Promise.resolve();
   (commands as MvuCommand[])[1].args[1] = 4;
   seen.push('for_zod');
  });
  f.frame.eventOn('mag_command_parsed_ended_for_zod', async values => {
   assert.equal(values, working);
   await Promise.resolve();
   assert.equal(stat(values as JsonObject).n, 6);
   seen.push('ended_for_zod');
  });
  f.frame.eventOn('mag_variable_updated', data => {
   assert.equal(data, working?.stat_data);
   seen.push('single');
  });
  for (const [event, label, delta] of [
   ['mag_variable_update_ended', 'ended', 10],
   ['mag_variable_update_ended_for_zod', 'ended_for_zod', 100],
  ] as const) f.frame.eventOn(event, async (values, before) => {
   assert.equal(values, working);
   assert.equal(stat(before as JsonObject).n, 0);
   await Promise.resolve();
   const data = stat(values as JsonObject);
   data.n = Number(data.n) + delta;
   stat(before as JsonObject).n = 99;
   seen.push(label);
  });
  const oldData = packet(0);
  const result = await f.frame.Mvu.parseMessage("_.set('n', 1); _.add('n', 1);", oldData);
  assert.deepEqual(seen, ['started', 'parsed', 'for_zod', 'single', 'single', 'ended_for_zod', 'ended', 'ended_for_zod']);
  assert.equal(result, working);
  assert.equal(stat(result).n, 116);
  assert.deepEqual(oldData, packet(0));
  assert.deepEqual(copy(f.frame.Mvu.getCurrentMvuData()), packet(2));
 } finally { f.dom.window.close(); }
});

test('native begin and end listeners run once while their command edits reach staged browser parsing', async () => {
 const f = fixture();
 try {
  await f.flush();
  respondToMvuParse(f, `
   eventOn(Mvu.events.VARIABLE_UPDATE_STARTED, values => { values.stat_data.started++; });
   eventOn(Mvu.events.COMMAND_PARSED, (values, commands) => {
    values.stat_data.parsed++;
    commands[0].args[1] = 4;
   });
   eventOn(Mvu.events.VARIABLE_UPDATE_ENDED, (values, before) => {
    if (before.stat_data.n !== 0 || before.stat_data.started !== 0) throw Error('not the original message packet');
    values.stat_data.ended++;
   });
  `);
  f.frame.eventOn('mag_variable_updated', async (data, _path, _before, next) => {
   await Promise.resolve();
   if (next === 4) (data as JsonObject).n = 10;
  });
  const oldData: JsonObject = { stat_data: { n: 0, started: 0, parsed: 0, ended: 0 }, schema: {} };
  const result = await f.frame.Mvu.parseMessage("_.set('n', 1); _.add('n', 1);", oldData);
  assert.deepEqual(copy(stat(result)), { n: 11, started: 1, parsed: 1, ended: 1 });
  assert.deepEqual(oldData, { stat_data: { n: 0, started: 0, parsed: 0, ended: 0 }, schema: {} });
  assert.deepEqual(copy(f.frame.Mvu.getCurrentMvuData()), packet(2));
 } finally { f.dom.window.close(); }
});

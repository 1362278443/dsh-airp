import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeSessionView } from '../src/client/session/session-form-state.js';
import type { SessionView } from '../src/shared/core/protocol.js';

function view(sessionRevision: number, globalsRevision: number): SessionView {
 return { session: { id: 'session-a', revision: sessionRevision, ...{ metadata: { title: `revision ${sessionRevision}`, worldbookIds: [], legacy: {} }, characterId: 'character', model: { provider: 'provider', model: 'model' }, activeAttemptId: null, createdAt: 1, updatedAt: 1, variableDefinition: { formatVersion: 1, schema: { type: 'object', properties: {}, required: [], additionalProperties: false } }, initialization: { sharedSource: 'empty', sharedState: { values: {} }, openings: [], openingId: null, stamp: { nowMs: 1, randomSeed: 'fixture' } } } }, globalsRevision, globals: { counter: globalsRevision }, display: [], warnings: [], worldbooks: [], messages: [], variables: {}, hasMore: false, beforePosition: null };
}
test('a late form response cannot roll back a newer session or globals snapshot', () => {
 const current = view(9, 4), late = view(8, 5);
 assert.deepEqual(mergeSessionView(current, late), { ...current, globals: { counter: 5 }, globalsRevision: 5 });
 const next = view(10, 3);
 assert.deepEqual(mergeSessionView(current, next), { ...next, globals: { counter: 4 }, globalsRevision: 4 });
});
test('a response belonging to a previously selected session is ignored', () => {
 const current = view(9, 4), other = view(10, 5);
 other.session.id = 'session-b';
 assert.equal(mergeSessionView(current, other), current);
});

test('a settlement catching up with newer globals passes the confirmed revision to its frame snapshot', () => {
 const previous = view(9, 5), settled = view(10, 4);
 settled.runtime = { globals: settled.globals, globalsRevision: 4, revision: 10 } as SessionView['runtime'];
 const merged = mergeSessionView(previous, settled);
 assert.equal(merged.runtime?.revision, 10);
 assert.equal(merged.runtime?.globalsRevision, 5);
 assert.deepEqual(merged.runtime?.globals, previous.globals);
});

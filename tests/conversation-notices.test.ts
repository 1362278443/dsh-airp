import test from 'node:test';
import assert from 'node:assert/strict';
import { ConversationNotices } from '../src/client/core/conversation-notices.js';

test('late toast completion cannot dismiss a newer failure', () => {
 const notices = new ConversationNotices(); notices.select('a');
 notices.notify('save failed', new Error('disk full'));
 const first = notices.snapshot().notice!;
 notices.notify('retry failed', new Error('offline'));
 const second = notices.snapshot().notice!;
 notices.dismiss(first.id);
 assert.equal(notices.snapshot().notice?.id, second.id);
 assert.deepEqual(notices.snapshot().details, ['disk full', 'offline']);
 notices.dismiss(second.id);
 assert.equal(notices.snapshot().notice, null);
 assert.deepEqual(notices.snapshot().details, ['disk full', 'offline']);
});
test('loaded warnings stay inspectable without replay on refresh or return', () => {
 const notices = new ConversationNotices(); notices.select('a');
 notices.observeWarnings(['old missing checkpoint']);
 assert.equal(notices.snapshot().notice, null);
 notices.observeWarnings(['old missing checkpoint', 'display failed']);
 const shown = notices.snapshot().notice!;
 notices.dismiss(shown.id); notices.observeWarnings(['old missing checkpoint', 'display failed']);
 assert.equal(notices.snapshot().notice, null);
 assert.deepEqual(notices.snapshot().details, ['old missing checkpoint', 'display failed']);
 notices.select('b'); assert.deepEqual(notices.snapshot().details, []);
 notices.select('a'); notices.observeWarnings(['old missing checkpoint', 'display failed']);
 assert.deepEqual(notices.snapshot().details, ['old missing checkpoint', 'display failed']);
 assert.equal(notices.snapshot().notice, null);
 notices.notify('retry', new Error('offline')); const first = notices.snapshot().notice!;
 notices.dismiss(first.id); notices.notify('retry', new Error('offline'));
 assert.notEqual(notices.snapshot().notice?.id, first.id);
 notices.select(null); assert.equal(notices.snapshot().notice, null); assert.deepEqual(notices.snapshot().details, []);
 notices.select('a'); assert.deepEqual(notices.snapshot().details, ['old missing checkpoint', 'display failed', 'offline']);
});

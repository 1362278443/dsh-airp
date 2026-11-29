import test from 'node:test';
import assert from 'node:assert/strict';
import type { Asset, JsonObject } from '../src/shared/core/model.js';
import { diagnosticRows, messageParts, recordStatus } from '../src/client/session/session-record-display.js';

function book(id: string, entries: JsonObject | JsonObject[]): Asset {
  return { id, kind: 'worldbook', name: `历史书 ${id}`, revision: 3, image: null, contentHash: '', data: { entries }, bindings: { primaryWorldbookId: null, auxiliaryWorldbookIds: [], personaWorldbookId: null, selectedOrder: null, unresolved: [] }  };
}

test('diagnostics resolve compiler uid identity rather than entry storage key', () => {
  const books = [book('book', { other: { uid: 0, comment: '历史零号', content: '旧正文', custom: true }, 'a.b': { comment: '历史点号', content: '' } })];
  const raw = [{ entryId: 'book.0', world: 'book', uid: 0, source: 'character', activated: true, content: '实际展开\r\n', position: 4 }, { entryId: 'book.a.b', world: 'book', uid: 'a.b', source: 'preset', activated: false, reason: 'keyword-miss' }];
  const rows = diagnosticRows(books, raw);
  assert.equal(rows[0].title, '历史零号');
  assert.equal(rows[0].book, '历史书 book');
  assert.equal(rows[0].config?.custom, true);
  assert.equal(rows[0].raw.content, '实际展开\r\n');
  assert.equal(rows[1].title, '历史点号');
  assert.equal(rows[1].activated, false);
});

test('diagnostics never substitute another book or guess missing and ambiguous snapshot entries', () => {
  const books = [book('one', [{ uid: 'same', comment: 'One' }]), book('two', [{ uid: 'same', comment: 'Two' }, { uid: 'same', comment: 'Ambiguous' }])];
  const rows = diagnosticRows(books, [
    { world: 'gone', uid: 'same', activated: false, reason: 'future-reason' },
    { entryId: 'two.same', world: 'two', uid: 'same', activated: true },
    { entryId: 'one.same', world: 'one', uid: 'same', source: '__proto__' },
  ]);
  assert.equal(rows[0].config, null);
  assert.equal(rows[0].book, 'gone');
  assert.equal(rows[0].reason, 'future-reason');
  assert.equal(rows[1].config, null);
  assert.equal(rows[2].title, 'One');
  assert.equal(rows[2].activated, null);
  assert.equal(rows[2].source, '__proto__');
});

test('message text keeps whitespace and block boundaries without invented separators or image placeholders', () => {
  const parts = messageParts({ role: 'user', content: [{ type: 'text', text: ' first\r\n\n' }, { type: 'image', url: 'image' }, { type: 'text', text: 'last ' }] });
  assert.deepEqual(parts, [{ index: 0, text: ' first\r\n\n', type: 'text' }, { index: 1, text: null, type: 'image' }, { index: 2, text: 'last ', type: 'text' }]);
  assert.deepEqual(messageParts({ role: 'system', content: '  original\r\n' }), [{ index: 0, text: '  original\r\n', type: 'text' }]);
  assert.deepEqual(messageParts({ role: 'assistant', content: [] }), []);
});

test('forwarding and completion remain independent recorded facts', () => {
  assert.match(recordStatus('error', true), /已发送/);
  assert.match(recordStatus('error', true), /失败/);
  assert.match(recordStatus('interrupted', false), /未发送/);
  assert.match(recordStatus('interrupted', false), /中断/);
  assert.match(recordStatus('completed', undefined), /发送状态未记录/);
});

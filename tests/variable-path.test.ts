import test from 'node:test';
import assert from 'node:assert/strict';
import { parseVariablePath, formatVariablePath } from '../src/shared/variables/variable-path.js';

test('paths distinguish object keys from array indices and support Chinese keys', () => {
  assert.deepEqual(parseVariablePath('人物关系["王.小明"].好感度'), ['人物关系', '王.小明', '好感度']);
  assert.deepEqual(parseVariablePath('数据[0]'), ['数据', 0]);
  assert.deepEqual(parseVariablePath('数据["0"]'), ['数据', '0']);
  assert.notDeepEqual(parseVariablePath('数据[0]'), parseVariablePath('数据["0"]'));
  assert.deepEqual(parseVariablePath(''), []);
});

test('quoted keys decode exact JSON escapes and allow empty object keys', () => {
  assert.deepEqual(parseVariablePath('[""].data["a\\\"b\\\\c\\n\\t\\u4e2d[]"]'), ['', 'data', 'a"b\\c\n\t中[]']);
  assert.deepEqual(parseVariablePath('data["\\b\\f\\r\\/\\uD83D\\uDE00"]'), ['data', '\b\f\r/😀']);
});

test('formatting produces unambiguous JSON brackets for special and numeric keys', () => {
  assert.equal(formatVariablePath(['人物关系', '王.小明', '好感度']), '人物关系["王.小明"].好感度');
  assert.equal(formatVariablePath(['data', 0, '0', '', 'a"b\\c\n']), 'data[0]["0"][""]["a\\\"b\\\\c\\n"]');
  assert.equal(formatVariablePath([]), '');
  assert.equal(formatVariablePath([0, 'name']), '[0].name');
});

test('malformed path syntax and unsafe array indices are rejected', () => {
  for (const path of ['.a', 'a.', 'a..b', 'a.[0]', 'a[0]b', 'a[]', 'a[-1]', 'a[1.5]', 'a[1e2]', 'a[01]', 'a[9007199254740992]', 'a["x"', 'a["\\x"]', 'a[\'x\']', 'a["line\nbreak"]', 'a b', 'a]']) {
    assert.throws(() => parseVariablePath(path), undefined, path);
  }
  assert.throws(() => parseVariablePath(null as unknown as string));
  for (const part of [-1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1, null]) {
    assert.throws(() => formatVariablePath([part as number]));
  }
  assert.deepEqual(parseVariablePath('a[9007199254740991]'), ['a', Number.MAX_SAFE_INTEGER]);
});

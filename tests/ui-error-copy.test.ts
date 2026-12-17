import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { formatUserError } from '../src/client/ui/error-copy.js';
import { styles } from '../src/client/styles.js';

test('formatUserError maps technical failures to plain Chinese with optional detail', () => {
  assert.equal(formatUserError(new Error('Failed to fetch')).message, '连接暂时中断，请稍后重试。');
  assert.match(formatUserError(new SyntaxError('Invalid regular expression: /[/')).message, /正则表达式格式有误/);
  assert.equal(
    formatUserError(new Error('Invalid regular expression: /[/')).detail,
    'Invalid regular expression: /[/',
  );
  assert.match(formatUserError(new Error('unsupported schema keyword allOf')).message, /暂不支持的规则写法/);
  assert.equal(formatUserError('自定义中文提示').message, '自定义中文提示');
  assert.equal(formatUserError('自定义中文提示').detail, undefined);
});


test('message action icon buttons declare standalone focus-visible ring and fallback transition tokens', () => {
  assert.match(styles, /\.airp-message-action-icon:focus-visible\s*\{[^}]*outline:/);
  assert.match(styles, /\.airp-message-action-icon\s*\{[^}]*var\(--airp-dur-fast,\s*120ms\)/);
});

test('built client bundle publishes stylesheets through DSH ClientModuleMeta', () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  let registered: { id?: string; meta?: () => { stylesheets?: Record<string, { text: () => string }> } } | undefined;
  runInNewContext(source, {
    window: {
      __ModuleLoader__: {
        load(manifest: typeof registered) {
          registered = manifest;
        },
      },
    },
  });
  assert.equal(registered?.id, 'dsh-airp');
  assert.equal(typeof registered?.meta, 'function');
  const css = registered?.meta?.().stylesheets?.['src/client/styles.ts']?.text();
  assert.equal(css, styles);
  assert.doesNotMatch(source, /data-plugin-css/);
});


import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('web deployment checks and preserved restart work against isolated files, processes and HTTP', () => {
  const result = spawnSync('python3', ['-B', fileURLToPath(new URL('./deploy_web_test.py', import.meta.url))], { encoding: 'utf8', timeout: 30_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr + result.stdout);
});

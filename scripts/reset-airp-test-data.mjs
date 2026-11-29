import { lstat, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const databaseFiles = new Set(['airp.sqlite', 'airp.sqlite-wal', 'airp.sqlite-shm', 'airp.sqlite-journal']);
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const lock = new RegExp(`^(?:settings\\.json|resource-library|globals\\.eval|(?:session-)?${uuid}\\.run)\\.lock(?:\\.takeover-[0-9a-f]{16})?$`, 'i');

/** Explicit operator action only. The caller must stop AIRP generation first. */
export async function resetAirpTestData(root, { databaseOnly = false } = {}) {
 if (typeof root !== 'string' || !root.trim()) throw Error('请明确指定 AIRP 数据目录');
 root = resolve(root);
 const directory = await lstat(root);
 if (!directory.isDirectory() || directory.isSymbolicLink()) throw Error('AIRP 数据目录必须是普通目录，不能是符号链接');
 const entries = await readdir(root);
 for (const name of entries) {
  if (databaseFiles.has(name)) await rm(join(root, name), { force: true });
  else if (!databaseOnly && name === 'resources') await rm(join(root, name), { recursive: true, force: true });
  else if (!databaseOnly && (name === 'settings.json' || lock.test(name))) await rm(join(root, name), { force: true });
 }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
 try {
  const [root, mode, ...extra] = process.argv.slice(2);
  if (!root || (mode !== undefined && mode !== '--database-only') || extra.length)
   throw Error('用法: node scripts/reset-airp-test-data.mjs <AIRP 数据目录> [--database-only]；执行前关闭宿主');
  const databaseOnly = mode === '--database-only';
  await resetAirpTestData(root, { databaseOnly });
  process.stdout.write(`已重置 AIRP ${databaseOnly ? '聊天数据库' : '数据'}: ${resolve(root)}\n`);
 } catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
 }
}

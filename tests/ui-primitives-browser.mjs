import { build } from 'esbuild';
import { chromium } from '@playwright/test';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';

const root = process.cwd();
const output = await mkdtemp(join(tmpdir(), 'airp-ui-primitives-'));
const nativePath = root + '/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/index.js';
const native = await readFile(nativePath, 'utf8');
const before =
  native.split('//#region lib/types/RiskConfirmation.js')[0] +
  native.match(/\/\/#region lib\/types\/Toast.js[\s\S]*?\/\/#endregion/)[0];
const controls = before
  .split('\n')
  .filter(
    line =>
      !line.startsWith('import ') ||
      /from ["'](react(?:\/jsx-runtime)?|react-dom|clsx|@deepseek-ai\/dsh-util-workspace-path)["']|from ["']\.\/.*\.module\.css["']/.test(
        line,
      ),
  )
  .join('\n');
const allExports = native
  .match(/export \{([^}]+)\};/s)[1]
  .split(',')
  .map(s => s.trim())
  .filter(name => new RegExp('^(?:var|function|class|const) ' + name + '[ (={]', 'm').test(controls));

const entrySource = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Modal, Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { styles } from './src/client/styles.ts';
import { SelectMenu } from './src/client/ui/SelectMenu.tsx';
import { HelpTip } from './src/client/ui/HelpTip.tsx';
import { Collapsible } from './src/client/ui/Collapsible.tsx';
import { NoticeBar } from './src/client/ui/NoticeBar.tsx';
import { EditorFooter, useDirtyGuard } from './src/client/ui/EditorFooter.tsx';
import { LoadingSkeleton } from './src/client/ui/LoadingSkeleton.tsx';
import { ResourceChoice } from './src/client/resources/ResourceChoice.tsx';

function Counter() {
  const [n, setN] = useState(0);
  return <button type="button" data-counter onClick={() => setN(v => v + 1)}>count:{n}</button>;
}

function App() {
  const [simple, setSimple] = useState('b');
  const [longVal, setLongVal] = useState('opt-1');
  const [open, setOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [closed, setClosed] = useState(false);
  const [showChoice, setShowChoice] = useState(false);
  const { guard, dialog } = useDirtyGuard(dirty, false);
  const longOptions = Array.from({ length: 12 }, (_, i) => ({ value: 'opt-' + (i + 1), label: '条目选项 ' + (i + 1) }));
  return (
    <Modal open title="组件验证" closeLabel="关闭" className="airp-modal airp-modal-md" contentClassName="airp-modal-content" onClose={() => guard(() => setClosed(true))}
      footer={<EditorFooter status={dirty ? 'dirty' : 'saved'} canSave={dirty} onSave={() => setDirty(false)} onCancel={() => guard(() => setClosed(true))} />}>
      <div style={{ maxHeight: '140px', overflow: 'hidden' }}>
        <SelectMenu ariaLabel="普通选择" value={simple} options={[{ value: 'a', label: '甲' }, { value: 'b', label: '乙' }, { value: 'c', label: '丙' }]} onChange={setSimple} />
        <SelectMenu ariaLabel="搜索选择" searchable value={longVal} options={longOptions} onChange={setLongVal} />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span>帮助示例</span>
        <HelpTip label="帮助示例说明">这是按需展开的帮助说明内容。</HelpTip>
      </div>
      <Button onClick={() => setOpen(v => !v)}>{open ? '收起区域' : '展开区域'}</Button>
      <Collapsible open={open} keepMounted>
        <Counter />
      </Collapsible>
      <NoticeBar tone="error" message="示例错误" detail="raw stack detail" />
      <LoadingSkeleton variant="list" rows={2} label="骨架加载" />
      <Button onClick={() => setDirty(true)}>标记已修改</Button>
      <Button onClick={() => setShowChoice(true)}>打开资源选择</Button>
      <span data-probe>{simple}|{longVal}|{String(dirty)}|{String(closed)}</span>
      {showChoice && (
        <ResourceChoice
          title="切换全局预设"
          mode="single"
          options={[{ id: 'p1', kind: 'preset', name: '预设一', revision: 1, contentHash: 'h', hasImage: false }]}
          query=""
          onQueryChange={() => {}}
          busy={false}
          error=""
          onClearError={() => {}}
          onRetry={() => {}}
          onClose={() => setShowChoice(false)}
          value="p1"
          onSelect={async () => {}}
        />
      )}
      {dialog}
    </Modal>
  );
}

const tag = document.createElement('style');
tag.textContent = styles;
document.head.append(tag);
createRoot(document.getElementById('root')!).render(<App />);
`;

const bundle = await build({
  stdin: { contents: entrySource, loader: 'tsx', resolveDir: root },
  bundle: true,
  write: false,
  outdir: output,
  format: 'esm',
  platform: 'browser',
  jsx: 'automatic',
  nodePaths: [root + '/node_modules'],
  loader: { '.css': 'local-css' },
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [
    {
      name: 'installed-native-controls',
      setup(b) {
        b.onLoad({ filter: /dsh-client-ui-primitives\/lib\/index\.js$/ }, () => ({
          contents: controls + '\nexport {' + allExports.join(',') + '};',
          loader: 'js',
          resolveDir: root + '/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib',
        }));
      },
    },
  ],
});

const app = bundle.outputFiles.find(f => f.path.endsWith('.js')).text;
const css = bundle.outputFiles.find(f => f.path.endsWith('.css')).text;
const tokens = `:root{color-scheme:light;--dsw-alias-label-primary:#202020;--dsw-alias-label-secondary:#666;--dsw-alias-label-tertiary:#999;--dsw-alias-bg-layer-1:#fff;--dsw-alias-bg-layer-2:#fafafa;--dsw-alias-bg-layer-3:#fff;--dsw-alias-bg-module-platform:#f1f1f1;--dsw-alias-bg-skeleton:#eaeaea;--dsw-alias-border-l2:#ececec;--dsw-alias-border-l3:#dedede;--dsw-alias-border-l4:#ccc;--dsw-alias-state-business-primary:#4d6bfe;--dsw-alias-state-error-primary:#c33;--dsw-alias-state-warn-primary:#d97706;--dsw-alias-state-success-primary:#16a34a;--dsw-alias-button-primary-fill:#4d6bfe;--dsw-alias-button-primary-text:#fff;--dsw-alias-label-primary-foreground:#fff;--dsw-alias-interactive-bg-hover:#f1f1f1;--dsw-alias-bg-mask-1:#0004;--dsw-radius-xs:4px;--dsw-radius-sm:6px;--dsw-radius-md:8px;--dsw-radius-lg:12px;--dsw-radius-xl:16px;--dsw-radius-panel:16px;--dsw-focus-ring-width:2px;--dsw-focus-ring-color:#4d6bfe;--dsw-elevation-prominent:0 16px 60px #0003;--dsw-menu-surface-fill:#fff;--dsw-mask-blur:blur(4px)}*{box-sizing:border-box}body{margin:0;font:14px/22px system-ui,sans-serif;background:#fafafa;color:#202020}`;
const server = createServer((req, res) => {
  if (req.url === '/app.js') {
    res.setHeader('Content-Type', 'text/javascript');
    res.end(app);
    return;
  }
  if (req.url === '/app.css') {
    res.setHeader('Content-Type', 'text/css');
    res.end(css);
    return;
  }
  res.setHeader('Content-Type', 'text/html');
  res.end(`<!doctype html><html lang="zh"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><style>${tokens}</style><div id="root"></div><script type="module" src="/app.js"></script></html>`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('http://127.0.0.1:' + server.address().port);

  // 1. Simple SelectMenu inside overflow-hidden container opens via portal and selects value.
  const simpleBtn = page.getByRole('combobox', { name: '普通选择' });
  await simpleBtn.click();
  await page.getByRole('menuitem', { name: '丙' }).click();
  assert.match(await page.locator('[data-probe]').textContent(), /^c\|/);

  // 2. Searchable SelectMenu filters and selects, and Escape restores focus.
  const searchBtn = page.getByRole('combobox', { name: '搜索选择' });
  await searchBtn.click();
  const surface = page.locator('.airp-select-surface');
  await surface.waitFor();
  assert.equal(await surface.getAttribute('data-airp'), '', 'portaled SelectMenu carries data-airp for root tokens');
  const filter = page.getByRole('searchbox');
  await filter.focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest('.airp-select-surface'))), true, 'Tab inside searchable SelectMenu within Modal stays inside dropdown');
  await filter.fill('11');
  await page.getByRole('menuitem', { name: '条目选项 11' }).click();
  assert.match(await page.locator('[data-probe]').textContent(), /^c\|opt-11\|/);

  await searchBtn.click();
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), '搜索选择');

  // 3. HelpTip toggles smoothly.
  const helpBtn = page.getByRole('button', { name: '帮助示例说明' });
  assert.equal(await helpBtn.getAttribute('aria-expanded'), 'false');
  await helpBtn.click();
  assert.equal(await helpBtn.getAttribute('aria-expanded'), 'true');
  await page.getByText('这是按需展开的帮助说明内容。').waitFor();

  // 4. Collapsible keepMounted marks inert when closed and retains internal state across collapse.
  assert.equal(await page.locator('.airp-collapsible[data-open="false"] > .airp-collapsible-inner').evaluate(el => el.inert), true);
  await page.getByRole('button', { name: '展开区域' }).click();
  await page.locator('[data-counter]').click();
  assert.equal(await page.locator('[data-counter]').textContent(), 'count:1');
  await page.getByRole('button', { name: '收起区域' }).click();
  assert.equal(await page.locator('.airp-collapsible[data-open="false"] > .airp-collapsible-inner').evaluate(el => el.inert), true);
  await page.getByRole('button', { name: '展开区域' }).click();
  assert.equal(await page.locator('[data-counter]').textContent(), 'count:1');

  // 5. EditorFooter disabled when pristine; useDirtyGuard confirms discard and preserves state on cancel.
  assert.equal(await page.getByRole('button', { name: '保存', exact: true }).isDisabled(), true);
  await page.getByRole('button', { name: '标记已修改' }).click();
  assert.equal(await page.getByRole('button', { name: '保存', exact: true }).isDisabled(), false);
  await page.getByRole('button', { name: '取消', exact: true }).click();
  const confirmModal = page.getByRole('dialog', { name: '放弃未保存的修改' });
  await confirmModal.waitFor();
  await confirmModal.getByRole('button', { name: '取消' }).click();
  assert.match(await page.locator('[data-probe]').textContent(), /\|true\|false$/);
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await confirmModal.getByRole('button', { name: '放弃修改' }).click();
  assert.match(await page.locator('[data-probe]').textContent(), /\|true\|true$/);

  // 6. ResourceChoice places retry button in Modal footer so body has no direct > button (prevents mobile-nav :has() collision).
  await page.getByRole('button', { name: '打开资源选择' }).click();
  const choiceDialog = page.getByRole('dialog', { name: '切换全局预设' });
  await choiceDialog.waitFor();
  assert.equal(
    await choiceDialog.evaluate(el => el.matches('[aria-modal="true"]:has(> :first-child > :last-child > button):not(:has([role="navigation"]))')),
    false,
    'ResourceChoice must not place direct <button> children in Modal body',
  );
  await choiceDialog.getByRole('button', { name: '重新加载' }).waitFor();
  await choiceDialog.getByRole('button', { name: '关闭' }).click();

  assert.deepEqual(errors, []);
  console.log('UI primitives browser checks passed: SelectMenu (portal + searchable), HelpTip, Collapsible keepMounted+inert, NoticeBar, LoadingSkeleton, EditorFooter + useDirtyGuard.');
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
  await rm(output, { recursive: true, force: true });
}

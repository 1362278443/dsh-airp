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
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives';
import { PageTabs } from './src/client/ui/PageLayout.tsx';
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
  const [transientOpen, setTransientOpen] = useState(false);
  const [tab, setTab] = useState('first');
  const [showBooks, setShowBooks] = useState(false);
  const [linked, setLinked] = useState(true);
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
      <Button data-transient-toggle onClick={() => setTransientOpen(v => !v)}>切换临时区域</Button>
      <Collapsible open={transientOpen} className="transient-region">
        <div style={{ height: 120 }}><input aria-label="临时输入" defaultValue="初值" /></div>
      </Collapsible>
      <PageTabs value={tab} onChange={setTab} label="示例标签" items={[{value:'first',label:'第一页'},{value:'second',label:'第二页'}]}>
        <p>{tab === 'first' ? '第一页内容' : '第二页内容'}</p>
      </PageTabs>
      <NoticeBar tone="error" message="示例错误" detail="raw stack detail" />
      <LoadingSkeleton variant="list" rows={2} label="骨架加载" />
      <Button onClick={() => setDirty(true)}>标记已修改</Button>
      <Button onClick={() => setShowChoice(true)}>打开资源选择</Button>
      <Button onClick={() => setShowBooks(true)}>打开世界书选择</Button>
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
      {showBooks && (
        <ResourceChoice
          title="选择世界书"
          mode="multi"
          options={[{ id: 'w1', kind: 'worldbook', name: '世界书一', revision: 1, contentHash: 'h', hasImage: false }]}
          query=""
          onQueryChange={() => {}}
          busy={false}
          error=""
          onClearError={() => {}}
          onClose={() => setShowBooks(false)}
          values={new Set(linked ? ['w1'] : [])}
          worldbooks={[{ id: 'w1', name: '世界书一', sources: linked ? ['session', 'global'] : ['global'] }]}
          onToggle={async (_id, on) => setLinked(on)}
        />
      )}
      {dialog}
    </Modal>
  );
}

const tag = document.createElement('style');
tag.textContent = ':root { --ds-transition-duration: 160ms; --ds-ease-in-out: ease-in-out; }' + styles;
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
  assert.equal(await surface.evaluate(el => getComputedStyle(el).animationName), 'none', 'the glass surface leaves motion to native menu contents');
  assert.equal(await surface.getAttribute('data-menu-phase'), null, 'searchable pickers use the ordinary native menu, not the context menu fade');
  const filter = page.getByRole('searchbox');
  await filter.focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest('.airp-select-surface'))), true, 'Tab inside searchable SelectMenu within Modal stays inside dropdown');
  await filter.fill('11');
  const menuClosed = await page.getByRole('menuitem', { name: '条目选项 11' }).evaluate(async option => {
    const menu = option.closest('[role="menu"]');
    option.click();
    await Promise.resolve();
    return !menu.isConnected;
  });
  assert.match(await page.locator('[data-probe]').textContent(), /^c\|opt-11\|/);
  assert.equal(menuClosed, true, 'selecting an option removes the popup in the same update');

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
  const counterRegion = page.locator('.airp-collapsible').filter({ has: page.locator('[data-counter]') });
  assert.equal(await counterRegion.locator('.airp-collapsible-inner').evaluate(el => el.inert), true);
  await page.getByRole('button', { name: '展开区域' }).click();
  await page.locator('[data-counter]').click();
  assert.equal(await page.locator('[data-counter]').textContent(), 'count:1');
  await page.getByRole('button', { name: '收起区域' }).click();
  assert.equal(await counterRegion.locator('.airp-collapsible-inner').evaluate(el => el.inert), true);
  await page.getByRole('button', { name: '展开区域' }).click();
  assert.equal(await page.locator('[data-counter]').textContent(), 'count:1');


  const noticeDetails = page.getByRole('button', { name: '查看详情', exact: true });
  await noticeDetails.click();
  await page.getByText('raw stack detail', { exact: true }).waitFor();
  const noticeExit = await noticeDetails.evaluate(async header => {
    header.click();
    await new Promise(requestAnimationFrame);
    const detail = header.closest('.airp-notice-bar-detail').querySelector('.airp-collapsible-inner');
    return { inert: detail.inert, retained: detail.textContent.includes('raw stack detail') };
  });
  assert.equal(noticeExit.inert, true, 'collapsed notice details immediately leave the focus order');
  assert.equal(noticeExit.retained, true, 'notice details remain available for the closing transition');
  await noticeDetails.click();
  await page.getByText('raw stack detail', { exact: true }).waitFor();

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
  assert.notEqual(await choiceDialog.evaluate(el => getComputedStyle(el).animationName), 'none', 'dialogs keep the native opening fade');
  assert.equal(await choiceDialog.evaluate(el => getComputedStyle(el).animationDuration), '0.16s');
  assert.equal(
    await choiceDialog.evaluate(el => el.matches('[aria-modal="true"]:has(> :first-child > :last-child > button):not(:has([role="navigation"]))')),
    false,
    'ResourceChoice must not place direct <button> children in Modal body',
  );
  await choiceDialog.getByRole('button', { name: '重新加载' }).waitFor();
  const modalExit = await choiceDialog.evaluate(async dialog => {
    const overlay = dialog.parentElement;
    dialog.querySelector('button[aria-label="关闭"]').click();
    await Promise.resolve();
    return { dialog: dialog.isConnected, overlay: overlay.isConnected };
  });
  assert.deepEqual(modalExit, { dialog: false, overlay: false }, 'closing removes the dialog and its click-blocking overlay in the same update');
  assert.equal(await page.getByRole('button', { name: '打开资源选择' }).evaluate(el => el === document.activeElement), true, 'native close restores focus to the trigger');

  await page.getByRole('button', { name: '打开世界书选择' }).click();
  const bookDialog = page.getByRole('dialog', { name: '选择世界书' });
  const inheritance = bookDialog.getByRole('button', { name: '继承来源', exact: true });
  await inheritance.click();
  const inheritedDetail = bookDialog.getByText('取消本局附加后，仍由全局纳入。', { exact: true });
  await inheritedDetail.waitFor();
  await bookDialog.getByRole('checkbox', { name: '本局附加：世界书一', exact: true }).uncheck();
  assert.equal(await inheritedDetail.isVisible(), true, 'inherited resources remain included after removing the session association');
  assert.equal(await inheritance.getAttribute('aria-expanded'), 'true');
  await inheritance.click();
  assert.equal(await bookDialog.locator('.airp-collapsible-inner').evaluate(el => el.inert), true);
  await inheritance.click();
  await inheritedDetail.waitFor();
  await bookDialog.getByRole('button', { name: '关闭', exact: true }).click();
  await bookDialog.waitFor({ state: 'detached' });

  await searchBtn.press('Enter');
  await surface.waitFor();
  if (process.env.AIRP_UI_SCREENSHOT) await page.screenshot({ path: process.env.AIRP_UI_SCREENSHOT });
  await page.keyboard.press('Escape');
  await surface.waitFor({ state: 'detached' });
  // Default unmounting preserves geometry during exit, and a reversed close preserves the input.
  const transient = page.locator('.transient-region');
  const toggleTransient = page.getByRole('button', { name: '切换临时区域' });
  await toggleTransient.click();
  await page.waitForFunction(() => document.querySelector('.transient-region').getBoundingClientRect().height >= 119);
  await page.getByRole('textbox', { name: '临时输入' }).fill('保留输入');
  const closing = await toggleTransient.evaluate(async button => {
    button.click();
    await Promise.resolve();
    const region = document.querySelector('.transient-region');
    region.getBoundingClientRect();
    const transition = region.getAnimations().find(animation => animation.transitionProperty === 'grid-template-rows');
    if (transition) transition.currentTime = Number(transition.effect.getTiming().duration) / 2;
    region.getBoundingClientRect();
    const sample = { height: region.getBoundingClientRect().height, transitioning: !!transition,
      inert: region.firstElementChild.inert, retained: !!region.querySelector('input') };
    button.click();
    await Promise.resolve();
    return sample;
  });
  assert.ok(closing.transitioning && closing.height > 0 && closing.height < 120,
    'collapse must interpolate its retained geometry: ' + JSON.stringify(closing));
  assert.equal(closing.inert, true);
  assert.equal(closing.retained, true);
  assert.equal(await page.getByRole('textbox', { name: '临时输入' }).inputValue(), '保留输入', 'reversing exit keeps the mounted input');
  await toggleTransient.click();
  await transient.locator('input').waitFor({ state: 'detached' });
  assert.equal(await transient.evaluate(el => el.getBoundingClientRect().height), 0);
  await page.getByRole('tab', { name: '第二页', exact: true }).click();
  await page.getByRole('tabpanel').filter({ hasText: '第二页内容' }).waitFor();
  assert.equal(await page.getByText('第一页内容', { exact: true }).count(), 0, 'switching panels shows only the active content');
  assert.equal(await page.getByRole('tabpanel').evaluate(el => getComputedStyle(el).animationName), 'none', 'tab switches do not start another fade');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const reducedClose = await toggleTransient.evaluate(async button => {
    button.click();
    await new Promise(requestAnimationFrame);
    button.click();
    await new Promise(requestAnimationFrame);
    return !!document.querySelector('.transient-region input');
  });
  assert.equal(reducedClose, false, 'reduced motion removes closed content without a visual wait');
  assert.equal(await page.locator('.airp-skeleton-block').first().evaluate(el => getComputedStyle(el, '::after').content), 'none');
  await page.getByRole('tab', { name: '第一页', exact: true }).click();
  assert.equal(await page.getByRole('tabpanel').filter({ hasText: '第一页内容' }).evaluate(el => getComputedStyle(el).animationName), 'none');
  await page.getByRole('button', { name: '打开资源选择' }).click();
  const reducedDialog = page.getByRole('dialog', { name: '切换全局预设' });
  await reducedDialog.getByRole('button', { name: '关闭', exact: true }).click();
  assert.equal(await page.locator('.airp-modal[aria-label="切换全局预设"]').count(), 0, 'reduced motion closes dialogs immediately');

  assert.deepEqual(errors, []);
  console.log('UI motion checks passed: native modal entry and immediate close, instant menus and tabs, keyboard focus, disclosure state, and reduced motion.');
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
  await rm(output, { recursive: true, force: true });
}

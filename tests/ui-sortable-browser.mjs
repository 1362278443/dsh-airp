import { build } from 'esbuild';
import { chromium } from '@playwright/test';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';

const root = process.cwd();
const output = await mkdtemp(join(tmpdir(), 'airp-ui-sortable-'));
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
import { styles } from './src/client/styles.ts';
import { SortableList, DragHandle } from './src/client/ui/SortableList.tsx';

function App() {
  const [items, setItems] = useState(['A', 'B', 'C', 'D']);
  const [longItems, setLongItems] = useState(() => Array.from({ length: 32 }, (_, index) => 'long-' + index));
  const [disabled, setDisabled] = useState(false);
  const [mounted, setMounted] = useState(true);
  const [moves, setMoves] = useState<string[]>([]);
  const reorder = (from: number, to: number) => {
    setMoves(prev => [...prev, from + '->' + to]);
    setItems(prev => {
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  };
  return (
    <div data-airp style={{ padding: 24, maxWidth: 420 }}>
      <button type="button" onClick={() => setDisabled(v => !v)}>{disabled ? 'enable' : 'disable'}</button>
      <button type="button" onClick={() => setMounted(v => !v)}>{mounted ? 'hide list' : 'show list'}</button>
      {mounted && <SortableList rowKeys={items} resetKey="list" disabled={disabled} onReorder={reorder}>
        {items.map(key => (
          <div key={key} data-row-key={key} className="airp-sortable-item" style={{ display: 'flex', alignItems: 'center', gap: 10, height: 48, padding: '0 12px', marginBottom: 8, border: '0.5px solid #ddd', borderRadius: 8, background: '#fff' }}>
            <DragHandle rowKey={key} disabled={disabled} label={'拖动 ' + key} />
            <span>Item {key}</span>
          </div>
        ))}
      </SortableList>}
      <div data-order>{items.join(',')}</div>
      <div data-moves>{moves.join(';')}</div>
      <div data-long-scroll style={{ height: 200, overflowY: 'auto', marginTop: 20 }}>
        <SortableList rowKeys={longItems} resetKey="long-list" disabled={disabled} onReorder={(from, to) => setLongItems(prev => {
          const next = [...prev];
          const [moved] = next.splice(from, 1);
          next.splice(to, 0, moved);
          return next;
        })}>
          {longItems.map(key => (
            <div key={key} data-row-key={key} style={{ display: 'flex', alignItems: 'center', height: 48, marginBottom: 8 }}>
              <DragHandle rowKey={key} label={'拖动 ' + key} />
              <span>{key}</span>
            </div>
          ))}
        </SortableList>
      </div>
      <div data-long-order>{longItems.join(',')}</div>
    </div>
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
const tokens = `:root{--dsw-alias-label-primary:#202020;--dsw-alias-label-tertiary:#888;--dsw-alias-bg-layer-1:#fff;--dsw-alias-border-l3:#ddd;--dsw-alias-state-business-primary:#4d6bfe;--dsw-radius-md:8px;--dsw-elevation-prominent:0 12px 32px #0002}*{box-sizing:border-box}body{margin:0;font:14px/22px system-ui,sans-serif;background:#fafafa}`;
const server = createServer((req, res) => {
  if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(app); return; }
  if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); return; }
  res.setHeader('Content-Type', 'text/html');
  res.end(`<!doctype html><html lang="zh"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><style>${tokens}</style><div id="root"></div><script type="module" src="/app.js"></script></html>`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('http://127.0.0.1:' + server.address().port);

  const waitForDragCleanup = async () => {
    await page.locator('.airp-drag-ghost').waitFor({ state: 'detached' });
    await page.locator('.airp-drop-line').waitFor({ state: 'detached' });
    assert.equal(await page.locator('[data-dragging="true"]').count(), 0);
    assert.equal(await page.locator('html.airp-dragging-active').count(), 0);
  };

  const handleA = page.getByRole('button', { name: '拖动 A' });
  const rowC = page.locator('[data-row-key="C"]');
  const aBox = await handleA.boundingBox();
  const cBox = await rowC.boundingBox();

  // 1. Small tap (<4px) does NOT trigger drag or reorder.
  await page.mouse.move(aBox.x + aBox.width / 2, aBox.y + aBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(aBox.x + aBox.width / 2, aBox.y + aBox.height / 2 + 2);
  assert.equal(await page.locator('.airp-drag-ghost').count(), 0);
  await page.mouse.up();
  assert.equal(await page.locator('[data-order]').textContent(), 'A,B,C,D');

  // 2. Drag A below C shows ghost + drop-line + source dragging attr, then reorders cleanly.
  await handleA.focus();
  await page.mouse.move(aBox.x + aBox.width / 2, aBox.y + aBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(aBox.x + aBox.width / 2, cBox.y + cBox.height - 4, { steps: 8 });
  await page.locator('.airp-drag-ghost').waitFor();
  await page.locator('.airp-drop-line').waitFor();
  assert.equal(await page.locator('.airp-drag-ghost').getAttribute('data-airp'), '', 'drag ghost carries data-airp');
  assert.equal(await page.locator('.airp-drop-line').getAttribute('data-airp'), '', 'drop line carries data-airp');
  assert.equal(await page.locator('[data-row-key="A"]').getAttribute('data-dragging'), 'true');
  assert.equal(await page.locator('.airp-drag-ghost').evaluate(el => el.inert), true, 'the preview cannot receive focus or interaction');
  await page.waitForFunction(() => {
    const line = document.querySelector('.airp-drop-line')?.getBoundingClientRect();
    const row = document.querySelector('[data-row-key="C"]')?.getBoundingClientRect();
    return line && row && Math.abs(line.left - row.left) < 1 && Math.abs(line.top - (row.bottom - 1)) < 1;
  });
  await page.mouse.up();
  assert.equal(await page.locator('.airp-drop-line').count(), 0);
  assert.equal(await page.locator('[data-row-key="A"]').getAttribute('data-dragging'), null);
  await waitForDragCleanup();
  assert.equal(await page.locator('[data-order]').textContent(), 'B,C,A,D');
  assert.equal(await handleA.evaluate(el => document.activeElement === el), true, 'reordering preserves the focused handle');

  // 2b. Pressing Escape while dragging cancels drag AND stops propagation so parent modals stay open.
  const dHandle = page.getByRole('button', { name: '拖动 D' });
  const dHandleBox = await dHandle.boundingBox();
  const topBox = await page.locator('[data-row-key="B"]').boundingBox();
  await page.evaluate(() => { window.__escLeaked = false; window.addEventListener('keydown', e => { if (e.key === 'Escape') window.__escLeaked = true; }); });
  await page.mouse.move(dHandleBox.x + dHandleBox.width / 2, dHandleBox.y + dHandleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(dHandleBox.x + dHandleBox.width / 2, topBox.y + 4, { steps: 6 });
  await page.locator('.airp-drag-ghost').waitFor();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.equal(await page.locator('.airp-drag-ghost').count(), 0);
  assert.equal(await page.evaluate(() => window.__escLeaked), false, 'Escape canceling drag must not leak to parent modal');
  assert.equal(await page.locator('[data-order]').textContent(), 'B,C,A,D');

  // 3. Window blur during drag cancels cleanly without leaving ghost/drop-line or reordering.
  const bHandle = page.getByRole('button', { name: '拖动 B' });
  const bBox = await bHandle.boundingBox();
  const dBox = await page.locator('[data-row-key="D"]').boundingBox();
  await page.mouse.move(bBox.x + bBox.width / 2, bBox.y + bBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(bBox.x + bBox.width / 2, dBox.y + dBox.height - 4, { steps: 6 });
  await page.locator('.airp-drag-ghost').waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.mouse.up();
  assert.equal(await page.locator('.airp-drag-ghost').count(), 0);
  assert.equal(await page.locator('.airp-drop-line').count(), 0);
  assert.equal(await page.locator('[data-order]').textContent(), 'B,C,A,D');

  // 4. Keyboard Space/ArrowDown on handle does NOT start keyboard-reorder mode.
  await bHandle.focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('.airp-drop-line').count(), 0);
  assert.equal(await page.locator('[data-order]').textContent(), 'B,C,A,D');

  // 5. Disabled state blocks drag.
  await page.getByRole('button', { name: 'disable' }).click();
  assert.equal(await bHandle.isDisabled(), true);

  await page.mouse.move(bBox.x + bBox.width / 2, bBox.y + bBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(bBox.x + bBox.width / 2, dBox.y + dBox.height - 4, { steps: 6 });
  await page.mouse.up();
  await waitForDragCleanup();
  assert.equal(await page.locator('[data-order]').textContent(), 'B,C,A,D');
  await page.getByRole('button', { name: 'enable', exact: true }).click();

  // 6. Auto-scroll runs while the pointer is stationary, then drops at the
  // current scrolled geometry rather than stale coordinates from pointermove.
  const longHandle = page.getByRole('button', { name: '拖动 long-0', exact: true });
  await longHandle.scrollIntoViewIfNeeded();
  const longHandleBox = await longHandle.boundingBox();
  const scrollBox = await page.locator('[data-long-scroll]').boundingBox();
  const dragX = longHandleBox.x + longHandleBox.width / 2;
  await page.mouse.move(dragX, longHandleBox.y + longHandleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(dragX, scrollBox.y + scrollBox.height - 8, { steps: 5 });
  await page.waitForFunction(() => document.querySelector('[data-long-scroll]').scrollTop > 280);
  await page.mouse.move(dragX, scrollBox.y + scrollBox.height / 2);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const landing = await page.locator('[data-long-scroll]').evaluate(el => {
    const bounds = el.getBoundingClientRect();
    const center = bounds.top + bounds.height / 2;
    const row = [...el.querySelectorAll('[data-row-key]')].find(row => row.getBoundingClientRect().bottom > center);
    const box = row.getBoundingClientRect();
    return { index: Number(row.dataset.rowKey.slice(5)), y: box.top + box.height * 0.75 };
  });
  await page.mouse.move(dragX, landing.y);
  await page.mouse.up();
  await waitForDragCleanup();
  const expectedLongOrder = Array.from({ length: 32 }, (_, index) => 'long-' + index);
  expectedLongOrder.splice(0, 1);
  expectedLongOrder.splice(landing.index, 0, 'long-0');
  assert.equal(await page.locator('[data-long-order]').textContent(), expectedLongOrder.join(','));

  // 7. Pointer cancellation releases capture and never commits a reorder.
  await bHandle.scrollIntoViewIfNeeded();
  const cancelBox = await bHandle.boundingBox();
  const cancelTarget = await page.locator('[data-row-key="D"]').boundingBox();
  await page.evaluate(() => window.addEventListener('pointerdown', event => { window.__dragPointerId = event.pointerId; }, { once: true }));
  await page.mouse.move(cancelBox.x + cancelBox.width / 2, cancelBox.y + cancelBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(cancelBox.x + cancelBox.width / 2, cancelTarget.y + cancelTarget.height - 4, { steps: 5 });
  await page.locator('.airp-drag-ghost').waitFor();
  await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: window.__dragPointerId })));
  await page.mouse.up();
  await waitForDragCleanup();
  assert.equal(await bHandle.evaluate(el => el.hasPointerCapture(window.__dragPointerId)), false);
  assert.equal(await page.locator('[data-order]').textContent(), 'B,C,A,D');

  // 8. Reduced motion drops immediately, including a final move and release
  // that need not have a rendering frame between them.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const rapidBox = await dHandle.boundingBox();
  const rapidTarget = await page.locator('[data-row-key="B"]').boundingBox();
  await page.mouse.move(rapidBox.x + rapidBox.width / 2, rapidBox.y + rapidBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(rapidBox.x + rapidBox.width / 2, rapidTarget.y + 4);
  await page.mouse.up();
  assert.equal(await page.locator('.airp-drag-ghost').count(), 0);
  await waitForDragCleanup();
  assert.equal(await page.locator('[data-order]').textContent(), 'D,B,C,A');
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  // 9. Unmounting a dragging list removes its frame, capture and overlays.
  const unmountBox = await dHandle.boundingBox();
  const unmountTarget = await page.locator('[data-row-key="A"]').boundingBox();
  await page.mouse.move(unmountBox.x + unmountBox.width / 2, unmountBox.y + unmountBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(unmountBox.x + unmountBox.width / 2, unmountTarget.y + unmountTarget.height - 4, { steps: 5 });
  await page.locator('.airp-drag-ghost').waitFor();
  await page.getByRole('button', { name: 'hide list', exact: true }).evaluate(el => el.click());
  await page.mouse.up();
  await waitForDragCleanup();
  assert.equal(await page.locator('[data-order]').textContent(), 'D,B,C,A');

  // 10. Unmounting during the drop return also removes the inert preview.
  await page.getByRole('button', { name: 'show list', exact: true }).click();
  const dropHandle = page.getByRole('button', { name: '拖动 A' });
  const dropHandleBox = await dropHandle.boundingBox();
  const dropTargetBox = await page.locator('[data-row-key="D"]').boundingBox();
  await page.mouse.move(dropHandleBox.x + dropHandleBox.width / 2, dropHandleBox.y + dropHandleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(dropHandleBox.x + dropHandleBox.width / 2, dropTargetBox.y + 4, { steps: 5 });
  await page.locator('.airp-drag-ghost').waitFor();
  await page.mouse.up();
  await page.getByRole('button', { name: 'hide list', exact: true }).evaluate(el => el.click());
  await waitForDragCleanup();
  assert.equal(await page.locator('[data-order]').textContent(), 'A,D,B,C');
  assert.deepEqual(errors, []);
  console.log('SortableList browser checks passed: tap threshold, inert preview and line position, reorder, Escape/blur/pointercancel/unmount cleanup, auto-scroll landing, pointer-only input, disabled guard, reduced motion.');
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
  await rm(output, { recursive: true, force: true });
}

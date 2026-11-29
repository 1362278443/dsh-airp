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
  const [disabled, setDisabled] = useState(false);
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
      <SortableList rowKeys={items} resetKey="list" disabled={disabled} onReorder={reorder}>
        {items.map(key => (
          <div key={key} data-row-key={key} className="airp-sortable-item" style={{ display: 'flex', alignItems: 'center', gap: 10, height: 48, padding: '0 12px', marginBottom: 8, border: '0.5px solid #ddd', borderRadius: 8, background: '#fff' }}>
            <DragHandle rowKey={key} disabled={disabled} label={'拖动 ' + key} />
            <span>Item {key}</span>
          </div>
        ))}
      </SortableList>
      <div data-order>{items.join(',')}</div>
      <div data-moves>{moves.join(';')}</div>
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
  await page.mouse.move(aBox.x + aBox.width / 2, aBox.y + aBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(aBox.x + aBox.width / 2, cBox.y + cBox.height - 4, { steps: 8 });
  await page.locator('.airp-drag-ghost').waitFor();
  await page.locator('.airp-drop-line').waitFor();
  assert.equal(await page.locator('.airp-drag-ghost').getAttribute('data-airp'), '', 'drag ghost carries data-airp');
  assert.equal(await page.locator('.airp-drop-line').getAttribute('data-airp'), '', 'drop line carries data-airp');
  assert.equal(await page.locator('[data-row-key="A"]').getAttribute('data-dragging'), 'true');
  await page.mouse.up();
  assert.equal(await page.locator('.airp-drag-ghost').count(), 0);
  assert.equal(await page.locator('.airp-drop-line').count(), 0);
  assert.equal(await page.locator('[data-order]').textContent(), 'B,C,A,D');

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

  assert.deepEqual(errors, []);
  console.log('SortableList browser checks passed: tap threshold, ghost+drop-line reorder, blur cleanup, pointer-only (no keyboard mode), disabled guard.');
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
  await rm(output, { recursive: true, force: true });
}

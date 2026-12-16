import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { primitivesFixture } from './helpers/primitives-browser.mjs';

const bundle = await build({
  entryPoints: ['tests/fixtures/image-client-browser.tsx'],
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  jsx: 'automatic',
  outfile: 'image-client.js',
  define: { __AIRP_FRAME_LIBRARIES__: '""' },
  loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl', '.svg': 'dataurl', '.png': 'dataurl' },
  plugins: [primitivesFixture(), {
    name: 'native-css-modules',
    setup(builder) {
      builder.onLoad({ filter: /\.module\.css$/ }, async args => ({
        loader: 'local-css',
        contents: await readFile(args.path, 'utf8'),
        resolveDir: dirname(args.path),
      }));
    },
  }],
});

const server = createServer((request, response) => {
  if (request.url === '/app.js') {
    response.setHeader('Content-Type', 'application/javascript');
    response.end(bundle.outputFiles.find(file => file.path.endsWith('.js')).text);
  } else if (request.url === '/app.css') {
    response.setHeader('Content-Type', 'text/css');
    response.end(bundle.outputFiles.find(file => file.path.endsWith('.css'))?.text ?? '');
  } else if (request.url?.startsWith('/api/')) {
    response.writeHead(503);
    response.end();
  } else {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(
      '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body style="margin:0"><main id="root"></main><script src="/app.js"></script></body></html>',
    );
  }
});
const listening = Promise.withResolvers();
server.listen(0, '127.0.0.1', listening.resolve);
await listening.promise;

async function selectMenuOption(page, scope, ariaLabel, optionLabel, optionLabels = []) {
  await scope.getByRole('combobox', { name: ariaLabel, exact: true }).click();
  const menu = page.locator('[role="menu"], .airp-select-surface').last();
  await menu.waitFor({ state: 'visible' });
  for (const label of optionLabels) {
    await expect(menu.getByText(label, { exact: true }).first()).toBeVisible();
  }
  if (ariaLabel === '生图后端') {
    await expect(menu.getByText('OpenAI', { exact: true })).toHaveCount(0);
    await expect(menu.getByText('Gemini', { exact: true })).toHaveCount(0);
  }
  await menu.getByText(optionLabel, { exact: true }).first().click();
}

async function assertNoClipping(card) {
  await card.scrollIntoViewIfNeeded();
  const controls = card.locator('input, .airp-select-trigger');
  for (const control of await controls.all()) {
    await control.scrollIntoViewIfNeeded();
    await expect(control).toBeVisible();
    await expect(control).toBeInViewport({ ratio: 1 });
  }
  const issues = await card.evaluate(root => {
    const problems = [];
    const cardRect = root.getBoundingClientRect();
    for (const control of root.querySelectorAll('input, .airp-select-trigger')) {
      const rect = control.getBoundingClientRect();
      const style = getComputedStyle(control);
      const lineHeight = parseFloat(style.lineHeight) || 20;
      const innerHeight = control.clientHeight - (parseFloat(style.paddingTop) || 0) - (parseFloat(style.paddingBottom) || 0);
      if (innerHeight + 1 < lineHeight) problems.push(`Vertical text clipping: ${control.outerHTML}`);
      if (rect.left < cardRect.left - 1 || rect.right > cardRect.right + 1) {
        problems.push(`Horizontal control clipping: ${control.outerHTML}`);
      }
    }
    return problems;
  });
  assert.deepEqual(issues, []);
}

async function readServiceStyles(card) {
  return card.evaluate(root => {
    const fields = {
      heading: ['h4', ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'color']],
      box: ['.airp-studio-section-box', ['padding', 'borderRadius', 'borderTopWidth', 'backgroundColor']],
      label: ['.airp-studio-label', ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'color']],
      input: ['input', ['fontFamily', 'fontSize', 'lineHeight', 'height']],
      action: ['.airp-studio-subsection button:not([role="combobox"])', ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'height', 'borderRadius', 'color', 'backgroundColor']],
    };
    return Object.fromEntries(Object.entries(fields).map(([name, [selector, properties]]) => {
      const style = getComputedStyle(root.querySelector(selector));
      return [name, Object.fromEntries(properties.map(property => [property, style[property]]))];
    }));
  });
}

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1180, height: 1600 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/?latent-settings=1`);
  const studio = page.locator('#studio');
  await selectMenuOption(page, studio, '生图后端', 'Latent', ['NovelAI', 'Latent', 'ComfyUI', '在线渠道']);
  const backendCard = studio.locator('.airp-studio-backend-card');
  const latentCard = backendCard.locator('.airp-studio-backend-body > .airp-studio-stack');
  await expect(latentCard.getByRole('heading', { name: 'Latent 连接', exact: true })).toBeVisible();
  await expect(backendCard.locator('h4')).toHaveText(['Latent 连接', '生图设置']);
  await expect(backendCard.getByText('在线渠道', { exact: true })).toHaveCount(0);
  await expect(backendCard.getByLabel('服务地址（URL）', { exact: true })).toHaveCount(0);
  await expect(backendCard.getByLabel('生图模型', { exact: true })).toHaveCount(0);
  await page.context().route('https://latent.moe/dashboard/keys', route => route.fulfill({ contentType: 'text/html', body: '<title>Key dashboard</title>' }));
  const openedPage = page.context().waitForEvent('page');
  await latentCard.getByRole('button', { name: '获取密钥', exact: true }).click();
  const dashboard = await openedPage;
  await expect(dashboard).toHaveURL('https://latent.moe/dashboard/keys');
  await dashboard.close();
  await expect(latentCard.getByRole('button', { name: '保存并测试连接', exact: true })).toHaveCount(0);

  await selectMenuOption(page, latentCard, '画幅', '横图（1536×920）', [
    '方形（1024×1024）', '竖图（920×1536）', '横图（1536×920）',
  ]);
  const steps = latentCard.getByLabel('Steps（步数）', { exact: true });
  await expect(steps).toHaveAttribute('min', '8');
  await expect(steps).toHaveAttribute('max', '12');
  await steps.fill('12');
  await selectMenuOption(page, latentCard, 'Sampler（采样器）', 'ER SDE', ['Euler', 'Res Multistep', 'ER SDE']);
  await selectMenuOption(page, latentCard, 'Scheduler（调度器）', 'Linear Quadratic', ['SGM Uniform', 'Beta', 'Beta57', 'Linear Quadratic']);
  await selectMenuOption(page, latentCard, '画面构思预设', '生图专用预设');
  const apiKey = latentCard.getByLabel('API Key', { exact: true });
  await expect(apiKey).toHaveAttribute('type', 'password');
  const testKey = 'fixture-latent-designer-key-1234';
  await apiKey.fill(testKey);
  await studio.getByRole('button', { name: '保存设置', exact: true }).click();

  const expectedSettings = {
    activeBackend: 'latent',
    latent: {
      resolution: 'landscape',
      steps: 12,
      sampler: 'er_sde',
      scheduler: 'linear_quadratic',
      promptPresetId: 'image-preset-1',
      hasKey: true,
      keyMask: '…1234',
    },
    key: testKey,
  };
  const savedSettings = () => page.evaluate(() => ({
    activeBackend: window.imageFixture.settings().activeBackend,
    latent: window.imageFixture.settings().latent,
    key: window.imageFixture.latentKey(),
  }));
  await expect.poll(savedSettings).toEqual(expectedSettings);
  await expect(apiKey).toHaveValue('');

  await page.reload();
  await expect(studio.getByRole('combobox', { name: '生图后端', exact: true })).toContainText('Latent');
  await expect(latentCard.getByRole('combobox', { name: '画幅', exact: true })).toContainText('横图（1536×920）');
  await expect(steps).toHaveValue('12');
  await expect(latentCard.getByRole('combobox', { name: 'Sampler（采样器）', exact: true })).toContainText('ER SDE');
  await expect(latentCard.getByRole('combobox', { name: 'Scheduler（调度器）', exact: true })).toContainText('Linear Quadratic');
  await expect(latentCard.getByRole('combobox', { name: '画面构思预设', exact: true })).toContainText('生图专用预设');
  await expect(apiKey).toHaveValue('');
  await expect.poll(savedSettings).toEqual(expectedSettings);

  // A subsequent save with the key field left empty must retain the stored key.
  await steps.fill('10');
  await studio.getByRole('button', { name: '保存设置', exact: true }).click();
  expectedSettings.latent.steps = 10;
  await expect.poll(savedSettings).toEqual(expectedSettings);
  await page.reload();
  await expect(steps).toHaveValue('10');
  await expect(apiKey).toHaveValue('');
  await expect.poll(savedSettings).toEqual(expectedSettings);
  for (const viewport of [{ width: 1180, height: 1600 }, { width: 390, height: 920 }]) {
    await page.setViewportSize(viewport);
    await selectMenuOption(page, studio, '生图后端', 'ComfyUI');
    await expect(backendCard.getByRole('heading', { name: 'ComfyUI 连接', exact: true })).toBeVisible();
    const referenceStyles = await readServiceStyles(backendCard);
    await selectMenuOption(page, studio, '生图后端', 'Latent');
    await expect(latentCard.getByRole('heading', { name: 'Latent 连接', exact: true })).toBeVisible();
    assert.deepEqual(await readServiceStyles(backendCard), referenceStyles);
    await assertNoClipping(backendCard);
    const columns = await latentCard.locator('.airp-resource-fields').evaluateAll(grids => grids.map(grid => getComputedStyle(grid).gridTemplateColumns.split(' ').length));
    assert.deepEqual(columns, Array(columns.length).fill(viewport.width < 600 ? 1 : 2));
    await page.screenshot({ path: viewport.width < 600 ? '/tmp/latent-settings-mobile.png' : '/tmp/latent-settings.png', fullPage: true });
  }
  assert.deepEqual(errors, []);
  console.log('Latent settings save, native action and desktop/mobile style parity checks passed');
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}

import { build } from 'esbuild';
import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import sharp from 'sharp';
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
  plugins: [
    primitivesFixture(),
    {
      name: 'native-css-modules',
      setup(builder) {
        builder.onLoad({ filter: /\.module\.css$/ }, async args => ({
          loader: 'local-css',
          contents: await readFile(args.path, 'utf8'),
          resolveDir: dirname(args.path),
        }));
      },
    },
  ],
});

const png = await sharp({ create: { width: 1, height: 1, channels: 4, background: '#348bad' } }).png().toBuffer();
const imageShapes = {
  portrait: { renderId: '3a095f2e-83f7-4c2f-9828-c80ca70e7f92', width: 832, height: 1216 },
  landscape: { renderId: '3a095f2e-83f7-4c2f-9828-c80ca70e7f93', width: 1216, height: 832 },
  square: { renderId: '3a095f2e-83f7-4c2f-9828-c80ca70e7f94', width: 1024, height: 1024 },
};
const rasters = new Map(await Promise.all(Object.values(imageShapes).map(async ({ renderId, width, height }) => [
  renderId,
  await sharp({ create: { width, height, channels: 4, background: '#348bad' } }).png().toBuffer(),
])));

const sseClients = new Set();
let sseEnabled = false;
const server = createServer((request, response) => {
  if (request.url === '/app.js') {
    response.setHeader('Content-Type', 'application/javascript');
    response.end(bundle.outputFiles.find(file => file.path.endsWith('.js')).text);
  } else if (request.url === '/app.css') {
    response.setHeader('Content-Type', 'text/css');
    response.end(bundle.outputFiles.find(file => file.path.endsWith('.css'))?.text ?? '');
  } else if (request.url?.startsWith('/api/airp/image-events')) {
    if (!sseEnabled) { response.writeHead(503); response.end(); return; }
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' });
    response.write(`data: ${JSON.stringify({ type: 'snapshot', status: { jobs: [], slots: [], planResults: [] } })}\n\n`);
    sseClients.add(response);
    request.on('close', () => sseClients.delete(response));
  } else if (request.url === '/ordinary.png' || request.url.startsWith('/api/airp/generated-image') || request.url.startsWith('/api/airp/image-asset')) {
    response.setHeader('Content-Type', 'image/png');
    const renderId = new URL(request.url, 'http://localhost').searchParams.get('id');
    response.end(rasters.get(renderId) ?? png);
  } else {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(
      '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body style="margin:0"><main id="root"></main><script src="/app.js"></script></body></html>',
    );
  }
});
const pushSse = event => {
  const line = `data: ${JSON.stringify(event)}\n\n`;
  for (const client of sseClients) client.write(line);
};

const listening = Promise.withResolvers();
server.listen(0, '127.0.0.1', listening.resolve);
await listening.promise;

async function selectMenuOption(page, scope, ariaLabel, optionLabel) {
  await scope.getByRole('combobox', { name: ariaLabel, exact: true }).click();
  const menu = page.locator('[role="menu"], .airp-select-surface').last();
  await menu.waitFor({ state: 'visible' });
  await menu.getByText(optionLabel, { exact: true }).first().click();
}

async function assertUnifiedFontsAndNoClipping(page, selector) {
  const issues = await page.evaluate(rootSelector => {
    const root = document.querySelector(rootSelector);
    if (!root) return ['Missing root'];
    const baseFont = getComputedStyle(root.querySelector('[data-airp]') ?? root).fontFamily;
    const problems = [];
    for (const el of root.querySelectorAll('input:not([type="color"]):not([type="file"]):not([type="checkbox"]), .airp-select-trigger')) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const style = getComputedStyle(el);
      const isCode = Boolean(el.closest('.airp-code, .airp-code-input'));
      if (!isCode && style.fontFamily !== baseFont) {
        problems.push(`Font mismatch on ${el.tagName}.${el.className}: ${style.fontFamily} !== ${baseFont}`);
      }
      const lh = parseFloat(style.lineHeight) || 20;
      const padTop = parseFloat(style.paddingTop) || 0;
      const padBottom = parseFloat(style.paddingBottom) || 0;
      const inner = el.clientHeight - padTop - padBottom;
      if (inner + 1 < lh) {
        problems.push(`Vertical text clipping on ${el.tagName}.${el.className}: innerHeight=${inner} < lineHeight=${lh}`);
      }
    }
    return problems;
  }, selector);
  assert.deepEqual(issues, []);
}

async function assertMixedPlacement(page) {
  const message = page.locator('#message');
  const second = message.getByText('Second paragraph.', { exact: true });
  const after = message.getByText('After paragraph.', { exact: true });
  const summary = message.getByText('Fixture summary.', { exact: true });
  await second.waitFor();
  await after.waitFor();
  await summary.waitFor();
  const [anchorBox, imageBox, afterBox, summaryBox] = await Promise.all([
    second.boundingBox(), message.locator('[data-image-slot="slot"]').boundingBox(),
    after.boundingBox(), summary.boundingBox(),
  ]);
  assert.ok(anchorBox && imageBox && afterBox && summaryBox, 'mixed prose, image, and summary are visible');
  assert.ok(anchorBox.y + anchorBox.height <= imageBox.y + 1, 'image follows its visible inline-HTML anchor');
  assert.ok(imageBox.y + imageBox.height <= afterBox.y + 1, 'image remains before the next prose paragraph');
  assert.ok(afterBox.y + afterBox.height <= summaryBox.y + 1, 'summary remains after the following prose');
}

async function assertImageMacroEditor(page) {
  const studio = page.locator('#studio');
  await studio.getByRole('tab', { name: '配图预设', exact: true }).click();
  await studio.getByRole('button', { name: '打开预设库', exact: true }).waitFor();
  const guidance = studio.locator('.airp-studio-group').filter({ has: page.getByRole('heading', { name: '生图提示词预设', exact: true }) });
  const templates = studio.locator('.airp-studio-group').filter({ has: page.getByRole('heading', { name: '生图动态内容模板', exact: true }) });
  const appearanceToggle = templates.getByRole('button', { name: /^角色形象档案/ });
  if (await appearanceToggle.getAttribute('aria-expanded') === 'false') await appearanceToggle.click();
  for (const width of [1180, 390]) {
    await page.setViewportSize({ width, height: 920 });
    const macros = guidance.locator('p').filter({ hasText: '普通条目可用' });
    await macros.scrollIntoViewIfNeeded();
    assert.ok(await macros.isVisible(), `ordinary-entry macro guidance is visible at width ${width}`);
    const text = await guidance.innerText();
    for (const variable of ['task', 'backend', 'targetImageCount', 'story', 'rawStory', 'instruction', 'slot', 'prompt', 'negative', 'characters']) {
      assert.ok(text.includes(`{{${variable}}}`), `${variable} is documented at width ${width}`);
    }
    for (const condition of ['isBackgroundPlan', 'isRewrite', 'isForeground', 'supportsCharacters', 'supportsNegative']) {
      assert.ok(text.includes(condition), `${condition} is documented at width ${width}`);
    }
    assert.ok(text.includes('{{#条件}}…{{/条件}}') && text.includes('{{^条件}}…{{/条件}}'), 'both conditional forms are documented');
    assert.ok(text.includes('targetImageCount 表示后台／手动整楼配图的目标张数') && text.includes('前台与单图重写的值固定为 1'), 'background targets and single-image tasks retain their meaning');
    assert.ok(text.includes('成功受理第 N 张后立即停止模型流，不等待成图'), 'background planning stops on quota acceptance rather than image completion');
    assert.ok(text.includes('negative 是用户填写的单图负面词，不是 generate_image 参数'), 'user negatives remain separate from tool parameters');
    for (const title of ['目标剧情正文', '生图补充要求', '生图运行约束']) {
      assert.equal(await templates.getByText(title, { exact: true }).count(), 0, `${title} no longer has a dedicated editor`);
    }
    for (const label of ['后台规划正文模板', '单图重写正文模板', '补充要求模板', '运行约束模板']) {
      assert.equal(await templates.getByLabel(label, { exact: true }).count(), 0, `${label} is removed`);
    }
    await templates.scrollIntoViewIfNeeded();
    assert.ok(await templates.getByLabel('外层包裹模板', { exact: true }).isVisible());
    assert.ok(await templates.getByLabel('单条角色模板', { exact: true }).isVisible());
    const roleHint = templates.locator('.airp-field-hint').filter({ hasText: '仅单条角色模板可用' });
    assert.ok(await roleHint.isVisible(), 'character-field scope is visible');
    const roleHintText = await roleHint.innerText();
    assert.ok(roleHintText.includes('{{name}}') && roleHintText.includes('{{hair}}'), 'role-local variables remain available');
    for (const group of [guidance, templates]) {
      assert.ok(await group.evaluate(node => node.scrollWidth <= node.clientWidth + 1), `macro editor fits width ${width}`);
    }
  }
  await page.setViewportSize({ width: 1180, height: 920 });
}

async function assertImageQuotaSettings(page) {
  const studio = page.locator('#studio');
  await studio.getByRole('tab', { name: '生图设置', exact: true }).click();
  const target = studio.getByRole('spinbutton', { name: '每楼目标张数（后台／手动）', exact: true });
  const setting = studio.locator('.airp-setting').filter({ has: page.getByRole('spinbutton', { name: '每楼目标张数（后台／手动）', exact: true }) });
  for (const width of [1180, 390]) {
    await page.setViewportSize({ width, height: 920 });
    await target.scrollIntoViewIfNeeded();
    assert.ok(await target.isVisible(), `image target control is visible at width ${width}`);
    const text = await setting.innerText();
    assert.ok(text.includes('每楼目标张数（后台／手动）') && text.includes('按目标张数提交，多轮补齐后结束规划，不等成图'), 'settings describe a submission target');
    assert.ok(text.includes('每条回复最多 1 张') && text.includes('单图重写固定 1 张'), 'foreground and rewrite limits stay separate');
    assert.ok(await setting.evaluate(node => node.scrollWidth <= node.clientWidth + 1), `image target setting fits width ${width}`);
  }
  await target.fill('3');
  await studio.getByRole('button', { name: '保存设置', exact: true }).click();
  await page.waitForFunction(() => window.imageFixture.settings().targetImageCount === 3);
  await page.reload();
  assert.equal(await target.inputValue(), '3', 'the changed target count persists after saving');
}

async function assertImageQuotaPlanning(page) {
  sseEnabled = true;
  const planTarget = { sessionId: 'session', messageId: 'message', candidateId: 'candidate' };
  await page.evaluate(() => window.imageFixture.watchSession());
  for (let i = 0; i < 40 && sseClients.size === 0; i++) await new Promise(resolve => setTimeout(resolve, 25));
  assert.ok(sseClients.size >= 1, 'browser connected to /api/airp/image-events SSE');
  const planKey = JSON.stringify([planTarget.sessionId, planTarget.messageId, planTarget.candidateId, 'plan']);
  const startedAt = Date.now() - 2500;
  const nextRound = '正在请求规划模型（第 2/8 轮，已受理 1/2 张）';
  const plan = {
    stage: 'requesting', presetName: 'V89 生图预设', modelLabel: 'deepseek/reasoner',
    submittedImageCount: 1, targetImageCount: 2, appearanceOps: 1, reasoningChars: 312, textChars: 0,
    reasoningTail: '选择 P2 窗边对峙场景作为特写构图…',
    events: [
      { at: startedAt, kind: 'stage', summary: '正在请求规划模型（第 1/8 轮，已受理 0/2 张）' },
      { at: startedAt + 1200, kind: 'slot', summary: '已受理 P2 配图并提交生图队列（1/2 张）' },
      { at: startedAt + 2000, kind: 'stage', summary: nextRound },
    ],
  };
  pushSse({ type: 'job', job: { ...planTarget, key: planKey, kind: 'plan', phase: 'analyzing', startedAt, plan } });
  const planCard = page.locator('#message [data-airp-image-plan]');
  await planCard.waitFor({ state: 'visible' });
  await planCard.getByRole('button', { name: '详情', exact: true }).click();
  for (const width of [1180, 390]) {
    await page.setViewportSize({ width, height: 920 });
    await planCard.scrollIntoViewIfNeeded();
    await planCard.getByText('等待规划模型响应…', { exact: true }).waitFor();
    await planCard.getByText('已受理 1/2 张', { exact: true }).waitFor();
    await planCard.getByText(nextRound, { exact: true }).waitFor();
    await planCard.getByText('V89 生图预设', { exact: true }).waitFor();
    await planCard.getByText('deepseek/reasoner', { exact: true }).waitFor();
    await planCard.getByText('选择 P2 窗边对峙场景作为特写构图…', { exact: true }).waitFor();
    assert.ok(await planCard.evaluate(node => node.scrollWidth <= node.clientWidth + 1), `planning progress fits width ${width}`);
    await assertUnifiedFontsAndNoClipping(page, '#message');
  }
  const result = { ...planTarget, key: planKey, startedAt, targetImageCount: 2, presetName: plan.presetName, events: plan.events };
  pushSse({ type: 'plan-result', result: { ...result, slotIds: ['slot', 'slot-2'], completedAt: startedAt + 3200, elapsedMs: 3200, outcome: 'planned' } });
  pushSse({ type: 'job-removed', key: planKey, sessionId: planTarget.sessionId });
  for (const width of [1180, 390]) {
    await page.setViewportSize({ width, height: 920 });
    await planCard.getByText('配图规划完成：已提交 2/2 张（3.2s）', { exact: true }).waitFor();
  }
  for (const submittedImageCount of [1, 0]) {
    const error = '8 轮规划后仍未完成目标张数';
    pushSse({ type: 'plan-result', result: { ...result, slotIds: submittedImageCount ? ['slot'] : [], completedAt: startedAt + 4000 + (1 - submittedImageCount), outcome: 'error', error } });
    for (const width of [1180, 390]) {
      await page.setViewportSize({ width, height: 920 });
      await planCard.scrollIntoViewIfNeeded();
      await planCard.getByRole('alert').filter({ hasText: `配图规划失败：${error}（已受理 ${submittedImageCount}/2 张）` }).waitFor();
      assert.equal(await planCard.getAttribute('data-outcome'), 'error', 'an incomplete quota remains a failed outcome');
      assert.equal(await planCard.getByText(/^配图规划完成/).count(), 0, 'partial and zero submissions never display successful planning');
      assert.ok(await planCard.evaluate(node => node.scrollWidth <= node.clientWidth + 1), `planning failure fits width ${width}`);
    }
  }
  await planCard.getByRole('button', { name: '重试', exact: true }).click();
  await page.waitForFunction(() => window.imageFixture.planRetryCount() === 1);
  await planCard.getByRole('button', { name: '关闭', exact: true }).click();
  await planCard.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 1180, height: 920 });
}

const placementOnly = process.argv.includes('--placement-only');
const appearanceDeltasOnly = process.argv.includes('--appearance-deltas-only');
const imageMacrosOnly = process.argv.includes('--image-macros-only');
const imageQuotaOnly = process.argv.includes('--image-quota-only');
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1180, height: 920 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}${imageMacrosOnly ? '/?image-macros' : appearanceDeltasOnly ? '/?appearance-deltas=empty' : ''}`);

  if (imageQuotaOnly) {
    await assertImageQuotaSettings(page);
    await assertImageQuotaPlanning(page);
    assert.deepEqual(errors, []);
    await page.evaluate(() => window.imageFixture.dispose());
    for (const client of sseClients) client.end();
    console.log('Image target settings and accepted/submitted quota progress, success, and incomplete failures pass at desktop/mobile widths');
  } else if (imageMacrosOnly) {
    await assertImageMacroEditor(page);
    const studio = page.locator('#studio');
    const wrapper = '[角色形象]\n{{items}}\n[/角色形象]';
    const item = '{{name}}{{#hair}}：{{hair}}{{/hair}}{{^outfit}}（未填写服装）{{/outfit}}';
    await studio.getByLabel('外层包裹模板', { exact: true }).fill(wrapper);
    await studio.getByLabel('单条角色模板', { exact: true }).fill(item);
    await studio.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.waitForFunction(({ wrapper, item }) => {
      const templates = window.imageFixture.settings().dynamicTemplates;
      return templates.appearancesWrapper === wrapper && templates.appearanceItem === item;
    }, { wrapper, item });
    await page.reload();
    await assertImageMacroEditor(page);
    assert.equal(await studio.getByLabel('外层包裹模板', { exact: true }).inputValue(), wrapper);
    assert.equal(await studio.getByLabel('单条角色模板', { exact: true }).inputValue(), item);
    if (process.env.AIRP_IMAGE_SCREENSHOT) await studio.screenshot({ path: process.env.AIRP_IMAGE_SCREENSHOT });
    assert.deepEqual(errors, []);
    await page.evaluate(() => window.imageFixture.dispose());
    console.log('Ordinary-entry image macro guidance and role-only templates pass at desktop/mobile widths and persist after saving');
  } else if (appearanceDeltasOnly) {
    const panel = page.locator('#appearance-sidebar');
    await panel.getByText('剧情换装与外观变化（0）', { exact: true }).waitFor();
    assert.equal(await panel.getByText('第 1 处剧情变化', { exact: true }).count(), 0);
    await panel.getByText('对话推进过程中发生的新角色登场或换装记录会显示在这里。', { exact: true }).waitFor();
    for (const mode of ['changed', 'mixed']) {
      await page.goto(`http://127.0.0.1:${server.address().port}/?appearance-deltas=${mode}`);
      await panel.getByText('剧情换装与外观变化（1）', { exact: true }).waitFor();
      const items = panel.locator('.airp-studio-delta-item');
      assert.equal(await items.count(), 2);
      assert.equal(await panel.getByText('第 2 处剧情变化', { exact: true }).count(), 0);
      await items.first().getByText('剧情变化角色', { exact: true }).waitFor();
      await items.first().getByText('首次登场', { exact: true }).waitFor();
      await items.first().getByText('银色长发', { exact: true }).waitFor();
      await items.first().getByText('蓝色外套', { exact: true }).waitFor();
      await items.last().getByText('外观更新', { exact: true }).waitFor();
      await items.last().getByText('红色短发', { exact: true }).waitFor();
      await items.last().getByText('白色长裙', { exact: true }).waitFor();
      const changes = panel.locator('.airp-studio-collapsible-group').filter({ has: page.getByText('剧情换装与外观变化（1）', { exact: true }) });
      for (const width of [1180, 390]) {
        await page.setViewportSize({ width, height: 920 });
        await changes.scrollIntoViewIfNeeded();
        assert.ok(await changes.evaluate(node => node.scrollWidth <= node.clientWidth + 1), `appearance details fit width ${width}`);
      }
      await page.setViewportSize({ width: 1180, height: 920 });
      if (process.env.AIRP_IMAGE_SCREENSHOT) await changes.screenshot({ path: process.env.AIRP_IMAGE_SCREENSHOT });
    }
    assert.deepEqual(errors, []);
    await page.evaluate(() => window.imageFixture.dispose());
    console.log('Empty appearance deltas are hidden; character creation and changed hair/outfit details remain visible');
  } else if (placementOnly) {
    await page.locator('#message [data-image-slot="slot"] [role="status"]').filter({ hasText: '正在生成' }).waitFor();
    await page.evaluate(() => window.imageFixture.complete());
    await page.waitForFunction(() => document.querySelector('#message [data-image-status="ready"] img')?.naturalWidth === 832);
    await assertMixedPlacement(page);
    if (process.env.AIRP_IMAGE_SCREENSHOT) await page.locator('#message').screenshot({ path: process.env.AIRP_IMAGE_SCREENSHOT });
    assert.deepEqual(errors, []);
    await page.evaluate(() => window.imageFixture.dispose());
    console.log('Mixed HTML paragraph illustration placement passed');
  } else {
  // 1. Plugin Settings: ONLY the module toggle switch is present (no backend/preset clutter)
  const pluginSettings = page.locator('#plugin-settings');
  await pluginSettings.getByRole('switch', { name: '剧情配图', exact: true }).waitFor();
  assert.equal(await pluginSettings.getByText('绘图服务与方案').count(), 0);
  assert.equal(await pluginSettings.getByText('画面构思预设').count(), 0);
  assert.equal(await pluginSettings.locator('.airp-settings-page-footer').count(), 0, 'untouched settings have no save bar');
  assert.equal(await page.evaluate(() => window.imageFixture.settings().enabled), false);
  // Image module OFF: PresetEditor MUST NOT expose image dynamic markers
  const presetEditor = page.locator('#preset-editor');
  await presetEditor.getByRole('button', { name: '添加提示词', exact: true }).click();
  assert.equal(await page.getByText('剧情配图动态内容', { exact: true }).count(), 0);
  await page.keyboard.press('Escape');

  await pluginSettings.getByRole('switch', { name: '剧情配图', exact: true }).click();
  await pluginSettings.getByRole('button', { name: '打开配图管理', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.imageFixture.settings().enabled), true);
  // Image module ON: PresetEditor exposes image dynamic markers and allows adding them
  await presetEditor.getByRole('button', { name: '添加提示词', exact: true }).click();
  await page.getByText('剧情配图动态内容', { exact: true }).waitFor();
  await page.getByText('角色形象档案', { exact: true }).click();
  await presetEditor.getByText('角色形象档案', { exact: true }).waitFor();

  await pluginSettings.getByRole('button', { name: '打开配图管理', exact: true }).click();
  assert.equal(await page.evaluate(() => window.imageFixture.studioOpenedCount()), 1);
  assert.equal(await pluginSettings.locator('.airp-settings-page-footer').count(), 0, 'immediate module toggle does not stage unrelated settings');
  await pluginSettings.getByRole('radio', { name: '琥珀', exact: true }).click();
  const pluginFooter = pluginSettings.locator('.airp-settings-page-footer');
  await pluginFooter.getByRole('button', { name: '保存', exact: true }).waitFor();
  assert.equal(await pluginFooter.evaluate(element => getComputedStyle(element).backgroundColor), 'rgba(0, 0, 0, 0)');
  await pluginFooter.getByRole('button', { name: '撤销修改', exact: true }).click();
  assert.equal(await pluginSettings.locator('.airp-settings-page-footer').count(), 0, 'discard restores the clean settings surface');

  // 2. Chat Pure-Image Display: minimal pending strip -> pure unadorned image at rest
  const card = page.locator('#message [data-image-slot="slot"]');
  await card.locator('[role="status"]').filter({ hasText: '正在生成' }).waitFor();
  assert.equal(await page.locator('#message [data-native-unknown]').count(), 0);
  assert.equal(await page.locator('#message [data-original-image]').count(), 2);
  assert.ok(!(await page.locator('#message').innerText()).includes('private image prompt'));

  await page.evaluate(() => window.imageFixture.complete());
  await page.waitForFunction(() => document.querySelector('#message [data-image-status="ready"] img')?.naturalWidth === 832);
  // Pure image focus: no card header text or permanent button bar text in resting state!
  assert.equal((await card.innerText()).trim(), '');
  assert.equal(await card.evaluate(el => getComputedStyle(el.querySelector('.airp-img-hover-bar')).opacity), '0');

  await assertMixedPlacement(page);
  // Real portrait, landscape and square rasters fit both chat width and viewport height.
  for (const viewport of [{ width: 1180, height: 920 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    for (const [shape, { width, height }] of Object.entries(imageShapes)) {
      await page.evaluate(shape => window.imageFixture.complete(shape), shape);
      await page.waitForFunction(width => document.querySelector('#message [data-image-status="ready"] img')?.naturalWidth === width, width);
      const layout = await card.evaluate(figure => {
        const image = figure.querySelector('img');
        const box = image.getBoundingClientRect();
        const frame = figure.querySelector('.airp-img-frame').getBoundingClientRect();
        const chat = document.querySelector('#message').getBoundingClientRect();
        return {
          width: box.width, height: box.height, left: box.left, right: box.right,
          frameWidth: frame.width, frameHeight: frame.height,
          chatWidth: chat.width, naturalHeight: image.naturalHeight,
        };
      });
      assert.equal(layout.naturalHeight, height);
      assert.ok(Math.abs(layout.height - layout.width * height / width) < 1, `${shape}: preserve the original aspect ratio`);
      assert.ok(layout.width <= Math.min(540, layout.chatWidth) + 1, `${shape}: fit the selected chat width`);
      assert.ok(layout.height <= viewport.height * .75 + 1, `${shape}: fit viewport height`);
      assert.ok(layout.left >= -1 && layout.right <= viewport.width + 1, `${shape}: no horizontal overflow`);
      assert.ok(Math.abs(layout.frameWidth - layout.width) < 1 && Math.abs(layout.frameHeight - layout.height) < 1, `${shape}: no square frame or clipping`);
      if (process.env.AIRP_IMAGE_ASPECT_SCREENSHOTS && viewport.width === 1180) {
        await card.screenshot({ path: `${process.env.AIRP_IMAGE_ASPECT_SCREENSHOTS}-${shape}.png` });
      }
    }
  }
  await page.setViewportSize({ width: 1180, height: 920 });
  await page.evaluate(() => window.imageFixture.complete());
  await page.waitForFunction(() => document.querySelector('#message [data-image-status="ready"] img')?.naturalWidth === 832);

  if (process.env.AIRP_IMAGE_SCREENSHOT) {
    await page.screenshot({ path: process.env.AIRP_IMAGE_SCREENSHOT, fullPage: true });
  }

  // Click pure image -> opens dark-stage Lightbox
  await card.getByRole('button', { name: '查看原图', exact: true }).click();
  const imageDialog = page.getByRole('dialog', { name: '剧情图片', exact: true });
  await imageDialog.waitFor({ state: 'visible' });
  await imageDialog.getByRole('button', { name: '生成信息', exact: true }).click();
  await imageDialog.getByText('private image prompt', { exact: true }).waitFor();

  // Mobile viewport check on Lightbox
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileBox = await imageDialog.boundingBox();
  assert.ok(mobileBox && mobileBox.x >= -1 && mobileBox.x + mobileBox.width <= 391);
  assert.equal(await imageDialog.locator('.airp-img-viewer-img').evaluate(img => getComputedStyle(img).touchAction), 'auto');
  await imageDialog.getByRole('button', { name: '关闭', exact: true }).click();
  await imageDialog.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 1180, height: 920 });

  // Hover pure image on desktop -> click 编辑提示词
  await card.hover();
  await card.getByRole('button', { name: '编辑提示词', exact: true }).click();
  const promptDialog = page.getByRole('dialog', { name: '编辑提示词' });
  await promptDialog.waitFor({ state: 'visible' });
  assert.equal(await promptDialog.getByLabel('正面提示词（Positive Prompt）', { exact: true }).count(), 1);
  assert.equal(await promptDialog.getByLabel(/自然语言|\bnl\b/).count(), 0);
  await promptDialog.getByLabel('正面提示词（Positive Prompt）', { exact: true }).fill('edited single prompt');
  await promptDialog.getByRole('button', { name: '仅保存提示词', exact: true }).click();
  await promptDialog.waitFor({ state: 'hidden' });

  // 3. Unified ImageStudioPage — check font consistency & zero clipping
  const studio = page.locator('#studio');
  await assertUnifiedFontsAndNoClipping(page, '#plugin-settings');
  await assertUnifiedFontsAndNoClipping(page, '#studio');
  assert.equal(await studio.locator('.airp-studio-footer').count(), 0);
  const spacing = await studio.evaluate(element => {
    const scroll = element.querySelector('.airp-studio-page-body');
    const group = scroll.querySelector('.airp-studio-group');
    const controls = [...group.querySelectorAll('.airp-global-settings-control .airp-select-trigger')];
    const picker = scroll.querySelector('.airp-studio-service-picker .airp-select-trigger');
    return {
      widths: [...controls, picker].map(control => control.getBoundingClientRect().width),
      edges: [...controls, picker].map(control => control.getBoundingClientRect().right),
      gap: scroll.getBoundingClientRect().right - group.getBoundingClientRect().right,
      gutter: scroll.offsetWidth - scroll.clientWidth,
      edgeInset: scroll.parentElement.getBoundingClientRect().right - scroll.getBoundingClientRect().right,
      scrollable: scroll.scrollHeight > scroll.clientHeight,
      lastRowBorder: getComputedStyle(group.querySelector('.airp-global-settings').lastElementChild).borderBottomWidth,
    };
  });
  assert.equal(spacing.scrollable, true, 'exercise the actual scrollable management pane');
  assert.equal(spacing.gap, spacing.gutter, 'content uses the native reserved gutter without extra image-only padding');
  assert.equal(spacing.edgeInset, 2, 'scrollbar stays 2px inside the pane edge, matching DSH');
  assert.ok(spacing.widths.every(width => Math.abs(width - 240) < 1), `uniform selector widths: ${spacing.widths}`);
  assert.ok(Math.max(...spacing.edges) - Math.min(...spacing.edges) < 1, 'selector right edges align');
  assert.equal(spacing.lastRowBorder, '0px', 'section divider does not stack with a trailing row divider');
  assert.ok(await studio.evaluate(element => {
    const connection = element.querySelector('.airp-studio-subsection');
    const plan = [...element.querySelectorAll('[role="combobox"]')].find(control => control.getAttribute('aria-label') === '当前启用方案');
    return Boolean(connection.compareDocumentPosition(plan) & Node.DOCUMENT_POSITION_FOLLOWING);
  }), 'NovelAI connections precede generation plans');

  // Tab 2: 配图预设 (ordinary-entry macros + role-only templates + shared prompt prefix presets)
  await assertImageMacroEditor(page);
  assert.equal(await studio.getByText('Model default', { exact: true }).count(), 0);
  await studio.getByLabel('单条角色模板', { exact: true }).fill('{{name}}：{{hair}}');
  await studio.getByRole('button', { name: '新建前后缀预设', exact: true }).click();
  await studio.getByLabel('预设名称', { exact: true }).first().fill('水彩画风');
  await studio.getByLabel('正面提示词前缀（Positive Prefix，可选）', { exact: true }).first().fill('watercolor, soft lighting');
  await studio.getByLabel('正面提示词后缀 / Quality Tags（Positive Suffix，可选）', { exact: true }).first().fill('masterpiece');
  await studio.getByLabel('负面提示词前缀（Negative Prompt，可选）', { exact: true }).first().fill('lowres, bad anatomy');
  await studio.getByRole('button', { name: '新建前后缀预设', exact: true }).click();
  await studio.getByLabel('预设名称', { exact: true }).nth(1).fill('电影写实');
  await studio.getByLabel('正面提示词前缀（Positive Prefix，可选）', { exact: true }).nth(1).fill('cinematic photo');
  await studio.getByLabel('正面提示词后缀 / Quality Tags（Positive Suffix，可选）', { exact: true }).nth(1).fill('8k');
  await assertUnifiedFontsAndNoClipping(page, '#studio');
  // Tab 1: 生图设置 (shared draft preserved across tabs! ComfyUI catalog + Online Gemini save)
  await studio.getByRole('tab', { name: '生图设置', exact: true }).click();
  await studio.getByRole('checkbox', { name: '生图构图词典', exact: true }).check();
  assert.equal(await studio.getByRole('checkbox', { name: '生图构图词典', exact: true }).isChecked(), true);
  assert.equal(await studio.getByRole('checkbox', { name: '主对话全局设定', exact: true }).isChecked(), false);
  await studio.getByRole('button', { name: /NovelAI official/ }).click();
  assert.equal(await studio.getByLabel('NovelAI 接口密钥', { exact: true }).getAttribute('type'), 'password');
  assert.equal(await studio.getByRole('button', { name: '保存并测试连接', exact: true }).count(), 0);
  assert.equal(await studio.getByRole('checkbox', { name: '清除已保存的密钥', exact: true }).count(), 0);
  assert.equal(await studio.getByLabel('NovelAI 接口密钥', { exact: true }).inputValue(), '');

  await studio.getByRole('button', { name: '更多生成参数', exact: true }).click();
  await selectMenuOption(page, studio, '绘图模型', 'NAI Diffusion Anime V3');
  await selectMenuOption(page, studio, 'SMEA', 'SMEA DYN');
  await selectMenuOption(page, studio, 'Sampler（采样器）', 'DDIM');
  assert.equal(await studio.getByRole('combobox', { name: 'Noise Schedule', exact: true }).count(), 0);
  assert.equal(await studio.getByRole('combobox', { name: 'SMEA', exact: true }).isDisabled(), true);
  await selectMenuOption(page, studio, 'Sampler（采样器）', 'Euler Ancestral');
  await selectMenuOption(page, studio, 'Noise Schedule', 'Native');
  await selectMenuOption(page, studio, '绘图模型', 'NAI Diffusion V4 Curated');
  assert.equal(await studio.getByRole('combobox', { name: 'Noise Schedule', exact: true }).textContent(), 'Karras');
  await selectMenuOption(page, studio, '绘图模型', 'NAI Diffusion V5 Full');
  assert.equal(await studio.getByRole('combobox', { name: 'Noise Schedule', exact: true }).count(), 0);
  await selectMenuOption(page, studio, 'Effort', 'Medium');
  assert.equal(await studio.getByLabel('Steps（步数）', { exact: true }).inputValue(), '14');
  assert.equal(await studio.getByLabel('Steps（步数）', { exact: true }).isDisabled(), true);
  assert.equal(await studio.getByRole('combobox', { name: 'Sampler（采样器）', exact: true }).isDisabled(), true);
  assert.equal(await studio.getByRole('combobox', { name: 'Sampler（采样器）', exact: true }).textContent(), 'Euler Ancestral');
  assert.equal(await studio.getByLabel('CFG Rescale（0–1）', { exact: true }).inputValue(), '0');
  await selectMenuOption(page, studio, 'Effort', 'High');
  assert.equal(await studio.getByLabel('Steps（步数）', { exact: true }).isDisabled(), false);
  assert.equal(await studio.getByRole('combobox', { name: 'Sampler（采样器）', exact: true }).isDisabled(), false);
  await selectMenuOption(page, studio, '绘图模型', 'NAI Diffusion V4.5 Curated');
  await selectMenuOption(page, studio, 'Sampler（采样器）', 'DPM++ 2M SDE');
  await selectMenuOption(page, studio, 'Noise Schedule', 'Polyexponential');
  await studio.getByLabel('Steps（步数）', { exact: true }).fill('30');
  // Switch active shared prompt prefix preset from the aligned global settings dropdown
  await selectMenuOption(page, studio, '提示词前后缀预设', '电影写实', ['不使用', '水彩画风', '电影写实']);
  await assertUnifiedFontsAndNoClipping(page, '#studio');
  await studio.screenshot({ path: '/tmp/airp-novelai-desktop.png' });
  await page.setViewportSize({ width: 390, height: 920 });
  await assertUnifiedFontsAndNoClipping(page, '#studio');
  await studio.screenshot({ path: '/tmp/airp-novelai-mobile.png' });
  await page.setViewportSize({ width: 1180, height: 920 });
  await selectMenuOption(page, studio, '生图后端', 'ComfyUI');
  assert.equal(await studio.getByRole('button', { name: '保存并测试连接', exact: true }).count(), 0);
  assert.ok(await studio.evaluate(element => {
    const connection = element.querySelector('.airp-studio-section-box');
    const plan = [...element.querySelectorAll('[role="combobox"]')].find(control => control.getAttribute('aria-label') === '当前工作流');
    return Boolean(connection.compareDocumentPosition(plan) & Node.DOCUMENT_POSITION_FOLLOWING);
  }), 'ComfyUI uses the same connection-before-plan order');
  await studio.getByRole('button', { name: '保存并刷新模型列表', exact: true }).click();
  await studio.getByText('已读取 ComfyUI 模型与采样列表，可在下方输入框中直接联想选择。', { exact: true }).waitFor();
  await studio.getByRole('button', { name: '添加工作流', exact: true }).click();
  const checkpoint = studio.getByLabel('Checkpoint（主模型）', { exact: true });
  await checkpoint.fill('checkpoint.safetensors');
  const listId = await checkpoint.getAttribute('list');
  assert.ok(listId);
  assert.equal(await studio.locator(`datalist[id="${listId}"] option[value="checkpoint.safetensors"]`).count(), 1);

  await selectMenuOption(page, studio, '生图后端', '在线渠道');
  await studio.getByRole('button', { name: '添加在线渠道', exact: true }).click();
  await selectMenuOption(page, studio, '协议', 'Gemini 原生接口');
  const onlineEntries = studio.locator('.airp-studio-backend-body .airp-studio-entry');
  await onlineEntries.nth(0).getByLabel('渠道名称', { exact: true }).fill('Gemini 主站');
  await onlineEntries.nth(0).getByLabel('服务地址（Base URL）', { exact: true }).fill('https://generativelanguage.googleapis.com/v1beta');
  await onlineEntries.nth(0).getByLabel('模型名称', { exact: true }).fill('gemini-2.5-flash-image');
  assert.equal(await studio.getByRole('button', { name: '保存并测试连接', exact: true }).count(), 0);
  await assertUnifiedFontsAndNoClipping(page, '#studio');
  await studio.getByRole('button', { name: '保存设置', exact: true }).click();
  await studio.locator('.airp-editor-footer-status').getByText('已保存', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.imageFixture.settings().activeBackend), 'gemini');
  assert.deepEqual(await page.evaluate(() => {
    const { model, sampler, noiseSchedule, steps, smea, smeaDyn } = window.imageFixture.settings().nai.plans[0];
    return { model, sampler, noiseSchedule, steps, smea, smeaDyn };
  }), { model: 'nai-diffusion-4-5-curated', sampler: 'k_dpmpp_2m_sde', noiseSchedule: 'polyexponential', steps: 30, smea: false, smeaDyn: false });
  assert.deepEqual(await page.evaluate(() => {
    const { promptPrefixPresets, activePromptPrefixPresetId } = window.imageFixture.settings();
    return {
      activeName: promptPrefixPresets.find(preset => preset.id === activePromptPrefixPresetId)?.name,
      presets: promptPrefixPresets.map(({ name, positivePrefix, positiveSuffix, negativePrefix }) => ({ name, positivePrefix, positiveSuffix, negativePrefix })),
    };
  }), {
    activeName: '电影写实',
    presets: [
      { name: '水彩画风', positivePrefix: 'watercolor, soft lighting', positiveSuffix: 'masterpiece', negativePrefix: 'lowres, bad anatomy' },
      { name: '电影写实', positivePrefix: 'cinematic photo', positiveSuffix: '8k', negativePrefix: '' },
    ],
  });

  const geminiId = await page.evaluate(() => window.imageFixture.settings().activeOnlineChannelId);
  assert.equal((await studio.getByRole('combobox', { name: '生图后端', exact: true }).textContent()).trim(), '在线渠道');
  await studio.getByRole('button', { name: '添加在线渠道', exact: true }).click();
  await onlineEntries.nth(1).getByLabel('渠道名称', { exact: true }).fill('OpenAI 主站');
  await selectMenuOption(page, onlineEntries.nth(1), '协议', 'OpenAI 生图接口');
  await studio.getByRole('button', { name: '保存设置', exact: true }).click();
  await studio.locator('.airp-editor-footer-status').getByText('已保存', { exact: true }).waitFor();
  const openaiId = await page.evaluate(() => window.imageFixture.settings().activeOnlineChannelId);
  assert.notEqual(openaiId, geminiId);
  assert.deepEqual(await page.evaluate(() => window.imageFixture.settings().onlineChannels.map(({ id, name, protocol }) => ({ id, name, protocol }))), [
    { id: geminiId, name: 'Gemini 主站', protocol: 'gemini' },
    { id: openaiId, name: 'OpenAI 主站', protocol: 'openai-images' },
  ]);
  assert.equal(await page.evaluate(() => window.imageFixture.settings().activeBackend), 'openai-images');
  await selectMenuOption(page, studio, '生图后端', 'ComfyUI');
  await selectMenuOption(page, studio, '生图后端', '在线渠道');
  assert.equal((await studio.getByRole('combobox', { name: '当前渠道', exact: true }).textContent()).trim(), 'OpenAI 主站');
  assert.equal(await onlineEntries.count(), 2);
  await selectMenuOption(page, studio, '当前渠道', 'Gemini 主站');
  await selectMenuOption(page, onlineEntries.nth(0), '协议', 'Gemini 对话兼容接口');
  await studio.getByRole('button', { name: '保存设置', exact: true }).click();
  await studio.locator('.airp-editor-footer-status').getByText('已保存', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.imageFixture.settings().activeOnlineChannelId), geminiId);
  assert.equal(await page.evaluate(() => window.imageFixture.settings().activeBackend), 'gemini');
  assert.equal(await page.evaluate(() => window.imageFixture.settings().onlineChannels[0].protocol), 'gemini-chat');
  assert.equal((await studio.getByRole('combobox', { name: '生图后端', exact: true }).textContent()).trim(), '在线渠道');
  await studio.getByRole('button', { name: '删除 Gemini 主站', exact: true }).click();
  await studio.getByRole('button', { name: '保存设置', exact: true }).click();
  await studio.locator('.airp-editor-footer-status').getByText('已保存', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.imageFixture.settings().activeOnlineChannelId), openaiId);
  assert.equal(await page.evaluate(() => window.imageFixture.settings().activeBackend), 'openai-images');
  await studio.getByRole('button', { name: '删除 OpenAI 主站', exact: true }).click();
  await studio.getByRole('button', { name: '保存设置', exact: true }).click();
  await studio.locator('.airp-editor-footer-status').getByText('已保存', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.imageFixture.settings().activeOnlineChannelId), '');
  assert.equal(await onlineEntries.count(), 0);
  assert.equal(await studio.getByRole('combobox', { name: '当前渠道', exact: true }).isDisabled(), true);
  await studio.getByRole('button', { name: '添加在线渠道', exact: true }).click();
  await studio.getByRole('button', { name: '保存设置', exact: true }).click();
  await studio.locator('.airp-editor-footer-status').getByText('已保存', { exact: true }).waitFor();
  const finalOnlineId = await page.evaluate(() => window.imageFixture.settings().activeOnlineChannelId);
  const savedFooter = studio.locator('.airp-studio-footer');
  assert.equal(await savedFooter.getByRole('button').count(), 0, 'saved state has no disabled actions');
  assert.equal(await savedFooter.locator('svg').count(), 1, 'saved state shows one checkmark');
  const themeRoot = page.locator('#root > div');
  const lightStyles = await themeRoot.getAttribute('style');
  for (const theme of ['light', 'dark']) {
    await themeRoot.evaluate((element, args) => {
      element.setAttribute('style', args.lightStyles);
      if (args.theme === 'dark') {
        const tokens = {
          '--dsw-alias-bg-layer-1': '#242630',
          '--dsw-alias-bg-layer-2': '#2d303d',
          '--dsw-alias-bg-module-platform': '#333744',
          '--dsw-alias-settings-card-fill': '#272a35',
          '--dsw-alias-settings-card-stroke': '#414651',
          '--dsw-alias-border-l2': '#383c47',
          '--dsw-alias-border-l3': '#4d5361',
          '--dsw-alias-border-l4': '#61687a',
          '--dsw-alias-label-primary': '#e3e7f2',
          '--dsw-alias-label-secondary': '#aeb6cc',
          '--dsw-alias-label-tertiary': '#8b94aa',
        };
        for (const [key, value] of Object.entries(tokens)) element.style.setProperty(key, value);
        element.style.background = '#242630';
      }
    }, { theme, lightStyles });
    for (const width of [1180, 390]) {
      await page.setViewportSize({ width, height: 920 });
      await savedFooter.scrollIntoViewIfNeeded();
      assert.equal(await savedFooter.evaluate(element => getComputedStyle(element).backgroundColor), 'rgba(0, 0, 0, 0)');
      assert.equal(await studio.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true, `${theme} ${width}px has no horizontal overflow`);
      await assertUnifiedFontsAndNoClipping(page, '#studio');
      if (process.env.AIRP_IMAGE_SCREENSHOT) await studio.screenshot({ path: process.env.AIRP_IMAGE_SCREENSHOT.replace(/\.png$/, `-${theme}-${width}.png`) });
    }
  }
  await themeRoot.evaluate((element, style) => element.setAttribute('style', style), lightStyles);
  await page.setViewportSize({ width: 1180, height: 920 });

  // Tab 3: 角色形象 (Global profile creation, Switch toggles, status filters & right sidebar global toggles)
  await studio.getByRole('tab', { name: '角色形象', exact: true }).click();
  const sidebar = page.locator('#appearance-sidebar');
  const sidebarGlobals = sidebar.locator('.airp-studio-collapsible-group').filter({ hasText: '全局形象（已启用' });
  await sidebarGlobals.getByText('全局形象（已启用 3/4）', { exact: true }).waitFor();
  const sidebarActiveRow = sidebarGlobals.locator('article').filter({ hasText: '全局常驻角色' });
  const sidebarDisabledRow = sidebarGlobals.locator('article').filter({ hasText: '停用全局角色' });
  const sidebarOverriddenRow = sidebarGlobals.locator('article').filter({ hasText: '本局覆盖角色' });
  const sidebarRemovedRow = sidebarGlobals.locator('article').filter({ hasText: '本局移除角色' });
  await sidebarActiveRow.getByText('生效中', { exact: true }).waitFor();
  await sidebarDisabledRow.getByText('已停用', { exact: true }).waitFor();
  await sidebarOverriddenRow.getByText('本局覆盖', { exact: true }).waitFor();
  await sidebarRemovedRow.getByText('本局已移除', { exact: true }).waitFor();
  // Toggle a disabled global ON and back OFF directly from the right sidebar
  const sidebarDisabledSwitch = sidebarDisabledRow.getByRole('switch', { name: '启用 停用全局角色 的全局形象', exact: true });
  assert.equal(await sidebarDisabledSwitch.getAttribute('aria-checked'), 'false');
  await sidebarDisabledSwitch.click();
  await page.waitForFunction(() => window.imageFixture.settings().globalAppearances['停用全局角色'].enabled === true);
  await sidebarGlobals.getByText('全局形象（已启用 4/4）', { exact: true }).waitFor();
  await sidebarDisabledRow.getByText('生效中', { exact: true }).waitFor();
  await sidebarDisabledSwitch.click();
  await page.waitForFunction(() => window.imageFixture.settings().globalAppearances['停用全局角色'].enabled === false);
  await sidebarGlobals.getByText('全局形象（已启用 3/4）', { exact: true }).waitFor();
  await sidebarDisabledRow.getByText('已停用', { exact: true }).waitFor();
  // Expand a global row in the right sidebar to inspect details
  await sidebarActiveRow.getByRole('button', { expanded: false }).click();
  await sidebarActiveRow.getByRole('button', { name: '编辑全局档案', exact: true }).waitFor();
  await assertUnifiedFontsAndNoClipping(page, '#appearance-sidebar');

  const overrideCard = sidebar.locator('article').filter({ hasText: '本局覆盖角色' }).first();
  await overrideCard.getByRole('button', { name: '编辑', exact: true }).click();
  const sessionProfileModal = page.getByRole('dialog', { name: '编辑角色形象 · 本局覆盖角色', exact: true });
  await sessionProfileModal.waitFor({ state: 'visible' });
  assert.equal(await sessionProfileModal.getByRole('switch', { name: '启用全局形象', exact: true }).count(), 0);
  await sessionProfileModal.getByRole('button', { name: '取消', exact: true }).click();
  await studio.getByRole('button', { name: '新建角色形象', exact: true }).first().click();
  const profileModal = page.getByRole('dialog', { name: '新建全局角色形象', exact: true });
  await profileModal.waitFor({ state: 'visible' });
  await profileModal.getByLabel('角色姓名', { exact: true }).fill('测试女主');
  await profileModal.getByLabel('发型与发色', { exact: true }).fill('银白长发');
  const draftEnabled = profileModal.getByRole('switch', { name: '启用全局形象', exact: true });
  assert.equal(await draftEnabled.getAttribute('aria-checked'), 'true', 'new globals default to enabled');
  await draftEnabled.click();
  assert.equal(await draftEnabled.getAttribute('aria-checked'), 'false');
  assert.equal(await page.evaluate(() => window.imageFixture.settings().globalAppearances['测试女主']), undefined, 'editor changes are drafts');
  await draftEnabled.click();
  assert.equal(await draftEnabled.getAttribute('aria-checked'), 'true');
  await profileModal.getByRole('button', { name: '保存角色形象', exact: true }).click();
  await profileModal.waitFor({ state: 'hidden' });
  await studio.getByText('测试女主', { exact: true }).waitFor();
  assert.ok(!(await studio.innerText()).includes('[locked]'));
  const profileCard = studio.locator('article').filter({ hasText: '测试女主' });
  const profileEnabled = profileCard.getByRole('switch', { name: '启用 测试女主 的全局形象', exact: true });
  await sidebarGlobals.getByText('全局形象（已启用 4/5）', { exact: true }).waitFor();
  await page.evaluate(() => window.imageFixture.failAppearanceSave('全局形象保存失败'));
  await profileEnabled.click();
  await studio.getByText('全局形象保存失败', { exact: true }).waitFor();
  assert.equal(await profileEnabled.getAttribute('aria-checked'), 'true', 'failed toggles retain the saved enabled state');
  assert.equal(await page.evaluate(() => window.imageFixture.settings().globalAppearances['测试女主'].enabled), true);
  await profileEnabled.click();
  await page.waitForFunction(() => window.imageFixture.settings().globalAppearances['测试女主'].enabled === false);
  assert.equal(await profileEnabled.getAttribute('aria-checked'), 'false');
  assert.equal(await profileCard.getAttribute('data-disabled'), 'true');
  assert.equal(await profileCard.isVisible(), true, 'disabled globals remain in the manager');
  await sidebarGlobals.getByText('全局形象（已启用 3/5）', { exact: true }).waitFor();
  // Status filter chips work cleanly in GlobalAppearanceManager
  await studio.getByRole('button', { name: '已停用（2）', exact: true }).click();
  assert.equal(await studio.locator('article').count(), 2);
  await studio.getByRole('button', { name: '全部（5）', exact: true }).click();
  await profileCard.getByRole('button', { name: '编辑', exact: true }).click();
  const editProfileModal = page.getByRole('dialog', { name: '编辑角色形象 · 测试女主', exact: true });
  await editProfileModal.waitFor({ state: 'visible' });
  assert.equal(await editProfileModal.getByRole('switch', { name: '启用全局形象', exact: true }).getAttribute('aria-checked'), 'false');
  await editProfileModal.getByLabel('发型与发色', { exact: true }).fill('银白短发');
  await editProfileModal.getByRole('button', { name: '保存角色形象', exact: true }).click();
  await editProfileModal.waitFor({ state: 'hidden' });
  assert.equal(await profileEnabled.getAttribute('aria-checked'), 'false', 'editing a disabled global keeps it disabled');
  await profileCard.getByText('银白短发', { exact: true }).waitFor();
  await profileCard.getByRole('button', { name: '编辑', exact: true }).click();
  await editProfileModal.getByRole('switch', { name: '启用全局形象', exact: true }).click();
  assert.equal(await page.evaluate(() => window.imageFixture.settings().globalAppearances['测试女主'].enabled), false, 'editor enable changes wait for save');
  await editProfileModal.getByRole('button', { name: '保存角色形象', exact: true }).click();
  await editProfileModal.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => window.imageFixture.settings().globalAppearances['测试女主'].enabled === true);
  await sidebarGlobals.getByText('全局形象（已启用 4/5）', { exact: true }).waitFor();
  const overrideEnabled = studio.locator('article').filter({ hasText: '本局覆盖角色' }).getByRole('switch', { name: '启用 本局覆盖角色 的全局形象', exact: true });
  await overrideEnabled.click();
  await page.waitForFunction(() => window.imageFixture.settings().globalAppearances['本局覆盖角色'].enabled === false);
  await overrideCard.getByText('本局短发', { exact: true }).waitFor();
  assert.equal(await overrideCard.isVisible(), true, 'disabling a global does not disable its independent session appearance');
  await assertUnifiedFontsAndNoClipping(page, '#studio');

  // Tab 4: 参考图库 (Upload modal check)
  await studio.getByRole('tab', { name: '参考图库', exact: true }).click();
  await studio.getByRole('button', { name: '提取外观', exact: true }).click();
  const referenceProfileModal = page.getByRole('dialog', { name: '新建全局角色形象', exact: true });
  await referenceProfileModal.waitFor({ state: 'visible' });
  assert.equal(await referenceProfileModal.getByRole('switch', { name: '启用全局形象', exact: true }).getAttribute('aria-checked'), 'true', 'reference-created globals default to enabled');
  await referenceProfileModal.getByRole('button', { name: '保存角色形象', exact: true }).click();
  await referenceProfileModal.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => window.imageFixture.settings().globalAppearances['参考图角色'].enabled), true);
  await studio.getByRole('tab', { name: '角色形象', exact: true }).click();
  await studio.locator('article').filter({ hasText: '参考图角色' }).getByRole('switch', { name: '启用 参考图角色 的全局形象', exact: true }).click();
  await page.waitForFunction(() => window.imageFixture.settings().globalAppearances['参考图角色'].enabled === false);
  await studio.getByRole('tab', { name: '参考图库', exact: true }).click();
  await studio.getByRole('button', { name: '提取外观', exact: true }).click();
  const editReferenceModal = page.getByRole('dialog', { name: '编辑角色形象 · 参考图角色', exact: true });
  await editReferenceModal.waitFor({ state: 'visible' });
  assert.equal(await editReferenceModal.getByRole('switch', { name: '启用全局形象', exact: true }).getAttribute('aria-checked'), 'false', 'reference extraction preserves a disabled existing global');
  await editReferenceModal.getByRole('button', { name: '保存角色形象', exact: true }).click();
  await editReferenceModal.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => window.imageFixture.settings().globalAppearances['参考图角色'].enabled), false);
  await studio.getByRole('button', { name: '上传参考图', exact: true }).first().click();
  const uploadModal = page.getByRole('dialog', { name: '上传参考图', exact: true });
  await uploadModal.waitFor({ state: 'visible' });
  await uploadModal.getByRole('button', { name: '取消', exact: true }).click();
  await uploadModal.waitFor({ state: 'hidden' });

  // Tab 5: 作品图库 (Batch manage & permanent delete -> chat missing state & redraw)
  await studio.getByRole('tab', { name: '作品图库', exact: true }).click();
  await studio.getByRole('button', { name: '批量管理', exact: true }).click();
  await studio.getByRole('button', { name: '全选筛选结果', exact: true }).click();
  await studio.getByRole('button', { name: '永久删除（1）', exact: true }).click();
  await page.getByRole('dialog', { name: '永久删除图片文件' }).getByRole('button', { name: '永久删除', exact: true }).click();

  await page.locator('#message [data-image-status="missing"]').waitFor();
  assert.equal(await card.locator('img').count(), 0);
  assert.equal(await page.locator('#message [data-original-image]').count(), 2);
  await card.getByRole('button', { name: '生成图片', exact: true }).click();
  await page.waitForFunction(() => window.imageFixture.redrawCount() === 1);
  await page.locator('#message [data-image-status="pending"]').waitFor();
  // Live SSE background planning: accepted quota progress, completion, and incomplete failures.
  await assertImageQuotaPlanning(page);

  await page.reload();
  assert.equal(await page.evaluate(() => window.imageFixture.settings().activeOnlineChannelId), finalOnlineId);
  assert.equal((await studio.getByRole('combobox', { name: '生图后端', exact: true }).textContent()).trim(), '在线渠道');
  await studio.getByRole('checkbox', { name: '生图构图词典', exact: true }).waitFor();
  assert.equal(await studio.getByRole('checkbox', { name: '生图构图词典', exact: true }).isChecked(), true, 'image worldbook selection persists across reload');
  assert.equal(await studio.getByRole('checkbox', { name: '主对话全局设定', exact: true }).isChecked(), false);
  await studio.getByRole('tab', { name: '角色形象', exact: true }).click();
  await profileCard.getByText('银白短发', { exact: true }).waitFor();
  assert.equal(await profileEnabled.getAttribute('aria-checked'), 'true', 'reenabling persists across a page reload');
  assert.equal(await studio.locator('article').filter({ hasText: '参考图角色' }).getByRole('switch', { name: '启用 参考图角色 的全局形象', exact: true }).getAttribute('aria-checked'), 'false', 'disabled state also persists across a page reload');
  assert.deepEqual(errors, []);
  await page.evaluate(() => window.imageFixture.dispose());
  for (const client of sseClients) client.end();
  console.log('Image studio, live SSE plan card, global appearance enable persistence, plugin switch, pure-image chat view, and zero-clipping typography passed');
  }
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}

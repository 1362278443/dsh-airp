import { build, buildSync } from 'esbuild';
import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';

const libs = buildSync({ entryPoints: ['src/client/chat/frame-libraries.ts'], bundle: true, write: false, platform: 'browser', format: 'iife', minify: true }).outputFiles[0].text;
const bundle = await build({
  entryPoints: ['tests/fixtures/status-bar-browser.tsx'], bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic',
  define: { __AIRP_FRAME_LIBRARIES__: JSON.stringify(libs) },
  plugins: [{ name: 'native-input-fixture', setup(builder) {
    builder.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({ path: 'primitives', namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'import React from "react";export const Input=props=>React.createElement("input",props);export const Tag=({tone,className,children})=>React.createElement("span",{className,"data-tone":tone},children);export const StateDot=({state,className})=>React.createElement("span",{className,"data-state":state,"aria-hidden":"true"});export const DisclosureRow=({title,open,onToggle})=>React.createElement("button",{"aria-expanded":open,onClick:onToggle},title);export const IconChevronDownOutlineRegular=()=>React.createElement("span",{"aria-hidden":true});export const IconRefreshOutlineRegular=IconChevronDownOutlineRegular;', loader: 'js', resolveDir: process.cwd() }));
  } }],
});
const server = createServer((req, res) => {
  if (req.url === '/app.js') { res.setHeader('Content-Type', 'application/javascript'); res.end(bundle.outputFiles[0].text); }
  else { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:12px;color:black;background:white"><main id="root"></main><script src="/app.js"></script></body></html>'); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + server.address().port);
  await page.evaluate(() => {
    document.body.style.fontFamily = 'Georgia, sans-serif';
    document.body.style.setProperty('--dsw-specific-sidebar-fill', 'rgb(249, 250, 251)');
  });
  await page.getByRole('textbox', { name: '消息输入' }).waitFor();
  await page.evaluate(() => window.configured());
  const toggle = page.getByRole('button', { name: '角色状态', exact: true });
  assert.equal(await page.locator('iframe').count(), 0, 'status does not execute before first opening');
  await page.evaluate(() => window.delayStatusHistory());
  await toggle.click();
  const sidebar = page.getByRole('complementary');
  await sidebar.getByRole('heading', { name: '航班状态' }).waitFor();
  assert.equal(await sidebar.evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)', 'status contents leave the native sidebar surface visible');
  const frame = sidebar.frameLocator('iframe');
  const refresh = sidebar.getByRole('button', { name: '刷新状态栏', exact: true });
  await sidebar.getByRole('status', { name: '正在读取页面消息' }).waitFor();
  assert.equal(await sidebar.getByText(/正在加载角色状态|正在加载页面/).count(), 0, 'loading does not insert duplicate status text');
  assert.equal(await refresh.isDisabled(), true, 'refresh remains busy while history is being read');
  assert.equal(await refresh.getAttribute('aria-busy'), 'true');
  assert.equal(await sidebar.locator('iframe').count(), 0, 'unread history does not start authored scripts');
  await page.evaluate(() => window.releaseStatusHistory());
  await frame.locator('#score').filter({ hasText: '9' }).waitFor();
  await page.frames().find(candidate => candidate !== page.mainFrame()).waitForFunction(() =>
    getComputedStyle(document.getElementById('default-font')).fontFamily === 'Georgia, sans-serif', undefined, { timeout: 3000 });
  assert.equal(await frame.locator('#authored-font').evaluate(node => getComputedStyle(node).fontFamily), 'monospace');
  assert.equal(await frame.locator('#counter').evaluate(() => window.count), 1, 'empty conversation runs authored HTML');
  await page.waitForFunction(() => document.querySelector('[data-airp-status-sidebar] button[aria-label="刷新状态栏"]').getAttribute('aria-busy') === 'false');
  assert.equal(await refresh.isEnabled(), true, 'a real ready and height handshake ends loading');
  await frame.locator('#counter').click();
  await page.waitForFunction(() => document.querySelector('iframe').getBoundingClientRect().height > 1000);
  const scroll = sidebar.locator('.airp-status-sidebar-scroll');
  const viewport = await scroll.evaluate(node => ({ height: node.clientHeight, scrollHeight: node.scrollHeight, width: node.clientWidth, scrollWidth: node.scrollWidth }));
  assert.ok(viewport.scrollHeight > viewport.height);
  assert.equal(viewport.scrollWidth, viewport.width, 'sidebar fits the mobile viewport');
  await frame.locator('#tail').scrollIntoViewIfNeeded();
  assert.ok(await scroll.evaluate(node => node.scrollTop > 0), 'the status content scrolls inside the sidebar');
  assert.equal(await page.locator('#outside').evaluate(node => getComputedStyle(node).color), 'rgb(0, 0, 0)');
  assert.equal(await frame.locator('.probe').evaluate(node => getComputedStyle(node).color), 'rgb(0, 0, 255)');
  if (process.env.AIRP_STATUS_BAR_SCREENSHOT) await page.screenshot({ path: process.env.AIRP_STATUS_BAR_SCREENSHOT });
  await toggle.click();
  await sidebar.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('iframe').count(), 1, 'hiding the sidebar keeps the status frame mounted');
  await toggle.click();
  assert.equal(await frame.locator('#counter').evaluate(() => window.count), 2, 'hiding the sidebar retains script state');
  await page.evaluate(() => window.refreshStatus());
  const statusFrame = page.frames().find(candidate => candidate !== page.mainFrame());
  await statusFrame.waitForFunction(() => getVariables().score === 12);
  assert.equal(await frame.locator('#counter').evaluate(() => window.count), 2, 'snapshot refresh retains script state');
  await page.evaluate(() => window.addMessage());
  await frame.locator('#floor').filter({ hasText: /^0$/ }).waitFor();
  assert.equal(await frame.locator('#counter').evaluate(() => window.count), 1, 'new message rebinds the existing bridge');
  await frame.locator('#counter').click();
  await page.evaluate(() => window.switchSession());
  await frame.getByRole('button', { name: '查看次数' }).waitFor();
  assert.equal(await frame.locator('#counter').evaluate(() => window.count), 1, 'switching sessions resets script state');
  await frame.locator('#counter').click();
  await page.evaluate(() => window.delayStatusHistory());
  await refresh.click();
  await sidebar.getByRole('status', { name: '正在读取页面消息' }).waitFor();
  assert.equal(await refresh.isDisabled(), true, 'manual refresh stays busy until the replacement frame is ready');
  await page.evaluate(() => window.releaseStatusHistory());
  await frame.getByRole('button', { name: '查看次数' }).waitFor();
  await page.waitForFunction(() => document.querySelector('[data-airp-status-sidebar] button[aria-label="刷新状态栏"]').getAttribute('aria-busy') === 'false');
  assert.equal(await frame.locator('#counter').evaluate(() => window.count), 1, 'explicit refresh restarts the authored page once');
  await page.evaluate(() => window.failNextStatusHistory());
  await refresh.click();
  await sidebar.getByRole('alert').waitFor();
  assert.equal(await refresh.isEnabled(), true, 'history failure ends loading and allows retry');
  await refresh.click();
  await frame.getByRole('button', { name: '查看次数' }).waitFor();
  await page.waitForFunction(() => document.querySelector('[data-airp-status-sidebar] button[aria-label="刷新状态栏"]').getAttribute('aria-busy') === 'false');
  await page.evaluate(() => window.switchCharacter());
  await sidebar.getByRole('heading', { name: '另一角色状态' }).waitFor();
  await frame.locator('#other').waitFor();
  assert.equal(await page.locator('iframe').count(), 1);
  await page.evaluate(() => window.blank());
  const empty = page.getByText('当前角色未配置状态栏。');
  await empty.waitFor();
  assert.equal(await empty.evaluate(node => getComputedStyle(node.closest('.airp-status-sidebar-empty')).backgroundColor), 'rgba(0, 0, 0, 0)', 'empty status does not paint over the native sidebar either');
  assert.equal(await page.locator('iframe').count(), 0, 'unconfigured cards do not render an iframe');
  await page.evaluate(() => window.editStatus());
  await page.getByRole('textbox', { name: '状态栏标题' }).fill('人物状态');
  await page.getByRole('textbox', { name: '状态栏 HTML' }).fill('<p>状态\n正文</p>');
  const edited = await page.evaluate(() => window.editedCard());
  assert.deepEqual(edited.extensions, { custom: true, dsh_airp: { statusBar: { title: '人物状态', html: '<p>状态\n正文</p>' } } });
  assert.deepEqual(errors, []);
  console.log('Status sidebar browser checks passed: explicit configuration, empty chat, fonts, isolated CSS, mobile scrolling, retained state, refresh, session/character switches and editor.');
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }

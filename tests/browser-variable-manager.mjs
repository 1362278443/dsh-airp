import { register } from 'tsx/esm/api';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
register();
const { Storage } = await import('../src/host/storage/storage.ts'), { AssetService } = await import('../src/host/assets/assets.ts'), { CompatRunner } = await import('../src/host/runtime/compat-runner.ts'), { VariableService } = await import('../src/host/variables/service.ts');
const { packSessionWindow } = await import('../src/shared/core/session-window.ts');
const { contentHash } = await import('../src/host/storage/file-json.ts');
const { variableWriteResponse } = await import('../src/shared/variables/variables.ts');
const root = await mkdtemp(join(tmpdir(), 'airp-tree-browser-')), storage = await Storage.open(root), runner = new CompatRunner(), assets = new AssetService(storage);
await assets.ensureDefaults();
const config = { formatVersion: 1, schema: { type: 'object', properties: { hp: { type: 'number', maximum: 100, readOnly: true }, name: { type: 'string' }, list: { type: 'array', items: { type: 'string' } } }, required: ['hp', 'name', 'list'], additionalProperties: false }, rulesSource: 'registerVariableRules(z.any().transform(s => ({...s,hp:typeof s.hp === "number" ? Math.min(s.hp,100) : s.hp})));' };
const session = storage.createSession({ metadata: { title: 'Browser', worldbookIds: [], legacy: {} }, characterId: null, model: { provider: 'test', model: 'test' }, createdAt: 1, variableDefinition: config, initialization: { sharedSource: 'empty', sharedState: { values: {} }, openings: [], openingId: null, stamp: { nowMs: 1, randomSeed: 'browser' } } });
const initialSession = storage.createSession({ metadata: session.metadata, characterId: null, model: session.model, createdAt: 1, variableDefinition: config, initialization: { sharedSource: 'character', sharedState: { values: { hp: 40, name: 'Mira', list: [] } }, openings: [], openingId: null, stamp: { nowMs: 1, randomSeed: 'initial-browser' } } });
const firstId = randomUUID(), currentId = randomUUID(), firstCandidate = randomUUID(), currentCandidate = randomUUID();
for (let position = 0; position < 60; position++) storage.insertMessage(session.id, position === 0 || position === 58 ? { id: position === 0 ? firstId : currentId, sessionId: session.id, position, revision: 1, role: 'assistant', speaker: 'Mira', selectedCandidateId: position === 0 ? firstCandidate : currentCandidate, candidates: [{ id: position === 0 ? firstCandidate : currentCandidate, source: 'model', text: position === 0 ? '开场' : '当前回复', createdAt: 1, stateAfter: { values: { hp: position === 0 ? 70 : 90, name: 'Mira', list: ['a', 'b', 'c'] } }, worldInfoTiming: {} }] } : { id: randomUUID(), sessionId: session.id, position, revision: 1, role: 'user', speaker: 'User', text: `line ${position}`, extra: {} });
const service = new VariableService(storage, runner), context = { actor: 'user', sessionId: session.id }, writes = [], errors = [];
let failRefresh = false;
async function view(beforePosition, id = session.id) { const record = storage.getSession(id), page = storage.getMessagesPage(id, { beforePosition }), variables = await service.read({ ...context, sessionId: id }, { target: { type: 'session' } }), globals = storage.getGlobals(); return { session: record, ...page, variables: variables.values, globals: globals.values, globalsRevision: globals.revision, display: [], warnings: [], worldbooks: [] }; }
// DSH supplies these primitives at runtime; the package's optional native dependencies
// are absent in standalone browser tests. Keep the tree and RPC/storage stack real.
const nativePrimitives = `import React from 'react';
export const Button=({variant,size,icon,children,...props})=>React.createElement('button',{type:'button',...props},icon,children);
export const Input=({icon,...props})=>React.createElement('input',props);
export const Checkbox=({label,checked,onChange,...props})=>React.createElement('label',{},React.createElement('input',{type:'checkbox',checked,onChange:e=>onChange(e.target.checked),...props}),label);
export const DisclosureRow=({title,open,expandable,onToggle,expandOnRowClick,children})=>React.createElement('div',{},React.createElement('button',{type:'button','aria-expanded':open,onClick:expandable&&expandOnRowClick?onToggle:undefined},title),open&&children);
export const Modal=({open,title,footer,closeLabel,onClose,children})=>open?React.createElement('div',{role:'dialog','aria-label':title},React.createElement('h2',{},title),React.createElement('button',{type:'button','aria-label':closeLabel,onClick:onClose},'×'),children,footer):null;
export const JsonTree=()=>null;
export const Tag=({children,...props})=>React.createElement('span',props,children);
export const StateDot=()=>null;
export const AnimatedRows=({children,className,role,label})=>React.createElement('div',{className,role,'aria-label':label},children);
export const Menu=({open,anchor,items=[],onSelect})=>React.createElement(React.Fragment,{},anchor,open?React.createElement('div',{role:'menu'},items.filter(i=>!i.type).map(i=>React.createElement('button',{key:i.id,type:'button',role:'menuitem',disabled:i.disabled,onClick:()=>onSelect?.(i.id)},i.label))):null);
export const MenuSurface=React.forwardRef(({children,className,style},ref)=>React.createElement('div',{ref,className,style},children));
export const MenuItemButton=({current,disabled,onSelect,children})=>React.createElement('button',{type:'button',role:'menuitem',disabled,'aria-current':current||undefined,onClick:onSelect},children);
export const useDismissOnOutsidePointer=()=>{};
export const MENU_TRANSITION_MS={enter:40,dismiss:80,replace:10,prepare:20};
export const SegmentedTabs=({items,value,onChange,label})=>React.createElement('div',{role:'tablist','aria-label':label},items.map(item=>React.createElement('button',{key:item.value,role:'tab',id:item.id,'aria-controls':item.panelId,'aria-selected':value===item.value,tabIndex:value===item.value?0:-1,onClick:()=>onChange(item.value),onKeyDown:e=>{if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();const next=items[(items.findIndex(i=>i.value===item.value)+(e.key==='ArrowRight'?1:items.length-1))%items.length];onChange(next.value);document.getElementById(next.id)?.focus();}}},item.label)));
export const IconPlusOutlineRegular=()=>null,IconSearchOutlineRegular=()=>null,IconChevronDownOutlineRegular=()=>null,IconChevronRightOutlineRegular=()=>null,IconChevronLeftOutlineRegular=()=>null,IconCheckOutlineRegular=()=>null,IconCloseOutlineRegular=()=>null,IconEditOutlineRegular=()=>null,IconTrashOutlineRegular=()=>null,IconQuestionOutlineRegular=()=>null,IconDragHandleOutlineRegular=()=>null;`;
const bundle = await build({ entryPoints: ['tests/fixtures/variable-manager-browser.tsx'], bundle: true, write: false, format: 'esm', platform: 'browser', jsx: 'automatic', plugins: [{ name: 'native-primitives-fixture', setup(b) { b.onResolve({filter:/^@deepseek-ai\/dsh-client-ui-primitives$/},()=>({path:'primitives',namespace:'fixture'})); b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:nativePrimitives,loader:'js',resolveDir:process.cwd()})); } }] });
const json = (res, value) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };
const server = createServer(async (req, res) => {
 try {
  if (req.url === '/app.js') { res.setHeader('Content-Type', 'application/javascript'); res.end(bundle.outputFiles[0].text); return; }
  if (req.url === '/fail-refresh') { failRefresh = true; json(res, {}); return; }
  if (req.url === '/generation-on' || req.url === '/generation-off') { const live = storage.getSession(session.id); live.activeAttemptId = req.url === '/generation-on' ? randomUUID() : null; storage.saveSession(session.id, live.revision, live, { allowActiveAttempt: true }); json(res, {}); return; }
  if (req.url === '/new-snapshot') { const id = randomUUID(), candidateId = randomUUID(); storage.insertMessage(session.id, { id, sessionId: session.id, position: 60, revision: 1, role: 'assistant', speaker: 'Mira', selectedCandidateId: candidateId, candidates: [{ id: candidateId, source: 'model', text: 'new reply', createdAt: 2, stateAfter: { values: { hp: 88, name: 'Mira', list: ['a', 'b', 'c'] } }, worldInfoTiming: {} }] }); json(res, {}); return; }
  if (req.url === '/bump') { const message = storage.getMessage(session.id, currentId); message.candidates[0].stateAfter.values.hp = 95; storage.saveMessage(session.id, message.revision, message); json(res, {}); return; }
  if (req.url === '/api/airp/rpc') {
   let body = ''; for await (const bytes of req) body += String(bytes); const input = JSON.parse(body);
   let value;
   if (input.op === 'getSession' || input.op === 'getMessagesPage') { if (failRefresh) { failRefresh = false; throw Error('fixture history refresh unavailable'); } value = packSessionWindow(await view(input.beforePosition, input.sessionId), contentHash, { base: input.snapshotCache?.base, known: input.snapshotCache?.messages }); }
   else if (input.op === 'variables.get') value = await service.read({ ...context, sessionId: input.sessionId }, { target: input.target });
   else if (input.op === 'variables.update') { writes.push(structuredClone(input)); value = variableWriteResponse(await service.update({ ...context, sessionId: input.sessionId }, { target: input.target, operations: input.operations, expectedRevision: input.expectedRevision }),input.responseMode); }
   else throw new Error(`unexpected operation ${input.op}`);
   json(res, { ok: true, value }); return;
  }
  res.setHeader('Content-Type', 'text/html'); res.end('<html lang="zh"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{--dsw-alias-label-primary:#202020;--dsw-alias-label-secondary:#666;--dsw-alias-label-tertiary:#888;--dsw-alias-bg-layer-1:#fff;--dsw-alias-bg-layer-2:#f8f8fa;--dsw-alias-bg-layer-3:#f5f5f7;--dsw-alias-border-l2:#ddd;--dsw-alias-border-l3:#ccc;--dsw-alias-border-l4:#bbb;--dsw-alias-state-business-primary:#4d6bfe;--dsw-alias-state-error-primary:#cf3030;--dsw-alias-interactive-bg-hover:#eff2ff;--dsw-radius-md:8px;--ds-font-family-code:monospace}body{margin:0;background:#fff;font:14px/1.6 Arial,sans-serif;color:#202020}</style></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
 } catch (error) { json(res, { ok: false, error: { code: error.code ?? 'invalid-request', message: error.message } }); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
 const page = await browser.newPage({ viewport: { width: 1100, height: 800 } }); page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(5000);
 await page.goto(`http://127.0.0.1:${server.address().port}#${session.id}`); await page.waitForFunction(() => window.ready);
 await page.getByRole('tab', { name: '当前聊天', exact: true }).waitFor();
 await page.getByRole('tab', { name: '全局', exact: true }).click();
 await page.getByRole('tab', { name: '历史回复', exact: true }).click();
 await page.getByRole('button', { name: '加载更早消息' }).click();
 await page.waitForFunction(() => window.controller.snapshot().current.messages.length === 60);
 const pickCombo = async (label, match) => {
  await page.getByRole('combobox', { name: label, exact: true }).click();
  await page.getByRole('menuitem').filter({ hasText: match }).first().click();
 };
 await pickCombo('历史回复', '开场');
 await pickCombo('备选回复', '备选 1');
 const row = name => page.locator(`.airp-ntree-node[data-path="${encodeURIComponent('/' + name)}"]`); const hp = () => row('hp').locator('.airp-ntree-value');
 await hp().waitFor(); assert.equal((await hp().textContent()).trim(), '70');
 // Clicking the row key selects without entering edit; clicking the scalar value directly enters edit.
 await row('hp').locator('.airp-ntree-key').click();
 assert.equal(await row('hp').getAttribute('aria-selected'), 'true');
 assert.equal(await page.locator('.airp-ntree-edit').count(), 0, 'clicking key selects without opening editor');
 await hp().click();
 const input = page.locator('.airp-ntree-edit .airp-ntree-input'); await input.waitFor();
 await input.fill('75'); assert.equal(writes.length, 0, 'typing alone cannot write'); await input.press('Enter');
 await page.getByRole('status').filter({ hasText: /^已保存$/ }).waitFor();
 await page.waitForFunction(() => window.editState.busy === false);
 assert.equal(storage.getMessage(session.id, firstId).candidates[0].stateAfter.values.hp, 75);
 assert.equal(storage.getMessage(session.id, currentId).candidates[0].stateAfter.values.hp, 90, 'history edits do not propagate');
 assert.equal(await page.evaluate(() => window.controller.snapshot().current.messages.length), 60, 'saving retains loaded older messages');
 // One-step Undo reverts the edit cleanly.
 const undoBtn = page.getByRole('button', { name: '撤销', exact: true });
 assert.equal(await undoBtn.isDisabled(), false);
 await undoBtn.click();
 await page.getByRole('status').filter({ hasText: /^已保存$/ }).waitFor();
 assert.equal(storage.getMessage(session.id, firstId).candidates[0].stateAfter.values.hp, 70, 'undo restores prior value');
 assert.equal(await undoBtn.isDisabled(), true);
 // Re-apply 75 for downstream checks.
 await hp().click(); await input.waitFor(); await input.fill('75'); await input.press('Enter');
 await page.getByRole('status').filter({ hasText: /^已保存$/ }).waitFor();
 await page.getByRole('tab', { name: '当前聊天', exact: true }).click(); await hp().waitFor();
 assert.equal(await undoBtn.isDisabled(), true, 'switching target clears undo stack');
 assert.equal((await hp().textContent()).trim(), '90', 'session target resolves an earlier assistant after a trailing user');
 await hp().dblclick(); await input.waitFor(); await input.fill('1'); await input.press('2'); await input.press('0');
 assert.equal(writes.length, 3, 'keyboard characters never generate requests'); await input.press('Enter');
 await page.waitForFunction(() => window.editState.busy === false && window.controller.snapshot().current.variables.hp === 100);
 assert.equal((await hp().textContent()).trim(), '100', 'server rule corrections are canonical');
 assert.deepEqual(writes[3].operations, [{ op: 'replace', path: 'hp', value: 120 }]);
 // Switching scopes destroys expanded/editor state and failed drafts from the prior target.
 await hp().click(); await input.waitFor();
 await page.getByRole('tab', { name: '全局', exact: true }).click();
 assert.equal(await row('hp').count(), 0); assert.equal(await input.count(), 0);
 await page.getByRole('tab', { name: '当前聊天', exact: true }).click(); await hp().waitFor();
 // Generation freezes current and explicit historical snapshots, including a native-only running flag.
 await page.evaluate(() => window.running(true)); await hp().click(); assert.equal(await input.count(), 0);
 await page.getByRole('tab', { name: '历史回复', exact: true }).click(); await hp().waitFor(); await hp().click(); assert.equal(await input.count(), 0);
 assert.equal(writes.length, 4);
 await page.evaluate(() => window.running(false));
 await page.evaluate(async () => { await fetch('/generation-on'); await window.controller.select(location.hash.slice(1)); });
 await hp().click(); assert.equal(await input.count(), 0, 'active attempt locks snapshots even without running flag');
 await page.evaluate(async () => { await fetch('/generation-off'); await window.controller.select(location.hash.slice(1)); });
 // Failed values remain visible beside an error and a retry only submits the failed item.
 await page.getByRole('tab', { name: '当前聊天', exact: true }).click(); await hp().waitFor();
 await row('name').locator('.airp-ntree-value').click(); await input.waitFor(); await input.fill('3'); await input.press('Enter');
 await page.getByRole('button', { name: '重试此项' }).waitFor();
 assert.equal((await row('name').locator('.airp-ntree-value').textContent()).trim(), '3');
 await page.getByRole('button', { name: '重试此项' }).click(); await page.waitForFunction(() => window.editState.busy === false);
 assert.deepEqual(writes.at(-1).operations, [{ op: 'replace', path: 'name', value: 3 }]);
 if (process.env.AIRP_VARIABLE_SCREENSHOTS) { await mkdir(process.env.AIRP_VARIABLE_SCREENSHOTS, { recursive: true }); await page.screenshot({ path: join(process.env.AIRP_VARIABLE_SCREENSHOTS, 'desktop-errors.png') }); }
 await page.getByRole('button', { name: 'name', exact: true }).click();
 assert.equal(await row('name').getAttribute('aria-selected'), 'true', 'error paths select the failed tree row');
 await row('name').locator('.airp-ntree-value').click(); await input.waitFor(); await input.fill('Mira'); await input.press('Enter');
 await page.getByRole('status').filter({ hasText: /^已保存$/ }).waitFor(); assert.equal(await page.getByRole('button', { name: '重试此项' }).count(), 0, 'a new edit clears only its own failed draft');
 // A revision changing during a keyboard draft must reject the old edit revision and clear undo.
 await hp().click(); await input.waitFor(); await input.fill('80');
 await page.evaluate(async () => { await fetch('/bump'); await window.controller.select(location.hash.slice(1)); });
 assert.equal(await input.inputValue(), '80', 'external snapshots preserve active keyboard drafts');
 await input.press('Enter'); await page.getByRole('status').filter({ hasText: /修改未保存/ }).waitFor();
 assert.equal(storage.getMessage(session.id, currentId).candidates[0].stateAfter.values.hp, 95, 'a stale draft cannot overwrite the current snapshot');
 assert.equal(await page.getByRole('button', { name: '重试此项' }).count(), 0);
 await page.getByRole('button', { name: '重新读取' }).click(); await page.getByRole('status').filter({ hasText: /已重新读取/ }).waitFor();
 assert.equal(await undoBtn.isDisabled(), true, 'reload clears undo stack');
 assert.equal((await hp().textContent()).trim(), '95');
 await page.evaluate(async () => { await fetch('/fail-refresh'); });
 await hp().click(); await input.waitFor(); await input.fill('120'); await input.press('Enter');
 await page.getByRole('status').filter({ hasText: /^已保存$/ }).waitFor();
 assert.equal((await hp().textContent()).trim(), '100', 'committed canonical values survive a failed history refresh');
 assert.equal(storage.getMessage(session.id, currentId).candidates[0].stateAfter.values.hp, 100);
 // Root tree actions expose structured insertion with Chinese default field name and container delete confirmation.
 await page.getByRole('tab', { name: '全局', exact: true }).click(); await page.getByRole('tree').waitFor();
 assert.equal(await page.getByRole('button', { name: /Edit object|Edit array|Extract|Transform|^Remove$/ }).count(), 0);
 await page.getByRole('button', { name: '新增字段', exact: true }).click();
 const addVal = page.getByLabel('新增字段值', { exact: true }); await addVal.waitFor();
 await addVal.fill('{"shared":1}'); await addVal.press('Enter');
 await page.getByRole('status').filter({ hasText: /^已保存$/ }).waitFor();
 assert.deepEqual(writes.at(-1).operations, [{ op: 'insert', path: '', key: '新字段', value: { shared: 1 } }]);
 // Deleting a non-empty container prompts confirmation before removing.
 await page.getByRole('button', { name: '删除 新字段', exact: true }).click();
 const delContainer = page.getByRole('dialog', { name: '删除整个字段？' }); await delContainer.waitFor();
 await delContainer.getByRole('button', { name: '取消', exact: true }).click();
 assert.equal(await row('新字段').count(), 1, 'canceling container delete keeps node');
 await page.getByRole('button', { name: '删除 新字段', exact: true }).click();
 await delContainer.getByRole('button', { name: '删除', exact: true }).click();
 await page.getByRole('status').filter({ hasText: /^已保存$/ }).waitFor();
 assert.equal(await row('新字段').count(), 0, 'confirming container delete removes node');
 // Desktop and narrow layouts keep status, errors and keyboard focus visible.
 const screenshots = process.env.AIRP_VARIABLE_SCREENSHOTS;
 if (screenshots) { await page.getByRole('tab', { name: '当前聊天', exact: true }).click(); await hp().waitFor(); await page.screenshot({ path: join(screenshots, 'desktop.png') }); }
 await page.setViewportSize({ width: 390, height: 844 });
 await page.getByRole('tab', { name: '当前聊天', exact: true }).focus(); await page.keyboard.press('ArrowLeft');
 assert.equal(await page.getByRole('tab', { name: '全局', exact: true }).getAttribute('aria-selected'), 'true');
 assert.equal(await page.evaluate(() => document.activeElement?.textContent), '全局');
 assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'narrow page must not overflow');
 await page.getByRole('tab', { name: '历史回复', exact: true }).click(); await hp().waitFor();
 assert.equal(await page.getByRole('combobox', { name: '历史回复', exact: true }).getAttribute('data-value'), firstId, 'historical selector retains its explicit target after an external recent-page refresh');
 assert.equal(await page.getByRole('combobox', { name: '备选回复', exact: true }).getAttribute('data-value'), firstCandidate);
 if (screenshots) await page.screenshot({ path: join(screenshots, 'narrow.png') });
 assert.equal(await page.locator('.jse-mode-text,.jse-mode-table,.cm-editor,textarea').count(), 0, 'there is no JSON text mode');
 await page.evaluate(() => window.unmount()); await page.waitForFunction(() => !document.querySelector('.airp-ntree'));
 await page.evaluate(() => window.mount()); await hp().waitFor();
 await row('name').locator('.airp-ntree-value').click(); await input.waitFor(); await input.fill('3'); await input.press('Enter');
 await page.getByRole('button', { name: '重试此项' }).waitFor();
 await page.evaluate(async () => { await fetch('/new-snapshot'); await window.controller.select(location.hash.slice(1)); });
 await page.waitForFunction(() => document.querySelector('[data-path="%2Fhp"] .airp-ntree-value')?.textContent.trim() === '88');
 assert.equal(await page.getByRole('button', { name: '重试此项' }).count(), 0, 'failed drafts cannot be retried against a different current source');
 assert.equal((await row('name').locator('.airp-ntree-value').textContent()).trim(), 'Mira', 'failed values cannot migrate into another snapshot');
 await page.evaluate(id => window.controller.select(id), initialSession.id);
 await page.getByRole('status').filter({ hasText: /尚无可编辑的历史记录/ }).waitFor();
 await hp().waitFor(); assert.equal((await hp().textContent()).trim(), '40'); await hp().click(); assert.equal(await input.count(), 0, 'initialization sources are readable but not writable');
 assert.deepEqual(errors, []);
 console.log('Browser variable manager: desktop/narrow, click-to-edit, one-step undo, container delete confirm, target lifecycle, completed autosave, canonical corrections, history isolation/paging, generation locks, failed-only retry, error selection and TREE-only checks passed.');
} catch (error) { const page = browser.contexts()[0]?.pages()[0]; console.log('Diagnostic', writes, errors, page && await page.locator('main').innerText()); throw error; } finally { await browser.close(); await new Promise(resolve => server.close(resolve)); await runner.close(); storage.close(); await rm(root, { recursive: true, force: true }); }

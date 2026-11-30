import { build } from 'esbuild';
import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { Storage } from '../src/host/storage/storage.ts';
import { AssetService } from '../src/host/assets/assets.ts';
import { Sessions } from '../src/host/runtime/sessions.ts';
import { contentHash } from '../src/host/storage/file-json.ts';
import { packSessionWindow, usesSessionWindow } from '../src/shared/core/session-window.ts';
import { readRuntimeHistoryPage } from '../src/host/runtime/message-runtime.ts';
import { CompatRunner } from '../src/host/runtime/compat-runner.ts';
import { variableWriteResponse } from '../src/shared/variables/variables.ts';

const root = await mkdtemp(join(tmpdir(), 'airp-history-browser-')), storage = await Storage.open(root), assets = new AssetService(storage), runner = new CompatRunner();
const sessions = new Sessions(storage, assets, runner, { defaultSelection: () => ({ provider: 'test', model: 'test' }), validate: async () => ({}) });
await assets.ensureDefaults();
const character = (await assets.importAsset('character', new TextEncoder().encode('{"name":"Mira","first_mes":""}'), 'json')).assets[0];
const book = (await assets.importAsset('worldbook', new TextEncoder().encode('{"name":"Lore","entries":{}}'), 'json')).assets[0];
const session = storage.createSession({ metadata: { title: 'Browser', worldbookIds: [book.id], legacy: {} }, characterId: character.id, model: { provider: 'test', model: 'test' }, createdAt: 1, variableDefinition: { formatVersion: 1, schema: { type: 'object', properties: { score: { type: 'number' } }, additionalProperties: false } }, initialization: { sharedSource: 'empty', sharedState: { values: {} }, openings: [], openingId: null, stamp: { nowMs: 1, randomSeed: 'browser' } } });
const firstId = randomUUID(), messageId = randomUUID(), candidateId = randomUUID();
for (let position = 0; position < 100; position++) storage.insertMessage(session.id, { id: position === 0 ? firstId : randomUUID(), sessionId: session.id, position, revision: 1, role: 'user', speaker: 'User', text: `line ${position}`, extra: {} });
storage.insertMessage(session.id, { id: messageId, sessionId: session.id, position: 100, revision: 1, role: 'assistant', speaker: 'Mira', selectedCandidateId: candidateId, candidates: [{ id: candidateId, source: 'model', text: 'reply', createdAt: 1, stateAfter: { values: { score: 4 } }, worldInfoTiming: {} }] });
const html = '<html><body><button id="counter" onclick="this.textContent=++window.counter">count</button><button id="read" onclick="getWorldbook(\'Lore\').then(()=>{document.getElementById(\'history\').textContent=getChatMessages(0)[0]?.message??\'missing\';document.getElementById(\'history\').setAttribute(\'data-read\',\'done\');})">read</button><button id="mutate" onclick="replaceVariables({score:5},{type:\'chat\'}).then(()=>{document.getElementById(\'history\').textContent=getChatMessages(0)[0]?.message??\'missing\';document.getElementById(\'score\').textContent=getVariables({type:\'chat\'}).score;})">mutate</button><div id="history"></div><div id="score"></div><script>window.counter=1;document.getElementById("score").textContent=getVariables({type:"chat"}).score;document.getElementById("history").textContent=getChatMessages(0)[0]?.message??"missing";</script></body></html>';
const editedHtml = html.replace('<body>', '<body data-edited="true">').replace('<script>', '<script>parent.postMessage({type:"edited-body-boot",score:getVariables({type:"chat"}).score},"*");');
const source = `import React from 'react';import{createRoot}from'react-dom/client';import{flushSync}from'react-dom';import{Controller}from'${resolve('src/client/core/controller.ts')}';import{observeNativeMessageHistory}from'${resolve('src/client/chat/native-message-history.ts')}';import{MessageFrame}from'${resolve('src/client/chat/MessageFrame.tsx')}';
const id=${JSON.stringify(session.id)},messageId=${JSON.stringify(messageId)},candidateId=${JSON.stringify(candidateId)};
const controller=new Controller(async id=>id,async()=>{},()=>false);window.controller=controller;window.historyDeliveries=0;window.bodyBoots=[];addEventListener('message',event=>{if(event.data?.type==='edited-body-boot')window.bodyBoots.push(event.data.score);});
const originalFetch=window.fetch.bind(window);window.fetch=async(...args)=>{const response=await originalFetch(...args);if(String(args[0]).includes('api/airp/rpc')){const input=JSON.parse(args[1].body);if(input.method==='getSnapshot'||input.op==='getRuntimeHistoryPage'){await response.clone().json();window.historyDeliveries++;}}return response;};
await controller.select(id);const root=createRoot(document.getElementById('frame'));let showing=false,automatic=true,renderedSnapshot=controller.snapshot().current.runtime,renderedText=${JSON.stringify(html)};let identity={token:crypto.randomUUID(),sessionId:id,messageId,candidateId,part:0};
function render(){if(showing)root.render(React.createElement(MessageFrame,{controller,text:renderedText,identity,snapshot:renderedSnapshot}));}
controller.subscribe(()=>{document.getElementById('loaded').textContent=String(controller.snapshot().current?.messages.length??0);if(automatic&&showing){renderedSnapshot=controller.snapshot().current.runtime;render();}});
window.mountFrame=()=>{showing=true;automatic=true;renderedSnapshot=controller.snapshot().current.runtime;render();};
window.unmountFrame=()=>{showing=false;root.render(null);};window.mountPending=()=>{showing=true;automatic=false;identity={...identity,token:crypto.randomUUID()};renderedSnapshot=structuredClone(controller.snapshot().current.runtime);render();};
window.refreshFrame=()=>{automatic=true;renderedSnapshot=controller.snapshot().current.runtime;render();};
window.cloneFrameIdentity=()=>{identity={...identity};flushSync(render);};
window.editFrame=()=>{renderedText=${JSON.stringify(editedHtml)};flushSync(render);};
window.updateCurrent=async()=>{const value=await(await fetch('/bump')).json();controller.update({current:value});};
window.scrollTo(0,document.body.scrollHeight);observeNativeMessageHistory(document.getElementById('older'),controller,id,${JSON.stringify(firstId)},0);document.getElementById('loaded').textContent=String(controller.snapshot().current.messages.length);window.ready=true;`;
const native = await readFile(resolve('node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/index.js'), 'utf8');
const controls = (native.split('//#region lib/types/RiskConfirmation.js')[0] +
  native.match(/\/\/#region lib\/types\/Toast.js[\s\S]*?\/\/#endregion/)[0])
  .split('\n').filter(line => !line.startsWith('import ') ||
    /from ["'](react(?:\/jsx-runtime)?|react-dom|clsx|@deepseek-ai\/dsh-util-workspace-path)["']|from ["']\.\/.*\.module\.css["']/.test(line)).join('\n');
const exports = native.match(/export \{([^}]+)\};/s)[1].split(',').map(name => name.trim())
  .filter(name => new RegExp('^(?:var|function|class|const) ' + name + '[ (={]', 'm').test(controls));
const bundle = await build({ stdin: { contents: source, loader: 'jsx', resolveDir: process.cwd() }, bundle: true,
  write: false, outdir: join(root, 'browser'), loader: { '.css': 'local-css' }, format: 'esm', platform: 'browser', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' }, plugins: [{ name: 'installed-native-controls', setup(builder) {
    builder.onLoad({ filter: /dsh-client-ui-primitives\/lib\/index\.js$/ }, () => ({
      contents: controls + '\nexport {' + exports.join(',') + '};', loader: 'js',
      resolveDir: resolve('node_modules/@deepseek-ai/dsh-client-ui-primitives/lib'),
    }));
  } }],
});
let pageReads = 0, historyReads = 0, holdNext = false, held = null;const variableAcks=[];
const json = (res, value) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };
const server = createServer(async (req, res) => {
 try {
  if (req.url === '/app.js') { res.setHeader('Content-Type', 'application/javascript'); res.end(bundle.outputFiles.find(file => file.path.endsWith('.js')).text); return; }
  if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(bundle.outputFiles.find(file => file.path.endsWith('.css')).text); return; }
  if (req.url === '/hold') { holdNext = true; json(res, {}); return; }
  if (req.url === '/held') { json(res, { held: !!held }); return; }
  if (req.url === '/release') { if (held) { json(held.res, held.value); held = null; } json(res, {}); return; }
  if (req.url === '/bump') { const record = storage.getMessage(session.id, messageId); record.candidates[0].stateAfter.values = { score: 9 };record.candidates[0].text=`history revision ${record.revision}`; storage.saveMessage(session.id, record.revision, record); json(res, await sessions.getSession(session.id)); return; }
  if (req.url === '/api/airp/rpc') {
   let body = ''; for await (const bytes of req) body += String(bytes); const request = JSON.parse(body);
   let value;
   if (request.op === 'getSession') value = await sessions.getSession(request.sessionId);
   else if (request.op === 'getMessagesPage') { pageReads++; value = await sessions.getSession(request.sessionId, undefined, undefined, { beforePosition: request.beforePosition }); }
   else if (request.op === 'messageRuntime') { const { op, snapshotCache, ...input } = request;if(request.method==='getSnapshot')historyReads++; value = await sessions.messageRuntime(input); }
   else if (request.op === 'getRuntimeHistoryPage') { historyReads++; value = await readRuntimeHistoryPage(storage, request); }
   else if (request.op === 'variables.get' || request.op === 'variables.update' || request.op === 'variables.replace') {
    const { op, sessionId, ...input } = request, context = { actor: 'user', sessionId };
    value = op === 'variables.get' ? await sessions.variables.read(context, input) : op === 'variables.update' ? await sessions.variables.update(context, input) : await sessions.variables.replace(context, input);
    if(op!=='variables.get'){value=variableWriteResponse(value,input.responseMode);variableAcks.push(value);}
   }
   else throw new Error('unexpected fixture operation');
   if (usesSessionWindow(request.op)) value = packSessionWindow(value, contentHash, { base: request.snapshotCache?.base, known: request.snapshotCache?.messages });
   const response = { ok: true, value };
   if ((request.method === 'getSnapshot' || request.op === 'getRuntimeHistoryPage') && holdNext) { holdNext = false; held = { res, value: response }; return; }
   json(res, response); return;
  }
  res.setHeader('Content-Type', 'text/html'); res.end('<html><head><link rel="stylesheet" href="/app.css"></head><body><div id="older" style="height:100px">older row</div><div style="height:2400px"></div><div id="loaded"></div><div id="frame"></div><script type="module" src="/app.js"></script></body></html>');
 } catch (error) { json(res, { ok: false, error: { code: 'invalid-request', message: error.message } }); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
 const page = await browser.newPage({ viewport: { width: 900, height: 600 } }), errors = []; page.on('pageerror', error => errors.push(error.message));
 await page.goto(`http://127.0.0.1:${server.address().port}`); await page.waitForFunction(() => window.ready === true);
 assert.equal(await page.locator('#loaded').textContent(), '50'); assert.equal(pageReads, 0, 'offscreen historical row must not fetch');
 await page.evaluate(() => scrollTo(0, 0)); await page.waitForFunction(() => window.controller.snapshot().current.messages.some(message => message.position === 0)); assert.equal(pageReads, 1);
 await page.evaluate(() => { scrollTo(0, document.body.scrollHeight); window.mountFrame(); });
 const frame = page.frameLocator('iframe'); await frame.locator('#history').waitFor(); assert.equal(await frame.locator('#history').textContent(), 'line 0');
 await frame.locator('#counter').click(); assert.equal(await frame.locator('#counter').evaluate(() => window.counter), 2);
 assert.equal(await page.evaluate(() => {
  const original = document.querySelector('iframe');
  window.cloneFrameIdentity();
  return document.querySelector('iframe') === original;
 }), true, 'recreating an equivalent frame identity must not detach the page');
 await frame.locator('#read').click(); await frame.locator('#history[data-read="done"]').waitFor(); assert.equal(await frame.locator('#history').textContent(), 'line 0');
 const readsBeforeWrite=historyReads;await frame.locator('#mutate').click(); await frame.locator('#score').filter({ hasText: '5' }).waitFor(); assert.equal(await frame.locator('#history').textContent(), 'line 0'); assert.equal(await frame.locator('#counter').evaluate(() => window.counter), 2);assert.equal(historyReads,readsBeforeWrite,'confirmed variable writes retain complete history without fetching it again');assert.equal(variableAcks.at(-1).kind,'delta');assert.equal(Object.hasOwn(variableAcks.at(-1),'values'),false);
 await page.evaluate(async () => { await fetch('/hold'); await window.updateCurrent(); });
 await page.waitForFunction(async () => (await(await fetch('/held')).json()).held);
 await page.evaluate(() => window.editFrame());
 assert.equal((await page.locator('iframe').getAttribute('srcdoc')).includes('data-edited="true"'), false, 'the edited document must wait for current full history');
 assert.deepEqual(await page.evaluate(() => window.bodyBoots), [], 'a same-identity edited body must not boot before current full history arrives');
 assert.equal(await frame.locator('#counter').evaluate(() => window.counter), 2, 'pending history must preserve the existing page');
 await page.evaluate(async () => { await fetch('/release'); });
 await page.waitForFunction(() => window.bodyBoots.length > 0);
 assert.deepEqual(await page.evaluate(() => window.bodyBoots), [9], 'the edited script must boot once with the current score');
 assert.equal(await frame.locator('#history').textContent(), 'line 0'); assert.equal(await frame.locator('#counter').evaluate(() => window.counter), 1);
 await page.evaluate(() => window.unmountFrame()); await page.waitForFunction(() => !document.querySelector('iframe'));
 await page.evaluate(async () => { await fetch('/hold'); window.mountPending(); });
 await page.waitForFunction(async () => (await(await fetch('/held')).json()).held);
 const deliveries = await page.evaluate(() => window.historyDeliveries);
 await page.evaluate(async () => { await window.updateCurrent(); await fetch('/release'); });
 await page.waitForFunction(count => window.historyDeliveries > count, deliveries); await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())));
 assert.equal(await page.locator('iframe').count(), 0, 'stale pending history must not boot authored code');
 await page.evaluate(() => window.refreshFrame()); await frame.locator('#score').filter({ hasText: '9' }).waitFor(); assert.equal(await frame.locator('#counter').evaluate(() => window.counter), 1);
 assert.deepEqual(errors, []);
 console.log('Browser history: real IntersectionObserver paging, full read/mutation history, retained iframe script state, same-identity body edit gating, and stale boot gating passed.');
} finally { if (held) json(held.res, held.value); await browser.close(); await new Promise(resolve => server.close(resolve)); await runner.close(); storage.close(); await rm(root, { recursive: true, force: true }); }

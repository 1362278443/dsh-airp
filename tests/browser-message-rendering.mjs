import { build, buildSync } from 'esbuild';
import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

const libraries = buildSync({
  entryPoints: ['src/client/chat/frame-libraries.ts'],
  bundle: true, write: false, platform: 'browser', format: 'iife', minify: true,
}).outputFiles[0].text;
const authored = `<html><head><style>
#vars { font-family: monospace; }
html.card-surface { background: rgb(24, 35, 46); }
</style><script>
window.boot = {
  state: document.readyState,
  message: getChatMessages(getCurrentMessageId())[0].message,
  score: getVariables({type:'message'}).score,
  libraries: [typeof jQuery, typeof _.get, typeof z.object],
};
window.counter = 1;
window.edits = [];
eventOn(tavern_events.MESSAGE_UPDATED, id => {
  const message = getChatMessages(id)[0].message;
  window.edits.push(message);
  document.getElementById('raw').textContent = message;
});
addEventListener('DOMContentLoaded', () => { window.domReady = true; });
eventOn('probe:response', value => { window.earlyEvent = [value, window.domReady === true]; });
getInputText().then(value => { window.earlyRpc = [value, window.domReady === true]; });
eventEmit('probe:boot', 'early');
</script><script defer src="/deferred-fixture.js"></script></head><body>
<button id="counter" onclick="this.textContent = ++window.counter">count</button>
<button id="grow" onclick="document.body.style.minHeight = '300px'">grow</button>
<div id="raw"></div><div id="vars"></div><script>
document.getElementById('raw').textContent = window.boot.message;
document.getElementById('vars').textContent = window.boot.score;
document.body.style.minHeight = '200px';
</script></body></html>`;
const text = `Before **bold**\n\n<style>.probe{color:rgb(0,0,255)}</style><div class="probe"><a href="#outside">fragment link</a> <code>example</code></div>\n\n\`\`\`\`html\n${authored}\n\`\`\`\`\n\nAfter`;
const source = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { MessageContent } from '${resolve('src/client/chat/MessageContent.tsx')}';
import { configureMessageRuntime, handleFrameRequest, registerFrameEvents } from '${resolve('src/client/chat/message-runtime-controller.ts')}';
const candidate = {id:'candidate',text:'raw',stateAfter:{values:{score:4}},worldInfoTiming:{}};
let snapshot = {
  sessionId:'chat', revision:1, globalsRevision:1,
  variableSource:{type:'message',messageId:'message',candidateId:'candidate'}, variableSchema:{},
  resourceVariables:{character:{id:null,revision:1,contentHash:'',values:{}},preset:{id:'preset',revision:1,contentHash:'',values:{}}},
  messages:[{message_id:0,revision:1,id:'message',message:'canonical raw',activeCandidateId:'candidate',activeCandidateIndex:0,name:'Mira',role:'assistant',variables:{score:4},candidates:[candidate]}],
  variables:{score:9}, globals:{}, worldbooks:[], characterData:{}, presetData:{},
};
window.historyReads = 0;
window.fetch = async () => { window.historyReads++; return Response.json({ok:true,value:{snapshot}}); };
const controller = { snapshot: () => ({current:{session:{id:'chat',revision:snapshot.revision},globalsRevision:snapshot.globalsRevision,runtime:snapshot}}) };
const observer = {sessionId:'chat',messageId:'message',part:0,token:'host'};
configureMessageRuntime(controller, {
  getInput: () => 'draft', setInput: () => {}, submit: () => {},
  generate: () => new Promise(resolve => { window.finishGeneration = resolve; }),
});
registerFrameEvents(controller, observer, (event, args) => {
  if (event === 'probe:boot') void handleFrameRequest(controller, {...observer,candidateId:snapshot.messages[0].activeCandidateId}, {
    type:'airp:request',token:observer.token,requestId:1,revision:snapshot.revision,method:'emitEvent',args:{event:'probe:response',args},
  });
});
const root = createRoot(document.getElementById('root'));
function render() {
  root.render(React.createElement(MessageContent, {
    controller, text:${JSON.stringify(text)}, labels:{code:{copyLabel:'Copy',copiedLabel:'Copied'},footnotes:'Footnotes'},
    sessionId:'chat', messageId:'message', candidateId:snapshot.messages[0].activeCandidateId, snapshot,
  }));
}
window.cloneSnapshot = () => { snapshot = structuredClone(snapshot); render(); };
window.editHistory = message => {
  snapshot = {...snapshot,revision:snapshot.revision+1,messages:[{...snapshot.messages[0],message}]};
  render();
};
window.switchCandidate = () => {
  snapshot = {...snapshot,revision:snapshot.revision+1,
    messages:[{...snapshot.messages[0],activeCandidateId:'new',variables:{score:7},candidates:[{...candidate,id:'new',stateAfter:{values:{score:7}}}]}],
    variableSource:{type:'message',messageId:'message',candidateId:'new'},
  };
  render();
};
render();`;
const bundle = await build({
  stdin: { contents: source, loader: 'jsx', resolveDir: process.cwd() },
  bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic',
  define: { __AIRP_FRAME_LIBRARIES__: JSON.stringify(libraries) },
  plugins: [{ name: 'native-markdown-fixture', setup(builder) {
    builder.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({ path: 'primitives', namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
      contents: 'import React from "react";export const MarkdownText=({text})=>React.createElement("p",{"data-native-markdown":true},text);',
      loader: 'js', resolveDir: process.cwd(),
    }));
  } }],
});
const themeCss = `
  body { color: black; background: rgb(242, 235, 226); color-scheme: light dark; --dsw-alias-link: rgb(24, 93, 141); --ds-font-family-code: "Courier New", monospace; }
  #root { background: linear-gradient(90deg, #d2b6fb, #a6e3e9); color: rgb(20, 30, 40); font-family: Georgia, sans-serif; }
  body[data-fixture-theme] { --dsw-alias-link: rgb(166, 77, 180); --ds-font-family-code: Consolas, monospace; }
  body[data-fixture-theme] #root { color: rgb(50, 60, 70); font-family: Verdana, sans-serif; }
  body[data-ds-dark-theme] #root { background: linear-gradient(90deg, #303040, #25404a); color: rgb(205, 206, 207); }
`;
const server = createServer((request, response) => {
  if (request.url === '/app.js') {
    response.setHeader('Content-Type', 'application/javascript');
    response.end(bundle.outputFiles[0].text);
  } else if (request.url === '/away') {
    response.setHeader('Content-Type', 'text/html');
    response.end(`<p id="away">Navigated</p><script>
const channel = new MessageChannel();
channel.port1.start();
parent.postMessage({type:'airp:ready', token:'not-the-frame-token'}, '*', [channel.port2]);
channel.port1.postMessage({type:'airp:request',token:'not-the-frame-token',requestId:1,method:'getInput',args:{},revision:2});
</script>`);
  } else {
    response.setHeader('Content-Type', 'text/html');
    response.end(`<!doctype html><html><head><style>${themeCss}</style></head><body><div class="probe" id="outside">Outside</div><main id="root"></main><script src="/app.js"></script></body></html>`);
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true });
let releaseDeferred;
const deferred = new Promise(resolve => { releaseDeferred = resolve; });
const settle = view => view.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
try {
  const page = await browser.newPage({ colorScheme: 'light' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/deferred-fixture.js', async route => {
    await deferred;
    await route.fulfill({ contentType: 'application/javascript', body: '' });
  });
  await page.addInitScript(() => {
    const traffic = window.airpTraffic = [];
    const observe = event => {
      const { type, snapshot, result } = event.data ?? {};
      if (['airp:snapshot', 'airp:theme', 'airp:viewport', 'airp:result'].includes(type))
        traffic.push({ type, revision: snapshot?.revision, result });
    };
    addEventListener('message', observe);
    window.MessageChannel = class extends MessageChannel {
      constructor() {
        super();
        this.port1.addEventListener('message', observe);
      }
    };
  });
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('iframe');
  const iframe = page.locator('iframe');
  const frame = page.frameLocator('iframe');
  const view = page.frames().find(item => item.parentFrame() === page.mainFrame());
  const traffic = type => view.evaluate(type => window.airpTraffic.filter(entry => entry.type === type), type);
  const sampleFrameSurface = async () => {
    const { x, y, width } = await iframe.boundingBox();
    const clip = { x: Math.floor(x + width / 2), y: Math.floor(y + 120), width: 1, height: 1 };
    const visible = await page.screenshot({ clip });
    await iframe.evaluate(element => { element.style.visibility = 'hidden'; });
    const hidden = await page.screenshot({ clip });
    await iframe.evaluate(element => { element.style.removeProperty('visibility'); });
    return visible.equals(hidden);
  };
  await view.waitForFunction(() => window.earlyEvent && window.earlyRpc);
  assert.deepEqual(await view.evaluate(() => window.boot), {
    state: 'loading', message: 'canonical raw', score: 4, libraries: ['function', 'function', 'function'],
  });
  assert.deepEqual(await view.evaluate(() => window.earlyRpc), ['draft', false]);
  assert.deepEqual(await view.evaluate(() => window.earlyEvent), ['early', false]);
  releaseDeferred();
  await view.waitForLoadState('load');
  assert.deepEqual(await traffic('airp:snapshot'), [], 'initial ready and load must not resend embedded history');
  assert.equal((await traffic('airp:theme')).length, 1);
  assert.equal((await traffic('airp:viewport')).length, 1);
  assert.equal(await view.evaluate(() => getComputedStyle(document.documentElement).backgroundColor), 'rgba(0, 0, 0, 0)',
    'message HTML without an authored background must reveal the conversation surface, not paint a rectangle in the body color');
  assert.equal(await view.evaluate(() => getComputedStyle(document.documentElement).colorScheme), 'light');
  assert.ok(await sampleFrameSurface(), 'the light conversation gradient remains visible through the iframe');
  assert.equal(await frame.locator('#raw').evaluate(node => getComputedStyle(node).color), 'rgb(20, 30, 40)');
  assert.equal(await frame.locator('#counter').evaluate(node => getComputedStyle(node).fontFamily), 'Georgia, sans-serif');
  assert.equal(await frame.locator('#vars').evaluate(node => getComputedStyle(node).fontFamily), 'monospace');
  assert.equal(await page.locator('#outside').evaluate(node => getComputedStyle(node).color), 'rgb(0, 0, 0)');
  assert.equal(await page.locator('[data-airp-html] .probe').evaluate(node => getComputedStyle(node).color), 'rgb(0, 0, 255)');
  const fragmentLink = page.locator('[data-airp-html] a');
  const fragmentCode = page.locator('[data-airp-html] code');
  assert.equal(await fragmentLink.evaluate(node => getComputedStyle(node).color), 'rgb(24, 93, 141)');
  assert.equal(await fragmentCode.evaluate(node => getComputedStyle(node).fontFamily), '"Courier New", monospace');
  assert.equal(await iframe.evaluate(node => node.contentDocument), null, 'sandbox remains opaque');
  await frame.locator('#counter').click();
  await page.evaluate(() => window.cloneSnapshot());
  await page.waitForFunction(() => window.historyReads >= 2);
  await page.evaluate(() => { document.body.dataset.fixtureTheme = 'alternate'; });
  assert.equal(await fragmentLink.evaluate(node => getComputedStyle(node).color), 'rgb(166, 77, 180)');
  assert.equal(await fragmentCode.evaluate(node => getComputedStyle(node).fontFamily), 'Consolas, monospace');
  await view.waitForFunction(() => getComputedStyle(document.body).color === 'rgb(50, 60, 70)' &&
    getComputedStyle(document.body).fontFamily === 'Verdana, sans-serif', undefined, { timeout: 3000 });
  await page.evaluate(() => { document.body.dataset.dsDarkTheme = ''; });
  await page.setViewportSize({ width: 900, height: 540 });
  await view.waitForFunction(() => document.documentElement.style.getPropertyValue('--TH-viewport-height') === '540px' &&
    getComputedStyle(document.documentElement).color === 'rgb(205, 206, 207)' && document.documentElement.style.colorScheme === 'dark');
  assert.ok(await sampleFrameSurface(), 'dark mode does not introduce an opaque browser canvas');
  await view.evaluate(() => document.documentElement.classList.add('card-surface'));
  assert.equal(await view.evaluate(() => getComputedStyle(document.documentElement).backgroundColor), 'rgb(24, 35, 46)');
  assert.ok(!(await sampleFrameSurface()), 'the card may still paint its own background');
  await view.evaluate(() => document.documentElement.classList.remove('card-surface'));
  await frame.locator('#grow').click();
  await page.waitForFunction(() => document.querySelector('iframe').getBoundingClientRect().height >= 300);
  assert.equal(await view.evaluate(() => window.counter), 2);
  assert.deepEqual(await traffic('airp:snapshot'), [], 'equal snapshots, host theme and viewport do not send history');
  assert.equal((await traffic('airp:theme')).length, 3);
  assert.equal((await traffic('airp:viewport')).length, 2);
  await page.evaluate(() => window.editHistory('updated raw'));
  await frame.locator('#raw').filter({ hasText: 'updated raw' }).waitFor();
  assert.deepEqual(await view.evaluate(() => window.edits), ['updated raw']);
  assert.equal((await traffic('airp:snapshot')).length, 1);
  assert.equal(await view.evaluate(() => window.counter), 2, 'history updates must not replace unchanged authored HTML');
  await view.evaluate(() => { void generate().catch(() => {}); });
  await page.waitForFunction(() => window.finishGeneration);
  await view.evaluate(() => location.reload());
  await view.waitForFunction(() => window.counter === 1 && window.earlyRpc && window.edits?.includes('updated raw'));
  assert.equal((await traffic('airp:snapshot')).length, 1, 'the reloaded document catches up from its embedded snapshot once');
  await page.evaluate(() => window.finishGeneration('obsolete response'));
  await settle(view);
  assert.ok(!(await traffic('airp:result')).some(entry => entry.result === 'obsolete response'));
  await view.evaluate(url => { location.href = url; }, `${origin}/away`);
  await frame.locator('#away').waitFor();
  await page.evaluate(() => { window.editHistory('history while away'); document.body.style.color = 'yellow'; });
  await page.setViewportSize({ width: 900, height: 630 });
  await settle(view);
  assert.deepEqual(await view.evaluate(() => window.airpTraffic), [], 'load and invalid ready must not disclose bridge data to a navigated page');
  await page.evaluate(() => window.switchCandidate());
  await frame.locator('#vars').filter({ hasText: '7' }).waitFor();
  assert.equal(await frame.locator('#counter').evaluate(() => window.counter), 1);
  assert.deepEqual(errors, []);
  console.log('Browser rendering: theme inheritance and transparent canvas, authored styling, synchronous boot, early RPC/events, isolated CSS, dynamic height, retained state, reload, navigation and candidate switch passed.');
} finally {
  releaseDeferred();
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}

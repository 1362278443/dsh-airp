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
const delayedFloor = '```html\n<!doctype html><html><body><div id="fixed" style="position:fixed;inset:0">历史楼层</div></body></html>\n```';
const source = `
import React, {useSyncExternalStore} from 'react';
import { createRoot } from 'react-dom/client';
import { MessageContent } from '${resolve('src/client/chat/MessageContent.tsx')}';
import { configureMessageRuntime, handleFrameRequest, registerFrameEvents } from '${resolve('src/client/chat/message-runtime-controller.ts')}';
import { MessageActions } from '${resolve('src/client/chat/MessageActions.tsx')}';
import { ReplyGenerationButton } from '${resolve('src/client/chat/ReplyGenerationButton.tsx')}';
import { styles } from '${resolve('src/client/styles.ts')}';
const motionStyle = document.createElement('style'); motionStyle.textContent = styles; document.head.append(motionStyle);
const candidate = {id:'candidate',text:'raw',stateAfter:{values:{score:4}},worldInfoTiming:{}};
let snapshot = {
  sessionId:'chat', revision:1, globalsRevision:1,
  variableSource:{type:'message',messageId:'message',candidateId:'candidate'}, variableSchema:{},
  resourceVariables:{character:{id:null,revision:1,contentHash:'',values:{}},preset:{id:'preset',revision:1,contentHash:'',values:{}}},
  messages:[{message_id:0,revision:1,id:'message',message:'canonical raw',activeCandidateId:'candidate',activeCandidateIndex:0,name:'Mira',role:'assistant',variables:{score:4},candidates:[candidate]}],
  variables:{score:9}, globals:{}, worldbooks:[], characterData:{}, presetData:{},
};
window.historyReads = 0;
const {promise:historyReady,resolve:releaseHistory} = Promise.withResolvers(); window.releaseHistory = releaseHistory;
window.fetch = async () => { window.historyReads++; await historyReady; return Response.json({ok:true,value:{snapshot}}); };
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
window.renderDelayedFloor = hasSnapshot => {
  root.render(React.createElement(MessageContent, {
    controller, text:${JSON.stringify(delayedFloor)},
    labels:{code:{copyLabel:'Copy',copiedLabel:'Copied'},footnotes:'Footnotes'},
    sessionId:'chat', messageId:'message', candidateId:snapshot.messages[0].activeCandidateId,
    snapshot:hasSnapshot ? snapshot : undefined,
  }));
};
window.renderScrolledHistory = () => {
  const count = 12;
  const msgs = Array.from({ length: count }, (_, idx) => ({
    message_id: idx, revision: 1, id: 'hist-' + idx, message: 'floor-' + idx,
    activeCandidateId: 'cand-' + idx, activeCandidateIndex: 0, name: 'Mira', role: 'assistant',
    variables: { score: idx }, candidates: [{ id: 'cand-' + idx, text: 'floor-' + idx, stateAfter: { values: { score: idx } }, worldInfoTiming: {} }],
  }));
  const histSnap = { ...snapshot, sessionId: 'hist-chat', revision: 1, messages: msgs };
  const histController = {
    snapshot: () => ({ current: { session: { id: 'hist-chat', revision: 1 }, globalsRevision: 1, hasMore: false, runtime: histSnap } }),
  };
  const floorDoc = idx => '\`\`\`html\\n<!doctype html><html><body><button id="b" onclick="this.textContent=String(++window.c)">floor-' + idx + '</button><script>window.c=0;</script></body></html>\\n\`\`\`';
  root.render(React.createElement(
    'div',
    {
      'data-conversation-scroll': '',
      id: 'hist-scroller',
      style: { height: '500px', overflowY: 'auto' },
      ref: node => {
        if (node && !node.dataset.scrolled) {
          node.dataset.scrolled = '1';
          node.scrollTop = node.scrollHeight;
        }
      },
    },
    msgs.map((m, idx) => React.createElement(
      'div',
      { key: m.id, 'data-floor': idx, style: { minHeight: '650px', padding: '12px 0' } },
      React.createElement(MessageContent, {
        controller: histController, text: floorDoc(idx),
        labels: { code: { copyLabel: 'Copy', copiedLabel: 'Copied' }, footnotes: 'Footnotes' },
        sessionId: 'hist-chat', messageId: m.id, candidateId: m.activeCandidateId, snapshot: histSnap,
      }),
    )),
  ));
};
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
render();
const gestureCandidates = [{id:'first',text:'First response'},{id:'second',text:'Second response'},{id:'third',text:'Third response'}];
let gestureState = {running:false,settingsBusy:false,messageBusy:false,current:{session:{id:'gesture',revision:1,activeAttemptId:null},messages:[{id:'gesture-message',role:'assistant',selectedCandidateId:'first',candidates:gestureCandidates}]}};
const gestureListeners = new Set();
const publishGesture = state => { gestureState = state; gestureListeners.forEach(listener => listener()); };
window.choiceCalls = 0;
window.interactiveClicks = 0;
window.gestureNotices = [];
const startGeneration = action => {
  window.generationAction = action;
  publishGesture({...gestureState,running:true});
  const {promise,resolve} = Promise.withResolvers();
  window.settleGeneration = () => { publishGesture({...gestureState,running:false}); resolve(); };
  return promise;
};
const gestureController = {
  snapshot: () => gestureState,
  subscribe: listener => { gestureListeners.add(listener); return () => gestureListeners.delete(listener); },
  notify: message => window.gestureNotices.push(message),
  selectVariant: input => { window.choiceCalls++; const {promise,resolve,reject} = Promise.withResolvers();
    window.settleChoice = success => {
      window.settleChoice = null;
      if (!success) { reject(new Error('Choice failed')); return; }
      const current = gestureState.current;
      publishGesture({...gestureState,current:{...current,session:{...current.session,revision:current.session.revision+1},messages:[{...current.messages[0],selectedCandidateId:input.variantId}]}});
      resolve(gestureState.current);
    };
    return promise;
  },
  regenerate: () => startGeneration('regenerate'),
  generateCandidate: () => startGeneration('candidate'),
};
window.bumpGestureRevision = () => publishGesture({...gestureState,current:{...gestureState.current,session:{...gestureState.current.session,revision:gestureState.current.session.revision+1}}});
const gestureContext = {sessions:{binding:()=>({ctx:{}})},conversation:{input:{for:()=>({state:{getSnapshot:()=>({draft:'draft'})}})}}};
const interactiveDocument = '<button onclick="this.textContent=String(++window.clicks)">Interactive page</button><script>window.clicks=0</script>';
function GestureProbe() {
  const state = useSyncExternalStore(gestureController.subscribe,gestureController.snapshot);
  const message = state.current.messages[0];
  return React.createElement(React.Fragment,null,
    React.createElement(MessageActions,{controller:gestureController,sessionId:'gesture',message,nativeRunning:false},
      React.createElement('p',{id:'swipe-text'},gestureCandidates.find(candidate=>candidate.id===message.selectedCandidateId).text),
      React.createElement('button',{id:'swipe-control',onClick:()=>window.interactiveClicks++},'Message control'),
      React.createElement('iframe',{title:'Swipe interactive page',sandbox:'allow-scripts',srcDoc:interactiveDocument,style:{display:'block',height:50,width:300}})),
    React.createElement('div',{id:'generation-tools'},
      React.createElement(ReplyGenerationButton,{controller:gestureController,sessionId:'gesture',ctx:gestureContext,action:'regenerate',disabled:false}),
      React.createElement(ReplyGenerationButton,{controller:gestureController,sessionId:'gesture',ctx:gestureContext,action:'candidate',disabled:false})));
}
const gestureHost = document.createElement('section'); gestureHost.id='gesture-root'; document.body.append(gestureHost);
createRoot(gestureHost).render(React.createElement(GestureProbe));`;
const bundle = await build({
  stdin: { contents: source, loader: 'jsx', resolveDir: process.cwd() },
  bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic',
  define: { __AIRP_FRAME_LIBRARIES__: JSON.stringify(libraries) },
  plugins: [{ name: 'native-markdown-fixture', setup(builder) {
    builder.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({ path: 'primitives', namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
      contents: 'import React from "react";export const MarkdownText=({text})=>React.createElement("p",{"data-native-markdown":true},text);export const StateDot=({state})=>React.createElement("span",{"data-state":state,"aria-hidden":true});export const DisclosureRow=({title,open,onToggle})=>React.createElement("button",{"aria-expanded":open,onClick:onToggle},title);export const Button=({children,icon,variant,size,...props})=>React.createElement("button",props,icon,children);export const Tooltip=({children})=>children;export const Modal=()=>null;const Icon=()=>React.createElement("span",{"aria-hidden":true});export {Icon as IconChevronDownOutlineRegular,Icon as IconBranchOutlineRegular,Icon as IconEditOutlineRegular,Icon as IconChevronLeftOutlineRegular,Icon as IconChevronRightOutlineRegular,Icon as IconPlusOutlineRegular,Icon as IconRefreshOutlineRegular,Icon as IconCloseOutlineRegular,Icon as IconSparkleRegular};',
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
  body[data-fixture-glass] #root { color-scheme: light; }
  body[data-fixture-glass] #root iframe { color-scheme: inherit !important; }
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
  await page.getByRole('status', { name: '正在读取页面消息' }).waitFor();
  assert.equal(await page.locator('#root iframe').count(), 0, 'history is read before executing the authored page');
  await page.evaluate(() => window.releaseHistory());
  await page.waitForSelector('#root iframe', { state: 'attached' });
  const iframe = page.locator('#root iframe');
  const frame = page.frameLocator('#root iframe');
  const view = await iframe.elementHandle().then(element => element.contentFrame());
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
  assert.equal(await page.getByText('正在加载页面…', { exact: true }).count(), 0, 'initializing a frame only shows its placeholder');
  assert.ok(await iframe.evaluate(node => node.getBoundingClientRect().height) >= 32, 'initializing frames retain a height placeholder');
  assert.equal(await iframe.evaluate(node => getComputedStyle(node).opacity), '0', 'ready alone does not reveal a page before its first height');
  assert.deepEqual(await view.evaluate(() => window.boot), {
    state: 'loading', message: 'canonical raw', score: 4, libraries: ['function', 'function', 'function'],
  });
  assert.deepEqual(await view.evaluate(() => window.earlyRpc), ['draft', false]);
  assert.deepEqual(await view.evaluate(() => window.earlyEvent), ['early', false]);
  await iframe.evaluate(element => {
    const viewport = element.parentElement;
    const following = viewport.parentElement.nextElementSibling;
    const start = following.getBoundingClientRect().top;
    window.frameReveal = new Promise(resolve => {
      const observer = new MutationObserver(() => {
        if (!viewport.hasAttribute('data-ready')) return;
        observer.disconnect();
        const animations = [...viewport.getAnimations(), ...element.getAnimations()];
        for (const animation of animations) {
          animation.pause();
          animation.currentTime = Number(animation.effect.getTiming().duration) / 2;
        }
        const middle = following.getBoundingClientRect().top;
        const opacity = Number(getComputedStyle(element).opacity);
        const iframeHeight = element.getBoundingClientRect().height;
        for (const animation of animations) animation.finish();
        resolve({ start, middle, end: following.getBoundingClientRect().top, opacity, iframeHeight });
      });
      observer.observe(viewport, { attributeFilter: ['data-ready'] });
    });
  });
  releaseDeferred();
  await view.waitForLoadState('load');
  const reveal = await page.evaluate(() => window.frameReveal);
  assert.ok(reveal.start < reveal.middle && reveal.middle < reveal.end, 'following prose slides into place as the HTML is revealed');
  assert.ok(reveal.opacity > 0 && reveal.opacity < 1, 'the HTML fades in without painting a new surface');
  assert.equal(reveal.iframeHeight, 200, 'the iframe itself uses its measured height throughout the outer transition');
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#root iframe')).opacity === '1');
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
  const measuredHeights = await page.evaluate(async () => {
    const heights = [];
    for (let index = 0; index < 15; index++) {
      const {promise,resolve} = Promise.withResolvers();
      requestAnimationFrame(resolve);
      await promise;
      heights.push(document.querySelector('#root iframe').getBoundingClientRect().height);
    }
    return heights;
  });
  assert.ok(new Set(measuredHeights).size <= 2, 'iframe height changes immediately, rather than feeding animated viewport sizes back to its ResizeObserver');
  await page.waitForFunction(() => document.querySelector('#root iframe').parentElement.getBoundingClientRect().height >= 300);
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
  await frame.locator('#vars').evaluate(() => dispatchEvent(new ErrorEvent('error', { message: 'Runtime probe' })));
  const runtimeError = page.getByRole('button', { name: '页面运行出现问题', exact: true });
  await runtimeError.click();
  await page.getByText('Runtime probe', { exact: true }).waitFor();
  await runtimeError.click();
  await page.getByText('Runtime probe', { exact: true }).waitFor({ state: 'hidden' });
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#root iframe')).opacity === '1');
  await page.evaluate(() => { document.body.dataset.fixtureGlass = ''; });
  await settle(page);
  const glassTransparent = await sampleFrameSurface();
  await page.evaluate(() => window.renderDelayedFloor(false));
  await settle(page);
  const nativeFallback = await page.locator('#root [data-native-markdown]').count();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => window.renderDelayedFloor(true));
  await frame.locator('#fixed').waitFor({ state: 'attached' });
  await settle(page);
  const floor = await iframe.evaluate(element => ({ visibility: getComputedStyle(element).visibility, busy: element.getAttribute('aria-hidden') === 'true' }));
  assert.deepEqual({ glassTransparent, nativeFallback, floor }, {
    glassTransparent: true, nativeFallback: 0, floor: { visibility: 'visible', busy: false },
  }, 'transparent nested themes and out-of-flow HTML remain visible without falling back to native Markdown');
  assert.deepEqual(await iframe.evaluate(element => [element.parentElement, element].map(node => getComputedStyle(node).transitionDuration)),
    ['0s', '0s'], 'the frame does not slide or fade with reduced motion');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await settle(page);

  const swipeText = page.locator('#swipe-text');
  const swipeHost = page.locator('#gesture-root .airp-message-content');
  const pointer = (target, type, x, y = 100) => target.dispatchEvent(type, {
    pointerId: 9, pointerType: 'touch', isPrimary: true, button: 0, clientX: x, clientY: y,
  });
  const baseX = await swipeHost.evaluate(node => node.getBoundingClientRect().x);
  const resetPosition = () => page.waitForFunction(x => Math.abs(document.querySelector('#gesture-root .airp-message-content').getBoundingClientRect().x - x) < 0.1, baseX);
  await pointer(swipeText, 'pointerdown', 100);
  await pointer(swipeText, 'pointermove', 220);
  await settle(page);
  const boundaryOffset = await swipeHost.evaluate(node => node.getBoundingClientRect().x) - baseX;
  assert.ok(boundaryOffset > 0 && boundaryOffset < 18, 'out-of-range candidates provide resistance without wrapping');
  await pointer(swipeText, 'pointercancel', 220);
  await resetPosition();
  await pointer(swipeText, 'pointerdown', 300);
  await pointer(swipeText, 'pointermove', 180);
  await settle(page);
  const firstOffset = baseX - await swipeHost.evaluate(node => node.getBoundingClientRect().x);
  await pointer(swipeText, 'pointermove', 120);
  await settle(page);
  const nextOffset = baseX - await swipeHost.evaluate(node => node.getBoundingClientRect().x);
  assert.ok(firstOffset > boundaryOffset && nextOffset > firstOffset && nextOffset < 180, 'content follows the gesture with bounded damping');
  await pointer(swipeText, 'pointerup', 120);
  await page.waitForFunction(() => !!window.settleChoice);
  assert.equal(await swipeText.textContent(), 'First response', 'pending selection retains the original text');
  await page.locator('#gesture-root').getByRole('status').waitFor();
  await page.evaluate(() => window.settleChoice(false));
  await page.locator('#gesture-root').getByRole('status').waitFor({ state: 'hidden' });
  await resetPosition();
  assert.equal(await swipeText.textContent(), 'First response', 'failed selection returns to the unchanged message');
  await pointer(swipeText, 'pointerdown', 300);
  await pointer(swipeText, 'pointerup', 180);
  await page.waitForFunction(() => !!window.settleChoice);
  await page.evaluate(() => window.settleChoice(true));
  await swipeText.filter({ hasText: 'Second response' }).waitFor();
  await resetPosition();
  const committedCalls = await page.evaluate(() => window.choiceCalls);
  await pointer(swipeText, 'pointerdown', 300);
  await pointer(swipeText, 'pointermove', 304, 140);
  await pointer(swipeText, 'pointermove', 180, 140);
  await pointer(swipeText, 'pointerup', 180, 140);
  assert.equal(await page.evaluate(() => window.choiceCalls), committedCalls, 'a vertical scroll cannot become a swipe later');
  await swipeText.evaluate(node => { const range = document.createRange(); range.selectNodeContents(node); getSelection().removeAllRanges(); getSelection().addRange(range); });
  await pointer(swipeText, 'pointerdown', 300);
  await pointer(swipeText, 'pointermove', 180);
  await pointer(swipeText, 'pointerup', 180);
  assert.equal(await page.evaluate(() => window.choiceCalls), committedCalls, 'text selection keeps control of the drag');
  await page.evaluate(() => getSelection().removeAllRanges());
  const control = page.locator('#swipe-control');
  await pointer(control, 'pointerdown', 300);
  await pointer(control, 'pointermove', 180);
  await pointer(control, 'pointerup', 180);
  await control.click();
  assert.equal(await page.evaluate(() => window.interactiveClicks), 1);
  assert.equal(await page.evaluate(() => window.choiceCalls), committedCalls, 'interactive controls never begin candidate selection');
  await page.frameLocator('#gesture-root iframe').getByRole('button', { name: 'Interactive page' }).click();
  assert.equal(await page.frameLocator('#gesture-root iframe').getByRole('button', { name: '1', exact: true }).count(), 1, 'iframe actions retain their own script state');
  assert.equal(await swipeHost.evaluate(node => node.getBoundingClientRect().x), baseX, 'iframe clicks do not move the message');
  await pointer(swipeText, 'pointerdown', 300);
  await pointer(swipeText, 'pointermove', 180);
  await page.evaluate(() => window.bumpGestureRevision());
  await pointer(swipeText, 'pointerup', 180);
  await resetPosition();
  assert.equal(await page.evaluate(() => window.choiceCalls), committedCalls, 'a revision change invalidates a gesture');
  await pointer(swipeText, 'pointerdown', 300);
  await page.waitForTimeout(620);
  await pointer(swipeText, 'pointermove', 180);
  await pointer(swipeText, 'pointerup', 180);
  assert.equal(await page.evaluate(() => window.choiceCalls), committedCalls, 'long presses are reserved for selection');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await settle(page);
  await pointer(swipeText, 'pointerdown', 300);
  await pointer(swipeText, 'pointermove', 180);
  await settle(page);
  assert.equal(await swipeHost.evaluate(node => node.getBoundingClientRect().x), baseX, 'reduced motion removes tracking displacement');
  await pointer(swipeText, 'pointerup', 180);
  await page.waitForFunction(() => !!window.settleChoice);
  await page.evaluate(() => window.settleChoice(false));
  await page.locator('#gesture-root').getByRole('status').waitFor({ state: 'hidden' });
  assert.equal(await swipeHost.evaluate(node => node.getBoundingClientRect().x), baseX, 'reduced motion removes cancellation rebound');
  const toolbar = page.locator('#generation-tools');
  const generationActions = [['regenerate', '重新生成'], ['candidate', '再生成一条']];
  for (const [action, label] of generationActions) {
    await toolbar.getByRole('button', { name: label, exact: true }).click();
    assert.equal(await page.evaluate(() => window.generationAction), action);
    for (const [, originalLabel] of generationActions) {
      assert.equal(await toolbar.getByRole('button', { name: originalLabel, exact: true }).isDisabled(), true);
    }
    await page.evaluate(() => window.settleGeneration());
    await page.waitForFunction(() => document.querySelectorAll('#generation-tools button:enabled').length === 2);
  }
  // Offscreen historical HTML blocks defer mounting until scrolled near the viewport,
  // while already-mounted frames keep their JS state across scroll cycles.
  await page.evaluate(() => window.renderScrolledHistory());
  const bottomFrame = page.locator('[data-floor="11"] iframe');
  await bottomFrame.waitFor({ state: 'attached' });
  await page.waitForFunction(() => document.querySelector('[data-floor="11"] .airp-frame-viewport')?.hasAttribute('data-ready'));
  const mountedAtBottom = await page.locator('#hist-scroller iframe').count();
  assert.ok(mountedAtBottom <= 2, `expected at most 2 near-viewport iframes mounted at bottom, got ${mountedAtBottom}`);
  assert.equal(await page.locator('[data-floor="0"] iframe').count(), 0, 'far-offscreen floor 0 must remain deferred');
  await page.frameLocator('[data-floor="11"] iframe').locator('#b').click();
  assert.equal(await page.frameLocator('[data-floor="11"] iframe').locator('#b').textContent(), '1');
  await page.evaluate(() => { const s = document.getElementById('hist-scroller'); s.scrollTop = 0; });
  await page.locator('[data-floor="0"] iframe').waitFor({ state: 'attached' });
  await page.waitForFunction(() => document.querySelector('[data-floor="0"] .airp-frame-viewport')?.hasAttribute('data-ready'));
  assert.equal(await page.frameLocator('[data-floor="0"] iframe').locator('#b').textContent(), 'floor-0');
  await page.evaluate(() => { const s = document.getElementById('hist-scroller'); s.scrollTop = s.scrollHeight; });
  assert.equal(await page.frameLocator('[data-floor="11"] iframe').locator('#b').textContent(), '1', 'scrolling away and back must preserve mounted iframe JS state');
  assert.deepEqual(errors, []);
  console.log('Browser rendering: theme inheritance and transparent canvas, authored styling, synchronous boot, early RPC/events, isolated CSS, dynamic height, retained state, reload, navigation, candidate switch and offscreen deferral passed.');
} finally {
  releaseDeferred();
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}

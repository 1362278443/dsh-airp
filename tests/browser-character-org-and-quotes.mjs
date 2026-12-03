import { build } from 'esbuild';
import { chromium } from '@playwright/test';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';

const root = process.cwd();
const output = await mkdtemp(join(tmpdir(), 'airp-org-quote-browser-'));

const nativePath = `${root}/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/index.js`;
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
import React, { useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { Controller } from '${resolve('src/client/core/controller.ts')}';
import { ResourceController } from '${resolve('src/client/resources/resource-controller.ts')}';
import { rpc } from '${resolve('src/client/core/api.ts')}';
import { AirpLanding } from '${resolve('src/client/characters/CharacterLibrary.tsx')}';
import { GlobalSettings } from '${resolve('src/client/core/GlobalSettings.tsx')}';
import { MessageContent } from '${resolve('src/client/chat/MessageContent.tsx')}';
import { styles } from '${resolve('src/client/styles.ts')}';

const styleEl = document.createElement('style');
styleEl.textContent = styles;
document.head.append(styleEl);

const controller = new Controller(async id => id, async () => {}, () => false);
const resources = new ResourceController({ rpc, onDelete: () => controller.load() });
window.__controller = controller;
void controller.load();

function App() {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const [view, setView] = React.useState('characters');
  const [streaming, setStreaming] = React.useState(false);
  const [messageText, setMessageText] = React.useState(
    '她抬起头说：“你好，**世界**！”又补充了一句 "hello" 和 「欢迎」。\\n\\n\`"code quote"\`\\n\\n[colored]“已上色”'
  );
  window.__setView = setView;
  window.__setMessage = (text, isStreaming = false) => { setMessageText(text); setStreaming(isStreaming); };
  return React.createElement(
    'div',
    { style: { display: 'flex', flexDirection: 'column', height: '100vh' } },
    view === 'characters'
      ? React.createElement(AirpLanding, { controller, resources })
      : view === 'settings' && state.bootstrap
        ? React.createElement(GlobalSettings, { state, controller, close: () => {}, inline: true })
        : React.createElement(
            'div',
            { 'data-airp': '', id: 'chat-probe', style: { padding: '24px' } },
            React.createElement(MessageContent, {
              controller,
              sessionId: 'chat-1',
              messageId: 'msg-1',
              candidateId: 'cand-1',
              text: messageText,
              streaming,
              labels: { code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '脚注' },
            }),
          ),
  );
}
createRoot(document.getElementById('root')).render(React.createElement(App));
`;

const bundle = await build({
  stdin: { contents: entrySource, resolveDir: root, loader: 'tsx' },
  bundle: true,
  write: false,
  outdir: output,
  format: 'esm',
  platform: 'browser',
  jsx: 'automatic',
  nodePaths: [`${root}/node_modules`],
  loader: { '.css': 'local-css' },
  define: { 'process.env.NODE_ENV': '"production"', '__AIRP_FRAME_LIBRARIES__': '""' },
  plugins: [
    {
      name: 'installed-native-controls',
      setup(b) {
        b.onLoad({ filter: /dsh-client-ui-primitives\/lib\/index\.js$/ }, () => ({
          contents: `import * as FixtureReact from 'react';
${controls}
export {${allExports.join(',')}};
export function MarkdownText({ text }) {
  const paragraphs = String(text ?? '').split(/\\n\\n+/);
  return FixtureReact.createElement(
    'div',
    { className: 'fixture-markdown' },
    paragraphs.map((para, i) => {
      if (para.startsWith('\`') && para.endsWith('\`')) {
        return FixtureReact.createElement('p', { key: i }, FixtureReact.createElement('code', null, para.slice(1, -1)));
      }
      if (para.startsWith('[colored]')) {
        return FixtureReact.createElement('p', { key: i }, FixtureReact.createElement('span', { style: { color: 'rgb(200, 30, 30)' } }, para.slice(9)));
      }
      const parts = para.split(/(\\*\\*[^*]+\\*\\*)/g);
      return FixtureReact.createElement(
        'p',
        { key: i },
        parts.map((part, j) =>
          part.startsWith('**') && part.endsWith('**')
            ? FixtureReact.createElement('strong', { key: j }, part.slice(2, -2))
            : part
        ),
      );
    }),
  );
}
export const JsonTree = () => null;`,
          loader: 'js',
          resolveDir: `${root}/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib`,
        }));
      },
    },
  ],
});

const app = bundle.outputFiles.find(f => f.path.endsWith('.js')).text;
const css = bundle.outputFiles.find(f => f.path.endsWith('.css')).text;

const items = [
  { id: '00000000-0000-4000-8000-000000000001', kind: 'character', name: '林间旅人', revision: 1, hasImage: false, createdAt: 100 },
  { id: '00000000-0000-4000-8000-000000000002', kind: 'character', name: '晨星', revision: 1, hasImage: false, createdAt: 300 },
  { id: '00000000-0000-4000-8000-000000000003', kind: 'character', name: '雨夜来客', revision: 1, hasImage: false, createdAt: 200 },
  { id: '00000000-0000-4000-8000-000000000010', kind: 'preset', name: '默认预设', revision: 1, hasImage: false, createdAt: 100 },
];
const sessions = [
  { id: '10000000-0000-4000-8000-000000000001', revision: 1, title: '旧局', characterId: items[2].id, updatedAt: 500, activeAttemptId: null },
  { id: '10000000-0000-4000-8000-000000000002', revision: 1, title: '新局', characterId: items[0].id, updatedAt: 900, activeAttemptId: null },
];
let settings = {
  revision: 1,
  contentHash: 'v1',
  data: {
    defaultPresetId: items[3].id,
    defaultPersonaId: null,
    globalWorldbookIds: [],
    characterWorldbookIds: {},
    allowCharacterRegex: true,
    allowPresetRegex: true,
    globalRegex: [],
    worldInfo: {
      depth: 2, budgetPercent: 25, budgetCap: 0, recursive: false, maxRecursion: 0,
      minActivations: 0, minActivationsDepthMax: 0, caseSensitive: false, matchWholeWords: false,
      useGroupScoring: false, characterStrategy: 1, includeNames: true, overflowAlert: false,
    },
    authorsNote: { text: '', interval: 1, depth: 4, role: 'system', position: 'after' },
    powerUser: {},
    customStoppingStrings: '',
    customStoppingStringsMacro: false,
  },
};

const tokens = `:root{color-scheme:light;--dsw-alias-label-primary:#202020;--dsw-alias-label-secondary:#666;--dsw-alias-label-tertiary:#999;--dsw-alias-bg-layer-1:#fff;--dsw-alias-bg-layer-2:#fafafa;--dsw-alias-bg-layer-3:#fff;--dsw-alias-bg-module-platform:#f1f1f1;--dsw-alias-border-l2:#ececec;--dsw-alias-border-l3:#dedede;--dsw-alias-border-l4:#ccc;--dsw-alias-state-business-primary:#4d6bfe;--dsw-alias-state-error-primary:#c33;--dsw-alias-button-primary-fill:#4d6bfe;--dsw-alias-button-primary-text:#fff;--dsw-alias-button-primary-hover-fill:#3d5bef;--dsw-alias-button-ghost-active-fill:#eaf0ff;--dsw-alias-button-ghost-active-border:#4d6bfe;--dsw-alias-button-ghost-text:#202020;--dsw-alias-interactive-bg-hover:#f5f5f5;--dsw-radius-md:8px;--dsw-radius-lg:12px;--dsw-radius-panel:16px;}`;

const server = createServer(async (req, res) => {
  if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(app); return; }
  if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); return; }
  if (req.url === '/api/airp/rpc') {
    let body = '';
    for await (const chunk of req) body += chunk;
    const args = JSON.parse(body);
    let value;
    if (args.op === 'bootstrap') value = { defaults: { characterId: null, presetId: items[3].id }, assets: items, sessions, settings, globalsRevision: 1, warnings: [] };
    else if (args.op === 'saveSettings') {
      settings = { revision: settings.revision + 1, contentHash: `v${settings.revision + 1}`, data: args.settings };
      value = settings;
    } else throw new Error(`unexpected op ${args.op}`);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ ok: true, value }));
    return;
  }
  res.setHeader('Content-Type', 'text/html');
  res.end(`<!doctype html><html lang="zh"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><style>${tokens}</style><div id="root"></div><script type="module" src="/app.js"></script></html>`);
});

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const browser = await chromium.launch({ headless: true });

try {
  const page = await browser.newPage({ viewport: { width: 1120, height: 860 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForSelector('.airp-character-item');

  const cardNames = () => page.locator('.airp-character-caption > strong').allTextContents();

  // Default auto sort: c1 played 900 -> c3 played 500 -> c2 unplayed (createdAt 300)
  assert.deepEqual(await cardNames(), ['林间旅人', '雨夜来客', '晨星']);

  // Favorite 晨星 -> moves to top in auto sort
  await page.getByRole('button', { name: '收藏 晨星' }).click();
  await page.waitForFunction(() => document.querySelector('.airp-character-caption > strong')?.textContent === '晨星');
  assert.deepEqual(await cardNames(), ['晨星', '林间旅人', '雨夜来客']);

  // Filter by 收藏
  await page.getByRole('button', { name: /^收藏\s*1$/ }).click();
  assert.deepEqual(await cardNames(), ['晨星']);

  // Back to 全部, create tag via Tag Manager and assign to 林间旅人
  await page.getByRole('button', { name: '全部' }).click();
  await page.getByRole('button', { name: '新建标签' }).click();
  await page.getByLabel('新建标签名称').fill('悬疑');
  await page.getByLabel('新建标签名称').press('Enter');
  await page.getByRole('button', { name: '完成' }).click();

  // Assign tag via batch management with mixed state
  await page.getByRole('button', { name: '批量管理' }).click();
  await page.getByRole('button', { name: '选择 林间旅人' }).click();
  await page.getByRole('button', { name: '标签', exact: true }).click();
  await page.getByRole('checkbox', { name: '悬疑' }).click();
  await page.getByRole('button', { name: '完成', exact: true }).click();

  // Select second character -> batch tag modal should show mixed state for 悬疑
  await page.getByRole('button', { name: '选择 晨星' }).click();
  await page.getByRole('button', { name: '标签', exact: true }).click();
  assert.equal(await page.getByRole('checkbox', { name: /悬疑/ }).getAttribute('aria-checked'), 'mixed');
  await page.getByRole('button', { name: '完成', exact: true }).click();
  await page.getByRole('button', { name: '完成管理' }).click();
  await page.getByRole('button', { name: '# 悬疑' }).click();
  assert.deepEqual(await cardNames(), ['林间旅人']);
  await page.getByRole('button', { name: /未打标签/ }).click();
  assert.deepEqual(await cardNames(), ['晨星', '雨夜来客']);
  await page.getByRole('button', { name: '全部' }).click();

  // Sort by 最新添加 (createdAt: 晨星 300 > 雨夜来客 200 > 林间旅人 100)
  await page.getByRole('combobox', { name: '角色排序' }).click();
  await page.getByRole('menuitem', { name: '最新添加' }).click();
  assert.deepEqual(await cardNames(), ['晨星', '雨夜来客', '林间旅人']);

  // Verify no horizontal overflow and star/more buttons do not overlap on desktop or narrow mobile widths
  for (const width of [1120, 390]) {
    await page.setViewportSize({ width, height: 860 });
    const layout = await page.evaluate(() => {
      const pageEl = document.querySelector('.airp-page');
      const star = document.querySelector('.airp-character-star')?.getBoundingClientRect();
      const more = document.querySelector('.airp-character-more button')?.getBoundingClientRect();
      return {
        overflow: pageEl ? pageEl.scrollWidth - pageEl.clientWidth : 0,
        overlap: Boolean(star && more && star.right > more.left),
      };
    });
    assert.ok(layout.overflow <= 1, `no horizontal overflow at ${width}px (got ${layout.overflow})`);
    assert.equal(layout.overlap, false, `star and more buttons do not overlap at ${width}px`);
  }
  await page.setViewportSize({ width: 1120, height: 860 });

  // Verify quote coloring in chat view via CSS.highlights
  await page.evaluate(() => window.__setView('chat'));
  await page.waitForSelector('#chat-probe .fixture-markdown');
  await page.waitForTimeout(80);

  const highlightInfo = await page.evaluate(() => {
    const entries = [...CSS.highlights.entries()].filter(([name]) => name.startsWith('airp-quote-'));
    const texts = entries.flatMap(([, highlight]) =>
      [...highlight].map(range => range.toString()),
    );
    const rules = [...document.querySelectorAll('style[data-airp-quote-color]')].map(el => el.textContent);
    return { count: entries.length, texts, rules };
  });
  assert.equal(highlightInfo.count, 1);
  // Quoted bold spans 3 text nodes: “你好， | 世界 | ！” plus "hello" and 「欢迎」; code & explicit-colored span excluded!
  assert.deepEqual(highlightInfo.texts, ['“你好，', '世界', '！”', '"hello"', '「欢迎」']);
  assert.ok(highlightInfo.rules[0].includes('--dsw-alias-state-business-primary'));

  // Change quote color in GlobalSettings and verify live highlight rule update
  await page.evaluate(() => window.__setView('settings'));
  await page.waitForSelector('.airp-quote-color-swatches');
  await page.getByRole('radio', { name: '琥珀' }).click();
  await page.getByRole('button', { name: '保存' }).click();
  await page.waitForFunction(() => window.__controller.snapshot().bootstrap?.settings.data.textColors?.quoteColor === '#d97706');

  await page.evaluate(() => window.__setView('chat'));
  await page.waitForSelector('#chat-probe .fixture-markdown');
  await page.waitForTimeout(80);
  const amberRule = await page.evaluate(() =>
    document.querySelector('style[data-airp-quote-color]')?.textContent ?? '',
  );
  assert.ok(amberRule.includes('#d97706'), `expected amber rule, got: ${amberRule}`);

  // HTML-wrapped messages (e.g. <content>...</content>) split first & last paragraphs into ShadowRoot HtmlFragments:
  // quotes in first, middle, and last paragraphs must ALL be highlighted, while explicit colors stay untouched.
  await page.evaluate(() =>
    window.__setMessage(
      '<content>\n第一段：“开头对白。”\n\n第二段：“中间对白。”\n\n第三段：“结尾对白。”<span style="color: rgb(200, 30, 30)">“保留原色”</span>\n</content>',
      false,
    ),
  );
  await page.waitForSelector('#chat-probe [data-airp-html]');
  await page.waitForTimeout(80);
  const wrappedInfo = await page.evaluate(() => {
    const texts = [...CSS.highlights.entries()]
      .filter(([name]) => name.startsWith('airp-quote-'))
      .flatMap(([, h]) => [...h].map(r => r.toString()));
    const shadowRules = [...document.querySelectorAll('#chat-probe [data-airp-html]')]
      .map(host => host.shadowRoot?.querySelector('style[data-airp-quote-color]')?.textContent ?? '');
    return { texts, shadowRules };
  });
  assert.deepEqual(wrappedInfo.texts.sort(), ['“开头对白。”', '“中间对白。”', '“结尾对白。”'].sort());
  assert.equal(wrappedInfo.shadowRules.length, 2);
  assert.ok(wrappedInfo.shadowRules.every(rule => rule.includes('#d97706')), `expected shadow highlight rules, got: ${JSON.stringify(wrappedInfo.shadowRules)}`);

  // Turn off quote coloring in settings -> highlights cleared in both Markdown and ShadowRoot HtmlFragments
  await page.evaluate(() => window.__setView('settings'));
  await page.waitForSelector('.airp-quote-color-swatches');
  await page.getByRole('switch', { name: '引号染色' }).click();
  await page.getByRole('button', { name: '保存' }).click();
  await page.waitForFunction(() => window.__controller.snapshot().bootstrap?.settings.data.textColors?.enabled === false);

  await page.evaluate(() => window.__setView('chat'));
  await page.waitForSelector('#chat-probe .fixture-markdown');
  await page.waitForTimeout(80);
  const disabledTexts = await page.evaluate(() =>
    [...CSS.highlights.entries()]
      .filter(([name]) => name.startsWith('airp-quote-'))
      .flatMap(([, h]) => [...h].map(r => r.toString())),
  );
  assert.deepEqual(disabledTexts, []);
  assert.deepEqual(errors, []);
  console.log('browser-character-org-and-quotes verified');
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
  await rm(output, { recursive: true, force: true });
}

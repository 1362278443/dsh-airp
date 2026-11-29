import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readCharacterStatusBar, writeCharacterStatusBar } from '../src/shared/resources/character-status-bar.js';
import { Storage } from '../src/host/storage/storage.js';
import { AssetService, emptyBindings } from '../src/host/assets/assets.js';
import { normalizeCharacter, parseCharacter } from '../src/compat/luker/formats.js';
import type { JsonObject } from '../src/shared/core/model.js';

const html = '<html><body>状态\n<script>window.ready = true;</script></body></html>';

test('only explicit character configuration enables a status bar', () => {
  assert.equal(readCharacterStatusBar({ first_mes: '<StatusPlaceHolderImpl/>', extensions: { regex_scripts: [{ replaceString: html }] } }), null);
  assert.equal(readCharacterStatusBar({ extensions: { dsh_airp: { statusBar: { html: 42 } } } }), null);
  assert.deepEqual(readCharacterStatusBar({ extensions: { dsh_airp: { statusBar: { html } } } }), { title: '角色状态', html });
  assert.deepEqual(readCharacterStatusBar({ data: { extensions: { dsh_airp: { statusBar: { title: '航班', html } } } } }), { title: '航班', html });
});

test('partial status edits preserve both card envelopes and unrelated extensions without mutation', () => {
  for (const nested of [false, true]) {
    const card = { name: 'Mira', extensions: { custom: [1, 2], dsh_airp: { other: true, statusBar: { title: '原标题', html, custom: 'keep' } } } };
    const data: JsonObject = nested ? { spec: 'chara_card_v2', data: card, extra: true } : card;
    const original = structuredClone(data);
    const changed = writeCharacterStatusBar(data, { title: '新标题' });
    assert.deepEqual(changed, nested ? { spec: 'chara_card_v2', extra: true, data: { ...card, extensions: { ...card.extensions, dsh_airp: { other: true, statusBar: { title: '新标题', html, custom: 'keep' } } } } } : { ...card, extensions: { ...card.extensions, dsh_airp: { other: true, statusBar: { title: '新标题', html, custom: 'keep' } } } });
    assert.deepEqual(data, original);
    assert.deepEqual(readCharacterStatusBar(writeCharacterStatusBar(changed, { html: '' })), { title: '新标题', html: '' });
  }
});

test('status configuration survives real asset editing and JSON/PNG import/export', async () => {
  const root = await mkdtemp(join(tmpdir(), 'airp-status-card-'));
  const storage = await Storage.open(root), assets = new AssetService(storage);
  try {
    const data = writeCharacterStatusBar(normalizeCharacter({ name: 'Mira', first_mes: '开场', extensions: { retained: true } }), { title: '角色状态', html });
    const saved = await assets.saveAsset({ kind: 'character', name: 'Mira', data: {  data, bindings: emptyBindings() } });
    for (const format of ['json', 'png'] as const) {
      const exported = assets.exportAsset('character', saved.id, format);
      const parsed = parseCharacter(exported.bytes, format);
      assert.deepEqual(readCharacterStatusBar(parsed), { title: '角色状态', html });
      const imported = (await assets.importAsset('character', exported.bytes, format)).assets.find(asset => asset.kind === 'character')!;
      assert.deepEqual(readCharacterStatusBar(imported.data), { title: '角色状态', html });
      assert.equal(((imported.data.data as JsonObject).extensions as JsonObject).retained, true);
      assert.equal((imported.data.data as JsonObject).first_mes, '开场');
    }
  } finally { storage.close(); await rm(root, { recursive: true, force: true }); }
});

test('character status is only exposed as a keep-mounted native right-sidebar tab', async () => {
  const req = createRequire(import.meta.url);
  const directory = await mkdtemp(join(tmpdir(), 'airp-status-ui-'));
  const dom = new JSDOM('<!doctype html><main></main>', { url: 'http://localhost/', pretendToBeVisual: true });
  const globals = new Map<string, PropertyDescriptor | undefined>();
  let root: Root | undefined;
  try {
    for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'localStorage', 'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame']) {
      globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      const value = Reflect.get(dom.window, name);
      Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: typeof value === 'function' && name.endsWith('AnimationFrame') ? value.bind(dom.window) : value });
    }
    globals.set('IS_REACT_ACT_ENVIRONMENT', Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT'));
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: true });

    const bundled = await build({
      stdin: {
        contents: `export * from ${JSON.stringify(resolve('src/client/session/StatusBar.tsx'))}; export { buildFrameDocument } from ${JSON.stringify(resolve('src/client/chat/frame-runtime.ts'))};`,
        resolveDir: process.cwd(),
        loader: 'ts',
      },
      bundle: true, write: false, outfile: join(directory, 'status.cjs'), format: 'cjs', platform: 'node', jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"test"', '__AIRP_FRAME_LIBRARIES__': '""' },
      plugins: [
        { name: 'ext-react', setup(b) { b.onResolve({ filter: /^react(?:-dom)?(?:\/.*)?$/ }, a => ({ path: req.resolve(a.path), external: true })); } },
        {
          name: 'primitives-stub',
          setup(b) {
            b.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({ path: 'primitives', namespace: 'stub' }));
            b.onLoad({ filter: /^primitives$/, namespace: 'stub' }, () => ({
              contents: `
                import React from 'react';
                export const StateDot = ({ state }) => React.createElement('span', { 'data-state': state });
                export const IconRefreshOutlineRegular = () => React.createElement('span');
              `,
              loader: 'js',
              resolveDir: process.cwd(),
            }));
          },
        },
        {
          name: 'frame-stub',
          setup(b) {
            b.onResolve({ filter: /MessageFrame\.js$/ }, () => ({ path: 'frame', namespace: 'stub' }));
            b.onLoad({ filter: /^frame$/, namespace: 'stub' }, () => ({
              contents: `
                import React from 'react';
                export function MessageFrame({ title, text, transparent, hideScrollbars, inheritFont }) {
                  return React.createElement('div', { 'data-frame-title': title, 'data-transparent': String(Boolean(transparent)), 'data-hide-scrollbars': String(Boolean(hideScrollbars)), 'data-inherit-font': String(Boolean(inheritFont)) }, text);
                }
              `,
              loader: 'js',
              resolveDir: process.cwd(),
            }));
          },
        },
      ],
    });
    await writeFile(join(directory, 'status.cjs'), bundled.outputFiles[0].contents);
    const statusModule = req(join(directory, 'status.cjs'));
    assert.equal(Object.hasOwn(statusModule, 'StatusBar'), false, 'no standalone status component is exported');
    const { installStatusBarSidebarTab, STATUS_BAR_TAB_ID, STATUS_BAR_TAB_KIND, buildFrameDocument } = statusModule;
    const snapshot = {
      sessionId: 'story-1',
      revision: 1,
      globalsRevision: 1,
      messages: [],
      variables: {},
      globals: {},
      variableSource: { type: 'initialization', openingId: null },
      variableSchema: {},
      resourceVariables: { character: { id: null, revision: 1, contentHash: '', values: {} }, preset: { id: 'p', revision: 1, contentHash: '', values: {} } },
      worldbooks: [],
      characterData: writeCharacterStatusBar({ name: 'Mira' }, { title: '制作人的偶像笔记', html: '<p>status</p>' }),
      presetData: {},
    };
    const controllerState = { current: { session: { id: 'story-1', characterId: 'char-1' }, runtime: snapshot } };
    const controller = {
      subscribe: () => () => {},
      snapshot: () => controllerState,
      owns: (id: string) => id === 'story-1',
    };

    const registeredDefs: unknown[] = [];
    const slotComponents = new Map<string, (props: { sessionId: string }) => unknown>();
    const fakeCtx = {
      inject: (deps: string[], fn: (scope: unknown) => void) => {
        assert.deepEqual(deps, ['sidebarRightTabs']);
        fn({
          get: (key: string) => key === 'sidebarRightTabs' ? { register: (def: unknown) => { registeredDefs.push(def); return () => {}; } } : undefined,
          effect: (fn2: () => void) => fn2(),
          slots: {
            inject: (_slot: string, factory: () => () => void) => factory(),
            register: (opts: { name: string; key: string }, comp: (props: { sessionId: string }) => unknown) => {
              slotComponents.set(`${opts.name}:${opts.key}`, comp);
              return () => {};
            },
          },
        });
      },
    };
    installStatusBarSidebarTab(fakeCtx, controller);
    assert.equal(registeredDefs.length, 1);
    const def = registeredDefs[0] as { id: string; kind: string; keepMounted?: boolean; guide?: { title: () => string }[] };
    assert.equal(def.id, STATUS_BAR_TAB_ID);
    assert.equal(def.kind, STATUS_BAR_TAB_KIND);
    assert.equal(def.keepMounted, true);
    assert.equal(def.guide?.[0]?.title(), '角色状态');

    const SidebarBody = slotComponents.get(`sidebar.right.pane.tab:${STATUS_BAR_TAB_ID}`)!;
    const SidebarTitle = slotComponents.get(`sidebar.right.pane.tab.title:${STATUS_BAR_TAB_ID}`)!;
    assert.ok(SidebarBody && SidebarTitle, 'must register native right-sidebar body and title slots');

    root = createRoot(dom.window.document.querySelector('main')!);
    await act(async () => {
      root!.render(
        createElement(
          'aside',
          { 'data-native-rightbar': 'true' },
          createElement(SidebarTitle, { sessionId: 'story-1' }),
          createElement(SidebarBody, { sessionId: 'story-1' }),
        ),
      );
    });

    assert.equal(dom.window.document.querySelector('[data-native-rightbar]')?.textContent?.includes('制作人的偶像笔记'), true, 'native rightbar title displays character status title');
    const sidebarFrame = dom.window.document.querySelector('[data-airp-status-sidebar] [data-frame-title="制作人的偶像笔记"]');
    assert.ok(sidebarFrame, 'native rightbar tab mounts status frame');
    assert.equal(sidebarFrame.getAttribute('data-transparent'), 'true', 'sidebar status frame stays transparent');
    assert.equal(sidebarFrame.getAttribute('data-hide-scrollbars'), 'true', 'sidebar status frame hides scrollbars');
    assert.equal(sidebarFrame.getAttribute('data-inherit-font'), 'true', 'sidebar status frame uses the host font by default');

    const doc = buildFrameDocument('<p>card</p>', { token: 't', sessionId: 'story-1', messageId: 'm', candidateId: 'c', part: 1 }, snapshot, '', { transparent: true, hideScrollbars: true, colorScheme: 'dark' });
    assert.match(doc, /background:transparent;color-scheme:dark/);
    assert.match(doc, /scrollbar-width:none/);

  } finally {
    if (root) await act(async () => root!.unmount());
    for (const [name, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    dom.window.close();
    await rm(directory, { recursive: true, force: true });
  }
});

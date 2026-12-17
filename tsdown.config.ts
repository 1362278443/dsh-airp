import { isBuiltin } from 'node:module';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'tsdown';
import { buildSync } from 'esbuild';

const frameLibraries = buildSync({ entryPoints: ['src/client/chat/frame-libraries.ts'], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2024', minify: true }).outputFiles[0].text;

const variableRealm = buildSync({ entryPoints: ['src/host/variables/realm-entry.ts'], bundle: true, write: false, format: 'iife', globalName: 'AIRPVariableRealm', platform: 'browser', target: 'es2024', minify: true }).outputFiles[0].text;

const mvuRealm = buildSync({ entryPoints: ['src/host/variables/mvu-realm.ts'], bundle: true, write: false, format: 'iife', globalName: 'AIRPMvuRealm', platform: 'browser', target: 'es2024', supported: { 'async-await': false, 'async-generator': false }, minify: true }).outputFiles[0].text;

const clientStylesBundle = buildSync({ entryPoints: ['src/client/styles.ts'], bundle: true, write: false, format: 'cjs', platform: 'neutral', target: 'es2024' }).outputFiles[0].text;
const clientStyles = (() => {
  const mod: { exports: { styles?: string } } = { exports: {} };
  new Function('exports', 'module', clientStylesBundle)(mod.exports, mod);
  if (typeof mod.exports.styles !== 'string' || !mod.exports.styles.trim()) {
    throw new Error('AIRP client styles bundle produced empty CSS');
  }
  return mod.exports.styles;
})();

const manifest = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const hostPackages = [...Object.keys(manifest.peerDependencies), '@agnai/web-tokenizers', 'sharp'];
const hostExternal = (id: string) => isBuiltin(id) || id === 'esbuild' || id.startsWith('esbuild/') || hostPackages.some(name => id === name || id.startsWith(`${name}/`));
const clientExternal: Record<string, true> = {
  react: true, 'react/jsx-runtime': true, 'react-dom': true, 'react-dom/client': true,
  '@deepseek-ai/cordis': true, '@deepseek-ai/dsh-client-store': true,
  '@deepseek-ai/dsh-client-ui-slots': true, '@deepseek-ai/dsh-client-ui-primitives': true,
  '@deepseek-ai/dsh-client-ui-dockkit': true,
};

export default defineConfig([
  {
    entry: { index: 'src/index.ts', 'compat-worker': 'src/host/runtime/compat-worker.ts' },
    outDir: 'lib', format: 'esm', platform: 'node', target: 'es2024',
    fixedExtension: false, clean: false, dts: false,
    define: { '__AIRP_VARIABLE_REALM__': JSON.stringify(variableRealm), '__AIRP_MVU_REALM__': JSON.stringify(mvuRealm) },
    deps: { neverBundle: hostExternal, alwaysBundle: id => !hostExternal(id) },
  },
  {
    entry: { client: 'src/client/index.tsx' },
    outDir: 'lib', format: 'cjs', platform: 'browser', target: 'es2024',
    fixedExtension: false, clean: false, dts: false,
    deps: { neverBundle: id => Object.hasOwn(clientExternal, id), alwaysBundle: id => !Object.hasOwn(clientExternal, id) },
    define: {
      '__AIRP_FRAME_LIBRARIES__': JSON.stringify(frameLibraries),
      'process.env.NODE_ENV': JSON.stringify('production'),
      'import.meta.env.MODE': JSON.stringify('production'),
      'import.meta.env': JSON.stringify({ MODE: 'production', PROD: true, DEV: false }),
    },
    plugins: [{
      name: 'airp-client-runtime-boundary',
      resolveId: {
        order: 'pre',
        handler(source, importer) {
          if (!importer) return null;
          if (isBuiltin(source)) throw new Error(`Node import in AIRP client: ${source}`);
          if (Object.hasOwn(clientExternal, source)) return { id: source, external: true };
          if (source.startsWith('@deepseek-ai/') && source !== '@deepseek-ai/dsh-brand') {
            throw new Error(`Non-baseline DSH value import in AIRP client: ${source}`);
          }
          return null;
        },
      },
    }],
    outputOptions: {
      entryFileNames: 'client.js',
      codeSplitting: false,
      banner: "window.__ModuleLoader__.load({id:'dsh-airp',factory:(require)=>{",
      intro: 'var module={exports:{}}; var exports=module.exports;',
      footer: `return module.exports;\n},meta:()=>({stylesheets:{'src/client/styles.ts':{text:()=>${JSON.stringify(clientStyles)}}}})});`,

    },
  },
]);

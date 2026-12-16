import { resolve } from 'node:path';

/** esbuild loaders that let the installed DSH client primitives source bundle in browser tests. */
export const primitivesLoaders = {
  '.css': 'local-css',
  '.woff2': 'dataurl',
  '.woff': 'dataurl',
  '.ttf': 'dataurl',
  '.svg': 'dataurl',
  '.png': 'dataurl',
  '.jpg': 'dataurl',
};

const primitivesEntry = resolve(
  process.cwd(),
  'node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/index.ts',
);

/** Resolve the DSH 0.3 dynamic client package to its browser source, optionally shadowing named exports. */
export function primitivesFixture(overrides = '') {
  return {
    name: 'airp-native-primitives',
    setup(build) {
      build.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives(?:\/client)?$/ }, () => ({
        path: 'primitives',
        namespace: 'airp-primitives',
      }));
      build.onLoad({ filter: /.*/, namespace: 'airp-primitives' }, () => ({
        contents: `${overrides}\nexport * from ${JSON.stringify(primitivesEntry)};`,
        loader: 'js',
        resolveDir: process.cwd(),
      }));
    },
  };
}

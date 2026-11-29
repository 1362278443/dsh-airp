import ts from 'typescript';
import { readdirSync, readFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isBuiltin } from 'node:module';

const root = fileURLToPath(new URL('../src/', import.meta.url));
const files = [];
function collect(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = resolve(dir, entry.name);
    if (entry.isDirectory()) collect(path);
    else if (/\.(?:[cm]?[jt]s|tsx|jsx)$/.test(entry.name)) files.push(path);
  }
}
collect(root);
const graph = new Map(files.map(file => [file, []]));
const errors = [];
const name = file => relative(root, file).split(sep).join('/');
const layer = file => name(file).split('/')[0];
const baseline = {
  react: true, 'react/jsx-runtime': true, 'react-dom': true, 'react-dom/client': true,
  '@deepseek-ai/cordis': true, '@deepseek-ai/dsh-client-store': true,
  '@deepseek-ai/dsh-client-ui-slots': true, '@deepseek-ai/dsh-client-ui-primitives': true,
  '@deepseek-ai/dsh-client-ui-dockkit': true, '@deepseek-ai/dsh-brand': true,
};
const pure = { chevrotain: true, moment: true, seedrandom: true, droll: true, lodash: true,
  'png-chunks-extract': true, 'png-chunk-text': true, crc: true, '@agnai/web-tokenizers': true };
const packageName = id => id.startsWith('@') ? id.split('/').slice(0, 2).join('/') : id.split('/')[0];
const own = (table, key) => Object.hasOwn(table, key);
const options = { moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext, allowJs: true, jsx: ts.JsxEmit.ReactJSX };
function check(file, node, id, typeOnly) {
  const source = node.getSourceFile();
  const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const fail = message => errors.push(`${name(file)}:${line}: ${message}`);
  const from = layer(file);
  if (!id.startsWith('.')) {
    if (id.startsWith('/') || id.startsWith('#') || id.includes(':') && !id.startsWith('node:')) {
      fail(`Unsupported module specifier ${id}`); return;
    }
    if (from === 'shared') fail(`Shared DTOs must not import external modules: ${id}`);
    if (from === 'compat' && (!own(pure, packageName(id)) || isBuiltin(id))) fail(`Compatibility layer requires pure libraries: ${id}`);
    if (from === 'client' && (isBuiltin(id) || !typeOnly && id.startsWith('@deepseek-ai/') && !own(baseline, id))) fail(`Client runtime import is not browser baseline: ${id}`);
    if (from === 'host' && !typeOnly && id.startsWith('@deepseek-ai/dsh-llm') && !['host/generation/model-bridge.ts', 'host/bridge/native-bridge.ts'].includes(name(file))) fail('Only model/native bridges may import DSH message values');
    if (from === 'host' && (packageName(id) === 'react' || packageName(id) === 'react-dom')) fail('Host must not depend on React');
    if ((id === 'node:sqlite' || id === 'sqlite') && name(file) !== 'host/storage/storage.ts') fail('Only storage.ts may access SQLite');
    return;
  }
  if (!id.endsWith('.js')) fail(`Relative imports must use .js: ${id}`);
  const target = ts.resolveModuleName(id, file, options, ts.sys).resolvedModule?.resolvedFileName;
  if (!target || !graph.has(resolve(target))) { fail(`Unresolved or out-of-source import: ${id}`); return; }
  const toFile = resolve(target);
  const to = layer(toFile);
  graph.get(file).push(toFile);
  if (from === 'shared' && to !== 'shared') fail('Shared may depend only on shared');
  if (from === 'compat' && to !== 'compat' && to !== 'shared') fail('Compatibility may depend only on compatibility/shared');
  if (from === 'client' && to !== 'client' && to !== 'shared') fail('Client may depend only on client/shared');
  if (from === 'host' && to !== 'host' && to !== 'shared' && to !== 'compat') fail('Host must not import client or assembly');
  const formatBoundary = name(file) === 'host/assets/assets.ts' && name(toFile) === 'compat/luker/formats.ts';
  if (from === 'host' && to === 'compat' && name(file) !== 'host/runtime/compat-worker.ts' && !typeOnly && !formatBoundary) fail('Compatibility execution belongs in compat-worker.ts');
  if (name(file) === 'host/assets/assets.ts' && name(toFile) === 'host/generation/model-bridge.ts') fail('Assets must not call models');
  if (name(toFile) === 'host/generation/generation.ts' && from === 'host' && !['host/bridge/routes.ts', 'host/bridge/native-bridge.ts'].includes(name(file))) fail('Only routes/native bridge/assembly may invoke generation coordination');
  if (name(toFile) === 'host/generation/model-bridge.ts' && from === 'host' && !['host/generation/generation.ts', 'host/runtime/sessions.ts'].includes(name(file))) fail('Model bridge is restricted to generation and session setup');
}
for (const file of files) {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const clause = ts.isImportDeclaration(node) ? node.importClause : undefined;
        const bindings = clause?.namedBindings;
        const typeOnly = node.isTypeOnly || clause?.isTypeOnly ||
          !!(bindings && ts.isNamedImports(bindings) && !clause.name && bindings.elements.length && bindings.elements.every(item => item.isTypeOnly)) ||
          !!(ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause) && node.exportClause.elements.length && node.exportClause.elements.every(item => item.isTypeOnly));
        check(file, node, node.moduleSpecifier.text, !!typeOnly);
      }
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      check(file, node, node.argument.literal.text, true);
    } else if (ts.isImportEqualsDeclaration(node)) {
      errors.push(`${name(file)}: import-equals is forbidden; use ESM imports`);
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(node.expression) && node.expression.text === 'require')) {
      const argument = node.arguments[0];
      if (argument && ts.isStringLiteralLike(argument)) check(file, node, argument.text, false);
      else errors.push(`${name(file)}: module loading requires a literal specifier`);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}
const visiting = new Set();
const visited = new Set();
function walk(file, stack) {
  if (visiting.has(file)) { errors.push(`Dependency cycle: ${[...stack.slice(stack.indexOf(file)), file].map(name).join(' -> ')}`); return; }
  if (visited.has(file)) return;
  visiting.add(file);
  for (const dependency of graph.get(file)) walk(dependency, [...stack, file]);
  visiting.delete(file);
  visited.add(file);
}
for (const file of files) walk(file, []);
if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1; }
else console.log(`AIRP boundaries verified (${files.length} source modules).`);

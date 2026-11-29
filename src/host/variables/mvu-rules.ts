import { spawnSync } from 'node:child_process';
import { parse } from 'acorn';
import type { Identifier, Literal, Node, Pattern } from 'acorn';
import { buildSync, transformSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { validateEvaluationStamp, validateMvuCompatibility, validateVariableRuntimeState } from '../../shared/core/model.js';
import type { EvaluationStamp, MvuCompatibility, MvuSchemaScript } from '../../shared/core/model.js';
import { validateMvuEvaluationInput, validateMvuEvaluationResult } from '../../shared/mvu/mvu.js';
import type { MvuEvaluationInput, MvuEvaluationResult } from '../../shared/mvu/mvu.js';
import { validateVariableJson, validateVariableValues } from '../../shared/variables/variables.js';
import type { VariableDiagnostic } from '../../shared/variables/variables.js';
import { variableStampSource } from './clock.js';

declare const __AIRP_MVU_REALM__: string;
type Rewrite = { start: number; end: number; text: string };
type CompiledModule = { key: string; source: string; lines: number };
export interface CompiledMvuSchemaScripts {
  source: string;
  keys: string[];
  sourceLines: number;
}

function bindingNames(pattern: Pattern): string[] {
  switch (pattern.type) {
    case 'Identifier':
      return [pattern.name];
    case 'ObjectPattern':
      return pattern.properties.flatMap(property =>
        bindingNames(property.type === 'RestElement' ? property.argument : property.value),
      );
    case 'ArrayPattern':
      return pattern.elements.flatMap(element => (element ? bindingNames(element) : []));
    case 'RestElement':
      return bindingNames(pattern.argument);
    case 'AssignmentPattern':
      return bindingNames(pattern.left);
    default:
      throw Error('Unsupported module declaration binding');
  }
}
function moduleName(node: Identifier | Literal): string {
  const name = node.type === 'Identifier' ? node.name : node.value;
  if (typeof name !== 'string') throw Error('Module names must be strings');
  return name;
}

/**
 * esbuild preserves top-level await in ESM and lowers import() to VM-local
 * Promise/require calls. Acorn lowers only the module envelope into an async
 * function: schema declarations and arbitrary transform bodies are never mined
 * out of the original program or replaced by a handwritten schema.
 */
function compileModule(source: MvuSchemaScript, index: number): CompiledModule {
  const filename = `mvu-schema-${index}.js`;
  const code = transformSync(source.content, {
    loader: 'js',
    format: 'esm',
    target: 'es2024',
    supported: { 'dynamic-import': false },
    sourcefile: filename,
    legalComments: 'none',
  }).code;
  const program = parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
  let prefix = '__airpMvuModule';
  while (code.includes(prefix)) prefix += '_';
  const exportsName = `${prefix}Exports`,
    requireName = `${prefix}Require`,
    metaName = `${prefix}Meta`;
  const key = `__airp_mvu_source_${index}`;
  const rewrites: Rewrite[] = [],
    imports: string[] = [],
    exports: string[] = [];
  let temporary = 0;
  const erase = (node: Node): void => {
    rewrites.push({
      start: node.start,
      end: node.end,
      text: '\n'.repeat((code.slice(node.start, node.end).match(/\n/g) ?? []).length),
    });
  };
  const getter = (name: string, expression: string): void => {
    exports.push(
      `Object.defineProperty(${exportsName}, ${JSON.stringify(name)}, { enumerable: true, get: () => ${expression} });`,
    );
  };
  const imported = (node: Literal): string => {
    const local = `${prefix}Import${temporary++}`;
    imports.push(`const ${local} = ${requireName}(${JSON.stringify(moduleName(node))});`);
    return local;
  };
  for (const node of program.body) {
    if (node.type === 'ImportDeclaration') {
      if (node.attributes.length) throw Error('Unsupported module import attributes');
      const local = imported(node.source);
      for (const specifier of node.specifiers) {
        const expression =
          specifier.type === 'ImportNamespaceSpecifier'
            ? local
            : `${local}[${JSON.stringify(specifier.type === 'ImportDefaultSpecifier' ? 'default' : moduleName(specifier.imported))}]`;
        imports.push(`const ${specifier.local.name} = ${expression};`);
      }
      erase(node);
    } else if (node.type === 'ExportNamedDeclaration') {
      if (node.attributes.length) throw Error('Unsupported module export attributes');
      if (node.declaration) {
        rewrites.push({ start: node.start, end: node.declaration.start, text: '' });
        const names =
          node.declaration.type === 'VariableDeclaration'
            ? node.declaration.declarations.flatMap(item => bindingNames(item.id))
            : node.declaration.id
              ? [node.declaration.id.name]
              : [];
        for (const name of names) getter(name, name);
      } else {
        const local = node.source ? imported(node.source) : undefined;
        for (const specifier of node.specifiers)
          getter(
            moduleName(specifier.exported),
            local ? `${local}[${JSON.stringify(moduleName(specifier.local))}]` : moduleName(specifier.local),
          );
        erase(node);
      }
    } else if (node.type === 'ExportDefaultDeclaration') {
      const declaration = node.declaration;
      const named =
        (declaration.type === 'FunctionDeclaration' || declaration.type === 'ClassDeclaration') && declaration.id;
      if (named) {
        rewrites.push({ start: node.start, end: declaration.start, text: '' });
        getter('default', named.name);
      } else {
        const local = `${prefix}Default${temporary++}`;
        rewrites.push({ start: node.start, end: declaration.start, text: `const ${local} = ` });
        rewrites.push({ start: node.end, end: node.end, text: ';' });
        getter('default', local);
      }
    } else if (node.type === 'ExportAllDeclaration') {
      if (node.attributes.length) throw Error('Unsupported module export attributes');
      const local = imported(node.source);
      if (node.exported) getter(moduleName(node.exported), local);
      else
        exports.push(
          `for (const key of Object.keys(${local})) if (key !== 'default' && key !== '__esModule' && !Object.hasOwn(${exportsName}, key)) Object.defineProperty(${exportsName}, key, { enumerable: true, get: () => ${local}[key] });`,
        );
      erase(node);
    }
  }
  // import.meta is module metadata, not an authorization to load a URL.
  const visit = (node: Node): void => {
    if (node.type === 'MetaProperty') {
      const meta = node as Node & { meta: Identifier; property: Identifier };
      if (meta.meta.name === 'import' && meta.property.name === 'meta')
        rewrites.push({ start: node.start, end: node.end, text: metaName });
    }
    for (const value of Object.values(node as unknown as Record<string, unknown>)) {
      if (Array.isArray(value)) {
        for (const child of value as unknown[])
          if (child && typeof child === 'object' && 'type' in child && typeof child.type === 'string')
            visit(child as Node);
      } else if (value && typeof value === 'object' && 'type' in value && typeof value.type === 'string')
        visit(value as Node);
    }
  };
  visit(program);
  rewrites.sort((left, right) => left.start - right.start || left.end - right.end);
  const body: string[] = [];
  let offset = 0;
  for (const rewrite of rewrites) {
    body.push(code.slice(offset, rewrite.start), rewrite.text);
    offset = rewrite.end;
  }
  body.push(code.slice(offset));
  const compiledSource = `globalThis[${JSON.stringify(key)}] = function(${requireName}) {
 const require = ${requireName};
 return async function(${exportsName}) {
  "use strict";
  const ${metaName} = Object.freeze({ url: ${JSON.stringify(`airp-mvu:${encodeURIComponent(source.id)}`)} });
  ${exports.join('\n')}
  ${imports.join('\n')}
  ${body.join('')}
  Object.freeze(${exportsName});
 };
};`;
  // A top-level await becomes function-local only after the module envelope is
  // wrapped. Lowering async earlier rejects valid original Tavern ES modules.
  const lowered = transformSync(compiledSource, {
    loader: 'js',
    format: 'iife',
    target: 'es2024',
    supported: { 'dynamic-import': false, 'async-await': false, 'async-generator': false },
    sourcefile: filename,
    legalComments: 'none',
  }).code;
  return { key, source: lowered, lines: Math.max(1, source.content.split('\n').length) };
}

/** Original source factories for another existing isolated AIRP VM. */
export function compileMvuSchemaScripts(compatibility: MvuCompatibility): CompiledMvuSchemaScripts {
  const modules = validateMvuCompatibility(compatibility).schemaScripts.map(compileModule);
  return {
    source: modules.map(module => module.source).join('\n'),
    keys: modules.map(module => module.key),
    sourceLines: Math.max(1, ...modules.map(module => module.lines)),
  };
}
/** Lodash discovers the isolated global through self, never through Function(). */
let fallbackMvuRealm: string | undefined;
export function mvuRealmBootstrap(): string {
  const source =
    typeof __AIRP_MVU_REALM__ === 'string'
      ? __AIRP_MVU_REALM__
      : (fallbackMvuRealm ??= buildSync({
          entryPoints: [fileURLToPath(new URL('./mvu-realm.ts', import.meta.url))],
          bundle: true,
          write: false,
          format: 'iife',
          globalName: 'AIRPMvuRealm',
          platform: 'browser',
          target: 'es2024',
          supported: { 'async-await': false, 'async-generator': false },
        }).outputFiles[0].text);
  return `var AIRPMvuRealm = (() => {\n"use strict";\nObject.defineProperty(globalThis, 'self', {value:globalThis,writable:false,configurable:false});\n${source}\nreturn AIRPMvuRealm;\n})();`;
}

export class MvuExecutionError extends Error {
  constructor(readonly diagnostic: VariableDiagnostic) {
    super(diagnostic.reason);
  }
}
export interface MvuVmProgram {
  bootstrap?: string[];
  scripts: string[];
  resultExpression: string;
}
// Node #66439: an afterEvaluate watchdog can leave Node's async-hook stack
// corrupted even when the VM timeout is caught. An OS process, not a Worker
// thread or disabled hook checks, contains that engine-level failure.
const vmProcessSource = String.raw`
 "use strict";
 const {createContext,Script}=require('node:vm');
 const {readFileSync,writeFileSync}=require('node:fs');
 try {
  const program=JSON.parse(readFileSync(0,'utf8'));
  const context=createContext(Object.create(null),{codeGeneration:{strings:false,wasm:false},microtaskMode:'afterEvaluate'});
  // Trusted bundled dependency startup has its own budget; authored turns stay at 1s.
  for(const source of program.bootstrap??[])new Script(source).runInContext(context,{timeout:10000});
  for(const source of program.scripts)new Script(source).runInContext(context,{timeout:1000});
  const serialized=new Script(program.resultExpression).runInContext(context,{timeout:1000});
  if(typeof serialized!=='string')process.exitCode=1;
  else writeFileSync(1,serialized);
 } catch {
  // Never read, stringify or inspect a thrown VM value, including its stack.
  process.exitCode=1;
 }
`;
/** Same VM and native machine, with one watchdog-supervised process per call. */
export function runMvuVmScripts(program: MvuVmProgram): string {
  try {
    const execution = spawnSync(process.execPath, ['--input-type=commonjs', '--eval', vmProcessSource], {
      input: JSON.stringify(program),
      encoding: 'utf8',
      timeout: (program.bootstrap?.length ?? 0) * 10000 + (program.scripts.length + 1) * 1000 + 1000,
      maxBuffer: Number.MAX_SAFE_INTEGER,
    });
    // Only the OS exit status and the serialized JSON channel cross this boundary.
    // stderr and native/VM exception objects are deliberately never examined.
    if (execution.status === 0 && typeof execution.stdout === 'string') return execution.stdout;
  } catch {
    // Spawn failures use the same constant diagnostic, not an untrusted exception.
  }
  throw new MvuExecutionError({
    code: 'rule',
    stage: 'script',
    reason: 'MVU VM execution timed out or child execution was interrupted',
    line: 1,
  });
}

/** Pure, bounded compatibility evaluation. VariableService remains the only writer. */
export function evaluateMvu(input: MvuEvaluationInput, stamp?: EvaluationStamp): MvuEvaluationResult {
  let stage: 'operation' | 'script' | 'output' = 'operation';
  let lines = 1;
  try {
    const validated = validateMvuEvaluationInput(input);
    if (validated.action === 'commands')
      return {
        ok: false,
        error: {
          code: 'operation',
          stage: 'operation',
          reason: 'Command-only parsing belongs to the native command dispatcher',
        },
      };
    validated.state = validateVariableRuntimeState(validated.state);
    if (validated.replacement !== undefined) validated.replacement = validateVariableValues(validated.replacement);
    if (validated.messageBefore !== undefined)
      validated.messageBefore = validateVariableRuntimeState(validated.messageBefore);
    if (validated.nativeSchema !== undefined) validated.nativeSchema = validateVariableValues(validated.nativeSchema);
    if (validated.commands !== undefined) validateVariableJson(validated.commands);
    const clock = stamp === undefined ? undefined : validateEvaluationStamp(stamp);
    stage = 'script';
    lines = Math.max(1, ...validated.compatibility.schemaScripts.map(source => source.content.split('\n').length));
    const compiled = compileMvuSchemaScripts(validated.compatibility);
    const scripts: string[] = [];
    if (compiled.source) scripts.push(compiled.source);
    const payload = JSON.stringify(JSON.stringify(validated));
    const sources = compiled.keys
      .map(key => `{factory:globalThis[${JSON.stringify(key)}],lines:${compiled.sourceLines}}`)
      .join(',');
    const deletions = compiled.keys.map(key => `delete globalThis[${JSON.stringify(key)}];`).join('\n');
    scripts.push(`(() => {
   const sources = [${sources}];
   ${deletions}
   const AIRPMvuRealm = globalThis.__airp_mvu_realm; delete globalThis.__airp_mvu_realm;
   const createEvaluator = AIRPMvuRealm.createMvuEvaluator;
   const serialize = AIRPMvuRealm.serializeMvuResult;
   const request = JSON.parse(${payload});
   let result, loaded = false, started = false;
   const fallback = () => ({ok:false,error:{code:'rule',stage:'output',reason:'MVU evaluation could not produce a JSON result',line:${lines}}});
   const evaluator = createEvaluator(${lines});
   Object.defineProperty(globalThis, '__airp_mvu_result', { get: Object.freeze(() => {
    if (result === undefined) return serialize({ok:false,error:{code:'rule',stage:'registration',reason:'MVU module or ready registration did not settle',line:${lines}}});
    if (result.ok) {
     const failure = evaluator.audit();
     if (failure) return serialize({ok:false,error:failure});
    }
    return serialize(result);
   }), configurable: false });
   Object.defineProperty(globalThis, '__airp_mvu_finish', { value: Object.freeze(() => {
    if (started || !loaded) return;
    started = true;
    void (async () => {
     try { result = await evaluator.evaluate(request); }
     catch { result = fallback(); }
    })();
   }), writable: false, configurable: false });
   const preparation = evaluator.prepare(request);
   if (preparation) { result = {ok:false,error:preparation}; started = true; }
   else void (async () => {
    try { await evaluator.load(sources); loaded = true; }
    catch { result = fallback(); started = true; }
   })();
  })();`);
    // Each fixed stage drains the VM's own microtasks before the next stage.
    scripts.push('globalThis.__airp_mvu_finish()');
    const bootstrap = [
      `${clock ? `${variableStampSource(clock)};` : ''}\n(() => { ${mvuRealmBootstrap()} Object.defineProperty(globalThis, '__airp_mvu_realm', {value:AIRPMvuRealm,configurable:true}); })()`,
    ];
    const serialized = runMvuVmScripts({ bootstrap, scripts, resultExpression: 'globalThis.__airp_mvu_result' });
    stage = 'output';
    const result = validateMvuEvaluationResult(JSON.parse(serialized));
    if (result.ok) result.state = validateVariableRuntimeState(result.state);
    return result;
  } catch (error) {
    if (error instanceof MvuExecutionError) return { ok: false, error: { ...error.diagnostic, line: lines } };
    // Native input validation, Acorn/esbuild and JSON decoding throw host errors;
    // all VM execution/exception inspection stays behind the supervised boundary.
    return {
      ok: false,
      error: {
        code: stage === 'operation' ? 'operation' : 'rule',
        stage,
        reason: error instanceof Error ? error.message : 'MVU evaluation failed',
        ...(stage === 'script' ? { line: lines } : {}),
      },
    };
  }
}

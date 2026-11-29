import { compileFunction, createContext, Script } from 'node:vm';
import ejs from 'ejs';
import { ContractError, jsonObject, jsonValue, validateVariableRuntimeState } from '../../shared/core/model.js';
import type { EvaluationEnv } from '../../shared/core/compat.js';
import type {
  TemplateVariableMessage,
  TemplateVariableContext,
  TemplateVariableState,
} from '../../shared/variables/script-variable-context.js';
import { initializationState } from '../../shared/core/message.js';
import { createScriptVariableBindings } from '../variables/script-variable-port.js';
import { compileVariableDefinition } from '../variables/schema.js';
import {
  evaluateVariableItem,
  replaceVariableValues,
  variableRealmBootstrap,
  variableRuleScript,
} from '../variables/rule-runtime.js';
import { compileMvuSchemaScripts, mvuRealmBootstrap, runMvuVmScripts } from '../variables/mvu-rules.js';
import { variableStampScript, variableStampSource } from '../variables/clock.js';
import type { VariableActor } from '../../shared/variables/variables.js';
import type { FrozenVariableConfig, JsonObject, JsonValue, VariableRuntimeState } from '../../shared/core/model.js';
import type { PreparedDefinition } from '../variables/schema.js';

// The worker prepares JSON state; author code only receives realm-owned ports and copies.
const bootstrap = String.raw`
  const path = value => {
    const parts = Array.isArray(value) ? value : String(value).startsWith('/') ? String(value).slice(1).split('/').map(x=>x.replaceAll('~1','/').replaceAll('~0','~')) : String(value).replace(/\[(?:"([^"]+)"|'([^']+)'|(\d+))\]/g, (_,a,b,c)=>'.'+(a??b??c)).split('.').filter(Boolean);
    if(parts.some(x=>['__proto__','prototype','constructor'].includes(x)))throw Error('Unsafe variable path');return parts;
  };
  const get = (root,key,fallback) => { let value=root; for(const part of path(key)){if(value==null||typeof value!=='object'||!Object.hasOwn(value,part))return fallback;value=value[part];}return value; };
  const set = (root,key,value) => {const parts=path(key);if(!parts.length)throw Error('Empty variable path');let node=root;for(let i=0;i<parts.length-1;i++){if(!Object.hasOwn(node,parts[i])||node[parts[i]]==null||typeof node[parts[i]]!=='object')node[parts[i]]=/^\d+$/.test(parts[i+1])?[]:{};node=node[parts[i]];}node[parts.at(-1)]=value;return value;};
  if(!input.prepared?.definition.mvu)globalThis._={get,set,has:(root,key)=>get(root,key)!==undefined,cloneDeep:AIRPVariableRealm.cloneVariableData,isArray:Array.isArray,isObject:value=>value!==null&&typeof value==='object'};
  globalThis.escapeFn=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&#34;',"'":'&#39;'}[c]));
  globalThis.include=()=>{throw Error('Template file includes are unavailable');};
  Object.assign(globalThis, input.snapshot);
  AIRPVariableRealm.installVariableBindings(globalThis,variablePort.bindings,variablesApi);
  globalThis.window=globalThis;
  globalThis.SillyTavern={getContext:()=>({chat:input.snapshot.chat??[],chatMetadata:{...(input.snapshot.metadata??{}),variables:getvar(null,'local')},variables:getvar(null,'local'),globalVariables:getvar(null,'global'),name1:input.snapshot.user,name2:input.snapshot.char})};
  globalThis.getMessageVariable=(key,opts)=>getvar(key,{...opts,scope:'message'});
  globalThis.getwi=(bookOrTitle,title)=>{const book=title===undefined?undefined:bookOrTitle,key=title===undefined?bookOrTitle:title;const entry=(input.snapshot.worldInfo??[]).find(value=>(book===undefined||value.world===book||value.book===book)&&(value.uid===key||value.comment===key));return entry?String(entry.content??''):'';};
  globalThis.getWorldInfo=getwi;
  globalThis.console={log(){},warn(){},error(){},info(){},debug(){}};
`;

/** Drop local world-info timing at the variable evaluator boundary. */
export function templateRuntimeState({ values, mvu }: VariableRuntimeState): VariableRuntimeState {
  return mvu === undefined ? { values } : { values, mvu };
}

export function configureTemplateEnvironment(env: EvaluationEnv, context: TemplateVariableContext): void {
  env.templateContext = structuredClone(context);
  env.bindVariables = target => {
    const current = target.templateContext!;
    let compiled: PreparedDefinition | undefined;
    const preparedDefinition = () => {
      if (!current.configuration) return undefined;
      compiled ??= compileVariableDefinition(current.configuration.variableDefinition);
      return compiled;
    };
    const port = createScriptVariableBindings({
      ...current,
      sessionId: '', sessionRevision: 0, globalsRevision: 0,
      state: templateRuntimeState(target.state),
      globals: target.globals,
      clone: value => jsonValue(value) as typeof value,
      evaluate: (state, actor, operation) =>
        evaluateVariableItem({ definition: preparedDefinition()!, state, actor, operation, stamp: target.stamp }),
      replace: (state, actor, replacement, replacementMvu) => {
        const definition = preparedDefinition();
        return definition
          ? replaceVariableValues({
              definition,
              state,
              actor,
              replacement,
              ...(replacementMvu === undefined ? {} : { mvu: replacementMvu }),
              stamp: target.stamp,
            })
          : {
              ok: true,
              state: {
                ...state,
                values: jsonObject(replacement),
                ...(replacementMvu === undefined ? {} : { mvu: replacementMvu }),
              },
            };
      },
    });
    const api = port.templateApi;
    const accept = () => {
      const result = api.snapshot();
      Object.assign(target.state, result.state);
      if (result.state.mvu === undefined) delete target.state.mvu;
      target.globals = result.globals;
      current.runtime = result.runtime;
    };
    target.getVariable = (scope, name) => api.getvar(name, scope);
    const write = (scope: 'local' | 'global', name: string, value: JsonValue | undefined) => {
      try {
        api.setvar(name, value, scope);
        accept();
      } catch (error) {
        if (error instanceof Error) error.name = 'MacroRuntimeError';
        throw error;
      }
    };
    target.setVariable = (scope, name, value) => write(scope, name, value);
    target.deleteVariable = (scope, name) => write(scope, name, undefined);
  };
  env.bindVariables(env);
}

export function templateVariableContext(
  env: EvaluationEnv,
  configuration?: FrozenVariableConfig,
  messages: TemplateVariableMessage[] = [],
  actor: VariableActor = 'user',
  runtime?: TemplateVariableState,
): TemplateVariableContext {
  const initial: VariableRuntimeState = configuration ? initializationState(configuration) : { values: {} };
  return {
    actor,
    configuration,
    messages: structuredClone(messages),
    position: Math.max(-1, ...messages.map((m, i) => m.position ?? i)) + 1,
    runtime: runtime
      ? structuredClone(runtime)
      : {
          cache: structuredClone(env.state.values),
          ...(env.state.mvu === undefined ? {} : { cacheMvu: structuredClone(env.state.mvu) }),
          initial: structuredClone(initial.values),
          initialSource: initial.values,
          ...(initial.mvu === undefined
            ? {}
            : { initialMvu: structuredClone(initial.mvu), initialSourceMvu: initial.mvu }),
          storyWrites: 0,
          globalWrites: 0,
          messageWrites: [],
        },
  };
}

function renderMvuTemplate(
  source: string,
  env: EvaluationEnv,
  snapshot: JsonObject,
  prepared: PreparedDefinition,
  readOnly: boolean,
): string {
  const compatibility = prepared.definition.mvu!;
  const compiled = compileMvuSchemaScripts(compatibility);
  const payload = JSON.stringify(
    JSON.stringify({
      ...env.templateContext!,
      dryRun: readOnly,
      state: templateRuntimeState(env.state),
      globals: env.globals,
      snapshot,
      prepared,
      nowMs: env.stamp.nowMs,
    }),
  );
  const preparation = JSON.stringify(
    JSON.stringify({
      action: 'initialize',
      compatibility,
      state: templateRuntimeState(env.state),
      actor: env.templateContext!.actor,
      nativeSchema: prepared.definition.schema,
    }),
  );
  const modules = compiled.keys
    .map(
      (key, index) =>
        `({factory:globalThis[${JSON.stringify(key)}],lines:${Math.max(1, compatibility.schemaScripts[index].content.split('\n').length)}})`,
    )
    .join(',');
  const rules = prepared.definition.rulesSource;
  if (rules?.trim()) variableRuleScript(rules);
  const factories = `${rules?.trim() ? `globalThis.__rule=function(z,registerVariableRules,registerMvuSchema){\n${rules}\n};` : ''}\n${compiled.source}\nglobalThis.__render=function(){let __output='';function __append(value){if(value!==undefined&&value!==null)__output+=value;}\n${source}\nreturn __output;};`;
  const setup = `(() => {
    const {native:AIRPVariableRealm,mvu:AIRPMvuRealm}=globalThis.__airp_template_realms; delete globalThis.__airp_template_realms;
    const native=AIRPVariableRealm, serialize=native.serializeVariableResult, describe=native.diagnostic;
    const ruleSource=globalThis.__rule, render=globalThis.__render;delete globalThis.__rule;delete globalThis.__render;
    const sources=[${modules}];for(const key of ${JSON.stringify(compiled.keys)})delete globalThis[key];
    const mvu=AIRPMvuRealm.createMvuEvaluator(${compiled.sourceLines},true);
    const input=JSON.parse(${payload}), request=JSON.parse(${preparation});
    let ready=false,result;
    const fail=error=>{result={ok:false,error};};
    const initialFailure=mvu.prepare(request);
    if(initialFailure)fail(initialFailure);else mvu.load(sources).then(()=>{ready=true;},error=>fail(describe(error,'script')));
    const execute=Object.freeze(() => {
      if(result!==undefined)return;
      const failure=mvu.audit();if(failure){fail(failure);return;}
      if(!ready){fail({code:'rule',stage:'registration',reason:'MVU module registration did not settle'});return;}
      const module={exports:{}};((module,exports,require)=>{${prepared.validatorSource}\n})(module,module.exports,native.validatorHelper);
      const evaluator=native.createEvaluator(input.prepared,module.exports,ruleSource,state=>mvu.parseValues(state));
      const variablePort=native.createScriptVariableBindings({...input,sessionId:input.sessionId??'',sessionRevision:input.sessionRevision??0,globalsRevision:input.globalsRevision??0,clone:native.cloneVariableData,evaluate:(state,actor,operation)=>{
        const failure=mvu.prepare({action:'item',compatibility:${JSON.stringify(compatibility)},state,actor,operation});
        return failure?({ok:false,error:{...failure,index:0,path:operation.path}}):evaluator.evaluateItem({state,actor,operation});
      },replace:(state,actor,replacement,replacementMvu)=>{
        const failure=mvu.prepare({action:'replace',compatibility:${JSON.stringify(compatibility)},state,actor,replacement,...(replacementMvu===undefined?{}:{mvu:replacementMvu})});
        return failure?({ok:false,error:failure}):evaluator.replace({state,actor,replacement,...(replacementMvu===undefined?{}:{mvu:replacementMvu})});
      }});
      const variablesApi=variablePort.templateApi;
      ${bootstrap}
      try {result={ok:true,text:render(),...variablePort.snapshot()};}catch(error){result={ok:false,error:describe(error,'script'),...variablePort.snapshot()};}finally{variablePort.dispose();}
    });
    const finish=Object.freeze(() => {const failure=mvu.audit();return serialize(failure?{ok:false,error:failure}:result??{ok:false,error:{code:'rule',stage:'registration',reason:'MVU template evaluation did not settle'}});});
    Object.defineProperty(globalThis,'__airp_mvu_template',{value:Object.freeze({execute,finish}),writable:false,configurable:false});
  })();`;
  const libraryBootstrap = `${variableStampSource(env.stamp)};\n(() => { ${variableRealmBootstrap()} ${mvuRealmBootstrap()} Object.defineProperty(globalThis,'__airp_template_realms',{value:Object.freeze({native:AIRPVariableRealm,mvu:AIRPMvuRealm}),configurable:true}); })()`;
  return runMvuVmScripts({
    bootstrap: [libraryBootstrap],
    scripts: [factories, setup, 'globalThis.__airp_mvu_template.execute()'],
    resultExpression: 'globalThis.__airp_mvu_template.finish()',
  });
}

export function compileEjsSource(text: string, allowAsync = false): string {
  const template = new ejs.Template(text, { compileDebug: false }) as ejs.Template & {
    source: string;
    generateSource(): void;
  };
  template.generateSource();
  const source = template.source;
  // EJS tags are copied verbatim: reject code that closes the render wrapper.
  if (allowAsync) new Script(`(async function(){\n${source}\n})`, { filename: 'message-template.js' });
  else compileFunction(source, [], { filename: 'message-template.js' });
  return source;
}

export function renderTemplate(text: string, env: EvaluationEnv, snapshot: JsonObject, readOnly = false): string {
  if (!text.includes('<%')) return text;
  if (!env.templateContext) configureTemplateEnvironment(env, templateVariableContext(env));
  // EJS only generates source on the host. Functions and authored rules execute in the same VM.
  let source: string;
  try {
    source = compileEjsSource(text);
  } catch (error) {
    throw new ContractError(
      `消息模板处理失败：${error instanceof Error ? error.message : String(error)}`,
      'invalid-preset',
    );
  }
  const configuration = env.templateContext!.configuration;
  const prepared = configuration ? compileVariableDefinition(configuration.variableDefinition) : undefined;
  const rules = prepared?.definition.rulesSource;
  const context = prepared?.definition.mvu
    ? undefined
    : createContext(Object.create(null), {
        name: 'AIRP message template',
        codeGeneration: { strings: false, wasm: false },
        microtaskMode: 'afterEvaluate',
      });
  const run = (script: Script): unknown => {
    try {
      return script.runInContext(context!, { timeout: 1000 });
    } catch {
      throw new ContractError('消息模板处理失败：模板或变量规则执行 timed out 或 VM 执行被中断', 'invalid-preset');
    }
  };
  if (context) run(variableStampScript(env.stamp));
  if (context && rules?.trim()) {
    try {
      run(variableRuleScript(rules));
    } catch {
      throw new ContractError('消息模板处理失败：变量规则源码无法执行', 'invalid-preset');
    }
  }
  if (context)
    run(
      new Script(
        `globalThis.__render=function(){let __output='';function __append(value){if(value!==undefined&&value!==null)__output+=value;}\n${source}\nreturn __output;};`,
        { filename: 'message-template.js' },
      ),
    );
  const payload = JSON.stringify(
    JSON.stringify({
      ...env.templateContext!,
      dryRun: readOnly,
      state: templateRuntimeState(env.state),
      globals: env.globals,
      snapshot,
      prepared,
      nowMs: env.stamp.nowMs,
    }),
  );
  const execution = `(() => {
    const ruleSource=globalThis.__rule, render=globalThis.__render;delete globalThis.__rule;delete globalThis.__render;
    ${variableRealmBootstrap()}
    const input=JSON.parse(${payload});
    let evaluator;
    if(input.prepared){const module={exports:{}};((module,exports,require)=>{${prepared?.validatorSource ?? ''}\n})(module,module.exports,AIRPVariableRealm.validatorHelper);evaluator=AIRPVariableRealm.createEvaluator(input.prepared,module.exports,ruleSource);}
    const variablePort=AIRPVariableRealm.createScriptVariableBindings({...input,sessionId:input.sessionId??'',sessionRevision:input.sessionRevision??0,globalsRevision:input.globalsRevision??0,clone:AIRPVariableRealm.cloneVariableData,evaluate:(state,actor,operation)=>evaluator.evaluateItem({state,actor,operation}),replace:(state,actor,replacement,replacementMvu)=>evaluator?evaluator.replace({state,actor,replacement,...(replacementMvu===undefined?{}:{mvu:replacementMvu})}):({ok:true,state:{...state,values:replacement,...(replacementMvu===undefined?{}:{mvu:replacementMvu})}})});
    const variablesApi=variablePort.templateApi;
    ${bootstrap}
    try {
      const text=render();
      return AIRPVariableRealm.serializeVariableResult({ok:true,text,...variablePort.snapshot()});
    } catch(error) {return AIRPVariableRealm.serializeVariableResult({ok:false,error:AIRPVariableRealm.diagnostic(error,'script'),...variablePort.snapshot()});}
    finally {variablePort.dispose();}
  })()`;
  const serialized = prepared?.definition.mvu
    ? renderMvuTemplate(source, env, snapshot, prepared, readOnly)
    : run(new Script(execution, { filename: 'message-template.js' }));
  if (typeof serialized !== 'string') throw new ContractError('消息模板未返回 JSON', 'invalid-preset');
  const result = jsonObject(JSON.parse(serialized));
  if (result.ok !== true)
    throw new ContractError(`消息模板处理失败：${jsonObject(result.error).reason}`, 'invalid-preset');
  if (typeof result.text !== 'string') throw new ContractError('消息模板未返回正文', 'invalid-preset');
  const state = validateVariableRuntimeState(result.state);
  Object.assign(env.state, state);
  if (state.mvu === undefined) delete env.state.mvu;
  env.globals = jsonObject(result.globals);
  env.templateContext!.runtime = result.runtime as unknown as TemplateVariableState;
  env.bindVariables!(env);
  return result.text;
}

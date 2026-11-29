import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';
import { CompatRunner } from '../src/host/runtime/compat-runner.js';
import { validatePresetLabInput } from '../src/shared/preset/preset-lab.js';

test('preset output settings discover active tool names and save a single selection', async () => {
 const tool = (name: string) => `return {name:${JSON.stringify(name)},description:'Reply',parameters:{type:'object'},action:()=>{throw Error('action must not run')}};`;
 const data = {
  prompts: [{identifier:'SPresetSettings',content:'{}'}],
  prompt_order: [{character_id:100001,order:[
   {identifier:'cached',enabled:true},{identifier:'imported',enabled:true},{identifier:'duplicate',enabled:true},
   {identifier:'disabled',enabled:true},{identifier:'invalid',enabled:true},{identifier:'inactive',enabled:false},
   {identifier:'reserved',enabled:true},
  ]},{character_id:2,order:[{identifier:'other',enabled:true}]}],
  extensions: {SPreset:{ToolBindings:{
   cached:{enabled:true,valid:true,resolvedName:'cached_reply',code:tool('cached_reply')},
   imported:{enabled:true,valid:true,code:tool('imported_reply')},
   duplicate:{enabled:true,valid:true,resolvedName:'cached_reply',code:tool('cached_reply')},
   disabled:{enabled:false,valid:true,resolvedName:'disabled_reply',code:tool('disabled_reply')},
   invalid:{enabled:true,valid:false,resolvedName:'invalid_reply',code:tool('invalid_reply')},
   inactive:{enabled:true,valid:true,resolvedName:'inactive_reply',code:tool('inactive_reply')},
   reserved:{enabled:true,valid:true,resolvedName:'finish_turn',code:tool('finish_turn')},
   other:{enabled:true,valid:true,code:tool('other_reply')},
  },OutputPreprocessing:{enabled:true,consumeToolCalls:true,bodyToolNames:['missing_reply'],script:'({buffer})=>buffer',custom:'keep'}}},
 };
 // Only DSH's host-provided widgets are substituted; the editor, RPC client and
 // isolated tool-definition worker are production code.
 const primitives = `import React from 'react';
 export const Button=({variant,size,icon,children,...props})=>React.createElement('button',{type:'button',...props},icon,children);
 export const Checkbox=({label,checked,onChange,...props})=>React.createElement('label',{},React.createElement('input',{type:'checkbox',checked,onChange:e=>onChange(e.target.checked),...props}),label);
 export const Switch=Checkbox;export const Modal=()=>null;export const Input=({icon,...props})=>React.createElement('input',props);
 export const Tag=({children,...props})=>React.createElement('span',props,children);
 export const DisclosureRow=({title,children})=>React.createElement('div',{},title,children);
 export const Menu=({open,anchor,items=[],onSelect})=>React.createElement(React.Fragment,{},anchor,open?React.createElement('div',{role:'menu'},items.filter(i=>!i.type).map(i=>React.createElement('button',{key:i.id,type:'button',role:'menuitem',disabled:i.disabled,onClick:()=>onSelect?.(i.id)},i.label))):null);
 export const MenuSurface=React.forwardRef(({children,...props},ref)=>React.createElement('div',{ref,...props},children));
 export const MenuItemButton=({children,disabled,onSelect})=>React.createElement('button',{type:'button',role:'menuitem',disabled,onClick:onSelect},children);
 export const useDismissOnOutsidePointer=()=>{};
 export const MENU_TRANSITION_MS={enter:40,dismiss:80,replace:10,prepare:20};
 export const SegmentedTabs=({items=[],value,onChange})=>React.createElement('div',{role:'tablist'},items.map(i=>React.createElement('button',{key:i.value,type:'button',role:'tab','aria-selected':value===i.value,onClick:()=>onChange(i.value)},i.label)));
 export const StateDot=()=>null;
 export const AnimatedRows=({children,className})=>React.createElement('div',{className},children);
 export const IconChevronDownOutlineRegular=()=>null,IconQuestionOutlineRegular=()=>null,IconCheckOutlineRegular=()=>null,IconCloseOutlineRegular=()=>null,IconSearchOutlineRegular=()=>null,IconDragHandleOutlineRegular=()=>null,IconEllipsisOutlineRegular=()=>null;`;
 const bundle = await build({stdin:{contents:`import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import {PresetExtensionsEditor} from './src/client/resources/preset/PresetExtensionsEditor.tsx';import {PresetToolEditor} from './src/client/resources/preset/PresetToolEditor.tsx';
 function App(){const [data,setData]=useState(${JSON.stringify(data)}),[order,setOrder]=useState(null);window.data=data;window.setData=setData;window.setOrder=setOrder;return <><PresetExtensionsEditor data={data} selectedOrder={order} change={setData}/><PresetToolEditor data={data} identifier="cached" change={setData}/></>;}createRoot(document.getElementById('root')).render(<App/>);`,resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false,format:'esm',platform:'browser',jsx:'automatic',plugins:[{name:'native-primitives',setup(b){b.onResolve({filter:/^@deepseek-ai\/dsh-client-ui-primitives$/},()=>({path:'primitives',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:primitives,loader:'js',resolveDir:process.cwd()}));}}]});
 const runner = new CompatRunner(), errors: string[] = [];
 const server = createServer(async (req,res) => {
  if(req.url==='/app.js'){res.setHeader('Content-Type','application/javascript');res.end(bundle.outputFiles[0].text);return;}
  if(req.url==='/api/airp/rpc'){
   let body='';for await(const chunk of req)body+=chunk;
   const {op,...input}=JSON.parse(body);assert.equal(op,'presetLab');
   const value=await runner.run('lab',validatePresetLabInput(input),{nowMs:1,randomSeed:'body-tools'});
   res.setHeader('Content-Type','application/json');res.end(JSON.stringify({ok:true,value}));return;
  }
  res.end('<!doctype html><html><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const browser=await chromium.launch({headless:true});
 try {
  const address=server.address();assert.ok(address&&typeof address==='object');
  const page=await browser.newPage();page.setDefaultTimeout(5000);page.on('pageerror',error=>errors.push(error.message));
  await page.goto(`http://127.0.0.1:${address.port}`);
 await page.getByRole('button',{name:'回复流处理',exact:true}).click();
 const choices=page.getByRole('combobox',{name:'正文工具名称',exact:true});
 const openChoices=async()=>{await choices.click();await page.getByRole('menu').waitFor();};
 const pickTool=async(name)=>{await openChoices();await page.getByRole('menuitem',{name,exact:true}).click();};
 await page.waitForTimeout(300);
 await openChoices();
 await page.getByRole('menuitem',{name:'imported_reply',exact:true}).waitFor();
 assert.equal(await page.getByRole('menuitem',{name:'cached_reply',exact:true}).count(),1,'duplicate tool names share a selection');
 for(const name of ['disabled_reply','invalid_reply','inactive_reply','finish_turn','other_reply'])assert.equal(await page.getByRole('menuitem',{name,exact:true}).count(),0);
 assert.equal(await page.getByRole('textbox',{name:'正文工具名称',exact:true}).count(),0,'names cannot be mistyped');
 assert.equal(await choices.getAttribute('data-value'),'missing_reply','unavailable saved names stay visible until changed');
 await page.getByRole('menuitem',{name:'cached_reply',exact:true}).click();
 await pickTool('imported_reply');
 const selected=await page.evaluate(()=>({settings:(window as any).data.extensions.SPreset,backup:JSON.parse((window as any).data.prompts[0].content)}));
 assert.deepEqual(selected.settings.OutputPreprocessing.bodyToolNames,['imported_reply'],'selecting another tool replaces the previous selection');
 assert.equal(selected.settings.OutputPreprocessing.custom,'keep');
 assert.deepEqual(selected.backup,selected.settings);
 await page.getByRole('checkbox',{name:'用作正文工具',exact:true}).check();
 assert.deepEqual(await page.evaluate(()=>(window as any).data.extensions.SPreset.OutputPreprocessing.bodyToolNames),['cached_reply'],'the tool binding shortcut also selects exactly one body tool');
 await page.evaluate(()=>(window as any).setOrder(1));
 await page.waitForTimeout(300);
 await openChoices();
 await page.getByRole('menuitem',{name:'other_reply',exact:true}).waitFor();
 assert.equal(await page.getByRole('menuitem',{name:'cached_reply',exact:true}).count(),0,'choices follow the selected order');
 await page.getByRole('menuitem',{name:'other_reply',exact:true}).click();
 await page.evaluate(()=>{const next=structuredClone((window as any).data);next.extensions.SPreset.ToolBindings.other.resolvedName='renamed_reply';next.extensions.SPreset.ToolBindings.other.code="return {name:'renamed_reply',description:'Reply',parameters:{type:'object'},action:()=>{}};";(window as any).setData(next);});
 await openChoices();
 await page.getByRole('menuitem',{name:'renamed_reply',exact:true}).waitFor();
 assert.equal(await page.getByRole('menuitem',{name:'other_reply',exact:true}).count(),0,'editing tool definitions refreshes available names');
 await choices.click();
 await page.evaluate(()=>{const next=structuredClone((window as any).data);next.prompt_order[1].order=[];(window as any).setData(next);});
 await page.getByText('当前顺序没有可用的正文工具。',{exact:true}).waitFor();
 await pickTool('不指定正文工具');
 assert.deepEqual(await page.evaluate(()=>(window as any).data.extensions.SPreset.OutputPreprocessing.bodyToolNames),[],'selection can be cleared');
 await page.evaluate(input=>{(window as any).setOrder(null);(window as any).setData({prompt_order:input.prompt_order,prompts:[{identifier:'SPresetSettings',content:JSON.stringify(input.extensions.SPreset)}]});},data);
 await page.waitForTimeout(300);
 await pickTool('imported_reply');
 assert.deepEqual(await page.evaluate(()=>(window as any).data.extensions.SPreset.OutputPreprocessing.bodyToolNames),['imported_reply'],'legacy-only settings also resolve and save the selected tool');
  assert.deepEqual(errors,[]);
 } finally {
  await browser.close();await runner.close();await new Promise<void>(resolve=>server.close(()=>resolve()));
 }
});

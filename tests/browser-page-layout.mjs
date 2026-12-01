import {build} from 'esbuild';
import {chromium} from '@playwright/test';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {PNG} from 'pngjs';
import assert from 'node:assert/strict';
const root=process.cwd(), output=await mkdtemp(join(tmpdir(),'airp-page-layout-'));
// Load the installed controls verbatim, without unrelated Markdown/code-renderer dependencies.
const nativePath=root+'/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/index.js';
const native=await readFile(nativePath,'utf8');
const before=native.split('//#region lib/types/RiskConfirmation.js')[0]+native.match(/\/\/#region lib\/types\/Toast.js[\s\S]*?\/\/#endregion/)[0];
const controls=before.split('\n').filter(line=>!line.startsWith('import ')||/from ["'](react(?:\/jsx-runtime)?|react-dom|clsx|@deepseek-ai\/dsh-util-workspace-path)["']|from ["']\.\/.*\.module\.css["']/.test(line)).join('\n');
const allExports=native.match(/export \{([^}]+)\};/s)[1].split(',').map(s=>s.trim()).filter(name=>new RegExp('^(?:var|function|class|const) '+name+'[ (={]','m').test(controls));
const bundle=await build({entryPoints:[root+'/tests/fixtures/page-layout-browser.tsx'],bundle:true,write:false,outdir:output,format:'esm',platform:'browser',jsx:'automatic',nodePaths:[root+'/node_modules'],loader:{'.css':'local-css'},define:{'process.env.NODE_ENV':'"production"','__AIRP_FRAME_LIBRARIES__':'""'},plugins:[{name:'installed-native-controls',setup(b){b.onLoad({filter:/dsh-client-ui-primitives\/lib\/index\.js$/},()=>({contents:controls+'\nexport {'+allExports.join(',')+'};\nexport const MarkdownText=()=>null, JsonTree=()=>null;',loader:'js',resolveDir:root+'/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib'}));}}]});
const app=bundle.outputFiles.find(f=>f.path.endsWith('.js')).text, css=bundle.outputFiles.find(f=>f.path.endsWith('.css')).text;
const bindings={primaryWorldbookId:null,auxiliaryWorldbookIds:[],personaWorldbookId:null,selectedOrder:0,unresolved:[]};
const items=[];for(const [kind,names] of Object.entries({character:['林间旅人','晨星','伊芙','星际领航员','雨夜来客','探险日志'],worldbook:['世界观与地理','角色关系','城市与日常生活','星际航行手册'],preset:['角色叙事','日常对话','默认预设'],persona:['旅行者','观察者']}))for(const [i,name] of names.entries())items.push({id:kind+'-'+i,kind,name,revision:1,contentHash:'fixture',image:null,hasImage:false,bindings,data:kind==='character'?{name,description:'穿行在城市与森林之间的旅人。',personality:'温和、敏锐，喜欢记录沿途的故事。',first_mes:'旅途从这里开始。',extensions:{}}:kind==='worldbook'?{entries:{0:{uid:0,comment:'城市与地理',key:['城市'],content:'沿河建立的小城，有古老的图书馆。',disable:false,constant:false,position:0,order:100}}}:kind==='preset'?{prompts:[{name:'叙事风格',identifier:'main',role:'system',content:'保持自然、细腻的角色对话。'},{name:'聊天历史',identifier:'chatHistory',marker:true,role:'system'}],prompt_order:[{character_id:100001,order:[{identifier:'main',enabled:true},{identifier:'chatHistory',enabled:true}]}]}:{name,description:'对话中我的身份。'}});
let settings={revision:1,contentHash:'fixture',data:{defaultPresetId:'preset-0',defaultPersonaId:null,globalWorldbookIds:[],characterWorldbookIds:{},allowCharacterRegex:true,allowPresetRegex:true,globalRegex:[],worldInfo:{depth:2,budgetPercent:25,budgetCap:0,recursive:false,maxRecursion:0,minActivations:0,minActivationsDepthMax:0,caseSensitive:false,matchWholeWords:false,useGroupScoring:false,characterStrategy:1,includeNames:true,overflowAlert:false},authorsNote:{text:'',interval:1,depth:4,role:'system',position:'after'},powerUser:{},customStoppingStrings:'',customStoppingStringsMacro:false}};
items.find(asset=>asset.id==='worldbook-0').data.entries[1]={uid:1,comment:'高优先级条目',content:'不改变优先级',disable:false,constant:true,order:200};
const hiddenPrompt={name:'内部设定',identifier:'internal',role:'system',content:'保留隐藏提示词',spreset_hidden:true};
const hiddenRow={identifier:hiddenPrompt.identifier,enabled:true,custom:'保留编排设置'};
const presetFixture=items.find(asset=>asset.id==='preset-0').data;
presetFixture.prompts.push(hiddenPrompt);
presetFixture.prompt_order[0].order.splice(1,0,hiddenRow);
const rule=(name)=>({id:name,scriptName:name,findRegex:'/\\s+/g',replaceString:' ',placement:[1,2],disabled:false,markdownOnly:true});
let sources=[{kind:'global',id:'global',name:'全局',revision:1,contentHash:'fixture',rules:[rule('整理空行'),rule('统一标点')]},{kind:'preset',id:'preset-0',name:'角色叙事',revision:1,contentHash:'fixture',rules:[rule('清理回复格式')]},{kind:'character',id:'character-0',name:'林间旅人',revision:1,contentHash:'fixture',rules:[rule('角色对白')]}];
const writes=[];
const calls=[];
const sendWarning='世界书预算不足，部分条目未注入。';
const compatibilityWarning='此预设的部分参数未被模型支持。';
const previewWarning='预览解析了未知宏。';
const previewDisclaimer='未发送；实际发送会重新获取时间和随机源';
const attempt={id:'send-attempt',sessionId:'chat',status:'completed',createdAt:1,native:{forwarded:true},action:'normal',effectiveCallConfig:{model:'test'},tokenCounts:{prompt:50},preparedMessages:[{role:'user',content:'发送的正文'}],warnings:[sendWarning,compatibilityWarning,sendWarning,` ${sendWarning} `,compatibilityWarning],error:null,resources:{worldbooks:[],settings},activatedWorldInfo:[]};
attempt.resources.worldbooks.push(structuredClone(items.find(asset=>asset.id==='worldbook-0')));
attempt.activatedWorldInfo.push({world:'worldbook-0',uid:0,source:'global',activated:true,content:'激活的正文'});
let attemptFailure=false;
let attemptWait=null, previewWait=null;
const tokens=`:root{color-scheme:light;--dsw-alias-label-primary:#202020;--dsw-alias-label-secondary:#666;--dsw-alias-label-tertiary:#999;--dsw-alias-bg-layer-1:#fff;--dsw-alias-bg-layer-2:#fafafa;--dsw-alias-bg-layer-3:#fff;--dsw-alias-bg-module-platform:#f1f1f1;--dsw-alias-border-l2:#ececec;--dsw-alias-border-l3:#dedede;--dsw-alias-border-l4:#ccc;--dsw-alias-settings-card-stroke:#e5e5e5;--dsw-alias-settings-card-fill:#fff;--dsw-alias-state-business-primary:#4d6bfe;--dsw-alias-state-error-primary:#c33;--dsw-alias-button-primary-fill:#4d6bfe;--dsw-alias-button-primary-text:#fff;--dsw-alias-button-primary-hover-fill:#3d5bef;--dsw-alias-button-ghost-active-fill:#eaf0ff;--dsw-alias-button-ghost-active-border:#4d6bfe;--dsw-alias-button-ghost-text:#202020;--dsw-alias-interactive-bg-hover:#f1f1f1;--dsw-specific-sidebar-nav-item-active:#eaeaea;--dsw-specific-sidebar-nav-item-hover:#f1f1f1;--dsw-alias-bg-mask-1:#0004;--dsw-radius-xs:4px;--dsw-radius-sm:6px;--dsw-radius-md:8px;--dsw-radius-lg:12px;--dsw-radius-xl:16px;--dsw-radius-panel:16px;--dsw-focus-ring-width:2px;--dsw-focus-ring-color:#4d6bfe;--dsw-elevation-soft:0 2px 8px #0001;--dsw-elevation-prominent:0 16px 60px #0003;--dsw-mask-blur:blur(4px)}:root[data-theme=dark]{color-scheme:dark;--dsw-alias-label-primary:#eee;--dsw-alias-label-secondary:#aaa;--dsw-alias-label-tertiary:#777;--dsw-alias-bg-layer-1:#242424;--dsw-alias-bg-layer-2:#1b1b1b;--dsw-alias-bg-layer-3:#282828;--dsw-alias-bg-module-platform:#303030;--dsw-alias-border-l2:#333;--dsw-alias-border-l3:#444;--dsw-alias-border-l4:#555;--dsw-alias-settings-card-stroke:#363636;--dsw-alias-settings-card-fill:#242424;--dsw-alias-button-ghost-text:#eee;--dsw-alias-interactive-bg-hover:#333;--dsw-specific-sidebar-nav-item-active:#383838;--dsw-specific-sidebar-nav-item-hover:#303030}*{box-sizing:border-box}body{margin:0;font:14px/22px system-ui,sans-serif;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}#root{display:flex;height:100dvh;min-height:0;overflow:hidden}button,input,select,textarea{font:inherit}button{color:inherit}`;
const server=createServer(async(req,res)=>{try{if(req.url==='/app.js'){res.setHeader('Content-Type','text/javascript');res.end(app);return}if(req.url==='/app.css'){res.setHeader('Content-Type','text/css');res.end(css);return}if(req.url==='/api/airp/rpc'){
 let body='';for await(const part of req)body+=part;
 const args=JSON.parse(body);calls.push(args);let value;
 if(args.op==='getAttemptHeader'&&attemptWait)await attemptWait;
 if(args.op==='preview'&&previewWait)await previewWait;
 if(args.op==='bootstrap')value={assets:items,sessions:[],settings};
 else if(args.op==='previewOpenings')value={characterContentHash:'a'.repeat(64),openings:[{index:0,text:'<p>白天的开场</p>'},{index:2,text:'<p>夜晚的开场</p>'}]};
 else if(args.op==='createSession')value={session:{id:'chat'}};
 else if(args.op==='nativeOpen')value={sessionId:args.sessionId};
 else if(args.op==='listAssets')value=items.filter(x=>x.kind===args.kind);
 else if(args.op==='getAsset')value=items.find(x=>x.id===args.id);
 else if(args.op==='regexCatalog')value={settings,sources};
 else if(args.op==='saveAsset'){writes.push(args);value={...items.find(x=>x.id===args.id),...args.data,name:args.name,revision:2};}
 else if(args.op==='renameAsset'){writes.push(args);value={id:args.id,kind:args.kind,name:args.name,revision:2,hasImage:false};}
 else if(args.op==='saveSettings'){writes.push(args);settings={revision:settings.revision+1,contentHash:'saved',data:args.settings};value=settings;}
 else if(args.op==='saveRegexes'){writes.push(args);value={settings,sources};}
 else if(args.op==='getAttemptHeader'&&!attemptFailure)value={id:attempt.id,sessionId:attempt.sessionId,status:attempt.status,createdAt:attempt.createdAt,completedAt:1,forwarded:attempt.native.forwarded};
 else if(args.op==='getAttemptDetails')value=args.kind==='sent'?{kind:'sent',action:attempt.action,effectiveCallConfig:attempt.effectiveCallConfig,tokenCounts:attempt.tokenCounts,preparedMessages:attempt.preparedMessages,warnings:attempt.warnings,error:attempt.error}:{kind:'worldbook',worldbooks:attempt.resources.worldbooks,activatedWorldInfo:attempt.activatedWorldInfo,worldInfoSettings:settings.data.worldInfo};
 else if(args.op==='getAttemptHeader'){
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({ok:false,error:{code:'storage-error',message:'发送记录暂不可用。'}}));return;
 }else if(args.op==='preview')value={compiled:{tokenCounts:{prompt:12},warnings:[previewWarning,previewWarning]},messages:[{role:'user',content:args.input}],warnings:[previewWarning,previewWarning,previewDisclaimer],stamp:{nowMs:2,randomSeed:'preview'}};
 else if(args.op==='variables.get'){
  const source=args.target.type==='global'?{type:'global'}:{type:'message',messageId:'reply',candidateId:'candidate'};
  value={kind:'all',values:{hp:80},source,revision:source.type==='global'?{type:'global',revision:0}:{type:'session',sessionRevision:1,source,messageRevision:1}};
 }else throw Error('unexpected op '+args.op);
 res.setHeader('Content-Type','application/json');res.end(JSON.stringify({ok:true,value}));return;
 }res.setHeader('Content-Type','text/html');res.end('<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><style>'+tokens+'</style><div id="root"></div><script type="module" src="/app.js"></script></html>');}catch(e){res.statusCode=500;res.end(String(e));}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({headless:true});
async function assertGlassShowsThrough(page, dialog, selectors) {
 const glassTheme=await page.addStyleTag({content:`
   [role="presentation"] > [role="dialog"][aria-modal="true"] { background: transparent; isolation: isolate; }
   [role="presentation"] > [role="dialog"][aria-modal="true"]::before {
     content: ""; position: absolute; inset: 0; z-index: -1; border-radius: inherit;
     background: rgb(210 225 240 / 0.5); backdrop-filter: blur(12px); pointer-events: none;
   }
 `});
 try {
  assert.equal(await dialog.evaluate(node=>getComputedStyle(node,'::before').backgroundColor),'rgba(210, 225, 240, 0.5)','the theme applies a translucent surface to the native modal');
  for(const selector of selectors){
   assert.equal(await dialog.locator(selector).evaluate(node=>getComputedStyle(node).backgroundColor),'rgba(0, 0, 0, 0)',`${selector} does not cover the modal glass`);
  }
 }finally{await glassTheme.evaluate(node=>node.remove());}
}
try{
 {
  const motion=await browser.newPage({viewport:{width:1280,height:900},deviceScaleFactor:2}), gates=new Map(), held=new Set(), readCounts=new Map(), motionErrors=[];
  motion.on('pageerror',error=>motionErrors.push(error.message));
  const hold=(op,id='')=>{
   const request=Promise.withResolvers();gates.set(op+':'+id,request);return request.promise;
  };
  const release=async(route,options)=>{await route.fulfill(options);held.delete(route);};
  const coverLoads=new Map([['character-0',Promise.withResolvers()],['character-1',Promise.withResolvers()]]);
  const imageResponse=route=>{
   const size=Number(new URL(route.request().url()).searchParams.get('thumbnail'))||256;
   return {contentType:'image/png',body:PNG.sync.write(new PNG({width:size,height:size}))};
  };
  const assetResponse=id=>({contentType:'application/json',body:JSON.stringify({ok:true,value:items.find(asset=>asset.id===id)})});
  const failure=message=>({status:503,contentType:'application/json',body:JSON.stringify({ok:false,error:{code:'storage-error',message}})});
  await motion.route('**/api/airp/asset?*',async route=>{
   const id=new URL(route.request().url()).searchParams.get('id'), gate=coverLoads.get(id);
   if(gate){coverLoads.delete(id);held.add(route);gate.resolve(route);return;}
   await route.fulfill(imageResponse(route));
  });
  await motion.route('**/api/airp/rpc',async route=>{
   const input=route.request().postDataJSON(), key=input.op+':'+(input.id??'');
   readCounts.set(key,(readCounts.get(key)??0)+1);
   const gate=gates.get(key);
   if(!gate){
    if(input.op==='bootstrap')await route.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,value:{assets:items.map(asset=>asset.kind==='character'&&['character-0','character-1'].includes(asset.id)?{...asset,hasImage:true}:asset),sessions:[],settings}})});
    else await route.continue();
    return;
   }
   gates.delete(key);held.add(route);gate.resolve(route);
  });
  const firstCoverRead=coverLoads.get('character-0').promise, failedCoverRead=coverLoads.get('character-1').promise;
  try{
   await motion.goto('http://127.0.0.1:'+server.address().port);await motion.waitForFunction(()=>window.renderRoute);
   const firstCover=motion.getByRole('button',{name:'与林间旅人开始聊天',exact:true}).locator('.airp-character-cover');
   const firstCoverRoute=await firstCoverRead, failedCoverRoute=await failedCoverRead;
   const coverPixels=await firstCover.evaluate(cover=>cover.getBoundingClientRect().width*devicePixelRatio);
   const advertised=await firstCover.locator('img').getAttribute('srcset');
   assert.ok(advertised?.includes('768w'));
   assert.equal(Number(new URL(firstCoverRoute.request().url()).searchParams.get('thumbnail')),
    [256,384,512,768].find(size=>size>=Math.floor(coverPixels))??768,'cover uses a suitable resolution for the actual layout and device scale');
   assert.equal(await firstCover.locator('img').evaluate(image=>getComputedStyle(image).opacity),'0','an undecoded cover cannot flash over its fallback');
   assert.equal(await firstCover.locator('.airp-character-monogram').evaluate(fallback=>getComputedStyle(fallback).visibility),'visible','the original cover background remains while loading');
   await release(firstCoverRoute,imageResponse(firstCoverRoute));
   await failedCoverRoute.abort('failed');held.delete(failedCoverRoute);
   await motion.waitForFunction(()=>{
    const image=document.querySelector('[data-row-key="character-0"] .airp-character-cover img');
    return image?.complete&&image.naturalWidth>0&&getComputedStyle(image).opacity==='1';
   });
   assert.equal(await firstCover.locator('.airp-character-monogram').evaluate(fallback=>getComputedStyle(fallback).visibility),'hidden','a decoded cover replaces its fallback');
   const failedCover=motion.getByRole('button',{name:'与晨星开始聊天',exact:true}).locator('.airp-character-cover');
   await failedCover.locator('img').waitFor({state:'detached'});
   assert.equal(await failedCover.locator('.airp-character-monogram').isVisible(),true,'a failed image restores the real fallback instead of an empty cover');
   await motion.evaluate(()=>window.renderRoute('worldbooks'));
   const firstRead=hold('getAsset','worldbook-0'), latestRead=hold('getAsset','worldbook-1');
   const firstBook=motion.getByRole('button',{name:'世界观与地理',exact:true}), latestBook=motion.getByRole('button',{name:'角色关系',exact:true});
   await firstBook.click();const firstRoute=await firstRead;
   assert.equal(await firstBook.isDisabled(),true,'the clicked book locks while its real asset read is pending');
   assert.equal(await firstBook.locator('..').getAttribute('aria-busy'),'true','book opening is visible before a response');
   assert.equal(await latestBook.isEnabled(),true,'another book remains available to supersede an opening');
   await latestBook.click();const latestRoute=await latestRead;
   assert.equal(await latestBook.locator('..').getAttribute('aria-busy'),'true');
   assert.equal(await firstBook.locator('..').getAttribute('aria-busy'),'false','the spinner follows the latest selection');
   await release(latestRoute,assetResponse('worldbook-1'));
   const bookName=motion.getByRole('textbox',{name:'资源名称',exact:true});await bookName.waitFor();
   assert.equal(await bookName.inputValue(),'角色关系');
   const staleFailure=motion.waitForEvent('requestfailed',{predicate:request=>request.postDataJSON()?.id==='worldbook-0'});
   await firstRoute.abort('failed');held.delete(firstRoute);await staleFailure;
   assert.equal(await bookName.inputValue(),'角色关系','a late failed opening cannot replace the latest editor');
   assert.equal(await motion.getByRole('alert').count(),0,'a stale failure does not overwrite the current screen with an error');

   await motion.evaluate(()=>window.renderRoute('presets'));
   const presetRead=hold('getAsset','preset-0'), presetButton=motion.getByRole('button',{name:'角色叙事',exact:true});
   await presetButton.click();const presetRoute=await presetRead;
   assert.equal(await presetButton.locator('..').getAttribute('aria-busy'),'true','preset reads share immediate opening feedback');
   await presetRoute.abort('failed');held.delete(presetRoute);
   await motion.getByRole('alert').waitFor();
   assert.equal(await motion.getByRole('heading',{level:1,name:'预设',exact:true}).count(),1,'a failed preset read leaves its catalog intact');
   assert.equal(await presetButton.isEnabled(),true,'failed opening can be retried');

   await motion.evaluate(()=>window.renderRoute('characters'));
   const characterRead=hold('getAsset','character-0');
   const currentCard=motion.getByRole('button',{name:'与林间旅人开始聊天',exact:true});
   const cardTop=await currentCard.evaluate(card=>card.getBoundingClientRect().top);
   await motion.getByRole('button',{name:'林间旅人：编辑、导出或删除',exact:true}).click();
   await motion.getByRole('menuitem',{name:'编辑角色',exact:true}).evaluate(item=>{item.click();item.click();});
   const characterRoute=await characterRead;
   const editorTitle='编辑「林间旅人」';
   const characterDialog=motion.getByRole('dialog',{name:editorTitle,exact:true});
   const editorLoading=characterDialog.getByRole('status',{name:'正在读取角色内容'});
   await editorLoading.waitFor({timeout:3000});
   const editorElement=await characterDialog.elementHandle();
   assert.equal(await characterDialog.getByRole('textbox',{name:'角色名'}).count(),0,'loading does not expose a blank draft');
   assert.equal(await characterDialog.getByRole('button',{name:'保存',exact:true}).count(),0);
   assert.equal(await currentCard.evaluate(card=>card.getBoundingClientRect().top),cardTop,'editor preparation does not move the character list');
   assert.equal(await currentCard.getAttribute('aria-busy'),'false','loading belongs to the dialog, not the character card');
   assert.equal(readCounts.get('getAsset:character-0'),1,'repeated selection cannot send a duplicate character read');
   await release(characterRoute,failure('角色读取暂不可用。'));
   await characterDialog.getByRole('alert').getByText('角色读取暂不可用。',{exact:true}).waitFor();
   const retryRead=hold('getAsset','character-0');
   await characterDialog.getByRole('button',{name:'重试',exact:true}).click();
   const retryRoute=await retryRead;
   await editorLoading.waitFor();
   await release(retryRoute,assetResponse('character-0'));
   const characterName=characterDialog.getByRole('textbox',{name:'角色名',exact:true});
   await characterName.waitFor();
   assert.equal(await editorElement.evaluate(dialog=>dialog.querySelector('input[aria-label="角色名"]')?.value),'林间旅人','retry loads the full card into the same dialog');
   const closeEditor=async()=>{
    await characterDialog.getByRole('button',{name:'关闭',exact:true}).click();
    await motion.locator(`.airp-modal[aria-label="${editorTitle}"]`).waitFor({state:'detached'});
   };
   await closeEditor();

   const cancelledRead=hold('getAsset','character-0');
   await motion.getByRole('button',{name:'林间旅人：编辑、导出或删除',exact:true}).click();
   await motion.getByRole('menuitem',{name:'编辑角色',exact:true}).click();
   const cancelledRoute=await cancelledRead;
   await editorLoading.waitFor();
   const cancelledRequest=motion.waitForEvent('requestfailed',{predicate:request=>request===cancelledRoute.request(),timeout:3000});
   await closeEditor();
   await cancelledRequest;
   await cancelledRoute.abort().catch(()=>{});held.delete(cancelledRoute);
   assert.equal(await motion.getByRole('alert').count(),0,'closing while loading does not report an error outside the editor');

   const deleteRead=hold('getAsset','character-0');
   await motion.getByRole('button',{name:'林间旅人：编辑、导出或删除',exact:true}).click();
   await motion.getByRole('menuitem',{name:'删除',exact:true}).click();const deleteRoute=await deleteRead;
   assert.equal(await motion.getByRole('button',{name:'林间旅人：正在读取待删除角色…',exact:true}).isDisabled(),true);
   assert.equal(await currentCard.getAttribute('aria-busy'),'true','delete preparation is not silent');
   await release(deleteRoute,assetResponse('character-0'));
   const deleteTitle='删除「林间旅人」？', deleteDialog=motion.getByRole('dialog',{name:deleteTitle,exact:true});await deleteDialog.waitFor();
   const layerClosed=await deleteDialog.evaluate(async dialog=>{
    const layer=dialog.parentElement;
    dialog.querySelector('button[aria-label="关闭"]').click();
    await Promise.resolve();
    return !dialog.isConnected&&!layer.isConnected;
   });
   assert.equal(layerClosed,true,'closing removes the confirmation and its overlay immediately');

   const preparationRead=hold('previewOpenings');await currentCard.click();const preparationRoute=await preparationRead;
   const startDialog=motion.getByRole('dialog',{name:'林间旅人 · 游戏准备',exact:true});
   await startDialog.getByRole('status').filter({hasText:'正在准备开场'}).waitFor();
   const confirmStart=startDialog.getByRole('button',{name:'开始聊天',exact:true});
   assert.equal(await confirmStart.isEnabled(),false,'creation waits for the openers to load');
   assert.equal(await currentCard.evaluate(card=>getComputedStyle(card).opacity),'1','the current character stays highlighted while preparing');
   assert.equal(await motion.locator('.airp-character-card').filter({hasNotText:'林间旅人'}).evaluateAll(cards=>cards.every(card=>card.disabled&&Number(getComputedStyle(card).opacity)<1)),true,'only sibling characters become dimmed');
   await release(preparationRoute,{contentType:'application/json',body:JSON.stringify({ok:true,value:{characterContentHash:'a'.repeat(64),openings:[]}})});
   const startRead=hold('createSession');await confirmStart.click();const startRoute=await startRead;
   await release(startRoute,failure('聊天暂时无法创建。'));
   await startDialog.getByRole('alert').getByText('聊天暂时无法创建。',{exact:true}).waitFor();
   await startDialog.getByRole('button',{name:'返回角色库',exact:true}).click();
   await startDialog.waitFor({state:'detached'});
   assert.equal(await currentCard.isEnabled(),true,'chat failure restores the original character card');

   await motion.getByRole('button',{name:'批量管理',exact:true}).click();
   await motion.getByRole('button',{name:'选择 林间旅人',exact:true}).click();
   const exportRead=Promise.withResolvers();
   await motion.route('**/api/airp/export-many',route=>{held.add(route);exportRead.resolve(route);});
   await motion.getByRole('button',{name:'导出 JSON',exact:true}).click();const exportRoute=await exportRead.promise;
   assert.deepEqual(exportRoute.request().postDataJSON(),{kind:'character',format:'json',ids:['character-0']});
   assert.equal(await motion.getByRole('button',{name:'导出中…',exact:true}).isDisabled(),true,'batch export stays busy for the real download promise');
   await release(exportRoute,failure('导出暂不可用。'));
   await motion.getByRole('button',{name:'查看原因',exact:true}).click();
   const failedExportDialog=motion.getByRole('dialog',{name:'提示详情',exact:true});
   await failedExportDialog.getByText('导出暂不可用。',{exact:true}).waitFor();
   await failedExportDialog.getByRole('button',{name:'关闭',exact:true}).first().click();
   await motion.locator('.airp-modal[aria-label="提示详情"]').waitFor({state:'detached'});
   assert.equal(await motion.getByRole('button',{name:'取消选择 林间旅人',exact:true}).getAttribute('aria-pressed'),'true','failed export retains selection and original cards');
   assert.equal(await motion.getByRole('button',{name:'导出 JSON',exact:true}).isEnabled(),true);
   assert.deepEqual(motionErrors,[]);
  }finally{
   for(const route of held)await route.abort('failed').catch(()=>{});
   await motion.close();
  }
 }
 const page=await browser.newPage({viewport:{width:1280,height:900}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:'+server.address().port);await page.waitForFunction(()=>window.renderRoute);
 await page.evaluate(()=>window.renderRoute('opening-probe'));
 await page.getByRole('button',{name:'重新生成',exact:true}).waitFor();
 assert.equal(await page.getByText('开场与已有剧情',{exact:true}).count(),0,'the dock does not show a fallback opening before native history arrives');
 await page.evaluate(()=>window.projectDock());
 await page.evaluate(()=>window.openingDraft='点击时的草稿');await page.getByRole('button',{name:'重新生成',exact:true}).click();
 assert.deepEqual(await page.evaluate(()=>window.openingGenerationView),{isMobile:false,firstDisplayedMessageId:'opening',inputText:'点击时的草稿'});
 assert.equal(await page.getByRole('region',{name:'角色聊天操作'}).getByText('开场正文',{exact:true}).count(),0,'the projected greeting belongs to the main transcript');
 const restoredBranch=page.waitForResponse(response=>response.url().endsWith('/api/airp/rpc')&&response.request().postDataJSON()?.op==='nativeOpen');
 await page.evaluate(()=>window.renderRoute('branch-probe'));
 assert.ok((await restoredBranch).ok(),'an older branch asks the host to project its history on reopen');
 await page.getByRole('button',{name:'继续回复',exact:true}).waitFor();
 await page.evaluate(()=>window.projectDock());
 assert.equal(calls.filter(call=>call.op==='nativeOpen').length,1);
 await page.evaluate(()=>window.renderRoute('recovery-probe'));
 await page.waitForFunction(()=>window.dockReads===1);
 await page.evaluate(()=>window.settleDock());
 const regenerate=page.getByRole('button',{name:'重新生成',exact:true});
 await regenerate.waitFor();
 await page.waitForFunction(()=>window.dockReads===2);
 assert.ok(await regenerate.isEnabled(),'native idle clears a cached attempt even when its terminal revision is missing');
 await page.evaluate(()=>window.rollbackDock());
 await page.waitForFunction(()=>window.dockReads>=3);
 assert.equal(await page.evaluate(()=>window.dockReads),3,'a stale marker for a rolled-back row causes one authoritative read');
 await page.evaluate(()=>window.renderRoute('characters'));
 const traveler=page.getByRole('button',{name:'与林间旅人开始聊天',exact:true});
 await traveler.click();
 const openingPicker=page.getByRole('dialog',{name:'林间旅人 · 游戏准备',exact:true});
 await openingPicker.getByText('白天的开场',{exact:true}).waitFor();
 await openingPicker.getByRole('button',{name:'下一条开场白'}).click();
 await openingPicker.getByText('夜晚的开场',{exact:true}).waitFor();
 assert.equal(calls.filter(call=>call.op==='createSession').length,0,'browsing openings creates no chat');
 await openingPicker.getByRole('button',{name:'返回角色库',exact:true}).click();
 await openingPicker.waitFor({state:'hidden'});
 assert.equal(calls.filter(call=>call.op==='createSession').length,0,'leaving the picker creates no chat');
 await traveler.click();
 await openingPicker.getByRole('button',{name:'下一条开场白'}).click();
 await openingPicker.getByRole('button',{name:'开始聊天',exact:true}).click();
 await openingPicker.waitFor({state:'hidden'});
 assert.deepEqual(calls.filter(call=>call.op==='createSession').map(call=>call.opening),[{index:2,characterContentHash:'a'.repeat(64)}]);
 const inspect=async(label, touch=false)=>{
  const result=await page.locator('main').evaluate(main=>{
   const title=main.querySelector('h1'), search=main.querySelector('input[aria-label^="搜索"]'), input=search.parentElement, column=main.querySelector('.airp-page-column');
   const rect=input.getBoundingClientRect(), head=title?.getBoundingClientRect(), style=getComputedStyle(input);
   return {viewport:innerWidth,document:document.documentElement.scrollWidth,main:main.clientWidth,scroll:main.scrollWidth,
    title:title?{icons:title.querySelectorAll('svg').length,font:getComputedStyle(title).fontSize,line:getComputedStyle(title).lineHeight,weight:getComputedStyle(title).fontWeight,x:head.x-column.getBoundingClientRect().x}:null,
    search:{width:rect.width,height:rect.height,x:rect.x-column.getBoundingClientRect().x,icons:input.querySelectorAll('svg').length,radius:style.borderRadius,font:getComputedStyle(search).fontSize},
    headerActions:main.querySelector('header')?.querySelectorAll('button').length??0};
  });
  assert.ok(result.document<=result.viewport+1,label+' document overflow');assert.ok(result.scroll<=result.main+1,label+' main overflow');
  if(result.title){assert.equal(result.title.icons,0,label+' page headings use plain text');assert.equal(result.title.font,'20px',label+' '+JSON.stringify(result));assert.equal(result.title.line,'28px');assert.equal(result.title.weight,'500');assert.equal(result.title.x,0);assert.equal(result.headerActions,0,label+' actions belong to the search toolbar');}
  assert.equal(result.search.icons,1,label+' search icon');assert.equal(result.search.height,touch?44:32,label+' search height');assert.equal(result.search.font,touch?'16px':'14px',label+' search text');assert.equal(result.search.x,0,label+' search alignment');
  return result;
 };
 for(const theme of ['light','dark']){
 await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
 for(const width of [1280,760,390,360]){
  await page.setViewportSize({width,height:900});let reference;
  for(const route of ['characters','worldbooks','presets','regex']){
   await page.evaluate(r=>window.renderRoute(r),route);await page.getByRole('heading',{level:1,name:{characters:'角色库',worldbooks:'世界书',presets:'预设',regex:'正则管理'}[route],exact:true}).waitFor();await page.getByRole('searchbox',{name:/^搜索/}).waitFor();
   const result=await inspect(width+' '+route);
   if(!reference)reference=result.search;else assert.deepEqual(result.search,reference,width+' '+route+' search matches all other pages');
   assert.equal(result.search.width,width>704?320:width-32,width+' '+route+' search width');
   await page.getByRole('searchbox',{name:/^搜索/}).fill('无匹配资源');await page.locator('.airp-page-empty,.airp-regex-empty').filter({hasText:/没有匹配|没有找到/}).first().waitFor();if(route!=='regex'){assert.equal(await page.locator('.airp-page-empty h2').evaluate(n=>getComputedStyle(n).fontSize),'16px','shared empty heading');}
   assert.deepEqual((await inspect(width+' '+route+' filtered')).search,reference,'filtering cannot resize search');
   await page.getByRole('searchbox',{name:/^搜索/}).fill('');
  }
 }
 }
 await page.evaluate(()=>document.documentElement.dataset.theme='light');
 await page.setViewportSize({width:1280,height:900});
 for(const [route,button] of [['worldbooks','新建世界书'],['presets','新建预设']]){
  await page.evaluate(r=>window.renderRoute(r),route);await page.getByRole('button',{name:button,exact:true}).click();
 if(route==='presets')await page.getByRole('tab',{name:'提示词顺序',exact:true}).click();
  const result=await inspect(route+' editor');assert.equal(result.search.width,320,'editor search uses the same width');
 await page.getByRole('button',{name:'返回目录',exact:true}).click();await page.getByRole('button',{name:'放弃并返回',exact:true}).click();
 }
 await page.evaluate(()=>window.renderRoute('worldbooks'));
 await page.getByRole('button',{name:'世界书设置',exact:true}).click();
 const settingsDialog=page.getByRole('dialog',{name:'世界书设置'});await settingsDialog.waitFor();
 assert.equal(await settingsDialog.getByRole('searchbox').locator('..').locator('svg').count(),1,'global worldbook search icon');
 await settingsDialog.getByRole('tab',{name:'扫描参数',exact:true}).click();
 const advancedToggle=settingsDialog.getByRole('button',{name:'高级设置',exact:true});
 await advancedToggle.waitFor();
 assert.equal(await advancedToggle.getAttribute('aria-expanded'),'false','worldbook scan advanced settings collapsed by default');
 assert.equal(await settingsDialog.getByText('全词匹配',{exact:true}).count(),0,'advanced scan fields hidden while collapsed');
 await advancedToggle.click();
 assert.equal(await advancedToggle.getAttribute('aria-expanded'),'true','worldbook scan advanced settings expanded on click');
 await settingsDialog.getByText('全词匹配',{exact:true}).waitFor();
 await settingsDialog.getByRole('button',{name:'全词匹配说明',exact:true}).click();
 assert.ok(!(await settingsDialog.textContent()).includes('`cat`'),'no literal backticks in worldbook scan help');
 await settingsDialog.getByRole('tab',{name:'世界书绑定',exact:true}).click();
 await settingsDialog.getByRole('button',{name:'关闭',exact:true}).click();
 await page.evaluate(()=>window.renderRoute('characters'));await page.getByRole('button',{name:'管理人设',exact:true}).click();
 const personaDialog=page.getByRole('dialog',{name:'管理人设'});await personaDialog.waitFor();
 assert.equal(await personaDialog.getByRole('searchbox').locator('..').locator('svg').count(),1,'persona catalog uses the shared search');
 assert.equal(await personaDialog.getByRole('searchbox').locator('..').evaluate(n=>n.getBoundingClientRect().height),32);
 await personaDialog.getByRole('button',{name:'旅行者',exact:true}).click();
 const editPersonaDialog=page.getByRole('dialog',{name:'编辑人设'});await editPersonaDialog.waitFor();
 const injectionToggle=editPersonaDialog.getByRole('button',{name:'注入参数',exact:true});
 assert.equal(await injectionToggle.getAttribute('aria-expanded'),'false','persona injection params collapsed by default');
 await injectionToggle.click();
 assert.equal(await injectionToggle.getAttribute('aria-expanded'),'true','persona injection params expand on click');
 const positionSelect=editPersonaDialog.getByRole('combobox',{name:'注入位置',exact:true});
 assert.equal((await positionSelect.textContent()).trim(),'角色描述前','persona position uses Chinese SelectMenu');
 assert.ok(!(await editPersonaDialog.textContent()).includes('0 系统 / 1 用户 / 2 助手'),'persona injection has no numeric role hint');
 assert.equal(await editPersonaDialog.getByLabel('深度',{exact:true}).count(),0,'persona depth hidden when position !== 4');
 assert.equal(await editPersonaDialog.getByRole('combobox',{name:'身份',exact:true}).count(),0,'persona role hidden when position !== 4');
 await positionSelect.click();
 await page.getByRole('menuitem',{name:'按消息深度插入',exact:true}).click();
 await editPersonaDialog.getByLabel('深度',{exact:true}).waitFor();
 const roleSelect=editPersonaDialog.getByRole('combobox',{name:'身份',exact:true});
 assert.equal((await roleSelect.textContent()).trim(),'系统','persona role uses Chinese SelectMenu when position === 4');
 await editPersonaDialog.getByRole('button',{name:'返回列表',exact:true}).click();
 const discardPersona=page.getByRole('dialog',{name:'放弃未保存的修改'});await discardPersona.waitFor();
 await discardPersona.getByRole('button',{name:'放弃修改',exact:true}).click();
 await personaDialog.waitFor();
 await personaDialog.getByRole('button',{name:'关闭',exact:true}).click();
 await page.setViewportSize({width:390,height:844});
 // Native tabs select the right section and maintain all aria-controls targets.
 await page.setViewportSize({width:390,height:844});await page.evaluate(()=>window.renderRoute('presets'));await page.getByRole('button',{name:'新建预设',exact:true}).click();
 const tabs=page.getByRole('tablist',{name:'预设分区'});await tabs.waitFor();await tabs.getByRole('tab',{name:'提示词顺序'}).focus();await page.keyboard.press('ArrowRight');assert.equal(await tabs.getByRole('tab',{name:'格式设置'}).getAttribute('aria-selected'),'true');
 await page.evaluate(()=>document.body.style.setProperty('--ds-font-family-code','Consolas, monospace'));
 assert.equal(await page.getByRole('textbox',{name:'世界书格式'}).evaluate(node=>getComputedStyle(node).fontFamily),'Consolas, monospace','the preset format editor uses the DSH code font');
 for(const tab of await tabs.getByRole('tab').all()){const id=await tab.getAttribute('aria-controls');assert.equal(await page.locator('[id="'+id+'"]').count(),1);}
 await page.setViewportSize({width:1280,height:900});
 await tabs.getByRole('tab',{name:'SPreset 扩展'}).click();
 await page.getByRole('button',{name:'发送前脚本',exact:true}).click();
 await page.getByRole('button',{name:'编辑脚本',exact:true}).click();
 await assertGlassShowsThrough(page,page.locator('.airp-preset-script-modal'),['.airp-code-field','.airp-script-result-heading']);
 // Native character modal has a reachable fixed save action while long fields scroll.
 await page.reload();await page.waitForFunction(()=>window.renderRoute);await page.getByRole('button',{name:'新建角色',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'新建角色'});await dialog.waitFor();await dialog.getByRole('textbox',{name:'角色名',exact:true}).fill('测试角色');
 await dialog.getByRole('button',{name:'状态栏',exact:true}).click();
 await assertGlassShowsThrough(page,dialog,['.airp-editor-nav','.airp-status-editor-code','.airp-status-editor-toolbar','.airp-status-editor-caption']);
 await dialog.getByRole('button',{name:'变量',exact:true}).click();
 await dialog.getByRole('tab',{name:'校验脚本',exact:true}).click();
 await assertGlassShowsThrough(page,dialog,['.airp-character-rules .airp-code-field']);
 await dialog.getByRole('button',{name:'基本信息',exact:true}).click();
 assert.equal(await dialog.evaluate(node=>getComputedStyle(node).backgroundColor),'rgb(250, 250, 250)','the default DSH modal keeps its native solid surface');
 await page.evaluate(()=>document.body.style.setProperty('--dsw-specific-sidebar-nav-item-hover','initial'));
 const examples=dialog.getByRole('button',{name:'对话示例',exact:true});await examples.hover();
 assert.equal(await examples.evaluate(node=>getComputedStyle(node).backgroundColor),'rgb(241, 241, 241)','editor navigation uses the native hover when no theme override exists');
 await page.evaluate(()=>document.body.style.setProperty('--dsw-specific-sidebar-nav-item-hover','rgb(213, 223, 233)'));
 assert.equal(await examples.evaluate(node=>getComputedStyle(node).backgroundColor),'rgb(213, 223, 233)','editor navigation honors a theme override');
 // The host need not provide a universal border-box reset.
 const contentBoxStyle=await page.addStyleTag({content:':where(*){box-sizing:content-box}'});
 for(const viewport of [{width:1280,height:900},{width:390,height:844}]){
  await page.setViewportSize(viewport);
  const nameBounds=await dialog.getByRole('textbox',{name:'角色名',exact:true}).locator('..').boundingBox(),descriptionBounds=await dialog.getByRole('textbox',{name:'角色描述',exact:true}).boundingBox();
  assert.ok(Math.abs(nameBounds.x-descriptionBounds.x)<1&&Math.abs(nameBounds.x+nameBounds.width-descriptionBounds.x-descriptionBounds.width)<1,`character name and description share both edges at ${viewport.width}px without a border-box reset`);
 }
 await contentBoxStyle.evaluate(node=>node.remove());
 await dialog.getByRole('button',{name:'对话示例',exact:true}).click();await dialog.getByRole('textbox',{name:'示例对话',exact:true}).fill('很长的对话示例\n'.repeat(200));
 const save=dialog.getByRole('button',{name:'保存',exact:true});const rect=await save.boundingBox();assert.ok(rect.y>=0&&rect.y+rect.height<=844,'mobile save visible');assert.ok(await dialog.locator('.airp-editor-fields').evaluate(n=>n.scrollHeight>=n.clientHeight));await page.screenshot({path:output+'/character-editor-mobile.png'});
 await dialog.getByRole('button',{name:'关闭',exact:true}).click();
 const discardNew=page.getByRole('dialog',{name:'放弃未保存的修改'});await discardNew.waitFor();
 await discardNew.getByRole('button',{name:'取消',exact:true}).click();
 await discardNew.waitFor({state:'hidden'});
 assert.ok((await dialog.getByRole('textbox',{name:'示例对话',exact:true}).inputValue()).includes('很长的对话示例'),'cancel dirty close keeps draft');
 await save.click();const savedDialog=page.getByRole('dialog',{name:'编辑「测试角色」'});await savedDialog.waitFor();assert.ok(writes.some(x=>x.op==='saveAsset'&&x.name==='测试角色'),'character save request preserved');
 await savedDialog.getByRole('button',{name:'基本信息',exact:true}).click();
 await savedDialog.getByRole('textbox',{name:'角色名',exact:true}).fill('测试角色改名');
 const renamedDialog=page.getByRole('dialog',{name:'编辑「测试角色改名」'});await renamedDialog.waitFor();
 await renamedDialog.getByRole('button',{name:'关闭',exact:true}).click();
 const discardRename=page.getByRole('dialog',{name:'放弃未保存的修改'});await discardRename.waitFor();
 await discardRename.getByRole('button',{name:'取消',exact:true}).click();
 await discardRename.waitFor({state:'hidden'});
 assert.equal(await renamedDialog.getByRole('textbox',{name:'角色名',exact:true}).inputValue(),'测试角色改名','cancel dirty close keeps renamed draft');
 await renamedDialog.getByRole('button',{name:'保存',exact:true}).click();
 await renamedDialog.locator('.airp-editor-footer-status').filter({hasText:'已保存'}).waitFor();
 await renamedDialog.getByRole('button',{name:'关闭',exact:true}).click();await renamedDialog.waitFor({state:'hidden'});
 await page.setViewportSize({width:1280,height:900});await page.getByRole('button',{name:'新建角色',exact:true}).click();await dialog.waitFor();await page.screenshot({path:output+'/character-editor-desktop.png'});await dialog.getByRole('button',{name:'关闭',exact:true}).click();
 const touch=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 touch.on('pageerror',e=>errors.push(e.message));await touch.goto('http://127.0.0.1:'+server.address().port);await touch.waitForFunction(()=>window.renderRoute);
 let touchReference;
 for(const route of ['characters','worldbooks','presets','regex']){
  await touch.evaluate(r=>window.renderRoute(r),route);await touch.getByRole('heading',{level:1,name:{characters:'角色库',worldbooks:'世界书',presets:'预设',regex:'正则管理'}[route],exact:true}).waitFor();
  const metric=await touch.getByRole('searchbox').evaluate(input=>({width:input.parentElement.getBoundingClientRect().width,height:input.parentElement.getBoundingClientRect().height,font:getComputedStyle(input).fontSize}));
  assert.equal(metric.height,44,'touch search height');assert.equal(metric.font,'16px','touch input font');assert.equal(metric.width,358,'touch full content width');
  if(!touchReference)touchReference=metric;else assert.deepEqual(metric,touchReference,'all touch searches match');
  assert.ok(await touch.locator('main').evaluate(n=>n.scrollWidth<=n.clientWidth+1),'touch toolbar has no overflow');
 }
 await touch.setViewportSize({width:320,height:620});
 await touch.evaluate(()=>document.body.style.setProperty('--dsw-specific-sidebar-fill','rgb(249, 250, 251)'));
 await touch.evaluate(()=>window.renderRoute('session-surfaces'));
 await touch.getByRole('button',{name:'编辑变量',exact:true}).waitFor();
 await touch.evaluate(warning=>window.controller.notices.record(warning),sendWarning);
 const more=touch.getByRole('button',{name:'更多视图'});
 const openPanel=async(name,anchor=more)=>{
  await anchor.click();
  await touch.getByRole('menuitem',{name,exact:true}).click();
  const panel=touch.getByRole('dialog',{name,exact:true});
  await panel.waitFor();
  assert.ok(await panel.evaluate(element=>element.getBoundingClientRect().right<=innerWidth));
  return panel;
 };
 assert.equal(await touch.getByRole('button',{name:'AIRP 会话操作'}).count(),0);
 await more.click();
 await touch.getByRole('menuitem',{name:'发送记录',exact:true}).waitFor();
 assert.equal(await touch.getByRole('menuitem',{name:'本局设置',exact:true}).count(),0);
 await touch.keyboard.press('Escape');
 assert.equal(calls.filter(call=>['variables.get','getAttemptHeader','getAttemptDetails'].includes(call.op)).length,0,'the menu does not mount any tools');

 await touch.getByRole('button',{name:'编辑变量',exact:true}).click();
 const variables=touch.getByRole('dialog',{name:'编辑变量'});
 await variables.getByRole('tab',{name:'当前聊天',exact:true,selected:true}).waitFor();
 await assertGlassShowsThrough(touch,variables,['.airp-variable-tree','.airp-ntree-toolbar']);
 await variables.locator('.airp-ntree-node[data-path="%2Fhp"] .airp-ntree-value').click();
 const valueInput=variables.locator('.airp-ntree-edit .airp-ntree-input');
 await valueInput.fill('75');
 await variables.getByRole('button',{name:'关闭',exact:true}).click();
 await touch.getByRole('button',{name:'继续编辑',exact:true}).click();
 assert.equal(await valueInput.inputValue(),'75','canceling close keeps the variable draft');
 assert.equal(await variables.getByText(sendWarning,{exact:true}).count(),0);
 await variables.getByRole('button',{name:'关闭',exact:true}).click();
 await touch.getByRole('button',{name:'放弃修改',exact:true}).click();
 await variables.waitFor({state:'hidden'});

 const worldbookRecords=await openPanel('世界书记录');
 await worldbookRecords.getByRole('searchbox',{name:'搜索世界书记录'}).waitFor();
 assert.equal(await worldbookRecords.getByText(/发送警告|本次发送包含/).count(),0);
 assert.equal(await worldbookRecords.getByRole('searchbox',{name:'搜索消息'}).count(),0);
 await worldbookRecords.getByRole('button',{name:/城市与地理/}).click();
 const copyButton=worldbookRecords.getByRole('button',{name:'复制原文',exact:true});
 await touch.context().grantPermissions(['clipboard-read','clipboard-write']);
 await touch.evaluate(()=>{
  window.originalCopy=navigator.clipboard.writeText.bind(navigator.clipboard);
  navigator.clipboard.writeText=async text=>{await new Promise(resolve=>window.releaseCopy=resolve);await window.originalCopy(text);};
 });
 await copyButton.click();
 const copying=worldbookRecords.getByRole('button',{name:'正在复制…',exact:true});
 await copying.waitFor();assert.equal(await copying.isDisabled(),true);assert.equal(await copying.getAttribute('aria-busy'),'true');
 await touch.evaluate(()=>window.releaseCopy());
 await worldbookRecords.getByRole('button',{name:'已复制',exact:true}).waitFor();
 assert.equal(await touch.evaluate(()=>navigator.clipboard.readText()),'激活的正文','copy success appears only after the original text reaches the clipboard');
 await touch.evaluate(()=>navigator.clipboard.writeText=window.originalCopy);
 await worldbookRecords.getByRole('button',{name:'关闭',exact:true}).click();

 const sentRecords=await openPanel('发送记录');
 const sendWarnings=sentRecords.getByRole('button',{name:'发送警告（2）',exact:true});
 await sendWarnings.waitFor();
 assert.equal(await sendWarnings.count(),1);
 assert.equal(await sendWarnings.getAttribute('aria-expanded'),'false');
 assert.equal(await sentRecords.getByText(sendWarning,{exact:true}).count(),0);
 assert.equal(await sentRecords.getByRole('searchbox',{name:'搜索世界书记录'}).count(),0);
 await sendWarnings.click();
 assert.equal(await sentRecords.getByText(sendWarning,{exact:true}).count(),1);
 assert.equal(await sentRecords.getByText(compatibilityWarning,{exact:true}).count(),1);
 const messageHeader=sentRecords.locator('.airp-record-message [data-disclosure-row]').first();
 await messageHeader.click();
 const messageDetail=sentRecords.getByRole('region',{name:'第 1 条消息原文',exact:true});
 await messageDetail.waitFor();
 const retainedMessage=await messageDetail.elementHandle();
 let finishRefresh;attemptWait=new Promise(resolve=>finishRefresh=resolve);
 await sentRecords.getByRole('button',{name:'刷新记录',exact:true}).click();
 await sentRecords.locator('button[aria-busy="true"]').waitFor();
 assert.equal(await retainedMessage.evaluate(element=>element.isConnected),true,'refreshing does not unmount the expanded message');
 assert.equal(await messageDetail.isVisible(),true,'refreshing keeps the last successful content visible');
 finishRefresh();attemptWait=null;
 await touch.waitForFunction(()=>document.querySelector('.airp-record-toolbar button[aria-busy="false"]'));
 assert.equal(await retainedMessage.evaluate(element=>element.isConnected),true,'refreshing the same attempt retains its details');
 const messageExit=await messageHeader.evaluate(async header=>{
  header.click();await new Promise(requestAnimationFrame);
  const inner=header.closest('li').querySelector('.airp-collapsible-inner');
  return {inert:inner.inert,retained:inner.textContent.includes('发送的正文')};
 });
 assert.equal(messageExit.inert,true);assert.equal(messageExit.retained,true,'message details remain mounted during their closing transition');
 await messageHeader.click();await messageDetail.waitFor();
 await sentRecords.getByText('下一次预览',{exact:true}).click();
 let finishPreview;previewWait=new Promise(resolve=>finishPreview=resolve);
 await sentRecords.getByRole('button',{name:'预览当前草稿'}).click();
 await sentRecords.locator('.airp-record-preview button[aria-busy="true"]').waitFor();
 await sentRecords.getByRole('status',{name:'正在生成发送预览',exact:true}).waitFor();
 finishPreview();previewWait=null;
 const previewWarnings=sentRecords.getByRole('button',{name:'预览警告（1）',exact:true});
 await previewWarnings.waitFor();
 assert.equal(await previewWarnings.getAttribute('aria-expanded'),'false');
 await previewWarnings.click();
 assert.equal(await sentRecords.getByText(previewWarning,{exact:true}).count(),1);
 assert.equal(await sentRecords.getByText(previewDisclaimer,{exact:true}).count(),0);
 await sendWarnings.waitFor({state:'hidden'});
 assert.equal(await sendWarnings.isVisible(),false,'preview does not repeat previous sends');
 let finishRepreview;previewWait=new Promise(resolve=>finishRepreview=resolve);
 const retainedPreview=await sentRecords.locator('.airp-record-preview-result').elementHandle();
 await sentRecords.getByRole('button',{name:'重新预览',exact:true}).click();
 await sentRecords.locator('.airp-record-preview button[aria-busy="true"]').waitFor();
 assert.equal(await retainedPreview.evaluate(element=>element.isConnected),true,'an in-flight preview refresh retains the previous result');
 assert.equal(await sentRecords.getByRole('status',{name:'正在生成发送预览',exact:true}).count(),0,'preview refresh does not replace results with a skeleton');
 finishRepreview();previewWait=null;
 await sentRecords.getByRole('button',{name:'重新预览',exact:true}).waitFor();
 await sentRecords.getByRole('button',{name:'关闭',exact:true}).click();

 await more.click();
 await touch.getByRole('menuitem',{name:'预设',exact:true}).click();
 const preset=touch.getByRole('complementary',{name:'预设'});
 await preset.getByRole('button',{name:'拖动排序 叙事风格'}).waitFor();
 assert.equal(await preset.evaluate(node=>getComputedStyle(node).backgroundColor),'rgba(0, 0, 0, 0)','the preset tab leaves the native sidebar surface visible');
 assert.deepEqual(await preset.locator('.airp-session-resource-name').allTextContents(),['叙事风格','聊天历史'],'preset sidebar hides marked prompts');
 const lastWrite=writes.length;
 await preset.getByRole('switch',{name:'启用 叙事风格'}).click();
 const handle=await preset.getByRole('button',{name:'拖动排序 叙事风格'}).boundingBox();
 const target=await preset.locator('.airp-session-resource-row').filter({hasText:'聊天历史'}).boundingBox();
 await touch.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2);
 await touch.mouse.down();
 await touch.mouse.move(handle.x+handle.width/2,target.y+target.height-4,{steps:8});
 await touch.mouse.up();
 assert.deepEqual(await preset.locator('.airp-session-resource-name').allTextContents(),['聊天历史','叙事风格']);
 assert.equal(writes.length,lastWrite,'prompt toggle is a draft');
 await preset.getByRole('button',{name:'保存',exact:true}).click();
 await preset.getByRole('status').filter({hasText:'已保存'}).waitFor();
 const savedPreset=writes.at(-1).data.data;
 assert.deepEqual(savedPreset.prompt_order[0].order,[{identifier:'chatHistory',enabled:true},hiddenRow,{identifier:'main',enabled:false}],'visible reordering preserves the hidden row and its position');
 assert.deepEqual(savedPreset.prompts.find(prompt=>prompt.identifier===hiddenPrompt.identifier),hiddenPrompt);

 await preset.getByRole('button',{name:'完整编辑'}).click();
 await touch.getByRole('tab',{name:'提示词顺序',exact:true}).click();
 await touch.getByRole('tab',{name:'隐藏 1',exact:true}).click();
 await touch.getByText(hiddenPrompt.name,{exact:true}).waitFor();

 await touch.evaluate(()=>window.renderRoute('session-fallback'));
 await touch.getByRole('button',{name:'编辑变量',exact:true}).waitFor();
 const fallback=touch.getByRole('button',{name:'AIRP 会话操作'});
 attemptFailure=true;
 const fallbackRecords=await openPanel('发送记录',fallback);
 const recordError=fallbackRecords.getByRole('alert').filter({hasText:'发送记录暂不可用。'});
 await recordError.waitFor();
 assert.equal(await recordError.count(),1);
 attemptFailure=false;
 await fallbackRecords.getByRole('button',{name:'刷新记录'}).click();
 await fallbackRecords.getByRole('button',{name:'发送警告（2）',exact:true}).waitFor();
 await recordError.waitFor({state:'hidden'});
 await fallbackRecords.getByRole('button',{name:'关闭',exact:true}).click();
 await fallback.click();
 await touch.getByRole('menuitem',{name:'世界书',exact:true}).click();
 const worldbook=touch.getByRole('complementary',{name:'世界书'});
 const rows=worldbook.locator('.airp-session-resource-name');
 await rows.first().waitFor();
 assert.equal(await worldbook.evaluate(node=>getComputedStyle(node).backgroundColor),'rgba(0, 0, 0, 0)','the worldbook tab leaves the native sidebar surface visible');
 assert.deepEqual(await rows.allTextContents(),['城市与地理','高优先级条目']);
 await worldbook.getByRole('combobox',{name:'世界书条目排序'}).click();
 await touch.getByRole('menuitem',{name:'优先级从高到低'}).click();
 assert.deepEqual(await rows.allTextContents(),['高优先级条目','城市与地理']);
 assert.equal(await worldbook.getByRole('button',{name:'保存',exact:true}).isEnabled(),false,'display sorting does not edit the book');
 await worldbook.getByRole('switch',{name:'本局挂载'}).click();
 await touch.waitForFunction(()=>window.controller.snapshot().current.session.metadata.worldbookIds.includes('worldbook-0'));
 await worldbook.getByRole('switch',{name:'启用 高优先级条目'}).click();
 await worldbook.getByRole('button',{name:'保存',exact:true}).click();
 await worldbook.getByRole('status').filter({hasText:'已保存'}).waitFor();
 assert.equal(writes.at(-1).data.data.entries[1].order,200);
 assert.equal(writes.at(-1).data.data.entries[1].disable,true);
 assert.equal(await worldbook.locator('.airp-session-resource-scroll').evaluate(element=>element.scrollWidth<=element.clientWidth+1),true);
 await worldbook.getByRole('button',{name:'完整编辑'}).click();
 await touch.getByRole('combobox',{name:'世界书条目排序'}).click();
 await touch.getByRole('menuitem',{name:'优先级从高到低'}).click();
 assert.deepEqual(await touch.locator('.airp-worldbook-editor .airp-entry-title').allTextContents(),['高优先级条目','城市与地理']);

 await page.evaluate(()=>window.renderRoute('settings'));
 await page.getByRole('combobox',{name:'全局人设',exact:true}).click();
 await page.getByRole('menuitem',{name:'旅行者',exact:true}).click();
 await page.getByRole('button',{name:'保存',exact:true}).click();
 await page.getByRole('status').filter({hasText:'已保存'}).waitFor();
 assert.equal(writes.at(-1).settings.defaultPersonaId,'persona-0');
 await touch.close();
 assert.deepEqual(errors,[]);console.log('Page layout checks passed: responsive editors, separate 320px session tools, variable draft protection, deduplicated send and preview warnings, and sidebar resources.');
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));await rm(output,{recursive:true,force:true});}

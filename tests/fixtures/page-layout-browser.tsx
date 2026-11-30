import React, {useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Menu} from '@deepseek-ai/dsh-client-ui-primitives';
import {AirpLanding} from '../../src/client/characters/CharacterLibrary.js';
import {ResourceLibrary} from '../../src/client/resources/ResourceLibrary.js';
import {RegexManager} from '../../src/client/regex/RegexManager.js';
import {GlobalSettings} from '../../src/client/core/GlobalSettings.js';
import {Controller} from '../../src/client/core/controller.js';
import {ResourceController} from '../../src/client/resources/resource-controller.js';
import {RegexManagerController} from '../../src/client/regex/regex-manager-controller.js';
import {styles} from '../../src/client/styles.js';
import {AIRP_VIEW_ACTIONS_ID, NativeSessionActions, NativeSessionMenuEntries, NativeStoryDock} from '../../src/client/chat/NativeControls.js';
import {PRESET_SIDEBAR_TAB, SessionResourceTab, WORLDBOOK_SIDEBAR_TAB} from '../../src/client/session/SessionResourceTab.js';

let current = {
 session:{id:'chat',revision:1,characterId:'character-0',activeAttemptId:null,metadata:{title:'角色聊天测试',worldbookIds:[],legacy:{}}},
 messages:[], variables:{}, globals:{}, globalsRevision:0, display:[], warnings:[], worldbooks:[], hasMore:false, beforePosition:null,
};
const request = async(op, args) => {
 if(op==='getSession') return current;
 if(op==='updateSessionResources') {
  const metadata={...current.session.metadata,worldbookIds:args.resources.worldbookIds};
  current={...current,session:{...current.session,metadata,revision:current.session.revision+1},worldbooks:metadata.worldbookIds.map(id=>({id,name:'世界观与地理',sources:['session']}))};
  return current;
 }
 return fetch('/api/airp/rpc',{method:'POST',body:JSON.stringify({op,...args})}).then(r=>r.json()).then(x=>x.value);
};
const controller = new Controller(async id=>id,async()=>{},()=>false,request);
const resources = new ResourceController({rpc:request});
const regex = new RegexManagerController({rpc:request});
const bootstrap = await request('bootstrap',{}); controller.update({bootstrap});
Object.assign(window,{controller,resources,regex});

const sessionPanelRequests=new EventTarget();
const list={byId:{chat:{id:'chat',displayTitle:'很长的角色聊天标题，用来测试窄屏页面',retainedBy:{mainView:1}}}};
const nativeSession={running:false,awaitingFirstTurn:false,pendingSubmissions:[]};
function SessionSurfaces({showViews, openEditor}) {
 const [sidebar,setSidebar]=useState<string>('');
 const [view,setView]=useState('chat');
 const [menu,setMenu]=useState(false);
 const ctx={sessions:{list:{subscribe:()=>()=>{},getSnapshot:()=>list}},slots:{entries:()=>[{options:{id:AIRP_VIEW_ACTIONS_ID}}]},get:()=>({openTab:setSidebar})};
 const shared={ctx,controller,sessionPanelRequests};
 useEffect(()=>{
  controller.update({bootstrap:{...bootstrap,sessions:[{id:'chat'}]}});
  void controller.select('chat');
 },[]);
 return <div style={{width:'100%',height:'100%',display:'flex',flexDirection:'column'}}>
  <header data-window-drag>
   <NativeSessionActions {...shared} sessionId="chat" useSession={read=>read(nativeSession)} useInput={read=>read({draft:'下一次发送的草稿'})} />
   {showViews && <div data-conversation-tabs>
    <span>{view==='chat'?'对话':'轨迹'}</span>
    <Menu portal open={menu} onClose={()=>setMenu(false)} anchor={<button aria-label="更多视图" onClick={()=>setMenu(!menu)}>⋯</button>}>
     <NativeSessionMenuEntries {...shared} entries={[{id:'trajectory',label:'轨迹',pinned:true}]} onOpen={setView} onDismiss={()=>setMenu(false)} onPinnedChange={()=>{}} />
    </Menu>
   </div>}
  </header>
  {sidebar && <div style={{flex:1,minHeight:0,width:'100%'}}>
   <SessionResourceTab key={sidebar} kind={sidebar===PRESET_SIDEBAR_TAB?'preset':'worldbook'} sessionId="chat" controller={controller} resources={resources}
    openEditor={async id=>{await resources.open(sidebar===WORLDBOOK_SIDEBAR_TAB?'worldbook':'preset',id);openEditor(sidebar===WORLDBOOK_SIDEBAR_TAB?'worldbooks':'presets');}} />
  </div>}
 </div>;
}
function OpeningProbe({forked = false, recovery = false}) {
 const [stage, setStage] = useState(recovery ? 'recover-running' : 'idle');
 const input = stage === 'accepted' || stage === 'streaming' || stage === 'input-projected';
 const [probe] = useState(() => {
  const message = forked
   ? { id:'opening', role:'user', speaker:'玩家', position:0, revision:1, text:'分支中的历史输入' }
   : { id:'opening', role:'assistant', speaker:'开场角色', position:0, revision:1, selectedCandidateId:'greeting', candidates:[{id:'greeting',text:'开场正文',createdAt:1}] };
  const session = forked ? {...current.session,forkedFrom:{sessionId:'source',messageId:'source-message'}} : current.session;
  let view = {...current,session,messages:[message],display:[{messageId:'opening',text:forked?'分支中的历史输入':'开场正文'}]};
  if (recovery) {
   view = {...view,session:{...session,activeAttemptId:'attempt'}};
   window.dockReads = 0;
   window.settleDock = () => { view = {...view,session:{...session,revision:2,activeAttemptId:null}}; setStage('recover-idle'); };
   window.rollbackDock = () => { view = {...view,session:{...view.session,revision:3},messages:[],display:[]}; setStage('rollback'); };
  }
  const instance = new Controller(async id=>id,async()=>{},()=>false,async()=>{
   if (recovery && ++window.dockReads > 4) throw Error('repeated reads for unchanged native markers');
   return view;
  });
  instance.update({bootstrap:{...bootstrap,sessions:[{id:'chat'}]}});
  instance.regenerate = async value=>{ window.openingGenerationView = value; };
  return instance;
 });
 const ctx = React.useMemo(() => {
  const streaming = stage === 'streaming';
  const projectedInput = stage === 'input-projected';
  const marker = {type:'dsh-airp/message',sessionId:'chat',messageId:projectedInput?'new-input':streaming?'attempt':'opening',role:projectedInput||forked?'user':'assistant',status:streaming?'streaming':'settled',text:forked?'分支中的历史输入':'开场正文',reasoning:'',time:1,turn:1,step:1,deleted:false,messageRevision:1,messagePosition:0};
  const entries = (streaming || projectedInput || stage === 'settled' || recovery ? [marker] : []).concat(recovery
   ? [{type:'dsh-airp/revision',sessionId:'chat',sessionRevision:stage==='rollback'?3:1,globalsRevision:0}] : [])
   .map(value=>({event:{type:'user/message',surfaceOp:{op:'replace'},data:{source:{kind:'dsh-airp-projection'},content:[{type:'text',text:JSON.stringify(value)}]}}}));
  const snapshot = {revision:1,entries,change:{kind:'replace',entries}};
  const binding = {eventSource:{subscribe:()=>()=>{},getSnapshot:()=>snapshot},ctx:{}};
  return {sessions:{binding:()=>binding},conversation:{input:{for:()=>({state:{getSnapshot:()=>({draft:window.openingDraft ?? ''})}})}}};
 },[stage,forked,recovery]);
 window.openingStage = setStage;
 return <NativeStoryDock controller={probe} ctx={ctx} sessionId="chat" t={key=>key} openWorldbook={async()=>{}}
  useInput={read=>read({draft:''})} useSession={read=>read({openState:'open',blank:!input,promptAttempted:input,running:stage==='streaming'||stage==='input-projected'||stage==='recover-running',awaitingFirstTurn:stage==='accepted',pendingSubmissions:stage==='accepted'?[{placement:'transcript',text:'不应重复回显的输入'}]:[],lastAgentError:stage==='failed'?'发送失败':null})} />;
}
function App(){
 const [route,setRoute]=useState('characters');
 Object.assign(window,{renderRoute:setRoute});
 if(route==='opening-probe'||route==='branch-probe'||route==='recovery-probe')return <><style>{styles}</style><OpeningProbe key={route} forked={route==='branch-probe'} recovery={route==='recovery-probe'}/></>;
 if(route==='session-surfaces'||route==='session-fallback')return <><style>{styles}</style><SessionSurfaces showViews={route==='session-surfaces'} openEditor={setRoute}/></>;
 return <><style>{styles}</style>{route==='characters'?<AirpLanding controller={controller} resources={resources}/>:route==='regex'?<RegexManager controller={regex} sessionController={controller}/>:route==='settings'?<div style={{padding:24,overflow:'auto'}}><GlobalSettings state={controller.snapshot()} controller={controller} close={()=>{}} inline/></div>:<ResourceLibrary key={route} kind={route==='worldbooks'?'worldbook':'preset'} controller={resources} sessionController={controller}/>}</>;
}
createRoot(document.getElementById('root')).render(<App/>);

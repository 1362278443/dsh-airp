import React, { useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { StatusBarSidebarTab } from '../../src/client/session/StatusBar.js';
import { CharacterStatusBarEditor } from '../../src/client/characters/CharacterStatusBarEditor.js';
import { writeCharacterStatusBar } from '../../src/shared/resources/character-status-bar.js';
import { styles } from '../../src/client/styles.js';
import type { RuntimeSnapshot } from '../../src/shared/core/message-runtime.js';
import type { Controller } from '../../src/client/core/controller.js';
import type { JsonObject } from '../../src/shared/core/model.js';

const pageHtml = `<style>.probe{color:rgb(0,0,255)}main{padding:12px;font:14px/1.6 system-ui}h2{margin:0 0 12px;font-size:18px}button{padding:8px}#long{height:1200px}</style>
<p id="default-font">默认字体</p><p id="authored-font" style="font-family: monospace">自定义字体</p>
<main><h2>航班状态</h2><p>位置：候机厅 · 航班 CA1234</p><p class="probe">登机时间 10:30</p><button id="counter">查看次数</button><p id="score"></p><p id="floor"></p><div id="long"></div><p id="tail">状态栏底部</p></main>
<script>window.count=1;document.getElementById('counter').onclick=()=>{document.getElementById('counter').textContent=String(++window.count)};function update(){document.getElementById('score').textContent=String(getVariables().score)}airp.variables.subscribe({target:{type:'session'}},update);update();document.getElementById('floor').textContent=String(getCurrentMessageId());</script>`;
const initialSnapshot: RuntimeSnapshot = {
  sessionId: 'chat', revision: 1, globalsRevision: 1, messages: [], variables: { score: 9 }, globals: {},
  variableSource:{type:'initialization',openingId:null},variableSchema:{},
  resourceVariables:{character:{id:null,revision:1,contentHash:'',values:{}},preset:{id:'preset',revision:1,contentHash:'',values:{}}},
  worldbooks: [], characterData: { name: 'Mira' }, presetData: {},
};
const listeners = new Set<() => void>();
const stateFor = (runtime: RuntimeSnapshot, characterId: string) => ({
  current: { session: { id: runtime.sessionId, revision: runtime.revision, characterId }, globalsRevision: runtime.globalsRevision, runtime },
});
let state = stateFor(initialSnapshot, 'mira');
const readState = () => state;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function update(patch: Partial<RuntimeSnapshot>, characterId = state.current.session.characterId) {
  const runtime = state.current.runtime;
  state = stateFor({ ...runtime, ...patch, revision: runtime.revision + 1 }, characterId);
  listeners.forEach(listener => listener());
}
let historyGate: Promise<void> | null = null;
let releaseHistory: (() => void) | null = null;
let failHistory = false;
Object.assign(window, {
  delayStatusHistory: () => { const { promise, resolve } = Promise.withResolvers<void>(); historyGate = promise; releaseHistory = resolve; },
  releaseStatusHistory: () => { releaseHistory?.(); historyGate = null; releaseHistory = null; },
  failNextStatusHistory: () => { failHistory = true; },
});
window.fetch = async () => {
  if (historyGate) await historyGate;
  if (failHistory) { failHistory = false; throw new Error('Status history unavailable'); }
  return Response.json({ ok: true, value: { snapshot: state.current.runtime } });
};
const controller = { subscribe, snapshot: readState, owns: (sessionId: string) => sessionId === state.current.session.id } as unknown as Controller;
function App() {
  const { current: { runtime: snapshot, session } } = useSyncExternalStore(subscribe, readState);
  const [sidebar, setSidebar] = useState<'unopened' | 'visible' | 'hidden'>('unopened');
  const [editing, setEditing] = useState(false), [card, setCard] = useState<JsonObject>({ name: 'Mira', extensions: { custom: true } });
  Object.assign(window, {
    configured: () => update({ characterData: writeCharacterStatusBar({ name: 'Mira' }, { title: '航班状态', html: pageHtml }) }),
    blank: () => update({ characterData: writeCharacterStatusBar({ name: 'Mira' }, { html: ' \n' }) }),
    refreshStatus: () => update({ variables: { score: 12 } }),
    switchSession: () => update({ sessionId: 'second' }),
    switchCharacter: () => update({ characterData: writeCharacterStatusBar({ name: 'Other' }, { title: '另一角色状态', html: '<p id="other">另一角色</p>' }) }, 'other'),
    editStatus: () => setEditing(true), editedCard: () => card,
    addMessage: () => update({ variableSource:{type:'message',messageId:'message',candidateId:'candidate'},messages: [{ message_id: 0, revision:1,id: 'message', role: 'assistant', name: 'Mira', message: '正文', activeCandidateId: 'candidate', activeCandidateIndex: 0, variables: snapshot.variables, extra:{},candidates: [{ id: 'candidate', text: '正文', createdAt: 1, source: 'model', stateAfter: { values: snapshot.variables }, worldInfoTiming:{},extra:{} }] }] }),
  });
  return <><style>{styles}</style><section data-airp>
    {editing ? <CharacterStatusBarEditor data={card} change={setCard} /> : <>
      <p className="probe" id="outside">聊天正文保持原样</p>
      <button aria-expanded={sidebar === 'visible'} onClick={() => setSidebar(sidebar === 'visible' ? 'hidden' : 'visible')}>角色状态</button>
      {sidebar !== 'unopened' && (
        <div style={{ height: '75dvh' }} hidden={sidebar === 'hidden'}>
          <StatusBarSidebarTab controller={controller} sessionId={session.id} />
        </div>
      )}
      <textarea aria-label="消息输入" placeholder="输入消息" />
    </>}
  </section></>;
}
createRoot(document.getElementById('root')!).render(<App />);

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Storage } from '../src/host/storage/storage.js';
import { AssetService } from '../src/host/assets/assets.js';
import { Routes } from '../src/host/bridge/routes.js';
import type { SessionData } from '../src/shared/core/model.js';

test('native archive failure keeps the character and all chats available for retry', async () => {
 const root=await mkdtemp(join(tmpdir(),'airp-delete-route-')),storage=await Storage.open(root),assets=new AssetService(storage);
 try {
  await assets.ensureDefaults();
  const character=(await assets.importAsset('character',new TextEncoder().encode('{"name":"Mira","first_mes":""}'),'json')).assets[0];
  const data: SessionData={ metadata:{title:'chat',worldbookIds:[],legacy:{}}, characterId:character.id, model:{provider:'test',model:'test'}, createdAt:1, variableDefinition: { formatVersion: 1, schema: { type: 'object', properties: {}, required: [], additionalProperties: false } }, initialization: { sharedSource: 'empty', sharedState: { values: {} }, openings: [], openingId: null, stamp: { nowMs: 1, randomSeed: 'fixture' } } };
  const first=storage.createSession(data),second=storage.createSession(data),archived=new Set<string>(); let fail=true;
  const handlers=new Map<string,(request:Request)=>Promise<Response>>();
  const ctx={connection:{fetch:{register:(r:any)=>{handlers.set(r.path,r.fetch);return async()=>{};}}},sessionQuery:{readSession:async()=>({})},workspaceRegistry:{get archivedSessionIds(){return [...archived];},archiveSession:async(id:string)=>{if(fail&&id===second.id)throw Error('native activity');archived.add(id);},unarchiveSession:async(id:string)=>{archived.delete(id);}}};
  const routes=new Routes(ctx as never,storage,assets,null as never,null as never,{syncCharacterWorkspaces:async()=>{}} as never);routes.register();
  const call=()=>handlers.get('/api/airp/rpc')!(new Request('http://local/api/airp/rpc',{method:'POST',body:JSON.stringify({op:'deleteAsset',kind:'character',id:character.id,expectedRevision:character.revision,deleteChats:true})}));
  assert.equal((await call()).status,500);
  assert.deepEqual(storage.getAsset(character.id),character);
  assert.deepEqual(storage.getSession(first.id),first);assert.deepEqual(storage.getSession(second.id),second);
  assert.deepEqual([...archived],[]);
  fail=false;
  assert.equal((await call()).status,200);
  assert.deepEqual(storage.listSessions(),[]);assert.deepEqual([...archived].sort(),[first.id,second.id].sort());
 } finally {storage.close();await rm(root,{recursive:true,force:true});}
});

test('resource deletion RPC retries cleanup after the resource file is already removed', async () => {
 const root = await mkdtemp(join(tmpdir(), 'airp-delete-retry-route-')), storage = await Storage.open(root), assets = new AssetService(storage);
 try {
  const book = (await assets.importAsset('worldbook', new TextEncoder().encode('{"name":"Book","entries":{}}'), 'json')).assets[0];
  const settings = storage.getSettings();
  await storage.saveSettings(settings.revision, settings.contentHash, { ...settings.data, globalWorldbookIds: [book.id] });
  await storage.resourceFiles.delete(book.id, book.revision, book.contentHash);
  const handlers = new Map<string, (request: Request) => Promise<Response>>();
  const ctx = { connection: { fetch: { register: (r: any) => { handlers.set(r.path, r.fetch); return async () => {}; } } } };
  const routes = new Routes(ctx as never, storage, assets, null as never, null as never, { syncCharacterWorkspaces: async () => {} } as never); routes.register();
  const request = () => handlers.get('/api/airp/rpc')!(new Request('http://local/api/airp/rpc', { method: 'POST', body: JSON.stringify({ op: 'deleteAsset', kind: 'worldbook', id: book.id, expectedRevision: book.revision }) }));
  assert.equal((await request()).status, 200);
  assert.deepEqual(storage.getSettings().data.globalWorldbookIds, []);
  assert.equal((await request()).status, 200);
 } finally { storage.close(); await rm(root, { recursive: true, force: true }); }
});

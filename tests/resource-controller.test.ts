import test from 'node:test';
import assert from 'node:assert/strict';
import { ResourceController } from '../src/client/resources/resource-controller.js';
import type { rpc } from '../src/client/core/api.js';
import type { Asset, AssetData, JsonObject } from '../src/shared/core/model.js';
const asset = (id: string): Asset => ({ id, kind: 'worldbook', name: id, revision: 1, image: null, contentHash: '', data: { entries: {} }, bindings: { primaryWorldbookId: null, auxiliaryWorldbookIds: [], personaWorldbookId: null, selectedOrder: null, unresolved: [] } });
test('loading a worldbook draft in the sidebar leaves the catalog selection alone and shares edits', async () => {
 const controller = new ResourceController({ rpc: (async (_op: string, { id }: { id: string }) => asset(id)) as typeof rpc });
 await controller.open('worldbook', 'library');
 const sidebar = await controller.loadDraft('worldbook', 'sidebar');
 assert.equal(controller.snapshot().catalogViews.worldbook.editingKey, 'library');
 controller.edit(sidebar.key, { name: 'unsaved' });
 assert.equal(await controller.open('worldbook', 'sidebar'), sidebar.key);
 assert.equal(controller.snapshot().drafts.get(sidebar.key)?.name, 'unsaved');
 controller.dispose();
});
test('late asset reads cannot replace the selected draft', async () => {
 const resolves = new Map<string, (value: Asset) => void>();
 const controller = new ResourceController({ rpc: ((_op: string, input: { id: string }) => { const { promise, resolve } = Promise.withResolvers<Asset>(); resolves.set(input.id, resolve); return promise; }) as typeof rpc });
 const a = controller.open('worldbook', 'a'), b = controller.open('worldbook', 'b');
 resolves.get('b')!(asset('b')); await b; resolves.get('a')!(asset('a')); await a;
 assert.equal(controller.snapshot().catalogViews.worldbook.editingKey, 'b');
 controller.edit('a', { name: 'edited' }); controller.setScreen('a', { expanded: new Set(['0']) });
 assert.equal(controller.snapshot().drafts.get('a')?.name, 'edited');
 assert.deepEqual(controller.snapshot().screens.get('a')?.expanded, new Set(['0']));
 controller.dispose();
});
test('conflicted save keeps draft and does not replay', async () => {
 let writes = 0;
 const controller = new ResourceController({ rpc: (async (op: string) => { if (op === 'getAsset') return asset('a'); writes++; throw new Error('conflict'); }) as typeof rpc });
 await controller.open('worldbook', 'a'); controller.edit('a', { name: 'draft' });
 await assert.rejects(controller.save('a'), /conflict/);
 assert.equal(controller.snapshot().drafts.get('a')?.name, 'draft'); assert.equal(controller.snapshot().drafts.get('a')?.revision, 1);
 assert.equal(controller.snapshot().drafts.get('a')?.dirty, true); assert.equal(writes, 1); controller.dispose();
});
test('catalog selection preserves revisions across pages and clears on search', () => {
 const controller = new ResourceController();
 controller.setCatalogScreen('worldbook', { selected: new Map([['a', asset('a')]]), managing: true });
 controller.setCatalogScreen('worldbook', { page: 1 });
 assert.equal(controller.snapshot().catalogViews.worldbook.selected.get('a')?.revision, 1);
 controller.setCatalogScreen('worldbook', { query: 'other' });
 assert.equal(controller.snapshot().catalogViews.worldbook.selected.size, 0);
 controller.dispose();
});
test('deleting protects dirty and saving drafts, rejects stale revisions, and evicts only successful clean drafts', async () => {
 const deleted: string[] = [];
 const saving = Promise.withResolvers<Asset>();
 const controller = new ResourceController({ rpc: (async (op: string, input: { id: string; expectedRevision: number }) => {
  if (op === 'getAsset') return asset(input.id);
  if (op === 'saveAsset') return saving.promise;
  if (op === 'deleteAsset') { if (input.expectedRevision !== 1) throw new Error('revision conflict'); deleted.push(input.id); return { deleted: true }; }
  return [];
 }) as typeof rpc });
 for (const id of ['clean', 'dirty', 'saving', 'stale']) await controller.open('worldbook', id);
 controller.edit('dirty', { name: 'unsaved' });
 const pending = controller.save('saving');
 await assert.rejects(controller.deleteResource('worldbook', asset('dirty')), /未保存/);
 await assert.rejects(controller.deleteResource('worldbook', asset('saving')), /保存中/);
 await assert.rejects(controller.deleteResource('worldbook', { ...asset('stale'), revision: 0 }), /revision conflict/);
 await controller.deleteResource('worldbook', asset('clean'));
 assert.deepEqual(deleted, ['clean']);
 assert.equal(controller.snapshot().drafts.has('clean'), false);
 assert.equal(controller.snapshot().drafts.get('dirty')?.name, 'unsaved');
 assert.equal(controller.snapshot().drafts.has('stale'), true);
 saving.resolve(asset('saving')); await pending; controller.dispose();
});
test('catalog operations retain their lock and result when subscribers remount', () => {
 const controller = new ResourceController();
 const selected = new Map([['a', asset('a')]]);
 controller.setCatalogScreen('persona', { selected, managing: true });
 const unsubscribe = controller.subscribe(() => {});
 assert.equal(controller.beginCatalogOperation('persona'), true);
 unsubscribe();
 const remounted = controller.subscribe(() => {});
 assert.equal(controller.beginCatalogOperation('persona'), false);
 controller.setCatalogScreen('persona', { query: 'other', selected: new Map(), managing: false });
 assert.equal(controller.snapshot().catalogViews.persona.query, '');
 assert.deepEqual([...controller.snapshot().catalogViews.persona.selected.keys()], ['a']);
 const result = { succeeded: 0, failures: [{ id: 'a', name: 'a', reason: 'in use' }] };
 controller.finishCatalogOperation('persona', { selected, result });
 assert.deepEqual(controller.snapshot().catalogViews.persona.result, result);
 assert.equal(controller.snapshot().catalogViews.persona.busy, false);
 controller.setCatalogScreen('persona', { query: 'other' });
 assert.equal(controller.snapshot().catalogViews.persona.selected.size, 0);
 remounted(); controller.dispose();
});
test('preset undo survives saves and failed saves keep history',async()=>{
 const preset={...asset('p'),kind:'preset' as const,...{ data: asset('p').data, bindings: asset('p').bindings },data:{prompts:[],prompt_order:[{order:[]}]}};let fail=false;
 const controller=new ResourceController({rpc:(async(op:string,input:{name:string;data:AssetData})=>{if(op==='getAsset')return preset;if(op==='listAssets')return [];if(fail)throw Error('conflict');return {...preset,name:input.name,...input.data,revision:2};}) as typeof rpc});
 const key=await controller.open('preset','p');controller.edit(key,{name:'changed'},'name');await controller.save(key);
 controller.undo(key);assert.equal(controller.snapshot().drafts.get(key)!.name,'p');assert.equal(controller.snapshot().drafts.get(key)!.dirty,true);assert.equal(controller.snapshot().drafts.get(key)!.revision,2);
 controller.redo(key);assert.equal(controller.snapshot().drafts.get(key)!.dirty,false);
 controller.edit(key,{name:'new'});fail=true;await assert.rejects(controller.save(key),/conflict/);controller.undo(key);assert.equal(controller.snapshot().drafts.get(key)!.name,'changed');controller.dispose();
});
test('typing a preset name back to its saved value clears dirty state',async()=>{
 const preset={...asset('p'),kind:'preset' as const};
 const controller=new ResourceController({rpc:(async()=>preset) as typeof rpc});
 const key=await controller.open('preset','p');
 controller.edit(key,{name:'changed'},'name');assert.equal(controller.snapshot().drafts.get(key)!.dirty,true);
 controller.edit(key,{name:'p'},'name');assert.equal(controller.snapshot().drafts.get(key)!.dirty,false);
 controller.dispose();
});
test('cross-preset copy preserves target draft and never selects it or partly writes on read failure',async()=>{
 const preset=(id:string):Asset=>({...asset(id),kind:'preset',...{ data: asset(id).data, bindings: asset(id).bindings },data:{prompts:[{identifier:id,content:id}],prompt_order:[{order:[{identifier:id,enabled:true}]}]}});
 const controller=new ResourceController({rpc:(async(op:string,input:{id:string})=>{if(input.id==='missing')throw Error('read failed');return preset(input.id);}) as typeof rpc});
 const source=await controller.open('preset','source'),target=await controller.open('preset','target');controller.edit(target,{name:'unsaved target'});
 controller.setCatalogScreen('preset',{editingKey:source});
 await controller.copyPreset(source,'target',[0],{mode:'duplicate',orderIndex:0});
 assert.equal(controller.snapshot().catalogViews.preset.editingKey,source);assert.equal(controller.snapshot().drafts.get(target)!.name,'unsaved target');
 assert.equal((controller.snapshot().drafts.get(target)!.data.data.prompts as unknown[]).length,2);
 controller.undo(target);assert.equal((controller.snapshot().drafts.get(target)!.data.data.prompts as unknown[]).length,1);assert.equal(controller.snapshot().drafts.get(target)!.name,'unsaved target');
 const size=controller.snapshot().drafts.size;await assert.rejects(controller.copyPreset(source,'missing',[0],{mode:'duplicate',orderIndex:0}),/read failed/);assert.equal(controller.snapshot().drafts.size,size);controller.dispose();
});
test('undo after copying into a freshly loaded target retains its latest save revision',async()=>{
 const preset=(id:string):Asset=>({...asset(id),kind:'preset',...{ data: asset(id).data, bindings: asset(id).bindings },data:{prompts:[{identifier:id,content:id}],prompt_order:[{order:[]}]}});let revision=1;
 const controller=new ResourceController({rpc:(async(op:string,input:{id:string;expectedRevision:number;name:string;data:AssetData})=>{if(op==='getAsset')return preset(input.id);if(op==='listAssets')return [];assert.equal(input.expectedRevision,revision);return {...preset(input.id),name:input.name,...input.data,revision:++revision};}) as typeof rpc});
 const source=await controller.open('preset','source');const target=await controller.copyPreset(source,'target',[0],{mode:'duplicate',orderIndex:0});
 await controller.save(target);assert.equal(controller.snapshot().drafts.get(target)!.revision,2);
 controller.undo(target);assert.equal(controller.snapshot().drafts.get(target)!.revision,2);assert.equal(controller.snapshot().drafts.get(target)!.assetId,'target');
 await controller.save(target);assert.equal(controller.snapshot().drafts.get(target)!.revision,3);controller.dispose();
});
test('unused prompt identity survives editing and the cloned save response',async()=>{
 const preset:Asset={...asset('p'),kind:'preset',...{ data: asset('p').data, bindings: asset('p').bindings },data:{prompts:[{identifier:'unused',name:'before'}],prompt_order:[{order:[]}]}};
 const controller=new ResourceController({rpc:(async(op:string,input:{name:string;data:AssetData})=>{if(op==='getAsset')return preset;if(op==='listAssets')return [];return {...preset,name:input.name,...structuredClone(input.data),revision:2};}) as typeof rpc});
 const key=await controller.open('preset','p'),draft=controller.snapshot().drafts.get(key)!,identities=controller.snapshot().screens.get(key)!.rowKeys;
 const before=(draft.data.data.prompts as object[])[0];identities.set(before,'expanded-definition');controller.setScreen(key,{expanded:new Set(['expanded-definition'])});
 controller.edit(key,{data:{...draft.data,data:{...draft.data.data,prompts:[{identifier:'unused',name:'after'}]}}});
 const changed=(controller.snapshot().drafts.get(key)!.data.data.prompts as object[])[0];assert.equal(identities.get(changed),'expanded-definition');
 await controller.save(key);const saved=(controller.snapshot().drafts.get(key)!.data.data.prompts as object[])[0];assert.equal((saved as JsonObject).name,'after');assert.equal(identities.get(saved),'expanded-definition');assert.equal(controller.snapshot().screens.get(key)!.expanded.has('expanded-definition'),true);controller.dispose();
});

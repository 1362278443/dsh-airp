import test from 'node:test';
import assert from 'node:assert/strict';
import { PresetHistory } from '../src/client/resources/preset/preset-history.js';
import { createResourceData } from '../src/client/resources/resource-edit.js';
const snapshot=(name:string)=>({name,data:createResourceData('preset')});
test('groups typing while keeping discrete changes individually undoable',()=>{
 const history=new PresetHistory(snapshot('a'));
 history.record(snapshot('b'),'name');history.record(snapshot('bc'),'name');
 history.breakGroup();history.record(snapshot('bcd'),'name');
 assert.equal(history.undo()!.name,'bc');assert.equal(history.undo()!.name,'a');assert.equal(history.canUndo,false);
 assert.equal(history.redo()!.name,'bc');history.record(snapshot('replacement'));assert.equal(history.canRedo,false);
});
test('saved baselines track dirty state through undo and redo',()=>{
 const history=new PresetHistory(snapshot('a'));history.record(snapshot('b'));history.saved(snapshot('b'));
 assert.equal(history.dirty(snapshot('b')),false);assert.equal(history.dirty(history.undo()!),true);
 assert.equal(history.dirty(history.redo()!),false);
});
test('retains 100 operations and does not mutate snapshot data',()=>{
 const initial=snapshot('0'),history=new PresetHistory(initial);
 for(let i=1;i<=120;i++)history.record(snapshot(String(i)));
 let count=0,last='';while(history.canUndo){last=history.undo()!.name;count++;}
 assert.equal(count,100);assert.equal(last,'20');assert.equal(initial.name,'0');
});

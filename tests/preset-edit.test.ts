import test from 'node:test';
import assert from 'node:assert/strict';
import { copyPresetPrompts, deleteUnusedPresetPrompt, deleteDuplicatePresetPrompt, presetToolNameCollisions, patchSPresetFeature, presetDefinitions, presetPromptItems, presetRegexes, writePresetRegexes, writeSPresetSettings, writePresetToolBinding } from '../src/shared/preset/preset-edit.js';
import { spresetSettings } from '../src/shared/preset/spreset.js';
import type { JsonObject } from '../src/shared/core/model.js';
const source: JsonObject = { custom: 'keep', prompts: [{identifier:'a',name:'A',content:'text',spreset_hidden:true,custom:42}], prompt_order:[{character_id:100001,order:[{identifier:'a',enabled:false}]}], extensions:{other:true,SPreset:{ToolBindings:{a:{enabled:true,valid:true,uuid:'old',code:'return {}',form:{keep:true}}},MessageInjections:{a:{enabled:true,custom:true}},other:1}} };
test('removing a duplicate definition preserves the remaining definition, bindings and all references',()=>{
 const data={...source,prompts:[{identifier:'a',content:'first'},{identifier:'a',content:'second'}]};
 const next=deleteDuplicatePresetPrompt(data,0);
 assert.deepEqual(next.prompts,[{identifier:'a',content:'second'}]);assert.deepEqual(next.prompt_order,source.prompt_order);assert.deepEqual(next.extensions,source.extensions);
 assert.throws(()=>deleteDuplicatePresetPrompt(next,0));assert.equal(data.prompts.length,2);
});
test('tool collision notices only include enabled valid tools in the selected order',()=>{
 const data:JsonObject={prompt_order:[{order:[{identifier:'a',enabled:true},{identifier:'b',enabled:true},{identifier:'c',enabled:false}]},{order:[{identifier:'a',enabled:true}]}],extensions:{SPreset:{ToolBindings:{a:{enabled:true,valid:true,resolvedName:'reply'},b:{enabled:true,valid:true,resolvedName:'reply'},c:{enabled:true,valid:true,resolvedName:'other'}}}}};
 assert.deepEqual(presetToolNameCollisions(data,0),['reply']);assert.deepEqual(presetToolNameCollisions(data,1),[]);
});
test('copies definitions and bindings with new identities without rewriting content',()=>{
 const before=structuredClone(source), result=copyPresetPrompts(source,source,[0],{mode:'duplicate',orderIndex:0,afterIdentifier:'a'});
 const id=result.identifiers[0]; assert.notEqual(id,'a');
 const definitions=presetDefinitions(result.data); assert.equal(definitions[1].content,'text'); assert.equal(definitions[1].spreset_hidden,true); assert.equal(definitions[1].custom,42);
 assert.deepEqual((result.data.prompt_order as JsonObject[])[0].order,[{identifier:'a',enabled:false},{identifier:id,enabled:false}]);
 const settings=spresetSettings(result.data)!;
 const binding=(settings.ToolBindings as JsonObject)[id] as JsonObject;
 assert.notEqual(binding.uuid,'old'); assert.deepEqual(binding.form,{keep:true});
 assert.deepEqual((settings.MessageInjections as JsonObject)[id],{enabled:true,custom:true}); assert.deepEqual(source,before);
});
test('updates same identifier while preserving target references and removing stale bindings',()=>{
 const target:JsonObject={prompts:[{identifier:'a',content:'old'}],prompt_order:[{order:[{identifier:'a',enabled:false,custom:7}]},{order:[{identifier:'a',enabled:true}]}],extensions:{SPreset:{ToolBindings:{a:{code:'old'}},MessageInjections:{a:{old:true}},unknown:9}}};
 const incoming:JsonObject={prompts:[{identifier:'a',content:'new'}]};
 const result=copyPresetPrompts(incoming,target,[0],{mode:'update',orderIndex:0});
 assert.deepEqual(result.data.prompt_order,target.prompt_order); assert.equal(presetDefinitions(result.data)[0].content,'new');
 const settings=spresetSettings(result.data)!; assert.deepEqual(settings.ToolBindings,{});assert.deepEqual(settings.MessageInjections,{});assert.equal(settings.unknown,9);
});
test('refuses ambiguous updates and invalid marker copies',()=>{
 assert.throws(()=>copyPresetPrompts(source,{prompts:[{identifier:'a'},{identifier:'a'}]},[0],{mode:'update',orderIndex:null}),/重复|唯一/);
 const marker={prompts:[{identifier:'chatHistory',marker:true}]};
 const copied=copyPresetPrompts(marker,{prompts:[],prompt_order:[{order:[]}]},[0],{mode:'duplicate',orderIndex:0});
 assert.deepEqual(copied.identifiers,['chatHistory']); assert.equal(presetDefinitions(copied.data)[0].marker,true);
 assert.throws(()=>copyPresetPrompts(marker,copied.data,[0],{mode:'duplicate',orderIndex:0}),/占位|标记|已存在/);
});
test('deletes only unused definitions and cleans their keyed bindings',()=>{
 assert.throws(()=>deleteUnusedPresetPrompt(source,0),/引用/);
 const unreferenced={...source,prompt_order:[]};const next=deleteUnusedPresetPrompt(unreferenced,0);
 assert.deepEqual(next.prompts,[]);assert.deepEqual(spresetSettings(next)!.ToolBindings,{});assert.deepEqual(spresetSettings(next)!.MessageInjections,{});
});
test('settings updates synchronize an existing backup without changing prompt metadata',()=>{
 const data:JsonObject={prompts:[{identifier:'SPresetSettings',content:'{}',enabled:false,role:'system',custom:7}],extensions:{other:{keep:1},SPreset:{unknown:{keep:2}}}};
 const next=writeSPresetSettings(data,{unknown:{keep:2},MacroNest:false});
 const backup=presetDefinitions(next)[0];assert.equal(backup.content,JSON.stringify({unknown:{keep:2},MacroNest:false}));assert.equal(backup.custom,7);assert.equal(backup.enabled,false);assert.deepEqual((next.extensions as JsonObject).other,{keep:1});
});
test('regex editor merges by nonempty id and leaves idless rules independent',()=>{
 const data:JsonObject={extensions:{regex_scripts:[{id:'r',replaceString:'native',custom:1},{findRegex:'one'}],SPreset:{RegexBinding:{unknown:true,regexes:[{id:'r',replaceString:'legacy'},{findRegex:'two'}]}}}};
 const rules=presetRegexes(data);assert.equal(rules.length,3);assert.equal(rules[0].replaceString,'native');
 const next=writePresetRegexes(data,rules);assert.deepEqual((next.extensions as JsonObject).regex_scripts,(spresetSettings(next)!.RegexBinding as JsonObject).regexes);assert.equal((spresetSettings(next)!.RegexBinding as JsonObject).unknown,true);
 const ordinary=writePresetRegexes({prompts:[]},[{id:'a',custom:true}]);assert.equal(spresetSettings(ordinary),undefined);assert.equal(((ordinary.extensions as JsonObject).regex_scripts as JsonObject[])[0].custom,true);
});
test('prompt views distinguish hidden definitions from enabled compilation references',()=>{
 const data:JsonObject={prompts:[{identifier:'a',content:'a',spreset_hidden:true},{identifier:'b',content:'unused'},{identifier:'chatHistory',marker:true,role:'assistant'}],prompt_order:[{order:[{identifier:'a',enabled:true},{identifier:'chatHistory',enabled:true}]}]};
 assert.deepEqual(presetPromptItems(data,0,'order',false).map(p=>p.prompt?.identifier),['chatHistory']);
 assert.deepEqual(presetPromptItems(data,0,'order',true).map(p=>p.prompt?.identifier),['a','chatHistory']);
 assert.deepEqual(presetPromptItems(data,0,'unused',false).map(p=>p.prompt?.identifier),['b']);
 assert.deepEqual(presetPromptItems(data,0,'hidden',false).map(p=>p.prompt?.identifier),['a']);
 assert.deepEqual((data.prompt_order as JsonObject[])[0].order,[{identifier:'a',enabled:true},{identifier:'chatHistory',enabled:true}]);
 assert.equal(presetPromptItems(data,0,'order',true,'chatHistory')[0].prompt!.role,'assistant');
});
test('editing nested features preserves unknown fields and synchronizes legacy backup',()=>{
 const data:JsonObject={prompts:[{identifier:'SPresetSettings',content:JSON.stringify({OutputPreprocessing:{enabled:true,custom:1,toolCallFormatter:{enabled:true,script:'old',custom:2}}})}]};
 const next=patchSPresetFeature(data,'OutputPreprocessing',{toolCallFormatter:{script:'new'}});
 assert.deepEqual(spresetSettings(next)!.OutputPreprocessing,{enabled:true,custom:1,toolCallFormatter:{enabled:true,script:'new',custom:2}});
 assert.deepEqual(JSON.parse(String(presetDefinitions(next)[0].content)),spresetSettings(next));
});
test('configuration backups are excluded from prompt views while their raw data remains readable',()=>{
 const settings={FinalRequestProcessing:{enabled:true},unknown:{keep:7}},backup={identifier:'SPresetSettings',name:'SPreset配置',content:JSON.stringify(settings)};
 const data:JsonObject={prompts:[backup,{identifier:'version_info',name:'【勿删】版本信息'},{identifier:'a',name:'A',spreset_hidden:true}],prompt_order:[{order:[{identifier:'a',enabled:true}]}]};
 const before=structuredClone(data);
 for(const showHidden of [false,true]){
  assert.deepEqual(presetPromptItems(data,0,'unused',showHidden).map(item=>item.prompt?.identifier),['version_info']);
  for(const list of ['order','unused','hidden'] as const)assert.deepEqual(presetPromptItems(data,0,list,showHidden,'SPreset'),[]);
 }
 assert.deepEqual(presetPromptItems(data,0,'hidden',true).map(item=>item.prompt?.identifier),['a']);
 const referenced:JsonObject={...data,prompts:[{...backup,spreset_hidden:true},...presetDefinitions(data).slice(1)],prompt_order:[{order:[{identifier:'SPresetSettings',enabled:true},{identifier:'a',enabled:true}]}]};
 assert.deepEqual(presetPromptItems(referenced,0,'order',true).map(item=>item.row?.identifier),['a']);
 assert.deepEqual(presetPromptItems(referenced,0,'hidden',true).map(item=>item.prompt?.identifier),['a']);
 assert.deepEqual(presetPromptItems({...referenced,prompts:[]},0,'order',true).map(item=>item.row?.identifier),['a']);
 assert.deepEqual(presetDefinitions(data)[0],backup);assert.deepEqual(spresetSettings(data),settings);assert.deepEqual(data,before);
});
test('binding edits preserve original form and invalidate stale code validation',()=>{
 const next=writePresetToolBinding(source,'a',{code:'changed'}),binding=(spresetSettings(next)!.ToolBindings as JsonObject).a as JsonObject;
 assert.equal(binding.valid,false);assert.equal(binding.resolvedName,'');assert.equal(binding.editorMode,'code');assert.deepEqual(binding.form,{keep:true});assert.notEqual(binding.uuid,'old');
 assert.deepEqual((spresetSettings(writePresetToolBinding(next,'a',null))!.ToolBindings),{});
});
test('writing idless regex mirrors gives them shared identities to avoid duplicate execution',()=>{
 const next=writePresetRegexes({extensions:{SPreset:{}}},[{findRegex:'/a/g',replaceString:'a!'}]);
 assert.equal(presetRegexes(next).length,1);assert.equal(typeof presetRegexes(next)[0].id,'string');
});
test('batch copies are adjacent to their source references and inherit the selected order state',()=>{
 const data:JsonObject={prompts:[{identifier:'a'},{identifier:'b'}],prompt_order:[{order:[{identifier:'a',enabled:false}]},{order:[{identifier:'a',enabled:true},{identifier:'b',enabled:false}]}]};
 const result=copyPresetPrompts(data,data,[0,1],{mode:'duplicate',orderIndex:1,sourceOrderIndex:1});
 assert.deepEqual((result.data.prompt_order as JsonObject[])[1].order,[{identifier:'a',enabled:true},{identifier:result.identifiers[0],enabled:true},{identifier:'b',enabled:false},{identifier:result.identifiers[1],enabled:false}]);
});
test('configuration backups cannot be copied into sendable prompt definitions',()=>{
 const backup:JsonObject={prompts:[{identifier:'SPresetSettings',content:'{"FinalRequestProcessing":{"enabled":true}}'}],prompt_order:[{order:[]}]};
 assert.throws(()=>copyPresetPrompts(backup,backup,[0],{mode:'duplicate',orderIndex:null}),/配置/);
 assert.throws(()=>copyPresetPrompts(backup,{prompts:[],prompt_order:[{order:[]}]},[0],{mode:'duplicate',orderIndex:0}),/配置/);
});

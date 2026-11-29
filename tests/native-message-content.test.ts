import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { composeNativeContent, composeNativeUserFactory } from '../src/client/chat/native-content-composer.js';

test('native content adapter changes only prose while preserving reasoning and action slots',()=>{
 const Markdown=({text}:{text:string})=>createElement('p',{},text);
 const Rich=({text}:{text:string})=>createElement('section',{'data-rich':true},text);
 const Body=({text}:{text:string})=>createElement('article',{},createElement('details',{},'reasoning'),createElement(Markdown,{text}),createElement('button',{},'actions'));
 const Original=({text}:{text:string})=>createElement(Body,{text});
 const Wrapper=()=>composeNativeContent(Original,{text:'reply'},node=>node.type===Markdown?createElement(Rich,node.props as {text:string}):node);
 const html=renderToStaticMarkup(createElement(Wrapper));
 assert.ok(html.includes('data-rich="true"'));
 assert.ok(html.includes('<details>reasoning</details>'));
 assert.ok(html.includes('<button>actions</button>'));
});
test('canonical user content replaces text at the actual factory boundary and preserves attachments',()=>{
 const nativeFactory=(name:string,input:any)=>createElement('div',{'data-factory':name},input.content.attachments.map((item:string)=>createElement('img',{key:item,src:item})),input.content.text,input.content.extraBlocks);
 const rich=createElement('section',{'data-rich':true},'rendered HTML');
 const factory=composeNativeUserFactory(nativeFactory,rich);
 const html=renderToStaticMarkup(factory('conversation.chat.user.content',{content:{text:'native',attachments:['attachment.png'],extraBlocks:['extra'],referenceLabels:[]}}));
 assert.ok(html.includes('data-rich="true"'));assert.ok(html.includes('attachment.png'));assert.ok(html.includes('extra'));assert.ok(!html.includes('>native'));
 const other=renderToStaticMarkup(factory('other',{content:{text:'native',attachments:[],extraBlocks:[]}}));assert.ok(other.includes('native'));
});

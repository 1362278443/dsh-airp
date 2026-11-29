import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { splitMessageContent } from '../src/client/chat/message-parts.js';
import { renderMessageHtml } from '../src/client/chat/message-html.js';

test('ordered prose and complete HTML documents retain four-backtick and tilde fence boundaries', () => {
 const source = 'Before **bold**\n\n````html\n<!doctype html><html><body><script>const text="```";</script><button>Run</button></body></html>\n````\n\nAfter\n\n~~~html\n<html><body>second</body></html>\n~~~';
 const parts = splitMessageContent(source, false);
 assert.deepEqual(parts.map(part => part.kind), ['markdown','frame','markdown','frame']);
 assert.ok(parts[1].text.includes('const text="```";'));
 assert.ok(!parts[1].text.endsWith('`'));
 assert.ok(parts[2].text.includes('After'));
});
test('ordinary code examples and incomplete streaming HTML remain text without execution', () => {
 assert.equal(splitMessageContent('```js\nconst example = "<html><body>demo</body></html>";\n```', false)[0].kind, 'markdown');
 assert.equal(splitMessageContent('```html\n<div>example</div>\n```', false)[0].kind, 'markdown');
 assert.ok(splitMessageContent('```html\n<html><body><script>run()', true).every(part => part.kind !== 'frame'));
 assert.equal(splitMessageContent('<html><body><button>Ready</button></body></html>',false)[0].kind,'frame');
});
test('HTML fragments preserve Markdown, details and CSS while removing host script/attribute execution', () => {
 const dom = new JSDOM();
 const result = renderMessageHtml('**bold**\n\n<style>.panel{color:red}</style>\n<div class="panel" onclick="bad()"><details><summary>Open</summary>body</details><script>bad()</script><img src="https://example.com/a.png" onerror="bad()"><a href="javascript:bad()">link</a></div>',dom.window as unknown as Window);
 assert.ok(result.includes('<strong>bold</strong>'));
 assert.ok(result.includes('<style>.panel{color:red}</style>'));
 assert.ok(result.includes('<details>'));
 assert.ok(!result.includes('<script'));
 assert.ok(!result.includes('onclick'));
 assert.ok(!result.includes('onerror'));
 assert.ok(!result.includes('javascript:'));
});
test('inline raw markup selects a rich fragment and regular Markdown remains native', () => {
 assert.equal(splitMessageContent('Text <span style="color:red">red</span> after',false)[0].kind,'html');
 assert.equal(splitMessageContent('Text `"<span>"` after',false)[0].kind,'markdown');
 assert.equal(splitMessageContent('Text **bold** after',false)[0].kind,'markdown');
});
test('root CSS targets the message host without changing classes, attributes or keyframes', () => {
 const dom=new JSDOM();
 const html=renderMessageHtml('<style>:root{--accent:red}html body .panel{color:var(--accent)}.body,[data-name="html"]{display:block}@keyframes pulse{from{opacity:0}to{opacity:1}}</style><div class="panel body">body</div>',dom.window as unknown as Window);
 assert.ok(html.includes(':host{--accent:red}'));
 assert.ok(html.includes(':host .panel'));
 assert.ok(!html.includes(':host :host'));
 assert.ok(html.includes('.body'));
 assert.ok(html.includes('[data-name="html"]'));
 assert.ok(html.includes('@keyframes pulse'));
});
test('adjacent raw CSS/script/HTML fragments share one frame, and unlabeled document fences render',()=>{
 const parts=splitMessageContent('<style>.x{color:red}</style>\n\n<script>document.querySelector(".x").textContent="done"</script>\n\n<div class="x">ready</div>',false);
 assert.equal(parts.length,1);assert.equal(parts[0].kind,'frame');assert.ok(parts[0].text.includes('<style>'));assert.ok(parts[0].text.includes('<div'));
 assert.equal(splitMessageContent('```\n<html><body>page</body></html>\n```',false)[0].kind,'frame');
});
test('blank lines inside raw documents retain a single page with its head scripts and body',()=>{
 const document='<html>\n<head><script>window.x=1</script></head>\n\n<body><div>body</div></body></html>';
 const parts=splitMessageContent('Before\n\n'+document+'\n\nAfter');
 assert.deepEqual(parts.map(part=>part.kind),['markdown','frame','markdown']);
 assert.equal(parts[1].text.trim(),document);
});

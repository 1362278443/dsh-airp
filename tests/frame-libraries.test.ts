import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { JSDOM } from 'jsdom';

test('bundled Zod exposes its module namespace and the z.z classes used by schema helpers',()=>{
 const code=buildSync({entryPoints:[fileURLToPath(new URL('../src/client/chat/frame-libraries.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife'}).outputFiles[0].text;
 const dom=new JSDOM('',{runScripts:'dangerously'}),frame=dom.window as any;
 frame.eval(code);
 const schema=frame.z.object({score:frame.z.coerce.number().prefault(0)});
 assert.ok(schema instanceof frame.z.z.ZodObject);
 assert.equal(schema.parse({}).score,0);assert.equal(schema.parse({score:'7'}).score,7);
 assert.equal(frame.z,frame.zod);assert.equal(typeof frame.$,'function');assert.equal(frame._.clamp(120,0,100),100);
 dom.window.close();
});

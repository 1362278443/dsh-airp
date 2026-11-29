import test from 'node:test';
import assert from 'node:assert/strict';
import { generate } from '../src/client/core/api.js';
const id='00000000-0000-4000-8000-000000000001';
const request={sessionId:id,expectedRevision:1,requestId:id,action:'normal' as const,input:'港口',view:{isMobile:false,firstDisplayedMessageId:null,inputText:'港口'}};
test('SSE preserves Chinese UTF8 and multiple frames across every byte boundary',async()=>{
 const old=globalThis.fetch;
 const text=`data: ${JSON.stringify({type:'delta',attemptId:id,text:'港口蓝色'})}\n\ndata: ${JSON.stringify({type:'cancelled',attemptId:id,revision:2})}\n\n`;
 const bytes=new TextEncoder().encode(text);
 globalThis.fetch=async()=>new Response(new ReadableStream({start(controller){for(const byte of bytes)controller.enqueue(Uint8Array.of(byte));controller.close();}}),{headers:{'Content-Type':'text/event-stream'}});
 try{const events:unknown[]=[];await generate(request,new AbortController().signal,event=>events.push(event));assert.deepEqual(events,[{type:'delta',attemptId:id,text:'港口蓝色'},{type:'cancelled',attemptId:id,revision:2}]);}finally{globalThis.fetch=old;}
});
test('EOF without a terminal frame is a disconnected attempt, never success',async()=>{
 const old=globalThis.fetch;
 globalThis.fetch=async()=>new Response(`data: ${JSON.stringify({type:'delta',attemptId:id,text:'partial'})}\n\n`,{headers:{'Content-Type':'text/event-stream'}});
 try{await assert.rejects(generate(request,new AbortController().signal,()=>{}),/连接已中断/);}finally{globalThis.fetch=old;}
});

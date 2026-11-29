import { randomUUID } from 'node:crypto';
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import { SessionSeq } from '@deepseek-ai/dsh-session';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import type { GenerationAction, NativeAttemptLink } from '../../src/shared/core/model.js';
import { defaultView } from '../../src/host/runtime/sessions.js';
import { nativeGeneration } from './native-generation.js';

/** Real preparation/storage/body pipeline; no second loop implementation. */
export async function settlementFixture(action: GenerationAction = 'normal') {
  const f = await nativeGeneration(async function* () { throw Error('settlement must never request a model'); });
  const sessionId = f.view.session.id;
  const priorId = randomUUID(), priorCandidateId = randomUUID();
  f.storage.insertMessage(sessionId, { id: priorId, sessionId, position: 0, revision: 1, role: 'assistant', speaker: 'Mira', candidates: [{ id: priorCandidateId, text: 'prior', stateAfter: { values: { affinity: 20, nullable: null } }, worldInfoTiming: {}, source: 'model', createdAt: 1 }], selectedCandidateId: priorCandidateId });
  const user = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Begin' }] });
  const native: NativeAttemptLink = { inputMessageId: user.id, inputMessage: JSON.parse(JSON.stringify(user)), markerMessageId: randomUUID(), turn: 1, step: 1, attemptId: randomUUID(), assistantMessageId: null, settlementSeq: null, eventType: null, forwarded: false, request: null, canonicalMessageId: null, canonicalVariantId: null };
  const abort = new AbortController();
  const run = await f.generation.prepare({ sessionId, expectedRevision: f.storage.getSession(sessionId).revision, requestId: randomUUID(), action, ...(action === 'normal' ? { input: 'Begin' } : {}), view: defaultView() }, native, async () => {}, abort.signal, () => abort.abort());
  f.generation.forward(run, { provider: 'fixture', model: 'native-model', maxTokens: 700, temperature: run.call.config.temperature, messages: [], tools: [] });
  const event = (text = ''): SessionEvent<'assistant/message'> => ({ type: 'assistant/message', seq: SessionSeq(10), time: 1, surfaceOp: 'append', data: { turn: 1, step: 1, message: createAssistantMessage({ source: { provider: 'fixture', model: 'native-model' }, content: text ? [{ type: 'text', text }] : [] }), stream: [{ type: 'chunk', time: 1, chunk: { type: 'finish', reason: { kind: 'stop' } } }] } });
  const release = async () => { run.release(); await run.done; };
  return { ...f, run, abort, priorId, priorCandidateId, event, release, close: async () => { await release(); await f.close(); } };
}

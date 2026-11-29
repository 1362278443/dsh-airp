import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ToolCallId } from '@deepseek-ai/dsh-llm';
import type { StreamChunk } from '@deepseek-ai/dsh-llm';
import { selectedCandidate } from '../src/shared/core/message.js';
import { nativeGeneration } from './helpers/native-generation.js';
import { CompatRunner } from '../src/host/runtime/compat-runner.js';
import type { CompatOperation } from '../src/shared/core/compat.js';
import type { EvaluationStamp } from '../src/shared/core/model.js';

async function* tool(index: number, name: string, args: object, text?: string): AsyncIterable<StreamChunk> {
  if (text) yield { type: 'block-end', index: 0, block: { type: 'text', text } };
  yield { type: 'block-end', index: text ? 1 : 0, block: { type: 'tool-call', id: ToolCallId(`call-${index}`), name, arguments: JSON.stringify(args) } };
  yield { type: 'finish', reason: { kind: 'tool-calls' } };
}

test('native loop executes get → update → get → finish in one AIRP attempt and candidate', async () => {
  const f = await nativeGeneration((_request, index) => {
    if (index === 1) return tool(index, 'get_variables', { paths: ['affinity', 'missing', 'nullable'] });
    if (index === 2) return tool(index, 'update_variables', { operations: [{ op: 'add', path: 'affinity', value: 5 }] });
    if (index === 3) return tool(index, 'get_variables', { paths: ['affinity'], includeSchema: true });
    return tool(index, 'finish_turn', {}, 'The affinity settles at 25.');
  });
  try {
    let beforeFinish: { messages: number; status: string } | undefined;
    f.ctx.on('tools/result', (exec) => {
      if (exec.name === 'finish_turn') beforeFinish = { messages: f.storage.getMessagesForPrompt(f.view.session.id).length, status: f.storage.listAttempts(f.view.session.id)[0].status };
    });
    const requestId = randomUUID();
    await f.bridge.submit({ sessionId: f.view.session.id, requestId, expectedRevision: f.view.session.revision, action: 'normal', input: 'Begin', view: { isMobile: false, firstDisplayedMessageId: null, inputText: 'Begin' } }, async () => {}, new AbortController().signal);
    const events = f.agent.session.snapshotEvents();
    const results = events.filter(event => event.type === 'tool/result').map(event => JSON.parse((event.data.message.content[0] as { text: string }).text));
    assert.deepEqual(results[0], { entries: [{ path: 'affinity', found: true, value: 20 }, { path: 'missing', found: false }, { path: 'nullable', found: true, value: null }] });
    assert.deepEqual(results[1], { succeeded: [{ index: 0, path: 'affinity', value: 25 }], failed: [] });
    assert.deepEqual(results[2], { entries: [{ path: 'affinity', found: true, value: 25, schema: { type: 'number' } }] });
    assert.deepEqual(results[3], {});
    assert.equal(f.requests.length, 4);
    assert.ok(f.requests.every(request => !request.tools?.some(tool => tool.name === 'host_shell')));
    assert.equal(f.requests[1].messages.some(message => message.role === 'tool'), true);
    assert.equal(f.requests[1].messages.filter(message => message.role === 'system').length, 1);
    assert.equal(f.requests[2].messages.some(message => message.role === 'assistant' && message.content.some(block => block.type === 'tool-call' && block.name === 'update_variables')), true);
    const attempts = f.storage.listAttempts(f.view.session.id);
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].status, 'completed', attempts[0].error?.message);
    assert.equal(attempts[0].variableSuccessCount, 1);
    const messages = f.storage.getMessagesForPrompt(f.view.session.id);
    assert.equal(messages.length, 2);
    assert.equal(messages[1].role, 'assistant');
    if (messages[1].role === 'assistant') {
      assert.equal(messages[1].candidates.length, 1);
      assert.equal(selectedCandidate(messages[1]).stateAfter.values.affinity, 25);
    }
    assert.equal(events.filter(event => event.type === 'turn/end').length, 1);
    const marker = events.filter(event => event.type === 'user/message' && event.data.source.kind === 'dsh-airp-projection').flatMap(event => event.data.content.filter(block => block.type === 'text').map(block => JSON.parse(block.text))).findLast(marker => marker.role === 'assistant' && !marker.deleted && marker.status === 'settled');
    assert.equal(marker.nativeMessageIds.length, 4);
    assert.deepEqual(beforeFinish, { messages: 1, status: 'running' });
    for (const name of ['get_variables', 'update_variables', 'finish_turn']) assert.equal(Object.hasOwn(f.ctx.tools.get(name, f.agent)!, 'isConcurrencySafe'), false);
  } finally { await f.close(); }
});

test('cancellation of the second update item preserves the durable first item and canonical run', async () => {
  class CancelSecond extends CompatRunner {
    items = 0;
    cancel = () => {};
    override async run<T>(op: CompatOperation, input: unknown, stamp: EvaluationStamp, signal?: AbortSignal): Promise<T> {
      if (op === 'variables' && (input as { action: string }).action === 'item' && ++this.items === 2) this.cancel();
      return super.run<T>(op, input, stamp, signal);
    }
  }
  const runner = new CancelSecond();
  const f = await nativeGeneration((_request, index) => tool(index, 'update_variables', { operations: [{ op: 'add', path: 'affinity', value: 5 }, { op: 'add', path: 'affinity', value: 10 }] }), runner);
  runner.cancel = () => f.agent.cancel({ kind: 'user' });
  try {
    let acknowledgedValue: unknown;
    f.ctx.on('tools/result', () => { acknowledgedValue = f.storage.listAttempts(f.view.session.id)[0].workingState.values.affinity; });
    await f.bridge.submit({ sessionId: f.view.session.id, requestId: randomUUID(), expectedRevision: f.view.session.revision, action: 'normal', input: 'Begin', view: { isMobile: false, firstDisplayedMessageId: null, inputText: 'Begin' } }, async () => {}, new AbortController().signal);
    const attempt = f.storage.listAttempts(f.view.session.id)[0];
    assert.equal(attempt.status, 'cancelled');
    assert.equal(attempt.workingState.values.affinity, 25);
    assert.equal(attempt.variableSuccessCount, 1);
    assert.equal(acknowledgedValue, 25);
    assert.equal(f.requests.length, 1);
  } finally { await f.close(); }
});

test('native automatic no-tool termination needs no finish tool', async () => {
  const f = await nativeGeneration(async function* () {
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Automatic ending.' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
  try {
    await f.bridge.submit({ sessionId: f.view.session.id, requestId: randomUUID(), expectedRevision: f.view.session.revision, action: 'normal', input: 'Begin', view: { isMobile: false, firstDisplayedMessageId: null, inputText: 'Begin' } }, async () => {}, new AbortController().signal);
    assert.equal(f.requests.length, 1);
    assert.equal(f.storage.listAttempts(f.view.session.id)[0].status, 'completed');
    assert.equal(f.agent.session.snapshotEvents().some(event => event.type === 'tool/call'), false);
  } finally { await f.close(); }
});

test('native query defaults to a root entry without schema and update failures stay receipts', async () => {
  const f = await nativeGeneration((_request, index) => {
    if (index === 1) return tool(index, 'get_variables', {});
    if (index === 2) return tool(index, 'update_variables', { operations: [{ op: 'add', path: 'affinity', value: 5 }, { op: 'add', path: 'missing', value: 1 }] });
    if (index === 3) return tool(index, 'get_variables', { paths: [], includeSchema: false });
    return tool(index, 'finish_turn', {}, 'Saved prefix.');
  });
  try {
    await f.bridge.submit({ sessionId: f.view.session.id, requestId: randomUUID(), expectedRevision: f.view.session.revision, action: 'normal', input: 'Begin', view: { isMobile: false, firstDisplayedMessageId: null, inputText: 'Begin' } }, async () => {}, new AbortController().signal);
    const results = f.agent.session.snapshotEvents().filter(event => event.type === 'tool/result').map(event => JSON.parse((event.data.message.content[0] as { text: string }).text));
    assert.deepEqual(results[0], { entries: [{ path: '', found: true, value: { affinity: 20, nullable: null } }] });
    assert.deepEqual(Object.keys(results[1]), ['succeeded', 'failed']);
    assert.deepEqual(results[1].succeeded, [{ index: 0, path: 'affinity', value: 25 }]);
    assert.equal(results[1].failed[0].index, 1);
    assert.equal(results[1].failed[0].path, 'missing');
    assert.equal(results[1].failed[0].code, 'operation');
    assert.deepEqual(results[2], { entries: [] });
    const expired = await f.ctx.tools.execute({ calls: [{ type: 'tool-call', id: ToolCallId('expired'), name: 'get_variables', arguments: '{}' }], agent: f.agent, signal: new AbortController().signal });
    assert.equal(expired.results[0].result.isError, true);
  } finally { await f.close(); }
});

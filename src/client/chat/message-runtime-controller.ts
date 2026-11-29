import type { Controller } from '../core/controller.js';
import { observeVariableWrites, rpc } from '../core/api.js';
import type { FrameIdentity, FrameRequest } from './frame-runtime.js';
import type { JsonObject, JsonValue } from '../../shared/core/model.js';
import {
  sameVariableRevision,
  validateVariableQuery,
  validateVariableReplaceRequest,
  validateVariableUpdateRequest,
} from '../../shared/variables/variables.js';
import type { VariableStateDelta, VariableWrite, VariableWriteResult } from '../../shared/variables/variables.js';
import { applyVariableStatePatch, diffVariableState } from '../../shared/variables/variable-runtime.js';
import {
  applyRuntimeVariableDelta,
  confirmRuntimeVariableWrite,
  isRuntimeResultQuery,
  runtimeVariableRead,
} from '../../shared/core/message-runtime.js';
import type { RuntimeResourceVariableWrite, RuntimeSnapshot } from '../../shared/core/message-runtime.js';

export function sameHistory(a: RuntimeSnapshot, b: RuntimeSnapshot): boolean {
  if (a.sessionId !== b.sessionId || a.messages.length !== b.messages.length) return false;
  if (a.messages === b.messages) return true;
  return a.messages.every((message, index) => {
    const next = b.messages[index];
    const { revision: _revision, variables: _values, mvu: _mvu, candidates, ...body } = message;
    const {
      revision: _nextRevision,
      variables: _nextValues,
      mvu: _nextMvu,
      candidates: nextCandidates,
      ...nextBody
    } = next;
    if (JSON.stringify(body) !== JSON.stringify(nextBody) || candidates.length !== nextCandidates.length) return false;
    return candidates.every((candidate, index) => {
      const { stateAfter: _state, ...metadata } = candidate,
        { stateAfter: _nextState, ...nextMetadata } = nextCandidates[index];
      return JSON.stringify(metadata) === JSON.stringify(nextMetadata);
    });
  });
}
export function variableChanges(before: RuntimeSnapshot, after: RuntimeSnapshot): VariableStateDelta[] {
  const changes: VariableStateDelta[] = [];
  if (before.globalsRevision !== after.globalsRevision)
    changes.push({
      kind: 'delta',
      source: { type: 'global' },
      baseRevision: { type: 'global', revision: before.globalsRevision },
      revision: { type: 'global', revision: after.globalsRevision },
      patches: diffVariableState({ values: before.globals }, { values: after.globals }),
    });
  let baseRevision = before.revision;
  for (const message of after.messages) {
    let messageRevision = before.messages.find(item => item.id === message.id)?.revision;
    for (const candidate of message.candidates) {
      const source = { type: 'message' as const, messageId: message.id, candidateId: candidate.id },
        old = runtimeVariableRead(before, source);
      if (!old) continue;
      const patches = diffVariableState(old, candidate.stateAfter);
      if (!patches.length && (messageRevision === message.revision || candidate.id !== message.activeCandidateId))
        continue;
      changes.push({
        kind: 'delta',
        source,
        baseRevision: { type: 'session', sessionRevision: baseRevision, messageRevision, source },
        revision: { type: 'session', sessionRevision: after.revision, messageRevision: message.revision, source },
        patches,
      });
      baseRevision = after.revision;
      messageRevision = message.revision;
    }
  }
  return changes;
}
const frameHistory = new WeakMap<Controller, { source: RuntimeSnapshot; request: Promise<RuntimeSnapshot> }>();
async function readFrameHistory(sessionId: string, expectedRevision: number, recent?: RuntimeSnapshot): Promise<RuntimeSnapshot> {
  let snapshot: RuntimeSnapshot;
  let historyBefore: number | undefined;
  if (recent) {
    let start = recent.messages.length - 1;
    while (start > 0 && recent.messages[start - 1].message_id + 1 === recent.messages[start].message_id) start--;
    snapshot = start > 0 ? { ...recent, messages: recent.messages.slice(start) } : recent;
    historyBefore = snapshot.messages[0]?.message_id || undefined;
  } else {
    const head = await rpc('messageRuntime', { sessionId, expectedRevision, method: 'getSnapshot', args: { paged: true } });
    if (!head.snapshot) throw new Error('缺少页面历史');
    snapshot = head.snapshot;
    historyBefore = head.historyBefore;
  }
  const pages = [snapshot.messages];
  let beforePosition = historyBefore;
  while (beforePosition !== undefined) {
    const older = await rpc('getRuntimeHistoryPage', { sessionId, expectedRevision: snapshot.revision, beforePosition });
    if (older.historyBefore !== undefined && older.historyBefore >= beforePosition) throw new Error('页面历史游标未前进');
    pages.push(older.messages);
    beforePosition = older.historyBefore;
  }
  return pages.length === 1 ? snapshot : { ...snapshot, messages: pages.reverse().flat() };
}
/** Complete history is owned separately from the controller's loaded message window. */
export function getFrameHistory(controller: Controller, source: RuntimeSnapshot): Promise<RuntimeSnapshot> {
  let cached = frameHistory.get(controller);
  if (!cached || cached.source !== source) {
    const previous = cached;
    const current = controller.snapshot().current;
    const recent = current?.runtime === source && typeof current.hasMore === 'boolean' ? source : undefined;
    const complete = recent && !current?.hasMore && source.messages.every((entry, index) => entry.message_id === index);
    const read = () => readFrameHistory(source.sessionId, source.revision, recent);
    const request =
      complete ? Promise.resolve(source) : previous &&
      sameHistory(previous.source, source) &&
      (recent !== undefined || previous.source.revision !== source.revision || previous.source.globalsRevision !== source.globalsRevision)
        ? previous.request.then(full => {
            const merged = full;
            if (merged.revision !== source.revision || merged.globalsRevision !== source.globalsRevision) return read();
            return {
              ...merged,
              revision: source.revision,
              variables: source.variables,
              mvu: source.mvu,
              variableSource: source.variableSource,
              variableSchema: source.variableSchema,
              resourceVariables: source.resourceVariables,
              globals: source.globals,
              globalsRevision: source.globalsRevision,
              characterData: source.characterData,
              presetData: source.presetData,
              worldbooks: source.worldbooks,
            };
          }, read)
        : read();
    cached = { source, request };
    frameHistory.set(controller, cached);
  }
  return cached.request;
}
async function confirmFrameHistory(
  controller: Controller,
  sessionId: string,
  write: VariableWriteResult,
): Promise<RuntimeSnapshot | undefined> {
  const cached = frameHistory.get(controller);
  if (!cached || cached.source.sessionId !== sessionId) return;
  cached.request = cached.request.then(full => {
    if (write.kind === 'all') return confirmRuntimeVariableWrite(full, write);
    const current = runtimeVariableRead(full, write.source);
    if (current && sameVariableRevision(current.revision, write.revision)) return full;
    const next = applyRuntimeVariableDelta(full, write);
    return (
      next ??
      readFrameHistory(sessionId, write.revision.type === 'session' ? write.revision.sessionRevision : full.revision)
    );
  });
  return cached.request;
}

interface RuntimeHostActions {
  getInput(sessionId: string): string;
  setInput(sessionId: string, text: string): void;
  submit(sessionId: string): void;
  generate(sessionId: string, config: JsonObject): Promise<string>;
}
const actions = new WeakMap<Controller, RuntimeHostActions>();
const listeners = new WeakMap<
  Controller,
  Map<string, { sessionId: string; emit: (event: string, args: JsonValue[]) => void }>
>();
export function configureMessageRuntime(controller: Controller, host: RuntimeHostActions): () => void {
  actions.set(controller, host);
  return () => {
    actions.delete(controller);
    listeners.delete(controller);
    historyWriteListeners.get(controller)?.();
    historyWriteListeners.delete(controller);
  };
}
const historyWriteListeners = new WeakMap<Controller, () => void>();
export function registerFrameEvents(
  controller: Controller,
  identity: FrameIdentity,
  emit: (event: string, args: JsonValue[]) => void,
): () => void {
  let frames = listeners.get(controller);
  if (!frames) {
    frames = new Map();
    listeners.set(controller, frames);
  }
  frames.set(identity.token, { sessionId: identity.sessionId, emit });
  if (!historyWriteListeners.has(controller))
    historyWriteListeners.set(
      controller,
      observeVariableWrites(change => {
        const cached = frameHistory.get(controller);
        if (cached && (change.target.type === 'global' || change.sessionId === cached.source.sessionId))
          void confirmFrameHistory(controller, cached.source.sessionId, change.write).catch(error =>
            controller.notices?.record(
              `变量已确认，页面历史恢复失败：${error instanceof Error ? error.message : String(error)}`,
            ),
          );
      }),
    );
  return () => {
    frames!.delete(identity.token);
    if (!frames!.size) {
      historyWriteListeners.get(controller)?.();
      historyWriteListeners.delete(controller);
    }
  };
}
function emitFrameEvent(
  controller: Controller,
  sessionId: string,
  event: string,
  args: JsonValue[],
  except?: string,
): void {
  for (const [token, frame] of listeners.get(controller) ?? [])
    if (frame.sessionId === sessionId && token !== except) frame.emit(event, args);
}
export async function handleFrameRequest(
  controller: Controller,
  identity: FrameIdentity,
  request: FrameRequest,
): Promise<{ snapshot?: RuntimeSnapshot; result?: JsonValue }> {
  const current = controller.snapshot().current;
  if (!current?.runtime || current.session.id !== identity.sessionId) throw new Error('页面对应的聊天已关闭');
  if (request.token !== identity.token) throw new Error('页面身份已失效');
  if (
    !(identity.messageId === 'status-bar' && current.runtime.messages.length === 0) &&
    !current.runtime.messages.some(
      message =>
        message.id === identity.messageId &&
        (message.role === 'user' ? message.id : message.activeCandidateId) === identity.candidateId,
    )
  )
    throw new Error('页面对应的候选已切换');
  if (
    request.method === 'variables.get' ||
    request.method === 'variables.update' ||
    request.method === 'variables.replace'
  ) {
    const args = request.args;
    const result =
      request.method === 'variables.get'
        ? await rpc('variables.get', { ...validateVariableQuery(args), sessionId: identity.sessionId })
        : request.method === 'variables.update'
          ? await rpc('variables.update', { ...validateVariableUpdateRequest(args), sessionId: identity.sessionId })
          : await rpc('variables.replace', { ...validateVariableReplaceRequest(args), sessionId: identity.sessionId });
    if (request.method === 'variables.get') return { result: result as unknown as JsonValue };
    const write = result as VariableWriteResult;
    for (const warning of write.warnings ?? []) controller.notices?.record(warning);
    let confirmedHistory: RuntimeSnapshot | undefined;
    try {
      confirmedHistory = await confirmFrameHistory(controller, identity.sessionId, write);
    } catch (error) {
      controller.notices?.record(
        `变量已确认，页面历史恢复失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const latest = controller.snapshot().current;
    try {
      if (latest?.session.id === identity.sessionId && latest.runtime) {
        let confirmed: VariableWrite;
        const base = runtimeVariableRead(latest.runtime, write.source);
        const historical = confirmedHistory && runtimeVariableRead(confirmedHistory, write.source);
        if (write.kind === 'all') confirmed = write;
        else if (base && sameVariableRevision(base.revision, write.baseRevision)) {
          const { values: _values, mvu: _mvu, ...envelope } = base;
          confirmed = {
            ...envelope,
            ...applyVariableStatePatch(base, write.patches),
            revision: write.revision,
            succeeded: write.succeeded,
            failed: write.failed,
          };
        } else if (historical && sameVariableRevision(historical.revision, write.revision))
          confirmed = { ...historical, succeeded: write.succeeded, failed: write.failed };
        else {
          const recovered = await rpc('variables.get', {
            sessionId: identity.sessionId,
            target: write.source.type === 'initialization' ? { type: 'session' } : write.source,
          });
          if (recovered.kind !== 'all') throw new Error('无效的变量快照');
          confirmed = { ...recovered, succeeded: write.succeeded, failed: write.failed };
        }
        const active = controller.snapshot().current;
        if (active?.session.id === identity.sessionId && active.runtime) {
          const runtime = confirmRuntimeVariableWrite(active.runtime, confirmed);
          const next = {
            ...active,
            session: { ...active.session, revision: runtime.revision },
            runtime,
            variables: runtime.variables,
            globals: runtime.globals,
            globalsRevision: runtime.globalsRevision,
            messages: active.messages.map(message => {
              const updated = runtime.messages.find(item => item.id === message.id);
              return message.role === 'assistant' && updated
                ? { ...message, revision: updated.revision, candidates: updated.candidates }
                : message;
            }),
          };
          if (runtime.mvu === undefined) delete next.mvu;
          else next.mvu = runtime.mvu;
          controller.update({ current: next });
        }
      }
    } catch (error) {
      controller.notices?.record(
        `变量已确认，页面状态恢复失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (write.kind === 'delta')
      emitFrameEvent(controller, identity.sessionId, 'airp:variables', [write as unknown as JsonValue], identity.token);
    return { result: write as unknown as JsonValue };
  }
  const host = actions.get(controller);
  if (request.method === 'emitEvent') {
    emitFrameEvent(
      controller,
      identity.sessionId,
      String(request.args.event),
      Array.isArray(request.args.args) ? request.args.args : [],
      identity.token,
    );
    return { result: null };
  }
  if (request.method === 'getInput') {
    if (!host) throw new Error('输入框尚未连接');
    return { result: host.getInput(identity.sessionId) };
  }
  if (request.method === 'setInput') {
    if (!host) throw new Error('输入框尚未连接');
    host.setInput(identity.sessionId, String(request.args.text ?? ''));
    return { result: null };
  }
  if (request.method === 'generate') {
    if (!host) throw new Error('生成接口尚未连接');
    const config = { ...(request.args.config as JsonObject) };
    if (typeof config.user_input !== 'string' && typeof config.prompt !== 'string')
      config.user_input = host.getInput(identity.sessionId);
    emitFrameEvent(controller, identity.sessionId, 'generation_started', []);
    try {
      const result = await host.generate(identity.sessionId, config);
      return { result };
    } finally {
      emitFrameEvent(controller, identity.sessionId, 'generation_ended', []);
    }
  }
  if (request.method === 'executeSlash') {
    if (!host) throw new Error('输入框尚未连接');
    const command = String(request.args.command ?? '').trim();
    if (command === '/trigger') host.submit(identity.sessionId);
    else if (command.startsWith('/send ')) host.setInput(identity.sessionId, command.slice(6));
    else throw new Error(`暂不支持的斜杠命令：${command}`);
    return { result: null };
  }
  const resultQuery = isRuntimeResultQuery(request.method);
  const response = await rpc('messageRuntime', {
    sessionId: identity.sessionId,
    expectedRevision: request.revision,
    method: request.method,
    args: request.args,
    ...(resultQuery ? { responseMode: 'result' } : {}),
  });
  if (request.method === 'replaceResourceVariables')
    for (const warning of (response.result as unknown as RuntimeResourceVariableWrite).warnings ?? [])
      controller.notices?.record(warning);
  if (!resultQuery && !request.method.startsWith('get') && controller.snapshot().current?.session.id === identity.sessionId)
    await controller.select(identity.sessionId, false);
  return response;
}

import { API_PATHS, validateGenerationEvent } from '../../shared/core/protocol.js';
import type {
  ApiResponse,
  GenerateRequest,
  GenerationEvent,
  ImportRequest,
  ImportResult,
  RpcOperations,
  RpcOperation,
  SessionView,
} from '../../shared/core/protocol.js';
import type { ApiError, JsonObject } from '../../shared/core/model.js';
import type {
  VariableFullRead,
  VariableOperation,
  VariableQuery,
  VariableRead,
  VariableRevision,
  VariableSource,
  VariableWrite,
  VariableWriteResult,
  VariableNotification,
} from '../../shared/variables/variables.js';
import { sameVariableRevision, sameVariableSource } from '../../shared/variables/variables.js';
import { applyVariableStatePatch } from '../../shared/variables/variable-runtime.js';
export interface VariableSnapshotController {
  snapshot(): { current: SessionView | null };
  subscribe(listener: () => void): () => void;
  notices?: { record(reason: string): void; notify(text: string, reason?: unknown, reload?: boolean): void };
}
export type BrowserVariableQuery = VariableQuery & { sessionId?: string };
type VariableRefresh = BrowserVariableQuery & { write: VariableWriteResult; warnings?: string[] };
const variableRefreshListeners = new Set<(query: VariableRefresh) => void>();
export function observeVariableWrites(listener: (change: VariableRefresh) => void): () => void {
  variableRefreshListeners.add(listener);
  return () => {
    variableRefreshListeners.delete(listener);
  };
}
const variableReads = new Map<string, VariableFullRead>();
const readKey = (sessionId: string | undefined, source: VariableSource) => JSON.stringify([sessionId, source]);
/** Evicted bases recover through the existing complete-read path; subscriptions own their live state. */
function rememberVariableRead(key: string, read: VariableFullRead): void {
  variableReads.delete(key);
  variableReads.set(key, structuredClone(read));
  while (variableReads.size > 16) variableReads.delete(variableReads.keys().next().value!);
}
export async function getVariables(query: BrowserVariableQuery, signal?: AbortSignal): Promise<VariableRead> {
  const read = await rpc('variables.get', query, signal);
  if (read.kind === 'all') rememberVariableRead(readKey(query.sessionId, read.source), read);
  return read;
}
export async function updateVariables(
  query: BrowserVariableQuery,
  operations: VariableOperation[],
  expectedRevision?: VariableRevision,
  signal?: AbortSignal,
): Promise<VariableWrite> {
  const revision =
    expectedRevision ?? (await getVariables({ sessionId: query.sessionId, target: query.target }, signal)).revision;
  return reconstructVariableWrite(
    query,
    await rpc(
      'variables.update',
      {
        sessionId: query.sessionId,
        target: query.target,
        operations,
        expectedRevision: revision,
        responseMode: 'delta',
      },
      signal,
    ),
    signal,
  );
}
export async function replaceVariables(
  query: BrowserVariableQuery,
  values: JsonObject,
  expectedRevision?: VariableRevision,
  signal?: AbortSignal,
): Promise<VariableWrite> {
  const revision =
    expectedRevision ?? (await getVariables({ sessionId: query.sessionId, target: query.target }, signal)).revision;
  return reconstructVariableWrite(
    query,
    await rpc(
      'variables.replace',
      { sessionId: query.sessionId, target: query.target, values, expectedRevision: revision, responseMode: 'delta' },
      signal,
    ),
    signal,
  );
}
async function reconstructVariableWrite(
  query: BrowserVariableQuery,
  result: VariableWriteResult,
  signal?: AbortSignal,
): Promise<VariableWrite> {
  if (result.kind === 'all') {
    rememberVariableRead(readKey(query.sessionId, result.source), result);
    return result;
  }
  const read = variableReads.get(readKey(query.sessionId, result.source));
  let state: VariableFullRead;
  if (read && sameVariableRevision(read.revision, result.baseRevision)) {
    const { values: _values, mvu: _mvu, ...envelope } = read;
    state = { ...envelope, ...applyVariableStatePatch(read, result.patches), revision: result.revision };
  } else {
    const recovered = await getVariables(
      {
        sessionId: query.sessionId,
        target: result.source.type === 'initialization' ? { type: 'session' } : result.source,
      },
      signal,
    );
    if (recovered.kind !== 'all') throw new Error('Expected complete variable snapshot');
    state = recovered;
  }
  rememberVariableRead(readKey(query.sessionId, result.source), state);
  return structuredClone({
    ...state,
    succeeded: result.succeeded,
    failed: result.failed,
    ...(result.warnings ? { warnings: result.warnings } : {}),
  });
}
/** Uses controller snapshots and committed RPC refreshes, including globals without an open session. */
export function subscribeVariables(
  controller: VariableSnapshotController,
  query: BrowserVariableQuery,
  listener: (event: VariableNotification) => void,
): () => void {
  let active = true,
    sequence = 0,
    previous = '',
    confirmed: VariableFullRead | undefined;
  const abort = new AbortController();
  const refresh = (committed = false) => {
    const view = controller.snapshot().current;
    const stamp = `${view?.session.id}:${view?.session.revision}:${view?.globalsRevision}`;
    if (!committed && stamp === previous) return;
    previous = stamp;
    const request = ++sequence;
    void getVariables(query, abort.signal)
      .then(snapshot => {
        if (active && request === sequence) {
          if (snapshot.kind === 'all') confirmed = structuredClone(snapshot);
          listener({ type: 'snapshot', snapshot });
        }
      })
      .catch(error => {
        if (
          active &&
          request === sequence &&
          error instanceof ApiFailure &&
          error.detail.code === 'not-found' &&
          query.target.type === 'message'
        ) {
          listener({ type: 'unavailable', source: query.target });
          unsubscribe();
        }
      });
  };
  const committed = (changed: VariableRefresh) => {
    if (
      query.target.type === 'global'
        ? changed.target.type === 'global'
        : changed.target.type !== 'global' && changed.sessionId === query.sessionId
    ) {
      for (const warning of changed.warnings ?? []) controller.notices?.record(warning);
      if (changed.warnings?.length) controller.notices?.notify('变量已保存，页面显示未能刷新。', undefined, true);
      const write = changed.write;
      if (
        query.paths === undefined &&
        confirmed?.revision.type === 'session' &&
        write.kind === 'delta' &&
        write.baseRevision.type === 'session' &&
        write.revision.type === 'session' &&
        !sameVariableSource(confirmed.source, write.source) &&
        confirmed.revision.sessionRevision === write.baseRevision.sessionRevision
      ) {
        const source = confirmed.source,
          revision = {
            ...confirmed.revision,
            sessionRevision: write.revision.sessionRevision,
            ...(source.type === 'message' &&
            write.source.type === 'message' &&
            source.messageId === write.source.messageId
              ? { messageRevision: write.revision.messageRevision }
              : {}),
          };
        const delta = { kind: 'delta' as const, source, baseRevision: confirmed.revision, revision, patches: [] };
        confirmed = { ...confirmed, revision };
        ++sequence;
        listener({ type: 'delta', delta: structuredClone(delta) });
        return;
      }
      if (query.paths === undefined && confirmed && sameVariableSource(confirmed.source, write.source)) {
        const delta = write.kind === 'delta' ? write : write.delta;
        if (delta && sameVariableRevision(confirmed.revision, delta.baseRevision)) {
          const { values: _values, mvu: _mvu, ...envelope } = confirmed;
          confirmed = { ...envelope, ...applyVariableStatePatch(confirmed, delta.patches), revision: delta.revision };
          ++sequence;
          listener({ type: 'delta', delta: structuredClone(delta) });
          return;
        }
        if (write.kind === 'all') {
          confirmed = structuredClone(write);
          ++sequence;
          listener({ type: 'snapshot', snapshot: structuredClone(write) });
          return;
        }
      }
      refresh(true);
    }
  };
  const stop = controller.subscribe(() => refresh());
  variableRefreshListeners.add(committed);
  const unsubscribe = () => {
    active = false;
    abort.abort();
    stop();
    variableRefreshListeners.delete(committed);
  };
  refresh();
  return unsubscribe;
}
export class ApiFailure extends Error {
  constructor(readonly detail: ApiError) {
    super(detail.message);
  }
}
async function responseValue<T>(response: Response): Promise<T> {
  const body = (await response.json()) as ApiResponse<T>;
  if (!body.ok) throw new ApiFailure(body.error);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return body.value;
}
export async function rpc<K extends RpcOperation>(
  op: K,
  input: RpcOperations[K]['request'],
  signal?: AbortSignal,
): Promise<RpcOperations[K]['result']> {
  const result = await responseValue<RpcOperations[K]['result']>(
    await fetch(API_PATHS.rpc, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op, ...input }),
      signal,
    }),
  );
  if ((op === 'variables.update' || op === 'variables.replace') && (result as VariableWrite).succeeded.length) {
    const query = input as RpcOperations['variables.update']['request'];
    for (const listener of variableRefreshListeners) {
      try {
        listener({
          sessionId: query.sessionId,
          target: query.target,
          write: result as VariableWriteResult,
          warnings: (result as VariableWriteResult).warnings,
        });
      } catch {
        /* Refresh consumers cannot invalidate a durable response. */
      }
    }
  }
  return result;
}
export async function importFile(input: ImportRequest, file: File): Promise<ImportResult> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) if (value !== undefined) query.set(key, value);
  return responseValue(
    await fetch(`${API_PATHS.import}?${query}`, { method: 'POST', credentials: 'same-origin', body: file }),
  );
}
export async function generate(
  input: GenerateRequest,
  signal: AbortSignal,
  receive: (event: GenerationEvent) => void,
): Promise<void> {
  const response = await fetch(API_PATHS.generate, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    signal,
  });
  if (response.headers.get('content-type')?.includes('application/json')) {
    await responseValue(response);
    return;
  }
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
  const reader = response.body.getReader(),
    decoder = new TextDecoder();
  let buffer = '',
    terminal = false;
  try {
    while (true) {
      const next = await reader.read();
      buffer += decoder.decode(next.value, { stream: !next.done });
      buffer = buffer.replace(/\r\n/g, '\n');
      let end: number;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const data = frame
          .split('\n')
          .filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trimStart())
          .join('\n');
        if (data) {
          const event = validateGenerationEvent(JSON.parse(data));
          receive(event);
          terminal ||= event.type === 'completed' || event.type === 'cancelled' || event.type === 'error';
        }
      }
      if (next.done) break;
    }
    if (!terminal) throw new Error('连接已中断，请刷新聊天查看请求记录；不会自动重发');
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}

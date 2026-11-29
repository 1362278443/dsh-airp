import { randomUUID } from 'node:crypto';
import { ContractError, sessionIdValue, uuidValue } from '../../shared/core/model.js';
import type { Attempt, JsonObject, JsonValue, VariableDefinition, VariableRuntimeState } from '../../shared/core/model.js';
import { parseVariablePath } from '../../shared/variables/variable-path.js';
import {
  sameVariableSource,
  sameVariableRevision,
  validateVariableQuery,
  validateVariableReplaceRequest,
  validateVariableUpdateRequest,
} from '../../shared/variables/variables.js';
import type {
  ItemEvaluation,
  OperationFailure,
  OperationSuccess,
  VariableFullRead,
  VariableQuery,
  VariableRead,
  VariableReplaceRequest,
  VariableRevision,
  VariableSource,
  VariableTarget,
  VariableUpdateRequest,
  VariableValuesEvaluation,
  VariableWorkerInput,
  VariableWrite,
} from '../../shared/variables/variables.js';
import type { CompatRunner } from '../runtime/compat-runner.js';
import type { MvuEvaluationInput, MvuEvaluationResult } from '../../shared/mvu/mvu.js';
import type { EvaluationStamp, MvuCompatibility } from '../../shared/core/model.js';
import type { MessageInput, ProcessedMessage } from '../../shared/core/compat.js';
import { RevisionConflict } from '../storage/storage.js';
import type { Storage } from '../storage/storage.js';
import { diffVariableState } from '../../shared/variables/variable-runtime.js';
import type { VariableNotification } from '../../shared/variables/variables.js';
export type { VariableNotification } from '../../shared/variables/variables.js';

/** Host-owned identity. Browser payloads never contain actor or requestId. */
export type VariableContext =
  { actor?: 'user' | 'display'; sessionId?: string } | { actor: 'model'; sessionId: string; requestId: string };
type Subscription = {
  context: VariableContext;
  query: VariableQuery;
  listener: (event: VariableNotification) => void;
  previous?: VariableRead;
};
type Located = {
  read: Omit<VariableFullRead, 'values' | 'mvu'>;
  state: VariableRuntimeState;
  definition?: VariableDefinition;
  attempt?: Attempt;
};
type Evaluated = { state: VariableRuntimeState; succeeded: OperationSuccess[]; failed: OperationFailure[] };

function sameSource(a: VariableSource, b: VariableSource): boolean {
  return (
    a.type === b.type &&
    (a.type === 'global' ||
      (a.type === 'initialization' && b.type === 'initialization' && a.openingId === b.openingId) ||
      (a.type === 'message' && b.type === 'message' && a.messageId === b.messageId && a.candidateId === b.candidateId))
  );
}
function assertRevision(actual: VariableRevision, expected: VariableRevision): void {
  if (
    actual.type !== expected.type ||
    (actual.type === 'global' && expected.type === 'global' && actual.revision !== expected.revision) ||
    (actual.type === 'session' &&
      expected.type === 'session' &&
      (actual.sessionRevision !== expected.sessionRevision ||
        actual.messageRevision !== expected.messageRevision ||
        !sameSource(actual.source, expected.source)))
  )
    throw new RevisionConflict(actual.type === 'global' ? actual.revision : actual.sessionRevision);
}
function fieldSchema(schema: JsonObject | undefined, key: string | number): JsonObject | undefined {
  if (!schema) return undefined;
  const child =
    typeof key === 'number'
      ? schema.items
      : schema.properties &&
          typeof schema.properties === 'object' &&
          !Array.isArray(schema.properties) &&
          Object.hasOwn(schema.properties, key)
        ? schema.properties[key]
        : schema.additionalProperties;
  return child && typeof child === 'object' && !Array.isArray(child) ? child : undefined;
}
function selectPaths(read: VariableFullRead, paths?: string[]): VariableRead {
  if (paths === undefined) return structuredClone(read);
  const entries = paths.map(path => {
    let value: JsonValue | undefined = read.values,
      schema = read.schema;
    for (const key of parseVariablePath(path)) {
      schema = fieldSchema(schema, key);
      value =
        value &&
        typeof value === 'object' &&
        (Array.isArray(value) ? typeof key === 'number' : typeof key === 'string') &&
        Object.hasOwn(value, key)
          ? (value as JsonObject)[key]
          : undefined;
    }
    return {
      path,
      ...(value === undefined ? { found: false as const } : { found: true as const, value }),
      ...(schema ? { schema } : {}),
    };
  });
  return structuredClone({ kind: 'paths', entries, source: read.source, revision: read.revision });
}

/** One owner for target location, permission, worker evaluation and durable acknowledgement. */
export class VariableService {
  private readonly subscriptions = new Set<Subscription>();
  constructor(
    private readonly storage: Storage,
    private readonly runner: CompatRunner,
  ) {}

  /** Read-only compatibility computation; persistence remains in normal native writes. */
  async parseMvuMessage(
    compatibility: MvuCompatibility,
    state: VariableRuntimeState,
    text: string,
    stamp: EvaluationStamp,
    signal?: AbortSignal,
    stages: Pick<MvuEvaluationInput, 'commands' | 'messagePhase' | 'messageBefore'> = {},
  ): Promise<MvuEvaluationResult> {
    return this.runner.run<MvuEvaluationResult>(
      'mvu',
      { action: 'message', compatibility, state, text, actor: 'user', ...stages },
      stamp,
      signal,
    );
  }
  async parseMvuCommands(
    compatibility: MvuCompatibility,
    state: VariableRuntimeState,
    text: string,
    stamp: EvaluationStamp,
    signal?: AbortSignal,
  ): Promise<MvuEvaluationResult> {
    return this.runner.run<MvuEvaluationResult>(
      'mvu',
      { action: 'commands', compatibility, state, text, actor: 'user' },
      stamp,
      signal,
    );
  }
  async resolveMvuMessageText(
    input: MessageInput,
    stamp: EvaluationStamp,
    signal?: AbortSignal,
  ): Promise<ProcessedMessage> {
    return this.runner.run<ProcessedMessage>(
      'process',
      { ...input, deferMvu: true, skipTemplate: true },
      stamp,
      signal,
    );
  }

  async read(context: VariableContext, input: VariableQuery): Promise<VariableRead> {
    const query = validateVariableQuery(input);
    const located = await this.locate(context, query.target);
    const read: VariableFullRead = { ...located.read, ...located.state };
    if (query.includeSchema === false) delete read.schema;
    return selectPaths(read, query.paths);
  }
  async update(context: VariableContext, input: VariableUpdateRequest, signal?: AbortSignal): Promise<VariableWrite> {
    const request = validateVariableUpdateRequest(input);
    return this.write(
      context,
      request.target,
      request.expectedRevision,
      async located => {
        let state = located.state;
        const succeeded: OperationSuccess[] = [],
          failed: OperationFailure[] = [];
        for (const [index, operation] of request.operations.entries()) {
          signal?.throwIfAborted();
          const payload: VariableWorkerInput =
            request.target.type === 'global'
              ? { action: 'global-item', state, operation, index }
              : {
                  action: 'item',
                  definition: located.definition!,
                  state,
                  actor: context.actor === 'model' ? 'model' : 'user',
                  operation,
                  index,
                };
          const result = await this.evaluate<ItemEvaluation>(payload, located, signal);
          if (!result.ok) {
            failed.push(result.error);
            continue;
          }
          state = result.state;
          // Generation receipts follow durable checkpoints, even when the next item is cancelled.
          if (located.attempt) this.checkpoint(context, request.target, request.expectedRevision, located, state);
          succeeded.push(result.receipt);
        }
        return { state, succeeded, failed };
      },
      signal,
    );
  }
  async replace(context: VariableContext, input: VariableReplaceRequest, signal?: AbortSignal): Promise<VariableWrite> {
    const request = validateVariableReplaceRequest(input);
    if (request.target.type === 'global' && request.mvu !== undefined)
      throw new ContractError('全局变量没有 MVU 元数据作用域');
    return this.write(
      context,
      request.target,
      request.expectedRevision,
      async located => {
        const payload: VariableWorkerInput =
          request.target.type === 'global'
            ? { action: 'global-replace', state: located.state, replacement: request.values }
            : {
                action: 'replace',
                definition: located.definition!,
                state: located.state,
                replacement: request.values,
                ...(request.mvu === undefined ? {} : { mvu: request.mvu }),
                actor: context.actor === 'model' ? 'model' : 'user',
              };
        const result = await this.evaluate<VariableValuesEvaluation>(payload, located, signal);
        if (!result.ok)
          return { state: located.state, succeeded: [], failed: [{ ...result.error, index: 0, path: '' }] };
        const state = result.state;
        if (located.attempt) this.checkpoint(context, request.target, request.expectedRevision, located, state);
        return { state, succeeded: [{ index: 0, path: '' }], failed: [] };
      },
      signal,
    );
  }
  /** Driven by the existing snapshot/refresh channel; never opens another transport. */
  subscribe(context: VariableContext, input: VariableQuery, listener: Subscription['listener']): () => void {
    const subscription = { context: structuredClone(context), query: validateVariableQuery(input), listener };
    this.subscriptions.add(subscription);
    return () => {
      this.subscriptions.delete(subscription);
    };
  }
  async refresh(sessionId?: string): Promise<void> {
    for (const subscription of [...this.subscriptions]) {
      if (sessionId && subscription.query.target.type !== 'global' && subscription.context.sessionId !== sessionId)
        continue;
      let event: VariableNotification;
      try {
        const snapshot = await this.read(subscription.context, subscription.query),
          previous = subscription.previous;
        if (previous && sameVariableRevision(previous.revision, snapshot.revision)) continue;
        event =
          previous?.kind === 'all' && snapshot.kind === 'all' && sameVariableSource(previous.source, snapshot.source)
            ? {
                type: 'delta',
                delta: {
                  kind: 'delta',
                  baseRevision: previous.revision,
                  revision: snapshot.revision,
                  source: snapshot.source,
                  patches: diffVariableState(previous, snapshot),
                  ...(JSON.stringify(previous.schema) === JSON.stringify(snapshot.schema)
                    ? {}
                    : { schema: snapshot.schema }),
                },
              }
            : { type: 'snapshot', snapshot };
        subscription.previous = structuredClone(snapshot);
      } catch (error) {
        if (
          !(error instanceof ContractError) ||
          error.code !== 'not-found' ||
          subscription.query.target.type !== 'message'
        )
          continue;
        if (!this.subscriptions.has(subscription)) continue;
        event = { type: 'unavailable', source: subscription.query.target };
        this.subscriptions.delete(subscription);
      }
      if (this.subscriptions.has(subscription) || event.type === 'unavailable') {
        try {
          subscription.listener(event);
        } catch {
          /* A subscriber cannot invalidate a committed write. */
        }
      }
    }
  }
  private sessionId(context: VariableContext): string {
    return sessionIdValue(context.sessionId, 'context.sessionId');
  }
  private revision(context: VariableContext, target: VariableTarget): VariableRevision {
    if (target.type === 'global') return { type: 'global', revision: this.storage.getGlobals().revision };
    const sessionId = this.sessionId(context),
      session = this.storage.getSession(sessionId);
    const snapshot = target.type === 'session' ? this.storage.findSelectedSnapshot(sessionId) : null;
    const source: VariableSource =
      target.type === 'message'
        ? target
        : snapshot
          ? { type: 'message', messageId: snapshot.messageId, candidateId: snapshot.candidateId }
          : { type: 'initialization', openingId: session.initialization.openingId };
    let messageRevision: number | undefined;
    if (source.type === 'message') {
      const message = this.storage.getMessage(sessionId, source.messageId);
      if (message.role !== 'assistant' || !message.candidates.some(candidate => candidate.id === source.candidateId))
        throw new ContractError('候选不存在或不属于目标消息', 'not-found');
      messageRevision = message.revision;
    }
    return {
      type: 'session',
      sessionRevision: session.revision,
      source,
      ...(messageRevision === undefined ? {} : { messageRevision }),
    };
  }
  private generation(context: VariableContext, target: VariableTarget): Attempt | undefined {
    if (context.actor !== 'model') return undefined;
    if (target.type !== 'session') throw new ContractError('生成只能修改当前剧情工作状态');
    const session = this.storage.getSession(this.sessionId(context)),
      requestId = uuidValue(context.requestId, 'context.requestId');
    if (session.activeAttemptId !== requestId) throw new ContractError('生成请求已失效或不属于当前会话', 'busy');
    const attempt = this.storage.getAttempt(session.id, requestId);
    if (!attempt || attempt.status !== 'running' || attempt.startedRevision !== session.revision)
      throw new ContractError('生成请求已失效或不属于当前会话', 'busy');
    return attempt;
  }
  private async locate(context: VariableContext, target: VariableTarget): Promise<Located> {
    const attempt = this.generation(context, target);
    if (target.type === 'global') {
      const globals = this.storage.getGlobals();
      return {
        state: { values: globals.values },
        read: { kind: 'all', source: { type: 'global' }, revision: { type: 'global', revision: globals.revision } },
      };
    }
    const sessionId = this.sessionId(context),
      session = this.storage.getSession(sessionId),
      revision = this.revision(context, target);
    if (revision.type !== 'session') throw new ContractError('无效的会话修订');
    let state: VariableRuntimeState;
    const source = revision.source;
    if (attempt)
      state = {
        values: attempt.workingState.values,
        ...(attempt.workingState.mvu === undefined ? {} : { mvu: attempt.workingState.mvu }),
      };
    else if (source.type === 'message') {
      const message = this.storage.getMessage(sessionId, source.messageId);
      if (message.role !== 'assistant') throw new ContractError('目标消息没有变量快照', 'no-snapshot');
      state = message.candidates.find(candidate => candidate.id === source.candidateId)!.stateAfter;
    } else {
      const read = await this.storage.resolveEffectiveState(sessionId);
      state = { values: read.values, ...(read.mvu === undefined ? {} : { mvu: read.mvu }) };
    }
    return {
      state,
      read: structuredClone({ kind: 'all', schema: session.variableDefinition.schema, source, revision }),
      definition: structuredClone(session.variableDefinition),
      ...(attempt ? { attempt } : {}),
    };
  }
  private assertWritable(context: VariableContext, target: VariableTarget, expected: VariableRevision): void {
    if (context.actor !== 'user' && context.actor !== 'model') throw new ContractError('显示上下文不能修改变量');
    if (context.actor === 'model') this.generation(context, target);
    else if (target.type !== 'global' && this.storage.getSession(this.sessionId(context)).activeAttemptId)
      throw new ContractError('会话正在生成中', 'busy');
    const actual = this.revision(context, target);
    assertRevision(actual, expected);
    if (context.actor === 'user' && actual.type === 'session' && actual.source.type !== 'message')
      throw new ContractError('尚无可编辑的消息快照', 'no-snapshot');
  }
  private evaluate<T>(input: VariableWorkerInput, located: Located, signal?: AbortSignal): Promise<T> {
    return this.runner.run<T>(
      'variables',
      input,
      located.attempt?.stamp ?? { nowMs: Date.now(), randomSeed: randomUUID() },
      signal,
    );
  }
  private checkpoint(
    context: VariableContext,
    target: VariableTarget,
    expected: VariableRevision,
    located: Located,
    state: VariableRuntimeState,
  ): void {
    located.attempt = this.storage.transaction(() => {
      this.assertWritable(context, target, expected);
      const current = this.generation(context, target)!;
      if (JSON.stringify(current.workingState) !== JSON.stringify(located.attempt!.workingState))
        throw new RevisionConflict(this.storage.getSession(current.sessionId).revision);
      current.workingState.values = structuredClone(state.values);
      if (state.mvu === undefined) delete current.workingState.mvu;
      else current.workingState.mvu = structuredClone(state.mvu);
      current.variableSuccessCount = (current.variableSuccessCount ?? 0) + 1;
      return this.storage.saveAttemptCheckpoint(current.sessionId, current.id, current.startedRevision, current);
    });
  }
  private async write(
    context: VariableContext,
    target: VariableTarget,
    expected: VariableRevision,
    evaluate: (located: Located) => Promise<Evaluated>,
    signal?: AbortSignal,
  ): Promise<VariableWrite> {
    const operation = async (): Promise<VariableWrite> => {
      signal?.throwIfAborted();
      this.assertWritable(context, target, expected);
      const located = await this.locate(context, target);
      assertRevision(located.read.revision, expected);
      const evaluated = await evaluate(located);
      if (located.attempt)
        return structuredClone({
          ...located.read,
          ...evaluated.state,
          succeeded: evaluated.succeeded,
          failed: evaluated.failed,
        });
      signal?.throwIfAborted();
      const read = this.storage.transaction(() => {
        this.assertWritable(context, target, expected);
        if (!evaluated.succeeded.length) return { ...located.read, ...located.state };
        if (target.type === 'global') {
          if (expected.type !== 'global') throw new ContractError('全局修订不匹配');
          const saved = this.storage.saveGlobals(expected.revision, evaluated.state.values);
          return {
            kind: 'all' as const,
            values: saved.values,
            source: { type: 'global' as const },
            revision: { type: 'global' as const, revision: saved.revision },
          };
        }
        const source = located.read.source;
        if (source.type !== 'message') throw new ContractError('尚无可编辑的消息快照', 'no-snapshot');
        const sessionId = this.sessionId(context);
        if (located.read.revision.type !== 'session' || located.read.revision.messageRevision === undefined)
          throw new ContractError('目标消息没有变量快照', 'no-snapshot');
        const saved = this.storage.saveCandidateState(
          sessionId,
          source.messageId,
          source.candidateId,
          located.read.revision.messageRevision,
          evaluated.state,
        );
        return {
          ...located.read,
          ...saved.state,
          revision: {
            type: 'session' as const,
            sessionRevision: this.storage.getSession(sessionId).revision,
            source,
            messageRevision: saved.messageRevision,
          },
        };
      });
      if (evaluated.succeeded.length) await this.refresh(target.type === 'global' ? undefined : context.sessionId);
      return structuredClone({
        ...read,
        succeeded: evaluated.succeeded,
        failed: evaluated.failed,
        delta: {
          kind: 'delta',
          baseRevision: located.read.revision,
          revision: read.revision,
          source: read.source,
          patches: diffVariableState(located.state, read),
        },
      });
    };
    return target.type === 'global' ? this.storage.withGlobalsLock(operation, signal) : operation();
  }
}

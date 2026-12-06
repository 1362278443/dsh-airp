import { asObject, spresetSettings, spresetBodyToolNames } from '../../shared/preset/spreset.js';
import type { SPresetOutputResult, SPresetToolCall } from '../../shared/preset/spreset.js';
import { consumeSPresetStream } from '../spreset/spreset-output.js';
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { ContractError, actionValue, jsonObject } from '../../shared/core/model.js';
import type { Attempt, NativeAttemptLink, Message } from '../../shared/core/model.js';
import type { CompileInput, CompileResult, ProcessedMessage } from '../../shared/core/compat.js';
import type { TemplateVariableState } from '../../shared/variables/script-variable-context.js';
import { resourceVariablesFromAsset } from '../../shared/core/message-runtime.js';
import { createScriptContext } from '../variables/script-context.js';
import type { DuplicateGeneration, GenerateRequest, GenerationEvent, GenerationStatus, PreviewResult } from '../../shared/core/protocol.js';
import { selectedCandidate } from '../../shared/core/message.js';
import { Storage, RevisionConflict } from '../storage/storage.js';
import type { StorageSnapshot } from '../storage/storage.js';
import { CompatRunner } from '../runtime/compat-runner.js';
import { ModelBridge } from './model-bridge.js';
import type { BridgeCall, ResolvedModelCall } from './model-bridge.js';
import { Sessions, evaluationStamp, projectMessages } from '../runtime/sessions.js';
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { GenerationWorkingState } from './generation-state.js';
import type { NativeStepIdentity } from './generation-state.js';
import type { BodyCheckpoint } from './generation-state.js';
import type { VariableService } from '../variables/service.js';
import type { MvuEvaluationResult } from '../../shared/mvu/mvu.js';
import { GenerationSettlement } from './generation-settlement.js';
import type { GenerationTerminal, GenerationTerminalStatus, SettlementResult } from './generation-settlement.js';

export interface NativeGeneration {
  attempt: Attempt;
  call: BridgeCall;
  signal: AbortSignal;
  done: Promise<void>;
  working: GenerationWorkingState;
  variables: VariableService;
  withGlobals: <T>(operation: () => Promise<T>) => Promise<T>;
  emit?: (event: GenerationEvent) => Promise<void>;
  cancel: () => void;
  release: () => void;
}
type BodyGeneration = Pick<NativeGeneration, 'attempt' | 'call' | 'working' | 'withGlobals'>;
interface Preparation {
  snapshot: StorageSnapshot;
  compiled: CompileResult;
  resolved: ResolvedModelCall;
  targetId: string | null;
  stamp: ReturnStamp;
}
type ReturnStamp = { nowMs: number; randomSeed: string };
export class Generation {
  private runs = new Map<string, NativeGeneration>();
  private closed = false;
  private readonly settlement: GenerationSettlement;
  constructor(
    private readonly storage: Storage,
    private readonly runner: CompatRunner,
    private readonly models: ModelBridge,
    private readonly sessions: Sessions,
    onCandidateSettled?: (sessionId: string, messageId: string, candidateId: string) => void | Promise<void>,
    private readonly resolveDynamicMarkers?: (sessionId: string) => Promise<Record<string, string> | undefined>,
  ) {
    this.settlement = new GenerationSettlement(
      storage,
      (attempt, terminal, signal) => this.prepareSettlement(attempt, terminal, signal),
      (attempt, operation, signal) => {
        const owner = this.runs.get(attempt.sessionId);
        return owner?.attempt.id === attempt.id
          ? owner.withGlobals(operation)
          : storage.withGlobalsLock(operation, signal);
      },
      onCandidateSettled,
    );
  }

  duplicate(request: GenerateRequest): DuplicateGeneration | null {
    actionValue(request.action);
    const old = this.storage.findAttempt(request.requestId);
    if (!old) return null;
    if (old.sessionId !== request.sessionId || old.action !== request.action || old.input !== (request.input ?? null))
      throw new ContractError('requestId 已用于不同请求', 'request-id-conflict');
    return { duplicate: true, attemptId: old.id, status: old.status };
  }
  status(sessionId: string, attemptId: string, includeText = false, admitting = false): GenerationStatus {
    if (this.storage.getSession(sessionId).activeAttemptId === attemptId || (admitting && !this.storage.findAttempt(attemptId)))
      return { status: 'running', candidateId: null, error: null, nativeFailure: false, warnings: [] };
    const attempt = this.storage.getAttempt(sessionId, attemptId)!;
    const candidateId = attempt.native?.canonicalVariantId ?? null;
    const body = attempt.execution?.body;
    const text = body && typeof body === 'object' && !Array.isArray(body) && typeof body.text === 'string' ? body.text : attempt.partial;
    return {
      status: attempt.status,
      candidateId,
      error: attempt.error,
      nativeFailure: attempt.finish?.kind === 'error' || attempt.finish?.kind === 'aborted',
      warnings: attempt.warnings,
      ...(includeText && candidateId ? { text } : {}),
    };
  }
  private async compile(request: GenerateRequest, signal: AbortSignal, userMessageId?: string): Promise<Preparation> {
    actionValue(request.action);
    const snapshot = await this.storage.readSnapshot(request.sessionId, 'prompt');
    if (snapshot.session.revision !== request.expectedRevision) throw new RevisionConflict(snapshot.session.revision);
    if (snapshot.session.activeAttemptId) throw new ContractError('会话正在生成中', 'busy');
    const data = snapshot.session;
    if (!data.characterId) throw new ContractError('请先选择角色再发送消息', 'invalid-request');
    const resolved = await this.models.resolve(request.sessionId, signal);
    data.model = resolved.selection;
    const stamp = evaluationStamp();
    const messageTimes = new Map(this.storage.getUserMessageTimes(request.sessionId));
    let state = structuredClone(snapshot.state);
    let globals = snapshot.globals.values;
    let targetId: string | null = null;
    let templateState: TemplateVariableState | undefined;
    const last = snapshot.messages.at(-1);
    if (request.action === 'regenerate' || request.action === 'candidate') {
      if (!last || (last.role !== 'assistant' && (request.action === 'candidate' || last.role !== 'user')))
        throw new ContractError(
          request.action === 'candidate' ? '只能为末尾助手消息生成候选' : '没有可重新生成的末尾消息',
        );
      targetId = last.id;
      state = await this.storage.getWorkingState(request.sessionId, last.position);
      const inputMessage = last.role === 'user' ? last : snapshot.messages.at(-2);
      if (inputMessage?.role === 'user') {
        state = await this.storage.getWorkingState(request.sessionId, inputMessage.position);
        const accepted = await this.runner.run<ProcessedMessage>(
          'process',
          {
            text: inputMessage.sourceText ?? inputMessage.text,
            role: 'user',
            mode: 'accept',
            state,
            globals,
            variableConfiguration: { variableDefinition: data.variableDefinition, initialization: data.initialization },
            resources: snapshot.resources,
            sessionId: request.sessionId,
            messages: projectMessages(
              snapshot.messages.filter(message => message.position < inputMessage.position),
              true,
              snapshot.precedingState.values,
              messageTimes,
            ),
            metadata: data.metadata,
            view: request.view,
          },
          stamp,
          signal,
        );
        state = accepted.nextState;
        templateState = accepted.templateState;
      }
    }
    if (request.action === 'normal') {
      if (!request.input?.trim()) throw new ContractError('请输入消息', 'empty-input');
      const accepted = await this.runner.run<ProcessedMessage>(
        'process',
        {
          text: request.input,
          role: 'user',
          mode: 'accept',
          state,
          globals,
          variableConfiguration: { variableDefinition: data.variableDefinition, initialization: data.initialization },
          resources: snapshot.resources,
          sessionId: request.sessionId,
          messages: projectMessages(snapshot.messages, true, snapshot.precedingState.values, messageTimes),
          metadata: data.metadata,
          view: request.view,
        },
        stamp,
        signal,
      );
      const user: Message = {
        id: userMessageId ?? randomUUID(),
        sessionId: request.sessionId,
        position: (last?.position ?? -1) + 1,
        revision: 1,
        role: 'user',
        speaker: snapshot.resources.persona?.name ?? 'User',
        text: accepted.text,
        ...(accepted.text === request.input ? {} : { sourceText: request.input }),
        extra: {},
      };
      snapshot.messages.push(user);
      messageTimes.set(user.id, stamp.nowMs);
      state = accepted.nextState;
      globals = accepted.nextGlobals;
      templateState = accepted.templateState;
    }
    const dynamicMarkers = await this.resolveDynamicMarkers?.(request.sessionId);
    const input: CompileInput = {
      targetMessageId: targetId ?? undefined,
      targetCandidateId: targetId && last?.role === 'assistant' ? selectedCandidate(last).id : undefined,
      ...(templateState ? { templateState } : {}),
      ...(dynamicMarkers ? { dynamicMarkers } : {}),
      variableConfiguration: { variableDefinition: data.variableDefinition, initialization: data.initialization },
      sessionId: request.sessionId,
      sessionRevision: data.revision,
      globalsRevision: snapshot.globals.revision,
      messageRevisions: Object.fromEntries(snapshot.messages.map(message => [message.id, message.revision])),
      messages: projectMessages(snapshot.messages, true, snapshot.precedingState.values, messageTimes),
      metadata: data.metadata,
      state,
      globals,
      ...snapshot.resources,
      action: request.action,
      model: resolved.selection,
      budget: resolved.budget,
      view: request.view,
    };
    const compiled = await this.runner.run<CompileResult>('compile', input, stamp, signal);
    return { snapshot, compiled, resolved, targetId, stamp };
  }
  async preview(request: GenerateRequest, signal: AbortSignal): Promise<PreviewResult> {
    const preparation = await this.compile(request, signal);
    const { snapshot, compiled, resolved, stamp } = preparation;
    const call = this.models.prepare(
      resolved,
      compiled.chatml,
      Number(compiled.tokenCounts.prompt),
      snapshot.messages.flatMap(message =>
        message.role === 'assistant' && selectedCandidate(message).modelMessage
          ? [selectedCandidate(message).modelMessage!]
          : [],
      ),
      { user: snapshot.resources.persona?.name ?? 'User', character: snapshot.resources.character.name },
      compiled.spreset,
    );
    const messages = call.messages.map(message => jsonObject(JSON.parse(JSON.stringify(message))));
    return { compiled, messages, warnings: [...compiled.warnings, '未发送；实际发送会重新获取时间和随机源'], stamp };
  }

  async prepare(
    request: GenerateRequest,
    native: NativeAttemptLink,
    emit: NativeGeneration['emit'],
    signal: AbortSignal,
    cancel: () => void,
  ): Promise<NativeGeneration> {
    if (this.closed) throw new ContractError('插件正在关闭', 'cancelled');
    signal.throwIfAborted();
    let ready!: (run: NativeGeneration) => void;
    let reject!: (error: unknown) => void;
    const prepared = new Promise<NativeGeneration>((resolve, fail) => {
      ready = resolve;
      reject = fail;
    });
    let release!: () => void;
    const released = new Promise<void>(resolve => {
      release = resolve;
    });
    const done: Promise<void> = this.storage.withRunLock(request.sessionId, async () => {
      if (this.duplicate(request)) throw new ContractError('请求已存在，请重载请求记录', 'request-id-conflict');
      if (this.runs.has(request.sessionId)) throw new ContractError('会话正在生成中', 'busy');
      await this.storage.withGlobalsLock(async () => {
        const { snapshot, compiled, resolved, targetId, stamp } = await this.compile(
          request,
          signal,
          native.inputMessageId,
        );
        const call = this.models.prepare(
          resolved,
          compiled.chatml,
          Number(compiled.tokenCounts.prompt),
          snapshot.messages.flatMap(message =>
            message.role === 'assistant' && selectedCandidate(message).modelMessage
              ? [selectedCandidate(message).modelMessage!]
              : [],
          ),
          { user: snapshot.resources.persona?.name ?? 'User', character: snapshot.resources.character.name },
          compiled.spreset,
        );
        for (const name of spresetBodyToolNames(snapshot.resources.preset.data)) {
          if (!call.tools?.some(tool => tool.name === name))
            throw new ContractError(`SPreset 正文工具 ${name} 未声明在当前预设请求中`, 'invalid-preset');
        }
        signal.throwIfAborted();
        if (compiled.resourceWrites?.length) {
          this.storage.assertRevisions(snapshot.revisions, request.sessionId);
          for (const write of compiled.resourceWrites) {
            const savedAsset = await this.sessions.assets.replaceVariableDictionary(
              write.type,
              write.id,
              write.expectedRevision,
              write.expectedContentHash,
              write.values,
            );
            snapshot.resources[write.type] = savedAsset;
            snapshot.revisions.assets[savedAsset.id] = savedAsset.revision;
            snapshot.revisions.assetContentHashes[savedAsset.id] = savedAsset.contentHash;
          }
        }
        const attempt = this.storage.transaction(() => {
          this.storage.assertRevisions(snapshot.revisions, request.sessionId);
          if (this.storage.getSession(request.sessionId).activeAttemptId)
            throw new ContractError('会话正在生成中', 'busy');
          if (compiled.spreset) {
            snapshot.session.metadata.legacy = compiled.spreset.metadata;
            for (const { id, extra } of compiled.spreset.messageExtras) {
              const message = snapshot.messages.find(message => message.id === id);
              if (!message) continue;
              const previous = message.role === 'user' ? message.extra : (selectedCandidate(message).extra ?? {});
              if (JSON.stringify(previous) === JSON.stringify(extra)) continue;
              if (message.role === 'user') message.extra = extra;
              else selectedCandidate(message).extra = extra;
              // The new input is inserted below; existing processing metadata belongs to its own message row.
              if (request.action !== 'normal' || message.id !== snapshot.messages.at(-1)?.id)
                this.storage.saveMessage(request.sessionId, message.revision, message, { touchSession: false });
            }
          }
          if (request.action === 'normal')
            this.storage.insertMessage(request.sessionId, snapshot.messages.at(-1)!, { touchSession: false });
          snapshot.session.activeAttemptId = request.requestId;
          snapshot.session.updatedAt = Date.now();
          const saved = this.storage.saveSession(request.sessionId, request.expectedRevision, snapshot.session, {
            allowActiveAttempt: true,
          });
          this.storage.saveGlobals(snapshot.globals.revision, compiled.nextGlobals);
          return this.storage.createAttempt({
            id: request.requestId,
            sessionId: request.sessionId,
            status: 'running',
            action: request.action,
            input: request.input ?? null,
            view: request.view,
            targetMessageId: targetId,
            targetVariantId:
              targetId && snapshot.messages.find(message => message.id === targetId)?.role === 'assistant'
                ? selectedCandidate(
                    snapshot.messages.find(
                      message => message.id === targetId,
                    ) as import('../../shared/core/model.js').AssistantMessage,
                  ).id
                : null,
            baseRevision: request.expectedRevision,
            startedRevision: saved.revision,
            preparedChatML: compiled.chatml,
            preparedMessages: call.messages.map(message => jsonObject(JSON.parse(JSON.stringify(message)))),
            effectiveCallConfig: call.config,
            workingState: compiled.nextState,
            variableSuccessCount: compiled.variableSuccessCount ?? 0,
            resources: snapshot.resources,
            revisions: snapshot.revisions,
            stamp,
            tokenCounts: compiled.tokenCounts,
            activatedWorldInfo: compiled.activatedWorldInfo,
            warnings: compiled.warnings,
            ...(compiled.spreset ? { spresetRequest: compiled.spreset.request } : {}),
            rawReply: null,
            partial: '',
            reasoning: '',
            usage: null,
            finish: null,
            error: null,
            native,
            createdAt: stamp.nowMs,
            completedAt: null,
          });
        });
        const owned = AsyncLocalStorage.snapshot();
        const working = new GenerationWorkingState(
          this.storage,
          attempt,
          compiled.templateState,
          this.storage.getGlobals(),
          {
            sessionRevision: attempt.startedRevision,
            messageRevisions: Object.fromEntries(snapshot.messages.map(message => [message.id, message.revision])),
            resourceVariables: {
              character: resourceVariablesFromAsset(attempt.resources.character),
              preset: resourceVariablesFromAsset(attempt.resources.preset),
            },
          },
        );
        const run: NativeGeneration = {
          attempt,
          call,
          signal,
          done,
          emit,
          cancel,
          release,
          working,
          variables: this.sessions.variables,
          withGlobals: operation => owned(operation),
        };
        working.admit({
          turn: native.turn,
          step: native.step,
          ...(native.attemptId ? { attemptId: native.attemptId } : {}),
        });
        this.runs.set(request.sessionId, run);
        ready(run);
        try {
          await released;
        } finally {
          this.runs.delete(request.sessionId);
        }
      }, signal);
    });
    void done.catch(reject);
    return prepared;
  }
  forward(run: NativeGeneration, options: GenerateOptions): GenerateOptions {
    return this.forwardStep(run, { turn: run.attempt.native!.turn, step: run.attempt.native!.step }, options);
  }
  forwardStep(run: NativeGeneration, identity: NativeStepIdentity, options: GenerateOptions): GenerateOptions {
    actionValue(run.attempt.action);
    run.working.reload();
    const step = run.working.step(identity);
    if (step.request) throw new ContractError('同一 AIRP 步骤禁止原生自动重试', 'model-error');
    run.signal.throwIfAborted();
    const first = run.working.checkpoint.steps[0].step === identity.step;
    const forwarded = this.models.forward(
      run.call,
      options,
      first ? undefined : (run.working.checkpoint.steps[0].request?.messages as unknown as GenerateOptions['messages']),
      run.working.checkpoint.steps[0].nativeMessageIds,
    );
    const { signal: _signal, ...request } = forwarded;
    run.working.save(() => {
      const link = run.attempt.native!;
      link.forwarded = true;
      link.request = jsonObject(JSON.parse(JSON.stringify(request)));
      run.working.step(identity).request = link.request;
      run.working.step(identity).nativeMessageIds = options.messages.flatMap(message =>
        message.id === undefined ? [] : [message.id],
      );
      run.attempt.preparedMessages = forwarded.messages.map(message => jsonObject(JSON.parse(JSON.stringify(message))));
      run.attempt.effectiveCallConfig = {
        ...run.call.config,
        provider: forwarded.provider,
        model: forwarded.model,
        temperature: forwarded.temperature,
        maxTokens: forwarded.maxTokens,
        stop: forwarded.stop ?? [],
        ...(forwarded.reasoningEffort === undefined ? {} : { reasoningEffort: forwarded.reasoningEffort }),
      };
    });
    return forwarded;
  }
  stream(run: NativeGeneration, source: AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk> {
    const output = asObject(spresetSettings(run.attempt.resources.preset.data)?.OutputPreprocessing);
    if (output.enabled)
      run.working.save(() => {
        run.attempt.outputTransformed = true;
      });
    return consumeSPresetStream(source, run.signal, calls => {
      run.working.save(() => {
        run.attempt.spresetToolCalls = [...(run.attempt.spresetToolCalls ?? []), ...calls];
      });
    });
  }
  /** Called inside the native checkpoint barrier, after its durable source event. */
  async advanceBody(
    run: BodyGeneration,
    sourceEvent: SessionEvent<'assistant/message' | 'assistant/attempt'>,
    signal?: AbortSignal,
  ): Promise<BodyCheckpoint> {
    return run.withGlobals(async () => {
      if (!run.working.canWrite()) return run.working.checkpoint.body;
      const checkpoint = run.working.checkpoint;
      if (
        checkpoint.body.finalized ||
        checkpoint.body.failure ||
        (checkpoint.processedEventSeq !== null && sourceEvent.seq <= checkpoint.processedEventSeq)
      )
        return checkpoint.body;
      const names = spresetBodyToolNames(run.attempt.resources.preset.data);
      const blocks = this.models.bodyBlocks(sourceEvent);
      for (const [blockIndex, block] of blocks.entries()) {
        const cursor = run.working.checkpoint.body.source;
        if (
          cursor &&
          (sourceEvent.seq < cursor.eventSeq ||
            (sourceEvent.seq === cursor.eventSeq && blockIndex <= cursor.blockIndex))
        )
          continue;
        const text = !names.length && block.type === 'text' ? block.text : '';
        const tools: SPresetToolCall[] =
          names.length && block.type === 'tool-call' && names.includes(block.name)
            ? [{ id: block.id, name: block.name, arguments: block.arguments }]
            : [];
        if (!text && !tools.length) continue;
        try {
          await this.pushBody(run, text, tools, false, { eventSeq: sourceEvent.seq, blockIndex }, undefined, signal);
        } catch (failure) {
          this.bodyFailure(run, failure);
          throw failure;
        }
      }
      run.working.save(() => {
        run.working.checkpoint.processedEventSeq = sourceEvent.seq;
      });
      return run.working.checkpoint.body;
    });
  }
  /** One empty final call for the whole turn. It never submits a candidate. */
  async finishBody(run: BodyGeneration, reason: string, signal?: AbortSignal): Promise<BodyCheckpoint> {
    return run.withGlobals(async () => {
      if (!run.working.canWrite()) return run.working.checkpoint.body;
      if (!run.working.checkpoint.body.finalized && !run.working.checkpoint.body.failure) {
        try {
          await this.pushBody(run, '', [], true, undefined, reason, signal);
        } catch (failure) {
          this.bodyFailure(run, failure);
          throw failure;
        }
      }
      return run.working.checkpoint.body;
    });
  }
  private async pushBody(
    run: BodyGeneration,
    chunk: string,
    tools: SPresetToolCall[],
    final: boolean,
    source?: BodyCheckpoint['source'],
    reason?: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const working = run.working, attempt = run.attempt;
    if (!working.canWrite()) return;
    const checkpoint = working.checkpoint, startedRevision = attempt.startedRevision;
    const messageRevisions = checkpoint.messageRevisions ?? Object.fromEntries(this.storage.getMessagesForPrompt(attempt.sessionId).map(message => [message.id, message.revision]));
    const processingSignal = signal ? AbortSignal.any([working.signal, signal]) : working.signal;
    const { raw, output, hold, state } = checkpoint.body;
    const session = this.storage.getSession(attempt.sessionId);
    const variableContext = createScriptContext({
      sessionId: attempt.sessionId,
      sessionRevision: checkpoint.sessionRevision ?? attempt.startedRevision,
      globalsRevision: checkpoint.globals.revision,
      messageRevisions,
      state: { values: working.state.values, ...(working.state.mvu ? { mvu: working.state.mvu } : {}) },
      globals: checkpoint.globals.values,
      templateState: checkpoint.templateState,
      configuration: { variableDefinition: session.variableDefinition, initialization: session.initialization },
      messages: this.storage.getTemplateVariableMessages(attempt.sessionId),
      targetMessageId: attempt.targetMessageId ?? undefined,
      targetCandidateId: attempt.targetVariantId ?? undefined,
      resourceVariables: checkpoint.resourceVariables ?? {
        character: resourceVariablesFromAsset(attempt.resources.character),
        preset: resourceVariablesFromAsset(attempt.resources.preset),
      },
      actor: 'user',
    });
    if (checkpoint.resourceWrites?.length) variableContext.resourceWrites = structuredClone(checkpoint.resourceWrites);
    if (checkpoint.resourceSuccessCount !== undefined)
      variableContext.resourceSuccessCount = checkpoint.resourceSuccessCount;
    const result = await this.runner.run<SPresetOutputResult>(
      'output',
      {
        preset: attempt.resources.preset,
        chunk,
        tools,
        final,
        stream: true,
        session: { raw, output, hold, state },
        model: { provider: run.call.config.provider, model: run.call.config.model },
        variableContext,
      },
      attempt.stamp,
      processingSignal,
    );
    if (!working.canWrite()) return;
    const outputState = result.variables?.state ?? working.state;
    const outputGlobals = result.variables?.globals ?? checkpoint.globals.values;
    const outputTemplateState = result.variables?.runtime ?? checkpoint.templateState;
    let processed: ProcessedMessage | undefined;
    if (result.emitted) {
      const messages = this.storage.getMessagesForPrompt(session.id),
        first = messages[0];
      const initial =
        first?.role === 'assistant'
          ? selectedCandidate(first).stateAfter.values
          : (await this.storage.getWorkingState(session.id, first?.position)).values;
      if (!working.canWrite()) return;
      processed = await this.runner.run<ProcessedMessage>(
        'process',
        {
          text: result.emitted,
          role: 'assistant',
          mode: 'accept',
          variableActor: 'model',
          deferMvu: true,
          ...(outputTemplateState ? { templateState: outputTemplateState } : {}),
          targetMessageId: attempt.targetMessageId ?? undefined,
          targetCandidateId: attempt.targetVariantId ?? undefined,
          variableConfiguration: {
            variableDefinition: session.variableDefinition,
            initialization: session.initialization,
          },
          state: { ...working.state, values: outputState.values, ...(outputState.mvu ? { mvu: outputState.mvu } : {}) },
          globals: outputGlobals,
          resources: attempt.resources,
          sessionId: session.id,
          messages: projectMessages(messages, true, initial, this.storage.getUserMessageTimes(session.id)),
          metadata: session.metadata,
          view: attempt.view,
        },
        attempt.stamp,
        processingSignal,
      );
    }
    const definition = session.variableDefinition;
    const mvuSource = definition.mvu ? (checkpoint.body.mvuSource ?? '') + (processed?.mvuSource ?? '') : undefined;
    let mvuFinal: Extract<MvuEvaluationResult, { ok: true }> | undefined;
    if (final && definition.mvu) {
      const state = processed?.nextState ?? outputState;
      const evaluated = await this.runner.run<MvuEvaluationResult>(
        'mvu',
        {
          action: 'message',
          compatibility: definition.mvu,
          state: { values: state.values, ...(state.mvu ? { mvu: state.mvu } : {}) },
          text: mvuSource ?? '',
          messageContent: checkpoint.body.text + (processed?.text ?? ''),
          actor: 'model',
          nativeSchema: definition.schema,
          ...(definition.rulesSource ? { nativeRulesSource: definition.rulesSource } : {}),
        },
        attempt.stamp,
        processingSignal,
      );
      if (!working.canWrite()) return;
      if (!evaluated.ok) throw new ContractError(`MVU 变量更新失败：${evaluated.error.reason}`);
      mvuFinal = evaluated;
    }
    // Both stages succeeded. Save their state and cursor atomically before any tool acknowledgement.
    const priorWrites = checkpoint.templateState?.storyWrites ?? 0;
    const nextStoryWrites = processed?.variableSuccessCount ?? result.variables?.runtime.storyWrites ?? priorWrites;
    working.save(() => {
      const current = working.checkpoint;
      current.body = {
        ...current.body,
        ...result.session,
        text: current.body.text + (processed?.text ?? ''),
        ...(mvuSource !== undefined ? { mvuSource } : {}),
        ...(source ? { source } : {}),
        ...(final ? { finalized: true, reason } : {}),
      };
      if (processed) {
        attempt.workingState = processed.nextState;
        attempt.variableSuccessCount = working.successCount + nextStoryWrites - priorWrites;
        current.templateState = processed.templateState;
        current.globals.values = processed.nextGlobals;
        attempt.warnings.push(...processed.warnings);
      } else if (result.variables) {
        attempt.workingState = {
          values: outputState.values,
          ...(outputState.mvu ? { mvu: outputState.mvu } : {}),
          worldInfoTiming: attempt.workingState.worldInfoTiming,
        };
        attempt.variableSuccessCount = working.successCount + nextStoryWrites - priorWrites;
        current.templateState = outputTemplateState;
        current.globals.values = outputGlobals;
      }
      if (result.variables) {
        // VM revisions include simulated writes; SQL startedRevision alone is the
        // canonical fence. Carry image-only deltas that arrived while this worker
        // was running, without accepting an unrelated canonical edit.
        if (this.storage.getSession(attempt.sessionId).revision !== attempt.startedRevision)
          throw new ContractError('生成正文检查点版本已变化', 'storage-error');
        current.sessionRevision = result.variables.sessionRevision + (attempt.startedRevision - startedRevision);
        if (result.variables.messageRevisions) {
          const revisions = current.messageRevisions ?? {};
          for (const [id, revision] of Object.entries(result.variables.messageRevisions))
            revisions[id] = revision + ((revisions[id] ?? messageRevisions[id] ?? revision) - (messageRevisions[id] ?? revision));
          current.messageRevisions = revisions;
        }
        if (result.variables.resourceVariables) current.resourceVariables = result.variables.resourceVariables;
        if (result.variables.resourceWrites) current.resourceWrites = result.variables.resourceWrites;
        if (result.variables.resourceSuccessCount !== undefined)
          current.resourceSuccessCount = result.variables.resourceSuccessCount;
      }
      if (mvuFinal) {
        if (mvuFinal.messageContent !== undefined) current.body.text = mvuFinal.messageContent;
        attempt.workingState = { ...mvuFinal.state, worldInfoTiming: attempt.workingState.worldInfoTiming };
        attempt.variableSuccessCount = (attempt.variableSuccessCount ?? 0) + mvuFinal.successCount;
        if (current.templateState) {
          current.templateState.storyWrites += mvuFinal.successCount;
          current.templateState.cache = structuredClone(mvuFinal.state.values);
          if (mvuFinal.state.mvu) current.templateState.cacheMvu = structuredClone(mvuFinal.state.mvu);
          else delete current.templateState.cacheMvu;
        }
        attempt.warnings.push(...mvuFinal.errors.map(error => `MVU ${error.stage}：${error.reason}`));
      }
      attempt.partial = current.body.text;
    });
  }
  private bodyFailure(run: BodyGeneration, failure: unknown): void {
    run.working.save(() => {
      run.working.checkpoint.body.failure = {
        code: failure instanceof ContractError ? failure.code : 'worker-error',
        message: failure instanceof Error ? failure.message : String(failure),
      };
    });
  }
  /** Body workers/flush finish outside SQL and under the existing global owner. */
  private async prepareSettlement(
    attempt: Attempt,
    terminal: GenerationTerminal,
    signal: AbortSignal,
  ): Promise<GenerationTerminal> {
    const owner = this.runs.get(attempt.sessionId);
    const live = owner?.attempt.id === attempt.id ? owner : undefined;
    const waiting = live?.working ?? new GenerationWorkingState(this.storage, attempt);
    let failed = false;
    let abort!: () => void;
    try {
      await Promise.race([
        waiting.ready(),
        new Promise<never>((_, reject) => {
          abort = () => reject(new ContractError('生成结算检查点等待超时', 'timeout'));
          if (signal.aborted) abort();
          else signal.addEventListener('abort', abort, { once: true });
        }),
      ]);
    } catch (failure) {
      terminal.error ??= failure;
      failed = true;
      waiting.reload();
    } finally {
      signal.removeEventListener('abort', abort);
      waiting.close();
      if (signal.aborted) live?.cancel();
    }
    // Native callbacks keep the closed live writer; final processing has its own
    // uncancelled writer and still reloads the same durable canonical checkpoint.
    const run: BodyGeneration = {
      attempt: waiting.attempt,
      working: new GenerationWorkingState(this.storage, waiting.attempt),
      call: live?.call ?? { messages: [], config: attempt.effectiveCallConfig },
      withGlobals: live?.withGlobals ?? (operation => operation()),
    };
    const events = terminal.events ?? (terminal.event ? [terminal.event] : []);
    const link = run.attempt.native!;
    if (terminal.durableEvents)
      run.working.save(() => {
        for (const event of terminal.durableEvents!) {
          if (
            (event.type !== 'assistant/message' &&
              event.type !== 'assistant/attempt' &&
              event.type !== 'tool/result') ||
            event.data.turn !== link.turn
          )
            continue;
          run.working.checkpoint.nativeEventSeq = Math.max(run.working.checkpoint.nativeEventSeq ?? 0, event.seq);
          if (event.type === 'tool/result') {
            const receipt = jsonObject(JSON.parse(JSON.stringify(event.data)));
            if (
              !run.working.checkpoint.toolReceipts.some(
                existing => JSON.stringify(existing) === JSON.stringify(receipt),
              )
            )
              run.working.checkpoint.toolReceipts.push(receipt);
          }
        }
      });
    if (
      terminal.event &&
      (terminal.event.data.turn !== link.turn ||
        terminal.event.data.step !== link.step ||
        (link.settlementSeq !== null && link.settlementSeq !== terminal.event.seq))
    )
      throw new ContractError('原生结算身份不匹配', 'storage-error');
    for (const event of events) {
      run.working.save(() => {
        const step = run.working.step(event.data);
        step.assistant = jsonObject(JSON.parse(JSON.stringify(event.data)));
        step.settlementSeq = event.seq;
        step.eventType = event.type;
        run.working.checkpoint.nativeEventSeq = Math.max(run.working.checkpoint.nativeEventSeq ?? 0, event.seq);
        if (event === terminal.event) {
          const current = run.attempt.native!;
          current.settlementSeq = event.seq;
          current.eventType = event.type;
          const finish = event.data.stream.findLast(
            record => record.type === 'chunk' && record.chunk.type === 'finish',
          );
          if (finish?.type === 'chunk' && finish.chunk.type === 'finish')
            run.attempt.finish = {
              kind: finish.chunk.reason.kind,
              detail: jsonObject(JSON.parse(JSON.stringify(finish.chunk.reason))),
            };
          if (event.type === 'assistant/message') {
            current.assistantMessageId = event.data.message.id;
            current.assistantMessageIds = [...new Set([...(current.assistantMessageIds ?? []), event.data.message.id])];
            run.attempt.rawReply = jsonObject(JSON.parse(JSON.stringify(event.data.message)));
            run.attempt.partial = event.data.message.content
              .flatMap(block => (block.type === 'text' ? [block.text] : []))
              .join('');
            run.attempt.reasoning = event.data.message.content
              .flatMap(block => (block.type === 'reasoning' ? [block.text] : []))
              .join('');
            run.attempt.usage = event.data.usage ? jsonObject(JSON.parse(JSON.stringify(event.data.usage))) : null;
          } else {
            run.attempt.partial = event.data.stream
              .flatMap(record =>
                record.type === 'text-chunks'
                  ? [...record.texts]
                  : record.type === 'chunk' && record.chunk.type === 'text-delta'
                    ? [record.chunk.text]
                    : [],
              )
              .join('');
            run.attempt.reasoning = event.data.stream
              .flatMap(record =>
                record.type === 'reasoning-chunks'
                  ? [...record.texts]
                  : record.type === 'chunk' && record.chunk.type === 'reasoning-delta'
                    ? [record.chunk.text]
                    : [],
              )
              .join('');
          }
        }
      });
    }
    const priorFailure = run.working.checkpoint.body.failure;
    if (priorFailure) {
      terminal.error ??= new ContractError(priorFailure.message, priorFailure.code);
      failed = true;
    }
    if (!failed) {
      try {
        for (const event of [...events].sort((a, b) => a.seq - b.seq)) await this.advanceBody(run, event, signal);
        await this.finishBody(run, terminal.status, signal);
      } catch (failure) {
        terminal.error ??= failure;
        failed = true;
        run.working.reload();
      }
    }
    if (run.working.checkpoint.resourceWrites?.length) {
      try {
        const savedResources = {
          ...(run.working.checkpoint.resourceVariables ?? {
            character: resourceVariablesFromAsset(run.attempt.resources.character),
            preset: resourceVariablesFromAsset(run.attempt.resources.preset),
          }),
        };
        for (const write of run.working.checkpoint.resourceWrites) {
          const saved = await this.sessions.assets.replaceVariableDictionary(
            write.type,
            write.id,
            write.expectedRevision,
            write.expectedContentHash,
            write.values,
          );
          savedResources[write.type] = resourceVariablesFromAsset(saved);
        }
        run.working.save(() => {
          run.working.checkpoint.resourceVariables = savedResources;
          run.working.checkpoint.resourceWrites = [];
        });
      } catch (failure) {
        terminal.status = 'error';
        terminal.error ??= failure;
      }
    }
    if (failed && terminal.status === 'completed') terminal.status = 'error';
    if (terminal.status === 'completed') {
      try {
        if (!terminal.event || !link.forwarded || !link.request)
          throw new ContractError('缺少已转发请求或原生助手结算', 'model-error');
        const output = this.models.result(terminal.event, run.working.checkpoint.body.text);
        const source = output.rawReply.source;
        if (
          !source ||
          typeof source !== 'object' ||
          Array.isArray(source) ||
          source.provider !== run.attempt.effectiveCallConfig.provider ||
          source.model !== run.attempt.effectiveCallConfig.model
        )
          throw new ContractError('原生回复模型身份与实际请求不匹配', 'model-error');
      } catch (failure) {
        terminal.status = 'error';
        terminal.error ??= failure;
      }
    } else if (terminal.event && (run.attempt.finish?.kind === 'error' || run.attempt.finish?.kind === 'aborted')) {
      try {
        this.models.result(terminal.event);
      } catch (failure) {
        terminal.error ??= failure;
      }
    }
    return terminal;
  }
  settleGeneration(
    attemptId: string,
    terminal: GenerationTerminal | GenerationTerminalStatus,
  ): Promise<SettlementResult> {
    return this.settlement.settleGeneration(attemptId, terminal);
  }
  reconcileGeneration(
    attemptId: string,
    durableEvents: readonly SessionEvent[],
    error?: unknown,
    abandoned = false,
  ): Promise<SettlementResult> {
    return this.settlement.reconcileGeneration(attemptId, durableEvents, error, abandoned);
  }
  async settle(
    attempt: Attempt,
    event: SessionEvent<'assistant/message' | 'assistant/attempt'> | undefined,
    terminal: GenerationTerminalStatus,
    error?: unknown,
  ): Promise<void> {
    await this.settleGeneration(attempt.id, { status: terminal, event, error });
    Object.assign(attempt, this.storage.findAttempt(attempt.id));
  }
  async notify(run: NativeGeneration): Promise<void> {
    await this.sessions.variables.refresh();
    if (!run.emit) return;
    Object.assign(run.attempt, this.storage.findAttempt(run.attempt.id));
    const attempt = run.attempt;
    const view = await this.sessions.getSession(attempt.sessionId, attempt.view);
    view.warnings.push(...attempt.warnings);
    await run.emit({
      type: 'settled',
      attemptId: attempt.id,
      status: attempt.status as GenerationTerminalStatus,
      messageId: attempt.native?.canonicalMessageId ?? null,
      candidateId: attempt.native?.canonicalVariantId ?? null,
      view,
    });
    if (attempt.status === 'completed') {
      await run.emit({
        type: 'completed',
        attemptId: attempt.id,
        revision: view.session.revision,
        session: view.session,
        messages: view.messages,
        variables: view.variables,
        ...(view.mvu === undefined ? {} : { mvu: view.mvu }),
        hasMore: view.hasMore,
        beforePosition: view.beforePosition,
        display: view.display,
        finish: attempt.finish!,
      });
    } else if (attempt.status === 'cancelled')
      await run.emit({
        type: 'cancelled',
        attemptId: attempt.id,
        revision: this.storage.getSession(attempt.sessionId).revision,
      });
    else
      await run.emit({
        type: 'error',
        attemptId: attempt.id,
        code: attempt.error?.code ?? 'storage-error',
        message: attempt.error?.message ?? '原生结算待恢复',
        revision: view.session.revision,
        nativeFailure: attempt.finish?.kind === 'error' || attempt.finish?.kind === 'aborted',
      });
  }
  async cancel(sessionId: string, attemptId: string): Promise<{ cancelled: boolean; revision: number }> {
    const run = this.runs.get(sessionId);
    if (run?.attempt.id === attemptId) {
      run.cancel();
      await run.done;
    }
    const attempt = this.storage.getAttempt(sessionId, attemptId);
    if (attempt?.status === 'running')
      throw new ContractError('请求由另一进程持有或等待原生结算恢复', 'run-owned-by-other-process');
    return { cancelled: attempt?.status === 'cancelled', revision: this.storage.getSession(sessionId).revision };
  }
  async close(): Promise<void> {
    this.closed = true;
    const runs = [...this.runs.values()];
    for (const run of runs) run.cancel();
    await Promise.all(runs.map(run => run.done));
  }
}

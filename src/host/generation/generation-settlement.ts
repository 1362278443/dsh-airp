import { randomUUID } from 'node:crypto';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { ContractError, jsonObject } from '../../shared/core/model.js';
import type { ApiError, Attempt, Candidate } from '../../shared/core/model.js';
import type { GenerationCheckpoint } from './generation-state.js';
import { Storage, RevisionConflict } from '../storage/storage.js';
import { replayableText } from '../../shared/core/message.js';

export type GenerationTerminalStatus = Exclude<Attempt['status'], 'running'>;
export type AssistantSettlementEvent = SessionEvent<'assistant/message' | 'assistant/attempt'>;
export interface GenerationTerminal {
  status: GenerationTerminalStatus;
  error?: unknown;
  event?: AssistantSettlementEvent;
  events?: AssistantSettlementEvent[];
  durableEvents?: readonly SessionEvent[];
}
export interface SettlementResult {
  attemptId: string;
  status: GenerationTerminalStatus;
  messageId: string | null;
  candidateId: string | null;
  revision: number;
  error: ApiError | null;
}
type PrepareSettlement = (
  attempt: Attempt,
  terminal: GenerationTerminal,
  signal: AbortSignal,
) => Promise<GenerationTerminal>;
type SettlementOwner = (
  attempt: Attempt,
  operation: () => Promise<SettlementResult>,
  signal: AbortSignal,
) => Promise<SettlementResult>;

/** All terminal paths commit the latest accepted checkpoint in one SQL transaction. */
export class GenerationSettlement {
  constructor(
    private readonly storage: Storage,
    private readonly prepare: PrepareSettlement,
    private readonly withGlobals: SettlementOwner,
    private readonly onCandidateSettled?: (sessionId: string, messageId: string, candidateId: string) => void | Promise<void>,
  ) {}

  private result(attempt: Attempt): SettlementResult {
    return {
      attemptId: attempt.id,
      status: attempt.status as GenerationTerminalStatus,
      messageId: attempt.native?.canonicalMessageId ?? null,
      candidateId: attempt.native?.canonicalVariantId ?? null,
      revision: this.storage.getSession(attempt.sessionId).revision,
      error: attempt.error,
    };
  }
  private assertCheckpointRevision(attempt: Attempt): void {
    const session = this.storage.getSession(attempt.sessionId);
    if (session.activeAttemptId !== attempt.id || session.revision !== attempt.startedRevision)
      throw new ContractError('请求结算版本已变化', 'storage-error');
  }
  async settleGeneration(
    attemptId: string,
    terminal: GenerationTerminal | GenerationTerminalStatus,
  ): Promise<SettlementResult> {
    const initial = this.storage.findAttempt(attemptId);
    if (!initial) throw new ContractError('生成请求不存在', 'not-found');
    if (initial.status !== 'running') return this.result(initial);
    const signal = AbortSignal.timeout(35_000); // Independent of model/tool cancellation.
    const settled = await this.withGlobals(
      initial,
      async () => {
        const current = this.storage.findAttempt(attemptId)!;
        if (current.status !== 'running') return this.result(current);
        this.assertCheckpointRevision(current);
        const base = current.execution as unknown as GenerationCheckpoint;
        if (base?.globals && base.globals.revision !== this.storage.getGlobals().revision)
          throw new RevisionConflict(this.storage.getGlobals().revision);
        const outcome = await this.prepare(
          current,
          typeof terminal === 'string' ? { status: terminal } : terminal,
          signal,
        );
        const latest = this.storage.findAttempt(attemptId)!;
        if (latest.status !== 'running') return this.result(latest);
        const checkpoint = latest.execution as unknown as GenerationCheckpoint;
        if (!checkpoint?.body || !latest.native) throw new ContractError('生成缺少新执行检查点', 'recovery-blocked');
        const imageExtra = latest.execution?.foregroundImageExtra;
        const imageData = imageExtra !== null && typeof imageExtra === 'object' && !Array.isArray(imageExtra) ? imageExtra : undefined;
        const changes = imageData?.airpCharChanges;
        const hasResult = checkpoint.body.text.length > 0 || (latest.variableSuccessCount ?? 0) > 0 || (Array.isArray(imageData?.airpImages) && imageData.airpImages.length > 0) || (changes !== null && typeof changes === 'object' && !Array.isArray(changes) && Array.isArray(changes?.ops) && changes.ops.length > 0);
        // Allocate once before commit, so a rolled back transaction uses the same identities.
        checkpoint.settlement ??= {
          messageId: hasResult
            ? latest.targetMessageId &&
              this.storage.getMessage(latest.sessionId, latest.targetMessageId).role === 'assistant'
              ? latest.targetMessageId
              : (latest.native.assistantMessageId ?? randomUUID())
            : null,
          candidateId: hasResult ? randomUUID() : null,
          status: outcome.status,
          committed: false,
        };
        if (!hasResult) { checkpoint.settlement.messageId = null; checkpoint.settlement.candidateId = null; }
        checkpoint.settlement.status = outcome.status;
        latest.execution = jsonObject(JSON.parse(JSON.stringify(checkpoint)));
        this.storage.saveAttempt(latest);
        return this.storage.transaction(() => {
          const attempt = this.storage.findAttempt(attemptId)!;
          if (attempt.status !== 'running') return this.result(attempt);
          const execution = attempt.execution as unknown as GenerationCheckpoint,
            identity = execution.settlement!;
          const session = this.storage.getSession(attempt.sessionId);
          this.assertCheckpointRevision(attempt);
          const last = this.storage.getLastMessage(session.id);
          if (
            attempt.action !== 'normal' &&
            (!last ||
              last.id !== attempt.targetMessageId ||
              (last.role === 'assistant' ? last.selectedCandidateId : null) !== attempt.targetVariantId ||
              (attempt.action === 'candidate' && last.role !== 'assistant'))
          )
            throw new ContractError('生成目标不再是末尾消息及候选', 'recovery-blocked');
          const globals = this.storage.getGlobals();
          if (globals.revision !== execution.globals.revision) throw new RevisionConflict(globals.revision);
          if (identity.candidateId && identity.messageId) {
            const rawText = attempt.rawReply ? replayableText(attempt.rawReply) : null;
            const candidate: Candidate = {
              id: identity.candidateId,
              text: execution.body.text,
              createdAt: Date.now(),
              source: 'model',
              ...(attempt.execution?.foregroundImageExtra ? { extra: jsonObject(attempt.execution.foregroundImageExtra) } : {}),
              stateAfter: {
                values: attempt.workingState.values,
                ...(attempt.workingState.mvu ? { mvu: attempt.workingState.mvu } : {}),
              },
              worldInfoTiming: attempt.workingState.worldInfoTiming,
              ...(attempt.reasoning ? { reasoning: attempt.reasoning } : {}),
              ...(outcome.status === 'completed' &&
              attempt.rawReply &&
              !attempt.outputTransformed &&
              execution.body.text === rawText
                ? { modelMessage: attempt.rawReply }
                : {}),
            };
            if (attempt.action !== 'normal' && last?.role === 'assistant') {
              last.candidates = attempt.action === 'regenerate' ? [candidate] : [...last.candidates, candidate];
              last.selectedCandidateId = candidate.id;
              this.storage.saveMessage(session.id, last.revision, last, {
                allowActiveAttempt: true,
                touchSession: false,
              });
            } else
              this.storage.insertMessage(
                session.id,
                {
                  id: identity.messageId,
                  sessionId: session.id,
                  position: (last?.position ?? -1) + 1,
                  revision: 1,
                  role: 'assistant',
                  speaker: attempt.resources.character.name,
                  candidates: [candidate],
                  selectedCandidateId: candidate.id,
                },
                { allowActiveAttempt: true, touchSession: false },
              );
          }
          const savedGlobals =
            JSON.stringify(globals.values) === JSON.stringify(execution.globals.values)
              ? globals
              : this.storage.saveGlobals(globals.revision, execution.globals.values);
          execution.globals = savedGlobals;
          identity.committed = true;
          attempt.native!.canonicalMessageId = identity.messageId;
          attempt.native!.canonicalVariantId = identity.candidateId;
          attempt.status = outcome.status;
          attempt.completedAt = Date.now();
          attempt.error =
            outcome.status === 'completed'
              ? null
              : {
                  code:
                    outcome.error instanceof ContractError
                      ? outcome.error.code
                      : outcome.status === 'cancelled'
                        ? 'cancelled'
                        : 'model-error',
                  message:
                    outcome.error instanceof Error
                      ? outcome.error.message
                      : String(
                          outcome.error ??
                            (outcome.status === 'cancelled'
                              ? '生成已取消'
                              : outcome.status === 'interrupted'
                                ? '上次生成在完成前中断'
                                : '生成失败'),
                        ),
                };
          attempt.execution = jsonObject(JSON.parse(JSON.stringify(execution)));
          session.activeAttemptId = null;
          session.updatedAt = Date.now();
          this.storage.saveSession(session.id, session.revision, session, { allowActiveAttempt: true });
          this.storage.saveAttempt(attempt);
          return this.result(attempt);
        });
      },
      signal,
    );
    if (settled.status === 'completed' && settled.messageId && settled.candidateId && this.onCandidateSettled)
      void Promise.resolve().then(() => this.onCandidateSettled!(initial.sessionId, settled.messageId!, settled.candidateId!)).catch(error => {
        console.error('AIRP background image notification failed:', error instanceof Error ? error.name : 'unknown error');
      });
    return settled;
  }

  async reconcileGeneration(
    attemptId: string,
    durableEvents: readonly SessionEvent[],
    error?: unknown,
    abandoned = false,
  ): Promise<SettlementResult> {
    const attempt = this.storage.findAttempt(attemptId);
    if (!attempt) throw new ContractError('生成请求不存在', 'not-found');
    if (attempt.status !== 'running') return this.result(attempt);
    const link = attempt.native,
      checkpoint = attempt.execution as unknown as GenerationCheckpoint;
    if (!link || !checkpoint?.body) throw new ContractError('生成缺少新执行检查点', 'recovery-blocked');
    const events = durableEvents.filter(
      (event): event is AssistantSettlementEvent =>
        (event.type === 'assistant/message' || event.type === 'assistant/attempt') && event.data.turn === link.turn,
    );
    for (const seq of [checkpoint.body.source?.eventSeq, checkpoint.processedEventSeq]) {
      if (seq !== undefined && seq !== null && !events.some(event => event.seq === seq))
        throw new ContractError('正文检查点未出现在持久原生轮次中', 'recovery-blocked');
    }
    const matching = events.filter(event => event.data.step === link.step);
    const event = link.settlementSeq === null ? matching[0] : matching.find(event => event.seq === link.settlementSeq);
    if (link.settlementSeq !== null && !event) throw new ContractError('原生结算未出现在持久记录中', 'storage-error');
    for (const step of checkpoint.steps) {
      const settled = events.filter(event => event.data.step === step.step);
      if (
        settled.length > 1 ||
        (step.settlementSeq !== null && !settled.some(event => event.seq === step.settlementSeq))
      )
        throw new ContractError('原生步骤结算身份不唯一或缺失', 'recovery-blocked');
    }
    if (
      events.some(
        event => !checkpoint.steps.some(step => step.step === event.data.step && step.turn === event.data.turn),
      )
    )
      throw new ContractError('原生步骤没有请求检查点', 'recovery-blocked');
    const inputs = durableEvents.filter(
      event => event.type === 'user/message' && event.data.id === link.inputMessageId,
    );
    const starts = durableEvents.filter(event => event.type === 'turn/start' && event.data.turn === link.turn);
    const ends = durableEvents.filter(event => event.type === 'turn/end' && event.data.turn === link.turn);
    if (inputs.length !== 1 || starts.length !== 1 || ends.length > 1)
      throw new ContractError('原生输入及轮次关联缺失或不唯一', 'recovery-blocked');
    const input = inputs[0],
      start = starts[0];
    const boundary = durableEvents
      .filter(event => event.seq > start.seq && (event.type === 'turn/start' || event.type === 'turn/end'))
      .sort((a, b) => a.seq - b.seq)[0];
    if (
      input.type !== 'user/message' ||
      JSON.stringify(input.data) !== JSON.stringify(link.inputMessage) ||
      input.seq <= start.seq ||
      (boundary && input.seq >= boundary.seq) ||
      events.some(event => event.seq <= start.seq || (boundary && event.seq >= boundary.seq))
    )
      throw new ContractError('原生输入身份、内容或轮次不匹配', 'recovery-blocked');
    const end = ends[0];
    const reason = end?.type === 'turn/end' ? end.data.reason : undefined;
    let status: GenerationTerminalStatus =
      reason?.kind === 'completed' || reason?.kind === 'max-tokens'
        ? 'completed'
        : reason?.kind === 'aborted'
          ? 'cancelled'
          : reason === undefined || reason.kind === 'interrupted'
            ? 'interrupted'
            : 'error';
    error ??=
      reason?.kind === 'error'
        ? new ContractError(`${reason.error.code}: ${reason.error.message}`, 'model-error')
        : undefined;
    if (abandoned) error ??= new ContractError('原生流未唯一持久结算', 'model-error');
    // A hook cancellation caused by processing failure is an error; user cancellation stays cancelled.
    if (error && !(reason?.kind === 'aborted' && reason.reason.kind === 'user')) status = 'error';
    return this.settleGeneration(attemptId, { status, error, event, events, durableEvents });
  }
}

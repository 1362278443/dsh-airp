import { ContractError, jsonObject } from '../../shared/core/model.js';
import type { ApiError, Attempt, JsonObject, LocalState } from '../../shared/core/model.js';
import type { ScriptResourceWrite, TemplateVariableState } from '../../shared/variables/script-variable-context.js';
import type { RuntimeResourceVariables } from '../../shared/core/message-runtime.js';
import type { Storage } from '../storage/storage.js';
import type { SPresetOutputSession } from '../../shared/preset/spreset.js';

export interface NativeStepIdentity {
  turn: number;
  step: number;
  attemptId?: string;
}
export interface GenerationStepCheckpoint {
  turn: number;
  step: number;
  attemptId: string | null;
  request: JsonObject | null;
  settlementSeq: number | null;
  eventType: 'assistant/message' | 'assistant/attempt' | null;
  nativeMessageIds?: string[];
  assistant?: JsonObject;
}
export interface GenerationCheckpoint {
  steps: GenerationStepCheckpoint[];
  templateState?: TemplateVariableState;
  globals: { revision: number; values: JsonObject };
  sessionRevision?: number;
  messageRevisions?: Record<string, number>;
  resourceVariables?: { preset: RuntimeResourceVariables; character: RuntimeResourceVariables };
  resourceWrites?: ScriptResourceWrite[];
  resourceSuccessCount?: number;
  toolReceipts: JsonObject[];
  nativeEventSeq: number | null;
  processedEventSeq: number | null;
  body: BodyCheckpoint;
  settlement?: {
    messageId: string | null;
    candidateId: string | null;
    status: Exclude<Attempt['status'], 'running'>;
    committed: boolean;
  };
}
export interface BodyCheckpoint extends SPresetOutputSession {
  /** Accepted text after template/macros/regexes, separate from preprocessor output. */
  text: string;
  /** Complete post-template source, settled once when the streamed reply is final. */
  mvuSource?: string;
  source: { eventSeq: number; blockIndex: number } | null;
  finalized: boolean;
  reason?: string;
  failure?: ApiError;
}

/** One turn owns this state. All saves first consume service-acknowledged checkpoints. */
export class GenerationWorkingState {
  checkpoint: GenerationCheckpoint;
  barrier: Promise<void> = Promise.resolve();
  private readonly controller = new AbortController();
  get signal(): AbortSignal {
    return this.controller.signal;
  }
  close(): void {
    this.controller.abort(new ContractError('生成检查点已停止', 'cancelled'));
  }
  canWrite(): boolean {
    if (this.signal.aborted) return false;
    this.reload();
    return this.attempt.status === 'running';
  }
  constructor(
    private readonly storage: Storage,
    readonly attempt: Attempt,
    templateState?: TemplateVariableState,
    globals?: GenerationCheckpoint['globals'],
    initialMetadata?: Pick<
      GenerationCheckpoint,
      'sessionRevision' | 'messageRevisions' | 'resourceVariables' | 'resourceWrites' | 'resourceSuccessCount'
    >,
  ) {
    this.checkpoint = (attempt.execution as unknown as GenerationCheckpoint) ?? {
      steps: [],
      ...(templateState ? { templateState: structuredClone(templateState) } : {}),
      globals: globals ?? { revision: storage.getGlobals().revision, values: storage.getGlobals().values },
      ...(initialMetadata ?? {}),
      toolReceipts: [],
      nativeEventSeq: null,
      processedEventSeq: null,
      body: { raw: '', output: '', hold: '', state: {}, text: '', source: null, finalized: false },
    };
  }
  get values(): JsonObject {
    return this.attempt.workingState.values;
  }
  get state(): LocalState {
    return this.attempt.workingState;
  }
  get successCount(): number {
    return this.attempt.variableSuccessCount ?? 0;
  }
  get templateState(): TemplateVariableState | undefined {
    return this.checkpoint.templateState;
  }
  reload(): void {
    const current = this.storage.getAttempt(this.attempt.sessionId, this.attempt.id);
    if (!current) throw new ContractError('生成请求不存在', 'not-found');
    Object.assign(this.attempt, current);
    if (current.execution) this.checkpoint = structuredClone(current.execution) as unknown as GenerationCheckpoint;
  }
  save(change: () => void): boolean {
    if (!this.canWrite()) return false;
    change();
    this.attempt.execution = jsonObject(JSON.parse(JSON.stringify(this.checkpoint)));
    this.storage.saveAttempt(this.attempt);
    return true;
  }
  async ready(signal?: AbortSignal): Promise<void> {
    const waiting = signal ? AbortSignal.any([this.signal, signal]) : this.signal;
    waiting.throwIfAborted();
    let abort!: () => void;
    try {
      await Promise.race([
        this.barrier,
        new Promise<never>((_, reject) => {
          abort = () => reject(waiting.reason);
          waiting.addEventListener('abort', abort, { once: true });
        }),
      ]);
    } finally {
      waiting.removeEventListener('abort', abort);
    }
    waiting.throwIfAborted();
    this.reload();
    if (this.attempt.status !== 'running') throw new ContractError('生成请求已结算', 'cancelled');
  }
  step(identity: NativeStepIdentity): GenerationStepCheckpoint {
    const step = this.checkpoint.steps.find(item => item.turn === identity.turn && item.step === identity.step);
    if (!step) throw new ContractError('原生步骤未绑定当前请求', 'model-error');
    return step;
  }
  admit(identity: NativeStepIdentity): void {
    if (identity.turn !== this.attempt.native!.turn) throw new ContractError('原生轮次身份不匹配', 'model-error');
    this.save(() => {
      if (!this.checkpoint.steps.some(item => item.step === identity.step))
        this.checkpoint.steps.push({
          turn: identity.turn,
          step: identity.step,
          attemptId: identity.attemptId ?? null,
          request: null,
          settlementSeq: null,
          eventType: null,
        });
      const link = this.attempt.native!;
      link.step = identity.step;
      link.attemptId = this.step(identity).attemptId;
      link.settlementSeq = this.step(identity).settlementSeq;
      link.eventType = this.step(identity).eventType;
    });
  }
}

import { initializationState } from '../../shared/core/message.js';
import type { FrozenVariableConfig, JsonObject, VariableRuntimeState } from '../../shared/core/model.js';
import type { RuntimeResourceVariables } from '../../shared/core/message-runtime.js';
import type {
  ScriptVariableInput, TemplateVariableMessage, TemplateVariableState,
} from '../../shared/variables/script-variable-context.js';
import type { VariableActor } from '../../shared/variables/variables.js';

export interface ScriptContextOptions {
  sessionId?: string;
  sessionRevision?: number;
  globalsRevision?: number;
  messageRevisions?: Record<string, number>;
  state?: VariableRuntimeState;
  globals?: JsonObject;
  configuration?: FrozenVariableConfig;
  messages?: TemplateVariableMessage[];
  templateState?: TemplateVariableState;
  targetMessageId?: string;
  targetCandidateId?: string;
  resourceVariables?: { preset: RuntimeResourceVariables; character: RuntimeResourceVariables };
  actor?: VariableActor;
  dryRun?: boolean;
}
/** Supply execution identity once; all script interfaces share this work state. */
export function createScriptContext(options: ScriptContextOptions = {}): ScriptVariableInput {
  const state = options.state ?? { values: {} };
  const initial = options.configuration ? initializationState(options.configuration) : { values: {} };
  const messages = options.messages ?? [];
  return {
    sessionId: options.sessionId ?? 'preview',
    sessionRevision: options.sessionRevision ?? 0,
    globalsRevision: options.globalsRevision ?? 0,
    actor: options.actor ?? 'user',
    state,
    globals: options.globals ?? {},
    messages,
    position: Math.max(-1, ...messages.map((message, index) => message.position ?? index)) + 1,
    runtime: options.templateState ?? {
      cache: state.values,
      ...(state.mvu === undefined ? {} : { cacheMvu: state.mvu }),
      initial: initial.values,
      initialSource: initial.values,
      ...(initial.mvu === undefined ? {} : { initialMvu: initial.mvu, initialSourceMvu: initial.mvu }),
      storyWrites: 0,
      globalWrites: 0,
      messageWrites: [],
    },
    ...(options.configuration ? { configuration: options.configuration } : {}),
    ...(options.targetMessageId ? { targetMessageId: options.targetMessageId } : {}),
    ...(options.targetCandidateId ? { targetCandidateId: options.targetCandidateId } : {}),
    ...(options.messageRevisions ? { messageRevisions: options.messageRevisions } : {}),
    ...(options.resourceVariables ? { resourceVariables: options.resourceVariables } : {}),
    freezeSnapshots: true,
    ...(options.dryRun ? { dryRun: true } : {}),
  };
}

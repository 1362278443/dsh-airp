import { sameVariableRevision, sameVariableSource, validateVariableSource } from '../variables/variables.js';
import type { VariableFullRead, VariableSource, VariableStateDelta, VariableWrite } from '../variables/variables.js';
import {
  arrayOf,
  enumValue,
  jsonObject,
  nonnegativeInteger,
  nullable,
  objectOf,
  optional,
  revisionValue,
  roleValue,
  sessionIdValue,
  stringValue,
  uuidValue,
  validateMvuRuntimeMetadata,
} from './model.js';
import type { Asset } from './model.js';
import type { JsonObject, JsonValue, Message, MessageRole, Validator, Candidate, MvuRuntimeMetadata } from './model.js';
import { applyVariableStatePatch } from '../variables/variable-runtime.js';
import { selectedCandidate, validateCandidate } from './message.js';
export type WorldbookSource =
  'session' | 'persona' | 'character-primary' | 'character-auxiliary' | 'character-settings' | 'preset' | 'global';

/** A floor index is only meaningful together with its session revision. */
export interface RuntimeMessage {
  message_id: number;
  id: string;
  revision: number;
  role: MessageRole;
  name: string;
  message: string;
  activeCandidateId: string | null;
  activeCandidateIndex: number;
  variables: JsonObject;
  mvu?: MvuRuntimeMetadata;
  extra: JsonObject;
  candidates: Candidate[];
}
export function projectRuntimeMessage(message: Message, state: Pick<RuntimeMessage, 'variables' | 'mvu'>): RuntimeMessage {
  const candidate = message.role === 'assistant' ? selectedCandidate(message) : null;
  return {
    message_id: message.position,
    id: message.id,
    revision: message.revision,
    role: message.role,
    name: message.speaker,
    message: candidate?.text ?? (message.role === 'user' ? message.text : ''),
    activeCandidateId: candidate?.id ?? null,
    activeCandidateIndex: candidate && message.role === 'assistant' ? message.candidates.indexOf(candidate) : 0,
    variables: state.variables,
    ...(state.mvu === undefined ? {} : { mvu: state.mvu }),
    extra: message.role === 'user' ? message.extra : candidate?.extra ?? {},
    candidates: message.role === 'assistant' ? message.candidates : [],
  };
}
export interface RuntimeWorldbook {
  id: string;
  name: string;
  revision: number;
  sources: WorldbookSource[];
  data: JsonObject;
}
export interface RuntimeResourceVariables {
  id: string | null;
  revision: number;
  contentHash: string;
  values: JsonObject;
}
export interface RuntimeResourceVariableWrite extends RuntimeResourceVariables {
  warnings?: string[];
}
export function resourceVariablesFromAsset(asset: Asset | null): RuntimeResourceVariables {
  const plain = (value: JsonValue | undefined): JsonObject | undefined =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
  const data = asset?.kind === 'character' ? plain(asset.data.data) : asset?.data;
  const values = plain(plain(plain(data?.extensions)?.tavern_helper)?.variables) ?? {};
  return { id: asset?.id ?? null, revision: asset?.revision ?? 1, contentHash: asset?.contentHash ?? '', values };
}
export interface RuntimeSnapshot {
  sessionId: string;
  revision: number;
  messages: RuntimeMessage[];
  variables: JsonObject;
  mvu?: MvuRuntimeMetadata;
  variableSource: VariableSource;
  variableSchema: JsonObject;
  resourceVariables: { character: RuntimeResourceVariables; preset: RuntimeResourceVariables };
  globals: JsonObject;
  globalsRevision: number;
  characterData: JsonObject;
  presetData: JsonObject;
  worldbooks: RuntimeWorldbook[];
}
export interface MessageRuntimeRequest {
  sessionId: string;
  expectedRevision: number;
  method: string;
  args: JsonObject;
  responseMode?: 'result';
}
export interface MessageRuntimeResult {
  snapshot?: RuntimeSnapshot;
  result?: JsonValue;
  historyBefore?: number;
}
export interface RuntimeHistoryPage {
  messages: RuntimeMessage[];
  historyBefore?: number;
}
export const validateRuntimeMessage = objectOf<RuntimeMessage>({
  message_id: nonnegativeInteger,
  id: uuidValue,
  revision: revisionValue,
  role: roleValue,
  name: stringValue,
  message: stringValue,
  activeCandidateId: nullable(uuidValue),
  activeCandidateIndex: nonnegativeInteger,
  variables: jsonObject,
  mvu: optional(validateMvuRuntimeMetadata),
  extra: jsonObject,
  candidates: arrayOf(validateCandidate),
});
const validateResourceVariables = objectOf<RuntimeResourceVariables>({
  id: nullable(uuidValue),
  revision: revisionValue,
  contentHash: stringValue,
  values: jsonObject,
});
export const validateRuntimeSnapshot = objectOf<RuntimeSnapshot>({
  sessionId: sessionIdValue,
  revision: revisionValue,
  messages: arrayOf(validateRuntimeMessage),
  variables: jsonObject,
  mvu: optional(validateMvuRuntimeMetadata),
  variableSource: validateVariableSource,
  variableSchema: jsonObject,
  resourceVariables: objectOf({ character: validateResourceVariables, preset: validateResourceVariables }),
  globals: jsonObject,
  globalsRevision: revisionValue,
  characterData: jsonObject,
  presetData: jsonObject,
  worldbooks: arrayOf(
    objectOf<RuntimeWorldbook>({
      id: uuidValue,
      name: stringValue,
      revision: revisionValue,
      sources: arrayOf(
        enumValue([
          'session',
          'persona',
          'character-primary',
          'character-auxiliary',
          'character-settings',
          'preset',
          'global',
        ]),
      ),
      data: jsonObject,
    }),
  ),
});
export const validateMessageRuntimeRequest: Validator<MessageRuntimeRequest> = objectOf<MessageRuntimeRequest>({
  sessionId: sessionIdValue,
  expectedRevision: revisionValue,
  method: stringValue,
  args: jsonObject,
  responseMode: optional(enumValue(['result'] as const)),
});
export const isRuntimeResultQuery = (method: string): boolean =>
  ['getChatMessages', 'getVariables', 'getWorldbook', 'getWorldbooks', 'mvuParseMessage', 'mvuParseCommands'].includes(method);

/** Locate the exact state identity without assembling an upstream packet. */
export function runtimeVariableRead(snapshot: RuntimeSnapshot, source: VariableSource): VariableFullRead | null {
  if (source.type === 'global')
    return {
      kind: 'all',
      values: snapshot.globals,
      source,
      revision: { type: 'global', revision: snapshot.globalsRevision },
    };
  const message = source.type === 'message' ? snapshot.messages.find(item => item.id === source.messageId) : undefined;
  const candidate =
    source.type === 'message' ? message?.candidates.find(item => item.id === source.candidateId) : undefined;
  if (
    (source.type === 'message' && !candidate) ||
    (source.type === 'initialization' && !sameVariableSource(source, snapshot.variableSource))
  )
    return null;
  const state = candidate?.stateAfter ?? {
    values: snapshot.variables,
    ...(snapshot.mvu === undefined ? {} : { mvu: snapshot.mvu }),
  };
  return {
    kind: 'all',
    ...state,
    schema: snapshot.variableSchema,
    source,
    revision: {
      type: 'session',
      sessionRevision: snapshot.revision,
      source,
      ...(message ? { messageRevision: message.revision } : {}),
    },
  };
}
/** Returns null on a disconnected revision: the caller must fetch a snapshot. */
export function applyRuntimeVariableDelta(
  snapshot: RuntimeSnapshot,
  delta: VariableStateDelta,
): RuntimeSnapshot | null {
  const read = runtimeVariableRead(snapshot, delta.source);
  if (!read || !sameVariableRevision(read.revision, delta.baseRevision)) return null;
  const { values: _values, mvu: _mvu, ...envelope } = read;
  const next = confirmRuntimeVariableWrite(snapshot, {
    ...envelope,
    ...applyVariableStatePatch(read, delta.patches),
    revision: delta.revision,
    succeeded: [],
    failed: [],
  });
  return delta.schema === undefined ? next : { ...next, variableSchema: delta.schema };
}
export function confirmRuntimeVariableWrite(snapshot: RuntimeSnapshot, write: VariableWrite): RuntimeSnapshot {
  const { source, revision } = write;
  if (revision.type === 'global')
    return revision.revision >= snapshot.globalsRevision
      ? { ...snapshot, globals: write.values, globalsRevision: revision.revision }
      : snapshot;
  if (revision.sessionRevision < snapshot.revision) return snapshot;
  const state = { values: write.values, ...(write.mvu === undefined ? {} : { mvu: write.mvu }) };
  let inherited = false;
  const messages = snapshot.messages.map(message => {
    if (source.type === 'message' && message.id === source.messageId) {
      const selected = message.activeCandidateId === source.candidateId;
      inherited = selected;
      const next = {
        ...message,
        revision: revision.messageRevision ?? message.revision,
        candidates: message.candidates.map(candidate =>
          candidate.id === source.candidateId ? { ...candidate, stateAfter: state } : candidate,
        ),
      };
      if (selected) {
        next.variables = write.values;
        if (write.mvu === undefined) delete next.mvu;
        else next.mvu = write.mvu;
      }
      return next;
    }
    if (message.role === 'assistant') inherited = false;
    if (!inherited) return message;
    const next = { ...message, variables: write.values };
    if (write.mvu === undefined) delete next.mvu;
    else next.mvu = write.mvu;
    return next;
  });
  const effective = sameVariableSource(snapshot.variableSource, source);
  const next = { ...snapshot, revision: revision.sessionRevision, messages };
  if (effective) {
    next.variables = write.values;
    if (write.mvu === undefined) delete next.mvu;
    else next.mvu = write.mvu;
  }
  return next;
}

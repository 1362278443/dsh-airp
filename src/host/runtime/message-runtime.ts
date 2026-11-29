import { validateMvuCommand } from '../../shared/mvu/mvu.js';
import {
  arrayOf,
  ContractError,
  enumValue,
  jsonObject,
  jsonValue,
  nonnegativeInteger,
  revisionValue,
  stringValue,
  uuidValue,
} from '../../shared/core/model.js';
import { validateVariableRuntimeState } from '../../shared/core/model.js';
import { toMvuPacket, fromMvuPacket } from '../../shared/mvu/mvu-packet.js';
import type { Asset, BrowserView, JsonObject, JsonValue, Message, Session, Candidate } from '../../shared/core/model.js';
import { selectedCandidate } from '../../shared/core/message.js';
import { projectRuntimeMessage, resourceVariablesFromAsset, validateMessageRuntimeRequest } from '../../shared/core/message-runtime.js';
import type {
  MessageRuntimeRequest,
  MessageRuntimeResult,
  RuntimeHistoryPage,
  RuntimeResourceVariableWrite,
  RuntimeSnapshot,
} from '../../shared/core/message-runtime.js';
import type { Storage, StorageSnapshot } from '../storage/storage.js';
import type { RpcOperations, SessionView } from '../../shared/core/protocol.js';
import type { VariableService } from '../variables/service.js';
import type { VariableTarget } from '../../shared/variables/variables.js';
import type { AssetService } from '../assets/assets.js';
import { RevisionConflict } from '../storage/storage.js';
interface MessageRuntimeSessions {
  storage: Storage;
  variables: VariableService;
  assets: AssetService;
  editMessage(
    sessionId: string,
    expectedRevision: number,
    messageId: string,
    text: string,
    view?: BrowserView,
    signal?: AbortSignal,
  ): Promise<SessionView>;
  selectVariant(
    request: RpcOperations['selectVariant']['request'],
    view?: BrowserView,
    signal?: AbortSignal,
  ): Promise<SessionView>;
}

function projectRuntimeMessages(snapshot: StorageSnapshot): RuntimeSnapshot['messages'] {
  let state = snapshot.precedingState;
  return snapshot.messages.map(message => {
    const candidate = message.role === 'assistant' ? selectedCandidate(message) : null;
    if (candidate) state = { ...candidate.stateAfter, worldInfoTiming: candidate.worldInfoTiming };
    return projectRuntimeMessage(message, { variables: state.values, mvu: state.mvu });
  });
}
export async function readRuntimeHistoryPage(
  storage: Storage,
  input: RpcOperations['getRuntimeHistoryPage']['request'],
  signal?: AbortSignal,
): Promise<RuntimeHistoryPage> {
  const snapshot = await storage.readSnapshot(input.sessionId, { beforePosition: input.beforePosition });
  signal?.throwIfAborted();
  if (snapshot.session.revision !== input.expectedRevision) throw new RevisionConflict(snapshot.session.revision);
  return { messages: projectRuntimeMessages(snapshot), historyBefore: snapshot.historyBefore };
}

/** Pure snapshot projection: display processing and script execution never run here. */
export function buildRuntimeSnapshot(snapshot: StorageSnapshot): RuntimeSnapshot {
  const { session, globals, resources } = snapshot;
  return structuredClone({
    sessionId: session.id,
    revision: session.revision,
    messages: projectRuntimeMessages(snapshot),
    variables: snapshot.state.values,
    ...(snapshot.state.mvu === undefined ? {} : { mvu: snapshot.state.mvu }),
    variableSource: snapshot.variableSource,
    variableSchema: session.variableDefinition.schema,
    resourceVariables: {
      character: resourceVariablesFromAsset(snapshot.variableResources.character),
      preset: resourceVariablesFromAsset(snapshot.variableResources.preset),
    },
    globals: globals.values,
    globalsRevision: globals.revision,
    characterData: resources.character.data,
    presetData: resources.preset.data,
    worldbooks: resources.worldbooks.map(book => ({
      id: book.id,
      name: book.name,
      revision: book.revision,
      sources: snapshot.worldbooks.find(item => item.id === book.id)?.sources ?? [],
      data: book.data,
    })),
  });
}
function assertMutable(session: Session, expectedRevision: number): void {
  if (session.revision !== expectedRevision) throw new RevisionConflict(session.revision);
  if (session.activeAttemptId) throw new ContractError('会话正在生成中', 'busy');
}
function targetMessage(
  storage: Storage,
  sessionId: string,
  args: JsonObject,
  requireCandidate: boolean,
): { message: Message; variant: Candidate | null } {
  const id = args.messageId;
  const message =
    typeof id === 'number'
      ? storage.getMessageAtPosition(sessionId, nonnegativeInteger(id, 'args.messageId'))
      : storage.getMessage(sessionId, uuidValue(id, 'args.messageId'));
  if (message.role === 'user') {
    if (requireCandidate) throw new ContractError('用户消息没有候选快照', 'no-snapshot');
    return { message, variant: null };
  }
  const candidateId =
    args.candidateId === undefined && !requireCandidate
      ? message.selectedCandidateId
      : uuidValue(args.candidateId, 'args.candidateId');
  const variant = message.candidates.find(item => item.id === candidateId);
  if (!variant) throw new ContractError('候选不属于当前消息');
  return { message, variant };
}
type VariableMode = 'replaceVariables' | 'updateVariables' | 'insertVariables';
/** update recursively merges objects; insert only fills missing leaves. Arrays are whole values. */
function mergeVariables(current: JsonObject, patch: JsonObject, mode: VariableMode): JsonObject {
  if (mode === 'replaceVariables') return structuredClone(patch);
  const result = structuredClone(current);
  for (const [key, value] of Object.entries(patch)) {
    const existing = Object.hasOwn(result, key) ? result[key] : undefined;
    const currentObject = existing !== null && typeof existing === 'object' && !Array.isArray(existing) ? existing : undefined,
      patchObject = value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
    if (currentObject && patchObject)
      Object.defineProperty(result, key, {
        value: mergeVariables(currentObject, patchObject, mode),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    else if (mode === 'updateVariables' || existing === undefined)
      Object.defineProperty(result, key, {
        value: structuredClone(value),
        enumerable: true,
        writable: true,
        configurable: true,
      });
  }
  return result;
}
export const isMessageRuntimeMutation = (method: string): boolean =>
  ['replaceVariables', 'updateVariables', 'insertVariables', 'editMessage', 'selectVariant'].includes(method);
export async function executeMessageRuntime(
  sessions: MessageRuntimeSessions,
  input: MessageRuntimeRequest,
  signal?: AbortSignal,
): Promise<MessageRuntimeResult> {
  const request = validateMessageRuntimeRequest(input),
    { sessionId, expectedRevision, method, args } = request;
  signal?.throwIfAborted();
  const storage = sessions.storage;
  if (method === 'getSnapshot' && args.paged === true) {
    const snapshot = await storage.readSnapshot(sessionId, {});
    signal?.throwIfAborted();
    return { snapshot: buildRuntimeSnapshot(snapshot), historyBefore: snapshot.historyBefore };
  }
  const resultOnly = request.responseMode === 'result';
  const metadataOnly = resultOnly && ['getVariables', 'getWorldbook', 'getWorldbooks'].includes(method);
  const snapshot = await storage.readSnapshot(sessionId, metadataOnly ? 'metadata' : 'prompt');
  if (
    isMessageRuntimeMutation(method) &&
    !(method !== 'editMessage' && method !== 'selectVariant' && args.scope === 'global')
  )
    assertMutable(snapshot.session, expectedRevision);
  if (method === 'replaceResourceVariables') {
    const type = enumValue(['preset', 'character'] as const)(args.type, 'args.type'),
      id = uuidValue(args.id, 'args.id');
    if (id !== (type === 'preset' ? snapshot.resources.preset.id : snapshot.session.characterId))
      throw new ContractError('变量字典不属于当前使用的资源');
    let runtime = buildRuntimeSnapshot(snapshot);
    const asset = await sessions.assets.replaceVariableDictionary(
      type,
      id,
      revisionValue(args.expectedRevision, 'args.expectedRevision'),
      stringValue(args.expectedContentHash, 'args.expectedContentHash'),
      args.values,
    );
    const result: RuntimeResourceVariableWrite = resourceVariablesFromAsset(asset);
    runtime.resourceVariables[type] = structuredClone(result);
    try {
      runtime = buildRuntimeSnapshot(await storage.readSnapshot(sessionId, 'prompt'));
    } catch (error) {
      result.warnings = [`资源变量已保存，页面历史刷新失败：${error instanceof Error ? error.message : String(error)}`];
    }
    return { ...(resultOnly ? {} : { snapshot: runtime }), result: jsonValue(result) };
  }
  if (method === 'replaceVariables' || method === 'updateVariables' || method === 'insertVariables') {
    const scope = enumValue(['local', 'global', 'message'])(args.scope, 'args.scope'),
      patch = jsonObject(args.variables, 'args.variables');
    const resolved = scope === 'message' ? targetMessage(storage, sessionId, args, true) : null;
    const target: VariableTarget =
      scope === 'global'
        ? { type: 'global' }
        : scope === 'message'
          ? { type: 'message', messageId: resolved!.message.id, candidateId: resolved!.variant!.id }
          : { type: 'session' };
    const context = { actor: 'user' as const, sessionId };
    const read = await sessions.variables.read(context, { target });
    if (read.kind !== 'all') throw new ContractError('无效的变量读取');
    const revision =
      read.revision.type === 'global'
        ? { type: 'global' as const, revision: revisionValue(args.globalsRevision, 'args.globalsRevision') }
        : { ...read.revision, sessionRevision: expectedRevision };
    const merged = mergeVariables(toMvuPacket(read), patch, method),
      state = read.mvu === undefined ? { values: merged } : fromMvuPacket(merged, read);
    const result = await sessions.variables.replace(context, { target, expectedRevision: revision, ...state }, signal);
    if (result.failed.length) throw new ContractError(result.failed.map(item => item.reason).join('; '));
    return { snapshot: buildRuntimeSnapshot(await storage.readSnapshot(sessionId, 'prompt')) };
  }
  if (method === 'editMessage') {
    const { message, variant } = targetMessage(storage, sessionId, args, false);
    if (message.role === 'assistant' && variant?.id !== message.selectedCandidateId)
      throw new ContractError('正文编辑只能针对当前已选候选');
    await sessions.editMessage(
      sessionId,
      expectedRevision,
      message.id,
      stringValue(args.text, 'args.text'),
      undefined,
      signal,
    );
    return { snapshot: buildRuntimeSnapshot(await storage.readSnapshot(sessionId, 'prompt')) };
  }
  if (method === 'selectVariant') {
    const { message } = targetMessage(storage, sessionId, args, false);
    await sessions.selectVariant(
      { sessionId, expectedRevision, messageId: message.id, variantId: uuidValue(args.variantId, 'args.variantId') },
      undefined,
      signal,
    );
    return { snapshot: buildRuntimeSnapshot(await storage.readSnapshot(sessionId, 'prompt')) };
  }
  const runtime = buildRuntimeSnapshot(snapshot);
  const reply = (result: JsonValue): MessageRuntimeResult => ({ ...(resultOnly ? {} : { snapshot: runtime }), result });
  if (method === 'mvuParseMessage' || method === 'mvuParseCommands') {
    const compatibility = snapshot.session.variableDefinition.mvu;
    if (!compatibility) throw new ContractError('当前会话未采用 MVU 兼容配置');
    const commands =
      args.commands === undefined ? undefined : arrayOf(validateMvuCommand)(args.commands, 'args.commands');
    const messagePhase =
      args.messagePhase === undefined
        ? undefined
        : enumValue(['begin', 'command', 'end'] as const)(args.messagePhase, 'args.messagePhase');
    const messageBefore =
      args.messageBefore === undefined
        ? undefined
        : validateVariableRuntimeState(args.messageBefore, 'args.messageBefore');
    let state = validateVariableRuntimeState(args.state, 'args.state'),
      text = stringValue(args.text, 'args.text');
    if (method === 'mvuParseCommands' || commands === undefined) {
      const resolved = await sessions.variables.resolveMvuMessageText(
        {
          text,
          role: 'assistant',
          mode: 'accept',
          variableActor: 'user',
          variableConfiguration: {
            variableDefinition: snapshot.session.variableDefinition,
            initialization: snapshot.session.initialization,
          },
          state: { ...state, worldInfoTiming: {} },
          globals: snapshot.globals.values,
          resources: snapshot.resources,
          view: { isMobile: false, firstDisplayedMessageId: null, inputText: '' },
          sessionId,
          metadata: snapshot.session.metadata,
          messages: runtime.messages.map(message => ({
            id: message.id,
            role: message.role,
            speaker: message.name,
            text: message.message,
            legacyExtra: message.extra,
            position: message.message_id,
            variables: message.variables,
            ...(message.mvu === undefined ? {} : { mvu: message.mvu }),
            ...(message.activeCandidateId ? { candidateId: message.activeCandidateId } : {}),
          })),
        },
        snapshot.session.initialization.stamp,
        signal,
      );
      state = {
        values: resolved.nextState.values,
        ...(resolved.nextState.mvu === undefined ? {} : { mvu: resolved.nextState.mvu }),
      };
      text = resolved.mvuSource ?? resolved.text;
    }
    const result =
      method === 'mvuParseCommands'
        ? await sessions.variables.parseMvuCommands(
            compatibility,
            state,
            text,
            snapshot.session.initialization.stamp,
            signal,
          )
        : await sessions.variables.parseMvuMessage(
            compatibility,
            state,
            text,
            snapshot.session.initialization.stamp,
            signal,
            { commands, messagePhase, messageBefore },
          );
    return reply(jsonValue(result));
  }
  if (method === 'getSnapshot') return { snapshot: runtime };
  if (method === 'getChatMessages')
    return reply(jsonValue(
        runtime.messages.map(message => ({
          ...message,
          variables: toMvuPacket({ values: message.variables, mvu: message.mvu }),
        })),
    ));
  if (method === 'getVariables') {
    const scope = enumValue(['local', 'global', 'message'])(args.scope, 'args.scope');
    let variables: JsonObject;
    if (scope === 'local')
      variables = toMvuPacket({
        values: runtime.variables,
        ...(runtime.mvu === undefined ? {} : { mvu: runtime.mvu }),
      });
    else if (scope === 'global') variables = runtime.globals;
    else {
      const target = targetMessage(storage, sessionId, args, false);
      variables = toMvuPacket(
        target.variant?.stateAfter ?? (await storage.getWorkingState(sessionId, target.message.position)),
      );
    }
    return reply(structuredClone(variables));
  }
  if (method === 'getWorldbooks') return reply(jsonValue(runtime.worldbooks));
  if (method === 'getWorldbook') {
    const book =
      args.id !== undefined
        ? runtime.worldbooks.find(item => item.id === uuidValue(args.id, 'args.id'))
        : runtime.worldbooks.find(item => item.name === stringValue(args.name, 'args.name'));
    if (!book) throw new ContractError('世界书未绑定到当前会话或不存在', 'not-found');
    return reply(structuredClone(book.data));
  }
  throw new ContractError(`Unsupported message runtime method: ${method}`);
}

import { randomUUID } from 'node:crypto';
import { ContractError } from '../../shared/core/model.js';
import type {
  Asset,
  BrowserView,
  EvaluationStamp,
  JsonObject,
  Message,
  ModelSelection,
  Session,
  SessionData,
  Settings,
  Candidate,
} from '../../shared/core/model.js';
import { selectedCandidate } from '../../shared/core/message.js';
import { rawDisplayMessage } from '../../shared/core/compat.js';
import type { ActiveMessage, DisplayInput, DisplayMessage, InitialVariablesResult, ProcessedMessage } from '../../shared/core/compat.js';
import type { RpcOperations, SessionResourcesPatch, SessionView } from '../../shared/core/protocol.js';
import { Storage, RevisionConflict } from '../storage/storage.js';
import { AssetService } from '../assets/assets.js';
import { CompatRunner } from './compat-runner.js';
import { collectWorldbookSources } from '../storage/worldbook-sources.js';
import { buildRuntimeSnapshot, executeMessageRuntime } from './message-runtime.js';
import type { MessageRuntimeRequest, MessageRuntimeResult } from '../../shared/core/message-runtime.js';
import { VariableService } from '../variables/service.js';
import { requiresDisplayProcessing } from './template-pipeline.js';
import {
  characterOpenings,
  characterVariableDefinition,
  freezeVariableConfiguration,
  initializeOpening,
} from '../variables/initialization.js';

export const evaluationStamp = (): EvaluationStamp => ({ nowMs: Date.now(), randomSeed: randomUUID() });
export const defaultView = (): BrowserView => ({ isMobile: false, firstDisplayedMessageId: null, inputText: '' });
export function projectMessages(
  messages: Message[],
  includeVariables = true,
  initial: JsonObject = {},
  times: ReadonlyMap<string, number> = new Map(),
): ActiveMessage[] {
  return messages.map(message => {
    const candidate = message.role === 'assistant' ? selectedCandidate(message) : null;
    return {
      ...(includeVariables && candidate && message.role === 'assistant'
        ? {
            variables: structuredClone(candidate.stateAfter.values),
            ...(candidate.stateAfter.mvu ? { mvu: structuredClone(candidate.stateAfter.mvu) } : {}),
            candidateId: candidate.id,
            candidateVariables: message.candidates.map(item => ({
              id: item.id,
              values: structuredClone(item.stateAfter.values),
              ...(item.stateAfter.mvu ? { mvu: structuredClone(item.stateAfter.mvu) } : {}),
            })),
          }
        : {}),
      position: message.position,
      id: message.id,
      role: message.role,
      speaker: message.speaker,
      text: candidate?.text ?? (message.role === 'user' ? message.text : ''),
      legacyExtra: {
        ...(message.role === 'user' ? message.extra : candidate?.extra),
        ...(candidate?.reasoning ? { reasoning: candidate.reasoning } : {}),
      },
      variantIndex: candidate && message.role === 'assistant' ? message.candidates.indexOf(candidate) : 0,
      variantCount: message.role === 'assistant' ? message.candidates.length : 1,
      ...(candidate
        ? { createdAt: candidate.createdAt }
        : times.has(message.id)
          ? { createdAt: times.get(message.id) }
          : {}),
    };
  });
}
export interface SessionModels {
  defaultSelection(): ModelSelection;
  validate(selection: ModelSelection, signal?: AbortSignal): Promise<unknown>;
}
export class Sessions {
  readonly variables: VariableService;
  constructor(
    readonly storage: Storage,
    readonly assets: AssetService,
    readonly runner: CompatRunner,
    private readonly models: SessionModels,
  ) {
    this.variables = new VariableService(storage, runner);
  }
  async messageRuntime(request: MessageRuntimeRequest, signal?: AbortSignal): Promise<MessageRuntimeResult> {
    return executeMessageRuntime(this, request, signal);
  }
  async getSession(
    sessionId: string,
    view = defaultView(),
    signal?: AbortSignal,
    page: { beforePosition?: number; limit?: number } = {},
    projectionIds?: string[],
  ): Promise<SessionView> {
    const snapshot = await this.storage.readSnapshot(sessionId, 'metadata'),
      messagesPage = projectionIds
        ? {
            messages: projectionIds.map(id => this.storage.getMessage(sessionId, id)),
            hasMore: false,
            beforePosition: null,
          }
        : this.storage.getMessagesPage(sessionId, page);
    snapshot.messages = messagesPage.messages;
    const first = snapshot.messages[0];
    snapshot.precedingState = !first
      ? structuredClone(snapshot.state)
      : first.role === 'assistant'
        ? { ...selectedCandidate(first).stateAfter, worldInfoTiming: selectedCandidate(first).worldInfoTiming }
        : await this.storage.getWorkingState(sessionId, first.position);
    const lastPosition = this.storage.getLastMessage(sessionId)?.position ?? -1;
    const projectPage = (withContext: boolean) => {
      const times = withContext && snapshot.messages.some(message => message.role === 'user')
        ? this.storage.getUserMessageTimes(sessionId)
        : undefined;
      return projectMessages(snapshot.messages, withContext, {}, times).map(message => ({
        ...message,
        depth: lastPosition - message.position!,
      }));
    };
    const messages = projectPage(false);
    let display: DisplayMessage[];
    const warnings: string[] = [];
    try {
      if (signal?.aborted) throw new ContractError('操作已取消', 'cancelled');
      const { resources } = snapshot;
      const { metadata } = snapshot.session;
      if (requiresDisplayProcessing({ messages, resources, metadata })) {
        const input: DisplayInput = {
          messages: projectPage(true),
          variableMessages: this.storage.getTemplateVariableMessages(sessionId),
          variableConfiguration: {
            variableDefinition: snapshot.session.variableDefinition,
            initialization: snapshot.session.initialization,
          },
          sessionId,
          resources,
          metadata,
          state: snapshot.state,
          globals: snapshot.globals.values,
          view,
        };
        display = await this.runner.run<DisplayMessage[]>('display', input, evaluationStamp(), signal);
        for (const message of display) warnings.push(...(message.warnings ?? []));
      } else display = messages.map(rawDisplayMessage);
    } catch (error) {
      if (signal?.aborted) throw error;
      display = messages.map(rawDisplayMessage);
      warnings.push(`显示处理失败，已显示原文：${error instanceof Error ? error.message : String(error)}`);
    }
    await this.variables.refresh(sessionId);
    return {
      session: snapshot.session,
      messages: snapshot.messages,
      hasMore: messagesPage.hasMore,
      beforePosition: messagesPage.beforePosition,
      variables: snapshot.state.values,
      ...(snapshot.state.mvu ? { mvu: snapshot.state.mvu } : {}),
      display,
      globalsRevision: snapshot.globals.revision,
      globals: snapshot.globals.values,
      warnings,
      worldbooks: snapshot.worldbooks,
      runtime: buildRuntimeSnapshot(snapshot),
    };
  }
  async getMessagesForProjection(sessionId: string, ids: string[]): Promise<SessionView> {
    return this.getSession(sessionId, defaultView(), undefined, {}, ids);
  }
  private async prepareOpenings(
    character: Asset,
    preset: Asset,
    settings: Settings,
    model: ModelSelection,
    view: BrowserView,
    signal?: AbortSignal,
  ) {
    const now = Date.now();
    const data: SessionData = {
      metadata: {
        title: character.name,
        worldbookIds: [],
        legacy: {},
      },
      characterId: character.id,
      model,
      createdAt: now,
      variableDefinition: {
        formatVersion: 1,
        schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      },
      initialization: {
        sharedSource: 'empty',
        sharedState: { values: {} },
        openings: [],
        openingId: null,
        stamp: evaluationStamp(),
      },
    };
    const templates = characterOpenings(character),
      warnings: string[] = [];
    const globals = this.storage.getGlobals(),
      persona = settings.data.defaultPersonaId ? this.storage.getAsset(settings.data.defaultPersonaId, 'persona') : null;
    const worldbooks = [
      ...collectWorldbookSources(
        data,
        character.bindings,
        preset.bindings,
        persona?.bindings ?? null,
        settings.data,
      ).keys(),
    ].map(id => this.storage.getAsset(id, 'worldbook'));
    const resources = { character, preset, persona, worldbooks, settings };
    const candidates: Candidate[] = [];
    const definition = characterVariableDefinition(character);
    const resolvedSource =
      !definition.mvu && Object.hasOwn(definition, 'initialValues')
        ? undefined
        : await this.runner.run<InitialVariablesResult>(
            'initialization',
            {
              resources,
              metadata: data.metadata,
              globals: globals.values,
            },
            data.initialization.stamp,
            signal,
          );
    const config = freezeVariableConfiguration(character, worldbooks, data.initialization.stamp, resolvedSource);
    Object.assign(data, config);
    for (const [index, template] of templates.entries()) {
      const openingId = config.initialization.openings[index].id,
        state = await initializeOpening(config, openingId, this.runner, signal);
      if (!template.trim()) continue;
      const processed = await this.runner.run<ProcessedMessage>(
        'process',
        {
          text: template,
          role: 'assistant',
          mode: 'accept',
          variableActor: 'user',
          variableConfiguration: { ...config, initialization: { ...config.initialization, openingId } },
          state: { ...state, worldInfoTiming: {} },
          globals: globals.values,
          resources,
          metadata: data.metadata,
          messages: [],
          view,
        },
        config.initialization.stamp,
        signal,
      );
      warnings.push(...processed.warnings);
      candidates.push({
        id: randomUUID(),
        openingId,
        text: processed.text,
        createdAt: now,
        source: 'greeting',
        stateAfter: {
          values: processed.nextState.values,
          ...(processed.nextState.mvu ? { mvu: processed.nextState.mvu } : {}),
        },
        worldInfoTiming: processed.nextState.worldInfoTiming,
      });
    }
    if (!candidates.length) await initializeOpening(config, config.initialization.openingId, this.runner, signal);
    return { data, resources, candidates, globals, warnings };
  }
  async previewOpenings(
    characterId: string,
    view = defaultView(),
    signal?: AbortSignal,
  ): Promise<RpcOperations['previewOpenings']['result']> {
    const character = this.storage.getAsset(characterId, 'character');
    const openings: RpcOperations['previewOpenings']['result']['openings'] = [];
    if (characterOpenings(character).some(text => !!text.trim())) {
      const settings = this.storage.getSettings();
      if (!settings.data.defaultPresetId) throw new ContractError('请先选择全局预设');
      const preset = this.storage.getAsset(settings.data.defaultPresetId, 'preset');
      const prepared = await this.prepareOpenings(character, preset, settings, this.models.defaultSelection(), view, signal);
      const { data, resources, globals, candidates } = prepared;
      const indexes = new Map(data.initialization.openings.map(({ id }, index) => [id, index]));
      for (const candidate of candidates) {
        signal?.throwIfAborted();
        const messages = projectMessages([{
          id: candidate.id, sessionId: '', position: 0, revision: 1, role: 'assistant', speaker: character.name,
          candidates, selectedCandidateId: candidate.id,
        }]);
        const input: DisplayInput = {
          messages,
          resources,
          metadata: data.metadata,
          globals: globals.values,
          state: { ...candidate.stateAfter, worldInfoTiming: candidate.worldInfoTiming },
          variableConfiguration: {
            variableDefinition: data.variableDefinition,
            initialization: { ...data.initialization, openingId: candidate.openingId! },
          },
          view,
        };
        let text = candidate.text;
        if (requiresDisplayProcessing(input)) {
          try {
            const display = await this.runner.run<DisplayMessage[]>('display', input, data.initialization.stamp, signal);
            text = display[0]?.text ?? text;
          } catch (error) {
            if (signal?.aborted) throw error;
          }
        }
        openings.push({ index: indexes.get(candidate.openingId!)!, text });
      }
    }
    return { characterContentHash: character.contentHash, openings };
  }
  async createSession(
    request: RpcOperations['createSession']['request'],
    view = defaultView(),
    signal?: AbortSignal,
    sessionId?: string,
  ): Promise<SessionView> {
    signal?.throwIfAborted();
    return this.storage.withResourceEditLock(async () => {
      const defaults = await this.assets.ensureDefaults();
      let settings = this.storage.getSettings();
      const character = this.storage.getAsset(request.characterId, 'character'),
        model = this.models.defaultSelection();
      if (request.opening && request.opening.characterContentHash !== character.contentHash)
        throw new RevisionConflict(character.revision);
      await this.models.validate(model, signal);
      const presetChanged = Boolean(request.presetId && request.presetId !== settings.data.defaultPresetId);
      if (request.presetId && presetChanged) {
        this.storage.getAsset(request.presetId, 'preset');
        settings = { ...settings, data: { ...settings.data, defaultPresetId: request.presetId } };
      }
      const session = await this.storage.withGlobalsLock(async () => {
        const preset = this.storage.getAsset(settings.data.defaultPresetId ?? defaults.presetId, 'preset');
        const { data, resources, candidates, warnings } = await this.prepareOpenings(character, preset, settings, model, view, signal);
        const opening = request.opening;
        const selected = opening
          ? candidates.find(candidate => candidate.openingId === data.initialization.openings[opening.index ?? -1]?.id)
          : candidates[0];
        if (opening && !selected && (opening.index !== null || candidates.length))
          throw new ContractError('所选开场已不可用，请重新选择', 'invalid-request');
        if (selected) data.initialization.openingId = selected.openingId!;
        const usedAssets = [character, preset, ...(resources.persona ? [resources.persona] : []), ...resources.worldbooks];
        signal?.throwIfAborted();
        for (const resource of usedAssets)
          this.storage.resourceFiles.assertCurrent(resource.id, resource.revision, resource.contentHash);
        this.storage.settingsFile.assertCurrent(settings.revision, settings.contentHash);
        if (presetChanged)
          settings = await this.storage.saveSettings(settings.revision, settings.contentHash, settings.data);
        return this.storage.transaction(() => {
          for (const resource of usedAssets)
            this.storage.resourceFiles.assertCurrent(resource.id, resource.revision, resource.contentHash);
          this.storage.settingsFile.assertCurrent(settings.revision, settings.contentHash);
          const created = this.storage.createSession(data, sessionId);
          if (selected)
            this.storage.insertMessage(
              created.id,
              {
                id: randomUUID(),
                sessionId: created.id,
                position: 0,
                revision: 1,
                role: 'assistant',
                speaker: character.name,
                selectedCandidateId: selected.id,
                candidates,
              },
              { touchSession: false },
            );
          return { created, warnings };
        });
      }, signal);
      const result = await this.getSession(session.created.id, view);
      result.warnings.push(...session.warnings);
      return result;
    });
  }
  async editMessage(
    sessionId: string,
    expectedRevision: number,
    messageId: string,
    text: string,
    view = defaultView(),
    signal?: AbortSignal,
  ): Promise<SessionView> {
    const snapshot = await this.storage.readSnapshot(sessionId, 'prompt');
    this.assertMutable(snapshot.session, expectedRevision);
    const message = this.storage.getMessage(sessionId, messageId);
    const processed = await this.runner.run<ProcessedMessage>(
      'process',
      {
        text,
        role: message.role,
        mode: 'edit',
        canonicalInput: message.role === 'user',
        variableConfiguration: {
          variableDefinition: snapshot.session.variableDefinition,
          initialization: snapshot.session.initialization,
        },
        state: await this.storage.getWorkingState(sessionId, message.position + 1),
        globals: snapshot.globals.values,
        resources: snapshot.resources,
        sessionId,
        metadata: snapshot.session.metadata,
        messages: projectMessages(
          snapshot.messages,
          true,
          snapshot.precedingState.values,
          this.storage.getUserMessageTimes(sessionId),
        ),
        view,
      },
      evaluationStamp(),
      signal,
    );
    signal?.throwIfAborted();
    this.storage.transaction(() => {
      this.storage.assertRevisions(snapshot.revisions, sessionId);
      if (message.role === 'user') {
        message.text = processed.text;
        if (processed.text === text) delete message.sourceText;
        else message.sourceText = text;
      } else {
        const candidate = selectedCandidate(message);
        candidate.text = processed.text;
        delete candidate.modelMessage;
      }
      this.storage.saveMessage(sessionId, message.revision, message);
    });
    const result = await this.getSession(sessionId, view, signal);
    result.warnings.push(...processed.warnings);
    return result;
  }
  async rollbackTo(sessionId: string, expectedRevision: number, messageId: string): Promise<SessionView> {
    this.storage.rollbackFrom(sessionId, expectedRevision, messageId);
    return this.getSession(sessionId);
  }
  async selectVariant(
    request: RpcOperations['selectVariant']['request'],
    view = defaultView(),
    signal?: AbortSignal,
  ): Promise<SessionView> {
    signal?.throwIfAborted();
    this.storage.transaction(() => {
      const session = this.storage.getSession(request.sessionId);
      this.assertMutable(session, request.expectedRevision);
      const message = this.storage.getMessage(request.sessionId, request.messageId);
      if (message.role !== 'assistant' || this.storage.getLastMessage(request.sessionId)?.id !== message.id)
        throw new ContractError('只能切换末尾助手消息的候选');
      const candidate = message.candidates.find(item => item.id === request.variantId);
      if (!candidate) throw new ContractError('候选不存在', 'not-found');
      this.storage.selectCandidate(request.sessionId, message.id, candidate.id);
      if (candidate.openingId) {
        const selected = this.storage.getSession(request.sessionId);
        selected.initialization.openingId = candidate.openingId;
        this.storage.saveSession(selected.id, selected.revision, selected);
      }
    });
    return this.getSession(request.sessionId, view, signal);
  }
  async updateResources(sessionId: string, expectedRevision: number, patch: SessionResourcesPatch): Promise<SessionView> {
    return this.storage.withResourceEditLock(async () => {
      this.assertMutable(this.storage.getSession(sessionId), expectedRevision);
      this.storage.mutateSession(sessionId, expectedRevision, data => {
        if (patch.characterId !== undefined) data.characterId = patch.characterId;
        if (patch.worldbookIds !== undefined) data.metadata.worldbookIds = patch.worldbookIds;
        data.updatedAt = Date.now();
      });
      return this.getSession(sessionId);
    });
  }

  private assertMutable(session: Session, expectedRevision: number): void {
    if (session.revision !== expectedRevision) throw new RevisionConflict(session.revision);
    if (session.activeAttemptId) throw new ContractError('会话正在生成中', 'busy');
  }
}

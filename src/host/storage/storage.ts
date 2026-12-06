import { DatabaseSync } from 'node:sqlite';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import { dshHomePath } from '@deepseek-ai/dsh-home-paths';
import { withFileLock } from '@deepseek-ai/dsh-atomic-write';
import {
  ContractError,
  actionValue,
  jsonObject,
  revisionValue,
  uuidValue,
  sessionIdValue,
  validateAssetData,
  validateAttempt,
  validateAttemptData,
  validateGlobals,
  validateSettingsData,
  validateLocalState,
  validateVariableRuntimeState,
  nonnegativeInteger,
} from '../../shared/core/model.js';
import { validateSession, validateSessionData, validateMessage, selectedCandidate } from '../../shared/core/message.js';
import { buildTurnOutline } from '../../shared/core/turn-outline.js';
import type { SessionTurnOutlineEntry } from '../../shared/core/turn-outline.js';
import type { VariableFullRead, VariableSource } from '../../shared/variables/variables.js';
import type { TemplateVariableMessage } from '../../shared/variables/script-variable-context.js';
import { CompatRunner } from '../runtime/compat-runner.js';
import { initializeOpening } from '../variables/initialization.js';
import type {
  Asset,
  AssetData,
  AssetKind,
  AssetSummary,
  Attempt,
  Globals,
  JsonObject,
  ResourceRevisions,
  ResourceSnapshot,
  Session,
  SessionData,
  SessionSummary,
  Message,
  MessagePage,
  SnapshotSource,
  LocalState,
  ProjectionAttempt,
  Settings,
  SettingsData,
  Candidate,
  VariableRuntimeState,
} from '../../shared/core/model.js';
import type { AttemptRecordHeader, RpcOperations, SessionWorldbook } from '../../shared/core/protocol.js';
import { collectWorldbookSources } from './worldbook-sources.js';
import { emptyCharacter } from '../../shared/resources/empty-character.js';
import { deleteAssetWithCleanup } from './resource-deletion.js';
import type { DeleteAssetOptions } from './resource-deletion.js';
import { ResourceFiles } from './resource-files.js';
import { SettingsFile } from './settings-file.js';
import {
  DEFAULT_SETTINGS,
  SCHEMA_DDL,
  SCHEMA_VERSION,
  checkRevision,
  hydrateSessionRow,
  serializeSessionData,
  storageError,
} from './sqlite-schema.js';
import type { Row } from './sqlite-schema.js';
import { SESSION_WINDOW_LIMIT } from '../../shared/core/protocol.js';
import { validateSessionCharAppearanceBaseline } from '../../shared/images/index.js';
import type { SessionCharAppearanceBaseline } from '../../shared/images/index.js';
export { RevisionConflict } from './file-json.js';
export { DEFAULT_SETTINGS } from './sqlite-schema.js';
export interface StorageSnapshot {
  session: Session;
  messages: Message[];
  state: LocalState;
  precedingState: LocalState;
  globals: Globals;
  resources: ResourceSnapshot;
  revisions: ResourceRevisions;
  worldbooks: SessionWorldbook[];
  variableResources: { character: Asset | null; preset: Asset };
  variableSource: VariableSource;
  historyBefore?: number;
}
export interface RecoveryWarning {
  sessionId: string;
  attemptId: string;
  code: 'recovery-blocked';
  message: string;
}
const resourceEditContext = new AsyncLocalStorage<{ root: string; active: boolean }>();

/** Only this module knows SQL. Transactions are synchronous and never span worker/network awaits. */
export class Storage {
  readonly root: string;
  readonly recoveryWarnings: RecoveryWarning[] = [];
  private readonly db: DatabaseSync;
  private inTransaction = false;
  private closed = false;
  private readonly variableRunner: CompatRunner;
  private readonly ownsVariableRunner: boolean;
  private constructor(
    root: string,
    db: DatabaseSync,
    readonly resourceFiles: ResourceFiles,
    readonly settingsFile: SettingsFile,
    runner?: CompatRunner,
  ) {
    this.root = root;
    this.db = db;
    this.variableRunner = runner ?? new CompatRunner();
    this.ownsVariableRunner = runner === undefined;
  }

  static async open(root = dshHomePath('airp'), runner?: CompatRunner): Promise<Storage> {
    let db: DatabaseSync | undefined;
    try {
      await mkdir(root, { recursive: true, mode: 0o700 });
      const directory = await lstat(root);
      if (!directory.isDirectory() || directory.isSymbolicLink())
        throw new ContractError('AIRP 数据目录不能是符号链接', 'storage-error');
      await chmod(root, 0o700);
      const filename = join(root, 'airp.sqlite');
      try {
        const file = await open(filename, 'wx', 0o600);
        await file.close();
      } catch (error) {
        if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'EEXIST') throw error;
      }
      const file = await lstat(filename);
      if (!file.isFile() || file.isSymbolicLink() || file.nlink !== 1)
        throw new ContractError('AIRP 数据库必须是独立普通文件', 'storage-error');
      await chmod(filename, 0o600);
      db = new DatabaseSync(filename, { timeout: 2000, defensive: true });
      db.exec('PRAGMA foreign_keys = ON');
      const version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
      if (version !== 0 && version !== SCHEMA_VERSION)
        throw new ContractError(`不支持数据库版本 ${version}；当前仅支持版本 ${SCHEMA_VERSION}`, 'storage-error');
      if (
        version === 0 &&
        Number(
          db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").get()?.count,
        ) !== 0
      )
        throw new ContractError('拒绝初始化非空的无版本数据库；需要显式重置旧 AIRP 数据', 'storage-error');
      const resources = await ResourceFiles.open(root),
        settings = await SettingsFile.open(root, DEFAULT_SETTINGS);
      const storage = new Storage(root, db, resources, settings, runner);
      storage.transaction(() => {
        const version = Number(db!.prepare('PRAGMA user_version').get()?.user_version);
        if (version === 0) {
          const count = Number(
            db!.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").get()?.count,
          );
          if (count !== 0)
            throw new ContractError('拒绝初始化非空的无版本数据库；需要显式重置旧 AIRP 数据', 'storage-error');
          db!.exec(SCHEMA_DDL);
          db!.prepare('INSERT INTO state(key,revision,json) VALUES(?,1,?)').run('globals', JSON.stringify({}));
          db!.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
        } else if (version !== SCHEMA_VERSION)
          throw new ContractError(`不支持数据库版本 ${version}；原文件保持不变`, 'storage-error');
        storage.getSettings();
        storage.getGlobals();
        db!.prepare('SELECT id,revision,json FROM sessions LIMIT 0').all();
        db!
          .prepare(
            'SELECT id,session_id,status,created_at,projection_json,request_json,checkpoint_json FROM attempts LIMIT 0',
          )
          .all();
        db!
          .prepare(
            'SELECT id,session_id,position,role,revision,speaker,text,source_text,extra_json,selected_candidate_id FROM messages LIMIT 0',
          )
          .all();
        db!
          .prepare('SELECT id,message_id,position,body_json,state_json,world_info_timing_json FROM candidates LIMIT 0')
          .all();
        const check = db!.prepare('PRAGMA quick_check').get();
        if (check?.quick_check !== 'ok') throw new ContractError('AIRP 数据库完整性检查失败', 'storage-error');
      });
      storage.recoveryWarnings.push(...storage.readRecoveryWarnings());
      return storage;
    } catch (error) {
      try {
        db?.close();
      } catch {
        /* Preserve the original failure. */
      }
      return storageError(error);
    }
  }

  close(): void {
    if (!this.closed) {
      try {
        this.db.close();
        this.closed = true;
        if (this.ownsVariableRunner) void this.variableRunner.close();
      } catch (error) {
        storageError(error);
      }
    }
  }
  transaction<T>(operation: () => T): T {
    if (operation.constructor.name === 'AsyncFunction')
      throw new ContractError('SQLite 事务不能跨 await', 'storage-error');
    if (this.inTransaction) {
      const value = operation();
      if (
        value &&
        (typeof value === 'object' || typeof value === 'function') &&
        'then' in value &&
        typeof value.then === 'function'
      )
        throw new ContractError('SQLite 事务不能跨 await', 'storage-error');
      return value;
    }
    try {
      this.db.exec('BEGIN IMMEDIATE');
      this.inTransaction = true;
      const value = operation();
      if (
        value &&
        (typeof value === 'object' || typeof value === 'function') &&
        'then' in value &&
        typeof value.then === 'function'
      )
        throw new ContractError('SQLite 事务不能跨 await', 'storage-error');
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      if (this.inTransaction) {
        try {
          this.db.exec('ROLLBACK');
        } catch {
          /* Original error wins. */
        }
      }
      return storageError(error);
    } finally {
      this.inTransaction = false;
    }
  }
  private readTransaction<T>(operation: () => T): T {
    if (this.inTransaction) return operation();
    try {
      this.db.exec('BEGIN');
      this.inTransaction = true;
      const result = operation();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.inTransaction) {
        try {
          this.db.exec('ROLLBACK');
        } catch {
          /* Original error wins. */
        }
      }
      return storageError(error);
    } finally {
      this.inTransaction = false;
    }
  }
  assertFileWritesAllowed(): void {
    if (this.inTransaction) throw new ContractError('资源与设置文件写入不能位于 SQLite 事务内', 'storage-error');
  }
  /** One cooperative library lock; nested work shares only its current async scope. */
  withResourceEditLock<T>(operation: () => Promise<T>): Promise<T> {
    this.assertFileWritesAllowed();
    const held = resourceEditContext.getStore();
    if (held?.active && held.root === this.root) {
      this.refreshResources();
      return operation();
    }
    return withFileLock(join(this.root, 'resource-library'), async () => {
      const context = { root: this.root, active: true };
      try {
        return await resourceEditContext.run(context, async () => {
          this.refreshResources();
          return operation();
        });
      } finally {
        context.active = false;
      }
    }).catch(storageError);
  }
  refreshResources(): void {
    this.resourceFiles.refresh();
    this.settingsFile.refresh();
  }
  getAsset(id: string, kind?: AssetKind): Asset {
    return this.resourceFiles.get(id, kind);
  }
  listAssets(kind?: AssetKind): AssetSummary[] {
    return this.resourceFiles.list(kind);
  }
  getAssetImage(id: string): Uint8Array | null {
    return this.resourceFiles.image(id);
  }
  setAssetImage(
    id: string,
    expectedRevision: number,
    expectedContentHash: string,
    image: Uint8Array | null,
  ): Promise<Asset> {
    return this.withResourceEditLock(() => {
      const asset = this.getAsset(id);
      return this.resourceFiles.save(id, expectedRevision, expectedContentHash, asset, image);
    });
  }
  duplicateAsset(id: string, name: string): Promise<Asset> {
    return this.withResourceEditLock(() => this.resourceFiles.duplicate(id, name));
  }
  private validateBindings(data: AssetData): void {
    for (const id of [
      data.bindings.primaryWorldbookId,
      data.bindings.personaWorldbookId,
      ...data.bindings.auxiliaryWorldbookIds,
      ...(data.bindings.importedWorldbookIds ?? []),
    ])
      if (id) this.getAsset(id, 'worldbook');
  }
  createAsset(kind: AssetKind, name: string, data: AssetData, image: Uint8Array | null = null): Promise<Asset> {
    return this.withResourceEditLock(() => {
      const validated = validateAssetData(data);
      this.validateBindings(validated);
      return this.resourceFiles.create(kind, name, validated, image);
    });
  }
  saveAsset(
    id: string,
    expectedRevision: number,
    expectedContentHash: string,
    name: string,
    data: AssetData,
    image?: Uint8Array | null,
  ): Promise<Asset> {
    return this.withResourceEditLock(() => {
      const validated = validateAssetData(data);
      this.validateBindings(validated);
      return this.resourceFiles.save(id, expectedRevision, expectedContentHash, { ...validated, name }, image);
    });
  }
  /** Removal is the durable fact; later reference cleanup is safe to repeat for a missing ID. */
  deleteAsset(id: string, expectedRevision: number, options: DeleteAssetOptions = {}): Promise<void> {
    return deleteAssetWithCleanup(this, id, expectedRevision, options);
  }
  private session(row: Row | undefined): Session {
    return hydrateSessionRow(row);
  }
  getSession(id: string): Session {
    sessionIdValue(id);
    try {
      return this.session(this.db.prepare('SELECT * FROM sessions WHERE id=?').get(id) as Row | undefined);
    } catch (error) {
      return storageError(error);
    }
  }
  listSessions(): SessionSummary[] {
    try {
      return this.db
        .prepare('SELECT * FROM sessions ORDER BY updated_at DESC,id')
        .all()
        .map(row => this.summarizeSession(this.session(row as Row)));
    } catch (error) {
      return storageError(error);
    }
  }
  private summarizeSession(session: Session): SessionSummary {
    return {
      id: session.id,
      revision: session.revision,
      title: session.metadata.title,
      characterId: session.characterId,
      updatedAt: session.updatedAt,
      activeAttemptId: session.activeAttemptId,
    };
  }
  private validateSessionReferences(data: SessionData): void {
    const checkAsset = (id: string, kind: AssetKind) => {
      const resource = this.getAsset(id, kind);
      this.resourceFiles.assertCurrent(id, resource.revision, resource.contentHash);
    };
    if (data.characterId) checkAsset(data.characterId, 'character');
    for (const id of data.metadata.worldbookIds) checkAsset(id, 'worldbook');
  }
  private sessionJson(session: Session): string {
    return serializeSessionData(session);
  }
  createSession(data: SessionData, id: string = randomUUID()): Session {
    const json = validateSessionData(data);
    sessionIdValue(id);
    return this.transaction(() => {
      this.validateSessionReferences(json);
      this.db
        .prepare('INSERT INTO sessions(id,revision,updated_at,active_attempt_id,json) VALUES(?,1,?,NULL,?)')
        .run(id, json.createdAt, JSON.stringify(json));
      return this.getSession(id);
    });
  }
  forkSessionAtMessage({
    sessionId,
    messageId,
    expectedRevision,
  }: RpcOperations['forkSessionAtMessage']['request']): SessionSummary {
    return this.transaction(() => {
      const source = this.getSession(sessionId);
      checkRevision(source.revision, expectedRevision);
      if (source.activeAttemptId) throw new ContractError('会话正在生成中', 'busy');
      const target = this.getMessage(sessionId, messageId);
      const { metadata, characterId, model, variableDefinition, initialization } = source;
      const child = this.createSession({
        metadata: { ...metadata, title: metadata.title.trim() || '未命名会话' },
        characterId,
        model,
        variableDefinition,
        initialization,
        createdAt: Date.now(),
        forkedFrom: { sessionId, messageId },
      });
      const rows = this.db
        .prepare('SELECT * FROM messages WHERE session_id=? AND position<=? ORDER BY position')
        .all(sessionId, target.position);
      for (const row of rows) {
        const message = this.message(row as Row);
        const copy = { ...message, id: randomUUID(), sessionId: child.id, revision: 1 };
        if (copy.role === 'assistant') {
          const selectedIndex = copy.candidates.findIndex(candidate => candidate.id === copy.selectedCandidateId);
          copy.candidates = copy.candidates.map(candidate => ({ ...candidate, id: randomUUID() }));
          copy.selectedCandidateId = copy.candidates[selectedIndex].id;
        }
        this.insertMessage(child.id, copy, { touchSession: false });
      }
      return this.summarizeSession(child);
    });
  }
  saveSession(
    id: string,
    expectedRevision: number,
    data: Session,
    options: { allowActiveAttempt?: boolean } = {},
  ): Session {
    const session = validateSession(data);
    if (session.id !== id) throw new ContractError('会话身份不匹配');
    return this.transaction(() => {
      const current = this.getSession(id);
      checkRevision(current.revision, expectedRevision);
      if (current.activeAttemptId && !options.allowActiveAttempt) throw new ContractError('会话正在生成中', 'busy');
      if (!options.allowActiveAttempt && session.activeAttemptId !== current.activeAttemptId)
        throw new ContractError('普通修改不能更改运行请求');
      this.validateSessionReferences(session);
      this.db
        .prepare('UPDATE sessions SET revision=revision+1,updated_at=?,active_attempt_id=?,json=? WHERE id=?')
        .run(session.updatedAt, session.activeAttemptId, this.sessionJson(session), id);
      return this.getSession(id);
    });
  }
  mutateSession(id: string, expectedRevision: number, mutate: (data: Session) => Session | void): Session {
    return this.transaction(() => {
      const current = this.getSession(id);
      checkRevision(current.revision, expectedRevision);
      if (current.activeAttemptId) throw new ContractError('会话正在生成中', 'busy');
      const next = mutate(current);
      return this.saveSession(id, expectedRevision, next ?? current);
    });
  }
  deleteSession(id: string, expectedRevision: number): void {
    this.transaction(() => {
      const current = this.getSession(id);
      checkRevision(current.revision, expectedRevision);
      if (current.activeAttemptId) throw new ContractError('会话正在生成中', 'busy');
      this.db.prepare('DELETE FROM sessions WHERE id=?').run(id);
    });
  }
  private message(row: Row | undefined): Message {
    if (!row) throw new ContractError('消息不存在或不属于该会话', 'not-found');
    try {
      const base = {
        id: row.id,
        sessionId: row.session_id,
        position: row.position,
        role: row.role,
        revision: row.revision,
        speaker: row.speaker,
      };
      if (row.role === 'user') {
        if (
          row.selected_candidate_id !== null ||
          this.db.prepare('SELECT id FROM candidates WHERE message_id=? LIMIT 1').get(String(row.id))
        )
          throw new Error('user row contains candidates');
        return validateMessage({
          ...base,
          text: row.text,
          ...(row.source_text === null ? {} : { sourceText: row.source_text }),
          extra: JSON.parse(String(row.extra_json)),
        });
      }
      if (row.text !== null || row.source_text !== null || row.extra_json !== null)
        throw new Error('assistant row contains user text or extras');
      const candidates = this.db
        .prepare(
          'SELECT id,body_json,state_json,world_info_timing_json FROM candidates WHERE message_id=? ORDER BY position',
        )
        .all(String(row.id))
        .map(candidate => ({
          ...JSON.parse(String(candidate.body_json)),
          id: candidate.id,
          stateAfter: JSON.parse(String(candidate.state_json)),
          worldInfoTiming: JSON.parse(String(candidate.world_info_timing_json)),
        }));
      return validateMessage({ ...base, candidates, selectedCandidateId: row.selected_candidate_id });
    } catch (error) {
      throw new ContractError(`消息数据损坏: ${String(error)}`, 'storage-error');
    }
  }
  getMessage(sessionId: string, id: string): Message {
    sessionIdValue(sessionId);
    uuidValue(id);
    return this.message(
      this.db.prepare('SELECT * FROM messages WHERE session_id=? AND id=?').get(sessionId, id) as Row | undefined,
    );
  }
  getMessageAtPosition(sessionId: string, position: number): Message {
    return this.message(
      this.db.prepare('SELECT * FROM messages WHERE session_id=? AND position=?').get(sessionId, position) as
        Row | undefined,
    );
  }
  getLastMessage(sessionId: string): Message | null {
    const row = this.db
      .prepare('SELECT * FROM messages WHERE session_id=? ORDER BY position DESC LIMIT 1')
      .get(sessionId);
    return row ? this.message(row as Row) : null;
  }
  getMessagesPage(sessionId: string, page: { beforePosition?: number; limit?: number } = {}): MessagePage {
    this.getSession(sessionId);
    const limit = page.limit ?? SESSION_WINDOW_LIMIT;
    if (
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      (page.beforePosition !== undefined && (!Number.isSafeInteger(page.beforePosition) || page.beforePosition < 0))
    )
      throw new ContractError('无效的消息分页');
    const rows =
      page.beforePosition === undefined
        ? this.db
            .prepare('SELECT * FROM messages WHERE session_id=? ORDER BY position DESC LIMIT ?')
            .all(sessionId, limit + 1)
        : this.db
            .prepare('SELECT * FROM messages WHERE session_id=? AND position<? ORDER BY position DESC LIMIT ?')
            .all(sessionId, page.beforePosition, limit + 1);
    const messages = rows
      .slice(0, limit)
      .reverse()
      .map(row => this.message(row as Row));
    return { messages, hasMore: rows.length > limit, beforePosition: messages[0]?.position ?? null };
  }
  getTurnOutline(sessionId: string): SessionTurnOutlineEntry[] {
    this.getSession(sessionId);
    const rows = this.db
      .prepare(
        `SELECT m.id, m.position, m.role,
                CASE WHEN m.role = 'user' THEN substr(COALESCE(m.text, ''), 1, 200)
                     ELSE substr(COALESCE(json_extract(c.body_json, '$.text'), ''), 1, 480) END AS preview_text
         FROM messages m
         LEFT JOIN candidates c ON c.id = m.selected_candidate_id AND c.message_id = m.id
         WHERE m.session_id = ?
         ORDER BY m.position`,
      )
      .all(sessionId)
      .map(row => ({
        id: String(row.id),
        position: Number(row.position),
        role: row.role as 'user' | 'assistant',
        text: String(row.preview_text ?? ''),
      }));
    return buildTurnOutline(rows);
  }
  getMessagesForPrompt(sessionId: string): Message[] {
    this.getSession(sessionId);
    return this.db
      .prepare('SELECT * FROM messages WHERE session_id=? ORDER BY position')
      .all(sessionId)
      .map(row => this.message(row as Row));
  }
  /** Stable template positions and candidate values, without retrieving historical bodies. */
  getTemplateVariableMessages(sessionId: string): TemplateVariableMessage[] {
    this.getSession(sessionId);
    const result = new Map<string, TemplateVariableMessage>();
    const rows = this.db
      .prepare(
        `SELECT m.id,m.position,m.role,m.selected_candidate_id,
      c.position candidate_index,c.id candidate_id,c.state_json
      FROM messages m LEFT JOIN candidates c ON c.message_id=m.id
      WHERE m.session_id=? ORDER BY m.position,c.position`,
      )
      .all(sessionId);
    for (const row of rows) {
      const id = String(row.id);
      let message = result.get(id);
      if (!message) {
        message = { id, position: Number(row.position), role: row.role as import('../../shared/core/model.js').MessageRole };
        result.set(id, message);
      }
      if (message.role !== 'assistant') continue;
      const state = validateVariableRuntimeState(JSON.parse(String(row.state_json)));
      const candidate = {
        id: String(row.candidate_id),
        values: state.values,
        ...(state.mvu ? { mvu: state.mvu } : {}),
      };
      (message.candidateVariables ??= []).push(candidate);
      if (row.candidate_id === row.selected_candidate_id) {
        message.candidateId = candidate.id;
        message.variantIndex = Number(row.candidate_index);
        message.variables = candidate.values;
        if (state.mvu) message.mvu = state.mvu;
      }
    }
    return [...result.values()];
  }
  findSelectedSnapshot(sessionId: string, beforePosition?: number): SnapshotSource | null {
    this.getSession(sessionId);
    const row =
      beforePosition === undefined
        ? this.db
            .prepare("SELECT * FROM messages WHERE session_id=? AND role='assistant' ORDER BY position DESC LIMIT 1")
            .get(sessionId)
        : this.db
            .prepare(
              "SELECT * FROM messages WHERE session_id=? AND role='assistant' AND position<? ORDER BY position DESC LIMIT 1",
            )
            .get(sessionId, beforePosition);
    if (!row) return null;
    const message = this.message(row as Row);
    if (message.role !== 'assistant') throw new ContractError('助手快照来源损坏', 'storage-error');
    const candidate = selectedCandidate(message);
    return {
      messageId: message.id,
      candidateId: candidate.id,
      messageRevision: message.revision,
      position: message.position,
      state: candidate.stateAfter,
      worldInfoTiming: candidate.worldInfoTiming,
    };
  }
  async resolveEffectiveState(sessionId: string, beforePosition?: number): Promise<VariableFullRead> {
    const session = this.getSession(sessionId),
      selected = this.findSelectedSnapshot(sessionId, beforePosition);
    const source: VariableSource = selected
      ? { type: 'message', messageId: selected.messageId, candidateId: selected.candidateId }
      : { type: 'initialization', openingId: session.initialization.openingId };
    const state =
      selected?.state ?? (await initializeOpening(session, session.initialization.openingId, this.variableRunner));
    return {
      kind: 'all',
      ...state,
      schema: structuredClone(session.variableDefinition.schema),
      source,
      revision: {
        type: 'session',
        sessionRevision: session.revision,
        source,
        ...(selected ? { messageRevision: selected.messageRevision } : {}),
      },
    };
  }
  async getWorkingState(sessionId: string, beforePosition?: number): Promise<LocalState> {
    const selected = this.findSelectedSnapshot(sessionId, beforePosition);
    if (selected) return { ...selected.state, worldInfoTiming: selected.worldInfoTiming };
    const session = this.getSession(sessionId);
    return {
      ...(await initializeOpening(session, session.initialization.openingId, this.variableRunner)),
      worldInfoTiming: {},
    };
  }
  private candidateColumns(candidate: Candidate): [string, string, string] {
    const { id: _id, stateAfter, worldInfoTiming, ...body } = candidate;
    return [JSON.stringify(body), JSON.stringify(stateAfter), JSON.stringify(worldInfoTiming)];
  }
  private saveCandidateRows(messageId: string, candidates: Candidate[]): void {
    const old = new Map(
      this.db
        .prepare('SELECT * FROM candidates WHERE message_id=? ORDER BY position')
        .all(messageId)
        .map(row => [String(row.id), row]),
    );
    const next = new Set(candidates.map(candidate => candidate.id));
    for (const id of old.keys())
      if (!next.has(id)) this.db.prepare('DELETE FROM candidates WHERE id=? AND message_id=?').run(id, messageId);
    for (const [position, candidate] of candidates.entries()) {
      const columns = this.candidateColumns(candidate),
        current = old.get(candidate.id);
      if (!current)
        this.db
          .prepare(
            'INSERT INTO candidates(id,message_id,position,body_json,state_json,world_info_timing_json) VALUES(?,?,?,?,?,?)',
          )
          .run(candidate.id, messageId, position, ...columns);
      else {
        if (Number(current.position) !== position) throw new ContractError('不能更改已有候选的顺序');
        const fields = ['body_json', 'state_json', 'world_info_timing_json'] as const;
        const changed = fields.flatMap((field, index) =>
          current[field] === columns[index] ? [] : [{ field, value: columns[index] }],
        );
        if (changed.length)
          this.db
            .prepare(
              `UPDATE candidates SET ${changed.map(item => `${item.field}=?`).join(',')} WHERE id=? AND message_id=?`,
            )
            .run(...changed.map(item => item.value), candidate.id, messageId);
      }
    }
  }
  private touchSession(sessionId: string): void {
    this.db.prepare('UPDATE sessions SET revision=revision+1,updated_at=? WHERE id=?').run(Date.now(), sessionId);
  }
  /** Image metadata can change during a turn without invalidating its story checkpoint. */
  private touchImageSession(sessionId: string, changedMessageId?: string): void {
    const before = this.getSession(sessionId);
    this.touchSession(sessionId);
    if (!before.activeAttemptId) return;
    const attempt = this.findAttempt(before.activeAttemptId);
    if (attempt?.status !== 'running' || attempt.startedRevision !== before.revision) return;
    attempt.startedRevision = before.revision + 1;
    if (attempt.execution) {
      attempt.execution.sessionRevision = typeof attempt.execution.sessionRevision === 'number' ? attempt.execution.sessionRevision + 1 : attempt.startedRevision;
      const revisions = attempt.execution.messageRevisions;
      if (changedMessageId && revisions && typeof revisions === 'object' && !Array.isArray(revisions) && typeof revisions[changedMessageId] === 'number')
        revisions[changedMessageId] += 1;
    }
    this.saveAttempt(attempt);
  }
  updateCandidateImageExtra(sessionId: string, messageId: string, candidateId: string, updater: (extra: JsonObject) => JsonObject): void {
    this.transaction(() => {
      const message = this.getMessage(sessionId, messageId);
      if (message.role !== 'assistant' || !message.candidates.some(candidate => candidate.id === candidateId))
        throw new ContractError('候选不存在', 'not-found');
      const row = this.db.prepare('SELECT body_json FROM candidates WHERE id=? AND message_id=?').get(candidateId, messageId)!;
      const body = jsonObject(JSON.parse(String(row.body_json)));
      body.extra = jsonObject(updater(body.extra === undefined ? {} : jsonObject(body.extra)));
      this.db.prepare('UPDATE candidates SET body_json=? WHERE id=? AND message_id=?').run(JSON.stringify(body), candidateId, messageId);
      this.db.prepare('UPDATE messages SET revision=revision+1 WHERE id=? AND session_id=?').run(messageId, sessionId);
      this.touchImageSession(sessionId, messageId);
    });
  }
  updateSessionCharTags(sessionId: string, baseline: SessionCharAppearanceBaseline): void {
    const value = validateSessionCharAppearanceBaseline(baseline);
    this.transaction(() => {
      const session = this.getSession(sessionId);
      session.imageCharTags = jsonObject(value);
      this.db.prepare('UPDATE sessions SET json=? WHERE id=?').run(this.sessionJson(session), sessionId);
      this.touchImageSession(sessionId);
    });
  }
  private assertMessageMutable(sessionId: string, allowActiveAttempt = false): void {
    if (this.getSession(sessionId).activeAttemptId && !allowActiveAttempt)
      throw new ContractError('会话正在生成中', 'busy');
  }
  insertMessage(
    sessionId: string,
    value: Message,
    options: { allowActiveAttempt?: boolean; touchSession?: boolean } = {},
  ): Message {
    const message = validateMessage(value);
    if (message.sessionId !== sessionId || message.revision !== 1) throw new ContractError('新消息身份或修订不匹配');
    return this.transaction(() => {
      this.assertMessageMutable(sessionId, options.allowActiveAttempt);
      this.db
        .prepare(
          'INSERT INTO messages(id,session_id,position,role,revision,speaker,text,source_text,extra_json,selected_candidate_id) VALUES(?,?,?,?,1,?,?,?,?,?)',
        )
        .run(
          message.id,
          sessionId,
          message.position,
          message.role,
          message.speaker,
          message.role === 'user' ? message.text : null,
          message.role === 'user' ? (message.sourceText ?? null) : null,
          message.role === 'user' ? JSON.stringify(message.extra) : null,
          message.role === 'assistant' ? message.selectedCandidateId : null,
        );
      if (message.role === 'assistant') this.saveCandidateRows(message.id, message.candidates);
      if (options.touchSession !== false) this.touchSession(sessionId);
      return this.getMessage(sessionId, message.id);
    });
  }
  saveMessage(
    sessionId: string,
    expectedMessageRevision: number,
    value: Message,
    options: { allowActiveAttempt?: boolean; touchSession?: boolean } = {},
  ): Message {
    const message = validateMessage(value);
    return this.transaction(() => {
      this.assertMessageMutable(sessionId, options.allowActiveAttempt);
      const current = this.getMessage(sessionId, message.id);
      checkRevision(current.revision, expectedMessageRevision);
      if (message.sessionId !== sessionId || message.position !== current.position || message.role !== current.role)
        throw new ContractError('不能更改消息身份、位置或角色');
      this.db
        .prepare(
          'UPDATE messages SET revision=revision+1,speaker=?,text=?,source_text=?,extra_json=?,selected_candidate_id=? WHERE id=? AND session_id=?',
        )
        .run(
          message.speaker,
          message.role === 'user' ? message.text : null,
          message.role === 'user' ? (message.sourceText ?? null) : null,
          message.role === 'user' ? JSON.stringify(message.extra) : null,
          message.role === 'assistant' ? message.selectedCandidateId : null,
          message.id,
          sessionId,
        );
      if (message.role === 'assistant') this.saveCandidateRows(message.id, message.candidates);
      if (options.touchSession !== false) this.touchSession(sessionId);
      return this.getMessage(sessionId, message.id);
    });
  }
  /** A business-variable edit never loads or serializes candidate bodies or sibling states. */
  saveCandidateState(
    sessionId: string,
    messageId: string,
    candidateId: string,
    expectedMessageRevision: number,
    value: VariableRuntimeState,
  ): { state: VariableRuntimeState; messageRevision: number } {
    sessionIdValue(sessionId);
    uuidValue(messageId);
    uuidValue(candidateId);
    revisionValue(expectedMessageRevision);
    const state = validateVariableRuntimeState(value);
    return this.transaction(() => {
      this.assertMessageMutable(sessionId);
      const message = this.db
        .prepare('SELECT role,revision FROM messages WHERE id=? AND session_id=?')
        .get(messageId, sessionId);
      if (!message) throw new ContractError('消息不存在或不属于该会话', 'not-found');
      if (message.role !== 'assistant') throw new ContractError('用户消息没有候选变量快照');
      const messageRevision = Number(message.revision);
      checkRevision(messageRevision, expectedMessageRevision);
      if (!this.db.prepare('SELECT id FROM candidates WHERE id=? AND message_id=?').get(candidateId, messageId))
        throw new ContractError('候选不存在或不属于该消息', 'not-found');
      this.db
        .prepare('UPDATE candidates SET state_json=? WHERE id=? AND message_id=?')
        .run(JSON.stringify(state), candidateId, messageId);
      this.db.prepare('UPDATE messages SET revision=revision+1 WHERE id=? AND session_id=?').run(messageId, sessionId);
      this.touchSession(sessionId);
      return { state, messageRevision: messageRevision + 1 };
    });
  }
  selectCandidate(sessionId: string, messageId: string, candidateId: string): Message {
    return this.transaction(() => {
      this.assertMessageMutable(sessionId);
      const message = this.getMessage(sessionId, messageId);
      if (message.role !== 'assistant' || this.getLastMessage(sessionId)?.id !== messageId)
        throw new ContractError('只能切换末尾助手消息的候选');
      if (!message.candidates.some(candidate => candidate.id === candidateId))
        throw new ContractError('候选不存在', 'not-found');
      this.db
        .prepare('UPDATE messages SET revision=revision+1,selected_candidate_id=? WHERE id=? AND session_id=?')
        .run(candidateId, messageId, sessionId);
      this.touchSession(sessionId);
      return this.getMessage(sessionId, messageId);
    });
  }
  deleteLastReply(sessionId: string, expectedRevision: number, messageId: string): void {
    this.rollbackFrom(sessionId, expectedRevision, messageId);
  }
  rollbackFrom(sessionId: string, expectedRevision: number, messageId: string): void {
    this.transaction(() => {
      checkRevision(this.getSession(sessionId).revision, expectedRevision);
      this.assertMessageMutable(sessionId);
      const target = this.getMessage(sessionId, messageId);
      this.db.prepare('DELETE FROM messages WHERE session_id=? AND position>=?').run(sessionId, target.position);
      this.touchSession(sessionId);
    });
  }
  getSettings(): Settings {
    return this.settingsFile.read();
  }
  getGlobals(): Globals {
    try {
      const row = this.db.prepare("SELECT revision,json FROM state WHERE key='globals'").get();
      if (!row) throw new Error('globals 缺失');
      return validateGlobals({ revision: row.revision, values: JSON.parse(String(row.json)) });
    } catch (error) {
      throw new ContractError(`全局变量数据损坏: ${String(error)}`, 'storage-error');
    }
  }
  saveSettings(expectedRevision: number, expectedContentHash: string, data: SettingsData): Promise<Settings> {
    return this.withResourceEditLock(() => {
      const validated = validateSettingsData(data);
      if (validated.defaultPersonaId) this.getAsset(validated.defaultPersonaId, 'persona');
      if (validated.defaultPresetId) this.getAsset(validated.defaultPresetId, 'preset');
      for (const id of validated.globalWorldbookIds) this.getAsset(id, 'worldbook');
      for (const [id, books] of Object.entries(validated.characterWorldbookIds)) {
        this.getAsset(id, 'character');
        for (const book of books) this.getAsset(book, 'worldbook');
      }
      return this.settingsFile.save(expectedRevision, expectedContentHash, validated);
    });
  }
  saveGlobals(expectedRevision: number, variables: JsonObject): Globals {
    const json = jsonObject(variables);
    return this.transaction(() => {
      checkRevision(this.getGlobals().revision, expectedRevision);
      this.db.prepare("UPDATE state SET revision=revision+1,json=? WHERE key='globals'").run(JSON.stringify(json));
      return this.getGlobals();
    });
  }
  private attemptProjectionJson(attempt: Attempt): string {
    const native = attempt.native;
    return JSON.stringify({
      action: attempt.action,
      targetMessageId: attempt.targetMessageId,
      createdAt: attempt.createdAt,
      native: native
        ? {
            inputMessageId: native.inputMessageId,
            markerMessageId: native.markerMessageId,
            turn: native.turn,
            step: native.step,
            attemptId: native.attemptId,
            assistantMessageId: native.assistantMessageId,
            ...(native.assistantMessageIds ? { assistantMessageIds: native.assistantMessageIds } : {}),
            settlementSeq: native.settlementSeq,
            canonicalMessageId: native.canonicalMessageId,
            canonicalVariantId: native.canonicalVariantId,
          }
        : null,
    });
  }
  private attemptColumns(attempt: Attempt): [string, string] {
    const {
      id: _id,
      sessionId: _sessionId,
      status: _status,
      workingState,
      variableSuccessCount,
      execution,
      startedRevision,
      warnings,
      rawReply,
      partial,
      reasoning,
      usage,
      finish,
      error,
      native,
      spresetToolCalls,
      outputTransformed,
      completedAt,
      ...request
    } = attempt;
    return [
      JSON.stringify(request),
      JSON.stringify({
        workingState,
        variableSuccessCount,
        execution,
        startedRevision,
        warnings,
        rawReply,
        partial,
        reasoning,
        usage,
        finish,
        error,
        native,
        spresetToolCalls,
        outputTransformed,
        completedAt,
      }),
    ];
  }
  private attempt(row: Row | undefined): Attempt | null {
    if (!row) return null;
    try {
      return validateAttempt({
        ...validateAttemptData({ ...JSON.parse(String(row.request_json)), ...JSON.parse(String(row.checkpoint_json)) }),
        id: row.id,
        sessionId: row.session_id,
        status: row.status,
      });
    } catch (error) {
      throw new ContractError(`请求记录损坏: ${String(error)}`, 'storage-error');
    }
  }
  getAttempt(sessionId: string, id?: string): Attempt | null {
    sessionIdValue(sessionId);
    if (id !== undefined) uuidValue(id);
    this.getSession(sessionId);
    try {
      const row =
        id === undefined
          ? this.db
              .prepare('SELECT * FROM attempts WHERE session_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1')
              .get(sessionId)
          : this.db.prepare('SELECT * FROM attempts WHERE session_id=? AND id=?').get(sessionId, id);
      const result = this.attempt(row as Row | undefined);
      if (id !== undefined && !result) throw new ContractError('请求不存在或不属于该会话', 'not-found');
      return result;
    } catch (error) {
      return storageError(error);
    }
  }
  getAttemptHeader(sessionId: string): AttemptRecordHeader | null {
    this.getSession(sessionId);
    try {
      const row = this.db.prepare(`SELECT id, status, created_at,
        json_extract(checkpoint_json, '$.completedAt') AS completed_at,
        json_extract(checkpoint_json, '$.native.forwarded') AS forwarded
        FROM attempts WHERE session_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1`).get(sessionId);
      return row ? {
        id: String(row.id), sessionId, status: row.status as Attempt['status'], createdAt: Number(row.created_at),
        completedAt: row.completed_at === null ? null : Number(row.completed_at),
        forwarded: row.forwarded === null ? null : Boolean(row.forwarded),
      } : null;
    } catch (error) {
      return storageError(error);
    }
  }
  findAttempt(id: string): Attempt | null {
    uuidValue(id);
    try {
      return this.attempt(this.db.prepare('SELECT * FROM attempts WHERE id=?').get(id) as Row | undefined);
    } catch (error) {
      return storageError(error);
    }
  }
  getAttemptLinksForProjection(sessionId: string): ProjectionAttempt[] {
    this.getSession(sessionId);
    try {
      return this.db
        .prepare('SELECT id,status,projection_json FROM attempts WHERE session_id=? ORDER BY rowid')
        .all(sessionId)
        .map(row => {
          const projection = JSON.parse(String(row.projection_json)) as Omit<ProjectionAttempt, 'id' | 'status'>;
          return {
            id: String(row.id),
            status: row.status as ProjectionAttempt['status'],
            action: actionValue(projection.action),
            targetMessageId: projection.targetMessageId,
            createdAt: projection.createdAt,
            native: projection.native,
          };
        });
    } catch (error) {
      return storageError(error);
    }
  }
  getUserMessageTimes(sessionId: string): ReadonlyMap<string, number> {
    const times = new Map<string, number>();
    for (const attempt of this.getAttemptLinksForProjection(sessionId))
      if (attempt.action === 'normal' && attempt.native) times.set(attempt.native.inputMessageId, attempt.createdAt);
    return times;
  }
  listAttempts(sessionId: string): Attempt[] {
    sessionIdValue(sessionId);
    try {
      return this.db
        .prepare('SELECT * FROM attempts WHERE session_id=? ORDER BY rowid')
        .all(sessionId)
        .map(row => this.attempt(row as Row)!);
    } catch (error) {
      return storageError(error);
    }
  }
  createAttempt(value: Attempt): Attempt {
    const attempt = validateAttempt(value);
    return this.transaction(() => {
      if (this.findAttempt(attempt.id)) throw new ContractError('requestId 已被使用', 'request-id-conflict');
      const session = this.getSession(attempt.sessionId);
      if (
        attempt.status !== 'running' ||
        session.activeAttemptId !== attempt.id ||
        session.revision !== attempt.startedRevision
      )
        throw new ContractError('请求必须与会话启动状态一起提交', 'storage-error');
      this.db
        .prepare(
          'INSERT INTO attempts(id,session_id,status,created_at,projection_json,request_json,checkpoint_json) VALUES(?,?,?,?,?,?,?)',
        )
        .run(
          attempt.id,
          attempt.sessionId,
          attempt.status,
          attempt.createdAt,
          this.attemptProjectionJson(attempt),
          ...this.attemptColumns(attempt),
        );
      return attempt;
    });
  }
  saveAttempt(value: Attempt): Attempt {
    const attempt = validateAttempt(value);
    return this.transaction(() => {
      const old = this.db
        .prepare('SELECT status,request_json,projection_json FROM attempts WHERE id=? AND session_id=?')
        .get(attempt.id, attempt.sessionId);
      if (!old) throw new ContractError('请求不存在或不属于该会话', 'not-found');
      if (old.status !== 'running' && old.status !== attempt.status)
        throw new ContractError('请求已结算', 'revision-conflict');
      const [request, checkpoint] = this.attemptColumns(attempt),
        projection = this.attemptProjectionJson(attempt);
      const changed = [
        { field: 'status', value: attempt.status },
        { field: 'checkpoint_json', value: checkpoint },
      ];
      if (old.request_json !== request) changed.push({ field: 'request_json', value: request });
      if (old.projection_json !== projection) changed.push({ field: 'projection_json', value: projection });
      this.db
        .prepare(`UPDATE attempts SET ${changed.map(item => `${item.field}=?`).join(',')} WHERE id=? AND session_id=?`)
        .run(...changed.map(item => item.value), attempt.id, attempt.sessionId);
      return attempt;
    });
  }
  /** Variable acknowledgements replace only the mutable checkpoint, in the caller's transaction. */
  saveAttemptCheckpoint(
    sessionId: string,
    attemptId: string,
    expectedStartedRevision: number,
    checkpoint: Pick<Attempt, 'workingState' | 'variableSuccessCount' | 'execution'>,
  ): Attempt {
    sessionIdValue(sessionId);
    uuidValue(attemptId);
    revisionValue(expectedStartedRevision);
    const workingState = validateLocalState(checkpoint.workingState);
    const variableSuccessCount =
      checkpoint.variableSuccessCount === undefined ? undefined : nonnegativeInteger(checkpoint.variableSuccessCount);
    const execution = checkpoint.execution === undefined ? undefined : jsonObject(checkpoint.execution);
    return this.transaction(() => {
      const session = this.getSession(sessionId),
        row = this.db
          .prepare('SELECT status,checkpoint_json FROM attempts WHERE id=? AND session_id=?')
          .get(attemptId, sessionId);
      if (!row) throw new ContractError('请求不存在或不属于该会话', 'not-found');
      const current = JSON.parse(String(row.checkpoint_json));
      checkRevision(current.startedRevision, expectedStartedRevision);
      checkRevision(session.revision, expectedStartedRevision);
      if (row.status !== 'running' || session.activeAttemptId !== attemptId)
        throw new ContractError('生成请求已失效', 'busy');
      this.db
        .prepare('UPDATE attempts SET checkpoint_json=? WHERE id=? AND session_id=?')
        .run(JSON.stringify({ ...current, workingState, variableSuccessCount, execution }), attemptId, sessionId);
      return this.getAttempt(sessionId, attemptId)!;
    });
  }
  async readSnapshot(
    sessionId: string,
    history: 'recent' | 'prompt' | 'metadata' | { beforePosition?: number } = 'recent',
  ): Promise<StorageSnapshot> {
    const captured = this.readTransaction(() => {
      const session = this.getSession(sessionId);
      const page = typeof history === 'object' ? this.getMessagesPage(sessionId, history) : undefined;
      const messages =
        page ? page.messages : history === 'metadata'
          ? []
          : history === 'recent'
            ? this.getMessagesPage(sessionId).messages
            : this.getMessagesForPrompt(sessionId);
      const selected = this.findSelectedSnapshot(sessionId),
        preceding = this.findSelectedSnapshot(sessionId, messages[0]?.position);
      const settings = this.getSettings();
      const globals = this.getGlobals();
      const presetId = settings.data.defaultPresetId;
      if (!presetId) throw new ContractError('请先选择全局预设', 'invalid-preset');
      const character = session.characterId ? this.getAsset(session.characterId, 'character') : emptyCharacter(),
        preset = this.getAsset(presetId, 'preset');
      const persona = settings.data.defaultPersonaId ? this.getAsset(settings.data.defaultPersonaId, 'persona') : null;
      const sources = collectWorldbookSources(
        session,
        character.bindings,
        preset.bindings,
        persona?.bindings ?? null,
        settings.data,
      );
      const worldbooks = [...sources.keys()].map(id => this.getAsset(id, 'worldbook'));
      const assets: Record<string, number> = {},
        assetContentHashes: Record<string, string> = {};
      for (const asset of [
        ...(session.characterId ? [character] : []),
        preset,
        ...(persona ? [persona] : []),
        ...worldbooks,
      ]) {
        assets[asset.id] = asset.revision;
        assetContentHashes[asset.id] = asset.contentHash;
      }
      return {
        session,
        messages,
        ...(page?.hasMore && page.beforePosition !== null ? { historyBefore: page.beforePosition } : {}),
        selected,
        preceding,
        globals,
        variableResources: { character: session.characterId ? character : null, preset },
        worldbooks: worldbooks.map(book => ({ id: book.id, name: book.name, sources: sources.get(book.id)! })),
        resources: { character, preset, persona, worldbooks, settings },
        revisions: {
          assets,
          assetContentHashes,
          settings: settings.revision,
          settingsContentHash: settings.contentHash,
          globals: globals.revision,
          session: session.revision,
        },
      };
    });
    const { selected, preceding, ...snapshot } = captured;
    const first = snapshot.messages[0],
      firstCandidate = first?.role === 'assistant' ? selectedCandidate(first) : null;
    const initial: VariableRuntimeState =
      !selected || (!preceding && first?.role === 'user')
        ? await initializeOpening(snapshot.session, snapshot.session.initialization.openingId, this.variableRunner)
        : { values: {} };
    const state = selected
      ? { ...selected.state, worldInfoTiming: selected.worldInfoTiming }
      : { ...initial, worldInfoTiming: {} };
    const precedingState = preceding
      ? { ...preceding.state, worldInfoTiming: preceding.worldInfoTiming }
      : firstCandidate
        ? { ...firstCandidate.stateAfter, worldInfoTiming: firstCandidate.worldInfoTiming }
        : {
            ...(first ? initial : { values: state.values, ...(state.mvu ? { mvu: state.mvu } : {}) }),
            worldInfoTiming: {},
          };
    return {
      ...snapshot,
      state,
      precedingState,
      variableSource: selected
        ? { type: 'message', messageId: selected.messageId, candidateId: selected.candidateId }
        : { type: 'initialization', openingId: snapshot.session.initialization.openingId },
    };
  }
  assertRevisions(revisions: ResourceRevisions, sessionId: string): void {
    checkRevision(this.getSession(sessionId).revision, revisions.session);
    this.settingsFile.assertCurrent(revisions.settings, revisions.settingsContentHash);
    checkRevision(this.getGlobals().revision, revisions.globals);
    for (const [id, revision] of Object.entries(revisions.assets)) {
      try {
        this.resourceFiles.assertCurrent(id, revision, revisions.assetContentHashes[id]);
      } catch (error) {
        if (error instanceof ContractError && error.code === 'not-found')
          throw new ContractError('请求引用的资源已删除', 'revision-conflict');
        throw error;
      }
    }
  }
  async withRunLock<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    sessionIdValue(sessionId);
    let acquired = false;
    try {
      return await withFileLock(
        join(this.root, `${sessionId}.run`),
        () => {
          acquired = true;
          return operation();
        },
        { waitMs: 1 },
      );
    } catch (error) {
      if (acquired) throw error;
      if (error instanceof Error && error.message.startsWith('atomic-write: timed out waiting for the writer lock at '))
        throw new ContractError('会话正由另一进程使用', 'busy');
      return storageError(error);
    }
  }
  async withGlobalsLock<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    let acquired = false;
    try {
      return await withFileLock(
        join(this.root, 'globals.eval'),
        () => {
          acquired = true;
          signal?.throwIfAborted();
          return operation();
        },
        { waitMs: 35000 },
      );
    } catch (error) {
      if (acquired) throw error;
      if (error instanceof Error && error.message.startsWith('atomic-write: timed out waiting for the writer lock at '))
        throw new ContractError('全局变量正在求值，请稍后重试', 'busy');
      return storageError(error);
    }
  }
  private readRecoveryWarnings(): RecoveryWarning[] {
    let attempts: Attempt[];
    try {
      attempts = this.db
        .prepare("SELECT * FROM attempts WHERE status='running'")
        .all()
        .map(row => this.attempt(row as Row)!);
    } catch (error) {
      return storageError(error);
    }
    const warnings: RecoveryWarning[] = [];
    for (const attempt of attempts)
      warnings.push({
        sessionId: attempt.sessionId,
        attemptId: attempt.id,
        code: 'recovery-blocked',
        message: attempt.native
          ? '原生请求等待对照 DSH 持久结算恢复，恢复前会话保持锁定'
          : '请求缺少原生执行关联，无法对照新检查点恢复；会话保持锁定',
      });
    return warnings;
  }
}

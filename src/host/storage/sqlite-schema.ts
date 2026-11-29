import { ContractError, revisionValue } from '../../shared/core/model.js';
import type { Session, SettingsData } from '../../shared/core/model.js';
import { validateSession, validateSessionData } from '../../shared/core/message.js';
import { RevisionConflict } from './file-json.js';

export type Row = Record<string, string | number | bigint | Uint8Array | null>;

export const SCHEMA_VERSION = 6;

export const SCHEMA_DDL = `CREATE TABLE sessions(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, updated_at INTEGER NOT NULL, active_attempt_id TEXT, json TEXT NOT NULL);
CREATE TABLE messages(id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, position INTEGER NOT NULL, role TEXT NOT NULL, revision INTEGER NOT NULL, speaker TEXT NOT NULL, text TEXT, source_text TEXT, extra_json TEXT, selected_candidate_id TEXT, UNIQUE(session_id,position));
CREATE TABLE candidates(id TEXT PRIMARY KEY, message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE, position INTEGER NOT NULL, body_json TEXT NOT NULL, state_json TEXT NOT NULL, world_info_timing_json TEXT NOT NULL, UNIQUE(message_id,position));
CREATE INDEX messages_by_role_position ON messages(session_id,role,position DESC);
CREATE TABLE state(key TEXT PRIMARY KEY, revision INTEGER NOT NULL, json TEXT NOT NULL);
CREATE TABLE attempts(id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, status TEXT NOT NULL, created_at INTEGER NOT NULL, projection_json TEXT NOT NULL, request_json TEXT NOT NULL, checkpoint_json TEXT NOT NULL);
CREATE INDEX attempts_by_session ON attempts(session_id);`;

export const DEFAULT_SETTINGS: SettingsData = {
  worldInfo: {
    depth: 2,
    budgetPercent: 25,
    budgetCap: 0,
    recursive: false,
    maxRecursion: 0,
    minActivations: 0,
    minActivationsDepthMax: 0,
    caseSensitive: false,
    matchWholeWords: false,
    useGroupScoring: false,
    characterStrategy: 1,
    includeNames: true,
    overflowAlert: false,
  },
  globalWorldbookIds: [],
  characterWorldbookIds: {},
  defaultPersonaId: null,
  defaultPresetId: null,
  allowCharacterRegex: true,
  allowPresetRegex: true,
  globalRegex: [],
  authorsNote: { text: '', interval: 1, depth: 4, role: 'system', position: 'after' },
  powerUser: {},
  customStoppingStrings: '',
  customStoppingStringsMacro: true,
};

export function checkRevision(actual: number, expected: number): void {
  revisionValue(expected);
  if (actual !== expected) throw new RevisionConflict(actual);
}

export function storageError(error: unknown): never {
  if (error instanceof ContractError) throw error;
  throw new ContractError(error instanceof Error ? error.message : String(error), 'storage-error');
}

export function hydrateSessionRow(row: Row | undefined): Session {
  if (!row) throw new ContractError('会话不存在', 'not-found');
  try {
    return validateSession({
      ...validateSessionData(JSON.parse(String(row.json))),
      id: row.id,
      revision: row.revision,
      updatedAt: row.updated_at,
      activeAttemptId: row.active_attempt_id,
    });
  } catch (error) {
    throw new ContractError(`会话数据损坏: ${String(error)}`, 'storage-error');
  }
}

export function serializeSessionData(session: Session): string {
  const { id: _id, revision: _revision, updatedAt: _updatedAt, activeAttemptId: _activeAttemptId, ...data } = session;
  return JSON.stringify(validateSessionData(data));
}

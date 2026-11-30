import { SESSION_WINDOW_FORMAT } from './session-window.js';

type RecordNode = Record<string, unknown>;
type FieldPath = string[];

export const SNAPSHOT_WIRE_LIMIT = 128;
const FORMAT = 'airp-snapshot-cache-1';
const MIN_FIELD_LENGTH = 4096;
export const isSnapshotTextCacheable = (text: string): boolean => text.length >= MIN_FIELD_LENGTH;

interface SnapshotPacket {
  format: typeof FORMAT;
  body: RecordNode;
  references: Array<[FieldPath, string]>;
  values: RecordNode;
}

function node(value: unknown): RecordNode | undefined {
  return value !== null && typeof value === 'object' ? value as RecordNode : undefined;
}

function read(value: unknown, path: FieldPath): unknown {
  for (const key of path) {
    const parent = node(value);
    if (!parent || !Object.hasOwn(parent, key)) return;
    value = parent[key];
  }
  return value;
}

function write(target: RecordNode, path: FieldPath, value: unknown): void {
  const parent = node(read(target, path.slice(0, -1)));
  const key = path.at(-1);
  if (!parent || !key || !Object.hasOwn(parent, key)) throw new Error('无效的快照缓存字段');
  Object.defineProperty(parent, key, { value, enumerable: true, configurable: true, writable: true });
}

function shell(value: RecordNode): RecordNode {
  return (Array.isArray(value) ? [...value] : { ...value }) as RecordNode;
}

export function packSnapshotFields(value: unknown, known: ReadonlySet<string>, hash: (serialized: string) => string): unknown {
  const root = node(value);
  if (!root) return value;
  const body = shell(root);
  const references: SnapshotPacket['references'] = [];
  const values: RecordNode = Object.create(null);
  const copied = new WeakSet([body]);
  const stash = (path: FieldPath, onlyKnown = false) => {
    const data = read(body, path);
    if (data === undefined || (typeof data === 'string' && data.length < MIN_FIELD_LENGTH)) return;
    const serialized = JSON.stringify(data);
    if (serialized.length < MIN_FIELD_LENGTH) return;
    const key = hash(serialized);
    if (onlyKnown && !known.has(key)) return;
    let parent = body;
    for (const segment of path.slice(0, -1)) {
      let child = node(parent[segment])!;
      if (!copied.has(child)) {
        child = shell(child);
        copied.add(child);
        parent[segment] = child;
      }
      parent = child;
    }
    write(body, path, null);
    references.push([path, key]);
    if (!known.has(key)) values[key] = data;
  };
  const fields = ['characterData', 'presetData', 'variables', 'mvu', 'globals', 'variableSchema', 'resourceVariables'];
  for (const scope of ['runtime', 'snapshot']) {
    for (const key of fields) stash([scope, key]);
    const books = read(body, [scope, 'worldbooks']);
    if (Array.isArray(books)) for (const index of books.keys()) stash([scope, 'worldbooks', String(index), 'data']);
    if (scope === 'snapshot') stash([scope, 'messages']);
  }
  for (const key of ['initialization', 'variableDefinition', 'metadata']) stash(['session', key]);
  for (const key of ['variables', 'mvu', 'globals', 'result']) stash([key]);
  if (Array.isArray(body.display)) for (const index of body.display.keys()) {
    stash(['display', String(index), 'text']);
    stash(['display', String(index), 'reasoning']);
  }
  if (body.format === SESSION_WINDOW_FORMAT) {
    const stashMessageList = (rootPath: FieldPath, list: unknown) => {
      if (!Array.isArray(list)) return;
      for (const [index, message] of list.entries()) {
        const path = [...rootPath, String(index)];
        if (node(message)?.role === 'user') stash([...path, 'text'], true);
        const candidates = node(message)?.candidates;
        if (Array.isArray(candidates)) for (const candidate of candidates.keys()) {
          stash([...path, 'candidates', String(candidate), 'value', 'text'], true);
          stash([...path, 'candidates', String(candidate), 'value', 'reasoning'], true);
        }
      }
    };
    stashMessageList(['messages'], body.messages);
    stashMessageList(['messagesDelta', 'upserted'], node(body.messagesDelta)?.upserted);
  }
  if (!body.session && !body.sessionPatch) stash(['messages']);
  return references.length ? { format: FORMAT, body, references, values } satisfies SnapshotPacket : value;
}

export class SnapshotWireCache {
  private entries = new Map<string, { value: unknown; length: number }>();
  private length = 0;

  capture(): Map<string, unknown> {
    return new Map(Array.from(this.entries, ([key, entry]) => [key, entry.value]));
  }

  rememberText(key: string, text: string): void {
    if (isSnapshotTextCacheable(text)) this.remember(key, text);
  }

  private remember(key: string, value: unknown): void {
    const entry = this.entries.get(key);
    if (entry) {
      this.entries.delete(key);
      this.entries.set(key, entry);
      return;
    }
    const length = JSON.stringify(value).length;
    if (length > 8 * 1024 * 1024) return;
    this.entries.set(key, { value, length });
    this.length += length;
    while (this.entries.size > SNAPSHOT_WIRE_LIMIT || this.length > 24 * 1024 * 1024) {
      const oldest = this.entries.keys().next().value!;
      this.length -= this.entries.get(oldest)!.length;
      this.entries.delete(oldest);
    }
  }

  unpack(value: unknown, base: ReadonlyMap<string, unknown>): unknown {
    if (node(value)?.format !== FORMAT) return value;
    const packet = value as SnapshotPacket;
    for (const [path, key] of packet.references) {
      const field = Object.hasOwn(packet.values, key) ? packet.values[key] : base.get(key);
      if (field === undefined) throw new Error('快照缓存已失效，未能恢复响应');
      write(packet.body, path, field);
    }
    for (const key of new Set(packet.references.map(([, key]) => key))) {
      const data = Object.hasOwn(packet.values, key) ? packet.values[key] : base.get(key);
      this.remember(key, data);
    }
    return packet.body;
  }
}

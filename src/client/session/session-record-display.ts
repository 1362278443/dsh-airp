import type { Asset, AttemptStatus, JsonObject, JsonValue } from '../../shared/core/model.js';

const statusLabels: Record<AttemptStatus, string> = {
  running: '进行中',
  completed: '已完成',
  cancelled: '已取消',
  error: '失败',
  interrupted: '已中断',
};
const sourceLabels: Record<string, string> = {
  chat: '本局附加',
  persona: '人设',
  preset: '预设',
  character: '角色',
  global: '全局',
};
const reasonLabels: Record<string, string> = {
  disabled: '条目已禁用',
  'disabled-position': '该注入位置未启用',
  'trigger-mismatch': '本次操作不在触发范围内',
  'character-filter': '不符合角色筛选条件',
  timing: '延迟或冷却条件未满足',
  recursion: '递归条件未满足',
  decorator: '内容指令禁止激活',
  'keyword-miss': '主关键词未命中',
  'secondary-miss': '次关键词条件未满足',
  'group-filtered': '分组筛选未选中',
  'budget-overflow': '世界书预算不足',
  'probability-failed': '概率判定未通过',
};
const positionLabels: Record<string, string> = {
  '0': '角色定义前',
  '1': '角色定义后',
  '2': '作者注释前',
  '3': '作者注释后',
  '4': '聊天深度',
  '5': '示例前',
  '6': '示例后',
  '7': '指定出口',
};
const object = (value: JsonValue | undefined): JsonObject | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
const label = (labels: Record<string, string>, key: string): string =>
  Object.hasOwn(labels, key) ? labels[key]! : key;

export function recordStatus(status: AttemptStatus, forwarded: boolean | undefined): string {
  return `${forwarded === undefined ? '发送状态未记录' : forwarded ? '已发送' : '未发送'} · ${statusLabels[status]}`;
}
export function positionLabel(value: JsonValue | undefined): string {
  return value === undefined || value === null ? '未记录' : label(positionLabels, String(value));
}
export interface DiagnosticRow {
  key: number;
  title: string;
  book: string;
  bookRevision: number | null;
  source: string;
  activated: boolean | null;
  reason: string;
  config: JsonObject | null;
  raw: JsonObject;
}

/** Resolve the same book + String(uid ?? storage key) identity used by world-info entries(). */
export function diagnosticRows(books: readonly Asset[], diagnostics: readonly JsonObject[]): DiagnosticRow[] {
  const byBook = new Map(books.map(book => [book.id, book]));
  const entries = new Map<string, JsonObject | null>();
  for (const book of books) {
    const raw = book.data.entries;
    const values = Array.isArray(raw)
      ? raw.map((value, index) => [String(index), value] as const)
      : Object.entries(object(raw) ?? {});
    for (const [key, value] of values) {
      const data = object(value);
      if (!data) continue;
      const id = `${book.id}.${String(data.uid ?? key)}`;
      // Duplicate compiler identities are ambiguous; never attribute one entry's title to another.
      entries.set(id, entries.has(id) ? null : data);
    }
  }
  return diagnostics.map((raw, key) => {
    const world = typeof raw.world === 'string' ? raw.world : '';
    const entryId =
      typeof raw.entryId === 'string'
        ? raw.entryId
        : world && raw.uid !== undefined
          ? `${world}.${String(raw.uid)}`
          : '';
    const book = byBook.get(world);
    const config = book && entryId.startsWith(`${world}.`) ? (entries.get(entryId) ?? null) : null;
    const title = [config?.comment, config?.name].find(value => typeof value === 'string' && value.trim());
    return {
      key,
      title: typeof title === 'string' ? title : `条目 ${String(raw.uid ?? raw.entryId ?? key + 1)}`,
      book: book?.name ?? (world || '未记录世界书'),
      bookRevision: book?.revision ?? null,
      source: typeof raw.source === 'string' ? label(sourceLabels, raw.source) : '未记录来源',
      activated: typeof raw.activated === 'boolean' ? raw.activated : null,
      reason: typeof raw.reason === 'string' ? label(reasonLabels, raw.reason) : '未记录原因',
      config,
      raw,
    };
  });
}

export interface MessagePart {
  index: number;
  type: string;
  text: string | null;
}
/** Text stays byte-for-byte unchanged; block boundaries and non-text payloads remain explicit. */
export function messageParts(message: JsonObject): MessagePart[] {
  if (typeof message.content === 'string') return [{ index: 0, type: 'text', text: message.content }];
  if (!Array.isArray(message.content)) return [];
  return message.content.map((value, index) => {
    const block = object(value);
    return {
      index,
      type: typeof block?.type === 'string' ? block.type : '未知内容块',
      text: typeof block?.text === 'string' ? block.text : null,
    };
  });
}

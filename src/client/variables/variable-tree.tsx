import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  IconCloseOutlineRegular,
  IconEditOutlineRegular,
  IconPlusOutlineRegular,
  IconTrashOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { JsonObject, JsonValue } from '../../shared/core/model.js';
import type { VariableOperation, VariableRevision, VariableWrite } from '../../shared/variables/variables.js';
import { formatVariablePath, parseVariablePath } from '../../shared/variables/variable-path.js';
import {
  affectedPaths,
  invertVariableOperation,
  reconcileVariableWrite,
  remainingFailedOperations,
  restoreFailedDrafts,
  treeValueAt,
} from './variable-tree-operations.js';
import type { FailedTreeOperation } from './variable-tree-operations.js';
import type { SessionEditState } from '../session/session-form-state.js';
import { Collapsible } from '../ui/Collapsible.js';
import { DragHandle, SortableList } from '../ui/SortableList.js';
import { useConfirmDialog } from '../ui/ConfirmModal.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { SelectMenu } from '../ui/SelectMenu.js';
import { formatUserError } from '../ui/error-copy.js';

export interface VariableTreeProps {
  value: JsonObject;
  schema?: JsonObject;
  targetKey: string;
  revision: VariableRevision;
  readOnly: boolean;
  isReadOnlyPath?: (path: readonly (string | number)[]) => boolean;
  persistence?: 'autosave' | 'draft';
  onOperations: (operations: VariableOperation[], expectedRevision: VariableRevision) => Promise<VariableWrite>;
  onEditState?: (state: SessionEditState) => void;
  onReload?: () => Promise<void>;
}

type PathSegment = string | number;
type Path = PathSegment[];

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

function olderRevision(next: VariableRevision, current: VariableRevision): boolean {
  return next.type === 'global' && current.type === 'global'
    ? next.revision < current.revision
    : next.type === 'session' &&
        current.type === 'session' &&
        (next.sessionRevision < current.sessionRevision ||
          (next.sessionRevision === current.sessionRevision &&
            (next.messageRevision ?? 0) < (current.messageRevision ?? 0)));
}

function encodePointer(path: Path): string {
  if (!path.length) return '';
  return encodeURIComponent(
    '/' + path.map(segment => String(segment).replace(/~/g, '~0').replace(/\//g, '~1')).join('/'),
  );
}

function pathKey(path: Path): string {
  return JSON.stringify(path);
}

function parseScalarInput(raw: string): JsonValue {
  const trimmed = raw.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null') return null;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(trimmed)) {
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']')) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    try {
      return JSON.parse(trimmed) as JsonValue;
    } catch {
      /* Treat malformed JSON syntax as literal string. */
    }
  }
  return raw;
}

function formatScalarText(value: JsonValue): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

function schemaAtPath(schema: JsonObject | undefined, path: Path): JsonObject | undefined {
  let current: JsonObject | undefined = schema;
  for (const segment of path) {
    if (!current || typeof current !== 'object' || Array.isArray(current)) return undefined;
    if (typeof segment === 'number') {
      const items = current.items;
      current = items && typeof items === 'object' && !Array.isArray(items) ? (items as JsonObject) : undefined;
    } else {
      const props = current.properties;
      if (props && typeof props === 'object' && !Array.isArray(props) && Object.hasOwn(props, segment)) {
        const next = (props as JsonObject)[segment];
        current = next && typeof next === 'object' && !Array.isArray(next) ? (next as JsonObject) : undefined;
      } else if (
        current.additionalProperties &&
        typeof current.additionalProperties === 'object' &&
        !Array.isArray(current.additionalProperties)
      ) {
        current = current.additionalProperties as JsonObject;
      } else {
        return undefined;
      }
    }
  }
  return current;
}

function collectContainerKeys(value: JsonValue, path: Path = [], out = new Set<string>()): Set<string> {
  if (value !== null && typeof value === 'object') {
    out.add(pathKey(path));
    if (Array.isArray(value)) {
      value.forEach((item, index) => collectContainerKeys(item, [...path, index], out));
    } else {
      for (const [key, item] of Object.entries(value)) collectContainerKeys(item, [...path, key], out);
    }
  }
  return out;
}

function matchesSearch(keyLabel: string, value: JsonValue, query: string): boolean {
  if (!query) return true;
  if (keyLabel.toLowerCase().includes(query)) return true;
  if (value === null || typeof value !== 'object') return formatScalarText(value).toLowerCase().includes(query);
  if (Array.isArray(value)) return value.some((item, index) => matchesSearch(String(index), item, query));
  return Object.entries(value).some(([k, v]) => matchesSearch(k, v, query));
}

function nextObjectKey(obj: JsonObject): string {
  if (!Object.hasOwn(obj, '新字段')) return '新字段';
  let index = 2;
  while (Object.hasOwn(obj, `新字段 ${index}`)) index++;
  return `新字段 ${index}`;
}

export function VariableTree(props: VariableTreeProps) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const { confirm, dialog: confirmDialog } = useConfirmDialog();

  const data = useRef({
    value: props.value,
    revision: props.revision,
    failed: [] as FailedTreeOperation[],
    busy: false,
    editing: false,
    blocked: false,
  });

  const [displayValue, setDisplayValue] = useState<JsonObject>(props.value);
  const [status, setStatus] = useState(props.persistence === 'draft' ? '修改后自动更新草稿' : '修改后自动保存');
  const [failed, setFailed] = useState<FailedTreeOperation[]>([]);
  const [undoStack, setUndoStack] = useState<VariableOperation[]>([]);
  const [busy, setBusy] = useState(false);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [addingTarget, setAddingTarget] = useState<{ path: Path; isArray: boolean; index?: number } | null>(null);
  const [addKeyDraft, setAddKeyDraft] = useState('');
  const [addValueDraft, setAddValueDraft] = useState('');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => collectContainerKeys(props.value));
  const [query, setQuery] = useState('');

  const alive = useRef(false);
  const epoch = useRef(0);
  const editRevision = useRef(props.revision);
  const editing = editingKey !== null || addingTarget !== null;

  const show = (value: JsonObject) => {
    setDisplayValue(value);
  };

  function retain(items: FailedTreeOperation[]) {
    data.current.failed = items;
    setFailed(items);
  }

  const effectiveReadOnly = props.readOnly || busy || data.current.blocked;

  const failedPathKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const item of failed) {
      if (!item.operation.path) continue;
      try {
        keys.add(pathKey(parseVariablePath(item.operation.path)));
      } catch {
        /* Ignore malformed diagnostic paths. */
      }
    }
    return keys;
  }, [failed]);

  async function save(
    operations: VariableOperation[],
    baseline: JsonObject,
    revision: VariableRevision,
    previous: FailedTreeOperation[] = data.current.failed,
    recordUndo = true,
  ) {
    if (data.current.busy || latest.current.readOnly) {
      show(data.current.value);
      return;
    }
    if (
      latest.current.isReadOnlyPath &&
      operations.some(operation =>
        affectedPaths(operation).some(
          path =>
            (!path.length && operation.op !== 'insert' && operation.op !== 'move') ||
            latest.current.isReadOnlyPath?.(path),
        ),
      )
    ) {
      data.current.editing = false;
      setEditingKey(null);
      setAddingTarget(null);
      show(data.current.value);
      setStatus('该字段为外部只读，请前往对应来源修改。');
      return;
    }
    const inverse =
      recordUndo && operations.length === 1 ? invertVariableOperation(operations[0]!, baseline) : null;
    const requestEpoch = epoch.current;
    data.current.busy = true;
    setBusy(true);
    data.current.editing = false;
    setEditingKey(null);
    setAddingTarget(null);
    setStatus(latest.current.persistence === 'draft' ? '正在更新草稿…' : '正在保存…');
    try {
      const result = await latest.current.onOperations(operations, revision);
      if (!alive.current || epoch.current !== requestEpoch) return;
      const remaining = remainingFailedOperations(previous, operations);
      const reconciled = reconcileVariableWrite(baseline, operations, result);
      const restored = restoreFailedDrafts(result.values, data.current.value, remaining);
      const all = [...restored.failed, ...reconciled.failed];
      const combined = restoreFailedDrafts(result.values, result.values, all);
      data.current.value = result.values;
      data.current.revision = result.revision;
      editRevision.current = result.revision;
      data.current.blocked = false;
      retain(combined.failed);
      show(combined.value);
      if (recordUndo && inverse && result.failed.length === 0 && result.succeeded.length === operations.length) {
        setUndoStack(prev => [...prev.slice(-19), inverse]);
      } else if (!recordUndo) {
        if (result.failed.length > 0) setUndoStack([]);
      }
      setStatus(
        latest.current.persistence === 'draft'
          ? all.length
            ? `${result.succeeded.length} 项已更新，${all.length} 项未通过`
            : '草稿已更新'
          : all.length
            ? `${result.succeeded.length} 项已保存，${all.length} 项未保存`
            : '已保存',
      );
    } catch (reason) {
      if (!alive.current || epoch.current !== requestEpoch) return;
      data.current.blocked = true;
      setUndoStack([]);
      const formatted = formatUserError(reason);
      const failure = {
        code: 'operation' as const,
        stage: 'operation' as const,
        reason: formatted.message,
      };
      retain([
        ...remainingFailedOperations(previous, operations),
        ...operations.map((operation, index) => ({
          operation,
          retryable: false,
          failure: { ...failure, index, path: operation.path },
        })),
      ]);
      setStatus(latest.current.persistence === 'draft' ? '修改未更新，请检查输入' : '修改未保存，请重新读取后再试');
    } finally {
      if (alive.current && epoch.current === requestEpoch) {
        data.current.busy = false;
        setBusy(false);
      }
    }
  }

  useEffect(() => {
    alive.current = true;
    epoch.current++;
    data.current = {
      value: latest.current.value,
      revision: latest.current.revision,
      failed: [],
      busy: false,
      editing: false,
      blocked: false,
    };
    editRevision.current = latest.current.revision;
    setDisplayValue(latest.current.value);
    setFailed([]);
    setUndoStack([]);
    setBusy(false);
    setEditingKey(null);
    setAddingTarget(null);
    setSelectedKey(null);
    setQuery('');
    setExpanded(collectContainerKeys(latest.current.value));
    setStatus(latest.current.persistence === 'draft' ? '修改后自动更新草稿' : '修改后自动保存');
    return () => {
      alive.current = false;
      epoch.current++;
      latest.current.onEditState?.({ dirty: false, busy: false });
    };
  }, [props.targetKey]);

  useEffect(() => {
    data.current.editing = editing;
  }, [editing]);

  useEffect(() => {
    if (
      data.current.busy ||
      data.current.editing ||
      olderRevision(props.revision, data.current.revision) ||
      (same(props.revision, data.current.revision) && same(props.value, data.current.value))
    )
      return;
    const revisionChanged = !same(props.revision, data.current.revision);
    const sourceChanged =
      props.revision.type === 'session' &&
      data.current.revision.type === 'session' &&
      !same(props.revision.source, data.current.revision.source);
    const retained = sourceChanged
      ? data.current.failed.map(item => ({ ...item, retryable: false }))
      : data.current.failed;
    const next = restoreFailedDrafts(props.value, data.current.value, retained);
    if (revisionChanged) setUndoStack([]);
    if (sourceChanged && retained.length) setStatus('数据已更新，请重新读取后再编辑');
    data.current.value = props.value;
    data.current.revision = props.revision;
    editRevision.current = props.revision;
    retain(next.failed);
    show(next.value);
  }, [props.value, props.revision, busy, editing]);

  useLayoutEffect(() => {
    props.onEditState?.({ dirty: editing || failed.length > 0, busy });
  }, [editing, failed, busy, props.onEditState]);

  async function reload() {
    if (busy) return;
    setBusy(true);
    try {
      await latest.current.onReload?.();
      data.current.blocked = false;
      data.current.editing = false;
      setEditingKey(null);
      setAddingTarget(null);
      setUndoStack([]);
      retain([]);
      data.current.value = latest.current.value;
      data.current.revision = latest.current.revision;
      editRevision.current = latest.current.revision;
      show(latest.current.value);
      setStatus('已重新读取');
    } catch (reason) {
      setStatus(formatUserError(reason).message);
    } finally {
      setBusy(false);
    }
  }

  function undoLast() {
    if (effectiveReadOnly || editing || !undoStack.length) return;
    const op = undoStack[undoStack.length - 1]!;
    setUndoStack(prev => prev.slice(0, -1));
    void save([op], data.current.value, data.current.revision, data.current.failed, false);
  }

  function focusFailure(item: FailedTreeOperation) {
    const path = parseVariablePath(item.failure.issues?.[0]?.path || item.operation.path);
    try {
      treeValueAt(displayValue, path);
    } catch {
      /* Still attempt to expand ancestors and focus tree. */
    }
    const key = pathKey(path);
    setExpanded(prev => {
      const next = new Set(prev);
      for (let i = 0; i < path.length; i++) next.add(pathKey(path.slice(0, i)));
      return next;
    });
    setSelectedKey(key);
    requestAnimationFrame(() => {
      const target = host.current?.querySelector<HTMLElement>(`[data-path="${encodePointer(path)}"]`);
      target?.scrollIntoView({ block: 'nearest' });
      target?.focus();
    });
  }

  function startEdit(path: Path, currentVal: JsonValue) {
    if (effectiveReadOnly || !path.length || latest.current.isReadOnlyPath?.(path)) return;
    const key = pathKey(path);
    if (editingKey === key) return;
    if (!data.current.editing) editRevision.current = data.current.revision;
    data.current.editing = true;
    setSelectedKey(key);
    setAddingTarget(null);
    setEditingKey(key);
    setEditDraft(formatScalarText(currentVal));
  }

  function cancelEdit() {
    data.current.editing = false;
    setEditingKey(null);
    setAddingTarget(null);
  }

  function commitEdit(path: Path, rawValue: string) {
    const parsed = parseScalarInput(rawValue);
    const operation: VariableOperation = { op: 'replace', path: formatVariablePath(path), value: parsed };
    void save([operation], data.current.value, editRevision.current);
  }

  function startAdd(path: Path, container: JsonObject | JsonValue[]) {
    if (effectiveReadOnly || (path.length > 0 && latest.current.isReadOnlyPath?.(path))) return;
    if (!data.current.editing) editRevision.current = data.current.revision;
    data.current.editing = true;
    setEditingKey(null);
    setExpanded(prev => new Set([...prev, pathKey(path)]));
    if (Array.isArray(container)) {
      setAddingTarget({ path, isArray: true, index: container.length });
      setAddKeyDraft('');
      setAddValueDraft('');
      return;
    }
    setAddingTarget({ path, isArray: false });
    setAddKeyDraft(nextObjectKey(container));
    setAddValueDraft('');
  }

  function commitAdd() {
    if (!addingTarget) return;
    if (addingTarget.isArray) {
      const operation: VariableOperation = {
        op: 'insert',
        path: formatVariablePath(addingTarget.path),
        index: addingTarget.index ?? 0,
        value: parseScalarInput(addValueDraft),
      };
      void save([operation], data.current.value, editRevision.current);
      return;
    }
    const key = addKeyDraft;
    if (!key) {
      setStatus('字段名不能为空。');
      return;
    }
    const operation: VariableOperation = {
      op: 'insert',
      path: formatVariablePath(addingTarget.path),
      key,
      value: parseScalarInput(addValueDraft),
    };
    void save([operation], data.current.value, editRevision.current);
  }

  function removeNode(path: Path, nodeValue: JsonValue) {
    if (effectiveReadOnly || !path.length || latest.current.isReadOnlyPath?.(path)) return;
    const varPath = formatVariablePath(path);
    const execute = () => {
      const operation: VariableOperation = { op: 'remove', path: varPath };
      void save([operation], data.current.value, data.current.revision);
    };
    const isNonEmptyContainer =
      nodeValue !== null &&
      typeof nodeValue === 'object' &&
      (Array.isArray(nodeValue) ? nodeValue.length > 0 : Object.keys(nodeValue).length > 0);
    if (isNonEmptyContainer) {
      confirm({
        title: '删除整个字段？',
        message: `将删除「${varPath}」及其内部全部子项，确认删除？`,
        confirmLabel: '删除',
        danger: true,
        onConfirm: execute,
      });
      return;
    }
    execute();
  }

  function moveArrayItemTo(parentPath: Path, fromIndex: number, toIndex: number) {
    if (effectiveReadOnly || fromIndex === toIndex) return;
    const fromPath = [...parentPath, fromIndex];
    if (latest.current.isReadOnlyPath?.(fromPath)) return;
    const operation: VariableOperation = {
      op: 'move',
      from: formatVariablePath(fromPath),
      path: formatVariablePath(parentPath),
      index: toIndex,
    };
    void save([operation], data.current.value, data.current.revision);
  }

  function toggleExpand(key: string) {
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const normalizedQuery = query.trim().toLowerCase();

  function renderAddRow(parentPath: Path, depth: number) {
    if (!addingTarget || pathKey(addingTarget.path) !== pathKey(parentPath)) return null;
    return (
      <div
        className="airp-ntree-add-row"
        style={{ paddingLeft: `${depth * 18 + 12}px` }}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.preventDefault();
            cancelEdit();
          }
        }}
      >
        {!addingTarget.isArray && (
          <>
            <input
              className="airp-ntree-input airp-ntree-add-key"
              aria-label="新增字段名"
              placeholder="字段名"
              value={addKeyDraft}
              onChange={event => setAddKeyDraft(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  commitAdd();
                }
              }}
            />
            <span className="airp-ntree-sep">:</span>
          </>
        )}
        <input
          className="airp-ntree-input airp-ntree-add-val"
          aria-label={addingTarget.isArray ? '新增列表项值' : '新增字段值'}
          placeholder="输入值（支持数字、true/false、JSON）"
          autoFocus
          value={addValueDraft}
          onChange={event => setAddValueDraft(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commitAdd();
            }
          }}
        />
        <Button size="sm" variant="primary" onClick={commitAdd}>
          添加
        </Button>
        <Button size="sm" variant="ghost" onClick={cancelEdit}>
          取消
        </Button>
      </div>
    );
  }

  function renderNode(keyLabel: string, nodeValue: JsonValue, path: Path, depth: number, inArray = false) {
    if (normalizedQuery && !matchesSearch(keyLabel, nodeValue, normalizedQuery)) return null;
    const key = pathKey(path);
    const pointer = encodePointer(path);
    const isContainer = nodeValue !== null && typeof nodeValue === 'object';
    const isArray = Array.isArray(nodeValue);
    const isOpen = normalizedQuery ? true : expanded.has(key);
    const isSelected = selectedKey === key;
    const isFailed = failedPathKeys.has(key);
    const isEditing = editingKey === key;
    const nodeReadOnly = effectiveReadOnly || Boolean(latest.current.isReadOnlyPath?.(path));
    const nodeSchema = schemaAtPath(props.schema, path);
    const enumValues = Array.isArray(nodeSchema?.enum) ? (nodeSchema.enum as JsonValue[]) : undefined;
    const varPath = formatVariablePath(path);
    const entries: Array<[string | number, JsonValue]> = isContainer
      ? isArray
        ? nodeValue.map((item, idx) => [idx, item])
        : Object.entries(nodeValue)
      : [];

    const valueClass =
      nodeValue === null
        ? 'airp-ntree-val--null'
        : typeof nodeValue === 'number'
          ? 'airp-ntree-val--number'
          : typeof nodeValue === 'boolean'
            ? 'airp-ntree-val--boolean'
            : 'airp-ntree-val--string';

    return (
      <div
        key={key}
        data-row-key={inArray ? key : undefined}
        role="treeitem"
        tabIndex={isSelected ? 0 : -1}
        aria-selected={isSelected}
        aria-expanded={isContainer ? isOpen : undefined}
        data-path={pointer}
        className={`airp-ntree-node${isFailed ? ' airp-tree-invalid' : ''}${isSelected ? ' is-selected' : ''}`}
      >
        <div
          className="airp-ntree-row"
          style={{ paddingLeft: `${depth * 18 + 8}px` }}
          onClick={() => setSelectedKey(key)}
        >
          {inArray && !nodeReadOnly && !normalizedQuery && (
            <DragHandle rowKey={key} label={`拖动排序 ${varPath}`} />
          )}
          {isContainer ? (
            <button
              type="button"
              className="airp-ntree-toggle"
              aria-label={isOpen ? `折叠 ${keyLabel}` : `展开 ${keyLabel}`}
              aria-expanded={isOpen}
              onClick={event => {
                event.stopPropagation();
                toggleExpand(key);
              }}
            >
              <IconChevronDownOutlineRegular size={14} className="airp-ntree-chevron" />
            </button>
          ) : (
            <span className="airp-ntree-spacer" aria-hidden="true" />
          )}
          <span className={`airp-ntree-key${inArray ? ' is-index' : ''}`}>
            {inArray ? `[${keyLabel}]` : keyLabel}
          </span>
          <span className="airp-ntree-sep">:</span>
          {isEditing ? (
            <div className="airp-ntree-edit" onClick={event => event.stopPropagation()}>
              {enumValues ? (
                <SelectMenu
                  ariaLabel={`编辑 ${varPath}`}
                  size="sm"
                  value={editDraft}
                  options={enumValues.map(choice => {
                    const text = formatScalarText(choice);
                    return { value: text, label: text };
                  })}
                  onChange={next => {
                    setEditDraft(next);
                    const picked = enumValues.find(item => formatScalarText(item) === next);
                    if (picked !== undefined) {
                      void save([{ op: 'replace', path: varPath, value: picked }], data.current.value, editRevision.current);
                    }
                  }}
                />
              ) : (
                <input
                  className="airp-ntree-input"
                  aria-label={`编辑 ${varPath}`}
                  autoFocus
                  value={editDraft}
                  onChange={event => setEditDraft(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      commitEdit(path, editDraft);
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      cancelEdit();
                    }
                  }}
                />
              )}
              {!enumValues && (
                <button
                  type="button"
                  className="airp-ntree-act"
                  aria-label="确认修改"
                  onClick={() => commitEdit(path, editDraft)}
                >
                  <IconCheckOutlineRegular size={14} />
                </button>
              )}
              <button type="button" className="airp-ntree-act" aria-label="取消编辑" onClick={cancelEdit}>
                <IconCloseOutlineRegular size={14} />
              </button>
            </div>
          ) : isContainer ? (
            <span className="airp-ntree-meta">
              {isArray ? `${entries.length} 项` : `${entries.length} 个字段`}
            </span>
          ) : (
            <span
              className={`airp-ntree-value ${valueClass}${nodeReadOnly ? ' is-readonly' : ''}`}
              title={nodeReadOnly ? undefined : '点击编辑'}
              onClick={event => {
                if (nodeReadOnly) return;
                event.stopPropagation();
                startEdit(path, nodeValue);
              }}
              onDoubleClick={event => {
                if (nodeReadOnly) return;
                event.stopPropagation();
                startEdit(path, nodeValue);
              }}
            >
              {formatScalarText(nodeValue)}
            </span>
          )}
          {!nodeReadOnly && !isEditing && (
            <span className="airp-ntree-actions" onClick={event => event.stopPropagation()}>
              {!isContainer && (
                <button
                  type="button"
                  className="airp-ntree-act"
                  aria-label={`编辑 ${varPath}`}
                  title="编辑"
                  onClick={() => startEdit(path, nodeValue)}
                >
                  <IconEditOutlineRegular size={14} />
                </button>
              )}
              {isContainer && (
                <button
                  type="button"
                  className="airp-ntree-act"
                  aria-label={isArray ? `向 ${varPath} 追加项` : `向 ${varPath} 新增字段`}
                  title={isArray ? '新增列表项' : '新增字段'}
                  onClick={() => startAdd(path, nodeValue)}
                >
                  <IconPlusOutlineRegular size={14} />
                </button>
              )}
              <button
                type="button"
                className="airp-ntree-act airp-ntree-act--danger"
                aria-label={`删除 ${varPath}`}
                title="删除"
                onClick={() => removeNode(path, nodeValue)}
              >
                <IconTrashOutlineRegular size={14} />
              </button>
            </span>
          )}
        </div>
        {isContainer && (
          <Collapsible open={isOpen}>
            <div role="group" className="airp-ntree-children">
              {isArray ? (
                <SortableList
                  rowKeys={entries.map(([childSeg]) => pathKey([...path, childSeg]))}
                  resetKey={`${props.targetKey}:${key}:${entries.length}:${normalizedQuery}`}
                  disabled={nodeReadOnly || Boolean(normalizedQuery)}
                  onReorder={(from, to) => moveArrayItemTo(path, from, to)}
                >
                  {entries.map(([childSeg, childVal]) =>
                    renderNode(String(childSeg), childVal, [...path, childSeg], depth + 1, true),
                  )}
                </SortableList>
              ) : (
                entries.map(([childSeg, childVal]) =>
                  renderNode(String(childSeg), childVal, [...path, childSeg], depth + 1, false),
                )
              )}
              {renderAddRow(path, depth + 1)}
            </div>
          </Collapsible>
        )}
      </div>
    );
  }

  const rootEntries = Object.entries(displayValue);

  return (
    <div className="airp-variable-tree-manager" data-target-key={props.targetKey}>
      <div ref={host} className="airp-variable-tree airp-ntree">
        <div className="airp-ntree-toolbar">
          <input
            type="search"
            className="airp-ntree-search"
            aria-label="搜索变量树"
            placeholder="搜索字段或值"
            value={query}
            onChange={event => setQuery(event.target.value)}
          />
          <div className="airp-ntree-toolbar-actions">
            {!props.readOnly && (
              <Button
                size="sm"
                variant="ghost"
                disabled={effectiveReadOnly || editing || undoStack.length === 0}
                onClick={undoLast}
              >
                撤销
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setExpanded(collectContainerKeys(displayValue))}
            >
              展开
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setExpanded(new Set([pathKey([])]))}>
              折叠
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                void navigator.clipboard
                  ?.writeText(JSON.stringify(displayValue, null, 2))
                  .then(() => setStatus('已复制 JSON'))
                  .catch(() => setStatus('复制失败'));
              }}
            >
              复制
            </Button>
            {!effectiveReadOnly && (
              <Button
                size="sm"
                variant="outline"
                icon={<IconPlusOutlineRegular size={14} />}
                onClick={() => startAdd([], displayValue)}
              >
                新增字段
              </Button>
            )}
          </div>
        </div>
        <div className="airp-ntree-body" role="tree" aria-label="变量树">
          {rootEntries.length === 0 && !addingTarget ? (
            <p className="airp-ntree-empty">当前没有变量字段。</p>
          ) : (
            rootEntries.map(([key, item]) => renderNode(key, item, [key], 0, false))
          )}
          {renderAddRow([], 0)}
        </div>
      </div>
      <div className="airp-variable-feedback">
        <span role="status" aria-live="polite">
          {props.readOnly && !busy ? '只读' : status}
        </span>
        {props.onReload && (
          <Button size="sm" variant="ghost" disabled={busy || editing} onClick={() => void reload()}>
            重新读取
          </Button>
        )}
      </div>
      {!!failed.length && (
        <ul className="airp-variable-failures" aria-label="未保存的修改">
          {failed.map((item, index) => (
            <li key={index}>
              <NoticeBar
                tone="error"
                message={`${item.failure.path || item.operation.path || '根节点'}：${formatUserError(item.failure.reason).message}`}
                detail={item.failure.issues?.map(issue => `${issue.path}: ${issue.message}`)}
                action={
                  item.retryable
                    ? {
                        label: '重试此项',
                        onClick: () =>
                          void save([item.operation], data.current.value, data.current.revision, [
                            item,
                            ...data.current.failed.filter(other => other !== item),
                          ]),
                      }
                    : undefined
                }
              />
              <button type="button" className="airp-variable-error-path" onClick={() => focusFailure(item)}>
                {item.failure.path || item.operation.path || '根集合'}
              </button>
            </li>
          ))}
        </ul>
      )}
      {confirmDialog}
    </div>
  );
}

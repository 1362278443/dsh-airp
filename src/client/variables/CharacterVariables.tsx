import { memo, useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Input, SegmentedTabs, StateDot, Tag } from '@deepseek-ai/dsh-client-ui-primitives';
import type { JsonObject, JsonValue, VariableDefinition } from '../../shared/core/model.js';
import type { CharacterVariablePreview } from '../../shared/core/protocol.js';
import type { SessionEditState } from '../session/session-form-state.js';
import { ScriptCodeField } from '../ui/code-field.js';
import {
  applyCardInitialDraft,
  applyNativeFieldEdit,
  applyNativeTypeChange,
  assertEditableSchema,
} from './variable-definition-edit.js';
import type { SchemaPath } from './variable-definition-edit.js';
import { object, readCharacterDefinition, writeCharacterDefinition } from '../resources/resource-edit.js';
import { formatVariablePath } from '../../shared/variables/variable-path.js';
import type { VariableOperation } from '../../shared/variables/variables.js';
import type { CharacterVariablePreviewState } from './character-variable-preview.js';
import {
  authoredVariableSchema,
  filterWorkspaceFields,
  findWorkspaceField,
  variableWorkspaceFields,
} from './variable-workspace.js';
import type { WorkspaceField } from './variable-workspace.js';
import { createCharacterDefinitionProjector } from '../../shared/variables/character-variable-definition.js';
import type { CharacterDefinitionProjector } from '../../shared/variables/character-variable-definition.js';
import { WorkspaceValueEditor } from './workspace-value-editor.js';
import { DefinitionDetail, ReadonlyDefinition } from './VariableDetailPanel.js';

export { CharacterOpenings } from './CharacterOpenings.js';

interface ConfigurationProps {
  data: JsonObject;
  change: (data: JsonObject) => void;
  targetKey: string;
  disabled?: boolean;
  onEditState?: (state: SessionEditState) => void;
}
interface VariableConfigurationProps extends ConfigurationProps {
  previewState: CharacterVariablePreviewState;
  openSource?: (source: CharacterVariablePreview['sources'][number]) => void;
}

export function CharacterVariables({
  data,
  change,
  targetKey,
  disabled,
  onEditState,
  previewState,
  openSource,
}: VariableConfigurationProps) {
  const [page, setPage] = useState<'workspace' | 'rules'>('workspace');
  const tabBaseId = useId();
  const panelId = `${tabBaseId}-panel`;
  const pages = useMemo(
    () =>
      [
        { value: 'workspace', label: '变量与初值', id: `${tabBaseId}-workspace`, panelId },
        { value: 'rules', label: '校验脚本', id: `${tabBaseId}-rules`, panelId },
      ] as const,
    [tabBaseId, panelId],
  );
  const projectDefinition = useMemo(createCharacterDefinitionProjector, []);
  let definition: VariableDefinition;
  try {
    definition = readCharacterDefinition(data);
  } catch (error) {
    return (
      <p className="airp-editor-error" role="alert">
        {String(error)}
      </p>
    );
  }
  const schema = authoredVariableSchema(data, definition);
  const patch = (next: VariableDefinition) => {
    const nextDefinition = { ...next, schema: next.schema === definition.schema ? schema : next.schema },
      nextData = writeCharacterDefinition(data, nextDefinition);
    change(nextData);
    if (previewState.result)
      previewState.commit(
        nextData,
        previewState.result.state,
        projectDefinition(nextDefinition.schema, previewState.result.state, nextDefinition.mvu),
      );
  };
  return (
    <div className="airp-character-variables">
      <div className="airp-variable-toolbar">
        <SegmentedTabs label="变量配置" items={pages} value={page} onChange={setPage} />
      </div>
      <div
        className="airp-variable-panel"
        role="tabpanel"
        id={panelId}
        aria-labelledby={`${tabBaseId}-${page}`}
      >
        <div className="airp-variable-workspace-panel" hidden={page !== 'workspace'}>
          <VariableWorkspace
            data={data}
            definition={definition}
            schema={schema}
            change={change}
            disabled={disabled}
            targetKey={targetKey}
            onEditState={onEditState}
            previewState={previewState}
            openSource={openSource}
            projectDefinition={projectDefinition}
          />
        </div>
        <div className="airp-character-rules-panel" hidden={page !== 'rules'}>
          <RulesEditor definition={definition} change={patch} disabled={disabled} />
        </div>
      </div>
    </div>
  );
}

interface WorkspaceTreeProps {
  field: WorkspaceField;
  selected: string;
  select: (id: string) => void;
  expanded: Set<string>;
  toggle: (id: string) => void;
  searching: boolean;
  collapsed: Set<string>;
  visible?: Set<string>;
  disabled: boolean;
  addField: (target: WorkspaceField) => void;
}
const WorkspaceTreeNode = memo(function WorkspaceTreeNode(props: WorkspaceTreeProps) {
  const { field, selected, select, expanded, toggle, searching, collapsed, visible, disabled, addField } = props;
  const open = searching ? !collapsed.has(field.id) : expanded.has(field.id),
    isRoot = field.valuePath?.length === 0;
  const locked = field.initialReadOnly;
  const isArray =
    Array.isArray(field.value) ||
    field.schema.type === 'array' ||
    (Array.isArray(field.schema.type) && field.schema.type.includes('array'));
  const isObject =
    !isArray &&
    ((field.value !== null && typeof field.value === 'object') ||
      (field.value === undefined &&
        (field.schema.type === 'object' ||
          (Array.isArray(field.schema.type) && field.schema.type.includes('object')))));
  const canAdd = isObject && field.native && !!field.schemaPath && !!field.valuePath;
  const summary = isRoot
    ? `${field.children.length} 项`
    : isObject
      ? `${field.children.length} 项${!field.native && locked ? ' · 只读' : ''}`
      : isArray
        ? `${Array.isArray(field.value) ? `${field.value.length} 项` : '列表'}${!field.native && locked ? ' · 只读' : ''}`
        : field.value === undefined
          ? '未设'
          : field.value === null
            ? 'null'
            : typeof field.value === 'boolean'
              ? field.value
                ? '开启'
                : '关闭'
              : typeof field.value === 'string'
                ? field.value
                  ? field.value.length > 10
                    ? `${field.value.slice(0, 10)}…`
                    : field.value
                  : '""'
                : String(field.value);
  return (
    <li hidden={visible && !visible.has(field.id)}>
      <div className="airp-workspace-tree-row" data-selected={selected === field.id}>
        {field.children.length ? (
          <button
            type="button"
            className="airp-workspace-toggle"
            aria-label={`${open ? '收起' : '展开'} ${field.label}`}
            aria-expanded={open}
            onClick={() => toggle(field.id)}
          >
            <i className="airp-definition-chevron" aria-hidden="true" />
          </button>
        ) : (
          <span className="airp-workspace-toggle" />
        )}
        <button
          type="button"
          className="airp-workspace-field"
          aria-label={isRoot ? '顶层对象' : `字段 ${field.label}`}
          aria-pressed={selected === field.id}
          onClick={() => select(field.id)}
        >
          <strong>{isRoot ? '全部变量' : field.label}</strong>
          <small>{summary}</small>
        </button>
        {canAdd && (
          <button
            type="button"
            className="airp-workspace-tree-add"
            aria-label={isRoot ? '添加字段' : `添加子字段 ${field.label}`}
            title={isRoot ? '新增顶层变量' : `在 ${field.label} 下新增子字段`}
            disabled={disabled}
            onClick={event => {
              event.stopPropagation();
              addField(field);
            }}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M8 3.25v9.5M3.25 8h9.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        )}
      </div>
      {field.children.length > 0 && (
        <ul hidden={!open}>
          {field.children.map(child => (
            <WorkspaceTreeNode key={child.id} {...props} field={child} />
          ))}
        </ul>
      )}
    </li>
  );
});
const emptyValues: JsonObject = {};
function VariableWorkspace({
  data,
  definition,
  schema,
  change,
  disabled,
  targetKey,
  onEditState,
  previewState,
  openSource,
  projectDefinition,
}: ConfigurationProps & {
  definition: VariableDefinition;
  schema: JsonObject;
  previewState: CharacterVariablePreviewState;
  openSource?: VariableConfigurationProps['openSource'];
  projectDefinition: CharacterDefinitionProjector;
}) {
  const runtime = useMemo(
      () => previewState.result?.state ?? { values: definition.initialValues ?? emptyValues },
      [previewState.result?.state, definition.initialValues],
    ),
    values = runtime.values;
  const view = useMemo(
    () => (previewState.result ? projectDefinition(schema, runtime, definition.mvu) : undefined),
    [previewState.result, projectDefinition, schema, runtime, definition.mvu],
  );
  const previousRoot = useRef<WorkspaceField | undefined>(undefined);
  const root = useMemo(() => {
    const next = variableWorkspaceFields(
      schema,
      values,
      definition.initialValues,
      !!definition.mvu,
      view,
      previousRoot.current,
    );
    previousRoot.current = next;
    return next;
  }, [schema, values, definition.initialValues, definition.mvu, view]);
  const [selected, setSelected] = useState(root.id),
    [template, setTemplate] = useState<string>(),
    [expanded, setExpanded] = useState(() => new Set([root.id])),
    [search, setSearch] = useState(''),
    [searchCollapsed, setSearchCollapsed] = useState(new Set<string>()),
    [detailVisible, setDetailVisible] = useState(false),
    [dirtyIds, setDirtyIds] = useState<string[]>([]),
    [error, setError] = useState('');
  const detail = useRef<HTMLDivElement>(null),
    list = useRef<HTMLDivElement>(null),
    listScroll = useRef(0),
    scroll = useRef(new Map<string, number>()),
    lastSelected = useRef(selected),
    pendingRenameId = useRef<string | undefined>(undefined);
  const editStates = useRef(new Map<string, SessionEditState>());
  const report = useMemo(
    () => (id: string, state?: SessionEditState) => {
      if (state) editStates.current.set(id, state);
      else editStates.current.delete(id);
      setDirtyIds(previous => {
        const next = [...editStates.current.entries()]
          .filter(([key, item]) => key !== 'definition' && item.dirty)
          .map(([key]) => key);
        return next.length === previous.length && next.every((key, index) => key === previous[index]) ? previous : next;
      });
      onEditState?.({
        dirty: [...editStates.current.values()].some(item => item.dirty),
        busy: [...editStates.current.values()].some(item => item.busy),
      });
    },
    [onEditState],
  );
  const definitionEditState = useMemo(() => (state: SessionEditState) => report('definition', state), [report]);
  const draft = useRef({ values, revision: 0 });
  if (draft.current.values !== values) draft.current = { values, revision: draft.current.revision + 1 };
  const field = findWorkspaceField(root, selected) ?? root,
    definitionField = (template && findWorkspaceField(root, template)) || field;
  const filtered = useMemo(() => filterWorkspaceFields(root, search), [root, search]),
    previousVisible = useRef<Set<string> | undefined>(undefined);
  const visible = useMemo(() => {
    if (!search.trim()) return undefined;
    const next = new Set<string>();
    const collect = (node: WorkspaceField) => {
      next.add(node.id);
      node.children.forEach(collect);
    };
    if (filtered) collect(filtered);
    if (previousVisible.current?.size === next.size && [...next].every(id => previousVisible.current!.has(id)))
      return previousVisible.current;
    previousVisible.current = next;
    return next;
  }, [filtered, search]);
  const editing = useRef({
    data,
    definition,
    schema,
    values,
    runtime,
    change,
    commitPreview: previewState.commit,
    fieldId: field.id,
  });
  editing.current = {
    data,
    definition,
    schema,
    values,
    runtime,
    change,
    commitPreview: previewState.commit,
    fieldId: field.id,
  };
  const allowOpenRoot = !!definition.mvu,
    inactive = !!disabled || previewState.loading || !previewState.result;
  let schemaError = '';
  try {
    assertEditableSchema(schema, allowOpenRoot);
  } catch (reason) {
    schemaError = reason instanceof Error ? reason.message : String(reason);
  }
  useLayoutEffect(() => {
    if (!detail.current) return;
    scroll.current.set(lastSelected.current, detail.current.scrollTop);
    detail.current.scrollTop = scroll.current.get(definitionField.id) ?? 0;
    lastSelected.current = definitionField.id;
  }, [definitionField.id]);
  useLayoutEffect(() => {
    if (list.current && !detailVisible) list.current.scrollTop = listScroll.current;
  }, [detailVisible]);
  useLayoutEffect(() => {
    if (pendingRenameId.current !== field.id) return;
    pendingRenameId.current = undefined;
    const input = detail.current?.querySelector<HTMLInputElement>('input[aria-label="字段名"]');
    if (input) {
      input.focus();
      input.select();
    }
  }, [field.id]);
  const select = useCallback((id: string) => {
    setSelected(id);
    setTemplate(undefined);
    setDetailVisible(true);
    setError('');
  }, []);
  const toggle = useCallback(
    (id: string) => {
      const update = (previous: Set<string>) => {
        const next = new Set(previous);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      };
      if (search.trim()) setSearchCollapsed(update);
      else setExpanded(update);
    },
    [search],
  );
  const commit = useCallback(
    (nextDefinition: VariableDefinition, completeValues: JsonObject) => {
      const current = editing.current,
        next = writeCharacterDefinition(current.data, nextDefinition),
        state = { ...current.runtime, values: completeValues };
      editing.current = {
        ...current,
        data: next,
        definition: nextDefinition,
        schema: nextDefinition.schema,
        values: completeValues,
        runtime: state,
      };
      draft.current = { values: completeValues, revision: draft.current.revision + 1 };
      current.change(next);
      current.commitPreview(next, state, projectDefinition(nextDefinition.schema, state, nextDefinition.mvu));
      setError('');
    },
    [projectDefinition],
  );
  const writeSchema = useCallback(
    (next: JsonObject) => commit({ ...editing.current.definition, schema: next }, editing.current.values),
    [commit],
  );
  const run = useCallback(
    (operation: () => JsonObject): boolean => {
      try {
        writeSchema(operation());
        return true;
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
        return false;
      }
    },
    [writeSchema],
  );
  const apply = useCallback(
    async (operations: VariableOperation[], expectedRevision: number): Promise<void> => {
      if (expectedRevision !== draft.current.revision)
        throw Error('初值草稿已变化；请取消此字段的未完成编辑后重新修改。');
      const current = editing.current,
        result = applyCardInitialDraft(
          current.values,
          current.definition.initialValues ?? emptyValues,
          operations,
          draft.current.revision,
          !!current.definition.mvu,
          current.schema,
        );
      if (result.succeeded.length) {
        commit(
          { ...current.definition, schema: current.schema, initialValues: result.values },
          !current.definition.mvu && !Object.hasOwn(current.definition, 'initialValues')
            ? result.values
            : result.completeValues,
        );
        if (operations.some(op => op.op === 'insert')) setExpanded(previous => new Set([...previous, current.fieldId]));
      }
      if (result.failed.length) throw Error(result.failed.map(failure => failure.reason).join('；'));
    },
    [commit],
  );
  const editField = useCallback(
    (parent: WorkspaceField, action: Parameters<typeof applyNativeFieldEdit>[5]): boolean => {
      try {
        if (!parent.native || !parent.schemaPath || !parent.valuePath) throw Error('来源对象只读，请修改原来源。');
        const current = editing.current,
          result = applyNativeFieldEdit(
            current.schema,
            current.values,
            current.definition.initialValues ?? emptyValues,
            parent.schemaPath,
            parent.valuePath,
            action,
            !!current.definition.mvu,
          );
        const nextDefinition = {
          ...current.definition,
          schema: result.schema,
          ...(Object.hasOwn(current.definition, 'initialValues') ? { initialValues: result.initialValues } : {}),
        };
        commit(nextDefinition, result.completeValues);
        setSelected(JSON.stringify(['value', ...result.selectionPath]));
        setTemplate(undefined);
        setSearch('');
        setExpanded(previous => new Set([...previous, parent.id]));
        return true;
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
        setDetailVisible(true);
        return false;
      }
    },
    [commit],
  );
  const changeFieldType = useCallback(
    (schemaPath: SchemaPath, nextBaseType: string): boolean => {
      try {
        const current = editing.current,
          hasInitial = Object.hasOwn(current.definition, 'initialValues');
        const result = applyNativeTypeChange(
          current.schema,
          current.values,
          hasInitial ? current.definition.initialValues : undefined,
          schemaPath,
          nextBaseType,
          !!current.definition.mvu,
        );
        const nextDefinition = {
          ...current.definition,
          schema: result.schema,
          ...(hasInitial ? { initialValues: result.initialValues } : {}),
        };
        commit(nextDefinition, result.completeValues);
        if (schemaPath.at(-1) === 'items' && field.valuePath && typeof field.valuePath.at(-1) === 'number') {
          const parentValue = field.valuePath
            .slice(0, -1)
            .reduce<JsonValue | undefined>(
              (item, key) =>
                item && typeof item === 'object' && Object.hasOwn(item, key)
                  ? (item as JsonObject)[String(key)]
                  : undefined,
              result.completeValues,
            );
          if (!Array.isArray(parentValue) || (field.valuePath.at(-1) as number) >= parentValue.length)
            setSelected(JSON.stringify(['value', ...field.valuePath.slice(0, -1)]));
        }
        return true;
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
        return false;
      }
    },
    [commit, field.valuePath],
  );
  const addField = useCallback(
    (target: WorkspaceField) => {
      const existing = new Set<string>([
        ...Object.keys(object(target.schema.properties)),
        ...Object.keys(object(target.value)),
        ...target.children.map(child => child.label),
        ...(editing.current.definition.mvu && target.valuePath?.length === 0 ? ['stat_data'] : []),
      ]);
      let index = 1;
      while (existing.has(`field_${index}`)) index++;
      const name = `field_${index}`;
      if (editField(target, { type: 'add', name })) {
        pendingRenameId.current = JSON.stringify(['value', ...(target.valuePath ?? []), name]);
        setDetailVisible(true);
      }
    },
    [editField],
  );
  const fieldName = field.schemaPath?.at(-1),
    fieldParent =
      field.schemaPath?.at(-2) === 'properties' && field.valuePath
        ? findWorkspaceField(root, JSON.stringify(['value', ...field.valuePath.slice(0, -1)]))
        : undefined;
  const locked = field.initialReadOnly;
  const canEditField = field.native && !!fieldParent && !field.foreignChildren && !locked;
  const renameTarget = useRef({ parent: fieldParent, name: fieldName });
  renameTarget.current = { parent: fieldParent, name: fieldName };
  const renameField = useCallback(
    (nextName: string) =>
      editField(renameTarget.current.parent!, { type: 'rename', name: renameTarget.current.name!, nextName }),
    [editField],
  );
  const editorFields = useMemo(() => {
    const items = new Map<string, WorkspaceField>();
    if (!template && field.valuePath && field.valuePath.length > 0) items.set(field.id, field);
    for (const id of dirtyIds) {
      const dirtyField = findWorkspaceField(root, id);
      if (dirtyField?.valuePath?.length) items.set(dirtyField.id, dirtyField);
    }
    return [...items.values()].sort((a, b) => a.id.localeCompare(b.id));
  }, [root, field, template, dirtyIds]);
  return (
    <section className="airp-variable-workspace" aria-label="变量与初值" data-detail={detailVisible}>
      <div className="airp-workspace-notices">
        {!definition.mvu && !Object.hasOwn(definition, 'initialValues') && Object.keys(values).length > 0 && (
          <p className="airp-editor-notice">手动设置初始值后，将不再沿用世界书的默认初值，请确保必填字段完整。</p>
        )}
        {previewState.error && (
          <p className="airp-editor-error" role="alert">
            {previewState.error}
          </p>
        )}
        {schemaError && (
          <p className="airp-editor-error" role="alert">
            {schemaError}
          </p>
        )}
        {error && (
          <p className="airp-editor-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <aside className="airp-workspace-list" aria-label="变量字段列表">
        <div className="airp-workspace-list-tools">
          <Input
            aria-label="搜索变量"
            placeholder="搜索变量…"
            value={search}
            onChange={event => {
              setSearch(event.target.value);
              setSearchCollapsed(new Set());
            }}
          />
          <Button
            size="sm"
            variant="ghost"
            aria-label="刷新来源"
            title="重新读取世界书与兼容脚本初值"
            disabled={previewState.loading}
            aria-busy={previewState.loading}
            icon={previewState.loading ? <StateDot state="ongoing" size={14} /> : undefined}
            onClick={previewState.refresh}
          >
            {previewState.loading ? '刷新中…' : '刷新'}
          </Button>
        </div>
        <div
          ref={list}
          className="airp-workspace-tree-scroll"
          role="region"
          aria-label="变量列表"
          onScroll={event => {
            listScroll.current = event.currentTarget.scrollTop;
          }}
        >
          <ul className="airp-workspace-tree">
            <WorkspaceTreeNode
              field={root}
              selected={field.id}
              select={select}
              expanded={expanded}
              toggle={toggle}
              searching={!!search.trim()}
              collapsed={searchCollapsed}
              visible={visible}
              disabled={inactive || !!schemaError}
              addField={addField}
            />
            {!filtered && <li className="airp-variable-empty">没有匹配的变量</li>}
          </ul>
        </div>
      </aside>
      <div ref={detail} className="airp-workspace-detail" role="region" aria-label="字段定义详情">
        <div className="airp-workspace-detail-heading">
          <div className="airp-workspace-detail-title">
            <Button className="airp-workspace-back" size="sm" variant="ghost" onClick={() => setDetailVisible(false)}>
              返回变量列表
            </Button>
            <h4>{definitionField.valuePath?.length === 0 ? '全部变量' : definitionField.label}</h4>
            <Tag tone={definitionField.native && !locked ? 'info' : 'neutral'}>
              {template
                ? '共享模板'
                : definitionField.native && !locked
                  ? '自定义'
                  : locked && !definitionField.native
                    ? '外部只读'
                    : '自动识别'}
            </Tag>
            {(() => {
              const displayPath = field.valuePath
                ? formatVariablePath(field.valuePath)
                : (field.definitionPath ?? []).join('.');
              const showPath = !!displayPath && (template || displayPath !== definitionField.label);
              return showPath ? <code className="airp-workspace-path">{displayPath}</code> : null;
            })()}
            {template && (
              <code className="airp-workspace-path">{(definitionField.definitionPath ?? []).join('.')}</code>
            )}
          </div>
          <div className="airp-workspace-detail-actions">
            {template && (
              <Button size="sm" variant="ghost" onClick={() => setTemplate(undefined)}>
                返回当前字段
              </Button>
            )}
            {!template && canEditField && (
              <Button
                size="sm"
                variant="ghost"
                className="airp-workspace-delete-btn"
                data-action="delete-field"
                disabled={inactive || !!schemaError}
                onClick={() => editField(fieldParent!, { type: 'remove', name: fieldName! })}
              >
                删除字段
              </Button>
            )}
          </div>
        </div>
        {((!template && field.valuePath && field.valuePath.length > 0) || editorFields.length > 0) && (
          <section
            className="airp-workspace-initial"
            role="region"
            aria-label="角色初值"
            hidden={!!template || !field.valuePath || field.valuePath.length === 0}
          >
            <div className="airp-workspace-section-header">
              <h4>初始值</h4>
              {locked && <span>来自世界书或兼容脚本，只读</span>}
            </div>
            {editorFields.map(item => (
              <div key={item.id} hidden={!!template || item.id !== field.id}>
                <WorkspaceValueEditor
                  field={item}
                  readOnly={item.initialReadOnly}
                  disabled={inactive}
                  revision={draft.current.revision}
                  apply={apply}
                  report={report}
                />
              </div>
            ))}
          </section>
        )}
        {definitionField.native && definitionField.schemaPath ? (
          !schemaError && (
            <DefinitionDetail
              field={definitionField}
              fieldName={!template && canEditField ? fieldName : undefined}
              sharedInArray={!template && !!field.valuePath?.some(part => typeof part === 'number')}
              onRename={renameField}
              onTypeChange={changeFieldType}
              schema={schema}
              run={run}
              disabled={inactive}
              targetKey={targetKey}
              onEditState={definitionEditState}
              allowOpenRoot={allowOpenRoot}
            />
          )
        ) : (
          <ReadonlyDefinition field={definitionField} source={!!field.valuePath && locked} />
        )}
        {definitionField.notes?.map((note, index) => (
          <p key={index} className="airp-editor-notice">
            {note}
          </p>
        ))}
        {definitionField.templates.length > 0 && (
          <section className="airp-workspace-templates" aria-label="共享字段模板">
            <div className="airp-workspace-section-header">
              <h4>共享结构模板</h4>
              <span>适用于所有匹配项</span>
            </div>
            <div className="airp-workspace-template-list">
              {definitionField.templates.map(item => (
                <Button key={item.id} size="sm" variant="outline" onClick={() => setTemplate(item.id)}>
                  查看定义 {item.label}
                </Button>
              ))}
            </div>
          </section>
        )}
        {template && definitionField.children.length > 0 && (
          <section className="airp-workspace-templates" aria-label="模板字段">
            <div className="airp-workspace-template-list">
              {definitionField.children.map(item => (
                <Button key={item.id} size="sm" variant="outline" onClick={() => setTemplate(item.id)}>
                  查看定义 {item.label}
                </Button>
              ))}
            </div>
          </section>
        )}
        {(field.foreignChildren || (field.valuePath && locked)) && (
          <section className="airp-workspace-sources" aria-label="变量来源">
            <div className="airp-workspace-section-header">
              <h4>初值来源</h4>
              <span>
                {previewState.result?.sources.length
                  ? '以下世界书参与了初值读取（可能包含其他字段）。'
                  : '来自继承值或兼容脚本，请在对应世界书或脚本中修改。'}
              </span>
            </div>
            {previewState.result?.sources.map(source => (
              <div key={source.id} className="airp-workspace-source-card">
                <div className="airp-workspace-source-info">
                  <strong>{source.name}</strong>
                  {source.entries.length > 0 && (
                    <ul>
                      {source.entries.map(entry => (
                        <li key={entry.key}>{entry.title || entry.key}</li>
                      ))}
                    </ul>
                  )}
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!openSource || previewState.loading}
                  onClick={() => openSource?.(source)}
                >
                  前往世界书{previewState.result!.sources.length > 1 ? `：${source.name}` : ''}
                </Button>
              </div>
            ))}
          </section>
        )}
      </div>
    </section>
  );
}

function RulesEditor({
  definition,
  change,
  disabled,
}: {
  definition: VariableDefinition;
  change: (definition: VariableDefinition) => void;
  disabled?: boolean;
}) {
  return (
    <div className="airp-character-rules">
      <section className="airp-character-rule-source" aria-label="规则代码">
        <div className="airp-variable-section-heading">
          <h4>校验脚本</h4>
          <Tag tone="neutral">JavaScript</Tag>
        </div>
        <ScriptCodeField
          source={definition.rulesSource ?? ''}
          label="变量规则代码"
          disabled={disabled}
          change={rulesSource => {
            const { rulesSource: _source, ...rest } = definition;
            change(rulesSource ? { ...rest, rulesSource } : rest);
          }}
        />
        <div className="airp-script-code-caption">
          <span>{(definition.rulesSource ?? '').split('\n').length} 行</span>
        </div>
      </section>
    </div>
  );
}

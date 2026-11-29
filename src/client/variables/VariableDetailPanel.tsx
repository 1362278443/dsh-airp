import { useCallback, useState } from 'react';
import {
  Button,
  Checkbox,
  DisclosureRow,
  IconChevronDownOutlineRegular,
  Input,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { JsonObject, JsonValue } from '../../shared/core/model.js';
import type { NumericLowerOp, NumericUpperOp } from '../../shared/variables/variables.js';
import { effectiveNumericBounds, schemaRangeError } from '../../shared/variables/variables.js';
import type { SessionEditState } from '../session/session-form-state.js';
import { patchVariableSchema, schemaAt } from './variable-definition-edit.js';
import type { SchemaPath } from './variable-definition-edit.js';
import type { WorkspaceField } from './variable-workspace.js';
import { EnumEditor } from './VariableEnumEditor.js';
import { SelectMenu } from '../ui/SelectMenu.js';
import { Collapsible } from '../ui/Collapsible.js';
import { NoticeBar } from '../ui/NoticeBar.js';
export const typeLabels: Record<string, string> = {
  string: '文本',
  number: '数字',
  integer: '整数',
  boolean: '开关',
  object: '对象',
  array: '列表',
  null: '空值',
};
const ranges = {
  minimum: '最小值',
  maximum: '最大值',
  exclusiveMinimum: '大于',
  exclusiveMaximum: '小于',
  minLength: '最短长度',
  maxLength: '最长长度',
  minItems: '最少数组项',
  maxItems: '最多数组项',
  minProperties: '最少对象字段',
  maxProperties: '最多对象字段',
};

export function ReadonlyDefinition({ field, source }: { field: WorkspaceField; source: boolean }) {
  const node = field.schema;
  return (
    <section className="airp-workspace-readonly" aria-label={source ? '来源字段定义' : '推断字段定义'}>
      <div className="airp-workspace-section-header">
        <Tag tone="neutral">{source ? '外部只读' : '自动识别'}</Tag>
      </div>
      <dl>
        <dt>类型</dt>
        <dd>
          {Array.isArray(node.type)
            ? node.type.map(item => typeLabels[String(item)] ?? String(item)).join(' / ')
            : (typeLabels[String(node.type)] ?? '未定义')}
        </dd>
        {node.title && (
          <>
            <dt>显示名称</dt>
            <dd>{String(node.title)}</dd>
          </>
        )}
        {node.description && (
          <>
            <dt>说明</dt>
            <dd>{String(node.description)}</dd>
          </>
        )}
        {Object.entries(ranges)
          .filter(([key]) => node[key] !== undefined)
          .map(([key, label]) => (
            <div className="airp-workspace-definition-attribute" key={key}>
              <dt>{label}</dt>
              <dd>{String(node[key])}</dd>
            </div>
          ))}
        {node.readOnly !== undefined && (
          <>
            <dt>禁止模型修改</dt>
            <dd>{node.readOnly ? '是' : '否'}</dd>
          </>
        )}
        {node.enum !== undefined && (
          <>
            <dt>枚举值</dt>
            <dd>
              <pre>{JSON.stringify(node.enum, null, 2)}</pre>
            </dd>
          </>
        )}
        {node.additionalProperties !== undefined && (
          <>
            <dt>额外子字段</dt>
            <dd>
              {typeof node.additionalProperties === 'object'
                ? '按统一格式'
                : node.additionalProperties
                  ? '允许任意字段'
                  : '禁止新增'}
            </dd>
          </>
        )}
        {Array.isArray(node.required) && node.required.length > 0 && (
          <>
            <dt>必填字段</dt>
            <dd>{node.required.map(String).join('、')}</dd>
          </>
        )}
      </dl>
      <NoticeBar
        tone="info"
        message={
          source
            ? '此字段来自世界书或外部脚本，如需修改请前往对应来源。'
            : '类型按初始值自动识别，约束继承自上级结构模板。'
        }
      />
    </section>
  );
}

export function DefinitionDetail({
  field,
  fieldName,
  sharedInArray,
  onRename,
  onTypeChange,
  schema,
  run,
  disabled,
  targetKey,
  onEditState,
  allowOpenRoot,
}: {
  field: WorkspaceField;
  fieldName?: string;
  sharedInArray?: boolean;
  onRename?: (nextName: string) => boolean;
  onTypeChange: (schemaPath: SchemaPath, nextBaseType: string) => boolean;
  schema: JsonObject;
  run: (operation: () => JsonObject) => boolean;
  disabled?: boolean;
  targetKey: string;
  onEditState?: (state: SessionEditState) => void;
  allowOpenRoot: boolean;
}) {
  const [nameState, setNameState] = useState({ id: field.id, base: fieldName ?? '', value: fieldName ?? '' });
  const [boundOps, setBoundOps] = useState<{ id: string; lower: NumericLowerOp; upper: NumericUpperOp }>({
    id: field.id,
    lower: 'minimum',
    upper: 'maximum',
  });
  const [rangesOpen, setRangesOpen] = useState(false);
  const [enumOpen, setEnumOpen] = useState(false);
  const nameDraft =
    nameState.id === field.id && nameState.base === (fieldName ?? '') ? nameState.value : (fieldName ?? '');
  const setNameDraft = (value: string) => setNameState({ id: field.id, base: fieldName ?? '', value });
  const currentPath = field.schemaPath!,
    node = schemaAt(schema, currentPath),
    baseType = Array.isArray(node.type) ? node.type.find(type => type !== 'null') : node.type,
    name = currentPath.at(-1),
    isField = currentPath.at(-2) === 'properties',
    parentPath = currentPath.slice(0, -2),
    parent = isField ? schemaAt(schema, parentPath) : undefined;
  const structural = field.foreignChildren,
    numeric = baseType === 'number' || baseType === 'integer',
    enumSupported = baseType !== 'boolean' && baseType !== 'null';
  const rangeKeys = numeric
    ? ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum']
    : baseType === 'string'
      ? ['minLength', 'maxLength']
      : baseType === 'array'
        ? ['minItems', 'maxItems']
        : baseType === 'object'
          ? ['minProperties', 'maxProperties']
          : [];
  const bounds = numeric ? effectiveNumericBounds(node) : undefined;
  const lowerOp: NumericLowerOp = bounds?.lower?.op ?? (boundOps.id === field.id ? boundOps.lower : 'minimum');
  const upperOp: NumericUpperOp = bounds?.upper?.op ?? (boundOps.id === field.id ? boundOps.upper : 'maximum');
  const rangeError = !structural
    ? schemaRangeError(node, typeof baseType === 'string' ? baseType : undefined)
    : undefined;
  const duplicateNotice = [
    bounds?.duplicateLower ? `下限同时包含最小值（${node.minimum}）和大于（${node.exclusiveMinimum}）` : '',
    bounds?.duplicateUpper ? `上限同时包含最大值（${node.maximum}）和小于（${node.exclusiveMaximum}）` : '',
  ]
    .filter(Boolean)
    .join('；');
  const rangeSummary = rangeError
    ? '范围冲突'
    : numeric
      ? [
          bounds?.lower ? `${bounds.lower.op === 'exclusiveMinimum' ? '>' : '≥'} ${bounds.lower.value}` : '',
          bounds?.upper ? `${bounds.upper.op === 'exclusiveMaximum' ? '<' : '≤'} ${bounds.upper.value}` : '',
        ]
          .filter(Boolean)
          .join('，') || '未限制'
      : rangeKeys
          .map(key => (typeof node[key] === 'number' ? `${ranges[key as keyof typeof ranges]} ${node[key]}` : ''))
          .filter(Boolean)
          .join('，') || '未限制';
  const enumSummary = Array.isArray(node.enum) ? `已设 ${node.enum.length} 项` : '未限制';
  const changeEnum = useCallback(
    (next: JsonValue[] | undefined) => {
      run(() => patchVariableSchema(schema, currentPath, { enum: next }, allowOpenRoot));
    },
    [allowOpenRoot, currentPath, run, schema],
  );
  const patch = (fields: Record<string, JsonValue | undefined>) =>
    run(() => patchVariableSchema(schema, currentPath, fields, allowOpenRoot));
  const setLowerOp = (op: NumericLowerOp) => {
    setBoundOps({ id: field.id, lower: op, upper: upperOp });
    if (bounds?.lower !== undefined)
      patch({
        minimum: op === 'minimum' ? bounds.lower.value : undefined,
        exclusiveMinimum: op === 'exclusiveMinimum' ? bounds.lower.value : undefined,
      });
  };
  const setLowerValue = (raw: string) => {
    setBoundOps({ id: field.id, lower: lowerOp, upper: upperOp });
    if (raw === '') {
      patch({ minimum: undefined, exclusiveMinimum: undefined });
      return;
    }
    const value = Number(raw);
    if (Number.isFinite(value))
      patch({
        minimum: lowerOp === 'minimum' ? value : undefined,
        exclusiveMinimum: lowerOp === 'exclusiveMinimum' ? value : undefined,
      });
  };
  const setUpperOp = (op: NumericUpperOp) => {
    setBoundOps({ id: field.id, lower: lowerOp, upper: op });
    if (bounds?.upper !== undefined)
      patch({
        maximum: op === 'maximum' ? bounds.upper.value : undefined,
        exclusiveMaximum: op === 'exclusiveMaximum' ? bounds.upper.value : undefined,
      });
  };
  const setUpperValue = (raw: string) => {
    setBoundOps({ id: field.id, lower: lowerOp, upper: upperOp });
    if (raw === '') {
      patch({ maximum: undefined, exclusiveMaximum: undefined });
      return;
    }
    const value = Number(raw);
    if (Number.isFinite(value))
      patch({
        maximum: upperOp === 'maximum' ? value : undefined,
        exclusiveMaximum: upperOp === 'exclusiveMaximum' ? value : undefined,
      });
  };
  return (
    <fieldset className="airp-definition-form" aria-label={`${field.label}属性`} disabled={disabled}>
      <div className="airp-definition-section">
        {structural && (
          <NoticeBar tone="info" message="包含来自世界书或外部脚本的子字段，当前仅可修改显示名称与说明。" />
        )}
        <div className="airp-definition-top-grid">
          {fieldName !== undefined && (
            <label>
              字段名
              <Input
                aria-label="字段名"
                placeholder="例如：hp"
                value={nameDraft}
                disabled={disabled}
                onChange={event => setNameDraft(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    if (nameDraft !== fieldName) onRename?.(nameDraft);
                  } else if (event.key === 'Escape') setNameDraft(fieldName);
                }}
                onBlur={event => {
                  if ((event.relatedTarget as HTMLElement | null)?.dataset.action === 'delete-field') return;
                  if (event.target.value !== fieldName && !onRename?.(event.target.value)) setNameDraft(fieldName);
                }}
              />
            </label>
          )}
          {currentPath.length > 0 && !structural && (
            <div className="airp-resource-field">
              <span className="airp-resource-field-label">类型</span>
              <SelectMenu
                ariaLabel="字段类型"
                size="sm"
                value={String(baseType)}
                options={Object.entries(typeLabels).map(([type, label]) => ({ value: type, label }))}
                onChange={next => onTypeChange(currentPath, next)}
              />
            </div>
          )}
          <label>
            显示名称
            <Input
              aria-label="字段标题"
              placeholder="选填，如：生命值"
              value={String(node.title ?? '')}
              onChange={event => patch({ title: event.target.value || undefined })}
            />
          </label>
          {baseType === 'object' && currentPath.length > 0 && !structural && (
            <div className="airp-resource-field airp-definition-property">
              <span className="airp-resource-field-label">额外子字段</span>
              <SelectMenu
                ariaLabel="其他字段"
                size="sm"
                value={
                  typeof node.additionalProperties === 'object'
                    ? 'schema'
                    : node.additionalProperties !== false
                      ? 'allow'
                      : 'closed'
                }
                options={[
                  { value: 'closed', label: '禁止新增' },
                  { value: 'allow', label: '允许任意字段' },
                  { value: 'schema', label: '按统一格式' },
                ]}
                onChange={next =>
                  patch({
                    additionalProperties: next === 'schema' ? { type: 'string' } : next === 'allow',
                  })
                }
              />
            </div>
          )}
        </div>
        <div className="airp-definition-grid">
          <label>
            说明
            <textarea
              aria-label="字段说明"
              rows={2}
              placeholder="选填，说明字段用途，也可作为给模型的填写提示"
              value={String(node.description ?? '')}
              onChange={event => patch({ description: event.target.value || undefined })}
            />
          </label>
        </div>
        <div className="airp-definition-options">
          {isField && !structural && (
            <Checkbox
              label="必填"
              title="开局与更新时必须包含此字段"
              checked={Array.isArray(parent?.required) && parent.required.includes(name!)}
              onChange={required =>
                run(() =>
                  patchVariableSchema(
                    schema,
                    parentPath,
                    {
                      required: [
                        ...(Array.isArray(parent?.required) ? parent.required.filter(key => key !== name) : []),
                        ...(required ? [name!] : []),
                      ],
                    },
                    allowOpenRoot,
                  ),
                )
              }
            />
          )}
          {currentPath.length > 0 && baseType !== 'null' && !structural && (
            <Checkbox
              label="允许空值"
              title="允许将此字段的值设为空值"
              checked={Array.isArray(node.type)}
              onChange={nullable => patch({ type: nullable ? [String(baseType), 'null'] : String(baseType) })}
            />
          )}
          {!structural && (
            <Checkbox
              label="禁止模型修改"
              title="仅用户或规则可修改，AI 模型不可直接改动"
              checked={node.readOnly === true}
              onChange={readOnly => patch({ readOnly })}
            />
          )}
          {baseType === 'array' && !structural && (node.items === undefined || typeof node.items === 'boolean') && (
            <Button size="sm" variant="outline" onClick={() => patch({ items: { type: 'string' } })}>
              定义列表项结构
            </Button>
          )}
        </div>
        {sharedInArray && (
          <small className="airp-setting-desc">此设置适用于列表中的每一项；改名或删除会同步到全部列表项。</small>
        )}
      </div>
      {!structural && rangeKeys.length > 0 && (
        <div className="airp-definition-ranges">
          <DisclosureRow
            icon={<IconChevronDownOutlineRegular size={14} />}
            title="取值范围"
            open={rangesOpen}
            expandable
            expandOnRowClick
            onToggle={() => setRangesOpen(v => !v)}
            headerAccessory={
              <span className={`airp-definition-disclosure-meta${rangeError ? ' airp-definition-range-conflict' : ''}`}>
                {rangeSummary}
              </span>
            }
          />
          <Collapsible open={rangesOpen}>
            {numeric ? (
                <div className="airp-definition-range-grid">
                  <div className="airp-definition-bound">
                    <span className="airp-definition-bound-label">下限</span>
                    <div className="airp-definition-bound-row">
                      <SelectMenu
                        ariaLabel="下限条件"
                        size="sm"
                        value={lowerOp}
                        options={[
                          { value: 'minimum', label: '≥ 含边界' },
                          { value: 'exclusiveMinimum', label: '> 不含边界' },
                        ]}
                        onChange={next => setLowerOp(next as NumericLowerOp)}
                      />
                      <Input
                        type="number"
                        step={baseType === 'number' ? 'any' : 1}
                        aria-label="下限"
                        placeholder="不限"
                        value={bounds?.lower?.value ?? ''}
                        onChange={event => setLowerValue(event.target.value)}
                      />
                    </div>
                  </div>
                  <div className="airp-definition-bound">
                    <span className="airp-definition-bound-label">上限</span>
                    <div className="airp-definition-bound-row">
                      <SelectMenu
                        ariaLabel="上限条件"
                        size="sm"
                        value={upperOp}
                        options={[
                          { value: 'maximum', label: '≤ 含边界' },
                          { value: 'exclusiveMaximum', label: '< 不含边界' },
                        ]}
                        onChange={next => setUpperOp(next as NumericUpperOp)}
                      />
                      <Input
                        type="number"
                        step={baseType === 'number' ? 'any' : 1}
                        aria-label="上限"
                        placeholder="不限"
                        value={bounds?.upper?.value ?? ''}
                        onChange={event => setUpperValue(event.target.value)}
                      />
                    </div>
                  </div>
                </div>
              ) : (
                <div className="airp-definition-range-grid">
                  {rangeKeys.map(key => (
                    <label key={key}>
                      {ranges[key as keyof typeof ranges]}
                      <Input
                        type="number"
                        step={1}
                        min={0}
                        placeholder="不限"
                        aria-label={`${ranges[key as keyof typeof ranges]}（${key}）`}
                        value={typeof node[key] === 'number' ? node[key] : ''}
                        onChange={event => {
                          const raw = event.target.value;
                          if (raw === '') {
                            patch({ [key]: undefined });
                            return;
                          }
                          const value = Number(raw);
                          if (Number.isFinite(value)) patch({ [key]: value });
                        }}
                      />
                    </label>
                  ))}
                </div>
              )}
              {duplicateNotice && <NoticeBar tone="info" message={`${duplicateNotice}；修改边界后将自动合并。`} />}
              {rangeError && <NoticeBar tone="error" message={rangeError} />}
          </Collapsible>
        </div>
      )}
      {((!structural && enumSupported) || node.enum !== undefined) && (
        <div className="airp-definition-enum">
          <DisclosureRow
            icon={<IconChevronDownOutlineRegular size={14} />}
            title="固定选项"
            open={enumOpen}
            expandable
            expandOnRowClick
            onToggle={() => setEnumOpen(v => !v)}
            headerAccessory={<span className="airp-definition-disclosure-meta">{enumSummary}</span>}
          />
          <Collapsible open={enumOpen}>
            {structural ? (
                <pre>{JSON.stringify(node.enum, null, 2)}</pre>
              ) : (
                <EnumEditor
                  key={`${targetKey}:enum:${JSON.stringify(currentPath)}:${String(baseType)}`}
                  node={node}
                  baseType={String(baseType)}
                  nullable={Array.isArray(node.type)}
                  disabled={disabled}
                  onChange={changeEnum}
                  onEditState={onEditState}
                />
              )}
          </Collapsible>
        </div>
      )}
    </fieldset>
  );
}

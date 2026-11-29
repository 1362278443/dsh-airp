import { useEffect, useMemo, useState } from 'react';
import { Button, DisclosureRow, IconChevronDownOutlineRegular, Input } from '@deepseek-ai/dsh-client-ui-primitives';
import type { JsonValue } from '../../shared/core/model.js';
import { SelectMenu } from '../ui/SelectMenu.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { Collapsible } from '../ui/Collapsible.js';
import { formatUserError } from '../ui/error-copy.js';
import type { VariableOperation } from '../../shared/variables/variables.js';
import { formatVariablePath } from '../../shared/variables/variable-path.js';
import type { SessionEditState } from '../session/session-form-state.js';
import { initialValueForSchema } from './variable-workspace.js';
import type { WorkspaceField } from './variable-workspace.js';

interface Props {
  field: WorkspaceField;
  readOnly: boolean;
  disabled: boolean;
  revision: number;
  apply: (operations: VariableOperation[], expectedRevision: number) => Promise<void>;
  report: (id: string, state?: SessionEditState) => void;
}
const valueText = (value: JsonValue | undefined): string =>
  value === undefined
    ? ''
    : typeof value === 'string'
      ? value
      : JSON.stringify(value, null, value !== null && typeof value === 'object' ? 2 : undefined);
/** Single-field initial value editor in the right workspace pane; never renders a second tree. */
export function WorkspaceValueEditor(props: Props) {
  const value = props.field.value;
  if (props.readOnly)
    return (
      <output className="airp-workspace-source-value" aria-label={`初值 ${formatVariablePath(props.field.valuePath!)}`}>
        {value === undefined
          ? '暂未设置初始值'
          : value !== null && typeof value === 'object'
            ? Array.isArray(value)
              ? `共 ${value.length} 项`
              : `共 ${Object.keys(value).length} 个字段`
            : typeof value === 'boolean'
              ? value
                ? '开启（true）'
                : '关闭（false）'
              : typeof value === 'string'
                ? value
                : JSON.stringify(value)}
      </output>
    );
  return <EditableValue {...props} />;
}
function EditableValue({ field, disabled, revision, apply, report }: Props) {
  const path = field.valuePath!,
    name = formatVariablePath(path),
    value = field.value,
    schema = field.schema;
  const collection = value !== null && typeof value === 'object';
  const enumeration = useMemo(
    () =>
      Array.isArray(schema.enum)
        ? schema.enum.map(value => {
            const encoded = JSON.stringify(value);
            return { value, encoded, label: typeof value === 'string' ? value : encoded };
          })
        : undefined,
    [schema.enum],
  );
  const encodedValue = useMemo(() => JSON.stringify(value), [value]),
    enumIndex = enumeration?.findIndex(item => item.encoded === encodedValue) ?? -1;
  const canonical = useMemo(() => valueText(value), [value]);
  const [draft, setDraft] = useState({ baseline: canonical, text: canonical, revision }),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [jsonOpen, setJsonOpen] = useState(false);
  const clean = draft.text === draft.baseline || draft.text === canonical;
  if (draft.baseline !== canonical && clean) setDraft({ baseline: canonical, text: canonical, revision });
  const text = draft.baseline !== canonical && clean ? canonical : draft.text,
    dirty = text !== canonical;
  const setText = (next: string) => {
    setDraft({ baseline: canonical, text: next, revision: dirty ? draft.revision : revision });
    setError('');
  };
  useEffect(() => {
    report(field.id, { dirty, busy });
  }, [field.id, dirty, busy, report]);
  useEffect(() => () => report(field.id), [field.id, report]);
  const run = async (operations: VariableOperation[], expectedRevision = revision) => {
    setBusy(true);
    try {
      await apply(operations, expectedRevision);
      setError('');
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const replace = async (next: JsonValue, expectedRevision = revision) => {
    if (await run([{ op: 'replace', path: name, value: next }], expectedRevision)) {
      const accepted = valueText(next);
      setDraft({ baseline: accepted, text: accepted, revision: expectedRevision + 1 });
    }
  };
  const submit = () => {
    try {
      const next = collection
        ? (JSON.parse(text) as JsonValue)
        : typeof value === 'number'
          ? text.trim()
            ? Number(text)
            : NaN
          : text;
      if (typeof next === 'number' && !Number.isFinite(next)) throw Error('请输入有限数字。');
      void replace(next, draft.revision);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };
  const inactive = disabled || busy;
  const inlineControl = value !== undefined && (!collection || !!enumeration?.length);
  const actions =
    value !== undefined && path.length > 0 ? (
      <div className={`airp-workspace-value-actions${inlineControl ? '' : ' airp-workspace-value-actions--block'}`}>
        {Array.isArray(schema.type) && schema.type.includes('null') && value !== null && (
          <Button
            size="sm"
            variant="ghost"
            aria-label={`设为 null ${name}`}
            disabled={inactive}
            onClick={() => void replace(null)}
          >
            设为 null
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          aria-label={`${typeof path.at(-1) === 'number' ? '删除数组项' : '清除初值'} ${name}`}
          disabled={inactive}
          onClick={() => void run([{ op: 'remove', path: name }])}
        >
          {typeof path.at(-1) === 'number' ? '删除此项' : '清除初值'}
        </Button>
        {typeof path.at(-1) === 'number' && Number(path.at(-1)) > 0 && (
          <Button
            size="sm"
            variant="ghost"
            aria-label={`上移数组项 ${name}`}
            disabled={inactive}
            onClick={() =>
              void run([
                { op: 'move', from: name, path: formatVariablePath(path.slice(0, -1)), index: Number(path.at(-1)) - 1 },
              ])
            }
          >
            上移此项
          </Button>
        )}
      </div>
    ) : null;
  return (
    <div className="airp-workspace-value-editor" data-path={name}>
      {value === undefined ? (
        <div className="airp-workspace-unset">
          <span>暂未设置（开局时不包含此字段）</span>
          <Button
            size="sm"
            variant="outline"
            aria-label={`设置初值 ${name}`}
            disabled={inactive}
            onClick={() =>
              void run([
                {
                  op: 'insert',
                  path: formatVariablePath(path.slice(0, -1)),
                  ...(typeof path.at(-1) === 'number'
                    ? { index: path.at(-1) as number }
                    : { key: String(path.at(-1)) }),
                  value: initialValueForSchema(schema),
                },
              ])
            }
          >
            设置初值
          </Button>
        </div>
      ) : !inlineControl ? (
        <>
          <div className="airp-workspace-collection-value">
            <div className="airp-workspace-collection-bar">
              <span>{Array.isArray(value) ? `共 ${value.length} 项` : `共 ${Object.keys(value).length} 个字段`}</span>
              {Array.isArray(value) && (
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={`添加数组项 ${name}`}
                  disabled={inactive}
                  onClick={() =>
                    void run([
                      {
                        op: 'insert',
                        path: name,
                        index: value.length,
                        value: initialValueForSchema(
                          schema.items && typeof schema.items === 'object' && !Array.isArray(schema.items)
                            ? schema.items
                            : {},
                        ),
                      },
                    ])
                  }
                >
                  添加列表项
                </Button>
              )}
            </div>
            <DisclosureRow
              className="airp-workspace-json-disclosure"
              icon={<IconChevronDownOutlineRegular size={14} />}
              title={`编辑 JSON ${name}`}
              open={jsonOpen}
              expandable
              expandOnRowClick
              onToggle={() => setJsonOpen(open => !open)}
            />
            <Collapsible open={jsonOpen} keepMounted>
              <textarea
                aria-label={`初值 ${name} JSON`}
                value={text}
                disabled={inactive}
                onChange={event => setText(event.target.value)}
              />
              <div className="airp-workspace-value-actions airp-workspace-value-actions--block">
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={`应用初值 ${name}`}
                  disabled={inactive || !dirty}
                  onClick={submit}
                >
                  应用初值
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={inactive || !dirty}
                  onClick={() => {
                    setText(canonical);
                    setError('');
                  }}
                >
                  取消
                </Button>
              </div>
            </Collapsible>
          </div>
          {actions}
        </>
      ) : (
        <div className="airp-workspace-value-row">
          <div className="airp-workspace-value-control">
            {enumeration?.length ? (
              <SelectMenu
                ariaLabel={`初值 ${name}`}
                size="sm"
                value={String(enumIndex)}
                disabled={inactive}
                options={[
                  ...(enumIndex === -1 ? [{ value: '-1', label: `${encodedValue}（不在选项中）`, disabled: true }] : []),
                  ...enumeration.map((item, index) => ({ value: String(index), label: item.label })),
                ]}
                onChange={next => {
                  const picked = enumeration[Number(next)];
                  if (picked) void replace(picked.value);
                }}
              />
            ) : value === null ? (
              <div className="airp-workspace-null">
                <output aria-label={`初值 ${name}`}>空值</output>
                {schema.type !== 'null' && (
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`设置非空值 ${name}`}
                    disabled={inactive}
                    onClick={() => void replace(initialValueForSchema(schema))}
                  >
                    填入默认值
                  </Button>
                )}
              </div>
            ) : typeof value === 'boolean' ? (
              <SelectMenu
                ariaLabel={`初值 ${name}`}
                size="sm"
                value={String(value)}
                disabled={inactive}
                options={[
                  { value: 'true', label: '开启（true）' },
                  { value: 'false', label: '关闭（false）' },
                ]}
                onChange={next => void replace(next === 'true')}
              />
            ) : (
              <form
                onSubmit={event => {
                  event.preventDefault();
                  submit();
                }}
              >
                <Input
                  aria-label={`初值 ${name}`}
                  type={typeof value === 'number' ? 'number' : 'text'}
                  step="any"
                  value={text}
                  disabled={inactive}
                  onChange={event => setText(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === 'Escape') {
                      setText(canonical);
                      setError('');
                    }
                  }}
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={inactive || !dirty}
                  type="submit"
                  onClick={event => {
                    event.preventDefault();
                    submit();
                  }}
                >
                  应用
                </Button>
              </form>
            )}
          </div>
          {actions}
        </div>
      )}
      {error && <NoticeBar tone="error" message={formatUserError(error).message} />}
    </div>
  );
}

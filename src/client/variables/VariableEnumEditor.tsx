import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Checkbox, Input, Tag } from '@deepseek-ai/dsh-client-ui-primitives';
import type { JsonObject, JsonValue } from '../../shared/core/model.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import type { SessionEditState } from '../session/session-form-state.js';
import { object } from '../resources/resource-edit.js';
import { initialValueForSchema } from './variable-workspace.js';
import { valueMatchesSchemaType } from './variable-definition-edit.js';

function canonicalEnumKey(value: JsonValue): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalEnumKey).join(',')}]`;
  return `{${Object.keys(value)
    .sort()
    .map(key => `${JSON.stringify(key)}:${canonicalEnumKey((value as JsonObject)[key])}`)
    .join(',')}}`;
}
function starterEnumItem(node: JsonObject, baseType: string): JsonValue {
  if (baseType === 'string') return '';
  if (baseType === 'number' || baseType === 'integer') return 0;
  if (baseType === 'array') return [];
  if (baseType === 'object') {
    const props = object(node.properties);
    if (Object.keys(props).length) {
      const sample: JsonObject = {};
      for (const [key, prop] of Object.entries(props))
        Object.defineProperty(sample, key, {
          value: initialValueForSchema(object(prop)),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      return sample;
    }
    return {};
  }
  return '';
}
export function EnumEditor({
  node,
  baseType,
  nullable,
  disabled,
  onChange,
  onEditState,
}: {
  node: JsonObject;
  baseType: string;
  nullable: boolean;
  disabled?: boolean;
  onChange: (next: JsonValue[] | undefined) => void;
  onEditState?: (state: SessionEditState) => void;
}) {
  const list = Array.isArray(node.enum) ? node.enum : undefined;
  const structured = baseType === 'object' || baseType === 'array';
  const [drafts, setDrafts] = useState<Record<string, { text: string; error: string }>>({});
  const keysRef = useRef<string[]>([]);
  const listLen = list?.length ?? 0;
  while (keysRef.current.length < listLen) keysRef.current.push(crypto.randomUUID());
  if (keysRef.current.length > listLen) keysRef.current.length = listLen;
  const itemKeys = keysRef.current;
  const container = useRef<HTMLDivElement>(null),
    pendingFocus = useRef<number | undefined>(undefined);
  const dirty = Object.keys(drafts).length > 0;
  useEffect(() => {
    onEditState?.({ dirty, busy: false });
  }, [dirty, onEditState]);
  useEffect(() => () => onEditState?.({ dirty: false, busy: false }), [onEditState]);
  useLayoutEffect(() => {
    if (pendingFocus.current === undefined) return;
    const index = pendingFocus.current;
    pendingFocus.current = undefined;
    const target = container.current?.querySelector<HTMLElement>(
      `[data-enum-index="${index}"] input, [data-enum-index="${index}"] textarea`,
    );
    target?.focus();
  }, [list?.length]);
  const replaceAt = (index: number, value: JsonValue) => {
    if (!list) return;
    const next = list.slice();
    next[index] = value;
    onChange(next);
  };
  const removeAt = (index: number) => {
    if (!list) return;
    const removedKey = keysRef.current[index];
    keysRef.current.splice(index, 1);
    if (removedKey) {
      setDrafts(previous => {
        if (!(removedKey in previous)) return previous;
        const next = { ...previous };
        delete next[removedKey];
        return next;
      });
    }
    onChange(list.filter((_, current) => current !== index));
  };
  const addOption = (value?: JsonValue) => {
    const current = list ?? [];
    keysRef.current.push(crypto.randomUUID());
    pendingFocus.current = current.length;
    onChange([...current, value !== undefined ? value : starterEnumItem(node, baseType)]);
  };
  const hasDuplicates = useMemo(() => {
    if (!list || list.length < 2) return false;
    const seen = new Set<string>();
    for (const item of list) {
      const key = canonicalEnumKey(item);
      if (seen.has(key)) return true;
      seen.add(key);
    }
    return false;
  }, [list]);
  return (
    <div className="airp-enum-editor" ref={container}>
      <Checkbox
        label="仅允许从以下选项中选择"
        checked={list !== undefined}
        disabled={disabled}
        onChange={enabled => {
          setDrafts({});
          if (!enabled) {
            onChange(undefined);
            return;
          }
          pendingFocus.current = 0;
          onChange([starterEnumItem(node, baseType)]);
        }}
      />
      {list && (
        <>
          {list.length > 0 &&
            (structured ? (
              <div className="airp-enum-card-list">
                {list.map((item, index) => {
                  const rowKey = itemKeys[index]!;
                  const canonical = JSON.stringify(item, null, 2);
                  const draft = drafts[rowKey];
                  return (
                    <div className="airp-enum-card" key={rowKey} data-enum-index={index}>
                      <div className="airp-enum-card-head">
                        <span>选项 {index + 1}</span>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`删除选项 ${index + 1}`}
                          disabled={disabled}
                          onClick={() => removeAt(index)}
                        >
                          删除
                        </Button>
                      </div>
                      {item === null ? (
                        <Tag tone="neutral">空值</Tag>
                      ) : (
                        <textarea
                          aria-label={`固定选项 ${index + 1} JSON`}
                          rows={Math.min(8, Math.max(2, canonical.split('\n').length))}
                          value={draft ? draft.text : canonical}
                          disabled={disabled}
                          onChange={event => {
                            const raw = event.target.value;
                            try {
                              const parsed = JSON.parse(raw) as JsonValue;
                              const expectedType = nullable ? [baseType, 'null'] : baseType;
                              if (!valueMatchesSchemaType(parsed, expectedType)) {
                                setDrafts(previous => ({
                                  ...previous,
                                  [rowKey]: {
                                    text: raw,
                                    error:
                                      baseType === 'object'
                                        ? '请输入 JSON 对象（如 {"key": "value"}）。'
                                        : '请输入 JSON 数组（如 ["a", "b"]）。',
                                  },
                                }));
                                return;
                              }
                              setDrafts(previous => {
                                if (!(rowKey in previous)) return previous;
                                const next = { ...previous };
                                delete next[rowKey];
                                return next;
                              });
                              replaceAt(index, parsed);
                            } catch {
                              setDrafts(previous => ({
                                ...previous,
                                [rowKey]: { text: raw, error: 'JSON 格式无效，请检查括号和引号。' },
                              }));
                            }
                          }}
                        />
                      )}
                      {draft?.error && <NoticeBar tone="error" message={draft.error} />}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="airp-enum-list">
                {list.map((item, index) => {
                  const rowKey = itemKeys[index]!;
                  const draft = drafts[rowKey];
                  const isNumeric = baseType === 'number' || baseType === 'integer';
                  const matchesScalar =
                    baseType === 'string' ? typeof item === 'string' : isNumeric && typeof item === 'number';
                  return (
                    <div className="airp-enum-item" key={rowKey} data-enum-index={index}>
                      <div className="airp-enum-row">
                        {item === null ? (
                          <Tag tone="neutral">空值</Tag>
                        ) : matchesScalar ? (
                          <Input
                            type={isNumeric ? 'number' : 'text'}
                            step={baseType === 'integer' ? 1 : 'any'}
                            aria-label={`固定选项 ${index + 1}`}
                            placeholder={isNumeric ? '输入数值' : '输入选项内容'}
                            value={draft ? draft.text : String(item)}
                            disabled={disabled}
                            onChange={event => {
                              const raw = event.target.value;
                              if (!isNumeric) {
                                replaceAt(index, raw);
                                return;
                              }
                              if (raw.trim() === '') {
                                setDrafts(previous => ({ ...previous, [rowKey]: { text: raw, error: '请输入数值。' } }));
                                return;
                              }
                              const parsed = Number(raw);
                              if (!Number.isFinite(parsed)) {
                                setDrafts(previous => ({
                                  ...previous,
                                  [rowKey]: { text: raw, error: '请输入有效数字。' },
                                }));
                                return;
                              }
                              if (baseType === 'integer' && !Number.isInteger(parsed)) {
                                setDrafts(previous => ({ ...previous, [rowKey]: { text: raw, error: '请输入整数。' } }));
                                return;
                              }
                              setDrafts(previous => {
                                if (!(rowKey in previous)) return previous;
                                const next = { ...previous };
                                delete next[rowKey];
                                return next;
                              });
                              replaceAt(index, parsed);
                            }}
                            onKeyDown={event => {
                              if (event.key === 'Enter' && !draft && index === list.length - 1) {
                                event.preventDefault();
                                addOption();
                              }
                            }}
                          />
                        ) : (
                          <code className="airp-enum-raw">{JSON.stringify(item)}</code>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`删除选项 ${index + 1}`}
                          disabled={disabled}
                          onClick={() => removeAt(index)}
                        >
                          删除
                        </Button>
                      </div>
                      {draft?.error && <NoticeBar tone="error" message={draft.error} />}
                    </div>
                  );
                })}
              </div>
            ))}
          <div className="airp-enum-actions">
            <Button size="sm" variant="outline" disabled={disabled} onClick={() => addOption()}>
              添加选项
            </Button>
            {nullable && !list.includes(null) && (
              <Button size="sm" variant="ghost" disabled={disabled} onClick={() => addOption(null)}>
                添加空值
              </Button>
            )}
          </div>
          {list.length === 0 && <NoticeBar tone="warning" message="请至少添加 1 个选项，或取消勾选以关闭限制。" />}
          {hasDuplicates && <NoticeBar tone="warning" message="列表中存在重复选项，建议保留唯一值。" />}
        </>
      )}
    </div>
  );
}

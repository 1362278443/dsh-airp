import { useEffect, useRef, useState } from 'react';
import { Button, Checkbox, IconPlusOutlineRegular, Tag } from '@deepseek-ai/dsh-client-ui-primitives';
import type { AssetBindings, JsonObject, VariableRuntimeState } from '../../shared/core/model.js';
import type { RpcOperations } from '../../shared/core/protocol.js';
import type { SessionEditState } from '../session/session-form-state.js';
import { rpc } from '../core/api.js';
import { editCharacterOpening, readCharacterDefinition, readCharacterOpenings } from '../resources/resource-edit.js';
import { DraftTree } from './DraftTree.js';
import { DragHandle, SortableList } from '../ui/SortableList.js';
import { useConfirmDialog } from '../ui/ConfirmModal.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { formatUserError } from '../ui/error-copy.js';

interface ConfigurationProps {
  data: JsonObject;
  change: (data: JsonObject) => void;
  targetKey: string;
  disabled?: boolean;
  onEditState?: (state: SessionEditState) => void;
}

interface OpeningProps extends ConfigurationProps {
  id?: string;
  name: string;
  bindings: AssetBindings;
}

export function CharacterOpenings(props: OpeningProps) {
  try {
    readCharacterOpenings(props.data);
  } catch (error) {
    const formatted = formatUserError(error);
    return <NoticeBar tone="error" message={formatted.message} detail={formatted.detail} />;
  }
  return <OpeningEditor {...props} />;
}

function OpeningEditor({ data, change, targetKey, disabled, onEditState, id, name, bindings }: OpeningProps) {
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const rows = readCharacterOpenings(data),
    [selected, select] = useState(rows[0].id),
    row = rows.find(item => item.id === selected) ?? rows[0],
    index = rows.findIndex(item => item.id === row.id),
    definition = readCharacterDefinition(data);
  const edit = (action: Parameters<typeof editCharacterOpening>[1]) => change(editCharacterOpening(data, action));

  return (
    <div className="airp-character-openings">
      <div className="airp-opening-list-section">
        <div className="airp-variable-section-heading">
          <h4>开场列表</h4>
          <Button
            size="sm"
            variant="outline"
            icon={<IconPlusOutlineRegular size={14} />}
            disabled={disabled}
            onClick={() => {
              const newId = crypto.randomUUID();
              edit({ type: 'add', newId });
              select(newId);
            }}
          >
            添加开场
          </Button>
        </div>
        <SortableList
          className="airp-opening-sortable"
          rowKeys={rows.map(item => item.id)}
          resetKey={targetKey}
          disabled={disabled || rows.length <= 1}
          onReorder={(from, to) => {
            const moved = rows[from];
            if (moved) edit({ type: 'move', id: moved.id, index: to });
          }}
        >
          {rows.map((item, i) => {
            const active = item.id === row.id;
            const title = i === 0 ? '默认开场' : `开场 ${i + 1}`;
            const snippet = item.text.trim().replace(/\s+/g, ' ') || '空正文';
            return (
              <div
                key={item.id}
                data-row-key={item.id}
                className={`airp-opening-item${active ? ' is-selected' : ''}`}
              >
                <DragHandle rowKey={item.id} disabled={disabled || rows.length <= 1} label={`拖动排序 ${title}`} />
                <button
                  type="button"
                  className="airp-opening-select"
                  aria-pressed={active}
                  disabled={disabled}
                  onClick={() => select(item.id)}
                >
                  <span className="airp-opening-item-title">{title}</span>
                  <span className="airp-opening-item-snippet">{snippet}</span>
                  {Object.hasOwn(item, 'initialOverrides') && <Tag tone="info">自定义初值</Tag>}
                </button>
              </div>
            );
          })}
        </SortableList>
      </div>
      <section className="airp-opening-body" aria-label="开场正文">
        <div className="airp-variable-section-heading">
          <h4>{index === 0 ? '默认开场' : `开场 ${index + 1}`}</h4>
          <div className="airp-variable-actions">
            <Button
              size="sm"
              variant="ghost"
              aria-label="复制开场"
              disabled={disabled}
              onClick={() => {
                const newId = crypto.randomUUID();
                edit({ type: 'copy', id: row.id, newId });
                select(newId);
              }}
            >
              复制
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="airp-danger-action"
              aria-label="删除开场"
              disabled={disabled || rows.length === 1}
              onClick={() =>
                confirm({
                  title: '删除开场白？',
                  message: `将删除「${index === 0 ? '默认开场' : `开场 ${index + 1}`}」及其开场初值配置。`,
                  confirmLabel: '删除',
                  danger: true,
                  onConfirm: () => edit({ type: 'remove', id: row.id }),
                })
              }
            >
              删除
            </Button>
          </div>
        </div>
        <textarea
          rows={9}
          aria-label="开场正文"
          disabled={disabled}
          value={row.text}
          onChange={event => edit({ type: 'text', id: row.id, text: event.target.value })}
        />
      </section>
      <section className="airp-opening-initial" aria-label="开场初值">
        <div className="airp-variable-section-heading">
          <h4>此开场专属初值</h4>
          <Checkbox
            label="配置此开场初值"
            checked={Object.hasOwn(row, 'initialOverrides')}
            disabled={disabled}
            onChange={configured => edit({ type: 'overrides', id: row.id, ...(configured ? { values: {} } : {}) })}
          />
        </div>
        {Object.hasOwn(row, 'initialOverrides') ? (
          <DraftTree
            key={`${targetKey}:${row.id}`}
            values={row.initialOverrides!}
            schema={definition.schema}
            targetKey={`${targetKey}:${row.id}`}
            disabled={disabled}
            onEditState={onEditState}
            change={values => edit({ type: 'overrides', id: row.id, values })}
          />
        ) : (
          <div className="airp-variable-empty">沿用角色共用初值</div>
        )}
      </section>
      <OpeningPreview
        key={row.id}
        request={{ ...(id ? { id } : {}), name, data: { data, bindings }, openingId: row.id }}
        schema={definition.schema}
        targetKey={`${targetKey}:${row.id}:preview`}
        disabled={disabled}
      />
      {confirmDialog}
    </div>
  );
}

function OpeningPreview({
  request,
  schema,
  targetKey,
  disabled,
}: {
  request: RpcOperations['variables.previewOpening']['request'];
  schema: JsonObject;
  targetKey: string;
  disabled?: boolean;
}) {
  const [result, setResult] = useState<{ stamp: string; state?: VariableRuntimeState; error?: string }>(),
    [busy, setBusy] = useState(false),
    abort = useRef<AbortController | undefined>(undefined),
    sequence = useRef(0);
  const stamp = JSON.stringify(request),
    current = result?.stamp === stamp ? result : undefined;
  useEffect(() => {
    sequence.current++;
    abort.current?.abort();
    setResult(undefined);
    setBusy(false);
  }, [stamp]);
  useEffect(
    () => () => {
      sequence.current++;
      abort.current?.abort();
    },
    [],
  );
  const run = async () => {
    const token = ++sequence.current,
      controller = new AbortController();
    abort.current?.abort();
    abort.current = controller;
    setBusy(true);
    setResult(undefined);
    try {
      const state = await rpc('variables.previewOpening', request, controller.signal);
      if (token === sequence.current) setResult({ stamp, state });
    } catch (error) {
      if (token === sequence.current) setResult({ stamp, error: formatUserError(error).message });
    } finally {
      if (token === sequence.current) setBusy(false);
    }
  };
  return (
    <section className="airp-opening-preview" aria-label="合成后的完整初值">
      <div className="airp-variable-section-heading">
        <h4>最终初值预览</h4>
        <Button size="sm" variant="outline" onClick={() => void run()} disabled={disabled || busy}>
          {busy ? '预览中…' : '预览合成初值'}
        </Button>
      </div>
      {current?.error && <NoticeBar tone="error" message={current.error} />}
      {current?.state ? (
        <DraftTree values={current.state.values} schema={schema} targetKey={targetKey} disabled change={() => {}} />
      ) : (
        <p className="airp-opening-preview-status" role="status">
          {busy ? '正在预览…' : current ? '预览失败' : '点击「预览合成初值」查看最终生效的变量。'}
        </p>
      )}
    </section>
  );
}

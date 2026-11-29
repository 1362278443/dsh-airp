import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives';
import type { ResourceController, ResourceDraft } from '../resource-controller.js';
import { orderRows, presetDefinitions, presetOrders } from '../../../shared/preset/preset-edit.js';
import { SelectMenu } from '../../ui/SelectMenu.js';
import { NoticeBar } from '../../ui/NoticeBar.js';
import { formatUserError } from '../../ui/error-copy.js';
export function PresetCopyDialog({
  controller,
  sourceKey,
  indices,
  close,
}: {
  controller: ResourceController;
  sourceKey: string;
  indices: number[];
  close: () => void;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot),
    source = state.drafts.get(sourceKey);
  const [targetId, setTargetId] = useState(''),
    [target, setTarget] = useState<ResourceDraft>(),
    [orderIndex, setOrderIndex] = useState<number | null>(null),
    [mode, setMode] = useState<'duplicate' | 'update'>('duplicate'),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [copied, setCopied] = useState<string>();
  useEffect(() => {
    void controller.load('preset');
  }, [controller]);
  useEffect(() => {
    let active = true;
    setTarget(undefined);
    setError('');
    setMode('duplicate');
    if (targetId)
      void controller
        .loadPresetDraft(targetId)
        .then(draft => {
          if (!active) return;
          setTarget(draft);
          const orders = presetOrders(draft.data.data),
            preferred = orders.findIndex(o => o.character_id === 100001);
          const selected = draft.data.bindings.selectedOrder;
          setOrderIndex(selected !== null && orders[selected] ? selected : preferred >= 0 ? preferred : null);
        })
        .catch(e => {
          if (active) setError(String(e));
        });
    return () => {
      active = false;
    };
  }, [targetId, controller]);
  const incoming = indices.map(i => source && presetDefinitions(source.data.data)[i]).filter(Boolean);
  const canUpdate =
    !!target &&
    incoming.every(
      prompt =>
        prompt &&
        !prompt.marker &&
        presetDefinitions(target.data.data).filter(p => p.identifier === prompt.identifier && !p.marker).length === 1,
    );
  const copy = async () => {
    setBusy(true);
    setError('');
    try {
      const key = await controller.copyPreset(sourceKey, targetId, indices, { mode, orderIndex });
      setCopied(key);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={copied ? '已复制到目标预设' : '复制到其他预设'}
      closeLabel="关闭"
      className="airp-modal airp-modal-md airp-preset-copy-modal"
      contentClassName="airp-modal-content"
      onClose={() => {
        if (!busy) close();
      }}
      footer={
        copied ? (
          <>
            <Button variant="ghost" onClick={close}>
              留在这里
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                controller.setCatalogScreen('preset', { editingKey: copied });
                close();
              }}
            >
              打开目标预设
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" disabled={busy} onClick={close}>
              取消
            </Button>
            <Button variant="primary" disabled={!target || busy} onClick={() => void copy()}>
              {busy ? '复制中…' : `复制 ${indices.length} 项`}
            </Button>
          </>
        )
      }
    >
      {copied ? (
        <p className="airp-confirm-note">已添加到目标预设草稿，打开目标预设检查后保存即可。</p>
      ) : (
        <div className="airp-copy-fields">
          <div className="airp-resource-field">
            <span className="airp-resource-field-label">目标预设</span>
            <SelectMenu
              ariaLabel="目标预设"
              searchable
              disabled={busy}
              placeholder="选择目标预设"
              value={targetId}
              options={(state.catalogs.preset ?? [])
                .filter(a => a.id !== source?.assetId)
                .map(a => ({ value: a.id, label: a.name }))}
              onChange={setTargetId}
            />
          </div>
          {target && (
            <>
              <div className="airp-resource-field">
                <span className="airp-resource-field-label">添加位置</span>
                <SelectMenu
                  ariaLabel="复制添加位置"
                  disabled={busy}
                  value={orderIndex === null ? 'definitions' : String(orderIndex)}
                  options={[
                    { value: 'definitions', label: '仅加入未使用列表' },
                    ...presetOrders(target.data.data).map((o, i) => ({
                      value: String(i),
                      label: `${o.character_id === 100001 ? '默认顺序方案' : `方案 ${String(o.character_id ?? i)}`} · ${orderRows(o).length} 项`,
                    })),
                  ]}
                  onChange={next => setOrderIndex(next === 'definitions' ? null : Number(next))}
                />
              </div>
              <div className="airp-resource-field">
                <span className="airp-resource-field-label">遇到相同标识</span>
                <SelectMenu
                  ariaLabel="复制冲突处理"
                  disabled={busy}
                  value={mode}
                  options={[
                    { value: 'duplicate', label: '作为新条目添加' },
                    { value: 'update', label: '更新已有条目（保留原顺序与开关）', disabled: !canUpdate },
                  ]}
                  onChange={next => setMode(next as typeof mode)}
                />
              </div>
            </>
          )}
          {error && <NoticeBar tone="error" message={formatUserError(error).message} detail={formatUserError(error).detail} />}
        </div>
      )}
    </Modal>
  );
}

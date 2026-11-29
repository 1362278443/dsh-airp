import { useEffect, useMemo, useState } from 'react';
import type { JsonObject } from '../../../shared/core/model.js';
import { asObject, spresetSettings } from '../../../shared/preset/spreset.js';
import { orderRows, patchSPresetFeature, presetOrders } from '../../../shared/preset/preset-edit.js';
import { VARIABLE_TOOL_NAMES } from '../../../shared/variables/variables.js';
import { rpc } from '../../core/api.js';
import { SelectMenu } from '../../ui/SelectMenu.js';
import { HelpTip } from '../../ui/HelpTip.js';
import { NoticeBar } from '../../ui/NoticeBar.js';
import { formatUserError } from '../../ui/error-copy.js';

interface ToolDefinition {
  identifier: string;
  name: string;
  code: string;
}

export function PresetBodyToolSelector({
  data,
  selectedOrder = null,
  change,
}: {
  data: JsonObject;
  selectedOrder?: number | null;
  change: (next: JsonObject) => void;
}) {
  const settings = useMemo(() => spresetSettings(data), [data.extensions, data.prompts]),
    bindings = settings?.ToolBindings;
  const candidates = useMemo(() => {
    const orders = presetOrders(data),
      order =
        selectedOrder === null
          ? (orders.find(order => Number(order.character_id) === 100001) ?? orders[0])
          : orders[selectedOrder];
    const active = new Set(
      orderRows(order)
        .filter(row => row.enabled)
        .map(row => String(row.identifier)),
    );
    return [...active].flatMap(identifier => {
      const binding = asObject(asObject(bindings)[identifier]);
      if (!binding.enabled || !binding.valid) return [];
      const name = typeof binding.resolvedName === 'string' ? binding.resolvedName.trim() : '',
        code = typeof binding.code === 'string' ? binding.code : '';
      return name || code.trim() ? [{ identifier, name, code }] : [];
    });
  }, [data.prompt_order, bindings, selectedOrder]);

  const [resolved, setResolved] = useState<{ candidates: ToolDefinition[]; names: string[]; errors: string[] }>();
  useEffect(() => {
    const unresolved = candidates.filter(tool => !tool.name.trim());
    if (!unresolved.length) {
      setResolved({ candidates, names: [], errors: [] });
      return;
    }
    const controller = new AbortController();
    void Promise.all(
      unresolved.map(async tool => {
        const result = await rpc('presetLab', { kind: 'tool', source: tool.code, preview: false, input: {} }, controller.signal);
        if (!result.valid) return { error: result.error || tool.identifier };
        const name = typeof asObject(result.value).name === 'string' ? String(asObject(result.value).name).trim() : '';
        return name ? { name } : { error: `${tool.identifier} 未定义工具名称` };
      }),
    )
      .then(items => {
        if (!controller.signal.aborted)
          setResolved({
            candidates,
            names: items.flatMap(item => ('name' in item && item.name ? [item.name] : [])),
            errors: items.flatMap(item => ('error' in item && item.error ? [item.error] : [])),
          });
      })
      .catch(error => {
        if (!controller.signal.aborted) setResolved({ candidates, names: [], errors: [String(error)] });
      });
    return () => controller.abort();
  }, [candidates]);

  const current = resolved?.candidates === candidates ? resolved : undefined;
  const names = [...new Set([...candidates.map(tool => tool.name), ...(current?.names ?? [])])].filter(
    name => name.trim() && !VARIABLE_TOOL_NAMES.some(reserved => reserved === name),
  );
  const output = asObject(settings?.OutputPreprocessing),
    selected = Array.isArray(output.bodyToolNames)
      ? output.bodyToolNames.filter((name): name is string => typeof name === 'string')
      : [];
  const selectedName = selected[0] ?? '',
    unavailable = Boolean(selectedName && !names.includes(selectedName));
  const loading = candidates.some(tool => !tool.name.trim()) && !current;
  const choose = (name: string) =>
    change(patchSPresetFeature(data, 'OutputPreprocessing', { bodyToolNames: name ? [name] : [] }));

  const options = [
    { value: '', label: '不指定正文工具' },
    ...names.map(name => ({ value: name, label: name })),
    ...(unavailable ? [{ value: selectedName, label: `${selectedName}（当前不可用）`, disabled: true }] : []),
  ];

  const statusText = loading
    ? '正在读取工具名称…'
    : !names.length
      ? '当前顺序没有可用的正文工具。'
      : unavailable
        ? '已选工具在当前顺序不可用，请重新选择。'
        : selected.length > 1
          ? '存在多个旧配置工具，重新选择后将仅保留一个。'
          : '';

  return (
    <div className="airp-body-tool-selector">
      <div className="airp-resource-field">
        <span className="airp-resource-field-label">
          正文来源工具
          <HelpTip label="正文来源工具说明">选择当前顺序中已启用的工具，将其调用参数整理为回复正文。</HelpTip>
        </span>
        <SelectMenu
          ariaLabel="正文工具名称"
          placeholder="请选择正文工具"
          value={selectedName}
          options={options}
          onChange={choose}
        />
      </div>
      {statusText && (
        <p className="airp-extension-note" role="status">
          {statusText}
        </p>
      )}
      {current?.errors.map(error => {
        const formatted = formatUserError(error, '读取工具名称失败。');
        return <NoticeBar key={error} tone="error" message={formatted.message} detail={formatted.detail} />;
      })}
    </div>
  );
}

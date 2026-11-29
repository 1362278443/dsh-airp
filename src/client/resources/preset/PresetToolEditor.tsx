import { useState } from 'react';
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives';
import type { JsonObject } from '../../../shared/core/model.js';
import { asObject, spresetSettings } from '../../../shared/preset/spreset.js';
import { patchSPresetFeature, writePresetToolBinding } from '../../../shared/preset/preset-edit.js';
import { PresetScriptEditor } from './PresetScriptEditor.js';
import { useConfirmDialog } from '../../ui/ConfirmModal.js';
import { NoticeBar } from '../../ui/NoticeBar.js';
import { formatUserError } from '../../ui/error-copy.js';
const template =
  'return {\n  name: "reply",\n  description: "回复故事正文",\n  parameters: {\n    type: "object",\n    properties: {text: {type: "string"}},\n    required: ["text"]\n  },\n  action: async (args) => JSON.stringify({ok: true})\n};';
export function PresetToolEditor({
  data,
  identifier,
  change,
}: {
  data: JsonObject;
  identifier: string;
  change: (data: JsonObject) => void;
}) {
  const [editing, setEditing] = useState(false);
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  let binding: JsonObject;
  try {
    binding = asObject(asObject(spresetSettings(data)?.ToolBindings)[identifier]);
  } catch (error) {
    const formatted = formatUserError(error, '工具配置读取失败。');
    return <NoticeBar tone="error" message={formatted.message} detail={formatted.detail} />;
  }
  const hasBinding = Object.keys(binding).length > 0;
  const output = asObject(spresetSettings(data)?.OutputPreprocessing),
    name = String(binding.resolvedName ?? ''),
    bodyNames = Array.isArray(output.bodyToolNames)
      ? output.bodyToolNames.filter((value): value is string => typeof value === 'string')
      : [];
  return (
    <div className="airp-tool-binding">
      <div className="airp-tool-binding-head">
        <div>
          <strong>工具绑定</strong>
          <p>{hasBinding ? String(binding.resolvedName || '未命名工具') : '让模型按参数结构提交回复'}</p>
        </div>
        {hasBinding && (
          <Switch
            label="启用工具绑定"
            checked={Boolean(binding.enabled)}
            onChange={enabled => change(writePresetToolBinding(data, identifier, { enabled }))}
          />
        )}
        <Button size="sm" onClick={() => setEditing(true)}>
          {hasBinding ? '编辑定义' : '添加工具'}
        </Button>
      </div>
      {hasBinding && !binding.valid && <NoticeBar tone="warning" message="工具定义尚未通过校验，生成时暂不生效。" />}
      {hasBinding && binding.valid && name && (
        <Switch
          label="用作正文工具"
          checked={bodyNames.includes(name)}
          onChange={selected =>
            change(
              patchSPresetFeature(data, 'OutputPreprocessing', {
                bodyToolNames: selected ? [name] : bodyNames.filter(value => value !== name),
              }),
            )
          }
        />
      )}
      {hasBinding && (
        <Button
          size="sm"
          variant="ghost"
          className="airp-danger-action"
          onClick={() =>
            confirm({
              title: '移除工具绑定',
              message: '删除工具绑定？提示词正文和引用继续保留。',
              confirmLabel: '移除绑定',
              danger: true,
              onConfirm: () => change(writePresetToolBinding(data, identifier, null)),
            })
          }
        >
          移除工具绑定
        </Button>
      )}
      {editing && (
        <PresetScriptEditor
          kind="tool"
          title="工具定义"
          source={String(binding.code ?? template)}
          enabled={Boolean(binding.enabled) || !hasBinding}
          close={() => setEditing(false)}
          onApply={(code, enabled, result) => {
            const value = asObject(result.value);
            change(
              writePresetToolBinding(data, identifier, {
                code,
                enabled,
                valid: result.valid,
                resolvedName: result.valid ? String(value.name ?? '') : '',
              }),
            );
          }}
        />
      )}
      {confirmDialog}
    </div>
  );
}

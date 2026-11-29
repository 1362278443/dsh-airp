import { useState } from 'react';
import { Button, Switch, Tag } from '@deepseek-ai/dsh-client-ui-primitives';
import type { JsonObject } from '../../../shared/core/model.js';
import { asObject, spresetSettings } from '../../../shared/preset/spreset.js';
import { patchSPresetFeature, presetRegexes } from '../../../shared/preset/preset-edit.js';
import { PresetScriptEditor } from './PresetScriptEditor.js';
import { PresetRegexEditor } from './PresetRegexEditor.js';
import type { PresetLabInput } from '../../../shared/preset/preset-lab.js';
import { PresetBodyToolSelector } from './PresetBodyToolSelector.js';
import { SelectMenu } from '../../ui/SelectMenu.js';
import { HelpTip } from '../../ui/HelpTip.js';
import { NoticeBar } from '../../ui/NoticeBar.js';
import { formatUserError } from '../../ui/error-copy.js';

const definitions = {
  request: {
    title: '发送前脚本',
    detail: '发送给模型前调整消息与工具定义。',
    kind: 'request' as const,
    template: '({ request }) => {\n  return request;\n}',
  },
  output: {
    title: '回复流处理',
    detail: '按输出片段整理模型回复。',
    kind: 'output' as const,
    template: '({ buffer, state }) => ({\n  output: buffer,\n  state,\n  hold: ""\n})',
  },
  formatter: {
    title: '工具参数转正文',
    detail: '将工具返回参数格式化为故事正文。',
    kind: 'formatter' as const,
    template: '({ defaultText }) => defaultText',
  },
};

const FORCED_MODE_OPTIONS = [{ value: '', label: '保留原始顺序（无后处理）' }] as const;

type Feature = 'request' | 'output' | 'forced' | 'regex';

export function PresetExtensionsEditor({
  data,
  selectedOrder = null,
  change,
}: {
  data: JsonObject;
  selectedOrder?: number | null;
  change: (next: JsonObject) => void;
}) {
  const [feature, setFeature] = useState<Feature>('request'),
    [editing, setEditing] = useState<{
      kind: PresetLabInput['kind'];
      title: string;
      source: string;
      enabled: boolean;
      apply: (source: string, enabled: boolean) => void;
    }>();

  let settings: JsonObject;
  try {
    settings = spresetSettings(data) ?? {};
  } catch (error) {
    const formatted = formatUserError(error, '扩展配置数据格式异常，请检查后重试。');
    return (
      <NoticeBar
        tone="error"
        message={formatted.message}
        detail={formatted.detail}
      />
    );
  }

  const request = asObject(settings.FinalRequestProcessing),
    output = asObject(settings.OutputPreprocessing),
    formatter = asObject(output.toolCallFormatter),
    forced = asObject(settings.ForcedPostProcessing);
  const configurations = { request, output, formatter };

  const editScript = (selected: keyof typeof definitions) => {
    const definition = definitions[selected],
      config = configurations[selected];
    setEditing({
      kind: definition.kind,
      title: definition.title,
      source: String(config.script || definition.template),
      enabled: Boolean(config.enabled),
      apply: (source: string, enabled: boolean) =>
        change(
          patchSPresetFeature(
            data,
            selected === 'request' ? 'FinalRequestProcessing' : 'OutputPreprocessing',
            selected === 'formatter' ? { toolCallFormatter: { script: source, enabled } } : { script: source, enabled },
          ),
        ),
    });
  };

  const setScriptEnabled = (selected: keyof typeof definitions, enabled: boolean) => {
    const config = configurations[selected],
      patch = {
        enabled,
        ...(enabled && !String(config.script ?? '').trim() ? { script: definitions[selected].template } : {}),
      };
    change(
      patchSPresetFeature(
        data,
        selected === 'request' ? 'FinalRequestProcessing' : 'OutputPreprocessing',
        selected === 'formatter' ? { toolCallFormatter: patch } : patch,
      ),
    );
  };

  const scriptPreview = (selected: keyof typeof definitions) => {
    const definition = definitions[selected],
      script = String(configurations[selected].script ?? definition.template);
    return (
      <div className="airp-extension-code-preview">
        <div>
          <span>{definition.title}</span>
          <span>{script.split('\n').length} 行</span>
        </div>
        <pre>
          {script.split('\n').slice(0, 8).join('\n')}
          {script.split('\n').length > 8 ? '\n…' : ''}
        </pre>
        <Button size="sm" variant="outline" onClick={() => editScript(selected)}>
          编辑脚本
        </Button>
      </div>
    );
  };

  const featureItems: [Feature, string, string, boolean][] = [
    ['request', '发送前脚本', request.enabled ? '已启用' : '未启用', Boolean(request.enabled)],
    ['forced', '消息合并方式', forced.enabled ? '已启用' : '未启用', Boolean(forced.enabled)],
    ['regex', '预设正则', `${presetRegexes(data).length} 条`, presetRegexes(data).length > 0],
    ['output', '回复流处理', output.enabled ? '已启用' : '未启用', Boolean(output.enabled)],
  ];

  return (
    <div className="airp-preset-extension-layout">
      <nav className="airp-preset-extension-nav" aria-label="SPreset 附加功能">
        {featureItems.map(([key, label, status, active]) => (
          <button
            type="button"
            key={key}
            aria-label={label}
            aria-current={feature === key ? 'page' : undefined}
            onClick={() => setFeature(key)}
          >
            <span className="airp-extension-nav-label">{label}</span>
            <Tag tone={active ? 'info' : 'neutral'}>{status}</Tag>
          </button>
        ))}
      </nav>
      <div className="airp-preset-extension-main airp-panel-enter" key={feature}>
        {feature === 'request' || feature === 'output' ? (
          (() => {
            const definition = definitions[feature],
              config = configurations[feature];
            return (
              <section>
                <div className="airp-extension-heading">
                  <div>
                    <h2>{definition.title}</h2>
                    <p>{definition.detail}</p>
                  </div>
                  <Switch
                    label={`启用${definition.title}`}
                    checked={Boolean(config.enabled)}
                    onChange={enabled => setScriptEnabled(feature, enabled)}
                  />
                </div>
                {scriptPreview(feature)}
                {feature === 'output' && (
                  <section className="airp-output-tools" aria-label="正文工具配置">
                    <div className="airp-extension-setting">
                      <div>
                        <strong>
                          仅取工具参数作为正文
                          <HelpTip label="正文工具说明">
                            开启后只把所选正文工具的参数写入剧情，模型普通分析文本不显示；变量与结束工具照常运行。
                          </HelpTip>
                        </strong>
                      </div>
                      <Switch
                        label="仅取工具参数作为正文"
                        checked={Boolean(output.consumeToolCalls)}
                        onChange={consumeToolCalls =>
                          change(patchSPresetFeature(data, 'OutputPreprocessing', { consumeToolCalls }))
                        }
                      />
                    </div>
                    <PresetBodyToolSelector data={data} selectedOrder={selectedOrder} change={change} />
                    <div className="airp-extension-subheading">
                      <div>
                        <h3>
                          工具参数转正文
                          <HelpTip label="工具参数转正文说明">
                            同时开启「回复流处理」和「仅取工具参数作为正文」时在生成时生效。
                          </HelpTip>
                        </h3>
                      </div>
                      <Switch
                        label="启用工具参数转正文"
                        checked={Boolean(formatter.enabled)}
                        onChange={enabled => setScriptEnabled('formatter', enabled)}
                      />
                    </div>
                    {scriptPreview('formatter')}
                  </section>
                )}
              </section>
            );
          })()
        ) : feature === 'forced' ? (
          <section>
            <div className="airp-extension-heading">
              <div>
                <h2>消息合并方式</h2>
                <p>指定发送前如何整理预设消息边界。</p>
              </div>
              <Switch
                label="启用消息合并方式"
                checked={Boolean(forced.enabled)}
                onChange={enabled => change(patchSPresetFeature(data, 'ForcedPostProcessing', { enabled }))}
              />
            </div>
            <div className="airp-resource-field">
              <span className="airp-resource-field-label">处理方式</span>
              <SelectMenu
                ariaLabel="后处理方式"
                disabled={!forced.enabled}
                placeholder="选择处理方式"
                value={forced.mode == null || forced.mode === '' ? '' : 'unselected'}
                options={FORCED_MODE_OPTIONS}
                onChange={mode => change(patchSPresetFeature(data, 'ForcedPostProcessing', { mode }))}
              />
            </div>
          </section>
        ) : (
          <PresetRegexEditor data={data} change={change} title="预设正则" />
        )}
        {editing && (
          <PresetScriptEditor
            {...editing}
            onApply={(source, enabled) => editing.apply(source, enabled)}
            close={() => setEditing(undefined)}
          />
        )}
      </div>
    </div>
  );
}

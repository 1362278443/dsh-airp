import { Checkbox } from '@deepseek-ai/dsh-client-ui-primitives';
import type { JsonObject } from '../../../shared/core/model.js';
import { SelectMenu } from '../../ui/SelectMenu.js';
import { HelpTip } from '../../ui/HelpTip.js';

const formats: readonly { key: string; label: string; placeholder: string }[] = [
  { key: 'wi_format', label: '世界书格式', placeholder: '{0}' },
  { key: 'scenario_format', label: '场景格式', placeholder: '[Scenario: {{scenario}}]' },
  { key: 'personality_format', label: '性格格式', placeholder: '[Personality: {{personality}}]' },
  { key: 'new_example_chat_prompt', label: '示例对话开头', placeholder: '[Example Chat]' },
];

const NAME_BEHAVIOR_OPTIONS = [
  { value: '0', label: '默认' },
  { value: '1', label: '作为消息名' },
  { value: '2', label: '写入正文前缀' },
] as const;

/** How a preset spells out world info, scenario, personality and example chats when sending. */
export function PresetFormatEditor({ data, change }: { data: JsonObject; change: (data: JsonObject) => void }) {
  return (
    <section className="airp-preset-format-section">
      {formats.map(({ key, label, placeholder }) => (
        <div className="airp-setting-stacked" key={key}>
          <span className="airp-setting-title">{label}</span>
          <textarea
            className="airp-code"
            aria-label={label}
            rows={3}
            spellCheck={false}
            placeholder={placeholder}
            value={String(data[key] ?? '')}
            onChange={event => change({ ...data, [key]: event.target.value })}
          />
        </div>
      ))}
      <div className="airp-setting">
        <div className="airp-setting-text">
          <span className="airp-setting-title">
            角色名格式
            <HelpTip label="角色名格式说明">控制消息中角色名字的传递方式。</HelpTip>
          </span>
        </div>
        <SelectMenu
          ariaLabel="名字格式"
          value={String(Number(data.names_behavior ?? 0))}
          options={NAME_BEHAVIOR_OPTIONS}
          onChange={next => change({ ...data, names_behavior: Number(next) })}
        />
      </div>
      <div className="airp-check-list">
        <Checkbox
          label="合并相邻系统提示"
          checked={Boolean(data.squash_system_messages)}
          onChange={next => change({ ...data, squash_system_messages: next })}
        />
      </div>
    </section>
  );
}

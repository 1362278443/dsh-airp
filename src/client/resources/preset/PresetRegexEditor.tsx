import type { JsonObject } from '../../../shared/core/model.js';
import { presetRegexes, writePresetRegexes } from '../../../shared/preset/preset-edit.js';
import { RegexRuleList } from '../../regex/RegexRuleList.js';
import { NoticeBar } from '../../ui/NoticeBar.js';
import { formatUserError } from '../../ui/error-copy.js';
export function PresetRegexEditor({
  data,
  change,
  title,
}: {
  data: JsonObject;
  change: (next: JsonObject) => void;
  title?: string;
}) {
  let raw: JsonObject[];
  try {
    raw = presetRegexes(data);
  } catch (error) {
    const formatted = formatUserError(error, '预设正则读取失败。');
    return <NoticeBar tone="error" message={formatted.message} detail={formatted.detail} />;
  }
  return (
    <section className="airp-preset-regex">
      <div className="airp-extension-heading">
        <div>
          <h2>{title ?? '预设正则'}</h2>
          <p>按列表顺序运行，来源权限可在正则管理中调整。</p>
        </div>
      </div>
      <RegexRuleList rules={raw} change={rules => change(writePresetRegexes(data, rules))} source="当前预设" />
    </section>
  );
}

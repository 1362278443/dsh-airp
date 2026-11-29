import { Input, StateDot, Tag } from '@deepseek-ai/dsh-client-ui-primitives';
import type { JsonObject } from '../../shared/core/model.js';
import { readCharacterStatusBar, writeCharacterStatusBar } from '../../shared/resources/character-status-bar.js';
import { ScriptCodeField } from '../ui/code-field.js';

export function CharacterStatusBarEditor({ data, change }: { data: JsonObject; change: (data: JsonObject) => void }) {
  const status = readCharacterStatusBar(data);
  const html = status?.html ?? '';
  const enabled = html.trim().length > 0;
  const lines = html ? html.split('\n').length : 0;
  return (
    <div className="airp-status-editor">
      <div className="airp-setting airp-status-editor-title">
        <div className="airp-setting-text">
          <span className="airp-setting-title">状态栏标题</span>
          <span className="airp-setting-desc">显示在右侧栏，留空则显示「角色状态」。</span>
        </div>
        <Input
          className="airp-setting-control"
          aria-label="状态栏标题"
          placeholder="角色状态"
          value={status?.title ?? ''}
          onChange={event => change(writeCharacterStatusBar(data, { title: event.target.value }))}
        />
      </div>
      <section className="airp-status-editor-code" aria-label="状态栏源码">
        <div className="airp-status-editor-toolbar">
          <span className="airp-status-editor-panel-title">页面源码</span>
          <Tag tone={enabled ? 'success' : 'neutral'} className="airp-status-editor-state">
            <StateDot state={enabled ? 'done' : 'idle'} size={8} />
            <span>{enabled ? '已启用' : '未启用'}</span>
          </Tag>
        </div>
        <ScriptCodeField
          source={html}
          change={next => change(writeCharacterStatusBar(data, { html: next }))}
          label="状态栏 HTML"
        />
        <div className="airp-script-code-caption airp-status-editor-caption">
          <span>完整页面或片段，可包含 CSS 与 JavaScript</span>
          <span>
            {lines} 行 · {html.length} 字符
          </span>
        </div>
      </section>
    </div>
  );
}

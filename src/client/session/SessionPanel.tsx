import type { Controller, PageState } from '../core/controller.js';
import { SessionRecords } from './SessionRecords.js';
import { SessionVariables } from './SessionVariables.js';
import type { SessionEditState } from './session-form-state.js';

export const sessionPanelTitles = {
  variables: '编辑变量',
  worldbook: '世界书记录',
  sent: '发送记录',
} as const;

export type SessionPanelKind = keyof typeof sessionPanelTitles;

export function SessionPanel({ kind, state, controller, draft, onEditState }: {
  kind: SessionPanelKind;
  state: PageState;
  controller: Controller;
  draft: string;
  onEditState: (state: SessionEditState) => void;
}) {
  return (
    <div data-airp className="airp-session-panel airp-panel-enter">
      {kind === 'variables' ? (
        <SessionVariables state={state} controller={controller} onEditState={onEditState} />
      ) : (
        <SessionRecords state={state} draft={draft} kind={kind} />
      )}
    </div>
  );
}

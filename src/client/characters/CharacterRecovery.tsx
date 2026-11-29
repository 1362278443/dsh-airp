import { useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { Controller, PageState } from '../core/controller.js';
import { ResourceChoice } from '../resources/ResourceChoice.js';
import { formatUserError } from '../ui/error-copy.js';

export function CharacterRecovery({
  state,
  controller,
  sessionId,
}: {
  state: PageState;
  controller: Controller;
  sessionId: string;
}) {
  const [open, setOpen] = useState(false),
    [query, setQuery] = useState(''),
    [error, setError] = useState('');
  const busy = state.running || state.settingsBusy || state.messageBusy || state.loading;
  return (
    <>
      <div className="airp-story-toolbar">
        <span>未选择角色，选择后可继续聊天。</span>
        <Button
          size="sm"
          disabled={busy}
          onClick={() => {
            setOpen(true);
            setQuery('');
            void controller.load();
          }}
        >
          选择角色
        </Button>
      </div>
      {open && (
        <ResourceChoice
          title="选择角色"
          mode="single"
          options={state.bootstrap?.assets.filter(asset => asset.kind === 'character') ?? []}
          query={query}
          onQueryChange={setQuery}
          busy={busy}
          error={error}
          onClearError={() => setError('')}
          onClose={() => setOpen(false)}
          value={null}
          onSelect={async id => {
            if (!id || busy) return;
            try {
              const result = await controller.changeSessionResources(sessionId, { characterId: id });
              if (result) setOpen(false);
              else setError('当前聊天正在处理其他操作，请稍后再试。');
            } catch (reason) {
              setError(formatUserError(reason, '切换角色未能完成，请重试。').message);
            }
          }}
        />
      )}
    </>
  );
}

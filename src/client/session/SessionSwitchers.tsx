import { useEffect, useState } from 'react';
import {
  Button,
  IconAgentPresetOutlineRegular,
  IconGlobeOutlineRegular,
  IconChevronDownOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { AssetSummary } from '../../shared/core/model.js';
import type { Controller, PageState } from '../core/controller.js';
import { ResourceChoice } from '../resources/ResourceChoice.js';
import { rpc } from '../core/api.js';
function Switch({
  kind,
  state,
  controller,
  sessionId,
  openWorldbook,
}: {
  kind: 'preset' | 'worldbook';
  state: PageState;
  controller: Controller;
  sessionId: string;
  openWorldbook?: (id?: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false),
    [query, setQuery] = useState(''),
    [options, setOptions] = useState<AssetSummary[]>([]),
    [loading, setLoading] = useState(false),
    [error, setError] = useState(''),
    [refresh, setRefresh] = useState(0);
  const current = state.current?.session.id === sessionId ? state.current : null;
  const failure = (reason: unknown) => {
    if (controller.snapshot().current?.session.id !== sessionId) return;
    setError(reason instanceof Error ? reason.message : String(reason));
    controller.notify('资源操作未能完成，可查看原因后重试。', reason);
  };
  useEffect(() => {
    setOpen(false);
    setError('');
  }, [sessionId]);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setError('');
    void Promise.all([rpc('listAssets', { kind }), controller.select(sessionId)])
      .then(([assets]) => {
        if (active) setOptions(assets);
      })
      .catch(error => {
        if (active) failure(error);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, kind, sessionId, controller, refresh]);
  const locked = state.settingsBusy || state.messageBusy || state.running;
  const busy = loading || locked || !current;
  const retry =
    !loading && !locked
      ? () => {
          const latest = controller.snapshot();
          if (latest.settingsBusy || latest.messageBusy || latest.running || !controller.owns(sessionId)) return;
          setError('');
          setRefresh(value => value + 1);
        }
      : undefined;
  const title = kind === 'preset' ? '切换全局预设' : '本局世界书';
  const selectedId = state.bootstrap?.settings.data.defaultPresetId;
  const name = state.bootstrap?.assets.find(asset => asset.id === selectedId)?.name;
  const choose = async (id: string | null) => {
    if (!id || busy) return;
    setError('');
    try {
      const result = await controller.changeGlobalPreset(id);
      if (result) setOpen(false);
    } catch (error) {
      failure(error);
    }
  };
  return (
    <>
      <Button
        className="airp-switch"
        disabled={!current || locked}
        onClick={() => {
          setQuery('');
          setOpen(true);
        }}
        aria-label={title}
        aria-expanded={open}
        title={
          kind === 'worldbook' && current
            ? `本局世界书 · 已关联 ${current.worldbooks.length} 本`
            : `全局预设 · ${name ?? '未选择'}`
        }
      >
        {kind === 'worldbook' ? <IconGlobeOutlineRegular size={16} /> : <IconAgentPresetOutlineRegular size={16} />}
        <span className="airp-switch-full">
          {kind === 'worldbook' ? `本局世界书${current ? ` (${current.worldbooks.length})` : ''}` : `全局预设 · ${name ?? '未选'}`}
        </span>
        <span className="airp-switch-short">{kind === 'worldbook' ? '世界书' : '预设'}</span>
        <IconChevronDownOutlineRegular size={14} />
      </Button>
      {open &&
        (kind === 'worldbook' ? (
          <ResourceChoice
            title={title}
            mode="multi"
            options={options}
            query={query}
            onQueryChange={setQuery}
            busy={busy}
            error={error}
            onClearError={() => setError('')}
            onRetry={retry}
            onClose={() => setOpen(false)}
            values={new Set(current?.session.metadata.worldbookIds ?? [])}
            worldbooks={current?.worldbooks}
            onManage={id => {
              if (busy) return;
              setError('');
              void openWorldbook?.(id)
                .then(() => {
                  if (controller.snapshot().current?.session.id === sessionId) setOpen(false);
                })
                .catch(failure);
            }}
            onToggle={async (id, on) => {
              if (!current || busy) return;
              setError('');
              const ids = current.session.metadata.worldbookIds;
              try {
                await controller.changeSessionResources(sessionId, {
                  worldbookIds: on ? [...new Set([...ids, id])] : ids.filter(value => value !== id),
                });
              } catch (error) {
                failure(error);
              }
            }}
          />
        ) : (
          <ResourceChoice
            title={title}
            mode="single"
            options={options}
            query={query}
            onQueryChange={setQuery}
            busy={busy}
            error={error}
            onClearError={() => setError('')}
            onRetry={retry}
            onClose={() => setOpen(false)}
            value={selectedId ?? null}
            onSelect={choose}
          />
        ))}
    </>
  );
}
export function BlankSessionSwitchers({
  state,
  controller,
  sessionId,
  openWorldbook,
}: {
  state: PageState;
  controller: Controller;
  sessionId: string;
  openWorldbook: (id?: string) => Promise<void>;
}) {
  return (
    <div className="airp-resource-tools">
      <Switch kind="preset" state={state} controller={controller} sessionId={sessionId} />
      <Switch
        kind="worldbook"
        state={state}
        controller={controller}
        sessionId={sessionId}
        openWorldbook={openWorldbook}
      />
    </div>
  );
}

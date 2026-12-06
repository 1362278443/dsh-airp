import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Controller } from './controller.js';
import { rpc } from './api.js';
import { GlobalSettings } from './GlobalSettings.js';
import { LoadingSkeleton } from '../ui/LoadingSkeleton.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { formatUserError, type UserError } from '../ui/error-copy.js';
import type { ImageController } from '../images/image-controller.js';
export function AirpSettings({ controller, imageController, onOpenImageStudio, close }: {
  controller: Controller;
  imageController: ImageController;
  onOpenImageStudio?: () => void;
  close: () => void;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<UserError | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    setError(null);
    void rpc('bootstrap', {}, abort.signal)
      .then(bootstrap => {
        if (!abort.signal.aborted) controller.update({ bootstrap });
      })
      .catch(reason => {
        if (!abort.signal.aborted) setError(formatUserError(reason, '无法加载设置，请重试。'));
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [controller, reload]);

  if (loading)
    return (
      <div data-airp className="airp-settings-page">
        <LoadingSkeleton variant="form" rows={2} label="正在加载设置" />
      </div>
    );
  if (error)
    return (
      <div data-airp className="airp-settings-page">
        <NoticeBar
          tone="error"
          message={error.message}
          detail={error.detail}
          action={{ label: '重新加载', onClick: () => setReload(value => value + 1) }}
        />
      </div>
    );
  if (!state.bootstrap) return null;
  return (
    <GlobalSettings
      state={state}
      controller={controller}
      imageController={imageController}
      onOpenImageStudio={() => {
        close();
        onOpenImageStudio?.();
      }}
      close={close}
      inline
    />
  );
}

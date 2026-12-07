import { useEffect, useState } from 'react';
import {
  Button,
  IconChevronLeftOutlineRegular,
  IconChevronRightOutlineRegular,
  IconEditOutlineRegular,
  IconRefreshOutlineRegular,
  IconSparkleRegular,
  IconTrashOutlineRegular,
  StateDot,
  TextShimmer,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { IllustrationSlot, ImageDisplaySize, ImageJobStatus } from '../../shared/images/index.js';
import { generatedImageUrl, imageSlotKey, useImageState, type ImageController, type ImageSlotTarget } from './image-controller.js';
import { ImageLightbox } from './ImageLightbox.js';
import { PromptEditorModal } from './PromptEditorModal.js';
import { useConfirmDialog } from '../ui/ConfirmModal.js';

export interface ImageSlotCardProps {
  controller: ImageController;
  target: ImageSlotTarget;
  slot: IllustrationSlot;
  displaySize?: ImageDisplaySize;
  immersive?: boolean;
  onSlotChange?: (slot: IllustrationSlot) => void;
  onDeleted?: () => void;
}

function jobLabel(job: ImageJobStatus): string {
  if (job.phase === 'retrying') {
    return `服务繁忙，正在排队重试${job.retry ? `（${job.retry.attempt}/${job.retry.max}）` : ''}`;
  }
  if (job.phase === 'queued' || job.phase === 'queued-remote') {
    return `排队等待生图${job.ahead !== undefined ? ` · 前方还有 ${job.ahead} 张` : ''}`;
  }
  if (job.phase === 'analyzing') return '正在构思画面…';
  if (job.phase === 'saving') return '正在保存图片…';
  return `正在生成${job.percent !== undefined ? ` · ${Math.round(job.percent)}%` : ''}`;
}

export function ImageSlotCard({
  controller,
  target,
  slot: incoming,
  displaySize,
  onSlotChange,
  onDeleted,
}: ImageSlotCardProps) {
  const state = useImageState(controller);
  const [slot, setSlot] = useState(incoming);
  const [deleted, setDeleted] = useState(false);
  const [editor, setEditor] = useState(false);
  const [lightbox, setLightbox] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { confirm, dialog } = useConfirmDialog();
  const slotKey = imageSlotKey(target);

  useEffect(() => {
    setSlot(incoming);
    setDeleted(false);
  }, [incoming]);

  useEffect(() => {
    void controller.refreshRuntime(target.sessionId);
  }, [controller, slotKey, incoming.status]);

  const collapsed = state.collapsedSlots.get(slotKey) ?? state.settings?.ui.autoCollapse ?? false;
  const size = displaySize ?? state.settings?.ui.displaySize ?? 'medium';
  const job = state.jobs.find(
    item =>
      item.sessionId === target.sessionId &&
      item.messageId === target.messageId &&
      item.candidateId === target.candidateId &&
      item.slotId === target.slotId,
  );
  const renders = slot.renders.slice(-8).filter(render => !state.missingRenders.has(render.renderId));
  const current = slot.currentRenderId ? renders.find(render => render.renderId === slot.currentRenderId) : undefined;
  const index = current ? renders.indexOf(current) : -1;
  const isMissing = Boolean(slot.status === 'ready' && !current && slot.currentRenderId && state.missingRenders.has(slot.currentRenderId));
  const statusAttr = isMissing ? 'missing' : slot.status;

  const applySlot = (next: IllustrationSlot) => {
    setSlot(next);
    controller.applySlot(target, next);
    onSlotChange?.(next);
  };

  const action = async (operation: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await operation();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const redraw = () => {
    if (slot.status === 'uncertain') {
      confirm({
        title: '确认重新生成',
        message: '上一次请求连接中断，未能确认是否已经出图。继续生成可能会产生新的请求费用。',
        confirmLabel: '继续生成',
        onConfirm: () => {
          void action(() => controller.generateSlot(target));
        },
      });
    } else {
      void action(() => controller.generateSlot(target));
    }
  };

  const confirmDeleteSlot = () => {
    confirm({
      title: '从本条回复移除配图',
      message: '仅从当前回复中移除这张配图的位置，不会删除作品图库中的原图文件。',
      danger: true,
      confirmLabel: '移除',
      onConfirm: () => {
        void action(async () => {
          await controller.callRpc('image.deleteSlot', target);
          controller.applySlot(target, null);
          setDeleted(true);
          onDeleted?.();
        });
      },
    });
  };

  const page = (offset: number) => {
    const next = renders[index + offset];
    if (next) {
      void action(async () => {
        const saved = await controller.callRpc('image.selectSlotRender', { ...target, renderId: next.renderId });
        applySlot(saved.slot);
      });
    }
  };

  if (deleted) return null;

  const modals = (
    <>
      {editor && (
        <PromptEditorModal
          controller={controller}
          target={target}
          slot={slot}
          backend={state.settings?.activeBackend ?? current?.backend ?? 'nai'}
          onApplied={applySlot}
          onClose={() => setEditor(false)}
        />
      )}
      {lightbox && (
        <ImageLightbox
          controller={controller}
          renderIds={renders.map(render => render.renderId)}
          initialRenderId={current?.renderId}
          slotActions={{
            busy: busy || !!job,
            onRedraw: redraw,
            onEditPrompt: () => setEditor(true),
            onDeleteSlot: confirmDeleteSlot,
          }}
          onSelectRender={renderId => {
            if (renderId !== current?.renderId) {
              void action(async () => {
                const saved = await controller.callRpc('image.selectSlotRender', { ...target, renderId });
                applySlot(saved.slot);
              });
            }
          }}
          onClose={() => setLightbox(false)}
        />
      )}
      {dialog}
    </>
  );

  if (current && collapsed) {
    return (
      <div
        data-airp
        className="airp-img-collapsed"
        data-image-slot={slot.id}
        data-image-status="ready"
        data-airp-swipe-ignore="true"
      >
        <Button
          size="sm"
          variant="outline"
          icon={<IconSparkleRegular size={14} />}
          onClick={() => controller.setCollapsed(slotKey, false)}
        >
          查看配图
        </Button>
        {modals}
      </div>
    );
  }

  if (current) {
    return (
      <figure
        data-airp
        className={`airp-img-figure airp-img-size-${size}`}
        style={current.width && current.height
          ? { width: `min(100%, ${(current.width / current.height) * 75}dvh)` }
          : undefined}
        data-image-slot={slot.id}
        data-image-status="ready"
      >
        <button
          type="button"
          className="airp-img-frame"
          data-airp-swipe-ignore="true"
          aria-label="查看原图"
          onClick={() => setLightbox(true)}
        >
          <img
            key={current.renderId}
            src={generatedImageUrl(current.renderId, 768)}
            width={current.width}
            height={current.height}
            alt="剧情配图"
            loading="lazy"
            onError={() => {
              setError('图片暂时无法加载。');
              void controller.checkRenderMissing(current.renderId);
            }}
          />
        </button>

        {job && (
          <div className="airp-img-live-pill" role="status" data-airp-swipe-ignore="true">
            <StateDot state="ongoing" size={12} />
            <span>{jobLabel(job)}</span>
            <button
              type="button"
              className="airp-img-pill-cancel"
              disabled={busy}
              onClick={() => void action(() => controller.cancelJob(job.key))}
            >
              取消
            </button>
          </div>
        )}

        <div className="airp-img-hover-bar" data-airp-swipe-ignore="true">
          {renders.length > 1 && (
            <div className="airp-img-hover-pager" aria-label="切换图片版本">
              <button
                type="button"
                className="airp-img-hover-icon"
                aria-label="上一版"
                title="上一版"
                disabled={busy || index <= 0}
                onClick={() => page(-1)}
              >
                <IconChevronLeftOutlineRegular size={14} />
              </button>
              <span>
                {index + 1}/{renders.length}
              </span>
              <button
                type="button"
                className="airp-img-hover-icon"
                aria-label="下一版"
                title="下一版"
                disabled={busy || index >= renders.length - 1}
                onClick={() => page(1)}
              >
                <IconChevronRightOutlineRegular size={14} />
              </button>
            </div>
          )}
          <button
            type="button"
            className="airp-img-hover-icon"
            aria-label="重画"
            title="重画"
            disabled={busy || !!job}
            onClick={redraw}
          >
            <IconRefreshOutlineRegular size={14} />
          </button>
          <button
            type="button"
            className="airp-img-hover-icon"
            aria-label="修改画面描述"
            title="修改画面描述"
            disabled={busy || !!job}
            onClick={() => setEditor(true)}
          >
            <IconEditOutlineRegular size={14} />
          </button>
          <button
            type="button"
            className="airp-img-hover-icon"
            aria-label="移除配图"
            title="从本条回复移除"
            disabled={busy || !!job}
            onClick={confirmDeleteSlot}
          >
            <IconTrashOutlineRegular size={14} />
          </button>
        </div>

        {error && (
          <p className="airp-img-inline-error" role="alert">
            {error}
          </p>
        )}
        {modals}
      </figure>
    );
  }

  const isPending = Boolean(job || slot.status === 'pending');
  return (
    <div
      data-airp
      className={`airp-img-status-strip airp-img-size-${size}`}
      data-image-slot={slot.id}
      data-image-status={statusAttr}
      data-tone={isPending ? 'pending' : slot.status === 'uncertain' ? 'warning' : isMissing ? 'muted' : 'error'}
      data-airp-swipe-ignore="true"
    >
      <div className="airp-img-status-main" role={isPending || isMissing ? 'status' : 'alert'}>
        {isPending ? (
          <>
            <StateDot state="ongoing" size={14} />
            <TextShimmer active>{job ? jobLabel(job) : '正在排队生成配图…'}</TextShimmer>
          </>
        ) : isMissing ? (
          <span>原图已从作品图库清理</span>
        ) : slot.status === 'uncertain' ? (
          <>
            <StateDot state="warning" size={8} />
            <span>连接中断，未确认是否已出图；为防重复扣费未自动重试</span>
          </>
        ) : (
          <>
            <StateDot state="error" size={8} />
            <span>{error || slot.error || '配图生成未完成'}</span>
          </>
        )}
      </div>

      <div className="airp-img-status-actions">
        {job ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void action(() => controller.cancelJob(job.key))}>
            取消
          </Button>
        ) : (
          <>
            <Button size="sm" variant="outline" disabled={busy} onClick={redraw}>
              {isMissing ? '生成图片' : '重画'}
            </Button>
            {!isMissing && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditor(true)}>
                修改描述
              </Button>
            )}
            <Button size="sm" variant="ghost" disabled={busy} onClick={confirmDeleteSlot}>
              移除
            </Button>
          </>
        )}
      </div>

      {job?.percent !== undefined && (
        <div className="airp-img-status-track" aria-hidden="true">
          <div className="airp-img-status-fill" style={{ width: `${Math.max(2, Math.min(100, job.percent))}%` }} />
        </div>
      )}
      {modals}
    </div>
  );
}

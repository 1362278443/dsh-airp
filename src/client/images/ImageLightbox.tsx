import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Button,
  IconChevronLeftOutlineRegular,
  IconChevronRightOutlineRegular,
  IconCloseOutlineRegular,
  IconCopyOutlineRegular,
  IconDownloadOutlineRegular,
  IconEditOutlineRegular,
  IconInfoOutlineRegular,
  IconRefreshOutlineRegular,
  IconTrashOutlineRegular,
  StateDot,
  useClipboardCopy,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { GenerationMeta } from '../../shared/images/index.js';
import { generatedImageUrl, useImageState, type ImageController } from './image-controller.js';
import { NoticeBar } from '../ui/NoticeBar.js';

const BACKEND_LABELS: Record<string, string> = {
  nai: 'NovelAI',
  comfyui: 'ComfyUI',
  'openai-images': 'OpenAI 生图',
  gemini: 'Gemini 生图',
};

export interface ImageLightboxSlotActions {
  busy?: boolean;
  onRedraw: () => void;
  onEditPrompt: () => void;
  onDeleteSlot: () => void;
}

export interface ImageLightboxProps {
  controller: ImageController;
  renderIds: string[];
  initialRenderId?: string;
  slotActions?: ImageLightboxSlotActions;
  onSelectRender?: (renderId: string) => void;
  onClose: () => void;
}

export function ImageLightbox({
  controller,
  renderIds,
  initialRenderId,
  slotActions,
  onSelectRender,
  onClose,
}: ImageLightboxProps) {
  const { missingRenders } = useImageState(controller);
  const available = renderIds.filter(id => !missingRenders.has(id));
  const [selected, setSelected] = useState(initialRenderId ?? renderIds[0]);
  const renderId = selected && available.includes(selected) ? selected : available[0];
  const index = renderId ? available.indexOf(renderId) : -1;
  const [drawer, setDrawer] = useState(false);
  const [meta, setMeta] = useState<GenerationMeta | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const recipes = useRef(new Map<string, GenerationMeta>());
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const { copied, onCopy } = useClipboardCopy(meta?.prompt ?? '');

  const navigate = (offset: number) => {
    if (!available.length) return;
    const next = available[(index + offset + available.length) % available.length]!;
    setSelected(next);
    onSelectRender?.(next);
  };

  useEffect(() => {
    restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    return () => {
      restoreRef.current?.focus();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('[role="menu"]')) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input,textarea,select')) return;
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      } else if (event.key === 'ArrowLeft' && available.length > 1) {
        event.preventDefault();
        navigate(-1);
      } else if (event.key === 'ArrowRight' && available.length > 1) {
        event.preventDefault();
        navigate(1);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [renderId, available.join('\0'), onClose]);

  useEffect(() => {
    setMeta(null);
    setError('');
    if (!drawer || !renderId) {
      setLoading(false);
      return;
    }
    const cached = recipes.current.get(renderId);
    if (cached) {
      setMeta(cached);
      setLoading(false);
      return;
    }
    const abort = new AbortController();
    setLoading(true);
    void controller
      .callRpc('image.getRenderMeta', { renderId }, abort.signal)
      .then(result => {
        if (abort.signal.aborted) return;
        recipes.current.set(renderId, result.meta);
        setMeta(result.meta);
      })
      .catch(reason => {
        if (!abort.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [controller, drawer, renderId]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      data-airp
      className="airp-img-viewer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="剧情图片"
      data-airp-swipe-ignore="true"
    >
      <div className="airp-img-viewer-mask" aria-hidden="true" onMouseDown={onClose} />
      <button
        ref={closeRef}
        type="button"
        className="airp-img-viewer-close"
        aria-label="关闭"
        title="关闭（Esc）"
        onClick={onClose}
      >
        <IconCloseOutlineRegular size={18} />
      </button>

      <div className="airp-img-viewer-layout" data-drawer-open={drawer ? 'true' : undefined}>
        <div className="airp-img-viewer-stage" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
          {renderId ? (
            <img
              key={renderId}
              className="airp-img-viewer-img"
              src={generatedImageUrl(renderId)}
              alt="剧情配图"
              onError={() => {
                setError('图片暂时无法加载。');
                void controller.checkRenderMissing(renderId);
              }}
            />
          ) : (
            <div className="airp-img-viewer-empty">原图已从图库清理，可关闭后重新生成。</div>
          )}
        </div>

        {drawer && (
          <aside className="airp-img-viewer-drawer" aria-label="生成信息">
            <div className="airp-img-viewer-drawer-head">
              <h3>生成信息</h3>
              <Button size="sm" variant="ghost" onClick={() => setDrawer(false)}>
                收起
              </Button>
            </div>
            {loading && (
              <div className="airp-editor-footer-status" role="status">
                <StateDot state="ongoing" size={14} />
                <span>正在读取生成信息…</span>
              </div>
            )}
            {error && <NoticeBar tone="error" message={error} />}
            {meta && (
              <div className="airp-img-viewer-meta">
                <dl className="airp-img-meta-grid">
                  <div>
                    <dt>绘图服务</dt>
                    <dd>{BACKEND_LABELS[meta.backend] ?? meta.backend} · {meta.model}</dd>
                  </div>
                  <div>
                    <dt>画面尺寸</dt>
                    <dd>{meta.width} × {meta.height}</dd>
                  </div>
                  {meta.presetName && (
                    <div>
                      <dt>提示词预设</dt>
                      <dd>{meta.presetName}</dd>
                    </div>
                  )}
                  {meta.seed !== undefined && (
                    <div>
                      <dt>Seed</dt>
                      <dd>{meta.seed}</dd>
                    </div>
                  )}
                  {(meta.sampler || meta.scheduler || meta.steps !== undefined || meta.cfg !== undefined) && (
                    <div>
                      <dt>采样设置</dt>
                      <dd>
                        {[
                          meta.sampler,
                          meta.scheduler,
                          meta.steps !== undefined ? `Steps ${meta.steps}` : '',
                          meta.cfg !== undefined ? `CFG ${meta.cfg}` : '',
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt>生成时间</dt>
                    <dd>{new Date(meta.createdAt).toLocaleString()}</dd>
                  </div>
                </dl>

                <div className="airp-img-meta-section">
                  <div className="airp-img-meta-section-head">
                    <span>正面提示词（Positive）</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<IconCopyOutlineRegular size={14} />}
                      onClick={onCopy}
                    >
                      {copied ? '已复制' : '复制'}
                    </Button>
                  </div>
                  <pre className="airp-img-meta-code">{meta.prompt}</pre>
                </div>

                {meta.negative && (
                  <div className="airp-img-meta-section">
                    <div className="airp-img-meta-section-head">
                      <span>负面提示词（Negative）</span>
                    </div>
                    <pre className="airp-img-meta-code">{meta.negative}</pre>
                  </div>
                )}
              </div>
            )}
          </aside>
        )}
      </div>

      {!drawer && error && (
        <div className="airp-img-viewer-error" role="alert">
          {error}
        </div>
      )}

      <div className="airp-img-viewer-bar">
        {available.length > 1 && (
          <div className="airp-img-viewer-group">
            <button
              type="button"
              className="airp-img-viewer-btn"
              aria-label="上一张"
              title="上一张"
              onClick={() => navigate(-1)}
            >
              <IconChevronLeftOutlineRegular size={16} />
            </button>
            <span className="airp-img-viewer-counter" aria-live="polite">
              {index + 1} / {available.length}
            </span>
            <button
              type="button"
              className="airp-img-viewer-btn"
              aria-label="下一张"
              title="下一张"
              onClick={() => navigate(1)}
            >
              <IconChevronRightOutlineRegular size={16} />
            </button>
          </div>
        )}

        <div className="airp-img-viewer-group">
          <button
            type="button"
            className="airp-img-viewer-btn"
            aria-expanded={drawer}
            onClick={() => setDrawer(value => !value)}
          >
            <IconInfoOutlineRegular size={15} />
            <span>生成信息</span>
          </button>
          {renderId && (
            <a className="airp-img-viewer-btn" href={generatedImageUrl(renderId)} download>
              <IconDownloadOutlineRegular size={15} />
              <span>下载原图</span>
            </a>
          )}
          {slotActions && (
            <>
              <button
                type="button"
                className="airp-img-viewer-btn"
                disabled={slotActions.busy}
                onClick={() => {
                  onClose();
                  slotActions.onRedraw();
                }}
              >
                <IconRefreshOutlineRegular size={15} />
                <span>重画</span>
              </button>
              <button
                type="button"
                className="airp-img-viewer-btn"
                disabled={slotActions.busy}
                onClick={() => {
                  onClose();
                  slotActions.onEditPrompt();
                }}
              >
                <IconEditOutlineRegular size={15} />
                <span>修改描述</span>
              </button>
              <button
                type="button"
                className="airp-img-viewer-btn is-danger"
                disabled={slotActions.busy}
                onClick={() => {
                  onClose();
                  slotActions.onDeleteSlot();
                }}
              >
                <IconTrashOutlineRegular size={15} />
                <span>移除配图</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

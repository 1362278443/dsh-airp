import { useEffect, useMemo, useState } from 'react';
import {
  Button,
  Checkbox,
  IconChecklistOutlineRegular,
  IconTrashOutlineRegular,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client';
import type { GalleryRenderRecord } from '../../shared/images/index.js';
import { generatedImageUrl, useImageState, type ImageController } from './image-controller.js';
import { ImageLightbox } from './ImageLightbox.js';
import { useConfirmDialog } from '../ui/ConfirmModal.js';
import { PageEmpty, PageHeader, PageSearch, PageShell, PageToolbar } from '../ui/PageLayout.js';
import { SelectMenu } from '../ui/SelectMenu.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { LoadingSkeleton } from '../ui/LoadingSkeleton.js';

export const galleryId = 'dsh-airp:images' as MainPanelId;

export interface ImageGalleryPageProps {
  controller: ImageController;
  sessionId?: string;
  characterId?: string;
  embedded?: boolean;
}

export function ImageGalleryPage({
  controller,
  sessionId,
  characterId,
  embedded = false,
}: ImageGalleryPageProps) {
  const { missingRenders, jobs } = useImageState(controller);
  const activeJobs = jobs.map(job => job.key).join('\0');
  const [renders, setRenders] = useState<GalleryRenderRecord[]>([]);
  const [search, setSearch] = useState('');
  const [filterChar, setFilterChar] = useState('');
  const [managing, setManaging] = useState(false);
  const [selected, setSelected] = useState(new Set<string>());
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { confirm, dialog } = useConfirmDialog();

  useEffect(() => {
    void controller.refreshRuntime();
  }, [controller]);

  useEffect(() => {
    const abort = new AbortController();
    setBusy(true);
    setError('');
    setSelected(new Set());
    setLightbox(null);
    void controller
      .callRpc('image.listGallery', { sessionId, characterId }, abort.signal)
      .then(result => {
        if (!abort.signal.aborted) setRenders(result.renders);
      })
      .catch(reason => {
        if (!abort.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (!abort.signal.aborted) setBusy(false);
      });
    return () => abort.abort();
  }, [controller, sessionId, characterId, activeJobs]);

  const characterChoices = useMemo(() => {
    const map = new Map<string, string>();
    for (const render of renders) {
      if (!missingRenders.has(render.renderId)) {
        map.set(render.characterId, render.characterName || '未绑定角色');
      }
    }
    return [...map.entries()];
  }, [renders, missingRenders]);

  const visible = useMemo(() => {
    const query = search.trim().toLowerCase();
    return renders.filter(
      render =>
        !missingRenders.has(render.renderId) &&
        (!filterChar || render.characterId === filterChar) &&
        (!query ||
          [render.characterName, render.meta.prompt, render.meta.model, render.meta.presetName ?? ''].some(value =>
            value.toLowerCase().includes(query),
          )),
    );
  }, [renders, missingRenders, filterChar, search]);

  const groups = useMemo(() => {
    const result = new Map<string, { name: string; renders: GalleryRenderRecord[] }>();
    for (const render of visible) {
      let group = result.get(render.characterId);
      if (!group) {
        group = { name: render.characterName, renders: [] };
        result.set(render.characterId, group);
      }
      group.renders.push(render);
    }
    return result;
  }, [visible]);

  const toggleSelect = (id: string, checked?: boolean) => {
    setSelected(previous => {
      const next = new Set(previous);
      const shouldSelect = checked ?? !next.has(id);
      if (shouldSelect) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const deleteSelected = async () => {
    setBusy(true);
    setError('');
    try {
      const result = await controller.callRpc('image.deleteGalleryRenders', { renderIds: [...selected] });
      const deleted = new Set(result.deleted);
      for (const id of deleted) controller.markRenderMissing(id);
      setRenders(previous => previous.filter(render => !deleted.has(render.renderId)));
      setSelected(previous => new Set([...previous].filter(id => !deleted.has(id))));
      if (renders.length - deleted.size <= 0) setManaging(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const body = (
    <div data-airp className="airp-studio-stack" data-gallery-id={galleryId} data-airp-swipe-ignore="true">
      <PageToolbar
        search={
          <PageSearch
            label="搜索图库"
            placeholder="搜索角色、画面描述或模型"
            value={search}
            onChange={setSearch}
          />
        }
        actions={
          <>
            {!characterId && characterChoices.length > 1 && (
              <SelectMenu
                ariaLabel="按角色筛选"
                size="sm"
                value={filterChar}
                options={[
                  { value: '', label: '全部角色' },
                  ...characterChoices.map(([id, name]) => ({ value: id, label: name })),
                ]}
                onChange={setFilterChar}
              />
            )}
            <Button
              size="sm"
              variant={managing ? 'primary' : 'outline'}
              disabled={busy || (visible.length === 0 && !managing)}
              icon={<IconChecklistOutlineRegular size={14} />}
              onClick={() => {
                setManaging(prev => !prev);
                setSelected(new Set());
              }}
            >
              {managing ? '退出管理' : '批量管理'}
            </Button>
          </>
        }
      />

      {managing && (
        <div className="airp-selection-bar">
          <span>已选择 {selected.size} 张图片</span>
          <div className="airp-studio-toolbar-btns airp-studio-ml-auto">
            <Button
              size="sm"
              variant="ghost"
              disabled={busy || !visible.length}
              onClick={() => setSelected(new Set(visible.map(render => render.renderId)))}
            >
              全选筛选结果
            </Button>
            <Button size="sm" variant="ghost" disabled={busy || !selected.size} onClick={() => setSelected(new Set())}>
              取消选择
            </Button>
            <Button
              size="sm"
              variant="primary"
              className="airp-danger-action"
              disabled={busy || !selected.size}
              icon={<IconTrashOutlineRegular size={14} />}
              onClick={() =>
                confirm({
                  title: '永久删除图片文件',
                  message: `将从磁盘永久清理已选的 ${selected.size} 张原图；聊天中引用这些图片的位置会收起并可重新生成。此操作不可撤销。`,
                  danger: true,
                  confirmLabel: '永久删除',
                  onConfirm: () => {
                    void deleteSelected();
                  },
                })
              }
            >
              永久删除（{selected.size}）
            </Button>
          </div>
        </div>
      )}

      {error && <NoticeBar tone="error" message={error} onDismiss={() => setError('')} />}

      {busy && renders.length === 0 ? (
        <LoadingSkeleton variant="form" rows={3} label="正在读取作品图库" />
      ) : visible.length === 0 ? (
        <PageEmpty
          title={renders.length === 0 ? '作品图库还是空的' : '没有符合筛选条件的图片'}
          description={
            renders.length === 0
              ? '聊天中生成的剧情配图会自动保存在这里，统一只占一份磁盘空间。'
              : '换个关键词或切换角色筛选试试。'
          }
        />
      ) : (
        [...groups].map(([id, group]) => (
          <section key={id} className="airp-studio-gallery-group">
            <div className="airp-studio-gallery-head">
              <h3>{group.name || '未绑定角色'}</h3>
              <Tag tone="neutral">{group.renders.length} 张</Tag>
            </div>
            <div className="airp-studio-media-grid">
              {group.renders.map(render => {
                const isSelected = selected.has(render.renderId);
                return (
                  <article
                    key={render.renderId}
                    className="airp-studio-media-card airp-studio-gallery-card"
                    data-selected={isSelected ? 'true' : undefined}
                  >
                    <button
                      type="button"
                      className="airp-studio-media-thumb"
                      aria-label={managing ? `选择 ${render.characterName}` : '查看原图与生成信息'}
                      onClick={() => {
                        if (managing) toggleSelect(render.renderId);
                        else setLightbox(render.renderId);
                      }}
                    >
                      <img
                        src={generatedImageUrl(render.renderId, 384)}
                        alt="剧情配图"
                        loading="lazy"
                        onError={() => {
                          setError('图片暂时无法加载。');
                          void controller.checkRenderMissing(render.renderId);
                        }}
                      />
                    </button>

                    {managing && (
                      <div className="airp-studio-gallery-check">
                        <Checkbox
                          label="选择"
                          title={`${render.characterName} ${new Date(render.createdAt).toLocaleString()}`}
                          checked={isSelected}
                          disabled={busy}
                          onChange={checked => toggleSelect(render.renderId, checked)}
                        />
                      </div>
                    )}

                    <div className="airp-studio-gallery-meta">
                      <span>{new Date(render.createdAt).toLocaleDateString()}</span>
                      <span>{render.meta.model}</span>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        ))
      )}

      {lightbox && (
        <ImageLightbox
          controller={controller}
          renderIds={visible.map(render => render.renderId)}
          initialRenderId={lightbox}
          onClose={() => setLightbox(null)}
        />
      )}
      {dialog}
    </div>
  );

  if (embedded) return body;

  return (
    <PageShell className="airp-image-studio">
      <PageHeader
        title={sessionId ? '本局配图图库' : '作品图库'}
        description="浏览聊天生成的所有配图原图，或批量清理不再需要的磁盘文件。"
      />
      <div className="airp-page-body">{body}</div>
    </PageShell>
  );
}

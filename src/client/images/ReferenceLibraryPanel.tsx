import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Button,
  IconSparkleRegular,
  IconTrashOutlineRegular,
  IconUploadOutlineRegular,
  ImageLightbox as DshImageLightbox,
  Input,
  Modal,
  StateDot,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type {
  GlobalCharacterAppearanceEntry,
  CharacterAppearanceFields,
  ReferenceImageEntry,
} from '../../shared/images/index.js';
import { imageAssetUrl, type ImageController } from './image-controller.js';
import { AppearanceEditorModal } from './AppearancePanel.js';
import { useConfirmDialog } from '../ui/ConfirmModal.js';
import { PageEmpty, PageSearch, PageToolbar } from '../ui/PageLayout.js';
import { SelectMenu } from '../ui/SelectMenu.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { LoadingSkeleton } from '../ui/LoadingSkeleton.js';

export interface ReferenceLibraryPanelProps {
  controller: ImageController;
  onExtracted?: (fields: CharacterAppearanceFields, reference: ReferenceImageEntry) => void;
}

export function ReferenceLibraryPanel({ controller, onExtracted }: ReferenceLibraryPanelProps) {
  const [references, setReferences] = useState<ReferenceImageEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [group, setGroup] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [missing, setMissing] = useState(new Set<string>());
  const [previewRef, setPreviewRef] = useState<ReferenceImageEntry | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadPreviewUrl, setUploadPreviewUrl] = useState('');
  const [uploadName, setUploadName] = useState('');
  const [uploadGroup, setUploadGroup] = useState('');
  const [uploadTags, setUploadTags] = useState('');
  const [profileDraft, setProfileDraft] = useState<GlobalCharacterAppearanceEntry | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const nameId = useId();
  const groupId = useId();
  const tagsId = useId();
  const { confirm, dialog } = useConfirmDialog();

  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    void controller
      .callRpc('image.listReferences', {}, abort.signal)
      .then(result => {
        if (!abort.signal.aborted) setReferences(result.references);
      })
      .catch(reason => {
        if (!abort.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [controller]);

  useEffect(() => {
    if (!uploadFile) {
      setUploadPreviewUrl('');
      return;
    }
    const url = URL.createObjectURL(uploadFile);
    setUploadPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [uploadFile]);

  const groups = useMemo(
    () => [...new Set(references.map(item => item.group).filter((item): item is string => Boolean(item)))],
    [references],
  );

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return references.filter(reference => {
      if (group && reference.group !== group) return false;
      if (!query) return true;
      return (
        reference.name.toLowerCase().includes(query) ||
        (reference.group ?? '').toLowerCase().includes(query) ||
        reference.tags.some(tag => tag.toLowerCase().includes(query))
      );
    });
  }, [references, group, search]);

  const runAction = async (operation: () => Promise<void>) => {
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

  const openUploadDialog = () => {
    setUploadFile(null);
    setUploadName('');
    setUploadGroup('');
    setUploadTags('');
    setUploadOpen(true);
  };

  const submitUpload = async () => {
    if (!uploadFile) return;
    await runAction(async () => {
      const parsedTags = uploadTags
        .split(/[,，]/)
        .map(value => value.trim())
        .filter(Boolean);
      const query = new URLSearchParams({
        kind: 'reference',
        name: uploadName.trim() || uploadFile.name.replace(/\.[^.]+$/, ''),
        group: uploadGroup.trim(),
        tags: JSON.stringify(parsedTags),
      });
      const response = await fetch(`/api/airp/image-upload?${query}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': uploadFile.type || 'application/octet-stream' },
        body: uploadFile,
      });
      if (!response.ok) throw new Error(`上传失败（HTTP ${response.status}）`);
      const result = await controller.callRpc('image.listReferences', {});
      setReferences(result.references);
      setUploadOpen(false);
    });
  };

  return (
    <div data-airp className="airp-studio-stack" data-airp-swipe-ignore="true">
      <PageToolbar
        search={
          <PageSearch
            label="搜索参考图"
            placeholder="搜索参考图名称、分组或标签"
            value={search}
            onChange={setSearch}
          />
        }
        actions={
          <>
            {groups.length > 0 && (
              <SelectMenu
                ariaLabel="分组筛选"
                size="sm"
                value={group}
                options={[
                  { value: '', label: '全部分组' },
                  ...groups.map(value => ({ value, label: value })),
                ]}
                onChange={setGroup}
              />
            )}
            <Button
              size="sm"
              variant="primary"
              disabled={busy}
              icon={<IconUploadOutlineRegular size={14} />}
              onClick={openUploadDialog}
            >
              上传参考图
            </Button>
          </>
        }
      />

      {error && <NoticeBar tone="error" message={error} onDismiss={() => setError('')} />}

      {loading ? (
        <LoadingSkeleton variant="form" rows={3} label="正在加载参考图库" />
      ) : filtered.length === 0 ? (
        <PageEmpty
          title={references.length === 0 ? '还没有上传参考图' : '没有匹配的参考图'}
          description="上传角色立绘、人设图或服装设定后，可绑定给角色形象作为垫图，也能一键提取文字外貌描述。"
          actions={
            references.length === 0 ? (
              <Button variant="primary" icon={<IconUploadOutlineRegular size={14} />} onClick={openUploadDialog}>
                上传第一张参考图
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="airp-studio-media-grid">
          {filtered.map(reference => {
            const isMissing = missing.has(reference.id);
            return (
              <article key={reference.id} className="airp-studio-media-card">
                {isMissing ? (
                  <div className="airp-studio-media-missing">参考图文件不可用</div>
                ) : (
                  <button
                    type="button"
                    className="airp-studio-media-thumb"
                    aria-label={`查看 ${reference.name}`}
                    onClick={() => setPreviewRef(reference)}
                  >
                    <img
                      loading="lazy"
                      src={imageAssetUrl('reference', reference.id)}
                      alt={reference.name}
                      onError={() => {
                        void fetch(imageAssetUrl('reference', reference.id), {
                          method: 'HEAD',
                          credentials: 'same-origin',
                        })
                          .then(response => {
                            if (response.status === 404) setMissing(prev => new Set(prev).add(reference.id));
                            else setError('参考图暂时无法加载。');
                          })
                          .catch(reason => setError(reason instanceof Error ? reason.message : String(reason)));
                      }}
                    />
                  </button>
                )}

                <div className="airp-studio-media-body">
                  <strong className="airp-studio-media-title">{reference.name}</strong>
                  {(reference.group || reference.tags.length > 0) && (
                    <div className="airp-studio-tag-row">
                      {reference.group && <Tag tone="info">{reference.group}</Tag>}
                      {reference.tags.map(tag => (
                        <Tag key={tag} tone="neutral">
                          {tag}
                        </Tag>
                      ))}
                    </div>
                  )}
                  <div className="airp-studio-media-actions">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || isMissing}
                      icon={<IconSparkleRegular size={14} />}
                      onClick={() =>
                        void runAction(async () => {
                          const result = await controller.callRpc('image.extractAppearanceFromReference', {
                            referenceId: reference.id,
                            name: reference.name,
                          });
                          if (onExtracted) {
                            onExtracted(result.fields, reference);
                          } else {
                            setProfileDraft({
                              name: reference.name,
                              fields: result.fields,
                              referenceImageIds: [reference.id],
                              scope: 'global',
                              enabled: controller.snapshot().settings?.globalAppearances[reference.name]?.enabled ?? true,
                              locked: true,
                              updatedAt: Date.now(),
                            });
                          }
                        })
                      }
                    >
                      提取外观
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`删除 ${reference.name}`}
                      title="删除参考图"
                      disabled={busy}
                      icon={<IconTrashOutlineRegular size={14} />}
                      onClick={() =>
                        confirm({
                          title: '删除参考图',
                          message: `删除「${reference.name}」后，绑定该参考图的角色将不再传入这张图片。`,
                          danger: true,
                          confirmLabel: '删除',
                          onConfirm: () => {
                            void runAction(async () => {
                              await controller.callRpc('image.deleteReference', { id: reference.id });
                              setReferences(prev => prev.filter(item => item.id !== reference.id));
                            });
                          },
                        })
                      }
                    />
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {uploadOpen && (
        <Modal
          open
          title="上传参考图"
          description="支持 PNG、JPEG、WebP 与 GIF 图片，上传后可在所有会话和角色形象中复用。"
          closeLabel="关闭"
          onClose={() => {
            if (!busy) setUploadOpen(false);
          }}
          className="airp-modal airp-modal-md"
          contentClassName="airp-modal-content"
          footer={
            <div className="airp-editor-footer">
              <span className="airp-editor-footer-status" role="status">
                {busy && (
                  <>
                    <StateDot state="ongoing" size={14} />
                    <span>正在上传…</span>
                  </>
                )}
              </span>
              <div className="airp-editor-footer-actions">
                <Button variant="ghost" disabled={busy} onClick={() => setUploadOpen(false)}>
                  取消
                </Button>
                <Button variant="primary" disabled={busy || !uploadFile} onClick={() => void submitUpload()}>
                  开始上传
                </Button>
              </div>
            </div>
          }
        >
          <div className="airp-studio-stack">
            <input
              ref={fileInputRef}
              type="file"
              className="airp-visually-hidden"
              accept="image/png,image/jpeg,image/webp,image/gif"
              onChange={event => {
                const file = event.target.files?.[0] ?? null;
                event.target.value = '';
                if (file) {
                  setUploadFile(file);
                  if (!uploadName.trim()) setUploadName(file.name.replace(/\.[^.]+$/, ''));
                }
              }}
            />

            <button
              type="button"
              className="airp-studio-dropzone"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
            >
              {uploadPreviewUrl ? (
                <div className="airp-studio-dropzone-preview">
                  <img src={uploadPreviewUrl} alt="待上传预览" />
                  <span>{uploadFile?.name}（点击更换图片）</span>
                </div>
              ) : (
                <>
                  <IconUploadOutlineRegular size={22} />
                  <strong>点击选择参考图片</strong>
                  <span>支持立绘、头像或服装设定图</span>
                </>
              )}
            </button>

            <div className="airp-resource-fields">
              <div className="airp-studio-field">
                <label className="airp-studio-label" htmlFor={nameId}>
                  参考图名称
                </label>
                <Input
                  id={nameId}
                  className="airp-studio-input"
                  value={uploadName}
                  disabled={busy}
                  placeholder="例如：爱丽丝·常服立绘"
                  onChange={event => setUploadName(event.target.value)}
                />
              </div>
              <div className="airp-studio-field">
                <label className="airp-studio-label" htmlFor={groupId}>
                  所属分组（可选）
                </label>
                <Input
                  id={groupId}
                  className="airp-studio-input"
                  value={uploadGroup}
                  disabled={busy}
                  placeholder="例如：主角团、现代篇"
                  onChange={event => setUploadGroup(event.target.value)}
                />
              </div>
            </div>

            <div className="airp-studio-field">
              <label className="airp-studio-label" htmlFor={tagsId}>
                标签（可选，用逗号分隔）
              </label>
              <Input
                id={tagsId}
                className="airp-studio-input"
                value={uploadTags}
                disabled={busy}
                placeholder="例如：校服, 半身, 正面"
                onChange={event => setUploadTags(event.target.value)}
              />
            </div>
          </div>
        </Modal>
      )}

      {previewRef && (
        <DshImageLightbox
          src={imageAssetUrl('reference', previewRef.id)}
          alt={previewRef.name}
          labels={{ dialog: previewRef.name, close: '关闭' }}
          onClose={() => setPreviewRef(null)}
        />
      )}

      {profileDraft && (
        <AppearanceEditorModal
          controller={controller}
          initial={profileDraft}
          isEditingExisting={Boolean(controller.snapshot().settings?.globalAppearances[profileDraft.name])}
          references={references}
          onSaved={() => controller.loadSettings()}
          onClose={() => setProfileDraft(null)}
        />
      )}

      {dialog}
    </div>
  );
}

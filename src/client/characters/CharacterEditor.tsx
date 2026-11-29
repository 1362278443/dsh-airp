import { useCallback, useEffect, useRef, useState, type SetStateAction } from 'react';
import { Button, Checkbox, IconCloseOutlineRegular, Input, Modal, Pill } from '@deepseek-ai/dsh-client-ui-primitives';
import type { Asset, AssetData, AssetSummary, JsonObject, JsonValue } from '../../shared/core/model.js';
import type { CharacterVariablePreview } from '../../shared/core/protocol.js';
import { rpc } from '../core/api.js';
import { saveCover, toPng } from './cover.js';
import { BindingEditor } from './BindingEditor.js';
import { object, prepareCharacterDraft, rebaseCharacterDraft } from '../resources/resource-edit.js';
import { CharacterOpenings, CharacterVariables } from '../variables/CharacterVariables.js';
import type { SessionEditState } from '../session/session-form-state.js';
import { CharacterStatusBarEditor } from './CharacterStatusBarEditor.js';
import { useCharacterVariablePreview } from '../variables/character-variable-preview.js';
import { CharacterVariableSource } from './CharacterVariableSource.js';
import { SelectMenu, type SelectOption } from '../ui/SelectMenu.js';
import { HelpTip } from '../ui/HelpTip.js';
import { Collapsible } from '../ui/Collapsible.js';
import { LoadingSkeleton } from '../ui/LoadingSkeleton.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { EditorFooter, useDirtyGuard, type SaveStatus } from '../ui/EditorFooter.js';
import { formatUserError, type UserError } from '../ui/error-copy.js';

interface FieldSpec {
  key: string;
  label: string;
  hint?: string;
  rows?: number;
}
interface SectionSpec {
  id: string;
  label: string;
  fields: FieldSpec[];
}

const sections: SectionSpec[] = [
  {
    id: 'profile',
    label: '基本信息',
    fields: [
      { key: 'name', label: '角色名' },
      { key: 'description', label: '角色描述', rows: 6 },
      { key: 'personality', label: '性格', rows: 4 },
      { key: 'scenario', label: '场景', rows: 3 },
    ],
  },
  {
    id: 'examples',
    label: '对话示例',
    fields: [{ key: 'mes_example', label: '示例对话', hint: '多段示例用 <START> 分隔', rows: 12 }],
  },
  {
    id: 'prompt',
    label: '提示词',
    fields: [
      { key: 'system_prompt', label: '系统提示词', hint: '覆盖预设主提示词', rows: 6 },
      { key: 'post_history_instructions', label: '历史后指令', hint: '插入对话历史之后', rows: 6 },
    ],
  },
];

const navigation = [
  {
    label: '角色内容',
    items: [
      { id: 'profile', label: '基本信息' },
      { id: 'greeting', label: '开场白' },
      { id: 'examples', label: '对话示例' },
      { id: 'prompt', label: '提示词' },
    ],
  },
  {
    label: '剧情配置',
    items: [
      { id: 'variables', label: '变量' },
      { id: 'worldbook', label: '世界书' },
      { id: 'statusBar', label: '状态栏' },
      { id: 'details', label: '更多' },
    ],
  },
];

const detailFields: FieldSpec[] = [
  { key: 'creator', label: '作者', hint: '记录这张卡是谁写的。' },
  { key: 'character_version', label: '版本', hint: '自由填写的版本号。' },
];

const ROLE_OPTIONS: readonly SelectOption[] = [
  { value: 'system', label: '系统' },
  { value: 'user', label: '用户' },
  { value: 'assistant', label: '角色' },
];

/** Read the character object from either the V2/V3 `data` envelope or a bare card. */
function cardOf(data: AssetData): { card: JsonObject; nested: boolean } {
  const inner = data.data.data;
  if (inner && typeof inner === 'object' && !Array.isArray(inner)) return { card: inner, nested: true };
  return { card: data.data, nested: false };
}

const list = (value: JsonValue | undefined): JsonValue[] => (Array.isArray(value) ? value : []);

function createDraft(asset: Asset | null): AssetData {
  const draft: AssetData = asset
    ? structuredClone({ data: asset.data, bindings: asset.bindings })
    : {
        data: {
          spec: 'chara_card_v2',
          spec_version: '2.0',
          data: {
            name: '',
            description: '',
            personality: '',
            scenario: '',
            first_mes: '',
            mes_example: '',
            system_prompt: '',
            post_history_instructions: '',
            alternate_greetings: [],
            tags: [],
            creator: '',
            character_version: '',
            extensions: {},
          },
        },
        bindings: {
          primaryWorldbookId: null,
          auxiliaryWorldbookIds: [],
          personaWorldbookId: null,
          selectedOrder: null,
          unresolved: [],
        },
      };
  try {
    draft.data = prepareCharacterDraft(draft.data);
  } catch {
    /* Supplied invalid associations remain visible to save validation. */
  }
  return draft;
}

type CharacterEditorProps = (
  | { asset: Asset | null; character?: never }
  | { asset?: never; character: Pick<AssetSummary, 'id' | 'name'> }
) & { close: () => void; saved: () => Promise<void> };

export function CharacterEditor({ asset, character, close, saved }: CharacterEditorProps) {
  const [currentAsset, setCurrentAsset] = useState<Asset | null>(asset ?? null);
  const [data, setDataState] = useState(() => createDraft(asset ?? null));
  const [loadError, setLoadError] = useState<UserError | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const characterId = character?.id;
  const ready = !characterId || currentAsset !== null;
  const [section, setSection] = useState('profile');
  const [variablesVisited, setVariablesVisited] = useState(false);
  const [source, setSource] = useState<CharacterVariablePreview['sources'][number]>();
  const [error, setError] = useState<UserError | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [editState, setEditState] = useState<SessionEditState>({ dirty: false, busy: false });
  const [variableEditState, setVariableEditState] = useState<SessionEditState>({ dirty: false, busy: false });
  const [cover, setCoverState] = useState<{ png: Uint8Array | null } | null>(null);
  const latestData = useRef(data),
    dataVersion = useRef(0),
    savedDataVersion = useRef(0),
    coverVersion = useRef(0),
    savedCoverVersion = useRef(0);
  useEffect(() => {
    if (!characterId || ready) return;
    const request = new AbortController();
    void rpc('getAsset', { kind: 'character', id: characterId }, request.signal)
      .then(loaded => {
        if (request.signal.aborted) return;
        latestData.current = createDraft(loaded);
        setDataState(latestData.current);
        setCurrentAsset(loaded);
      })
      .catch(reason => {
        if (!request.signal.aborted) setLoadError(formatUserError(reason, '无法读取角色，请重试。'));
      });
    return () => request.abort();
  }, [characterId, loadAttempt, ready]);
  const setData = useCallback((next: SetStateAction<AssetData>) => {
    const previous = latestData.current,
      value = typeof next === 'function' ? next(previous) : next;
    if (value !== previous) dataVersion.current++;
    latestData.current = value;
    setSavedNotice(false);
    setDataState(value);
  }, []);
  const changeCard = useCallback((next: JsonObject) => setData(old => ({ ...old, data: next })), [setData]);
  const setCover = useCallback((next: { png: Uint8Array | null } | null) => {
    coverVersion.current++;
    setSavedNotice(false);
    setCoverState(next);
  }, []);
  const card = cardOf(data).card;
  const name = String(card.name ?? '');
  const extensions = object(card.extensions);
  const tags = list(card.tags).map(String);
  function patch(update: JsonObject) {
    setData(old => {
      const { card: current, nested } = cardOf(old);
      const next = { ...current, ...update };
      return { ...old, data: nested ? { ...old.data, data: next } : next };
    });
  }
  function patchExtensions(update: JsonObject) {
    setData(old => {
      const { card: current, nested } = cardOf(old);
      const currentExtensions = object(current.extensions);
      const next = { ...current, extensions: { ...currentExtensions, ...update } };
      return { ...old, data: nested ? { ...old.data, data: next } : next };
    });
  }
  const previewState = useCharacterVariablePreview(
    { ...(currentAsset ? { id: currentAsset.id } : {}), name, data },
    variablesVisited,
  );
  async function save() {
    const submitted = latestData.current,
      submittedName = String(cardOf(submitted).card.name ?? '').trim(),
      submittedCover = cover;
    const submittedDataVersion = dataVersion.current,
      submittedCoverVersion = coverVersion.current;
    if (!submittedName) {
      setError({ message: '请先填写角色名，它同时是角色库里的名字。' });
      setSection('profile');
      return;
    }
    setSaving(true);
    setError(null);
    setSavedNotice(false);
    const accept = (written: Asset) => {
      const next = rebaseCharacterDraft(submitted, latestData.current, {
        data: written.data,
        bindings: written.bindings,
      });
      latestData.current = next;
      setDataState(next);
      setCurrentAsset(written);
    };
    try {
      // Save the card first: a brand-new character has no id to attach a cover to.
      let written = await rpc('saveAsset', {
        kind: 'character',
        name: submittedName,
        data: submitted,
        ...(currentAsset
          ? {
              id: currentAsset.id,
              expectedRevision: currentAsset.revision,
              expectedContentHash: currentAsset.contentHash,
            }
          : {}),
      });
      accept(written);
      savedDataVersion.current = submittedDataVersion;
      if (submittedCover) {
        written = await saveCover(written.id, written.revision, written.contentHash, submittedCover.png);
        accept(written);
        savedCoverVersion.current = submittedCoverVersion;
        setCoverState(current => (current === submittedCover ? null : current));
      } else {
        savedCoverVersion.current = submittedCoverVersion;
      }
      await saved();
      setSavedNotice(
        dataVersion.current === savedDataVersion.current && coverVersion.current === savedCoverVersion.current,
      );
    } catch (reason) {
      setError(formatUserError(reason, '无法保存角色，请重试。'));
    } finally {
      setSaving(false);
    }
  }
  const treeDirty = editState.dirty || variableEditState.dirty;
  const treeBusy = editState.busy || variableEditState.busy;
  const dirty =
    dataVersion.current > savedDataVersion.current ||
    coverVersion.current > savedCoverVersion.current ||
    treeDirty;
  const canSave = dirty && !treeDirty && !treeBusy;
  const saveStatus: SaveStatus = saving ? 'saving' : dirty ? 'dirty' : savedNotice ? 'saved' : 'idle';
  const { guard, dialog: confirmDialog } = useDirtyGuard(dirty, saving);
  const dismiss = () => guard(close);
  const current = sections.find(item => item.id === section);
  const panelTitle = currentAsset ? `编辑「${name.trim() || currentAsset.name}」`
    : character ? `编辑「${character.name}」` : '新建角色';
  return (
    <>
      <Modal
        open
        title={panelTitle}
        closeLabel="关闭"
        onClose={dismiss}
        className="airp-modal airp-editor airp-editor-panel"
        contentClassName="airp-modal-content airp-character-editor-content"
        backdropBlur={false}
        footer={ready ? (
          <EditorFooter
            status={saveStatus}
            canSave={canSave}
            onCancel={dismiss}
            onSave={() => void save()}
            extra={treeDirty ? <span className="airp-editor-status">请先完成当前行编辑</span> : undefined}
          />
        ) : undefined}
      >
      {!ready ? (
        <div className="airp-editor-fields">
          {loadError ? (
            <NoticeBar
              tone="error"
              {...loadError}
              action={{ label: '重试', onClick: () => {
                setLoadError(null);
                setLoadAttempt(attempt => attempt + 1);
              } }}
            />
          ) : <LoadingSkeleton variant="form" rows={4} label="正在读取角色内容" />}
        </div>
      ) : (
      <div className="airp-editor-body">
        <nav className="airp-editor-nav" aria-label="编辑分区">
          <div className="airp-editor-navlist">
            {navigation.map(group => (
              <div className="airp-editor-navgroup" key={group.label}>
                <span className="airp-editor-navlabel">{group.label}</span>
                {group.items.map(item => (
                  <button
                    type="button"
                    key={item.id}
                    className="airp-editor-navitem"
                    aria-current={item.id === section}
                    onClick={() => {
                      if (item.id === 'variables') setVariablesVisited(true);
                      setSection(item.id);
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </nav>
        <div className="airp-editor-main">
          <div className="airp-editor-fields">
            {error && (
              <NoticeBar
                tone="error"
                className="airp-editor-error"
                message={error.message}
                detail={error.detail}
                onDismiss={() => setError(null)}
              />
            )}
            {current && (
              <div key={section}>
                {section === 'profile' && (
                  <div className="airp-profile-identity">
                    {currentAsset && <CoverField asset={currentAsset} cover={cover} change={setCover} />}
                    <label className="airp-character-field">
                      角色名
                      <Input
                        aria-label="角色名"
                        placeholder="角色的名字"
                        value={name}
                        onChange={event => patch({ name: event.target.value })}
                      />
                    </label>
                  </div>
                )}
                <div className={`airp-character-fieldgrid${section === 'profile' ? ' airp-profile-fields' : ''}`}>
                  {current.fields
                    .filter(field => field.key !== 'name')
                    .map(field => (
                      <label className={`airp-character-field airp-character-field-${field.key}`} key={field.key}>
                        <span className="airp-character-fieldlabel">
                          {field.label}
                          {field.hint && <small>{field.hint}</small>}
                        </span>
                        <textarea
                          rows={field.rows}
                          aria-label={field.label}
                          value={String(card[field.key] ?? '')}
                          onChange={event => patch({ [field.key]: event.target.value })}
                        />
                      </label>
                    ))}
                </div>
              </div>
            )}
            {section === 'greeting' && (
              <div key="greeting">
                <CharacterOpenings
                  data={data.data}
                  change={changeCard}
                  id={currentAsset?.id}
                  name={name}
                  bindings={data.bindings}
                  targetKey={`character:${currentAsset?.id ?? 'new'}:openings`}
                  disabled={saving}
                  onEditState={setEditState}
                />
              </div>
            )}
            {variablesVisited && (
              <div hidden={section !== 'variables'}>
                <CharacterVariables
                  data={data.data}
                  change={changeCard}
                  targetKey={`character:${currentAsset?.id ?? 'new'}:variables`}
                  disabled={saving}
                  onEditState={setVariableEditState}
                  previewState={previewState}
                  openSource={setSource}
                />
              </div>
            )}
            {section === 'details' && (
              <div key="details">
                <DetailsSection
                  card={card}
                  tags={tags}
                  extensions={extensions}
                  patch={patch}
                  patchExtensions={patchExtensions}
                />
              </div>
            )}
            {section === 'statusBar' && (
              <div key="statusBar" className="airp-editor-section-fill">
                <CharacterStatusBarEditor data={data.data} change={changeCard} />
              </div>
            )}
            {section === 'worldbook' && (
              <div key="worldbook">
                <BindingEditor bindings={data.bindings} change={bindings => setData(old => ({ ...old, bindings }))} />
              </div>
            )}
          </div>
        </div>
      </div>
      )}
      </Modal>
      {source && (
        <CharacterVariableSource source={source} close={() => setSource(undefined)} saved={previewState.refresh} />
      )}
      {confirmDialog}
    </>
  );
}

function CoverField({
  asset,
  cover,
  change,
}: {
  asset: Asset;
  cover: { png: Uint8Array | null } | null;
  change: (next: { png: Uint8Array | null } | null) => void;
}) {
  const [error, setError] = useState<UserError | null>(null),
    [busy, setBusy] = useState(false),
    [preview, setPreview] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const source =
    preview ??
    (Boolean(asset.image) && !failed && !cover ? `api/airp/asset?id=${asset.id}&revision=${asset.revision}` : null);
  const removed = cover !== null && cover.png === null;
  async function pick(file: File) {
    setBusy(true);
    setError(null);
    try {
      const png = await toPng(file);
      change({ png });
      setPreview(URL.createObjectURL(new Blob([png as BlobPart], { type: 'image/png' })));
    } catch (reason) {
      setError(formatUserError(reason, '无法读取图片，请换一张图片重试。'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="airp-cover-field">
      <span className="airp-setting-title">角色封面</span>
      <div className="airp-cover">
        <span className="airp-cover-view">
          {source && !removed ? (
            <img src={source} alt="" onError={() => setFailed(true)} />
          ) : (
            <span className="airp-cover-blank">{asset.name.slice(0, 1)}</span>
          )}
        </span>
        <div className="airp-cover-actions">
          <input
            ref={input}
            type="file"
            accept="image/*"
            hidden
            disabled={busy}
            onChange={event => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void pick(file);
            }}
          />
          <Button size="sm" variant="outline" disabled={busy} onClick={() => input.current?.click()}>
            {busy ? '处理中…' : '选择图片'}
          </Button>
          {(Boolean(asset.image) || preview) && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setPreview(null);
                setFailed(false);
                change({ png: null });
              }}
            >
              移除封面
            </Button>
          )}
        </div>
      </div>
      {error && (
        <NoticeBar tone="error" message={error.message} detail={error.detail} onDismiss={() => setError(null)} />
      )}
    </div>
  );
}

function DetailsSection({
  card,
  tags,
  extensions,
  patch,
  patchExtensions,
}: {
  card: JsonObject;
  tags: string[];
  extensions: JsonObject;
  patch: (update: JsonObject) => void;
  patchExtensions: (update: JsonObject) => void;
}) {
  const [tagDraft, setTagDraft] = useState('');
  const depth = object(extensions.depth_prompt);
  return (
    <>
      {detailFields.map(field => (
        <div className="airp-setting" key={field.key}>
          <div className="airp-setting-text">
            <span className="airp-setting-title">{field.label}</span>
            {field.hint && <span className="airp-setting-desc">{field.hint}</span>}
          </div>
          <Input
            className="airp-setting-control"
            aria-label={field.label}
            value={String(card[field.key] ?? '')}
            onChange={event => patch({ [field.key]: event.target.value })}
          />
        </div>
      ))}
      <div className="airp-setting-stacked">
        <span className="airp-setting-title">标记</span>
        <div className="airp-tags">
          {tags.map((tag, index) => (
            <Pill className="airp-tag-pill" key={`${tag}:${index}`}>
              <span>{tag}</span>
              <button
                type="button"
                className="airp-tag-remove"
                aria-label={`移除标记 ${tag}`}
                onClick={() => patch({ tags: tags.filter((_, position) => position !== index) })}
              >
                <IconCloseOutlineRegular size={12} />
              </button>
            </Pill>
          ))}
          <Input
            aria-label="添加标记"
            placeholder="输入后回车"
            value={tagDraft}
            onChange={event => setTagDraft(event.target.value)}
            onKeyDown={event => {
              if (event.key !== 'Enter' || !tagDraft.trim()) return;
              event.preventDefault();
              patch({ tags: [...tags, tagDraft.trim()] });
              setTagDraft('');
            }}
          />
        </div>
      </div>
      <div className="airp-setting-stacked">
        <div className="airp-setting-title-row">
          <span className="airp-setting-title">深度提示词</span>
          <HelpTip label="深度提示词说明">插在对话历史中固定深度位置的提示，适合反复提醒角色口癖。</HelpTip>
        </div>
        <textarea
          rows={4}
          aria-label="深度提示词"
          value={String(depth.prompt ?? '')}
          onChange={event => patchExtensions({ depth_prompt: { ...depth, prompt: event.target.value } })}
        />
      </div>
      <DetailsDepthRow depth={depth} patch={patchExtensions} />
      {card.character_book !== undefined && (
        <p className="airp-setting-desc">这张卡自带内嵌世界书；导出时会随卡片一起写出。</p>
      )}
    </>
  );
}

function DetailsDepthRow({ depth, patch }: { depth: JsonObject; patch: (update: JsonObject) => void }) {
  const [enabled, setEnabled] = useState(depth.prompt !== undefined && String(depth.prompt ?? '') !== '');
  return (
    <div className="airp-editor-depth">
      <Checkbox
        label="指定插入深度与角色"
        checked={enabled}
        onChange={next => {
          setEnabled(next);
          patch({
            depth_prompt: {
              ...depth,
              ...(next ? { depth: Number(depth.depth ?? 4), role: String(depth.role ?? 'system') } : {}),
            },
          });
        }}
      />
      <Collapsible open={enabled}>
        <div className="airp-setting">
          <div className="airp-setting-text">
            <div className="airp-setting-title-row">
              <span className="airp-setting-title">深度</span>
              <HelpTip label="插入深度说明">0 表示紧贴最新一条消息，数字越大插得越靠前。</HelpTip>
            </div>
          </div>
          <Input
            className="airp-setting-control"
            type="number"
            min={0}
            aria-label="深度"
            value={Number(depth.depth ?? 4)}
            onChange={event =>
              patch({
                depth_prompt: { ...depth, depth: Number(event.target.value), role: String(depth.role ?? 'system') },
              })
            }
          />
        </div>
        <div className="airp-setting">
          <div className="airp-setting-text">
            <div className="airp-setting-title-row">
              <span className="airp-setting-title">以谁的身份插入</span>
              <HelpTip label="插入身份说明">这段提示在模型眼里由谁说出。</HelpTip>
            </div>
          </div>
          <div className="airp-setting-control">
            <SelectMenu
              ariaLabel="以谁的身份插入"
              value={String(depth.role ?? 'system')}
              options={ROLE_OPTIONS}
              align="end"
              onChange={next => patch({ depth_prompt: { ...depth, role: next } })}
            />
          </div>
        </div>
      </Collapsible>
    </div>
  );
}

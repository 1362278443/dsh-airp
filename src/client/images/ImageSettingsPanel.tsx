import { useEffect, useId, useState } from 'react';
import {
  Button,
  Checkbox,
  DisclosureRow,
  IconChevronDownOutlineRegular,
  IconChevronRightOutlineRegular,
  IconCopyOutlineRegular,
  IconPlusOutlineRegular,
  IconRefreshOutlineRegular,
  IconTrashOutlineRegular,
  Input,
  Switch,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { ModelSelection } from '../../shared/core/model.js';
import type {
  ComfyWorkflowPreset,
  ImageSettingsData,
  NaiPlanConfig,
  OpenAiImageChannelConfig,
  PromptPrefixPreset,
} from '../../shared/images/index.js';
import { useImageState, type ImageController } from './image-controller.js';
import { SelectMenu, type SelectOption } from '../ui/SelectMenu.js';
import { Collapsible } from '../ui/Collapsible.js';
import { HelpTip } from '../ui/HelpTip.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { EditorFooter, type SaveStatus } from '../ui/EditorFooter.js';
import { LoadingSkeleton } from '../ui/LoadingSkeleton.js';

type ComfyOptions = {
  checkpoints: string[];
  vaes: string[];
  clips: string[];
  loras: string[];
  samplers: string[];
  schedulers: string[];
};

const SIZE_PRESETS = [
  { label: '竖图 832×1216', width: 832, height: 1216 },
  { label: '横图 1216×832', width: 1216, height: 832 },
  { label: '方图 1024×1024', width: 1024, height: 1024 },
] as const;

// Official menus: https://novelai.net/image
const NAI_MODEL_OPTIONS: readonly SelectOption[] = [
  { value: 'nai-diffusion-5-curated', label: 'NAI Diffusion V5 Curated' },
  { value: 'nai-diffusion-5-full', label: 'NAI Diffusion V5 Full' },
  { value: 'nai-diffusion-4-5-curated', label: 'NAI Diffusion V4.5 Curated' },
  { value: 'nai-diffusion-4-5-full', label: 'NAI Diffusion V4.5 Full' },
  { value: 'nai-diffusion-4-curated-preview', label: 'NAI Diffusion V4 Curated' },
  { value: 'nai-diffusion-4-full', label: 'NAI Diffusion V4 Full' },
  { value: 'nai-diffusion-3', label: 'NAI Diffusion Anime V3' },
  { value: 'nai-diffusion-furry-3', label: 'NAI Diffusion Furry V3' },
];
const NAI_SAMPLER_OPTIONS: readonly SelectOption[] = [
  { value: 'k_euler_ancestral', label: 'Euler Ancestral' },
  { value: 'k_euler', label: 'Euler' },
  { value: 'k_dpmpp_2s_ancestral', label: 'DPM++ 2S Ancestral' },
  { value: 'k_dpmpp_2m_sde', label: 'DPM++ 2M SDE' },
  { value: 'k_dpmpp_2m', label: 'DPM++ 2M' },
  { value: 'k_dpmpp_sde', label: 'DPM++ SDE' },
];
const NAI_V3_SAMPLER_OPTIONS: readonly SelectOption[] = [
  ...NAI_SAMPLER_OPTIONS, { value: 'ddim_v3', label: 'DDIM' },
];
const NAI_NOISE_SCHEDULE_OPTIONS: readonly SelectOption[] = [
  { value: 'karras', label: 'Karras' },
  { value: 'exponential', label: 'Exponential' },
  { value: 'polyexponential', label: 'Polyexponential' },
];
const NAI_V3_NOISE_SCHEDULE_OPTIONS: readonly SelectOption[] = [
  { value: 'native', label: 'Native' }, ...NAI_NOISE_SCHEDULE_OPTIONS,
];
const NAI_EFFORT_OPTIONS: readonly SelectOption[] = [
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
];
const NAI_SMEA_OPTIONS: readonly SelectOption[] = [
  { value: 'off', label: '关闭' },
  { value: 'smea', label: 'SMEA' },
  { value: 'smea-dyn', label: 'SMEA DYN' },
];

const LATENT_RESOLUTION_OPTIONS: readonly SelectOption[] = [
  { value: 'square', label: '方形（1024×1024）' },
  { value: 'portrait', label: '竖图（920×1536）' },
  { value: 'landscape', label: '横图（1536×920）' },
];
const LATENT_SAMPLER_OPTIONS: readonly SelectOption[] = [
  { value: 'euler', label: 'Euler' },
  { value: 'res_multistep', label: 'Res Multistep' },
  { value: 'er_sde', label: 'ER SDE' },
];
const LATENT_SCHEDULER_OPTIONS: readonly SelectOption[] = [
  { value: 'sgm_uniform', label: 'SGM Uniform' },
  { value: 'beta', label: 'Beta' },
  { value: 'beta57', label: 'Beta57' },
  { value: 'linear_quadratic', label: 'Linear Quadratic' },
];

function LabeledInput({
  label,
  value,
  onChange,
  disabled = false,
  placeholder,
  options,
  code = false,
  type = 'text',
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  options?: readonly string[];
  code?: boolean;
  type?: 'text' | 'password';
}) {
  const id = useId();
  const listId = useId();
  return (
    <div className="airp-studio-field">
      <label className="airp-studio-label" htmlFor={id}>
        {label}
      </label>
      <Input
        id={id}
        type={type}
        autoComplete={type === 'password' ? 'new-password' : undefined}
        className={`airp-studio-input${code ? ' airp-code-input' : ''}`}
        value={value}
        placeholder={placeholder}
        list={options?.length ? listId : undefined}
        disabled={disabled}
        onChange={event => onChange(event.target.value)}
      />
      {options && options.length > 0 && (
        <datalist id={listId}>
          {options.map(option => (
            <option key={option} value={option} />
          ))}
        </datalist>
      )}
    </div>
  );
}

function LabeledSelect({
  label, value, options, disabled = false, onChange,
}: {
  label: string;
  value: string;
  options: readonly SelectOption[];
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div className="airp-studio-field">
      <span className="airp-studio-label">{label}</span>
      <SelectMenu ariaLabel={label} value={value} options={options} disabled={disabled} onChange={onChange} />
    </div>
  );
}

function LabeledNumber({
  label,
  value,
  onChange,
  min = 0,
  max,
  step = 1,
  disabled = false,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="airp-studio-field">
      <label className="airp-studio-label" htmlFor={id}>
        {label}
      </label>
      <Input
        id={id}
        className="airp-studio-input"
        type="number"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={event => {
          const parsed = Number(event.target.value);
          if (Number.isFinite(parsed)) onChange(parsed);
        }}
      />
    </div>
  );
}

export interface ImageSettingsDraftBindings {
  draft: ImageSettingsData;
  dirty: boolean;
  saved: boolean;
  saving: boolean;
  secrets: Record<string, string>;
  updateDraft: (patch: Partial<ImageSettingsData>) => void;
  setSecrets: (secrets: Record<string, string>) => void;
  saveDraft: () => Promise<void>;
  resetDraft: () => void;
}

export function useImageSettingsDraft(controller: ImageController): ImageSettingsDraftBindings & {
  loading: boolean;
  loadError: string;
} {
  const state = useImageState(controller);
  const [draft, setDraft] = useState<ImageSettingsData | null>(state.settings ? structuredClone(state.settings) : null);
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [secrets, setSecretsState] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!state.settings && !state.loading) {
      void controller.loadSettings().catch(() => {});
    }
  }, [controller, state.settings, state.loading]);

  useEffect(() => {
    if (state.settings && (!dirty || !draft)) {
      setDraft(structuredClone(state.settings));
    }
  }, [state.settings, dirty]);

  const updateDraft = (patch: Partial<ImageSettingsData>) => {
    if (!draft) return;
    setDraft({ ...draft, ...patch });
    setDirty(true);
    setSaved(false);
  };

  const setSecrets = (next: Record<string, string>) => {
    setSecretsState(next);
    setDirty(true);
    setSaved(false);
  };

  const saveDraft = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      await controller.saveSettings(draft, secrets);
      const latest = controller.snapshot().settings;
      if (latest) setDraft(structuredClone(latest));
      setSecretsState({});
      setDirty(false);
      setSaved(true);
    } finally {
      setSaving(false);
    }
  };

  const resetDraft = () => {
    if (!state.settings) return;
    setDraft(structuredClone(state.settings));
    setSecretsState({});
    setDirty(false);
    setSaved(false);
    controller.clearError();
  };

  return {
    draft: draft!,
    dirty,
    saved,
    saving,
    secrets,
    updateDraft,
    setSecrets,
    saveDraft,
    resetDraft,
    loading: state.loading && !draft,
    loadError: !draft ? state.error : '',
  };
}

export interface ImageSettingsPanelProps {
  controller: ImageController;
  bindings?: ImageSettingsDraftBindings;
  presets?: readonly { id: string; name: string }[];
  worldbooks?: readonly { id: string; name: string }[];
}

export function ImageSettingsPanel({
  controller,
  bindings,
  presets = [],
  worldbooks = [],
}: ImageSettingsPanelProps) {
  const internal = useImageSettingsDraft(controller);
  const active = bindings ?? internal;
  const state = useImageState(controller);
  const [models, setModels] = useState<Array<ModelSelection & { label?: string }>>([]);
  const [comfyOptions, setComfyOptions] = useState<ComfyOptions | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [openCards, setOpenCards] = useState<Record<string, boolean>>({});
  const [advancedCards, setAdvancedCards] = useState<Record<string, boolean>>({});
  const [worldbookQuery, setWorldbookQuery] = useState('');

  useEffect(() => {
    const abort = new AbortController();
    void controller
      .callRpc('image.listAvailableModels', {}, abort.signal)
      .then(result => {
        if (!abort.signal.aborted) setModels(result.models);
      })
      .catch(() => {});
    return () => abort.abort();
  }, [controller]);

  if (!active.draft) {
    if (internal.loading || state.loading) {
      return (
        <div data-airp className="airp-studio-stack">
          <LoadingSkeleton variant="form" rows={4} label="正在加载生图设置" />
        </div>
      );
    }
    return (
      <div data-airp className="airp-studio-stack">
        <NoticeBar
          tone="error"
          message={internal.loadError || state.error || '未能读取生图设置。'}
          action={{ label: '重新读取', onClick: () => void controller.loadSettings().catch(() => {}) }}
        />
      </div>
    );
  }

  const { draft, dirty, saved, saving, secrets, updateDraft, setSecrets, saveDraft, resetDraft } =
    active;
  const formDisabled = busy || saving;

  const runAction = async (operation: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await operation();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const presetOptions: SelectOption[] = presets.map(preset => ({
    value: preset.id,
    label: preset.name,
  }));

  const modelOptions: SelectOption[] = [
    { value: '', label: '跟随当前聊天模型' },
    ...models.map(model => ({
      value: JSON.stringify({
        provider: model.provider,
        model: model.model,
        ...(model.reasoningEffort ? { reasoningEffort: model.reasoningEffort } : {}),
      }),
      label: model.label ?? `${model.provider} / ${model.model}`,
    })),
    ...(draft.plannerModel &&
    !models.some(model => model.provider === draft.plannerModel?.provider && model.model === draft.plannerModel?.model)
      ? [
          {
            value: JSON.stringify(draft.plannerModel),
            label: `${draft.plannerModel.provider} / ${draft.plannerModel.model}（当前已选）`,
          },
        ]
      : []),
  ];

  const renderSecretField = (key: string, configured: boolean, label = '接口密钥') => (
    <div className="airp-studio-secret" key={key}>
      <LabeledInput
        label={label}
        type="password"
        value={secrets[key] ?? ''}
        disabled={formDisabled}
        placeholder={configured ? '已保存，留空保留' : undefined}
        onChange={value => setSecrets({ ...secrets, [key]: value })}
      />
    </div>
  );

  const updatePlan = (id: string, patch: Partial<NaiPlanConfig>) =>
    updateDraft({
      nai: { ...draft.nai, plans: draft.nai.plans.map(plan => (plan.id === id ? { ...plan, ...patch } : plan)) },
    });

  const updateWorkflow = (id: string, patch: Partial<ComfyWorkflowPreset>) =>
    updateDraft({
      comfyui: {
        ...draft.comfyui,
        workflows: draft.comfyui.workflows.map(workflow => (workflow.id === id ? { ...workflow, ...patch } : workflow)),
      },
    });

  const updateOnline = (id: string, patch: Partial<OpenAiImageChannelConfig>) =>
    updateDraft({
      onlineChannels: draft.onlineChannels.map(channel => (channel.id === id ? { ...channel, ...patch } : channel)),
    });

  const addPlan = () => {
    const id = crypto.randomUUID();
    const plan: NaiPlanConfig = {
      id,
      name: '新建生图方案',
      endpointId: draft.nai.endpoints[0]?.id ?? '',
      model: 'nai-diffusion-4-5-full',
      artistId: draft.nai.artistPresets[0]?.id ?? '',
      width: 832,
      height: 1216,
      steps: 28,
      scale: 5,
      cfgRescale: 0,
      sampler: 'k_euler_ancestral',
      noiseSchedule: 'karras',
      vibeIds: [],
      promptPresetId: '',
    };
    updateDraft({
      nai: { ...draft.nai, plans: [...draft.nai.plans, plan], activePlanId: draft.nai.activePlanId || id },
    });
    setOpenCards(prev => ({ ...prev, [`plan:${id}`]: true }));
  };

  const addWorkflow = () => {
    const id = crypto.randomUUID();
    const workflow: ComfyWorkflowPreset = {
      id,
      name: '新建工作流',
      mode: 'simple',
      workflowJson: '',
      simple: {
        checkpoint: '',
        vae: '',
        clip: '',
        loras: [],
        steps: 28,
        cfg: 7,
        sampler: 'euler',
        scheduler: 'normal',
      },
      width: 832,
      height: 1216,
      promptPresetId: '',
    };
    updateDraft({
      comfyui: {
        ...draft.comfyui,
        workflows: [...draft.comfyui.workflows, workflow],
        activeWorkflowId: draft.comfyui.activeWorkflowId || id,
      },
    });
    setOpenCards(prev => ({ ...prev, [`wf:${id}`]: true }));
  };

  const addOnline = () => {
    const id = crypto.randomUUID();
    const isGemini = draft.activeBackend === 'gemini';
    const channel: OpenAiImageChannelConfig = {
      id,
      name: isGemini ? '新建 Gemini 渠道' : '新建 OpenAI 渠道',
      protocol: isGemini ? 'gemini' : 'openai-images',
      baseUrl: isGemini ? 'https://generativelanguage.googleapis.com/v1beta' : 'https://api.openai.com/v1',
      model: isGemini ? 'gemini-2.5-flash-image' : 'gpt-image-1',
      authMode: isGemini ? 'x-goog-api-key' : 'bearer',
      width: 1024,
      height: 1024,
      quality: 'auto',
      promptPresetId: '',
    };
    updateDraft({
      onlineChannels: [...draft.onlineChannels, channel],
      activeOnlineChannelId: draft.activeOnlineChannelId || id,
    });
    setOpenCards(prev => ({ ...prev, [`online:${id}`]: true }));
  };

  const updatePrefixPreset = (id: string, patch: Partial<PromptPrefixPreset>) =>
    updateDraft({
      promptPrefixPresets: draft.promptPrefixPresets.map(preset => (preset.id === id ? { ...preset, ...patch } : preset)),
    });

  const addPrefixPreset = () => {
    const id = crypto.randomUUID();
    const preset: PromptPrefixPreset = {
      id,
      name: `前后缀预设 ${draft.promptPrefixPresets.length + 1}`,
      positivePrefix: '',
      negativePrefix: '',
    };
    updateDraft({
      promptPrefixPresets: [...draft.promptPrefixPresets, preset],
      activePromptPrefixPresetId: draft.activePromptPrefixPresetId || id,
    });
    setOpenCards(prev => ({ ...prev, [`prefix:${id}`]: true }));
  };

  const saveStatus: SaveStatus = saving ? 'saving' : dirty ? 'dirty' : saved ? 'saved' : 'idle';

  return (
    <div data-airp className="airp-studio-stack airp-studio-sections" data-airp-swipe-ignore="true">
      {(error || state.error) && (
        <NoticeBar
          tone="error"
          message={error || state.error}
          onDismiss={() => {
            setError('');
            controller.clearError();
          }}
        />
      )}
      {notice && <NoticeBar tone="info" message={notice} onDismiss={() => setNotice('')} />}

      <section className="airp-studio-group">
        <div className="airp-studio-group-head">
          <div>
            <h3>配图方式与范围</h3>
            <p>决定什么时候自动配图，以及构思画面时读取多少上下文。</p>
          </div>
        </div>

        <div className="airp-studio-card">
        <div className="airp-global-settings">
          <div className="airp-setting">
            <div className="airp-setting-text">
              <span className="airp-setting-title">配图时机</span>
              <span className="airp-setting-desc">可让助手写完回复后自动配图、边写边配图，或只在手动点击时生图。</span>
            </div>
            <div className="airp-global-settings-control">
              <SelectMenu
                ariaLabel="配图时机"
                disabled={formDisabled}
                align="end"
                value={draft.autoMode}
                options={[
                  { value: 'background', label: '回复完成后自动配图', description: '正文写完后再由构思模型挑画面出图' },
                  { value: 'foreground', label: '边写回复边配图', description: '由当前对话模型在正文中直接发起出图' },
                  { value: 'off', label: '仅手动点击配图', description: '点击消息下方的星标图标时才配图' },
                ]}
                onChange={autoMode => updateDraft({ autoMode: autoMode as ImageSettingsData['autoMode'] })}
              />
            </div>
          </div>

          <div className="airp-setting">
            <div className="airp-setting-text">
              <div className="airp-setting-title-row">
                <span className="airp-setting-title">画面构思模型</span>
                <HelpTip label="画面构思模型说明">
                  用于「回复完成后自动配图」和「手动配图」时阅读剧情并写出画面描述，默认跟随当前聊天所选模型。
                </HelpTip>
              </div>
              <span className="airp-setting-desc">负责阅读最新剧情并生成画面描述词的大模型。</span>
            </div>
            <div className="airp-global-settings-control">
              <SelectMenu
                ariaLabel="画面构思模型"
                disabled={formDisabled}
                align="end"
                searchable={modelOptions.length > 6}
                searchPlaceholder="搜索可用模型"
                value={draft.plannerModel ? JSON.stringify(draft.plannerModel) : ''}
                options={modelOptions}
                onChange={value => updateDraft({ plannerModel: value ? (JSON.parse(value) as ModelSelection) : null })}
              />
            </div>
          </div>

          <div className="airp-setting">
            <div className="airp-setting-text">
              <span className="airp-setting-title">参考最近回复轮数</span>
              <span className="airp-setting-desc">构思画面时往前读取的助手回复数量，便于保持场景连贯。</span>
            </div>
            <div className="airp-setting-number-field">
              <Input
                className="airp-setting-number-input"
                type="number"
                min={1}
                aria-label="参考最近回复轮数"
                disabled={formDisabled}
                value={draft.recentAiFloors}
                onChange={event => {
                  const next = Number(event.target.value);
                  if (next >= 1) updateDraft({ recentAiFloors: next });
                }}
              />
              <span className="airp-setting-unit">轮</span>
            </div>
          </div>

          <div className="airp-setting">
            <div className="airp-setting-text">
              <span className="airp-setting-title">单条回复最多配图</span>
              <span className="airp-setting-desc">限制单次助手回复最多插入的配图张数。</span>
            </div>
            <div className="airp-setting-number-field">
              <Input
                className="airp-setting-number-input"
                type="number"
                min={1}
                aria-label="单条回复最多配图"
                disabled={formDisabled}
                value={draft.maxImagesPerFloor}
                onChange={event => {
                  const next = Number(event.target.value);
                  if (next >= 1) updateDraft({ maxImagesPerFloor: next });
                }}
              />
              <span className="airp-setting-unit">张</span>
            </div>
          </div>

          <div className="airp-setting">
            <div className="airp-setting-text">
              <span className="airp-setting-title">角色参考图用法</span>
              <span className="airp-setting-desc">为角色绑定参考图后，生图时如何使用这些参考图。</span>
            </div>
            <div className="airp-global-settings-control">
              <SelectMenu
                ariaLabel="角色参考图用法"
                disabled={formDisabled}
                align="end"
                value={draft.referenceMode}
                options={[
                  { value: 'auto', label: '自动选择', description: '服务支持垫图则传参考图，否则自动用文字描述' },
                  { value: 'text', label: '仅使用文字描述', description: '不上传参考图，只把角色外观文字写入描述' },
                  { value: 'reference', label: '始终传入参考图', description: '优先传入绑定的参考图文件' },
                ]}
                onChange={referenceMode =>
                  updateDraft({ referenceMode: referenceMode as ImageSettingsData['referenceMode'] })
                }
              />
            </div>
          </div>

          <div className="airp-setting-toggle">
            <div className="airp-setting-text">
              <span className="airp-setting-title">结合当前故事变量</span>
              <span className="airp-setting-desc">构思画面时一并传入当前对话的状态变量（如时间、地点、状态栏数据）。</span>
            </div>
            <Switch
              label="结合当前故事变量"
              checked={draft.includeVariables}
              disabled={formDisabled}
              onChange={includeVariables => updateDraft({ includeVariables })}
            />
          </div>

          <div className="airp-setting-stacked">
            <div className="airp-setting-title-row">
              <span className="airp-setting-title">生图世界书</span>
              {draft.worldbookIds.length > 0 && <Tag>已选 {draft.worldbookIds.length} 本</Tag>}
            </div>
            <span className="airp-setting-desc">
              构思画面时单独加载的世界书，不跟随全局世界书设置；生图预设、角色、人设与当前会话各自绑定的世界书仍会生效。
            </span>
            {worldbooks.length > 6 && (
              <Input
                aria-label="搜索生图世界书"
                placeholder="搜索世界书名称"
                disabled={formDisabled}
                value={worldbookQuery}
                onChange={event => setWorldbookQuery(event.target.value)}
              />
            )}
            <div className="airp-check-list" role="group" aria-label="生图世界书">
              {worldbooks.length === 0 ? (
                <p className="airp-setting-desc">暂无可用世界书，请先在「世界书」中创建或导入。</p>
              ) : (
                (() => {
                  const q = worldbookQuery.trim().toLowerCase();
                  const filtered = q ? worldbooks.filter(book => book.name.toLowerCase().includes(q)) : worldbooks;
                  if (!filtered.length) return <p className="airp-setting-desc">没有匹配「{worldbookQuery}」的世界书。</p>;
                  return filtered.map(book => (
                    <Checkbox
                      key={book.id}
                      label={book.name}
                      disabled={formDisabled}
                      checked={draft.worldbookIds.includes(book.id)}
                      onChange={checked =>
                        updateDraft({
                          worldbookIds: checked
                            ? draft.worldbookIds.includes(book.id)
                              ? draft.worldbookIds
                              : [...draft.worldbookIds, book.id]
                            : draft.worldbookIds.filter(id => id !== book.id),
                        })
                      }
                    />
                  ));
                })()
              )}
            </div>
          </div>
        </div>
        </div>
      </section>

      <section className="airp-studio-group">
        <div className="airp-studio-group-head">
          <div>
            <h3>提示词前后缀预设</h3>
            <p>全局共享、适用于所有生图后端；可保存多套正面 / 负面提示词前缀并随时切换。</p>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={formDisabled}
            icon={<IconPlusOutlineRegular size={14} />}
            onClick={addPrefixPreset}
          >
            新建预设
          </Button>
        </div>

        <div className="airp-studio-card airp-studio-stack">
          <div className="airp-studio-bar">
            <div className="airp-studio-bar-select">
              <span className="airp-studio-label">当前启用前后缀预设</span>
              <SelectMenu
                ariaLabel="当前启用前后缀预设"
                disabled={formDisabled}
                value={draft.activePromptPrefixPresetId}
                options={[
                  { value: '', label: '不使用' },
                  ...draft.promptPrefixPresets.map(preset => ({ value: preset.id, label: preset.name || '未命名预设' })),
                ]}
                onChange={activePromptPrefixPresetId => updateDraft({ activePromptPrefixPresetId })}
              />
            </div>
          </div>

          {draft.promptPrefixPresets.length === 0 ? (
            <p className="airp-setting-desc">
              暂无已保存预设，点击右上角「新建预设」可保存多套正面 / 负面提示词前缀，切换生图后端时自动共享。
            </p>
          ) : (
            <div className="airp-studio-entry-list">
              {draft.promptPrefixPresets.map(preset => {
                const cardKey = `prefix:${preset.id}`;
                const isOpen = openCards[cardKey] ?? preset.id === draft.activePromptPrefixPresetId;
                const isCurrent = preset.id === draft.activePromptPrefixPresetId;
                const summary = [
                  preset.positivePrefix.trim() ? `Positive: ${preset.positivePrefix.trim()}` : '',
                  preset.negativePrefix.trim() ? `Negative: ${preset.negativePrefix.trim()}` : '',
                ]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <div key={preset.id} className="airp-entry airp-studio-entry">
                    <div className="airp-entry-head">
                      <button
                        type="button"
                        className="airp-entry-open"
                        aria-expanded={isOpen}
                        onClick={() => setOpenCards(prev => ({ ...prev, [cardKey]: !isOpen }))}
                      >
                        <IconChevronRightOutlineRegular
                          size={14}
                          className={isOpen ? 'airp-studio-chevron-open' : undefined}
                        />
                        <div className="airp-entry-identity">
                          <span className="airp-entry-title">{preset.name || '未命名预设'}</span>
                          <span className="airp-entry-subtitle">{summary || '尚未填写前后缀内容'}</span>
                        </div>
                      </button>
                      {isCurrent && <Tag tone="info">当前启用</Tag>}
                      <Button
                        size="sm"
                        variant="ghost"
                        title="复制预设"
                        aria-label={`复制 ${preset.name}`}
                        disabled={formDisabled}
                        icon={<IconCopyOutlineRegular size={14} />}
                        onClick={() => {
                          const id = crypto.randomUUID();
                          updateDraft({
                            promptPrefixPresets: [
                              ...draft.promptPrefixPresets,
                              { ...preset, id, name: `${preset.name || '未命名预设'}（副本）` },
                            ],
                          });
                          setOpenCards(prev => ({ ...prev, [`prefix:${id}`]: true }));
                        }}
                      />
                      <Button
                        size="sm"
                        variant="ghost"
                        title="删除预设"
                        aria-label={`删除 ${preset.name}`}
                        disabled={formDisabled}
                        icon={<IconTrashOutlineRegular size={14} />}
                        onClick={() => {
                          const promptPrefixPresets = draft.promptPrefixPresets.filter(item => item.id !== preset.id);
                          updateDraft({
                            promptPrefixPresets,
                            activePromptPrefixPresetId:
                              draft.activePromptPrefixPresetId === preset.id ? '' : draft.activePromptPrefixPresetId,
                          });
                        }}
                      />
                    </div>

                    {isOpen && (
                      <div className="airp-entry-form airp-studio-stack">
                        <LabeledInput
                          label="预设名称"
                          value={preset.name}
                          disabled={formDisabled}
                          onChange={name => updatePrefixPreset(preset.id, { name })}
                        />
                        <div className="airp-resource-fields">
                          <div className="airp-studio-field">
                            <label className="airp-studio-label" htmlFor={`prefix-pos-${preset.id}`}>
                              正面提示词前缀（Positive Prompt，可选）
                            </label>
                            <textarea
                              id={`prefix-pos-${preset.id}`}
                              rows={2}
                              disabled={formDisabled}
                              placeholder="每次生图自动拼接在正面提示词最前面，例如：masterpiece, best quality"
                              value={preset.positivePrefix}
                              onChange={event => updatePrefixPreset(preset.id, { positivePrefix: event.target.value })}
                            />
                          </div>
                          <div className="airp-studio-field">
                            <label className="airp-studio-label" htmlFor={`prefix-neg-${preset.id}`}>
                              负面提示词前缀（Negative Prompt，可选）
                            </label>
                            <textarea
                              id={`prefix-neg-${preset.id}`}
                              rows={2}
                              disabled={formDisabled}
                              placeholder="每次生图自动拼接在负面提示词最前面，例如：lowres, bad anatomy, watermark（NovelAI V5 Medium 锁定官方默认负面词）"
                              value={preset.negativePrefix}
                              onChange={event => updatePrefixPreset(preset.id, { negativePrefix: event.target.value })}
                            />
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      <section className="airp-studio-group">
        <div className="airp-studio-group-head">
          <div>
            <h3>绘图服务与方案</h3>
            <p>选择用于生成图片的绘图服务，并配置对应的连接地址、密钥与画面尺寸。</p>
          </div>
        </div>

        <div className="airp-studio-card airp-studio-backend-card">
          <div className="airp-setting airp-studio-backend-picker-row">
            <div className="airp-setting-text">
              <span className="airp-setting-title">当前生图服务</span>
              <span className="airp-setting-desc">切换下方生效的绘图引擎及对应连接与方案配置。</span>
            </div>
            <div className="airp-studio-service-picker">
              <SelectMenu
                ariaLabel="生图后端"
                disabled={formDisabled}
                align="end"
                value={draft.activeBackend}
                options={[
                  { value: 'nai', label: 'NovelAI' },
                  { value: 'latent', label: 'Latent' },
                  { value: 'comfyui', label: 'ComfyUI' },
                  { value: 'openai-images', label: 'OpenAI' },
                  { value: 'gemini', label: 'Gemini' },
                ]}
                onChange={value => {
                  const activeBackend = value as ImageSettingsData['activeBackend'];
                  const channel = draft.onlineChannels.find(item =>
                    activeBackend === 'openai-images'
                      ? item.protocol === 'openai-images'
                      : activeBackend === 'gemini' && item.protocol !== 'openai-images',
                  );
                  updateDraft({ activeBackend, ...(channel ? { activeOnlineChannelId: channel.id } : {}) });
                }}
              />
            </div>
          </div>

          <div className="airp-studio-backend-body">
            {draft.activeBackend === 'latent' && (
              <div className="airp-studio-stack">
                <div className="airp-studio-subsection">
                  <div className="airp-studio-section-head">
                    <h4>Latent 连接</h4>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={formDisabled}
                      onClick={() => window.open('https://latent.moe/dashboard/keys', '_blank', 'noopener,noreferrer')}
                    >
                      获取密钥
                    </Button>
                  </div>
                  <div className="airp-studio-section-box airp-studio-stack">
                    {renderSecretField('latent', Boolean(draft.latent.hasKey), 'API Key')}
                  </div>
                </div>
                <div className="airp-studio-subsection">
                  <div className="airp-studio-section-head">
                    <h4>生图设置</h4>
                  </div>
                  <div className="airp-studio-section-box airp-studio-stack">
                    <div className="airp-resource-fields">
                      <LabeledSelect
                        label="画幅"
                        value={draft.latent.resolution}
                        options={LATENT_RESOLUTION_OPTIONS}
                        disabled={formDisabled}
                        onChange={resolution => updateDraft({
                          latent: { ...draft.latent, resolution: resolution as ImageSettingsData['latent']['resolution'] },
                        })}
                      />
                      <LabeledNumber
                        label="Steps（步数）"
                        value={draft.latent.steps}
                        min={8}
                        max={12}
                        disabled={formDisabled}
                        onChange={steps => updateDraft({ latent: { ...draft.latent, steps } })}
                      />
                      <LabeledSelect
                        label="Sampler（采样器）"
                        value={draft.latent.sampler}
                        options={LATENT_SAMPLER_OPTIONS}
                        disabled={formDisabled}
                        onChange={sampler => updateDraft({
                          latent: { ...draft.latent, sampler: sampler as ImageSettingsData['latent']['sampler'] },
                        })}
                      />
                      <LabeledSelect
                        label="Scheduler（调度器）"
                        value={draft.latent.scheduler}
                        options={LATENT_SCHEDULER_OPTIONS}
                        disabled={formDisabled}
                        onChange={scheduler => updateDraft({
                          latent: { ...draft.latent, scheduler: scheduler as ImageSettingsData['latent']['scheduler'] },
                        })}
                      />
                      <LabeledSelect
                        label="画面构思预设"
                        value={draft.latent.promptPresetId}
                        options={presetOptions}
                        disabled={formDisabled || presetOptions.length === 0}
                        onChange={promptPresetId => updateDraft({ latent: { ...draft.latent, promptPresetId } })}
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {draft.activeBackend === 'nai' && (
              <div className="airp-studio-stack">
                <div className="airp-studio-subsection">
              <div className="airp-studio-section-head">
                <h4>NovelAI 节点</h4>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={formDisabled}
                  icon={<IconPlusOutlineRegular size={14} />}
                  onClick={() => {
                    const id = crypto.randomUUID();
                    updateDraft({
                      nai: {
                        ...draft.nai,
                        endpoints: [...draft.nai.endpoints, { id, name: '自定义节点', url: '', concurrency: 1 }],
                      },
                    });
                    setOpenCards(prev => ({ ...prev, [`ep:${id}`]: true }));
                  }}
                >
                  添加服务节点
                </Button>
              </div>

              <div className="airp-studio-entry-list">
              {draft.nai.endpoints.map(endpoint => {
                const cardKey = `ep:${endpoint.id}`;
                const isOpen = openCards[cardKey] ?? !endpoint.hasKey;
                return (
                  <div key={endpoint.id} className="airp-entry airp-studio-entry">
                    <div className="airp-entry-head">
                      <button
                        type="button"
                        className="airp-entry-open"
                        aria-expanded={isOpen}
                        onClick={() => setOpenCards(prev => ({ ...prev, [cardKey]: !isOpen }))}
                      >
                        <IconChevronRightOutlineRegular
                          size={14}
                          className={isOpen ? 'airp-studio-chevron-open' : undefined}
                        />
                        <div className="airp-entry-identity">
                          <span className="airp-entry-title">{endpoint.name}</span>
                          <span className="airp-entry-subtitle">{endpoint.url || '未填写地址'}</span>
                        </div>
                      </button>
                      {!endpoint.builtin && (
                        <Button
                          size="sm"
                          variant="ghost"
                          title="删除节点"
                          aria-label={`删除 ${endpoint.name}`}
                          disabled={formDisabled || draft.nai.plans.some(plan => plan.endpointId === endpoint.id)}
                          icon={<IconTrashOutlineRegular size={14} />}
                          onClick={() =>
                            updateDraft({
                              nai: {
                                ...draft.nai,
                                endpoints: draft.nai.endpoints.filter(item => item.id !== endpoint.id),
                              },
                            })
                          }
                        />
                      )}
                    </div>
                    {isOpen && (
                      <div className="airp-entry-form airp-studio-stack">
                        <div className="airp-resource-fields">
                          <LabeledInput
                            label="节点名称"
                            value={endpoint.name}
                            disabled={formDisabled || Boolean(endpoint.builtin)}
                            onChange={name =>
                              updateDraft({
                                nai: {
                                  ...draft.nai,
                                  endpoints: draft.nai.endpoints.map(item =>
                                    item.id === endpoint.id ? { ...item, name } : item,
                                  ),
                                },
                              })
                            }
                          />
                          <LabeledInput
                            label="服务地址（URL）"
                            value={endpoint.url}
                            disabled={formDisabled || Boolean(endpoint.builtin)}
                            placeholder="https://image.novelai.net"
                            onChange={url =>
                              updateDraft({
                                nai: {
                                  ...draft.nai,
                                  endpoints: draft.nai.endpoints.map(item =>
                                    item.id === endpoint.id ? { ...item, url } : item,
                                  ),
                                },
                              })
                            }
                          />
                          <LabeledNumber
                            label="同时生图任务上限"
                            value={endpoint.concurrency}
                            min={1}
                            max={4}
                            disabled={formDisabled}
                            onChange={concurrency =>
                              updateDraft({
                                nai: {
                                  ...draft.nai,
                                  endpoints: draft.nai.endpoints.map(item =>
                                    item.id === endpoint.id ? { ...item, concurrency } : item,
                                  ),
                                },
                              })
                            }
                          />
                        </div>
                        {renderSecretField(`nai:${endpoint.id}`, Boolean(endpoint.hasKey), 'NovelAI 接口密钥')}
                      </div>
                    )}
                  </div>
                );
              })}
              </div>
            </div>

            <div className="airp-studio-subsection">
              <div className="airp-studio-section-head">
                <div>
                  <h4>生图方案</h4>
                </div>
                <Button size="sm" variant="outline" disabled={formDisabled} icon={<IconPlusOutlineRegular size={14} />} onClick={addPlan}>
                  新建方案
                </Button>
              </div>
              <div className="airp-studio-bar">
                <div className="airp-studio-bar-select">
                  <span className="airp-studio-label">当前启用方案</span>
                  <SelectMenu
                    ariaLabel="当前启用方案"
                    disabled={formDisabled}
                    value={draft.nai.activePlanId}
                    options={draft.nai.plans.map(plan => ({ value: plan.id, label: plan.name }))}
                    onChange={activePlanId => updateDraft({ nai: { ...draft.nai, activePlanId } })}
                  />
                </div>
              </div>

              <div className="airp-studio-entry-list">
              {draft.nai.plans.map(plan => {
                const cardKey = `plan:${plan.id}`;
                const isOpen = openCards[cardKey] ?? plan.id === draft.nai.activePlanId;
                const advOpen = advancedCards[cardKey] ?? false;
                const isCurrent = plan.id === draft.nai.activePlanId;
                const v3 = plan.model === 'nai-diffusion-3' || plan.model === 'nai-diffusion-furry-3';
                const v5 = plan.model.startsWith('nai-diffusion-5-');
                const medium = plan.model === 'nai-diffusion-5-full-medium';
                const ddim = plan.sampler === 'ddim_v3';
                return (
                  <div key={plan.id} className="airp-entry airp-studio-entry">
                    <div className="airp-entry-head">
                      <button
                        type="button"
                        className="airp-entry-open"
                        aria-expanded={isOpen}
                        onClick={() => setOpenCards(prev => ({ ...prev, [cardKey]: !isOpen }))}
                      >
                        <IconChevronRightOutlineRegular
                          size={14}
                          className={isOpen ? 'airp-studio-chevron-open' : undefined}
                        />
                        <div className="airp-entry-identity">
                          <span className="airp-entry-title">{plan.name || '未命名方案'}</span>
                          <span className="airp-entry-subtitle">
                            {plan.model} · {plan.width}×{plan.height}
                          </span>
                        </div>
                      </button>
                      {isCurrent && <Tag tone="info">当前启用</Tag>}
                      <Button
                        size="sm"
                        variant="ghost"
                        title="复制方案"
                        aria-label={`复制 ${plan.name}`}
                        disabled={formDisabled}
                        icon={<IconCopyOutlineRegular size={14} />}
                        onClick={() => {
                          const id = crypto.randomUUID();
                          const copy = { ...plan, id, name: `${plan.name}（副本）`, vibeIds: [...plan.vibeIds] };
                          updateDraft({ nai: { ...draft.nai, plans: [...draft.nai.plans, copy] } });
                          setOpenCards(prev => ({ ...prev, [`plan:${id}`]: true }));
                        }}
                      />
                      <Button
                        size="sm"
                        variant="ghost"
                        title="删除方案"
                        aria-label={`删除 ${plan.name}`}
                        disabled={formDisabled || draft.nai.plans.length <= 1}
                        icon={<IconTrashOutlineRegular size={14} />}
                        onClick={() => {
                          const plans = draft.nai.plans.filter(item => item.id !== plan.id);
                          updateDraft({
                            nai: {
                              ...draft.nai,
                              plans,
                              activePlanId: draft.nai.activePlanId === plan.id ? plans[0]!.id : draft.nai.activePlanId,
                            },
                          });
                        }}
                      />
                    </div>

                    {isOpen && (
                      <div className="airp-entry-form airp-studio-stack">
                        <div className="airp-resource-fields">
                          <LabeledInput
                            label="方案名称"
                            value={plan.name}
                            disabled={formDisabled}
                            onChange={name => updatePlan(plan.id, { name })}
                          />
                          <div className="airp-studio-field">
                            <span className="airp-studio-label">服务节点</span>
                            <SelectMenu
                              ariaLabel="服务节点"
                              disabled={formDisabled}
                              value={plan.endpointId}
                              options={draft.nai.endpoints.map(ep => ({ value: ep.id, label: ep.name }))}
                              onChange={endpointId => updatePlan(plan.id, { endpointId })}
                            />
                          </div>
                          <LabeledSelect
                            label="绘图模型"
                            value={medium ? 'nai-diffusion-5-full' : plan.model}
                            options={NAI_MODEL_OPTIONS}
                            disabled={formDisabled}
                            onChange={model => {
                              const nextV3 = model === 'nai-diffusion-3' || model === 'nai-diffusion-furry-3';
                              updatePlan(plan.id, {
                                model,
                                ...(nextV3 ? {} : { smea: false, smeaDyn: false }),
                                ...(!nextV3 && ddim ? { sampler: 'k_euler_ancestral', noiseSchedule: 'karras' } : {}),
                                ...(!nextV3 && plan.noiseSchedule === 'native' ? { noiseSchedule: 'karras' } : {}),
                              });
                            }}
                          />
                          {(plan.model === 'nai-diffusion-5-full' || medium) && (
                            <LabeledSelect
                              label="Effort"
                              value={medium ? 'medium' : 'high'}
                              options={NAI_EFFORT_OPTIONS}
                              disabled={formDisabled}
                              onChange={effort => updatePlan(plan.id, {
                                model: effort === 'medium' ? 'nai-diffusion-5-full-medium' : 'nai-diffusion-5-full',
                                ...(effort === 'medium' ? { sampler: 'k_euler_ancestral', steps: 14, cfgRescale: 0 } : {}),
                              })}
                            />
                          )}
                          <div className="airp-studio-field">
                            <span className="airp-studio-label">画风预设</span>
                            <SelectMenu
                              ariaLabel="画风预设"
                              disabled={formDisabled}
                              value={plan.artistId}
                              options={[
                                { value: '', label: '不使用画风预设' },
                                ...draft.nai.artistPresets.map(artist => ({ value: artist.id, label: artist.name })),
                              ]}
                              onChange={artistId => updatePlan(plan.id, { artistId })}
                            />
                          </div>
                          <div className="airp-studio-field">
                            <span className="airp-studio-label">画面构思预设</span>
                            <SelectMenu
                              ariaLabel="画面构思预设"
                              disabled={formDisabled || presetOptions.length === 0}
                              placeholder={presetOptions.length ? '请选择生图专用预设' : '请先在左侧「预设」中创建或导入'}
                              value={plan.promptPresetId}
                              options={presetOptions}
                              onChange={promptPresetId => updatePlan(plan.id, { promptPresetId })}
                            />
                          </div>
                        </div>

                        <div className="airp-studio-size-row">
                          <span className="airp-studio-label">常用画幅比例</span>
                          <div className="airp-studio-toolbar-btns">
                            {SIZE_PRESETS.map(preset => (
                              <Button
                                key={preset.label}
                                size="sm"
                                variant={plan.width === preset.width && plan.height === preset.height ? 'primary' : 'outline'}
                                disabled={formDisabled}
                                onClick={() => updatePlan(plan.id, { width: preset.width, height: preset.height })}
                              >
                                {preset.label}
                              </Button>
                            ))}
                          </div>
                        </div>

                        <div className="airp-resource-fields">
                          <LabeledNumber
                            label="画面宽度（像素）"
                            value={plan.width}
                            min={64}
                            step={64}
                            disabled={formDisabled}
                            onChange={width => updatePlan(plan.id, { width })}
                          />
                          <LabeledNumber
                            label="画面高度（像素）"
                            value={plan.height}
                            min={64}
                            step={64}
                            disabled={formDisabled}
                            onChange={height => updatePlan(plan.id, { height })}
                          />
                          <LabeledNumber
                            label="Steps（步数）"
                            value={medium ? 14 : plan.steps}
                            min={1}
                            disabled={formDisabled || medium}
                            onChange={steps => updatePlan(plan.id, { steps })}
                          />
                          <LabeledNumber
                            label="CFG Scale"
                            value={plan.scale}
                            step={0.1}
                            disabled={formDisabled}
                            onChange={scale => updatePlan(plan.id, { scale })}
                          />
                        </div>

                        <div className="airp-settings-advanced">
                          <DisclosureRow
                            icon={<IconChevronDownOutlineRegular size={14} />}
                            title="更多生成参数"
                            open={advOpen}
                            expandable
                            expandOnRowClick
                            onToggle={() => setAdvancedCards(prev => ({ ...prev, [cardKey]: !advOpen }))}
                          />
                          <Collapsible open={advOpen} className="airp-studio-adv-body">
                            <div className="airp-resource-fields">
                              <LabeledSelect
                                label="Sampler（采样器）"
                                value={medium ? 'k_euler_ancestral' : plan.sampler}
                                options={v3 ? NAI_V3_SAMPLER_OPTIONS : NAI_SAMPLER_OPTIONS}
                                disabled={formDisabled || medium}
                                onChange={sampler => updatePlan(plan.id, {
                                  sampler,
                                  noiseSchedule: sampler === 'k_dpmpp_2m' ? 'exponential' : 'karras',
                                  ...(sampler === 'ddim_v3' ? { smea: false, smeaDyn: false } : {}),
                                })}
                              />
                              {!v5 && !ddim && (
                                <LabeledSelect
                                  label="Noise Schedule"
                                  value={plan.noiseSchedule}
                                  options={v3 ? NAI_V3_NOISE_SCHEDULE_OPTIONS : NAI_NOISE_SCHEDULE_OPTIONS}
                                  disabled={formDisabled}
                                  onChange={noiseSchedule => updatePlan(plan.id, { noiseSchedule })}
                                />
                              )}
                              <LabeledNumber
                                label="CFG Rescale（0–1）"
                                value={medium ? 0 : plan.cfgRescale}
                                min={0}
                                max={1}
                                step={0.05}
                                disabled={formDisabled || medium}
                                onChange={cfgRescale => updatePlan(plan.id, { cfgRescale })}
                              />
                              <LabeledInput
                                label="Vibe IDs（可选，逗号分隔）"
                                value={plan.vibeIds.join(', ')}
                                disabled={formDisabled}
                                onChange={value =>
                                  updatePlan(plan.id, {
                                    vibeIds: value
                                      .split(/[,，]/)
                                      .map(id => id.trim())
                                      .filter(Boolean),
                                  })
                                }
                              />
                            </div>
                            <div className="airp-studio-check-row">
                              <Checkbox
                                label="Variety+"
                                checked={!v5 && Boolean(plan.varietyBoost)}
                                disabled={formDisabled || v5}
                                onChange={varietyBoost => updatePlan(plan.id, { varietyBoost })}
                              />
                              <LabeledSelect
                                label="SMEA"
                                value={v3 && !ddim && plan.smea ? (plan.smeaDyn ? 'smea-dyn' : 'smea') : 'off'}
                                options={NAI_SMEA_OPTIONS}
                                disabled={formDisabled || !v3 || ddim}
                                onChange={mode => updatePlan(plan.id, { smea: mode !== 'off', smeaDyn: mode === 'smea-dyn' })}
                              />
                            </div>
                          </Collapsible>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            </div>

          </div>
        )}

        {draft.activeBackend === 'comfyui' && (
          <div className="airp-studio-stack">
            <div className="airp-studio-subsection">
              <div className="airp-studio-section-head">
                <h4>ComfyUI 连接</h4>
              </div>
              <div className="airp-studio-section-box airp-studio-stack">
              <div className="airp-resource-fields">
                <LabeledInput
                  label="ComfyUI 服务地址"
                  value={draft.comfyui.url}
                  disabled={formDisabled}
                  placeholder="http://127.0.0.1:8188"
                  onChange={url => updateDraft({ comfyui: { ...draft.comfyui, url } })}
                />
                <div className="airp-studio-field">
                  <span className="airp-studio-label">身份验证方式</span>
                  <SelectMenu
                    ariaLabel="身份验证方式"
                    disabled={formDisabled}
                    value={draft.comfyui.authMode}
                    options={[
                      { value: 'none', label: '无需验证' },
                      { value: 'bearer', label: '密钥验证（Bearer Token）' },
                      { value: 'basic', label: '账号与密码' },
                    ]}
                    onChange={authMode =>
                      updateDraft({
                        comfyui: { ...draft.comfyui, authMode: authMode as ImageSettingsData['comfyui']['authMode'] },
                      })
                    }
                  />
                </div>
              </div>
              {draft.comfyui.authMode === 'basic' && (
                <LabeledInput
                  label="登录账号"
                  value={draft.comfyui.username ?? ''}
                  disabled={formDisabled}
                  onChange={username => updateDraft({ comfyui: { ...draft.comfyui, username } })}
                />
              )}
              {draft.comfyui.authMode !== 'none' &&
                renderSecretField(
                  'comfyui',
                  Boolean(draft.comfyui.hasAuth),
                  draft.comfyui.authMode === 'basic' ? '登录密码' : '访问密钥（Token）',
                )}
              <div className="airp-studio-toolbar-btns">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={formDisabled}
                  icon={<IconRefreshOutlineRegular size={14} />}
                  onClick={() =>
                    void runAction(async () => {
                      if (dirty) await saveDraft();
                      const result = await controller.callRpc('image.comfyCatalog', {});
                      setComfyOptions(result.options);
                      setNotice('已读取 ComfyUI 模型与采样列表，可在下方输入框中直接联想选择。');
                    })
                  }
                >
                  保存并刷新模型列表
                </Button>
              </div>
            </div>
            </div>

            <div className="airp-studio-subsection">
              <div className="airp-studio-section-head">
                <div>
                  <h4>生图工作流</h4>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={formDisabled}
                  icon={<IconPlusOutlineRegular size={14} />}
                  onClick={addWorkflow}
                >
                  添加工作流
                </Button>
              </div>
              <div className="airp-studio-bar">
                <div className="airp-studio-bar-select">
                  <span className="airp-studio-label">当前启用工作流</span>
                  <SelectMenu
                    ariaLabel="当前工作流"
                    disabled={formDisabled || draft.comfyui.workflows.length === 0}
                    placeholder="请先添加工作流"
                    value={draft.comfyui.activeWorkflowId}
                    options={draft.comfyui.workflows.map(workflow => ({ value: workflow.id, label: workflow.name }))}
                    onChange={activeWorkflowId => updateDraft({ comfyui: { ...draft.comfyui, activeWorkflowId } })}
                  />
                </div>
              </div>

              <div className="airp-studio-entry-list">
            {draft.comfyui.workflows.map(workflow => {
              const cardKey = `wf:${workflow.id}`;
              const isOpen = openCards[cardKey] ?? workflow.id === draft.comfyui.activeWorkflowId;
              const advOpen = advancedCards[cardKey] ?? false;
              return (
                <div key={workflow.id} className="airp-entry airp-studio-entry">
                  <div className="airp-entry-head">
                    <button
                      type="button"
                      className="airp-entry-open"
                      aria-expanded={isOpen}
                      onClick={() => setOpenCards(prev => ({ ...prev, [cardKey]: !isOpen }))}
                    >
                      <IconChevronRightOutlineRegular
                        size={14}
                        className={isOpen ? 'airp-studio-chevron-open' : undefined}
                      />
                      <div className="airp-entry-identity">
                        <span className="airp-entry-title">{workflow.name || '未命名工作流'}</span>
                        <span className="airp-entry-subtitle">
                          {workflow.mode === 'simple' ? '快速配置' : 'API 工作流 JSON'} · {workflow.width}×{workflow.height}
                        </span>
                      </div>
                    </button>
                    {workflow.id === draft.comfyui.activeWorkflowId && <Tag tone="info">当前启用</Tag>}
                    <Button
                      size="sm"
                      variant="ghost"
                      title="复制工作流"
                      aria-label={`复制 ${workflow.name}`}
                      disabled={formDisabled}
                      icon={<IconCopyOutlineRegular size={14} />}
                      onClick={() => {
                        const id = crypto.randomUUID();
                        updateDraft({
                          comfyui: {
                            ...draft.comfyui,
                            workflows: [
                              ...draft.comfyui.workflows,
                              { ...structuredClone(workflow), id, name: `${workflow.name}（副本）` },
                            ],
                          },
                        });
                        setOpenCards(prev => ({ ...prev, [`wf:${id}`]: true }));
                      }}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      title="删除工作流"
                      aria-label={`删除 ${workflow.name}`}
                      disabled={formDisabled || draft.comfyui.workflows.length <= 1}
                      icon={<IconTrashOutlineRegular size={14} />}
                      onClick={() => {
                        const workflows = draft.comfyui.workflows.filter(item => item.id !== workflow.id);
                        updateDraft({
                          comfyui: {
                            ...draft.comfyui,
                            workflows,
                            activeWorkflowId:
                              draft.comfyui.activeWorkflowId === workflow.id
                                ? (workflows[0]?.id ?? '')
                                : draft.comfyui.activeWorkflowId,
                          },
                        });
                      }}
                    />
                  </div>

                  {isOpen && (
                    <div className="airp-entry-form airp-studio-stack">
                      <div className="airp-resource-fields">
                        <LabeledInput
                          label="工作流名称"
                          value={workflow.name}
                          disabled={formDisabled}
                          onChange={name => updateWorkflow(workflow.id, { name })}
                        />
                        <div className="airp-studio-field">
                          <span className="airp-studio-label">配置方式</span>
                          <SelectMenu
                            ariaLabel="配置方式"
                            disabled={formDisabled}
                            value={workflow.mode}
                            options={[
                              { value: 'simple', label: '快速配置（选模型即用）' },
                              { value: 'custom', label: '自定义 API 工作流 JSON' },
                            ]}
                            onChange={mode =>
                              updateWorkflow(workflow.id, { mode: mode as ComfyWorkflowPreset['mode'] })
                            }
                          />
                        </div>
                        <div className="airp-studio-field">
                          <span className="airp-studio-label">画面构思预设</span>
                          <SelectMenu
                            ariaLabel="画面构思预设"
                            disabled={formDisabled || presetOptions.length === 0}
                            placeholder={presetOptions.length ? '请选择生图专用预设' : '请先在左侧「预设」中创建或导入'}
                            value={workflow.promptPresetId}
                            options={presetOptions}
                            onChange={promptPresetId => updateWorkflow(workflow.id, { promptPresetId })}
                          />
                        </div>
                      </div>

                      <div className="airp-resource-fields">
                        <LabeledNumber
                          label="画面宽度（像素）"
                          value={workflow.width}
                          min={64}
                          step={64}
                          disabled={formDisabled}
                          onChange={width => updateWorkflow(workflow.id, { width })}
                        />
                        <LabeledNumber
                          label="画面高度（像素）"
                          value={workflow.height}
                          min={64}
                          step={64}
                          disabled={formDisabled}
                          onChange={height => updateWorkflow(workflow.id, { height })}
                        />
                      </div>

                      {workflow.mode === 'custom' ? (
                        <div className="airp-studio-field">
                          <label className="airp-studio-label" htmlFor={`wf-json-${workflow.id}`}>
                            API 工作流 JSON
                          </label>
                          <textarea
                            id={`wf-json-${workflow.id}`}
                            className="airp-code"
                            rows={6}
                            disabled={formDisabled}
                            value={workflow.workflowJson}
                            onChange={event => updateWorkflow(workflow.id, { workflowJson: event.target.value })}
                          />
                          <span className="airp-field-hint">
                            支持占位符：%prompt%（正面提示词）、%negative_prompt%（负面提示词）、%seed%、%width%、%height%。
                          </span>
                        </div>
                      ) : (
                        <>
                          <div className="airp-resource-fields">
                            <LabeledInput
                              label="Checkpoint（主模型）"
                              value={workflow.simple.checkpoint}
                              options={comfyOptions?.checkpoints}
                              disabled={formDisabled}
                              placeholder="选择或输入 Checkpoint 文件名"
                              onChange={checkpoint =>
                                updateWorkflow(workflow.id, { simple: { ...workflow.simple, checkpoint } })
                              }
                            />
                            <LabeledInput
                              label="Sampler（采样器）"
                              value={workflow.simple.sampler}
                              options={comfyOptions?.samplers}
                              disabled={formDisabled}
                              onChange={sampler =>
                                updateWorkflow(workflow.id, { simple: { ...workflow.simple, sampler } })
                              }
                            />
                            <LabeledInput
                              label="Scheduler（调度器）"
                              value={workflow.simple.scheduler}
                              options={comfyOptions?.schedulers}
                              disabled={formDisabled}
                              onChange={scheduler =>
                                updateWorkflow(workflow.id, { simple: { ...workflow.simple, scheduler } })
                              }
                            />
                            <LabeledNumber
                              label="Steps（步数）"
                              value={workflow.simple.steps}
                              min={1}
                              disabled={formDisabled}
                              onChange={steps =>
                                updateWorkflow(workflow.id, { simple: { ...workflow.simple, steps } })
                              }
                            />
                            <LabeledNumber
                              label="CFG Scale"
                              value={workflow.simple.cfg}
                              step={0.1}
                              disabled={formDisabled}
                              onChange={cfg => updateWorkflow(workflow.id, { simple: { ...workflow.simple, cfg } })}
                            />
                          </div>
                          <div className="airp-settings-advanced">
                            <DisclosureRow
                              icon={<IconChevronDownOutlineRegular size={14} />}
                              title="VAE / CLIP / LoRA"
                              open={advOpen}
                              expandable
                              expandOnRowClick
                              onToggle={() => setAdvancedCards(prev => ({ ...prev, [cardKey]: !advOpen }))}
                            />
                            <Collapsible open={advOpen} className="airp-studio-adv-body">
                              <div className="airp-resource-fields">
                                <LabeledInput
                                  label="VAE（可选）"
                                  value={workflow.simple.vae}
                                  options={comfyOptions?.vaes}
                                  disabled={formDisabled}
                                  onChange={vae =>
                                    updateWorkflow(workflow.id, { simple: { ...workflow.simple, vae } })
                                  }
                                />
                                <LabeledInput
                                  label="CLIP（可选）"
                                  value={workflow.simple.clip}
                                  options={comfyOptions?.clips}
                                  disabled={formDisabled}
                                  onChange={clip =>
                                    updateWorkflow(workflow.id, { simple: { ...workflow.simple, clip } })
                                  }
                                />
                              </div>

                              <div className="airp-studio-stack">
                                <div className="airp-studio-section-head">
                                  <span className="airp-studio-label">LoRA</span>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={formDisabled}
                                    icon={<IconPlusOutlineRegular size={14} />}
                                    onClick={() =>
                                      updateWorkflow(workflow.id, {
                                        simple: {
                                          ...workflow.simple,
                                          loras: [...workflow.simple.loras, { name: '', strength: 1 }],
                                        },
                                      })
                                    }
                                  >
                                    添加 LoRA
                                  </Button>
                                </div>
                                {workflow.simple.loras.map((lora, index) => (
                                  <div className="airp-studio-inline-row" key={index}>
                                    <LabeledInput
                                      label={`LoRA ${index + 1}`}
                                      value={lora.name}
                                      options={comfyOptions?.loras}
                                      disabled={formDisabled}
                                      onChange={name =>
                                        updateWorkflow(workflow.id, {
                                          simple: {
                                            ...workflow.simple,
                                            loras: workflow.simple.loras.map((item, i) =>
                                              i === index ? { ...item, name } : item,
                                            ),
                                          },
                                        })
                                      }
                                    />
                                    <LabeledNumber
                                      label="LoRA 权重"
                                      value={lora.strength}
                                      min={-10}
                                      step={0.1}
                                      disabled={formDisabled}
                                      onChange={strength =>
                                        updateWorkflow(workflow.id, {
                                          simple: {
                                            ...workflow.simple,
                                            loras: workflow.simple.loras.map((item, i) =>
                                              i === index ? { ...item, strength } : item,
                                            ),
                                          },
                                        })
                                      }
                                    />
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      aria-label="移除 LoRA"
                                      disabled={formDisabled}
                                      icon={<IconTrashOutlineRegular size={14} />}
                                      onClick={() =>
                                        updateWorkflow(workflow.id, {
                                          simple: {
                                            ...workflow.simple,
                                            loras: workflow.simple.loras.filter((_, i) => i !== index),
                                          },
                                        })
                                      }
                                    />
                                  </div>
                                ))}
                              </div>
                            </Collapsible>
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
              </div>
            </div>
          </div>
        )}

        {(draft.activeBackend === 'openai-images' || draft.activeBackend === 'gemini') && (
          <div className="airp-studio-stack">
            <div className="airp-studio-subsection">
              <div className="airp-studio-section-head">
                <h4>在线渠道</h4>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={formDisabled}
                  icon={<IconPlusOutlineRegular size={14} />}
                  onClick={addOnline}
                >
                  添加在线渠道
                </Button>
              </div>
              <div className="airp-studio-bar">
                <div className="airp-studio-bar-select">
                  <span className="airp-studio-label">当前在线服务渠道</span>
                  <SelectMenu
                    ariaLabel="当前渠道"
                    disabled={formDisabled || draft.onlineChannels.length === 0}
                    placeholder="请先添加在线渠道"
                    value={draft.activeOnlineChannelId}
                    options={draft.onlineChannels.map(channel => ({ value: channel.id, label: channel.name }))}
                    onChange={activeOnlineChannelId => {
                      const channel = draft.onlineChannels.find(item => item.id === activeOnlineChannelId);
                      if (channel) {
                        updateDraft({
                          activeOnlineChannelId,
                          activeBackend: channel.protocol === 'openai-images' ? 'openai-images' : 'gemini',
                        });
                      }
                    }}
                  />
                </div>
              </div>

              <div className="airp-studio-entry-list">
            {draft.onlineChannels.map(channel => {
              const cardKey = `online:${channel.id}`;
              const isOpen = openCards[cardKey] ?? channel.id === draft.activeOnlineChannelId;
              return (
                <div key={channel.id} className="airp-entry airp-studio-entry">
                  <div className="airp-entry-head">
                    <button
                      type="button"
                      className="airp-entry-open"
                      aria-expanded={isOpen}
                      onClick={() => setOpenCards(prev => ({ ...prev, [cardKey]: !isOpen }))}
                    >
                      <IconChevronRightOutlineRegular
                        size={14}
                        className={isOpen ? 'airp-studio-chevron-open' : undefined}
                      />
                      <div className="airp-entry-identity">
                        <span className="airp-entry-title">{channel.name || '未命名渠道'}</span>
                        <span className="airp-entry-subtitle">
                          {channel.model} · {channel.width}×{channel.height}
                        </span>
                      </div>
                    </button>
                    {channel.id === draft.activeOnlineChannelId && <Tag tone="info">当前启用</Tag>}
                    <Button
                      size="sm"
                      variant="ghost"
                      title="删除渠道"
                      aria-label={`删除 ${channel.name}`}
                      disabled={formDisabled}
                      icon={<IconTrashOutlineRegular size={14} />}
                      onClick={() => {
                        const onlineChannels = draft.onlineChannels.filter(item => item.id !== channel.id);
                        updateDraft({
                          onlineChannels,
                          activeOnlineChannelId:
                            draft.activeOnlineChannelId === channel.id
                              ? (onlineChannels[0]?.id ?? '')
                              : draft.activeOnlineChannelId,
                        });
                      }}
                    />
                  </div>

                  {isOpen && (
                    <div className="airp-entry-form airp-studio-stack">
                      <div className="airp-resource-fields">
                        <LabeledInput
                          label="渠道名称"
                          value={channel.name}
                          disabled={formDisabled}
                          onChange={name => updateOnline(channel.id, { name })}
                        />
                        <LabeledInput
                          label="服务地址（Base URL）"
                          value={channel.baseUrl}
                          disabled={formDisabled}
                          onChange={baseUrl => updateOnline(channel.id, { baseUrl })}
                        />
                        <div className="airp-studio-field">
                          <span className="airp-studio-label">接口协议</span>
                          <SelectMenu
                            ariaLabel="协议"
                            disabled={formDisabled}
                            value={channel.protocol}
                            options={[
                              { value: 'openai-images', label: 'OpenAI 生图接口' },
                              { value: 'gemini', label: 'Gemini 原生接口' },
                              { value: 'gemini-chat', label: 'Gemini 对话兼容接口' },
                            ]}
                            onChange={value => {
                              const protocol = value as OpenAiImageChannelConfig['protocol'];
                              const onlineChannels = draft.onlineChannels.map(item =>
                                item.id === channel.id ? { ...item, protocol } : item,
                              );
                              updateDraft({
                                onlineChannels,
                                ...(draft.activeOnlineChannelId === channel.id
                                  ? { activeBackend: protocol === 'openai-images' ? 'openai-images' : 'gemini' }
                                  : {}),
                              });
                            }}
                          />
                        </div>
                        <LabeledInput
                          label="模型名称"
                          value={channel.model}
                          disabled={formDisabled}
                          onChange={model => updateOnline(channel.id, { model })}
                        />
                        <div className="airp-studio-field">
                          <span className="airp-studio-label">密钥传递方式</span>
                          <SelectMenu
                            ariaLabel="密钥传递方式"
                            disabled={formDisabled}
                            value={channel.authMode}
                            options={[
                              { value: 'bearer', label: 'Bearer 请求头' },
                              { value: 'x-goog-api-key', label: 'Google API Key 请求头' },
                              { value: 'none', label: '无需密钥' },
                            ]}
                            onChange={authMode =>
                              updateOnline(channel.id, { authMode: authMode as OpenAiImageChannelConfig['authMode'] })
                            }
                          />
                        </div>
                        <div className="airp-studio-field">
                          <span className="airp-studio-label">画面构思预设</span>
                          <SelectMenu
                            ariaLabel="画面构思预设"
                            disabled={formDisabled || presetOptions.length === 0}
                            placeholder={presetOptions.length ? '请选择生图专用预设' : '请先在左侧「预设」中创建或导入'}
                            value={channel.promptPresetId}
                            options={presetOptions}
                            onChange={promptPresetId => updateOnline(channel.id, { promptPresetId })}
                          />
                        </div>
                        <LabeledNumber
                          label="画面宽度（像素）"
                          value={channel.width}
                          min={64}
                          disabled={formDisabled}
                          onChange={width => updateOnline(channel.id, { width })}
                        />
                        <LabeledNumber
                          label="画面高度（像素）"
                          value={channel.height}
                          min={64}
                          disabled={formDisabled}
                          onChange={height => updateOnline(channel.id, { height })}
                        />
                        {channel.protocol === 'openai-images' && (
                          <div className="airp-studio-field">
                            <span className="airp-studio-label">Quality</span>
                            <SelectMenu
                              ariaLabel="Quality"
                              disabled={formDisabled}
                              value={channel.quality ?? 'auto'}
                              options={[
                                { value: 'auto', label: '自动' },
                                { value: 'low', label: '快速（标准）' },
                                { value: 'medium', label: '均衡（清晰）' },
                                { value: 'high', label: '精细（高质量）' },
                              ]}
                              onChange={quality =>
                                updateOnline(channel.id, { quality: quality as OpenAiImageChannelConfig['quality'] })
                              }
                            />
                          </div>
                        )}
                      </div>

                      {channel.authMode !== 'none' &&
                        renderSecretField(`online:${channel.id}`, Boolean(channel.hasKey), '渠道接口密钥')}

                    </div>
                  )}
                </div>
              );
            })}
              </div>
            </div>
          </div>
        )}
          </div>
        </div>
      </section>

      <section className="airp-studio-group">
        <div className="airp-studio-group-head">
          <div>
            <h3>聊天显示偏好</h3>
            <p>控制聊天消息中配图的展示尺寸，默认以纯净无边框大图呈现。</p>
          </div>
        </div>

        <div className="airp-studio-card">
        <div className="airp-global-settings">
          <div className="airp-setting">
            <div className="airp-setting-text">
              <span className="airp-setting-title">配图显示宽度</span>
              <span className="airp-setting-desc">图片会保持原始长宽比自动缩放，不会裁切画面。</span>
            </div>
            <div className="airp-global-settings-control">
              <SelectMenu
                ariaLabel="配图显示宽度"
                disabled={formDisabled}
                align="end"
                value={draft.ui.displaySize}
                options={[
                  { value: 'small', label: '紧凑（最大 360px）' },
                  { value: 'medium', label: '适中（最大 540px）' },
                  { value: 'large', label: '宽幅（最大 760px）' },
                  { value: 'full', label: '铺满消息宽度' },
                ]}
                onChange={displaySize =>
                  updateDraft({ ui: { ...draft.ui, displaySize: displaySize as ImageSettingsData['ui']['displaySize'] } })
                }
              />
            </div>
          </div>

          <div className="airp-setting-toggle">
            <div className="airp-setting-text">
              <span className="airp-setting-title">默认收起配图</span>
              <span className="airp-setting-desc">开启后正文中先显示「查看配图」小按钮，点击后再展开画面。</span>
            </div>
            <Switch
              label="默认收起配图"
              checked={draft.ui.autoCollapse}
              disabled={formDisabled}
              onChange={autoCollapse => updateDraft({ ui: { ...draft.ui, autoCollapse } })}
            />
          </div>
        </div>
        </div>
      </section>

      {!bindings && saveStatus !== 'idle' && (
        <footer className="airp-studio-sticky-footer">
          <EditorFooter
            status={saveStatus}
            compact
            canSave={dirty}
            saveLabel="保存生图设置"
            onSave={() => void runAction(saveDraft)}
            extra={
              <Button size="sm" variant="ghost" disabled={formDisabled || !dirty} onClick={resetDraft}>
                撤销修改
              </Button>
            }
          />
        </footer>
      )}
    </div>
  );
}

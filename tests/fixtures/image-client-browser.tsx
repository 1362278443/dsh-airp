import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment';
import { JsonBlock, MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives';
import type { AssistantBlock } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { ChatNodeViewProps, MessageImagesProps } from '@deepseek-ai/dsh-client-ui-chat/client';
import { Controller } from '../../src/client/core/controller.js';
import { GlobalSettings } from '../../src/client/core/GlobalSettings.js';
import { NativeMessageContent } from '../../src/client/chat/NativeMessageContent.js';
import { NativeMessageImages } from '../../src/client/images/NativeMessageImages.js';
import { ImageStudioPage } from '../../src/client/images/ImageStudioPage.js';
import { AppearancePanel } from '../../src/client/images/AppearancePanel.js';
import { ImageController, imageTargetKey, useImageState, type AppearanceDelta, type ImageRpc } from '../../src/client/images/image-controller.js';
import { planStatusBlock, projectIllustrations } from '../../src/client/images/image-projection.js';
import { DEFAULT_IMAGE_SETTINGS, IMAGE_MARKER_GROUP } from '../../src/shared/images/tool-schema.js';
import type {
  GlobalCharacterAppearanceEntry, IllustrationSlot, ImageJobStatus, ImageSettingsData,
  ReferenceImageEntry, SessionCharAppearanceBaseline,
} from '../../src/shared/images/types.js';
import { PresetEditor } from '../../src/client/resources/preset/PresetEditor.js';
import type { ResourceScreen } from '../../src/client/resources/resource-controller.js';
import { styles } from '../../src/client/styles.js';

const target = { sessionId: 'session', messageId: 'message', candidateId: 'candidate' };
let renderId = '3a095f2e-83f7-4c2f-9828-c80ca70e7f92';
const imageShapes = {
  portrait: { renderId, width: 832, height: 1216 },
  landscape: { renderId: '3a095f2e-83f7-4c2f-9828-c80ca70e7f93', width: 1216, height: 832 },
  square: { renderId: '3a095f2e-83f7-4c2f-9828-c80ca70e7f94', width: 1024, height: 1024 },
};
const ordinary: ImageAttachmentRef = {
  attachmentId: 'ordinary-image' as ImageAttachmentRef['attachmentId'],
  mediaType: 'image/png',
  bytes: 68,
  width: 1,
  height: 1,
};

let slot: IllustrationSlot = {
  id: 'slot',
  prompt: 'private image prompt',
  paragraphIndex: 1,
  anchorText: 'Second paragraph.',
  status: 'pending',
  currentRenderId: null,
  renders: [],
};
let jobs: ImageJobStatus[] = [
  { ...target, key: 'job', kind: 'slot', slotId: 'slot', phase: 'generating', percent: 40, startedAt: 1 },
];
const fixturePresets = [{ id: 'image-preset-1', name: '生图专用预设' }];
const fixtureWorldbooks = [
  { id: 'image-wb-1', name: '生图构图词典' },
  { id: 'image-wb-2', name: '主对话全局设定' },
];
const globalAppearance = (name: string, enabled = true): GlobalCharacterAppearanceEntry => ({
  name,
  fields: { hair: '全局长发' },
  scope: 'global',
  enabled,
  locked: true,
  updatedAt: 1,
});
let appearanceBaseline: SessionCharAppearanceBaseline = {
  v: 1,
  entries: {
    本局覆盖角色: { name: '本局覆盖角色', fields: { hair: '本局短发' }, scope: 'session', locked: false, updatedAt: 1 },
  },
  deletedNames: ['本局移除角色'],
};
const fixtureReference: ReferenceImageEntry = {
  id: 'fixture-reference', name: '参考图角色', group: '', tags: [], mediaType: 'image/png', bytes: 68, createdAt: 1,
};
const latentSettingsOnly = new URLSearchParams(window.location.search).has('latent-settings');
const imageMacrosOnly = new URLSearchParams(window.location.search).has('image-macros');
const studioOnly = latentSettingsOnly || imageMacrosOnly;
const appearanceDeltaMode = new URLSearchParams(window.location.search).get('appearance-deltas');
const appearanceDeltas: AppearanceDelta[] = [];
if (appearanceDeltaMode === 'empty' || appearanceDeltaMode === 'mixed') {
  appearanceDeltas.push({ messageId: 'cleared-floor', candidateId: 'cleared-candidate', delta: { v: 1, ops: [] } });
}
if (appearanceDeltaMode === 'changed' || appearanceDeltaMode === 'mixed') {
  appearanceDeltas.push({ messageId: 'changed-floor', candidateId: 'changed-candidate', delta: { v: 1, ops: [
    { op: 'new', name: '剧情变化角色', fields: { hair: '银色长发', outfit: '蓝色外套' }, createdAt: 1 },
    { op: 'set', name: '剧情变化角色', fields: { hair: '红色短发', outfit: '白色长裙' }, createdAt: 2 },
  ] } });
}
let latentKey = localStorage.getItem('image-client-latent-key') ?? '';
const savedSettings = localStorage.getItem('image-client-settings');
let settings: ImageSettingsData = savedSettings ? JSON.parse(savedSettings) : {
  ...structuredClone(DEFAULT_IMAGE_SETTINGS),
  globalAppearances: {
    全局常驻角色: globalAppearance('全局常驻角色'),
    停用全局角色: globalAppearance('停用全局角色', false),
    本局覆盖角色: globalAppearance('本局覆盖角色'),
    本局移除角色: globalAppearance('本局移除角色'),
  },
  latent: structuredClone(DEFAULT_IMAGE_SETTINGS.latent),
  nai: {
    ...structuredClone(DEFAULT_IMAGE_SETTINGS.nai),
    endpoints: structuredClone(DEFAULT_IMAGE_SETTINGS.nai.endpoints).map(endpoint => ({ ...endpoint, hasKey: true })),
    plans: structuredClone(DEFAULT_IMAGE_SETTINGS.nai.plans).map(plan => ({ ...plan, promptPresetId: 'image-preset-1' })),
  },
};
const persistSettings = () => localStorage.setItem('image-client-settings', JSON.stringify(settings));
let appearanceSaveError = '';
let presetData = {
  prompts: [{ identifier: 'rules', name: '规则', role: 'system', content: 'Illustrate.' }],
  prompt_order: [{ character_id: 100001, order: [{ identifier: 'rules', enabled: true }] }],
};
const presetScreen: ResourceScreen = {
  section: 'prompts',
  presetList: 'order',
  showHidden: false,
  query: '',
  status: 'all',
  sort: 'original',
  page: 0,
  pageSize: 25,
  expanded: new Set(),
  selected: new Set(),
  scrollTop: 0,
  rowKeys: new WeakMap(),
};
let redraws = 0;
let planRetries = 0;
let galleryDeleted = false;
let studioOpenedCount = 0;

const rpc: ImageRpc = async (op, input) => {
  switch (op) {
    case 'image.getSettings':
      return { settings: structuredClone(settings), revision: '1' } as never;
    case 'image.saveSettings':
      if ('settings' in input) settings = structuredClone(input.settings);
      if ('secrets' in input && input.secrets?.latent?.trim()) {
        latentKey = input.secrets.latent.trim();
        localStorage.setItem('image-client-latent-key', latentKey);
        settings.latent = { ...settings.latent, hasKey: true, keyMask: `…${latentKey.slice(-4)}` };
      }
      persistSettings();
      return { settings: structuredClone(settings), revision: '2' } as never;
    case 'image.listAvailableModels':
      return { models: Array.from({ length: 10 }, (_, index) => ({ provider: 'fixture', model: `model-${index}`, label: `测试模型 ${index}` })) } as never;
    case 'image.runtimeStatus':
      return { jobs, slots: [{ ...target, sessionRevision: 1, slots: [slot] }], planResults: [] } as never;
    case 'image.planMessage':
      planRetries++;
      return { jobs } as never;
    case 'image.cancelJob':
      return { ok: true } as never;
    case 'image.generateSlot':
      redraws++;
      slot = { ...slot, status: 'pending' };
      jobs = [{ ...target, key: 'redraw', kind: 'slot', slotId: 'slot', phase: 'queued', startedAt: 2 }];
      return { jobs } as never;
    case 'image.updateSlotPrompt':
      if ('prompt' in input && typeof input.prompt === 'string') slot = { ...slot, prompt: input.prompt };
      return { slot } as never;
    case 'image.comfyCatalog':
      return {
        options: {
          checkpoints: ['checkpoint.safetensors'],
          vaes: ['vae.safetensors'],
          clips: ['clip.safetensors'],
          loras: ['lora.safetensors'],
          samplers: ['euler'],
          schedulers: ['normal'],
        },
      } as never;
    case 'image.getRenderMeta': {
      if (!('renderId' in input) || input.renderId !== renderId) throw new Error('Unexpected recipe image ID');
      return { meta: { backend: 'nai', model: 'fixture', prompt: slot.prompt, width: 832, height: 1216, createdAt: 1 } } as never;
    }
    case 'image.listGallery':
      return {
        renders:
          slot.renders.length && !galleryDeleted
            ? [
                {
                  renderId,
                  characterId: 'character',
                  characterName: '测试角色',
                  ...target,
                  slotId: 'slot',
                  ext: 'png',
                  mediaType: 'image/png',
                  bytes: 68,
                  width: 1,
                  height: 1,
                  createdAt: 1,
                  meta: { backend: 'nai', model: 'fixture', prompt: slot.prompt, width: 1, height: 1, createdAt: 1 },
                },
              ]
            : [],
      } as never;
    case 'image.deleteGalleryRenders':
      galleryDeleted = true;
      return { deleted: [renderId] } as never;
    case 'image.listAppearances':
      return { global: structuredClone(settings.globalAppearances), baseline: structuredClone(appearanceBaseline), deltas: structuredClone(appearanceDeltas) } as never;
    case 'image.listReferences':
      return { references: [fixtureReference] } as never;
    case 'image.extractAppearanceFromReference':
      return { fields: { hair: '栗色短发' } } as never;
    case 'image.saveAppearance': {
      if ('entry' in input) {
        if (appearanceSaveError) {
          const message = appearanceSaveError;
          appearanceSaveError = '';
          throw new Error(message);
        }
        const entry = structuredClone(input.entry);
        if (entry.scope === 'global') {
          if (typeof entry.enabled !== 'boolean') throw new Error('Global appearance requires enabled');
          const globalEntry: GlobalCharacterAppearanceEntry = { ...entry, enabled: entry.enabled };
          settings = { ...settings, globalAppearances: { ...settings.globalAppearances, [entry.name]: globalEntry } };
          persistSettings();
        } else {
          appearanceBaseline = {
            ...appearanceBaseline,
            entries: { ...appearanceBaseline.entries, [entry.name]: entry },
            deletedNames: appearanceBaseline.deletedNames?.filter(name => name !== entry.name),
          };
        }
        return { entry } as never;
      }
      throw new Error('Missing appearance entry');
    }
    case 'image.deleteAppearance': {
      if ('scope' in input) {
        if (input.scope === 'global') {
          const next = { ...settings.globalAppearances };
          delete next[input.name];
          settings = { ...settings, globalAppearances: next };
          persistSettings();
        } else {
          const next = { ...appearanceBaseline.entries };
          delete next[input.name];
          appearanceBaseline = {
            ...appearanceBaseline,
            entries: next,
            deletedNames: [...new Set([...(appearanceBaseline.deletedNames ?? []), input.name])],
          };
        }
      }
      return { ok: true } as never;
    }
    default:
      throw new Error(`Unexpected fixture RPC ${op}`);
  }
};

const imageController = new ImageController(rpc);
const controller = new Controller();
controller.update({
  bootstrap: {
    assets: [],
    sessions: [],
    settings: {
      revision: 1,
      contentHash: '0'.repeat(64),
      updatedAt: 1,
      data: {
        defaultPresetId: null,
        defaultPersonaId: null,
        worldbookIds: [],
        characterWorldbooks: {},
        worldInfo: {
          scanDepth: 4,
          contextPercent: 25,
          tokenBudget: 2048,
          minActivations: 0,
          maxDepth: 0,
          maxRecursionSteps: 2,
          includeNames: true,
          recursive: true,
          caseSensitive: false,
          matchWholeWords: false,
          useGroupScoring: false,
          alertOnOverflow: false,
          insertionStrategy: 0,
        },
      },
    },
  },
});

const nativeImages = (props: MessageImagesProps) => (
  <div data-original-image-group>
    {props.images.map((image, index) => (
      <img
        key={index}
        data-original-image
        src={'attachment' in image ? '/ordinary.png' : image.preview.url}
        alt="ordinary DSH image"
      />
    ))}
  </div>
);

function Body({ blocks }: { blocks: readonly AssistantBlock[] }) {
  return (
    <article>
      {blocks.map((block, index) =>
        block.kind === 'text' ? (
          <MarkdownText key={index} text={block.text} />
        ) : block.kind === 'image' ? (
          <NativeMessageImages
            key={index}
            controller={controller}
            imageController={imageController}
            Original={nativeImages}
            images={[{ attachment: block.attachment }]}
            loadImage={async () => '/ordinary.png'}
            align="start"
          />
        ) : block.kind === 'other' ? (
          <JsonBlock key={index} payload={block.block} label="unknown" truncatedLabel={() => ''} />
        ) : null,
      )}
    </article>
  );
}

const Original = ({ node }: ChatNodeViewProps) => <Body blocks={node.kind === 'assistant-step' ? node.data.blocks : []} />;

function App() {
  const state = useImageState(imageController);
  const [, setTick] = useState(0);
  const current = state.slots[0]?.slots[0] ?? slot;
  const blocks = [
    ...projectIllustrations(
      '<think_nya>Fixture reasoning.</think_nya>\n\n<game>\n\nFirst paragraph.\n\nSecond <em>paragraph.</em>\n\nAfter paragraph.\n\n</game>\n\n<summary>Fixture summary.</summary>',
      [current],
      target,
      state.missingRenders,
    ),
  ];
  const activePlanJob = state.jobs.find(item => item.kind === 'plan' && item.sessionId === target.sessionId && item.messageId === target.messageId && item.candidateId === target.candidateId);
  const activePlanResult = state.planResults.find(item => item.sessionId === target.sessionId && item.messageId === target.messageId && item.candidateId === target.candidateId);
  const planOutcome = activePlanResult?.outcome ?? (activePlanResult?.error ? 'error' : activePlanResult?.slotIds.length ? 'planned' : 'empty');
  if (activePlanJob || (activePlanResult && !imageController.isPlanDismissed(target, activePlanResult.completedAt) &&
    (planOutcome !== 'planned' || state.expandedPlans.has(imageTargetKey(target))))) {
    blocks.push(planStatusBlock(target));
  }
  return (
    <div
      style={{
        '--dsw-font-family': '"Inter", "PingFang SC", "Noto Sans CJK SC", system-ui, sans-serif',
        '--ds-font-family-code': '"JetBrains Mono", ui-monospace, monospace',
        '--dsw-alias-bg-layer-1': '#ffffff',
        '--dsw-alias-bg-layer-2': '#f6f7f9',
        '--dsw-alias-bg-module-platform': '#f2f4f7',
        '--dsw-alias-settings-card-fill': '#ffffff',
        '--dsw-alias-settings-card-stroke': '#e3e6ec',
        '--dsw-alias-border-l2': '#eceef2',
        '--dsw-alias-border-l3': '#dfe3eb',
        '--dsw-alias-border-l4': '#cfd5e0',
        '--dsw-alias-label-primary': '#161922',
        '--dsw-alias-label-secondary': '#525866',
        '--dsw-alias-label-tertiary': '#868c98',
        '--dsw-alias-brand-primary': '#4d6bfe',
        '--dsw-alias-state-business-primary': '#4d6bfe',
        '--dsw-alias-label-primary-foreground': '#ffffff',
        '--dsw-alias-switch-thumb': '#ffffff',
        '--dsw-alias-state-error-primary': '#d92d20',
        '--dsw-alias-state-warn-primary': '#dc6803',
        '--dsw-alias-interactive-bg-hover': 'rgba(22, 25, 34, 0.05)',
        '--dsw-radius-sm': '6px',
        '--dsw-radius-md': '8px',
        '--dsw-radius-lg': '12px',
        background: '#ffffff',
        padding: '16px',
      } as React.CSSProperties}
    >
      <style>{styles}</style>
      {!studioOnly && <>
      <section id="plugin-settings">
        <GlobalSettings
          state={controller.snapshot()}
          controller={controller}
          imageController={imageController}
          onOpenImageStudio={() => {
            studioOpenedCount++;
            setTick(v => v + 1);
          }}
          close={() => {}}
          inline
        />
      </section>
      <section id="message" style={{ maxWidth: 680, margin: '24px auto' }}>
        <NativeMessageContent
          Original={Original}
          controller={controller}
          imageController={imageController}
          sessionId={target.sessionId}
          messageId={target.messageId}
          candidateId={target.candidateId}
          native={{ node: { kind: 'assistant-step', data: { blocks } } } as never}
        />
        <NativeMessageImages
          controller={controller}
          imageController={imageController}
          Original={nativeImages}
          images={[{ attachment: ordinary }, { preview: { url: '/ordinary.png', name: 'preview' } }]}
          loadImage={async () => '/ordinary.png'}
          align="end"
          compact
        />
      </section>
      </>}
      <section id="studio" style={{ height: studioOnly ? 1400 : 720, display: 'flex' }}>
        <ImageStudioPage
          controller={imageController}
          presets={fixturePresets}
          worldbooks={fixtureWorldbooks}
          onOpenPresets={() => {
            studioOpenedCount++;
            setTick(v => v + 1);
          }}
        />
      </section>
      {!studioOnly && <>
      <section id="appearance-sidebar" style={{ maxWidth: 420, margin: '24px auto' }}>
        <AppearancePanel controller={imageController} sessionController={controller} sessionId={target.sessionId} />
      </section>
      <section id="preset-editor" style={{ marginTop: 24 }}>
        <PresetEditor
          data={presetData}
          selectedOrder={0}
          change={next => {
            presetData = next as typeof presetData;
            setTick(v => v + 1);
          }}
          selectOrder={() => {}}
          screen={presetScreen}
          updateScreen={patch => {
            Object.assign(presetScreen, patch);
            setTick(v => v + 1);
          }}
          extraMarkerGroups={state.settings?.enabled ? [IMAGE_MARKER_GROUP] : undefined}
        />
      </section>
      </>}
    </div>
  );
}

Object.assign(window, {
  imageFixture: {
    complete: async (shape: keyof typeof imageShapes = 'portrait') => {
      const image = imageShapes[shape];
      renderId = image.renderId;
      jobs = [];
      slot = {
        ...slot,
        status: 'ready',
        currentRenderId: renderId,
        renders: [
          {
            renderId,
            promptHash: 'hash',
            backend: 'nai',
            createdAt: 1,
            mediaType: 'image/png',
            bytes: 68,
            width: image.width,
            height: image.height,
          },
        ],
      };
      await imageController.refreshRuntime();
    },
    redrawCount: () => redraws,
    planRetryCount: () => planRetries,
    studioOpenedCount: () => studioOpenedCount,
    settings: () => settings,
    latentKey: () => latentKey,
    watchSession: () => imageController.observeSessionActivity(target.sessionId),
    failAppearanceSave: (message: string) => { appearanceSaveError = message; },
    dispose: () => {
      controller.dispose();
      imageController.dispose();
    },
  },
});

void imageController.loadSettings();
if (!studioOnly) void imageController.refreshRuntime();
createRoot(document.getElementById('root')!).render(<App />);

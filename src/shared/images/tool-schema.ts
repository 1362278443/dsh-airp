import type { JsonObject } from '../core/model.js';
import type { IllustrationSlot, ImageBackendKind, ImageDynamicMarkerTemplates, ImageSettingsData } from './types.js';

export const GENERATE_IMAGE_TOOL_NAME = 'generate_image';
export const UPDATE_APPEARANCE_TOOL_NAME = 'update_character_appearance';

export const IMAGE_DYNAMIC_MARKERS: Record<string, string> = {
  imageAppearances: '角色形象档案',
  imageTargetStory: '目标剧情正文',
  imageInstruction: '生图补充要求',
  imageConstraints: '生图运行约束',
};
export const IMAGE_MARKER_GROUP = {
  id: 'image',
  label: '剧情配图动态内容',
  markers: IMAGE_DYNAMIC_MARKERS,
} as const;
export type ImageTaskKind = 'background-plan' | 'rewrite-slot' | 'foreground';
export const DEFAULT_IMAGE_DYNAMIC_TEMPLATES: ImageDynamicMarkerTemplates = {
  appearancesWrapper: '{{items}}',
  appearanceItem: '{{name}}{{#aliases}} (aliases: {{aliases}}){{/aliases}}{{#locked}} [locked]{{/locked}}: {{tags}}',
  targetStoryPlan: '{{story}}',
  targetStoryRewrite: '{{story}}\n\n{{slot}}',
  instruction: '{{instruction}}',
  constraints: [
    '{{#isBackgroundPlan}}任务模式：后台规划{{/isBackgroundPlan}}{{#isRewrite}}任务模式：单图重写（最多 1 次调用）{{/isRewrite}}{{#isForeground}}任务模式：前台随文配图{{/isForeground}}',
    '{{#maxImages}}本次最多生成 {{maxImages}} 张图片。{{/maxImages}}',
    '{{#supportsCharacters}}当前后端支持多角色分写 `characters`，不传 `negative`。{{/supportsCharacters}}{{#supportsNegative}}当前后端支持可选 `negative`，不传 `characters`。{{/supportsNegative}}',
  ].join('\n'),
};
export function renderImageTemplate(
  template: string,
  vars: Readonly<Record<string, string | number | boolean | undefined>>,
): string {
  const truthy = (key: string): boolean => {
    const value = vars[key];
    return typeof value === 'boolean' ? value : value !== undefined && String(value).trim().length > 0;
  };
  const withSections = template.replace(
    /\{\{([#^])([a-zA-Z0-9_]+)\}\}([\s\S]*?)\{\{\/\2\}\}/g,
    (_match, kind: string, key: string, body: string) => ((kind === '#') === truthy(key) ? body : ''),
  );
  return withSections
    .replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_match, key: string) => {
      const value = vars[key];
      return value === undefined ? '' : String(value);
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
export function formatImageConstraints(
  input: { task: ImageTaskKind; backend: ImageBackendKind; maxImages?: number },
  template = DEFAULT_IMAGE_DYNAMIC_TEMPLATES.constraints,
): string {
  if (!template.trim()) return '';
  return renderImageTemplate(template, {
    task: input.task,
    isBackgroundPlan: input.task === 'background-plan',
    isRewrite: input.task === 'rewrite-slot',
    isForeground: input.task === 'foreground',
    backend: input.backend,
    maxImages: input.maxImages,
    supportsCharacters: input.backend === 'nai',
    supportsNegative: input.backend !== 'nai',
  });
}
export function formatImageTargetStory(
  input: { task: 'background-plan' | 'rewrite-slot'; text: string; slot?: Pick<IllustrationSlot, 'prompt' | 'negative' | 'characters'> },
  templates: Pick<ImageDynamicMarkerTemplates, 'targetStoryPlan' | 'targetStoryRewrite'> = DEFAULT_IMAGE_DYNAMIC_TEMPLATES,
): string {
  if (input.task === 'background-plan') {
    if (!templates.targetStoryPlan.trim()) return '';
    const story = input.text.split(/\n\s*\n/).map(value => value.trim()).filter(Boolean).map((value, index) => `${value}⟦P${index + 1}⟧`).join('\n\n');
    if (!story) return '';
    return renderImageTemplate(templates.targetStoryPlan, { story, rawStory: input.text });
  }
  if (!templates.targetStoryRewrite.trim()) return '';
  const slot = input.slot ? { prompt: input.slot.prompt, negative: input.slot.negative, characters: input.slot.characters } : {};
  return renderImageTemplate(templates.targetStoryRewrite, {
    story: input.text,
    slot: JSON.stringify(slot),
    prompt: input.slot?.prompt ?? '',
    negative: input.slot?.negative ?? '',
    characters: input.slot?.characters ? JSON.stringify(input.slot.characters) : '',
  });
}
export function formatImageInstruction(instruction: string | undefined, template = DEFAULT_IMAGE_DYNAMIC_TEMPLATES.instruction): string {
  const value = instruction?.trim() ?? '';
  if (!value || !template.trim()) return '';
  return renderImageTemplate(template, { instruction: value });
}

export interface ImageToolSchema {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, JsonObject>;
    required: string[];
    additionalProperties: false;
  };
}

export function buildGenerateImageToolSchema(backend: ImageBackendKind, mode: 'foreground' | 'background'): ImageToolSchema {
  const properties: Record<string, JsonObject> = {
    prompt: { type: 'string', minLength: 1, ...(backend === 'latent' ? { maxLength: 2000 } : {}), description: 'Visual prompt for the illustration.' },
  };
  const required = ['prompt'];
  if (backend === 'nai') {
    properties.characters = {
      type: 'array',
      description: 'Separate NovelAI character captions for named characters in this scene.',
      items: {
        type: 'object',
        properties: { name: { type: 'string', minLength: 1 }, prompt: { type: 'string', minLength: 1 } },
        required: ['name', 'prompt'],
        additionalProperties: false,
      },
    };
  } else {
    properties.negative = { type: 'string', ...(backend === 'latent' ? { maxLength: 2000 } : {}), description: 'Optional details to exclude from the image.' };
  }
  if (mode === 'background') {
    properties.paragraph = { type: 'string', pattern: '^P[1-9][0-9]*$', description: 'The paragraph marker for this scene, such as P1 or P2.' };
    required.push('paragraph');
  }
  return {
    name: GENERATE_IMAGE_TOOL_NAME,
    description: 'Submit an illustration for asynchronous generation.',
    parameters: { type: 'object', properties, required, additionalProperties: false },
  };
}

export function buildUpdateAppearanceToolSchema(): ImageToolSchema {
  const properties: Record<string, JsonObject> = {};
  for (const field of ['fandom', 'sex', 'hair', 'eyes', 'skin', 'body', 'extra', 'outfit']) properties[field] = { type: 'string' };
  return {
    name: UPDATE_APPEARANCE_TOOL_NAME,
    description: 'Create or update a character appearance record.',
    parameters: {
      type: 'object',
      properties: {
        op: { type: 'string', enum: ['new', 'set'] },
        name: { type: 'string', minLength: 1 },
        aliases: { type: 'array', items: { type: 'string', minLength: 1 } },
        fields: { type: 'object', properties, additionalProperties: false },
      },
      required: ['op', 'name', 'fields'],
      additionalProperties: false,
    },
  };
}

export const DEFAULT_IMAGE_SETTINGS: ImageSettingsData = {
  enabled: false,
  autoMode: 'background',
  plannerModel: null,
  recentAiFloors: 2,
  includeVariables: false,
  worldbookIds: [],
  maxImagesPerFloor: 2,
  referenceMode: 'auto',
  activeBackend: 'nai',
  nai: {
    endpoints: [{ id: 'nai-official', name: 'NovelAI official', url: 'https://image.novelai.net', builtin: true, concurrency: 1, hasKey: false }],
    plans: [{
      id: 'nai-default', name: 'NovelAI 4.5', endpointId: 'nai-official', model: 'nai-diffusion-4-5-full', artistId: '',
      width: 832, height: 1216, steps: 28, scale: 5, cfgRescale: 0, sampler: 'k_euler_ancestral', noiseSchedule: 'karras',
      vibeIds: [], promptPresetId: '',
    }],
    activePlanId: 'nai-default',
    artistPresets: [],
  },
  comfyui: { url: 'http://127.0.0.1:8188', authMode: 'none', workflows: [], activeWorkflowId: '' },
  latent: { resolution: 'portrait', steps: 8, sampler: 'euler', scheduler: 'sgm_uniform', promptPresetId: '' },
  onlineChannels: [],
  activeOnlineChannelId: '',
  promptPrefixPresets: [],
  activePromptPrefixPresetId: '',
  dynamicTemplates: DEFAULT_IMAGE_DYNAMIC_TEMPLATES,
  globalAppearances: {},
  ui: { displaySize: 'medium', autoCollapse: false, immersive: false },
};

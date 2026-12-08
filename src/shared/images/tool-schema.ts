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
  appearancesWrapper: '<角色形象档案>\n以下是当前生效的角色外观与服装。每行冒号前是角色名，括号内是同一角色的别名，冒号后是该角色的形象资料。\n{{items}}\n</角色形象档案>',
  appearanceItem: '{{name}}{{#aliases}} (aliases: {{aliases}}){{/aliases}}: {{tags}}',
  targetStoryPlan: '<目标剧情正文>\n以下是本次配图的目标正文。每段末尾的 ⟦P1⟧、⟦P2⟧ 等是段落编号；generate_image 的 paragraph 填对应编号，例如 P1。配图位于所选段落之后。\n{{story}}\n</目标剧情正文>',
  targetStoryRewrite: '<目标剧情正文>\n{{story}}\n</目标剧情正文>\n\n<当前配图提示词>\n{{slot}}\n</当前配图提示词>\n\n依据目标正文和补充要求重写当前配图提示词，通过一次 generate_image 调用提交，保留当前配图的位置。',
  instruction: '<本次生图补充要求>\n{{instruction}}\n</本次生图补充要求>',
  constraints: [
    '<生图运行约束>',
    '{{#isBackgroundPlan}}任务：阅读目标正文，选取适合配图的场景，通过 generate_image 逐张提交，paragraph 对应所选场景的段落编号。{{/isBackgroundPlan}}',
    '{{#isRewrite}}任务：重写当前配图提示词，通过一次 generate_image 调用提交。{{/isRewrite}}',
    '{{#isForeground}}任务：在正文写作过程中选取一个适合配图的场景，通过一次 generate_image 调用提交。图片位于调用时最新的正文段落之后，随后继续正文。{{/isForeground}}',
    '{{#maxImages}}本次最多生成 {{maxImages}} 张图片。{{/maxImages}}',
    '</生图运行约束>',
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
    maxImages: input.task === 'background-plan' ? input.maxImages : 1,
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
    prompt: { type: 'string', minLength: 1, ...(backend === 'latent' ? { maxLength: 2000 } : {}), description: 'Complete positive image prompt in the format specified by the selected image prompt preset.' },
  };
  const required = ['prompt'];
  if (backend === 'nai') {
    properties.characters = {
      type: 'array',
      description: 'Separate prompts for the named characters in this scene. Each entry describes one character.',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', minLength: 1, description: 'Character name or alias used in the story and appearance profiles.' },
          prompt: { type: 'string', minLength: 1, description: 'Character-specific image prompt in the format specified by the selected image prompt preset.' },
        },
        required: ['name', 'prompt'],
        additionalProperties: false,
      },
    };
  } else {
    properties.negative = { type: 'string', ...(backend === 'latent' ? { maxLength: 2000 } : {}), description: 'Optional negative image prompt in the format specified by the selected image prompt preset.' };
  }
  if (mode === 'background') {
    properties.paragraph = { type: 'string', pattern: '^P[1-9][0-9]*$', description: 'Paragraph identifier from the target story. For a paragraph ending in ⟦P1⟧, use P1. The illustration is placed after that paragraph.' };
    required.push('paragraph');
  }
  return {
    name: GENERATE_IMAGE_TOOL_NAME,
    description: 'Submit the prompt for one illustration. Write the prompt according to the selected image prompt preset. The host manages placement and rendering.',
    parameters: { type: 'object', properties, required, additionalProperties: false },
  };
}

export function buildUpdateAppearanceToolSchema(): ImageToolSchema {
  const properties: Record<string, JsonObject> = {
    fandom: { type: 'string', description: 'Character or series identity.' },
    sex: { type: 'string', description: 'Character gender.' },
    hair: { type: 'string', description: 'Hair color and hairstyle.' },
    eyes: { type: 'string', description: 'Eye color and appearance.' },
    skin: { type: 'string', description: 'Skin color and appearance.' },
    body: { type: 'string', description: 'Body type and proportions.' },
    extra: { type: 'string', description: 'Distinctive features such as scars, glasses, ears, or a tail.' },
    outfit: { type: 'string', description: 'Current clothing and its state. Update this field when the character changes outfits.' },
  };
  return {
    name: UPDATE_APPEARANCE_TOOL_NAME,
    description: 'Create or update a session character appearance profile for later illustrations. Use new for a character first added to the profiles; use set for a lasting appearance change or a change of outfit. Per-image pose and expression belong in the image prompt. Global appearance profiles are maintained by the user.',
    parameters: {
      type: 'object',
      properties: {
        op: { type: 'string', enum: ['new', 'set'], description: 'new creates a profile; set replaces the supplied fields in an existing profile and retains its other fields.' },
        name: { type: 'string', minLength: 1, description: 'Character name used in the story, matching an existing name or alias when updating a profile.' },
        aliases: { type: 'array', items: { type: 'string', minLength: 1 }, description: 'Alternative names or nicknames for the same character.' },
        fields: { type: 'object', properties, additionalProperties: false, description: 'Appearance and clothing information using the representation specified by the selected image prompt preset.' },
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
      id: 'nai-default', name: 'NovelAI 4.5', endpointId: 'nai-official', model: 'nai-diffusion-4-5-full',
      width: 832, height: 1216, steps: 28, scale: 5, cfgRescale: 0, sampler: 'k_euler_ancestral', noiseSchedule: 'karras',
      vibeIds: [], promptPresetId: '',
    }],
    activePlanId: 'nai-default',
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

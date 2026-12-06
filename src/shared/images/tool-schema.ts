import type { JsonObject } from '../core/model.js';
import type { ImageBackendKind, ImagePromptBlock, ImagePromptPreset, ImageSettingsData } from './types.js';

export const GENERATE_IMAGE_TOOL_NAME = 'generate_image';
export const UPDATE_APPEARANCE_TOOL_NAME = 'update_character_appearance';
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
    prompt: { type: 'string', minLength: 1, description: 'Describe the scene to illustrate using the selected image prompt preset.' },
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
    properties.negative = { type: 'string', description: 'Optional details to exclude from the image.' };
  }
  if (mode === 'background') {
    properties.paragraph = { type: 'string', pattern: '^P[1-9][0-9]*$', description: 'The paragraph marker for this scene, such as P1 or P2.' };
    required.push('paragraph');
  }
  return {
    name: GENERATE_IMAGE_TOOL_NAME,
    description: 'Create an illustration anchored to the story. Generation runs asynchronously; continue the story after submitting.',
    parameters: { type: 'object', properties, required, additionalProperties: false },
  };
}

export function buildUpdateAppearanceToolSchema(): ImageToolSchema {
  const properties: Record<string, JsonObject> = {};
  for (const field of ['fandom', 'sex', 'hair', 'eyes', 'skin', 'body', 'extra', 'outfit']) properties[field] = { type: 'string' };
  return {
    name: UPDATE_APPEARANCE_TOOL_NAME,
    description: 'Record a character debut or changed visual traits. Send only changed fields for set; never change a locked global appearance.',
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

function promptBlocks(prefix: string, instructions: string): ImagePromptBlock[] {
  const blocks: ImagePromptBlock[] = [{ id: `${prefix}-system`, name: 'Instructions', role: 'system', enabled: true, content: instructions }];
  for (const [slot, name] of [
    ['character', 'Character card'], ['persona', 'Persona'], ['worldbook', 'Worldbook'],
    ['appearances', 'Appearance Library'], ['history', 'Recent story'], ['variables', 'Variables'],
  ] as const) {
    blocks.push({ id: `${prefix}-${slot}`, name, role: 'user', enabled: true, content: '', slot });
  }
  return blocks;
}

export const DEFAULT_IMAGE_PROMPT_PRESETS: ImagePromptPreset[] = [
  {
    id: 'builtin-anime-tags', name: 'Anime tags', builtin: true,
    blocks: promptBlocks('anime', 'Select visually meaningful scenes from the story and call generate_image for each. Write concise, comma-separated anime image tags describing composition, action, setting, lighting, and character appearance. Keep each character’s identity and current outfit consistent with the Appearance Library; never modify [locked] entries. If character captions are available, put each named character’s appearance in characters and the shared scene in prompt. Use paragraph markers when the tool requires paragraph. Do not invent events or include image markup in the story. Use update_character_appearance, when available, for a debut or changed traits, sending only changed fields for set and keeping outfit separate from fixed appearance.'),
  },
  {
    id: 'builtin-natural-language', name: 'Natural language', builtin: true,
    blocks: promptBlocks('natural', 'Select visually meaningful scenes from the story and call generate_image for each. Write a coherent natural-language description of the scene, including subjects, action, composition, environment, lighting, and style. Avoid tag lists and weight syntax. Keep named characters’ identity and current outfit consistent with the Appearance Library; never modify [locked] entries. Use negative only for details to exclude when the tool supports it. Use paragraph markers when the tool requires paragraph. Do not invent events or include image markup in the story. Use update_character_appearance, when available, for a debut or changed traits, sending only changed fields for set and keeping outfit separate from fixed appearance.'),
  },
];

export const DEFAULT_IMAGE_SETTINGS: ImageSettingsData = {
  enabled: false,
  autoMode: 'background',
  plannerModel: null,
  recentAiFloors: 2,
  includeVariables: false,
  maxImagesPerFloor: 2,
  referenceMode: 'auto',
  activeBackend: 'nai',
  nai: {
    endpoints: [{ id: 'nai-official', name: 'NovelAI official', url: 'https://image.novelai.net', builtin: true, concurrency: 1, hasKey: false }],
    plans: [{
      id: 'nai-default', name: 'NovelAI 4.5', endpointId: 'nai-official', model: 'nai-diffusion-4-5-full', artistId: 'artist-default',
      width: 832, height: 1216, steps: 28, scale: 5, cfgRescale: 0, sampler: 'k_euler_ancestral', noiseSchedule: 'karras',
      vibeIds: [], promptPresetId: 'builtin-anime-tags',
    }],
    activePlanId: 'nai-default',
    artistPresets: [{ id: 'artist-default', name: 'Model default', prompt: '', builtin: true }],
  },
  comfyui: { url: 'http://127.0.0.1:8188', authMode: 'none', workflows: [], activeWorkflowId: '' },
  onlineChannels: [],
  activeOnlineChannelId: '',
  promptPresets: DEFAULT_IMAGE_PROMPT_PRESETS,
  globalAppearances: {},
  ui: { displaySize: 'medium', autoCollapse: false, immersive: false },
};

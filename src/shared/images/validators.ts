import {
  ContractError, arrayOf, booleanValue, enumValue, literalValue, nonnegativeInteger, nullable,
  numberValue, objectOf, optional, recordOf, stringValue, validateModelSelection,
} from '../core/model.js';
import type { Validator } from '../core/model.js';
import type {
  CharacterAppearanceEntry, CharacterAppearanceFields, CharAppearanceFloorDelta, CharAppearanceOp, GlobalCharacterAppearanceEntry,
  ComfyWorkflowPreset, GenerateImageArgs, IllustrationRenderRef, IllustrationSlot, ImageBackendKind,
  ImageDynamicMarkerTemplates, ImageSettingsData, NaiArtistPreset, NaiEndpointConfig,
  NaiPlanConfig, OpenAiImageChannelConfig, PromptPrefixPreset, SessionCharAppearanceBaseline, UpdateCharacterAppearanceArgs,
} from './types.js';

export const imageBackendKindValue = enumValue<ImageBackendKind>(['nai', 'comfyui', 'openai-images', 'gemini', 'latent']);
const nonemptyString: Validator<string> = (value, path = 'value') => {
  const result = stringValue(value, path);
  if (!result.trim()) throw new ContractError(`${path}: expected nonempty string`);
  return result;
};
const positiveInteger: Validator<number> = (value, path = 'value') => {
  const result = nonnegativeInteger(value, path);
  if (!result) throw new ContractError(`${path}: expected positive integer`);
  return result;
};
const nonnegativeNumber: Validator<number> = (value, path = 'value') => {
  const result = numberValue(value, path);
  if (result < 0) throw new ContractError(`${path}: expected nonnegative number`);
  return result;
};
const concurrencyValue: Validator<number> = (value, path = 'value') => {
  const result = positiveInteger(value, path);
  if (result > 4) throw new ContractError(`${path}: concurrency must be between 1 and 4`);
  return result;
};

export const validateCharacterAppearanceFields = objectOf<CharacterAppearanceFields>({
  fandom: optional(stringValue), sex: optional(stringValue), hair: optional(stringValue),
  eyes: optional(stringValue), skin: optional(stringValue), body: optional(stringValue),
  extra: optional(stringValue), outfit: optional(stringValue),
});
export const validateCharacterAppearanceEntry = objectOf<CharacterAppearanceEntry>({
  name: nonemptyString,
  aliases: optional(arrayOf(nonemptyString)),
  fields: validateCharacterAppearanceFields,
  referenceImageIds: optional(arrayOf(nonemptyString)),
  scope: enumValue(['global', 'session', 'floor']),
  enabled: optional(booleanValue),
  locked: optional(booleanValue),
  updatedAt: nonnegativeInteger,
});
export const validateGlobalCharacterAppearanceEntry: Validator<GlobalCharacterAppearanceEntry> = (value, path = 'value') => {
  const entry = validateCharacterAppearanceEntry(value, path);
  return { ...entry, enabled: booleanValue(entry.enabled, `${path}.enabled`) };
};
export const validateCharAppearanceOp = objectOf<CharAppearanceOp>({
  op: enumValue(['new', 'set']), name: nonemptyString, aliases: optional(arrayOf(nonemptyString)),
  fields: validateCharacterAppearanceFields, createdAt: nonnegativeInteger,
});
export const validateCharAppearanceFloorDelta = objectOf<CharAppearanceFloorDelta>({ v: literalValue(1), ops: arrayOf(validateCharAppearanceOp) });
export const validateSessionCharAppearanceBaseline = objectOf<SessionCharAppearanceBaseline>({
  v: literalValue(1), entries: recordOf(validateCharacterAppearanceEntry), deletedNames: optional(arrayOf(nonemptyString)),
});
const validateCharacterPrompt = objectOf<{ name: string; prompt: string }>({ name: nonemptyString, prompt: nonemptyString });
export const validateIllustrationRenderRef = objectOf<IllustrationRenderRef>({
  renderId: nonemptyString, promptHash: nonemptyString, seed: optional(nonnegativeInteger),
  backend: imageBackendKindValue, createdAt: nonnegativeInteger,
  mediaType: optional(enumValue(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])),
  bytes: optional(positiveInteger), width: optional(positiveInteger), height: optional(positiveInteger),
});
const illustrationSlotValue = objectOf<IllustrationSlot>({
  id: nonemptyString, anchorText: stringValue, paragraphIndex: nonnegativeInteger, prompt: nonemptyString,
  negative: optional(stringValue), characters: optional(arrayOf(validateCharacterPrompt)),
  status: enumValue(['pending', 'ready', 'error', 'uncertain']), error: optional(stringValue),
  currentRenderId: nullable(nonemptyString), renders: arrayOf(validateIllustrationRenderRef),
});
export const validateIllustrationSlot: Validator<IllustrationSlot> = (value, path = 'slot') => {
  const slot = illustrationSlotValue(value, path);
  if (slot.anchorText.length > 120) throw new ContractError(`${path}.anchorText: maximum length is 120`);
  if (slot.renders.length > 8) throw new ContractError(`${path}.renders: maximum history is 8 renders`);
  return slot;
};
const validateNaiEndpoint = objectOf<NaiEndpointConfig>({
  id: nonemptyString, name: stringValue, url: nonemptyString, builtin: optional(booleanValue),
  concurrency: concurrencyValue, hasKey: optional(booleanValue), keyMask: optional(stringValue),
});
const validateNaiArtist = objectOf<NaiArtistPreset>({
  id: nonemptyString, name: stringValue, prompt: stringValue, quality: optional(stringValue), negative: optional(stringValue),
  hasPreview: optional(booleanValue),
});
const validateNaiPlan = objectOf<NaiPlanConfig>({
  id: nonemptyString, name: stringValue, endpointId: nonemptyString, model: nonemptyString, artistId: stringValue,
  width: positiveInteger, height: positiveInteger, steps: positiveInteger, scale: nonnegativeNumber, cfgRescale: nonnegativeNumber,
  sampler: nonemptyString, noiseSchedule: nonemptyString, smea: optional(booleanValue), smeaDyn: optional(booleanValue),
  varietyBoost: optional(booleanValue), vibeIds: arrayOf(nonemptyString), promptPresetId: stringValue,
});
const validateComfyWorkflow = objectOf<ComfyWorkflowPreset>({
  id: nonemptyString, name: stringValue, mode: enumValue(['simple', 'custom']), workflowJson: stringValue,
  simple: objectOf<ComfyWorkflowPreset['simple']>({
    checkpoint: stringValue, vae: stringValue, clip: stringValue,
    loras: arrayOf(objectOf<{ name: string; strength: number }>({ name: nonemptyString, strength: numberValue })),
    steps: positiveInteger, cfg: nonnegativeNumber, sampler: nonemptyString, scheduler: nonemptyString,
  }),
  width: positiveInteger, height: positiveInteger, promptPresetId: stringValue,
});
const validateOnlineChannel = objectOf<OpenAiImageChannelConfig>({
  id: nonemptyString, name: stringValue, protocol: enumValue(['openai-images', 'gemini', 'gemini-chat']),
  baseUrl: nonemptyString, model: nonemptyString, authMode: enumValue(['bearer', 'x-goog-api-key', 'none']),
  width: positiveInteger, height: positiveInteger, quality: optional(enumValue(['auto', 'low', 'medium', 'high'])),
  promptPresetId: stringValue, hasKey: optional(booleanValue), keyMask: optional(stringValue),
});
const latentTextValue: Validator<string> = (value, path = 'value') => {
  const result = stringValue(value, path);
  if (result.length > 2000) throw new ContractError(`${path}: Latent allows at most 2000 characters`);
  return result;
};
const validateLatentConfig = objectOf<ImageSettingsData['latent']>({
  resolution: enumValue(['square', 'portrait', 'landscape']),
  steps: (value, path) => {
    const result = positiveInteger(value, path);
    if (result < 8 || result > 12) throw new ContractError(`${path}: Latent steps must be between 8 and 12`);
    return result;
  },
  sampler: enumValue(['euler', 'res_multistep', 'er_sde']),
  scheduler: enumValue(['sgm_uniform', 'beta', 'beta57', 'linear_quadratic']),
  promptPresetId: stringValue, hasKey: optional(booleanValue), keyMask: optional(stringValue),
});
const validatePromptPrefixPreset = objectOf<PromptPrefixPreset>({
  id: nonemptyString, name: stringValue, positivePrefix: stringValue, negativePrefix: stringValue,
});
export const validateImageDynamicMarkerTemplates = objectOf<ImageDynamicMarkerTemplates>({
  appearancesWrapper: stringValue,
  appearanceItem: stringValue,
  targetStoryPlan: stringValue,
  targetStoryRewrite: stringValue,
  instruction: stringValue,
  constraints: stringValue,
});
export const validateImageSettingsData = objectOf<ImageSettingsData>({
  enabled: booleanValue,
  autoMode: enumValue(['off', 'background', 'foreground']),
  plannerModel: nullable(validateModelSelection),
  recentAiFloors: nonnegativeInteger,
  includeVariables: booleanValue,
  worldbookIds: arrayOf(nonemptyString),
  maxImagesPerFloor: positiveInteger,
  referenceMode: enumValue(['auto', 'text', 'reference']),
  activeBackend: imageBackendKindValue,
  promptPrefixPresets: arrayOf(validatePromptPrefixPreset),
  activePromptPrefixPresetId: stringValue,
  nai: objectOf<ImageSettingsData['nai']>({
    endpoints: arrayOf(validateNaiEndpoint), plans: arrayOf(validateNaiPlan), activePlanId: stringValue, artistPresets: arrayOf(validateNaiArtist),
  }),
  comfyui: objectOf<ImageSettingsData['comfyui']>({
    url: stringValue, authMode: enumValue(['none', 'bearer', 'basic']), username: optional(stringValue),
    hasAuth: optional(booleanValue), workflows: arrayOf(validateComfyWorkflow), activeWorkflowId: stringValue,
  }),
  latent: validateLatentConfig,
  onlineChannels: arrayOf(validateOnlineChannel),
  activeOnlineChannelId: stringValue,
  dynamicTemplates: validateImageDynamicMarkerTemplates,
  globalAppearances: recordOf(validateGlobalCharacterAppearanceEntry),
  ui: objectOf<ImageSettingsData['ui']>({
    displaySize: enumValue(['small', 'medium', 'large', 'full']), autoCollapse: booleanValue, immersive: booleanValue,
  }),
});

const forbidden: Validator<undefined> = (value, path = 'value') => {
  if (value !== undefined) throw new ContractError(`${path}: parameter is not supported by this image tool`);
  return undefined;
};
const paragraphValue: Validator<string> = (value, path = 'paragraph') => {
  const result = stringValue(value, path);
  if (!/^P[1-9][0-9]*$/.test(result)) throw new ContractError(`${path}: expected paragraph marker such as P1`);
  return result;
};
export function validateGenerateImageArgs(
  value: unknown, backend: ImageBackendKind, mode: 'foreground' | 'background', path = 'generate_image',
): GenerateImageArgs {
  return objectOf<GenerateImageArgs>({
    prompt: backend === 'latent' ? (value, field) => nonemptyString(latentTextValue(value, field), field) : nonemptyString,
    negative: backend === 'nai' ? forbidden : optional(backend === 'latent' ? latentTextValue : stringValue),
    characters: backend === 'nai' ? optional(arrayOf(validateCharacterPrompt)) : forbidden,
    paragraph: mode === 'background' ? paragraphValue : forbidden,
  })(value, path);
}
export const validateUpdateAppearanceArgs = objectOf<UpdateCharacterAppearanceArgs>({
  op: enumValue(['new', 'set']), name: nonemptyString, aliases: optional(arrayOf(nonemptyString)), fields: validateCharacterAppearanceFields,
});

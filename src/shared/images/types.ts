import type { ModelSelection } from '../core/model.js';

export type ImageBackendKind = 'nai' | 'comfyui' | 'openai-images' | 'gemini';
export type ImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
export type AutoImageMode = 'off' | 'background' | 'foreground';
export type ReferenceMode = 'auto' | 'text' | 'reference';
export type ImageDisplaySize = 'small' | 'medium' | 'large' | 'full';
export type IllustrationSlotStatus = 'pending' | 'ready' | 'error' | 'uncertain';

export interface IllustrationRenderRef {
  renderId: string;
  promptHash: string;
  seed?: number;
  backend: ImageBackendKind;
  createdAt: number;
  mediaType?: ImageMediaType;
  bytes?: number;
  width?: number;
  height?: number;
}
export interface IllustrationSlot {
  id: string;
  anchorText: string;
  paragraphIndex: number;
  prompt: string;
  negative?: string;
  characters?: Array<{ name: string; prompt: string }>;
  status: IllustrationSlotStatus;
  error?: string;
  currentRenderId: string | null;
  renders: IllustrationRenderRef[];
}
export interface CharacterAppearanceFields {
  fandom?: string;
  sex?: string;
  hair?: string;
  eyes?: string;
  skin?: string;
  body?: string;
  extra?: string;
  outfit?: string;
}
export interface CharacterAppearanceEntry {
  name: string;
  aliases?: string[];
  fields: CharacterAppearanceFields;
  referenceImageIds?: string[];
  scope: 'global' | 'session' | 'floor';
  locked?: boolean;
  updatedAt: number;
}
export interface CharAppearanceOp {
  op: 'new' | 'set';
  name: string;
  aliases?: string[];
  fields: Partial<CharacterAppearanceFields>;
  createdAt: number;
}
export interface CharAppearanceFloorDelta {
  v: 1;
  ops: CharAppearanceOp[];
}
export interface SessionCharAppearanceBaseline {
  v: 1;
  entries: Record<string, CharacterAppearanceEntry>;
  deletedNames?: string[];
}
export interface ReferenceImageEntry {
  id: string;
  name: string;
  group: string;
  tags: string[];
  mediaType: string;
  width?: number;
  height?: number;
  bytes: number;
  createdAt: number;
}
export interface ImagePromptBlock {
  id: string;
  name: string;
  role: 'system' | 'user' | 'assistant';
  enabled: boolean;
  content: string;
  slot?: 'character' | 'persona' | 'worldbook' | 'appearances' | 'history' | 'variables';
  worldbookExcludeRegex?: string;
  entryExcludeRegex?: string;
}
export interface ImagePromptPreset {
  id: string;
  name: string;
  builtin?: boolean;
  blocks: ImagePromptBlock[];
}
export interface NaiEndpointConfig {
  id: string;
  name: string;
  url: string;
  builtin?: boolean;
  concurrency: number;
  hasKey?: boolean;
  keyMask?: string;
}
export interface NaiArtistPreset {
  id: string;
  name: string;
  prompt: string;
  quality?: string;
  negative?: string;
  builtin?: boolean;
  hasPreview?: boolean;
}
export interface NaiPlanConfig {
  id: string;
  name: string;
  endpointId: string;
  model: string;
  artistId: string;
  width: number;
  height: number;
  steps: number;
  scale: number;
  cfgRescale: number;
  sampler: string;
  noiseSchedule: string;
  smea?: boolean;
  smeaDyn?: boolean;
  varietyBoost?: boolean;
  vibeIds: string[];
  promptPresetId: string;
}
export interface ComfyWorkflowPreset {
  id: string;
  name: string;
  mode: 'simple' | 'custom';
  workflowJson: string;
  simple: {
    checkpoint: string;
    vae: string;
    clip: string;
    loras: Array<{ name: string; strength: number }>;
    steps: number;
    cfg: number;
    sampler: string;
    scheduler: string;
    positivePrefix: string;
    negativePrefix: string;
  };
  width: number;
  height: number;
  promptPresetId: string;
}
export interface OpenAiImageChannelConfig {
  id: string;
  name: string;
  protocol: 'openai-images' | 'gemini' | 'gemini-chat';
  baseUrl: string;
  model: string;
  authMode: 'bearer' | 'x-goog-api-key' | 'none';
  width: number;
  height: number;
  quality?: 'auto' | 'low' | 'medium' | 'high';
  stylePrefix?: string;
  promptPresetId: string;
  hasKey?: boolean;
  keyMask?: string;
}
export interface ImageSettingsData {
  enabled: boolean;
  autoMode: AutoImageMode;
  plannerModel: ModelSelection | null;
  recentAiFloors: number;
  includeVariables: boolean;
  maxImagesPerFloor: number;
  referenceMode: ReferenceMode;
  activeBackend: ImageBackendKind;
  nai: {
    endpoints: NaiEndpointConfig[];
    plans: NaiPlanConfig[];
    activePlanId: string;
    artistPresets: NaiArtistPreset[];
  };
  comfyui: {
    url: string;
    authMode: 'none' | 'bearer' | 'basic';
    username?: string;
    hasAuth?: boolean;
    workflows: ComfyWorkflowPreset[];
    activeWorkflowId: string;
  };
  onlineChannels: OpenAiImageChannelConfig[];
  activeOnlineChannelId: string;
  promptPresets: ImagePromptPreset[];
  globalAppearances: Record<string, CharacterAppearanceEntry>;
  ui: { displaySize: ImageDisplaySize; autoCollapse: boolean; immersive: boolean };
}
export interface GenerationMeta {
  backend: ImageBackendKind;
  model: string;
  width: number;
  height: number;
  seed?: number;
  prompt: string;
  negative?: string;
  artistName?: string;
  sampler?: string;
  steps?: number;
  cfg?: number;
  createdAt: number;
}
export interface GalleryRenderRecord {
  renderId: string;
  characterId: string;
  characterName: string;
  sessionId?: string;
  messageId?: string;
  candidateId?: string;
  slotId?: string;
  ext: string;
  mediaType: ImageMediaType;
  bytes: number;
  width: number;
  height: number;
  createdAt: number;
  meta: GenerationMeta;
}
export type ImageJobPhase = 'analyzing' | 'queued' | 'queued-remote' | 'generating' | 'retrying' | 'saving';
export interface ImageJobStatus {
  key: string;
  kind: 'slot' | 'plan';
  sessionId: string;
  messageId: string;
  candidateId: string;
  slotId?: string;
  phase: ImageJobPhase;
  percent?: number;
  ahead?: number;
  retry?: { attempt: number; max: number };
  error?: string;
  startedAt: number;
}
export interface GenerateImageArgs {
  prompt: string;
  negative?: string;
  characters?: Array<{ name: string; prompt: string }>;
  paragraph?: string;
}
export type UpdateCharacterAppearanceArgs = Omit<CharAppearanceOp, 'createdAt'>;


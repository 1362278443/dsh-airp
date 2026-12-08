import { join } from 'node:path';
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';
import { ContractError, jsonObject } from '../../shared/core/model.js';
import { DEFAULT_IMAGE_SETTINGS, validateImageSettingsData } from '../../shared/images/index.js';
import type { ComfyWorkflowPreset, ImageSettingsData } from '../../shared/images/index.js';
import { assertIdentity, contentHash, formattedJson, RevisionConflict } from '../storage/file-json.js';
import { CredentialStore, imageCredentialRef } from './credential-store.js';
import { ensureImageDirectory, readJsonMissing } from './image-files.js';

export interface ImageSettings { revision: number; contentHash: string; data: ImageSettingsData }
export interface ImageSecretPatch { ref: string; value: string }
const defaultWorkflow: ComfyWorkflowPreset = {
  id: 'comfy-default', name: 'Checkpoint', mode: 'simple', workflowJson: '',
  simple: { checkpoint: '', vae: '', clip: '', loras: [], steps: 28, cfg: 7, sampler: 'euler', scheduler: 'normal' },
  width: 832, height: 1216, promptPresetId: '',
};
export function normalizeImageSettings(input: Partial<ImageSettingsData> = {}): ImageSettingsData {
  const defaults = structuredClone(DEFAULT_IMAGE_SETTINGS);
  const data = { ...defaults, ...input, nai: { ...defaults.nai, ...input.nai }, comfyui: { ...defaults.comfyui, ...input.comfyui }, latent: { ...defaults.latent, ...input.latent }, dynamicTemplates: { ...defaults.dynamicTemplates, ...input.dynamicTemplates }, ui: { ...defaults.ui, ...input.ui } };
  const official = defaults.nai.endpoints[0];
  const previousOfficial = data.nai.endpoints.find(e => e.id === official.id);
  data.nai.endpoints = [{ ...official, concurrency: previousOfficial?.concurrency ?? official.concurrency }, ...data.nai.endpoints.filter(e => e.id !== official.id)];
  if (!data.nai.plans.length) data.nai.plans = defaults.nai.plans;
  if (!data.comfyui.workflows.length) data.comfyui.workflows = [structuredClone(defaultWorkflow)];
  if (!data.nai.plans.some(p => p.id === data.nai.activePlanId)) data.nai.activePlanId = data.nai.plans[0].id;
  if (!data.comfyui.workflows.some(w => w.id === data.comfyui.activeWorkflowId)) data.comfyui.activeWorkflowId = data.comfyui.workflows[0].id;
  if (!data.onlineChannels.some(c => c.id === data.activeOnlineChannelId)) data.activeOnlineChannelId = data.onlineChannels[0]?.id ?? '';
  if (!data.promptPrefixPresets.some(p => p.id === data.activePromptPrefixPresetId)) data.activePromptPrefixPresetId = '';
  data.worldbookIds = [...new Set(data.worldbookIds.filter(Boolean))];
  data.nai.endpoints = data.nai.endpoints.map(({ hasKey: _hasKey, keyMask: _keyMask, ...endpoint }) => endpoint);
  data.onlineChannels = data.onlineChannels.map(({ hasKey: _hasKey, keyMask: _keyMask, ...channel }) => channel);
  delete data.comfyui.hasAuth;
  delete data.latent.hasKey;
  delete data.latent.keyMask;
  return validateImageSettingsData(data);
}
export class ImageSettingsStore {
  private readonly filename: string;
  constructor(private readonly root: string, private readonly credentials: CredentialStore) { this.filename = join(root, 'image-settings.json'); }
  private current(): ImageSettings {
    const value = readJsonMissing<{ revision: number; data: ImageSettingsData }>(this.filename, { revision: 0, data: normalizeImageSettings() });
    const json = formattedJson(value);
    return { revision: value.revision, contentHash: contentHash(json), data: normalizeImageSettings(value.data) };
  }
  getForegroundSettings(): ImageSettingsData | null {
    let value: unknown;
    try {
      value = readJsonMissing(this.filename, { data: DEFAULT_IMAGE_SETTINGS });
    } catch (error) {
      if (error instanceof SyntaxError) return null;
      throw error;
    }
    try {
      return validateImageSettingsData(jsonObject(jsonObject(value).data));
    } catch (error) {
      if (error instanceof ContractError && error.code === 'invalid-request') return null;
      throw error;
    }
  }
  async getRedactedSettings(): Promise<ImageSettings> {
    await ensureImageDirectory(this.root);
    let value = this.current();
    if (value.revision === 0) {
      await withFileLock(this.filename, async () => {
        if (this.current().revision === 0) await writeFileAtomic(this.filename, formattedJson({ revision: 1, data: value.data }), { mode: 0o600 });
      });
      value = this.current();
    }
    await Promise.all([
      ...value.data.nai.endpoints.map(async endpoint => { const secret = await this.credentials.getSecret(imageCredentialRef('nai', endpoint.id)); endpoint.hasKey = Boolean(secret); endpoint.keyMask = this.credentials.maskSecret(secret ?? ''); }),
      ...value.data.onlineChannels.map(async channel => { const secret = await this.credentials.getSecret(imageCredentialRef('online', channel.id)); channel.hasKey = Boolean(secret); channel.keyMask = this.credentials.maskSecret(secret ?? ''); }),
      this.credentials.hasSecret(imageCredentialRef('comfyui')).then(hasAuth => { value.data.comfyui.hasAuth = hasAuth; }),
      this.credentials.getSecret(imageCredentialRef('latent')).then(secret => { value.data.latent.hasKey = Boolean(secret); value.data.latent.keyMask = this.credentials.maskSecret(secret ?? ''); }),
    ]);
    return value;
  }
  async saveSettings(next: ImageSettings, secretsPatch: readonly ImageSecretPatch[] = []): Promise<ImageSettings> {
    const data = normalizeImageSettings(next.data);
    const allowedRefs = new Set([imageCredentialRef('comfyui'), imageCredentialRef('latent'), ...data.nai.endpoints.map(e => imageCredentialRef('nai', e.id)), ...data.onlineChannels.map(c => imageCredentialRef('online', c.id))]);
    for (const patch of secretsPatch) if (!allowedRefs.has(patch.ref)) throw new Error('Credential reference does not belong to an image channel');
    await ensureImageDirectory(this.root);
    await withFileLock(this.filename, async () => {
      const current = this.current();
      if (current.revision !== next.revision) throw new RevisionConflict(current.revision);
      assertIdentity(current.revision, current.contentHash, next.revision, next.contentHash);
      for (const patch of secretsPatch) {
        if (patch.value) await this.credentials.setSecret(patch.ref, patch.value);
      }
      await writeFileAtomic(this.filename, formattedJson({ revision: current.revision + 1, data }), { mode: 0o600 });
    });
    return this.getRedactedSettings();
  }
}

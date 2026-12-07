import { randomInt, randomUUID } from 'node:crypto';
import { convertWeights, dedupeTags } from '../../../shared/images/index.js';
import type { ComfyWorkflowPreset, ImageSettingsData } from '../../../shared/images/index.js';
import { watchComfyProgress } from './comfy-progress.js';
import { abortableDelay, assertBackendResponse, detectImageMediaType, imageOutput, ImageBackendError, readBackendBytes, requestBackend } from './types.js';
import type { ImageBackendAdapter, ImageGenerateInput, ImageGenerateOutput } from './types.js';

export type ComfyPrompt = Record<string, { class_type: string; inputs: Record<string, unknown> }>;
export type ComfyObjectInfo = Record<string, { input?: { required?: Record<string, unknown>; optional?: Record<string, unknown> } }>;
export type ComfyAuth = Pick<ImageSettingsData['comfyui'], 'url' | 'authMode' | 'username'>;
function authHeaders(config: ComfyAuth, secret: string): Record<string, string> {
  if (config.authMode === 'none') return {};
  if (!secret) throw new ImageBackendError('not_configured', 'ComfyUI authentication is not configured');
  return { authorization: config.authMode === 'basic' ? 'Basic ' + Buffer.from((config.username ?? '') + ':' + secret).toString('base64') : 'Bearer ' + secret };
}
async function comfyJson<T>(baseUrl: string, path: string, signal: AbortSignal, headers: Record<string, string>, body?: unknown): Promise<T> {
  const secrets = Object.values(headers).flatMap(value => value.startsWith('Basic ') ? [value, value.slice(6), Buffer.from(value.slice(6), 'base64').toString('utf8').split(':').slice(1).join(':')] : [value, value.replace(/^Bearer /, '')]);
  const response = await requestBackend(baseUrl.replace(/\/$/, '') + path, { headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) }, signal, secrets);
  await assertBackendResponse(response, secrets);
  const bytes = await readBackendBytes(response, signal);
  if (!bytes.byteLength && body !== undefined) return undefined as T;
  try { return JSON.parse(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')) as T; }
  catch { throw new ImageBackendError('backend_error', 'Invalid ComfyUI response'); }
}
export async function getComfyObjectInfo(config: ComfyAuth, secret = '', signal: AbortSignal = new AbortController().signal): Promise<ComfyObjectInfo> {
  return comfyJson(config.url, '/object_info', signal, authHeaders(config, secret));
}
export function buildCustomComfyPrompt(workflowJson: string, values: { prompt: string; negative: string; seed: number; width: number; height: number }): ComfyPrompt {
  let source: unknown;
  try { source = JSON.parse(workflowJson); } catch { throw new ImageBackendError('invalid_args', 'ComfyUI workflow is not valid JSON'); }
  const replacements: Record<string, string | number> = { '%prompt%': values.prompt, '%negative_prompt%': values.negative, '%seed%': values.seed, '%width%': values.width, '%height%': values.height };
  const replace = (value: unknown): unknown => {
    if (typeof value === 'string') {
      const unknown = value.match(/%[a-zA-Z_][a-zA-Z0-9_]*%/g)?.find(key => !Object.hasOwn(replacements, key));
      if (unknown) throw new ImageBackendError('invalid_args', `Unsupported workflow placeholder: ${unknown}`);
      if (Object.hasOwn(replacements, value)) return replacements[value];
      return value.replace(/%prompt%|%negative_prompt%|%seed%|%width%|%height%/g, key => String(replacements[key]));
    }
    if (Array.isArray(value)) return value.map(replace);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replace(item)]));
    return value;
  };
  const prompt = replace(source) as ComfyPrompt;
  if (!prompt || Array.isArray(prompt) || typeof prompt !== 'object' || !Object.keys(prompt).length || !Object.values(prompt).every(node => node && typeof node.class_type === 'string' && node.inputs && typeof node.inputs === 'object')) throw new ImageBackendError('invalid_args', 'Export a ComfyUI API-format workflow');
  return prompt;
}
export function buildSimpleComfyPrompt(workflow: ComfyWorkflowPreset, input: ImageGenerateInput, info: ComfyObjectInfo = {}): ComfyPrompt {
  const simple = workflow.simple, flux = /flux/i.test(simple.checkpoint), anima = /anima/i.test(simple.checkpoint), split = flux || anima;
  if (!simple.checkpoint) throw new ImageBackendError('not_configured', 'Choose a ComfyUI model');
  const prompt: ComfyPrompt = {};
  let next = 1;
  const node = (class_type: string, inputs: Record<string, unknown>): string => { const id = String(next++); prompt[id] = { class_type, inputs }; return id; };
  const choices = (type: string, field: string): string[] => {
    const spec = info[type]?.input?.required?.[field];
    return Array.isArray(spec) && Array.isArray(spec[0]) ? spec[0] as string[] : [];
  };
  let model: [string, number], clip: [string, number], vae: [string, number];
  if (split) {
    model = [node('UNETLoader', { unet_name: simple.checkpoint, weight_dtype: 'default' }), 0];
    const clips = simple.clip.split(',').map(s => s.trim()).filter(Boolean);
    if (flux) {
      const available = choices('DualCLIPLoader', 'clip_name1');
      clip = [node('DualCLIPLoader', { clip_name1: clips[0] || available.find(s => /clip_l/i.test(s)) || '', clip_name2: clips[1] || available.find(s => /t5/i.test(s)) || '', type: 'flux' }), 0];
      model = [node('ModelSamplingFlux', { model, max_shift: 1.15, base_shift: 0.5, width: workflow.width, height: workflow.height }), 0];
    } else clip = [node('CLIPLoader', { clip_name: clips[0] || choices('CLIPLoader', 'clip_name').find(s => /qwen/i.test(s)) || '', type: 'stable_diffusion', device: 'default' }), 0];
    vae = [node('VAELoader', { vae_name: simple.vae || choices('VAELoader', 'vae_name').find(s => anima ? /qwen/i.test(s) : /ae\.safetensors/i.test(s)) || '' }), 0];
    if (!prompt[clip[0]].inputs.clip_name && !prompt[clip[0]].inputs.clip_name1 || !prompt[vae[0]].inputs.vae_name) throw new ImageBackendError('not_configured', 'Choose the text encoder and VAE for this model');
  } else {
    const loader = node('CheckpointLoaderSimple', { ckpt_name: simple.checkpoint }); model = [loader, 0]; clip = [loader, 1]; vae = [loader, 2];
    if (simple.vae) vae = [node('VAELoader', { vae_name: simple.vae }), 0];
    if (simple.clip) clip = [node('CLIPLoader', { clip_name: simple.clip, type: 'stable_diffusion', device: 'default' }), 0];
  }
  for (const lora of simple.loras) { const id = node('LoraLoader', { model, clip, lora_name: lora.name, strength_model: lora.strength, strength_clip: lora.strength }); model = [id, 0]; clip = [id, 1]; }
  let positive: [string, number] = [node('CLIPTextEncode', { text: dedupeTags(convertWeights([input.positivePrefix, input.prompt, input.positiveSuffix].map(value => value?.trim()).filter(Boolean).join(', '), 'comfyui')), clip }), 0];
  const negative: [string, number] = [node('CLIPTextEncode', { text: dedupeTags(convertWeights([input.negativePrefix, input.negative].map(value => value?.trim()).filter(Boolean).join(', '), 'comfyui')), clip }), 0];
  if (flux) positive = [node('FluxGuidance', { conditioning: positive, guidance: simple.cfg }), 0];
  const latent = node(flux ? 'EmptySD3LatentImage' : 'EmptyLatentImage', { width: workflow.width, height: workflow.height, batch_size: 1 });
  const sampled = node('KSampler', { model, positive, negative, latent_image: [latent, 0], seed: input.seed ?? randomInt(0, 0x1_0000_0000), steps: simple.steps, cfg: flux ? 1 : simple.cfg, sampler_name: simple.sampler, scheduler: simple.scheduler, denoise: 1 });
  const decoded = node('VAEDecode', { samples: [sampled, 0], vae });
  node('SaveImage', { images: [decoded, 0], filename_prefix: 'airp' });
  return prompt;
}
export async function cancelComfyPrompt(baseUrl: string, promptId: string, headers: Record<string, string> = {}, signal: AbortSignal = AbortSignal.timeout(10_000)): Promise<'queued' | 'running' | 'missing'> {
  const queue = await comfyJson<{ queue_running?: unknown[][]; queue_pending?: unknown[][] }>(baseUrl, '/queue', signal, headers);
  if (queue.queue_running?.some(item => item[1] === promptId)) { await comfyJson(baseUrl, '/interrupt', signal, headers, { prompt_id: promptId }); return 'running'; }
  if (queue.queue_pending?.some(item => item[1] === promptId)) { await comfyJson(baseUrl, '/queue', signal, headers, { delete: [promptId] }); return 'queued'; }
  return 'missing';
}
export class ComfyUiBackend implements ImageBackendAdapter {
  constructor(private readonly config: ComfyAuth, private readonly workflow: ComfyWorkflowPreset, private readonly secret = '') {}
  private async awaitResult(input: ImageGenerateInput, promptId: string, headers: Record<string, string>): Promise<ImageGenerateOutput> {
    for (;;) {
      const history = await comfyJson<Record<string, { status?: { status_str?: string; completed?: boolean }; outputs?: Record<string, { images?: Array<{ filename: string; subfolder?: string; type?: string }> }> }>>(this.config.url, '/history/' + encodeURIComponent(promptId), input.signal, headers);
      const result = history[promptId];
      if (result?.status?.status_str === 'error') throw new ImageBackendError('backend_error', 'ComfyUI workflow execution failed');
      const image = result && Object.values(result.outputs ?? {}).flatMap(output => output.images ?? [])[0];
      if (image) {
        const path = '/view?' + new URLSearchParams({ filename: image.filename, subfolder: image.subfolder ?? '', type: image.type ?? 'output' });
        const response = await requestBackend(this.config.url.replace(/\/$/, '') + path, { headers }, input.signal, [this.secret]);
        await assertBackendResponse(response, [this.secret]);
        const simple = this.workflow.mode === 'simple' ? this.workflow.simple : undefined;
        return imageOutput(await readBackendBytes(response, input.signal), { backend: 'comfyui', model: simple?.checkpoint || this.workflow.name, width: this.workflow.width, height: this.workflow.height, seed: input.seed,
          prompt: [input.positivePrefix, input.prompt, input.positiveSuffix].map(value => value?.trim()).filter(Boolean).join(', '), negative: [input.negativePrefix, input.negative].map(value => value?.trim()).filter(Boolean).join(', '), sampler: simple?.sampler, steps: simple?.steps, cfg: simple?.cfg, createdAt: Date.now() });
      }
      if (result?.status?.completed) throw new ImageBackendError('backend_error', 'ComfyUI workflow produced no image');
      const queue = await comfyJson<{ queue_running?: unknown[][]; queue_pending?: unknown[][] }>(this.config.url, '/queue', input.signal, headers);
      const running = queue.queue_running?.some(item => item[1] === promptId);
      const ahead = queue.queue_pending?.findIndex(item => item[1] === promptId) ?? -1;
      if (!running && ahead < 0) throw new ImageBackendError('uncertain', 'ComfyUI task is absent from history and queue; it was not resubmitted');
      input.onProgress?.(running ? { phase: 'generating', remoteTaskId: promptId } : { phase: 'queued-remote', ahead, remoteTaskId: promptId });
      await abortableDelay(1000, input.signal);
    }
  }
  async resume(input: ImageGenerateInput, remoteTaskId: string): Promise<ImageGenerateOutput> {
    if (!remoteTaskId) throw new ImageBackendError('invalid_args', 'Missing ComfyUI task identifier');
    return this.awaitResult(input, remoteTaskId, authHeaders(this.config, this.secret));
  }
  async generate(input: ImageGenerateInput): Promise<ImageGenerateOutput> {
    if (!this.config.url) throw new ImageBackendError('not_configured', 'ComfyUI URL is not configured');
    const headers = authHeaders(this.config, this.secret), seed = input.seed ?? randomInt(0, 0x1_0000_0000), prepared = { ...input, seed };
    const customPositive = [input.positivePrefix, input.prompt, input.positiveSuffix].map(value => value?.trim()).filter(Boolean).join(', ');
    const customNegative = [input.negativePrefix, input.negative].map(value => value?.trim()).filter(Boolean).join(', ');
    const prompt = this.workflow.mode === 'custom' ? buildCustomComfyPrompt(this.workflow.workflowJson, { prompt: convertWeights(customPositive, 'comfyui'), negative: convertWeights(customNegative, 'comfyui'), seed, width: this.workflow.width, height: this.workflow.height }) : buildSimpleComfyPrompt(this.workflow, prepared, await getComfyObjectInfo(this.config, this.secret, input.signal));
    const loadImages = Object.values(prompt).filter(node => node.class_type === 'LoadImage');
    for (let i = 0; i < (input.referenceImages?.length ?? 0); i++) {
      if (i >= loadImages.length) throw new ImageBackendError('invalid_args', 'This workflow has fewer LoadImage nodes than references');
      const reference = input.referenceImages![i];
      const mediaType = detectImageMediaType(reference.bytes);
      if (!mediaType || mediaType !== reference.mediaType) throw new ImageBackendError('invalid_args', 'Invalid reference image');
      const ext = ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' } as Record<string, string>)[mediaType];
      const form = new FormData(); form.append('image', new Blob([reference.bytes as Uint8Array<ArrayBuffer>], { type: mediaType }), randomUUID() + '.' + ext); form.append('type', 'input');
      const response = await requestBackend(this.config.url.replace(/\/$/, '') + '/upload/image', { method: 'POST', headers, body: form }, input.signal, [this.secret]);
      await assertBackendResponse(response, [this.secret]);
      const uploaded = await response.json() as { name: string; subfolder?: string };
      loadImages[i].inputs.image = (uploaded.subfolder ? uploaded.subfolder + '/' : '') + uploaded.name;
    }
    const clientId = randomUUID(), watcher = watchComfyProgress(this.config.url, clientId, input.signal, input.onProgress);
    let promptId: string | undefined;
    try {
      input.onProgress?.({ phase: 'queued-remote' });
      const accepted = await comfyJson<{ prompt_id?: string; node_errors?: unknown }>(this.config.url, '/prompt', input.signal, headers, { prompt, client_id: clientId });
      if (!accepted.prompt_id) throw new ImageBackendError('backend_error', 'ComfyUI rejected the workflow');
      promptId = accepted.prompt_id; watcher.bindPrompt(promptId);
      input.onProgress?.({ phase: 'queued-remote', remoteTaskId: promptId });
      return await this.awaitResult(prepared, promptId, headers);
    } catch (error) {
      if (input.signal.aborted && promptId) {
        try { await cancelComfyPrompt(this.config.url, promptId, headers); }
        catch { throw new ImageBackendError('uncertain', 'ComfyUI cancellation could not be confirmed'); }
      }
      throw error;
    } finally { watcher.close(); }
  }
}

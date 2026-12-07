import { randomInt, randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { convertWeights, dedupeTags } from '../../../shared/images/index.js';
import type { NaiArtistPreset, NaiEndpointConfig, NaiPlanConfig } from '../../../shared/images/index.js';
import { naiRateLimiter } from './nai-rate-limit.js';
import type { NaiRateLimiter } from './nai-rate-limit.js';
import { assertBackendResponse, detectImageMediaType, imageOutput, ImageBackendError, readBackendBytes, requestBackend } from './types.js';
import type { ImageBackendAdapter, ImageGenerateInput, ImageGenerateOutput } from './types.js';

const heavyNegative = 'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page';
const curatedNegative = 'blurry, lowres, upscaled, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, halftone, multiple views, logo, too many watermarks, negative space, blank page';
export function buildNaiPayload(plan: NaiPlanConfig, artist: NaiArtistPreset | undefined, input: ImageGenerateInput): { input: string; model: string; action: string; parameters: Record<string, unknown> } {
  const v5 = plan.model.startsWith('nai-diffusion-5-'), medium = plan.model === 'nai-diffusion-5-full-medium';
  const v3 = plan.model === 'nai-diffusion-3' || plan.model === 'nai-diffusion-furry-3';
  const supportsSmea = v3 && plan.sampler !== 'ddim_v3';
  const quality = artist?.quality?.trim() || (v5 ? 'very aesthetic, masterpiece, no text' : plan.model.includes('curated') ? 'location, masterpiece, no text, -0.8::feet::, rating:general' : 'location, very aesthetic, masterpiece, no text');
  const negative = medium ? heavyNegative : artist?.negative?.trim() || (plan.model.includes('curated') && !v5 ? curatedNegative : heavyNegative);
  const prompt = dedupeTags(convertWeights([artist?.prompt, input.prompt, quality].filter(Boolean).join(', '), 'nai'));
  const captions = (input.characters ?? []).map(c => ({ char_caption: dedupeTags(convertWeights(c.prompt, 'nai')), centers: [{ x: 0.5, y: 0.5 }] }));
  const parameters: Record<string, unknown> = {
    params_version: v5 ? 4 : 3, width: plan.width, height: plan.height, scale: plan.scale,
    steps: medium ? 14 : plan.steps, sampler: medium ? 'k_euler_ancestral' : plan.sampler,
    seed: input.seed ?? randomInt(0, 0x1_0000_0000), n_samples: 1,
    qualityToggle: false, ucPreset: medium ? 0 : 4, negative_prompt: negative,
    sm: supportsSmea && Boolean(plan.smea), sm_dyn: supportsSmea && Boolean(plan.smea) && Boolean(plan.smeaDyn), dynamic_thresholding: false,
    legacy: false, add_original_image: true, uncond_scale: 1, deliberate_euler_ancestral_bug: false, prefer_brownian: true,
    v4_prompt: { caption: { base_caption: prompt, char_captions: captions }, use_coords: false, use_order: true },
    v4_negative_prompt: { caption: { base_caption: negative, char_captions: captions.map(c => ({ ...c, char_caption: '' })) }, legacy_uc: false },
  };
  if (v5 || plan.sampler !== 'ddim_v3') parameters.noise_schedule = v5 ? 'karras' : plan.noiseSchedule;
  parameters.cfg_rescale = medium ? 0 : plan.cfgRescale;
  if (medium) parameters.tag_hint_uc_preset = 2;
  if (v5) parameters.tag_hint_qt = 1;
  if (plan.varietyBoost && !v5) parameters.skip_cfg_above_sigma = 58;
  return { input: prompt, model: plan.model, action: 'generate', parameters };
}
export function extractNaiZip(bytes: Uint8Array): Uint8Array {
  if (detectImageMediaType(bytes)) return bytes;
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    let end = b.length - 22;
    for (; end >= Math.max(0, b.length - 65557); end--) if (b.readUInt32LE(end) === 0x06054b50) break;
    if (end < 0 || b.readUInt32LE(end) !== 0x06054b50) throw new Error('Missing ZIP directory');
    const count = b.readUInt16LE(end + 10); let offset = b.readUInt32LE(end + 16);
    for (let i = 0; i < count; i++) {
      if (offset + 46 > end || b.readUInt32LE(offset) !== 0x02014b50) throw new Error('Invalid ZIP directory');
      const flags = b.readUInt16LE(offset + 8), method = b.readUInt16LE(offset + 10), compressed = b.readUInt32LE(offset + 20), size = b.readUInt32LE(offset + 24), local = b.readUInt32LE(offset + 42);
      const nameLength = b.readUInt16LE(offset + 28), extraLength = b.readUInt16LE(offset + 30), commentLength = b.readUInt16LE(offset + 32);
      offset += 46 + nameLength + extraLength + commentLength;
      if (flags & 1 || local + 30 > b.length || b.readUInt32LE(local) !== 0x04034b50) throw new Error('Unsupported ZIP entry');
      const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
      if (start + compressed > b.length) throw new Error('Truncated ZIP image');
      if (method !== 0 && method !== 8) continue;
      const image = method === 0 ? b.subarray(start, start + compressed) : inflateRawSync(b.subarray(start, start + compressed));
      if (image.byteLength !== size) throw new Error('Invalid ZIP image length');
      if (detectImageMediaType(image)) return image;
    }
  } catch { throw new ImageBackendError('backend_error', 'Invalid NovelAI ZIP response'); }
  throw new ImageBackendError('backend_error', 'NovelAI ZIP contains no supported image');
}
export class NaiBackend implements ImageBackendAdapter {
  constructor(private readonly endpoint: NaiEndpointConfig, private readonly plan: NaiPlanConfig, private readonly artist: NaiArtistPreset | undefined, private readonly secret: string, private readonly limiter: NaiRateLimiter = naiRateLimiter) {}
  async generate(input: ImageGenerateInput): Promise<ImageGenerateOutput> {
    if (!this.secret) throw new ImageBackendError('not_configured', 'NovelAI key is not configured');
    if (!input.prompt.trim()) throw new ImageBackendError('invalid_args', 'An image prompt is required');
    const payload = buildNaiPayload(this.plan, this.artist, input), headers = { authorization: 'Bearer ' + this.secret, 'content-type': 'application/json' };
    if (!this.plan.model.startsWith('nai-diffusion-5-') && input.referenceImages?.length) {
      const encoded: string[] = [];
      for (const reference of input.referenceImages) {
        const response = await this.limiter.execute(this.endpoint.id, this.endpoint.concurrency, input.signal, () => requestBackend(this.endpoint.url.replace(/\/$/, '') + '/ai/encode-vibe', { method: 'POST', headers, body: JSON.stringify({ model: this.plan.model, image: Buffer.from(reference.bytes).toString('base64'), information_extracted: 1 }) }, input.signal, [this.secret]), input.onProgress);
        await assertBackendResponse(response, [this.secret]);
        encoded.push(Buffer.from(await readBackendBytes(response, input.signal)).toString('base64'));
      }
      payload.parameters.reference_image_multiple_cached = encoded.map(data => ({ cache_secret_key: randomUUID(), data }));
      payload.parameters.reference_strength_multiple = encoded.map(() => 0.6);
      payload.parameters.reference_information_extracted_multiple = encoded.map(() => 1);
    }
    const response = await this.limiter.execute(this.endpoint.id, this.endpoint.concurrency, input.signal, () => requestBackend(this.endpoint.url.replace(/\/$/, '') + '/ai/generate-image', { method: 'POST', headers, body: JSON.stringify(payload) }, input.signal, [this.secret]), input.onProgress);
    await assertBackendResponse(response, [this.secret]);
    const bytes = extractNaiZip(await readBackendBytes(response, input.signal));
    return imageOutput(bytes, { backend: 'nai', model: this.plan.model, width: this.plan.width, height: this.plan.height, seed: payload.parameters.seed as number, prompt: payload.input, negative: payload.parameters.negative_prompt as string, artistName: this.artist?.name, sampler: payload.parameters.sampler as string, steps: payload.parameters.steps as number, cfg: this.plan.scale, createdAt: Date.now() });
  }
}
export async function testNaiConnection(endpoint: NaiEndpointConfig, secret: string, signal: AbortSignal = new AbortController().signal): Promise<unknown> {
  if (!secret) throw new ImageBackendError('not_configured', 'NovelAI key is not configured');
  const response = await requestBackend(endpoint.url.replace(/\/$/, '') + '/user/subscription', { headers: { authorization: 'Bearer ' + secret } }, signal, [secret]);
  await assertBackendResponse(response, [secret]);
  return response.json();
}

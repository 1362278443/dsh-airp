import { convertWeights } from '../../../shared/images/index.js';
import type { OpenAiImageChannelConfig } from '../../../shared/images/index.js';
import { assertBackendResponse, fetchRemoteImageSafe, imageOutput, ImageBackendError, MAX_IMAGE_BYTES, readBoundedBytes, requestBackend } from './types.js';
import type { ImageBackendAdapter, ImageGenerateInput, ImageGenerateOutput } from './types.js';
import { NaiRateLimiter } from './nai-rate-limit.js';

const onlineLimiter = new NaiRateLimiter();
function configuredImageSize(width: number, height: number): { aspectRatio: string; imageSize: string } {
  const ratios = ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16', '21:9'];
  const aspectRatio = ratios.reduce((best, ratio) => {
    const value = (item: string) => { const [w, h] = item.split(':').map(Number); return Math.abs(Math.log(width / height / (w / h))); };
    return value(ratio) < value(best) ? ratio : best;
  }, ratios[0]);
  return { aspectRatio, imageSize: width * height > 7_000_000 ? '4K' : width * height > 2_000_000 ? '2K' : '1K' };
}

interface InlineImage { inlineData?: { data?: string; mimeType?: string }; inline_data?: { data?: string; mime_type?: string } }
interface ChatImage { type?: string; image_url?: { url?: string } | string; imageUrl?: { url?: string }; url?: string; text?: string }
interface OnlineResponse {
  data?: Array<{ b64_json?: string; url?: string }>;
  candidates?: Array<{ content?: { parts?: InlineImage[] } }>;
  choices?: Array<{ message?: { content?: string | ChatImage[]; images?: ChatImage[] } }>;
}
function channelHeaders(channel: OpenAiImageChannelConfig, secret: string): Record<string, string> {
  if (channel.authMode === 'none') return {};
  if (!secret) throw new ImageBackendError('not_configured', 'Image channel key is not configured');
  return channel.authMode === 'x-goog-api-key' ? { 'x-goog-api-key': secret } : { authorization: 'Bearer ' + secret };
}
async function decodeOnlineImage(result: OnlineResponse, protocol: OpenAiImageChannelConfig['protocol'], signal: AbortSignal): Promise<Uint8Array> {
  const base64 = result.data?.[0]?.b64_json;
  if (base64) return Buffer.from(base64, 'base64');
  if (protocol === 'gemini') {
    for (const candidate of result.candidates ?? []) for (const part of candidate.content?.parts ?? []) {
      const image = part.inlineData ?? part.inline_data;
      if (image?.data) return Buffer.from(image.data, 'base64');
    }
  }
  let url = result.data?.[0]?.url;
  if (!url && protocol === 'gemini-chat') {
    const message = result.choices?.[0]?.message;
    const content = message?.content;
    const images = [...(message?.images ?? []), ...(Array.isArray(content) ? content : [])];
    for (const image of images) {
      url = typeof image.image_url === 'string' ? image.image_url : image.image_url?.url ?? image.imageUrl?.url ?? image.url;
      if (url) break;
    }
    const text = typeof content === 'string' ? content : images.map(part => part.text ?? '').join('\n');
    if (!url) url = /!\[[^\]]*\]\((https?:\/\/[^\s)]+|data:image\/[^\s)]+)\)/i.exec(text)?.[1] ?? /data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+/i.exec(text)?.[0];
  }
  if (url?.startsWith('data:')) {
    const match = /^data:image\/(?:png|jpeg|webp|gif);base64,([A-Za-z0-9+/=]+)$/i.exec(url);
    if (!match) throw new ImageBackendError('backend_error', 'Invalid inline image response');
    return Buffer.from(match[1], 'base64');
  }
  if (url) return (await fetchRemoteImageSafe(url, signal)).bytes;
  throw new ImageBackendError('backend_error', 'Image channel returned no image');
}
export class OpenAiGeminiBackend implements ImageBackendAdapter {
  constructor(private readonly channel: OpenAiImageChannelConfig, private readonly secret = '') {}
  async generate(input: ImageGenerateInput): Promise<ImageGenerateOutput> {
    const channel = this.channel, headers = channelHeaders(channel, this.secret), base = channel.baseUrl.replace(/\/$/, '');
    if (!base || !channel.model) throw new ImageBackendError('not_configured', 'Image channel URL and model are required');
    if (!input.prompt.trim()) throw new ImageBackendError('invalid_args', 'An image prompt is required');
    const backend = channel.protocol === 'openai-images' ? 'openai-images' : 'gemini';
    const prompt = convertWeights([channel.stylePrefix, input.prompt].filter(Boolean).join('\n'), backend);
    const referenceNames = input.referenceImages?.map((reference, index) => `Reference image ${index + 1}: ${reference.name}`).join('\n');
    const description = [prompt, referenceNames, input.negative?.trim() ? 'Avoid: ' + convertWeights(input.negative, backend) : ''].filter(Boolean).join('\n\n');
    const references = input.referenceImages ?? [];
    let endpoint: string, body: string | FormData;
    if (channel.protocol === 'openai-images') {
      if (references.length) {
        endpoint = base + '/images/edits';
        const form = new FormData(); form.append('model', channel.model); form.append('prompt', description); form.append('n', '1'); form.append('size', `${channel.width}x${channel.height}`);
        if (channel.quality) form.append('quality', channel.quality);
        for (const reference of references) form.append(references.length === 1 ? 'image' : 'image[]', new Blob([reference.bytes as Uint8Array<ArrayBuffer>], { type: reference.mediaType }), reference.name);
        body = form;
      } else {
        endpoint = base + '/images/generations'; headers['content-type'] = 'application/json';
        body = JSON.stringify({ model: channel.model, prompt: description, n: 1, size: `${channel.width}x${channel.height}`, ...(channel.quality ? { quality: channel.quality } : {}) });
      }
    } else if (channel.protocol === 'gemini') {
      endpoint = base + '/models/' + encodeURIComponent(channel.model.replace(/^models\//, '')) + ':generateContent'; headers['content-type'] = 'application/json';
      const imageConfig = configuredImageSize(channel.width, channel.height);
      body = JSON.stringify({ contents: [{ role: 'user', parts: [{ text: description }, ...references.map(reference => ({ inlineData: { mimeType: reference.mediaType, data: Buffer.from(reference.bytes.buffer, reference.bytes.byteOffset, reference.bytes.byteLength).toString('base64') } }))] }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig } });
    } else {
      endpoint = base + '/chat/completions'; headers['content-type'] = 'application/json';
      const dimensions = configuredImageSize(channel.width, channel.height);
      body = JSON.stringify({ model: channel.model, stream: false, messages: [{ role: 'user', content: references.length ? [{ type: 'text', text: description }, ...references.map(reference => ({ type: 'image_url', image_url: { url: 'data:' + reference.mediaType + ';base64,' + Buffer.from(reference.bytes.buffer, reference.bytes.byteOffset, reference.bytes.byteLength).toString('base64') } }))] : description }], modalities: ['text', 'image'], image_config: { aspect_ratio: dimensions.aspectRatio, image_size: dimensions.imageSize } });
    }
    input.onProgress?.({ phase: 'generating' });
    const response = await onlineLimiter.execute('online:' + channel.id, 1, input.signal, () => requestBackend(endpoint, { method: 'POST', headers, body }, input.signal, [this.secret]), input.onProgress);
    await assertBackendResponse(response, [this.secret]);
    let result: OnlineResponse;
    const raw = await readBoundedBytes(response, input.signal, Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 1024 * 1024);
    try { result = JSON.parse(Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('utf8')) as OnlineResponse; }
    catch { throw new ImageBackendError('backend_error', 'Invalid image channel response'); }
    return imageOutput(await decodeOnlineImage(result, channel.protocol, input.signal), { backend, model: channel.model, width: channel.width, height: channel.height, prompt, negative: input.negative, createdAt: Date.now() });
  }
}
export async function testOnlineConnection(channel: OpenAiImageChannelConfig, secret = '', signal: AbortSignal = new AbortController().signal): Promise<unknown> {
  const headers = channelHeaders(channel, secret), base = channel.baseUrl.replace(/\/$/, '');
  const response = await requestBackend(base + (channel.protocol === 'gemini' ? '/models/' + encodeURIComponent(channel.model.replace(/^models\//, '')) : '/models'), { headers }, signal, [secret]);
  await assertBackendResponse(response, [secret]);
  return response.json();
}

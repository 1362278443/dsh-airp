import sharp from 'sharp';
import { ContractError } from '../../shared/core/model.js';
import { detectImageMediaType, MAX_IMAGE_BYTES } from './backends/types.js';
import type { ImageMediaType } from '../../shared/images/index.js';

const MAX_PIXELS = 64 * 1024 * 1024;

function raster(bytes: Uint8Array) {
  if (!bytes.byteLength || bytes.byteLength > MAX_IMAGE_BYTES || !detectImageMediaType(bytes))
    throw new ContractError('图片格式或文件大小不合法', 'invalid-import');
  return sharp(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), {
    limitInputPixels: MAX_PIXELS, failOn: 'error',
  });
}

export async function inspectRaster(bytes: Uint8Array): Promise<{ mediaType: ImageMediaType; width: number; height: number }> {
  try {
    const metadata = await raster(bytes).metadata();
    if (!metadata.width || !metadata.height || metadata.width * metadata.height > MAX_PIXELS)
      throw new ContractError('图片尺寸超出范围', 'payload-too-large');
    const swapped = metadata.orientation !== undefined && metadata.orientation >= 5;
    return { mediaType: detectImageMediaType(bytes)!, width: swapped ? metadata.height : metadata.width,
      height: swapped ? metadata.width : metadata.height };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    throw new ContractError('图片无法解码', 'invalid-import');
  }
}

/** First frame, aspect-preserving fit; generated artwork is never cropped like a cover. */
export async function makeImageThumbnail(bytes: Uint8Array, size: number): Promise<Uint8Array> {
  try {
    return await raster(bytes).rotate().resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
  } catch (error) {
    if (error instanceof ContractError) throw error;
    throw new ContractError('图片无法生成缩略图', 'invalid-import');
  }
}

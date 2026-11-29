import { PNG } from 'pngjs';
import { inflateSync } from 'node:zlib';
import { ContractError } from '../../shared/core/model.js';
import type { CoverThumbnailSize } from '../../shared/core/protocol.js';

const MAX_PIXELS = 16 * 1024 * 1024;

function compressedRaster(input: Buffer): Buffer {
  const blocks: Buffer[] = [];
  for (let offset = 8; offset + 12 <= input.length;) {
    const end = offset + 12 + input.readUInt32BE(offset);
    if (end > input.length) throw new Error('PNG chunk length exceeds input');
    const type = input.toString('ascii', offset + 4, offset + 8);
    if (type === 'IEND') break;
    if (type === 'IDAT') blocks.push(input.subarray(offset + 8, end - 4));
    offset = end;
  }
  return Buffer.concat(blocks);
}

export function makeCoverThumbnail(bytes: Uint8Array, resolution: CoverThumbnailSize): Uint8Array {
  const input = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (input.length < 33 || input.toString('hex', 0, 8) !== '89504e470d0a1a0a' || input.toString('ascii', 12, 16) !== 'IHDR')
    throw new ContractError('封面不是有效的 PNG', 'invalid-import');
  const sourceWidth = input.readUInt32BE(16), sourceHeight = input.readUInt32BE(20);
  if (!sourceWidth || !sourceHeight || sourceWidth * sourceHeight > MAX_PIXELS)
    throw new ContractError('封面尺寸超出缩略图范围', 'payload-too-large');
  let source: ReturnType<typeof PNG.sync.read>;
  try {
    if (input[28] === 1) {
      inflateSync(compressedRaster(input), { maxOutputLength: sourceWidth * sourceHeight * 8 + 7 * (sourceHeight + 1) });
    }
    source = PNG.sync.read(input);
  } catch {
    throw new ContractError('封面无法解码', 'invalid-import');
  }
  const edge = Math.min(source.width, source.height);
  const size = Math.min(edge, resolution);
  const cropLeft = Math.round((source.width - edge) / 2);
  const cropTop = Math.round((source.height - edge) / 4);
  const image = new PNG({ width: size, height: size });
  const data = image.data.fill(0);
  for (let row = 0; row < size; row++) {
    const top = cropTop + Math.floor(row * edge / size);
    const bottom = cropTop + Math.floor((row + 1) * edge / size);
    for (let column = 0; column < size; column++) {
      const left = cropLeft + Math.floor(column * edge / size);
      const right = cropLeft + Math.floor((column + 1) * edge / size);
      let alpha = 0, red = 0, green = 0, blue = 0;
      for (let sourceRow = top; sourceRow < bottom; sourceRow++) {
        for (let sourceColumn = left; sourceColumn < right; sourceColumn++) {
          const offset = (sourceRow * source.width + sourceColumn) * 4;
          const opacity = source.data[offset + 3];
          alpha += opacity;
          red += source.data[offset] * opacity;
          green += source.data[offset + 1] * opacity;
          blue += source.data[offset + 2] * opacity;
        }
      }
      const target = (row * size + column) * 4;
      if (alpha) {
        data[target] = Math.round(red / alpha);
        data[target + 1] = Math.round(green / alpha);
        data[target + 2] = Math.round(blue / alpha);
        data[target + 3] = Math.round(alpha / ((bottom - top) * (right - left)));
      }
    }
  }
  return PNG.sync.write(image);
}

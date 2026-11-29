/**
 * Re-encode any image the browser can decode as PNG. Character-card exports
 * embed the card JSON into the cover's PNG `tEXt` chunks, so every stored cover
 * has to be a real PNG; users can still pick whatever format they have.
 */
export async function toPng(file: File): Promise<Uint8Array> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error('这个文件不是浏览器能读取的图片');
  });
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('浏览器无法处理这张图片');
    context.drawImage(bitmap, 0, 0);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('无法把这张图片转成 PNG');
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    bitmap.close();
  }
}

/** Upload or clear one character's cover; an empty body clears it. */
import type { Asset } from '../../shared/core/model.js';
export async function saveCover(
  id: string,
  revision: number,
  contentHash: string,
  png: Uint8Array | null,
): Promise<Asset> {
  const response = await fetch(`api/airp/cover?id=${id}&revision=${revision}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'image/png', 'x-airp-content-hash': contentHash },
    ...(png === null ? {} : { body: new Blob([png as BlobPart], { type: 'image/png' }) }),
  });
  const body = (await response.json()) as { ok: true; value: Asset } | { ok: false; error: { message: string } };
  if (!body.ok) throw new Error(body.error.message);
  return body.value;
}

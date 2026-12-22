/** Painted filter-mask strengths: one byte per pixel, packed into a layer attachment */
import {
  compressTileBuffer, decompressTileBuffer, FILTER_MASK_MAX_SIDE,
  type FilterMaskImage, type FilterMaskImageRef, type LayerFilterMask,
} from '@atelier/shared';
import { layerAttachments } from '../services/layerAttachments';

/** The first byte says how the rest is stored */
const RAW = 0;
const LZ4 = 1;

export function packMaskImage(image: FilterMaskImage): Uint8Array {
  const { compression, data } = compressTileBuffer(image.data, 'lz4');
  const smaller = compression === 'lz4' && data.length < image.data.length;
  const body = smaller ? data : image.data;
  const out = new Uint8Array(body.length + 1);
  out[0] = smaller ? LZ4 : RAW;
  out.set(body, 1);
  return out;
}

export function unpackMaskImage(ref: Pick<FilterMaskImageRef, 'width' | 'height'>, bytes: Uint8Array): FilterMaskImage | null {
  const size = ref.width * ref.height;
  const body = bytes.subarray(1);
  const data = bytes[0] === LZ4 ? decompressTileBuffer(body, 'lz4', size) : body;
  return data.length === size ? { width: ref.width, height: ref.height, data } : null;
}

/** Masks painted before attachments: a PNG in the layer's own data */
async function decodeLegacyMask(url: string): Promise<FilterMaskImage | null> {
  if (typeof Image === 'undefined' || !url.startsWith('data:image/')) return null;
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    return null;
  }
  const { naturalWidth: width, naturalHeight: height } = img;
  if (!width || !height || Math.max(width, height) > FILTER_MASK_MAX_SIDE) return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0);
  const rgba = ctx.getImageData(0, 0, width, height).data;
  canvas.width = canvas.height = 0;
  const data = new Uint8Array(width * height);
  for (let i = 0; i < data.length; i++) data[i] = rgba[i * 4];
  return { width, height, data };
}

export const hasMaskImage = (mask: LayerFilterMask): boolean => Boolean(mask.image || mask.maskDataUrl);

/** A mask's painted strength; null when it has none (or none arrived within `ms`) */
export async function loadFilterMaskImage(mask: LayerFilterMask, ms = Infinity): Promise<FilterMaskImage | null> {
  if (mask.image) {
    const bytes = await layerAttachments.waitFor(mask.image.hash, ms);
    return bytes && unpackMaskImage(mask.image, bytes);
  }
  return mask.maskDataUrl ? decodeLegacyMask(mask.maskDataUrl) : null;
}

/** Stores a painted strength and returns what the mask keeps of it */
export async function storeFilterMaskImage(image: FilterMaskImage): Promise<FilterMaskImageRef> {
  const hash = await layerAttachments.put(packMaskImage(image));
  return { hash, width: image.width, height: image.height };
}

import {
  CHAT_ATTACHMENT_MAX_BYTES,
  CHAT_ATTACHMENT_MAX_SIDE,
  CHAT_LAYER_NAME_MAX,
  type ChatLayerAttachment,
  type LayerModel,
} from '@atelier/shared';
import { compositeLayers, type LayerCanvasItem } from '../engine/layerComposite';
import { readyFilterMaskItems } from '../engine/filterMaskBake';

/**
 * 傳送至聊天室: renders the chosen layers (a raster / vector / text layer, a folder with what is
 * inside it, or several layers merged), crops to the painted area, fits the longest side in 1280 px
 * and encodes WebP (PNG where WebP is unavailable) under the chat attachment limit.
 */
export type LayerChatCaptureResult =
  | { ok: true; attachment: ChatLayerAttachment }
  | { ok: false; reason: 'empty' | 'too_large' };

/** The chosen layers plus everything inside chosen folders */
export function subtreeIds(layers: readonly LayerModel[], ids: readonly string[]): Set<string> {
  const out = new Set(ids);
  let grew = true;
  while (grew) {
    grew = false;
    for (const layer of layers) {
      if (layer.parentId && out.has(layer.parentId) && !out.has(layer.id)) {
        out.add(layer.id);
        grew = true;
      }
    }
  }
  return out;
}

/** Bounding box of pixels with alpha > 0, or null when there are none */
export function alphaBounds(data: Uint8ClampedArray | Uint8Array, width: number, height: number): { x: number; y: number; w: number; h: number } | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (data[row + x * 4 + 3] === 0) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

/** Size that fits inside `max` on the longest side, never upscaled, at least 1 px */
export function fitWithin(width: number, height: number, max = CHAT_ATTACHMENT_MAX_SIDE): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Items to composite: the chosen subtree, plus its folders (forced visible so a hidden folder still shows its picture) */
export function chatCaptureItems(items: readonly LayerCanvasItem[], layers: readonly LayerModel[], ids: readonly string[]): LayerCanvasItem[] {
  const keep = subtreeIds(layers, ids);
  const byId = new Map(layers.map((l) => [l.id, l]));
  const forceVisible = new Set(ids);
  for (const id of ids) {
    for (let parent = byId.get(byId.get(id)?.parentId ?? ''); parent; parent = byId.get(parent.parentId ?? '')) {
      keep.add(parent.id);
      forceVisible.add(parent.id);
    }
  }
  return items
    .filter((item) => keep.has(item.layer.id) && item.layer.layerType !== 'adjustment')
    .map((item) => (forceVisible.has(item.layer.id) && !item.layer.isVisible ? { ...item, layer: { ...item.layer, isVisible: true } } : item));
}

function encode(canvas: HTMLCanvasElement, quality: number): string {
  const webp = canvas.toDataURL('image/webp', quality);
  return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/png');
}

export async function captureLayersForChat(params: {
  items: readonly LayerCanvasItem[];
  layers: readonly LayerModel[];
  layerIds: readonly string[];
  width: number;
  height: number;
  /** Name for a multi-layer preview */
  mergedName: (count: number) => string;
  maxBytes?: number;
}): Promise<LayerChatCaptureResult> {
  const { layers, layerIds, width, height } = params;
  const maxBytes = params.maxBytes ?? CHAT_ATTACHMENT_MAX_BYTES;
  const items = await readyFilterMaskItems(chatCaptureItems(params.items, layers, layerIds), width, height);
  const composite = compositeLayers(items, width, height, null);
  // Find the painted area on a small copy, then crop the full-size picture
  const probe = fitWithin(width, height, 1024);
  const small = document.createElement('canvas');
  small.width = probe.width;
  small.height = probe.height;
  const sctx = small.getContext('2d', { willReadFrequently: true })!;
  sctx.drawImage(composite, 0, 0, probe.width, probe.height);
  const box = alphaBounds(sctx.getImageData(0, 0, probe.width, probe.height).data, probe.width, probe.height);
  if (!box) return { ok: false, reason: 'empty' };
  const sx = width / probe.width;
  const sy = height / probe.height;
  const crop = {
    x: Math.max(0, Math.floor((box.x - 1) * sx)),
    y: Math.max(0, Math.floor((box.y - 1) * sy)),
    w: 0,
    h: 0,
  };
  crop.w = Math.min(width, Math.ceil((box.x + box.w + 1) * sx)) - crop.x;
  crop.h = Math.min(height, Math.ceil((box.y + box.h + 1) * sy)) - crop.y;

  let size = fitWithin(crop.w, crop.h);
  for (let attempt = 0; attempt < 6; attempt++) {
    const out = document.createElement('canvas');
    out.width = size.width;
    out.height = size.height;
    const ctx = out.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(composite, crop.x, crop.y, crop.w, crop.h, 0, 0, size.width, size.height);
    for (const quality of [0.92, 0.8, 0.65]) {
      const url = encode(out, quality);
      if (url.length <= maxBytes) {
        const single = layerIds.length === 1 ? layers.find((l) => l.id === layerIds[0]) : undefined;
        const name = single ? single.name : params.mergedName(layerIds.length);
        return {
          ok: true,
          attachment: {
            kind: 'layer_image',
            ...(single ? { layerId: single.id } : {}),
            layerName: Array.from(name.trim() || 'Layer').slice(0, CHAT_LAYER_NAME_MAX).join(''),
            layerType: single ? single.layerType : 'merged',
            width: size.width,
            height: size.height,
            imageDataUrl: url,
          },
        };
      }
      if (url.startsWith('data:image/png')) break; // PNG ignores quality: shrink instead
    }
    size = { width: Math.max(1, Math.round(size.width * 0.75)), height: Math.max(1, Math.round(size.height * 0.75)) };
  }
  return { ok: false, reason: 'too_large' };
}

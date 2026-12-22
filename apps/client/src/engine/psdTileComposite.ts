import {
  computeLayerEffectsPadding, filterMasksReach, hexToRgb01, invertAffine, type Affine2D, type LayerModel,
} from '@atelier/shared';
import type { CroppedLayerPixels } from './LayerManager';
import { crc32, zlibDeflate } from './color/iccEmbed';
import { compositeLayers, LayerTree, type LayerCanvasItem } from './layerComposite';
import type { LayerHierarchy } from './layerHierarchy';

type Bounds = Pick<CroppedLayerPixels, 'left' | 'top' | 'right' | 'bottom'>;
type Pixels = { width: number; height: number; data: Uint8ClampedArray };

function sourceBounds(region: Bounds, inverse: Affine2D): Bounds {
  if (inverse.isIdentity) return region;
  const points = [
    [region.left, region.top], [region.left, region.bottom],
    [region.right, region.top], [region.right, region.bottom],
  ];
  const x = points.map(([x, y]) => inverse.a * x + inverse.c * y + inverse.tx);
  const y = points.map(([x, y]) => inverse.b * x + inverse.d * y + inverse.ty);
  return {
    left: Math.floor(Math.min(...x)) - 1, top: Math.floor(Math.min(...y)) - 1,
    right: Math.ceil(Math.max(...x)) + 1, bottom: Math.ceil(Math.max(...y)) + 1,
  };
}

function cropCanvas(pixels: CroppedLayerPixels | undefined, bounds: Bounds, empty: HTMLCanvasElement) {
  const left = Math.max(pixels?.left ?? bounds.right, bounds.left);
  const top = Math.max(pixels?.top ?? bounds.bottom, bounds.top);
  const right = Math.min(pixels?.right ?? bounds.left, bounds.right);
  const bottom = Math.min(pixels?.bottom ?? bounds.top, bounds.bottom);
  let canvas: HTMLCanvasElement | undefined;
  return {
    origin: { x: left, y: top },
    get canvas() {
      if (!pixels || right <= left || bottom <= top) return empty;
      if (canvas) return canvas;
      canvas = document.createElement('canvas');
      canvas.width = right - left;
      canvas.height = bottom - top;
      const ctx = canvas.getContext('2d')!;
      const image = ctx.createImageData(canvas.width, canvas.height);
      for (let y = 0; y < canvas.height; y++) {
        const start = ((y + top - pixels.top) * pixels.width + left - pixels.left) * 4;
        image.data.set(pixels.data.subarray(start, start + canvas.width * 4), y * canvas.width * 4);
      }
      ctx.putImageData(image, 0, 0);
      return canvas;
    },
    release() {
      if (canvas) canvas.width = canvas.height = 0;
      canvas = undefined;
    },
  };
}

/** Composite one document region at a time so effects, masks and groups use bounded scratch surfaces. */
export async function compositeCroppedLayers(
  hierarchy: LayerHierarchy, masks: ReadonlyMap<string, LayerModel>, pixels: ReadonlyMap<string, CroppedLayerPixels>,
  width: number, height: number, bgColor: string,
): Promise<Pixels> {
  const data = new Uint8ClampedArray(width * height * 4);
  if (typeof document === 'undefined') {
    compositeHeadless(data, width, hierarchy, masks, pixels, bgColor);
    return { width, height, data };
  }
  const layerModels = [...hierarchy.byId.values()];
  const empty = document.createElement('canvas');
  empty.width = empty.height = 0;
  const target = document.createElement('canvas');
  const metadata = new LayerTree(layerModels.map((layer) => ({ layer, canvas: empty })));
  const transforms = new Map(metadata.items.map((item) => [item.layer.id,
    invertAffine(metadata.transformMatrix(item, width, height))]));
  const padFor = (model: LayerModel) => computeLayerEffectsPadding(model.meta?.effects) + filterMasksReach(model.meta?.filterMasks);
  const padding = Math.max(0, ...layerModels.map((layer) =>
    padFor(layer) + [...hierarchy.ancestors(layer)].reduce((sum, parent) => sum + padFor(parent), 0)));
  const step = 1024;
  let completed = 0;
  try {
    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const right = Math.min(width, x + step), bottom = Math.min(height, y + step);
        const region = {
          left: Math.max(0, x - padding), top: Math.max(0, y - padding),
          right: Math.min(width, right + padding), bottom: Math.min(height, bottom + padding),
        };
        const items: LayerCanvasItem[] = [];
        const releaseMasks: (() => void)[] = [];
        try {
          for (const layer of layerModels) {
            const inverse = transforms.get(layer.id);
            const bounds = inverse ? sourceBounds(region, inverse) : region;
            const source = cropCanvas(inverse ? pixels.get(layer.id) : undefined, bounds, empty);
            const item: LayerCanvasItem = { layer, get canvas() { return source.canvas; }, pixelOrigin: source.origin };
            const before = inverse && pixels.get(layer.id)?.clipPixels;
            const shape = before ? cropCanvas(before, bounds, empty) : null;
            if (shape) item.clipSource = { layer, get canvas() { return shape.canvas; }, pixelOrigin: shape.origin };
            const mask = masks.get(layer.id);
            if (mask?.isVisible) {
              const scopeMask = layer.layerType === 'group' || layer.layerType === 'adjustment';
              const maskSource = cropCanvas(pixels.get(mask.id), scopeMask ? region : bounds, empty);
              item.mask = { get canvas() { return maskSource.canvas; }, origin: maskSource.origin,
                enabled: true, inverted: Boolean(mask.meta?.maskInverted) };
              if (scopeMask) releaseMasks.push(maskSource.release);
              else item.releasePixels = maskSource.release;
            }
            if (item.clipSource) item.clipSource.mask = item.mask;
            const releaseMask = item.releasePixels;
            item.releasePixels = () => { source.release(); shape?.release(); releaseMask?.(); };
            items.push(item);
          }
          compositeLayers(items, region.right - region.left, region.bottom - region.top, bgColor, target,
            { x: region.left, y: region.top, documentWidth: width, documentHeight: height });
          const core = target.getContext('2d')!.getImageData(x - region.left, y - region.top, right - x, bottom - y);
          for (let row = 0; row < core.height; row++) {
            const offset = row * core.width * 4;
            data.set(core.data.subarray(offset, offset + core.width * 4), ((y + row) * width + x) * 4);
          }
        } finally {
          for (const item of items) item.releasePixels?.();
          for (const release of releaseMasks) release();
        }
        if (++completed % 2 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
    return { width, height, data };
  } finally {
    target.width = target.height = 0;
  }
}

function pixelOffset(crop: CroppedLayerPixels, x: number, y: number) {
  if (x < crop.left || x >= crop.right || y < crop.top || y >= crop.bottom) return -1;
  return ((y - crop.top) * crop.width + x - crop.left) * 4;
}

/** Source-over fallback for runtimes without a 2D canvas. */
function compositeHeadless(
  data: Uint8ClampedArray, width: number, hierarchy: LayerHierarchy, masks: ReadonlyMap<string, LayerModel>,
  pixels: ReadonlyMap<string, CroppedLayerPixels>, bgColor: string,
) {
  const [r, g, b] = hexToRgb01(bgColor).map((channel) => Math.round(channel * 255));
  const alpha = bgColor === 'transparent' ? 0 : /^#[\da-f]{8}$/i.test(bgColor) ? parseInt(bgColor.slice(7), 16) : 255;
  const rgba = new Uint8ClampedArray([r, g, b, alpha]);
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
  for (const layer of hierarchy.descendants(null)) {
    const crop = pixels.get(layer.id);
    if (!crop || !hierarchy.visible(layer)) continue;
    const chain = [layer, ...hierarchy.ancestors(layer)];
    const opacity = chain.reduce((value, item) => value * item.opacity, 1);
    const activeMasks = chain.flatMap(({ id }) => {
      const mask = masks.get(id);
      return mask?.isVisible ? [{ crop: pixels.get(mask.id), inverted: Boolean(mask.meta?.maskInverted) }] : [];
    });
    const base = hierarchy.clipBase(layer);
    const baseCrop = base && pixels.get(base.id);
    for (let y = crop.top; y < crop.bottom; y++) {
      for (let x = crop.left; x < crop.right; x++) {
        const src = pixelOffset(crop, x, y);
        let a = (crop.data[src + 3] / 255) * opacity;
        if (!a) continue;
        for (const mask of activeMasks) {
          const off = mask.crop ? pixelOffset(mask.crop, x, y) : -1;
          const coverage = off < 0 ? 0 : (mask.crop!.data[off] * mask.crop!.data[off + 3]) / 65025;
          a *= mask.inverted ? 1 - coverage : coverage;
        }
        if (baseCrop) {
          const off = pixelOffset(baseCrop, x, y);
          a *= off < 0 ? 0 : baseCrop.data[off + 3] / 255;
        } else if (base && base.layerType !== 'adjustment' && base.layerType !== 'group') continue;
        if (!a) continue;
        const dst = (y * width + x) * 4;
        const keep = (data[dst + 3] / 255) * (1 - a);
        const outAlpha = a + keep;
        for (let c = 0; c < 3; c++) data[dst + c] = (crop.data[src + c] * a + data[dst + c] * keep) / outAlpha;
        data[dst + 3] = outAlpha * 255;
      }
    }
  }
}

export async function psdPreviewDataUrl(composite: Pixels): Promise<string> {
  const scale = Math.min(1, 512 / Math.max(composite.width, composite.height));
  const width = Math.max(1, Math.round(composite.width * scale));
  const height = Math.max(1, Math.round(composite.height * scale));
  const stepX = composite.width / width, stepY = composite.height / height;
  const thumb = new Uint8ClampedArray(width * height * 4);
  // Average source pixels with premultiplied alpha so thin strokes survive downsampling.
  for (let y = 0; y < height; y++) {
    const top = Math.floor(y * stepY), bottom = Math.floor((y + 1) * stepY + 1e-8);
    for (let x = 0; x < width; x++) {
      const left = Math.floor(x * stepX), right = Math.floor((x + 1) * stepX + 1e-8);
      let alpha = 0, r = 0, g = 0, b = 0;
      for (let sy = top; sy < bottom; sy++) {
        let offset = (sy * composite.width + left) * 4;
        for (let sx = left; sx < right; sx++, offset += 4) {
          const a = composite.data[offset + 3];
          r += composite.data[offset] * a;
          g += composite.data[offset + 1] * a;
          b += composite.data[offset + 2] * a;
          alpha += a;
        }
      }
      if (!alpha) continue;
      const dst = (y * width + x) * 4;
      thumb[dst] = r / alpha;
      thumb[dst + 1] = g / alpha;
      thumb[dst + 2] = b / alpha;
      thumb[dst + 3] = alpha / ((right - left) * (bottom - top));
    }
  }
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    try {
      canvas.getContext('2d')!.putImageData(new ImageData(thumb, width, height), 0, 0);
      return canvas.toDataURL('image/png');
    } finally {
      canvas.width = canvas.height = 0;
    }
  }
  const stride = width * 4;
  const rows = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) rows.set(thumb.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8;
  header[9] = 6;
  const chunk = (type: string, data: Uint8Array) => {
    const result = new Uint8Array(data.length + 12);
    const view = new DataView(result.buffer);
    view.setUint32(0, data.length);
    result.set(new TextEncoder().encode(type), 4);
    result.set(data, 8);
    view.setUint32(result.length - 4, crc32(result, 4, result.length - 4));
    return result;
  };
  const png = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header), chunk('IDAT', await zlibDeflate(rows)), chunk('IEND', new Uint8Array()),
  ];
  let binary = '';
  for (const part of png) {
    for (let i = 0; i < part.length; i += 8192) binary += String.fromCharCode(...part.subarray(i, i + 8192));
  }
  return `data:image/png;base64,${btoa(binary)}`;
}

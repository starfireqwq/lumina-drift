import {
  applyLayerEffectsToRgba,
  computeLayerEffectsPadding,
  hasActiveLayerEffects,
  withFolderBorders,
  hexToRgb01,
  normalizeAdjustment,
  normalizeHexColor,
  type BlendMode,
  type LayerEffectsMeta,
  type LayerModel,
} from '@atelier/shared';
import { writePsd, type BlendMode as PsdBlendMode, type Layer, type LayerColor, type LayerEffectsInfo, type Psd } from 'ag-psd';
import type { CroppedLayerPixels } from './LayerManager';
import { croppedWithFilterMasks } from './filterMaskBake';
import { canEmbedIccInRgbImage, type IccEmbedChoice } from './color/iccEmbed';
import { LayerHierarchy } from './layerHierarchy';
import { projectIoWorkerClient } from './projectIoWorkerClient';
import { luminaToPsdAdjustment, psdIsolatedGroupIds } from './psdAdjustmentMapping';
import { compositeCroppedLayers, psdPreviewDataUrl } from './psdTileComposite';

export function mapToPsdBlendMode(mode: BlendMode): PsdBlendMode {
  switch (mode) {
    case 'multiply':
      return 'multiply';
    case 'linear_burn':
      return 'linear burn';
    case 'screen':
      return 'screen';
    case 'overlay':
      return 'overlay';
    case 'darken':
      return 'darken';
    case 'darker_color':
      return 'darker color';
    case 'lighten':
      return 'lighten';
    case 'lighter_color':
      return 'lighter color';
    case 'color_dodge':
      return 'color dodge';
    case 'color_burn':
      return 'color burn';
    case 'hard_light':
      return 'hard light';
    case 'soft_light':
      return 'soft light';
    case 'vivid_light':
      return 'vivid light';
    case 'linear_light':
      return 'linear light';
    case 'pin_light':
      return 'pin light';
    case 'hard_mix':
      return 'hard mix';
    case 'difference':
      return 'difference';
    case 'exclusion':
      return 'exclusion';
    case 'subtract':
      return 'subtract';
    case 'divide':
      return 'divide';
    case 'add':
    case 'glow':
      return 'linear dodge';
    case 'hue':
      return 'hue';
    case 'saturation':
      return 'saturation';
    case 'color':
      return 'color';
    case 'luminosity':
      return 'luminosity';
    default:
      return 'normal';
  }
}

const toPsdColor = (hex: string) => {
  const [r, g, b] = hexToRgb01(hex);
  return { r: Math.round(r * 255), g: Math.round(g * 255), b: Math.round(b * 255) };
};

const PSD_LAYER_COLORS: ReadonlyArray<readonly [Exclude<LayerColor, 'none'>, string]> = [
  ['red', '#EF4444'],
  ['orange', '#FB923C'],
  ['yellow', '#FACC15'],
  ['green', '#4ADE80'],
  ['blue', '#38BDF8'],
  ['violet', '#C084FC'],
  ['gray', '#9CA3AF'],
  ['seafoam', '#2DD4BF'],
  ['indigo', '#818CF8'],
  ['magenta', '#F472B6'],
  ['fuchsia', '#E879F9'],
];

export function mapPsdLayerColorToHex(color: LayerColor | string | null | undefined): string | null {
  const normalized = color?.trim().toLowerCase();
  return PSD_LAYER_COLORS.find(([label]) => label === normalized)?.[1] ?? null;
}

export function mapHexToPsdLayerColor(hex: string | null | undefined): Exclude<LayerColor, 'none'> | undefined {
  const normalized = normalizeHexColor(hex)?.toUpperCase();
  if (!normalized) return undefined;

  const exact = PSD_LAYER_COLORS.find(([, paletteHex]) => paletteHex === normalized);
  if (exact) return exact[0];

  // These exact colors have requested labels that differ from their redmean nearest matches.
  if (normalized === '#0000FF') return 'blue';
  if (normalized === '#FFA500') return 'orange';
  if (normalized === '#800080') return 'violet';

  const { r, g, b } = toPsdColor(normalized);
  if (Math.max(r, g, b) - Math.min(r, g, b) <= 24) return 'gray';

  let closest: Exclude<LayerColor, 'none'> | undefined;
  let closestDistance = Infinity;
  for (const [label, paletteHex] of PSD_LAYER_COLORS) {
    if (label === 'gray') continue;
    const candidate = toPsdColor(paletteHex);
    const rmean = (r + candidate.r) / 2;
    const dr = r - candidate.r;
    const dg = g - candidate.g;
    const db = b - candidate.b;
    const distance = (2 + rmean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rmean) / 256) * db * db;
    if (distance < closestDistance) {
      closest = label;
      closestDistance = distance;
    }
  }
  return closest;
}

export const mapPsdEffects = (fx: LayerEffectsMeta | null | undefined): LayerEffectsInfo | undefined => {
  if (!hasActiveLayerEffects(fx) || !fx) return undefined;
  const out: LayerEffectsInfo = { scale: 1 };
  if (fx.border?.enabled && fx.border.mode === 'edge' && fx.border.width > 0 && fx.border.opacity > 0) {
    out.stroke = [{
      enabled: true,
      present: true,
      position: 'outside',
      fillType: 'color',
      blendMode: 'normal',
      size: { value: fx.border.width, units: 'Pixels' },
      opacity: fx.border.opacity,
      color: toPsdColor(fx.border.color),
    }];
  }
  if (fx.dropShadow?.enabled && fx.dropShadow.opacity > 0) {
    const dist = Math.hypot(fx.dropShadow.offsetX, fx.dropShadow.offsetY);
    const angle = dist > 0 ? Math.round((Math.atan2(-fx.dropShadow.offsetY, -fx.dropShadow.offsetX) * 180) / Math.PI) : 120;
    out.dropShadow = [{
      enabled: true,
      present: true,
      blendMode: 'multiply',
      color: toPsdColor(fx.dropShadow.color),
      opacity: fx.dropShadow.opacity,
      distance: { value: Math.round(dist), units: 'Pixels' },
      angle,
      size: { value: Math.max(0, fx.dropShadow.blur), units: 'Pixels' },
      choke: { value: Math.max(0, fx.dropShadow.spread ?? 0), units: 'Pixels' },
      useGlobalLight: false,
      antialiased: true,
    }];
  }
  if (fx.outerGlow?.enabled && fx.outerGlow.opacity > 0) {
    out.outerGlow = {
      enabled: true,
      present: true,
      blendMode: 'screen',
      color: toPsdColor(fx.outerGlow.color),
      opacity: fx.outerGlow.opacity,
      size: { value: Math.max(0, fx.outerGlow.radius), units: 'Pixels' },
      choke: { value: Math.max(0, fx.outerGlow.spread ?? 0), units: 'Pixels' },
      antialiased: true,
    };
  }
  if (fx.colorOverlay?.enabled && fx.colorOverlay.opacity > 0) {
    out.solidFill = [{
      enabled: true,
      present: true,
      blendMode: mapToPsdBlendMode(fx.colorOverlay.blendMode ?? 'normal'),
      color: toPsdColor(fx.colorOverlay.color),
      opacity: fx.colorOverlay.opacity,
    }];
  }
  return (out.stroke || out.dropShadow || out.outerGlow || out.solidFill) ? out : undefined;
};

export interface PsdTileExportParams {
  layers: LayerModel[];
  width: number;
  height: number;
  bgColor: string;
  readLayerCropped: (layerId: string) => Promise<CroppedLayerPixels | null>;
  options?: {
    icc?: IccEmbedChoice | null;
    onProgress?: (progress: { stage: 'layers' | 'composite' | 'encode'; done: number; total: number; percent: number }) => void;
    skipComposite?: boolean;
    signal?: AbortSignal;
  };
}

function imageFields({ left, top, right, bottom, width, height, data }: CroppedLayerPixels) {
  return { left, top, right, bottom, imageData: { width, height, data } };
}

function psdMask(layer: LayerModel, pixels: CroppedLayerPixels | undefined): Layer['mask'] {
  const inverted = Boolean(layer.meta?.maskInverted);
  const defaultColor = inverted ? 255 : 0;
  if (!pixels) return { defaultColor, disabled: !layer.isVisible };
  const data = new Uint8ClampedArray(pixels.data.length);
  for (let i = 0; i < data.length; i += 4) {
    const coverage = (pixels.data[i] * pixels.data[i + 3]) / 255;
    data[i] = data[i + 1] = data[i + 2] = inverted ? 255 - coverage : coverage;
    data[i + 3] = 255;
  }
  return { ...imageFields({ ...pixels, data }), defaultColor, disabled: !layer.isVisible };
}

function bakeWatercolor(pixels: CroppedLayerPixels, fx: LayerEffectsMeta | null | undefined, width: number, height: number) {
  if (!fx?.enabled || !fx.border?.enabled || fx.border.mode !== 'watercolor' || !fx.border.width || !fx.border.opacity) {
    return pixels;
  }
  const effects: LayerEffectsMeta = { enabled: true, border: fx.border };
  const pad = computeLayerEffectsPadding(effects);
  const left = Math.max(0, pixels.left - pad);
  const top = Math.max(0, pixels.top - pad);
  const right = Math.min(width, pixels.right + pad);
  const bottom = Math.min(height, pixels.bottom + pad);
  const w = right - left, h = bottom - top;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < pixels.height; y++) {
    const offset = y * pixels.width * 4;
    data.set(pixels.data.subarray(offset, offset + pixels.width * 4), ((y + pixels.top - top) * w + pixels.left - left) * 4);
  }
  return { left, top, right, bottom, width: w, height: h, data: applyLayerEffectsToRgba(data, w, h, effects) };
}

const nextTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export async function exportPhotoshopPsdFromTiles({
  layers: sourceLayers, width, height, bgColor, readLayerCropped: readSource, options = {},
}: PsdTileExportParams): Promise<{ uint8: Uint8Array; previewDataUrl: string }> {
  const { icc, onProgress, skipComposite, signal } = options;
  if (signal?.aborted) {
    throw typeof DOMException !== 'undefined'
      ? new DOMException('PSD export aborted.', 'AbortError')
      : Object.assign(new Error('PSD export aborted.'), { name: 'AbortError' });
  }
  if (icc && !canEmbedIccInRgbImage(icc.bytes)) throw new Error('icc_not_rgb');
  const source = await croppedWithFilterMasks({ layers: sourceLayers, readLayerCropped: readSource }, width, height, signal);
  const { readLayerCropped } = source;
  const layers = withFolderBorders(source.layers);
  const masks = new Map<string, LayerModel>();
  for (const layer of layers) {
    if (layer.layerType === 'mask' && layer.parentId && !masks.has(layer.parentId)) masks.set(layer.parentId, layer);
  }
  const hierarchy = new LayerHierarchy(layers.filter((layer) => layer.layerType !== 'mask'));
  const maskedGroups = new Set([...masks].filter(([, mask]) => mask.isVisible).map(([id]) => id));
  const isolatedGroups = hierarchy.isolatedGroups(maskedGroups);
  for (const id of psdIsolatedGroupIds([...hierarchy.byId.values()])) isolatedGroups.add(id);

  const pixels = new Map<string, CroppedLayerPixels>();
  const total = hierarchy.byId.size + masks.size;
  const report = (stage: 'layers' | 'composite' | 'encode', done: number, total: number) =>
    onProgress?.({ stage, done, total, percent: total ? Math.round(done * 100 / total) : 100 });
  let done = 0;
  const reportLayer = () => {
    report('layers', ++done, total);
    if (done % 2 === 0) return nextTurn();
  };
  report('layers', 0, total);
  const childrenOf = async (parentId: string | null): Promise<Layer[]> => {
    const children: Layer[] = [];
    for (const model of hierarchy.childrenOf(parentId)) {
      const group = model.layerType === 'group';
      const blend = mapToPsdBlendMode(model.blendMode);
      const layer: Layer = {
        name: model.name,
        opacity: model.opacity,
        blendMode: group && blend === 'normal' && !isolatedGroups.has(model.id) ? 'pass through' : blend,
        hidden: !model.isVisible,
        clipping: Boolean(model.clipToBelow),
      };
      const layerColor = mapHexToPsdLayerColor(model.meta?.paletteColor);
      if (layerColor) layer.layerColor = layerColor;
      const effects = mapPsdEffects(model.meta?.effects);
      if (effects) layer.effects = effects;
      const mask = masks.get(model.id);
      if (mask) {
        const crop = await readLayerCropped(mask.id);
        if (crop && !skipComposite && mask.isVisible) pixels.set(mask.id, crop);
        layer.mask = psdMask(mask, crop ?? undefined);
        await reportLayer();
      }
      if (group) {
        layer.opened = true;
        await reportLayer();
        layer.children = await childrenOf(model.id);
      } else {
        if (model.layerType === 'adjustment') {
          const adjustment = normalizeAdjustment(model.meta?.adjustment);
          await reportLayer();
          if (!adjustment) continue;
          layer.adjustment = luminaToPsdAdjustment(adjustment).adjustment;
        } else {
          const crop = await readLayerCropped(model.id);
          if (crop) {
            if (!skipComposite && hierarchy.visible(model)) pixels.set(model.id, crop);
            Object.assign(layer, imageFields(bakeWatercolor(crop, model.meta?.effects, width, height)));
          }
          await reportLayer();
        }
      }
      children.push(layer);
    }
    return children;
  };
  const children = await childrenOf(null);
  const psdDoc: Psd = { width, height, children, ...(icc ? { imageResources: { iccProfile: icc.bytes } } : {}) };
  let previewDataUrl = '';
  if (!skipComposite) {
    report('composite', 0, 1);
    await nextTurn();
    if (signal?.aborted) {
      throw typeof DOMException !== 'undefined'
        ? new DOMException('PSD export aborted.', 'AbortError')
        : Object.assign(new Error('PSD export aborted.'), { name: 'AbortError' });
    }
    const composite = await compositeCroppedLayers(hierarchy, masks, pixels, width, height, bgColor);
    psdDoc.imageData = composite;
    pixels.clear();
    if (typeof Worker === 'undefined') {
      previewDataUrl = await psdPreviewDataUrl(composite);
    }
    report('composite', 1, 1);
  }
  report('encode', 0, 1);
  await nextTurn();
  const encoded = typeof Worker !== 'undefined'
    ? await projectIoWorkerClient.writePsdDocument(psdDoc, {
        noBackground: true,
        generatePreview: !skipComposite && !previewDataUrl,
        signal,
        onProgress: (p) => {
          if (p.stage === 'encode') report('encode', p.done, p.total);
        },
      })
    : { uint8: new Uint8Array(writePsd(psdDoc, { noBackground: true })), previewDataUrl };
  if (encoded.previewDataUrl) previewDataUrl = encoded.previewDataUrl;
  report('encode', 1, 1);
  return { uint8: encoded.uint8, previewDataUrl };
}

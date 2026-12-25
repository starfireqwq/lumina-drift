/**
 * Layers with their filter masks worked into the pixels, for everything that reads layers without
 * the canvas shader: merging, exports, baking. The look comes from renderFilterMasks in
 * @atelier/shared, which the shader follows too.
 *
 * A mask acts on the layer's own pixels, before its tone, display colour, mask, clipping and
 * effects, so a layer handed on from here only has to drop its filter masks. Folders keep theirs:
 * the compositor applies those once the folder's content is merged.
 */
import {
  attachmentHashesOf, filterMasksReach, hasActiveLayerEffects, isActiveFilterMask, renderFilterMasks, scaleFilterMasks, scaleLayerEffects,
  withFolderBorders, type LayerEffectsMeta,
  type FilterMaskImage, type FilterMaskRegion, type LayerFilterMask, type LayerModel,
} from '@atelier/shared';
import { premultipliedToStraight, straightToPremultiplied } from '../utils/premultiply';
import { layerAttachments } from '../services/layerAttachments';
import { loadFilterMaskImage } from './filterMaskImages';
import { readyLayerPatterns } from './layerPatternImages';
import { readyLayerLuts } from './lutAttachments';
import { resolveLayerClipBases } from './layerHierarchy';
import type { LayerCanvasItem } from './layerComposite';
import type { CroppedLayerPixels } from './LayerManager';

/** How long an export waits for a painted mask another painter still has to send */
const IMAGE_WAIT_MS = 8000;
const CACHE_BYTES = 96 * 1024 * 1024;

const activeMasks = (layer: Pick<LayerModel, 'meta'>): LayerFilterMask[] =>
  Array.isArray(layer.meta?.filterMasks) ? layer.meta.filterMasks.filter(isActiveFilterMask) : [];

/** Filters that move the edge of the layer: what is clipped to it follows the edge without them */
const MOVES_EDGE: ReadonlySet<LayerFilterMask['kind']> = new Set(['gaussian', 'bloom', 'glow', 'chromatic', 'propagateColors']);

/**
 * Layers clipped to one whose filters move its edge, with that base. A layered file only holds the
 * filtered base, so these layers are cut to shape in the file instead of being clipped there.
 */
function cutToBase(layers: readonly LayerModel[]): Map<string, LayerModel> {
  const byId = new Map(layers.map((layer) => [layer.id, layer]));
  const cut = new Map<string, LayerModel>();
  if (!layers.some(needsFilterMaskBake)) return cut;
  for (const [id, baseId] of resolveLayerClipBases([...layers])) {
    const base = baseId ? byId.get(baseId) : undefined;
    const layer = byId.get(id);
    if (!base?.isVisible || !layer || layer.layerType === 'group' || layer.layerType === 'adjustment') continue;
    if (needsFilterMaskBake(base) && activeMasks(base).some(({ kind }) => MOVES_EDGE.has(kind))) cut.set(id, base);
  }
  return cut;
}

/** Has filter masks of its own to work into its pixels (folders have none) */
export const needsFilterMaskBake = (layer: LayerModel): boolean =>
  layer.layerType !== 'group' && layer.layerType !== 'adjustment' && layer.layerType !== 'mask' && activeMasks(layer).length > 0;

/** Folders whose filters only show in a merged picture */
export const foldersWithFilterMasks = (layers: readonly LayerModel[]): LayerModel[] =>
  layers.filter((layer) => layer.layerType === 'group' && layer.isVisible && activeMasks(layer).length > 0);

export function withoutFilterMasks<T extends LayerModel>(layer: T): T {
  if (!layer.meta?.filterMasks) return layer;
  const { filterMasks: _dropped, ...meta } = layer.meta;
  return { ...layer, meta };
}

/** The layer as it goes on a picture drawn `scale` times as big */
export function withScaledFilterMasks<T extends LayerModel>(layer: T, scale: number): T {
  const masks = activeMasks(layer), effects = layer.meta?.effects;
  if (scale === 1 || (!masks.length && !hasActiveLayerEffects(effects))) return layer;
  return {
    ...layer,
    meta: { ...layer.meta, ...(masks.length ? { filterMasks: scaleFilterMasks(masks, scale) } : {}), ...(effects ? { effects: scaleLayerEffects(effects, scale) } : {}) },
  };
}

/** Painted masks already read, so the synchronous compositor can use them */
const images = new Map<string, FilterMaskImage>();
const imageKey = (mask: LayerFilterMask) => mask.image?.hash ?? mask.maskDataUrl ?? '';

function rememberImage(key: string, image: FilterMaskImage) {
  images.delete(key);
  images.set(key, image);
  let total = 0;
  for (const value of images.values()) total += value.data.length;
  for (const [old, value] of images) {
    if (total <= CACHE_BYTES || old === key) break;
    images.delete(old);
    total -= value.data.length;
  }
}

/** Reads the painted masks and pattern images these layers use; call it before merging or exporting them */
export async function readyFilterMaskImages(layers: readonly LayerModel[], ms = IMAGE_WAIT_MS): Promise<void> {
  const patterns = readyLayerPatterns(layers, ms);
  const luts = readyLayerLuts(layers, ms);
  await Promise.all(layers.flatMap(activeMasks).map(async (mask) => {
    const key = imageKey(mask);
    if (!key || images.has(key)) return;
    const image = await loadFilterMaskImage(mask, ms);
    if (image) rememberImage(key, image);
  }));
  await patterns;
  await luts;
}

function imagesFor(masks: readonly LayerFilterMask[]): Map<string, FilterMaskImage> {
  const found = new Map<string, FilterMaskImage>();
  for (const mask of masks) {
    const image = images.get(imageKey(mask));
    if (image) found.set(mask.id, image);
  }
  return found;
}

type Bounds = Pick<CroppedLayerPixels, 'left' | 'top' | 'right' | 'bottom'>;

const grownBounds = ({ left, top, right, bottom }: Bounds, reach: number, width: number, height: number): Bounds => ({
  left: Math.max(0, left - reach), top: Math.max(0, top - reach),
  right: Math.min(width, right + reach), bottom: Math.min(height, bottom + reach),
});

/** Runs a stack of masks off the main thread; `pixels` is premultiplied and handed over */
export function renderFilterMasksInWorker(
  pixels: Uint8Array<ArrayBuffer>, width: number, height: number, masks: readonly LayerFilterMask[],
  options: { region?: FilterMaskRegion; images?: ReadonlyMap<string, FilterMaskImage>; signal?: AbortSignal; onProgress?: (done: number) => void } = {},
): Promise<Uint8Array> {
  const { region, signal, onProgress } = options;
  const painted = options.images ?? imagesFor(masks);
  signal?.throwIfAborted();
  if (typeof Worker === 'undefined') return Promise.resolve(renderFilterMasks(pixels, width, height, masks, { images: painted, region }));
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../workers/filter-mask.worker.ts', import.meta.url), { type: 'module' });
    const finish = (settle: () => void) => {
      signal?.removeEventListener('abort', abort);
      worker.terminate();
      settle();
    };
    const abort = () => finish(() => reject(signal!.reason));
    signal?.addEventListener('abort', abort);
    worker.onmessage = ({ data }: MessageEvent<{ progress?: number; output?: Uint8Array; error?: string }>) => {
      if (data.output) finish(() => resolve(data.output!));
      else if (data.error) finish(() => reject(new Error(data.error)));
      else if (typeof data.progress === 'number') onProgress?.(data.progress);
    };
    worker.onerror = (event) => finish(() => reject(new Error(event.message || 'filter-mask worker failed')));
    worker.postMessage({ pixels, width, height, masks, images: [...painted], region }, [pixels.buffer]);
  });
}

/** A layer's own pixels (straight colour) with its filter masks applied; grows by what they spread */
export async function bakeCroppedFilterMasks(
  crop: CroppedLayerPixels, layer: LayerModel, width: number, height: number, signal?: AbortSignal,
): Promise<CroppedLayerPixels> {
  const masks = activeMasks(layer);
  if (!masks.length) return crop;
  const bounds = grownBounds(crop, filterMasksReach(masks), width, height);
  const w = bounds.right - bounds.left, h = bounds.bottom - bounds.top;
  const source = straightToPremultiplied(crop.data);
  const pixels = new Uint8Array(w * h * 4);
  for (let y = 0; y < crop.height; y++) {
    const start = y * crop.width * 4;
    pixels.set(source.subarray(start, start + crop.width * 4), ((y + crop.top - bounds.top) * w + crop.left - bounds.left) * 4);
  }
  const output = await renderFilterMasksInWorker(pixels, w, h, masks, {
    region: { x: bounds.left, y: bounds.top, documentWidth: width, documentHeight: height }, signal,
  });
  return { ...bounds, width: w, height: h, data: new Uint8ClampedArray(premultipliedToStraight(output).buffer), clipPixels: crop };
}

type CroppedSource = { layers: LayerModel[]; readLayerCropped: (layerId: string) => Promise<CroppedLayerPixels | null> };

const isAnimationFolder = (layer: LayerModel) => layer.layerType === 'group' && Boolean(layer.meta?.animation);

/** Tells which of a folder's effects a file has no place for (null: none, or it holds them all) */
export type FolderEffectsLost = (effects: LayerEffectsMeta) => LayerEffectsMeta | null;
const anyFolderEffect: FolderEffectsLost = (effects) => (hasActiveLayerEffects(effects) ? effects : null);

/**
 * Folder filters have no place in layered files. Folders of drawings hand theirs down to the
 * drawings (one shows at a time); the other folders returned here become a single layer. So do
 * folders with effects the file cannot hold, except around an animation, which would stop moving.
 */
export function planFolderFilterMasks(
  layers: readonly LayerModel[], lost: FolderEffectsLost = anyFolderEffect,
): { layers: LayerModel[]; merged: LayerModel[] } {
  const byId = new Map(layers.map((layer) => [layer.id, layer]));
  const handDown = (layer: LayerModel): LayerModel => {
    const parent = byId.get(layer.parentId ?? '');
    if (!parent || layer.layerType === 'mask' || layer.layerType === 'adjustment' || !isAnimationFolder(parent)) return layer;
    const masks = activeMasks(handDown(parent));
    return masks.length ? { ...layer, meta: { ...layer.meta, filterMasks: [...activeMasks(layer), ...masks] } } : layer;
  };
  // Lines around each layer of a folder go to those layers first
  const out = [...withFolderBorders(layers.map(handDown))].map((layer) => (isAnimationFolder(layer) ? withoutFilterMasks(layer) : layer));
  const moving = new Set<string>();
  for (const layer of layers) {
    if (!isAnimationFolder(layer)) continue;
    for (let at: LayerModel | undefined = layer; at && !moving.has(at.id); at = byId.get(at.parentId ?? '')) moving.add(at.id);
  }
  const filtered = new Set(foldersWithFilterMasks(out).map(({ id }) => id));
  for (const layer of out) {
    if (layer.layerType === 'group' && !moving.has(layer.id) && layer.meta?.effects && lost(layer.meta.effects)) filtered.add(layer.id);
  }
  const inside = (layer: LayerModel): boolean => {
    const parent = byId.get(layer.parentId ?? '');
    return Boolean(parent && (filtered.has(parent.id) || inside(parent)));
  };
  return { layers: out, merged: out.filter((layer) => filtered.has(layer.id) && !inside(layer)) };
}

/** Everything inside a folder (layers and masks) with the folder itself plain, ready to be merged */
export function folderContent(folder: LayerModel, layers: readonly LayerModel[]): LayerModel[] {
  const ids = new Set([folder.id]);
  for (let size = 0; size !== ids.size;) {
    size = ids.size;
    for (const layer of layers) if (layer.parentId && ids.has(layer.parentId)) ids.add(layer.id);
  }
  return layers.flatMap((layer) => {
    if (layer.id === folder.id) {
      return [{ ...layer, parentId: null, isVisible: true, opacity: 1, blendMode: 'normal' as const, clipToBelow: false,
        meta: { filterMasks: layer.meta?.filterMasks } }];
    }
    return ids.has(layer.id) && !(layer.layerType === 'mask' && layer.parentId === folder.id) ? [layer] : [];
  });
}

/** The layer a merged folder becomes: its place, opacity, blending, mask and effects stay */
const mergedFolder = (folder: LayerModel): LayerModel => withoutFilterMasks({ ...folder, layerType: 'raster' });

export function bakeCroppedMask(
  crop: CroppedLayerPixels, mask: CroppedLayerPixels | null, inverted: boolean, alphaOnly = false,
): CroppedLayerPixels {
  const data = crop.data.slice();
  for (let y = crop.top; y < crop.bottom; y++) {
    for (let x = crop.left; x < crop.right; x++) {
      let coverage = 0;
      if (mask && x >= mask.left && x < mask.right && y >= mask.top && y < mask.bottom) {
        const i = ((y - mask.top) * mask.width + x - mask.left) * 4;
        coverage = alphaOnly ? mask.data[i + 3] : mask.data[i] * mask.data[i + 3] / 255;
      }
      const alpha = ((y - crop.top) * crop.width + x - crop.left) * 4 + 3;
      data[alpha] *= (inverted ? 255 - coverage : coverage) / 255;
    }
  }
  return { ...crop, data };
}

async function trimmed({ width, height, data }: { width: number; height: number; data: Uint8ClampedArray }): Promise<CroppedLayerPixels | null> {
  const { cropRgbaToMinimalBounds } = await import('./oraCodecCore');
  const crop = cropRgbaToMinimalBounds(data, width, height);
  return crop && { ...crop, right: crop.left + crop.width, bottom: crop.top + crop.height, data: new Uint8ClampedArray(crop.data) };
}

/** Layers for a layered file: filter masks worked into the pixels, folders that carry some merged into one layer */
export async function croppedWithFilterMasks<T extends CroppedSource>(
  given: T, width: number, height: number, signal?: AbortSignal, lost?: FolderEffectsLost,
): Promise<T> {
  await readyFilterMaskImages(given.layers);
  // Reference-only 3D layers are kept, hidden, so the file looks like its merged picture
  const { hideReferenceOnly3D } = await import('./layerComposite');
  const { layers, merged } = planFolderFilterMasks(hideReferenceOnly3D(given.layers), lost);
  const source = cutLayersReader(await croppedWithOwnMasks({ ...given, layers }, width, height, signal), layers);
  if (!merged.length || typeof document === 'undefined') return source;
  const [{ compositeCroppedLayers }, { LayerHierarchy }] = await Promise.all([import('./psdTileComposite'), import('./layerHierarchy')]);
  const gone = new Set<string>();
  const folders = new Map(merged.map((folder) => {
    const content = folderContent(source.layers.find(({ id }) => id === folder.id)!, source.layers);
    for (const { id } of content) if (id !== folder.id) gone.add(id);
    return [folder.id, content];
  }));
  return {
    ...source,
    layers: source.layers.filter(({ id }) => !gone.has(id)).map((layer) => (folders.has(layer.id) ? mergedFolder(layer) : layer)),
    readLayerCropped: async (id: string) => {
      const content = folders.get(id);
      if (!content) return source.readLayerCropped(id);
      const pixels = new Map<string, CroppedLayerPixels>();
      for (const layer of content) {
        if (layer.layerType === 'group' || layer.layerType === 'adjustment') continue;
        signal?.throwIfAborted();
        const crop = await source.readLayerCropped(layer.id);
        if (crop) pixels.set(layer.id, crop);
      }
      const masks = new Map<string, LayerModel>();
      for (const layer of content) {
        if (layer.layerType === 'mask' && layer.parentId && !masks.has(layer.parentId)) masks.set(layer.parentId, layer);
      }
      const hierarchy = new LayerHierarchy(content.filter((layer) => layer.layerType !== 'mask'));
      return trimmed(await compositeCroppedLayers(hierarchy, masks, pixels, width, height, 'transparent'));
    },
  };
}

/** Cuts the layers of cutToBase to shape */
function cutLayersReader<T extends CroppedSource>(source: T, layers: readonly LayerModel[]): T {
  const cut = cutToBase(layers);
  if (!cut.size) return source;
  const maskOf = new Map(layers.flatMap((layer) => (layer.layerType === 'mask' && layer.parentId && layer.isVisible ? [[layer.parentId, layer]] : [])));
  return {
    ...source,
    layers: source.layers.map((layer) => (cut.has(layer.id) ? { ...layer, clipToBelow: false } : layer)),
    readLayerCropped: async (id: string) => {
      const crop = await source.readLayerCropped(id);
      const base = cut.get(id);
      if (!crop || !base) return crop;
      const filtered = await source.readLayerCropped(base.id);
      if (!filtered) return null;
      const mask = maskOf.get(base.id);
      const shape = filtered.clipPixels ?? filtered;
      const coverage = mask ? bakeCroppedMask(shape, await source.readLayerCropped(mask.id), Boolean(mask.meta?.maskInverted)) : shape;
      return bakeCroppedMask(crop, coverage, false, true);
    },
  };
}

/** The same layers and reader, with every layer's own filter masks already in the pixels it returns */
async function croppedWithOwnMasks<T extends CroppedSource>(
  source: T, width: number, height: number, signal?: AbortSignal,
): Promise<T> {
  const { layers, readLayerCropped } = source;
  const baked = new Map(layers.filter(needsFilterMaskBake).map((layer) => [layer.id, layer]));
  if (!baked.size) return source;
  return {
    ...source,
    layers: layers.map((layer) => (baked.has(layer.id) ? withoutFilterMasks(layer) : layer)),
    readLayerCropped: async (id: string) => {
      const crop = await readLayerCropped(id);
      const layer = baked.get(id);
      return crop && layer ? bakeCroppedFilterMasks(crop, layer, width, height, signal) : crop;
    },
  };
}

/** Straight pixels of a whole layer or folder through its filter masks (the same array when it has none) */
export function filterStraightPixels(pixels: Uint8ClampedArray, layer: LayerModel, width: number, height: number): Uint8ClampedArray {
  const masks = activeMasks(layer);
  if (!masks.length) return pixels;
  const output = renderFilterMasks(straightToPremultiplied(pixels), width, height, masks, { images: imagesFor(masks) });
  return new Uint8ClampedArray(premultipliedToStraight(output).buffer);
}

type CanvasRegion = { x: number; y: number; documentWidth: number; documentHeight: number };

/** A canvas through some masks: a new one covering `bounds` of the document */
function filteredCanvas(source: HTMLCanvasElement, origin: { x: number; y: number }, bounds: Bounds, masks: LayerFilterMask[], width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(0, bounds.right - bounds.left);
  canvas.height = Math.max(0, bounds.bottom - bounds.top);
  if (!canvas.width || !canvas.height) return canvas;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(source, origin.x - bounds.left, origin.y - bounds.top);
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const output = renderFilterMasks(straightToPremultiplied(image.data), canvas.width, canvas.height, masks, {
    images: imagesFor(masks),
    region: { x: bounds.left, y: bounds.top, documentWidth: width, documentHeight: height },
  });
  image.data.set(premultipliedToStraight(output));
  ctx.putImageData(image, 0, 0);
  return canvas;
}

/**
 * Items whose own filter masks are worked into their canvas, computed when first read. The painted
 * masks must have been read (readyFilterMaskImages); one that was not acts on the whole layer.
 */
export function itemsWithFilterMasks(items: LayerCanvasItem[], width: number, height: number): LayerCanvasItem[] {
  if (!items.some(({ layer }) => needsFilterMaskBake(layer))) return items;
  return items.map((item) => {
    if (!needsFilterMaskBake(item.layer)) return item;
    const masks = activeMasks(item.layer);
    let made: { canvas: HTMLCanvasElement; origin: { x: number; y: number } } | null = null;
    const read = () => {
      if (made) return made;
      const source = item.canvas, origin = item.pixelOrigin ?? { x: 0, y: 0 };
      const area = { left: origin.x, top: origin.y, right: origin.x + source.width, bottom: origin.y + source.height };
      const bounds = source.width && source.height ? grownBounds(area, filterMasksReach(masks), width, height) : area;
      made = { canvas: filteredCanvas(source, origin, bounds, masks, width, height), origin: { x: bounds.left, y: bounds.top } };
      return made;
    };
    return {
      ...item,
      layer: withoutFilterMasks(item.layer),
      get canvas() { return read().canvas; },
      ...(item.pixelOrigin ? { get pixelOrigin() { return read().origin; } } : {}),
      clipSource: item,
      releasePixels: () => {
        if (made) made.canvas.width = made.canvas.height = 0;
        made = null;
        item.releasePixels?.();
      },
    };
  });
}

/** The same, worked out in the background first, so the merge that follows does not hold up the screen */
export async function readyFilterMaskItems(items: LayerCanvasItem[], width: number, height: number, signal?: AbortSignal): Promise<LayerCanvasItem[]> {
  await readyFilterMaskImages(items.map(({ layer }) => layer));
  const out: LayerCanvasItem[] = [];
  for (const item of items) {
    const { canvas, layer } = item;
    if (!needsFilterMaskBake(layer) || item.pixelOrigin || !canvas.width || !canvas.height) {
      out.push(item);
      continue;
    }
    const image = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
    const output = await renderFilterMasksInWorker(straightToPremultiplied(image.data), canvas.width, canvas.height, activeMasks(layer), {
      region: { x: 0, y: 0, documentWidth: width, documentHeight: height }, signal,
    });
    image.data.set(premultipliedToStraight(output));
    const baked = document.createElement('canvas');
    baked.width = canvas.width;
    baked.height = canvas.height;
    baked.getContext('2d')!.putImageData(image, 0, 0);
    out.push({ ...item, layer: withoutFilterMasks(layer), canvas: baked, clipSource: item });
  }
  return out;
}

/** The item version of croppedWithFilterMasks, for layered files written from canvases */
export async function layeredFileItems(items: LayerCanvasItem[], width: number, height: number, lost?: FolderEffectsLost): Promise<LayerCanvasItem[]> {
  const { excludeReferenceOnly3DItems, maskedLayerCanvas } = await import('./layerComposite');
  items = excludeReferenceOnly3DItems(items);
  const byId = new Map(items.map((item) => [item.layer.id, item]));
  const plan = planFolderFilterMasks(items.map(({ layer }) => layer), lost);
  const ready = await readyFilterMaskItems(plan.layers.map((layer) => {
    const item = byId.get(layer.id)!;
    return item.layer === layer ? item : { ...item, layer };
  }), width, height);
  const cut = cutToBase(plan.layers);
  if (cut.size) {
    for (const [i, item] of ready.entries()) {
      const base = cut.get(item.layer.id);
      const filtered = base && ready.find(({ layer }) => layer.id === base.id);
      if (!filtered) continue;
      const shape = filtered.clipSource ?? filtered;
      const canvas = document.createElement('canvas');
      canvas.width = item.canvas.width;
      canvas.height = item.canvas.height;
      const ctx = canvas.getContext('2d')!;
      const at = item.pixelOrigin ?? { x: 0, y: 0 }, from = shape.pixelOrigin ?? { x: 0, y: 0 };
      ctx.drawImage(item.canvas, 0, 0);
      ctx.globalCompositeOperation = 'destination-in';
      ctx.drawImage(maskedLayerCanvas(shape), from.x - at.x, from.y - at.y);
      ready[i] = { ...item, layer: { ...item.layer, clipToBelow: false }, canvas };
    }
  }
  if (!plan.merged.length) return ready;
  const { compositeLayers } = await import('./layerComposite');
  const readyById = new Map(ready.map((item) => [item.layer.id, item]));
  const layers = ready.map(({ layer }) => layer);
  const gone = new Set<string>();
  const folders = new Map(plan.merged.map(({ id }) => {
    const folder = readyById.get(id)!;
    const content = folderContent(folder.layer, layers);
    for (const layer of content) if (layer.id !== id) gone.add(layer.id);
    const canvas = compositeLayers(content.map((layer) => ({ ...readyById.get(layer.id)!, layer, ...(layer.id === id ? { mask: undefined } : {}) })),
      width, height, null);
    return [id, { ...folder, layer: mergedFolder(folder.layer), canvas }];
  }));
  return ready.filter(({ layer }) => !gone.has(layer.id)).map((item) => folders.get(item.layer.id) ?? item);
}

/** A folder's merged content through the folder's own filter masks (the same canvas when it has none) */
export function applyFolderFilterMasks(content: HTMLCanvasElement, folder: LayerModel, region?: CanvasRegion): HTMLCanvasElement {
  const masks = activeMasks(folder);
  if (!masks.length || !content.width || !content.height) return content;
  const origin = { x: region?.x ?? 0, y: region?.y ?? 0 };
  const bounds = { left: origin.x, top: origin.y, right: origin.x + content.width, bottom: origin.y + content.height };
  return filteredCanvas(content, origin, bounds, masks, region?.documentWidth ?? content.width, region?.documentHeight ?? content.height);
}

/** Attachments these layers need that this device does not have (yet) */
export async function missingAttachments(layers: readonly LayerModel[]): Promise<string[]> {
  const hashes = attachmentHashesOf(layers);
  const here = await Promise.all(hashes.map((hash) => layerAttachments.get(hash)));
  return hashes.filter((_, i) => !here[i]);
}

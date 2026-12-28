import type JSZip from 'jszip';
import agPsd, {
  getCompositeImageData,
  getLayerImageData,
  getLayerMaskImageData,
  type Layer as PsdLayer,
  type Psd,
} from 'ag-psd';
import { psdToLuminaAdjustment } from './psdAdjustmentMapping';
import { renderPsdPreviewDataUrl } from './psdTileDecoder';
import { extractPsd16LayerTiles } from './psd16BitCodec';
import { mapPsdLayerColorToHex } from './psdTileExporter';
import { readPsdEffects } from './psdLayerEffects';
import { projectIoWorkerClient } from './projectIoWorkerClient';
import {
  clampDpi, tidyLayerModels,
  type BlendMode, type LayerModel, type TileData,
} from '@atelier/shared';
import {
  LuminaProjectEngine,
  LUMINA_APP_VERSION,
  LUMINA_SCHEMA_VERSION,
  type UnpackedLuminaProject,
} from './LuminaProjectEngine';
import {
  clampImportedCanvasDimensions,
  isKraTileStreamEmpty,
  mapKraBlendMode,
  mapKraColorLabelToHex,
  mapPsdBlendMode,
  parseKraAnimationElement,
  parseKraInheritAlpha,
  parseKraKeyframesXml,
} from './kraDecoder';
import {
  detectProjectFormatFromMagicBytes,
  detectProjectFormatFromName,
  detectProjectFormatFromZip,
  PROJECT_FILE_EXT_RE,
  type SupportedProjectFormat,
} from '../utils/projectFileFormat';
import { loadSafeZipArchive, ZipSafetyError, type ZipReadBudget } from './zipSafeGuard';
import { unpackClipProject } from './clipProjectImporter';
import { isSvgBuffer, unpackSvgProject } from './svgVectorCodec';
import { unpackOraProject } from './oraCodec';

async function toUint8Array(data: Blob | ArrayBuffer | Uint8Array): Promise<Uint8Array> {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  const buf = await data.arrayBuffer();
  return new Uint8Array(buf);
}

function stripTitleFromFileName(name?: string, fallback = '匯入的畫布'): string {
  if (!name) return fallback;
  const base = name.split(/[/\\]/).pop() || '';
  const stripped = base.replace(PROJECT_FILE_EXT_RE, '').trim();
  return (stripped || fallback).slice(0, 64);
}

function makeLayerModel(params: {
  id: string;
  canvasId: string;
  parentId: string | null;
  name: string;
  layerType: LayerModel['layerType'];
  blendMode: BlendMode;
  opacity: number;
  isVisible: boolean;
  isLocked?: boolean;
  alphaLocked?: boolean;
  clipToBelow?: boolean;
  meta?: LayerModel['meta'];
  sortOrder: number;
  now: number;
}): LayerModel {
  return {
    id: params.id,
    canvasId: params.canvasId,
    parentId: params.parentId,
    ownerId: 'local-artist',
    ownerDisplayName: '本機畫師',
    name: params.name.trim() || '圖層',
    layerType: params.layerType,
    blendMode: params.blendMode,
    opacity: Math.max(0, Math.min(1, Number.isFinite(params.opacity) ? params.opacity : 1)),
    isVisible: params.isVisible,
    isLocked: Boolean(params.isLocked),
    alphaLocked: Boolean(params.alphaLocked),
    clipToBelow: Boolean(params.clipToBelow),
    ...(params.meta && Object.keys(params.meta).length > 0 ? { meta: params.meta } : {}),
    sortOrder: params.sortOrder,
    aclMode: 'owner_only',
    isPublic: true,
    createdAt: params.now,
    updatedAt: params.now,
  };
}

function createPreviewDataUrlFromSource(source: HTMLCanvasElement | HTMLImageElement, maxSide = 512): string | null {
  const sw = 'naturalWidth' in source ? source.naturalWidth : source.width;
  const sh = 'naturalHeight' in source ? source.naturalHeight : source.height;
  if (!sw || !sh) return null;
  const scale = Math.min(1, maxSide / Math.max(sw, sh));
  const pw = Math.max(1, Math.round(sw * scale));
  const ph = Math.max(1, Math.round(sh * scale));
  const preview = document.createElement('canvas');
  preview.width = pw;
  preview.height = ph;
  const ctx = preview.getContext('2d');
  try {
    if (!ctx) return null;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, pw, ph);
    ctx.drawImage(source, 0, 0, pw, ph);
    return preview.toDataURL('image/png');
  } finally {
    preview.width = preview.height = 0;
  }
}

/**
 * Unpacks an Adobe Photoshop (`.psd`) file into an `UnpackedLuminaProject`.
 * Preserves nested groups, raster layers, blend modes, opacity, visibility, clipping,
 * transparency/composite locks, and layer/group masks.
 */
export async function unpackPsdProject(
  data: Blob | ArrayBuffer | Uint8Array,
  fileName?: string,
  filePath?: string,
  signal?: AbortSignal,
): Promise<UnpackedLuminaProject> {
  const bytes = await toUint8Array(data);
  if (bytes.byteLength < 26) {
    throw new Error('PSD 檔案內容不完整或已損毀。');
  }

  let psd: Psd;
  try {
    psd = agPsd.readPsd(bytes, { useRawData: true, skipThumbnail: true, skipLinkedFilesData: true });
  } catch (err: any) {
    throw new Error(`無法解析 PSD 檔案：${err?.message || String(err)}`);
  }

  const { width, height, scale } = clampImportedCanvasDimensions(psd.width, psd.height);
  const dpiRaw = psd.imageResources?.resolutionInfo?.horizontalResolution;
  const dpi = clampDpi(typeof dpiRaw === 'number' && dpiRaw > 0 ? dpiRaw : 300);
  const now = Date.now();
  const canvasId = `psd_${now}`;
  const title = stripTitleFromFileName(fileName, '匯入的 PSD');

  const layers: LayerModel[] = [];
  const layerTileProviders: NonNullable<UnpackedLuminaProject['layerTileProviders']> = {};
  const tileOptions = { canvasWidth: width, canvasHeight: height, scale };
  const rawDataRefs = new WeakMap<PsdLayer, number>();
  let seq = 0;
  let sortCounter = 10;

  const nextId = (prefix: string) => `${prefix}_${++seq}`;
  /** Photoshop adjustment layers that were left out / only partly converted ("name（type）") */
  const importNotes: string[] = [];
  const partialNotes: string[] = [];
  const effectNotes: string[] = [];
  const globalAngle = psd.imageResources?.globalAngle;

  const addTileProvider = (
    id: string,
    decode: (typeof layerTileProviders)[string],
    release: () => void,
  ) => {
    let pending: ReturnType<typeof decode> | undefined;
    let consumed = false;
    layerTileProviders[id] = () => {
      if (consumed) return Promise.reject(new Error('PSD 圖層像素已解碼，請重新開啟 PSD 檔案。'));
      return pending ??= decode().finally(() => {
        consumed = true;
        pending = undefined;
        release();
      });
    };
  };

  const retainRawData = (node: PsdLayer) => {
    rawDataRefs.set(node, (rawDataRefs.get(node) ?? 0) + 1);
    return () => {
      const remaining = (rawDataRefs.get(node) ?? 1) - 1;
      if (remaining) {
        rawDataRefs.set(node, remaining);
      } else {
        rawDataRefs.delete(node);
        delete node.rawData;
      }
    };
  };

  const addMaskIfPresent = (ownerId: string, node: PsdLayer) => {
    const { mask } = node;
    if (!mask) return;
    // PSD channel -2 stores the user mask. Constant masks can omit that channel.
    const hasMaskPixels = node.rawData?.channels.some(({ id, data }) => id === -2 && data?.byteLength);
    if (!hasMaskPixels && mask.defaultColor === undefined) return;
    const maskId = nextId('psd_mask');
    layers.push(
      makeLayerModel({
        id: maskId,
        canvasId,
        parentId: ownerId,
        name: '圖層蒙版',
        layerType: 'mask',
        blendMode: 'normal',
        opacity: 1,
        isVisible: !mask.disabled,
        sortOrder: sortCounter,
        now,
      })
    );
    sortCounter += 10;
    addTileProvider(maskId, async () => (
      projectIoWorkerClient.extractPsdMaskTiles(
        mask,
        hasMaskPixels ? getLayerMaskImageData(node) : undefined,
        tileOptions,
        signal,
      )
    ), retainRawData(node));
  };

  // ag-psd stores `children` bottom-to-top (index 0 = bottommost)
  const walk = (nodes: PsdLayer[], parentId: string | null) => {
    for (const node of nodes) {
      const isGroup = Array.isArray(node.children);
      const id = nextId(isGroup ? 'psd_group' : 'psd_layer');
      const opacity = typeof node.opacity === 'number' ? node.opacity : 1;
      const blendMode = mapPsdBlendMode(node.blendMode);
      const paletteColor = mapPsdLayerColorToHex(node.layerColor ?? (node as { color?: string }).color);
      const { effects, partial: effectsPartial } = readPsdEffects(node.effects, { scale, globalAngle });
      if (effectsPartial) effectNotes.push(node.name || id);
      const meta = { ...(paletteColor ? { paletteColor } : {}), ...(effects ? { effects } : {}) };

      if (isGroup) {
        // Emit children before the group (Lumina ascending order: group sits right above its children)
        if (node.children && node.children.length > 0) {
          walk(node.children, id);
        }
        layers.push(
          makeLayerModel({
            id,
            canvasId,
            parentId,
            name: node.name || `圖層組 ${seq}`,
            layerType: 'group',
            meta,
            blendMode,
            opacity,
            isVisible: !node.hidden,
            isLocked: Boolean(node.protected?.composite),
            alphaLocked: Boolean(node.protected?.transparency),
            clipToBelow: Boolean(node.clipping),
            sortOrder: sortCounter,
            now,
          })
        );
        sortCounter += 10;
        addMaskIfPresent(id, node);
      } else if (node.adjustment) {
        // Photoshop adjustment layers: six kinds become Lumina adjustment layers, the rest are left out
        const mapped = psdToLuminaAdjustment(node.adjustment);
        const label = node.name || mapped.kindLabel;
        if (!mapped.adjustment) {
          importNotes.push(`${label}（${mapped.kindLabel}）`);
          delete node.rawData;
          continue;
        }
        if (mapped.partial) partialNotes.push(`${label}（${mapped.kindLabel}）`);
        layers.push(
          makeLayerModel({
            id,
            canvasId,
            parentId,
            name: label,
            layerType: 'adjustment',
            meta: { adjustment: mapped.adjustment, ...(paletteColor ? { paletteColor } : {}) },
            blendMode,
            opacity,
            isVisible: !node.hidden,
            isLocked: Boolean(node.protected?.composite),
            clipToBelow: Boolean(node.clipping),
            sortOrder: sortCounter,
            now,
          })
        );
        sortCounter += 10;
        addMaskIfPresent(id, node);
      } else {
        layers.push(
          makeLayerModel({
            id,
            canvasId,
            parentId,
            name: node.name || `圖層 ${seq}`,
            layerType: 'raster',
            meta,
            blendMode,
            opacity,
            isVisible: !node.hidden,
            isLocked: Boolean(node.protected?.composite),
            alphaLocked: Boolean(node.protected?.transparency),
            clipToBelow: Boolean(node.clipping),
            sortOrder: sortCounter,
            now,
          })
        );
        sortCounter += 10;

        const left = node.left ?? 0;
        const top = node.top ?? 0;
        if (node.rawData && (node.right ?? 0) > left && (node.bottom ?? 0) > top) {
          addTileProvider(id, async () => {
            const pixels = getLayerImageData(node);
            if (psd.bitsPerChannel === 16 && pixels?.data instanceof Uint16Array)
              return extractPsd16LayerTiles(pixels, { ...tileOptions, left, top });
            return pixels ? projectIoWorkerClient.extractPsdLayerTiles(pixels, { ...tileOptions, left, top }, signal) : [];
          }, retainRawData(node));
        }

        addMaskIfPresent(id, node);
      }
      if (!rawDataRefs.has(node)) delete node.rawData;
    }
  };

  const releaseComposite = () => {
    delete psd.rawCompositeData;
    delete psd.rawCompositeDataInfo;
  };
  const hasLayers = !!psd.children?.length;
  let previewDataUrl: string | null = null;
  if (psd.rawCompositeData) {
    try {
      if (typeof document !== 'undefined') {
        const pixels = getCompositeImageData(psd);
        if (pixels) previewDataUrl = renderPsdPreviewDataUrl(pixels, 512);
      }
    } finally {
      if (hasLayers) releaseComposite();
    }
  }

  if (psd.children?.length) {
    walk(psd.children, null);
  } else if (psd.rawCompositeData) {
    // Flattened PSD fallback
    const id = nextId('psd_bg');
    layers.push(
      makeLayerModel({
        id,
        canvasId,
        parentId: null,
        name: '背景',
        layerType: 'raster',
        blendMode: 'normal',
        opacity: 1,
        isVisible: true,
        sortOrder: sortCounter,
        now,
      })
    );
    addTileProvider(id, async () => {
      const pixels = getCompositeImageData(psd);
      if (psd.bitsPerChannel === 16 && pixels?.data instanceof Uint16Array)
        return extractPsd16LayerTiles(pixels, tileOptions);
      return pixels ? projectIoWorkerClient.extractPsdLayerTiles(pixels, { ...tileOptions, left: 0, top: 0 }, signal) : [];
    }, releaseComposite);
  }

  if (layers.length === 0) {
    layers.push(
      makeLayerModel({
        id: nextId('psd_empty'),
        canvasId,
        parentId: null,
        name: '圖層 1',
        layerType: 'raster',
        blendMode: 'normal',
        opacity: 1,
        isVisible: true,
        sortOrder: 10,
        now,
      })
    );
  }

  const tidied = tidyLayerModels(layers).layers;

  return {
    meta: {
      schemaVersion: LUMINA_SCHEMA_VERSION,
      appVersion: LUMINA_APP_VERSION,
      format: 'lumina-drift-project',
      createdAt: now,
      updatedAt: now,
      ...(psd.bitsPerChannel === 16 ? { pixelEncoding: 'ltiles-v4' as const } : {}),
      canvas: {
        ...(psd.bitsPerChannel === 16 ? { colorDepth: 16 as const } : {}),
        id: canvasId,
        title,
        width,
        height,
        bgColor: '#FFFFFF',
        dpi,
      },
      layerCount: tidied.length,
      checksum: '',
    },
    layers: tidied,
    layerPngDataUrls: {},
    layerTileProviders,
    vectorStrokes: {},
    previewDataUrl,
    ...(importNotes.length || partialNotes.length || effectNotes.length
      ? { adjustmentNotes: { skipped: importNotes, partial: partialNotes, effects: effectNotes } } : {}),
    // Never bind .psd path as .lumina autosave target
    filePath: filePath && /\.psd$/i.test(filePath) ? filePath : undefined,
  };
}

function findKraZipEntry(zip: JSZip, imageName: string, layerFileName: string): JSZip.JSZipObject | null {
  if (!layerFileName) return null;
  const direct = zip.file(`${imageName}/layers/${layerFileName}`);
  if (direct) return direct;
  const suffix = `/layers/${layerFileName}`.toLowerCase();
  for (const key of Object.keys(zip.files)) {
    if (key.toLowerCase().endsWith(suffix) && !zip.files[key].dir) {
      return zip.files[key];
    }
  }
  return null;
}

function directChildElementsByTag(parent: Element, tagName: string): Element[] {
  const lower = tagName.toLowerCase();
  const out: Element[] = [];
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    if (child.tagName.toLowerCase() === lower) out.push(child);
  }
  return out;
}

function readKraBackgroundColor(image: Element): string {
  const encoded = directChildElementsByTag(image, 'ProjectionBackgroundColor')[0]?.getAttribute('ColorData');
  if (encoded) {
    try {
      const bgra = atob(encoded);
      if (bgra.length >= 4 && bgra.charCodeAt(3) === 255) {
        const rgb = [2, 1, 0].map((channel) => bgra.charCodeAt(channel).toString(16).padStart(2, '0'));
        return `#${rgb.join('').toUpperCase()}`;
      }
    } catch {
      // Malformed background data falls back to the default.
    }
  }
  return '#FFFFFF';
}

async function decodeKraImageBlobToDataUrl(blob: Blob, targetW: number, targetH: number): Promise<string | null> {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = targetW;
    c.height = targetH;
    try {
      const ctx = c.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, targetW, targetH);
      return c.toDataURL('image/png');
    } finally {
      c.width = c.height = 0;
    }
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function decodeKraBlobToPreview(blob: Blob, maxSide = 512): Promise<string | null> {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return createPreviewDataUrlFromSource(img, maxSide);
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function decodeKraLayerTiles(
  budget: ZipReadBudget,
  entry: JSZip.JSZipObject,
  defaultPixel: JSZip.JSZipObject | null,
  options: {
    offsetX: number; offsetY: number; colorSpace: string; isMask: boolean; inverted: boolean;
    srcW: number; srcH: number; width: number; height: number; scale: number;
  },
  signal?: AbortSignal,
): Promise<TileData[]> {
  const rawTileStream = await budget.readUint8Array(entry);
  const defaultPixelBytes = defaultPixel ? await budget.readUint8Array(defaultPixel) : undefined;
  return projectIoWorkerClient.decodeKraLayerTiles(rawTileStream, defaultPixelBytes, options, signal);
}

/**
 * Unpacks a Krita (`.kra`) document archive into an `UnpackedLuminaProject`.
 * Decodes `maindoc.xml` layer hierarchy, VERSION 2 LZF/planar binary tiles, blend modes,
 * opacity, visibility, alpha-inheritance (clipping), locks, and transparency masks.
 */
export async function unpackKraProject(
  data: Blob | ArrayBuffer | Uint8Array,
  fileName?: string,
  signal?: AbortSignal,
): Promise<UnpackedLuminaProject> {
  let zip: JSZip;
  let budget: ZipReadBudget;
  try {
    ({ zip, budget } = await loadSafeZipArchive(data));
  } catch (err: any) {
    if (err instanceof ZipSafetyError) throw err;
    throw new Error(`無法解壓縮 .kra 檔案：${err?.message || String(err)}`);
  }

  const mainDocFile = zip.file('maindoc.xml');
  if (!mainDocFile) {
    throw new Error('此 .kra 檔案缺少 maindoc.xml，無法開啟。');
  }

  const xmlText = await budget.readString(mainDocFile);
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  const imageEl = doc.querySelector('IMAGE') || doc.getElementsByTagName('IMAGE')[0];
  if (!imageEl) {
    throw new Error('此 .kra 檔案的 maindoc.xml 缺少 IMAGE 定義。');
  }

  const kraAnimation = parseKraAnimationElement(imageEl);
  const imageName = imageEl.getAttribute('name') || 'Image';
  const rawW = Number.parseInt(imageEl.getAttribute('width') || '1024', 10);
  const rawH = Number.parseInt(imageEl.getAttribute('height') || '1024', 10);
  const rawDpi = Number.parseFloat(imageEl.getAttribute('x-res') || imageEl.getAttribute('y-res') || '300');
  const docColorSpace = imageEl.getAttribute('colorspacename') || 'RGBA';

  const { width, height, scale } = clampImportedCanvasDimensions(rawW, rawH);
  const srcW = Math.max(1, Number.isFinite(rawW) ? rawW : width);
  const srcH = Math.max(1, Number.isFinite(rawH) ? rawH : height);
  const dpi = clampDpi(Number.isFinite(rawDpi) && rawDpi > 0 ? rawDpi : 300);
  const now = Date.now();
  const canvasId = `kra_${now}`;
  const title = stripTitleFromFileName(fileName, imageName || '匯入的 KRA');

  const layers: LayerModel[] = [];
  const layerPngDataUrls: Record<string, string> = {};
  const layerTileProviders: NonNullable<UnpackedLuminaProject['layerTileProviders']> = {};
  const rasterIds: string[] = [];
  let seq = 0;
  let sortCounter = 10;
  let hasLuminaLayers = false;

  const nextId = (prefix: string) => `${prefix}_${++seq}`;

  const addTileProvider = (
    id: string, entry: JSZip.JSZipObject, offsetX: number, offsetY: number,
    colorSpace: string, defaultPixel: JSZip.JSZipObject | null = null, isMask = false, inverted = false,
  ) => {
    let pending: Promise<TileData[]> | undefined;
    layerTileProviders[id] = () => pending ??= decodeKraLayerTiles(budget, entry, defaultPixel, {
      offsetX, offsetY, colorSpace, isMask, inverted, srcW, srcH, width, height, scale,
    }, signal).finally(() => { pending = undefined; });
  };

  const attachMasks = (layerEl: Element, ownerId: string) => {
    const masksContainer = directChildElementsByTag(layerEl, 'masks')[0];
    const maskEls = masksContainer ? directChildElementsByTag(masksContainer, 'mask') : [];
    const nestedLayers = directChildElementsByTag(layerEl, 'layers')[0];
    if (nestedLayers) maskEls.push(...directChildElementsByTag(nestedLayers, 'mask'));
    for (const maskEl of maskEls) {
      const nodeType = (maskEl.getAttribute('nodetype') || '').toLowerCase();
      if (nodeType !== 'transparencymask') continue;
      const maskFile = maskEl.getAttribute('filename') || '';
      if (!maskFile) continue;
      const selectionFile = `${maskFile}.pixelselection`;
      const entry = findKraZipEntry(zip, imageName, selectionFile) ?? findKraZipEntry(zip, imageName, maskFile);
      if (!entry) continue;
      const mx = Number.parseInt(maskEl.getAttribute('x') || '0', 10) || 0;
      const my = Number.parseInt(maskEl.getAttribute('y') || '0', 10) || 0;
      const inverted = maskEl.getAttribute('lumina-maskinverted') === '1';
      const maskId = nextId('kra_mask');
      const maskLayer = makeLayerModel({
        id: maskId,
        canvasId,
        parentId: ownerId,
        name: maskEl.getAttribute('name') || '透明度蒙版',
        layerType: 'mask',
        blendMode: 'normal',
        opacity: 1,
        isVisible: maskEl.getAttribute('visible') !== '0',
        sortOrder: sortCounter,
        now,
      });
      if (inverted) maskLayer.meta = { maskInverted: true };
      layers.push(maskLayer);
      sortCounter += 10;
      const defaultPixel = findKraZipEntry(zip, imageName, `${entry.name.split('/').pop()}.defaultpixel`);
      addTileProvider(maskId, entry, mx, my, 'ALPHA', defaultPixel, true, inverted);
      break; // Lumina supports one mask per layer
    }
  };

  // Krita's <layers> lists top-to-bottom; reverse so Lumina's ascending order is bottom-to-top
  const walkLayersContainer = async (containerEl: Element, parentId: string | null): Promise<void> => {
    const childLayers = directChildElementsByTag(containerEl, 'layer').reverse();
    for (const layerEl of childLayers) {
      const nodeType = (layerEl.getAttribute('nodetype') || 'paintlayer').toLowerCase();
      const name = layerEl.getAttribute('name') || `圖層 ${seq + 1}`;
      const paletteColor = mapKraColorLabelToHex(layerEl.getAttribute('colorlabel'));
      const rawOpacity = Number.parseFloat(layerEl.getAttribute('opacity') ?? '255');
      const luminaOpacity = layerEl.getAttribute('lumina-opacity')?.trim();
      const preciseOpacity = luminaOpacity ? Number(luminaOpacity) : NaN;
      const hasPreciseOpacity = Math.abs(preciseOpacity * 255 - rawOpacity) <= 0.5 + 1e-6;
      const opacity = Math.max(0, Math.min(1, hasPreciseOpacity ? preciseOpacity : (Number.isFinite(rawOpacity) ? rawOpacity / 255 : 1)));
      if (hasPreciseOpacity) hasLuminaLayers = true;
      const isVisible = layerEl.getAttribute('visible') !== '0';
      const isLocked = layerEl.getAttribute('locked') === '1';
      const channelLock = layerEl.getAttribute('channellockflags') || '';
      const alphaLocked = channelLock.length >= 4 && channelLock[3] === '0';
      const blendMode = mapKraBlendMode(layerEl.getAttribute('compositeop'));

      if (nodeType === 'grouplayer') {
        const groupId = nextId('kra_group');
        const nestedContainer = directChildElementsByTag(layerEl, 'layers')[0];
        if (nestedContainer) {
          await walkLayersContainer(nestedContainer, groupId);
        }
        layers.push(
          makeLayerModel({
            id: groupId,
            canvasId,
            parentId,
            name,
            layerType: 'group',
            blendMode,
            opacity,
            isVisible,
            isLocked,
            alphaLocked,
            clipToBelow: false,
            ...(paletteColor ? { meta: { paletteColor } } : {}),
            sortOrder: sortCounter,
            now,
          })
        );
        sortCounter += 10;
        attachMasks(layerEl, groupId);
        continue;
      }

      // Skip pure non-visual filter/adjustment layers with no pixel file
      const fileAttr = layerEl.getAttribute('filename') || '';
      const entry = fileAttr ? findKraZipEntry(zip, imageName, fileAttr) : null;
      if (nodeType !== 'paintlayer' && !entry) {
        continue;
      }

      const lx = Number.parseInt(layerEl.getAttribute('x') || '0', 10) || 0;
      const ly = Number.parseInt(layerEl.getAttribute('y') || '0', 10) || 0;
      const layerCs = layerEl.getAttribute('colorspacename') || docColorSpace;
      const clipToBelow = parseKraInheritAlpha(layerEl);
      const keyframesAttr = layerEl.getAttribute('keyframes')?.trim();
      if (nodeType === 'paintlayer' && keyframesAttr) {
        const keyframesEntry = findKraZipEntry(zip, imageName, keyframesAttr);
        const keyframes = keyframesEntry ? parseKraKeyframesXml(await budget.readString(keyframesEntry)) : [];
        if (keyframes.length) {
          const animFolderId = nextId('kra_anim');
          const baseTime = Math.min(kraAnimation?.from ?? 0, keyframes[0].time);
          const frameToCelId = new Map<string, { id: string; name: string }>();
          const emptyFrames = new Map<string, boolean>();
          let celIndex = 0;
          let trackEnd = 0;
          for (const [index, kf] of keyframes.entries()) {
            if (kf.explicitBlank !== undefined || kf.name !== undefined || kf.trackEndSentinel) {
              hasLuminaLayers = true;
            }
            if (kf.trackEndSentinel) continue;

            const gapBefore = celIndex === 0 ? kf.time - baseTime : 0;
            celIndex++;
            const nextKf = keyframes[index + 1];
            const end = nextKf?.time ?? (kraAnimation ? kraAnimation.to + 1 : kf.time + 1);
            const hold = Math.max(1, end - kf.time);
            trackEnd = Math.max(trackEnd, kf.time - baseTime + hold);
            const celMeta = {
              hold,
              ...(gapBefore > 0 ? { gapBefore } : {}),
              ...(kf.mark ? { mark: kf.mark } : {}),
              ...(kf.note ? { note: kf.note } : {}),
              ...(kf.clipBreak ? { clipBreak: true } : {}),
            };

            const frameEntry = kf.frame ? findKraZipEntry(zip, imageName, kf.frame) : null;
            const defaultPixel = frameEntry ? zip.file(`${frameEntry.name}.defaultpixel`)
              ?? findKraZipEntry(zip, imageName, `${kf.frame}.defaultpixel`) : null;
            let blank = kf.explicitBlank ?? !frameEntry;
            if (kf.explicitBlank === undefined && frameEntry) {
              const cached = emptyFrames.get(kf.frame);
              if (cached === undefined) {
                const raw = await budget.readUint8Array(frameEntry);
                const pixel = defaultPixel ? await budget.readUint8Array(defaultPixel) : undefined;
                blank = isKraTileStreamEmpty(raw, pixel, layerCs);
                emptyFrames.set(kf.frame, blank);
              } else {
                blank = cached;
              }
            }

            const existing = !blank && kf.frame ? frameToCelId.get(kf.frame) : undefined;
            const celId = nextId('kra_cel');
            const celName = kf.name || (blank ? '空白格' : existing?.name ?? `${name} ${celIndex}`);
            layers.push(makeLayerModel({
              id: celId,
              canvasId,
              parentId: animFolderId,
              name: celName,
              layerType: blank || existing ? 'group' : 'raster',
              blendMode: 'normal',
              opacity: 1,
              isVisible: true,
              sortOrder: sortCounter,
              now,
              meta: {
                cel: { ...celMeta, ...(blank ? { ref: '' } : existing ? { ref: existing.id } : {}) },
                ...(kf.colorHex ? { paletteColor: kf.colorHex } : {}),
              },
            }));
            sortCounter += 10;
            if (!blank && !existing) {
              if (kf.frame) frameToCelId.set(kf.frame, { id: celId, name: celName });
              if (frameEntry) {
                addTileProvider(celId, frameEntry, lx, ly, layerCs, defaultPixel);
                rasterIds.push(celId);
              }
            }
          }
          layers.push(makeLayerModel({
            id: animFolderId,
            canvasId,
            parentId,
            name,
            layerType: 'group',
            blendMode,
            opacity,
            isVisible,
            isLocked,
            alphaLocked,
            clipToBelow,
            sortOrder: sortCounter,
            now,
            meta: {
              animation: { fps: kraAnimation?.fps ?? 24, length: Math.max(kraAnimation?.length ?? 0, trackEnd, 1) },
              ...(paletteColor ? { paletteColor } : {}),
            },
          }));
          sortCounter += 10;
          attachMasks(layerEl, animFolderId);
          continue;
        }
      }

      const layerId = nextId('kra_layer');
      layers.push(
        makeLayerModel({
          id: layerId,
          canvasId,
          parentId,
          name,
          layerType: 'raster',
          blendMode,
          opacity,
          isVisible,
          isLocked,
          alphaLocked,
          clipToBelow,
          ...(paletteColor ? { meta: { paletteColor } } : {}),
          sortOrder: sortCounter,
          now,
        })
      );
      sortCounter += 10;

      if (entry) {
        addTileProvider(layerId, entry, lx, ly, layerCs);
        rasterIds.push(layerId);
      }

      attachMasks(layerEl, layerId);
    }
  };

  const rootLayersEl = directChildElementsByTag(imageEl, 'layers')[0];
  if (rootLayersEl) {
    await walkLayersContainer(rootLayersEl, null);
  }

  // Lumina exports may contain only empty layers. Native files still use the merged fallback.
  const mergedEntry = zip.file('mergedimage.png');
  let mergedBlob: Blob | undefined;
  let mergedBase64: string | undefined;
  let decodedAnyRaster = false;
  if (!hasLuminaLayers && mergedEntry) {
    for (const id of rasterIds) {
      const decode = layerTileProviders[id];
      const tiles = await decode();
      if (!tiles.length) {
        layerTileProviders[id] = async () => [];
        continue;
      }
      let prefetched: TileData[] | undefined = tiles;
      layerTileProviders[id] = async () => {
        if (!prefetched) return decode();
        const result = prefetched;
        prefetched = undefined;
        return result;
      };
      decodedAnyRaster = true;
      break;
    }
  }
  if (!decodedAnyRaster && !hasLuminaLayers && mergedEntry) {
    const mergedUrl = typeof document === 'undefined'
      ? `data:image/png;base64,${mergedBase64 = await budget.readBase64(mergedEntry)}`
      : await decodeKraImageBlobToDataUrl(mergedBlob = new Blob([await budget.readUint8Array(mergedEntry)]), width, height);
    if (mergedUrl) {
      const id = nextId('kra_merged');
      layers.push(
        makeLayerModel({
          id,
          canvasId,
          parentId: null,
          name: '合併影像',
          layerType: 'raster',
          blendMode: 'normal',
          opacity: 1,
          isVisible: true,
          sortOrder: sortCounter,
          now,
        })
      );
      layerPngDataUrls[id] = mergedUrl;
    }
  }

  if (layers.length === 0) {
    layers.push(
      makeLayerModel({
        id: nextId('kra_empty'),
        canvasId,
        parentId: null,
        name: '圖層 1',
        layerType: 'raster',
        blendMode: 'normal',
        opacity: 1,
        isVisible: true,
        sortOrder: 10,
        now,
      })
    );
  }

  const tidied = tidyLayerModels(layers).layers;

  let previewDataUrl: string | null = null;
  for (const entry of [zip.file('preview.png'), mergedEntry]) {
    if (!entry) continue;
    previewDataUrl = typeof document === 'undefined'
      ? `data:image/png;base64,${(entry === mergedEntry ? mergedBase64 : undefined) ?? await budget.readBase64(entry)}`
      : await decodeKraBlobToPreview((entry === mergedEntry ? mergedBlob : undefined) ??
        new Blob([await budget.readUint8Array(entry)]), 512);
    if (previewDataUrl) break;
  }

  return {
    meta: {
      schemaVersion: LUMINA_SCHEMA_VERSION,
      appVersion: LUMINA_APP_VERSION,
      format: 'lumina-drift-project',
      createdAt: now,
      updatedAt: now,
      canvas: {
        id: canvasId,
        title,
        width,
        height,
        bgColor: readKraBackgroundColor(imageEl),
        dpi,
      },
      layerCount: tidied.length,
      checksum: '',
    },
    layers: tidied,
    layerPngDataUrls,
    layerTileProviders,
    vectorStrokes: {},
    previewDataUrl,
    // Never bind .kra path as .lumina autosave target
    filePath: undefined,
  };
}

/**
 * Auto-detects Lumina, PSD, KRA, CLIP, SVG, ORA, .procreate and XDTS ZIP projects.
 */
export async function unpackSupportedProject(
  data: Blob | ArrayBuffer | Uint8Array,
  fileName?: string,
  filePath?: string,
  signal?: AbortSignal,
): Promise<{ format: SupportedProjectFormat; project: UnpackedLuminaProject }> {
  const effectiveName = fileName || (typeof File !== 'undefined' && data instanceof File ? data.name : undefined) || filePath;
  let format = detectProjectFormatFromName(effectiveName);
  const bytes = await toUint8Array(data);

  if (!format) {
    const magicFormat = detectProjectFormatFromMagicBytes(bytes);
    if (magicFormat === 'zip') {
      const { zip, budget } = await loadSafeZipArchive(bytes);
      format = await detectProjectFormatFromZip({
        files: zip.files,
        file(path) {
          const entry = zip.file(path);
          return entry && { async: () => budget.readString(entry) };
        },
      });
      if (!format) {
        const { isXdtsZipArchive, unpackXdtsArchiveZip } = await import('./xdtsCodec');
        if (isXdtsZipArchive(zip)) {
          const { project } = await unpackXdtsArchiveZip(bytes, effectiveName, undefined, signal);
          return { format: 'xdts-zip', project };
        }
      }
    } else {
      // The SVG parser also recognizes comments, doctypes and prefixed root elements.
      format = magicFormat ?? (isSvgBuffer(bytes) ? 'svg' : null);
    }
  }

  if (format === 'psd') {
    return { format: 'psd', project: await unpackPsdProject(bytes, effectiveName, filePath, signal) };
  }
  if (format === 'kra') {
    return { format: 'kra', project: await unpackKraProject(bytes, effectiveName, signal) };
  }
  if (format === 'clip') {
    return { format: 'clip', project: await unpackClipProject(bytes, effectiveName, signal) };
  }
  if (format === 'svg') {
    return { format: 'svg', project: await unpackSvgProject(bytes, effectiveName, signal) };
  }
  if (format === 'ora') {
    return { format: 'ora', project: await unpackOraProject(bytes, effectiveName, filePath, signal) };
  }
  if (format === 'procreate') {
    const { unpackProcreateProject } = await import('./procreateImporter');
    return { format: 'procreate', project: await unpackProcreateProject(bytes, effectiveName, signal) };
  }
  return {
    format: 'lumina',
    project: await LuminaProjectEngine.unpackProject(bytes, filePath, signal),
  };
}

import {
  LayerModel,
  BlendMode,
  applyLayerEffectsToRgba,
  computeLayerEffectsPadding,
  encodeCmykPsd,
  encodeCmykTiff,
  hasActiveLayerEffects,
  withFolderBorders,
  normalizeAdjustment,
  separateRgbaToCmykBuffer,
  type CmykPsdLayerInput,
  type CmykSeparationOptions,
  type CmykSeparationResult,
  type CmykTacStats,
  type VectorStroke,
  type TileData,
} from '@atelier/shared';
import JSZip from 'jszip';
import { writePsd, Psd, Layer as PsdLayer } from 'ag-psd';

import { encodeRasterPng, encodeRasterPng16, type RasterImage } from './rasterPng';
import { compositeTiles16ToRgba16, encodePsd16, type CompositeLayer16 } from './psd16BitCodec';
import { ditherRgba16ToRgba8 } from './color/highColorDepth';
import { canEmbedIccInRgbImage, embedIccInJpeg, embedIccInPng, type IccEmbedChoice } from './color/iccEmbed';
import {
  embedDpiInBmp,
  embedDpiInJpeg,
  embedDpiInPng,
  resampleCanvas,
  assertSafeCanvasSize,
  type ExportResampleMethod,
} from './imageExportMetadata';
import { bakePaperTextureIntoCanvas } from './paperTexture';
import { applyExportProtection, type NoiseShieldLevel, type WatermarkRaster, type WatermarkSettings } from './exportWatermark';
import type { CanvasPaperTexture } from '@atelier/shared';
import { celEntriesOf, celLayerOf, entryIndexAt, isAnimationFolder, trackLength } from './AnimationEngine';
import { bakeCroppedMask, croppedWithFilterMasks, layeredFileItems, readyFilterMaskItems } from './filterMaskBake';
import { applyLayerEffectsToCanvas, excludeReferenceOnly3DItems, isReferenceOnly3DLayer, LayerCanvasItem, LayerTree, compositeLayers, isAdjustmentItem, itemsWithFolderBorders, maskCoverage } from './layerComposite';
import {
  encodeKraDocument, KRA_MIMETYPE, type KraAnimationRangeInput, type KraKeyframeInput,
  type KraMaskCrop, type KraNodeInput, type KraPaintPixelSource,
} from './kraEncoder';
import { encodeOraDocument, inspectOraPreviewPng, ORA_MIMETYPE, type OraNodeInput, type OraPaintCrop } from './oraCodecCore';
import { projectIoWorkerClient } from './projectIoWorkerClient';
import { LayerHierarchy } from './layerHierarchy';
import type { CroppedLayerPixels } from './LayerManager';
import { luminaToPsdAdjustment, psdIsolatedGroupIds } from './psdAdjustmentMapping';
import { compositeCroppedLayers } from './psdTileComposite';
import { exportPhotoshopPsdFromTiles, mapHexToPsdLayerColor, mapToPsdBlendMode } from './psdTileExporter';
import { documentLightAngle } from './layerStyles';
import { mapPsdEffects, psdBakedEffects } from './psdLayerEffects';
import {
  binarizeLineArt,
  cropAndScaleCanvas,
  encodeBmp24,
  encodeTga,
  formatCelFileName,
  formatSequenceFileName,
  planSequenceFrames,
  resolveExportRegion,
  type BinarizeLineArtOptions,
  type CelExportFormat,
  type CelNamingOptions,
  type ExportCropRect,
  type SequenceFrameMode,
  type SequenceNamingOptions,
} from './animationExport';
import {
  buildAnimationInteropBundleZip,
  type AnimationInteropBundleOptions,
  type AnimationInteropBundleResult,
  type AnimationInteropCelPayload,
} from './animationInteropBundle';
import type { AnimationCelExportItem } from '../components/AnimationTimelineBar';
import { encodeVectorLayersToSvg, type SvgExportOptions } from './svgVectorCodec';
import {
  buildVideoRecorderCandidates,
  buildWebCodecsCandidates,
  computeFrameDurationUs,
  computeFrameTimestampUs,
  createMediaRecorderForStream,
  getVideoBitrateForResolution,
  isWebCodecsVideoEncoderAvailable,
  probeWebCodecsAudioCandidate,
  resampleStereoPcm,
  resolveVideoBitrateBps,
  resolveVideoColorSpaceInit,
  stopMediaStream,
  unwrapMediaRecorderError,
  type AudioMuxFallbackReason,
  type DesktopIntermediateFormat,
  type MixedAudioPcm,
  type VideoBitratePreset,
  type VideoColorRange,
  type VideoColorSpaceTag,
  type VideoExportResolution,
  type VideoRecorderCandidate,
  type WebCodecsVideoCandidate,
} from './videoExport';
import { androidFileBridge } from './androidExport';
import { ExportFrameError } from './exportQueue';
import { encodeStereoPcmToWav } from './wavEncoder';
import { MovPngMuxer } from './movPngMuxer';
import { WebmAlphaMuxer } from './webmAlphaMuxer';
export type { LayerCanvasItem } from './layerComposite';

/**
 * Finishing passes for flat exports (PNG / JPEG / WebP), applied to the merged picture before it is
 * encoded. v1.6 Phase 4: the paper texture can be baked in.
 */
export function paddedExportRegion(bounds: ExportCropRect, padding = 0): ExportCropRect {
  if (!Number.isSafeInteger(padding) || padding < 0) throw new RangeError('留白必須是非負整數像素。');
  return { x: bounds.x - padding, y: bounds.y - padding, width: bounds.width + padding * 2, height: bounds.height + padding * 2 };
}

export interface ExportImageFinish {
  /** 用紙紋理 to bake (this viewer's setting), or null / left out for none */
  paper?: Partial<CanvasPaperTexture> | null;
  /** 浮水印: the settings and the mark already rasterised at its final size */
  watermark?: { settings: WatermarkSettings; mark: WatermarkRaster } | null;
  /** 抗 AI 微擾 (Noise Shield), applied last so it also covers the watermark */
  noise?: { level: NoiseShieldLevel; seed: number } | null;
}

export interface ExportImageTransform {
  targetWidth?: number;
  targetHeight?: number;
  dpi?: number;
  resample?: ExportResampleMethod;
}

export interface DesktopExportFileBridge {
  pickSavePath: (payload: {
    title?: string;
    defaultName: string;
    extension: string;
    filterName?: string;
  }) => Promise<{ canceled: boolean; fileId?: string; filePath?: string }>;
  writePickedFile: (payload: {
    fileId: string;
    data: Uint8Array;
  }) => Promise<{ saved: boolean; filePath?: string; error?: string }>;
  save: (payload: {
    title?: string;
    defaultName: string;
    extension: string;
    filterName?: string;
    data: Uint8Array;
  }) => Promise<{ saved: boolean; canceled?: boolean; filePath?: string; error?: string }>;
}

export function getDesktopExportFileBridge(): DesktopExportFileBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { atelierDesktop?: { exportFile?: DesktopExportFileBridge } })
    .atelierDesktop?.exportFile;
}

export interface AnimationVideoExportOptions {
  signal?: AbortSignal;
  cropRegion?: ExportCropRect | null;
  onProgress?: (info: {
    currentFrame: number;
    totalFrames: number;
    backend: 'webcodecs' | 'mediarecorder' | 'mov-png' | 'ffmpeg';
  }) => void;
  forceBackend?: 'auto' | 'mediarecorder';
  /** Respect a container restriction established by the export panel. */
  disableWebmFallback?: boolean;
  /** A4.1: Preserve RGBA transparency (WebM alpha, MOV PNG-RGBA, ProRes 4444) */
  transparent?: boolean;
  /** A4.1: Bitrate tier preset (standard / high / master / custom) */
  bitratePreset?: VideoBitratePreset;
  /** A4.1: Custom bitrate in Mbps when bitratePreset === 'custom' */
  customBitrateMbps?: number;
  /** A4.1: Container color space metadata tag */
  colorSpaceTag?: VideoColorSpaceTag;
  /** A4.1: Container color range (limited / full) */
  colorRange?: VideoColorRange;
  /** A4.1: Optional desktop intermediate format */
  intermediateFormat?: DesktopIntermediateFormat;
  /** Phase 6.1: Pre-mixed stereo PCM audio track for MP4/WebM/MOV muxing */
  audioMix?: MixedAudioPcm | null;
  /** Phase 6.1: Set false to export video-only even if audioMix is provided */
  includeAudio?: boolean;
  /** Phase 6.1: Called when audio track muxing degrades to video-only */
  onAudioFallback?: (reason: AudioMuxFallbackReason) => void;
  /** Phase 6.1: Called when audio track is successfully muxed */
  onAudioMuxed?: (info: { codec: string; sampleRate: number; channels: number; tracks: number }) => void;
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

function createAbortError(): Error {
  try {
    return new DOMException('Export cancelled', 'AbortError');
  } catch {
    const e = new Error('Export cancelled');
    e.name = 'AbortError';
    return e;
  }
}

function drawCroppedToContext(
  ctx: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  region: ExportCropRect,
  targetWidth: number,
  targetHeight: number,
  bgColor: string | null = null
): void {
  if (bgColor) {
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, targetWidth, targetHeight);
  } else {
    ctx.clearRect(0, 0, targetWidth, targetHeight);
  }
  const sx = region.x;
  const sy = region.y;
  const sw = region.width;
  const sh = region.height;
  const scaleX = targetWidth / sw;
  const scaleY = targetHeight / sh;
  const clipLeft = Math.max(0, sx);
  const clipTop = Math.max(0, sy);
  const clipRight = Math.min(source.width, sx + sw);
  const clipBottom = Math.min(source.height, sy + sh);
  const clipW = clipRight - clipLeft;
  const clipH = clipBottom - clipTop;
  if (clipW > 0 && clipH > 0) {
    ctx.drawImage(
      source,
      clipLeft,
      clipTop,
      clipW,
      clipH,
      (clipLeft - sx) * scaleX,
      (clipTop - sy) * scaleY,
      clipW * scaleX,
      clipH * scaleY
    );
  }
}

/** PSD layer masks are greyscale; an inverted mask is written as its negative (PSD has no invert flag) */
function greyMaskCanvas(mask: HTMLCanvasElement, inverted = false): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = mask.width;
  out.height = mask.height;
  const ctx = out.getContext('2d')!;
  const img = ctx.createImageData(mask.width, mask.height);
  const cov = maskCoverage(mask, inverted);
  for (let i = 0; i < cov.length; i++) {
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = cov[i];
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

function bakeCroppedLayerEffects(
  crop: CroppedLayerPixels, layer: LayerModel, width: number, height: number,
): CroppedLayerPixels {
  const effects = layer.meta?.effects;
  if (!hasActiveLayerEffects(effects)) return crop;
  const padding = computeLayerEffectsPadding(effects);
  const left = Math.max(0, crop.left - padding);
  const top = Math.max(0, crop.top - padding);
  const right = Math.min(width, crop.right + padding);
  const bottom = Math.min(height, crop.bottom + padding);
  const w = right - left, h = bottom - top;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < crop.height; y++) {
    const start = y * crop.width * 4;
    const offset = ((y + crop.top - top) * w + crop.left - left) * 4;
    data.set(crop.data.subarray(start, start + crop.width * 4), offset);
  }
  return { left, top, right, bottom, width: w, height: h, data: applyLayerEffectsToRgba(data, w, h, effects, { x: left, y: top, canvasWidth: width, canvasHeight: height }) };
}

interface KraTrackPlan {
  keyframes: KraKeyframeInput[];
  frameZeroCelId: string | null;
  endTime: number;
}

function planKraAnimation(layers: LayerModel[], hierarchy: LayerHierarchy): {
  docAnimation?: KraAnimationRangeInput;
  tracks: Map<string, KraTrackPlan>;
} {
  const tracks = new Map<string, KraTrackPlan>();
  const folders = layers.filter(isAnimationFolder);
  if (!folders.length) return { tracks };

  const fps = Math.max(1, Math.min(120, Math.round(Number(folders[0].meta?.animation?.fps) || 12)));
  let totalLength = 1;
  for (const folder of folders) {
    const entries = celEntriesOf(layers, folder.id);
    let cursor = 0;
    const keyframes: KraKeyframeInput[] = [];
    for (const entry of entries) {
      const gap = entry.gapBefore ?? 0;
      if (gap > 0 && cursor > 0) keyframes.push({ time: cursor, frameKey: null, isExplicitBlank: true });
      cursor += gap;

      const frameKey = entry.blank || entry.ref === '' ? null : celLayerOf(entry);
      keyframes.push({
        time: cursor,
        frameKey,
        isExplicitBlank: frameKey === null,
        paletteColor: hierarchy.byId.get(entry.id)?.meta?.paletteColor ?? null,
        name: entry.label,
        mark: entry.mark,
        note: entry.note,
        clipBreak: entry.clipBreak,
      });
      cursor += entry.hold;
    }
    const frameZeroIndex = entryIndexAt(entries, 0);
    const frameZeroCelId = frameZeroIndex >= 0 ? celLayerOf(entries[frameZeroIndex]) : null;
    // A last cel that stays on to the end needs no blank frame after it
    tracks.set(folder.id, { keyframes, frameZeroCelId, endTime: entries.at(-1)?.open ? Infinity : cursor });
    totalLength = Math.max(totalLength, Math.round(Number(folder.meta?.animation?.length) || 0), trackLength(entries));
  }
  for (const track of tracks.values()) {
    if (track.endTime < totalLength) {
      track.keyframes.push({ time: track.endTime, frameKey: null, isExplicitBlank: true, isTrackEndSentinel: true });
    }
  }
  return { docAnimation: { fps, from: 0, to: totalLength - 1, currentTime: 0 }, tracks };
}

function kraPreviewLayer(layer: LayerModel, hierarchy: LayerHierarchy, tracks: ReadonlyMap<string, KraTrackPlan>): LayerModel | null {
  let childId = layer.id;
  for (const parent of hierarchy.ancestors(layer)) {
    const track = tracks.get(parent.id);
    if (track && track.frameZeroCelId !== childId) return null;
    childId = parent.id;
  }
  return layer.parentId && tracks.get(layer.parentId)?.frameZeroCelId === layer.id && !layer.isVisible
    ? { ...layer, isVisible: true }
    : layer;
}

function isolatedLayerSubtree(root: LayerModel, hierarchy: LayerHierarchy): LayerModel[] {
  return [{ ...root, parentId: null, isVisible: true, clipToBelow: false }, ...hierarchy.descendants(root.id)];
}

/** Without a worker (tests) it is written here. The worker takes over `image.data`: do not use it afterwards */
const encodeMergedPng = (image: RasterImage, signal?: AbortSignal) =>
  typeof Worker !== 'undefined' ? projectIoWorkerClient.encodePng(image, signal) : encodeRasterPng(image);

function downsampleKraPreview(image: RasterImage): RasterImage {
  const scale = Math.min(1, 256 / Math.max(image.width, image.height));
  if (scale === 1) return image;
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const top = Math.floor(y * image.height / height);
    const bottom = Math.floor((y + 1) * image.height / height);
    for (let x = 0; x < width; x++) {
      const left = Math.floor(x * image.width / width);
      const right = Math.floor((x + 1) * image.width / width);
      let r = 0, g = 0, b = 0, alpha = 0;
      for (let sy = top; sy < bottom; sy++) {
        let i = (sy * image.width + left) * 4;
        for (let sx = left; sx < right; sx++, i += 4) {
          const a = image.data[i + 3];
          r += image.data[i] * a;
          g += image.data[i + 1] * a;
          b += image.data[i + 2] * a;
          alpha += a;
        }
      }
      if (!alpha) continue;
      const offset = (y * width + x) * 4;
      data[offset] = r / alpha;
      data[offset + 1] = g / alpha;
      data[offset + 2] = b / alpha;
      data[offset + 3] = alpha / ((right - left) * (bottom - top));
    }
  }
  return { width, height, data };
}

function buildOraNodes(
  hierarchy: LayerHierarchy,
  readCropped: (layer: LayerModel) => Promise<OraPaintCrop | null>,
  parentId: string | null = null,
): OraNodeInput[] {
  // The editor lists siblings bottom first, while OpenRaster lists them top first.
  return [...hierarchy.childrenOf(parentId)].reverse().flatMap((layer): OraNodeInput[] => {
    if (layer.layerType === 'adjustment') return [];
    const { name, opacity, blendMode, isVisible: visible, isLocked: locked } = layer;
    const properties = { name, opacity, blendMode, visible, locked };
    return layer.layerType === 'group'
      ? [{ ...properties, kind: 'group', children: buildOraNodes(hierarchy, readCropped, layer.id) }]
      : [{ ...properties, kind: 'paint', readCropped: () => readCropped(layer) }];
  });
}

function oraPreviewDataUrl(png: Uint8Array): string {
  const chunks: string[] = [];
  for (let start = 0; start < png.length; start += 0x6000) {
    chunks.push(btoa(String.fromCharCode(...png.subarray(start, start + 0x6000))));
  }
  return `data:image/png;base64,${chunks.join('')}`;
}

export type ExportFormat =
  | 'lumina'
  | 'merged_png'
  | 'transparent_png'
  | 'jpeg'
  | 'webp'
  | 'bmp'
  | 'tga'
  | 'psd'
  | 'cmyk_tiff'
  | 'cmyk_psd'
  | 'ora'
  | 'kra'
  | 'svg'
  | 'layers_zip';

/** GIF counts in hundredths of a second: each picture takes over what rounding left of the ones before, so the whole keeps its length */
export const gifDelay = (before: number, hold: number, fps: number): number =>
  (Math.round(((before + hold) * 100) / fps) - Math.round((before * 100) / fps)) * 10;

type RasterExport16 = {
  layers: CompositeLayer16[]; width: number; height: number; bgColor?: string | null;
};

export class ExportEngine {
  static async exportPng16FromTiles({
    layers, width, height, bgColor, colorSpace,
  }: RasterExport16 & { colorSpace?: 'srgb' | 'display-p3' }): Promise<Blob> {
    const data = compositeTiles16ToRgba16(layers, width, height, bgColor);
    const png = await encodeRasterPng16({ width, height, data, colorSpace });
    return new Blob([png.slice()], { type: 'image/png' });
  }

  static async exportPsd16FromTiles({ layers, width, height, bgColor, dpi, iccProfile }: {
    layers: Array<{ layer: LayerModel; tiles: TileData[] }>; width: number; height: number;
    bgColor?: string | null; dpi?: number; iccProfile?: Uint8Array;
  }): Promise<Blob> {
    const raster = layers.filter(({ layer }) => layer.layerType === 'raster')
      .sort((a, b) => a.layer.sortOrder - b.layer.sortOrder);
    const compositeStraight16 = compositeTiles16ToRgba16(raster.map(({ layer, tiles }) => ({
      tiles, opacity: layer.opacity, visible: layer.isVisible,
    })), width, height, bgColor);
    const bytes = encodePsd16({
      width, height, compositeStraight16, dpi, iccProfile,
      layers: raster.map(({ layer, tiles }) => ({
        name: layer.name, width, height, hidden: !layer.isVisible, opacity: layer.opacity,
        blendMode: mapToPsdBlendMode(layer.blendMode), clipping: layer.clipToBelow,
        data: compositeTiles16ToRgba16([{ tiles, opacity: 1, visible: true }], width, height),
      })),
    });
    return new Blob([bytes.slice()], { type: 'image/psd' });
  }

  static async exportDitheredPng8FromTiles16({ layers, width, height, bgColor }: RasterExport16): Promise<Blob> {
    const rgba = compositeTiles16ToRgba16(layers, width, height, bgColor);
    // The dither helper caps RGB at alpha. Quantize straight RGB with an opaque cap.
    const alpha = new Uint8Array(width * height);
    for (let i = 3; i < rgba.length; i += 4) {
      alpha[(i - 3) / 4] = Math.round(rgba[i] / 257);
      rgba[i] = 65535;
    }
    const data = new Uint8ClampedArray(rgba.length);
    ditherRgba16ToRgba8(rgba, width, height, new Uint8Array(data.buffer));
    for (let i = 3; i < data.length; i += 4) data[i] = alpha[(i - 3) / 4];
    const png = await encodeRasterPng({ width, height, data });
    return new Blob([png.slice()], { type: 'image/png' });
  }

  public static exportSvg(
    layers: ReadonlyArray<LayerModel>,
    vectorStrokes: Record<string, VectorStroke[] | undefined>,
    options: SvgExportOptions,
  ): Blob {
    return new Blob([encodeVectorLayersToSvg(layers, vectorStrokes, options)], { type: 'image/svg+xml;charset=utf-8' });
  }

  /**
   * Helper to convert an HTMLCanvasElement to a Blob
   */
  public static canvasToBlob(canvas: HTMLCanvasElement, type: string = 'image/png'): Promise<Blob> {
    assertSafeCanvasSize(canvas.width, canvas.height);
    return new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Canvas toBlob conversion failed'));
      }, type);
    });
  }

  /**
   * Helper to trigger a browser file download for a given Blob
   */
  public static downloadBlob(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    try {
      a.href = url;
      a.download = filename;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
    } finally {
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
  }

  /**
   * CSP-style save location picker + file write:
   * - In Android WebView: hand the original Blob to the SAF bridge
   * - In Electron desktop: uses a pre-picked session `pickedFileId` or opens native `showSaveDialog`
   * - In supporting browsers: opens `showSaveFilePicker` when available
   * - Otherwise falls back to browser download
   */
  public static async saveExportBlob(
    blob: Blob,
    filename: string,
    opts: {
      extension: string;
      filterName?: string;
      title?: string;
      pickedFileId?: string | null;
    },
  ): Promise<{ saved: boolean; canceled?: boolean; filePath?: string; fallbackDownload?: boolean }> {
    const ext = opts.extension.replace(/^\./, '').toLowerCase();
    const mobile = androidFileBridge();
    if (mobile) {
      const result = await mobile.saveLuminaFile({ data: blob, defaultName: filename });
      return result.saved ? result : { saved: false, canceled: true };
    }
    const bridge = getDesktopExportFileBridge();
    if (bridge) {
      const data = new Uint8Array(await blob.arrayBuffer());
      if (opts.pickedFileId) {
        const res = await bridge.writePickedFile({ fileId: opts.pickedFileId, data });
        if (!res.saved) throw new Error(res.error || 'Failed to save exported file');
        return { saved: true, filePath: res.filePath };
      }
      const res = await bridge.save({
        title: opts.title,
        defaultName: filename,
        extension: ext,
        filterName: opts.filterName,
        data,
      });
      if (res.canceled) return { saved: false, canceled: true };
      if (!res.saved) throw new Error(res.error || 'Failed to save exported file');
      return { saved: true, filePath: res.filePath };
    }

    const picker = typeof window !== 'undefined'
      ? (window as unknown as {
          showSaveFilePicker?: (options?: {
            suggestedName?: string;
            types?: Array<{ description?: string; accept: Record<string, string[]> }>;
          }) => Promise<{
            name?: string;
            createWritable: () => Promise<{ write: (data: Blob) => Promise<void>; close: () => Promise<void> }>;
          }>;
        }).showSaveFilePicker
      : undefined;
    if (typeof picker === 'function') {
      try {
        const mime = blob.type.split(';', 1)[0] || 'application/octet-stream';
        const handle = await picker({
          suggestedName: filename,
          types: [{ description: opts.filterName || ext.toUpperCase(), accept: { [mime]: [`.${ext}`] } }],
        });
        const writable = await handle.createWritable();
        try {
          await writable.write(blob);
        } finally {
          await writable.close();
        }
        return { saved: true, filePath: handle.name || filename };
      } catch (err: unknown) {
        if ((err as { name?: string })?.name === 'AbortError') {
          return { saved: false, canceled: true };
        }
      }
    }

    this.downloadBlob(blob, filename);
    return { saved: true, fallbackDownload: true };
  }

  /** Runs the finishing passes on a merged export canvas in place */
  public static applyImageFinish(canvas: HTMLCanvasElement, finish?: ExportImageFinish | null): void {
    if (!finish) return;
    if (finish.paper) bakePaperTextureIntoCanvas(canvas, finish.paper);
    if (finish.watermark || finish.noise) applyExportProtection(canvas, { watermark: finish.watermark, noise: finish.noise });
  }

  /** Merges the layers into one picture the way the editor draws them (see layerComposite) */
  public static compositeLayers(layerItems: LayerCanvasItem[], width: number, height: number, bgColor: string | null = '#FFFFFF', region?: ExportCropRect): HTMLCanvasElement {
    const w = region?.width ?? width, h = region?.height ?? height;
    assertSafeCanvasSize(w, h);
    if (region && (!Number.isSafeInteger(region.x) || !Number.isSafeInteger(region.y))) throw new RangeError('輸出框座標必須是整數像素。');
    return compositeLayers(layerItems, w, h, bgColor, undefined, region && {
      x: region.x, y: region.y, documentWidth: width, documentHeight: height,
    });
  }

  private static async prepareFlatCanvas(
    layerItems: LayerCanvasItem[],
    width: number,
    height: number,
    bgColor: string | null,
    finish?: ExportImageFinish | null,
    transform?: ExportImageTransform | null,
    preComposited?: HTMLCanvasElement | null,
    region?: ExportCropRect,
  ): Promise<HTMLCanvasElement> {
    assertSafeCanvasSize(region?.width ?? width, region?.height ?? height);
    if (transform?.targetWidth && transform.targetHeight) assertSafeCanvasSize(transform.targetWidth, transform.targetHeight);
    if (region && (!Number.isSafeInteger(region.x) || !Number.isSafeInteger(region.y))) throw new RangeError('輸出框座標必須是整數像素。');
    // Matching dimensions indicate a world frame already composited by LayerManager.
    if (preComposited) {
      assertSafeCanvasSize(preComposited.width, preComposited.height);
      if (region && (region.width !== preComposited.width || region.height !== preComposited.height)) {
        const cropped = document.createElement('canvas');
        cropped.width = region.width;
        cropped.height = region.height;
        const ctx = cropped.getContext('2d');
        if (!ctx || ctx.isContextLost?.()) throw new Error('無法配置輸出框，請縮小匯出範圍。');
        if (bgColor) {
          ctx.fillStyle = bgColor;
          ctx.fillRect(0, 0, region.width, region.height);
        }
        ctx.drawImage(preComposited, -region.x, -region.y);
        preComposited = cropped;
      }
    }
    const mergedCanvas = preComposited
      ?? this.compositeLayers(await readyFilterMaskItems(layerItems, width, height), width, height, bgColor, region);
    this.applyImageFinish(mergedCanvas, finish);
    if (
      transform &&
      transform.targetWidth &&
      transform.targetHeight &&
      (transform.targetWidth !== mergedCanvas.width || transform.targetHeight !== mergedCanvas.height)
    ) {
      const resized = resampleCanvas(
        mergedCanvas,
        transform.targetWidth,
        transform.targetHeight,
        transform.resample ?? 'smooth',
      );
      if (resized !== mergedCanvas) {
        mergedCanvas.width = 0;
        mergedCanvas.height = 0;
      }
      return resized;
    }
    return mergedCanvas;
  }

  /**
   * 1. Export Merged PNG (with or without background color)
   */
  public static async exportPng(
    layerItems: LayerCanvasItem[],
    width: number,
    height: number,
    bgColor: string | null,
    filename: string = 'canvas.png',
    options: { icc?: IccEmbedChoice | null; finish?: ExportImageFinish | null; transform?: ExportImageTransform | null; region?: ExportCropRect; flatCanvas?: HTMLCanvasElement | null } = {}
  ): Promise<Blob> {
    const { icc, transform } = options;
    if (icc && !canEmbedIccInRgbImage(icc.bytes)) throw new Error('icc_not_rgb');
    const mergedCanvas = await this.prepareFlatCanvas(layerItems, width, height, bgColor, options.finish, transform, options.flatCanvas, options.region);
    const blob = await this.canvasToBlob(mergedCanvas, 'image/png');
    mergedCanvas.width = 0;
    mergedCanvas.height = 0;
    let bytes: Uint8Array<ArrayBuffer> | null = null;
    if (icc || transform?.dpi) {
      bytes = new Uint8Array(await blob.arrayBuffer());
      if (icc) bytes = await embedIccInPng(bytes, icc.bytes, icc.name);
      if (transform?.dpi) bytes = embedDpiInPng(bytes, transform.dpi);
    }
    return bytes ? new Blob([bytes], { type: 'image/png' }) : blob;
  }

  /**
   * 1.1 Export Merged JPEG (.jpg) with background color and high quality
   */
  public static async exportJpeg(
    layerItems: LayerCanvasItem[],
    width: number,
    height: number,
    bgColor: string = '#FFFFFF',
    quality: number = 0.92,
    options: { icc?: IccEmbedChoice | null; finish?: ExportImageFinish | null; transform?: ExportImageTransform | null; region?: ExportCropRect; flatCanvas?: HTMLCanvasElement | null } = {}
  ): Promise<Blob> {
    const { icc, transform } = options;
    if (icc && !canEmbedIccInRgbImage(icc.bytes)) throw new Error('icc_not_rgb');
    const mergedCanvas = await this.prepareFlatCanvas(layerItems, width, height, bgColor || '#FFFFFF', options.finish, transform, options.flatCanvas, options.region);
    const blob = await new Promise<Blob>((resolve, reject) => {
      mergedCanvas.toBlob(
        (b) => {
          if (b) resolve(b);
          else reject(new Error('JPEG conversion failed'));
        },
        'image/jpeg',
        quality
      );
    });
    mergedCanvas.width = 0;
    mergedCanvas.height = 0;
    let bytes: Uint8Array<ArrayBuffer> | null = null;
    if (icc || transform?.dpi) {
      bytes = new Uint8Array(await blob.arrayBuffer());
      if (icc) bytes = embedIccInJpeg(bytes, icc.bytes);
      if (transform?.dpi) bytes = embedDpiInJpeg(bytes, transform.dpi);
    }
    return bytes ? new Blob([bytes], { type: 'image/jpeg' }) : blob;
  }

  /**
   * 1.2 Export Merged WebP (.webp) with optional transparency and high quality
   */
  public static async exportWebp(
    layerItems: LayerCanvasItem[],
    width: number,
    height: number,
    bgColor: string | null = '#FFFFFF',
    quality: number = 0.92,
    options: { finish?: ExportImageFinish | null; transform?: ExportImageTransform | null; region?: ExportCropRect; flatCanvas?: HTMLCanvasElement | null } = {},
  ): Promise<Blob> {
    const mergedCanvas = await this.prepareFlatCanvas(layerItems, width, height, bgColor, options.finish, options.transform, options.flatCanvas, options.region);
    const blob = await new Promise<Blob>((resolve, reject) => {
      mergedCanvas.toBlob(
        (b) => {
          if (b) resolve(b);
          else reject(new Error('WebP conversion failed'));
        },
        'image/webp',
        quality,
      );
    });
    mergedCanvas.width = 0;
    mergedCanvas.height = 0;
    return blob;
  }

  /**
   * 1.3 Export Merged 24-bit BMP (.bmp) with embedded PPI/DPI metadata
   */
  public static async exportBmp(
    layerItems: LayerCanvasItem[],
    width: number,
    height: number,
    bgColor: string = '#FFFFFF',
    options: { finish?: ExportImageFinish | null; transform?: ExportImageTransform | null; region?: ExportCropRect; flatCanvas?: HTMLCanvasElement | null } = {},
  ): Promise<Blob> {
    const mergedCanvas = await this.prepareFlatCanvas(layerItems, width, height, bgColor || '#FFFFFF', options.finish, options.transform, options.flatCanvas, options.region);
    const ctx = mergedCanvas.getContext('2d');
    if (!ctx) throw new Error('BMP canvas context failed');
    const imgData = ctx.getImageData(0, 0, mergedCanvas.width, mergedCanvas.height);
    let bytes = encodeBmp24(imgData.data, mergedCanvas.width, mergedCanvas.height);
    mergedCanvas.width = 0;
    mergedCanvas.height = 0;
    if (options.transform?.dpi) {
      bytes = embedDpiInBmp(bytes, options.transform.dpi);
    }
    return new Blob([bytes as BlobPart], { type: 'image/bmp' });
  }

  /**
   * 1.4 Export Merged Targa (.tga, 24-bit opaque or 32-bit RGBA)
   */
  public static async exportTga(
    layerItems: LayerCanvasItem[],
    width: number,
    height: number,
    bgColor: string | null = '#FFFFFF',
    options: { bitsPerPixel?: 24 | 32; finish?: ExportImageFinish | null; transform?: ExportImageTransform | null; region?: ExportCropRect; flatCanvas?: HTMLCanvasElement | null } = {},
  ): Promise<Blob> {
    const bpp = options.bitsPerPixel ?? (bgColor === null ? 32 : 24);
    const effectiveBg = bpp === 24 ? bgColor || '#FFFFFF' : bgColor;
    const mergedCanvas = await this.prepareFlatCanvas(layerItems, width, height, effectiveBg, options.finish, options.transform, options.flatCanvas, options.region);
    const ctx = mergedCanvas.getContext('2d');
    if (!ctx) throw new Error('TGA canvas context failed');
    const imgData = ctx.getImageData(0, 0, mergedCanvas.width, mergedCanvas.height);
    const bytes = encodeTga(imgData.data, mergedCanvas.width, mergedCanvas.height, bpp);
    mergedCanvas.width = 0;
    mergedCanvas.height = 0;
    return new Blob([bytes as BlobPart], { type: 'image/x-tga' });
  }

  /**
   * Export Animated GIF (.gif) using gifenc
   */
  public static async exportGifAnimation(
    /** Renders frame i when the encoder is ready for it (frames are never all held at once) */
    nextFrame: (i: number) => Promise<{ canvas: HTMLCanvasElement; hold: number }>,
    frameCount: number,
    width: number,
    height: number,
    fps: number = 12,
    /** transparent: frames keep their see-through pixels (1-bit, cut at half opacity) instead of white */
    options?: { signal?: AbortSignal; cropRegion?: ExportCropRect | null; transparent?: boolean }
  ): Promise<Blob> {
    const { GIFEncoder, quantize, applyPalette } = await import('gifenc');
    const transparent = Boolean(options?.transparent);
    const gif = GIFEncoder();
    const region = resolveExportRegion(width, height, options?.cropRegion);
    const outW = region.width;
    const outH = region.height;
    assertSafeCanvasSize(outW, outH);
    const needsCrop = region.x !== 0 || region.y !== 0 || outW !== width || outH !== height;
    let shownFrames = 0;

    for (let i = 0; i < frameCount; i++) {
      if (options?.signal?.aborted) throw createAbortError();
      const { canvas, hold } = await nextFrame(i);
      const frameCanvas = needsCrop ? cropAndScaleCanvas(canvas, region, outW, outH, transparent ? null : '#FFFFFF') : canvas;
      const ctx = frameCanvas.getContext('2d');
      if (!ctx) continue;
      const data = ctx.getImageData(0, 0, outW, outH).data;
      // A held cel is one GIF frame with a longer delay
      const delay = gifDelay(shownFrames, Math.max(1, hold), fps);
      shownFrames += Math.max(1, hold);
      if (transparent) {
        // One palette slot is see-through; each frame clears the last (dispose 2) so nothing shows through
        const palette = quantize(data, 256, { format: 'rgba4444', oneBitAlpha: true });
        const index = applyPalette(data, palette, 'rgba4444');
        const clear = palette.findIndex((c) => c[3] === 0);
        gif.writeFrame(index, outW, outH, { palette, delay, transparent: clear >= 0, transparentIndex: Math.max(0, clear), dispose: 2 });
      } else {
        const palette = quantize(data, 256);
        const index = applyPalette(data, palette);
        gif.writeFrame(index, outW, outH, { palette, delay });
      }
      if (needsCrop) {
        frameCanvas.width = 0;
        frameCanvas.height = 0;
      }
    }

    gif.finish();
    const bytes = gif.bytes();
    return new Blob([bytes.buffer as ArrayBuffer], { type: 'image/gif' });
  }

  /**
   * Export Animated Video (.mp4 or .webm).
   * Phase D2: Uses offline WebCodecs VideoEncoder (constant frame rate, faster than real-time)
   * with MIT mp4-muxer / webm-muxer, falling back to MediaRecorder when unavailable.
   */
  public static async exportVideoAnimation(
    nextFrame: (i: number) => Promise<{ canvas: HTMLCanvasElement; hold: number }>,
    frameCount: number,
    width: number,
    height: number,
    fps: number = 12,
    format: 'mp4' | 'webm' = 'mp4',
    resolution: VideoExportResolution = '4k',
    options?: AnimationVideoExportOptions
  ): Promise<Blob> {
    if (frameCount <= 0) throw new Error('No animation frames to export');
    if (options?.signal?.aborted) throw createAbortError();
    const region = resolveExportRegion(width, height, options?.cropRegion);

    if (options?.forceBackend !== 'mediarecorder' && isWebCodecsVideoEncoderAvailable()) {
      const bitrateOverride = resolveVideoBitrateBps(
        resolution,
        options?.bitratePreset ?? 'standard',
        options?.customBitrateMbps,
      );
      const wantsAlphaWebm = format === 'webm' && Boolean(options?.transparent);
      const webCodecsCandidates = buildWebCodecsCandidates(region.width, region.height, format, resolution, {
        bitrateOverride,
        alpha: wantsAlphaWebm,
      });
      for (const candidate of webCodecsCandidates) {
        if (options?.disableWebmFallback && candidate.container === 'webm') continue;
        if (options?.signal?.aborted) throw createAbortError();
        try {
          const blob = wantsAlphaWebm
            ? await this.encodeWebmAlphaOfflineWebCodecs(candidate, nextFrame, frameCount, region, fps, options)
            : await this.encodeVideoOfflineWebCodecs(candidate, nextFrame, frameCount, region, fps, options);
          if (blob) return blob;
        } catch (err) {
          if (isAbortError(err)) throw err;
          console.warn(
            `[ExportEngine] Offline VideoEncoder candidate failed (${candidate.container}/${candidate.webCodecsCodec} ${candidate.width}x${candidate.height}), trying next:`,
            unwrapMediaRecorderError(err).message
          );
        }
      }
      if (wantsAlphaWebm) {
        throw new Error('Transparent WebM encoding (VP9/VP8 Alpha) is not supported on this device.');
      }
    }

    const candidates = buildVideoRecorderCandidates(region.width, region.height, format, resolution)
      .filter((candidate) => !options?.disableWebmFallback || !candidate.mimeType.startsWith('video/webm'));
    let lastError: Error | null = null;

    for (let i = 0; i < candidates.length; i++) {
      if (options?.signal?.aborted) throw createAbortError();
      try {
        return await this.recordVideoAnimationAttempt(candidates[i], nextFrame, frameCount, region, fps, resolution, options);
      } catch (err) {
        if (isAbortError(err)) throw err;
        lastError = unwrapMediaRecorderError(err);
        if (i === candidates.length - 1) throw lastError;
        console.warn(
          `[ExportEngine] Video candidate failed (${candidates[i].mimeType || 'default'} ${candidates[i].width}x${candidates[i].height}), trying fallback:`,
          lastError.message
        );
      }
    }

    throw lastError ?? new Error('Unable to initialize video recorder');
  }

  private static async encodeVideoOfflineWebCodecs(
    candidate: WebCodecsVideoCandidate,
    nextFrame: (i: number) => Promise<{ canvas: HTMLCanvasElement; hold: number }>,
    frameCount: number,
    region: ExportCropRect,
    fps: number,
    options?: AnimationVideoExportOptions
  ): Promise<Blob | null> {
    const safeFps = Math.max(1, fps || 12);
    const resolvedColor = resolveVideoColorSpaceInit(
      options?.colorSpaceTag ?? 'rec709',
      options?.colorRange ?? 'limited',
    );
    const baseConfig: VideoEncoderConfig = {
      codec: candidate.webCodecsCodec,
      width: candidate.width,
      height: candidate.height,
      bitrate: candidate.bitrate,
      framerate: safeFps,
    };

    let selectedConfig: VideoEncoderConfig | null = null;
    // Older WebKit versions may reject the explicit AVC option.
    for (const explicitAvc of candidate.muxerCodec === 'avc' ? [true, false] : [false]) {
      for (const hw of ['no-preference', 'prefer-hardware', 'prefer-software'] as const) {
        if (options?.signal?.aborted) throw createAbortError();
        const probe: VideoEncoderConfig = { ...baseConfig, hardwareAcceleration: hw };
        if (explicitAvc) probe.avc = { format: 'avc' };
        try {
          const res = await VideoEncoder.isConfigSupported(probe);
          if (res.supported) {
            selectedConfig = res.config ?? probe;
            break;
          }
        } catch {
          // Try the next acceleration hint or AVC variant.
        }
      }
      if (selectedConfig) break;
    }
    if (!selectedConfig) return null;

    let addVideoChunk: (chunk: EncodedVideoChunk, meta?: EncodedVideoChunkMetadata) => void;
    let addAudioChunk: ((chunk: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata) => void) | null = null;
    let finalizeMuxer: () => ArrayBuffer;

    const wantsAudio = options?.includeAudio !== false;
    const rawAudioMix = wantsAudio ? (options?.audioMix ?? null) : null;
    const hasMixedAudio = Boolean(rawAudioMix && rawAudioMix.mixedTrackCount > 0 && rawAudioMix.frameCount > 0);
    let probedAudio: Awaited<ReturnType<typeof probeWebCodecsAudioCandidate>> = null;
    let audioFallbackReason: AudioMuxFallbackReason = 'none';

    if (!wantsAudio) {
      audioFallbackReason = 'disabled';
    } else if (!rawAudioMix) {
      audioFallbackReason = 'no-tracks';
    } else if (!hasMixedAudio) {
      audioFallbackReason = rawAudioMix.missingAssetIds.length > 0 ? 'unlinked' : 'no-tracks';
    } else {
      probedAudio = await probeWebCodecsAudioCandidate(candidate.container, rawAudioMix.sampleRate, 2);
      if (!probedAudio) {
        audioFallbackReason = 'encoder-unsupported';
      }
    }

    if (candidate.container === 'mp4') {
      const { Muxer, ArrayBufferTarget } = await import('mp4-muxer');
      const target = new ArrayBufferTarget();
      const muxer = new Muxer({
        target,
        video: {
          codec: candidate.muxerCodec === 'vp9' ? 'vp9' : 'avc',
          width: candidate.width,
          height: candidate.height,
          frameRate: safeFps,
        },
        ...(probedAudio
          ? {
              audio: {
                codec: probedAudio.candidate.muxerCodec === 'opus' ? 'opus' : 'aac',
                numberOfChannels: probedAudio.candidate.numberOfChannels,
                sampleRate: probedAudio.candidate.sampleRate,
              },
            }
          : {}),
        fastStart: 'in-memory',
        firstTimestampBehavior: 'offset',
      });
      addVideoChunk = (chunk, meta) => {
        const enrichedMeta: EncodedVideoChunkMetadata | undefined = meta
          ? {
              ...meta,
              decoderConfig: meta.decoderConfig
                ? { ...meta.decoderConfig, colorSpace: resolvedColor.webCodecs }
                : undefined,
            }
          : undefined;
        muxer.addVideoChunk(chunk, enrichedMeta);
      };
      if (probedAudio) {
        addAudioChunk = (chunk, meta) => muxer.addAudioChunk(chunk, meta);
      }
      finalizeMuxer = () => {
        muxer.finalize();
        return target.buffer;
      };
    } else {
      const { Muxer, ArrayBufferTarget } = await import('webm-muxer');
      const target = new ArrayBufferTarget();
      const muxer = new Muxer({
        target,
        video: {
          codec: candidate.muxerCodec === 'V_VP8' ? 'V_VP8' : 'V_VP9',
          width: candidate.width,
          height: candidate.height,
          frameRate: safeFps,
        },
        ...(probedAudio
          ? {
              audio: {
                codec: 'A_OPUS',
                numberOfChannels: probedAudio.candidate.numberOfChannels,
                sampleRate: probedAudio.candidate.sampleRate,
              },
            }
          : {}),
        firstTimestampBehavior: 'offset',
      });
      addVideoChunk = (chunk, meta) => {
        const enrichedMeta: EncodedVideoChunkMetadata | undefined = meta
          ? {
              ...meta,
              decoderConfig: meta.decoderConfig
                ? { ...meta.decoderConfig, colorSpace: resolvedColor.webCodecs }
                : undefined,
            }
          : undefined;
        muxer.addVideoChunk(chunk, enrichedMeta);
      };
      if (probedAudio) {
        addAudioChunk = (chunk, meta) => muxer.addAudioChunk(chunk, meta);
      }
      finalizeMuxer = () => {
        muxer.finalize();
        return target.buffer;
      };
    }

    let hasVideoChunk = false;
    let encoderError: Error | null = null;
    const encoder = new VideoEncoder({
      output: (chunk, meta) => {
        try {
          addVideoChunk(chunk, meta);
          if (chunk.byteLength) hasVideoChunk = true;
        } catch (err) {
          encoderError = unwrapMediaRecorderError(err);
        }
      },
      error: (err) => {
        encoderError = unwrapMediaRecorderError(err);
      },
    });

    assertSafeCanvasSize(candidate.width, candidate.height);
    const animCanvas = document.createElement('canvas');
    animCanvas.width = candidate.width;
    animCanvas.height = candidate.height;
    const ctx = animCanvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    const waitForQueueDrain = async () => {
      if (encoder.encodeQueueSize <= 8) return;
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          encoder.removeEventListener('dequeue', onDequeue);
          resolve();
        };
        const onDequeue = () => {
          if (encoder.encodeQueueSize <= 4) finish();
        };
        const timer = setTimeout(finish, 30);
        encoder.addEventListener('dequeue', onDequeue);
      });
    };

    try {
      encoder.configure(selectedConfig);
      const keyInterval = Math.max(1, Math.round(safeFps * 2));
      let logicalFrame = 0;

      for (let i = 0; i < frameCount; i++) {
        if (options?.signal?.aborted) throw createAbortError();
        if (encoderError) throw encoderError;

        let frameOut: { canvas: HTMLCanvasElement; hold: number };
        try {
          frameOut = await nextFrame(i);
        } catch (err) {
          if (isAbortError(err)) throw err;
          throw new ExportFrameError(unwrapMediaRecorderError(err).message, i);
        }
        const { canvas, hold } = frameOut;
        if (options?.signal?.aborted) throw createAbortError();
        if (encoderError) throw encoderError;

        drawCroppedToContext(ctx, canvas, region, candidate.width, candidate.height, '#FFFFFF');
        const repeatCount = Math.max(1, Math.floor(hold) || 1);

        for (let k = 0; k < repeatCount; k++) {
          if (options?.signal?.aborted) throw createAbortError();
          if (encoderError) throw encoderError;
          await waitForQueueDrain();

          const timestamp = computeFrameTimestampUs(logicalFrame, safeFps);
          const duration = computeFrameDurationUs(logicalFrame, 1, safeFps);
          const vf = new VideoFrame(animCanvas, { timestamp, duration });
          try {
            encoder.encode(vf, { keyFrame: logicalFrame === 0 || logicalFrame % keyInterval === 0 });
          } catch (err) {
            throw new ExportFrameError(unwrapMediaRecorderError(err).message, i);
          } finally {
            vf.close();
          }
          logicalFrame++;
        }

        options?.onProgress?.({
          currentFrame: i + 1,
          totalFrames: frameCount,
          backend: 'webcodecs',
        });
      }

      if (options?.signal?.aborted) throw createAbortError();
      await encoder.flush();
      if (encoderError) throw encoderError;
      if (!hasVideoChunk) throw new Error('No video frames encoded');

      // Phase 6.1: Encode and mux stereo audio track when supported; degrade gracefully on error
      if (probedAudio && addAudioChunk && rawAudioMix && hasMixedAudio) {
        let audioEncoder: AudioEncoder | null = null;
        let audioError: Error | null = null;
        let encodedAudioChunks = 0;
        try {
          const pcm = resampleStereoPcm(
            rawAudioMix.left,
            rawAudioMix.right,
            rawAudioMix.sampleRate,
            probedAudio.candidate.sampleRate
          );
          const totalVideoDurationSec = logicalFrame / safeFps;
          const targetFrames = Math.min(
            pcm.left.length,
            Math.max(1, Math.round(totalVideoDurationSec * pcm.sampleRate))
          );

          audioEncoder = new AudioEncoder({
            output: (chunk, meta) => {
              try {
                addAudioChunk!(chunk, meta);
                encodedAudioChunks++;
              } catch (err) {
                audioError = unwrapMediaRecorderError(err);
              }
            },
            error: (err) => {
              audioError = unwrapMediaRecorderError(err);
            },
          });
          audioEncoder.configure(probedAudio.config);

          const chunkSize = 1024;
          const channels = probedAudio.candidate.numberOfChannels;
          for (let offset = 0; offset < targetFrames; offset += chunkSize) {
            if (options?.signal?.aborted) throw createAbortError();
            if (audioError) throw audioError;
            const len = Math.min(chunkSize, targetFrames - offset);
            const planar = new Float32Array(len * channels);
            planar.set(pcm.left.subarray(offset, offset + len), 0);
            if (channels > 1) {
              planar.set(pcm.right.subarray(offset, offset + len), len);
            }
            const timestamp = Math.round((offset * 1_000_000) / pcm.sampleRate);
            const audioData = new AudioData({
              format: 'f32-planar',
              sampleRate: pcm.sampleRate,
              numberOfFrames: len,
              numberOfChannels: channels,
              timestamp,
              data: planar,
            });
            try {
              audioEncoder.encode(audioData);
            } finally {
              audioData.close();
            }
          }
          await audioEncoder.flush();
          if (audioError) throw audioError;
          if (encodedAudioChunks > 0) {
            options?.onAudioMuxed?.({
              codec: probedAudio.candidate.webCodecsCodec,
              sampleRate: pcm.sampleRate,
              channels,
              tracks: rawAudioMix.mixedTrackCount,
            });
          } else {
            options?.onAudioFallback?.('encode-failed');
          }
        } catch (err) {
          if (isAbortError(err)) throw err;
          console.warn('[ExportEngine] Audio track encoding failed, retrying video-only:', unwrapMediaRecorderError(err).message);
          options?.onAudioFallback?.('encode-failed');
          // Re-run current candidate cleanly without audio so muxer header doesn't declare an empty audio track
          return this.encodeVideoOfflineWebCodecs(candidate, nextFrame, frameCount, region, fps, {
            ...options,
            includeAudio: false,
            audioMix: null,
          });
        } finally {
          try {
            if (audioEncoder && audioEncoder.state !== 'closed') audioEncoder.close();
          } catch {
            // ignore
          }
        }
      } else if (audioFallbackReason !== 'none' && options?.includeAudio !== false && rawAudioMix !== undefined) {
        options?.onAudioFallback?.(audioFallbackReason);
      }

      const buffer = finalizeMuxer();
      if (buffer.byteLength === 0) {
        throw new Error(`Offline encoder produced empty output (${candidate.mimeType})`);
      }
      return new Blob([buffer], { type: candidate.mimeType });
    } finally {
      try {
        if (encoder.state !== 'closed') encoder.close();
      } catch {
        // Ignore close errors
      }
      animCanvas.width = 0;
      animCanvas.height = 0;
    }
  }

  /**
   * A4.1: Dual-encoder offline WebCodecs VP9/VP8 with Alpha (`AlphaMode=1` + `BlockAdditions`).
   * Main encoder carries straight/un-premultiplied RGB color; alpha encoder carries grayscale alpha
   * with strictly matched timestamps and keyframe intervals.
   */
  private static async encodeWebmAlphaOfflineWebCodecs(
    candidate: WebCodecsVideoCandidate,
    nextFrame: (i: number) => Promise<{ canvas: HTMLCanvasElement; hold: number }>,
    frameCount: number,
    region: ExportCropRect,
    fps: number,
    options?: AnimationVideoExportOptions
  ): Promise<Blob | null> {
    const safeFps = Math.max(1, fps || 12);
    const resolvedColor = resolveVideoColorSpaceInit(
      options?.colorSpaceTag ?? 'rec709',
      options?.colorRange ?? 'limited',
    );
    const baseConfig: VideoEncoderConfig = {
      codec: candidate.webCodecsCodec,
      width: candidate.width,
      height: candidate.height,
      bitrate: candidate.bitrate,
      framerate: safeFps,
    };

    let selectedConfig: VideoEncoderConfig | null = null;
    for (const hw of ['no-preference', 'prefer-software'] as const) {
      const probe: VideoEncoderConfig = { ...baseConfig, hardwareAcceleration: hw };
      try {
        const res = await VideoEncoder.isConfigSupported(probe);
        if (res.supported) {
          selectedConfig = res.config ?? probe;
          break;
        }
      } catch {
        // ignore unsupported acceleration mode
      }
    }
    if (!selectedConfig) return null;

    const wantsAudio = options?.includeAudio !== false;
    const rawAudioMix = wantsAudio ? (options?.audioMix ?? null) : null;
    const hasMixedAudio = Boolean(rawAudioMix && rawAudioMix.mixedTrackCount > 0 && rawAudioMix.frameCount > 0);
    let probedAudio: Awaited<ReturnType<typeof probeWebCodecsAudioCandidate>> = null;
    let audioFallbackReason: AudioMuxFallbackReason = 'none';
    if (!wantsAudio) audioFallbackReason = 'disabled';
    else if (!rawAudioMix) audioFallbackReason = 'no-tracks';
    else if (!hasMixedAudio) audioFallbackReason = rawAudioMix.missingAssetIds.length > 0 ? 'unlinked' : 'no-tracks';
    else {
      probedAudio = await probeWebCodecsAudioCandidate('webm', rawAudioMix.sampleRate, 2);
      if (!probedAudio) audioFallbackReason = 'encoder-unsupported';
    }

    const colorChunks: Array<{ data: Uint8Array; isKey: boolean; timestampUs: number; durationUs?: number }> = [];
    const alphaChunks: Array<{ data: Uint8Array; isKey: boolean; timestampUs: number }> = [];
    let encoderError: Error | null = null;

    const copyChunkBytes = (chunk: EncodedVideoChunk): Uint8Array => {
      const out = new Uint8Array(chunk.byteLength);
      chunk.copyTo(out);
      return out;
    };

    const colorEncoder = new VideoEncoder({
      output: (chunk) => {
        try {
          colorChunks.push({
            data: copyChunkBytes(chunk),
            isKey: chunk.type === 'key',
            timestampUs: chunk.timestamp,
            durationUs: chunk.duration ?? undefined,
          });
        } catch (err) {
          encoderError = unwrapMediaRecorderError(err);
        }
      },
      error: (err) => {
        encoderError = unwrapMediaRecorderError(err);
      },
    });

    const alphaEncoder = new VideoEncoder({
      output: (chunk) => {
        try {
          alphaChunks.push({
            data: copyChunkBytes(chunk),
            isKey: chunk.type === 'key',
            timestampUs: chunk.timestamp,
          });
        } catch (err) {
          encoderError = unwrapMediaRecorderError(err);
        }
      },
      error: (err) => {
        encoderError = unwrapMediaRecorderError(err);
      },
    });

    assertSafeCanvasSize(candidate.width, candidate.height);
    const rgbaCanvas = document.createElement('canvas');
    rgbaCanvas.width = candidate.width;
    rgbaCanvas.height = candidate.height;
    const rgbaCtx = rgbaCanvas.getContext('2d', { willReadFrequently: true })!;
    rgbaCtx.imageSmoothingEnabled = true;
    rgbaCtx.imageSmoothingQuality = 'high';

    const rgbCanvas = document.createElement('canvas');
    rgbCanvas.width = candidate.width;
    rgbCanvas.height = candidate.height;
    const rgbCtx = rgbCanvas.getContext('2d')!;

    const alphaCanvas = document.createElement('canvas');
    alphaCanvas.width = candidate.width;
    alphaCanvas.height = candidate.height;
    const alphaCtx = alphaCanvas.getContext('2d')!;

    const waitDrain = async (enc: VideoEncoder) => {
      if (enc.encodeQueueSize <= 6) return;
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          enc.removeEventListener('dequeue', onDeq);
          resolve();
        };
        const onDeq = () => { if (enc.encodeQueueSize <= 3) finish(); };
        const timer = setTimeout(finish, 30);
        enc.addEventListener('dequeue', onDeq);
      });
    };

    try {
      const alphaConfig: VideoEncoderConfig = {
        ...selectedConfig,
        bitrate: Math.max(500_000, Math.round((selectedConfig.bitrate ?? candidate.bitrate) * 0.5)),
      };
      colorEncoder.configure(selectedConfig);
      alphaEncoder.configure(alphaConfig);

      const keyInterval = Math.max(1, Math.round(safeFps * 2));
      let logicalFrame = 0;

      for (let i = 0; i < frameCount; i++) {
        if (options?.signal?.aborted) throw createAbortError();
        if (encoderError) throw encoderError;

        let frameOut: { canvas: HTMLCanvasElement; hold: number };
        try {
          frameOut = await nextFrame(i);
        } catch (err) {
          if (isAbortError(err)) throw err;
          throw new ExportFrameError(unwrapMediaRecorderError(err).message, i);
        }
        const { canvas, hold } = frameOut;

        rgbaCtx.clearRect(0, 0, candidate.width, candidate.height);
        rgbaCtx.drawImage(canvas, region.x, region.y, region.width, region.height, 0, 0, candidate.width, candidate.height);
        const srcImg = rgbaCtx.getImageData(0, 0, candidate.width, candidate.height);
        const src = srcImg.data;
        const rgbImg = rgbCtx.createImageData(candidate.width, candidate.height);
        const alphaImg = alphaCtx.createImageData(candidate.width, candidate.height);
        const rgbData = rgbImg.data;
        const aData = alphaImg.data;
        for (let p = 0; p < src.length; p += 4) {
          const a = src[p + 3];
          rgbData[p] = src[p];
          rgbData[p + 1] = src[p + 1];
          rgbData[p + 2] = src[p + 2];
          rgbData[p + 3] = 255;
          aData[p] = a;
          aData[p + 1] = a;
          aData[p + 2] = a;
          aData[p + 3] = 255;
        }
        rgbCtx.putImageData(rgbImg, 0, 0);
        alphaCtx.putImageData(alphaImg, 0, 0);

        const repeatCount = Math.max(1, Math.floor(hold) || 1);
        for (let k = 0; k < repeatCount; k++) {
          if (options?.signal?.aborted) throw createAbortError();
          if (encoderError) throw encoderError;
          await Promise.all([waitDrain(colorEncoder), waitDrain(alphaEncoder)]);

          const timestamp = computeFrameTimestampUs(logicalFrame, safeFps);
          const duration = computeFrameDurationUs(logicalFrame, 1, safeFps);
          const keyFrame = logicalFrame === 0 || logicalFrame % keyInterval === 0;
          const colorVf = new VideoFrame(rgbCanvas, { timestamp, duration });
          const alphaVf = new VideoFrame(alphaCanvas, { timestamp, duration });
          try {
            colorEncoder.encode(colorVf, { keyFrame });
            alphaEncoder.encode(alphaVf, { keyFrame });
          } catch (err) {
            throw new ExportFrameError(unwrapMediaRecorderError(err).message, i);
          } finally {
            colorVf.close();
            alphaVf.close();
          }
          logicalFrame++;
        }

        options?.onProgress?.({
          currentFrame: i + 1,
          totalFrames: frameCount,
          backend: 'webcodecs',
        });
      }

      if (options?.signal?.aborted) throw createAbortError();
      await Promise.all([colorEncoder.flush(), alphaEncoder.flush()]);
      if (encoderError) throw encoderError;

      const pairCount = Math.min(colorChunks.length, alphaChunks.length);
      if (pairCount === 0) {
        throw new Error('Transparent WebM encoder produced no paired frames');
      }

      const muxer = new WebmAlphaMuxer({
        codec: candidate.muxerCodec === 'V_VP8' ? 'V_VP8' : 'V_VP9',
        width: candidate.width,
        height: candidate.height,
        frameRate: safeFps,
        colorTag: {
          matrixCoefficients: resolvedColor.iso.matrix,
          range: resolvedColor.iso.matroskaRange,
          transferCharacteristics: resolvedColor.iso.transfer,
          primaries: resolvedColor.iso.primaries,
        },
        audio: probedAudio
          ? {
              codec: 'A_OPUS',
              sampleRate: probedAudio.candidate.sampleRate,
              numberOfChannels: probedAudio.candidate.numberOfChannels,
            }
          : null,
      });

      // Align alpha chunk by timestamp to guard against any codec reordering
      const alphaByTs = new Map<number, (typeof alphaChunks)[number]>();
      for (const ac of alphaChunks) alphaByTs.set(ac.timestampUs, ac);
      for (let i = 0; i < pairCount; i++) {
        const cc = colorChunks[i];
        const ac = alphaByTs.get(cc.timestampUs) ?? alphaChunks[i];
        muxer.addVideoAlphaFrame({
          colorData: cc.data,
          alphaData: ac.data,
          isKey: cc.isKey,
          timestampUs: cc.timestampUs,
          durationUs: cc.durationUs,
        });
      }

      if (probedAudio && rawAudioMix && hasMixedAudio) {
        let audioEncoder: AudioEncoder | null = null;
        let audioError: Error | null = null;
        let encodedAudioChunks = 0;
        let audioCodecPrivate: Uint8Array | undefined;
        try {
          const pcm = resampleStereoPcm(
            rawAudioMix.left,
            rawAudioMix.right,
            rawAudioMix.sampleRate,
            probedAudio.candidate.sampleRate,
          );
          const targetFrames = Math.min(
            pcm.left.length,
            Math.max(1, Math.round((logicalFrame / safeFps) * pcm.sampleRate)),
          );
          audioEncoder = new AudioEncoder({
            output: (chunk, meta) => {
              try {
                if (!audioCodecPrivate && meta?.decoderConfig?.description) {
                  const desc = meta.decoderConfig.description;
                  audioCodecPrivate =
                    desc instanceof Uint8Array
                      ? desc.slice()
                      : new Uint8Array(desc as ArrayBufferLike).slice();
                }
                const data = new Uint8Array(chunk.byteLength);
                chunk.copyTo(data);
                muxer.addAudioChunk(
                  { data, isKey: chunk.type === 'key', timestampUs: chunk.timestamp },
                  audioCodecPrivate,
                );
                encodedAudioChunks++;
              } catch (err) {
                audioError = unwrapMediaRecorderError(err);
              }
            },
            error: (err) => {
              audioError = unwrapMediaRecorderError(err);
            },
          });
          audioEncoder.configure(probedAudio.config);
          const chunkSize = 960;
          const channels = probedAudio.candidate.numberOfChannels;
          for (let offset = 0; offset < targetFrames; offset += chunkSize) {
            if (options?.signal?.aborted) throw createAbortError();
            if (audioError) throw audioError;
            const len = Math.min(chunkSize, targetFrames - offset);
            const planar = new Float32Array(len * channels);
            planar.set(pcm.left.subarray(offset, offset + len), 0);
            if (channels > 1) planar.set(pcm.right.subarray(offset, offset + len), len);
            const audioData = new AudioData({
              format: 'f32-planar',
              sampleRate: pcm.sampleRate,
              numberOfFrames: len,
              numberOfChannels: channels,
              timestamp: Math.round((offset * 1_000_000) / pcm.sampleRate),
              data: planar,
            });
            try { audioEncoder.encode(audioData); } finally { audioData.close(); }
          }
          await audioEncoder.flush();
          if (audioError) throw audioError;
          if (encodedAudioChunks > 0) {
            options?.onAudioMuxed?.({
              codec: probedAudio.candidate.webCodecsCodec,
              sampleRate: pcm.sampleRate,
              channels,
              tracks: rawAudioMix.mixedTrackCount,
            });
          } else {
            options?.onAudioFallback?.('encode-failed');
          }
        } catch (err) {
          if (isAbortError(err)) throw err;
          options?.onAudioFallback?.('encode-failed');
        } finally {
          try { if (audioEncoder && audioEncoder.state !== 'closed') audioEncoder.close(); } catch { /* ignore */ }
        }
      } else if (audioFallbackReason !== 'none' && options?.includeAudio !== false && rawAudioMix !== undefined) {
        options?.onAudioFallback?.(audioFallbackReason);
      }

      const bytes = muxer.finalize();
      return new Blob([bytes as BlobPart], { type: 'video/webm' });
    } finally {
      try { if (colorEncoder.state !== 'closed') colorEncoder.close(); } catch { /* ignore */ }
      try { if (alphaEncoder.state !== 'closed') alphaEncoder.close(); } catch { /* ignore */ }
      rgbaCanvas.width = 0;
      rgbaCanvas.height = 0;
      rgbCanvas.width = 0;
      rgbCanvas.height = 0;
      alphaCanvas.width = 0;
      alphaCanvas.height = 0;
    }
  }

  /**
   * A4.1: Pure-TS lossless QuickTime MOV export (PNG-in-MOV with optional RGBA alpha & PCM audio).
   * Works offline across desktop, web, and mobile with zero external binaries.
   */
  public static async exportMovPngAnimation(
    nextFrame: (i: number) => Promise<{ canvas: HTMLCanvasElement; hold: number }>,
    frameCount: number,
    width: number,
    height: number,
    fps: number = 24,
    options?: AnimationVideoExportOptions & { targetWidth?: number; targetHeight?: number }
  ): Promise<Blob> {
    if (frameCount <= 0) throw new Error('No animation frames to export');
    if (options?.signal?.aborted) throw createAbortError();
    const region = resolveExportRegion(width, height, options?.cropRegion);
    const outW = Math.max(2, Math.round(options?.targetWidth || region.width));
    const outH = Math.max(2, Math.round(options?.targetHeight || region.height));
    assertSafeCanvasSize(outW, outH);
    const alpha = options?.transparent !== false;
    const bgFill = alpha ? null : '#FFFFFF';
    const resolvedColor = resolveVideoColorSpaceInit(
      options?.colorSpaceTag ?? 'rec709',
      options?.colorRange ?? 'limited',
    );
    const wantsAudio = options?.includeAudio !== false;
    const rawAudioMix = wantsAudio ? (options?.audioMix ?? null) : null;
    const hasMixedAudio = Boolean(rawAudioMix && rawAudioMix.mixedTrackCount > 0 && rawAudioMix.frameCount > 0);

    const muxer = new MovPngMuxer({
      width: outW,
      height: outH,
      fps: Math.max(1, fps || 24),
      alpha,
      colorTag: {
        primaries: resolvedColor.iso.primaries,
        transfer: resolvedColor.iso.transfer,
        matrix: resolvedColor.iso.matrix,
        fullRange: resolvedColor.iso.fullRange,
      },
      audioPcm: hasMixedAudio && rawAudioMix
        ? { left: rawAudioMix.left, right: rawAudioMix.right, sampleRate: rawAudioMix.sampleRate }
        : null,
    });

    try {
      for (let i = 0; i < frameCount; i++) {
        if (options?.signal?.aborted) throw createAbortError();
        let frameOut: { canvas: HTMLCanvasElement; hold: number };
        try {
          frameOut = await nextFrame(i);
        } catch (err) {
          if (isAbortError(err)) throw err;
          throw new ExportFrameError(unwrapMediaRecorderError(err).message, i);
        }
        const scaled = cropAndScaleCanvas(frameOut.canvas, region, outW, outH, bgFill);
        const pngBlob = await this.canvasToBlob(scaled, 'image/png');
        const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
        scaled.width = 0;
        scaled.height = 0;
        muxer.addFrame(pngBytes, Math.max(1, Math.floor(frameOut.hold) || 1));
        options?.onProgress?.({ currentFrame: i + 1, totalFrames: frameCount, backend: 'mov-png' });
        if (i % 4 === 3) await new Promise<void>((r) => setTimeout(r, 0));
      }
      if (options?.signal?.aborted) throw createAbortError();
      if (hasMixedAudio && rawAudioMix) {
        options?.onAudioMuxed?.({ codec: 'pcm_s16le', sampleRate: rawAudioMix.sampleRate, channels: 2, tracks: rawAudioMix.mixedTrackCount });
      }
      const bytes = muxer.finalize();
      return new Blob([bytes as BlobPart], { type: 'video/quicktime' });
    } finally {
      muxer.dispose();
    }
  }

  /**
   * A4.1 (Option B): Desktop-only streaming intermediate export via user-installed system FFmpeg.
   * Supports ProRes 422 HQ, ProRes 4444 (alpha), and DNxHR HQX with atomic temp-file cleanup.
   */
  public static async exportFfmpegIntermediateAnimation(
    opts: {
      exePath: string;
      format: 'prores-422-hq' | 'prores-4444' | 'dnxhr-hqx';
      destination: { fileId: string } | { dirId: string; fileName: string };
      nextFrame: (i: number) => Promise<{ canvas: HTMLCanvasElement; hold: number }>;
      frameCount: number;
      width: number;
      height: number;
      targetWidth?: number;
      targetHeight?: number;
      fps: number;
      options?: AnimationVideoExportOptions;
    },
  ): Promise<{ filePath: string }> {
    const bridge = (window as unknown as {
      atelierDesktop?: {
        ffmpeg?: {
          start: (p: {
            exePath: string;
            fileId?: string;
            dirId?: string;
            fileName?: string;
            width: number;
            height: number;
            fps: number;
            format: 'prores-422-hq' | 'prores-4444' | 'dnxhr-hqx';
            color: { primaries: string; trc: string; colorspace: string; range: 'tv' | 'pc' };
            audioWavBytes?: Uint8Array;
          }) => Promise<{ ok: boolean; sessionId?: string; error?: string }>;
          writeFrame: (p: {
            sessionId: string;
            rgbaBytes: Uint8Array;
            repeatCount: number;
            frameIndex: number;
          }) => Promise<{ ok: boolean; failedFrameIndex?: number; error?: string }>;
          finish: (id: string) => Promise<{ ok: boolean; filePath?: string; error?: string }>;
          abort: (id: string) => Promise<boolean>;
        };
      };
    }).atelierDesktop?.ffmpeg;

    if (!bridge) throw new Error('System FFmpeg export is only available in the desktop app.');
    if (opts.frameCount <= 0) throw new Error('No animation frames to export');
    if (opts.options?.signal?.aborted) throw createAbortError();

    const region = resolveExportRegion(opts.width, opts.height, opts.options?.cropRegion);
    const outW = Math.max(2, Math.floor((opts.targetWidth || region.width) / 2) * 2);
    const outH = Math.max(2, Math.floor((opts.targetHeight || region.height) / 2) * 2);
    assertSafeCanvasSize(outW, outH);
    const alpha = opts.format === 'prores-4444' && opts.options?.transparent !== false;
    const bgFill = alpha ? null : '#FFFFFF';
    const resolvedColor = resolveVideoColorSpaceInit(
      opts.options?.colorSpaceTag ?? 'rec709',
      opts.options?.colorRange ?? 'limited',
    );
    const wantsAudio = opts.options?.includeAudio !== false;
    const rawAudioMix = wantsAudio ? (opts.options?.audioMix ?? null) : null;
    const audioWavBytes =
      rawAudioMix && rawAudioMix.mixedTrackCount > 0 && rawAudioMix.frameCount > 0
        ? encodeStereoPcmToWav(rawAudioMix.left, rawAudioMix.right, rawAudioMix.sampleRate, { bitDepth: 16 })
        : undefined;

    const startRes = await bridge.start({
      exePath: opts.exePath,
      ...('fileId' in opts.destination ? { fileId: opts.destination.fileId } : opts.destination),
      width: outW,
      height: outH,
      fps: Math.max(1, opts.fps || 24),
      format: opts.format,
      color: resolvedColor.ffmpeg,
      audioWavBytes,
    });
    if (!startRes.ok || !startRes.sessionId) {
      throw new Error(startRes.error || 'Failed to start FFmpeg session');
    }
    const sessionId = startRes.sessionId;
    const workCanvas = document.createElement('canvas');
    workCanvas.width = outW;
    workCanvas.height = outH;
    const ctx = workCanvas.getContext('2d', { willReadFrequently: true })!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    let finished = false;
    try {
      for (let i = 0; i < opts.frameCount; i++) {
        if (opts.options?.signal?.aborted) throw createAbortError();
        let frameOut: { canvas: HTMLCanvasElement; hold: number };
        try {
          frameOut = await opts.nextFrame(i);
        } catch (err) {
          if (isAbortError(err)) throw err;
          throw new ExportFrameError(unwrapMediaRecorderError(err).message, i);
        }
        ctx.clearRect(0, 0, outW, outH);
        if (bgFill) {
          ctx.fillStyle = bgFill;
          ctx.fillRect(0, 0, outW, outH);
        }
        ctx.drawImage(frameOut.canvas, region.x, region.y, region.width, region.height, 0, 0, outW, outH);
        const img = ctx.getImageData(0, 0, outW, outH);
        const rgbaBytes = new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength);
        const writeRes = await bridge.writeFrame({
          sessionId,
          rgbaBytes,
          repeatCount: Math.max(1, Math.floor(frameOut.hold) || 1),
          frameIndex: i,
        });
        if (!writeRes.ok) {
          throw new ExportFrameError(writeRes.error || 'FFmpeg frame write failed', writeRes.failedFrameIndex ?? i);
        }
        opts.options?.onProgress?.({ currentFrame: i + 1, totalFrames: opts.frameCount, backend: 'ffmpeg' });
      }
      if (opts.options?.signal?.aborted) throw createAbortError();
      const endRes = await bridge.finish(sessionId);
      finished = true;
      if (!endRes.ok || !endRes.filePath) {
        throw new Error(endRes.error || 'FFmpeg finalization failed');
      }
      return { filePath: endRes.filePath };
    } finally {
      if (!finished) {
        await bridge.abort(sessionId).catch(() => {});
      }
      workCanvas.width = 0;
      workCanvas.height = 0;
    }
  }

  private static async recordVideoAnimationAttempt(
    candidate: VideoRecorderCandidate,
    nextFrame: (i: number) => Promise<{ canvas: HTMLCanvasElement; hold: number }>,
    frameCount: number,
    region: ExportCropRect,
    fps: number,
    resolution: VideoExportResolution = '4k',
    options?: AnimationVideoExportOptions
  ): Promise<Blob> {
    assertSafeCanvasSize(candidate.width, candidate.height);
    const animCanvas = document.createElement('canvas');
    animCanvas.width = candidate.width;
    animCanvas.height = candidate.height;
    const ctx = animCanvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    const stream = animCanvas.captureStream(fps);
    const track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack | undefined;
    const requestFrame = () => {
      try { track?.requestFrame?.(); } catch { /* Automatic capture remains active. */ }
    };
    let audioCtxForRecord: AudioContext | null = null;
    let audioSourceForRecord: AudioBufferSourceNode | null = null;
    const wantsAudio = options?.includeAudio !== false;
    const rawAudioMix = wantsAudio ? (options?.audioMix ?? null) : null;
    const hasMixedAudio = Boolean(rawAudioMix && rawAudioMix.mixedTrackCount > 0 && rawAudioMix.frameCount > 0);
    if (hasMixedAudio && rawAudioMix) {
      try {
        const AudioCtxCtor =
          typeof window !== 'undefined'
            ? window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
            : undefined;
        if (AudioCtxCtor) {
          audioCtxForRecord = new AudioCtxCtor({ sampleRate: rawAudioMix.sampleRate });
          const dest = audioCtxForRecord.createMediaStreamDestination();
          const audioBuf = audioCtxForRecord.createBuffer(2, rawAudioMix.frameCount, rawAudioMix.sampleRate);
          audioBuf.copyToChannel(new Float32Array(rawAudioMix.left), 0);
          audioBuf.copyToChannel(new Float32Array(rawAudioMix.right), 1);
          const src = audioCtxForRecord.createBufferSource();
          src.buffer = audioBuf;
          src.connect(dest);
          audioSourceForRecord = src;
          for (const track of dest.stream.getAudioTracks()) {
            stream.addTrack(track);
          }
          options?.onAudioMuxed?.({
            codec: 'mediarecorder-audio',
            sampleRate: rawAudioMix.sampleRate,
            channels: 2,
            tracks: rawAudioMix.mixedTrackCount,
          });
        } else {
          options?.onAudioFallback?.('encoder-unsupported');
        }
      } catch {
        options?.onAudioFallback?.('encode-failed');
      }
    } else if (wantsAudio && rawAudioMix !== undefined) {
      options?.onAudioFallback?.(rawAudioMix && rawAudioMix.missingAssetIds.length > 0 ? 'unlinked' : 'no-tracks');
    }

    const recordedChunks: Blob[] = [];
    let recorder: MediaRecorder;
    try {
      recorder = createMediaRecorderForStream(
        stream,
        candidate.mimeType,
        getVideoBitrateForResolution(resolution)
      );
    } catch (err) {
      animCanvas.width = 0;
      animCanvas.height = 0;
      try { audioSourceForRecord?.stop(); } catch {}
      try { void audioCtxForRecord?.close(); } catch {}
      stopMediaStream(stream);
      throw unwrapMediaRecorderError(err);
    }

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) recordedChunks.push(e.data);
    };

    return new Promise<Blob>((resolve, reject) => {
      let aborted = false;
      let settled = false;
      const cleanupSurface = () => {
        try { audioSourceForRecord?.stop(); } catch {}
        try { void audioCtxForRecord?.close(); } catch {}
        stopMediaStream(stream);
        animCanvas.width = 0;
        animCanvas.height = 0;
      };
      const onAbort = () => {
        if (settled) return;
        aborted = true;
        settled = true;
        try { if (recorder.state === 'recording') recorder.stop(); } catch {}
        cleanupSurface();
        reject(createAbortError());
      };
      options?.signal?.addEventListener('abort', onAbort, { once: true });

      recorder.onstop = () => {
        options?.signal?.removeEventListener('abort', onAbort);
        if (settled) return;
        settled = true;
        cleanupSurface();
        const blobType = recordedChunks.find((chunk) => chunk.type.startsWith('video/'))?.type
          || recorder.mimeType || candidate.mimeType || ('video/' + candidate.extension);
        const blob = new Blob(recordedChunks, { type: blobType });
        if (blob.size === 0) {
          reject(new Error(`Video recorder produced empty output (${blobType})`));
          return;
        }
        resolve(blob);
      };
      recorder.onerror = (err) => {
        options?.signal?.removeEventListener('abort', onAbort);
        if (settled) return;
        aborted = true;
        settled = true;
        cleanupSurface();
        reject(unwrapMediaRecorderError(err));
      };

      const frameDelay = 1000 / Math.max(1, fps);
      const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));

      void (async () => {
        try {
          if (options?.signal?.aborted) {
            onAbort();
            return;
          }
          // Paint first frame before starting recorder so frame 0 isn't blank
          const first = await nextFrame(0);
          if (aborted) return;
          drawCroppedToContext(ctx, first.canvas, region, candidate.width, candidate.height, '#FFFFFF');
          options?.onProgress?.({ currentFrame: 1, totalFrames: frameCount, backend: 'mediarecorder' });
          recorder.start(200);
          requestFrame();
          if (audioSourceForRecord && audioCtxForRecord) {
            try {
              if (audioCtxForRecord.state === 'suspended') await audioCtxForRecord.resume();
              audioSourceForRecord.start(0);
            } catch {
              // ignore live audio playback start errors
            }
          }
          const startTime = performance.now();
          let logicalFrames = Math.max(1, first.hold);
          const firstDeadline = startTime + logicalFrames * frameDelay;
          if (firstDeadline > performance.now()) await sleep(firstDeadline - performance.now());

          for (let i = 1; i < frameCount && !aborted; i++) {
            const { canvas, hold } = await nextFrame(i);
            if (aborted) break;
            drawCroppedToContext(ctx, canvas, region, candidate.width, candidate.height, '#FFFFFF');
            requestFrame();
            options?.onProgress?.({ currentFrame: i + 1, totalFrames: frameCount, backend: 'mediarecorder' });
            logicalFrames += Math.max(1, hold);
            const targetTime = startTime + logicalFrames * frameDelay;
            const remaining = targetTime - performance.now();
            if (remaining > 0) await sleep(remaining);
          }

          await sleep(Math.min(250, frameDelay + 60));
          if (!aborted && recorder.state === 'recording') {
            try { recorder.requestData(); } catch {}
            recorder.stop();
          }
        } catch (err) {
          aborted = true;
          options?.signal?.removeEventListener('abort', onAbort);
          if (!settled) {
            settled = true;
            try { if (recorder.state === 'recording') recorder.stop(); } catch {}
            cleanupSurface();
            reject(unwrapMediaRecorderError(err));
          }
        }
      })();
    });
  }

  /**
   * D1: Export timeline as numbered PNG image sequence (ZIP blob on Web, or streamed via onWriteFile for Electron folder export).
   */
  public static async exportImageSequence(opts: {
    segments: ReadonlyArray<{ time: number; hold: number }>;
    renderFrame: (time: number) => Promise<HTMLCanvasElement> | HTMLCanvasElement;
    srcWidth: number;
    srcHeight: number;
    targetWidth: number;
    targetHeight: number;
    cropRegion?: ExportCropRect | null;
    transparent: boolean;
    bgColor?: string;
    frameMode: SequenceFrameMode;
    naming: SequenceNamingOptions;
    signal?: AbortSignal;
    onProgress?: (current: number, total: number, fileName: string) => void;
    /** When provided (e.g. Electron folder export), streams each file directly instead of buffering a ZIP */
    onWriteFile?: (fileName: string, data: Uint8Array) => Promise<void>;
    /** A4.1: Optional WAV audio sidecar bundled alongside the image sequence */
    audioWav?: { fileName: string; bytes: Uint8Array } | null;
    /** A4.1: Optional cleanup callback invoked for already-written files when cancelled mid-export */
    onCleanupWrittenFile?: (fileName: string) => Promise<void>;
  }): Promise<{ blob?: Blob; fileCount: number; fileNames: string[] }> {
    const planned = planSequenceFrames(opts.segments, opts.frameMode);
    if (planned.length === 0) throw new Error('No animation frames to export');
    const region = resolveExportRegion(opts.srcWidth, opts.srcHeight, opts.cropRegion);
    const outW = Math.max(1, Math.round(opts.targetWidth) || region.width);
    const outH = Math.max(1, Math.round(opts.targetHeight) || region.height);
    assertSafeCanvasSize(outW, outH);
    const bgFill = opts.transparent ? null : (opts.bgColor || '#FFFFFF');
    const needsTransform =
      region.x !== 0 ||
      region.y !== 0 ||
      region.width !== opts.srcWidth ||
      region.height !== opts.srcHeight ||
      outW !== opts.srcWidth ||
      outH !== opts.srcHeight;

    const zip = opts.onWriteFile ? null : new JSZip();
    const fileNames: string[] = [];
    let cachedTime = -1;
    let cachedBytes: Uint8Array | null = null;

    const cleanupWritten = async () => {
      if (!opts.onCleanupWrittenFile) return;
      for (const name of fileNames) {
        await opts.onCleanupWrittenFile(name).catch(() => {});
      }
    };

    try {
      for (let i = 0; i < planned.length; i++) {
        if (opts.signal?.aborted) throw createAbortError();
        const entry = planned[i];
        const fileName = formatSequenceFileName(entry.outputIndex, opts.naming);

        let bytes: Uint8Array;
        if (entry.sourceTime === cachedTime && cachedBytes) {
          bytes = cachedBytes;
        } else {
          let rendered: HTMLCanvasElement;
          try {
            rendered = await opts.renderFrame(entry.sourceTime);
          } catch (err) {
            if (isAbortError(err)) throw err;
            throw new ExportFrameError(unwrapMediaRecorderError(err).message, i);
          }
          if (opts.signal?.aborted) throw createAbortError();
          const finalCanvas = needsTransform
            ? cropAndScaleCanvas(rendered, region, outW, outH, bgFill)
            : rendered;
          const blob = await this.canvasToBlob(finalCanvas, 'image/png');
          bytes = new Uint8Array(await blob.arrayBuffer());
          if (finalCanvas !== rendered) {
            finalCanvas.width = 0;
            finalCanvas.height = 0;
          }
          cachedTime = entry.sourceTime;
          cachedBytes = bytes;
        }

        if (opts.onWriteFile) {
          await opts.onWriteFile(fileName, bytes);
        } else {
          zip!.file(fileName, bytes);
        }
        fileNames.push(fileName);
        opts.onProgress?.(i + 1, planned.length, fileName);
        // Yield briefly to keep UI/abort button responsive
        if (i % 4 === 3) await new Promise<void>((r) => setTimeout(r, 0));
      }

      if (opts.audioWav && opts.audioWav.bytes.byteLength > 0) {
        if (opts.signal?.aborted) throw createAbortError();
        if (opts.onWriteFile) {
          await opts.onWriteFile(opts.audioWav.fileName, opts.audioWav.bytes);
        } else {
          zip!.file(opts.audioWav.fileName, opts.audioWav.bytes);
        }
        fileNames.push(opts.audioWav.fileName);
      }

      if (zip) {
        if (opts.signal?.aborted) throw createAbortError();
        const blob = await zip.generateAsync({ type: 'blob' });
        return { blob, fileCount: fileNames.length, fileNames };
      }
      return { fileCount: fileNames.length, fileNames };
    } catch (err) {
      if (isAbortError(err)) {
        await cleanupWritten();
      }
      throw err;
    }
  }

  /**
   * D4: Export each animation cel once (independent of timeline repeats/holds),
   * with optional anti-alias removal / multi-color line binarization and PNG / TGA / BMP encoding.
   */
  public static async exportAnimationCels(opts: {
    items: ReadonlyArray<{ folderName: string; celId: string; celName: string }>;
    renderCel: (celId: string) => Promise<HTMLCanvasElement> | HTMLCanvasElement;
    srcWidth: number;
    srcHeight: number;
    targetWidth: number;
    targetHeight: number;
    cropRegion?: ExportCropRect | null;
    format: CelExportFormat;
    tgaBitsPerPixel?: 24 | 32;
    transparentBackground: boolean;
    binarize: BinarizeLineArtOptions;
    naming: CelNamingOptions;
    signal?: AbortSignal;
    onProgress?: (current: number, total: number, fileName: string) => void;
    onWriteFile?: (fileName: string, data: Uint8Array) => Promise<void>;
  }): Promise<{ blob?: Blob; fileCount: number; fileNames: string[] }> {
    if (opts.items.length === 0) throw new Error('No animation cels to export');
    const region = resolveExportRegion(opts.srcWidth, opts.srcHeight, opts.cropRegion);
    const outW = Math.max(1, Math.round(opts.targetWidth) || region.width);
    const outH = Math.max(1, Math.round(opts.targetHeight) || region.height);
    assertSafeCanvasSize(outW, outH);
    const forceOpaqueBg = opts.format === 'bmp' || (opts.format === 'tga' && (opts.tgaBitsPerPixel ?? 24) === 24);
    const bgMode: 'white' | 'transparent' = forceOpaqueBg
      ? 'white'
      : opts.binarize.enabled
        ? opts.binarize.background
        : opts.transparentBackground
          ? 'transparent'
          : 'white';

    const zip = opts.onWriteFile ? null : new JSZip();
    const usedLowerNames = new Set<string>();
    const fileNames: string[] = [];

    for (let i = 0; i < opts.items.length; i++) {
      if (opts.signal?.aborted) throw createAbortError();
      const item = opts.items[i];
      const fileName = formatCelFileName(item.folderName, item.celName, opts.naming, usedLowerNames);
      const rendered = await opts.renderCel(item.celId);
      if (opts.signal?.aborted) throw createAbortError();

      const workCanvas = cropAndScaleCanvas(
        rendered,
        region,
        outW,
        outH,
        opts.binarize.enabled ? null : bgMode === 'white' ? '#FFFFFF' : null
      );
      const ctx = workCanvas.getContext('2d')!;
      const imgData = ctx.getImageData(0, 0, outW, outH);
      let rgba: Uint8ClampedArray = imgData.data;

      if (opts.binarize.enabled) {
        rgba = binarizeLineArt(rgba, outW, outH, {
          ...opts.binarize,
          background: bgMode,
        });
      }

      let bytes: Uint8Array;
      if (opts.format === 'tga') {
        bytes = encodeTga(rgba, outW, outH, opts.tgaBitsPerPixel ?? (bgMode === 'transparent' ? 32 : 24));
      } else if (opts.format === 'bmp') {
        bytes = encodeBmp24(rgba, outW, outH);
      } else {
        if (opts.binarize.enabled) {
          const outData = new ImageData(new Uint8ClampedArray(rgba), outW, outH);
          ctx.putImageData(outData, 0, 0);
        }
        const blob = await this.canvasToBlob(workCanvas, 'image/png');
        bytes = new Uint8Array(await blob.arrayBuffer());
      }

      workCanvas.width = 0;
      workCanvas.height = 0;

      if (opts.onWriteFile) {
        await opts.onWriteFile(fileName, bytes);
      } else {
        zip!.file(fileName, bytes);
      }
      fileNames.push(fileName);
      opts.onProgress?.(i + 1, opts.items.length, fileName);
      if (i % 4 === 3) await new Promise<void>((r) => setTimeout(r, 0));
    }

    if (zip) {
      if (opts.signal?.aborted) throw createAbortError();
      const blob = await zip.generateAsync({ type: 'blob' });
      return { blob, fileCount: fileNames.length, fileNames };
    }
    return { fileCount: fileNames.length, fileNames };
  }

  public static async exportAnimationInteropBundle(opts: Pick<
    AnimationInteropBundleOptions, 'tracks' | 'totalFrames' | 'fps' | 'assetMode' | 'projectName' | 'locale' | 'signal' | 'onProgress'
  > & {
    items: ReadonlyArray<AnimationCelExportItem>;
    renderCel: (celId: string) => HTMLCanvasElement;
    srcWidth: number;
    srcHeight: number;
    targetWidth: number;
    targetHeight: number;
    cropRegion?: ExportCropRect | null;
    transparentBackground: boolean;
  }): Promise<AnimationInteropBundleResult> {
    if (opts.signal?.aborted) throw createAbortError();
    const region = resolveExportRegion(opts.srcWidth, opts.srcHeight, opts.cropRegion);
    const width = Math.max(1, Math.round(opts.targetWidth) || region.width);
    const height = Math.max(1, Math.round(opts.targetHeight) || region.height);

    assertSafeCanvasSize(width, height);
    return buildAnimationInteropBundleZip({
      ...opts,
      cels: opts.items,
      width,
      height,
      loadCel: async (cel) => {
        const rendered = opts.renderCel(cel.celId);
        const canvas = cropAndScaleCanvas(rendered, region, width, height, opts.transparentBackground ? null : '#FFFFFF');
        try {
          const payload: AnimationInteropCelPayload = { width, height };
          if (opts.assetMode !== 'png-cels') {
            payload.rgba = canvas.getContext('2d')!.getImageData(0, 0, width, height).data;
          }
          if (opts.assetMode !== 'layered-psd') {
            const blob = await this.canvasToBlob(canvas, 'image/png');
            payload.pngBytes = new Uint8Array(await blob.arrayBuffer());
          }
          return payload;
        } finally {
          canvas.width = 0;
          canvas.height = 0;
        }
      },
    });
  }

  /**
   * 2. Export Multi-Layer PNG Zip bundle (.zip): every layer as it finally looks (masks and
   * clipping applied), plus the merged picture and a manifest
   */
  public static async exportLayersZip(
    layerItems: LayerCanvasItem[],
    width: number,
    height: number,
    bgColor: string = '#FFFFFF',
    canvasTitle: string = 'artwork'
  ): Promise<Blob> {
    assertSafeCanvasSize(width, height);
    layerItems = await readyFilterMaskItems(excludeReferenceOnly3DItems(layerItems), width, height);
    const zip = new JSZip();
    const tree = new LayerTree(itemsWithFolderBorders(layerItems));
    const drawables = tree.drawables();

    for (let i = 0; i < drawables.length; i++) {
      const { item, clipBase } = drawables[i];
      // Adjustment layers own no pixels: their effect is in composite.png
      if (isAdjustmentItem(item)) continue;
      const blob = await this.canvasToBlob(tree.flattened(item, clipBase), 'image/png');
      const safeName = item.layer.name.replace(/[\\/:*?"<>|]/g, '_');
      zip.file(`layer_${String(i).padStart(2, '0')}_${safeName}.png`, blob);
    }

    const compositeBlob = await this.canvasToBlob(this.compositeLayers(layerItems, width, height, bgColor), 'image/png');
    zip.file('composite.png', compositeBlob);

    const meta = {
      title: canvasTitle,
      width,
      height,
      bgColor,
      exportTime: new Date().toISOString(),
      layers: drawables.map(({ item }, idx) => ({
        index: idx,
        id: item.layer.id,
        name: item.layer.name,
        parent: item.layer.parentId ? tree.byId.get(item.layer.parentId)?.layer.name ?? null : null,
        opacity: tree.opacity(item),
        blendMode: item.layer.blendMode,
        isVisible: tree.visible(item),
        isLocked: item.layer.isLocked,
        ...(isAdjustmentItem(item) ? { type: 'adjustment', kind: item.layer.meta?.adjustment?.kind ?? null } : {}),
      })),
    };
    zip.file('layers_manifest.json', JSON.stringify(meta, null, 2));

    return await zip.generateAsync({ type: 'blob' });
  }

  public static async exportOpenRaster(
    layerItems: LayerCanvasItem[],
    width: number,
    height: number,
    bgColor: string | null,
    { dpi, onPreview }: { dpi: number; onPreview?: (url: string) => void },
  ): Promise<Blob> {
    assertSafeCanvasSize(width, height);
    layerItems = await layeredFileItems(layerItems, width, height);
    const tree = new LayerTree(itemsWithFolderBorders(layerItems));
    const roots = buildOraNodes(tree.hierarchy, async (layer) => {
      const item = tree.byId.get(layer.id)!;
      if (!item.canvas.width || !item.canvas.height) return null;
      const paint = tree.flattened(item, tree.clipBase(item));
      try {
        const { width, height } = paint;
        const { x: left = 0, y: top = 0 } = item.pixelOrigin ?? {};
        const { data } = paint.getContext('2d')!.getImageData(0, 0, width, height);
        return { left, top, width, height, data };
      } finally {
        if (paint !== item.canvas) paint.width = paint.height = 0;
      }
    });
    const merged = this.compositeLayers(layerItems, width, height, bgColor);
    const thumb = document.createElement('canvas');
    try {
      const scale = Math.min(1, 256 / Math.max(width, height));
      thumb.width = Math.max(1, Math.round(width * scale));
      thumb.height = Math.max(1, Math.round(height * scale));
      thumb.getContext('2d')!.drawImage(merged, 0, 0, thumb.width, thumb.height);
      const [mergedBlob, thumbBlob] = await Promise.all([this.canvasToBlob(merged), this.canvasToBlob(thumb)]);
      const [mergedPng, thumbnailPng] = await Promise.all([mergedBlob.arrayBuffer(), thumbBlob.arrayBuffer()]);
      const thumbnailBytes = new Uint8Array(thumbnailPng);
      const bytes = await encodeOraDocument({
        width, height, bgColor, dpi, roots, mergedPng: new Uint8Array(mergedPng), thumbnailPng: thumbnailBytes,
      });
      onPreview?.(oraPreviewDataUrl(thumbnailBytes));
      return new Blob([bytes as BlobPart], { type: ORA_MIMETYPE });
    } finally {
      merged.width = merged.height = 0;
      thumb.width = thumb.height = 0;
    }
  }

  public static async exportOpenRasterFromTiles({
    layers, width, height, bgColor, dpi, readLayerCropped, renderPreviewDataUrl, signal,
  }: {
    layers: LayerModel[];
    width: number;
    height: number;
    bgColor: string | null;
    dpi: number;
    readLayerCropped: (layerId: string) => Promise<CroppedLayerPixels | null>;
    renderPreviewDataUrl?: (maxSide: number) => Promise<string | null>;
    signal?: AbortSignal;
  }): Promise<{ uint8: Uint8Array; previewDataUrl?: string }> {
    if (width * height > 268_435_456) throw new RangeError('合成圖片像素過多，請縮小輸出範圍。');
    signal?.throwIfAborted();
    // The live picture shows reference-only 3D layers, the file does not
    if (layers.some(isReferenceOnly3DLayer)) renderPreviewDataUrl = undefined;
    ({ layers, readLayerCropped } = await croppedWithFilterMasks({ layers, readLayerCropped }, width, height, signal));
    const hierarchy = new LayerHierarchy(withFolderBorders(layers).filter((layer) => layer.layerType !== 'mask'));
    const masks = new Map<string, LayerModel>();
    for (const layer of layers) {
      if (layer.layerType === 'mask' && layer.parentId && !masks.has(layer.parentId)) masks.set(layer.parentId, layer);
    }
    const sourceCrops = new Map<string, CroppedLayerPixels | null>();
    const readSource = async (id: string) => {
      signal?.throwIfAborted();
      const cached = sourceCrops.get(id);
      if (cached !== undefined) return cached;
      const crop = await readLayerCropped(id);
      signal?.throwIfAborted();
      sourceCrops.set(id, crop);
      return crop;
    };
    const render = async (tree: LayerHierarchy, background: string) => {
      const crops = new Map<string, CroppedLayerPixels>();
      const headless = typeof document === 'undefined';
      for (const layer of tree.byId.values()) {
        if (!tree.visible(layer)) continue;
        const mask = masks.get(layer.id);
        if (mask?.isVisible) {
          const crop = await readSource(mask.id);
          if (crop) crops.set(mask.id, crop);
        }
        if (layer.layerType === 'group' || layer.layerType === 'adjustment') continue;
        const crop = await readSource(layer.id);
        if (crop) crops.set(layer.id, headless ? bakeCroppedLayerEffects(crop, layer, width, height) : crop);
      }
      const result = await compositeCroppedLayers(tree, masks, crops, width, height, background);
      signal?.throwIfAborted();
      return result;
    };
    const applyMask = async (crop: CroppedLayerPixels, mask: LayerModel | undefined) => mask?.isVisible
      ? bakeCroppedMask(crop, await readSource(mask.id), Boolean(mask.meta?.maskInverted))
      : crop;
    const roots = buildOraNodes(hierarchy, async (layer) => {
      let crop = await readSource(layer.id);
      if (!crop) return null;
      for (const owner of [layer, ...hierarchy.ancestors(layer)]) {
        crop = await applyMask(crop, masks.get(owner.id));
      }
      const base = hierarchy.clipBase(layer);
      if (base) {
        if (!base.isVisible) return null;
        if (base.layerType === 'adjustment') {
          crop = await applyMask(crop, masks.get(base.id));
        } else {
          let coverage: CroppedLayerPixels | null;
          if (base.layerType === 'group') {
            const image = await render(new LayerHierarchy(isolatedLayerSubtree(base, hierarchy)), 'transparent');
            coverage = { left: 0, top: 0, right: width, bottom: height, ...image };
          } else {
            const baseCrop = await readSource(base.id);
            coverage = baseCrop && await applyMask(baseCrop.clipPixels ?? baseCrop, masks.get(base.id));
          }
          if (!coverage) return null;
          crop = bakeCroppedMask(crop, coverage, false, true);
        }
      }
      return bakeCroppedLayerEffects(crop, layer, width, height);
    });

    const merged = await render(hierarchy, bgColor || 'transparent');
    let thumbnailPng: Uint8Array | undefined;
    try {
      const url = await renderPreviewDataUrl?.(256);
      const base64 = url?.match(/^data:image\/png;base64,(.+)$/i)?.[1];
      if (base64) {
        const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
        inspectOraPreviewPng(bytes, 256);
        thumbnailPng = bytes;
      }
    } catch {
      // The merged raster supplies a thumbnail when the live renderer cannot provide one.
    }
    signal?.throwIfAborted();
    thumbnailPng ??= await encodeRasterPng(downsampleKraPreview(merged));
    const mergedPng = await encodeMergedPng(merged, signal);
    signal?.throwIfAborted();
    const doc = { width, height, bgColor, dpi, roots, mergedPng, thumbnailPng };
    const uint8 = typeof Worker !== 'undefined'
      ? await projectIoWorkerClient.encodeOraDocument(doc, signal)
      : await encodeOraDocument(doc);
    signal?.throwIfAborted();
    return { uint8, previewDataUrl: oraPreviewDataUrl(thumbnailPng) };
  }

  public static async exportKrita(
    layerItems: LayerCanvasItem[],
    width: number,
    height: number,
    bgColor: string | null,
    opts: { title: string; dpi: number }
  ): Promise<Blob> {
    assertSafeCanvasSize(width, height);
    layerItems = await layeredFileItems(layerItems, width, height);
    const tree = new LayerTree(itemsWithFolderBorders(layerItems));
    const layers = tree.items.map(({ layer }) => layer);
    const hierarchy = new LayerHierarchy(layers);
    const { docAnimation, tracks } = planKraAnimation(layers, hierarchy);
    const readSized = <T>(source: HTMLCanvasElement, read: (canvas: HTMLCanvasElement) => T, scale: boolean): T => {
      if (source.width === width && source.height === height) return read(source);
      const sized = document.createElement('canvas');
      sized.width = width;
      sized.height = height;
      try {
        if (source.width && source.height) {
          sized.getContext('2d')!.drawImage(source, 0, 0, scale ? width : source.width, scale ? height : source.height);
        }
        return read(sized);
      } finally {
        sized.width = 0;
        sized.height = 0;
      }
    };
    const readRgba = (canvas: HTMLCanvasElement) =>
      readSized(canvas, (source) => source.getContext('2d')!.getImageData(0, 0, width, height).data, false);
    const readPaint = (item: LayerCanvasItem) => {
      const effects = item.layer.meta?.effects;
      if (!hasActiveLayerEffects(effects)) return readRgba(item.canvas);
      const paint = applyLayerEffectsToCanvas(item.canvas, effects);
      try {
        return readRgba(paint);
      } finally {
        if (paint !== item.canvas) paint.width = paint.height = 0;
      }
    };
    const readCel = (target: LayerCanvasItem): KraPaintPixelSource => {
      if (!tree.isGroup(target) && !target.mask?.enabled) return { rgba: readPaint(target) };
      const subtree = isolatedLayerSubtree(target.layer, hierarchy).flatMap((layer) => {
        const item = tree.byId.get(layer.id);
        return item ? [{ ...item, layer }] : [];
      });
      const flattened = this.compositeLayers(subtree, width, height, 'transparent');
      try {
        return { rgba: readRgba(flattened) };
      } finally {
        flattened.width = flattened.height = 0;
      }
    };
    const nodesOf = (parentId: string | null): KraNodeInput[] =>
      tree.childrenOf(parentId).flatMap((item): KraNodeInput[] => {
        if (isAdjustmentItem(item)) return [];
        const { layer, mask } = item;
        const properties = {
          name: layer.name,
          opacity: layer.opacity,
          visible: layer.isVisible,
          locked: layer.isLocked,
          blendMode: layer.blendMode,
          paletteColor: layer.meta?.paletteColor ?? null,
          mask: mask && {
            coverage: readSized(mask.canvas, (source) => Uint8Array.from(maskCoverage(source, false)), true),
            inverted: Boolean(mask.inverted),
            enabled: mask.enabled,
          },
        };
        const track = tracks.get(layer.id);
        if (track) {
          const frames: Record<string, KraPaintPixelSource> = Object.create(null);
          for (const { frameKey } of track.keyframes) {
            if (!frameKey || frames[frameKey]) continue;
            const target = tree.byId.get(frameKey);
            frames[frameKey] = target ? readCel(target) : { cropped: null };
          }
          return [{
            ...properties,
            kind: 'animation',
            alphaLocked: layer.alphaLocked,
            clipToBelow: layer.clipToBelow,
            frames,
            keyframes: track.keyframes,
          }];
        }
        if (tree.isGroup(item)) {
          return [{ ...properties, kind: 'group', children: nodesOf(layer.id) }];
        }
        return [{
          ...properties,
          kind: 'paint',
          alphaLocked: layer.alphaLocked,
          clipToBelow: layer.clipToBelow,
          rgba: readPaint(item),
        }];
      });

    const previewItems = docAnimation ? layerItems.flatMap((item) => {
      const layer = kraPreviewLayer(item.layer, hierarchy, tracks);
      return layer ? [layer === item.layer ? item : { ...item, layer }] : [];
    }) : layerItems;
    const merged = this.compositeLayers(previewItems, width, height, bgColor);
    const thumb = document.createElement('canvas');
    const scale = 256 / Math.max(width, height);
    thumb.width = Math.max(1, Math.round(width * scale));
    thumb.height = Math.max(1, Math.round(height * scale));
    thumb.getContext('2d')!.drawImage(merged, 0, 0, thumb.width, thumb.height);
    const [mergedBlob, previewBlob] = await Promise.all([this.canvasToBlob(merged), this.canvasToBlob(thumb)]);
    const bytes = await encodeKraDocument({
      width, height, bgColor, ...opts,
      roots: nodesOf(null),
      animation: docAnimation,
      mergedPng: new Uint8Array(await mergedBlob.arrayBuffer()),
      previewPng: new Uint8Array(await previewBlob.arrayBuffer()),
    });
    return new Blob([bytes.buffer as ArrayBuffer], { type: KRA_MIMETYPE });
  }

  public static async exportKritaFromTiles({
    layers, width, height, bgColor, title, dpi, readLayerCropped, renderPreviewDataUrl, signal,
  }: {
    layers: LayerModel[];
    width: number;
    height: number;
    bgColor: string | null;
    title: string;
    dpi: number;
    readLayerCropped: (layerId: string) => Promise<CroppedLayerPixels | null>;
    renderPreviewDataUrl?: (maxSide: number) => Promise<string | null>;
    signal?: AbortSignal;
  }): Promise<Blob> {
    if (width * height > 268_435_456) throw new RangeError('合成圖片像素過多，請縮小輸出範圍。');
    if (signal?.aborted) {
      throw typeof DOMException !== 'undefined'
        ? new DOMException('KRA export aborted.', 'AbortError')
        : Object.assign(new Error('KRA export aborted.'), { name: 'AbortError' });
    }
    if (layers.some(isReferenceOnly3DLayer)) renderPreviewDataUrl = undefined;
    ({ layers, readLayerCropped } = await croppedWithFilterMasks({ layers, readLayerCropped }, width, height, signal));
    const hierarchy = new LayerHierarchy(withFolderBorders(layers).filter((layer) => layer.layerType !== 'mask'));
    const { docAnimation, tracks } = planKraAnimation(layers, hierarchy);
    const previewHierarchy = docAnimation ? new LayerHierarchy([...hierarchy.byId.values()].flatMap((layer) => {
      const preview = kraPreviewLayer(layer, hierarchy, tracks);
      return preview ? [preview] : [];
    })) : hierarchy;
    const masks = new Map<string, LayerModel>();
    for (const layer of layers) {
      if (layer.layerType === 'mask' && layer.parentId && !masks.has(layer.parentId)) masks.set(layer.parentId, layer);
    }
    const compositePixels = new Map<string, CroppedLayerPixels>();
    const headless = typeof document === 'undefined';
    const visibleInPreview = (id: string) => {
      const layer = previewHierarchy.byId.get(id);
      return Boolean(layer && previewHierarchy.visible(layer));
    };
    const readMask = async (mask: LayerModel, owner: LayerModel) => {
      const crop = await readLayerCropped(mask.id);
      if (crop && mask.isVisible && visibleInPreview(owner.id)) compositePixels.set(mask.id, crop);
      return crop;
    };
    const readPaint = async (layer: LayerModel) => {
      const crop = await readLayerCropped(layer.id);
      const baked = crop ? bakeCroppedLayerEffects(crop, layer, width, height) : null;
      const preview = headless ? baked : crop;
      if (preview && visibleInPreview(layer.id)) compositePixels.set(layer.id, preview);
      return { baked, preview };
    };
    const readCel = async (target: LayerModel): Promise<KraPaintPixelSource> => {
      if (target.layerType !== 'group') {
        const { baked } = await readPaint(target);
        const mask = masks.get(target.id);
        const cropped = baked && mask?.isVisible
          ? bakeCroppedMask(baked, await readMask(mask, target), Boolean(mask.meta?.maskInverted))
          : baked;
        return { cropped };
      }

      const subtree = new LayerHierarchy(isolatedLayerSubtree(target, hierarchy));
      const subMasks = new Map<string, LayerModel>();
      const subPixels = new Map<string, CroppedLayerPixels>();
      for (const layer of subtree.byId.values()) {
        if (!subtree.visible(layer)) continue;
        const mask = masks.get(layer.id);
        if (mask?.isVisible) {
          subMasks.set(layer.id, mask);
          const crop = await readMask(mask, layer);
          if (crop) subPixels.set(mask.id, crop);
        }
        if (layer.layerType === 'group' || layer.layerType === 'adjustment') continue;
        const { preview } = await readPaint(layer);
        if (preview) subPixels.set(layer.id, preview);
      }
      const merged = await compositeCroppedLayers(subtree, subMasks, subPixels, width, height, 'transparent');
      return { cropped: { left: 0, top: 0, ...merged } };
    };
    const buildNodesAsync = async (parentId: string | null): Promise<KraNodeInput[]> => {
      const nodes: KraNodeInput[] = [];
      for (const layer of hierarchy.childrenOf(parentId)) {
        if (signal?.aborted) {
          throw typeof DOMException !== 'undefined'
            ? new DOMException('KRA export aborted.', 'AbortError')
            : Object.assign(new Error('KRA export aborted.'), { name: 'AbortError' });
        }
        if (layer.layerType === 'adjustment') continue;
        const mask = masks.get(layer.id);
        let maskInput: KraNodeInput['mask'];
        if (mask) {
          const crop = await readMask(mask, layer);
          let maskCrop: KraMaskCrop | null = null;
          if (crop) {
            const coverage = new Uint8ClampedArray(crop.width * crop.height);
            for (let i = 0; i < coverage.length; i++) coverage[i] = crop.data[i * 4] * crop.data[i * 4 + 3] / 255;
            maskCrop = {
              left: crop.left,
              top: crop.top,
              width: crop.width,
              height: crop.height,
              coverage: new Uint8Array(coverage.buffer),
            };
          }
          maskInput = {
            name: mask.name,
            enabled: mask.isVisible,
            inverted: Boolean(mask.meta?.maskInverted),
            cropped: maskCrop,
          };
        }
        const properties = {
          name: layer.name,
          opacity: layer.opacity,
          visible: layer.isVisible,
          locked: layer.isLocked,
          blendMode: layer.blendMode,
          paletteColor: layer.meta?.paletteColor ?? null,
          ...(maskInput ? { mask: maskInput } : {}),
        };
        const track = tracks.get(layer.id);
        if (track) {
          const frames: Record<string, KraPaintPixelSource> = Object.create(null);
          for (const { frameKey } of track.keyframes) {
            if (!frameKey || frames[frameKey]) continue;
            const target = hierarchy.byId.get(frameKey);
            frames[frameKey] = target ? await readCel(target) : { cropped: null };
          }
          nodes.push({
            ...properties,
            kind: 'animation',
            alphaLocked: layer.alphaLocked,
            clipToBelow: layer.clipToBelow,
            frames,
            keyframes: track.keyframes,
          });
        } else if (layer.layerType === 'group') {
          nodes.push({ ...properties, kind: 'group', children: await buildNodesAsync(layer.id) });
        } else {
          const { baked } = await readPaint(layer);
          nodes.push({
            ...properties,
            kind: 'paint',
            alphaLocked: layer.alphaLocked,
            clipToBelow: layer.clipToBelow,
            cropped: baked,
          });
        }
      }
      return nodes;
    };

    const roots = await buildNodesAsync(null);
    for (const [ownerId, mask] of masks) {
      const owner = previewHierarchy.byId.get(ownerId);
      if (owner?.layerType === 'adjustment' && mask.isVisible && visibleInPreview(ownerId) && !compositePixels.has(mask.id)) {
        await readMask(mask, owner);
      }
    }
    const merged = await compositeCroppedLayers(previewHierarchy, masks, compositePixels, width, height, bgColor || 'transparent');
    compositePixels.clear();
    let previewPng: Uint8Array | undefined;
    try {
      const url = docAnimation ? undefined : await renderPreviewDataUrl?.(256);
      const base64 = url?.match(/^data:image\/png;base64,(.+)$/i)?.[1];
      if (base64) {
        const png = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
        if (png.length >= 24 && new DataView(png.buffer).getUint32(0) === 0x89504e47) previewPng = png;
      }
    } catch {
      // The merged raster can supply a preview if the live renderer is unavailable.
    }
    const resolvedPreviewPng = previewPng ?? await encodeRasterPng(downsampleKraPreview(merged));
    const mergedPng = await encodeMergedPng(merged, signal);

    const bytes = typeof Worker !== 'undefined'
      ? await projectIoWorkerClient.encodeKraDocument(
          { width, height, bgColor, title, dpi, roots, animation: docAnimation, mergedPng, previewPng: resolvedPreviewPng },
          signal,
        )
      : await encodeKraDocument({
          width, height, bgColor, title, dpi, roots, animation: docAnimation, mergedPng, previewPng: resolvedPreviewPng,
        });
    return new Blob([bytes as BlobPart], { type: KRA_MIMETYPE });
  }

  /**
   * 4. Export Adobe Photoshop (.psd): groups as folders, layer and group masks (greyscale,
   * disabled kept), clipping, names, opacity, blend modes and visibility
   */
  public static async exportPhotoshopPsd(
    layerItems: LayerCanvasItem[],
    width: number,
    height: number,
    bgColor: string = '#FFFFFF',
    options: { icc?: IccEmbedChoice | null; onPreview?: (url: string) => void } = {}
  ): Promise<Blob> {
    const { icc } = options;
    if (icc && !canEmbedIccInRgbImage(icc.bytes)) throw new Error('icc_not_rgb');
    assertSafeCanvasSize(width, height);
    layerItems = await layeredFileItems(layerItems, width, height, psdBakedEffects);
    const light = documentLightAngle(layerItems.map(({ layer }) => layer));
    const compositeCanvas = this.compositeLayers(layerItems, width, height, bgColor);
    const tree = new LayerTree(itemsWithFolderBorders(layerItems));
    const isolatedGroups = psdIsolatedGroupIds(layerItems.map((i) => i.layer));


    const toPsd = (item: LayerCanvasItem): PsdLayer | null => {
      const isGroup = tree.isGroup(item);
      const blend = mapToPsdBlendMode(item.layer.blendMode);
      const psdEffects = mapPsdEffects(item.layer.meta?.effects, light);
      const layerColor = mapHexToPsdLayerColor(item.layer.meta?.paletteColor);
      const layer: PsdLayer = {
        name: item.layer.name,
        opacity: item.layer.opacity,
        blendMode: (isGroup && blend === 'normal' &&
          !isolatedGroups.has(item.layer.id) && !tree.isolatedGroups.has(item.layer.id) ? 'pass through' : blend),
        hidden: !item.layer.isVisible,
        clipping: Boolean(item.layer.clipToBelow),
        ...(layerColor ? { layerColor } : {}),
        ...(psdEffects ? { effects: psdEffects } : {}),
        ...(item.mask ? {
          mask: { canvas: greyMaskCanvas(item.mask.canvas, item.mask.inverted), top: 0, left: 0, bottom: height, right: width, defaultColor: 0, disabled: !item.mask.enabled },
        } : {}),
      };
      if (isGroup) return { ...layer, opened: true, children: childrenOf(item.layer.id) };
      if (isAdjustmentItem(item)) {
        // A real Photoshop adjustment layer: no pixels, its parameters only
        const adjustment = normalizeAdjustment(item.layer.meta?.adjustment);
        return adjustment ? { ...layer, adjustment: luminaToPsdAdjustment(adjustment).adjustment } : null;
      }
      // What a PSD cannot hold is worked into the pixels; the other effects stay editable
      const layerCanvas = applyLayerEffectsToCanvas(item.canvas, psdBakedEffects(item.layer.meta?.effects));
      return { ...layer, canvas: layerCanvas, top: 0, left: 0, bottom: height, right: width };
    };
    const childrenOf = (parentId: string | null): PsdLayer[] =>
      tree.childrenOf(parentId).map(toPsd).filter((l): l is PsdLayer => l !== null);

    const psdDoc: Psd = {
      width,
      height,
      canvas: compositeCanvas,
      children: childrenOf(null),
      imageResources: { globalAngle: light, ...(icc ? { iccProfile: icc.bytes } : {}) },
    };

    try {
      if (options.onPreview) {
        const preview = document.createElement('canvas');
        const scale = Math.min(1, 512 / Math.max(width, height));
        preview.width = Math.max(1, Math.round(width * scale));
        preview.height = Math.max(1, Math.round(height * scale));
        try {
          preview.getContext('2d')!.drawImage(compositeCanvas, 0, 0, preview.width, preview.height);
          options.onPreview(preview.toDataURL('image/png'));
        } finally {
          preview.width = preview.height = 0;
        }
      }
      return new Blob([writePsd(psdDoc, { trimImageData: true })], { type: 'image/vnd.adobe.photoshop' });
    } finally {
      compositeCanvas.width = compositeCanvas.height = 0;
    }
  }

  public static exportPhotoshopPsdFromTiles = exportPhotoshopPsdFromTiles;

  /**
   * Phase 6.2: Fast downsampled CMYK TAC preview analysis for the Export dialog.
   */
  public static analyzeCmykTacPreview(
    layerItems: LayerCanvasItem[],
    width: number,
    height: number,
    bgColor: string | null = '#FFFFFF',
    separation?: Partial<CmykSeparationOptions>,
    maxPreviewDim: number = 320
  ): { result: CmykSeparationResult; previewWidth: number; previewHeight: number } {
    const compositeCanvas = this.compositeLayers(layerItems, width, height, bgColor || '#FFFFFF');
    const scale = Math.min(1, maxPreviewDim / Math.max(1, width, height));
    const previewWidth = Math.max(1, Math.round(width * scale));
    const previewHeight = Math.max(1, Math.round(height * scale));
    const previewCanvas = document.createElement('canvas');
    previewCanvas.width = previewWidth;
    previewCanvas.height = previewHeight;
    const ctx = previewCanvas.getContext('2d', { willReadFrequently: true })!;
    ctx.fillStyle = bgColor || '#FFFFFF';
    ctx.fillRect(0, 0, previewWidth, previewHeight);
    ctx.drawImage(compositeCanvas, 0, 0, previewWidth, previewHeight);
    const imgData = ctx.getImageData(0, 0, previewWidth, previewHeight);
    const result = separateRgbaToCmykBuffer(
      imgData.data,
      previewWidth,
      previewHeight,
      separation,
      true
    );
    previewCanvas.width = 0;
    previewCanvas.height = 0;
    return { result, previewWidth, previewHeight };
  }

  /**
   * Phase 6.2: Export true 4-channel CMYK Baseline TIFF 6.0 (.tif) with GCR/UCR + TAC control.
   */
  public static async exportCmykTiff(
    layerItems: LayerCanvasItem[],
    width: number,
    height: number,
    bgColor: string | null = '#FFFFFF',
    options: {
      separation?: Partial<CmykSeparationOptions>;
      dpi?: number;
      compression?: 'packbits' | 'none';
      iccProfile?: Uint8Array | null;
    } = {}
  ): Promise<{ blob: Blob; stats: CmykTacStats }> {
    assertSafeCanvasSize(width, height);
    layerItems = await readyFilterMaskItems(layerItems, width, height);
    const compositeCanvas = this.compositeLayers(layerItems, width, height, bgColor || '#FFFFFF');
    const ctx = compositeCanvas.getContext('2d', { willReadFrequently: true })!;
    const imgData = ctx.getImageData(0, 0, width, height);
    const separated = separateRgbaToCmykBuffer(
      imgData.data,
      width,
      height,
      options.separation,
      false
    );
    const tiffBytes = encodeCmykTiff(separated.cmyk, width, height, {
      dpi: options.dpi ?? 300,
      compression: options.compression ?? 'packbits',
      iccProfile: options.iccProfile ?? null,
    });
    return {
      blob: new Blob([tiffBytes.buffer as ArrayBuffer], { type: 'image/tiff' }),
      stats: separated.stats,
    };
  }

  /**
   * Phase 6.2: Export true 4-channel CMYK Adobe Photoshop PSD (.psd, ColorMode=4)
   * preserving exact GCR/UCR separation, TAC clamping, and raster layers.
   */
  public static async exportCmykPsd(
    layerItems: LayerCanvasItem[],
    width: number,
    height: number,
    bgColor: string | null = '#FFFFFF',
    options: {
      separation?: Partial<CmykSeparationOptions>;
      dpi?: number;
      compression?: 'rle' | 'raw';
      iccProfile?: Uint8Array | null;
      includeLayers?: boolean;
    } = {}
  ): Promise<{ blob: Blob; stats: CmykTacStats }> {
    assertSafeCanvasSize(width, height);
    layerItems = await readyFilterMaskItems(excludeReferenceOnly3DItems(layerItems), width, height);
    const compositeCanvas = this.compositeLayers(layerItems, width, height, bgColor || '#FFFFFF');
    const compCtx = compositeCanvas.getContext('2d', { willReadFrequently: true })!;
    const compData = compCtx.getImageData(0, 0, width, height);
    const separatedComposite = separateRgbaToCmykBuffer(
      compData.data,
      width,
      height,
      options.separation,
      false
    );

    const psdLayers: CmykPsdLayerInput[] = [];
    if (options.includeLayers !== false) {
      for (const item of layerItems) {
        if (item.layer.layerType === 'group' || isAdjustmentItem(item) || !item.canvas) continue;
        const lCanvas = document.createElement('canvas');
        lCanvas.width = width;
        lCanvas.height = height;
        const lCtx = lCanvas.getContext('2d', { willReadFrequently: true })!;
        lCtx.drawImage(item.canvas, 0, 0, width, height);
        const lData = lCtx.getImageData(0, 0, width, height).data;
        const sepLayer = separateRgbaToCmykBuffer(lData, width, height, options.separation, false);
        const alpha = new Uint8Array(width * height);
        for (let i = 0; i < alpha.length; i++) alpha[i] = lData[i * 4 + 3];
        psdLayers.push({
          name: item.layer.name || 'Layer',
          cmyk: sepLayer.cmyk,
          alpha,
          width,
          height,
          opacity: item.layer.opacity,
          visible: item.layer.isVisible,
          blendModeKey: this.mapToPsdBlendModeKey(item.layer.blendMode),
        });
        lCanvas.width = 0;
        lCanvas.height = 0;
      }
    }

    const psdBytes = encodeCmykPsd(separatedComposite.cmyk, width, height, {
      dpi: options.dpi ?? 300,
      compression: options.compression ?? 'rle',
      iccProfile: options.iccProfile ?? null,
      layers: psdLayers,
    });
    return {
      blob: new Blob([psdBytes.buffer as ArrayBuffer], { type: 'image/vnd.adobe.photoshop' }),
      stats: separatedComposite.stats,
    };
  }

  private static mapToPsdBlendModeKey(mode: BlendMode): string {
    const map: Record<string, string> = {
      normal: 'norm',
      multiply: 'mul ',
      screen: 'scrn',
      overlay: 'over',
      darken: 'dark',
      lighten: 'lite',
      'color-dodge': 'div ',
      'color-burn': 'idiv',
      'hard-light': 'hLit',
      'soft-light': 'sLit',
      difference: 'diff',
      exclusion: 'smud',
      hue: 'hue ',
      saturation: 'sat ',
      color: 'colr',
      luminosity: 'lum ',
    };
    return map[mode] || 'norm';
  }

}

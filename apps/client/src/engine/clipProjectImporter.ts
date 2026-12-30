import {
  clampDpi, normalizeAudioTrackMeta, normalizeCameraMeta, SqliteReader, tidyLayerModels,
  type BlendMode, type LayerMeta, type LayerModel, type SqliteRow, type VectorStroke,
} from '@atelier/shared';
import { externalIdFromSqliteValue, parseClipContainer, readClipExternalChunk } from './clipContainer';
import {
  createSolidColorTiles, parseClipOffscreenAttribute,
  type ClipDecodeTileOptions, type ClipOffscreenAttribute,
} from './clipTileDecoder';
import {
  decodeClipTimelines, normalizeClipUuidHex,
  type ClipAnimationTrackSchedule, type ClipAudioTrackInfo, type ClipCameraTrackData,
  type ClipSkippedTrackItem, type ClipTimelineDecodeOptions, type ClipTimelineInfo,
} from './clipTimelineDecoder';
import { decodeClipVectorLayer } from './clipVectorDecoder';
import { clampImportedCanvasDimensions } from './kraDecoder';
import { LUMINA_APP_VERSION, LUMINA_SCHEMA_VERSION, type UnpackedLuminaProject } from './LuminaProjectEngine';
import { projectIoWorkerClient } from './projectIoWorkerClient';
import type { Translations } from '../locales/types';

export type ClipImportOptions = ClipTimelineDecodeOptions;

export type ClipImportSummaryItem =
  | ClipSkippedTrackItem
  | { code: 'extra_timelines'; count: number; selectedName?: string; names?: string[] }
  | { code: 'layer_3d_missing_cache'; layerName: string }
  | { code: 'layer_3d_unreadable_cache'; layerName: string }
  | { code: 'layer_cache_unreadable'; layerName: string }
  | { code: 'layer_vector_unparsed_no_cache'; layerName: string };

/** A video the .clip only links to: where it is and where it shows */
export interface ClipLinkedVideo {
  trackName: string;
  fileName: string;
  /** As recorded: `.:name` is relative to the .clip */
  path: string;
  /** The audio track made for it: marks the place in the layer list */
  assetId: string;
  /** Top left, top right and bottom left corner on the canvas; missing = fitted inside it */
  corners?: Array<[number, number]>;
  startFrame: number;
  endFrame: number;
  fps: number;
  opacity: number;
  visible: boolean;
}

export interface ClipImportSummary {
  linkedVideos?: ClipLinkedVideo[];
  /** 3D layer names converted to raster from stored mipmaps */
  converted3d: string[];
  /** Non-3D special layers (e.g. vector/text/frame/gradient/tone) rasterized from render cache */
  rasterizedFallback: string[];
  skipped: ClipImportSummaryItem[];
  timelines?: ClipTimelineInfo[];
  selectedTimelineIndex?: number;
  importedCameraTracks?: string[];
  /** Cels no exposure uses, kept in a hidden folder: 'folder: cel, cel' */
  unusedCels?: string[];
  audioTracks?: ClipAudioTrackInfo[];
}

export type ClipImportSummaryLabels = Pick<Translations['navbar'],
  | 'clipConverted3d' | 'clipRasterizedFallback' | 'clipSkippedItems' | 'clipImportedCameraTracks' | 'clipUnusedCels'
  | 'clipSummaryTrack3d' | 'clipSummaryTrackAudioExternal' | 'clipSummaryAudioFrameRange'
  | 'clipSummaryTrackCamera' | 'clipSummaryTrackOtherAnimation'
  | 'clipSummaryExtraTimelines' | 'clipSummarySelectedTimeline' | 'clipSummaryOtherTimelineNames'
  | 'clipSummaryLayerUnreadableCache' | 'clipSummaryLayer3dMissingCache' | 'clipSummaryLayer3dUnreadableCache' | 'clipSummaryLayerVectorUnparsedNoCache'
>;

function fillSummaryLabel(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (token, key: string) => key in values ? String(values[key]) : token);
}

export function formatClipImportSummaryItem(item: ClipImportSummaryItem, labels: ClipImportSummaryLabels): string {
  switch (item.code) {
    case 'track_3d':
      return fillSummaryLabel(labels.clipSummaryTrack3d, { count: item.count });
    case 'track_audio_external': {
      const range = item.startFrame !== undefined && item.endFrame !== undefined
        ? fillSummaryLabel(labels.clipSummaryAudioFrameRange, { start: item.startFrame, end: item.endFrame }) : '';
      const details = [item.names?.join(', '), range].filter(Boolean).join(' · ');
      return fillSummaryLabel(labels.clipSummaryTrackAudioExternal, {
        count: item.count, details: details ? ` (${details})` : '',
      });
    }
    case 'track_camera':
      return fillSummaryLabel(labels.clipSummaryTrackCamera, { count: item.count });
    case 'track_other_animation':
      return fillSummaryLabel(labels.clipSummaryTrackOtherAnimation, { count: item.count });
    case 'extra_timelines': {
      const selected = item.selectedName
        ? fillSummaryLabel(labels.clipSummarySelectedTimeline, { name: item.selectedName }) : '';
      const names = item.names?.length
        ? fillSummaryLabel(labels.clipSummaryOtherTimelineNames, { names: item.names.join(', ') }) : '';
      return fillSummaryLabel(labels.clipSummaryExtraTimelines, { count: item.count, selected, names });
    }
    case 'layer_3d_missing_cache':
      return fillSummaryLabel(labels.clipSummaryLayer3dMissingCache, { name: item.layerName });
    case 'layer_3d_unreadable_cache':
      return fillSummaryLabel(labels.clipSummaryLayer3dUnreadableCache, { name: item.layerName });
    case 'layer_cache_unreadable':
      return fillSummaryLabel(labels.clipSummaryLayerUnreadableCache, { name: item.layerName });
    case 'layer_vector_unparsed_no_cache':
      return fillSummaryLabel(labels.clipSummaryLayerVectorUnparsedNoCache, { name: item.layerName });
  }
}

export function formatClipImportSummaryLines(
  summary: ClipImportSummary, labels: ClipImportSummaryLabels, maxItemsPerSection = 8,
): string[] {
  const sections = [
    [labels.clipConverted3d, summary.converted3d],
    [labels.clipRasterizedFallback, summary.rasterizedFallback],
    [labels.clipImportedCameraTracks, summary.importedCameraTracks ?? []],
    [labels.clipUnusedCels, summary.unusedCels ?? []],
    [labels.clipSkippedItems, summary.skipped],
  ] as const;
  const limit = Math.max(0, Math.floor(maxItemsPerSection));
  const lines: string[] = [];
  for (const [title, items] of sections) {
    if (!items.length) continue;
    lines.push(title, ...items.slice(0, limit).map(item =>
      `・${typeof item === 'string' ? item : formatClipImportSummaryItem(item, labels)}`));
    const remaining = items.length - limit;
    if (remaining > 0) lines.push(`… (+${remaining})`);
  }
  return lines;
}

/** The summary without the linked videos, which are asked about one by one */
export function clipSummaryWithoutVideos(summary: ClipImportSummary): ClipImportSummary {
  const videos = summary.linkedVideos ?? [];
  const names = new Set(videos.map((v) => v.trackName));
  return videos.length ? { ...summary, skipped: summary.skipped.flatMap<ClipImportSummaryItem>((item) => item.code !== 'track_audio_external' ? [item]
    : item.count > videos.length ? [{ ...item, count: item.count - videos.length, names: item.names?.filter((n) => !names.has(n)) }] : []) } : summary;
}

/** External paths are UTF-16BE with every byte flipped by 0xAA */
export function readClipExternalPath(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (!(value instanceof Uint8Array) || value.length < 2) return '';
  return new TextDecoder('utf-16be').decode(value.map((b) => b ^ 0xaa)).replace(/\0+$/, '').trim();
}

/** Corners of a placed picture on the canvas: four points at byte 120, in the order TL, TR, BL, BR */
export function readClipPlacedCorners(value: unknown): Array<[number, number]> | undefined {
  if (!(value instanceof Uint8Array) || value.length < 184) return undefined;
  const view = new DataView(value.buffer, value.byteOffset, value.byteLength);
  if (view.getInt32(0) !== 120) return undefined;
  const at = (i: number): [number, number] => [view.getFloat64(120 + i * 16), view.getFloat64(128 + i * 16)];
  const [tl, tr, bl] = [at(0), at(1), at(2)];
  const area = Math.abs((tr[0] - tl[0]) * (bl[1] - tl[1]) - (tr[1] - tl[1]) * (bl[0] - tl[0]));
  return [tl, tr, bl].flat().every((n) => Math.abs(n) < 1e6) && area > 1 ? [tl, tr, bl] : undefined;
}

const CLIP_SUMMARY_NOTE_PREFIX = '__clip_item__:';

export function encodeClipSummaryItemForNote(item: ClipImportSummaryItem): string {
  return CLIP_SUMMARY_NOTE_PREFIX + JSON.stringify(item);
}

export function decodeClipSummaryItemFromNote(raw: string): ClipImportSummaryItem | null {
  if (!raw.startsWith(CLIP_SUMMARY_NOTE_PREFIX)) return null;
  try {
    const value: unknown = JSON.parse(raw.slice(CLIP_SUMMARY_NOTE_PREFIX.length));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const item = value as Record<string, unknown>;
    const { code, count, layerName, names, startFrame, endFrame, selectedName } = item;
    if (code === 'layer_3d_missing_cache' || code === 'layer_3d_unreadable_cache'
      || code === 'layer_cache_unreadable' || code === 'layer_vector_unparsed_no_cache') {
      return typeof layerName === 'string' ? { code, layerName } : null;
    }
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1) return null;
    if (code === 'track_3d' || code === 'track_camera' || code === 'track_other_animation') return { code, count };
    if (names !== undefined && (!Array.isArray(names) || names.some(name => typeof name !== 'string'))) return null;
    if (code === 'extra_timelines') {
      if (selectedName !== undefined && typeof selectedName !== 'string') return null;
      return { code, count, ...(selectedName !== undefined && { selectedName }), ...(names && { names }) };
    }
    if (code === 'track_audio_external') {
      if (startFrame !== undefined && (typeof startFrame !== 'number' || !Number.isSafeInteger(startFrame) || startFrame < 0)) return null;
      if (endFrame !== undefined && (typeof endFrame !== 'number' || !Number.isSafeInteger(endFrame) || endFrame < (startFrame ?? 0))) return null;
      return {
        code, count, ...(names && { names }), ...(startFrame !== undefined && { startFrame }), ...(endFrame !== undefined && { endFrame }),
      };
    }
  } catch {
    return null;
  }
  return null;
}

const CLIP_BLEND_MODES: ReadonlyMap<number, BlendMode> = new Map([
  [0, 'normal'], [1, 'darken'], [2, 'multiply'], [3, 'color_burn'],
  [4, 'color_burn'], [5, 'color_burn'], [6, 'lighten'], [7, 'screen'],
  [8, 'color_dodge'], [9, 'color_dodge'], [10, 'add'], [11, 'add'],
  [12, 'overlay'], [13, 'soft_light'], [14, 'hard_light'], [15, 'difference'],
  [16, 'hard_light'], [17, 'hard_light'], [18, 'hard_light'], [19, 'hard_light'],
  [20, 'exclusion'], [21, 'darken'], [22, 'lighten'], [23, 'color_dodge'],
  [24, 'hue'], [25, 'saturation'], [26, 'color'], [27, 'luminosity'], [30, 'normal'],
]);

export function mapClipCompositeToBlendMode(raw: unknown): BlendMode {
  return typeof raw === 'number' || typeof raw === 'string'
    ? CLIP_BLEND_MODES.get(Number(raw)) ?? 'normal'
    : 'normal';
}

export function clipChannel32ToByte(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? (val >>> 24) & 0xff : null;
}

export function clipRgb32ToHex(rVal: unknown, gVal: unknown, bVal: unknown): string | null {
  const r = clipChannel32ToByte(rVal);
  const g = clipChannel32ToByte(gVal);
  const b = clipChannel32ToByte(bVal);
  if (r === null || g === null || b === null) return null;
  return `#${[r, g, b].map(channel => channel.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

function canvasDimensionToPx(value: number, unit: number, dpi: number): number {
  switch (unit) {
    case 1: return Math.round((value / 2.54) * dpi);
    case 2: return Math.round((value / 25.4) * dpi);
    case 3: return Math.round(value * dpi);
    case 5: return Math.round((value / 72) * dpi);
    default: return value;
  }
}

function readClipLayerMeta(row: SqliteRow): LayerMeta {
  const meta: LayerMeta = {};
  if (Number(row.LayerUsePaletteColor) === 1) {
    const paletteColor = clipRgb32ToHex(row.LayerPaletteRed, row.LayerPaletteGreen, row.LayerPaletteBlue);
    if (paletteColor) meta.paletteColor = paletteColor;
  }
  if (Number(row.DrawColorEnable) === 1 && Number(row.LayerType) !== 1584) {
    const mainColor = clipRgb32ToHex(row.DrawColorMainRed, row.DrawColorMainGreen, row.DrawColorMainBlue);
    const subColor = clipRgb32ToHex(row.DrawColorSubRed, row.DrawColorSubGreen, row.DrawColorSubBlue);
    if (mainColor) meta.layerColor = { enabled: true, mainColor, ...(subColor ? { subColor } : {}) };
  }
  return meta;
}

interface ClipOffscreenCache {
  attr: ClipOffscreenAttribute;
  blockData: Uint8Array;
  sourceScaleX: number;
  sourceScaleY: number;
}

interface ClipLayerCache {
  cache: ClipOffscreenCache;
  offsetX: number;
  offsetY: number;
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

async function readClipPreview(db: SqliteReader): Promise<string | null> {
  const bytes = db.readTable('CanvasPreview', 1)[0]?.ImageData;
  if (!(bytes instanceof Uint8Array) || !PNG_SIGNATURE.every((byte, index) => byte === bytes[index])) return null;

  if (typeof document === 'undefined') {
    const parts: string[] = [];
    // Each chunk except the last ends on a base64 group boundary.
    const chunkSize = 24 * 1024;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      parts.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))));
    }
    return `data:image/png;base64,${parts.join('')}`;
  }

  try {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: 'image/png' }));
    try {
      const scale = Math.min(1, 512 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/png');
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
}

export async function unpackClipProject(
  data: Blob | ArrayBuffer | Uint8Array,
  fileName?: string,
  signal?: AbortSignal,
  options?: ClipImportOptions,
): Promise<UnpackedLuminaProject> {
  signal?.throwIfAborted();
  const bytes = data instanceof Uint8Array
    ? data
    : new Uint8Array(data instanceof ArrayBuffer ? data : await data.arrayBuffer());
  signal?.throwIfAborted();
  const container = parseClipContainer(bytes);
  const db = new SqliteReader(container.sqliteSlice);
  const canvasRow = db.readTable('Canvas', 1)[0];
  if (!canvasRow) throw new Error('此 .clip 檔案缺少畫布資料。');

  const dpi = clampDpi(Number(canvasRow.CanvasResolution) || 300);
  const canvasUnit = Number(canvasRow.CanvasUnit ?? 0);
  const rawW = canvasDimensionToPx(Number(canvasRow.CanvasWidth), canvasUnit, dpi);
  const rawH = canvasDimensionToPx(Number(canvasRow.CanvasHeight), canvasUnit, dpi);
  const { width, height, scale } = clampImportedCanvasDimensions(rawW, rawH);
  const sourceWidth = rawW > 0 && Number.isFinite(rawW) ? rawW : width / scale;
  const sourceHeight = rawH > 0 && Number.isFinite(rawH) ? rawH : height / scale;
  const rootFolderId = Number(canvasRow.CanvasRootFolder);
  const timeline = await decodeClipTimelines(db, container, options, { pivotX: width / (2 * scale), pivotY: height / (2 * scale) });
  signal?.throwIfAborted();

  const summary: ClipImportSummary = { converted3d: [], rasterizedFallback: [], skipped: [...timeline.skippedTracks] };
  if (timeline.hasTimeline) {
    summary.timelines = timeline.timelines;
    summary.selectedTimelineIndex = timeline.selectedTimelineIndex;
  }
  if (timeline.extraTimelineCount > 0) {
    summary.skipped.push({
      code: 'extra_timelines', count: timeline.extraTimelineCount, selectedName: timeline.name || undefined,
      names: timeline.timelines.filter(info => info.index !== timeline.selectedTimelineIndex && info.name).map(info => info.name),
    });
  }
  if (timeline.audioTracks.length > 0) summary.audioTracks = timeline.audioTracks;
  const audioTracksByLayerUuid = new Map<string, ClipAudioTrackInfo>();
  for (const audio of timeline.audioTracks) {
    if (audio.layerUuidHex) audioTracksByLayerUuid.set(audio.layerUuidHex, audio);
  }

  const indexByMainId = (table: string): Map<number, SqliteRow> => new Map(
    db.readTable(table, Number.MAX_SAFE_INTEGER).map(row => [Number(row.MainId), row]),
  );
  const layerByMainId = indexByMainId('Layer');
  for (const row of layerByMainId.values()) {
    const uuid = audioTracksByLayerUuid.size ? normalizeClipUuidHex(row.LayerUuid) : null;
    const audio = uuid ? audioTracksByLayerUuid.get(uuid) : undefined;
    const layerName = typeof row.LayerName === 'string' ? row.LayerName.trim() : '';
    if (!audio || audio.fileName || audio.name !== 'Audio' || !layerName) continue;
    // The track itself has no name: its layer says which clip to look for
    audio.name = layerName;
    summary.skipped = summary.skipped.map(item => item.code === 'track_audio_external'
      ? { ...item, names: [...new Set(timeline.audioTracks.map(track => track.fileName ?? track.name))] } : item);
  }
  const canvasItemByUuid = new Map([...indexByMainId('CanvasItem').values()].map(row => [normalizeClipUuidHex(row.ItemUuid), row]));
  const mipmapByMainId = indexByMainId('Mipmap');
  const mipmapInfoByMainId = indexByMainId('MipmapInfo');
  const offscreenByMainId = indexByMainId('Offscreen');
  const vectorListByMainId = indexByMainId('VectorObjectList');
  const brushStyleByMainId = indexByMainId('BrushStyle');
  const brushStyleProtected = Number(canvasRow.BrushStyleReadProtect070 ?? 0) > 0;
  const rulerVectorIds = new Set<number>();
  const layerIds3D = new Set<number>();
  for (const table of ['Manager3DOd', 'DessinDollInfo']) {
    for (const row of db.readTable(table, Number.MAX_SAFE_INTEGER)) {
      const id = Number(row.LayerId);
      if (id > 0) layerIds3D.add(id);
    }
  }
  for (const [id, row] of layerByMainId) {
    if (Number(row.Manager3DOd) > 0 || Number(row.HasNewDessindoll) > 0) layerIds3D.add(id);
    const rulerVectorId = Number(row.RulerVectorIndex);
    if (rulerVectorId > 0) rulerVectorIds.add(rulerVectorId);
  }
  const vectorListByLayerId = new Map<number, SqliteRow>();
  for (const [id, row] of vectorListByMainId) {
    if (rulerVectorIds.has(id)) continue;
    const layerId = Number(row.LayerId);
    if (layerId > 0 && !vectorListByLayerId.has(layerId)) vectorListByLayerId.set(layerId, row);
  }

  function readOffscreen(id: number, sourceScale?: number): ClipOffscreenCache | null {
    const offscreen = offscreenByMainId.get(id);
    if (!(offscreen?.Attribute instanceof Uint8Array)) return null;
    const blockData = readClipExternalChunk(container, externalIdFromSqliteValue(offscreen.BlockData));
    if (!blockData?.byteLength) return null;
    const attr = parseClipOffscreenAttribute(offscreen.Attribute);
    if (!attr) return null;
    return {
      attr, blockData,
      sourceScaleX: sourceScale ?? sourceWidth / attr.width,
      sourceScaleY: sourceScale ?? sourceHeight / attr.height,
    };
  }

  function resolveOffscreenForMipmap(mipmapId: number, timelineOriginal = false): ClipOffscreenCache | null {
    const visited = new Set<number>();
    let infoId = Number(mipmapByMainId.get(mipmapId)?.BaseMipmapInfo);
    let bestScale = -Infinity;
    let bestCache: ClipOffscreenCache | null = null;
    while (infoId > 0 && !visited.has(infoId)) {
      visited.add(infoId);
      const info = mipmapInfoByMainId.get(infoId);
      if (!info) break;
      infoId = Number(info.NextIndex);
      const currentScale = Number(info.ThisScale);
      if (!Number.isFinite(currentScale) || currentScale <= 0) continue;
      const preferred = Math.round(currentScale) === 100;
      if (!preferred && !(currentScale > bestScale)) continue;
      // Original timeline buffers can be padded beyond the canvas at every mipmap level.
      const sourceScale = preferred ? 1 : timelineOriginal ? 100 / currentScale : undefined;
      const cache = readOffscreen(Number(info.Offscreen), sourceScale);
      if (!cache) continue;
      if (preferred) return cache;
      bestCache = cache;
      bestScale = currentScale;
    }
    return bestCache;
  }

  function listChildLayerRows(folderRow: SqliteRow): SqliteRow[] {
    const children: SqliteRow[] = [];
    const visited = new Set<number>();
    let childId = Number(folderRow.LayerFirstChildIndex);
    while (childId > 0 && !visited.has(childId)) {
      visited.add(childId);
      const child = layerByMainId.get(childId);
      if (!child) break;
      children.push(child);
      childId = Number(child.LayerNextIndex);
    }
    return children;
  }

  const now = Date.now();
  const canvasId = `clip_${now}`;
  const title = (fileName?.split(/[/\\]/).pop()?.replace(/\.clip$/i, '').trim() || '匯入的 CLIP').slice(0, 64);
  const layers: LayerModel[] = [];
  const layerTileProviders: NonNullable<UnpackedLuminaProject['layerTileProviders']> = Object.create(null);
  const vectorStrokes: Record<string, VectorStroke[]> = {};
  const visitedLayers = new Set<number>([rootFolderId]);
  const importedCameras = new Set<ClipCameraTrackData>();
  const importedAudio = new Set<ClipAudioTrackInfo>();
  let bgColor = '#FFFFFF';
  let nextLayerId = 0;

  function makeLayer(name: string, parentId: string | null, layerType: LayerModel['layerType']): LayerModel {
    return {
      id: `${canvasId}_${++nextLayerId}`, canvasId, parentId, name, layerType,
      blendMode: 'normal', opacity: 1, isVisible: true, isLocked: false, alphaLocked: false, clipToBelow: false,
      ownerId: 'local-artist', ownerDisplayName: '本機畫師', aclMode: 'owner_only', isPublic: true,
      sortOrder: 0, createdAt: now, updatedAt: now,
    };
  }

  function appendLayer(layer: LayerModel): void {
    layer.sortOrder = (layers.length + 1) * 10;
    layers.push(layer);
  }

  function applyCameraTrack(meta: LayerMeta, camera: ClipCameraTrackData): void {
    meta.camera = normalizeCameraMeta({
      width: (camera.width ?? sourceWidth) * scale,
      height: (camera.height ?? sourceHeight) * scale,
      showSafeArea: true,
    }, width, height);
    meta.keyframes = camera.keyframes.map(key => ({
      ...key, x: key.x * scale, y: key.y * scale, pivotX: key.pivotX * scale, pivotY: key.pivotY * scale,
    }));
    importedCameras.add(camera);
  }

  function applyAudioTrack(meta: LayerMeta, audio: ClipAudioTrackInfo): void {
    meta.audio = normalizeAudioTrackMeta({
      // Without an id of its own the track could never be linked to a file again
      localAssetId: `aud_clip_${crypto.randomUUID()}`, fileName: audio.fileName || audio.name, durationSec: audio.durationSec,
      startFrame: audio.startFrame, endFrame: audio.endFrame, volume: audio.volume, muted: audio.muted,
    });
    importedAudio.add(audio);
  }

  function linkedVideoOf(row: SqliteRow, audio: ClipAudioTrackInfo, assetId: string): ClipLinkedVideo | undefined {
    const uuid = normalizeClipUuidHex(row.LinkLayerItemUUID);
    const item = uuid ? canvasItemByUuid.get(uuid) : undefined;
    const path = item?.ItemType === 'Movie' ? readClipExternalPath(item.ItemExternalFilePath) : '';
    if (!path) return undefined;
    return {
      path, assetId, trackName: audio.name, fileName: path.replace(/^\.:/, '').split(/[\\/]/).pop() || audio.name,
      corners: readClipPlacedCorners(row.ResizableImageInfo)?.map(([x, y]) => [x * scale, y * scale]),
      startFrame: audio.startFrame, endFrame: audio.endFrame, fps: timeline.fps,
      opacity: Math.max(0, Math.min(1, (Number(row.LayerOpacity ?? 256) || 0) / 256)),
      visible: (Number(row.LayerVisibility ?? 1) & 1) !== 0,
    };
  }

  function decodeCache(cache: ClipOffscreenCache, options: Partial<ClipDecodeTileOptions>) {
    return projectIoWorkerClient.decodeClipOffscreenTiles(cache.blockData, cache.attr, {
      canvasWidth: width, canvasHeight: height, scale,
      sourceScaleX: cache.sourceScaleX, sourceScaleY: cache.sourceScaleY,
      ...options,
    }, signal);
  }

  function appendMask(row: SqliteRow, ownerId: string): void {
    const mipmapId = Number(row.LayerLayerMaskMipmap);
    if (!(mipmapId > 0)) return;
    const cache = resolveOffscreenForMipmap(mipmapId);
    if (!cache) return;

    const mask = makeLayer('圖層蒙版', ownerId, 'mask');
    appendLayer(mask);
    layerTileProviders[mask.id] = () => decodeCache(cache, {
      isMask: true,
      maskDefaultColor: cache.attr.initColor.includes(0xff) ? 255 : 0,
      offsetX: (Number(row.LayerMaskOffsetX) || 0) + (Number(row.LayerMaskOffscrOffsetX) || 0),
      offsetY: (Number(row.LayerMaskOffsetY) || 0) + (Number(row.LayerMaskOffscrOffsetY) || 0),
    });
  }

  function registerLayerCaches(
    layer: LayerModel,
    sources: ClipLayerCache[],
    unreadableCode?: 'layer_cache_unreadable' | 'layer_3d_unreadable_cache',
  ): void {
    let reportedUnreadable = false;
    layerTileProviders[layer.id] = async () => {
      let readable = false;
      for (const { cache, offsetX, offsetY } of sources) {
        try {
          const tiles = await decodeCache(cache, { offsetX, offsetY, throwOnUnreadable: true });
          if (tiles.length) return tiles;
          readable = true;
        } catch (error) {
          signal?.throwIfAborted();
          if (error instanceof Error && error.name === 'AbortError') throw error;
        }
      }
      if (unreadableCode && !reportedUnreadable && (!readable || unreadableCode === 'layer_3d_unreadable_cache')) {
        summary.skipped.push({ code: unreadableCode, layerName: layer.name });
        reportedUnreadable = true;
      }
      return [];
    };
  }

  function appendCels(folder: LayerModel, childRows: SqliteRow[], schedule?: ClipAnimationTrackSchedule): number {
    if (!schedule?.placements.length) {
      for (const row of childRows) appendSourceLayer(row, folder.id, { hold: 1 });
      return Math.max(timeline.length, childRows.length, 1);
    }

    const childByName = new Map<string, SqliteRow>();
    for (const row of childRows) {
      if (typeof row.LayerName === 'string' && !childByName.has(row.LayerName)) childByName.set(row.LayerName, row);
    }

    const firstCelIdByName = new Map<string, string>();
    let prevEndFrame = 0;
    for (const placement of schedule.placements) {
      const { celName, startFrame, clipBreak } = placement;
      // A clip may reach past the end of the timeline, where it never shows: its last cel stops at that end
      if (celName === null && startFrame >= timeline.length) continue;
      const hold = Math.max(1, startFrame < timeline.length
        ? Math.min(placement.hold, timeline.length - startFrame) : placement.hold);
      const gapBefore = startFrame - prevEndFrame;
      prevEndFrame = startFrame + hold;
      const cel: NonNullable<LayerMeta['cel']> = { hold };
      if (gapBefore > 0) cel.gapBefore = gapBefore;
      if (clipBreak) cel.clipBreak = true;

      const firstCelId = celName === null ? undefined : firstCelIdByName.get(celName);
      if (!firstCelId && celName !== null) {
        const child = childByName.get(celName);
        const id = child && appendSourceLayer(child, folder.id, cel);
        if (id) {
          firstCelIdByName.set(celName, id);
          continue;
        }
      }

      const entry = makeLayer(firstCelId && celName !== null ? celName : '空白格', folder.id, 'group');
      entry.meta = { cel: { ...cel, ref: firstCelId ?? '' } };
      appendLayer(entry);
    }

    const unused = childRows.filter(row => !visitedLayers.has(Number(row.MainId)));
    if (unused.length) {
      // Drawn but not on the timeline: keep them, out of sight and out of the exposure
      const spare = makeLayer(`${folder.name}（未排入時間軸）`, folder.meta?.cel ? null : folder.parentId, 'group');
      spare.isVisible = false;
      for (const row of unused) appendSourceLayer(row, spare.id);
      appendLayer(spare);
      (summary.unusedCels ??= []).push(`${folder.name}：${unused.map(row => String(row.LayerName ?? '')).join('、')}`);
    }
    return Math.max(timeline.length, prevEndFrame, 1);
  }

  function appendSourceLayer(row: SqliteRow, parentId: string | null, cel?: LayerMeta['cel']): string | undefined {
    signal?.throwIfAborted();
    const mainId = Number(row.MainId);
    if (visitedLayers.has(mainId)) return undefined;
    visitedLayers.add(mainId);

    const folder = Number(row.LayerFolder ?? 0);
    const layerType = Number(row.LayerType ?? 0);
    const uuid = normalizeClipUuidHex(row.LayerUuid);
    const camera = uuid ? timeline.cameraTracksByLayerUuid.get(uuid) : undefined;
    const audio = uuid ? audioTracksByLayerUuid.get(uuid) : undefined;
    const name = (typeof row.LayerName === 'string' && row.LayerName.trim()) || '圖層';
    const layer = makeLayer(name, parentId, folder !== 0 || camera || audio ? 'group' : 'raster');
    const meta = readClipLayerMeta(row);
    if (cel) meta.cel = cel;
    if (camera) applyCameraTrack(meta, camera);
    if (audio) {
      layer.name = audio.name;
      applyAudioTrack(meta, audio);
      const video = linkedVideoOf(row, audio, meta.audio!.localAssetId);
      if (video) (summary.linkedVideos ??= []).push(video);
    }
    const lock = Number(row.LayerLock ?? 0);
    layer.blendMode = mapClipCompositeToBlendMode(row.LayerComposite);
    layer.opacity = Math.max(0, Math.min(1, (Number(row.LayerOpacity ?? 256) || 0) / 256));
    layer.isVisible = (Number(row.LayerVisibility ?? 1) & 1) !== 0;
    layer.clipToBelow = Number(row.LayerClip ?? 0) !== 0;
    layer.isLocked = (lock & 1) !== 0;
    layer.alphaLocked = (lock & 16) !== 0 || (folder === 0 && (Number(row.LayerMasking ?? 0) & 1) !== 0);

    if (folder !== 0) {
      const schedule = uuid ? timeline.tracksByLayerUuid.get(uuid) : undefined;
      const children = listChildLayerRows(row);
      // Bit 16 of LayerFolder only says the folder is collapsed in the layer list
      if (Number(row.AnimationFolder) > 0 || Boolean(schedule)) {
        if (cel) layer.meta = meta;
        meta.animation = { fps: timeline.fps, length: appendCels(layer, children, schedule) };
      } else {
        for (const child of children) appendSourceLayer(child, layer.id);
      }
    } else if (!camera && !audio && layerType === 1584) {
      const paper = clipRgb32ToHex(row.DrawColorMainRed, row.DrawColorMainGreen, row.DrawColorMainBlue) ?? '#FFFFFF';
      if (layer.isVisible) bgColor = paper;
      const rgb = Number.parseInt(paper.slice(1), 16);
      layerTileProviders[layer.id] = async () => {
        signal?.throwIfAborted();
        return createSolidColorTiles(width, height, rgb >>> 16, (rgb >>> 8) & 0xff, rgb & 0xff, 255);
      };
    } else if (!camera && !audio) {
      const renderMipmap = Number(row.LayerRenderMipmap);
      const originalMipmap = Number(row.TimeLineOriginalMipmap);
      const render = resolveOffscreenForMipmap(renderMipmap);
      const original = resolveOffscreenForMipmap(originalMipmap, true);
      const layerOffsetX = Number(row.LayerOffsetX) || 0;
      const layerOffsetY = Number(row.LayerOffsetY) || 0;
      const offsetX = layerOffsetX + (Number(row.LayerRenderOffscrOffsetX) || 0);
      const offsetY = layerOffsetY + (Number(row.LayerRenderOffscrOffsetY) || 0);
      const sources: ClipLayerCache[] = [];
      if (render) sources.push({ cache: render, offsetX, offsetY });
      // Some timeline layers reference external render chunks that were never saved.
      if (original) sources.push({
        cache: original,
        offsetX: layerOffsetX + (Number(row.TimeLineRenderOriginalOffsetX ?? row.LayerRenderOffscrOffsetX) || 0),
        offsetY: layerOffsetY + (Number(row.TimeLineRenderOriginalOffsetY ?? row.LayerRenderOffscrOffsetY) || 0),
      });
      if (layerIds3D.has(mainId)) {
        if (sources.length) {
          summary.converted3d.push(name);
          registerLayerCaches(layer, sources, 'layer_3d_unreadable_cache');
        } else {
          summary.skipped.push({ code: 'layer_3d_missing_cache', layerName: name });
        }
      } else {
        const vectorStrokeIndex = Number(row.VectorNormalStrokeIndex ?? 0);
        const vectorFillIndex = Number(row.VectorNormalFillIndex ?? 0);
        const vectorBalloonIndex = Number(row.VectorNormalBalloonIndex ?? 0);
        const hasUnsupportedLayerVectorFeature = vectorFillIndex > 0 || vectorBalloonIndex > 0;
        const fallbackVectorRow = !(vectorStrokeIndex > 0) && !(Number(row.RulerVectorIndex ?? 0) > 0)
          ? vectorListByLayerId.get(mainId)
          : undefined;
        const isVectorLayer = vectorStrokeIndex > 0 || hasUnsupportedLayerVectorFeature
          || Number(row.VectorNormalType ?? 0) > 0 || layerType === 2 || Boolean(fallbackVectorRow);
        if (isVectorLayer) {
          const vectorListRow = vectorStrokeIndex > 0 ? vectorListByMainId.get(vectorStrokeIndex) : fallbackVectorRow;
          const decoded = decodeClipVectorLayer(container, vectorListRow, {
            layerId: layer.id, scale, offsetX, offsetY, createdAt: now,
            brushStylesByMainId: brushStyleByMainId, brushStyleProtected, hasUnsupportedLayerVectorFeature,
          });
          if (decoded.ok) {
            layer.layerType = 'vector';
            vectorStrokes[layer.id] = decoded.strokes;
          } else if (sources.length) {
            summary.rasterizedFallback.push(name);
          } else {
            summary.skipped.push({ code: 'layer_vector_unparsed_no_cache', layerName: name });
          }
        } else if (sources.length && layerType !== 0 && layerType !== 1 && layerType !== 256) {
          summary.rasterizedFallback.push(name);
        }
        if (sources.length) {
          registerLayerCaches(layer, sources, layer.layerType === 'vector' ? undefined : 'layer_cache_unreadable');
        } else if (!isVectorLayer && (renderMipmap > 0 || originalMipmap > 0)) {
          summary.skipped.push({ code: 'layer_cache_unreadable', layerName: name });
        }
      }
    }

    if (Object.keys(meta).length > 0) layer.meta = meta;
    appendLayer(layer);
    if (!camera && !audio) appendMask(row, layer.id);
    return layer.id;
  }

  const rootFolder = layerByMainId.get(rootFolderId);
  if (rootFolder) {
    for (const row of listChildLayerRows(rootFolder)) appendSourceLayer(row, null);
  }
  for (const camera of timeline.cameraTracks) {
    if (importedCameras.has(camera)) continue;
    const layer = makeLayer(camera.name, null, 'group');
    layer.meta = {};
    applyCameraTrack(layer.meta, camera);
    appendLayer(layer);
  }
  if (importedCameras.size > 0) summary.importedCameraTracks = [...importedCameras].map(camera => camera.name);
  if (audioTracksByLayerUuid.size > importedAudio.size) {
    for (const row of layerByMainId.values()) {
      const uuid = normalizeClipUuidHex(row.LayerUuid);
      const audio = uuid ? audioTracksByLayerUuid.get(uuid) : undefined;
      if (!audio || importedAudio.has(audio)) continue;
      const layer = makeLayer(audio.name, null, 'group');
      layer.meta = {};
      applyAudioTrack(layer.meta, audio);
      appendLayer(layer);
    }
  }
  // Camera- and audio-only projects still need a track to supply the playback clock.
  if ((importedCameras.size || importedAudio.size) && !layers.some(layer => layer.meta?.animation)) {
    const timing = layers.find(layer => layer.meta?.camera || layer.meta?.audio)?.meta;
    if (timing) timing.animation = { fps: timeline.fps, length: timeline.length };
  }
  if (layers.length === 0) appendLayer(makeLayer('圖層 1', null, 'raster'));
  const tidied = tidyLayerModels(layers).layers;
  const previewDataUrl = await readClipPreview(db);
  signal?.throwIfAborted();

  return {
    meta: {
      schemaVersion: LUMINA_SCHEMA_VERSION,
      appVersion: LUMINA_APP_VERSION,
      format: 'lumina-drift-project',
      createdAt: now,
      updatedAt: now,
      canvas: { id: canvasId, title, width, height, bgColor, dpi },
      layerCount: tidied.length,
      checksum: '',
    },
    layers: tidied,
    layerPngDataUrls: {},
    layerTileProviders,
    vectorStrokes,
    previewDataUrl,
    filePath: undefined,
    clipImportSummary: summary,
  };
}

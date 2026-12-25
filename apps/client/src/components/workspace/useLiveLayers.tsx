/**
 * 第四批 即時圖層 in the workspace: the background host that bakes them, the layer menu entries,
 * the transform tool hook, and the array / fill dialogs.
 */
import React, { useEffect, useRef, useState, type RefObject } from 'react';
import {
  liveArrayOffsets,
  liveFileCorners,
  liveFileMatrix,
  liveSourceProblem,
  movedLiveLayer,
  normalizeLiveLayerMeta,
  placeLiveFile,
  type BlendMode,
  type LayerMeta,
  type LayerModel,
  type LayerPropsSnapshot,
  type LayerType,
  type LiveAffine,
  type LiveArray,
  type LiveFileParams,
  type LiveFillParams,
  type LiveLayerMeta,
  type LiveTransformStep,
  type TileCoord,
  type TileData,
} from '@atelier/shared';
import type { LayerManager } from '../../engine/LayerManager';
import type { ScopedUndoManager } from '../../engine/ScopedUndoManager';
import type { Translations } from '../../locales';
import { LiveLayerHost } from '../../engine/liveLayer/LiveLayerHost';
import { contentBounds, parseTileKey, tileKeyOf } from '../../engine/liveLayer/liveClone';
import { VideoStage } from '../../engine/video/VideoStage';
import { paintVideoPicture } from '../../engine/video/videoClip';
import { recallVideo } from '../../engine/video/videoFiles';
import { videoOf } from '../../engine/video/videoLayer';
import { decodeOriginal, originalKey, originals, readOriginal, takeOriginal } from '../../engine/liveLayer/fileSource';
import { appendStep, integerTranslation, isIdentityAffine, multiplyAffine, translation } from '../../engine/liveLayer/liveTransform';
import { resampleChoice } from '../../engine/resample';
import { defaultFillParams } from '../../engine/liveLayer/liveFill';
import {
  canFollowFiles, fileContentHash, LINKABLE_TYPES, pickLinkedImage, readLinkedFile, saveLinkHandle,
} from '../../engine/liveLayer/liveFileLinks';
import { generatePaperTexture } from '../../engine/paperTexture';
import { OfflineSessionStore } from '../../services/offlineStore';
import { LiveArrayDialog, LiveFillPanel } from '../LiveLayerPanels';
import { layerAttachments } from '../../services/layerAttachments';
import { atelierChoose, atelierConfirm } from '../atelierDialogStore';
import type { useLayerEditHistory } from './useLayerEditHistory';

export interface LiveMenuItem {
  id: string;
  label: string;
  disabledReason?: string | null;
  danger?: boolean;
  onClick: () => void;
}

interface Deps {
  canvasId: string | null;
  canvasWidth: number;
  canvasHeight: number;
  dpi?: number;
  layers: LayerModel[];
  layersRef: RefObject<LayerModel[]>;
  layerManagerRef: RefObject<LayerManager | null>;
  tileSize: () => number;
  scopedUndoRef: RefObject<ScopedUndoManager>;
  userId: () => string;
  t: Translations;
  warn: (message: string, ms?: number) => void;
  isEngineReady: boolean;
  isLoaded: () => boolean;
  isRoom: boolean;
  readOnly: boolean;
  canEditPixels: (layer: LayerModel) => boolean;
  canManageLayer: (layer: LayerModel) => boolean;
  isTransforming: (layerId: string) => boolean;
  onCreateLayer?: (
    name: string, blendMode?: BlendMode, layerType?: LayerType, aboveLayerId?: string | null, parentId?: string | null,
    extra?: { meta?: LayerMeta | null; select?: boolean },
  ) => Promise<LayerModel | null> | void;
  onUpdateLayerProps?: (layerId: string, props: Partial<LayerModel>) => void | Promise<void>;
  onSelectLayer?: (layerId: string) => void;
  asOneStep: ReturnType<typeof useLayerEditHistory>['asOneStep'];
  deleteLayer: (layerId: string) => Promise<boolean>;
  addMaskFromSelection: (layerId: string) => Promise<boolean>;
  hasSelection: () => boolean;
  commitTilePatch: (layerId: string, tiles: TileData[], isUndo: boolean, actionDesc: string) => void;
  waitForLayerItem: (layerId: string) => Promise<unknown>;
  requestRender: () => void;
  updateUndoRedoState: () => void;
  /** A new empty layer right above this one, undoable; null where it would become a cel of its own */
  addLayerAbove: (layer: LayerModel) => (() => Promise<unknown>) | null;
  /** Another picture of a video object is ready: show the frame again */
  onVideoPicture: () => void;
  /** Turns a video object into cels (it cannot be painted on as it is) */
  videoToCels: (layer: LayerModel) => Promise<boolean>;
  /** Menu entries of a video object besides moving it */
  videoMenu: (layer: LayerModel, blocked: string | null) => LiveMenuItem[];
}

type FileLive = Extract<LiveLayerMeta, { kind: 'file' }>;

/** 檔案物件 for the tools that change pixels or move layers */
export interface FileObjectOps {
  /** Its image's corners on the canvas (clockwise from the top left); null = not a file object */
  corners: (layer: LayerModel | null | undefined) => Array<{ x: number; y: number }> | null;
  /** Asks what to do instead of changing its pixels. 'raster' = it is an ordinary layer now */
  ask: (layer: LayerModel, why: 'paint' | 'edit') => Promise<'raster' | 'above' | null>;
  /** Its pixels were moved by `matrix` (null = changed in a way the file cannot follow): what goes into that undo step */
  follow: (layerId: string, matrix: LiveAffine | null) => { metaBefore: LayerMeta | null; metaAfter: LayerMeta } | null;
  /** Resolves once a live layer shows its recipe */
  drawn: (layerId: string) => Promise<void>;
  /** `release` runs in the moment the layer gets the pixels of its new recipe */
  hold: (layerId: string, release: () => void) => void;
  /** This user gave the layer this meta */
  claim: (layerId: string, meta: LayerMeta | null | undefined) => void;
}

export const liveOf = (layer: LayerModel | null | undefined): LiveLayerMeta | null =>
  layer && layer.layerType === 'raster' ? normalizeLiveLayerMeta(layer.meta?.live) : null;

/** A live layer whose pixels the recipe still drives */
export const isDrivenLiveLayer = (layer: LayerModel | null | undefined) => {
  const live = liveOf(layer);
  return Boolean(live && !live.detached);
};

const newBake = () => ({ rev: 0, fingerprint: '' });

const fileOf = (layer: LayerModel | null | undefined): FileLive | null => {
  const live = liveOf(layer);
  return live?.kind === 'file' && !live.detached ? live : null;
};

/** Another image in the same place: as wide on the canvas as the one before, round the same middle */
export function swapFile(old: LiveFileParams, next: Omit<LiveFileParams, 'placement'>): LiveFileParams {
  const s = old.width / next.width;
  const inner: LiveAffine = [s, 0, 0, s, old.width / 2 - next.width * s / 2, old.height / 2 - next.height * s / 2];
  return placeLiveFile({ ...next, resample: old.resample ?? next.resample, placement: old.placement }, multiplyAffine(liveFileMatrix(old), inner));
}

export function useLiveLayers(deps: Deps) {
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const hostRef = useRef<LiveLayerHost | null>(null);
  const [arrayDialog, setArrayDialog] = useState<{ layerId: string; initial: LiveArray; editing: boolean } | null>(null);
  const [fillEdit, setFillEdit] = useState<{ layerId: string; original: LayerMeta | null; created: boolean; value: LiveFillParams } | null>(null);
  const [fillBusy, setFillBusy] = useState<number | null>(null);
  const s = deps.t.liveLayers;
  const activeIdRef = useRef<string | null>(null);
  const stageRef = useRef<VideoStage | null>(null);
  const linkStamps = useRef(new Map<string, number>()).current;
  const warnedLinks = useRef(new Set<string>()).current;
  /** File objects whose original has not arrived from the room yet */
  const waiting = useRef(new Map<string, readonly string[]>()).current;
  const asking = useRef(false);
  const holds = useRef(new Map<string, () => void>()).current;
  const release = (layerId: string) => {
    const done = holds.get(layerId);
    holds.delete(layerId);
    done?.();
    if (done && videoOf(layerById(layerId))) depsRef.current.onVideoPicture(); // in the same moment
  };
  /** Recipes on their way into the layer list */
  const sent = useRef(new Map<string, string>()).current;
  const maxPixels = () => (depsRef.current.layerManagerRef.current?.deviceProfile.isConstrained ? 16_000_000 : 120_000_000);

  const isConstrained = () => Boolean(depsRef.current.layerManagerRef.current?.deviceProfile.isConstrained);
  /** The file of a video object: with the work, on this device, else the small copy. null = none of them */
  const readVideo = async (layer: LayerModel, params: LiveFileParams, ask = false): Promise<Blob | null> => {
    // Listed before reading: a piece that arrives meanwhile has to count
    const pieces = [...(params.parts ?? []), ...(params.preview ?? [])];
    if (pieces.length) waiting.set(layer.id, pieces);
    const whole = params.parts && await readOriginal(params);
    if (whole) {
      waiting.delete(layer.id);
      return whole;
    }
    const known = await recallVideo(params.contentHash, ask).catch(() => null);
    if (known && known !== 'permission') return known;
    if (params.preview) {
      const small = await readOriginal({ parts: params.preview, mime: 'video/mp4' });
      if (small) return small;
    }
    if (!depsRef.current.isRoom && !warnedLinks.has(layer.id)) {
      warnedLinks.add(layer.id);
      const { liveLayers: text } = depsRef.current.t;
      depsRef.current.warn((known === 'permission' ? text.videoNeedsPermission : text.videoMissing).replace('{name}', () => params.fileName), 4500);
    }
    return null;
  };

  // One host per canvas
  useEffect(() => {
    if (!deps.isEngineReady || !deps.canvasId) return;
    const canvasId = deps.canvasId;
    const stage = stageRef.current = new VideoStage({
      grid: () => {
        const d = depsRef.current;
        return d.canvasWidth > 0 && d.canvasHeight > 0 ? { width: d.canvasWidth, height: d.canvasHeight, tileSize: d.tileSize() } : null;
      },
      read: (layer, params) => readVideo(layer, params),
      onPicture: () => depsRef.current.onVideoPicture(),
      isHeld: (id) => holds.has(id),
      maxSide: () => (isConstrained() ? 1280 : 8192),
    });
    const manager = depsRef.current.layerManagerRef.current;
    if (manager) manager.pictureFor = (layer) => stage.picture(layer);
    const host = new LiveLayerHost({
      getLayers: () => depsRef.current.layersRef.current ?? [],
      getManager: () => depsRef.current.layerManagerRef.current,
      grid: () => {
        const d = depsRef.current;
        return d.canvasWidth > 0 && d.canvasHeight > 0 ? { width: d.canvasWidth, height: d.canvasHeight, tileSize: d.tileSize() } : null;
      },
      dpi: () => depsRef.current.dpi,
      isRoom: () => depsRef.current.isRoom,
      isReady: () => depsRef.current.isLoaded(),
      canBake: (layer) => !depsRef.current.readOnly && depsRef.current.canEditPixels(layer),
      isBusy: (id) => depsRef.current.isTransforming(id),
      commitTiles: (id, tiles, kind) => {
        const ll = depsRef.current.t.liveLayers;
        const label =
          kind === 'transform' ? ll.kindTransform
            : kind === 'fill' ? ll.kindFill
              : kind === 'file' ? ll.kindFile
                : ll.kindClone;
        depsRef.current.commitTilePatch(id, tiles, false, label);
      },
      updateMeta: (id, meta) => depsRef.current.onUpdateLayerProps?.(id, { meta }),
      requestRender: () => depsRef.current.requestRender(),
      onWrite: release,
      onDetached: (layer, reason) => {
        const d = depsRef.current;
        d.warn((reason === 'edited' ? d.t.liveLayers.detachedEdited : d.t.liveLayers.detachedSource).replace('{name}', () => layer.name), 5000);
      },
      paperTile: (kind) => {
        try {
          return Uint8Array.from(generatePaperTexture(kind as Parameters<typeof generatePaperTexture>[0]));
        } catch {
          return null;
        }
      },
      readOriginal: async (layer, live) => {
        const { video } = live.params;
        if (video) {
          const clip = await stage.open(layer);
          return clip && clip.picture(video.in, (picture) => {
            const canvas = document.createElement('canvas');
            const scale = isConstrained() ? Math.min(1, 1280 / Math.max(live.params.width, live.params.height)) : 1;
            paintVideoPicture(canvas, picture, Math.max(1, Math.round(live.params.width * scale)), Math.max(1, Math.round(live.params.height * scale)));
            return { canvas, scale: canvas.width / live.params.width };
          }).catch(() => null);
        }
        originals.maxPixels = maxPixels();
        if (live.params.parts) {
          const key = originalKey(live.params);
          const known = originals.get(key);
          if (known) return known;
          waiting.set(layer.id, live.params.parts); // before reading: a piece may arrive meanwhile
          const blob = await readOriginal(live.params);
          if (!blob) {
            // The room still has to send it; a work opened alone has lost it. The last picture stays
            if (!depsRef.current.isRoom && !warnedLinks.has(layer.id)) {
              warnedLinks.add(layer.id);
              depsRef.current.warn(depsRef.current.t.liveLayers.originalMissing.replace('{name}', () => live.params.fileName), 4500);
            }
            return null;
          }
          waiting.delete(layer.id);
          const decoded = await decodeOriginal(blob, maxPixels()).catch(() => null);
          if (decoded) originals.set(key, decoded);
          return decoded;
        }
        const projectFilePath = OfflineSessionStore.getCanvasFilePath(canvasId);
        const read = await readLinkedFile(canvasId, layer.id, false, {
          projectFilePath,
          relativePath: live.params.relativePath,
        });
        const d = depsRef.current;
        if (!read.ok) {
          // Keep the last picture; say why once per session
          if (read.reason !== 'unsupported' && !warnedLinks.has(layer.id)) {
            warnedLinks.add(layer.id);
            d.warn((read.reason === 'permission' ? d.t.liveLayers.fileNeedsPermission : d.t.liveLayers.fileMissing).replace('{name}', () => live.params.fileName), 4500);
          }
          return null;
        }
        linkStamps.set(layer.id, read.file.lastModified);
        const hash = await fileContentHash(read.file);
        const known = originals.get(hash);
        if (known && hash === live.params.contentHash) return known;
        const decoded = await decodeOriginal(read.file, maxPixels()).catch(() => null);
        if (!decoded) return null;
        originals.set(hash, decoded);
        if (hash !== live.params.contentHash) {
          const { width, height } = decoded;
          void d.onUpdateLayerProps?.(layer.id, { meta: { ...layer.meta, live: { ...live, params: { ...live.params, contentHash: hash, width, height } } } });
          if (live.params.contentHash) d.warn(d.t.liveLayers.fileUpdated.replace('{name}', () => live.params.fileName), 2500);
        }
        return decoded;
      },
      onBakeProgress: (_id, done, total) => setFillBusy(done >= total ? null : Math.round((done / total) * 100)),
    });
    hostRef.current = host;
    host.sync();
    stage.sync(depsRef.current.layersRef.current ?? []);
    const stopWaiting = layerAttachments.onArrival((hash) => {
      for (const [id, parts] of waiting) {
        if (!parts.includes(hash)) continue;
        stage.retry(id);
        host.refresh(id);
      }
    });
    return () => {
      stopWaiting();
      waiting.clear();
      originals.clear();
      host.dispose();
      stage.destroy();
      if (manager) manager.pictureFor = null;
      if (stageRef.current === stage) stageRef.current = null;
      if (hostRef.current === host) hostRef.current = null;
    };
  }, [deps.isEngineReady, deps.canvasId]);

  // New layers, edited recipes, deleted sources
  useEffect(() => {
    hostRef.current?.sync();
    stageRef.current?.sync(deps.layers);
  }, [deps.layers]);

  // Linked files: check the modification time when the window comes back, and every few seconds
  useEffect(() => {
    if (!deps.canvasId || !canFollowFiles()) return;
    const canvasId = deps.canvasId;
    let busy = false;
    const check = async () => {
      if (busy || document.hidden) return;
      busy = true;
      try {
        for (const layer of depsRef.current.layersRef.current ?? []) {
          const live = liveOf(layer);
          if (live?.kind !== 'file' || live.detached || live.params.parts || live.params.video || !linkStamps.has(layer.id)) continue;
          const read = await readLinkedFile(canvasId, layer.id, false);
          if (read.ok && read.file.lastModified !== linkStamps.get(layer.id)) {
            linkStamps.set(layer.id, read.file.lastModified);
            hostRef.current?.refresh(layer.id);
          }
        }
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(() => void check(), 2500);
    const onFocus = () => void check();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [deps.canvasId]);

  const layerById = (id: string) => (depsRef.current.layersRef.current ?? []).find((l) => l.id === id);

  const pushProps = (layerId: string, before: LayerPropsSnapshot, after: LayerPropsSnapshot, desc: string) => {
    depsRef.current.scopedUndoRef.current?.push({
      opId: `op_live_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, opType: 'LAYER_PROPS', userId: depsRef.current.userId(),
      layerId, beforeTiles: [], afterTiles: [], propsBefore: before, propsAfter: after, timestamp: Date.now(), desc,
    });
    depsRef.current.updateUndoRedoState();
  };

  const pushCreated = (model: LayerModel, desc: string) => {
    depsRef.current.scopedUndoRef.current?.push({
      opId: `op_live_new_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, opType: 'STROKE', userId: depsRef.current.userId(),
      layerId: model.id, beforeTiles: [], afterTiles: [], timestamp: Date.now(), desc, layerCreated: { model },
    });
    depsRef.current.updateUndoRedoState();
  };

  /** Writes a new recipe (undoable) */
  const setRecipe = async (layer: LayerModel, live: LiveLayerMeta, desc: string, undo = true) => {
    const before = layer.meta ?? null;
    const after: LayerMeta = { ...layer.meta, live: { ...live, bake: live.bake ?? newBake() } };
    sent.set(layer.id, JSON.stringify(live.params));
    await depsRef.current.onUpdateLayerProps?.(layer.id, { meta: after });
    if (undo) pushProps(layer.id, { meta: before }, { meta: after }, desc);
  };

  const problemText = (problem: ReturnType<typeof liveSourceProblem>) =>
    problem === 'cycle' ? s.problemCycle : problem === 'depth' ? s.problemDepth : problem ? s.problemSelf : null;

  const createLive = async (
    name: string, source: LayerModel | null, live: LiveLayerMeta, above: LayerModel | null, parentId: string | null, desc: string,
  ) => {
    const d = depsRef.current;
    const created = await d.onCreateLayer?.(name, source?.blendMode ?? 'normal', 'raster', above?.id ?? null, parentId, { meta: { live } });
    if (!created) return null;
    await d.waitForLayerItem(created.id);
    pushCreated(created, desc);
    return created;
  };

  /** Bounds of the source's pixels, for the array's default step */
  const sourceContentSize = async (sourceId: string) => {
    const lm = depsRef.current.layerManagerRef.current;
    const layer = layerById(sourceId);
    if (!lm || !layer) return null;
    const size = depsRef.current.tileSize();
    const grid = { width: depsRef.current.canvasWidth, height: depsRef.current.canvasHeight, tileSize: size };
    const coords: TileCoord[] = layer.layerType === 'group'
      ? (depsRef.current.layersRef.current ?? []).filter((l) => l.parentId === sourceId).flatMap((l) => lm.occupiedTiles(l.id) ?? [])
      : lm.occupiedTiles(sourceId) ?? [];
    if (!coords.length) return null;
    const uniq = [...new Map(coords.map((c) => [tileKeyOf(c.col, c.row), c])).values()].slice(0, 256);
    const pixels = layer.layerType === 'group'
      ? await lm.readGroupRegionsAsync(sourceId, uniq.map((c) => ({ x: c.col * size, y: c.row * size, w: Math.min(size, grid.width - c.col * size), h: Math.min(size, grid.height - c.row * size) })))
      : (await lm.readTilesAsync(sourceId, uniq)).map((t) => t.data as Uint8Array);
    return contentBounds(grid, uniq.map((c, i) => [tileKeyOf(c.col, c.row), pixels[i]] as [string, Uint8Array]));
  };

  const canSource = (layer: LayerModel) => layer.layerType !== 'adjustment' && layer.layerType !== 'mask';

  const createClone = async (source: LayerModel, array?: LiveArray) => {
    const d = depsRef.current;
    if (!canSource(source)) return d.warn(s.problemSourceType, 3000);
    const problem = liveSourceProblem([...(d.layersRef.current ?? []), { id: '__new__', parentId: source.parentId ?? null }], '__new__', source.id);
    if (problem) return d.warn(problemText(problem) ?? s.problemSelf, 3500);
    const live: LiveLayerMeta = {
      kind: 'clone', params: { sourceId: source.id, offset: { x: 0, y: 0 }, ...(array ? { array } : {}) }, bake: newBake(),
    };
    const name = array ? `${source.name}${s.cloneSuffix} ${array.cols}×${array.rows}` : `${source.name}${s.cloneSuffix}`;
    const created = await createLive(name, source, live, source, source.parentId ?? null, array ? s.kindArray : s.kindClone);
    if (created) d.onSelectLayer?.(created.id);
  };

  const openArrayDialog = async (layer: LayerModel) => {
    const live = liveOf(layer);
    if (live?.kind === 'clone' && live.params.array) {
      setArrayDialog({ layerId: layer.id, initial: live.params.array, editing: true });
      return;
    }
    const bounds = await sourceContentSize(layer.id);
    setArrayDialog({
      layerId: layer.id, editing: false,
      initial: { cols: 3, rows: 3, gapX: Math.max(1, (bounds?.w ?? 100) + 20), gapY: Math.max(1, (bounds?.h ?? 100) + 20) },
    });
  };

  const splitArray = async (layer: LayerModel, live: Extract<LiveLayerMeta, { kind: 'clone' }>) => {
    const d = depsRef.current;
    const offsets = liveArrayOffsets(live.params);
    const folder = await d.onCreateLayer?.(s.arrayFolder.replace('{name}', () => layer.name), 'normal', 'group', layer.id, layer.parentId ?? null, { select: false });
    if (!folder) return;
    let prev: string | null = null;
    for (let i = 0; i < offsets.length; i++) {
      const created: LayerModel | null | void = await d.onCreateLayer?.(`${layer.name} ${i + 1}`, layer.blendMode, 'raster', prev, folder.id, {
        select: false, meta: { live: { kind: 'clone', params: { sourceId: live.params.sourceId, offset: offsets[i] }, bake: newBake() } },
      });
      if (created) prev = created.id;
    }
    await d.deleteLayer(layer.id);
    d.onSelectLayer?.(folder.id);
  };

  /** 無損變形: the layer becomes a hidden 「（原圖）」 and a transform clone takes its place */
  const makeNonDestructive = async (layer: LayerModel) => {
    const d = depsRef.current;
    if (layer.layerType === 'group' || !canSource(layer)) return d.warn(s.problemSourceType, 3000);
    const undo = d.scopedUndoRef.current;
    const group = `live_transform_${Date.now()}`;
    undo?.beginGroup(group);
    try {
      const live: LiveLayerMeta = { kind: 'transform', params: { sourceId: layer.id, steps: [] }, bake: newBake() };
      const created = await createLive(layer.name, layer, live, layer, layer.parentId ?? null, s.kindTransform);
      if (!created) return;
      const props: Partial<LayerModel> = {};
      if (layer.opacity !== created.opacity) props.opacity = layer.opacity;
      if (layer.clipToBelow) props.clipToBelow = true;
      if (Object.keys(props).length) await d.onUpdateLayerProps?.(created.id, props);
      const before = { name: layer.name, isVisible: layer.isVisible };
      const after = { name: `${layer.name}${s.originalSuffix}`, isVisible: false };
      await d.onUpdateLayerProps?.(layer.id, after);
      pushProps(layer.id, before, after, s.kindTransform);
      d.onSelectLayer?.(created.id);
    } finally {
      undo?.endGroup();
      d.updateUndoRedoState();
    }
  };

  const detach = async (layer: LayerModel) => {
    const meta: LayerMeta = { ...layer.meta };
    delete meta.live;
    const before = layer.meta ?? null;
    hostRef.current?.flushAll();
    await depsRef.current.onUpdateLayerProps?.(layer.id, { meta });
    pushProps(layer.id, { meta: before }, { meta }, fileOf(layer) ? s.menuRasterize : s.menuDetach);
  };

  const askFile = async (layer: LayerModel, why: 'paint' | 'edit'): Promise<'raster' | 'above' | null> => {
    const d = depsRef.current;
    if (!fileOf(layer) || asking.current) return null;
    if (d.readOnly || !d.canManageLayer(layer)) {
      d.warn(s.paintBlockedFile, 3500);
      return null;
    }
    const addAbove = why === 'paint' ? d.addLayerAbove(layer) : null;
    asking.current = true;
    try {
      const isVideo = Boolean(videoOf(layer));
      const answer = await atelierChoose((isVideo ? s.videoAsk : s.fileAsk).replace('{name}', () => layer.name), {
        title: s.kindFile, confirmLabel: isVideo ? s.menuToCels : s.menuRasterize, ...(addAbove && { otherLabel: s.fileAskAbove }),
      });
      const now = layerById(layer.id);
      if (answer === 'confirm' && now && videoOf(now)) {
        await d.videoToCels(now);
        return null;
      }
      if (answer === 'confirm' && now && fileOf(now)) {
        await hostRef.current?.drawn(layer.id);
        await detach(layerById(layer.id) ?? now);
        for (let i = 0; i < 40 && fileOf(layerById(layer.id)); i++) await new Promise((resolve) => setTimeout(resolve, 16));
        return 'raster';
      }
      if (answer === 'other' && addAbove) {
        await addAbove();
        return 'above';
      }
      return null;
    } finally {
      asking.current = false;
    }
  };

  const followFile = (layerId: string, matrix: LiveAffine | null) => {
    const layer = layerById(layerId);
    const live = fileOf(layer);
    if (!layer || !live) return null;
    const metaBefore = layer.meta ?? null;
    const metaAfter: LayerMeta = { ...layer.meta };
    if (matrix) {
      // The pixels were moved just now: they are no longer what was drawn from the file
      const params = placeLiveFile({ ...live.params, resample: resampleChoice('transform') }, multiplyAffine(matrix, liveFileMatrix(live.params)));
      metaAfter.live = { ...movedLiveLayer(live, 0, 0), params } as FileLive;
    } else delete metaAfter.live;
    hostRef.current?.noteForeignEdit(layerId);
    void depsRef.current.onUpdateLayerProps?.(layerId, { meta: metaAfter });
    return { metaBefore, metaAfter };
  };

  const applyTransform = async (layer: LayerModel, live: Extract<LiveLayerMeta, { kind: 'transform' }>) => {
    await detach(layer);
    const source = layerById(live.params.sourceId);
    const others = (depsRef.current.layersRef.current ?? []).some((l) => l.id !== layer.id && liveOf(l) && (liveOf(l) as { params: { sourceId?: string } }).params.sourceId === source?.id);
    if (source && !others) await depsRef.current.deleteLayer(source.id);
  };

  const openFill = async (layer: LayerModel | null) => {
    const d = depsRef.current;
    if (layer) {
      const live = liveOf(layer);
      if (live?.kind === 'fill') setFillEdit({ layerId: layer.id, original: layer.meta ?? null, created: false, value: live.params });
      return;
    }
    const active = d.layersRef.current?.find((l) => l.id === activeIdRef.current) ?? null;
    const value: LiveFillParams = { generator: 'focusLines', seed: Math.floor(Math.random() * 0x7fffffff), color: '#000000', params: defaultFillParams('focusLines') };
    const live: LiveLayerMeta = { kind: 'fill', params: value, bake: newBake() };
    const created = await createLive(`${s.kindFill}：${s.generators.focusLines}`, null, live, active, active?.parentId ?? null, s.kindFill);
    if (!created) return;
    if (d.hasSelection() && await d.addMaskFromSelection(created.id)) d.warn(s.fillSelectionMask, 2500);
    d.onSelectLayer?.(created.id);
    setFillEdit({ layerId: created.id, original: created.meta ?? null, created: true, value });
  };

  const changeFill = (next: LiveFillParams) => {
    const edit = fillEdit;
    const layer = edit && layerById(edit.layerId);
    const live = liveOf(layer);
    if (!edit || !layer || live?.kind !== 'fill') return;
    const generatorChanged = live.params.generator !== next.generator;
    const meta: LayerMeta = { ...layer.meta, live: { ...live, params: next } };
    void depsRef.current.onUpdateLayerProps?.(layer.id, {
      meta,
      ...(generatorChanged ? { name: `${s.kindFill}：${s.generators[next.generator]}` } : {}),
    });
    setFillEdit({ ...edit, value: next });
  };

  const finishFill = (keep: boolean) => {
    const edit = fillEdit;
    setFillEdit(null);
    setFillBusy(null);
    if (!edit) return;
    const layer = layerById(edit.layerId);
    if (!layer) return;
    if (!keep) {
      if (edit.created) void depsRef.current.deleteLayer(layer.id);
      else void depsRef.current.onUpdateLayerProps?.(layer.id, { meta: edit.original });
      return;
    }
    if (!edit.created) pushProps(layer.id, { meta: edit.original }, { meta: layer.meta ?? null }, s.menuEditFill);
  };

  /** Asks for a picture; `replace` = the file object it is for, else a new one above the selected layer */
  const linkFile = async (replace: LayerModel | null, embed = false) => {
    const d = depsRef.current;
    const projectFilePath = d.canvasId ? OfflineSessionStore.getCanvasFilePath(d.canvasId) : null;
    const picked = await pickLinkedImage(projectFilePath);
    if (!picked || !d.canvasId) return;
    if (!LINKABLE_TYPES.includes(picked.file.type)) return d.warn(s.fileFormat, 3000);
    // This device cannot read the file again by itself: the original goes into the work
    const follows = Boolean(picked.handle || picked.relativePath);
    let params: Omit<LiveFileParams, 'placement'>;
    try {
      if (embed || !follows) {
        const taken = await takeOriginal(picked.file, picked.file.name, maxPixels());
        if (!taken) return d.warn(s.originalTooBig, 4500);
        params = taken.params;
      } else {
        const { width, height, canvas } = await decodeOriginal(picked.file, maxPixels());
        canvas.width = canvas.height = 0;
        params = {
          fileName: picked.file.name, contentHash: await fileContentHash(picked.file), width, height,
          ...(picked.relativePath ? { relativePath: picked.relativePath } : {}),
        };
      }
    } catch {
      return d.warn(s.fileFormat, 3000);
    }
    params.resample = resampleChoice('transform');
    const old = fileOf(replace);
    if (replace && old) {
      if (picked.handle && !embed) await saveLinkHandle(d.canvasId, replace.id, picked.handle);
      linkStamps.delete(replace.id);
      warnedLinks.delete(replace.id);
      await setRecipe(replace, { ...old, params: swapFile(old.params, params) }, embed ? s.menuReplaceFile : s.menuRelinkFile);
      hostRef.current?.refresh(replace.id);
      return;
    }
    const { width, height } = params;
    let scale = 1;
    if (width > d.canvasWidth * 2 || height > d.canvasHeight * 2) {
      if (await atelierConfirm(s.fileTooBig.replace('{w}', String(width)).replace('{h}', String(height)))) {
        scale = Math.min(d.canvasWidth / width, d.canvasHeight / height);
      }
    }
    const placement = { x: Math.round((d.canvasWidth - width * scale) / 2), y: Math.round((d.canvasHeight - height * scale) / 2), scale };
    const active = d.layersRef.current?.find((l) => l.id === activeIdRef.current) ?? null;
    const live: LiveLayerMeta = { kind: 'file', params: placeLiveFile({ ...params, placement }, liveFileMatrix({ placement })), bake: newBake() };
    const created = await d.onCreateLayer?.(params.fileName.replace(/\.[^.]+$/, ''), 'normal', 'raster', active?.id ?? null, active?.parentId ?? null, { meta: { live } });
    if (!created) return;
    fileObject.claim(created.id, created.meta);
    if (picked.handle) await saveLinkHandle(d.canvasId, created.id, picked.handle);
    await d.waitForLayerItem(created.id);
    pushCreated(created, s.kindFile);
    d.onSelectLayer?.(created.id);
    if (!follows) d.warn(s.fileUnsupported, 4000);
  };

  /** A linked file goes into the work, so it is there on every device */
  const embedFile = async (layer: LayerModel) => {
    const d = depsRef.current;
    const live = fileOf(layer);
    if (!d.canvasId || !live) return;
    const read = await readLinkedFile(d.canvasId, layer.id, true, {
      projectFilePath: OfflineSessionStore.getCanvasFilePath(d.canvasId), relativePath: live.params.relativePath,
    });
    if (!read.ok) return d.warn(s.fileMissing.replace('{name}', () => live.params.fileName), 4000);
    const taken = await takeOriginal(read.file, live.params.fileName, maxPixels()).catch(() => undefined);
    if (taken === undefined) return d.warn(s.fileFormat, 3000);
    if (!taken) return d.warn(s.originalTooBig, 4500);
    const { relativePath: _path, ...params } = live.params;
    await setRecipe(layer, { ...live, params: { ...params, ...taken.params } }, s.menuEmbedFile);
    d.warn(s.fileEmbedded, 2500);
  };

  /** One image pixel on one canvas pixel, upright, round the same middle */
  const resetFile = (layer: LayerModel, live: FileLive) => {
    const [p, , q] = liveFileCorners(live.params);
    const { width, height } = live.params;
    const next = placeLiveFile({ ...live.params, resample: resampleChoice('transform') }, [1, 0, 0, 1, (p.x + q.x - width) / 2, (p.y + q.y - height) / 2]);
    void setRecipe(layer, { ...live, params: next }, s.menuResetFile);
  };

  const reloadFile = async (layer: LayerModel) => {
    const d = depsRef.current;
    if (!d.canvasId) return;
    const read = await readLinkedFile(d.canvasId, layer.id, true);
    if (!read.ok) {
      const live = liveOf(layer);
      return d.warn((read.reason === 'unsupported' ? s.fileUnsupported : s.fileMissing).replace('{name}', () => (live?.kind === 'file' ? live.params.fileName : layer.name)), 4000);
    }
    linkStamps.delete(layer.id);
    warnedLinks.delete(layer.id);
    hostRef.current?.refresh(layer.id);
  };

  /** Layer menu entries for this layer */
  const menuItems = (layer: LayerModel): LiveMenuItem[] => {
    const d = depsRef.current;
    if (layer.layerType === 'mask' || layer.layerType === 'adjustment') return [];
    const blocked = d.readOnly ? d.t.collab.viewerReadOnlyWarn : null;
    const manage = d.canManageLayer(layer) ? null : d.t.layers.notYourLayer;
    const live = liveOf(layer);
    const items: LiveMenuItem[] = [];
    if (live && !live.detached) {
      const src = (live.kind === 'clone' || live.kind === 'transform') ? live.params.sourceId : null;
      if (src) items.push({ id: 'jump', label: s.menuJumpSource, onClick: () => d.onSelectLayer?.(src) });
      if (live.kind === 'clone') {
        items.push({ id: 'array', label: live.params.array ? s.menuEditArray : s.menuCloneArray, disabledReason: blocked ?? manage, onClick: () => void openArrayDialog(layer) });
        if (live.params.array) items.push({ id: 'split', label: s.menuSplitArray, disabledReason: blocked ?? manage, onClick: () => void depsRef.current.asOneStep(splitArray)(layer, live) });
      }
      if (live.kind === 'transform') items.push({ id: 'apply', label: s.menuApplyTransform, disabledReason: blocked ?? manage, onClick: () => void applyTransform(layer, live) });
      if (live.kind === 'fill') items.push({ id: 'fill', label: s.menuEditFill, disabledReason: blocked ?? manage, onClick: () => void openFill(layer) });
      if (live.kind === 'file' && live.params.video) {
        items.push({ id: 'resetFile', label: s.menuResetFile, disabledReason: blocked ?? manage, onClick: () => resetFile(layer, live) });
        return [...items, ...d.videoMenu(layer, blocked ?? manage), { id: 'clone', label: s.menuClone, disabledReason: blocked, onClick: () => void createClone(layer) }];
      }
      if (live.kind === 'file') {
        items.push({ id: 'resetFile', label: s.menuResetFile, disabledReason: blocked ?? manage, onClick: () => resetFile(layer, live) });
        if (live.params.parts) {
          items.push({ id: 'replace', label: s.menuReplaceFile, disabledReason: blocked ?? manage, onClick: () => void linkFile(layer, true) });
          if (canFollowFiles()) items.push({ id: 'relink', label: s.menuFollowFile, disabledReason: blocked ?? manage, onClick: () => void linkFile(layer) });
        } else {
          items.push({ id: 'reload', label: s.menuReloadFile, disabledReason: blocked ?? manage, onClick: () => void reloadFile(layer) });
          items.push({ id: 'relink', label: s.menuRelinkFile, disabledReason: blocked ?? manage, onClick: () => void linkFile(layer) });
          items.push({ id: 'embed', label: s.menuEmbedFile, disabledReason: blocked ?? manage, onClick: () => void embedFile(layer) });
        }
      }
      items.push({ id: 'detach', label: live.kind === 'file' ? s.menuRasterize : s.menuDetach, disabledReason: blocked ?? manage, onClick: () => void detach(layer) });
      if (src) items.push({ id: 'clone', label: s.menuClone, disabledReason: blocked, onClick: () => void createClone(layer) });
      return items;
    }
    items.push({ id: 'clone', label: s.menuClone, disabledReason: blocked, onClick: () => void createClone(layer) });
    if (layer.layerType !== 'group') {
      items.push({ id: 'array', label: s.menuCloneArray, disabledReason: blocked, onClick: () => void openArrayDialog(layer) });
      items.push({ id: 'transform', label: s.menuTransform, disabledReason: blocked ?? manage, onClick: () => void makeNonDestructive(layer) });
    } else {
      items.push({ id: 'array', label: s.menuCloneArray, disabledReason: blocked, onClick: () => void openArrayDialog(layer) });
    }
    items.push({ id: 'newFill', label: s.menuNewFill, disabledReason: blocked, onClick: () => { activeIdRef.current = layer.id; void openFill(null); } });
    items.push({ id: 'linkFile', label: s.menuLinkFile, disabledReason: blocked, onClick: () => { activeIdRef.current = layer.id; void linkFile(null); } });
    return items;
  };

  /** Why a brush may not paint here, or null */
  const paintBlockMessage = (layer: LayerModel | null | undefined): string | null => {
    const live = liveOf(layer);
    if (!live || live.detached) return null;
    return live.kind === 'fill' ? s.paintBlockedFill : live.kind === 'file' ? s.paintBlockedFile : s.paintBlockedClone;
  };

  /**
   * The transform tool finished on a live layer: record the change in the recipe instead of
   * moving pixels. 'handled' = done, 'rejected' = not possible (a message was shown), null = not live.
   */
  const handleTransform = (layerId: string, step: LiveTransformStep): 'handled' | 'rejected' | null => {
    const d = depsRef.current;
    const layer = layerById(layerId);
    const live = liveOf(layer);
    if (!layer || !live || live.detached) return null;
    if (step.kind === 'warp' && step.grid < 2) {
      d.warn(s.liquifyBlocked, 3500);
      return 'rejected';
    }
    let next: LiveLayerMeta | null = null;
    const resample = resampleChoice(step.kind === 'warp' ? 'warp' : 'transform');
    // A drag by whole pixels stays a plain move
    const snapped: LiveTransformStep = step.kind === 'affine' && Math.abs(step.matrix[0] - 1) < 1e-6 && Math.abs(step.matrix[3] - 1) < 1e-6 &&
      Math.abs(step.matrix[1]) < 1e-6 && Math.abs(step.matrix[2]) < 1e-6
      ? { kind: 'affine', matrix: [1, 0, 0, 1, Math.round(step.matrix[4]), Math.round(step.matrix[5])] }
      : step;
    if (live.kind === 'clone') {
      const move = snapped.kind === 'affine' ? integerTranslation(snapped.matrix) : null;
      if (move) next = { ...live, params: { ...live.params, offset: { x: live.params.offset.x + move.x, y: live.params.offset.y + move.y } } };
      else if (live.params.array) {
        d.warn(s.arrayOnlyMove, 3500);
        return 'rejected';
      } else {
        const steps = appendStep([{ kind: 'affine', matrix: translation(live.params.offset.x, live.params.offset.y) }], snapped);
        next = steps ? { kind: 'transform', params: { sourceId: live.params.sourceId, steps, resample }, bake: live.bake } : null;
      }
    } else if (live.kind === 'transform') {
      const steps = appendStep(live.params.steps, snapped);
      if (!steps) {
        d.warn(s.tooManySteps, 3500);
        return 'rejected';
      }
      next = { ...live, params: { ...live.params, steps, resample } };
    } else if (live.kind === 'file' && step.kind === 'affine') {
      if (isIdentityAffine(step.matrix, 1e-7)) return 'handled';
      next = { ...live, params: placeLiveFile({ ...live.params, resample }, multiplyAffine(step.matrix, liveFileMatrix(live.params))) };
    } else {
      d.warn(live.kind === 'fill' ? s.fillNoTransform : s.paintBlockedFile, 3500);
      return 'rejected';
    }
    if (!next) return 'rejected';
    void setRecipe(layer, next, s.kindTransform);
    return 'handled';
  };

  const dialogs = (
    <>
      {arrayDialog && (
        <LiveArrayDialog
          initial={arrayDialog.initial}
          editing={arrayDialog.editing}
          onClose={() => setArrayDialog(null)}
          onApply={(array) => {
            const layer = layerById(arrayDialog.layerId);
            if (!layer) return;
            const live = liveOf(layer);
            if (arrayDialog.editing && live?.kind === 'clone') {
              void setRecipe(layer, { ...live, params: { ...live.params, array } }, s.menuEditArray);
            } else void createClone(layer, array);
          }}
        />
      )}
      {fillEdit && (
        <LiveFillPanel value={fillEdit.value} busy={fillBusy} onChange={changeFill} onDone={() => finishFill(true)} onCancel={() => finishFill(false)} />
      )}
    </>
  );

  const noteTiles = (layerId: string, tiles: readonly { col: number; row: number }[] | null) => {
    hostRef.current?.noteTiles(layerId, tiles);
  };

  const fileObject: FileObjectOps = {
    claim: (layerId, meta) => hostRef.current?.claim(layerId, meta),
    corners: (layer) => {
      const live = fileOf(layer);
      return live && liveFileCorners(live.params);
    },
    ask: askFile,
    follow: followFile,
    drawn: async (layerId) => {
      const recipe = sent.get(layerId);
      for (let i = 0; recipe && i < 40 && JSON.stringify(liveOf(layerById(layerId))?.params) !== recipe; i++) await new Promise((resolve) => setTimeout(resolve, 16));
      sent.delete(layerId);
      hostRef.current?.sync();
      await hostRef.current?.drawn(layerId);
    },
    hold: (layerId, done) => {
      release(layerId);
      holds.set(layerId, done);
      setTimeout(() => { if (holds.get(layerId) === done) release(layerId); }, 4000);
    },
  };

  return {
    hostRef,
    stageRef,
    readVideo,
    setRecipe,
    menuItems,
    paintBlockMessage,
    fileObject,
    handleTransform,
    noteTiles,
    noteForeignEdit: (layerId: string) => hostRef.current?.noteForeignEdit(layerId),
    flush: () => hostRef.current?.flushAll(),
    setActiveLayerId: (id: string | null) => { activeIdRef.current = id; },
    openNewFill: () => void openFill(null),
    linkNewFile: () => void linkFile(null),
    dialogs,
    fillEdit,
    changeFill,
    problemText,
    keyOf: parseTileKey,
  };
}

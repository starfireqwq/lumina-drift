/**
 * 第四批 即時圖層 in the workspace: the background host that bakes them, the layer menu entries,
 * the transform tool hook, and the array / fill dialogs.
 */
import React, { useEffect, useRef, useState, type RefObject } from 'react';
import {
  compressTileBuffer,
  liveArrayOffsets,
  liveSourceProblem,
  normalizeLiveLayerMeta,
  type BlendMode,
  type LayerMeta,
  type LayerModel,
  type LayerPropsSnapshot,
  type LayerType,
  type LiveArray,
  type LiveFillParams,
  type LiveLayerMeta,
  type LiveTransformStep,
  type TileCoord,
  type TileData,
} from '@atelier/shared';
import type { LayerManager } from '../../engine/LayerManager';
import type { ScopedUndoManager } from '../../engine/ScopedUndoManager';
import type { Translations } from '../../locales';
import { canvasToTiles, LiveLayerHost } from '../../engine/liveLayer/LiveLayerHost';
import { contentBounds, parseTileKey, tileKeyOf } from '../../engine/liveLayer/liveClone';
import { appendStep, integerTranslation, translation } from '../../engine/liveLayer/liveTransform';
import { resampleChoice } from '../../engine/resample';
import { defaultFillParams } from '../../engine/liveLayer/liveFill';
import {
  canFollowFiles, fileContentHash, forgetLinkHandle, LINKABLE_TYPES, pickLinkedImage, readLinkedFile, saveLinkHandle,
} from '../../engine/liveLayer/liveFileLinks';
import { generatePaperTexture } from '../../engine/paperTexture';
import { OfflineSessionStore } from '../../services/offlineStore';
import { LiveArrayDialog, LiveFillPanel } from '../LiveLayerPanels';
import { atelierConfirm } from '../atelierDialogStore';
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
}

export const liveOf = (layer: LayerModel | null | undefined): LiveLayerMeta | null =>
  layer && layer.layerType === 'raster' ? normalizeLiveLayerMeta(layer.meta?.live) : null;

/** A live layer whose pixels the recipe still drives */
export const isDrivenLiveLayer = (layer: LayerModel | null | undefined) => {
  const live = liveOf(layer);
  return Boolean(live && !live.detached);
};

const newBake = () => ({ rev: 0, fingerprint: '' });

export function useLiveLayers(deps: Deps) {
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const hostRef = useRef<LiveLayerHost | null>(null);
  const [arrayDialog, setArrayDialog] = useState<{ layerId: string; initial: LiveArray; editing: boolean } | null>(null);
  const [fillEdit, setFillEdit] = useState<{ layerId: string; original: LayerMeta | null; created: boolean; value: LiveFillParams } | null>(null);
  const [fillBusy, setFillBusy] = useState<number | null>(null);
  const s = deps.t.liveLayers;
  const activeIdRef = useRef<string | null>(null);
  const linkStamps = useRef(new Map<string, number>()).current;
  const warnedLinks = useRef(new Set<string>()).current;

  // One host per canvas
  useEffect(() => {
    if (!deps.isEngineReady || !deps.canvasId) return;
    const canvasId = deps.canvasId;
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
      readLinkedImage: async (layer, live) => {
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
        if (hash !== live.params.contentHash) {
          void d.onUpdateLayerProps?.(layer.id, { meta: { ...layer.meta, live: { ...live, params: { ...live.params, contentHash: hash } } } });
          if (live.params.contentHash) d.warn(d.t.liveLayers.fileUpdated.replace('{name}', () => live.params.fileName), 2500);
        }
        try {
          return await createImageBitmap(read.file);
        } catch {
          return null;
        }
      },
      onBakeProgress: (_id, done, total) => setFillBusy(done >= total ? null : Math.round((done / total) * 100)),
    });
    hostRef.current = host;
    host.sync();
    return () => {
      host.dispose();
      if (hostRef.current === host) hostRef.current = null;
    };
  }, [deps.isEngineReady, deps.canvasId]);

  // New layers, edited recipes, deleted sources
  useEffect(() => { hostRef.current?.sync(); }, [deps.layers]);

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
          if (live?.kind !== 'file' || live.detached || !linkStamps.has(layer.id)) continue;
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
    pushProps(layer.id, { meta: before }, { meta }, s.menuDetach);
    if (depsRef.current.canvasId) void forgetLinkHandle(depsRef.current.canvasId, layer.id);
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

  const linkFile = async (relink: LayerModel | null) => {
    const d = depsRef.current;
    const projectFilePath = d.canvasId ? OfflineSessionStore.getCanvasFilePath(d.canvasId) : null;
    const picked = await pickLinkedImage(projectFilePath);
    if (!picked || !d.canvasId) return;
    if (!LINKABLE_TYPES.includes(picked.file.type)) return d.warn(s.fileFormat, 3000);
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(picked.file);
    } catch {
      return d.warn(s.fileFormat, 3000);
    }
    const { width, height } = bitmap;
    bitmap.close();
    let scale = 1;
    if (width > d.canvasWidth * 2 || height > d.canvasHeight * 2) {
      if (await atelierConfirm(s.fileTooBig.replace('{w}', String(width)).replace('{h}', String(height)))) {
        scale = Math.min(d.canvasWidth / width, d.canvasHeight / height);
      }
    }
    const params = {
      fileName: picked.file.name,
      ...(picked.relativePath ? { relativePath: picked.relativePath } : {}),
      contentHash: await fileContentHash(picked.file),
      width,
      height,
      placement: { x: Math.round((d.canvasWidth - width * scale) / 2), y: Math.round((d.canvasHeight - height * scale) / 2), scale },
    };
    const existing = relink ? liveOf(relink) : null;
    if (relink && existing?.kind === 'file') {
      if (picked.handle) await saveLinkHandle(d.canvasId, relink.id, picked.handle);
      linkStamps.delete(relink.id);
      await setRecipe(relink, { ...existing, params: { ...existing.params, ...params, placement: existing.params.placement } }, s.menuRelinkFile);
      hostRef.current?.refresh(relink.id);
      return;
    }
    const active = d.layersRef.current?.find((l) => l.id === activeIdRef.current) ?? null;
    const name = picked.file.name.replace(/\.[^.]+$/, '');
    if (!picked.handle && !picked.relativePath) {
      // This device cannot read the file again: an ordinary import
      await importOnce(picked.file, name, active, params.placement);
      d.warn(s.fileUnsupported, 4000);
      return;
    }
    const live: LiveLayerMeta = { kind: 'file', params, bake: newBake() };
    const created = await d.onCreateLayer?.(name, 'normal', 'raster', active?.id ?? null, active?.parentId ?? null, { meta: { live } });
    if (!created) return;
    if (picked.handle) await saveLinkHandle(d.canvasId, created.id, picked.handle);
    await d.waitForLayerItem(created.id);
    pushCreated(created, s.kindFile);
    d.onSelectLayer?.(created.id);
  };

  const importOnce = async (file: File, name: string, above: LayerModel | null, placement: { x: number; y: number; scale: number }) => {
    const d = depsRef.current;
    const lm = d.layerManagerRef.current;
    const created = await d.onCreateLayer?.(name, 'normal', 'raster', above?.id ?? null, above?.parentId ?? null, {});
    if (!created || !lm) return;
    await d.waitForLayerItem(created.id);
    const bitmap = await createImageBitmap(file);
    const grid = { width: d.canvasWidth, height: d.canvasHeight, tileSize: d.tileSize() };
    const x0 = Math.max(0, Math.floor(placement.x)), y0 = Math.max(0, Math.floor(placement.y));
    const x1 = Math.min(grid.width, Math.ceil(placement.x + bitmap.width * placement.scale));
    const y1 = Math.min(grid.height, Math.ceil(placement.y + bitmap.height * placement.scale));
    const tiles: TileData[] = [];
    if (x1 > x0 && y1 > y0) {
      const canvas = document.createElement('canvas');
      canvas.width = x1 - x0;
      canvas.height = y1 - y0;
      canvas.getContext('2d')!.drawImage(bitmap, placement.x - x0, placement.y - y0, bitmap.width * placement.scale, bitmap.height * placement.scale);
      const parts = new Map<string, Uint8Array | null>();
      canvasToTiles(canvas, x0, y0, grid, parts);
      canvas.width = canvas.height = 0;
      for (const [key, px] of parts) {
        if (!px) continue;
        const { col, row } = parseTileKey(key);
        const w = Math.min(grid.tileSize, grid.width - col * grid.tileSize);
        const h = Math.min(grid.tileSize, grid.height - row * grid.tileSize);
        const { data, compression } = compressTileBuffer(px, 'lz4');
        tiles.push({ col, row, width: w, height: h, compression, data, byteLength: data.byteLength });
      }
    }
    bitmap.close();
    if (tiles.length) {
      lm.applyTiles(created.id, tiles);
      d.commitTilePatch(created.id, tiles, false, s.kindFile);
    }
    d.scopedUndoRef.current?.push({
      opId: `op_live_import_${Date.now()}`, opType: 'STROKE', userId: d.userId(), layerId: created.id,
      beforeTiles: [], afterTiles: tiles, timestamp: Date.now(), desc: s.kindFile, layerCreated: { model: created },
    });
    d.updateUndoRedoState();
    d.onSelectLayer?.(created.id);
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
      if (live.kind === 'file') {
        items.push({ id: 'reload', label: s.menuReloadFile, disabledReason: blocked ?? manage, onClick: () => void reloadFile(layer) });
        items.push({ id: 'relink', label: s.menuRelinkFile, disabledReason: blocked ?? manage, onClick: () => void linkFile(layer) });
      }
      items.push({ id: 'detach', label: s.menuDetach, disabledReason: blocked ?? manage, onClick: () => void detach(layer) });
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
    } else if (live.kind === 'file' && snapped.kind === 'affine') {
      const [a, b, c, dd, e, f] = snapped.matrix;
      if (Math.abs(b) > 1e-6 || Math.abs(c) > 1e-6 || Math.abs(a - dd) > 1e-4 || a <= 0) {
        d.warn(s.fileMoveScale, 3500);
        return 'rejected';
      }
      const p = live.params.placement;
      next = { ...live, params: { ...live.params, placement: { x: a * p.x + e, y: dd * p.y + f, scale: p.scale * a } } };
    } else {
      d.warn(live.kind === 'fill' ? s.fillNoTransform : s.fileMoveScale, 3500);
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

  return {
    hostRef,
    menuItems,
    paintBlockMessage,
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

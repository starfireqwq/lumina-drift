import { useEffect, useRef, type MutableRefObject } from 'react';
import type { BlendMode, CanvasModel, LayerMeta, LayerModel, LayerType, LiveFileParams, ScopedUndoOp, TileData } from '@atelier/shared';
import { placeLiveFile } from '@atelier/shared';
import type { LayerCanvasItem } from '../../engine/ExportEngine';
import type { LayerManager } from '../../engine/LayerManager';
import type { TileEngine } from '../../engine/TileEngine';
import type { VectorEngine } from '../../engine/VectorEngine';
import type { AnimationEngine } from '../../engine/AnimationEngine';
import type { StrokePipeline } from '../../engine/StrokePipeline';
import type { scene3dStore } from '../../engine/reference3d/scene3dStore';
import { canvasBusyLock } from '../../services/canvasBusyLock';
import { takeOriginal } from '../../engine/liveLayer/fileSource';
import { resampleChoice } from '../../engine/resample';
import { imageEntries, ImageImportError, loadImageEntry, readImageEntry, type DroppedImages } from '../../utils/imageImport';
import type { CanvasProjectAccess } from '../CanvasWorkspace';

export interface WorkspaceProjectAccessBridgeOptions {
  canvas: CanvasModel | null;
  layers: LayerModel[];
  isCanvasPresented: boolean;
  isEngineReady: boolean;
  onRegisterGetLayerCanvases?: (access: CanvasProjectAccess | null) => void;
  layerManagerRef: MutableRefObject<LayerManager | null>;
  vectorEngineRef: MutableRefObject<VectorEngine | null>;
  animEngineRef: MutableRefObject<AnimationEngine | null>;
  strokePipelineRef: MutableRefObject<StrokePipeline | null>;
  getUndoQueue: () => Promise<unknown>;
  displayLayersFor: (
    list: LayerModel[],
    opts: { personal: boolean; time: number },
  ) => LayerModel[];
  flushWithHistory: (fn: () => Promise<void>) => Promise<void>;
  whenToolCommitsDone: (resolve: () => void) => void;
}

type LayerItemSource = Pick<WorkspaceProjectAccessBridgeOptions, 'layers' | 'displayLayersFor' | 'animEngineRef' | 'layerManagerRef' | 'vectorEngineRef'>
  & { canvas: { width: number; height: number } };

/** The layers as the canvas shows them now (the current animation frame), leaving out this viewer's own hiding */
function shownLayers({ layers, displayLayersFor, animEngineRef }: Omit<LayerItemSource, 'canvas'>): LayerModel[] {
  const shown = new Map(
    displayLayersFor(layers, {
      personal: false,
      time: animEngineRef.current?.getTime() ?? 0,
    }).map((layer) => [layer.id, layer.isVisible]),
  );
  return layers.map((layer) =>
    layer.layerType === 'mask'
      ? layer
      : { ...layer, isVisible: shown.get(layer.id) ?? layer.isVisible },
  );
}

/** Every layer with its pixels and mask, ready for compositeLayers */
export function readLayerItems(source: LayerItemSource): LayerCanvasItem[] {
  const { canvas, layers, layerManagerRef, vectorEngineRef } = source;
  const results: LayerCanvasItem[] = [];
  const extract = (layerId: string) => {
    try {
      return layerManagerRef.current?.shownPicture(layerId) ?? layerManagerRef.current?.layerToCanvas(layerId) ?? undefined;
    } catch {
      return undefined;
    }
  };
  for (const layer of shownLayers(source)) {
    if (layer.layerType === 'mask') continue;
    const maskLayer = layers.find((m) => m.layerType === 'mask' && m.parentId === layer.id);
    const maskCanvas = maskLayer ? extract(maskLayer.id) : undefined;
    const mask =
      maskLayer && maskCanvas
        ? {
            id: maskLayer.id,
            canvas: maskCanvas,
            enabled: maskLayer.isVisible,
            inverted: Boolean(maskLayer.meta?.maskInverted),
          }
        : undefined;
    const isAdjustment = layer.layerType === 'adjustment';
    let extractedCanvas: HTMLCanvasElement | null = isAdjustment ? null : (extract(layer.id) ?? null);
    if (!extractedCanvas) {
      extractedCanvas = document.createElement('canvas');
      if (isAdjustment) {
        extractedCanvas.width = 1;
        extractedCanvas.height = 1;
      } else if (layer.layerType !== 'group') {
        extractedCanvas.width = canvas.width;
        extractedCanvas.height = canvas.height;
      }
    }
    const vectorStrokes =
      layer.layerType === 'vector'
        ? vectorEngineRef.current?.getStrokes(layer.id)
        : undefined;
    results.push({ layer, canvas: extractedCanvas, mask, vectorStrokes });
  }
  return results;
}

/**
 * Registers the active canvas's project/export read & flush bridge with App.tsx so
 * saving `.lumina`, single export, and Phase 4 batch export read exact pixels without
 * forcing every parked layer into GPU memory.
 */
export function useWorkspaceProjectAccessBridge(options: WorkspaceProjectAccessBridgeOptions): void {
  const latestRef = useRef(options);
  latestRef.current = options;

  const {
    canvas,
    layers,
    isCanvasPresented,
    isEngineReady,
    onRegisterGetLayerCanvases,
  } = options;

  useEffect(() => {
    if (!onRegisterGetLayerCanvases || !canvas) return;
    const manager = latestRef.current.layerManagerRef.current;
    const saveManager = () => {
      if (!manager || latestRef.current.layerManagerRef.current !== manager) {
        throw new Error('Canvas changed during project save');
      }
      return manager;
    };
    const scope = () => ({ ...latestRef.current, canvas, layers });

    onRegisterGetLayerCanvases({
      canvasId: canvas.id,
      ready: isCanvasPresented && isEngineReady,
      readLayers: async () => readLayerItems(scope()),
      readExportLayers: () => shownLayers(scope()),
      readLayerTiles: (id) => saveManager().exportLayerTilesAsync(id),
      getLayerVersions: () => saveManager().getLayerVersions(),
      readLayerCroppedPixels: (id) => saveManager().readLayerCroppedPixelsAsync(id),
      readVectorStrokes: (id) => latestRef.current.vectorEngineRef.current?.getStrokes(id),
      renderPreviewDataUrl: (maxSide) =>
        saveManager().getCanvasThumbnailAsync(maxSide, { mimeType: 'image/png' }),
      renderFlatCompositeCanvas: async (includeBg, onProgress) => {
        const lm = saveManager();
        if (lm.isContextLost()) return null;
        // Reference-only 3D layers are visible on canvas but excluded from flat exports unless opted in
        if (latestRef.current.layers.some((l) => l.isVisible && l.layerType === 'scene3d' && l.meta?.scene3d?.includeInExport !== true)) {
          return null;
        }
        const w = canvas.width;
        const h = canvas.height;
        const out = document.createElement('canvas');
        out.width = w;
        out.height = h;
        // Software-backed staging canvas avoids allocating a multi-hundred-MB GPU Skia surface for 6K-8K PNG export
        const ctx = out.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          out.width = 0;
          out.height = 0;
          return null;
        }
        const chunk = 2048;
        const rects: Array<{ x: number; y: number; w: number; h: number }> = [];
        for (let y = 0; y < h; y += chunk) {
          for (let x = 0; x < w; x += chunk) {
            rects.push({ x, y, w: Math.min(chunk, w - x), h: Math.min(chunk, h - y) });
          }
        }
        const total = Math.max(1, rects.length);
        let done = 0;
        for (const rect of rects) {
          const [pm] = await lm.readCompositeRegionsAsync([rect], includeBg);
          if (!pm || pm.length !== rect.w * rect.h * 4) {
            out.width = 0;
            out.height = 0;
            return null;
          }
          const img = ctx.createImageData(rect.w, rect.h);
          const dst = img.data;
          for (let i = 0; i < pm.length; i += 4) {
            const a = pm[i + 3];
            if (a === 0) continue;
            if (a === 255) {
              dst[i] = pm[i];
              dst[i + 1] = pm[i + 1];
              dst[i + 2] = pm[i + 2];
              dst[i + 3] = 255;
            } else {
              const inv = 255 / a;
              dst[i] = Math.min(255, Math.round(pm[i] * inv));
              dst[i + 1] = Math.min(255, Math.round(pm[i + 1] * inv));
              dst[i + 2] = Math.min(255, Math.round(pm[i + 2] * inv));
              dst[i + 3] = a;
            }
          }
          ctx.putImageData(img, rect.x, rect.y);
          done++;
          onProgress?.(done / total);
          // Yield periodically so the progress UI repaints smoothly on 6K-8K canvases
          await new Promise<void>((r) => setTimeout(r, 0));
        }
        return out;
      },
      isActivelyDrawing: () =>
        Boolean(
          manager?.isActivelyDrawing() ||
            latestRef.current.strokePipelineRef.current?.getIsDrawing(),
        ),
      flushEdits: async () => {
        latestRef.current.strokePipelineRef.current?.finishPendingRelease();
        await latestRef.current.getUndoQueue();
        await latestRef.current.flushWithHistory(
          () => new Promise<void>(latestRef.current.whenToolCommitsDone),
        );
      },
    });
    return () => onRegisterGetLayerCanvases(null);
  }, [layers, canvas?.id, canvas?.width, canvas?.height, isCanvasPresented, isEngineReady, onRegisterGetLayerCanvases]);
}

export interface WorkspaceClipboardPasteOptions {
  canvas: CanvasModel | null;
  autoActionBusyRef: MutableRefObject<boolean>;
  isTypingTarget: (target: EventTarget | null) => boolean;
  selectionClipboardRef: MutableRefObject<{ source: HTMLCanvasElement; x: number; y: number } | null>;
  viewportRef: MutableRefObject<{ screenToCanvas: (x: number, y: number) => { x: number; y: number } } | null>;
  getViewCenter: () => { x: number; y: number } | null | undefined;
  pasteImageRef: MutableRefObject<(source: HTMLCanvasElement, x: number, y: number) => Promise<void>>;
}

/**
 * Handles Ctrl+V image pasting from external apps or the internal canvas clipboard,
 * respecting Phase 0 `canvasBusyLock` and modal/typing focus guards.
 */
export function useWorkspaceClipboardImagePaste(options: WorkspaceClipboardPasteOptions): void {
  const latestRef = useRef(options);
  latestRef.current = options;

  const { canvas } = options;
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const {
        autoActionBusyRef,
        isTypingTarget,
        selectionClipboardRef,
        viewportRef,
        getViewCenter,
        pasteImageRef,
      } = latestRef.current;
      if (
        autoActionBusyRef.current ||
        canvasBusyLock.isLocked() ||
        isTypingTarget(e.target) ||
        document.querySelector('[aria-modal="true"]')
      ) {
        return;
      }
      const file = Array.from(e.clipboardData?.items || [])
        .find((i) => i.type.startsWith('image/'))
        ?.getAsFile();
      if (!file || !canvas) return;
      e.preventDefault();
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        if (autoActionBusyRef.current || canvasBusyLock.isLocked()) return;
        const ours = selectionClipboardRef.current;
        if (ours && ours.source.width === img.naturalWidth && ours.source.height === img.naturalHeight) {
          void pasteImageRef.current(ours.source, ours.x, ours.y);
          return;
        }
        const scale = Math.min(1, canvas.width / img.naturalWidth, canvas.height / img.naturalHeight);
        const source = document.createElement('canvas');
        source.width = Math.max(1, Math.round(img.naturalWidth * scale));
        source.height = Math.max(1, Math.round(img.naturalHeight * scale));
        source.getContext('2d')!.drawImage(img, 0, 0, source.width, source.height);
        const center = getViewCenter();
        const c =
          center && viewportRef.current
            ? viewportRef.current.screenToCanvas(center.x, center.y)
            : { x: canvas.width / 2, y: canvas.height / 2 };
        void pasteImageRef.current(
          source,
          Math.round(c.x - source.width / 2),
          Math.round(c.y - source.height / 2),
        );
      };
      img.onerror = () => URL.revokeObjectURL(url);
      img.src = url;
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [canvas?.id, canvas?.width, canvas?.height]);
}

export interface WorkspaceImageImportBridgeOptions<TTarget> {
  canvas: CanvasModel | null;
  isGuest: boolean;
  isCanvasViewer: boolean;
  viewerReadOnlyWarn: string;
  isTextEditing: () => boolean;
  importImagesRequest?: { files: File[]; id: number } | null;
  layerManagerRef: MutableRefObject<LayerManager | null>;
  tileEngineRef: MutableRefObject<TileEngine | null>;
  viewportRef: MutableRefObject<{ screenToCanvas: (x: number, y: number) => { x: number; y: number } } | null>;
  layersRef: MutableRefObject<LayerModel[]>;
  activeLayerRef: MutableRefObject<LayerModel | null>;
  transformLayerIdRef: MutableRefObject<string | null>;
  importingRef: MutableRefObject<boolean>;
  userId: string;
  getViewCenter: () => { x: number; y: number } | null | undefined;
  importPlacement: (target?: TTarget) => { aboveId?: string | null; parentId?: string | null; toBottom?: boolean };
  onCreateLayer?: (
    name: string,
    blendMode?: BlendMode,
    layerType?: LayerType,
    aboveLayerId?: string | null,
    parentId?: string | null,
    extra?: { meta?: LayerMeta | null },
  ) => void | Promise<LayerModel | null | undefined> | LayerModel | null | undefined;
  /** Name of the undo step, and what to say when an original is too big to keep */
  fileObjectText: { step: string; tooBig: string };
  onFileObject?: (layer: LayerModel) => void;
  onReorderLayer?: (layerId: string, newSortOrder: number, orderedIds?: string[]) => Promise<unknown> | unknown;
  waitForLayerItem: (layerId: string) => Promise<unknown>;
  diffTilesAsync: (
    lm: LayerManager,
    layerId: string,
    coords: Array<{ col: number; row: number }>,
    mutate: () => void,
  ) => Promise<{ beforeTiles: TileData[]; afterTiles: TileData[] }>;
  commitInOrder: (
    diff: Promise<{ beforeTiles: TileData[]; afterTiles: TileData[] }>,
    onDone: (res: { beforeTiles: TileData[]; afterTiles: TileData[] }) => void,
  ) => void;
  pushUndoEntry: (entry: ScopedUndoOp) => void;
  updateUndoRedoState: () => void;
  commitTilePatch: (
    layerId: string,
    afterTiles: TileData[],
    isEraser: boolean,
    desc: string,
    record: boolean,
    beforeTiles: TileData[],
  ) => void;
  startTransformMode: (mode: 'transform', layer: LayerModel) => Promise<unknown> | void;
  warn: (msg: string, ms?: number) => void;
}

/** A picture as it comes in: as big as the canvas allows (never enlarged), on whole pixels, round `at` */
export function firstPlace(params: Omit<LiveFileParams, 'placement'>, canvas: { width: number; height: number }, at: { x: number; y: number }): LiveFileParams {
  const { width: w, height: h } = params;
  const scale = Math.min(1, canvas.width / w, canvas.height / h);
  const width = Math.max(1, Math.round(w * scale)), height = Math.max(1, Math.round(h * scale));
  const x = Math.max(0, Math.min(canvas.width - width, Math.round(at.x - width / 2)));
  const y = Math.max(0, Math.min(canvas.height - height, Math.round(at.y - height / 2)));
  return placeLiveFile({ ...params, placement: { x, y, scale } }, [width / w, 0, 0, height / h, x, y]);
}

function sameTileData(a: TileData['data'], b: TileData['data'] | undefined): boolean {
  if (typeof a === 'string' || typeof b === 'string' || !b) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Encapsulates stamping imported raster canvases and multi-image drag/file import with
 * Phase 0 `canvasBusyLock` locking & progress telemetry.
 */
export function useWorkspaceImageImportBridge<TTarget>(
  options: WorkspaceImageImportBridgeOptions<TTarget>,
) {
  const latestRef = useRef(options);
  latestRef.current = options;

  const stampImportedImage = (layer: LayerModel, source: HTMLCanvasElement, x: number, y: number) => {
    const cur = latestRef.current;
    const te = cur.tileEngineRef.current!;
    const lm = cur.layerManagerRef.current!;
    const coords = te.getDirtyTilesForBounds(x, y, x + source.width, y + source.height);
    const diff = cur.diffTilesAsync(lm, layer.id, coords, () => lm.stampCanvasOnLayer(layer.id, source, x, y));
    lm.syncPingPong(layer.id);
    const userId = cur.userId;
    cur.commitInOrder(diff, ({ beforeTiles, afterTiles }) => {
      cur.pushUndoEntry({
        opId: `op_import_image_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        userId,
        layerId: layer.id,
        opType: 'STROKE',
        beforeTiles,
        afterTiles,
        timestamp: Date.now(),
        desc: '匯入圖片',
        layerCreated: { model: layer },
      });
      cur.updateUndoRedoState();
      cur.commitTilePatch(layer.id, afterTiles, false, '匯入圖片', true, beforeTiles);
    });
    return diff;
  };

  /**
   * A 3D layer's new render takes the place of its old one. With a change of its scene that is one undo step
   * (scene and picture); without one (undo put the scene back) the picture only catches up.
   */
  const replace3DPicture = (layer: LayerModel, source: HTMLCanvasElement, change: ReturnType<typeof scene3dStore.takeLayerChange>) => {
    const cur = latestRef.current;
    const te = cur.tileEngineRef.current!;
    const lm = cur.layerManagerRef.current!;
    const coords = te.getDirtyTilesForBounds(0, 0, source.width, source.height);
    const diff = cur.diffTilesAsync(lm, layer.id, coords, () => {
      lm.clearLayer(layer.id);
      lm.stampCanvasOnLayer(layer.id, source, 0, 0);
    });
    lm.syncPingPong(layer.id);
    const userId = cur.userId;
    cur.commitInOrder(diff, (tiles) => {
      const changed = tiles.afterTiles.map((tile, i) => !sameTileData(tile.data, tiles.beforeTiles[i]?.data));
      const beforeTiles = tiles.beforeTiles.filter((_, i) => changed[i]);
      const afterTiles = tiles.afterTiles.filter((_, i) => changed[i]);
      if (change) {
        const step = { userId, layerId: layer.id, groupId: change.id, labelKey: 'scene3d', timestamp: Date.now() } as const;
        const id = `${change.id}_${Math.random().toString(36).slice(2, 6)}`;
        cur.pushUndoEntry({ ...step, opId: id, opType: 'SCENE3D', beforeTiles: [], afterTiles: [], sceneBefore: change.before, sceneAfter: change.after, sceneKeepsPaint: true });
        if (afterTiles.length) cur.pushUndoEntry({ ...step, opId: `${id}_p`, opType: 'STROKE', beforeTiles, afterTiles });
        cur.updateUndoRedoState();
      }
      if (afterTiles.length) cur.commitTilePatch(layer.id, afterTiles, false, '3D', true, beforeTiles);
    });
    return diff;
  };

  const importImages = async (
    dropped: DroppedImages,
    opts: { at?: { x: number; y: number }; target?: TTarget } = {},
  ) => {
    const cur = latestRef.current;
    const lm = cur.layerManagerRef.current;
    if (!cur.canvas || !cur.onCreateLayer || !lm || !cur.tileEngineRef.current) return;
    if (cur.isGuest) return cur.warn('訪客不能匯入圖片，請先登入。');
    if (cur.isCanvasViewer) return cur.warn(cur.viewerReadOnlyWarn);
    const { entries, skipped, tooMany } = imageEntries(dropped);
    if (!entries.length) {
      return cur.warn(
        skipped ? '只能匯入圖片檔（PNG、JPG、WebP、GIF、SVG…）。' : '沒有可匯入的圖片。',
      );
    }
    if (cur.transformLayerIdRef.current) {
      return cur.warn('請先按 Enter 確定或 Esc 取消目前的變形，再匯入圖片。', 3500);
    }
    if (cur.isTextEditing()) return cur.warn('請先完成文字輸入，再匯入圖片。');
    if (cur.importingRef.current || canvasBusyLock.isLocked()) {
      return cur.warn('上一批圖片還在匯入中。');
    }

    cur.importingRef.current = true;
    const importBusy = canvasBusyLock.acquire({
      reason: 'image-import',
      messageKey: 'imageImport',
      progress: 0,
      detail: `0/${entries.length}`,
      timeoutMs: 25_000,
    });
    try {
      const screen = opts.at ?? cur.getViewCenter();
      const c =
        screen && cur.viewportRef.current
          ? cur.viewportRef.current.screenToCanvas(screen.x, screen.y)
          : { x: cur.canvas.width / 2, y: cur.canvas.height / 2 };
      let { aboveId, parentId, toBottom } = cur.importPlacement(opts.target);
      let failed = 0;
      let fromWeb = false;
      let tooBig = 0;
      let last: { layer: LayerModel; stamped: Promise<unknown> } | null = null;
      const stampedAll: Promise<unknown>[] = [];

      for (let idx = 0; idx < entries.length; idx++) {
        const entry = entries[idx];
        importBusy.update({
          progress: Math.round(((idx + 0.25) / entries.length) * 100),
          detail: `${idx + 1}/${entries.length} · ${entry.name}`,
        });
        // The original stays with the work (檔案物件); one that is too big comes in as pixels
        let source: HTMLCanvasElement | null = null;
        let place: LiveFileParams | null = null;
        try {
          const file = await readImageEntry(entry);
          const taken = await takeOriginal(file, entry.file?.name ?? `${entry.name}.png`, lm.deviceProfile.isConstrained ? 16_000_000 : 120_000_000);
          if (taken) place = { ...firstPlace(taken.params, cur.canvas, c), resample: resampleChoice('transform') };
          else {
            tooBig++;
            source = await loadImageEntry(entry, cur.canvas.width, cur.canvas.height, file);
          }
        } catch (err) {
          failed++;
          if (err instanceof ImageImportError && err.fromWeb) fromWeb = true;
          continue;
        }
        if (cur.layerManagerRef.current !== lm) return;
        const created = (await cur.onCreateLayer(entry.name, 'normal', 'raster', aboveId, parentId,
          place ? { meta: { live: { kind: 'file', params: place, bake: { rev: 0, fingerprint: '' } } } } : undefined)) || null;
        if (created && place) cur.onFileObject?.(created);
        const item = created && (await cur.waitForLayerItem(created.id));
        if (!created || !item || cur.layerManagerRef.current !== lm) break;
        let undoModel = created;
        if (toBottom) {
          const others = cur.layersRef.current.filter((l) => l.id !== created.id);
          const asc = [...others].sort((a, b) => a.sortOrder - b.sortOrder).map((l) => l.id);
          await cur.onReorderLayer?.(created.id, 0, [created.id, ...asc]);
          if (others.length) {
            undoModel = { ...created, sortOrder: Math.min(...others.map((l) => l.sortOrder)) - 1 };
          }
          toBottom = false;
        }
        let stamped: Promise<unknown> = Promise.resolve();
        if (source) {
          const x = Math.max(0, Math.min(cur.canvas.width - source.width, Math.round(c.x - source.width / 2)));
          const y = Math.max(0, Math.min(cur.canvas.height - source.height, Math.round(c.y - source.height / 2)));
          stamped = stampImportedImage(undoModel, source, x, y);
          stampedAll.push(stamped);
        } else {
          cur.pushUndoEntry({
            opId: `op_import_image_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            userId: cur.userId, layerId: undoModel.id, opType: 'STROKE', beforeTiles: [], afterTiles: [],
            timestamp: Date.now(), desc: cur.fileObjectText.step, layerCreated: { model: undoModel },
          });
          cur.updateUndoRedoState();
        }
        last = { layer: created, stamped };
        importBusy.update({
          progress: Math.round(((idx + 1) / entries.length) * 100),
          detail: `${idx + 1}/${entries.length}`,
        });
        aboveId = created.id;
        parentId = created.parentId ?? null;
      }

      if (stampedAll.length) {
        await Promise.allSettled(stampedAll);
      }
      if (last && entries.length === 1) {
        const fresh = cur.layersRef.current.find((l) => l.id === last!.layer.id);
        if (fresh && cur.activeLayerRef.current?.id === fresh.id && !cur.transformLayerIdRef.current) {
          void cur.startTransformMode('transform', fresh);
        }
      }
      const notes = [
        failed
          ? fromWeb
            ? '網頁圖片讀不到（對方網站不允許），請先存到電腦再拖進來。'
            : `${failed} 張圖片無法讀取。`
          : '',
        tooBig ? cur.fileObjectText.tooBig : '',
        skipped ? `略過 ${skipped} 個非圖片檔。` : '',
        tooMany ? `一次最多 ${entries.length} 張，其餘沒有匯入。` : '',
      ].filter(Boolean);
      if (notes.length) cur.warn(notes.join(' '), 4500);
    } finally {
      importBusy.release();
      cur.importingRef.current = false;
    }
  };

  const importImagesRef = useRef(importImages);
  importImagesRef.current = importImages;

  useEffect(() => {
    const req = options.importImagesRequest;
    if (req?.files.length) {
      void importImagesRef.current({ files: req.files, url: null });
    }
  }, [options.importImagesRequest?.id]);

  return {
    stampImportedImage,
    replace3DPicture,
    importImages,
    importImagesRef,
  };
}

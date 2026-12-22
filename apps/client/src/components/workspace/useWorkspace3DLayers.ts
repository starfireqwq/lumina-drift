/**
 * Independent 3D Scene Layers controller (`layerType: 'scene3d'`).
 *
 * Responsibilities:
 *  - Syncs `scene3dStore.setActiveLayer()` with the currently selected layer
 *  - Zero-idle-cost offscreen caching: renders the 3D scene into the layer's pixel buffer ONLY when
 *    its 3D revision changes (debounced 180ms), so resting layers cost 0 WebGL redraws and natively
 *    support layer ordering, blend modes, opacity, clipping masks, and layer masks
 *  - One-click Create 3D Layer (defaults to reference-only `includeInExport: false`)
 *  - One-click Toggle Reference / Include in Export
 *  - One-click Rasterize 3D Layer in place
 *  - One-click Split 3D Layer into 3 raster layers: Lineart (multiply), Cel 2-Tone Shadow (multiply), Flat Base (normal)
 */
import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { CanvasModel, LayerMeta, LayerModel, LayerType } from '@atelier/shared';
import type { LayerManager, PixiLayerItem } from '../../engine/LayerManager';
import { createDefaultScene, type Scene3D } from '../../engine/reference3d/scene3d';
import { scene3dStore } from '../../engine/reference3d/scene3dStore';
import { renderScenePicture } from '../reference3d/pictureHost';
import { rulerLens } from '../../engine/reference3d/rulerLink';
import type { Translations } from '../../locales';
import type { useLayerEditHistory } from './useLayerEditHistory';

interface UseWorkspace3DLayersDeps {
  canvas: CanvasModel | null;
  layers: LayerModel[];
  activeLayer: LayerModel | null;
  layersRef: RefObject<LayerModel[]>;
  layerManagerRef: RefObject<LayerManager | null>;
  t: Translations;
  onCreateLayer?: (
    name: string,
    blendMode?: string,
    layerType?: LayerType,
    aboveLayerId?: string | null,
    parentId?: string | null,
    opts?: { meta?: LayerMeta | null; select?: boolean; belowLayerId?: string },
  ) => void | Promise<LayerModel | null | void>;
  onUpdateLayerProps?: (layerId: string, props: Partial<LayerModel>) => Promise<unknown> | void;
  /** Made by this person, not by someone else in the room */
  isMine: (layer: LayerModel) => boolean;
  waitForLayerItem: (layerId: string) => Promise<PixiLayerItem | null>;
  stampImportedImage: (targetLayer: LayerModel, source: HTMLCanvasElement, x: number, y: number) => Promise<unknown>;
  /** The canvas's own 3D scene changed (3D layers: see replace3DPicture) */
  onSceneChange: (change: NonNullable<ReturnType<typeof scene3dStore.takeCanvasChange>>) => void;
  asOneStep: ReturnType<typeof useLayerEditHistory>['asOneStep'];
  /** The layer is an ordinary one now; its scene, so that undo can bring it back */
  onRasterized: (layerId: string, scene: Scene3D) => void;
  replace3DPicture: (layer: LayerModel, source: HTMLCanvasElement, change: ReturnType<typeof scene3dStore.takeLayerChange>) => Promise<unknown>;
  onOpen3DPanel?: () => void;
}

/** Extract high-contrast 2-tone shadow mask (dark areas opaque, lit areas transparent) from a cel2 shaded render */
function extractCelShadowCanvas(celCanvas: HTMLCanvasElement, shadowHex: string): HTMLCanvasElement {
  const w = celCanvas.width;
  const h = celCanvas.height;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const srcCtx = celCanvas.getContext('2d', { willReadFrequently: true });
  const dstCtx = out.getContext('2d');
  if (!srcCtx || !dstCtx) return out;
  const src = srcCtx.getImageData(0, 0, w, h).data;
  const dstImg = dstCtx.createImageData(w, h);
  const dst = dstImg.data;
  const sr = parseInt(shadowHex.slice(1, 3), 16) || 70;
  const sg = parseInt(shadowHex.slice(3, 5), 16) || 82;
  const sb = parseInt(shadowHex.slice(5, 7), 16) || 112;
  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3];
    if (a < 12) continue;
    // Luminance of cel2 render: pixels in shadow terminator are noticeably darker
    const luma = (0.299 * src[i] + 0.587 * src[i + 1] + 0.114 * src[i + 2]) / 255;
    if (luma < 0.62) {
      dst[i] = sr;
      dst[i + 1] = sg;
      dst[i + 2] = sb;
      dst[i + 3] = Math.round(a * Math.min(0.88, (0.68 - luma) * 1.9));
    }
  }
  dstCtx.putImageData(dstImg, 0, 0);
  return out;
}

export function useWorkspace3DLayers({
  canvas,
  layers,
  activeLayer,
  layersRef,
  layerManagerRef,
  t,
  onCreateLayer,
  onUpdateLayerProps,
  isMine,
  waitForLayerItem,
  stampImportedImage,
  replace3DPicture,
  onRasterized,
  onSceneChange,
  asOneStep,
  onOpen3DPanel,
}: UseWorkspace3DLayersDeps) {
  const cachedRevByLayerRef = useRef<Map<string, number>>(new Map());
  const lastCamSyncRevRef = useRef<number>(scene3dStore.getCameraSyncRevision());
  const renderTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncOthersTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const queued = useRef(0);
  const waitingPaint = useRef(0);

  const isMineRef = useRef(isMine);
  isMineRef.current = isMine;
  /** The scene a layer brings along. Someone else's keeps its own camera here: turning my ruler must not turn it */
  const broughtScene = useCallback((layer: LayerModel) => {
    const scene = layer.meta?.scene3d?.sceneData;
    return scene && !isMineRef.current(layer) ? { ...scene, linkRuler: false } : scene;
  }, []);

  // Sync active independent 3D layer with scene3dStore whenever activeLayer changes
  useEffect(() => {
    if (!canvas) return;
    if (activeLayer?.layerType === 'scene3d') {
      scene3dStore.setActiveLayer(activeLayer.id, broughtScene(activeLayer));
    } else if (scene3dStore.getActiveLayerId() !== null) {
      scene3dStore.setActiveLayer(null);
    }
  }, [canvas?.id, activeLayer?.id, activeLayer?.layerType]);

  // Seed any restored scene3d layers that carry embedded sceneData
  useEffect(() => {
    if (!canvas) return;
    for (const l of layers) {
      if (l.layerType === 'scene3d' && l.meta?.scene3d?.sceneData) {
        // Ensures store has layer scene loaded in memory for packing & quick switching
        scene3dStore.getForLayer(l.id, broughtScene(l));
      }
    }
  }, [canvas?.id, layers]);

  const bake3DLayerToCache = useCallback(
    // One at a time; a change made during a render gets its own render afterwards
    (layer: LayerModel, createdWith?: Scene3D) => (queued.current += 1, queueRef.current = queueRef.current.then(async () => {
      try {
        if (!canvas) return;
        const item = await waitForLayerItem(layer.id);
        if (!item) return;
        const drawn = scene3dStore.getOwnRevision(layer.id);
        const change = createdWith ? null : scene3dStore.takeLayerChange(layer.id);
        const scene = createdWith ?? scene3dStore.getForLayer(layer.id, broughtScene(layer));
        const { lens } = scene.camera;
        const picture = await renderScenePicture({
          scene,
          lens,
          canvasWidth: canvas.width,
          canvasHeight: canvas.height,
          outWidth: canvas.width,
          outHeight: canvas.height,
          style: scene.overlay.style,
        });
        if (createdWith) await stampImportedImage(layer, picture, 0, 0);
        else await replace3DPicture(layer, picture, change);
        picture.width = 0;
        picture.height = 0;
        cachedRevByLayerRef.current.set(layer.id, drawn);
      } catch (err) {
        console.warn('[3d-layer] offscreen cache render failed:', err);
      } finally {
        queued.current -= 1;
      }
    })),
    [canvas, waitForLayerItem, replace3DPicture, stampImportedImage],
  );

  const onSceneChangeRef = useRef(onSceneChange);
  onSceneChangeRef.current = onSceneChange;
  const pendingRef = useRef<{ main: string | null; exceptFor: string | null; scene: ReturnType<typeof setTimeout> | null }>({ main: null, exceptFor: null, scene: null });
  const bakeMain = useCallback(() => {
    if (renderTimerRef.current) clearTimeout(renderTimerRef.current);
    renderTimerRef.current = null;
    const latest = layersRef.current.find((l) => l.id === pendingRef.current.main && l.layerType === 'scene3d');
    if (latest) void bake3DLayerToCache(latest);
  }, [bake3DLayerToCache, layersRef]);
  const bakeOthers = useCallback(() => {
    if (syncOthersTimerRef.current) clearTimeout(syncOthersTimerRef.current);
    syncOthersTimerRef.current = null;
    for (const other of layersRef.current) {
      if (other.layerType === 'scene3d' && other.id !== pendingRef.current.exceptFor
        && (other.isVisible || (cachedRevByLayerRef.current.get(other.id) ?? 0) !== scene3dStore.getOwnRevision(other.id))) void bake3DLayerToCache(other);
    }
  }, [bake3DLayerToCache, layersRef]);
  const recordScene = useCallback(() => {
    if (pendingRef.current.scene) clearTimeout(pendingRef.current.scene);
    pendingRef.current.scene = null;
    const change = scene3dStore.takeCanvasChange();
    if (change) onSceneChangeRef.current(change);
  }, []);
  /** Before undo or redo: changes of the last moment get their place in the list first */
  const settle3DChanges = useCallback(async () => {
    recordScene();
    if (renderTimerRef.current) bakeMain();
    if (syncOthersTimerRef.current) bakeOthers();
    await queueRef.current;
  }, [bakeMain, bakeOthers, recordScene]);

  /** A finished stroke on an object goes into the undo list after the scene changes made before it, which wait for their picture */
  const afterScene = useCallback((push: () => void) => {
    const waiting = pendingRef.current.scene || renderTimerRef.current || syncOthersTimerRef.current || queued.current || waitingPaint.current;
    if (!waiting) { push(); return; }
    waitingPaint.current += 1;
    const before = settle3DChanges();
    queueRef.current = before.then(() => { waitingPaint.current -= 1; push(); });
  }, [settle3DChanges]);

  // The canvas's own scene: a change is a step once it has settled
  useEffect(() => scene3dStore.subscribe(() => {
    const pending = pendingRef.current;
    if (pending.scene) clearTimeout(pending.scene);
    pending.scene = setTimeout(recordScene, 200);
  }), [recordScene]);

  // Debounced offscreen cache refresh when the active independent 3D layer mutates (0 idle redraws)
  useEffect(() => {
    const unsub = scene3dStore.subscribe(() => {
      const lid = scene3dStore.getActiveLayerId();
      if (lid && !layersRef.current.some((l) => l.id === lid && l.layerType === 'scene3d')) return;
      if (lid && (cachedRevByLayerRef.current.get(lid) ?? 0) !== scene3dStore.getOwnRevision(lid)) {
        if (renderTimerRef.current) clearTimeout(renderTimerRef.current);
        pendingRef.current.main = lid;
        renderTimerRef.current = setTimeout(bakeMain, 200);
      }
      // Unified 3D perspective: when camera synced to sibling 3D layers, rebake them so all 3D layers share one horizon
      const camRev = scene3dStore.getCameraSyncRevision();
      if (camRev !== lastCamSyncRevRef.current) {
        lastCamSyncRevRef.current = camRev;
        if (syncOthersTimerRef.current) clearTimeout(syncOthersTimerRef.current);
        pendingRef.current.exceptFor = lid;
        syncOthersTimerRef.current = setTimeout(bakeOthers, 280);
      }
    });
    return () => {
      unsub();
      if (renderTimerRef.current) clearTimeout(renderTimerRef.current);
      if (syncOthersTimerRef.current) clearTimeout(syncOthersTimerRef.current);
    };
  }, [layersRef, bakeMain, bakeOthers]);

  /** Create a new independent 3D layer (defaults to reference-only `includeInExport: false`) */
  const create3DLayer = useCallback(
    async (opts?: { name?: string; seedScene?: Scene3D; openPanel?: boolean }) => {
      if (!canvas || !onCreateLayer) return null;
      const count = layersRef.current.filter((l) => l.layerType === 'scene3d').length + 1;
      const baseName = opts?.name ?? t.layers.default3DName.replace('{n}', String(count));
      const seed = opts?.seedScene ?? (() => {
        const s = createDefaultScene(canvas.width, canvas.height);
        s.overlay.visible = true;
        if (layersRef.current.some((l) => l.layerType === 'scene3d')) s.camera = scene3dStore.sharedCamera() ?? s.camera;
        const lens = rulerLens();
        if (lens) s.camera.lens = lens;
        return s;
      })();
      const sceneKey = `scene3d_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const created = await onCreateLayer(baseName, 'normal', 'scene3d', activeLayer?.id ?? null, null, {
        meta: {
          scene3d: {
            sceneKey,
            includeInExport: false,
            style: seed.overlay.style,
            cacheVersion: 1,
            sceneData: seed as unknown as Record<string, unknown>,
          },
        },
        select: true,
      });
      if (!created) return null;
      scene3dStore.setLayerScene(created.id, seed);
      scene3dStore.setActiveLayer(created.id, seed);
      await bake3DLayerToCache(created, seed);
      if (opts?.openPanel !== false) onOpen3DPanel?.();
      return created;
    },
    [canvas, onCreateLayer, layersRef, activeLayer?.id, t.layers.default3DName, bake3DLayerToCache, onOpen3DPanel],
  );

  /** Toggle whether an independent 3D layer is included in flat image exports */
  const toggle3DLayerExport = useCallback(
    async (layer: LayerModel) => {
      if (layer.layerType !== 'scene3d' || !onUpdateLayerProps) return;
      const prev = layer.meta?.scene3d;
      const nextInclude = prev?.includeInExport !== true;
      await onUpdateLayerProps(layer.id, {
        meta: {
          ...(layer.meta ?? {}),
          scene3d: {
            sceneKey: prev?.sceneKey || `scene3d_${layer.id}`,
            style: prev?.style ?? 'shaded',
            cacheVersion: (prev?.cacheVersion ?? 0) + 1,
            ...(prev?.sceneData ? { sceneData: prev.sceneData } : {}),
            includeInExport: nextInclude,
          },
        },
      });
    },
    [onUpdateLayerProps],
  );

  /** One-click rasterize: bake latest high-res 3D render and convert layerType to 'raster' in place */
  const rasterize3DLayer = useCallback(
    async (layer: LayerModel) => {
      if (layer.layerType !== 'scene3d' || !onUpdateLayerProps) return;
      await bake3DLayerToCache(layer);
      const scene = JSON.parse(JSON.stringify(scene3dStore.getForLayer(layer.id, broughtScene(layer)))) as Scene3D;
      await onUpdateLayerProps(layer.id, { layerType: 'raster' });
      onRasterized(layer.id, scene);
      scene3dStore.deleteLayer(layer.id);
    },
    [bake3DLayerToCache, onUpdateLayerProps, onRasterized],
  );

  /**
   * One-click 3-layer split (Lineart + Cel 2-Tone Shadow + Base Fill) from either a 3D layer or
   * the currently active 3D scene.
   */
  const split3DToLayers = useCallback(
    asOneStep(async (layer?: LayerModel | null) => {
      if (!canvas || !onCreateLayer) return;
      const baseScene = layer?.layerType === 'scene3d'
        ? scene3dStore.getForLayer(layer.id, broughtScene(layer))
        : scene3dStore.get();
      const { lens } = baseScene.camera;
      const anchorId = layer?.id ?? activeLayer?.id ?? null;
      const prefix = layer?.name || t.reference3d.layerName;

      // 1. Flat Unlit Base Color layer (normal) — clean anime flat base ready for cel shadow & lineart multiply
      const flatScene: Scene3D = {
        ...JSON.parse(JSON.stringify(baseScene)),
        light: {
          ...baseScene.light,
          receiveLight: false,
          shadows: false,
          outlineEnabled: false,
        },
      };
      const basePic = await renderScenePicture({
        scene: flatScene,
        lens,
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        outWidth: canvas.width,
        outHeight: canvas.height,
        style: 'shaded',
      });
      const baseLayer = await onCreateLayer(`${prefix} · ${t.reference3d.splitBase}`, 'normal', 'raster', anchorId);
      if (baseLayer && (await waitForLayerItem(baseLayer.id))) {
        await stampImportedImage(baseLayer, basePic, 0, 0);
      }
      basePic.width = 0;
      basePic.height = 0;

      // 2. Cel 2-Tone Shadow layer (multiply)
      const celScene: Scene3D = {
        ...JSON.parse(JSON.stringify(baseScene)),
        light: { ...baseScene.light, shading: 'cel2', sharpness: 1, receiveLight: true },
      };
      const celRaw = await renderScenePicture({
        scene: celScene,
        lens,
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        outWidth: canvas.width,
        outHeight: canvas.height,
        style: 'shaded',
      });
      const shadowCanvas = extractCelShadowCanvas(celRaw, baseScene.light.shadowColor);
      celRaw.width = 0;
      celRaw.height = 0;
      const shadowLayer = await onCreateLayer(`${prefix} · ${t.reference3d.splitShadow}`, 'multiply', 'raster', baseLayer?.id ?? anchorId);
      if (shadowLayer && (await waitForLayerItem(shadowLayer.id))) {
        await stampImportedImage(shadowLayer, shadowCanvas, 0, 0);
      }
      shadowCanvas.width = 0;
      shadowCanvas.height = 0;

      // 3. Crisp Lineart layer (multiply)
      const linePic = await renderScenePicture({
        scene: baseScene,
        lens,
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        outWidth: canvas.width,
        outHeight: canvas.height,
        style: 'lineart',
      });
      const lineLayer = await onCreateLayer(`${prefix} · ${t.reference3d.splitLineart}`, 'multiply', 'raster', shadowLayer?.id ?? baseLayer?.id ?? anchorId);
      if (lineLayer && (await waitForLayerItem(lineLayer.id))) {
        await stampImportedImage(lineLayer, linePic, 0, 0);
      }
      linePic.width = 0;
      linePic.height = 0;
      void layerManagerRef;
    }),
    [canvas, onCreateLayer, activeLayer?.id, t.reference3d, waitForLayerItem, stampImportedImage, layerManagerRef],
  );

  return {
    settle3DChanges,
    afterScene,
    create3DLayer,
    toggle3DLayerExport,
    rasterize3DLayer,
    split3DToLayers,
    bake3DLayerToCache,
  };
}

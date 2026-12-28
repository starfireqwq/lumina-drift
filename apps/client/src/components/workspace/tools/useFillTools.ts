import { getSelectionMaskAlpha, type SelectionMaskData } from '@atelier/shared';
import { useEffect, useRef, useState } from 'react';
import { loadReferenceLayerIds, referenceLayersKey } from '../../../engine/color/eyedropperSample';
import { BufferImageSource, Container, Graphics, RenderTexture, Sprite, Texture, type RenderOptions } from 'pixi.js';
import {
  compressTileBuffer,
  getPaintUnfilledAreaBounds,
  getTileBounds,
  hasActiveLayerEffects,
  withFolderBorders,
  hexToRgb,
  LayerModel,
  ScopedUndoOp,
  TileData,
  ToolType,
} from '@atelier/shared';
import { applyColorOutline, type OutlineSettings } from '../../../engine/colorOutline';
import { buildColorDropThresholdMap, type ColorDropThresholdMap } from '../../../engine/colorDropThresholdMap';
import { TILE_SIDE, tiledBucketFill } from '../../../engine/tiledBucketFill';
import { tiledGapClosedFill } from '../../../engine/tiledGapClosingFill';
import { clampGapPx } from '../../../engine/gapClosingFill';
import type { LayerManager, PixiLayerItem, Rect } from '../../../engine/LayerManager';
import type { CelScope, CelTarget } from '../../../engine/celScope';
import { commitsDone } from '../useCelScope';
import { LayerHierarchy } from '../../../engine/layerHierarchy';
import {
  computeBucketMaskOffload,
  computePaintUnfilledOffload,
  absorbNarrowPocketsOffload,
  computeSmartEncloseFillOffload,
} from '../../../engine/geometryFillWorkerClient';
import { wrapPoint } from '../../../engine/wrapAround';
import { RulerManager } from '../../../engine/RulerManager';
import type { AntiAliasLevel } from '../../../engine/BrushRenderer';
import { OfflineSessionStore } from '../../../services/offlineStore';
import { recordUsedColor } from '../../../services/colorHistoryStore';
import type { Point, ToolContext } from './toolContext';
import { commitInOrder, diffTilesAsync } from './asyncTiles';
import { createSpreadPlayback, SPREAD_HANDOFF_GRACE_FRAMES, spreadFrame, spreadProgress } from './colorDropSpread';
import { sampleColorDropPreview } from './colorDropThresholdPreview';

function lassoCoverage(points: { x: number; y: number }[], width: number, height: number, antialias: AntiAliasLevel) {
  let minX = width, minY = height, maxX = 0, maxY = 0;
  for (const { x, y } of points) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  minX = Math.max(0, Math.floor(minX));
  minY = Math.max(0, Math.floor(minY));
  maxX = Math.min(width, Math.ceil(maxX));
  maxY = Math.min(height, Math.ceil(maxY));
  const w = maxX - minX;
  const h = maxY - minY;
  if (w < 1 || h < 1) return null;
  const surface = document.createElement('canvas');
  surface.width = w;
  surface.height = h;
  const context = surface.getContext('2d', { willReadFrequently: true });
  if (!context) return null;
  context.beginPath();
  context.moveTo(points[0].x - minX, points[0].y - minY);
  for (let i = 1; i < points.length; i++) context.lineTo(points[i].x - minX, points[i].y - minY);
  context.closePath();
  context.fill('evenodd');
  const pixels = context.getImageData(0, 0, w, h).data;
  surface.width = 0;
  const coverage = new Uint8Array(w * h);
  let painted = false;
  for (let i = 0; i < coverage.length; i++) {
    const alpha = pixels[i * 4 + 3];
    coverage[i] = antialias === 'none' ? (alpha >= 128 ? 255 : 0)
      : antialias === 'weak' ? Math.max(0, Math.min(255, (alpha - 64) * 2))
      : antialias === 'strong' && alpha > 0 && alpha < 255 ? Math.round(alpha / 2 + 64)
      : alpha;
    painted ||= coverage[i] > 0;
  }
  return painted ? { x: minX, y: minY, w, h, coverage } : null;
}

function blendFillPixel(px: Uint8Array, i: number, rgb: ReturnType<typeof hexToRgb>, opacity: number, alphaLocked: boolean) {
  const alpha = px[i + 3];
  if (alphaLocked && alpha === 0) return false;
  const keep = 1 - opacity;
  const strength = alphaLocked ? opacity * alpha / 255 : opacity;
  const r = Math.round(rgb.r * strength + px[i] * keep);
  const g = Math.round(rgb.g * strength + px[i + 1] * keep);
  const b = Math.round(rgb.b * strength + px[i + 2] * keep);
  const a = alphaLocked ? alpha : Math.round(255 * opacity + alpha * keep);
  if (r === px[i] && g === px[i + 1] && b === px[i + 2] && a === alpha) return false;
  px[i] = r;
  px[i + 1] = g;
  px[i + 2] = b;
  px[i + 3] = a;
  return true;
}

/** Transparent colour: removes `amount` (0..1) of a premultiplied pixel. */
function eraseFillPixel(px: Uint8Array, i: number, amount: number) {
  if (!px[i + 3] || amount <= 0) return false;
  const keep = Math.max(0, 1 - amount);
  px[i] = Math.round(px[i] * keep);
  px[i + 1] = Math.round(px[i + 1] * keep);
  px[i + 2] = Math.round(px[i + 2] * keep);
  px[i + 3] = Math.round(px[i + 3] * keep);
  return true;
}

function buildReferenceEmptyChecker(
  lm: LayerManager, reference: 'current' | 'all' | 'specific' | 'none',
  refLayerId: string, groupReference: boolean, layers: readonly LayerModel[],
) {
  if (reference === 'none') return undefined;
  const composite = reference === 'all' || groupReference;
  let sources: readonly LayerModel[];
  if (composite) {
    layers = withFolderBorders(layers);
    const hierarchy = new LayerHierarchy(layers);
    const candidates = reference === 'all' ? layers : [...hierarchy.descendants(refLayerId)];
    sources = candidates.filter((layer) => hierarchy.visible(layer));
    // Group effects can extend pixels past the occupied tiles of their children.
    const group = groupReference ? hierarchy.byId.get(refLayerId) : undefined;
    if (group && [group, ...hierarchy.ancestors(group)].some((layer) => hasActiveLayerEffects(layer.meta?.effects))) return undefined;
  } else {
    const source = lm.getLayerItem(refLayerId)?.model;
    if (!source) return undefined;
    sources = [source];
  }
  const { width } = lm.getCanvasDimensions();
  const tileCols = Math.ceil(width / TILE_SIDE);
  const occupiedKeys = new Set<number>();
  for (const layer of sources) {
    if (layer.layerType === 'group') {
      if (hasActiveLayerEffects(layer.meta?.effects)) return undefined;
      continue;
    }
    if (layer.layerType !== 'raster') return undefined;
    if (composite) {
      const display = lm.getLayerItem(layer.id)?.display;
      if (display && (display.filters?.length || display.x || display.y || display.rotation ||
        display.scale.x !== 1 || display.scale.y !== 1 || display.skew.x || display.skew.y)) return undefined;
    }
    const coords = lm.occupiedTiles(layer.id);
    if (!coords) return undefined;
    for (const { col, row } of coords) occupiedKeys.add(row * tileCols + col);
  }
  return ({ x, y, w, h }: Rect) => {
    const left = Math.floor(x / TILE_SIDE);
    const right = Math.floor((x + w - 1) / TILE_SIDE);
    const bottom = Math.floor((y + h - 1) / TILE_SIDE);
    for (let row = Math.floor(y / TILE_SIDE); row <= bottom; row++) {
      for (let col = left; col <= right; col++) {
        if (occupiedKeys.has(row * tileCols + col)) return false;
      }
    }
    return true;
  };
}

export type FillReference = 'current' | 'all' | 'reference' | 'none';
export type SmartFillReference = 'current' | 'all' | 'reference';

function loadFillReference(key: string, fallback: FillReference): FillReference {
  try {
    const value = localStorage.getItem(key);
    if (value === 'specific') return 'reference';
    if (value === 'current' || value === 'all' || value === 'reference' || value === 'none') return value;
  } catch { /* defaults */ }
  return fallback;
}

/**
 * Where a fill reads its reference pixels: the target layer, every visible layer, or a list of
 * layers / folders (the marked reference layers), composited bottom to top.
 */
function makeReferenceSource(
  lm: LayerManager, layerId: string, kind: 'current' | 'all' | 'list' | 'none', listIds: readonly string[],
  layers: readonly LayerModel[],
) {
  const ids = kind === 'list' ? listIds.filter((id) => lm.isGroup(id) || lm.getLayerItem(id)) : [layerId];
  const resolved: 'current' | 'all' | 'list' | 'none' = kind === 'list' && !ids.length ? 'all' : kind;
  const order = new Map(layers.map((layer) => [layer.id, layer.sortOrder ?? 0]));
  const stack = [...ids].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
  const versionOf = (id: string) => lm.isGroup(id) ? lm.getGroupCompositeVersion(id) : String(lm.getLayerVersion(id));
  const version = () => resolved === 'all' ? String(lm.getVisibleCompositeVersion()) : stack.map(versionOf).join('|');
  const readOne = (id: string, rects: Rect[]) => lm.isGroup(id) ? lm.readGroupRegionsAsync(id, rects) : lm.readAsync(id, rects);
  const read = async (rects: Rect[]): Promise<Uint8Array[]> => {
    if (resolved === 'all') return lm.readCompositeRegionsAsync(rects, false);
    if (stack.length === 1) return readOne(stack[0], rects);
    const parts = await Promise.all(stack.map((id) => readOne(id, rects)));
    // Premultiplied "over", bottom to top
    return rects.map((_, r) => {
      const out = parts[0][r].slice();
      for (let layer = 1; layer < parts.length; layer++) {
        const src = parts[layer][r];
        if (src.length !== out.length) continue;
        for (let i = 0; i < out.length; i += 4) {
          const a = src[i + 3];
          if (!a) continue;
          const keep = 1 - a / 255;
          out[i] = Math.round(src[i] + out[i] * keep);
          out[i + 1] = Math.round(src[i + 1] + out[i + 1] * keep);
          out[i + 2] = Math.round(src[i + 2] + out[i + 2] * keep);
          out[i + 3] = Math.round(a + out[i + 3] * keep);
        }
      }
      return out;
    });
  };
  const emptyChecker = (): ((rect: Rect) => boolean) | undefined => {
    if (resolved === 'none') return () => true;
    if (resolved === 'all') return buildReferenceEmptyChecker(lm, 'all', layerId, false, layers);
    const checkers = stack.map((id) => lm.isGroup(id)
      ? buildReferenceEmptyChecker(lm, 'specific', id, true, layers)
      : buildReferenceEmptyChecker(lm, 'current', id, false, layers));
    if (checkers.some((checker) => !checker)) return undefined;
    return (rect: Rect) => checkers.every((checker) => checker!(rect));
  };
  const isEmptyGroupOnly = resolved === 'list' && stack.every((id) => lm.isGroup(id) && lm.isGroupEmpty(id));
  const name = resolved === 'all' ? '可見圖層'
    : stack.map((id) => layers.find((layer) => layer.id === id)?.name ?? id).join('、');
  return { resolved, ids: stack, version, read, emptyChecker, isEmptyGroupOnly, name };
}

/** Paint bucket (click flood fill or lasso fill, like CSP's fill sub tools) and AI smart fill. */
export function useFillTools(ctx: ToolContext) {
  const {
    canvas, layers, activeLayer, user, isAdmin, brushProps,
    pixiAppRef, viewportRef, layerManagerRef, tileEngineRef, selectionEngineRef, activeLayerRef, brushPropsRef, userRef, scopedUndoRef,
    updateUndoRedoState, commitOp, commitTilePatch, refreshLayerThumbnail, canEditPixels, warn, requestRender,
  } = ctx;

  // Which pixels the fill tools look at. 'reference' = the layers marked as reference (several
  // allowed, lightbulb in the layer panel), falling back to every visible layer when none is marked.
  // Global and remembered, so switching tools never resets it.
  const [bucketReference, setBucketReferenceState] = useState<FillReference>(() => loadFillReference('atelier_bucket_reference', 'all'));
  const setBucketReference = (value: FillReference | 'specific') => {
    const next = value === 'specific' ? 'reference' : value;
    setBucketReferenceState(next);
    try { localStorage.setItem('atelier_bucket_reference', next); } catch { /* this session only */ }
  };
  const [smartFillReference, setSmartFillReferenceState] = useState<SmartFillReference>(() => {
    const value = loadFillReference('atelier_smart_fill_reference', 'reference');
    return value === 'none' ? 'reference' : value;
  });
  const setSmartFillReference = (value: SmartFillReference) => {
    setSmartFillReferenceState(value);
    try { localStorage.setItem('atelier_smart_fill_reference', value); } catch { /* this session only */ }
  };
  /** Layers marked as reference on this canvas (kept per canvas on this device). */
  const [referenceLayerIds, setReferenceLayerIds] = useState<string[]>([]);
  const referenceKey = canvas?.id ? referenceLayersKey(canvas.id) : null;
  useEffect(() => {
    setReferenceLayerIds(canvas?.id ? loadReferenceLayerIds(canvas.id) : []);
  }, [canvas?.id]);
  const toggleReferenceLayer = (id: string) => {
    const marking = !referenceLayerIds.includes(id);
    const next = marking ? [...referenceLayerIds, id] : referenceLayerIds.filter((other) => other !== id);
    setReferenceLayerIds(next);
    if (referenceKey) {
      try { localStorage.setItem(referenceKey, JSON.stringify(next)); } catch { /* this session only */ }
    }
    if (marking) {
      // Marking a layer means "fill against this": point the fill tools at the marked layers.
      setSmartFillReference('reference');
      if (bucketReference !== 'none') setBucketReference('reference');
    }
  };
  /** Marked reference layers that still exist (rasters or folders). */
  const markedReferenceIds = (lm: LayerManager) => referenceLayerIds.filter((id) => lm.isGroup(id) || lm.getLayerItem(id));
  const [bucketTolerance, setBucketTolerance] = useState<number>(32);
  const [bucketExpand, setBucketExpand] = useState<number>(1);
  /** Click fill gap closing (px, 0 = off): a line drawing that is not quite closed still fills one shape. */
  const [bucketGap, setBucketGapState] = useState<number>(0);
  const setBucketGap = (gap: number) => setBucketGapState(clampGapPx(gap));
  /** Reference fills also take the thin slivers where lineart strokes converge or cross. */
  const [bucketFillSlivers, setBucketFillSliversState] = useState<boolean>(() => {
    try { return localStorage.getItem('atelier_bucket_fill_slivers') !== '0'; } catch { return true; }
  });
  const setBucketFillSlivers = (enabled: boolean) => {
    setBucketFillSliversState(enabled);
    try { localStorage.setItem('atelier_bucket_fill_slivers', enabled ? '1' : '0'); } catch { /* this session only */ }
  };
  // 點擊填色 (flood fill) or 套索填色 (fill the drawn lasso shape), like CSP's fill sub tools
  const [bucketMode, setBucketMode] = useState<'click' | 'lasso'>('click');
  const [lassoFillErase, setLassoFillErase] = useState(false);
  const [confirmSoloFullFill, setConfirmSoloFullFill] = useState(() => {
    try { return localStorage.getItem('atelier_confirm_solo_full_fill') === '1'; } catch { return false; }
  });
  const [fullFillLayer, setFullFillLayer] = useState<string | null>(null);
  const resolveFullFill = useRef<((accepted: boolean) => void) | null>(null);
  const finishFullFill = (accepted: boolean) => {
    const resolve = resolveFullFill.current;
    resolveFullFill.current = null;
    setFullFillLayer(null);
    resolve?.(accepted);
  };
  useEffect(() => {
    finishFullFill(false);
    return () => {
      resolveFullFill.current?.(false);
      resolveFullFill.current = null;
    };
  }, [canvas?.id, activeLayer?.id, ctx.currentTool]);
  const updateConfirmSoloFullFill = (enabled: boolean) => {
    setConfirmSoloFullFill(enabled);
    try { localStorage.setItem('atelier_confirm_solo_full_fill', enabled ? '1' : '0'); } catch { /* use the current session */ }
  };
  /** Long fill computations show a busy pill with progress (null = no percentage yet). */
  const [fillBusy, setFillBusy] = useState<{ kind: 'smartFill' | 'bucket'; progress: number | null } | null>(null);
  const fillBusySeq = useRef(0);
  const trackFillBusy = (kind: 'smartFill' | 'bucket', delayMs = 250) => {
    const seq = ++fillBusySeq.current;
    let progress: number | null = null;
    let shown = false;
    const timer = setTimeout(() => {
      if (fillBusySeq.current !== seq) return;
      shown = true;
      setFillBusy({ kind, progress });
    }, delayMs);
    return {
      progress: (fraction: number) => {
        progress = Math.max(0, Math.min(1, fraction));
        if (shown && fillBusySeq.current === seq) setFillBusy({ kind, progress });
      },
      done: () => {
        clearTimeout(timer);
        if (fillBusySeq.current === seq) setFillBusy(null);
      },
    };
  };
  // AI Smart Enclose & Fill configuration
  const [gapClosingRadius, setGapClosingRadius] = useState<number>(4);
  const [expandRadius, setExpandRadius] = useState<number>(2);

  /** Tools whose drag draws a lasso outline (finished by executeLassoFill / executeSmartFill) */
  const isLassoFill = (tool: ToolType) => tool === 'smart_fill' || (tool === 'bucket' && bucketMode === 'lasso');

  // Lasso fill (CSP 套索填充): the shape drawn with the lasso is filled with the current colour,
  // clipped by an active selection and respecting alpha lock. With the outline setting on (shared
  // with the brush), the fill colour's region gets the same outer ring, in the same op.
  const lassoFillLayer = (outline: OutlineSettings | undefined, layer: LayerModel | null, pts: Point[]) => {
    const sel = selectionEngineRef.current;
    const te = tileEngineRef.current;
    if (!sel || !canvas || !layer || !te || !layerManagerRef.current) return;
    if (pts.length < 3) return;
    if (ctx.rejectPixelEdit(layer)) return;
    if (!canEditPixels(layer)) {
      warn('請先選取自己可編輯、未鎖定的圖層，再使用套索填充。', 3000);
      return;
    }
    const props = brushPropsRef.current || brushProps;
    // The erase option or the Transparent Color (C) both make the lasso erase.
    const erasing = lassoFillErase || Boolean(props.isEraser);
    const alphaLocked = Boolean(layer.alphaLocked);
    if (erasing && alphaLocked) return;
    const item = layerManagerRef.current.getLayerItem(layer.id);
    if (!item) return;
    const mask = lassoCoverage(pts, canvas.width, canvas.height, props.antiAlias ?? 'medium');
    if (!mask) return;
    const { x: maskX, y: maskY, w: maskWidth, h: maskHeight, coverage } = mask;
    // α lock only recolours what is there: no ring around it
    const ring = outline?.enabled && !erasing && !alphaLocked ? outline : null;
    const margin = ring ? ring.width + 2 : 0;
    const x = Math.max(0, mask.x - margin);
    const y = Math.max(0, mask.y - margin);
    const w = Math.min(canvas.width, mask.x + mask.w + margin) - x;
    const h = Math.min(canvas.height, mask.y + mask.h + margin) - y;
    const coords = te.getDirtyTilesForBounds(x, y, x + w, y + h);
    const lm = layerManagerRef.current;
    const layerId = layer.id;
    const selMask = sel.hasSelection() ? sel.getMaskData() : null;
    // Read without stalling (a sparse layer stays sparse), fill on the CPU, write back; in order
    commitInOrder(
      () => lm.readAsync(layerId, [{ x, y, w, h }]).then(([px]) => {
        if (layerManagerRef.current !== lm || lm.getLayerItem(layerId) !== item || !canEditPixels(item.model)) return null;
        const locked = Boolean(item.model.alphaLocked);
        if (erasing && locked) return null;
        if (!fillLasso(px, locked)) return null;
        const diff = diffTilesAsync(lm, layerId, coords, () => lm.writeRegion(layerId, x, y, w, h, px), 'before');
        lm.syncPingPong(layerId); // queued after the reads: the next edit's baseline
        return diff;
      }),
      (res) => {
        if (!res || layerManagerRef.current !== lm || lm.getLayerItem(layerId) !== item) return;
        scopedUndoRef.current.push({
          opId: `op_lassofill_${Date.now()}`,
          userId: userRef.current?.id || 'guest',
          layerId,
          opType: 'STROKE',
          beforeTiles: res.beforeTiles,
          afterTiles: res.afterTiles,
          timestamp: Date.now(),
          desc: erasing ? '套索擦除' : '套索填色',
        });
        updateUndoRedoState();
        commitOp(layerId, 'STROKE', { tool: 'lasso_fill', tiles: res.afterTiles }, true);
        if (!erasing && res.afterTiles.length > 0) recordUsedColor(props.color);
      },
    );

    function fillLasso(px: Uint8Array, locked: boolean) {
      const rgb = hexToRgb(props.color);
      const seedCoverage = ring && !locked ? new Uint8Array(w * h) : undefined;
      let erased = false;
      for (let row = 0; row < maskHeight; row++) {
        for (let col = 0; col < maskWidth; col++) {
          const m = (coverage[row * maskWidth + col] / 255) * props.opacity * ((selMask ? getSelectionMaskAlpha(selMask, maskX + col, maskY + row) : 255) / 255);
          if (m <= 0) continue;
          const p = (maskY - y + row) * w + maskX - x + col;
          const i = p * 4;
          if (erasing) {
            erased ||= Math.round(px[i + 3] * (1 - m)) !== px[i + 3];
            for (let k = 0; k < 4; k++) px[i + k] = Math.round(px[i + k] * (1 - m));
          } else {
            blendFillPixel(px, i, rgb, m, locked);
            if (seedCoverage) seedCoverage[p] = Math.min(255, Math.round(m * 255));
          }
        }
      }
      if (ring && !locked) {
        const filled = selMask ? px.slice() : null;
        applyColorOutline(px, w, h, props.color, ring, seedCoverage);
        // The ring stays inside an active selection, like the fill
        if (filled && selMask) {
          for (let row = 0; row < h; row++) {
            for (let col = 0; col < w; col++) {
              const s = getSelectionMaskAlpha(selMask, x + col, y + row) / 255;
              if (s >= 1) continue;
              const i = (row * w + col) * 4;
              for (let k = 0; k < 4; k++) px[i + k] = Math.round(filled[i + k] + (px[i + k] - filled[i + k]) * s);
            }
          }
        }
      }
      return !erasing || erased;
    }
  };

  const unfilledStrokeRef = useRef<{ points: Point[]; layerId: string; preview: Graphics | null } | null>(null);
  const cancelPaintUnfilled = () => {
    const stroke = unfilledStrokeRef.current;
    unfilledStrokeRef.current = null;
    if (stroke?.preview && !stroke.preview.destroyed) {
      stroke.preview.destroy();
      requestRender();
    }
  };
  useEffect(() => cancelPaintUnfilled, [canvas?.id, ctx.currentTool]);

  const drawUnfilledPreview = (points: Point[], preview: Graphics) => {
    const props = brushPropsRef.current ?? brushProps;
    const radius = Math.max(1, props.size / 2);
    const start = points[0];
    preview.clear();
    if (points.length === 1) {
      preview.circle(start.x, start.y, radius).fill({ color: props.color, alpha: 0.35 });
    } else {
      preview.moveTo(start.x, start.y);
      for (let i = 1; i < points.length; i++) preview.lineTo(points[i].x, points[i].y);
      preview.stroke({ color: props.color, alpha: 0.35, width: radius * 2, cap: 'round', join: 'round' });
    }
    requestRender();
  };

  const startPaintUnfilled = (local: Point, targetLayer: LayerModel): boolean => {
    if (ctx.rejectPixelEdit(targetLayer)) return false;
    if (!canEditPixels(targetLayer)) {
      warn('請先選取自己可編輯、未鎖定的圖層，再使用間隙填充筆。', 3000);
      return false;
    }
    cancelPaintUnfilled();
    const world = viewportRef.current?.canvasContainer;
    const preview = world ? world.addChild(new Graphics()) : null;
    const points = [local];
    unfilledStrokeRef.current = { points, layerId: targetLayer.id, preview };
    if (preview) drawUnfilledPreview(points, preview);
    return true;
  };

  const movePaintUnfilled = (local: Point): void => {
    const stroke = unfilledStrokeRef.current;
    if (!stroke) return;
    const last = stroke.points[stroke.points.length - 1];
    if ((local.x - last.x) ** 2 + (local.y - last.y) ** 2 < 1.5 ** 2) return;
    stroke.points.push(local);
    if (stroke.preview && !stroke.preview.destroyed) drawUnfilledPreview(stroke.points, stroke.preview);
  };

  const finishPaintUnfilled = (): boolean => {
    const stroke = unfilledStrokeRef.current;
    if (!stroke) return false;
    cancelPaintUnfilled();
    const { layerId, points } = stroke;
    const lm = layerManagerRef.current;
    const te = tileEngineRef.current;
    const item = lm?.getLayerItem(layerId);
    if (!canvas || !lm || !te || !item || !canEditPixels(item.model)) return true;
    const { width, height } = canvas;
    const props = brushPropsRef.current ?? brushProps;
    const opacity = Math.max(0, Math.min(1, props.opacity));
    const options = {
      brushRadius: Math.max(1, props.size / 2),
      gapClosingRadius, expandRadius, lineThreshold: Math.max(32, 255 - bucketTolerance),
    };
    const roi = getPaintUnfilledAreaBounds(points, width, height, options);
    if (!roi || opacity === 0) return true;
    const { minX: x, minY: y, maxX, maxY } = roi;
    const w = maxX - x + 1, h = maxY - y + 1;
    if (lm.deviceProfile.isConstrained && w * h > 4_194_304) return true;
    const selection = selectionEngineRef.current;
    const selectionMask = selection?.hasSelection() ? selection.getMaskData() : null;
    const rgb = hexToRgb(props.color);
    const reference = bucketReference === 'none' ? 'current' : bucketReference;
    const isTargetReady = () => layerManagerRef.current === lm && lm.getLayerItem(layerId) === item && canEditPixels(item.model);

    commitInOrder(async () => {
      if (!isTargetReady()) return null;
      const rects = [{ x, y, w, h }];
      const source = makeReferenceSource(lm, layerId, reference === 'reference' ? 'list' : reference,
        markedReferenceIds(lm), ctx.layersRef.current);
      if (source.isEmptyGroupOnly) return null;
      const version = source.version();
      const readEdit = lm.readAsync(layerId, rects);
      const readReference = source.resolved === 'current' ? readEdit : source.read(rects);
      const [[refPixels], [editPixels]] = await Promise.all([readReference, readEdit]);
      const unchanged = () => source.resolved === 'current' || version === source.version();
      if (!isTargetReady() || !unchanged()) return null;
      const mask = await computePaintUnfilledOffload(
        points.map((p) => ({ x: p.x - x, y: p.y - y })),
        refPixels,
        w,
        h,
        {
          ...options,
          editPixels: source.resolved === 'current' ? undefined : editPixels,
        },
        { transferRef: source.resolved !== 'current' },
      );
      if (!isTargetReady() || !unchanged()) return null;
      if (!mask.activePixelCount) return null;

      const alphaLocked = Boolean(item.model.alphaLocked);
      let left = w, top = h, right = -1, bottom = -1;
      for (let row = mask.bounds.minY; row <= mask.bounds.maxY; row++) {
        for (let col = mask.bounds.minX; col <= mask.bounds.maxX; col++) {
          const i = row * w + col;
          if (!mask.data[i]) continue;
          const coverage = selectionMask ? getSelectionMaskAlpha(selectionMask, x + col, y + row) : 255;
          if (!coverage || !blendFillPixel(editPixels, i * 4, rgb, opacity * coverage / 255, alphaLocked)) continue;
          left = Math.min(left, col);
          right = Math.max(right, col);
          top = Math.min(top, row);
          bottom = Math.max(bottom, row);
        }
      }
      if (right < left) return null;
      const patchX = x + left, patchY = y + top;
      const patchW = right - left + 1, patchH = bottom - top + 1;
      const pixels = new Uint8Array(patchW * patchH * 4);
      for (let row = 0; row < patchH; row++) {
        const from = ((top + row) * w + left) * 4;
        pixels.set(editPixels.subarray(from, from + patchW * 4), row * patchW * 4);
      }
      const coords = te.getDirtyTilesForBounds(patchX, patchY, patchX + patchW, patchY + patchH);
      const diff = diffTilesAsync(lm, layerId, coords, () => lm.writeRegion(layerId, patchX, patchY, patchW, patchH, pixels));
      lm.syncPingPong(layerId);
      return diff;
    }, (res) => {
      if (!res || layerManagerRef.current !== lm || lm.getLayerItem(layerId) !== item) return;
      const timestamp = Date.now();
      const op: ScopedUndoOp = {
        opId: `op_paintunfilled_${timestamp}`,
        userId: userRef.current?.id || 'guest',
        layerId,
        opType: 'STROKE',
        beforeTiles: res.beforeTiles,
        afterTiles: res.afterTiles,
        timestamp,
        desc: '間隙填充筆',
      };
      scopedUndoRef.current.push(op);
      updateUndoRedoState();
      refreshLayerThumbnail(layerId);
      commitOp(layerId, 'STROKE', { tool: 'paint_unfilled', tiles: res.afterTiles }, true);
      if (res.afterTiles.length > 0) recordUsedColor(props.color);
    });
    return true;
  };

  // AI Smart Enclose & Fill (Auto-Flatting) Execution
  const smartFillLayer = (activeLayer: LayerModel | null, pts: Point[], refIds: (lm: LayerManager) => string[] = markedReferenceIds) => {
    if (
      !selectionEngineRef.current ||
      !canvas ||
      !activeLayer ||
      !layerManagerRef.current ||
      !tileEngineRef.current ||
      !pixiAppRef.current
    ) {
      return;
    }

    if (pts.length < 3) return;

    if (ctx.rejectPixelEdit(activeLayer)) return;
    if (activeLayer.isLocked) {
      warn('⚠️ 此圖層目前已被鎖定，無法進行智能填色！', 3000);
      return;
    }

    if (OfflineSessionStore.isOfflineCanvas(canvas.id)) {
      if (!canEditPixels(activeLayer)) {
        warn('⚠️ 請選取未鎖定且可繪製的圖層，再使用智能填色。', 3000);
        return;
      }
    } else {
      const isPublicUnclaimed = Boolean(activeLayer.isPublic || !activeLayer.ownerId);
      if (isPublicUnclaimed && !isAdmin) {
        warn('📢 此圖層為公開圖層，請先在右側圖層面板點擊「接管此圖層」後方可填色！', 3500);
        return;
      }
      const isOwner = Boolean(user?.id && activeLayer.ownerId === user.id);
      if (!isOwner && !isAdmin && activeLayer.aclMode !== 'shared_all') {
        warn('⚠️ 您不是此圖層的擁有者，無法在此圖層填色！', 3000);
        return;
      }
    }

    const activeItem = layerManagerRef.current.getLayerItem(activeLayer.id);
    if (!activeItem) return;

    const lm = layerManagerRef.current;
    const te = tileEngineRef.current;
    const layerId = activeLayer.id;
    // Marked reference layers (several allowed); none marked → every visible layer.
    const refSource = makeReferenceSource(lm, layerId, smartFillReference === 'reference' ? 'list' : smartFillReference,
      refIds(lm), ctx.layersRef.current);
    const refLayerId = refSource.resolved === 'all' ? undefined : refSource.ids.join(',');
    const refName = refSource.name;
    const rgb = hexToRgb(brushProps.color);
    const alpha = Math.max(0.05, Math.min(1, brushProps.opacity));
    // Transparent colour (C): enclose & erase
    const erase = Boolean(brushProps.isEraser);
    const padding = Math.max(8, (gapClosingRadius + expandRadius) * 2);
    const minX = Math.max(0, Math.floor(Math.min(...pts.map((p) => p.x)) - padding));
    const minY = Math.max(0, Math.floor(Math.min(...pts.map((p) => p.y)) - padding));
    const maxX = Math.min(canvas.width - 1, Math.ceil(Math.max(...pts.map((p) => p.x)) + padding));
    const maxY = Math.min(canvas.height - 1, Math.ceil(Math.max(...pts.map((p) => p.y)) + padding));
    const w = maxX - minX + 1;
    const h = maxY - minY + 1;
    if (w <= 0 || h <= 0) return;
    if (lm.deviceProfile.isConstrained && w * h > 4_194_304) return;

    const canvasEdges = { left: minX === 0, top: minY === 0, right: maxX === canvas.width - 1, bottom: maxY === canvas.height - 1 };
    const busy = trackFillBusy('smartFill');
    commitInOrder(async () => {
      try {
        return await smartFillBody();
      } finally {
        busy.done();
      }
    }, (result) => applySmartFill(result));
    const smartFillBody = async () => {
      if (layerManagerRef.current !== lm || lm.getLayerItem(layerId) !== activeItem) return null;
      const rects = [{ x: minX, y: minY, w, h }];
      if (refSource.isEmptyGroupOnly) return null;
      const version = refSource.version();
      const [refPixels] = refSource.resolved === 'all'
        ? await lm.readCompositeRegionsAsync(rects, true)
        : await refSource.read(rects);
      const current = () => layerManagerRef.current === lm && lm.getLayerItem(layerId) === activeItem &&
        (refSource.resolved === 'current' || version === refSource.version());
      if (!current()) return null;
      const fill = await computeSmartEncloseFillOffload(
        pts.map((p) => ({ x: p.x - minX, y: p.y - minY })),
        refPixels,
        w,
        h,
        { gapClosingRadius, expandRadius, lineThreshold: 180, isWhiteBackgroundLineart: refLayerId ? undefined : true, canvasEdges },
        { transferInput: true, onProgress: (f) => busy.progress(0.1 + f * 0.8) },
      );
      if (!current() || !fill.activePixelCount) return null;
      const bounds = {
        minX: fill.bounds.minX + minX, minY: fill.bounds.minY + minY,
        maxX: fill.bounds.maxX + minX, maxY: fill.bounds.maxY + minY,
      };
      const pw = bounds.maxX - bounds.minX + 1;
      const ph = bounds.maxY - bounds.minY + 1;
      const [pixels] = await lm.readAsync(layerId, [{ x: bounds.minX, y: bounds.minY, w: pw, h: ph }]);
      if (!current()) return null;
      for (let y = 0; y < ph; y++) {
        for (let x = 0; x < pw; x++) {
          if (!fill.data[(y + fill.bounds.minY) * w + x + fill.bounds.minX]) continue;
          const i = (y * pw + x) * 4;
          if (erase) {
            eraseFillPixel(pixels, i, alpha);
            continue;
          }
          pixels[i] = Math.round(rgb.r * alpha + pixels[i] * (1 - alpha));
          pixels[i + 1] = Math.round(rgb.g * alpha + pixels[i + 1] * (1 - alpha));
          pixels[i + 2] = Math.round(rgb.b * alpha + pixels[i + 2] * (1 - alpha));
          pixels[i + 3] = Math.round(255 * alpha + pixels[i + 3] * (1 - alpha));
        }
      }
      const coords = te.getDirtyTilesForBounds(bounds.minX, bounds.minY, bounds.maxX + 1, bounds.maxY + 1);
      const diff = diffTilesAsync(lm, layerId, coords, () => lm.writeRegion(layerId, bounds.minX, bounds.minY, pw, ph, pixels));
      lm.syncPingPong(layerId);
      return { ...(await diff), bounds };
    };
    const applySmartFill = (result: Awaited<ReturnType<typeof smartFillBody>>) => {
      if (!result || layerManagerRef.current !== lm) return;
      const { beforeTiles, afterTiles, bounds } = result;
      if (user) {
        scopedUndoRef.current.push({
          opId: `op_fill_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          userId: user.id, layerId, opType: 'SMART_FILL', beforeTiles, afterTiles,
          timestamp: Date.now(), desc: `${erase ? "智能線稿擦除" : "智能線稿填色"} (${refName})`,
        });
        updateUndoRedoState();
      }
      commitOp(layerId, 'SMART_FILL', { tiles: afterTiles, refLayerId, color: brushProps.color, bounds }, true);
      if (afterTiles.length > 0 && !erase) recordUsedColor(brushProps.color);
    };
  };

  type BucketLayerManager = NonNullable<typeof layerManagerRef.current>;
  interface BucketRegion {
    maskArray: Uint8Array | null;
    tiledMask: Awaited<ReturnType<typeof tiledBucketFill>>;
    bounds: { minX: number; minY: number; maxX: number; maxY: number };
    tiled: boolean;
    coverageAt?: (x: number, y: number) => number;
  }
  /** ColorDrop (v1.6.0 Phase 2.3) fills with the dragged color and its own threshold. */
  interface BucketFillOverrides {
    color?: string;
    tolerance?: number;
    opacity?: number;
    fromColorDrop?: boolean;
    /** ColorDrop: look at this reference instead of the bucket's ('all' = every visible layer) */
    reference?: BucketReferenceOverride;
    /** ColorDrop: close line gaps up to 2 × gap px (instead of the bucket's own gap) */
    gap?: number;
    /** ColorDrop: grow the fill this many px under the line art (instead of the bucket's expand) */
    expand?: number;
    /** ColorDrop: the fill spreads out from the drop point before it lands */
    spread?: boolean;
    /** Ends the pending ripple when the first spread frame draws or the fill gives up. */
    onSettled?: () => void;
    /** Told what would be filled before it is; false leaves the layer alone (no question about the whole canvas) */
    accept?: (region: { bounds: BucketRegion['bounds']; wholeCanvas: boolean }) => boolean;
  }
  type BucketReferenceOverride = { kind: 'all' } | { kind: 'reference' } | { kind: 'specific'; refLayerId: string } | { kind: 'list'; ids: string[] };

  /** Bucket reference settings resolved for a target layer. */
  const resolveBucketReference = (lm: BucketLayerManager, layerId: string, override?: BucketReferenceOverride) => {
    const layersNow = ctx.layersRef.current;
    if (override?.kind === 'all') return makeReferenceSource(lm, layerId, 'all', [], layersNow);
    if (override?.kind === 'reference') return makeReferenceSource(lm, layerId, 'list', markedReferenceIds(lm), layersNow);
    if (override?.kind === 'specific') return makeReferenceSource(lm, layerId, 'list', [override.refLayerId], layersNow);
    if (override?.kind === 'list') return makeReferenceSource(lm, layerId, 'list', override.ids, layersNow);
    return makeReferenceSource(lm, layerId, bucketReference === 'reference' ? 'list' : bucketReference,
      markedReferenceIds(lm), layersNow);
  };

  const bucketRegionSource = (
    lm: BucketLayerManager, layerId: string, activeItem: PixiLayerItem, click: { x: number; y: number },
    wrap: boolean, W: number, H: number, override?: BucketReferenceOverride,
  ) => {
    const source = resolveBucketReference(lm, layerId, override);
    const reference = source.resolved;
    const tiled = !lm.allowFullCanvasTextures || W * H >= 16_000_000;
    const version = source.version();
    const current = () => layerManagerRef.current === lm && lm.getLayerItem(layerId) === activeItem &&
      version === source.version();
    const ruler = RulerManager.getInstance();
    const seeds = ruler.state.mode === 'symmetry'
      ? ruler.getSymmetryPoints(click).map(({ x, y }) => ({ x: Math.round(x), y: Math.round(y) }))
      : [click];
    const key = JSON.stringify([layerId, reference, source.ids, version, W, H, click, wrap, tiled, seeds]);
    const emptyChecker = source.emptyChecker;
    const read = source.read;
    return { reference, tiled, current, seeds, key, emptyChecker, read };
  };

  type ThresholdSession = {
    lm: BucketLayerManager;
    activeItem: PixiLayerItem;
    key: string;
    current: () => boolean;
    retained: boolean;
    pending: Promise<ColorDropThresholdMap | null>;
    map: ColorDropThresholdMap | null;
    tolerance: number;
    revealFrameId: number;
    endRipple?: () => void;
  };
  const thresholdPreviewRef = useRef<ThresholdSession | null>(null);
  const commitPreviewRef = useRef<ThresholdSession | null>(null);

  /** Reference pixels → flood mask around the seed, shared by both exact commit paths. */
  const computeBucketRegion = async (
    source: ReturnType<typeof bucketRegionSource>, tolerance: number, wrap: boolean, W: number, H: number,
    extra: { gap?: number; expand?: number },
  ): Promise<BucketRegion | null> => {
    const expand = extra.expand ?? bucketExpand;
    const { tiled, current, seeds, emptyChecker, read } = source;
    let maskArray: Uint8Array | null = null;
    let tiledMask: Awaited<ReturnType<typeof tiledBucketFill>> = null;
    let bounds = { minX: 0, minY: 0, maxX: W - 1, maxY: H - 1 };
    if (!current()) return null;
    const isRectEmpty = emptyChecker();
    if (!isRectEmpty?.({ x: 0, y: 0, w: W, h: H })) {
      if (tiled) {
        const readOne = async (rect: Rect) => (await read([rect]))[0];
        // Gap closing a tile at a time; falls back to the plain fill (thin strip, seamless tiling)
        const gapFill = extra.gap && extra.gap > 0 && !wrap
          ? await tiledGapClosedFill(W, H, seeds, tolerance, extra.gap, expand, readOne, current, { isRectEmpty })
          : null;
        if (!current()) return null;
        const fill = gapFill ?? await tiledBucketFill(W, H, seeds, tolerance, expand, wrap, readOne, current, { isRectEmpty });
        if (!fill || !current()) return null;
        bounds = fill.bounds;
        if (!fill.coversCanvas) tiledMask = fill;
      } else {
        const [pixels] = await read([{ x: 0, y: 0, w: W, h: H }]);
        if (!current()) return null;
        const fill = await computeBucketMaskOffload(pixels, W, H, seeds, tolerance, expand, wrap, {
          transferInput: true,
          gap: extra.gap,
        });
        if (!fill || !current()) return null;
        maskArray = fill.data;
        bounds = fill.bounds;
      }
    }
    return { maskArray, tiledMask, bounds, tiled };
  };

  /**
   * Adds the narrow pockets next to a reference fill (where two strokes converge or cross) to the
   * region. Reads the reference around the fill once; returns null when nothing changes.
   */
  const absorbRegionSlivers = async (
    source: ReturnType<typeof bucketRegionSource>, region: BucketRegion, seed: Point, tolerance: number,
    W: number, H: number, constrained: boolean,
  ): Promise<BucketRegion | null> => {
    if (!region.maskArray && !region.tiledMask) return null;
    // About 8 px at 6000 px: pockets thinner than ~17 px everywhere are absorbed.
    const radius = Math.max(3, Math.min(24, Math.round(Math.min(W, H) / 750)));
    const margin = radius * 3;
    const b = region.bounds;
    const rect = {
      x: Math.max(0, b.minX - margin), y: Math.max(0, b.minY - margin),
      w: 0, h: 0,
    };
    rect.w = Math.min(W - 1, b.maxX + margin) - rect.x + 1;
    rect.h = Math.min(H - 1, b.maxY + margin) - rect.y + 1;
    if (rect.w <= 0 || rect.h <= 0 || rect.w * rect.h > (constrained ? 8_000_000 : 40_000_000)) return null;
    if (seed.x < rect.x || seed.y < rect.y || seed.x >= rect.x + rect.w || seed.y >= rect.y + rect.h) return null;
    const [pixels] = await source.read([rect]);
    if (!source.current() || pixels?.length !== rect.w * rect.h * 4) return null;
    let mask: Uint8Array;
    if (region.tiledMask) mask = region.tiledMask.maskFor(rect);
    else {
      mask = new Uint8Array(rect.w * rect.h);
      for (let row = 0; row < rect.h; row++) {
        const from = (rect.y + row) * W + rect.x;
        mask.set(region.maskArray!.subarray(from, from + rect.w), row * rect.w);
      }
    }
    const before = mask.slice();
    const s = ((seed.y - rect.y) * rect.w + seed.x - rect.x) * 4;
    const result = await absorbNarrowPocketsOffload(pixels, mask, rect.w, rect.h, {
      seed: [pixels[s], pixels[s + 1], pixels[s + 2], pixels[s + 3]],
      tolerance, radius, expand: bucketExpand,
      canvasEdges: { left: rect.x === 0, top: rect.y === 0, right: rect.x + rect.w === W, bottom: rect.y + rect.h === H },
    });
    if (!result.added || !source.current()) return null;
    const extra = new Uint8Array(rect.w * rect.h);
    const bounds = { ...region.bounds };
    for (let row = 0; row < rect.h; row++) {
      for (let col = 0; col < rect.w; col++) {
        const i = row * rect.w + col;
        if (!result.mask[i] || before[i]) continue;
        extra[i] = 255;
        const x = rect.x + col;
        const y = rect.y + row;
        if (x < bounds.minX) bounds.minX = x;
        if (x > bounds.maxX) bounds.maxX = x;
        if (y < bounds.minY) bounds.minY = y;
        if (y > bounds.maxY) bounds.maxY = y;
      }
    }
    const extraAt = (x: number, y: number) => x >= rect.x && y >= rect.y && x < rect.x + rect.w && y < rect.y + rect.h
      ? extra[(y - rect.y) * rect.w + x - rect.x] : 0;
    const coverageAt = region.coverageAt
      ? ((base) => (x: number, y: number) => extraAt(x, y) || base(x, y))(region.coverageAt)
      : undefined;
    if (region.maskArray) {
      const maskArray = region.maskArray;
      for (let row = 0; row < rect.h; row++) {
        for (let col = 0; col < rect.w; col++) {
          if (extra[row * rect.w + col]) maskArray[(rect.y + row) * W + rect.x + col] = 255;
        }
      }
      return { ...region, maskArray, bounds, coverageAt };
    }
    const base = region.tiledMask!;
    const overlaps = (r: Rect) => r.x < rect.x + rect.w && r.y < rect.y + rect.h && r.x + r.w > rect.x && r.y + r.h > rect.y;
    const tiledMask: NonNullable<BucketRegion['tiledMask']> = {
      ...base,
      coversCanvas: false,
      bounds,
      isRectEmpty: (r) => base.isRectEmpty(r) && !overlaps(r),
      isRectFull: (r) => base.isRectFull(r),
      maskFor: (r) => {
        const out = base.maskFor(r);
        if (!overlaps(r)) return out;
        const x0 = Math.max(r.x, rect.x), x1 = Math.min(r.x + r.w, rect.x + rect.w);
        const y0 = Math.max(r.y, rect.y), y1 = Math.min(r.y + r.h, rect.y + rect.h);
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            if (extra[(y - rect.y) * rect.w + x - rect.x]) out[(y - r.y) * r.w + x - r.x] = 255;
          }
        }
        return out;
      },
    };
    return { ...region, tiledMask, bounds, coverageAt };
  };

  // Paint Bucket (Flood Fill) Tool — also the ColorDrop commit (overrides)
  const bucketFillLayer = (screenX: number, screenY: number, targetLayer: LayerModel, overrides: BucketFillOverrides = {}) => {
    let cached = overrides.fromColorDrop ? commitPreviewRef.current : null;
    if (cached) commitPreviewRef.current = null;
    const reject = () => {
      if (cached) cached.retained = false;
      overrides.onSettled?.();
    };
    if (ctx.rejectPixelEdit(targetLayer)) return reject();
    if (!canvas || resolveFullFill.current || !layerManagerRef.current || !viewportRef.current || !tileEngineRef.current || !pixiAppRef.current) return reject();
    const activeItem = layerManagerRef.current.getLayerItem(targetLayer.id);
    if (!activeItem) return reject();

    const local = viewportRef.current.screenToCanvas(screenX, screenY);
    const wrap = ctx.wrapAroundRef.current;
    const pixel = { x: Math.round(local.x), y: Math.round(local.y) };
    const { x: clickX, y: clickY } = wrap ? wrapPoint(pixel.x, pixel.y, canvas.width, canvas.height) : pixel;
    if (clickX < 0 || clickX >= canvas.width || clickY < 0 || clickY >= canvas.height) return reject();

    const lm = layerManagerRef.current;
    const te = tileEngineRef.current;
    const layerId = targetLayer.id;
    const W = canvas.width;
    const H = canvas.height;
    const color = overrides.color ?? brushProps.color;
    // Transparent colour (C): the bucket erases the region instead (ColorDrop always paints its colour).
    const erase = !overrides.color && Boolean(brushProps.isEraser);
    const opacity = overrides.opacity ?? brushProps.opacity;
    const tolerance = overrides.tolerance ?? bucketTolerance;
    const gap = overrides.gap ?? bucketGap;
    const exactThreshold = !(overrides.expand ?? bucketExpand) && !(gap > 0 && !wrap);
    if (cached && !exactThreshold) {
      cached.retained = false;
      cached = null;
    }
    const fillLabel = overrides.fromColorDrop ? 'ColorDrop 填色' : erase ? '油漆桶擦除' : '油漆桶填充';
    const reference = resolveBucketReference(lm, layerId, overrides.reference).resolved;
    const sel = selectionEngineRef.current;
    const confirmWholeCanvas = !OfflineSessionStore.isOfflineCanvas(canvas.id) || confirmSoloFullFill;

    // Read → flood fill → paint → before/after, one fill after another (two quick clicks never
    // both read the layer from before the first). Reads never stall the page (they used to read the
    // whole layer synchronously: 305 MB at 10000×8000), and a sparse layer stays sparse.
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      overrides.onSettled?.();
    };
    let spreadHandle: ReturnType<typeof startFillSpread> = null;
    // ColorDrop shows its own ripple while it works.
    const busy = overrides.fromColorDrop ? null : trackFillBusy('bucket', 400);
    commitInOrder(async () => {
      try {
        const result = await fillBody();
        if (spreadHandle && result) {
          spreadHandle.bindCommittedVersion(activeItem.version);
          spreadHandle = null;
        }
        return result;
      } finally {
        busy?.done();
        if (cached) cached.retained = false;
        settle();
        spreadHandle?.cleanup();
      }
    }, (res) => applyFill(res));
    const fillBody = async () => {
      if (layerManagerRef.current !== lm) return null;
      const selection = sel?.hasSelection() ? sel.getSelection() : null;
      const selectionMask = selection ? sel?.getMaskData() : null;
      if (reference !== 'none' && selectionMask && !getSelectionMaskAlpha(selectionMask, clickX, clickY)) return null;
      const source = bucketRegionSource(lm, layerId, activeItem, { x: clickX, y: clickY }, wrap, W, H, overrides.reference);
      let region: BucketRegion | null = null;
      // Gap closing can change connectivity and expansion can grow beyond the flood. The live
      // preview shows the plain flood for these settings, and the release still computes the exact mask.
      if (exactThreshold && cached?.lm === lm && cached.activeItem === activeItem && cached.key === source.key) {
        const map = cached.map ?? await cached.pending;
        if (map && source.current()) {
          const mask = map.mask(tolerance);
          region = {
            maskArray: null, tiledMask: mask.coversCanvas ? null : mask, bounds: mask.bounds, tiled: source.tiled,
            coverageAt: mask.coversCanvas ? undefined : (x, y) => map.thresholdAt(x, y) <= tolerance ? 255 : 0,
          };
        }
      }
      if (cached) {
        cached.retained = false;
        cached = null;
      }
      region ??= await computeBucketRegion(source, tolerance, wrap, W, H, { gap, expand: overrides.expand });
      if (!region) return null;
      if (bucketFillSlivers && reference !== 'none' && !wrap) {
        region = await absorbRegionSlivers(source, region, { x: clickX, y: clickY }, tolerance, W, H,
          lm.deviceProfile.isConstrained) ?? region;
        if (!source.current()) return null;
      }
      const { maskArray, tiledMask, tiled } = region;
      let bounds = region.bounds;

      if (selection && selectionMask) {
        bounds = {
          minX: Math.max(bounds.minX, selection.bounds.minX),
          minY: Math.max(bounds.minY, selection.bounds.minY),
          maxX: Math.min(bounds.maxX, selection.bounds.maxX),
          maxY: Math.min(bounds.maxY, selection.bounds.maxY),
        };
      }

      const { minX, minY, maxX, maxY } = bounds;
      const wholeCanvas = !maskArray && !tiledMask && !selectionMask;
      if (overrides.accept && !overrides.accept({ bounds, wholeCanvas })) return null;
      if (!overrides.accept && confirmWholeCanvas && !maskArray && !tiledMask && !selectionMask && opacity > 0) {
        if ((!overrides.fromColorDrop && ctx.currentToolRef.current !== 'bucket') || activeLayerRef.current?.id !== layerId) return null;
        const version = activeItem.version;
        busy?.done();
        const accepted = await new Promise<boolean>((resolve) => {
          resolveFullFill.current = resolve;
          setFullFillLayer(targetLayer.name);
        });
        const liveLayer = activeLayerRef.current;
        if (!accepted || layerManagerRef.current !== lm || lm.getLayerItem(layerId) !== activeItem ||
          activeItem.version !== version || !liveLayer || liveLayer.id !== layerId || !canEditPixels(liveLayer)) return null;
      }
      const patchW = maxX - minX + 1;
      const patchH = maxY - minY + 1;
      if (patchW <= 0 || patchH <= 0) return null;
      if (layerManagerRef.current !== lm || lm.getLayerItem(layerId) !== activeItem || !canEditPixels(activeItem.model)) return null;
      const alphaLocked = Boolean(activeItem.model.alphaLocked);
      const version = activeItem.version;
      const current = () => layerManagerRef.current === lm && lm.getLayerItem(layerId) === activeItem &&
        !lm.isContextLost() && activeItem.version === version &&
        Boolean(activeItem.model.alphaLocked) === alphaLocked && canEditPixels(activeItem.model);
      if (erase && alphaLocked) return null;
      const solidFill = !erase && !maskArray && (tiled || !tiledMask) && !selectionMask && opacity >= 1 && !alphaLocked;
      const occupied = tiled || alphaLocked || solidFill || erase ? lm.occupiedTiles(layerId) : null;
      if (erase && occupied?.length === 0) return null;
      if (alphaLocked && occupied?.length === 0) return null;
      if (overrides.spread && opacity > 0) {
        spreadHandle = startFillSpread(lm, layerId, { x: clickX, y: clickY }, bounds, region,
          selectionMask ?? null, color, opacity, W, H, version, settle);
      }
      if (spreadHandle) await spreadHandle.revealed;
      else settle();
      if (!current()) return null;
      const rgb = hexToRgb(color);
      const dirtyCoords = te.getDirtyTilesForBounds(minX, minY, maxX + 1, maxY + 1);
      const tileCols = Math.ceil(W / te.tileSize);
      const targetOccupiedSet = occupied && new Set(occupied.map(({ col, row }) => row * tileCols + col));
      if (tiled || alphaLocked || erase || (solidFill && targetOccupiedSet?.size === 0)) {
        const bySize = new Map<string, {
          raw: Uint8Array;
          blank: ReturnType<typeof compressTileBuffer>;
          solid: ReturnType<typeof compressTileBuffer>;
        }>();
        const beforeTiles: TileData[] = [];
        const afterTiles: TileData[] = [];
        const decoded = new WeakMap<TileData, Uint8Array>();
        const tiles = dirtyCoords.map(({ col, row }) => {
          const { width, height } = getTileBounds(col, row, te.tileSize, W, H);
          const rect = { x: col * te.tileSize, y: row * te.tileSize, w: width, h: height };
          return { col, row, width, height, rect };
        }).filter(({ col, row, rect }) => !tiledMask?.isRectEmpty(rect) &&
          (!(alphaLocked || erase) || !targetOccupiedSet || targetOccupiedSet.has(row * tileCols + col)));
        const byteLimit = (lm.deviceProfile.isConstrained ? 96 : 384) * 1048576;
        let bytes = 0;
        let yieldAt = performance.now() + 12;
        for (let start = 0; start < tiles.length; start += 16) {
          const batch: typeof tiles = [];
          for (const { col, row, width, height, rect } of tiles.slice(start, start + 16)) {
            if (!solidFill || !targetOccupiedSet || targetOccupiedSet.has(row * tileCols + col) ||
              (tiledMask && !tiledMask.isRectFull(rect))) {
              batch.push({ col, row, width, height, rect });
              continue;
            }
            const size = `${width}x${height}`;
            let payload = bySize.get(size);
            if (!payload) {
              const raw = new Uint8Array(width * height * 4);
              const blank = compressTileBuffer(raw);
              const solid = new Uint8Array(raw.length);
              for (let i = 0; i < solid.length; i += 4) {
                solid[i] = rgb.r;
                solid[i + 1] = rgb.g;
                solid[i + 2] = rgb.b;
                solid[i + 3] = 255;
              }
              payload = { raw: solid, blank, solid: compressTileBuffer(solid) };
              bySize.set(size, payload);
            }
            const { blank, solid, raw } = payload;
            bytes += blank.data.byteLength + solid.data.byteLength;
            if (bytes > byteLimit) return null;
            const tile = { col, row, width, height };
            beforeTiles.push({ ...tile, ...blank, byteLength: blank.data.byteLength });
            const after = { ...tile, ...solid, byteLength: solid.data.byteLength };
            afterTiles.push(after);
            decoded.set(after, raw);
          }
          const source = batch.length ? await lm.readAsync(layerId, batch.map(({ rect }) => rect)) : [];
          if (source.length && !current()) return null;
          for (let index = 0; index < batch.length; index++) {
            const { rect, ...tile } = batch[index];
            const coverage = tiledMask?.maskFor(rect);
            const before = source[index];
            if (before?.length !== rect.w * rect.h * 4) return null;
            const after = before.slice();
            let changed = false;
            for (let row = 0; row < rect.h; row++) {
              for (let col = 0; col < rect.w; col++) {
                const i = row * rect.w + col;
                const pos = (rect.y + row) * W + rect.x + col;
                const alpha = Math.min(coverage?.[i] ?? maskArray?.[pos] ?? 255, selectionMask ? getSelectionMaskAlpha(selectionMask, pos % W, Math.floor(pos / W)) : 255) * opacity / 255;
                if (alpha <= 0) continue;
                if (erase ? eraseFillPixel(after, i * 4, alpha) : blendFillPixel(after, i * 4, rgb, alpha, alphaLocked)) changed = true;
              }
            }
            if (!changed) continue;
            const old = compressTileBuffer(before);
            const next = compressTileBuffer(after);
            bytes += old.data.byteLength + next.data.byteLength;
            if (bytes > byteLimit) return null;
            beforeTiles.push({ ...tile, ...old, byteLength: old.data.byteLength });
            const patch = { ...tile, ...next, byteLength: next.data.byteLength };
            afterTiles.push(patch);
            decoded.set(patch, after);
          }
          if (performance.now() >= yieldAt) {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            if (!current()) return null;
            yieldAt = performance.now() + 12;
          }
        }
        if (!current() || !afterTiles.length) return null;
        lm.applyTiles(layerId, afterTiles, undefined, decoded);
        spreadHandle?.bindCommittedVersion(activeItem.version);
        lm.syncPingPong(layerId);
        ctx.requestRender();
        return { beforeTiles, afterTiles };
      }
      let patchTexture: Texture | undefined;
      let patch: Sprite | Graphics;
      if (maskArray || tiledMask || selectionMask) {
        const patchCanvas = document.createElement('canvas');
        patchCanvas.width = patchW;
        patchCanvas.height = patchH;
        const ctx2d = patchCanvas.getContext('2d');
        if (!ctx2d) return null;
        const img = ctx2d.createImageData(patchW, patchH);
        const coverageMask = tiledMask?.maskFor({ x: minX, y: minY, w: patchW, h: patchH });
        const alphaByte = Math.round(opacity * 255);
        let painted = false;
        for (let py = 0; py < patchH; py++) {
          for (let px = 0; px < patchW; px++) {
            const pos = (minY + py) * W + minX + px;
            const coverage = Math.min(coverageMask?.[py * patchW + px] ?? maskArray?.[pos] ?? 255, selectionMask ? getSelectionMaskAlpha(selectionMask, pos % W, Math.floor(pos / W)) : 255);
            if (!coverage) continue;
            const index = (py * patchW + px) * 4;
            img.data[index] = rgb.r;
            img.data[index + 1] = rgb.g;
            img.data[index + 2] = rgb.b;
            img.data[index + 3] = Math.round(coverage / 255 * alphaByte);
            painted = true;
          }
        }
        if (!painted) return null;
        ctx2d.putImageData(img, 0, 0);
        patchTexture = Texture.from(patchCanvas);
        patch = new Sprite(patchTexture);
        patch.position.set(minX, minY);
      } else {
        const tint = (rgb.r << 16) | (rgb.g << 8) | rgb.b;
        patch = new Graphics().rect(minX, minY, patchW, patchH).fill({ color: tint, alpha: opacity });
      }
      lm.syncPingPong(layerId);
      const diff = diffTilesAsync(lm, layerId, dirtyCoords, () => {
        const holder = new Container();
        holder.addChild(patch);
        const target = lm.drawTarget(layerId);
        if (target instanceof RenderTexture) pixiAppRef.current?.renderer.render({ container: holder, target, clear: false });
        else target?.draw(holder, minX, minY, patchW, patchH);
        spreadHandle?.bindCommittedVersion(activeItem.version);
        ctx.requestRender();
        holder.destroy({ children: true });
        patchTexture?.destroy(true);
      }, 'before');
      lm.syncPingPong(layerId); // queued after the reads: the next edit's baseline
      return diff;
    };
    const applyFill = (res: Awaited<ReturnType<typeof fillBody>>) => {
      if (!res) return;
      // Record Undo Op
      const undoOp: ScopedUndoOp = {
        opId: `op_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        userId: userRef.current?.id || user?.id || 'guest',
        layerId,
        opType: 'FILL',
        beforeTiles: res.beforeTiles,
        afterTiles: res.afterTiles,
        timestamp: Date.now(),
        desc: fillLabel,
      };
      scopedUndoRef.current.push(undoOp);
      updateUndoRedoState();
      refreshLayerThumbnail(layerId);
      // Broadcast to room
      commitTilePatch(layerId, res.afterTiles, false, fillLabel, true);
      if (res.afterTiles.length > 0 && !erase) recordUsedColor(color);
    };
  };

  /**
   * The fill area as a down-sampled picture (at most `maxSide` px on the long side), in the fill colour
   * with `alpha` × coverage, used by the spreading fill.
   */
  const regionPicture = (
    region: BucketRegion, bounds: BucketRegion['bounds'], selectionMask: SelectionMaskData | null,
    color: string, alpha: number, W: number, H: number, seed: Point, maxSide = 1024,
  ) => {
    const { minX, minY, maxX, maxY } = bounds;
    const w = maxX - minX + 1;
    const h = maxY - minY + 1;
    if (w <= 0 || h <= 0) return null;
    const scale = Math.min(1, maxSide / Math.max(w, h));
    const pw = Math.max(1, Math.ceil(w * scale));
    const ph = Math.max(1, Math.ceil(h * scale));
    const picture = document.createElement('canvas');
    picture.width = pw;
    picture.height = ph;
    const ctx2d = picture.getContext('2d');
    if (!ctx2d) return null;
    const rgb = hexToRgb(color);
    const result = { picture, minX, minY, w, h, pw, ph };
    if (!region.maskArray && !region.tiledMask && !selectionMask) {
      ctx2d.fillStyle = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`;
      ctx2d.fillRect(0, 0, pw, ph);
      return result;
    }
    const img = ctx2d.createImageData(pw, ph);
    const tileCols = Math.ceil(W / TILE_SIDE);
    const tileMasks = new Map<number, { rect: Rect; mask: Uint8Array | number }>();
    const coverageAt = (x: number, y: number): number => {
      let coverage = 255;
      if (region.coverageAt) coverage = region.coverageAt(x, y);
      else if (region.maskArray) coverage = region.maskArray[y * W + x];
      else if (region.tiledMask) {
        const tx = Math.floor(x / TILE_SIDE);
        const ty = Math.floor(y / TILE_SIDE);
        const key = ty * tileCols + tx;
        let entry = tileMasks.get(key);
        if (!entry) {
          const rect = {
            x: tx * TILE_SIDE, y: ty * TILE_SIDE,
            w: Math.min(TILE_SIDE, W - tx * TILE_SIDE), h: Math.min(TILE_SIDE, H - ty * TILE_SIDE),
          };
          const mask = region.tiledMask.isRectFull(rect) ? 255
            : region.tiledMask.isRectEmpty(rect) ? 0 : region.tiledMask.maskFor(rect);
          entry = { rect, mask };
          tileMasks.set(key, entry);
        }
        coverage = typeof entry.mask === 'number' ? entry.mask
          : entry.mask[(y - entry.rect.y) * entry.rect.w + x - entry.rect.x];
      }
      if (selectionMask) coverage = Math.min(coverage, getSelectionMaskAlpha(selectionMask, x, y));
      return coverage;
    };
    for (let py = 0; py < ph; py++) {
      const y = minY + Math.min(h - 1, Math.floor(py / scale));
      for (let px = 0; px < pw; px++) {
        const coverage = coverageAt(minX + Math.min(w - 1, Math.floor(px / scale)), y);
        if (!coverage) continue;
        const index = (py * pw + px) * 4;
        img.data[index] = rgb.r;
        img.data[index + 1] = rgb.g;
        img.data[index + 2] = rgb.b;
        img.data[index + 3] = Math.round(coverage * alpha);
      }
    }
    // Preserve the drop pixel when the sampling grid skips a thin connected area at the seed.
    if (seed.x >= minX && seed.x <= maxX && seed.y >= minY && seed.y <= maxY) {
      const coverage = coverageAt(seed.x, seed.y);
      if (coverage) {
        const i = (Math.floor((seed.y - minY) * ph / h) * pw + Math.floor((seed.x - minX) * pw / w)) * 4;
        img.data.set([rgb.r, rgb.g, rgb.b, Math.round(coverage * alpha)], i);
      }
    }
    ctx2d.putImageData(img, 0, 0);
    return result;
  };

  /** Reveal the region on screen, then hold the last frame until the actual pixels take its place. */
  const startFillSpread = (
    lm: BucketLayerManager, layerId: string, seed: Point, bounds: BucketRegion['bounds'], region: BucketRegion,
    selectionMask: SelectionMaskData | null, color: string, opacity: number, W: number, H: number,
    initialVersion: number, onFirstFrame: () => void,
  ) => {
    const vp = viewportRef.current;
    const app = pixiAppRef.current;
    const renderer = app?.renderer;
    const item = lm.getLayerItem(layerId);
    if (!vp || !app || !renderer || !item || !lm.isLayerShown(layerId) || lm.isContextLost() || typeof document === 'undefined' ||
      document.visibilityState === 'hidden' || document.documentElement.dataset.motion === 'off') return null;
    const layerDisplay = item.display;
    const canvasView = app.canvas;
    let texture: Texture | undefined;
    let holder: Container | undefined;
    let removeRenderHooks: (() => void) | undefined;
    let playback: ReturnType<typeof createSpreadPlayback> | undefined;
    const attached = () => viewportRef.current === vp && layerManagerRef.current === lm &&
      lm.getLayerItem(layerId) === item && !layerDisplay.destroyed && !lm.isContextLost();
    const hidden = () => { if (document.visibilityState === 'hidden') playback?.cleanup(); };
    const contextLost = () => playback?.cleanup();
    const dispose = () => {
      document.removeEventListener('visibilitychange', hidden);
      canvasView.removeEventListener('webglcontextlost', contextLost);
      try {
        removeRenderHooks?.();
        if (holder && !holder.destroyed) holder.destroy({ children: true });
      } finally {
        try {
          texture?.destroy(true);
        } finally {
          onFirstFrame();
        }
      }
      if (viewportRef.current === vp && !lm.isContextLost()) requestRender();
    };
    try {
      const pic = regionPicture(region, bounds, selectionMask, color, 1, W, H, seed);
      if (!pic) return null;
      const corners = [[bounds.minX, bounds.minY], [bounds.maxX + 1, bounds.minY], [bounds.minX, bounds.maxY + 1], [bounds.maxX + 1, bounds.maxY + 1]];
      const maxR = Math.max(4, ...corners.map(([x, y]) => Math.hypot(x - seed.x, y - seed.y)));
      const zoom = Math.max(0.02, Math.abs(vp.getState().zoom || 1) * (vp.getDisplayScale() || 1));
      const duration = Math.round(Math.max(240, Math.min(720, 220 + maxR * zoom * 0.55)));
      const ringWidth = Math.max(2, 10 / zoom);
      const animation = playback = createSpreadPlayback(duration, () => attached() && !holder?.destroyed, requestRender, dispose);
      texture = Texture.from(pic.picture);
      const spread = new Container();
      holder = spread;
      const sprite = new Sprite(texture);
      const glow = new Sprite(texture);
      for (const sp of [sprite, glow]) {
        sp.position.set(pic.minX, pic.minY);
        sp.scale.set(pic.w / pic.pw, pic.h / pic.ph);
      }
      glow.blendMode = 'add';
      const reveal = new Graphics();
      const ring = new Graphics();
      spread.label = 'colorDropSpread';
      spread.eventMode = 'none';
      spread.renderable = false;
      sprite.mask = reveal;
      glow.mask = ring;
      spread.addChild(sprite, glow, reveal, ring);
      vp.canvasContainer.addChild(spread);
      const placeSpread = () => {
        if (!lm.isLayerShown(layerId)) return false;
        const parent = layerDisplay.parent;
        let directlyRendered = true;
        let alpha = 1;
        let node: Container | null = layerDisplay;
        while (node && node !== vp.canvasContainer) {
          if (!node.visible || !node.renderable || node.renderGroup?.isCachedAsTexture) directlyRendered = false;
          alpha *= node.alpha;
          node = node.parent;
        }
        if (parent && node === vp.canvasContainer && directlyRendered) {
          // Sorted containers keep siblings with the same zIndex in insertion order.
          spread.zIndex = layerDisplay.zIndex;
          if (spread.parent !== parent) parent.addChildAt(spread, parent.getChildIndex(layerDisplay) + 1);
          spread.alpha = opacity * layerDisplay.alpha;
        } else {
          // Layer stack caches can hide the original layer or its parent for this frame.
          spread.zIndex = 0;
          if (spread.parent !== vp.canvasContainer) vp.canvasContainer.addChild(spread);
          const top = vp.canvasContainer.children.length - 1;
          if (vp.canvasContainer.children[top] !== spread) vp.canvasContainer.setChildIndex(spread, top);
          spread.alpha = opacity * alpha;
        }
        return spread.alpha > 0;
      };
      let firstFrameAt: number | null = null;
      let writtenVersion: number | null = null;
      let frame: ReturnType<typeof spreadFrame> = 'spread';
      // The written pixels can reach the screen a frame after the version changes (layer caches,
      // atlas uploads). Keep the held picture up for a few screen frames so nothing blinks white.
      let handoffFrames = 0;
      let graceFrame = false;
      const offscreenRenderables: boolean[] = [];
      // Pixi resolves options.target to its internal render target before postrender, so the screen
      // pass can only be recognised in prerender. Each postrender pairs with the latest prerender.
      const screenPasses: boolean[] = [];
      const isWorkspaceScreen = ({ container, target }: RenderOptions) =>
        target === renderer.view.renderTarget && container === app.stage;

      const hooks = {
        prerender: (options: RenderOptions) => {
          const screen = isWorkspaceScreen(options);
          screenPasses.push(screen);
          // An offscreen composite must never pick up an animation sprite from the layer tree.
          if (!screen) {
            offscreenRenderables.push(spread.renderable);
            spread.renderable = false;
            return;
          }
          try {
            if (animation.isStopping() || !attached() || !placeSpread()) {
              frame = 'cancel';
              spread.renderable = false;
              return;
            }
            const now = performance.now();
            const progress = spreadProgress(firstFrameAt, now, duration);
            frame = spreadFrame(progress, item.version, initialVersion, writtenVersion);
            graceFrame = frame === 'handoff' && handoffFrames < SPREAD_HANDOFF_GRACE_FRAMES;
            spread.renderable = frame === 'spread' || frame === 'hold' || graceFrame;
            if (!spread.renderable) return;
            firstFrameAt ??= now;
            if (frame === 'hold' || graceFrame) {
              if (sprite.mask) {
                reveal.visible = false;
                sprite.mask = null;
                glow.visible = false;
              }
              return;
            }
            const r = Math.max(1, maxR * (1 - Math.pow(1 - progress, 3)));
            reveal.clear().circle(seed.x, seed.y, r).fill(0xffffff);
            ring.clear().circle(seed.x, seed.y, r).fill(0xffffff).circle(seed.x, seed.y, Math.max(0, r - ringWidth)).cut();
            glow.alpha = 0.5 * (1 - progress);
          } catch {
            frame = 'cancel';
            spread.renderable = false;
          }
        },
        postrender: () => {
          if (!(screenPasses.pop() ?? false)) {
            const renderable = offscreenRenderables.pop() ?? false;
            spread.renderable = !animation.isStopping() && renderable;
            return;
          }
          if (graceFrame) {
            handoffFrames++;
            requestAnimationFrame(() => { if (!animation.isStopping()) requestRender(); });
            return;
          }
          if (frame === 'cancel' || frame === 'handoff') {
            animation.stop();
            return;
          }
          try {
            onFirstFrame();
            if (frame === 'hold') animation.hold();
          } catch {
            animation.stop();
          }
        },
      };
      removeRenderHooks = () => {
        renderer.runners.prerender.remove(hooks);
        renderer.runners.postrender.remove(hooks);
      };
      renderer.runners.prerender.add(hooks);
      renderer.runners.postrender.add(hooks);
      document.addEventListener('visibilitychange', hidden);
      canvasView.addEventListener('webglcontextlost', contextLost);
      const bindCommittedVersion = (version: number) => {
        // Bind at the write, before the async tile diff returns. Later edits must not replace it.
        if (writtenVersion !== null) return;
        writtenVersion = version;
        animation.waitForHandoff();
      };
      animation.start();
      return { revealed: animation.revealed, cleanup: animation.cleanup, bindCommittedVersion };
    } catch {
      playback?.cleanup();
      return null;
    }
  };

  // ---- ColorDrop live preview (local only: a tinted sprite above the layers, never a tile) ----
  const bucketPreviewRef = useRef<{
    container: Container;
    texture: Texture;
    picture: ReturnType<typeof sampleColorDropPreview>;
    selection: Uint8Array | null;
  } | null>(null);

  // ---------- 多格一起修改: the same click or outline on every picked cel ----------
  /** The marked line-art layers, as they are called in this cel (the marks may be on another cel's layers) */
  const marksIn = (cels: CelScope, target: CelTarget) => (lm: LayerManager) =>
    markedReferenceIds(lm).flatMap((id) => ctx.celScope!.counterpart(cels, id, target) ?? []);
  const layerNow = (id: string) => ctx.layersRef.current.find((layer) => layer.id === id) ?? null;

  const handleBucketFill = (screenX: number, screenY: number, targetLayer: LayerModel, overrides: BucketFillOverrides = {}) => {
    const cels = ctx.celScope?.resolve(targetLayer.id);
    const lm = layerManagerRef.current;
    if (!cels || !lm || !canvas || resolveFullFill.current) return bucketFillLayer(screenX, screenY, targetLayer, overrides);
    const byMarks = overrides.reference ? overrides.reference.kind !== 'all' : bucketReference === 'reference';
    const whole = resolveBucketReference(lm, targetLayer.id, overrides.reference).resolved !== 'none';
    // The cel that was clicked goes first: a fill that runs out over the whole canvas only elsewhere is a gap in that line
    const own = cels.targets.filter((target) => target.layerId === targetLayer.id);
    const order = { ...cels, targets: [...own, ...cels.targets.filter((target) => target.layerId !== targetLayer.id)] };
    let open: boolean | null = null;
    void ctx.celScope!.run(order, async (target) => {
      const layer = layerNow(target.layerId);
      if (!layer) throw new Error('layer is gone');
      let leaked = false;
      const mine = layer.id === targetLayer.id;
      const marks = overrides.reference?.kind === 'specific'
        ? [ctx.celScope!.counterpart(cels, overrides.reference.refLayerId, target)].filter((id): id is string => Boolean(id))
        : marksIn(cels, target)(lm);
      await new Promise<void>((resolve) => {
        bucketFillLayer(screenX, screenY, layer, {
          ...overrides, ...(mine ? null : { spread: false }),
          ...(byMarks && !mine ? { reference: { kind: 'list' as const, ids: marks } } : null),
          onSettled: () => { if (mine) overrides.onSettled?.(); resolve(); },
          accept: ({ bounds, wholeCanvas }) => {
            const out = wholeCanvas || (bounds.minX <= 0 && bounds.minY <= 0 && bounds.maxX >= canvas.width - 1 && bounds.maxY >= canvas.height - 1);
            if (open === null && mine) open = out;
            leaked = out && !open;
            return !leaked;
          },
        });
      });
      await commitsDone();
      return leaked ? 'openArea' : undefined;
    }, { visit: whole });
  };

  const takeOutline = () => {
    const engine = selectionEngineRef.current;
    const points = engine?.getCurrentPoints() ?? [];
    engine?.clearDraft();
    return points;
  };
  const executeLassoFill = (outline?: OutlineSettings) => {
    const points = takeOutline();
    const layer = activeLayerRef.current;
    const cels = points.length > 2 ? ctx.celScope?.resolve(layer?.id) : null;
    if (!cels) return lassoFillLayer(outline, layer, points);
    void ctx.celScope!.run(cels, async (target) => lassoFillLayer(outline, layerNow(target.layerId), points));
  };
  const executeSmartFill = () => {
    const points = takeOutline();
    const cels = points.length > 2 ? ctx.celScope?.resolve(activeLayer?.id) : null;
    if (!cels) return smartFillLayer(activeLayer, points);
    void ctx.celScope!.run(cels, async (target) =>
      smartFillLayer(layerNow(target.layerId), points, target.layerId === activeLayer?.id ? undefined : marksIn(cels, target)),
    { visit: smartFillReference !== 'current' });
  };

  const destroyBucketPreview = () => {
    const preview = bucketPreviewRef.current;
    bucketPreviewRef.current = null;
    if (!preview) return;
    if (!preview.container.destroyed) preview.container.destroy({ children: true });
    preview.texture.destroy(true);
  };

  const clearBucketPreview = (committing = false) => {
    const session = thresholdPreviewRef.current;
    thresholdPreviewRef.current = null;
    if (session) {
      cancelAnimationFrame(session.revealFrameId);
      session.endRipple?.();
      session.endRipple = undefined;
      if (committing) {
        // The controller calls commit in the same turn. If it declines, release the map here.
        session.retained = true;
        commitPreviewRef.current = session;
        queueMicrotask(() => {
          if (commitPreviewRef.current !== session) return;
          commitPreviewRef.current = null;
          session.retained = false;
        });
      }
    }
    if (bucketPreviewRef.current) {
      destroyBucketPreview();
      requestRender();
    }
  };

  const previewBucketFill = (
    screenX: number, screenY: number, targetLayer: LayerModel,
    options: { color: string; tolerance: number; reference?: BucketReferenceOverride; onWorking: () => () => void },
  ) => {
    const lm = layerManagerRef.current;
    const vp = viewportRef.current;
    if (!canvas || !lm || !vp) return clearBucketPreview();
    const activeItem = lm.getLayerItem(targetLayer.id);
    if (!activeItem) return clearBucketPreview();
    const local = vp.screenToCanvas(screenX, screenY);
    const wrap = ctx.wrapAroundRef.current;
    const pixel = { x: Math.round(local.x), y: Math.round(local.y) };
    const { x: clickX, y: clickY } = wrap ? wrapPoint(pixel.x, pixel.y, canvas.width, canvas.height) : pixel;
    const W = canvas.width;
    const H = canvas.height;
    if (clickX < 0 || clickX >= W || clickY < 0 || clickY >= H) return clearBucketPreview();
    const layerId = targetLayer.id;
    const click = { x: clickX, y: clickY };
    const source = bucketRegionSource(lm, layerId, activeItem, click, wrap, W, H, options.reference);
    const readSelection = () => {
      const sel = selectionEngineRef.current;
      return sel?.hasSelection() && sel.getSelection() ? sel.getMaskArray() : null;
    };
    const excludesSeed = (selection: Uint8Array | null) => source.reference !== 'none' && selection && !selection[clickY * W + clickX];
    if (excludesSeed(readSelection())) return clearBucketPreview();

    const paintPreview = (session: ThresholdSession) => {
      const map = session.map;
      if (!map || thresholdPreviewRef.current !== session) return;
      const selection = readSelection();
      if (!session.current() || excludesSeed(selection)) return clearBucketPreview();
      let preview = bucketPreviewRef.current;
      if (!preview || preview.container.destroyed || preview.selection !== selection) {
        destroyBucketPreview();
        const picture = sampleColorDropPreview(map, W, H, selection, options.color);
        const source = new BufferImageSource({
          resource: picture.rgba, width: picture.width, height: picture.height,
          format: 'rgba8unorm', alphaMode: 'premultiplied-alpha',
        });
        const texture = new Texture({ source });
        const sprite = new Sprite(texture);
        sprite.width = W;
        sprite.height = H;
        const container = new Container();
        container.label = 'colorDropPreviewContainer';
        container.eventMode = 'none';
        container.addChild(sprite);
        vp.canvasContainer.addChild(container);
        preview = bucketPreviewRef.current = { container, texture, picture, selection };
      }
      // The map is reused, but each input repaints and uploads the preview before requesting a draw.
      preview.picture.paint(session.tolerance);
      preview.texture.source.update();
      requestRender();
      if (session.endRipple && !session.revealFrameId) {
        session.revealFrameId = requestAnimationFrame(() => {
          session.revealFrameId = 0;
          session.endRipple?.();
          session.endRipple = undefined;
        });
      }
    };

    const existing = thresholdPreviewRef.current;
    if (existing?.key === source.key && existing.lm === lm && existing.activeItem === activeItem) {
      existing.tolerance = options.tolerance;
      paintPreview(existing);
      return;
    }
    clearBucketPreview();
    const current = () => source.current() && viewportRef.current === vp && !lm.isContextLost();
    const endRipple = options.onWorking();
    const session: ThresholdSession = {
      lm, activeItem, key: source.key, current, retained: false, map: null, tolerance: options.tolerance, revealFrameId: 0, endRipple,
      pending: Promise.resolve().then(() => {
        const emptyChecker = source.emptyChecker();
        const uniform = emptyChecker?.({ x: 0, y: 0, w: W, h: H });
        return buildColorDropThresholdMap(W, H, uniform ? [click] : source.seeds, wrap,
          async (rect) => (await source.read([rect]))[0], {
            tiled: source.tiled,
            isRectEmpty: uniform ? () => true : source.tiled ? emptyChecker : undefined,
            current: () => (thresholdPreviewRef.current === session || session.retained) && current(),
          });
      }).catch(() => null),
    };
    thresholdPreviewRef.current = session;
    void session.pending.then((map) => {
      if (thresholdPreviewRef.current !== session) return;
      if (!map || !current()) return clearBucketPreview();
      session.map = map;
      paintPreview(session);
    });
  };

  // The preview never outlives the workspace that drew it.
  useEffect(() => () => {
    clearBucketPreview();
    if (commitPreviewRef.current) commitPreviewRef.current.retained = false;
    commitPreviewRef.current = null;
  }, []);

  return {
    fillBusy,
    bucketFillSlivers, setBucketFillSlivers,
    bucketReference, setBucketReference,
    bucketTolerance, setBucketTolerance,
    bucketExpand, setBucketExpand,
    bucketGap, setBucketGap,
    bucketMode, setBucketMode,
    lassoFillErase, setLassoFillErase,
    confirmSoloFullFill, updateConfirmSoloFullFill,
    fullFillLayer, finishFullFill,
    smartFillReference, setSmartFillReference,
    referenceLayerIds, toggleReferenceLayer,
    gapClosingRadius, setGapClosingRadius,
    expandRadius, setExpandRadius,
    isLassoFill,
    executeLassoFill,
    executeSmartFill,
    handleBucketFill,
    previewBucketFill, clearBucketPreview,
    startPaintUnfilled, movePaintUnfilled, finishPaintUnfilled, cancelPaintUnfilled,
  };
}

import { getSelectionMaskAlpha, SPARSE_MASK_PIXEL_THRESHOLD, SparseSelectionMask } from '@atelier/shared';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Container, Matrix, RenderTexture, Sprite, Texture } from 'pixi.js';
import { useI18n } from '../../../context/I18nContext';
import type { LayerMeta, LayerModel, LiveAffine, SelectionSnapshot, VectorStroke } from '@atelier/shared';
import { findContentBounds } from '../../../utils/pixelBounds';
import { DISTORT_MODES, type DistortMode } from '../../../utils/distortModes';
import type { TransformBox } from '../../TransformOverlay';
import {
  createTransformStepHistory, commitTransformStep, sameTransformBox, type TransformStepHistory,
  canUndoTransformStep as hasPast, canRedoTransformStep as hasFuture,
  undoTransformStep as stepBack, redoTransformStep as stepForward,
} from './transformStepHistory';
import { frameOnCorners, transformBoxAffine, transformedLiftBounds } from '../../../utils/transformProjection';
import { evaluateRampProgress, mixBox, spread, type CelScope, type CelTarget, type RampEasingSpec } from '../../../engine/celScope';
import { celScopeStore } from '../celScopeStore';
import type { Bounds, Point, ToolContext } from './toolContext';
import { commitInOrder, diffTilesAsync } from './asyncTiles';
import { onWholePixels, TransformCarry } from './transformCarry';
import { resampleChoice, resamplePieces } from '../../../engine/resample';
import { LUMINA_MEMORY_PRESSURE_EVENT } from '../../../services/performanceSettings';
import {
  collectGroupTransformLayers, expandGroupSource, groupTransformPreview, liftTransformPixels, type SourceOrigin,
  mapVectorStroke, pushGroupTransformUndo, readTransformContentBounds, transformGroupVectorStroke, transformRect, unionTransformBounds,
  type GroupTransformEdit,
} from './groupTransform';

type WarpBounds = { minX: number; minY: number; width: number; height: number };
type WarpSource = (source: HTMLCanvasElement) => HTMLCanvasElement;
/** The distort grid as data (for live layers): node i at (points[2i], points[2i+1]) shows (uv[2i], uv[2i+1]) of bounds */
export type WarpRecipe = {
  mode: 'mesh' | 'perspective';
  bounds: { x: number; y: number; width: number; height: number };
  grid: number;
  points: number[];
  uv: number[];
};
let nextGroupOp = 0;

/** A free transform previewed by moving the layers' displays (no selection): nothing is lifted until apply */
type InPlaceTransform = { ids: readonly string[]; isGroup: boolean; multi: boolean; content: (Bounds | null)[] };

/** Maps the lifted box onto the current one (scale and rotation about the centres, plus the slant of a turned frame) */
function boxMatrix(from: TransformBox, to: TransformBox): Matrix {
  const { a, b, c, d, e, f } = transformBoxAffine(from, to);
  return new Matrix(a, b, c, d, e, f);
}

/** The matrix part way between two placements of the lifted box (first and last cel of a run) */
function mixedBoxMatrix(lifted: TransformBox, first: TransformBox, last: TransformBox, t: number, curve?: RampEasingSpec | null): Matrix {
  if (!first.basis && !last.basis) return boxMatrix(lifted, mixBox(first, last, t, curve));
  const u = evaluateRampProgress(t, curve);
  const p = boxMatrix(lifted, first), q = boxMatrix(lifted, last);
  const at = (a: number, b: number) => a + (b - a) * u;
  return new Matrix(at(p.a, q.a), at(p.b, q.b), at(p.c, q.c), at(p.d, q.d), at(p.tx, q.tx), at(p.ty, q.ty));
}

/** Canvas bounds of a rectangle after a matrix */
function movedBounds({ x, y, w, h }: { x: number; y: number; w: number; h: number }, m: Matrix): TransformBox {
  const pts = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([px, py]) => m.apply({ x: px, y: py }));
  const minX = Math.min(...pts.map((p) => p.x)), maxX = Math.max(...pts.map((p) => p.x));
  const minY = Math.min(...pts.map((p) => p.y)), maxY = Math.max(...pts.map((p) => p.y));
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY, rotation: 0 };
}

/** The matrix for a picture drawn around its centre, which is at (cx, cy) on the canvas */
function centred(m: Matrix, cx: number, cy: number): Matrix {
  const at = m.apply({ x: cx, y: cy });
  return new Matrix(m.a, m.b, m.c, m.d, at.x, at.y);
}

/** Where a source canvas drawn centred on the lifted box goes: its matrix in sprite-local (centred) units */
function sourceMatrix(from: TransformBox, to: TransformBox): Matrix {
  const m = boxMatrix(from, to);
  const origin = m.apply({ x: from.x + from.width / 2, y: from.y + from.height / 2 });
  return new Matrix(m.a, m.b, m.c, m.d, origin.x, origin.y);
}

function transformBoxBounds(box: TransformBox) {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const cos = Math.abs(Math.cos(box.rotation));
  const sin = Math.abs(Math.sin(box.rotation));
  const hw = (Math.abs(box.width) * cos + Math.abs(box.height) * sin) / 2 + 2;
  const hh = (Math.abs(box.width) * sin + Math.abs(box.height) * cos) / 2 + 2;
  return { minX: cx - hw, minY: cy - hh, maxX: cx + hw, maxY: cy + hh };
}

/** Free transform (Ctrl+T) and the mesh / perspective distort modes: lift, preview, apply or cancel. */
export function useTransformTool(
  ctx: ToolContext,
  refreshSelection: () => void,
  applyVectorPayload: (layerId: string, payload: { vectorRemovedIds: string[]; vectorAdded: VectorStroke[] }) => void,
  selectedLayerIdsRef?: { readonly current: ReadonlySet<string> },
  updateObjectMeta?: (id: string, meta: LayerMeta) => void,
) {
  const { canvas, user, pixiAppRef, layerManagerRef, tileEngineRef, selectionEngineRef, activeLayerRef, layersRef, scopedUndoRef, updateUndoRedoState, commitOp, commitTilePatch, canEditPixels, warn } = ctx;


  // Free Transform state
  const [isTransformActive, setIsTransformActive] = useState<boolean>(false);
  const [transformPreviewUrl, setTransformPreviewUrl] = useState<string | null>(null);
  const [transformBox, setBoxState] = useState<TransformBox>({
    x: 0,
    y: 0,
    width: 200,
    height: 200,
    rotation: 0,
  });
  const transformBoxRef = useRef(transformBox);
  const setTransformBox = (next: TransformBox) => {
    transformBoxRef.current = next;
    setBoxState(next);
  };
  const stepHistoryRef = useRef<TransformStepHistory | null>(null);
  const [canUndoTransformStep, setCanUndoStep] = useState(false);
  const [canRedoTransformStep, setCanRedoStep] = useState(false);
  const updateSteps = (next: TransformStepHistory | null) => {
    const prev = stepHistoryRef.current;
    stepHistoryRef.current = next;
    if (!!prev?.past.length !== !!next?.past.length) setCanUndoStep(!!next?.past.length);
    if (!!prev?.future.length !== !!next?.future.length) setCanRedoStep(!!next?.future.length);
  };
  const resetTransformSteps = (initial: TransformBox) => updateSteps(createTransformStepHistory(initial));
  const commitTransformBoxStep = (nextBox?: TransformBox) => {
    const history = stepHistoryRef.current;
    if (history) updateSteps(commitTransformStep(history, nextBox ?? transformBoxRef.current));
  };
  const undoTransformStep = () => {
    const history = stepHistoryRef.current;
    if (!history || !hasPast(history)) return false;
    const next = stepBack(history);
    updateSteps(next);
    setTransformBox(next.present);
    return true;
  };
  const redoTransformStep = () => {
    const history = stepHistoryRef.current;
    if (!history || !hasFuture(history)) return false;
    const next = stepForward(history);
    updateSteps(next);
    setTransformBox(next.present);
    return true;
  };
  const transformLayerIdRef = useRef<string | null>(null);
  const transformTargetIdsRef = useRef<readonly string[]>([]);
  const groupSourcesRef = useRef<ReadonlyMap<string, HTMLCanvasElement> | null>(null);
  /** Where each cropped folder child sits inside the lifted box; absent = the source fills the box */
  const groupOriginsRef = useRef<ReadonlyMap<string, SourceOrigin> | null>(null);
  /** Set while several layers picked in the Layers panel are transformed together like a folder */
  const multiTargetsRef = useRef<readonly string[] | null>(null);
  const pendingTransformRef = useRef<{ layerId: string } | null>(null);
  const applyingGroupRef = useRef(false);
  const groupDragRef = useRef<{ layerId: string; pointerId: number | null; start: Point; point: Point; box: TransformBox | null } | null>(null);
  const transformSourceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const transformInitialBoxRef = useRef<TransformBox>({ x: 0, y: 0, width: 200, height: 200, rotation: 0 });
  /** The whole-pixel rectangle the source was read from (the box itself can start between pixels) */
  const liftedRectRef = useRef<TransformBox>(transformInitialBoxRef.current);
  const isPasteRef = useRef(false);
  const quickMaskOnlyRef = useRef(false);
  const inPlaceRef = useRef<InPlaceTransform | null>(null);
  /** Where the file objects being moved were when the transform began */
  const placesRef = useRef('');
  const placesOf = (ids: readonly string[]) => JSON.stringify(ids.map((id) => ctx.fileObject?.corners(layersRef.current.find((l) => l.id === id)) ?? null));
  /** The layer is a file object shown moved but not touched yet: its own pixels may still be replaced */
  const movesFile = (layerId: string) => Boolean(inPlaceRef.current && !applyingGroupRef.current &&
    ctx.fileObject?.corners(layersRef.current.find((l) => l.id === layerId)));
  // The selection lifted with the pixels (alpha = coverage): transformed with them on apply, so the
  // selection follows the moved content instead of being dropped
  const transformMaskCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const transformSelectionBeforeRef = useRef<SelectionSnapshot | null>(null);
  /** 多格一起修改: the picked cels this transform also changes, and the two ends when it differs along them */
  const celsRef = useRef<CelScope | null>(null);
  const rampBoxesRef = useRef<{ first: TransformBox; last: TransformBox; end: 'first' | 'last' } | null>(null);
  const { ramp, end: rampEnd, easing: rampEasing, bezier: rampBezier } = useSyncExternalStore(celScopeStore.subscribe, celScopeStore.get, celScopeStore.get);

  /** The original pixels of layers transformed several times in a row */
  const carryRef = useRef<TransformCarry | null>(null);
  carryRef.current ??= new TransformCarry(() => layerManagerRef.current?.deviceProfile.isConstrained ? 4_194_304 : 67_108_864);
  const carry = carryRef.current;
  useEffect(() => {
    const free = () => carry.clear();
    window.addEventListener(LUMINA_MEMORY_PRESSURE_EVENT, free);
    const timer = window.setInterval(() => {
      if (carry.size) carry.dropStale((id) => layerManagerRef.current?.getLayerVersion(id) ?? -1);
    }, 30_000);
    return () => {
      window.removeEventListener(LUMINA_MEMORY_PRESSURE_EVENT, free);
      window.clearInterval(timer);
      carry.clear();
    };
  }, [carry, layerManagerRef]);

  /** The layer as it is now becomes the next edit's before-state */
  const baseline = (layerId: string) => {
    const lm = layerManagerRef.current;
    if (lm) carry.through(layerId, () => lm.getLayerVersion(layerId), () => lm.syncPingPong(layerId));
  };

  // Mesh Warp State
  const [distortMode, updateDistortMode] = useState<DistortMode | 'transform'>('transform');
  const setDistortMode = (mode: DistortMode | 'transform') => {
    if (applyingGroupRef.current) return;
    if (mode === 'puppet' && (groupSourcesRef.current?.size ?? 0) > 1) {
      warn('操控變形一次只能處理一個圖層。請選取組內的一個圖層，或使用網格變形。', 3500);
      return;
    }
    const live = inPlaceRef.current;
    if (live && mode !== 'transform') {
      // The distort modes warp a lifted copy: start over from the layers as they are, lifted
      if (mode === 'puppet' && live.ids.length > 1) {
        warn('操控變形一次只能處理一個圖層。請選取組內的一個圖層，或使用網格變形。', 3500);
        return;
      }
      const layer = layersRef.current.find((l) => l.id === transformLayerIdRef.current);
      clearTransform();
      if (layer) void startTransformMode(mode, layer, true);
      return;
    }
    updateDistortMode(mode);
  };
  const isPuppetWarpActive = isTransformActive && distortMode === 'puppet';
  const isMeshWarpActive = isTransformActive && distortMode !== 'transform' && distortMode !== 'puppet';
  const meshWarpInitialBoundsRef = useRef<{ minX: number; minY: number; width: number; height: number }>({
    minX: 0,
    minY: 0,
    width: 200,
    height: 200,
  });

  /** Tiles covered by two transform boxes (their rotated corners' bounding boxes), clamped to the canvas */
  const boxTiles = (a: TransformBox | null, b: TransformBox | null) => {
    const te = tileEngineRef.current!;
    const seen = new Map<string, { col: number; row: number }>();
    for (const box of [a, b]) {
      if (!box) continue;
      const { minX, minY, maxX, maxY } = transformBoxBounds(box);
      for (const c of te.getDirtyTilesForBounds(minX, minY, maxX, maxY)) seen.set(`${c.col}_${c.row}`, c);
    }
    return [...seen.values()];
  };

  // Free Transform Mode
  /**
   * Lifts the selection (or the whole layer) off the active layer for a floating transform, as
   * Krita / CSP do: returns the lifted pixels as a canvas and erases them from the layer, so the
   * preview is not drawn over its own original. The ping-pong buffer still holds the untouched
   * layer, which is how cancel restores it and how apply gets its undo "before" tiles.
   */
  const liftSelectionForTransform = async (activeLayer: LayerModel, isCurrent: () => boolean, area?: Bounds | null) => {
    // Ref, not the prop: the Ctrl+T shortcut calls this from a closure created at engine init
    if (!activeLayer || !layerManagerRef.current || !tileEngineRef.current || !canvas) return null;
    const item = layerManagerRef.current.getLayerItem(activeLayer.id);
    if (!item) return null;
    const te = tileEngineRef.current;

    let b = { minX: 0, minY: 0, maxX: canvas.width, maxY: canvas.height };
    const sel = selectionEngineRef.current?.hasSelection() ? selectionEngineRef.current.getSelection() : null;
    if (sel) {
      b = sel.bounds;
    } else if (area) {
      b = area;
    } else {
      // No selection: transform what is painted on the layer (its non-transparent bounds),
      // not the whole canvas, so the handles sit on the artwork as in CSP / Krita
      // Read without stalling, and only the tiles a sparse layer has (not the whole canvas)
      const lm = layerManagerRef.current;
      const occupied = lm.occupiedTiles(activeLayer.id);
      if (occupied && occupied.length === 0) return null;
      const ts = te.tileSize;
      let box = { x: 0, y: 0, w: canvas.width, h: canvas.height };
      if (occupied) {
        const x0 = Math.min(...occupied.map((c) => c.col)) * ts;
        const y0 = Math.min(...occupied.map((c) => c.row)) * ts;
        box = {
          x: x0,
          y: y0,
          w: Math.min(canvas.width, (Math.max(...occupied.map((c) => c.col)) + 1) * ts) - x0,
          h: Math.min(canvas.height, (Math.max(...occupied.map((c) => c.row)) + 1) * ts) - y0,
        };
      }
      if (!lm.allowFullCanvasTextures && box.w * box.h > (lm.deviceProfile.isConstrained ? 4_194_304 : 16_777_216)) return null;
      const [boxPixels] = await lm.readAsync(activeLayer.id, [box]);
      const content = findContentBounds(boxPixels, box.w, box.h);
      if (!content) return null;
      b = { minX: box.x + content.minX, minY: box.y + content.minY, maxX: box.x + content.maxX + 1, maxY: box.y + content.maxY + 1 };
    }

    // Integer, in-canvas rect: the GPU read/write below are exact-pixel operations
    const x = Math.max(0, Math.min(canvas.width - 1, Math.floor(b.minX)));
    const y = Math.max(0, Math.min(canvas.height - 1, Math.floor(b.minY)));
    const w = Math.min(canvas.width - x, Math.max(1, Math.ceil(b.maxX) - x + (sel ? 1 : 0)));
    const h = Math.min(canvas.height - y, Math.max(1, Math.ceil(b.maxY) - y + (sel ? 1 : 0)));

    const lm = layerManagerRef.current;
    if (!lm.allowFullCanvasTextures && w * h > (lm.deviceProfile.isConstrained ? 4_194_304 : 16_777_216)) return null;
    const [layerPixels] = await lm.readAsync(activeLayer.id, [{ x, y, w, h }]);
    if (!isCurrent() || layerManagerRef.current?.getLayerItem(activeLayer.id) !== item) return null;
    liftedRectRef.current = { x, y, width: w, height: h, rotation: 0 };
    carry.lift(activeLayer.id, lm.getLayerVersion(activeLayer.id), { x: x + w / 2, y: y + h / 2 }, Boolean(sel));
    // Straight-alpha copy for the floating preview
    const source = document.createElement('canvas');
    source.width = w;
    source.height = h;
    {
      const sctx = source.getContext('2d')!;
      const simg = sctx.createImageData(w, h);
      for (let i = 0; i < layerPixels.length; i += 4) {
        const a = layerPixels[i + 3];
        if (!a) continue;
        const k = 255 / a;
        simg.data[i] = layerPixels[i] * k;
        simg.data[i + 1] = layerPixels[i + 1] * k;
        simg.data[i + 2] = layerPixels[i + 2] * k;
        simg.data[i + 3] = a;
      }
      sctx.putImageData(simg, 0, 0);
    }
    const mask = sel ? selectionEngineRef.current!.getMaskData() : null;

    transformMaskCanvasRef.current = null;
    if (mask) {
      const maskCanvas = document.createElement('canvas');
      maskCanvas.width = w;
      maskCanvas.height = h;
      const mctx = maskCanvas.getContext('2d')!;
      const mimg = mctx.createImageData(w, h);
      for (let row = 0; row < h; row++) {
        for (let col = 0; col < w; col++) {
          const i = (row * w + col) * 4;
          mimg.data[i] = mimg.data[i + 1] = mimg.data[i + 2] = 255;
          mimg.data[i + 3] = getSelectionMaskAlpha(mask, x + col, y + row);
        }
      }
      mctx.putImageData(mimg, 0, 0);
      transformMaskCanvasRef.current = maskCanvas;

      // Only selected pixels float; feathered edges split between the float and the layer
      const ctx = source.getContext('2d')!;
      const img = ctx.getImageData(0, 0, w, h);
      for (let row = 0; row < h; row++) {
        for (let col = 0; col < w; col++) {
          const m = getSelectionMaskAlpha(mask, x + col, y + row) / 255;
          const i = (row * w + col) * 4;
          img.data[i + 3] = img.data[i + 3] * m;
          for (let c = 0; c < 4; c++) layerPixels[i + c] = layerPixels[i + c] * (1 - m);
        }
      }
      ctx.putImageData(img, 0, 0);
    } else {
      layerPixels.fill(0);
    }
    lm.writeRegion(activeLayer.id, x, y, w, h, layerPixels);

    return { source, x, y, w, h };
  };

  const groupTargets = (groupId: string) => collectGroupTransformLayers(layersRef.current, groupId, canEditPixels);

  /** Editable layers picked in the Layers panel (folders count as their children), when more than one */
  const multiSelectTargets = (anchor: LayerModel): string[] | null => {
    const picked = selectedLayerIdsRef?.current;
    if (!picked || picked.size < 2 || !picked.has(anchor.id)) return null;
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const layer of layersRef.current) {
      if (!picked.has(layer.id)) continue;
      const found = layer.layerType === 'group' ? groupTargets(layer.id)
        : (layer.layerType === 'raster' || layer.layerType === 'vector') && !layer.isLocked && canEditPixels(layer) ? [layer] : [];
      for (const { id } of found) if (!seen.has(id)) { seen.add(id); ids.push(id); }
    }
    return ids.length > 1 ? ids : null;
  };

  const groupTargetsAreCurrent = (groupId: string, ids: readonly string[]) => {
    if (multiTargetsRef.current) {
      const byId = new Map(layersRef.current.map((layer) => [layer.id, layer]));
      return ids.every((id) => {
        const layer = byId.get(id);
        return Boolean(layer && !layer.isLocked && canEditPixels(layer));
      });
    }
    const targets = groupTargets(groupId);
    const targetIds = new Set(targets.map(({ id }) => id));
    return ids.length === targetIds.size && ids.every((id) => targetIds.has(id));
  };

  const liftGroupForTransform = async (
    groupId: string, ids: readonly string[], isCurrent: () => boolean,
    install: (source: HTMLCanvasElement, x: number, y: number) => void,
    opts?: { content?: (Bounds | null)[]; skipPreview?: boolean },
  ) => {
    const lm = layerManagerRef.current;
    const te = tileEngineRef.current;
    const selection = selectionEngineRef.current;
    if (!canvas || !lm || !te) return false;
    const { width, height } = canvas;
    const maxPixels = lm.deviceProfile.isConstrained ? 4_194_304 : 16_777_216;
    const fits = (w: number, h: number) => lm.allowFullCanvasTextures || w * h <= maxPixels;
    const sel = selection?.getSelection();
    const snapshots = ids.map((id) => ({ id, item: lm.getLayerItem(id), version: lm.getLayerVersion(id) }));
    const current = () => isCurrent() && selection?.getSelection() === sel &&
      snapshots.every(({ id, item, version }) => item && lm.getLayerItem(id) === item && lm.getLayerVersion(id) === version);
    if (!current()) return false;

    const content: Awaited<ReturnType<typeof readTransformContentBounds>>[] = opts?.content && !sel ? [...opts.content] : [];
    if (!sel && !opts?.content) {
      for (const id of ids) {
        content.push(await readTransformContentBounds(lm, id, width, height, te.tileSize, fits));
        if (!current()) return false;
      }
    }
    const bounds = sel?.bounds ?? unionTransformBounds(content);
    if (!bounds) return false;
    const rect = transformRect(bounds, width, height, Boolean(sel));
    const { x, y, w, h } = rect;
    const selectionMask = sel ? selection?.getMaskData() : null;
    // Without a selection each child is lifted only over its own content, so a large folder whose
    // children each cover part of the canvas does not need one full-box copy per child.
    // Masks stay box-sized: the compositor aligns a mask with its parent's origin.
    const cropChildren = !selectionMask && ids.length > 1 &&
      ids.every((id) => lm.getLayerItem(id)?.model.layerType !== 'mask');
    const childRects = ids.map((_, i) => {
      if (!cropChildren) return rect;
      const own = content[i];
      if (!own) return null;
      const cx = Math.max(x, Math.floor(own.minX));
      const cy = Math.max(y, Math.floor(own.minY));
      const cw = Math.min(x + w, Math.ceil(own.maxX)) - cx;
      const ch = Math.min(y + h, Math.ceil(own.maxY)) - cy;
      return cw > 0 && ch > 0 ? { x: cx, y: cy, w: cw, h: ch } : null;
    });
    const childBytes = childRects.reduce((sum, r) => sum + (r ? r.w * r.h * 4 : 0), 0);
    // Children (twice with a selection: the remainder stays too), plus the preview and one box-sized
    // copy while each child is painted back.
    const liftedBytes = childBytes * (selectionMask ? 2 : 1) + w * h * 4 * 2;
    if (!fits(w, h) || liftedBytes > (lm.deviceProfile.isConstrained ? 96 : 1024) * 1048576) {
      throw new RangeError('Folder transform exceeds the pixel budget');
    }

    let maskCanvas: HTMLCanvasElement | null = null;
    let coverage: Uint8ClampedArray | undefined;
    if (selectionMask) {
      maskCanvas = document.createElement('canvas');
      maskCanvas.width = w;
      maskCanvas.height = h;
      const paint = maskCanvas.getContext('2d')!;
      const image = paint.createImageData(w, h);
      coverage = image.data;
      for (let row = 0; row < h; row++) {
        for (let col = 0; col < w; col++) {
          const index = (row * w + col) * 4;
          coverage[index] = coverage[index + 1] = coverage[index + 2] = 255;
          coverage[index + 3] = getSelectionMaskAlpha(selectionMask, x + col, y + row);
        }
      }
      paint.putImageData(image, 0, 0);
    }

    // Stage the complete lift before changing any layer or reserving resident textures.
    const sources = new Map<string, HTMLCanvasElement>();
    const origins = new Map<string, SourceOrigin>();
    const remainders = new Map<string, Uint8Array>();
    for (const [i, id] of ids.entries()) {
      const child = childRects[i];
      if (!child) {
        const blank = document.createElement('canvas');
        blank.width = blank.height = 0;
        sources.set(id, blank);
        origins.set(id, { x: 0, y: 0 });
        continue;
      }
      const [pixels] = await lm.readAsync(id, [child]);
      if (!current()) return false;
      sources.set(id, liftTransformPixels(pixels, child.w, child.h, coverage));
      if (cropChildren) origins.set(id, { x: child.x - x, y: child.y - y });
      if (coverage) remainders.set(id, pixels);
    }
    if (!groupTargetsAreCurrent(groupId, ids)) return false;
    let preview: HTMLCanvasElement;
    if (opts?.skipPreview) {
      preview = document.createElement('canvas'); // only its size is read: never drawn on
      preview.width = w;
      preview.height = h;
    } else preview = groupTransformPreview(layersRef.current, sources, w, h, origins);
    const written: string[] = [];
    try {
      lm.pin('transform', ids);
      liftedRectRef.current = { x, y, width: w, height: h, rotation: 0 };
      for (const id of ids) baseline(id);
      for (const [i, id] of ids.entries()) {
        carry.lift(id, lm.getLayerVersion(id), { x: x + w / 2, y: y + h / 2 }, Boolean(sel));
        written.push(id);
        const child = childRects[i];
        if (!child) continue; // nothing painted in the box: nothing to lift
        const remaining = remainders.get(id);
        if (remaining) lm.writeRegion(id, x, y, w, h, remaining);
        else lm.clearLayerRegion(id, child.x, child.y, child.w, child.h);
      }
      transformMaskCanvasRef.current = maskCanvas;
      groupSourcesRef.current = sources;
      groupOriginsRef.current = origins.size ? origins : null;
      install(preview, x, y);
    } catch (error) {
      for (const id of written) {
        lm.revertToPingPong(id);
        baseline(id);
      }
      lm.pin('transform', null);
      throw error;
    }
    return true;
  };

  const shiftedBox = (box: TransformBox, start: Point, point: Point): TransformBox =>
    start.x === point.x && start.y === point.y
      ? box : { ...box, x: box.x + point.x - start.x, y: box.y + point.y - start.y };

  /** The box an in-place transform starts from: the targets' painted bounds, read without lifting anything */
  const measureInPlace = async (ids: readonly string[], isCurrent: () => boolean) => {
    const lm = layerManagerRef.current;
    const te = tileEngineRef.current;
    if (!canvas || !lm || !te) return null;
    const { width, height } = canvas;
    const maxPixels = lm.deviceProfile.isConstrained ? 4_194_304 : 16_777_216;
    const fits = (w: number, h: number) => lm.allowFullCanvasTextures || w * h <= maxPixels;
    const snapshots = ids.map((id) => ({ id, item: lm.getLayerItem(id), version: lm.getLayerVersion(id) }));
    const current = () => isCurrent() && !selectionEngineRef.current?.hasSelection() &&
      snapshots.every(({ id, item, version }) => item && lm.getLayerItem(id) === item && lm.getLayerVersion(id) === version);
    const content: (Bounds | null)[] = [];
    for (const id of ids) {
      if (!current()) return null;
      content.push(await readTransformContentBounds(lm, id, width, height, te.tileSize, fits));
    }
    if (!current()) return null;
    const bounds = unionTransformBounds(content);
    if (!bounds) return null;
    const rect = transformRect(bounds, width, height, false);
    if (!fits(rect.w, rect.h)) throw new RangeError('Transform exceeds the pixel budget');
    return { ...rect, content };
  };

  const startTransformMode = async (mode: DistortMode | 'transform' = 'transform', layer = activeLayerRef.current, forceLift = false): Promise<void> => {
    if (ctx.rejectAdjustmentPixels(layer)) return;
    if (transformLayerIdRef.current) {
      if (mode === 'puppet') setDistortMode(mode);
      return;
    }
    if (pendingTransformRef.current) return;

    // Quick Mask mode: Transform moves/scales/rotates the ruby-red Quick Mask itself with real-time live preview
    const qmEngine = selectionEngineRef.current;
    if (mode === 'transform' && qmEngine?.isQuickMaskMode() && qmEngine.hasSelection() && canvas) {
      const mask = qmEngine.getMaskData();
      if (mask && mask.activePixelCount > 0) {
        const minX = Math.max(0, mask.bounds.minX);
        const minY = Math.max(0, mask.bounds.minY);
        const maxX = Math.min(mask.width - 1, mask.bounds.maxX);
        const maxY = Math.min(mask.height - 1, mask.bounds.maxY);
        const w = maxX - minX + 1;
        const h = maxY - minY + 1;
        if (w > 0 && h > 0) {
          const maskCanvas = document.createElement('canvas');
          maskCanvas.width = w;
          maskCanvas.height = h;
          const mCtx = maskCanvas.getContext('2d')!;
          const mImg = mCtx.createImageData(w, h);
          const mPx = mImg.data;

          const previewCanvas = document.createElement('canvas');
          previewCanvas.width = w;
          previewCanvas.height = h;
          const pCtx = previewCanvas.getContext('2d')!;
          const pImg = pCtx.createImageData(w, h);
          const pPx = pImg.data;

          for (let row = 0; row < h; row++) {
            for (let col = 0; col < w; col++) {
              const cov = getSelectionMaskAlpha(mask, minX + col, minY + row);
              if (!cov) continue;
              const k = (row * w + col) * 4;
              mPx[k] = mPx[k + 1] = mPx[k + 2] = 255;
              mPx[k + 3] = cov;
              pPx[k] = 239;
              pPx[k + 1] = 68;
              pPx[k + 2] = 68;
              pPx[k + 3] = Math.max(1, Math.round((cov * 122) / 255));
            }
          }
          mCtx.putImageData(mImg, 0, 0);
          pCtx.putImageData(pImg, 0, 0);

          const selBefore = qmEngine.exportSnapshot();
          const initialBox: TransformBox = { x: minX, y: minY, width: w, height: h, rotation: 0 };
          quickMaskOnlyRef.current = true;
          transformMaskCanvasRef.current = maskCanvas;
          transformSelectionBeforeRef.current = selBefore;
          transformLayerIdRef.current = layer?.id ?? '__quick_mask__';
          transformTargetIdsRef.current = [];
          transformInitialBoxRef.current = initialBox;
          transformSourceCanvasRef.current = previewCanvas;
          meshWarpInitialBoundsRef.current = { minX, minY, width: w, height: h };
          resetTransformSteps(initialBox);
          setTransformBox(initialBox);
          setTransformPreviewUrl(previewCanvas.toDataURL());
          setDistortMode('transform');
          setIsTransformActive(true);
          qmEngine.setOverlayHidden(true);
          ctx.requestRender();
          return;
        }
      }
    }

    const multi = layer && mode !== 'puppet' ? multiSelectTargets(layer) : null;
    const isGroup = layer?.layerType === 'group' || Boolean(multi);
    if (!layer || (!isGroup && !canEditPixels(layer))) {
      warn('請先選取可編輯、未鎖定的圖層，再開始變形。', 3000);
      return;
    }
    const ids = multi ?? (isGroup ? groupTargets(layer.id).map(({ id }) => id) : [layer.id]);
    if (!ids.length) {
      warn('這個資料夾沒有可變形的圖層。請確認資料夾及子圖層已解鎖，且你有編輯權限。', 3500);
      return;
    }
    if (mode === 'puppet' && ids.length > 1) {
      warn('操控變形一次只能處理一個圖層。請選取組內的一個圖層，或使用網格變形。', 3500);
      return;
    }
    // A live layer (第四批) changes its recipe, not its pixels: whole layer, no puppet warp
    const liveLayer = !isGroup && ctx.liveTransform && ctx.livePaintBlock?.(layer) ? layer.id : null;
    if (liveLayer && mode === 'puppet') {
      ctx.liveTransform?.(liveLayer, { kind: 'warp', mode: 'mesh', bounds: { x: 0, y: 0, width: 0, height: 0 }, grid: 0, points: [], uv: [] });
      return;
    }
    // Several cels picked on the timeline: the same change goes to each of them
    if (liveLayer && mode !== 'transform' && ctx.fileObject?.corners(layer)) {
      // A file object moves, scales and turns; bending it needs pixels of its own
      if (await ctx.fileObject.ask(layer, 'edit') !== 'raster') return;
      const now = layersRef.current.find((l) => l.id === layer.id);
      return now && !ctx.livePaintBlock?.(now) ? startTransformMode(mode, now, forceLift) : undefined;
    }
    let cels = multi || liveLayer || mode === 'puppet' ? null : ctx.celScope?.resolve(layer.id) ?? null;
    if ((mode !== 'transform' && isGroup) || (mode === 'puppet' && ctx.celScope?.resolve(layer.id))) {
      if (cels || mode === 'puppet') warn(ctx.celScope!.texts().onlyThisCel, 3500);
      cels = null;
    }
    const request = { layerId: layer.id };
    pendingTransformRef.current = request;
    multiTargetsRef.current = multi;
    const manager = layerManagerRef.current;
    const isCurrent = () => pendingTransformRef.current === request && manager === layerManagerRef.current &&
      activeLayerRef.current?.id === layer.id;
    const selBefore = selectionEngineRef.current?.exportSnapshot() ?? null;
    const install = (source: HTMLCanvasElement | null, x: number, y: number, width = source?.width ?? 1, height = source?.height ?? 1) => {
      const url = source ? source.toDataURL() : null;
      const initialBox: TransformBox = { x, y, width, height, rotation: 0 };
      resetTransformSteps(initialBox);
      const drag = groupDragRef.current;
      if (drag?.layerId === layer.id) {
        drag.box = initialBox;
        setTransformBox(shiftedBox(initialBox, drag.start, drag.point));
        if (drag.pointerId === null) {
          commitTransformBoxStep();
          groupDragRef.current = null;
        }
      } else setTransformBox(initialBox);
      transformLayerIdRef.current = layer.id;
      transformTargetIdsRef.current = ids;
      placesRef.current = placesOf(ids);
      transformSelectionBeforeRef.current = selBefore;
      transformInitialBoxRef.current = initialBox;
      transformSourceCanvasRef.current = source;
      meshWarpInitialBoundsRef.current = { minX: x, minY: y, width, height };
      setTransformPreviewUrl(url);
      setDistortMode(mode);
      setIsTransformActive(true);
      celsRef.current = cels;
      rampBoxesRef.current = null;
      showGhosts(cels, layer.id);
      ctx.requestRender();
    };
    try {
      if (liveLayer) {
        // Its last change may still be on its way to the canvas
        await ctx.fileObject?.drawn(liveLayer);
        if (!isCurrent()) return;
      }
      const corners = liveLayer ? ctx.fileObject?.corners(layersRef.current.find((l) => l.id === liveLayer)) : null;
      if (corners && manager?.canPreviewTransformInPlace(ids)) {
        const xs = corners.map((p) => p.x), ys = corners.map((p) => p.y);
        const x = Math.min(...xs), y = Math.min(...ys);
        inPlaceRef.current = { ids, isGroup: false, multi: false, content: [null] };
        install(null, x, y, Math.max(...xs) - x, Math.max(...ys) - y);
        const frame = frameOnCorners(transformInitialBoxRef.current, corners);
        resetTransformSteps(frame);
        setTransformBox(frame);
        return;
      }
      // Without a selection the layers are previewed where they are in the stack (lines above stay
      // above, clipping and masks show live) and lifted only on apply; the distort modes lift now.
      if (mode === 'transform' && !forceLift && (liveLayer || !selectionEngineRef.current?.hasSelection()) &&
          manager?.canPreviewTransformInPlace(ids)) {
        const measured = await measureInPlace(ids, isCurrent);
        if (!isCurrent()) return;
        if (!measured) {
          warn(!isGroup ? '這個圖層上還沒有可變形的內容。'
            : multi ? '選取的圖層在目前的範圍內沒有可變形的內容，或圖層剛有變動。'
              : '這個資料夾在目前的範圍內沒有可變形的內容，或圖層剛有變動。', 3500);
          return;
        }
        inPlaceRef.current = { ids, isGroup, multi: Boolean(multi), content: measured.content };
        // Layers that go on from their original pixels say where those are, also past the canvas edge
        const exact = ids.map((id, i) => (cels ? null : carry.bounds(id, manager.getLayerVersion(id))) ?? measured.content[i]);
        const all = exact.some((b, i) => b !== measured.content[i]) ? unionTransformBounds(exact) : null;
        if (all) install(null, all.minX, all.minY, all.maxX - all.minX, all.maxY - all.minY);
        else install(null, measured.x, measured.y, measured.w, measured.h);
        return;
      }
      if (isGroup) {
        if (!await liftGroupForTransform(layer.id, ids, isCurrent, install) && isCurrent()) {
          warn(multi ? '選取的圖層在目前的範圍內沒有可變形的內容，或圖層剛有變動。'
            : '這個資料夾在目前的範圍內沒有可變形的內容，或圖層剛有變動。', 3500);
        }
      } else {
        // One grid over several cels has to cover what every one of them has
        const area = cels && mode !== 'transform' && !selectionEngineRef.current?.hasSelection()
          ? await contentOfCels(cels, isCurrent) : null;
        if (!isCurrent()) return;
        const lifted = await liftSelectionForTransform(layer, isCurrent, area);
        if (!isCurrent()) return;
        if (!lifted) {
          warn('這個圖層上還沒有可變形的內容。', 3000);
          return;
        }
        manager?.pin('transform', layer.id);
        install(lifted.source, lifted.x, lifted.y);
      }
    } catch (error) {
      if (!isCurrent()) return;
      inPlaceRef.current = null;
      groupSourcesRef.current = null;
      groupOriginsRef.current = null;
      multiTargetsRef.current = null;
      transformMaskCanvasRef.current = null;
      if (!isGroup) manager?.revertToPingPong(layer.id);
      manager?.pin('transform', null);
      ctx.requestRender();
      warn(isGroup && error instanceof RangeError
        ? (multi ? '選取圖層的變形範圍太大，請縮小選區後再試。' : '資料夾的變形範圍太大，請縮小選區後再試。')
        : '無法開始變形，請再試一次。', 3500);
    } finally {
      if (pendingTransformRef.current === request) {
        pendingTransformRef.current = null;
        if (!transformLayerIdRef.current) groupDragRef.current = null;
      }
    }
  };

  const startGroupDrag = (layer: LayerModel, pointerId: number, point: Point) => {
    if (layer.layerType !== 'group') return;
    groupDragRef.current = { layerId: layer.id, pointerId, start: point, point, box: null };
    void startTransformMode('transform', layer).finally(() => {
      if (!pendingTransformRef.current && !transformLayerIdRef.current) groupDragRef.current = null;
    });
  };

  const moveGroupDrag = (pointerId: number, point: Point) => {
    const drag = groupDragRef.current;
    if (drag?.pointerId !== pointerId) return false;
    drag.point = point;
    if (drag.box) setTransformBox(shiftedBox(drag.box, drag.start, point));
    return true;
  };

  const endGroupDrag = (pointerId: number) => {
    const drag = groupDragRef.current;
    if (drag?.pointerId !== pointerId) return;
    if (drag.box) {
      commitTransformBoxStep();
      groupDragRef.current = null;
    } else drag.pointerId = null;
  };

  const cancelPendingTransform = () => {
    if (!pendingTransformRef.current) return false;
    pendingTransformRef.current = null;
    groupDragRef.current = null;
    return true;
  };

  /**
   * Paste (CSP-like): the copied pixels float over the active layer at the place they were copied
   * from, in the transform box — move / scale / rotate, Enter pastes, Esc drops them. Nothing is
   * lifted, so cancelling leaves the layer as it was.
   */
  const startFloatingPaste = (source: HTMLCanvasElement, x: number, y: number, layer = activeLayerRef.current) => {
    if (ctx.rejectPixelEdit(layer)) return;
    if (transformLayerIdRef.current) return;
    if (!layer || !canEditPixels(layer)) {
      warn('請先選取自己可編輯、未鎖定的圖層，再貼上。', 3000);
      return;
    }
    cancelPendingTransform();
    transformLayerIdRef.current = layer.id;
    transformTargetIdsRef.current = [layer.id];
    transformSelectionBeforeRef.current = selectionEngineRef.current?.exportSnapshot() ?? null;
    ctx.layerManagerRef.current?.pin('transform', layer.id);
    isPasteRef.current = true;
    transformMaskCanvasRef.current = source; // the pasted pixels become the selection
    const initialBox: TransformBox = { x, y, width: source.width, height: source.height, rotation: 0 };
    resetTransformSteps(initialBox);
    setTransformBox(initialBox);
    transformInitialBoxRef.current = initialBox;
    liftedRectRef.current = initialBox;
    transformSourceCanvasRef.current = source;
    meshWarpInitialBoundsRef.current = { minX: x, minY: y, width: source.width, height: source.height };
    setTransformPreviewUrl(source.toDataURL());
    setDistortMode('transform');
    setIsTransformActive(true);
  };

  const clearTransform = (keepGhosts = false) => {
    celsRef.current = null;
    rampBoxesRef.current = null;
    if (!keepGhosts) celScopeStore.setGhosts(null);
    if (inPlaceRef.current) {
      inPlaceRef.current = null;
      ctx.layerManagerRef.current?.setTransformPreview(null);
    }
    isPasteRef.current = false;
    if (quickMaskOnlyRef.current) {
      quickMaskOnlyRef.current = false;
      selectionEngineRef.current?.setOverlayHidden(false);
    }
    transformMaskCanvasRef.current = null;
    transformSelectionBeforeRef.current = null;
    transformLayerIdRef.current = null;
    transformTargetIdsRef.current = [];
    groupSourcesRef.current = null;
    groupOriginsRef.current = null;
    multiTargetsRef.current = null;
    pendingTransformRef.current = null;
    groupDragRef.current = null;
    applyingGroupRef.current = false;
    ctx.layerManagerRef.current?.pin('transform', null);
    transformSourceCanvasRef.current = null;
    updateSteps(null);
    setIsTransformActive(false);
    setTransformPreviewUrl(null);
  };

  const finishTransform = (keepGhosts = false) => {
    clearTransform(keepGhosts);
    ctx.selectTool('brush');
  };

  /**
   * Where one lifted folder child sits before and after the transform (its own crop of the box), so
   * only the tiles it leaves or lands on are drawn and diffed; null when it fills the whole box.
   */
  const childBoxes = (layerId: string, initBox: TransformBox, curBox: TransformBox) => {
    const source = groupSourcesRef.current?.get(layerId);
    const origin = groupOriginsRef.current?.get(layerId);
    if (!source || !origin) return null;
    if (!source.width || !source.height) return 'empty' as const;
    const rect = liftedRectRef.current;
    const from: TransformBox = { x: rect.x + origin.x, y: rect.y + origin.y, width: source.width, height: source.height, rotation: 0 };
    if (curBox.basis) {
      // A turned frame slants the content: bound the child's corners after the map
      const m = boxMatrix(initBox, curBox);
      const pts = [[from.x, from.y], [from.x + from.width, from.y], [from.x + from.width, from.y + from.height], [from.x, from.y + from.height]]
        .map(([x, y]) => m.apply({ x, y }));
      const minX = Math.min(...pts.map(p => p.x)); const maxX = Math.max(...pts.map(p => p.x));
      const minY = Math.min(...pts.map(p => p.y)); const maxY = Math.max(...pts.map(p => p.y));
      return { from, to: { x: minX, y: minY, width: maxX - minX, height: maxY - minY, rotation: 0 } };
    }
    const centre = boxMatrix(initBox, curBox).apply({ x: from.x + from.width / 2, y: from.y + from.height / 2 });
    const width = from.width * curBox.width / initBox.width;
    const height = from.height * curBox.height / initBox.height;
    const to: TransformBox = { x: centre.x - width / 2, y: centre.y - height / 2, width, height, rotation: curBox.rotation };
    return { from, to };
  };

  /** Where the lifted source goes, in units from its centre */
  const placeOf = (initBox: TransformBox, curBox: TransformBox) => {
    const { x, y, width, height } = liftedRectRef.current;
    return centred(boxMatrix(initBox, curBox), x + width / 2, y + height / 2);
  };

  /** Tiles a folder child's transform touches */
  const childTiles = (initBox: TransformBox, curBox: TransformBox) => (layerId: string) => {
    const boxes = childBoxes(layerId, initBox, curBox);
    const to = landing(layerId, liftedRectRef.current, placeOf(initBox, curBox));
    // Nothing of it on the canvas now, but kept pixels may come back in
    if (boxes === 'empty') return to ? boxTiles(liftedRectRef.current, to) : [];
    return boxes ? boxTiles(boxes.from, to ?? boxes.to) : boxTiles(liftedRectRef.current, to ?? curBox);
  };

  /** Where a layer that keeps its original pixels lands (parts from outside the canvas included), else null */
  const landing = (layerId: string, lifted: { width: number; height: number }, place: Matrix): TransformBox | null => {
    const stand = document.createElement('canvas');
    stand.width = stand.height = 0;
    const from = carry.resolve(layerId, stand, place);
    if (from.source === stand) return null;
    const { width: w, height: h } = from.source;
    const kept = movedBounds({ x: -w / 2, y: -h / 2, w, h }, from.place);
    const box = movedBounds({ x: -lifted.width / 2, y: -lifted.height / 2, w: lifted.width, h: lifted.height }, place);
    const x = Math.min(kept.x, box.x), y = Math.min(kept.y, box.y);
    return { x, y, width: Math.max(kept.x + kept.width, box.x + box.width) - x, height: Math.max(kept.y + kept.height, box.y + box.height) - y, rotation: 0 };
  };

  const applyGroup = (
    coords: ReturnType<typeof boxTiles> | ((layerId: string) => ReturnType<typeof boxTiles>),
    paint: (id: string, source: HTMLCanvasElement) => void,
    label: string,
    moveSelection?: () => boolean,
    mapStroke?: (stroke: VectorStroke) => VectorStroke,
    /** The whole change as one matrix; null = a file object cannot follow it and keeps the pixels */
    matrix: LiveAffine | null = null,
  ) => {
    const lm = layerManagerRef.current;
    const id = transformLayerIdRef.current;
    const sources = groupSourcesRef.current;
    if (applyingGroupRef.current || !lm || !id || !sources) return;
    if (!groupTargetsAreCurrent(id, transformTargetIdsRef.current) ||
        transformTargetIdsRef.current.some((targetId) => !lm.getLayerItem(targetId))) {
      cancelTransform();
      return;
    }

    applyingGroupRef.current = true;
    const undo = scopedUndoRef.current;
    const effectiveUserId = ctx.userRef.current?.id || user?.id || 'guest';
    const selectionBefore = transformSelectionBeforeRef.current;
    const origins = groupOriginsRef.current;
    const lifted = liftedRectRef.current;
    const diffs = Array.from(sources, async ([layerId, source]): Promise<GroupTransformEdit> => {
      const diff = await diffTilesAsync(lm, layerId, typeof coords === 'function' ? coords(layerId) : coords, () => {
        // Cropped children are widened to the lifted box one at a time, only while they are painted
        const full = lifted ? expandGroupSource(source, origins?.get(layerId), lifted.width, lifted.height) : source;
        try {
          paint(layerId, full);
        } finally {
          if (full !== source && !carry.owns(full)) full.width = full.height = 0;
        }
      }, 'before');
      const vectorRemovedStrokes = mapStroke && !selectionBefore && lm.getLayerItem(layerId)?.model.layerType === 'vector'
        ? ctx.vectorEngineRef.current?.getStrokes(layerId) : undefined;
      return vectorRemovedStrokes?.length && mapStroke
        ? { layerId, ...diff, vectorRemovedStrokes, vectorAddedStrokes: vectorRemovedStrokes.map(mapStroke) }
        : { layerId, ...diff };
    });
    ctx.requestRender();
    // Keep the original baselines until every child diff succeeds. A remote edit can still cancel.
    commitInOrder(Promise.all(diffs).catch(() => null), (edits) => {
      if (groupSourcesRef.current !== sources || layerManagerRef.current !== lm) return;
      if (!edits || !groupTargetsAreCurrent(id, transformTargetIdsRef.current)) {
        cancelTransform();
        warn('資料夾變形未能完成，已還原各圖層。', 3500);
        return;
      }
      for (const { layerId } of edits) baseline(layerId);
      for (const edit of edits) {
        if (matrix || edit.afterTiles.length) Object.assign(edit, ctx.fileObject?.follow(edit.layerId, matrix));
      }
      if (!moveSelection?.()) selectionEngineRef.current?.clearSelection();
      const selectionAfter = selectionEngineRef.current?.exportSnapshot() ?? null;
      const groupOpId = `op_group_transform_${Date.now()}_${nextGroupOp++}`;
      pushGroupTransformUndo(undo, groupOpId, edits, effectiveUserId, label, selectionBefore, selectionAfter);
      updateUndoRedoState();
      for (const { layerId, afterTiles, vectorRemovedStrokes, vectorAddedStrokes } of edits) {
        const vectorDelta = vectorRemovedStrokes && vectorAddedStrokes && {
          vectorRemovedIds: vectorRemovedStrokes.map(({ id }) => id), vectorAdded: vectorAddedStrokes,
        };
        if (vectorDelta) applyVectorPayload(layerId, vectorDelta);
        commitOp(layerId, 'STROKE', { tool: 'transform', tiles: afterTiles, ...vectorDelta }, true);
      }
      finishTransform();
      refreshSelection();
    });
  };

  // ---------- 多格一起修改 ----------
  /** The move for a cel at `t` (0 = the first picked, 1 = the last) as the box stands now */
  const placeAt = (t: number): Matrix => {
    const lifted = transformInitialBoxRef.current;
    const boxes = rampBoxesRef.current;
    if (!boxes) return boxMatrix(lifted, transformBox);
    const { easing, bezier } = celScopeStore.get();
    return mixedBoxMatrix(lifted, boxes.end === 'first' ? transformBox : boxes.first, boxes.end === 'last' ? transformBox : boxes.last, t, { easing, bezier });
  };

  const affineOf = (initBox: TransformBox, curBox: TransformBox): LiveAffine => {
    const { a, b, c, d, e, f } = transformBoxAffine(initBox, curBox);
    return [a, b, c, d, e, f];
  };

  /** In-place preview: the layers of this cel follow the box, the faint ones stand where they will end up */
  const previewPlaces = (): Map<string, Matrix> => {
    const own = boxMatrix(transformInitialBoxRef.current, transformBox);
    const places = new Map(transformTargetIdsRef.current.map((id) => [id, own]));
    const { ghosts } = celScopeStore.get();
    for (const target of celsRef.current?.targets ?? []) {
      if (ghosts?.has(target.celId) && !places.has(target.layerId)) places.set(target.layerId, placeAt(target.t));
    }
    return places;
  };

  /** Shows some of the other cels faintly (whole layers only: with a selection only part of them would move) */
  const showGhosts = (cels: CelScope | null, layerId: string) => {
    if (!cels || !inPlaceRef.current) return celScopeStore.setGhosts(null);
    const order = [...new Set(cels.targets.map((target) => target.celId))];
    const own = cels.targets.find((target) => target.layerId === layerId)?.celId
      ?? cels.targets.find((target) => transformTargetIdsRef.current.includes(target.layerId))?.celId;
    const at = order.indexOf(own ?? '');
    const limit = layerManagerRef.current?.deviceProfile.isConstrained ? 4 : 6;
    celScopeStore.setGhosts(new Map(spread(order.filter((id) => id !== own), limit)
      .map((id) => [id, order.indexOf(id) < at ? 'before' as const : 'after' as const])));
  };

  const pixelBudget = () => {
    const lm = layerManagerRef.current!;
    const max = lm.deviceProfile.isConstrained ? 4_194_304 : 16_777_216;
    return (w: number, h: number) => lm.allowFullCanvasTextures || w * h <= max;
  };

  /** What all the cels together cover */
  const contentOfCels = async (cels: CelScope, isCurrent: () => boolean): Promise<Bounds | null> => {
    const all: (Bounds | null)[] = [];
    for (const { layerId } of cels.targets) {
      const lm = layerManagerRef.current;
      if (!canvas || !lm || !tileEngineRef.current || !isCurrent()) return null;
      all.push(await readTransformContentBounds(lm, layerId, canvas.width, canvas.height, tileEngineRef.current.tileSize, pixelBudget()));
    }
    return unionTransformBounds(all);
  };

  /**
   * Changes the picked cels one after another: each is read, lifted and drawn back on its own, so 48 of them
   * need no more memory than one. `edit` returns how a cel's lifted pixels go back, or null when it has none.
   */
  const editCels = async (
    cels: CelScope, label: string, tool: 'transform' | 'warp',
    edit: (target: CelTarget, rect: { x: number; y: number; w: number; h: number }) => { tiles: ReturnType<typeof boxTiles>; draw: (source: HTMLCanvasElement) => void; stroke?: (s: VectorStroke) => VectorStroke; matrix?: LiveAffine },
    region: { x: number; y: number; w: number; h: number } | null, mask: HTMLCanvasElement | null,
    onFirst: () => SelectionSnapshot | null, onWritten?: (layerId: string) => void,
  ) => {
    const lm = layerManagerRef.current;
    const te = tileEngineRef.current;
    if (!canvas || !lm || !te || !ctx.celScope) return;
    const { width, height } = canvas;
    const selectionBefore = transformSelectionBeforeRef.current;
    const coverage = mask?.getContext('2d')!.getImageData(0, 0, mask.width, mask.height).data;
    const userId = ctx.userRef.current?.id || user?.id || 'guest';
    let first = true;
    await ctx.celScope.run(cels, async (target) => {
      const { layerId } = target;
      const layer = layersRef.current.find((l) => l.id === layerId);
      const item = lm.getLayerItem(layerId);
      if (!layer || !item || layerManagerRef.current !== lm) throw new Error('layer is gone');
      const follows = tool === 'transform' && !coverage && Boolean(ctx.fileObject?.corners(layer));
      if (!canEditPixels(layer) || (!follows && ctx.livePaintBlock?.(layer))) return layer.isLocked ? 'locked' : 'notYours';
      if (follows) await ctx.fileObject!.drawn(layerId);
      let rect = region;
      if (!rect) {
        const content = await readTransformContentBounds(lm, layerId, width, height, te.tileSize, pixelBudget());
        if (!content) return 'same';
        rect = transformRect(content, width, height, false);
      }
      const { x, y, w, h } = rect;
      const version = lm.getLayerVersion(layerId);
      const [pixels] = await lm.readAsync(layerId, [rect]);
      if (lm.getLayerItem(layerId) !== item || lm.getLayerVersion(layerId) !== version) throw new Error('layer changed meanwhile');
      if (tool === 'transform') carry.lift(layerId, version, { x: x + w / 2, y: y + h / 2 }, Boolean(coverage));
      const source = liftTransformPixels(pixels, w, h, coverage);
      const { tiles, draw, stroke, matrix } = edit(target, rect);
      const work = diffTilesAsync(lm, layerId, tiles, () => {
        if (coverage) lm.writeRegion(layerId, x, y, w, h, pixels);
        else lm.clearLayerRegion(layerId, x, y, w, h);
        draw(source);
        onWritten?.(layerId);
      });
      baseline(layerId); // queued after the reads: the next edit's baseline
      ctx.requestRender();
      const { beforeTiles, afterTiles } = await work;
      if (!carry.owns(source)) source.width = source.height = 0;
      const removed = stroke && layer.layerType === 'vector' ? ctx.vectorEngineRef.current?.getStrokes(layerId) : undefined;
      const added = removed?.length && stroke ? removed.map(stroke) : undefined;
      const selectionAfter = first ? onFirst() : null;
      pushGroupTransformUndo(scopedUndoRef.current, `op_cel_${tool}_${Date.now()}_${nextGroupOp++}`,
        [{ layerId, beforeTiles, afterTiles, ...(follows && ctx.fileObject!.follow(layerId, matrix ?? null)), ...(added ? { vectorRemovedStrokes: removed, vectorAddedStrokes: added } : null) }],
        userId, label, first ? selectionBefore : null, selectionAfter);
      first = false;
      const vector = added && { vectorRemovedIds: removed!.map(({ id }) => id), vectorAdded: added };
      if (vector) applyVectorPayload(layerId, vector);
      commitOp(layerId, 'STROKE', { tool: 'transform', tiles: afterTiles, ...vector }, true);
      return 'done';
    });
    refreshSelection();
    ctx.requestRender();
  };

  const applyToCels = (cels: CelScope) => {
    const lifted = transformInitialBoxRef.current;
    const boxes = rampBoxesRef.current;
    const other = boxes ? boxes[boxes.end === 'first' ? 'last' : 'first'] : lifted;
    if (sameTransformBox(transformBox, lifted) && sameTransformBox(other, lifted)) return cancelTransform();
    const lm = layerManagerRef.current!;
    const places = new Map(cels.targets.map((target) => [target.layerId, placeAt(target.t)]));
    const mask = transformMaskCanvasRef.current;
    const own = places.get(transformLayerIdRef.current ?? '') ?? places.get(transformTargetIdsRef.current[0]) ?? boxMatrix(lifted, transformBox);
    const region = mask ? { x: lifted.x, y: lifted.y, w: lifted.width, h: lifted.height } : null;
    const label = ctx.celScope!.texts().transformStep;
    // The preview stays until each cel has its new pixels, so nothing jumps back in between
    const shown = inPlaceRef.current ? previewPlaces() : null;
    const work = editCels(cels, label, 'transform', (target, rect) => {
      const m = places.get(target.layerId)!;
      const place = centred(m, rect.x + rect.w / 2, rect.y + rect.h / 2);
      const to = landing(target.layerId, { width: rect.w, height: rect.h }, place) ?? movedBounds(rect, m);
      return {
        tiles: boxTiles({ x: rect.x, y: rect.y, width: rect.w, height: rect.h, rotation: 0 }, to),
        draw: (source) => paintPlaced(target.layerId, source, place, to, false),
        matrix: [m.a, m.b, m.c, m.d, m.tx, m.ty],
        stroke: mask ? undefined : (s) => mapVectorStroke(s, { a: m.a, b: m.b, c: m.c, d: m.d, e: m.tx, f: m.ty }),
      };
    }, region, mask, () => {
      const b = movedBounds({ x: lifted.x, y: lifted.y, w: lifted.width, h: lifted.height }, own);
      const moved = moveSelectionBy(mask, centred(own, lifted.x + lifted.width / 2, lifted.y + lifted.height / 2),
        { minX: b.x, minY: b.y, maxX: b.x + b.width, maxY: b.y + b.height });
      if (!moved) selectionEngineRef.current?.clearSelection();
      return selectionEngineRef.current?.exportSnapshot() ?? null;
    }, (layerId) => {
      if (shown?.delete(layerId)) lm.setTransformPreview(shown);
    }).finally(() => {
      lm.setTransformPreview(null);
      celScopeStore.setGhosts(null);
    });
    if (shown) {
      inPlaceRef.current = null;
      finishTransform(true);
    } else cancelTransform();
    void work;
  };

  /** One distort grid on every picked cel */
  const warpCels = (cels: CelScope, warpSource: WarpSource, bounds: WarpBounds, label: string) => {
    const lm = layerManagerRef.current!;
    const { minX, minY, width, height } = meshWarpInitialBoundsRef.current;
    const region = { x: minX, y: minY, w: width, h: height };
    const mask = transformMaskCanvasRef.current;
    const work = editCels(cels, label, 'warp', (target) => ({
      tiles: boxTiles({ x: minX, y: minY, width, height, rotation: 0 },
        { x: bounds.minX, y: bounds.minY, width: bounds.width, height: bounds.height, rotation: 0 }),
      draw: (source) => {
        const warped = warpSource(source);
        lm.stampCanvasOnLayer(target.layerId, warped, Math.round(bounds.minX), Math.round(bounds.minY));
        warped.width = warped.height = 0;
      },
    }), region, mask, () => {
      selectionEngineRef.current?.clearSelection();
      return null;
    });
    cancelTransform();
    void work;
  };

  /**
   * Apply of an in-place preview: the pixels are lifted now (the preview only moved the layers'
   * displays), then drawn through the box like a lifted transform.
   */
  const applyInPlace = (live: InPlaceTransform, curBox: TransformBox, initBox: TransformBox) => {
    const lm = layerManagerRef.current;
    const layerId = transformLayerIdRef.current;
    const layer = layersRef.current.find((l) => l.id === layerId);
    if (!lm || !layerId || !layer) {
      cancelTransform();
      return;
    }
    applyingGroupRef.current = true;
    const isCurrent = () => transformLayerIdRef.current === layerId && inPlaceRef.current === live &&
      layerManagerRef.current === lm && activeLayerRef.current?.id === layerId;
    const fail = (message: string) => {
      applyingGroupRef.current = false;
      if (inPlaceRef.current !== live) return;
      cancelTransform();
      warn(message, 3500);
    };
    // Someone else moved it in the meantime: the box no longer lies on it
    if (placesOf(live.ids) !== placesRef.current) return fail('其他裝置更新了此圖層，已取消變形。');
    // A live layer: the box's matrix goes into its recipe
    if (!live.isGroup && ctx.livePaintBlock?.(layer)) {
      const result = ctx.liveTransform?.(layerId, { kind: 'affine', matrix: affineOf(initBox, curBox) });
      if (result) {
        applyingGroupRef.current = false;
        const shown = result === 'handled' ? previewPlaces() : null;
        finishTransform();
        if (shown) {
          // The moved display stays until the layer has its new pixels, so nothing jumps back in between
          lm.setTransformPreview(shown);
          ctx.fileObject?.hold(layerId, () => {
            if (layerManagerRef.current === lm && !inPlaceRef.current) lm.setTransformPreview(null);
          });
        }
        ctx.requestRender();
        return;
      }
    }
    void (async () => {
      try {
        if (live.isGroup) {
          const ok = await liftGroupForTransform(layerId, live.ids, isCurrent, () => {
            // The lifted copy now carries the move: the displays go back in the same task
            lm.setTransformPreview(null);
          }, { content: live.content, skipPreview: true });
          if (!ok) return fail(live.multi ? '選取的圖層在目前的範圍內沒有可變形的內容，或圖層剛有變動。' : '這個資料夾在目前的範圍內沒有可變形的內容，或圖層剛有變動。');
          applyingGroupRef.current = false;
          applyGroup(childTiles(initBox, curBox), (id, source) => drawTransform(id, source, curBox, initBox, childBoxes(id, initBox, curBox)),
            live.multi ? '多圖層變形' : '資料夾變形', undefined, (stroke) => transformGroupVectorStroke(stroke, initBox, curBox), affineOf(initBox, curBox));
          return;
        }
        const lifted = await liftSelectionForTransform(layer, isCurrent);
        if (!lifted) return fail('無法開始變形，請再試一次。');
        lm.setTransformPreview(null);
        lm.pin('transform', layerId);
        transformSourceCanvasRef.current = lifted.source;
        applyingGroupRef.current = false;
        applySingle(layerId, curBox, initBox);
      } catch (error) {
        lm.setTransformPreview(null);
        if (!live.isGroup) lm.revertToPingPong(layerId);
        fail(live.isGroup && error instanceof RangeError
          ? (live.multi ? '選取圖層的變形範圍太大，請縮小選區後再試。' : '資料夾的變形範圍太大，請縮小選區後再試。')
          : '無法開始變形，請再試一次。');
      }
    })();
  };

  /** Returns true when the selection was moved with the content (else the caller drops it) */
  const applyTransform = (): boolean => {
    if (quickMaskOnlyRef.current) {
      const initBox = transformInitialBoxRef.current;
      const curBox = transformBox;
      const selBefore = transformSelectionBeforeRef.current;
      if (!sameTransformBox(curBox, initBox)) {
        moveSelectionWith(curBox, initBox);
        const selAfter = selectionEngineRef.current?.exportSnapshot() ?? null;
        const effectiveUserId = ctx.userRef.current?.id || user?.id || 'guest';
        const layerId = activeLayerRef.current?.id ?? transformLayerIdRef.current ?? '__quick_mask__';
        scopedUndoRef.current.push({
          opId: `op_quickmask_transform_${Date.now()}`,
          userId: effectiveUserId,
          layerId,
          opType: 'STROKE',
          beforeTiles: [],
          afterTiles: [],
          selectionBefore: selBefore,
          selectionAfter: selAfter,
          timestamp: Date.now(),
          desc: '移動快速遮色片',
        });
        updateUndoRedoState();
        refreshSelection();
      }
      finishTransform();
      ctx.requestRender();
      return true;
    }
    if (celsRef.current && !isPasteRef.current) {
      if (!applyingGroupRef.current) applyToCels(celsRef.current);
      return false;
    }
    const live = inPlaceRef.current;
    if (live) {
      if (applyingGroupRef.current) return false;
      const initBox = transformInitialBoxRef.current;
      if (sameTransformBox(transformBox, initBox)) cancelTransform();
      else applyInPlace(live, transformBox, initBox);
      return false;
    }
    const layerId = transformLayerIdRef.current;
    if (!layerId || !layerManagerRef.current || !pixiAppRef.current || !tileEngineRef.current || !transformSourceCanvasRef.current) {
      cancelTransform();
      return false;
    }

    const isGroup = groupSourcesRef.current !== null;
    const item = layerManagerRef.current.getLayerItem(layerId);
    if (!isGroup && (!item || !canEditPixels(item.model))) {
      cancelTransform();
      return false;
    }

    const initBox = transformInitialBoxRef.current;
    const curBox = transformBox;
    if (applyingGroupRef.current) return false;
    // An untouched lift is a no-op; an untouched paste still pastes (in place)
    if (sameTransformBox(curBox, initBox) && !isPasteRef.current) {
      cancelTransform();
      return Boolean(selectionEngineRef.current?.hasSelection());
    }

    if (isGroup) {
      applyGroup(childTiles(initBox, curBox), (id, source) => drawTransform(id, source, curBox, initBox, childBoxes(id, initBox, curBox)),
        multiTargetsRef.current ? '多圖層變形' : '資料夾變形', () => moveSelectionWith(curBox, initBox), (stroke) => transformGroupVectorStroke(stroke, initBox, curBox),
        transformMaskCanvasRef.current ? null : affineOf(initBox, curBox));
      return false;
    }

    const model = layersRef.current.find((l) => l.id === layerId);
    if (!isPasteRef.current && model && ctx.livePaintBlock?.(model)) {
      cancelTransform();
      ctx.liveTransform?.(layerId, { kind: 'affine', matrix: affineOf(initBox, curBox) });
      return false;
    }
    return applySingle(layerId, curBox, initBox);
  };

  const applySingle = (layerId: string, curBox: TransformBox, initBox: TransformBox): boolean => {
    const selBefore = transformSelectionBeforeRef.current;
    const moved = moveSelectionWith(curBox, initBox);
    if (!moved) selectionEngineRef.current?.clearSelection();
    const selAfter = selectionEngineRef.current?.exportSnapshot() ?? null;

    // Only the tiles the box was lifted from or lands on change; the untouched layer is in ping-pong
    const lm = layerManagerRef.current!;
    const source = transformSourceCanvasRef.current!;
    const coords = boxTiles(liftedRectRef.current, landing(layerId, liftedRectRef.current, placeOf(initBox, curBox)) ?? curBox);
    const diff = diffTilesAsync(lm, layerId, coords, () => {
      drawTransform(layerId, source, curBox, initBox);
      ctx.requestRender();
    }, 'before');
    baseline(layerId); // queued after the reads: the next edit's baseline

    const effectiveUserId = ctx.userRef.current?.id || user?.id || 'guest';
    commitInOrder(diff, ({ beforeTiles, afterTiles }) => {
      const opId = `op_transform_${Date.now()}`;
      scopedUndoRef.current.push({
        opId,
        userId: effectiveUserId,
        layerId,
        opType: 'STROKE',
        beforeTiles,
        afterTiles,
        selectionBefore: selBefore,
        selectionAfter: selAfter,
        timestamp: Date.now(),
        desc: '自由變形',
      });
      updateUndoRedoState();

      commitOp(layerId, 'STROKE', { tool: 'transform', tiles: afterTiles }, true);
    });

    finishTransform();
    return moved;
  };

  const drawTransform = (
    layerId: string, source: HTMLCanvasElement, curBox: TransformBox, initBox: TransformBox,
    child?: ReturnType<typeof childBoxes>,
  ) => {
    if (child === 'empty') return;
    // A folder child is drawn only where its own content lands, not over the whole box
    paintPlaced(layerId, source, placeOf(initBox, curBox), child?.to ?? curBox, !groupSourcesRef.current);
  };

  /** Draws `source` through `place` (which maps its centred units to the canvas); `area` is where it lands */
  const paintPlaced = (layerId: string, lifted: HTMLCanvasElement, at: Matrix, area: TransformBox, whole: boolean) => {
    const lm = layerManagerRef.current!;
    const { source, place: exact } = carry.resolve(layerId, lifted, at);
    const { width: sw, height: sh } = source;
    const place = onWholePixels(exact, sw, sh);
    const land = movedBounds({ x: -sw / 2, y: -sh / 2, w: sw, h: sh }, place);
    // One pixel more on each side: a turned edge fades out there
    const x0 = Math.max(0, Math.floor(land.x) - 1), y0 = Math.max(0, Math.floor(land.y) - 1);
    const x1 = Math.min(canvas!.width, Math.ceil(land.x + land.width) + 1), y1 = Math.min(canvas!.height, Math.ceil(land.y + land.height) + 1);
    const { a, b, c, d, tx, ty } = place;
    if (x1 <= x0 || y1 <= y0 || resamplePieces(source, [a, b, c, d, tx - (a * sw + c * sh) / 2, ty - (b * sw + d * sh) / 2],
      { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, resampleChoice('transform'), (piece, x, y) => { lm.stampCanvasOnLayer(layerId, piece, x, y); },
      lm.deviceProfile.isConstrained ? 1024 : 2048)) {
      carry.keep(layerId, source, place, lm.getLayerVersion(layerId));
      return;
    }
    carry.drop(layerId);
    if (lm.allowFullCanvasTextures && source.width <= lm.maxTextureSize && source.height <= lm.maxTextureSize) {
      const tex = Texture.from(source);
      const spr = Sprite.from(tex);
      // A render root's own transform is replaced by the tile offset when it is drawn tile by tile,
      // so the placed sprite goes inside a plain holder (a sparse layer otherwise lost the move).
      const holder = new Container();
      holder.addChild(spr);
      try {
        spr.anchor.set(0.5);
        spr.setFromMatrix(place);
        const target = lm.drawTarget(layerId, { whole });
        if (target instanceof RenderTexture) pixiAppRef.current!.renderer.render({ container: holder, target, clear: false });
        else if (target) {
          const { minX, minY, maxX, maxY } = transformBoxBounds(area);
          target.draw(holder, minX, minY, maxX - minX, maxY - minY);
        }
      } finally {
        holder.destroy({ children: true });
        tex.destroy(true);
      }
    } else {
      const side = tileEngineRef.current!.tileSize;
      const chunk = document.createElement('canvas');
      chunk.width = chunk.height = side;
      const paint = chunk.getContext('2d')!;
      for (const { col, row } of boxTiles(null, area)) {
        const x = col * side;
        const y = row * side;
        paint.resetTransform();
        paint.clearRect(0, 0, side, side);
        paint.setTransform(place.a, place.b, place.c, place.d, place.tx - x, place.ty - y);
        paint.drawImage(source, -source.width / 2, -source.height / 2);
        lm.stampCanvasOnLayer(layerId, chunk, x, y);
      }
      chunk.width = chunk.height = 0;
    }
  };

  /** Renders the lifted selection through the same transform and makes it the selection */
  const moveSelectionWith = (curBox: TransformBox, initBox: TransformBox) => moveSelectionBy(
    transformMaskCanvasRef.current, sourceMatrix(initBox, curBox), transformedLiftBounds(initBox, curBox));

  const moveSelectionBy = (maskCanvas: HTMLCanvasElement | null, place: Matrix, bounds: ReturnType<typeof transformedLiftBounds>) => {
    const selection = selectionEngineRef.current;
    if (!maskCanvas || !canvas || !selection) return false;
    const x = Math.max(0, Math.floor(bounds.minX));
    const y = Math.max(0, Math.floor(bounds.minY));
    const w = Math.min(canvas.width, Math.ceil(bounds.maxX)) - x;
    const h = Math.min(canvas.height, Math.ceil(bounds.maxY)) - y;
    if (w <= 0 || h <= 0) return false;
    const patch = document.createElement('canvas');
    patch.width = w;
    patch.height = h;
    const c2d = patch.getContext('2d', { willReadFrequently: true });
    if (!c2d) return false;
    place = onWholePixels(place, maskCanvas.width, maskCanvas.height);
    c2d.setTransform(place.a, place.b, place.c, place.d, place.tx - x, place.ty - y);
    c2d.drawImage(maskCanvas, -maskCanvas.width / 2, -maskCanvas.height / 2);
    const px = c2d.getImageData(0, 0, w, h).data;
    if (canvas.width * canvas.height > SPARSE_MASK_PIXEL_THRESHOLD) {
      const sparse = new SparseSelectionMask(canvas.width, canvas.height);
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        sparse.set(x + i, y + j, px[(j * w + i) * 4 + 3]);
      }
      selection.applyMask(sparse);
      return selection.hasSelection();
    }
    const coverage = new Uint8Array(canvas.width * canvas.height);
    for (let row = 0; row < h; row++) {
      const offset = (y + row) * canvas.width + x;
      for (let col = 0; col < w; col++) coverage[offset + col] = px[(row * w + col) * 4 + 3];
    }
    selection.applyMask(coverage, 'replace');
    return selection.hasSelection();
  };

  const cancelTransform = () => {
    if (quickMaskOnlyRef.current) {
      finishTransform();
      ctx.requestRender();
      return;
    }
    // Put the lifted pixels back: ping-pong still holds the layer as it was before the lift
    const lm = layerManagerRef.current;
    // An in-place preview lifted nothing: clearing the preview puts the layers back
    for (const id of inPlaceRef.current ? [] : transformTargetIdsRef.current) {
      lm?.revertToPingPong(id);
      if (groupSourcesRef.current) lm?.syncPingPong(id);
    }
    finishTransform();
    ctx.requestRender();
  };

  const cancelStaleTransform = () => {
    const activeId = activeLayerRef.current?.id;
    const layerId = transformLayerIdRef.current ?? pendingTransformRef.current?.layerId;
    if (layerId && (layerId !== activeId ||
        (groupSourcesRef.current && !groupTargetsAreCurrent(layerId, transformTargetIdsRef.current)))) cancelTransform();
  };

  const applyMeshWarp = (
    warpedCanvas: HTMLCanvasElement,
    bounds: WarpBounds,
    labelOverride?: string,
    warpSource?: WarpSource,
    warp?: WarpRecipe,
  ) => {
    const layerId = transformLayerIdRef.current;
    if (!layerId || !layerManagerRef.current || !pixiAppRef.current || !tileEngineRef.current) {
      cancelTransform();
      return;
    }
    // A live layer keeps its pixels: the grid goes into its recipe and it is redrawn from the source
    const liveModel = !groupSourcesRef.current ? layersRef.current.find((l) => l.id === layerId) : undefined;
    if (liveModel && ctx.livePaintBlock?.(liveModel)) {
      const result = warp ? ctx.liveTransform?.(layerId, { kind: 'warp', ...warp }) : ctx.liveTransform?.(layerId, { kind: 'warp', mode: 'mesh', bounds: { x: 0, y: 0, width: 0, height: 0 }, grid: 0, points: [], uv: [] });
      cancelTransform();
      if (result) return;
    }
    if (celsRef.current && warpSource) {
      warpCels(celsRef.current, warpSource, bounds, labelOverride ?? DISTORT_MODES.find((mode) => mode.id === distortMode)?.label ?? '網格變形');
      return;
    }
    const item = layerManagerRef.current.getLayerItem(layerId);
    const groupSources = groupSourcesRef.current;
    if (!groupSources && (!item || !canEditPixels(item.model))) {
      cancelTransform();
      return;
    }

    // Only the tiles the source was lifted from or the warp lands on change
    const lm = layerManagerRef.current;
    const lifted = meshWarpInitialBoundsRef.current;
    const coords = boxTiles(
      lifted ? { x: lifted.minX, y: lifted.minY, width: lifted.width, height: lifted.height, rotation: 0 } : null,
      { x: bounds.minX, y: bounds.minY, width: warpedCanvas.width, height: warpedCanvas.height, rotation: 0 },
    );
    if (groupSources) {
      if (!warpSource && groupSources.size > 1) return;
      const maxPixels = lm.deviceProfile.isConstrained ? 4_194_304 : 16_777_216;
      if (!lm.allowFullCanvasTextures && warpedCanvas.width * warpedCanvas.height > maxPixels) {
        warn('變形後的資料夾範圍太大，請縮小變形範圍後再試。', 3500);
        return;
      }
      applyGroup(coords, (id, source) => {
        const warped = warpSource ? warpSource(source) : warpedCanvas;
        lm.stampCanvasOnLayer(id, warped, Math.round(bounds.minX), Math.round(bounds.minY));
        if (warpSource) warped.width = warped.height = 0;
      }, labelOverride ?? '資料夾變形');
      return;
    }
    const diff = diffTilesAsync(lm, layerId, coords, () => {
      lm.stampCanvasOnLayer(layerId, warpedCanvas, Math.round(bounds.minX), Math.round(bounds.minY));
      ctx.requestRender();
    }, 'before');
    baseline(layerId); // queued after the reads: the next edit's baseline

    const selBefore = transformSelectionBeforeRef.current;
    selectionEngineRef.current?.clearSelection();
    const label = labelOverride ?? DISTORT_MODES.find((mode) => mode.id === distortMode)?.label ?? '網格變形';
    const effectiveUserId = ctx.userRef.current?.id || user?.id || 'guest';
    commitInOrder(diff, ({ beforeTiles, afterTiles }) => {
      const opId = `op_mesh_warp_${Date.now()}`;
      scopedUndoRef.current.push({
        opId,
        userId: effectiveUserId,
        layerId,
        opType: 'STROKE',
        beforeTiles,
        afterTiles,
        selectionBefore: selBefore,
        selectionAfter: null,
        timestamp: Date.now(),
        desc: label,
      });
      updateUndoRedoState();

      commitTilePatch(layerId, afterTiles, false, label, true);
    });
    finishTransform();
  };

  // The in-place preview follows the box (handles, numeric bar, nudges) and easing curve
  useEffect(() => {
    if (!isTransformActive || !inPlaceRef.current || applyingGroupRef.current) return;
    layerManagerRef.current?.setTransformPreview(previewPlaces());
  }, [isTransformActive, transformBox, layerManagerRef, ramp, rampEnd, rampEasing, rampBezier]);

  // Different settings on the first and the last cel: the box shows the end being set
  useEffect(() => {
    if (!isTransformActive || !celsRef.current || distortMode !== 'transform' || !ramp) {
      rampBoxesRef.current = null;
      return;
    }
    const boxes = rampBoxesRef.current;
    if (!boxes) {
      rampBoxesRef.current = { first: transformInitialBoxRef.current, last: transformBox, end: 'last' };
      if (rampEnd === 'first') celScopeStore.setEnd('last');
    } else if (boxes.end !== rampEnd) {
      boxes[boxes.end] = transformBox;
      boxes.end = rampEnd;
      resetTransformSteps(boxes[rampEnd]);
      setTransformBox(boxes[rampEnd]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ramp, rampEnd, isTransformActive, distortMode]);

  /** Canvas switch / engine rebuild: nothing floats any more */
  const reset = () => {
    clearTransform();
    carry.clear();
    updateDistortMode('transform');
  };

  const { t: { tools: objectLabels } } = useI18n();
  const objectBusy = useRef(false);
  const movableObjectIds = (ids: readonly string[]) => {
    const lm = layerManagerRef.current;
    return [...new Set(ids)].filter(id => {
      const layer = layersRef.current.find(l => l.id === id);
      return layer && !layer.isLocked && canEditPixels(layer) && lm?.isLayerShown(id) && lm.canPreviewTransformInPlace([id])
        && layer.layerType !== 'scene3d' && layer.layerType !== 'mask'
        && (!ctx.livePaintBlock?.(layer) || Boolean(ctx.fileObject?.corners(layer)));
    });
  };

  return {
    commitObjectDrag: commitObjectDrag.bind({
      ctx, objectBusy, movableObjectIds, baseline, applyVectorPayload, updateObjectMeta, objectLabels,
    }),
    movableObjectIds, objectBusy,
    isTransformActive,
    transformPreviewUrl,
    transformBox, setTransformBox,
    commitTransformBoxStep, undoTransformStep, redoTransformStep, canUndoTransformStep, canRedoTransformStep,
    transformInitialBoxRef,
    distortMode, setDistortMode,
    isMeshWarpActive,
    isPuppetWarpActive,
    transformLayerIdRef,
    transformTargetIdsRef,
    transformSourceCanvasRef,
    puppetSourceCanvas: groupSourcesRef.current?.values().next().value ?? transformSourceCanvasRef.current,
    applyingGroupRef,
    meshWarpInitialBoundsRef,
    startTransformMode,
    startGroupDrag, moveGroupDrag, endGroupDrag,
    startFloatingPaste,
    applyTransform,
    cancelTransform,
    cancelPendingTransform,
    cancelStaleTransform,
    movesFile,
    applyMeshWarp,
    reset,
  };
}

interface ObjectDragContext {
  ctx: ToolContext;
  objectBusy: { current: boolean };
  movableObjectIds: (ids: readonly string[]) => string[];
  baseline: (id: string) => void;
  applyVectorPayload: (id: string, payload: { vectorRemovedIds: string[]; vectorAdded: VectorStroke[] }) => void;
  updateObjectMeta?: (id: string, meta: LayerMeta) => void;
  objectLabels: Pick<ReturnType<typeof useI18n>['t']['tools'], 'objectMove' | 'objectLocked' | 'objectFailed'>;
}

/** Bound by useTransformTool to this workspace. Queue the gesture so undo cannot overtake tile reads. */
export async function commitObjectDrag(
  this: ObjectDragContext, layerIds: readonly string[], dx: number, dy: number,
): Promise<boolean> {
  const { ctx, objectBusy, movableObjectIds, baseline, applyVectorPayload, updateObjectMeta, objectLabels } = this;
  const { layerManagerRef, layersRef, scopedUndoRef, user, warn, updateUndoRedoState, commitOp } = ctx;
  const lm = layerManagerRef.current;
  if (!lm || objectBusy.current) return false;
  dx = Math.round(dx);
  dy = Math.round(dy);
  const ids = movableObjectIds(layerIds);
  if ((!dx && !dy) || !ids.length) {
    lm.setTransformPreview(null);
    if ((dx || dy) && !ids.length) warn(objectLabels.objectLocked, 3000);
    return false;
  }
  const matrix: LiveAffine = [1, 0, 0, 1, dx, dy];
  const undo = scopedUndoRef.current;
  const userId = ctx.userRef.current?.id || user?.id || 'guest';
  const targets = ids.map(id => layersRef.current.find(l => l.id === id)!);
  const items = ids.map(id => lm.getLayerItem(id));
  const files = targets.filter(layer => ctx.fileObject?.corners(layer));
  objectBusy.current = true;
  const run = async () => {
    try {
      if (files.length) await Promise.all(files.map(layer => ctx.fileObject!.drawn(layer.id)));
      const valid = () => layerManagerRef.current === lm && !lm.isContextLost() &&
        movableObjectIds(ids).length === ids.length && scopedUndoRef.current === undo &&
        ids.every((id, i) => lm.getLayerItem(id) === items[i]);
      if (!valid()) throw new Error('Object selection changed');
      if (files.length === 1 && ids.length === 1 && ctx.liveTransform) {
        if (ctx.liveTransform(ids[0], { kind: 'affine', matrix }) !== 'handled') return false;
        await ctx.fileObject!.drawn(ids[0]);
        return true;
      }
      const versions = ids.map(id => lm.getLayerVersion(id));
      const edits: GroupTransformEdit[] = [];
      for (const layer of targets) {
        const edit: GroupTransformEdit = await lm.prepareObjectTranslation(layer.id, dx, dy);
        const text = layer.layerType === 'text' && layer.meta?.text;
        if (text) {
          edit.metaBefore = layer.meta ?? null;
          edit.metaAfter = { ...layer.meta, text: { ...text, x: text.x + dx, y: text.y + dy } };
        }
        const strokes = layer.layerType === 'vector' && ctx.vectorEngineRef.current?.getStrokes(layer.id);
        if (strokes && strokes.length) {
          edit.vectorRemovedStrokes = strokes;
          edit.vectorAddedStrokes = strokes.map(s => mapVectorStroke(s, { a: 1, b: 0, c: 0, d: 1, e: dx, f: dy }));
        }
        edits.push(edit);
      }
      if (!valid() || ids.some((id, i) => lm.getLayerVersion(id) !== versions[i] ||
        layersRef.current.find(l => l.id === id)?.meta !== targets[i].meta)) throw new Error('Layer changed while reading');
      // All reads and compression completed. Swap every layer before the next frame.
      const written: GroupTransformEdit[] = [];
      try {
        for (const edit of edits) {
          written.push(edit);
          lm.applyTiles(edit.layerId, edit.afterTiles);
          baseline(edit.layerId);
        }
      } catch (error) {
        for (const edit of written) {
          lm.applyTiles(edit.layerId, edit.beforeTiles);
          baseline(edit.layerId);
        }
        throw error;
      }
      for (const edit of edits) {
        if (edit.metaAfter) updateObjectMeta?.(edit.layerId, edit.metaAfter);
        else Object.assign(edit, ctx.fileObject?.follow(edit.layerId, matrix));
      }
      pushGroupTransformUndo(undo, `op_object_${Date.now()}_${nextGroupOp++}`, edits, userId, objectLabels.objectMove, null, null);
      updateUndoRedoState();
      for (const { layerId, afterTiles, vectorRemovedStrokes, vectorAddedStrokes } of edits) {
        const vector = vectorRemovedStrokes && vectorAddedStrokes && {
          vectorRemovedIds: vectorRemovedStrokes.map(s => s.id), vectorAdded: vectorAddedStrokes,
        };
        if (vector) applyVectorPayload(layerId, vector);
        commitOp(layerId, 'STROKE', { tool: 'transform', tiles: afterTiles, ...vector }, true);
      }
      return true;
    } catch {
      warn(objectLabels.objectFailed, 3500);
      return false;
    } finally {
      objectBusy.current = false;
      lm.setTransformPreview(null);
      ctx.requestRender();
    }
  };
  return new Promise<boolean>(resolve => commitInOrder(run, resolve));
}

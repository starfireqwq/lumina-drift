import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { colorDistanceRgba, SparseSelectionMask, SPARSE_MASK_PIXEL_THRESHOLD, selectionMaskView, sparseMaskData, evaluatePressureCurve, hexToRgb, perspectiveShapeOutline, rasterizeLassoMask, type LayerModel, type SelectionSnapshot, type ToolType } from '@atelier/shared';
import { useI18n } from '../../../context/I18nContext';
import { ClipboardStore } from '../../../services/clipboardStore';
import type { SelectionMode } from '../ToolOptionsBar';
import { sameTile } from '../../../engine/canvasSnapshots';
import type { Point, ToolContext } from './toolContext';
import { commitInOrder, diffTilesAsync } from './asyncTiles';
import { writeCanvasToSystemClipboard } from '../../../utils/clipboardImage';
import { paintCoverage, selectionStrokeMask, type SelectionStrokePosition } from '../../../engine/selectionAdvanced';
import { TILE_SIDE, tiledBucketFill } from '../../../engine/tiledBucketFill';
import type { Rect } from '../../../engine/LayerManager';
import { perspectiveQuadFor, snapEdgeToPerspective } from '../../../engine/rulerShapeSnap';
import { buildTipFromPixels } from '../../../engine/tipFromPixels';
import { maskBrushRadius } from '../../../engine/selectionMaskOps';
import { startTabletStroke, type TabletPoint, type TabletStroke } from '../../../engine/tabletInput';
import { savedSelections, type SavedSelectionChange } from '../../../engine/savedSelections';

type ModifierKeys = { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey?: boolean };

function snapshotsEqual(a: SelectionSnapshot | null, b: SelectionSnapshot | null): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  if (
    a.activePixelCount !== b.activePixelCount ||
    a.bounds.minX !== b.bounds.minX ||
    a.bounds.minY !== b.bounds.minY ||
    a.bounds.maxX !== b.bounds.maxX ||
    a.bounds.maxY !== b.bounds.maxY ||
    a.data.length !== b.data.length
  ) {
    return false;
  }
  for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) return false;
  return true;
}

/** Selection gestures and commands (grow, clear, to layer mask). */
export function useSelectionTools(ctx: ToolContext, clearSelected?: () => void) {
  const latestContext = useRef(ctx);
  latestContext.current = ctx;
  const { t } = useI18n();
  const { canvas, layerManagerRef, tileEngineRef, selectionEngineRef, brushRendererRef } = ctx;
  const [wandTolerance, setWandTolerance] = useState<number>(32);
  const [wandContiguous, setWandContiguous] = useState<boolean>(true);
  const [hasSelectionState, setHasSelectionState] = useState<boolean>(false);
  /** Goes up whenever the selection covers something else (an open filter window previews again) */
  const [selectionRevision, setSelectionRevision] = useState(0);
  const lastMaskRef = useRef<Uint8Array | null>(null);
  const [selectionMode, setSelectionMode] = useState<SelectionMode>('replace');
  const [selectionAntialias, setSelectionAntialias] = useState(true);
  const [selectionFeather, setSelectionFeatherState] = useState(0);
  const [polygonPointCount, setPolygonPointCount] = useState(0);
  const [quickMaskActive, setQuickMaskActiveState] = useState(false);
  const quickMaskActiveRef = useRef(false);
  const setSelectionFeather = (radius: number) => setSelectionFeatherState(
    Number.isFinite(radius) ? Math.max(0, Math.min(64, Math.round(radius))) : 0,
  );
  const selectionModeFor = (e: ModifierKeys, options?: { isMarquee?: boolean }): SelectionMode => {
    if (e.ctrlKey || e.metaKey) return 'subtract';
    if (options?.isMarquee) {
      if (selectionEngineRef.current?.hasSelection()) {
        if (e.shiftKey && e.altKey) return 'intersect';
        if (e.altKey) return 'subtract';
        if (e.shiftKey) return 'add';
      }
      return selectionMode;
    }
    if (e.shiftKey) return e.altKey ? 'intersect' : 'add';
    return e.altKey ? 'subtract' : selectionMode;
  };
  const createOptions = { antialias: selectionAntialias, featherRadius: selectionFeather };
  const lassoModeRef = useRef<SelectionMode>('replace');
  const marqueeModeRef = useRef<SelectionMode>('replace');
  const polygonModeRef = useRef<SelectionMode>('replace');
  const polygonLastClickRef = useRef<{ point: Point; time: number } | null>(null);

  /** Hands the changed selection to the brush (it paints only inside) and to the toolbars */
  const syncSelection = () => {
    const engine = selectionEngineRef.current;
    if (!engine) return;
    if (quickMaskActiveRef.current) {
      brushRendererRef.current?.setSelectionMask(null, null);
    } else {
      brushRendererRef.current?.setSelectionMask(engine.getMaskData(), engine.getMaskGraphic());
    }
    setHasSelectionState(engine.hasSelection());
    if (lastMaskRef.current !== engine.getMaskArray()) {
      lastMaskRef.current = engine.getMaskArray();
      setSelectionRevision((revision) => revision + 1);
    }
    setPolygonPointCount(engine.getPolygonPointCount());
  };

  /** 切換快速遮色片 (Quick Mask) 紅膜塗抹模式，關閉時立即將紅膜轉回精準選區 */
  const toggleQuickMask = (force?: boolean) => {
    const engine = selectionEngineRef.current;
    const next = force !== undefined ? force : !quickMaskActiveRef.current;
    if (next === quickMaskActiveRef.current) return;
    quickMaskActiveRef.current = next;
    setQuickMaskActiveState(next);
    engine?.setQuickMaskMode(next);
    syncSelection();
  };

  const isQuickMaskActive = () => quickMaskActiveRef.current;

  /** The brush's own size setting decides how much pressure thins the line; a mouse paints the full size */
  const quickMaskTabletRef = useRef<TabletStroke | null>(null);
  const quickMaskRadius = (event: TabletPoint) => {
    const tablet = quickMaskTabletRef.current;
    return maskBrushRadius(ctx.brushProps, tablet?.sensesPressure ? evaluatePressureCurve(tablet.pressure(event).normalized, tablet.curve) : null);
  };
  const endQuickMaskTablet = () => {
    quickMaskTabletRef.current?.finish();
    quickMaskTabletRef.current = null;
  };

  const startQuickMaskStroke = (local: Point, isEraser: boolean, event: PointerEvent) => {
    const engine = selectionEngineRef.current;
    if (!engine || !quickMaskActiveRef.current) return false;
    endQuickMaskTablet();
    quickMaskTabletRef.current = startTabletStroke(event, false);
    engine.startQuickMaskBrush(
      local.x,
      local.y,
      quickMaskRadius(event),
      !isEraser,
      ctx.brushProps.hardness ?? 0.85,
      ctx.brushProps.opacity ?? 1,
      ctx.brushProps.antiAlias !== 'none',
    );
    return true;
  };

  const moveQuickMaskStroke = (local: Point, event: PointerEvent) => {
    const engine = selectionEngineRef.current;
    if (!engine?.isQuickMaskBrushing()) return false;
    const tablet = quickMaskTabletRef.current;
    if (tablet && (tablet.pointerId !== event.pointerId || !tablet.isContact(event))) return true;
    // Everything the pen sent since the last frame, not only its newest point
    const between = event.getCoalescedEvents?.() ?? [];
    for (const each of between.length ? between : [event]) {
      const at = each === event ? local : ctx.viewportRef.current?.screenToCanvas(each.clientX, each.clientY);
      if (at) engine.addQuickMaskBrushPoint(at.x, at.y, quickMaskRadius(each));
    }
    return true;
  };

  const finishQuickMaskStroke = () => {
    const engine = selectionEngineRef.current;
    if (!engine?.isQuickMaskBrushing()) return false;
    endQuickMaskTablet();
    const before = engine.finishQuickMaskBrush();
    syncSelection();
    pushSelectionUndo(before, '快速遮色片塗抹');
    return true;
  };

  const applyColorRangeMask = (mask: Uint8Array, mode: SelectionMode = 'replace') => {
    const engine = selectionEngineRef.current;
    if (!engine) return;
    const before = engine.exportSnapshot();
    engine.applyMask(mask, mode);
    syncSelection();
    pushSelectionUndo(before, '色域選取');
  };

  const pushSelectionUndo = (before: SelectionSnapshot | null, desc: string) => {
    const engine = selectionEngineRef.current;
    if (!engine) return;
    const after = engine.exportSnapshot();
    if (snapshotsEqual(before, after)) return;
    const layerId = ctx.activeLayerRef.current?.id || '__selection__';
    ctx.scopedUndoRef.current.push({
      opId: `op_sel_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      userId: ctx.userRef.current?.id || ctx.user?.id || 'guest',
      layerId,
      opType: 'SELECTION',
      beforeTiles: [],
      afterTiles: [],
      selectionBefore: before,
      selectionAfter: after,
      timestamp: Date.now(),
      desc,
    });
    ctx.updateUndoRedoState();
  };

  /** Runs a synchronous selection mutation and pushes a SELECTION undo op if the mask changed */
  const withSelectionUndo = (desc: string, fn: () => void) => {
    const engine = selectionEngineRef.current;
    if (!engine) return;
    const before = engine.exportSnapshot();
    fn();
    syncSelection();
    pushSelectionUndo(before, desc);
  };

  const withSelectionUndoAsync = async (desc: string, fn: () => Promise<boolean>) => {
    const engine = selectionEngineRef.current;
    if (!engine) return;
    const before = engine.exportSnapshot();
    const applied = await fn();
    if (!applied || selectionEngineRef.current !== engine) return;
    syncSelection();
    pushSelectionUndo(before, desc);
  };

  /** 反選: the unselected part becomes the selection (nothing selected → everything) */
  const invertSelection = () => withSelectionUndo('反轉選區', () => selectionEngineRef.current?.invertSelection());

  // Copied pixels (straight alpha, the selection's feathering applied) and where they came from.
  // Copy also puts a PNG on the system clipboard, so other apps can paste it.
  const clipboardRef = useRef<{ source: HTMLCanvasElement; x: number; y: number } | null>(null);
  const [hasClipboard, setHasClipboard] = useState(false);
  useEffect(() => {
    let active = true;
    void ClipboardStore.hasSelectionClipboard().then((has) => {
      if (active && !clipboardRef.current) setHasClipboard(has);
    });
    return () => { active = false; };
  }, []);

  const loadClipboard = async () => {
    if (clipboardRef.current) return clipboardRef.current;
    const clip = await ClipboardStore.loadSelectionClipboard();
    if (clipboardRef.current || !clip) return clipboardRef.current;
    const source = document.createElement('canvas');
    source.width = clip.width;
    source.height = clip.height;
    const c2d = source.getContext('2d');
    if (!c2d) return null;
    const image = c2d.createImageData(clip.width, clip.height);
    image.data.set(clip.rgba);
    c2d.putImageData(image, 0, 0);
    clipboardRef.current = { source, x: clip.x, y: clip.y };
    setHasClipboard(true);
    return clipboardRef.current;
  };

  /** The selected part of the active layer; null (with a notice) when there is nothing to take */
  const selectedRegion = () => {
    const engine = selectionEngineRef.current;
    const te = tileEngineRef.current;
    const layer = ctx.activeLayerRef.current;
    if (ctx.rejectAdjustmentPixels(layer)) return null;
    const item = layer ? layerManagerRef.current?.getLayerItem(layer.id) : null;
    const mask = engine?.getMaskData();
    if (!engine?.hasSelection() || !mask || !te || !layer || !item || !canvas) {
      ctx.warn('請先用套索或魔術棒選取範圍。');
      return null;
    }
    const b = mask.bounds;
    const x = Math.max(0, b.minX);
    const y = Math.max(0, b.minY);
    const w = Math.min(canvas.width, b.maxX + 1) - x;
    const h = Math.min(canvas.height, b.maxY + 1) - y;
    if (w <= 0 || h <= 0) return null;
    return { layer, item, te, mask: selectionMaskView(mask), x, y, w, h };
  };

  /** 複製: the selected pixels of the active layer go to the clipboard */
  const copySelection = async (): Promise<boolean> => {
    const r = selectedRegion();
    const lm = layerManagerRef.current;
    if (!r || !canvas || !lm) return false;
    // Read without stalling the page (a sparse layer stays sparse); canvas ImageData is straight alpha
    const [pm] = await lm.readAsync(r.layer.id, [{ x: r.x, y: r.y, w: r.w, h: r.h }]);
    const source = document.createElement('canvas');
    source.width = r.w;
    source.height = r.h;
    const c2d = source.getContext('2d');
    if (!c2d) return false;
    const img = c2d.createImageData(r.w, r.h);
    for (let i = 0; i < pm.length; i += 4) {
      const a = pm[i + 3];
      if (!a) continue;
      const k = 255 / a;
      img.data[i] = pm[i] * k;
      img.data[i + 1] = pm[i + 1] * k;
      img.data[i + 2] = pm[i + 2] * k;
      img.data[i + 3] = a;
    }
    let any = false;
    for (let row = 0; row < r.h; row++) {
      for (let col = 0; col < r.w; col++) {
        const i = (row * r.w + col) * 4 + 3;
        img.data[i] = Math.round(img.data[i] * (r.mask[(r.y + row) * canvas.width + (r.x + col)] / 255));
        if (img.data[i]) any = true;
      }
    }
    if (!any) {
      ctx.warn('選取範圍內這個圖層沒有內容。');
      return false;
    }
    c2d.putImageData(img, 0, 0);
    clipboardRef.current = { source, x: r.x, y: r.y };
    setHasClipboard(true);
    void ClipboardStore.saveSelectionClipboard({ width: r.w, height: r.h, x: r.x, y: r.y,
      rgba: new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength) });
    // Best effort: a transparent PNG for other apps (desktop: nativeImage, browser: ClipboardItem)
    void writeCanvasToSystemClipboard(source);
    return true;
  };

  /** 選取範圍轉筆尖: the selected pixels of the active layer as a PNG brush tip (data URL) */
  const selectionToBrushTip = async (keepColor = false): Promise<string | null> => {
    const r = selectedRegion();
    const lm = layerManagerRef.current;
    if (!r || !canvas || !lm) return null;
    const [pm] = await lm.readAsync(r.layer.id, [{ x: r.x, y: r.y, w: r.w, h: r.h }]);
    const straight = new Uint8ClampedArray(r.w * r.h * 4);
    const mask = new Uint8Array(r.w * r.h);
    for (let row = 0; row < r.h; row++) {
      for (let col = 0; col < r.w; col++) {
        const i = row * r.w + col;
        mask[i] = r.mask[(r.y + row) * canvas.width + (r.x + col)];
        const p = i * 4;
        const a = pm[p + 3];
        if (!a) continue;
        const k = 255 / a;
        straight[p] = pm[p] * k;
        straight[p + 1] = pm[p + 1] * k;
        straight[p + 2] = pm[p + 2] * k;
        straight[p + 3] = a;
      }
    }
    const tip = buildTipFromPixels(straight, r.w, r.h, mask, { keepColor });
    if (!tip) {
      ctx.warn(t.selectionPlus.brushTipEmpty);
      return null;
    }
    const out = document.createElement('canvas');
    out.width = tip.width;
    out.height = tip.height;
    const c2d = out.getContext('2d');
    if (!c2d) return null;
    c2d.putImageData(new ImageData(tip.data, tip.width, tip.height), 0, 0);
    return out.toDataURL('image/png');
  };

  /** 複製全部 (Copy Merged): copies the flattened visible canvas (clipped to selection if active) */
  const copyMerged = async (): Promise<boolean> => {
    const lm = layerManagerRef.current;
    if (!canvas || !lm) return false;
    const sel = selectedRegion();
    const x = sel ? sel.x : 0;
    const y = sel ? sel.y : 0;
    const w = sel ? sel.w : canvas.width;
    const h = sel ? sel.h : canvas.height;
    if (w <= 0 || h <= 0) return false;
    if (lm.deviceProfile.isConstrained && w * h > 16_777_216) return false;
    const source = document.createElement('canvas');
    source.width = w;
    source.height = h;
    const c2d = source.getContext('2d');
    if (!c2d) return false;
    const rgba = new Uint8Array(w * h * 4);
    const side = Math.min(2048, lm.maxTextureSize);
    const version = lm.getVisibleCompositeVersion();
    for (let dy = 0; dy < h; dy += side) {
      for (let dx = 0; dx < w; dx += side) {
        const pw = Math.min(side, w - dx);
        const ph = Math.min(side, h - dy);
        const [pm] = await lm.readCompositeRegionsAsync([{ x: x + dx, y: y + dy, w: pw, h: ph }], true);
        if (!pm || layerManagerRef.current !== lm || lm.getVisibleCompositeVersion() !== version) {
          source.width = source.height = 0;
          return false;
        }
        const img = c2d.createImageData(pw, ph);
        for (let row = 0; row < ph; row++) {
          for (let col = 0; col < pw; col++) {
            const i = (row * pw + col) * 4;
            const a = pm[i + 3];
            if (!a) continue;
            const k = 255 / a;
            img.data[i] = pm[i] * k;
            img.data[i + 1] = pm[i + 1] * k;
            img.data[i + 2] = pm[i + 2] * k;
            img.data[i + 3] = sel ? Math.round(a * sel.mask[(y + dy + row) * canvas.width + x + dx + col] / 255) : a;
          }
        }
        for (let row = 0; row < ph; row++) {
          rgba.set(img.data.subarray(row * pw * 4, (row + 1) * pw * 4), ((dy + row) * w + dx) * 4);
        }
        c2d.putImageData(img, dx, dy);
      }
    }
    clipboardRef.current = { source, x, y };
    setHasClipboard(true);
    void ClipboardStore.saveSelectionClipboard({ width: w, height: h, x, y, rgba });
    void writeCanvasToSystemClipboard(source);
    ctx.warn('📋 已複製合併畫面', 1800);
    return true;
  };

  /** One queued edit keeps every layer adjacent in history and in room commit order. */
  const clearLayerContents = (
    targets: readonly LayerModel[], desc: string, selectionOnly: boolean,
    applyVector: (id: string, payload: { vectorRemovedIds: string[] }) => void,
    done: (changed: number, skipped: number) => void,
  ) => {
    const lm = layerManagerRef.current;
    const te = tileEngineRef.current;
    const maskData = selectionOnly ? selectionEngineRef.current?.getMaskData() : null;
    if (!canvas || !lm || !te || (selectionOnly && !maskData)) return done(0, targets.length);
    const mask = maskData && selectionMaskView(maskData);
    const x = Math.max(0, maskData?.bounds.minX ?? 0);
    const y = Math.max(0, maskData?.bounds.minY ?? 0);
    const w = Math.min(canvas.width, maskData ? maskData.bounds.maxX + 1 : canvas.width) - x;
    const h = Math.min(canvas.height, maskData ? maskData.bounds.maxY + 1 : canvas.height) - y;
    if (w <= 0 || h <= 0) return done(0, 0);
    const coords = te.getDirtyTilesForBounds(x, y, x + w, y + h);
    const groupId = 'clear_' + crypto.randomUUID();
    const history = ctx.scopedUndoRef.current;
    const userId = ctx.userRef.current?.id || 'guest';
    const edit = async (target: LayerModel) => {
      const layerId = target.id;
      const item = lm.getLayerItem(layerId);
      const version = lm.getLayerVersion(layerId);
      const valid = () => {
        const live = ctx.layersRef.current.find(l => l.id === layerId);
        return live && live.layerType === target.layerType && !live.isLocked && latestContext.current.canEditPixels(live)
          && !latestContext.current.livePaintBlock?.(live) && lm === layerManagerRef.current && !lm.isContextLost()
          && item && lm.getLayerItem(layerId) === item && lm.getLayerVersion(layerId) === version;
      };
      if (!valid()) return null;
      let pixels: Uint8Array | undefined;
      if (mask) {
        const [px] = await lm.readAsync(layerId, [{ x, y, w, h }]);
        if (!valid()) return null;
        for (let row = 0; row < h; row++) {
          for (let col = 0; col < w; col++) {
            const keep = 1 - mask[(y + row) * canvas.width + x + col] / 255;
            if (keep === 1) continue;
            const i = (row * w + col) * 4;
            for (let c = 0; c < 4; c++) px[i + c] = Math.round(px[i + c] * keep);
          }
        }
        pixels = px;
      }
      const engine = ctx.vectorEngineRef.current;
      if (target.layerType === 'vector' && !engine) return null;
      // Keep crossing paths editable. Only discard geometry fully inside an opaque mask.
      const removed = target.layerType === 'vector' ? engine!.getStrokes(layerId).filter(stroke => {
        if (!mask) return true;
        const b = stroke.bounds;
        const left = Math.max(0, Math.floor(b.minX)), top = Math.max(0, Math.floor(b.minY));
        const right = Math.min(canvas.width, Math.ceil(b.maxX)), bottom = Math.min(canvas.height, Math.ceil(b.maxY));
        if (left >= right || top >= bottom || left < x || top < y || right > x + w || bottom > y + h) return false;
        for (let j = top; j < bottom; j++) {
          for (let i = left; i < right; i++) if (mask[j * canvas.width + i] !== 255) return false;
        }
        return true;
      }) : [];
      const diff = diffTilesAsync(lm, layerId, coords, () => {
        if (pixels) lm.writeRegion(layerId, x, y, w, h, pixels);
        else lm.clearLayer(layerId);
      }, 'before');
      lm.syncPingPong(layerId);
      const vectorRemovedIds = removed.map(stroke => stroke.id);
      if (removed.length) applyVector(layerId, { vectorRemovedIds });
      const { beforeTiles, afterTiles } = await diff;
      const changed = afterTiles.map((tile, i) => !sameTile(tile, beforeTiles[i]));
      if (!removed.length && !changed.some(Boolean)) return false;
      // Retain tile data for geometry-only edits as well (room history needs a baseline).
      const keep = (_: unknown, i: number) => changed[i] || removed.length > 0;
      return { layerId, beforeTiles: beforeTiles.filter(keep), afterTiles: afterTiles.filter(keep), removed, vectorRemovedIds };
    };
    commitInOrder(async () => {
      const edits = [];
      let skipped = 0;
      for (const layer of targets) {
        try {
          const result = await edit(layer);
          if (result) edits.push(result);
          else if (result === null) skipped++;
        } catch (error) {
          console.warn('[clear]', error);
          skipped++;
        }
      }
      return { edits, skipped };
    }, ({ edits, skipped }) => {
      if (lm !== layerManagerRef.current || history !== ctx.scopedUndoRef.current) return;
      for (const { layerId, beforeTiles, afterTiles, removed, vectorRemovedIds } of edits) {
        history.push({
          opId: groupId + '_' + layerId, groupId, userId, layerId, opType: 'STROKE',
          beforeTiles, afterTiles, timestamp: Date.now(), desc,
          ...(removed.length ? { vectorRemovedStrokes: removed } : {}),
        });
        if (removed.length) ctx.commitOp(layerId, 'VECTOR_EDIT', { tiles: afterTiles, vectorRemovedIds }, true);
        else if (mask) ctx.commitOp(layerId, 'STROKE', { tool: 'selection_delete', tiles: afterTiles }, true);
        else ctx.commitTilePatch(layerId, afterTiles, false, desc, true);
      }
      if (edits.length) ctx.updateUndoRedoState();
      done(edits.length, skipped);
    });
  };

  /** 刪除: clears the selected pixels of the active layer (feathered edges partly) as one op and undo step */
  const deleteSelection = (desc = '刪除選取內容', override?: ReturnType<typeof selectedRegion>) => {
    const cels = override ? null : ctx.celScope?.resolve(ctx.activeLayerRef.current?.id);
    if (!override && !cels && clearSelected && selectionEngineRef.current?.hasSelection()) return clearSelected();
    if (cels) {
      const region = selectedRegion();
      if (!region) return;
      void ctx.celScope!.run(cels, async (target) => {
        const layer = ctx.layersRef.current.find((l) => l.id === target.layerId);
        const item = layerManagerRef.current?.getLayerItem(target.layerId);
        if (!layer || !item) throw new Error('layer is gone');
        deleteSelection(desc, { ...region, layer, item });
      });
      return;
    }
    const r = override ?? selectedRegion();
    if (!r || !canvas) return;
    if (ctx.rejectPixelEdit(r.layer)) return;
    if (!ctx.canEditPixels(r.layer)) {
      ctx.warn('請先選取自己可編輯、未鎖定的圖層。');
      return;
    }
    const coords = r.te.getDirtyTilesForBounds(r.x, r.y, r.x + r.w, r.y + r.h);
    const lm = layerManagerRef.current;
    if (!lm) return;
    const layerId = r.layer.id;
    const cw = canvas.width;
    commitInOrder(() => lm.readAsync(layerId, [{ x: r.x, y: r.y, w: r.w, h: r.h }]).then(([px]) => {
    if (layerManagerRef.current !== lm) return null;
    for (let row = 0; row < r.h; row++) {
      for (let col = 0; col < r.w; col++) {
        const keep = 1 - r.mask[(r.y + row) * cw + (r.x + col)] / 255;
        if (keep === 1) continue;
        const i = (row * r.w + col) * 4;
        // Premultiplied: scaling every channel keeps the colour and fades the alpha
        for (let c = 0; c < 4; c++) px[i + c] = Math.round(px[i + c] * keep);
      }
    }
    const diff = diffTilesAsync(lm, layerId, coords, () => lm.writeRegion(layerId, r.x, r.y, r.w, r.h, px), 'before');
    lm.syncPingPong(layerId); // queued after the reads: the next edit's baseline
    return diff;
    }), (res) => {
      if (!res) return;
      ctx.scopedUndoRef.current.push({
        opId: `op_seldel_${Date.now()}`,
        userId: ctx.userRef.current?.id || 'guest',
        layerId,
        opType: 'STROKE',
        beforeTiles: res.beforeTiles,
        afterTiles: res.afterTiles,
        timestamp: Date.now(),
        desc,
      });
      ctx.updateUndoRedoState();
      ctx.commitOp(layerId, 'STROKE', { tool: 'selection_delete', tiles: res.afterTiles }, true);
    });
  };

  /** 套索擦除: what the eraser's lasso encloses is cleared from the active layer (the selection is untouched) */
  const [lassoErase, setLassoErase] = useState(false);
  const eraseLasso = () => {
    const engine = selectionEngineRef.current;
    const te = tileEngineRef.current;
    const layer = ctx.activeLayerRef.current;
    const item = layer ? layerManagerRef.current?.getLayerItem(layer.id) : null;
    if (!engine || !te || !layer || !item || !canvas) return;
    const points = engine.getCurrentPoints();
    engine.clearDraft();
    if (points.length < 3) return;
    const m = rasterizeLassoMask(points, canvas.width, canvas.height);
    if (!m.activePixelCount) return;
    const b = m.bounds;
    deleteSelection('套索擦除', {
      layer, item, te, mask: selectionMaskView(m),
      x: b.minX, y: b.minY, w: Math.min(canvas.width, b.maxX + 1) - b.minX, h: Math.min(canvas.height, b.maxY + 1) - b.minY,
    });
  };

  /** 剪下: copy, then clear the selected pixels */
  const cutSelection = () => {
    const r = selectedRegion();
    if (!r) return;
    void copySelection().then((ok) => { if (ok) deleteSelection('剪下', r); });
  };

  const handleClearSelection = () => {
    withSelectionUndo('取消選取', () => selectionEngineRef.current?.clearSelection());
  };

  /** 羽化 */
  const featherSelection = (px: number) => {
    if (!selectionEngineRef.current?.hasSelection()) {
      ctx.warn('請先建立選取範圍。');
      return;
    }
    void withSelectionUndoAsync('羽化選區', () => selectionEngineRef.current!.featherSelectionAsync(px));
  };

  /** 平滑選區 */
  const smoothSelection = (px: number) => {
    if (!selectionEngineRef.current?.hasSelection()) {
      ctx.warn(t.selectionPlus.noSelection);
      return;
    }
    void withSelectionUndoAsync(t.selectionPlus.smooth, () => selectionEngineRef.current!.smoothSelectionAsync(px));
  };

  /** 選區描邊: a band inside / on / outside the selection edge painted on the active layer, one undo step */
  const strokeSelection = (opts: { position: SelectionStrokePosition; width: number; color: string }) => {
    const engine = selectionEngineRef.current;
    const te = tileEngineRef.current;
    const lm = layerManagerRef.current;
    const layer = ctx.activeLayerRef.current;
    const mask = engine?.getMaskData();
    if (!engine?.hasSelection() || !mask || !te || !lm || !canvas) {
      ctx.warn(t.selectionPlus.noSelection);
      return;
    }
    if (ctx.rejectPixelEdit(layer)) return;
    if (!layer || !lm.getLayerItem(layer.id) || !ctx.canEditPixels(layer)) {
      ctx.warn(t.selectionPlus.notEditable);
      return;
    }
    const band = selectionStrokeMask(selectionMaskView(mask), canvas.width, canvas.height, mask.bounds, opts.width, opts.position);
    if (!band) return;
    const layerId = layer.id;
    const coords = te.getDirtyTilesForBounds(band.x, band.y, band.x + band.w - 1, band.y + band.h - 1);
    commitInOrder(() => lm.readAsync(layerId, [{ x: band.x, y: band.y, w: band.w, h: band.h }]).then(([px]) => {
      if (layerManagerRef.current !== lm || !paintCoverage(px, band.coverage, opts.color)) return null;
      const diff = diffTilesAsync(lm, layerId, coords, () => lm.writeRegion(layerId, band.x, band.y, band.w, band.h, px), 'before');
      lm.syncPingPong(layerId);
      return diff;
    }), (res) => {
      if (!res) return;
      ctx.scopedUndoRef.current.push({
        opId: `op_selstroke_${Date.now()}`,
        userId: ctx.userRef.current?.id || 'guest',
        layerId,
        opType: 'STROKE',
        beforeTiles: res.beforeTiles,
        afterTiles: res.afterTiles,
        timestamp: Date.now(),
        desc: t.selectionPlus.stroke,
      });
      ctx.updateUndoRedoState();
      ctx.commitOp(layerId, 'STROKE', { tool: 'selection_stroke', tiles: res.afterTiles }, true);
      ctx.requestRender();
    });
  };

  // 專案選區: named selections of this canvas
  const canvasId = canvas?.id ?? null;
  const selectionSlots = useSyncExternalStore(savedSelections.subscribe, () => savedSelections.list(canvasId));
  useEffect(() => { if (canvasId) void savedSelections.load(canvasId); }, [canvasId]);
  const pushSavedSelectionsUndo = (change: SavedSelectionChange, desc: string) => {
    ctx.scopedUndoRef.current.push({
      opId: `op_savedsel_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      userId: ctx.userRef.current?.id || ctx.user?.id || 'guest',
      layerId: '', opType: 'SAVED_SELECTIONS', beforeTiles: [], afterTiles: [], savedSelections: change, timestamp: Date.now(), desc,
    });
    ctx.updateUndoRedoState();
  };
  const saveSelectionToSlot = async (name: string): Promise<boolean> => {
    if (!canvasId) return false;
    const result = await savedSelections.add(canvasId, name, selectionEngineRef.current?.exportSnapshot() ?? null);
    const tr = t.selectionPlus;
    if (typeof result !== 'string') pushSavedSelectionsUndo(result, tr.slotSaved);
    ctx.warn(typeof result !== 'string' ? tr.slotSaved
      : { empty: tr.noSelection, too_large: tr.slotTooLarge, full: tr.slotFull, storage: tr.slotStorageFull }[result], typeof result === 'string' ? undefined : 1600);
    return typeof result !== 'string';
  };
  const loadSelectionFromSlot = (id: string, mode: SelectionMode = 'replace') => {
    const slot = selectionSlots.find((s) => s.id === id);
    if (!slot) return;
    withSelectionUndo(t.selectionPlus.loadSlot, () => selectionEngineRef.current?.restoreSnapshot(slot.snapshot, mode));
  };
  const changeSelectionSlots = async (change: Promise<SavedSelectionChange | null>, desc: string) => {
    try {
      const done = await change;
      if (done) pushSavedSelectionsUndo(done, desc);
    } catch {
      ctx.warn(t.selectionPlus.slotStorageFull);
    }
  };
  const removeSelectionSlot = (id: string) => { if (canvasId) void changeSelectionSlots(savedSelections.remove(canvasId, id), t.selectionPlus.deleteSlot); };
  const renameSelectionSlot = (id: string, name: string) => { if (canvasId) void changeSelectionSlots(savedSelections.rename(canvasId, id, name), t.selectionPlus.renameSlot); };
  const moveSelectionSlot = (id: string, by: -1 | 1) => { if (canvasId) void changeSelectionSlots(savedSelections.move(canvasId, id, by), t.selectionPlus.slots); };

  // Read at most one strip at a time, including the premultiplied source pixels.
  const layerCoverage = async (layer: LayerModel | null, alphaAt: (px: Uint8Array, i: number) => number) => {
    const lm = layerManagerRef.current;
    if (!layer || !lm?.getLayerItem(layer.id) || !canvas) return null;
    const { width, height } = canvas;
    const version = lm.getLayerVersion(layer.id);
    const sparse = width * height > SPARSE_MASK_PIXEL_THRESHOLD ? new SparseSelectionMask(width, height) : null;
    const step = sparse ? Math.min(256, Math.max(1, Math.floor(1048576 / width))) : height;
    for (let y = 0; y < height; y += step) {
      const h = Math.min(step, height - y);
      const [px] = await lm.readAsync(layer.id, [{ x: 0, y, w: width, h }]);
      if (lm !== layerManagerRef.current || lm.getLayerVersion(layer.id) !== version) return null;
      const strip = new Uint8Array(width * h);
      for (let i = 0; i < strip.length; i++) strip[i] = alphaAt(px, i * 4);
      if (!sparse) return strip;
      sparse.writeRect(0, y, width, h, strip);
    }
    return sparse;
  };

  /** 依顏色範圍選取: every pixel of the active layer close to the main colour (容差 = the wand's) */
  const selectColorRange = async (e: ModifierKeys = { shiftKey: false, ctrlKey: false, metaKey: false }) => {
    const engine = selectionEngineRef.current;
    if (!engine) return;
    const before = engine.exportSnapshot();
    const target = hexToRgb(ctx.brushProps.color);
    const tol = Math.max(1, wandTolerance);
    const out = await layerCoverage(ctx.activeLayerRef.current, (px, i) => {
      const a = px[i + 3];
      if (a < 8) return 0;
      const k = 255 / a;
      const d = Math.max(Math.abs(px[i] * k - target.r), Math.abs(px[i + 1] * k - target.g), Math.abs(px[i + 2] * k - target.b));
      return d <= tol ? a : 0;
    });
    if (!out) return;
    engine.applyMask(out, selectionModeFor(e));
    syncSelection();
    pushSelectionUndo(before, '色彩範圍選取');
    if (!engine.hasSelection()) ctx.warn('圖層上沒有接近目前主色的顏色（可在魔術棒調整容差）。');
  };

  /** Ctrl+click on a layer thumbnail: its opaque pixels (alpha as coverage) become the selection */
  const loadLayerSelection = async (layer: LayerModel, e: ModifierKeys = { shiftKey: false, ctrlKey: false, metaKey: false }) => {
    const engine = selectionEngineRef.current;
    if (!engine) return;
    const before = engine.exportSnapshot();
    const out = await layerCoverage(layer, (px, i) => px[i + 3]);
    if (!out) return;
    // Ctrl is the gesture itself here, so only Shift changes the mode
    engine.applyMask(out, e.shiftKey ? 'add' : 'replace');
    syncSelection();
    pushSelectionUndo(before, '載入圖層選區');
    if (!engine.hasSelection()) ctx.warn(`「${layer.name}」沒有內容可以載入為選區。`);
  };

  // 選取筆 / 選取橡皮擦: painting adds to / removes from the selection, merged on release
  const startSelectBrush = (local: Point, adds: boolean) =>
    selectionEngineRef.current?.startBrush(local.x, local.y, Math.max(1, ctx.brushProps.size / 2), adds);
  const moveSelectBrush = (local: Point) => {
    const engine = selectionEngineRef.current;
    if (!engine?.isBrushing()) return false;
    engine.addBrushPoint(local.x, local.y);
    return true;
  };
  const finishSelectBrush = () => {
    const engine = selectionEngineRef.current;
    if (!engine?.isBrushing()) return false;
    withSelectionUndo('選取筆刷', () => engine.finishBrush());
    return true;
  };

  // 貼上到新圖層 (a tool option): the paste lands on a new layer of its own
  const [pasteToNewLayer, setPasteToNewLayer] = useState(false);

  const growSelection = (px: number) => {
    void withSelectionUndoAsync(px > 0 ? '擴張選區' : '收縮選區', () => px > 0
      ? selectionEngineRef.current!.expandSelectionAsync(px)
      : selectionEngineRef.current!.contractSelectionAsync(-px));
  };

  const wandSeq = useRef(0);
  /**
   * Magic wand on the active layer, or on a layer folder's merged picture. Contiguous selections
   * flood a tile at a time (reading only the tiles the flood reaches, never blocking the page);
   * transparent areas are selectable like any colour.
   */
  const selectWand = (e: ModifierKeys, local: Point, layer: LayerModel) => {
    const lm = layerManagerRef.current;
    const engine = selectionEngineRef.current;
    if (!lm || !engine || !canvas || local.x < 0 || local.y < 0 || local.x >= canvas.width || local.y >= canvas.height) return;
    const isGroup = layer.layerType === 'group' || lm.isGroup(layer.id);
    if (!isGroup && !lm.getLayerItem(layer.id)) return;
    const mode = selectionModeFor(e);
    const W = canvas.width;
    const H = canvas.height;
    const lx = Math.floor(local.x);
    const ly = Math.floor(local.y);
    const tolerance = wandTolerance;
    const contiguous = wandContiguous;
    const options = createOptions;
    const seq = ++wandSeq.current;
    const versionOf = () => isGroup ? lm.getGroupCompositeVersion(layer.id) : String(lm.getLayerVersion(layer.id));
    const version = versionOf();
    const current = () => wandSeq.current === seq && selectionEngineRef.current === engine &&
      layerManagerRef.current === lm && versionOf() === version;
    const read = (rects: Rect[]) => isGroup ? lm.readGroupRegionsAsync(layer.id, rects) : lm.readAsync(layer.id, rects);
    const apply = (mask: Uint8Array | SparseSelectionMask, count: number, bounds: { minX: number; minY: number; maxX: number; maxY: number }) => {
      if (!current()) return;
      withSelectionUndo(t.tools.magicWand, () => engine.applyWandMask(
        mask instanceof SparseSelectionMask ? sparseMaskData(mask) : { width: W, height: H, data: mask, activePixelCount: count, bounds }, tolerance, contiguous, mode, options));
    };
    if (!contiguous && W * H > SPARSE_MASK_PIXEL_THRESHOLD) {
      void (async () => {
        const [seed] = await read([{ x: lx, y: ly, w: 1, h: 1 }]);
        const mask = new SparseSelectionMask(W, H);
        const step = Math.max(1, Math.floor(1048576 / W));
        for (let y = 0; y < H && current(); y += step) {
          const h = Math.min(step, H - y);
          const [px] = await read([{ x: 0, y, w: W, h }]);
          const strip = new Uint8Array(W * h);
          for (let i = 0; i < strip.length; i++) {
            const j = i * 4;
            if (colorDistanceRgba(px[j], px[j + 1], px[j + 2], px[j + 3], seed[0], seed[1], seed[2], seed[3]) <= tolerance) strip[i] = 255;
          }
          mask.writeRect(0, y, W, h, strip);
        }
        if (current()) apply(mask, mask.getActivePixelCount(), mask.getBounds());
      })();
      return;
    }
    if (!contiguous) {
      void read([{ x: 0, y: 0, w: W, h: H }]).then(([pixels]) => {
        if (current()) withSelectionUndo(t.tools.magicWand, () => engine.selectWand(pixels, lx, ly, tolerance, false, mode, options));
      });
      return;
    }
    const ts = TILE_SIDE;
    const cols = Math.ceil(W / ts);
    const occupied = isGroup ? (lm.isGroupEmpty(layer.id) ? [] : null) : lm.occupiedTiles(layer.id);
    const occupiedSet = occupied && new Set(occupied.map(({ col, row }) => row * cols + col));
    const isRectEmpty = occupiedSet ? (rect: Rect) => {
      for (let row = Math.floor(rect.y / ts); row <= Math.floor((rect.y + rect.h - 1) / ts); row++) {
        for (let col = Math.floor(rect.x / ts); col <= Math.floor((rect.x + rect.w - 1) / ts); col++) {
          if (occupiedSet.has(row * cols + col)) return false;
        }
      }
      return true;
    } : undefined;
    void (async () => {
      const fill = await tiledBucketFill(W, H, [{ x: lx, y: ly }], tolerance, 0, false,
        async (rect) => (await read([rect]))[0], current, { isRectEmpty });
      if (!fill || !current()) return;
      const mask = W * H > SPARSE_MASK_PIXEL_THRESHOLD ? new SparseSelectionMask(W, H) : new Uint8Array(W * H);
      const { minX, minY, maxX, maxY } = fill.bounds;
      let count = 0;
      if (fill.coversCanvas) {
        if (mask instanceof SparseSelectionMask) mask.fillRect(0, 0, W, H, 255);
        else mask.fill(255);
        count = W * H;
      } else {
        for (let ty = Math.floor(minY / ts) * ts; ty <= maxY; ty += ts) {
          for (let tx = Math.floor(minX / ts) * ts; tx <= maxX; tx += ts) {
            const rect = { x: tx, y: ty, w: Math.min(ts, W - tx), h: Math.min(ts, H - ty) };
            if (fill.isRectEmpty(rect)) continue;
            const tile = fill.maskFor(rect);
            if (mask instanceof SparseSelectionMask) {
              mask.writeRect(tx, ty, rect.w, rect.h, tile);
              continue;
            }
            for (let row = 0; row < rect.h; row++) {
              const from = row * rect.w;
              const to = (ty + row) * W + tx;
              for (let col = 0; col < rect.w; col++) {
                if (tile[from + col]) { mask[to + col] = 255; count++; }
              }
            }
          }
        }
      }
      apply(mask, count, fill.bounds);
    })();
  };

  /** Starts a lasso outline: the lasso selection (with its add / subtract mode) or a fill tool's shape */
  const startLasso = (e: ModifierKeys, local: Point, tool: ToolType) => {
    lassoModeRef.current = tool === 'lasso' ? selectionModeFor(e) : 'replace';
    selectionEngineRef.current?.startLasso(local.x, local.y, tool === 'bucket');
  };

  const addLassoPoint = (local: Point) => selectionEngineRef.current?.addLassoPoint(local.x, local.y);

  /** The lasso stays the active tool (no jump to the brush) so Shift / Ctrl can keep adding or cutting */
  const finishLasso = () => {
    withSelectionUndo(t.tools.lasso, () => selectionEngineRef.current?.finishLasso(lassoModeRef.current, createOptions));
  };

  const updateMarquee = (e: { shiftKey: boolean; altKey: boolean }, local: Point) => {
    const kind = ctx.currentToolRef.current === 'select_ellipse' ? 'ellipse' : 'rect';
    selectionEngineRef.current?.updateMarquee(local.x, local.y, {
      square: e.shiftKey,
      fromCenter: e.altKey,
      // Perspective ruler: the box lies on a perspective plane (Shift keeps a flat square / circle)
      outline: e.shiftKey ? undefined : (rect, start) => {
        if (rect.width < 2 || rect.height < 2) return null;
        const quad = perspectiveQuadFor(start, local);
        return quad ? perspectiveShapeOutline(quad, kind, 96) : null;
      },
    });
  };

  const startMarquee = (kind: 'rect' | 'ellipse', e: ModifierKeys, local: Point) => {
    marqueeModeRef.current = selectionModeFor(e, { isMarquee: true });
    selectionEngineRef.current?.startMarquee(kind, local.x, local.y);
    updateMarquee({ shiftKey: e.shiftKey, altKey: Boolean(e.altKey) }, local);
  };

  const finishMarquee = () => {
    const engine = selectionEngineRef.current;
    if (engine?.isMarqueeActive()) {
      const label = ctx.currentToolRef.current === 'select_ellipse' ? t.tools.selectEllipse : t.tools.selectRect;
      withSelectionUndo(label, () => engine.finishMarquee(marqueeModeRef.current, createOptions));
    }
  };

  const cancelMarquee = () => selectionEngineRef.current?.cancelMarquee();

  // Dragging the marching ants with a selection tool moves the selection outline (not the pixels).
  const selectionMoveRef = useRef<{ start: Point; before: SelectionSnapshot | null; dx: number; dy: number } | null>(null);
  /** Screen px around the outline that grab it (a finger needs more room than a pen or mouse) */
  const selectionEdgeGrab = (pointerType: string, zoom: number) => (pointerType === 'touch' ? 14 : 7) / Math.max(1e-3, zoom);
  const isOnSelectionEdge = (local: Point, zoom: number, pointerType: string) =>
    Boolean(selectionEngineRef.current?.isNearSelectionEdge(local.x, local.y, selectionEdgeGrab(pointerType, zoom)));
  const beginSelectionMove = (local: Point, zoom: number, pointerType: string): boolean => {
    const engine = selectionEngineRef.current;
    if (!engine || engine.isMarqueeActive() || engine.isPolygonLassoActive()) return false;
    if (!isOnSelectionEdge(local, zoom, pointerType)) return false;
    selectionMoveRef.current = { start: local, before: engine.exportSnapshot(), dx: 0, dy: 0 };
    return true;
  };
  /** Move the painted Quick Mask anywhere on canvas with instant GPU live preview (used by Transform/Move tool in Quick Mask mode). */
  const beginQuickMaskMove = (local: Point): boolean => {
    const engine = selectionEngineRef.current;
    if (!engine || !quickMaskActiveRef.current || !engine.hasSelection()) return false;
    selectionMoveRef.current = { start: local, before: engine.exportSnapshot(), dx: 0, dy: 0 };
    return true;
  };
  const updateSelectionMove = (local: Point) => {
    const move = selectionMoveRef.current;
    if (!move) return false;
    move.dx = Math.round(local.x - move.start.x);
    move.dy = Math.round(local.y - move.start.y);
    selectionEngineRef.current?.previewOffset(move.dx, move.dy);
    return true;
  };
  const finishSelectionMove = () => {
    const move = selectionMoveRef.current;
    if (!move) return false;
    selectionMoveRef.current = null;
    const engine = selectionEngineRef.current;
    if (!engine) return true;
    engine.offsetSelection(move.dx, move.dy);
    syncSelection();
    pushSelectionUndo(move.before, t.toolOptions.selectionMove);
    return true;
  };
  const cancelSelectionMove = () => {
    if (!selectionMoveRef.current) return;
    selectionMoveRef.current = null;
    selectionEngineRef.current?.previewOffset(0, 0);
  };

  const finishPolygonLasso = () => {
    withSelectionUndo(t.tools.selectPolygon, () => selectionEngineRef.current?.finishPolygonLasso(polygonModeRef.current, createOptions));
    polygonLastClickRef.current = null;
    setPolygonPointCount(0);
  };

  const cancelPolygonLasso = () => {
    selectionEngineRef.current?.cancelPolygonLasso();
    polygonLastClickRef.current = null;
    setPolygonPointCount(0);
  };

  const handlePolygonPointerDown = (e: ModifierKeys, local: Point, zoom: number) => {
    const engine = selectionEngineRef.current;
    if (!engine) return;
    const count = engine.getPolygonPointCount();
    const now = performance.now();
    if (count === 0) polygonModeRef.current = selectionModeFor(e);
    if (count >= 3) {
      const first = engine.getPolygonFirstPoint();
      const last = polygonLastClickRef.current;
      const nearStart = first && Math.hypot(local.x - first.x, local.y - first.y) < 9 / zoom;
      const doubleClick = last && now - last.time <= 350 && Math.hypot(local.x - last.point.x, local.y - last.point.y) < 6 / zoom;
      if (nearStart || doubleClick) {
        finishPolygonLasso();
        return;
      }
    }
    polygonLastClickRef.current = { point: local, time: now };
    const prev = engine.getPolygonLastPoint();
    const at = prev ? snapEdgeToPerspective(prev, local) : local;
    setPolygonPointCount(engine.startOrAddPolygonPoint(at.x, at.y));
  };

  const updatePolygonHover = (local: Point) => {
    const engine = selectionEngineRef.current;
    const prev = engine?.getPolygonLastPoint();
    const at = prev ? snapEdgeToPerspective(prev, local) : local;
    engine?.updatePolygonHover(at.x, at.y);
  };

  const undoPolygonPoint = () => {
    polygonLastClickRef.current = null;
    setPolygonPointCount(selectionEngineRef.current?.undoPolygonPoint() ?? 0);
  };

  const handleSelectionKey = (ev: KeyboardEvent): boolean => {
    const engine = selectionEngineRef.current;
    if (engine?.isPolygonLassoActive()) {
      switch (ev.key) {
        case 'Enter': finishPolygonLasso(); return true;
        case 'Backspace': undoPolygonPoint(); return true;
        case 'Escape': cancelPolygonLasso(); return true;
      }
    }
    if (ev.key === 'Escape' && engine?.isMarqueeActive()) {
      cancelMarquee();
      return true;
    }
    return false;
  };

  return {
    selectionToBrushTip,
    wandTolerance, setWandTolerance,
    wandContiguous, setWandContiguous,
    hasSelectionState, setHasSelectionState, selectionRevision,
    selectionMode, setSelectionMode, selectionModeFor,
    selectionAntialias, setSelectionAntialias,
    selectionFeather, setSelectionFeather,
    polygonPointCount,
    handleClearSelection,
    invertSelection,
    copySelection,
    copyMerged,
    cutSelection,
    clearLayerContents, deleteSelection,
    clipboardRef,
    hasClipboard,
    loadClipboard,
    growSelection,
    refreshSelection: syncSelection,
    featherSelection,
    smoothSelection,
    strokeSelection,
    selectionSlots,
    saveSelectionToSlot,
    loadSelectionFromSlot,
    removeSelectionSlot, renameSelectionSlot, moveSelectionSlot,
    selectColorRange,
    applyColorRangeMask,
    quickMaskActive,
    isQuickMaskActive,
    toggleQuickMask,
    startQuickMaskStroke,
    moveQuickMaskStroke,
    finishQuickMaskStroke,
    loadLayerSelection,
    startSelectBrush,
    moveSelectBrush,
    finishSelectBrush,
    lassoErase, setLassoErase, eraseLasso,
    pasteToNewLayer, setPasteToNewLayer,
    selectWand,
    startLasso,
    addLassoPoint,
    finishLasso,
    startMarquee, updateMarquee, finishMarquee, cancelMarquee,
    isOnSelectionEdge, beginSelectionMove, beginQuickMaskMove, updateSelectionMove, finishSelectionMove, cancelSelectionMove,
    handlePolygonPointerDown, updatePolygonHover, undoPolygonPoint, finishPolygonLasso, cancelPolygonLasso,
    handleSelectionKey,
  };
}

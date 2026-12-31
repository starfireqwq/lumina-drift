import { useEffect, useMemo, useRef, useState } from 'react';
import { connectVectorStrokes, evaluatePressureCurve, hitTestVectorStroke, insertVectorAnchor, LayerModel, setVectorAnchorCount, setVectorAnchorWidth, simplifyVectorStroke, TileData, ToolType, VectorEraserMode, vectorSegmentLength, vectorSimplifyTolerance, VectorStroke, VectorWidthMode, type VectorBooleanOp, type VectorSimplifyStrength, type VectorStrokeBrushMeta, type VectorTaperPreset } from '@atelier/shared';
import { LayerHierarchy } from '../../../engine/layerHierarchy';
import { useRasterIntersectEraser } from './useRasterIntersectEraser';
import { VectorEditResult, type VectorLiveEdit } from '../../../engine/VectorEngine';
import { RulerManager } from '../../../engine/RulerManager';
import { startTabletStroke, type TabletStroke } from '../../../engine/tabletInput';
import {
  anchorWidthHandles, bendSegment, buildPenStroke, createPreviewStore, deletePoints, evenWidth, getVectorCleanup, hitTestNodes, isCornerAnchor, keepClosed,
  moveAnchor, moveHandle, movePoints, nearestOnStroke, newVectorStrokeId, PenPoint, pointsByStroke, pointsInBox, pointsLeft,
  samePoint, shownHandles, toggleCorner, type VectorBox, type VectorPoint,
} from '../../../engine/vectorEditing';
import { sampleShape, captureShape, compatibleShape, type VectorShapeKey as ShapeKey } from '@atelier/shared';
import type { BezierMode } from '../ToolOptionsBar';
import type { Point, ToolContext } from './toolContext';
import { commitInOrder, tilesAsync } from './asyncTiles';
import { recordUsedColor } from '../../../services/colorHistoryStore';

type PenPointer = { pressure: number; pointerType: string; altKey: boolean };
type StrokePoint = Point & { pressure?: number };

/** How near (screen px) a press has to be to take a node or handle: fingers need more room */
const grabRadius = (pointerType?: string) => (pointerType === 'touch' ? 22 : pointerType === 'pen' ? 13 : 9);
/** Handles are shown and grabbed at least this far from their anchor (screen px) */
export const MIN_HANDLE_PX = 26;

const NO_POINTS: VectorPoint[] = [];

/** What the press took hold of, and how the line follows the pointer from there */
interface NodeDrag {
  originals: VectorStroke[];
  next: VectorStroke[] | null;
  from: Point;
  /** A press that has not moved this far (canvas px) is a tap */
  slack: number;
  move: (dx: number, dy: number, altKey: boolean) => VectorStroke[];
  tap?: () => void;
}

/** A selection box being pulled open */
interface BoxDrag {
  from: Point;
  to: Point | null;
  slack: number;
  /** Adds to what is picked already */
  add: boolean;
  tap: () => void;
}

/** Fewer or more points on one line, still being adjusted */
interface PointCountEdit {
  layerId: string;
  original: VectorStroke;
  next: VectorStroke;
}

/** Mirrored copies of a path when the symmetry ruler is on (the path itself first) */
const symmetryTrajectories = (pts: StrokePoint[]): StrokePoint[][] => {
  const rulerMgr = RulerManager.getInstance();
  if (rulerMgr.state.mode !== 'symmetry' || pts.length === 0) return [pts];
  const count = rulerMgr.getSymmetryPoints(pts[0]).length;
  const out = [pts];
  for (let s = 1; s < count; s++) {
    out.push(pts.map((p) => {
      const sym = rulerMgr.getSymmetryPoints(p)[s];
      return sym ? { x: sym.x, y: sym.y, pressure: p.pressure } : { ...p };
    }));
  }
  return out;
};

/**
 * Vector layer tools: freehand vector pen, vector eraser / pinch (reshape) / width, the Bézier pen
 * (vector_bezier) and node editing (vector_edit). Every change to a layer's stroke list goes out as
 * vectorRemovedIds / vectorAdded so sync, replay and undo agree on which strokes exist.
 */
export function useVectorTools(ctx: ToolContext, shapes?: {
  frame: () => number;
  playing: () => boolean;
  text: { first: string; mismatch: string };
  commit: (id: string, keys: ShapeKey[]) => void;
}) {
  const {
    brushProps, vectorEngineRef, activeLayerRef, layerManagerRef, tileEngineRef, viewportRef, scopedUndoRef, userRef,
    brushPropsRef, currentToolRef, commitOp, updateUndoRedoState, canEditPixels,
  } = ctx;
  const [vectorEraserMode, setVectorEraserMode] = useState<VectorEraserMode>('intersect');
  /** 擦到交點 also cuts at lines of the other visible vector layers */
  const [vectorIntersectOtherLayers, setVectorIntersectOtherLayers] = useState(false);
  /** The vector eraser on a raster layer: 擦到交點 traced from the pixels */
  const rasterIntersect = useRasterIntersectEraser(ctx);
  const [vectorWidthMode, setVectorWidthMode] = useState<VectorWidthMode>('thicken');
  const [vectorStrokesList, setVectorStrokesList] = useState<VectorStroke[]>([]);
  const currentVectorPointsRef = useRef<StrokePoint[]>([]);
  const tabletStrokeRef = useRef<TabletStroke | null>(null);
  const isVectorDrawingRef = useRef<boolean>(false);
  const lastVectorPointerPosRef = useRef<Point | null>(null);

  // Bézier pen (vector_bezier) and node editing (vector_edit)
  const [bezierMode, setBezierMode] = useState<BezierMode>('pen');
  const [penPoints, setPenPoints] = useState<PenPoint[]>([]);
  const penPointsRef = useRef<PenPoint[]>([]);
  penPointsRef.current = penPoints;
  const penDragRef = useRef<{ index: number; startX: number; startY: number; part: 'new' | 'point' | 'out' | 'in' } | null>(null);
  const lastPenClickRef = useRef<{ t: number; x: number; y: number } | null>(null);
  const penHoverRef = useRef<Point | null>(null);
  const [vectorSel, setMainSel] = useState<{ strokeId: string; index: number } | null>(null);
  /** Every picked control point; `vectorSel` is the one picked last */
  const [pickedPoints, setPickedPoints] = useState<VectorPoint[]>([]);
  /** A tap adds and a drag boxes, as Shift does: for touch screens */
  const [pickMany, setPickMany] = useState(false);
  const [box] = useState(() => createPreviewStore<VectorBox>());
  const boxDragRef = useRef<BoxDrag | null>(null);
  /** The point actions float next to the points for fingers and pens, which have no keyboard at hand */
  const [byHand, setByHand] = useState(false);
  const [selectedStrokeIds, setSelectedStrokeIds] = useState<string[]>([]);
  const selectedStrokeIdsRef = useRef<string[]>([]);
  selectedStrokeIdsRef.current = selectedStrokeIds;
  const vectorDragRef = useRef<NodeDrag | null>(null);
  /** The line on the layer while a node, handle or the point count is being changed */
  const liveEditRef = useRef<VectorLiveEdit | null>(null);
  const liveFrameRef = useRef(0);
  const pointCountRef = useRef<PointCountEdit | null>(null);
  const pointCountTimerRef = useRef(0);
  /** The line the point count last changed, before the change: more points later bring its own ones back */
  const pointCountBaseRef = useRef<{ original: VectorStroke; result: VectorStroke } | null>(null);
  /** A handle moves on its own instead of turning the one across the anchor (Alt does the same) */
  const [splitHandles, setSplitHandles] = useState(false);
  const [preview] = useState(() => createPreviewStore<readonly VectorStroke[]>());
  const lastVectorClickRef = useRef<{ t: number; strokeId: string; index: number } | null>(null);

  const selectPoint = (sel: { strokeId: string; index: number } | null) => {
    setMainSel(sel);
    const layer = activeLayerRef.current;
    const stroke = layer && sel && sel.index >= 0 ? strokeById(layer.id, sel.strokeId) : null;
    setPickedPoints(stroke && sel ? [{ ...sel, of: stroke.anchors.length }] : []);
  };
  const selectPoints = (points: VectorPoint[]) => {
    const last = points[points.length - 1];
    setMainSel(last ? { strokeId: last.strokeId, index: last.index } : null);
    setPickedPoints(points);
  };

  useEffect(() => {
    selectPoint(null);
    setSelectedStrokeIds([]);
    commitPointCount();
    cancelNodeDrag();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.activeLayer?.id]);
  useEffect(() => () => { clearTimeout(pointCountTimerRef.current); cancelAnimationFrame(liveFrameRef.current); }, []);
  // One undo step per vector-editing drag (the eraser / reshape commit on every move)
  const vectorGestureRef = useRef<{
    layerId: string;
    before: Map<string, TileData>;
    removed: Map<string, VectorStroke>;
    added: Map<string, VectorStroke>;
    desc: string;
  } | null>(null);

  /* ---------- Vector list changes: one path for sync, replay and undo ---------- */

  /** Applies vectorRemovedIds / vectorAdded (or a legacy single vectorStroke) from an op payload. */
  const applyVectorPayload = (layerId: string, payload: any) => {
    const engine = vectorEngineRef.current;
    if (!engine || !payload) return;
    const added = Array.isArray(payload.vectorAdded) ? payload.vectorAdded : payload.vectorStroke ? [payload.vectorStroke] : undefined;
    const removed = Array.isArray(payload.vectorRemovedIds) ? payload.vectorRemovedIds : undefined;
    if (!added && !removed) return;
    cancelLiveEdit(layerId);
    engine.applyDelta(layerId, removed, added);
    if (activeLayerRef.current?.id === layerId) {
      const nextList = engine.getStrokes(layerId);
      setVectorStrokesList(nextList);
      if (selectedStrokeIdsRef.current.length > 0) {
        const valid = new Set(nextList.map((s) => s.id));
        const filtered = selectedStrokeIdsRef.current.filter((id) => valid.has(id));
        if (filtered.length !== selectedStrokeIdsRef.current.length) setSelectedStrokeIds(filtered);
      }
    }
  };

  /** Sends one vector edit and folds it into the current drag's undo step. */
  const commitVectorEditResult = (layerId: string, res: VectorEditResult, desc: string) => {
    if (res.removed.length === 0 && res.added.length === 0) return;
    commitOp(layerId, 'VECTOR_EDIT', {
      tiles: res.dirtyTiles,
      vectorRemovedIds: res.removed.map((s) => s.id),
      vectorAdded: res.added,
      actionDesc: desc,
    });
    let g = vectorGestureRef.current;
    if (!g || g.layerId !== layerId) {
      if (g) finishVectorGesture();
      g = vectorGestureRef.current = { layerId, before: new Map(), removed: new Map(), added: new Map(), desc };
    }
    for (const t of res.beforeTiles) {
      const key = `${t.col}_${t.row}`;
      if (!g.before.has(key)) g.before.set(key, t);
    }
    // Net change of the whole drag: a piece made and erased again within it is no change
    for (const s of res.removed) {
      if (g.added.has(s.id)) g.added.delete(s.id);
      else if (!g.removed.has(s.id)) g.removed.set(s.id, s);
    }
    for (const s of res.added) g.added.set(s.id, s);
    if (activeLayerRef.current?.id === layerId) setVectorStrokesList(vectorEngineRef.current?.getStrokes(layerId) ?? []);
  };

  const finishVectorGesture = () => {
    const g = vectorGestureRef.current;
    vectorGestureRef.current = null;
    const lm = layerManagerRef.current;
    if (!g || !lm?.getLayerItem(g.layerId)) return;
    const beforeTiles = Array.from(g.before.values());
    const userId = userRef.current?.id || 'guest';
    commitInOrder(tilesAsync(lm, g.layerId, beforeTiles), (afterTiles) => {
      if (layerManagerRef.current !== lm) return;
      scopedUndoRef.current.push({
        opId: `op_vecedit_${Date.now()}`, userId, layerId: g.layerId, opType: 'STROKE', beforeTiles, afterTiles,
        vectorRemovedStrokes: Array.from(g.removed.values()),
        vectorAddedStrokes: Array.from(g.added.values()),
        timestamp: Date.now(), desc: g.desc,
      });
      updateUndoRedoState();
    });
  };

  const editableVectorTarget = (layer: LayerModel | null) => {
    const item = layer && layerManagerRef.current?.getLayerItem(layer.id);
    return item && vectorEngineRef.current && tileEngineRef.current && canEditPixels(layer!) ? item : null;
  };

  /* ---------- Simplify / Connect lines (線條簡化・自動接線) ---------- */

  /** The selected lines, or every line on the layer when none is selected */
  const cleanupTargets = (layerId: string) => {
    const all = vectorEngineRef.current?.getStrokes(layerId) ?? [];
    const sel = new Set(selectedStrokeIdsRef.current);
    return { all, sel, targets: sel.size ? all.filter((s) => sel.has(s.id)) : all };
  };

  /** Fewer anchors on the chosen lines (bends, corners and pressure kept), one undo step */
  const simplifyVectorLines = async (strength: VectorSimplifyStrength): Promise<{ lines: number; before: number; after: number } | null> => {
    const layer = activeLayerRef.current;
    const engine = vectorEngineRef.current;
    if (!layer || !engine || !editableVectorTarget(layer)) return null;
    const { sel, targets } = cleanupTargets(layer.id);
    let before = 0;
    let after = 0;
    const replaced: Array<[string, VectorStroke]> = [];
    let sliceAt = performance.now();
    for (const s of targets) {
      before += s.anchors.length;
      const out = simplifyVectorStroke(s, { tolerance: vectorSimplifyTolerance(s.baseWidth, strength) });
      after += out.anchors.length;
      if (out !== s) replaced.push([s.id, { ...out, id: newVectorStrokeId() }]);
      // A layer of many lines: let the page breathe between slices
      if (performance.now() - sliceAt > 24) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        sliceAt = performance.now();
      }
    }
    if (activeLayerRef.current?.id !== layer.id || !editableVectorTarget(layer)) return null;
    const still = new Set(engine.getStrokes(layer.id).map((s) => s.id));
    const valid = replaced.filter(([id]) => still.has(id));
    if (valid.length) {
      const res = engine.replaceStrokes(engine.targetForLayer(layerManagerRef.current!, layer.id), layer.id, valid.map(([id]) => id), valid.map(([, s]) => s));
      commitVectorEditResult(layer.id, res, '向量線條簡化 (Simplify Lines)');
      finishVectorGesture();
      if (sel.size) setSelectedStrokeIds(engine.getStrokes(layer.id).filter((s) => valid.some(([, n]) => n.id === s.id) || sel.has(s.id)).map((s) => s.id));
    }
    return { lines: targets.length, before, after };
  };

  /** Joins line ends that lie within `tolerance` (and closes lines whose own ends meet), one undo step */
  const connectVectorLines = (tolerance: number, onlyIds?: ReadonlySet<string>): { joins: number; closed: number } | null => {
    const layer = activeLayerRef.current;
    const engine = vectorEngineRef.current;
    if (!layer || !engine || !editableVectorTarget(layer)) return null;
    const { all, sel } = cleanupTargets(layer.id);
    const res = connectVectorStrokes(all, { tolerance, onlyIds: onlyIds ?? (sel.size ? sel : undefined), newId: () => newVectorStrokeId() });
    if (!res.joins && !res.closed) return { joins: 0, closed: 0 };
    const edit = engine.replaceStrokes(engine.targetForLayer(layerManagerRef.current!, layer.id), layer.id, res.removedIds, res.added);
    commitVectorEditResult(layer.id, edit, '向量自動接線 (Connect Lines)');
    finishVectorGesture();
    if (!onlyIds && sel.size) setSelectedStrokeIds(res.added.map((s) => s.id));
    return { joins: res.joins, closed: res.closed };
  };

  /** 自動接線: a line just drawn joins an end it finished near (its own undo step after the stroke) */
  const autoConnectNew = (layerId: string, created: VectorStroke[]) => {
    const settings = getVectorCleanup();
    if (!settings.autoConnect || !created.length || activeLayerRef.current?.id !== layerId) return;
    connectVectorLines(settings.connectTolerance, new Set(created.map((s) => s.id)));
  };

  /* ---------- Bézier pen (vector_bezier) ---------- */

  const finishPenPath = (closed: boolean) => {
    const points = penPointsRef.current;
    setPenPoints([]);
    penPointsRef.current = [];
    penHoverRef.current = null;
    preview.set(null);
    penDragRef.current = null;
    const layer = activeLayerRef.current;
    const item = editableVectorTarget(layer);
    if (!layer || !item || points.length < 2) return;
    const props = brushPropsRef.current || brushProps;
    const stroke = buildPenStroke(layer.id, points, bezierMode, { color: props.color, width: props.size, opacity: props.opacity }, closed);
    if (!stroke) return;
    const res = vectorEngineRef.current!.addPreparedStroke(vectorEngineRef.current!.targetForLayer(layerManagerRef.current!, layer.id), layer.id, stroke);
    scopedUndoRef.current.push({
      opId: `op_vecpen_${Date.now()}`,
      userId: userRef.current?.id || 'guest',
      layerId: layer.id,
      opType: 'STROKE',
      beforeTiles: res.beforeTiles,
      afterTiles: res.dirtyTiles,
      vectorRemovedStrokes: [],
      vectorAddedStrokes: [stroke],
      timestamp: Date.now(),
      desc: '鋼筆曲線',
    });
    updateUndoRedoState();
    commitOp(layer.id, 'STROKE', { tool: 'vector_bezier', vectorStroke: stroke, vectorAdded: [stroke], tiles: res.dirtyTiles });
    recordUsedColor(stroke.color);
    setVectorStrokesList(vectorEngineRef.current!.getStrokes(layer.id));
    if (!closed) autoConnectNew(layer.id, [stroke]);
  };

  /** The path so far plus the rubber band to the pointer */
  const showPenPath = () => {
    const points = penPointsRef.current;
    const hover = penHoverRef.current;
    const path = points.length > 0
      ? buildPenStroke(activeLayerRef.current?.id ?? '', hover ? [...points, { x: hover.x, y: hover.y }] : points, bezierMode,
          { color: brushProps.color, width: brushProps.size, opacity: brushProps.opacity }, false)
      : null;
    preview.set(path && [path]);
  };
  const setPenPath = (points: PenPoint[]) => {
    setPenPoints(points);
    penPointsRef.current = points;
    showPenPath();
  };

  const penPointerDown = (local: { x: number; y: number }, e: PointerEvent, layer: LayerModel) => {
    if (!editableVectorTarget(layer)) return;
    const zoom = viewportRef.current?.getState().zoom || 1;
    const points = penPointsRef.current;
    const now = Date.now();
    const last = lastPenClickRef.current;
    lastPenClickRef.current = { t: now, x: local.x, y: local.y };
    // Double click finishes; a click on the first point closes the path
    if (last && now - last.t < 350 && Math.hypot(local.x - last.x, local.y - last.y) < 6 / zoom && points.length >= 2) {
      finishPenPath(false);
      return;
    }
    const reach = grabRadius(e.pointerType) / zoom;
    if (points.length >= 3 && Math.hypot(local.x - points[0].x, local.y - points[0].y) < reach) {
      finishPenPath(true);
      return;
    }
    penHoverRef.current = null;
    // A point or handle already placed can still be moved
    for (let index = points.length - 1; index >= 0; index--) {
      const p = points[index];
      const near = (x: number, y: number) => Math.hypot(local.x - x, local.y - y) < reach;
      const bent = bezierMode === 'pen' && !p.corner && p.hx !== undefined && p.hy !== undefined;
      const part = bent && near(p.hx!, p.hy!) ? 'out' : bent && near(2 * p.x - p.hx!, 2 * p.y - p.hy!) ? 'in' : near(p.x, p.y) ? 'point' : null;
      if (!part) continue;
      penDragRef.current = { index, startX: local.x, startY: local.y, part };
      return;
    }
    const next = [...points, { x: local.x, y: local.y, corner: bezierMode === 'curve' && e.altKey }];
    setPenPath(next);
    penDragRef.current = { index: next.length - 1, startX: local.x, startY: local.y, part: 'new' };
  };

  const penPointerMove = (local: { x: number; y: number }) => {
    const drag = penDragRef.current;
    if (!drag) {
      if (penPointsRef.current.length > 0) {
        penHoverRef.current = local;
        showPenPath();
      }
      return;
    }
    if (drag.part === 'new' && bezierMode !== 'pen') return;
    const zoom = viewportRef.current?.getState().zoom || 1;
    if (Math.hypot(local.x - drag.startX, local.y - drag.startY) < 3 / zoom) return;
    // Dragging from a new point pulls out its handle: a smooth curve through it
    setPenPath(penPointsRef.current.map((p, i) => {
      if (i !== drag.index) return p;
      if (drag.part === 'point') {
        return { ...p, x: local.x, y: local.y, hx: p.hx === undefined ? undefined : p.hx + local.x - p.x, hy: p.hy === undefined ? undefined : p.hy + local.y - p.y };
      }
      return drag.part === 'in' ? { ...p, hx: 2 * p.x - local.x, hy: 2 * p.y - local.y } : { ...p, hx: local.x, hy: local.y, corner: false };
    }));
  };

  /* ---------- Node editing (vector_edit) ---------- */

  const hitTestVectorStrokeAt = (s: VectorStroke, p: { x: number; y: number }, r: number) => hitTestVectorStroke(s, p.x, p.y, r);
  const editStrokes = (layer: LayerModel, frame = shapes?.frame() ?? 0) => {
    const original = vectorEngineRef.current?.getStrokes(layer.id) ?? [];
    const keys = layer.meta?.vectorShapeKeys;
    return keys?.length ? original.map(s => sampleShape(s, keys, frame)) : original;
  };
  const strokeById = (layerId: string, id: string) => {
    const layer = activeLayerRef.current;
    const strokes = layer?.id === layerId ? editStrokes(layer) : vectorEngineRef.current?.getStrokes(layerId);
    return strokes?.find(s => s.id === id) ?? null;
  };
  const keyed = (layer: LayerModel, id: string) => !!layer.meta?.vectorShapeKeys?.some(k => k.strokeId === id);
  // Intercept a pose edit before starting a tile transaction. Editing an in-between
  // requires an explicit key, and incompatible node counts cannot mutate the base.
  const savePose = (layer: LayerModel, ids: string[], next: VectorStroke[]) => {
    if (!shapes || !ids.some(id => keyed(layer,id))) return false;
    let keys = layer.meta?.vectorShapeKeys ?? [];
    const frame = shapes.frame();
    if (shapes.playing() || ids.length !== next.length || !next.every(s => ids.includes(s.id))) {
      ctx.warn(shapes.text.mismatch);
      return true;
    }
    for (const stroke of next) {
      const here = keys.find(k => k.strokeId === stroke.id && k.frame === frame);
      if (!here || !compatibleShape(stroke,here)) {
        ctx.warn(here ? shapes.text.mismatch : shapes.text.first);
        return true;
      }
      keys = captureShape(keys,stroke,frame);
    }
    shapes.commit(layer.id,keys);
    return true;
  };

  const replaceVectorStroke = (layer: LayerModel, oldId: string, next: VectorStroke | null, desc: string) => {
    const item = editableVectorTarget(layer);
    if (!item || savePose(layer,[oldId],next ? [next] : [])) return;
    const res = vectorEngineRef.current!.replaceStrokes(vectorEngineRef.current!.targetForLayer(layerManagerRef.current!, layer.id), layer.id, [oldId], next ? [next] : []);
    commitVectorEditResult(layer.id, res, desc);
    finishVectorGesture();
  };

  const showOnLayer = (layerId: string, originals: readonly VectorStroke[], next: readonly VectorStroke[]) => {
    const engine = vectorEngineRef.current;
    const lm = layerManagerRef.current;
    if (!engine || !lm?.getLayerItem(layerId)) return;
    liveEditRef.current ??= engine.startLiveEdit(lm, layerId, originals);
    liveEditRef.current.update(next);
    ctx.requestRender();
  };

  /** Puts the finished change into one op and one undo step */
  const finishOnLayer = (desc: string) => {
    const live = liveEditRef.current;
    liveEditRef.current = null;
    cancelAnimationFrame(liveFrameRef.current);
    if (!live) return;
    commitVectorEditResult(live.layerId, live.finish(), desc);
    finishVectorGesture();
  };

  /** Drops what is being dragged; the line goes back to where it was */
  const cancelNodeDrag = () => {
    cancelAnimationFrame(liveFrameRef.current);
    clearTimeout(pointCountTimerRef.current);
    vectorDragRef.current = null;
    boxDragRef.current = null;
    box.set(null);
    pointCountRef.current = null;
    if (penPointsRef.current.length === 0) preview.set(null);
    const live = liveEditRef.current;
    liveEditRef.current = null;
    if (!live) return;
    live.cancel();
    ctx.requestRender();
  };

  /** Another painter's change to this layer, or an undo, is about to land: it must meet the pixels as they were */
  const cancelLiveEdit = (layerId?: string) => {
    if (liveEditRef.current && (!layerId || liveEditRef.current.layerId === layerId)) cancelNodeDrag();
  };

  /* ---------- Point count of one line ---------- */

  const pointCountBase = (stroke: VectorStroke) => (pointCountBaseRef.current?.result === stroke ? pointCountBaseRef.current.original : stroke);

  /** Follows the slider on the canvas; the undo step comes when it is let go or rests */
  const changePointCount = (count: number) => {
    const layer = activeLayerRef.current;
    if (!layer || !vectorSel || vectorDragRef.current || !editableVectorTarget(layer)) return;
    let edit = pointCountRef.current;
    if (!edit) {
      const original = strokeById(layer.id, vectorSel.strokeId);
      if (!original) return;
      if (shapes && keyed(layer,original.id)) return ctx.warn(shapes.text.mismatch);
      edit = pointCountRef.current = { layerId: layer.id, original, next: original };
      selectPoint({ strokeId: original.id, index: -1 });
    }
    edit.next = setVectorAnchorCount(pointCountBase(edit.original), count);
    preview.set([edit.next]);
    cancelAnimationFrame(liveFrameRef.current);
    liveFrameRef.current = requestAnimationFrame(() => {
      const cur = pointCountRef.current;
      if (cur) showOnLayer(cur.layerId, [cur.original], [cur.next]);
    });
    clearTimeout(pointCountTimerRef.current);
    pointCountTimerRef.current = window.setTimeout(commitPointCount, 700);
  };

  const commitPointCount = () => {
    clearTimeout(pointCountTimerRef.current);
    const edit = pointCountRef.current;
    pointCountRef.current = null;
    if (!edit) return;
    preview.set(null);
    if (edit.next === edit.original) return cancelNodeDrag();
    const base = pointCountBase(edit.original);
    showOnLayer(edit.layerId, [edit.original], [edit.next]);
    pointCountBaseRef.current = { original: base, result: edit.next };
    finishOnLayer('調整向量點數');
  };

  /** One more point: next to the selected one, or on the longest stretch of the line. The shape stays. */
  const addVectorPoint = () => {
    commitPointCount();
    const layer = activeLayerRef.current;
    const stroke = layer && vectorSel ? strokeById(layer.id, vectorSel.strokeId) : null;
    if (!layer || !stroke || !vectorSel) return;
    const segs = stroke.anchors.slice(1).map((_, i) => i).filter((i) => vectorSel.index < 0 || i === vectorSel.index || i === vectorSel.index - 1);
    if (segs.length === 0) return;
    const seg = segs.reduce((a, b) => (vectorSegmentLength(stroke, b) > vectorSegmentLength(stroke, a) ? b : a));
    replaceVectorStroke(layer, stroke.id, insertVectorAnchor(stroke, seg), '新增向量節點');
    selectPoint({ strokeId: stroke.id, index: seg + 1 });
  };

  /** Takes the pressure out of lines already drawn: the selected ones become even in width */
  const evenVectorWidth = () => {
    commitPointCount();
    const layer = activeLayerRef.current;
    const engine = vectorEngineRef.current;
    if (!layer || !engine || !editableVectorTarget(layer)) return;
    const { targets } = cleanupTargets(layer.id);
    const next = targets.map((s) => [s, evenWidth(s)] as const).filter(([s, n]) => s !== n);
    if (next.length === 0) return;
    const res = engine.replaceStrokes(engine.targetForLayer(layerManagerRef.current!, layer.id), layer.id, next.map(([s]) => s.id), next.map(([, n]) => n));
    commitVectorEditResult(layer.id, res, '統一向量線粗細');
    finishVectorGesture();
  };

  /** Order 20: Applies (or clears) a deterministic brush binding to selected strokes or the entire layer. */
  const applyBrushToVectors = async (brush: VectorStrokeBrushMeta | undefined, applyToAll = false) => {
    commitPointCount();
    const layer = activeLayerRef.current;
    const engine = vectorEngineRef.current;
    const lm = layerManagerRef.current;
    if (!layer || !engine || !lm || !editableVectorTarget(layer)) return;
    const ids = applyToAll ? null : (selectedStrokeIdsRef.current.length > 0 ? [...selectedStrokeIdsRef.current] : vectorSel ? [vectorSel.strokeId] : null);
    const res = await engine.applyBrushToStrokes(engine.targetForLayer(lm, layer.id), layer.id, ids, brush);
    if (res.added.length === 0 && res.removed.length === 0) return;
    commitVectorEditResult(layer.id, res, brush ? '套用向量筆刷' : '清除向量筆刷');
    finishVectorGesture();
  };

  /** Order 20: Applies a start/end taper preset to selected strokes or the entire layer. */
  const applyTaperToVectors = (preset: VectorTaperPreset, applyToAll = false) => {
    commitPointCount();
    const layer = activeLayerRef.current;
    const engine = vectorEngineRef.current;
    const lm = layerManagerRef.current;
    if (!layer || !engine || !lm || !editableVectorTarget(layer)) return;
    const ids = applyToAll ? null : (selectedStrokeIdsRef.current.length > 0 ? [...selectedStrokeIdsRef.current] : vectorSel ? [vectorSel.strokeId] : null);
    const res = engine.applyTaperToStrokes(engine.targetForLayer(lm, layer.id), layer.id, ids, preset);
    if (res.added.length === 0 && res.removed.length === 0) return;
    commitVectorEditResult(layer.id, res, '套用起收筆曲線');
    finishVectorGesture();
  };

  /** Order 23: Closed-path boolean ops (union/subtract/intersect/exclude), expand & commit. */
  const applyBooleanToVectors = (op: VectorBooleanOp, preserveGroup = true) => {
    commitPointCount();
    const layer = activeLayerRef.current;
    const engine = vectorEngineRef.current;
    const lm = layerManagerRef.current;
    if (!layer || !engine || !lm || !editableVectorTarget(layer)) return false;
    const ids = [...selectedStrokeIdsRef.current];
    if (ids.length < 2) return false;
    const res = engine.applyBooleanOp(engine.targetForLayer(lm, layer.id), layer.id, ids, op, preserveGroup);
    if (res.added.length === 0 && res.removed.length === 0) return false;
    commitVectorEditResult(layer.id, res, '路徑布林運算');
    setSelectedStrokeIds(res.added.map((s) => s.id));
    selectPoint(null);
    finishVectorGesture();
    return true;
  };

  const expandSelectedBooleanGroup = () => {
    const layer = activeLayerRef.current;
    const engine = vectorEngineRef.current;
    const lm = layerManagerRef.current;
    if (!layer || !engine || !lm || !editableVectorTarget(layer)) return false;
    const stroke = vectorStrokesList.find((s) => selectedStrokeIdsRef.current.includes(s.id) && s.booleanGroup);
    if (!stroke?.booleanGroup) return false;
    const res = engine.expandBooleanGroup(engine.targetForLayer(lm, layer.id), layer.id, stroke.booleanGroup.groupId);
    if (res.added.length === 0 && res.removed.length === 0) return false;
    commitVectorEditResult(layer.id, res, '拆回原路徑');
    setSelectedStrokeIds(res.added.map((s) => s.id));
    selectPoint(null);
    finishVectorGesture();
    return true;
  };

  const commitSelectedBooleanGroup = () => {
    const layer = activeLayerRef.current;
    const engine = vectorEngineRef.current;
    const lm = layerManagerRef.current;
    if (!layer || !engine || !lm || !editableVectorTarget(layer)) return false;
    const stroke = vectorStrokesList.find((s) => selectedStrokeIdsRef.current.includes(s.id) && s.booleanGroup);
    if (!stroke?.booleanGroup) return false;
    const res = engine.commitBooleanGroup(engine.targetForLayer(lm, layer.id), layer.id, stroke.booleanGroup.groupId);
    if (res.added.length === 0 && res.removed.length === 0) return false;
    commitVectorEditResult(layer.id, res, '確定合併路徑');
    finishVectorGesture();
    return true;
  };

  const selectedBooleanGroupId = useMemo(() => {
    const hit = vectorStrokesList.find((s) => selectedStrokeIds.includes(s.id) && s.booleanGroup);
    return hit?.booleanGroup?.groupId ?? null;
  }, [vectorStrokesList, selectedStrokeIds]);

  const clearPoints = () => {
    setSelectedStrokeIds([]);
    selectPoints([]);
  };

  /** In or out of the selection; the line goes with its points */
  const togglePoint = (points: VectorPoint[], point: VectorPoint) => {
    const was = points.some((p) => samePoint(p, point));
    const next = was ? points.filter((p) => !samePoint(p, point)) : [...points, point];
    const ids = selectedStrokeIdsRef.current.filter((id) => id !== point.strokeId);
    setSelectedStrokeIds(next.some((p) => p.strokeId === point.strokeId) ? [...ids, point.strokeId] : ids);
    selectPoints(next);
  };

  const toggleLine = (points: VectorPoint[], strokeId: string) => {
    const prev = selectedStrokeIdsRef.current;
    const ids = prev.includes(strokeId) ? prev.filter((id) => id !== strokeId) : [...prev, strokeId];
    setSelectedStrokeIds(ids);
    const left = points.filter((p) => ids.includes(p.strokeId));
    if (left.length > 0) selectPoints(left);
    else selectPoint(ids.length > 0 ? { strokeId: ids[ids.length - 1], index: -1 } : null);
  };

  const vectorEditPointerDown = (local: { x: number; y: number }, layer: LayerModel, additive = false, pointerType?: string) => {
    commitPointCount();
    const engine = vectorEngineRef.current;
    if (!engine || !editableVectorTarget(layer)) return;
    const zoom = viewportRef.current?.getState().zoom || 1;
    const strokes = editStrokes(layer);
    const minHandle = MIN_HANDLE_PX / zoom;
    const slack = (pointerType === 'touch' ? 5 : 2) / zoom;
    setByHand(pointerType === 'touch' || pointerType === 'pen');
    const points = pointsLeft(strokes, pickedPoints);
    const many = points.length > 1; // several points have no handles on show
    // Order 20: check local width drag handles on the selected anchor first
    const selWidthIdx = !many && vectorSel && vectorSel.index >= 0 ? vectorSel.index : -1;
    const selStrokeForWidth = selWidthIdx >= 0 ? strokeById(layer.id, vectorSel!.strokeId) : null;
    if (selStrokeForWidth && selWidthIdx < selStrokeForWidth.anchors.length) {
      const wHandles = anchorWidthHandles(selStrokeForWidth, selWidthIdx, 16 / zoom);
      const hitRad = grabRadius(pointerType) / zoom;
      const wh = wHandles.find((h) => Math.hypot(h.x - local.x, h.y - local.y) <= hitRad);
      if (wh) {
        setSelectedStrokeIds([selStrokeForWidth.id]);
        vectorDragRef.current = {
          originals: [selStrokeForWidth],
          next: null,
          from: { x: local.x, y: local.y },
          slack: 0.5 / zoom,
          move: (dx, dy) => {
            const curX = local.x + dx;
            const curY = local.y + dy;
            const proj = Math.abs((curX - wh.anchorX) * wh.nx + (curY - wh.anchorY) * wh.ny);
            const nextWidth = Math.max(0.4, Math.min(500, proj * 2));
            return [setVectorAnchorWidth(selStrokeForWidth, selWidthIdx, nextWidth, 0)];
          },
        };
        return;
      }
    }
    const hit = hitTestNodes(strokes, local, grabRadius(pointerType) / zoom, vectorSel?.strokeId ?? null, many ? -1 : vectorSel?.index ?? -1, minHandle);
    const onLine = hit ? null : strokes.find((s) => hitTestVectorStrokeAt(s, local, (pointerType === 'touch' ? 14 : 6) / zoom));
    const strokeId = hit?.strokeId ?? onLine?.id;
    const stroke = strokeId ? strokeById(layer.id, strokeId) : null;
    const point = hit?.handle === 'anchor' && stroke ? { strokeId: stroke.id, index: hit.index, of: stroke.anchors.length } : null;
    const add = additive || pickMany;
    const tap = !stroke ? () => { if (!add) clearPoints(); } : point ? () => togglePoint(points, point) : () => toggleLine(points, stroke.id);
    if (point && (many || add) && points.some((p) => samePoint(p, point))) {
      // Any of the picked points takes the others along
      const groups = pointsByStroke(strokes, points);
      vectorDragRef.current = {
        originals: groups.map((g) => g.stroke), next: null, from: { x: local.x, y: local.y }, slack,
        move: (dx, dy) => groups.map((g) => movePoints(g.stroke, g.indexes, dx, dy)),
        tap: add ? tap : () => {
          setSelectedStrokeIds([point.strokeId]);
          selectPoints([point]);
          lastVectorClickRef.current = { t: Date.now(), strokeId: point.strokeId, index: point.index };
        },
      };
      return;
    }
    if (add || !stroke) {
      boxDragRef.current = { from: { x: local.x, y: local.y }, to: null, slack, add, tap };
      return;
    }
    const now = Date.now();
    const last = lastVectorClickRef.current;
    const index = hit?.index ?? -1;
    const again = Boolean(last && now - last.t < 350 && last.strokeId === stroke.id && last.index === index);
    lastVectorClickRef.current = { t: now, strokeId: stroke.id, index };
    if (hit?.handle === 'anchor' && again) {
      replaceVectorStroke(layer, stroke.id, toggleCorner(stroke, hit.index), '切換尖角／平滑');
      return;
    }
    const drag = (move: (dx: number, dy: number, altKey: boolean) => VectorStroke) => {
      vectorDragRef.current = { originals: [stroke], next: null, from: { x: local.x, y: local.y }, slack, move: (dx, dy, altKey) => [move(dx, dy, altKey)] };
    };
    setSelectedStrokeIds([stroke.id]);
    if (!hit) {
      const at = nearestOnStroke(stroke, local);
      if (again) {
        replaceVectorStroke(layer, stroke.id, insertVectorAnchor(stroke, at.seg, Math.max(0.05, Math.min(0.95, at.t))), '新增向量節點');
        selectPoint({ strokeId: stroke.id, index: at.seg + 1 });
        lastVectorClickRef.current = null;
        return;
      }
      selectPoint({ strokeId: stroke.id, index: -1 });
      // The line itself bends under the pointer
      drag((dx, dy) => bendSegment(stroke, at.seg, at.t, dx, dy));
      return;
    }
    // A handle facing the selected anchor from a neighbour is moved without moving the selection
    if (hit.handle === 'anchor' || vectorSel?.strokeId !== stroke.id) selectPoint({ strokeId: stroke.id, index: hit.index });
    const a = stroke.anchors[hit.index];
    const { index: i, handle } = hit;
    if (handle === 'anchor') {
      drag((dx, dy) => keepClosed(stroke, moveAnchor(stroke, i, { x: a.x + dx, y: a.y + dy }), i));
      return;
    }
    if (handle === 'width') return;
    const start = shownHandles(stroke, vectorSel?.index ?? -1, minHandle).find((h) => h.index === i && h.handle === handle) ?? local;
    const real = handle === 'cp1' ? { x: a.cp1x!, y: a.cp1y! } : { x: a.cp2x!, y: a.cp2y! };
    const shownLength = Math.hypot(start.x - a.x, start.y - a.y);
    const realLength = Math.hypot(real.x - a.x, real.y - a.y);
    drag((dx, dy, altKey) => {
      // A short handle is shown further out than it is; the difference fades as it is pulled longer
      const x = start.x + dx - a.x;
      const y = start.y + dy - a.y;
      const length = Math.hypot(x, y) || 1;
      const k = length >= shownLength * 2 ? 1 : (realLength / shownLength) + (1 - realLength / shownLength) * Math.max(0, (length - shownLength) / shownLength);
      return moveHandle(stroke, i, handle, { x: a.x + x * k, y: a.y + y * k }, altKey || splitHandles);
    });
  };

  const vectorEditPointerMove = (local: { x: number; y: number }, altKey: boolean) => {
    const pulled = boxDragRef.current;
    if (pulled) {
      if (!pulled.to && Math.hypot(local.x - pulled.from.x, local.y - pulled.from.y) < pulled.slack) return;
      pulled.to = { x: local.x, y: local.y };
      box.set({ from: pulled.from, to: pulled.to });
      return;
    }
    const drag = vectorDragRef.current;
    const layer = activeLayerRef.current;
    if (!drag || !layer) return;
    const dx = local.x - drag.from.x;
    const dy = local.y - drag.from.y;
    if (!drag.next && Math.hypot(dx, dy) < drag.slack) return;
    lastVectorClickRef.current = null;
    drag.next = drag.move(dx, dy, altKey);
    preview.set(drag.next);
    cancelAnimationFrame(liveFrameRef.current);
    liveFrameRef.current = requestAnimationFrame(() => {
      const cur = vectorDragRef.current;
      if (cur?.next && !cur.originals.some(s => keyed(layer,s.id))) showOnLayer(layer.id, cur.originals, cur.next);
    });
  };

  /** The box is let go: the points in it are picked */
  const finishBox = ({ from, to, add, tap }: BoxDrag) => {
    const layer = activeLayerRef.current;
    const viewport = viewportRef.current;
    box.set(null);
    if (!to || !layer || !viewport) return tap();
    const strokes = editStrokes(layer);
    const inside = pointsInBox(strokes, { from, to }, (x, y) => viewport.canvasToScreen(x, y));
    const kept = add ? pointsLeft(strokes, pickedPoints).filter((p) => !inside.some((q) => samePoint(p, q))) : [];
    const points = [...kept, ...inside];
    setSelectedStrokeIds([...new Set([...(add ? selectedStrokeIdsRef.current : []), ...points.map((p) => p.strokeId)])]);
    if (points.length > 0 || !add) selectPoints(points);
  };

  const vectorEditPointerUp = () => {
    const pulled = boxDragRef.current;
    boxDragRef.current = null;
    if (pulled) return finishBox(pulled);
    const drag = vectorDragRef.current;
    const layer = activeLayerRef.current;
    vectorDragRef.current = null;
    preview.set(null);
    if (!drag?.next || !layer) {
      cancelNodeDrag();
      return drag?.tap?.();
    }
    if (savePose(layer, drag.originals.map(s => s.id), drag.next)) return;
    showOnLayer(layer.id, drag.originals, drag.next);
    finishOnLayer('節點編輯');
  };

  /** The picked points of the active layer, line by line */
  const pickedByLine = () => {
    const layer = activeLayerRef.current;
    const strokes = layer ? editStrokes(layer) : [];
    return pointsByStroke(strokes, pointsLeft(strokes, pickedPoints));
  };

  const replacePicked = (groups: ReturnType<typeof pickedByLine>, change: (stroke: VectorStroke, indexes: Set<number>) => VectorStroke | null, desc: string) => {
    const layer = activeLayerRef.current;
    const engine = vectorEngineRef.current;
    if (!layer || !engine || groups.length === 0 || !editableVectorTarget(layer)) return false;
    const next = groups.map((g) => change(g.stroke, g.indexes)).filter((s): s is VectorStroke => s !== null);
    if (savePose(layer,groups.map(g => g.stroke.id),next)) return true;
    const res = engine.replaceStrokes(engine.targetForLayer(layerManagerRef.current!, layer.id), layer.id, groups.map((g) => g.stroke.id), next);
    commitVectorEditResult(layer.id, res, desc);
    finishVectorGesture();
    return true;
  };

  /** One point turns into the other kind; several all become corners, or all smooth when they are corners already */
  const toggleSelectedAnchorCorner = () => {
    commitPointCount();
    const groups = pickedByLine();
    const smooth = groups.every((g) => [...g.indexes].every((i) => isCornerAnchor(g.stroke.anchors[i])));
    replacePicked(groups, (stroke, indexes) => [...indexes].reduce((s, i) => (isCornerAnchor(s.anchors[i]) === smooth ? toggleCorner(s, i) : s), stroke), '切換尖角／平滑');
  };

  const deleteSelectedAnchor = () => {
    commitPointCount();
    if (replacePicked(pickedByLine(), deletePoints, '刪除向量節點')) clearPoints();
  };

  /** Keys for the pen path / node selection; true when the key was used. */
  const handleVectorKey = (ev: KeyboardEvent) => {
    const tool = currentToolRef.current;
    if (tool === 'vector_bezier' && penPointsRef.current.length > 0) {
      if (ev.key === 'Enter') { finishPenPath(false); return true; }
      if (ev.key === 'Escape') { cancelPenPath(); return true; }
      if (ev.key === 'Backspace') { setPenPath(penPointsRef.current.slice(0, -1)); return true; }
    }
    if (tool === 'vector_edit' && (ev.key === 'Delete' || ev.key === 'Backspace') && pickedByLine().length > 0) {
      deleteSelectedAnchor();
      return true;
    }
    if (tool === 'vector_edit' && ev.key === 'Escape' && (vectorSel || selectedStrokeIdsRef.current.length > 0)) {
      selectPoint(null);
      setSelectedStrokeIds([]);
      return true;
    }
    return false;
  };

  const cancelPenPath = () => {
    penHoverRef.current = null;
    setPenPath([]);
  };

  /** Called before the tool changes: a pen path in progress is kept (finished), not thrown away */
  const onToolChange = (tool: ToolType) => {
    if (currentToolRef.current === 'vector_bezier' && tool !== 'vector_bezier') finishPenPath(false);
    if (tool !== 'vector_edit') {
      commitPointCount();
      cancelNodeDrag();
      selectPoint(null);
    }
  };

  /* ---------- Freehand vector pen and the drag tools (eraser, pinch, width) ---------- */

  /** Drag tools of vector layers; brush, pencil and eraser act as them on a vector layer */
  const isVectorDragTool = (tool: ToolType, layer: LayerModel) =>
    tool === 'vector_pen' || tool === 'vector_eraser' || tool === 'vector_reshape' || tool === 'vector_width'
    || (layer.layerType === 'vector' && (tool === 'brush' || tool === 'pencil' || tool === 'eraser'));
  const erasesVectors = (tool: ToolType, layer: LayerModel) =>
    tool === 'vector_eraser' || (layer.layerType === 'vector' && (tool === 'eraser' || brushProps.isEraser));

  /** Lines of the other visible layers, for 擦到交點 with 參照其他圖層 */
  const otherLayerCutters = (layerId: string): VectorStroke[] => {
    const engine = vectorEngineRef.current;
    if (!engine) return [];
    const layers = ctx.layersRef.current;
    const hierarchy = new LayerHierarchy(layers);
    return layers
      .filter((l) => l.id !== layerId && hierarchy.visible(l))
      .flatMap((l) => engine.getStrokes(l.id));
  };

  const eraseAt = (layer: LayerModel, local: Point, size = brushProps.size) => {
    const engine = vectorEngineRef.current!;
    const args = [engine.targetForLayer(layerManagerRef.current!, layer.id), layer.id, local.x, local.y, size] as const;
    let res: VectorEditResult;
    switch (vectorEraserMode) {
      case 'intersect':
        res = engine.eraseToIntersections(...args, vectorIntersectOtherLayers ? otherLayerCutters(layer.id) : []);
        break;
      case 'partial': res = engine.erasePartialStrokes(...args); break;
      default: res = engine.eraseEntireStrokes(...args); break;
    }
    commitVectorEditResult(layer.id, res, '向量橡皮擦');
  };

  const startDrag = (e: PointerEvent, local: Point, layer: LayerModel, tailSize?: number) => {
    const item = layerManagerRef.current?.getLayerItem(layer.id);
    const engine = vectorEngineRef.current;
    if (!item || !engine || !tileEngineRef.current) return;
    if (ctx.currentTool === 'vector_eraser' && tailSize === undefined && layer.layerType !== 'vector') {
      isVectorDrawingRef.current = rasterIntersect.start(layer, local, brushProps.size, vectorIntersectOtherLayers);
      return;
    }
    RulerManager.getInstance().onStrokeStart(local);
    isVectorDrawingRef.current = true;
    lastVectorPointerPosRef.current = { x: local.x, y: local.y };
    const tool = ctx.currentTool;
    if (tailSize !== undefined || erasesVectors(tool, layer)) {
      eraseAt(layer, local, tailSize);
    } else if (tool === 'vector_width') {
      const delta = vectorWidthMode === 'thicken' ? 2.0 : -2.0;
      commitVectorEditResult(layer.id, engine.adjustStrokesWidth(engine.targetForLayer(layerManagerRef.current!, layer.id), layer.id, local, brushProps.size, delta), '向量線寬微調');
    } else if (tool !== 'vector_reshape') {
      tabletStrokeRef.current?.finish();
      const tablet = startTabletStroke(e, false);
      tabletStrokeRef.current = tablet;
      currentVectorPointsRef.current = [{ x: local.x, y: local.y, pressure: penPressure(tablet, e) }];
    }
  };

  /** Full width when pressure is off, or when the device has none (a mouse only ever reports one number) */
  const penPressure = (tablet: TabletStroke, e: PointerEvent) => {
    const { normalized } = tablet.pressure(e);
    return getVectorCleanup().pressure && tablet.sensesPressure ? evaluatePressureCurve(normalized, tablet.curve) : 1;
  };

  const drawPenPreview = () => {
    const g = ctx.shapeGraphicRef.current;
    const pts = currentVectorPointsRef.current;
    if (!g || pts.length < 2) return;
    g.clear();
    const hex = (brushProps.color || '#000000').replace('#', '');
    const parsedColor = parseInt(hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex, 16);
    const colorNum = Number.isNaN(parsedColor) ? 0x000000 : parsedColor;
    const size = brushProps.size || 4;
    const alpha = Math.max(0.1, brushProps.opacity || 1);
    const widthAt = (p: StrokePoint) => Math.max(1, size * (p.pressure ?? 1));
    // One path per stretch of about the same thickness; see-through lines keep one, or the joints would show darker
    const taper = alpha > 0.98;
    for (const traj of symmetryTrajectories(pts)) {
      if (traj.length < 2) continue;
      const mean = traj.reduce((sum, p) => sum + widthAt(p), 0) / traj.length;
      let width = taper ? widthAt(traj[0]) : mean;
      const stroke = () => g.stroke({ width, color: colorNum, alpha, cap: 'round', join: 'round' });
      g.moveTo(traj[0].x, traj[0].y);
      for (let i = 1; i < traj.length; i++) {
        g.lineTo(traj[i].x, traj[i].y);
        const w = widthAt(traj[i]);
        if (taper && i < traj.length - 1 && Math.abs(w - width) > Math.max(0.75, width * 0.12)) {
          stroke();
          width = w;
          g.moveTo(traj[i].x, traj[i].y);
        }
      }
      stroke();
    }
    ctx.requestRender();
  };

  /** One step of the active drag; false when no vector drag is active. */
  const moveDrag = (e: PointerEvent, local: Point, tailSize?: number): boolean => {
    const layer = ctx.activeLayer;
    const engine = vectorEngineRef.current;
    if (!isVectorDrawingRef.current || !layer || !layerManagerRef.current || !engine) return false;
    if (rasterIntersect.active()) {
      rasterIntersect.move(local);
      return true;
    }
    const item = layerManagerRef.current.getLayerItem(layer.id);
    if (!item) return true;
    const tool = ctx.currentTool;
    if (tailSize !== undefined || erasesVectors(tool, layer)) {
      eraseAt(layer, local, tailSize);
    } else if (tool === 'vector_reshape') {
      const last = lastVectorPointerPosRef.current;
      if (last) {
        const res = engine.pinchStrokes(engine.targetForLayer(layerManagerRef.current!, layer.id), layer.id, local, { x: local.x - last.x, y: local.y - last.y }, brushProps.size);
        commitVectorEditResult(layer.id, res, '向量修線捏線');
        ctx.requestRender();
      }
      lastVectorPointerPosRef.current = { x: local.x, y: local.y };
    } else if (tool === 'vector_width') {
      const delta = vectorWidthMode === 'thicken' ? 1.5 : -1.5;
      commitVectorEditResult(layer.id, engine.adjustStrokesWidth(engine.targetForLayer(layerManagerRef.current!, layer.id), layer.id, local, brushProps.size, delta), '向量線寬微調');
      ctx.requestRender();
    } else {
      // Vector pen: snapped to the active ruler (parallel, perspective, concentric)
      const pt = RulerManager.getInstance().snapPoint(local).point;
      const tablet = tabletStrokeRef.current;
      if (tablet && tablet.pointerId === e.pointerId && tablet.isContact(e)) {
        currentVectorPointsRef.current.push({ x: pt.x, y: pt.y, pressure: penPressure(tablet, e) });
      }
      drawPenPreview();
    }
    return true;
  };

  /** Commits the pen stroke (with its mirrored copies) or closes the edit drag's undo step; false when no drag was active. */
  const finishDrag = (tail = false): boolean => {
    if (!isVectorDrawingRef.current) return false;
    isVectorDrawingRef.current = false;
    if (rasterIntersect.active()) {
      rasterIntersect.finish();
      return true;
    }
    tabletStrokeRef.current?.finish();
    tabletStrokeRef.current = null;
    const layer = ctx.activeLayer;
    const engine = vectorEngineRef.current;
    const item = layer ? layerManagerRef.current?.getLayerItem(layer.id) : null;
    const tool = ctx.currentTool;
    if (layer && item && engine && tileEngineRef.current && !tail && !erasesVectors(tool, layer)
      && tool !== 'vector_reshape' && tool !== 'vector_width' && currentVectorPointsRef.current.length >= 2) {
      const allDirtyTiles: TileData[] = [];
      const allBeforeTilesMap = new Map<string, TileData>();
      const createdStrokes: VectorStroke[] = [];
      for (const traj of symmetryTrajectories(currentVectorPointsRef.current)) {
        const res = engine.commitVectorStroke(engine.targetForLayer(layerManagerRef.current!, layer.id), layer.id, traj, { color: brushProps.color, baseWidth: brushProps.size, opacity: brushProps.opacity, points: getVectorCleanup().points });
        if (res && res.dirtyTiles.length > 0) {
          createdStrokes.push(res.stroke);
          for (const bt of res.beforeTiles) {
            const key = `${bt.col}_${bt.row}`;
            if (!allBeforeTilesMap.has(key)) allBeforeTilesMap.set(key, bt);
          }
          allDirtyTiles.push(...res.dirtyTiles);
        }
      }
      if (allDirtyTiles.length > 0) {
        if (ctx.user) {
          scopedUndoRef.current.push({
            opId: `op_vec_${Date.now()}`,
            userId: ctx.user.id,
            layerId: layer.id,
            opType: 'STROKE',
            beforeTiles: Array.from(allBeforeTilesMap.values()),
            afterTiles: allDirtyTiles,
            vectorRemovedStrokes: [],
            vectorAddedStrokes: createdStrokes,
            timestamp: Date.now(),
            desc: '向量線稿筆觸 (Vector Stroke)',
          });
          updateUndoRedoState();
        }
        // One commit: the op already carries the tiles. vectorAdded lists the mirrored copies
        // too, which a single vectorStroke lost on reload.
        commitOp(layer.id, 'STROKE', { tool: 'vector_pen', vectorStroke: createdStrokes[0], vectorAdded: createdStrokes, tiles: allDirtyTiles });
        recordUsedColor(createdStrokes[0].color);
        setVectorStrokesList(engine.getStrokes(layer.id));
        autoConnectNew(layer.id, createdStrokes);
      }
    }
    // Eraser / reshape / width drags become one undo step
    if (vectorGestureRef.current) finishVectorGesture();
    RulerManager.getInstance().onStrokeEnd();
    ctx.shapeGraphicRef.current?.clear();
    currentVectorPointsRef.current = [];
    lastVectorPointerPosRef.current = null;
    ctx.requestRender();
    return true;
  };

  /** Drops a drag without committing (multi-touch gesture) */
  const cancelDrag = () => {
    rasterIntersect.cancel();
    tabletStrokeRef.current?.finish();
    tabletStrokeRef.current = null;
    currentVectorPointsRef.current = [];
    lastVectorPointerPosRef.current = null;
    isVectorDrawingRef.current = false;
    cancelNodeDrag();
    penDragRef.current = null;
  };

  /** Another canvas (or the engine rebuilt): no strokes, no cursor, no drag */
  const resetForCanvas = () => {
    setVectorStrokesList([]);
    selectPoint(null);
    setSelectedStrokeIds([]);
    liveEditRef.current = null; // its layer is gone
    pointCountRef.current = null;
    cancelDrag();
  };

  /** What the overlay marks and the point buttons work on */
  const shownPoints = useMemo(() => (ctx.currentTool === 'vector_edit' && ctx.activeLayer
    ? pointsLeft(vectorEngineRef.current?.getStrokes(ctx.activeLayer.id) ?? [], pickedPoints) : NO_POINTS),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [ctx.currentTool, ctx.activeLayer?.id, pickedPoints, vectorStrokesList]);
  const selectedAnchorExists = shownPoints.length > 0;
  /** One line picked with 節點編輯: how many points it has and how far that can go */
  const vectorPoints = useMemo(() => {
    if (ctx.currentTool !== 'vector_edit' || !vectorSel || selectedStrokeIds.length > 1) return null;
    const stroke = ctx.activeLayer ? strokeById(ctx.activeLayer.id, vectorSel.strokeId) : null;
    if (!stroke) return null;
    const base = pointCountBase(stroke);
    return {
      strokeId: stroke.id,
      count: stroke.anchors.length,
      min: setVectorAnchorCount(base, 2).anchors.length,
      max: Math.min(400, Math.max(16, base.anchors.length * 2, stroke.anchors.length)),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.currentTool, vectorSel?.strokeId, selectedStrokeIds.length, vectorStrokesList]);

  return {
    vectorEraserMode, setVectorEraserMode,
    vectorIntersectOtherLayers, setVectorIntersectOtherLayers,
    vectorWidthMode, setVectorWidthMode,
    editStrokes, vectorStrokesList, setVectorStrokesList,
    bezierMode, setBezierMode,
    penPoints,
    vectorSel,
    pickedPoints: shownPoints,
    pickMany, setPickMany,
    byHand,
    box,
    selectedStrokeIds,
    selectedStrokeIdsRef,
    setSelectedStrokeIds,
    preview,
    selectedAnchorExists,
    splitHandles, setSplitHandles,
    vectorPoints,
    changePointCount,
    commitPointCount,
    cancelLiveEdit,
    addVectorPoint,
    evenVectorWidth,
    applyBrushToVectors,
    applyTaperToVectors,
    applyBooleanToVectors,
    expandSelectedBooleanGroup,
    commitSelectedBooleanGroup,
    selectedBooleanGroupId,
    applyVectorPayload,
    simplifyVectorLines,
    connectVectorLines,
    finishPenPath,
    cancelPenPath,
    penPointerDown,
    penPointerMove,
    endPenDrag: () => { penDragRef.current = null; },
    vectorEditPointerDown,
    vectorEditPointerMove,
    vectorEditPointerUp,
    toggleSelectedAnchorCorner,
    deleteSelectedAnchor,
    handleVectorKey,
    onToolChange,
    isVectorDragTool,
    startDrag,
    moveDrag,
    finishDrag,
    cancelDrag,
    resetForCanvas,
  };
}

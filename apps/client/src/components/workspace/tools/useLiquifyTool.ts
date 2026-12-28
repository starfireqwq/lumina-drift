import { useRef, useState } from 'react';
import type { LayerModel } from '@atelier/shared';
import { LiquifyEngine, LiquifyMode } from '../../../engine/LiquifyEngine';
import { BlurSmudgeEngine, SmudgeMode } from '../../../engine/BlurSmudgeEngine';
import { RulerManager } from '../../../engine/RulerManager';
import { getWrappedDirtyTilesForBounds } from '../../../engine/wrapAround';
import type { Bounds, Point, ToolContext } from './toolContext';
import { commitInOrder, diffTilesAsync } from './asyncTiles';
import { collectGroupTransformLayers } from './groupTransform';
import { MAX_PIXEL_TOOL_SIZE } from '../toolCatalog';

export const LIQUIFY_TOOLS = ['liquify', 'blur', 'smudge'];

/**
 * The layers one liquify drag warps: the layers picked in the Layers panel when more than one
 * (folders count as their children), every editable raster layer of an active folder, else the
 * layer itself. Blur and smudge always work on the one layer.
 */
export function liquifyTargetIds(
  layer: LayerModel, layers: readonly LayerModel[], picked: ReadonlySet<string> | undefined,
  canEdit: (layer: LayerModel) => boolean,
): string[] {
  const rasters = (list: readonly LayerModel[]) => list.filter((l) => l.layerType === 'raster' && !l.isLocked && canEdit(l));
  if (picked && picked.size > 1 && picked.has(layer.id)) {
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const l of layers) {
      if (!picked.has(l.id)) continue;
      const found = l.layerType === 'group' ? rasters(collectGroupTransformLayers(layers, l.id, canEdit)) : rasters([l]);
      for (const { id } of found) if (!seen.has(id)) { seen.add(id); ids.push(id); }
    }
    if (ids.length) return ids;
  }
  if (layer.layerType === 'group') return rasters(collectGroupTransformLayers(layers, layer.id, canEdit)).map((l) => l.id);
  return [layer.id];
}

/** Liquify, blur and smudge: brushes that move existing pixels; one undo step per drag (per layer). */
export function useLiquifyTool(ctx: ToolContext, selectedLayerIdsRef?: { readonly current: ReadonlySet<string> }) {
  const liquifyEngineRef = useRef<LiquifyEngine | null>(null);
  const blurSmudgeEngineRef = useRef<BlurSmudgeEngine | null>(null);
  const [liquifyMode, setLiquifyMode] = useState<LiquifyMode>('push');
  const [liquifyRadius, setLiquifyRadius] = useState<number>(60);
  const [liquifyStrength, setLiquifyStrength] = useState<number>(0.5);
  const [liquifyHardness, setLiquifyHardness] = useState<number>(0.5);
  const [liquifyRefAreaOnly, setLiquifyRefAreaOnly] = useState<boolean>(false);
  const [smudgeMode, setSmudgeMode] = useState<SmudgeMode>('smudge');
  const isLiquifyingRef = useRef<boolean>(false);
  const lastLiquifyPosRef = useRef<Point | null>(null);
  const liquifyTouchedBoundsRef = useRef<Bounds | null>(null);
  const wrappedTilesRef = useRef<Map<string, { col: number; row: number }> | null>(null);
  /** Layers of the current liquify drag; the first uses liquifyEngineRef, the others their own engine */
  const targetIdsRef = useRef<string[]>([]);
  const extraEnginesRef = useRef<LiquifyEngine[]>([]);
  const engineFor = (index: number): LiquifyEngine | null => {
    if (index === 0) return liquifyEngineRef.current;
    const renderer = ctx.pixiAppRef.current?.renderer;
    const tileEngine = ctx.tileEngineRef.current;
    if (!renderer || !tileEngine || !ctx.canvas) return null;
    return (extraEnginesRef.current[index - 1] ??= new LiquifyEngine(renderer, tileEngine, ctx.canvas.width, ctx.canvas.height));
  };
  const endExtraEngines = () => { for (const engine of extraEnginesRef.current) engine.endStroke(); };

  const start = (layer: LayerModel, local: Point) => {
    const { layerManagerRef, tileEngineRef, currentTool } = ctx;
    const lm = layerManagerRef.current;
    if (!lm || !tileEngineRef.current) return;
    const ids = currentTool === 'liquify'
      ? liquifyTargetIds(layer, ctx.layersRef.current, selectedLayerIdsRef?.current, ctx.canEditPixels).filter((id) => lm.getLayerItem(id))
      : lm.getLayerItem(layer.id) ? [layer.id] : [];
    if (!ids.length) {
      if (layer.layerType === 'group') ctx.warn('這個資料夾沒有可液化的圖層。請確認子圖層已解鎖，且你有編輯權限。', 3000);
      return;
    }
    targetIdsRef.current = ids;
    extraEnginesRef.current = []; // fresh ones each drag: they take the current canvas size
    for (const id of ids) lm.syncPingPong(id);
    isLiquifyingRef.current = true;
    lastLiquifyPosRef.current = { x: local.x, y: local.y };
    liquifyTouchedBoundsRef.current = null;
    const wrap = currentTool !== 'liquify' && ctx.wrapAroundRef.current;
    wrappedTilesRef.current = wrap ? new Map() : null;
    if (currentTool === 'liquify') {
      ids.forEach((id, i) => engineFor(i)?.beginStroke(lm, id));
    }
    blurSmudgeEngineRef.current?.setWrapAround(wrap);
    blurSmudgeEngineRef.current?.resetSmudge();
  };

  /** One step of the active drag; false when no drag is active. */
  const move = (local: Point): boolean => {
    const { activeLayer, layerManagerRef, selectionEngineRef, currentTool, brushProps } = ctx;
    if (!isLiquifyingRef.current || !activeLayer || !layerManagerRef.current || !lastLiquifyPosRef.current) return false;
    const targetIds = targetIdsRef.current;
    if (!targetIds.length || !layerManagerRef.current.getLayerItem(targetIds[0])) return true;
    const prev = lastLiquifyPosRef.current;
    const dx = local.x - prev.x;
    const dy = local.y - prev.y;
    lastLiquifyPosRef.current = { x: local.x, y: local.y };

    const selMask = selectionEngineRef.current?.getMaskArray() ?? undefined;
    let stepBounds: Bounds | null = null;
    const mergeBounds = (b: Bounds | null) => {
      if (!b) return;
      const wrappedTiles = wrappedTilesRef.current;
      if (wrappedTiles && ctx.canvas) {
        for (const tile of getWrappedDirtyTilesForBounds(b.minX, b.minY, b.maxX, b.maxY, ctx.canvas.width, ctx.canvas.height)) {
          wrappedTiles.set(`${tile.col}_${tile.row}`, tile);
        }
      }
      stepBounds = stepBounds
        ? { minX: Math.min(stepBounds.minX, b.minX), minY: Math.min(stepBounds.minY, b.minY), maxX: Math.max(stepBounds.maxX, b.maxX), maxY: Math.max(stepBounds.maxY, b.maxY) }
        : { ...b };
    };

    const rulerMgr = RulerManager.getInstance();
    const symPoints = rulerMgr.state.mode === 'symmetry' ? rulerMgr.getSymmetryPoints(local) : [local];
    // Mirrored copies push the opposite way on every other axis
    const symDelta = (i: number) => (i === 0 || i % 2 === 0 ? { dx, dy } : { dx: -dx, dy: -dy });

    if (currentTool === 'liquify' && liquifyEngineRef.current) {
      // Every target gets the same warp, so the layers stay lined up
      targetIds.forEach((_, t) => {
        const engine = engineFor(t);
        if (!engine) return;
        symPoints.forEach((pt, i) => {
          const d = symDelta(i);
          mergeBounds(engine.applyStep(null, pt.x, pt.y, d.dx, d.dy,
            {
              mode: liquifyMode,
              radius: liquifyRadius,
              strength: liquifyStrength,
              hardness: liquifyHardness,
              referenceAreaOnly: liquifyRefAreaOnly,
            }, selMask));
        });
      });
    } else if (currentTool === 'blur' && blurSmudgeEngineRef.current) {
      const target = { layerManager: layerManagerRef.current, layerId: activeLayer.id };
      for (const pt of symPoints) {
        mergeBounds(blurSmudgeEngineRef.current.applyBlurStep(target, pt.x, pt.y,
          { radius: Math.min(MAX_PIXEL_TOOL_SIZE, brushProps.size), strength: brushProps.flow * brushProps.opacity }, selMask));
      }
    } else if (currentTool === 'smudge' && blurSmudgeEngineRef.current) {
      const engine = blurSmudgeEngineRef.current;
      const target = { layerManager: layerManagerRef.current, layerId: activeLayer.id };
      // Each mirrored copy has its own tip, following its own mirrored path. Strength is the
      // options bar's 強度 (flow) alone: the brush's 混色 is 0 by default and used to zero it out
      const prevPoints = rulerMgr.state.mode === 'symmetry' ? rulerMgr.getSymmetryPoints(prev) : [prev];
      symPoints.forEach((pt, i) => {
        const from = prevPoints[i] ?? pt;
        mergeBounds(engine.applySmudgeSegment(target, i, from.x, from.y, pt.x, pt.y,
          { radius: Math.min(MAX_PIXEL_TOOL_SIZE, brushProps.size), strength: brushProps.flow, smudgeMode }, selMask));
      });
    }

    const step = stepBounds as Bounds | null;
    if (step) {
      const touched = liquifyTouchedBoundsRef.current;
      liquifyTouchedBoundsRef.current = touched
        ? { minX: Math.min(touched.minX, step.minX), minY: Math.min(touched.minY, step.minY), maxX: Math.max(touched.maxX, step.maxX), maxY: Math.max(touched.maxY, step.maxY) }
        : step;
      ctx.requestRender();
    }
    return true;
  };

  /** Commits the drag as one op and undo step; false when no drag was active. */
  const finish = (): boolean => {
    const { activeLayer, layerManagerRef, tileEngineRef, currentTool, user, scopedUndoRef } = ctx;
    if (!isLiquifyingRef.current || !activeLayer || !layerManagerRef.current || !tileEngineRef.current) return false;
    isLiquifyingRef.current = false;
    liquifyEngineRef.current?.endStroke();
    endExtraEngines();
    blurSmudgeEngineRef.current?.resetSmudge();
    const targetIds = targetIdsRef.current;
    targetIdsRef.current = [];
    const bounds = liquifyTouchedBoundsRef.current;
    const wrappedTiles = wrappedTilesRef.current;
    liquifyTouchedBoundsRef.current = null;
    wrappedTilesRef.current = null;
    lastLiquifyPosRef.current = null;
    if (!targetIds.length || !bounds) return true;

    const dirtyCoords = wrappedTiles ? [...wrappedTiles.values()]
      : tileEngineRef.current.getDirtyTilesForBounds(bounds.minX, bounds.minY, bounds.maxX, bounds.maxY);
    const desc = currentTool === 'liquify'
      ? `液化筆刷 (${liquifyMode})`
      : currentTool === 'blur'
        ? '局部模糊筆刷'
        : smudgeMode === 'blend'
          ? '原位融合揉色筆刷'
          : '拖曳揉色筆刷';
    const lm = layerManagerRef.current;
    for (const layerId of targetIds) {
      if (!lm.getLayerItem(layerId)) continue;
      // Before (ping-pong) and after are queued now and read without stalling; LZ4 in the workers
      const work = diffTilesAsync(lm, layerId, dirtyCoords, () => {}, 'before');
      lm.syncPingPong(layerId); // queued after the reads: the next drag's baseline
      commitInOrder(work, ({ beforeTiles, afterTiles }) => {
        if (user && afterTiles.length > 0) {
          scopedUndoRef.current.push({
            opId: `op_${currentTool}_${Date.now()}_${layerId}`,
            userId: user.id,
            layerId,
            opType: 'STROKE',
            beforeTiles,
            afterTiles,
            timestamp: Date.now(),
            desc,
          });
          ctx.updateUndoRedoState();
        }
        ctx.commitTilePatch(layerId, afterTiles, false, desc, true);
      });
    }
    return true;
  };

  /** Drops a drag without committing (multi-touch gesture, canvas switch); the caller reverts the layer. */
  const cancel = () => {
    // The caller reverts the active layer; the other layers of a multi-layer drag go back here
    if (isLiquifyingRef.current) {
      const lm = ctx.layerManagerRef.current;
      const active = ctx.activeLayerRef.current?.id;
      for (const id of targetIdsRef.current) if (id !== active && lm?.getLayerItem(id)) lm.revertToPingPong(id);
    }
    targetIdsRef.current = [];
    endExtraEngines();
    isLiquifyingRef.current = false;
    wrappedTilesRef.current = null;
    liquifyEngineRef.current?.endStroke();
    blurSmudgeEngineRef.current?.resetSmudge();
    lastLiquifyPosRef.current = null;
    liquifyTouchedBoundsRef.current = null;
  };

  return {
    liquifyEngineRef,
    blurSmudgeEngineRef,
    liquifyMode,
    setLiquifyMode,
    liquifyRadius,
    setLiquifyRadius,
    liquifyStrength,
    setLiquifyStrength,
    liquifyHardness,
    setLiquifyHardness,
    liquifyRefAreaOnly,
    setLiquifyRefAreaOnly,
    smudgeMode,
    setSmudgeMode,
    isActive: () => isLiquifyingRef.current,
    /** Layers of the drag in progress */
    targetIds: () => targetIdsRef.current,
    start,
    move,
    finish,
    cancel,
  };
}

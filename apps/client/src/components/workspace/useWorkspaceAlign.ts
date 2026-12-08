import { useMemo, type RefObject } from 'react';
import type { LayerModel, VectorStroke } from '@atelier/shared';
import { movedByKeyframes } from '../../engine/AnimationEngine';
import { RulerManager } from '../../engine/RulerManager';
import type { VectorEngine } from '../../engine/VectorEngine';
import type { Translations } from '../../locales';
import {
  alignTargetsBlocker, resolveAlignTargets, summarizeGuides,
  type AlignBasis, type AlignTargetUnit, type AlignX, type AlignY, type DistributeMode,
} from '../../utils/layerAlign';
import type { AlignUiOptions } from '../LayerAlignWindow';
import type { useLayerAlign } from './tools/useLayerAlign';

interface WorkspaceAlignTargetsDeps {
  layers: LayerModel[];
  activeLayer: LayerModel | null;
  selectedLayerIds: Set<string>;
  isTransformActive: boolean;
  textEdit: object | null;
  filterModalOpenRef: RefObject<boolean>;
}

interface WorkspaceAlignDeps extends Pick<WorkspaceAlignTargetsDeps, 'layers' | 'activeLayer' | 'filterModalOpenRef'>,
  ReturnType<typeof useLayerAlign> {
  alignTargetsList: AlignTargetUnit<LayerModel>[];
  alignBusy: boolean;
  alignOpen: boolean;
  alignGuidesVersion: number;
  layersRef: RefObject<LayerModel[]>;
  activeLayerRef: RefObject<LayerModel | null>;
  selectedLayerIdsRef: RefObject<Set<string>>;
  selectedStrokeIds: string[];
  selectedStrokeIdsRef: RefObject<string[]>;
  transformLayerIdRef: RefObject<string | null>;
  vectorEngineRef: RefObject<VectorEngine | null>;
  vectorStrokesList: VectorStroke[];
  t: Translations;
  canEditPixels: (layer: LayerModel) => boolean;
  rejectAdjustmentPixels: (layer: LayerModel) => boolean;
  setSelectedLayerIds: (ids: Set<string>) => void;
  setAlignOpen: (open: boolean) => void;
  onSelectLayer?: (layerId: string) => void;
}

export function useWorkspaceAlignTargets({
  layers, activeLayer, selectedLayerIds, isTransformActive, textEdit, filterModalOpenRef,
}: WorkspaceAlignTargetsDeps) {

  // ---------- Align & Distribute (對齊・均分) ----------
  const alignTargetsList = useMemo(
    () => resolveAlignTargets(layers, activeLayer?.id ?? null, selectedLayerIds),
    [layers, activeLayer?.id, selectedLayerIds],
  );
  // Mid-transform, while typing text or with a filter previewing, the layer's pixels are not settled
  const alignBusy = Boolean(isTransformActive || textEdit || filterModalOpenRef.current);

  return { alignTargetsList, alignBusy };
}

export function useWorkspaceAlign({
  alignTargetsList, alignBusy, alignOpen, alignGuidesVersion, layers, activeLayer, filterModalOpenRef,
  layersRef, activeLayerRef, selectedLayerIdsRef, selectedStrokeIds, selectedStrokeIdsRef,
  transformLayerIdRef, vectorEngineRef, vectorStrokesList, t, canEditPixels, rejectAdjustmentPixels,
  setSelectedLayerIds, setAlignOpen, onSelectLayer, alignTargets, distributeTargets,
}: WorkspaceAlignDeps) {

  const alignBlockReason = alignOpen
    ? alignTargetsBlocker(alignTargetsList, {
      busy: alignBusy,
      canEdit: canEditPixels,
      movedByKeyframes: (id) => movedByKeyframes(layers, id),
    })
    : null;
  const liveAlignTargets = () => {
    const list = layersRef.current;
    const targets = resolveAlignTargets(list, activeLayerRef.current?.id ?? null, selectedLayerIdsRef.current);
    if (targets.some(({ members }) => members.some(rejectAdjustmentPixels))) return null;
    // The window may be a render behind: re-check against live layers and busy refs
    const blocked = alignTargetsBlocker(targets, {
      busy: Boolean(transformLayerIdRef.current || filterModalOpenRef.current),
      canEdit: canEditPixels,
      movedByKeyframes: (id) => movedByKeyframes(list, id),
    });
    return blocked ? null : targets;
  };
  const liveGuideSummary = () => {
    const mgr = RulerManager.getInstance();
    return summarizeGuides(mgr.getActiveGuides(), mgr.state.guides.selectedIds);
  };
  const alignGuideSummary = useMemo(
    () => {
      void alignGuidesVersion;
      return liveGuideSummary();
    },
    [alignGuidesVersion],
  );
  const alignHasVectorTarget = useMemo(
    () => alignTargetsList.some((u) => u.members.some((m) => m.layerType === 'vector')),
    [alignTargetsList],
  );
  const alignHasTextTarget = useMemo(
    () => alignTargetsList.some((u) => u.members.some((m) => m.layerType === 'text')),
    [alignTargetsList],
  );
  const alignSingleVectorRoot =
    alignTargetsList.length === 1 && !alignTargetsList[0].isGroup && alignTargetsList[0].root.layerType === 'vector'
      ? alignTargetsList[0].root
      : null;
  const alignSingleVectorStrokes = alignSingleVectorRoot
    ? (vectorEngineRef.current?.getStrokes(alignSingleVectorRoot.id) ?? (activeLayer?.id === alignSingleVectorRoot.id ? vectorStrokesList : []))
    : [];
  const alignVectorStrokeCount = alignSingleVectorStrokes.length;
  const alignSelectedVectorStrokeCount = alignSingleVectorRoot && activeLayer?.id === alignSingleVectorRoot.id
    ? selectedStrokeIds.filter((id) => alignSingleVectorStrokes.some((s) => s.id === id)).length
    : 0;
  const alignCanTargetVectorStrokes = Boolean(alignSingleVectorRoot && alignVectorStrokeCount > 0);
  const runAlign = (x: AlignX | null, y: AlignY | null, basis: AlignBasis, allowCrop?: boolean, options?: AlignUiOptions) => {
    const targets = liveAlignTargets();
    if (!targets) return Promise.resolve('failed' as const);
    return alignTargets(targets, x, y, basis, allowCrop, {
      ...options,
      guideSummary: liveGuideSummary(),
      selectedStrokeIds: selectedStrokeIdsRef.current,
    });
  };
  const runDistribute = (mode: DistributeMode, basis: AlignBasis, allowCrop?: boolean, options?: AlignUiOptions) => {
    const targets = liveAlignTargets();
    if (!targets) return Promise.resolve('failed' as const);
    return distributeTargets(targets, mode, basis, allowCrop, {
      ...options,
      guideSummary: liveGuideSummary(),
      selectedStrokeIds: selectedStrokeIdsRef.current,
    });
  };
  const openAlign = (layerId?: string) => {
    const useSingleLayer = layerId && !selectedLayerIdsRef.current.has(layerId);
    const targets = resolveAlignTargets(layersRef.current, layerId ?? activeLayerRef.current?.id ?? null,
      useSingleLayer ? undefined : selectedLayerIdsRef.current);
    if (targets.some(({ members }) => members.some(rejectAdjustmentPixels))) return;
    if (useSingleLayer) {
      setSelectedLayerIds(new Set());
      if (layerId !== activeLayerRef.current?.id) onSelectLayer?.(layerId);
    }
    setAlignOpen(true);
  };
  const alignTargetLabel = alignTargetsList.length > 1
    ? t.align.targetCount.replace('{count}', String(alignTargetsList.length))
    : (alignTargetsList[0]?.root.name ?? null);

  return {
    alignBlockReason, alignGuideSummary, alignHasVectorTarget, alignHasTextTarget, alignVectorStrokeCount,
    alignSelectedVectorStrokeCount, alignCanTargetVectorStrokes, runAlign, runDistribute, openAlign, alignTargetLabel,
  };
}

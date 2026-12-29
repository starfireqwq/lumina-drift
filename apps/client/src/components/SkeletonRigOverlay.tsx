import React, { useMemo, useRef, useState } from 'react';
import {
  type RigBone,
  type RigPoseBoneDelta,
  type RigSkinAttachmentData,
  type SkeletonRigMeta,
  clampBoneAngleDelta,
  evaluateRigPoseAt,
  shortestAngleDelta,
  solveRigIkTarget,
  solveRigWithFootPins,
  upsertRigKeyframe,
} from '@atelier/shared';
import {
  getCachedRigSkin,
  getRigSkinWeightForBone,
  paintRigSkinWeight,
  storeRigSkin,
} from '../engine/rigSkinAttachments';
import type { RigToolMode, RigWeightBrushState } from './SkeletonRigWindow';

export interface SkeletonRigOverlayProps {
  rig: SkeletonRigMeta;
  currentFrame: number;
  mode: RigToolMode;
  selectedBoneId: string | null;
  onSelectBone: (boneId: string | null) => void;
  weightBrush: RigWeightBrushState;
  canvasToScreen: (cx: number, cy: number) => { x: number; y: number };
  screenToCanvas: (sx: number, sy: number) => { x: number; y: number };
  canEdit: boolean;
  onCommitRig: (next: SkeletonRigMeta) => void;
}

type DragOp =
  | { kind: 'build'; startCx: number; startCy: number; curCx: number; curCy: number; parentId: string | null }
  | { kind: 'fk'; boneId: string; headX: number; headY: number; startAngle: number; origDelta: number; origDeltas: Record<string, RigPoseBoneDelta> }
  | { kind: 'root'; boneId: string; startCx: number; startCy: number; origTx: number; origTy: number; origDeltas: Record<string, RigPoseBoneDelta> }
  | { kind: 'ik'; effectorBoneId: string; chainLength: number; poleSign: 1 | -1; origDeltas: Record<string, RigPoseBoneDelta> }
  | { kind: 'weight'; layerId: string; boneId: string; working: RigSkinAttachmentData };

export const SkeletonRigOverlay: React.FC<SkeletonRigOverlayProps> = ({
  rig,
  currentFrame,
  mode,
  selectedBoneId,
  onSelectBone,
  weightBrush,
  canvasToScreen,
  screenToCanvas,
  canEdit,
  onCommitRig,
}) => {
  const [draftRig, setDraftRig] = useState<SkeletonRigMeta | null>(null);
  const [buildLine, setBuildLine] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [weightPreview, setWeightPreview] = useState<RigSkinAttachmentData | null>(null);
  const dragRef = useRef<DragOp | null>(null);

  const activeRig = draftRig ?? rig;
  const evaluated = useMemo(
    () => evaluateRigPoseAt(activeRig, currentFrame),
    [activeRig, currentFrame]
  );

  const activeKf = activeRig.keyframes.find((k) => k.frame === currentFrame);
  const footPinMap = useMemo(() => {
    const m = new Map<string, boolean>();
    for (const p of activeKf?.footPins ?? []) {
      if (p.locked) m.set(p.boneId, true);
    }
    return m;
  }, [activeKf]);

  const ikMap = useMemo(() => {
    const m = new Map<string, { chainLength: number; poleSign: 1 | -1 }>();
    for (const c of activeRig.ikChains) {
      if (c.enabled) m.set(c.effectorBoneId, { chainLength: c.chainLength, poleSign: c.poleSign });
    }
    return m;
  }, [activeRig.ikChains]);

  const weightTargetBinding = useMemo(() => {
    if (mode !== 'weight') return null;
    if (weightBrush.targetLayerId) {
      return activeRig.bindings.find((b) => b.layerId === weightBrush.targetLayerId && b.mode === 'skinned') ?? null;
    }
    return activeRig.bindings.find((b) => b.mode === 'skinned') ?? null;
  }, [mode, weightBrush.targetLayerId, activeRig.bindings]);

  const shownSkin = useMemo(() => {
    if (weightPreview) return weightPreview;
    return weightTargetBinding?.skinHash ? getCachedRigSkin(weightTargetBinding.skinHash) : null;
  }, [weightPreview, weightTargetBinding?.skinHash]);

  const commitPose = (bones: Record<string, RigPoseBoneDelta>): SkeletonRigMeta => {
    const solved = solveRigWithFootPins(rig, bones, activeKf?.footPins);
    return {
      ...rig,
      keyframes: upsertRigKeyframe(rig.keyframes, {
        frame: currentFrame,
        easing: activeKf?.easing ?? 'easeInOut',
        ...(activeKf?.bezier ? { bezier: activeKf.bezier } : {}),
        bones: solved,
        ...(activeKf?.footPins?.length ? { footPins: activeKf.footPins } : {}),
      }),
    };
  };

  const handlePointerDownBackdrop = (e: React.PointerEvent) => {
    if (!canEdit) return;
    if (mode === 'build') {
      e.stopPropagation();
      (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
      const pt = screenToCanvas(e.clientX, e.clientY);
      dragRef.current = {
        kind: 'build',
        startCx: pt.x,
        startCy: pt.y,
        curCx: pt.x,
        curCy: pt.y,
        parentId: selectedBoneId && rig.bones.some((b) => b.id === selectedBoneId) ? selectedBoneId : null,
      };
      setBuildLine({ x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y });
      return;
    }
    if (mode === 'weight' && weightTargetBinding?.skinHash && selectedBoneId) {
      const skin = getCachedRigSkin(weightTargetBinding.skinHash);
      if (!skin) return;
      e.stopPropagation();
      (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
      const pt = screenToCanvas(e.clientX, e.clientY);
      const working = paintRigSkinWeight(skin, selectedBoneId, pt.x, pt.y, weightBrush.radius, weightBrush.strength, weightBrush.mode);
      dragRef.current = { kind: 'weight', layerId: weightTargetBinding.layerId, boneId: selectedBoneId, working };
      setWeightPreview(working);
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    e.stopPropagation();
    const pt = screenToCanvas(e.clientX, e.clientY);

    if (drag.kind === 'build') {
      drag.curCx = pt.x;
      drag.curCy = pt.y;
      setBuildLine({ x0: drag.startCx, y0: drag.startCy, x1: pt.x, y1: pt.y });
      return;
    }
    if (drag.kind === 'fk') {
      const ang = Math.atan2(pt.y - drag.headY, pt.x - drag.headX);
      const bone = rig.bones.find((b) => b.id === drag.boneId);
      if (!bone) return;
      const d = clampBoneAngleDelta(bone, drag.origDelta + shortestAngleDelta(drag.startAngle, ang));
      const next = { ...drag.origDeltas, [drag.boneId]: { ...(drag.origDeltas[drag.boneId] ?? { angleDelta: 0 }), angleDelta: d } };
      setDraftRig(commitPose(next));
      return;
    }
    if (drag.kind === 'root') {
      const next = {
        ...drag.origDeltas,
        [drag.boneId]: {
          ...(drag.origDeltas[drag.boneId] ?? { angleDelta: 0 }),
          tx: drag.origTx + (pt.x - drag.startCx),
          ty: drag.origTy + (pt.y - drag.startCy),
        },
      };
      setDraftRig(commitPose(next));
      return;
    }
    if (drag.kind === 'ik') {
      const next = solveRigIkTarget(rig.bones, drag.origDeltas, drag.effectorBoneId, pt.x, pt.y, {
        chainLength: drag.chainLength,
        poleSign: drag.poleSign,
      });
      setDraftRig(commitPose(next));
      return;
    }
    if (drag.kind === 'weight') {
      drag.working = paintRigSkinWeight(drag.working, drag.boneId, pt.x, pt.y, weightBrush.radius, weightBrush.strength, weightBrush.mode);
      setWeightPreview(drag.working);
    }
  };

  const handlePointerUp = async (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    e.stopPropagation();
    dragRef.current = null;

    if (drag.kind === 'build') {
      setBuildLine(null);
      const dx = drag.curCx - drag.startCx;
      const dy = drag.curCy - drag.startCy;
      const len = Math.hypot(dx, dy);
      if (len < 12) return;
      const id = `bone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
      const worldAngle = Math.atan2(dy, dx);
      let restAngle = worldAngle;
      let restX = drag.startCx;
      let restY = drag.startCy;
      let offsetX = 0;
      let offsetY = 0;
      if (drag.parentId) {
        const parentWorld = evaluated.rest.get(drag.parentId);
        if (parentWorld) {
          restAngle = worldAngle - parentWorld.worldAngle;
          const ox = drag.startCx - parentWorld.tailX;
          const oy = drag.startCy - parentWorld.tailY;
          const c = Math.cos(-parentWorld.worldAngle);
          const s = Math.sin(-parentWorld.worldAngle);
          offsetX = Math.abs(ox) < 12 && Math.abs(oy) < 12 ? 0 : c * ox - s * oy;
          offsetY = Math.abs(ox) < 12 && Math.abs(oy) < 12 ? 0 : s * ox + c * oy;
          restX = 0;
          restY = 0;
        }
      }
      const nextBone: RigBone = {
        id,
        name: `骨頭 ${rig.bones.length + 1}`,
        parentId: drag.parentId,
        restX,
        restY,
        ...(offsetX !== 0 || offsetY !== 0 ? { offsetX, offsetY } : {}),
        length: len,
        restAngle,
      };
      onCommitRig({ ...rig, bones: [...rig.bones, nextBone] });
      onSelectBone(id);
      return;
    }

    if (drag.kind === 'weight') {
      const finished = drag.working;
      setWeightPreview(null);
      const nextHash = await storeRigSkin(finished);
      onCommitRig({
        ...rig,
        bindings: rig.bindings.map((bd) =>
          bd.layerId === drag.layerId ? { ...bd, skinHash: nextHash } : bd
        ),
      });
      return;
    }

    const committed = draftRig;
    setDraftRig(null);
    if (committed) onCommitRig(committed);
  };

  if (rig.showBones === false && mode !== 'weight') return null;

  const isInteractiveBackdrop = canEdit && (mode === 'build' || (mode === 'weight' && Boolean(weightTargetBinding && selectedBoneId)));

  return (
    <div
      data-testid="skeleton-rig-overlay"
      className={`absolute inset-0 z-[24] overflow-hidden select-none ${isInteractiveBackdrop ? 'pointer-events-auto cursor-crosshair' : 'pointer-events-none'}`}
      onPointerDown={isInteractiveBackdrop ? handlePointerDownBackdrop : undefined}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      <svg className="h-full w-full overflow-visible">
        {/* Weight heatmap dots when in Weight Brush mode */}
        {mode === 'weight' && shownSkin && selectedBoneId && (
          <g>
            {Array.from({ length: shownSkin.vertexCount }, (_, v) => {
              const w = getRigSkinWeightForBone(shownSkin, v, selectedBoneId);
              if (w < 0.02) return null;
              const sp = canvasToScreen(shownSkin.restPositions[v * 2], shownSkin.restPositions[v * 2 + 1]);
              const hue = (1 - w) * 220;
              return (
                <circle
                  key={v}
                  cx={sp.x}
                  cy={sp.y}
                  r={2.5 + w * 2.5}
                  fill={`hsla(${hue}, 95%, 55%, ${0.25 + w * 0.65})`}
                />
              );
            })}
          </g>
        )}

        {/* Temporary bone creation guide line */}
        {buildLine && (() => {
          const p0 = canvasToScreen(buildLine.x0, buildLine.y0);
          const p1 = canvasToScreen(buildLine.x1, buildLine.y1);
          return (
            <line
              x1={p0.x}
              y1={p0.y}
              x2={p1.x}
              y2={p1.y}
              stroke="#fbbf24"
              strokeWidth={3}
              strokeDasharray="6 4"
            />
          );
        })()}

        {/* Bones */}
        {activeRig.bones.map((bone) => {
          const wb = evaluated.pose.get(bone.id);
          if (!wb) return null;
          const p0 = canvasToScreen(wb.headX, wb.headY);
          const p1 = canvasToScreen(wb.tailX, wb.tailY);
          const dx = p1.x - p0.x;
          const dy = p1.y - p0.y;
          const len = Math.max(1, Math.hypot(dx, dy));
          const nx = -dy / len;
          const ny = dx / len;
          const bulge = Math.max(4, Math.min(11, len * 0.13));
          const midX = p0.x + dx * 0.22;
          const midY = p0.y + dy * 0.22;
          const pts = `${p0.x},${p0.y} ${midX + nx * bulge},${midY + ny * bulge} ${p1.x},${p1.y} ${midX - nx * bulge},${midY - ny * bulge}`;
          const selected = selectedBoneId === bone.id;
          const ik = ikMap.get(bone.id);
          const isPinned = footPinMap.get(bone.id) === true;
          const isRoot = !bone.parentId;

          return (
            <g key={bone.id}>
              <g className={canEdit && mode === 'pose' ? 'pointer-events-auto cursor-grab active:cursor-grabbing' : canEdit ? 'pointer-events-auto cursor-pointer' : ''}
                data-testid={`rig-bone-${bone.id}`}
                onPointerDown={(e) => {
                  if (!canEdit) return;
                  e.stopPropagation();
                  onSelectBone(bone.id);
                  if (mode !== 'pose') return;
                  (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
                  const pt = screenToCanvas(e.clientX, e.clientY);
                  if (isRoot) {
                    const cur = evaluated.poseDeltas[bone.id];
                    dragRef.current = {
                      kind: 'root',
                      boneId: bone.id,
                      startCx: pt.x,
                      startCy: pt.y,
                      origTx: cur?.tx ?? 0,
                      origTy: cur?.ty ?? 0,
                      origDeltas: { ...evaluated.poseDeltas },
                    };
                  } else {
                    dragRef.current = {
                      kind: 'fk',
                      boneId: bone.id,
                      headX: wb.headX,
                      headY: wb.headY,
                      startAngle: Math.atan2(pt.y - wb.headY, pt.x - wb.headX),
                      origDelta: evaluated.poseDeltas[bone.id]?.angleDelta ?? 0,
                      origDeltas: { ...evaluated.poseDeltas },
                    };
                  }
                }}>
                {canEdit && mode === 'pose' && (
                  <>
                    <line x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y} stroke="transparent" strokeWidth={34} strokeLinecap="round" className="pointer-events-auto" />
                    <circle cx={p0.x} cy={p0.y} r={18} fill="transparent" className="pointer-events-auto" />
                    {!ik && isPinned && <circle cx={p1.x} cy={p1.y} r={18} fill="transparent" className="pointer-events-auto" />}
                  </>
                )}
                <polygon
                  points={pts}
                  fill={selected ? 'rgba(99,102,241,0.55)' : 'rgba(56,189,248,0.28)'}
                  stroke={selected ? '#c7d2fe' : '#e0f2fe'}
                  strokeWidth={selected ? 2 : 1.25}
                />
              </g>
              {/* Joint circle */}
              <circle className="pointer-events-none"
                cx={p0.x}
                cy={p0.y}
                r={isRoot ? 7 : selected ? 5.5 : 4}
                fill={isRoot ? '#f97316' : selected ? '#6366f1' : '#0ea5e9'}
                stroke="#ffffff"
                strokeWidth={1.5}
              />
              {/* IK effector star/diamond handle */}
              {ik && (
                <g className={canEdit && mode === 'pose' ? 'pointer-events-auto cursor-move' : ''}
                  data-testid={`rig-ik-handle-${bone.id}`}
                  onPointerDown={(e) => {
                    if (!canEdit || mode !== 'pose') return;
                    e.stopPropagation();
                    onSelectBone(bone.id);
                    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
                    dragRef.current = {
                      kind: 'ik',
                      effectorBoneId: bone.id,
                      chainLength: ik.chainLength,
                      poleSign: ik.poleSign,
                      origDeltas: { ...evaluated.poseDeltas },
                    };
                  }}>
                  {canEdit && mode === 'pose' && <circle cx={p1.x} cy={p1.y} r={18} fill="transparent" className="pointer-events-auto" />}
                  <polygon
                    points={`${p1.x},${p1.y - 9} ${p1.x + 8},${p1.y} ${p1.x},${p1.y + 9} ${p1.x - 8},${p1.y}`}
                    fill={isPinned ? '#10b981' : '#fbbf24'}
                    stroke="#111827"
                    strokeWidth={1.5}
                  />
                </g>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
};

/**
 * Screen-adaptive on-canvas direct-drag joint handles + floating Joint Fine-Tune Drawer.
 *
 * Supports:
 *  - Unified 19-joint anime/block mannequins
 *  - 15-joint articulated 5-finger hand (`hand_15joint`)
 *  - Posable domestic cat (`posable_cat`)
 *  - Near-first overlapping picking, anatomical limits, single-axis lock (Free/X/Y/Z),
 *    left-right symmetry mirroring, and quick 18-pose / hand-gesture / cat-pose presets.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Lock, PersonStanding, RotateCcw, SplitSquareHorizontal, ShieldCheck, X } from 'lucide-react';
import type { CameraPerspectiveConfig } from '@atelier/shared';
import {
  applyHandPresetToFingerPose,
  catPoses,
  HAND_POSE_IDS,
  HAND_POSES,
  applyMannequinPosePreset, isCarVehicleProp, isVehicleProp, setVehicleSteerDeg,
  POSE_IDS,
  type HandSide,
  type MannequinFingerJoint,
  type MannequinJoint,
  type Obj3D,
  type Scene3D,
  type Vec3,
} from '../../engine/reference3d/scene3d';
import { scene3dStore } from '../../engine/reference3d/scene3dStore';
import {
  adaptiveJointHandleRadius,
  applyJointDragDelta,
  applyMannequinFingerWithSymmetry,
  applyMannequinJointWithSymmetry,
  clampJointRotation,
  pickNearestJointHandle,
  type JointAxisLock,
  type ProjectedJointHandle,
} from '../../engine/reference3d/jointConstraints';
import { ensurePictureRenderer, getLoadedPictureRenderer } from './pictureHost';
import { fingerRestCurlsOf } from '../../engine/reference3d/figures';
import { useI18n } from '../../context/I18nContext';

interface Props {
  active: boolean;
  scene: Scene3D;
  lens: CameraPerspectiveConfig;
  selectedObj: Obj3D | null;
  canvasWidth: number;
  canvasHeight: number;
  canvasToScreen: (cx: number, cy: number) => { x: number; y: number };
  viewportZoom: number;
  viewportTick: number;
  onSceneMutated: (interactive: boolean) => void;
  onClose: () => void;
}

const SKELETON_EDGES: ReadonlyArray<[MannequinJoint, MannequinJoint]> = [
  ['hips', 'spine'], ['spine', 'chest'], ['chest', 'neck'], ['neck', 'head'],
  ['chest', 'shoulderL'], ['shoulderL', 'upperArmL'], ['upperArmL', 'forearmL'], ['forearmL', 'handL'],
  ['chest', 'shoulderR'], ['shoulderR', 'upperArmR'], ['upperArmR', 'forearmR'], ['forearmR', 'handR'],
  ['hips', 'thighL'], ['thighL', 'shinL'], ['shinL', 'footL'],
  ['hips', 'thighR'], ['thighR', 'shinR'], ['shinR', 'footR'],
];

const FINGER_GROUPS = ['thumb', 'index', 'middle', 'ring', 'pinky'] as const;
const fingerEdgesFor = (side: HandSide): Array<[string, string]> =>
  FINGER_GROUPS.flatMap((f) => [
    [`hand${side}`, `${f}1${side}`],
    [`${f}1${side}`, `${f}2${side}`],
    [`${f}2${side}`, `${f}3${side}`],
  ]);

export const isArticulatedObject = (obj: Obj3D | null): boolean =>
  Boolean(obj && (obj.kind === 'mannequin' || obj.prop === 'hand_15joint' || obj.prop === 'posable_cat' || (obj.kind === 'prop' && isVehicleProp(obj.prop))));

export const OnCanvasJointOverlay: React.FC<Props> = ({
  active,
  scene,
  lens,
  selectedObj,
  canvasWidth,
  canvasHeight,
  canvasToScreen,
  viewportZoom,
  viewportTick,
  onSceneMutated,
  onClose,
}) => {
  const { t } = useI18n();
  const r3 = t.reference3d;
  const [selectedJoint, setSelectedJoint] = useState<{ id: string; kind: 'mannequin' | 'sub' } | null>(null);
  const [expandedHand, setExpandedHand] = useState<HandSide | null>(null);
  const [axisLock, setAxisLock] = useState<JointAxisLock>('free');
  const [anatomicalLimits, setAnatomicalLimits] = useState(true);
  const [symmetry, setSymmetry] = useState(false);
  const [handles, setHandles] = useState<ProjectedJointHandle[]>([]);
  const [dragHud, setDragHud] = useState<{ label: string; rot: Vec3; x: number; y: number } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const dragRef = useRef<{
    pointerId: number;
    jointId: string;
    kind: 'mannequin' | 'sub';
    objId: string;
    startX: number;
    startY: number;
    startRot: Vec3;
  } | null>(null);

  const isTouch = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)').matches || window.innerWidth < 768);
  const handleRadius = adaptiveJointHandleRadius(isTouch, viewportZoom);
  const hitRadius = Math.max(handleRadius + (isTouch ? 12 : 7), isTouch ? 24 : 15);

  const recomputeHandles = useCallback(() => {
    if (!active || !selectedObj || !isArticulatedObject(selectedObj)) {
      setHandles([]);
      return;
    }
    const run = (renderer: NonNullable<ReturnType<typeof getLoadedPictureRenderer>>) => {
      const projected = renderer.projectObjectJoints(
        { scene, lens, canvasWidth, canvasHeight },
        selectedObj.id,
      );
      setHandles(projected.map((p) => {
        const scr = canvasToScreen(p.canvasX, p.canvasY);
        return {
          id: p.id,
          kind: p.kind,
          screenX: scr.x,
          screenY: scr.y,
          depth: p.depth,
          ...(p.fingerSide ? { fingerSide: p.fingerSide } : {}),
        };
      }));
    };
    const loaded = getLoadedPictureRenderer();
    if (loaded) {
      run(loaded);
    } else {
      void ensurePictureRenderer().then(run).catch(() => undefined);
    }
  }, [active, selectedObj, scene, lens, canvasWidth, canvasHeight, canvasToScreen]);

  useEffect(() => {
    recomputeHandles();
  }, [recomputeHandles, viewportTick]);

  // Clear joint selection & collapse fingers when switching objects
  useEffect(() => {
    setSelectedJoint(null);
    setExpandedHand(null);
  }, [selectedObj?.id]);

  const currentJointRot: Vec3 = useMemo(() => {
    if (!selectedObj || !selectedJoint) return [0, 0, 0];
    if (selectedJoint.kind === 'mannequin') {
      return selectedObj.pose?.[selectedJoint.id as MannequinJoint] ?? [0, 0, 0];
    }
    if (selectedObj.kind === 'mannequin') {
      return selectedObj.fingerPose?.[selectedJoint.id as MannequinFingerJoint] ?? [0, 0, 0];
    }
    return selectedObj.subPose?.[selectedJoint.id] ?? [0, 0, 0];
  }, [selectedObj, selectedJoint]);

  const writeJointRot = useCallback(
    (objId: string, kind: 'mannequin' | 'sub', jointId: string, rot: Vec3, checkpoint: boolean) => {
      scene3dStore.update((d) => {
        const target = d.objects.find((o) => o.id === objId);
        if (!target) return;
        if (kind === 'mannequin' && target.kind === 'mannequin') {
          target.pose = applyMannequinJointWithSymmetry(
            target.pose ?? {},
            jointId as MannequinJoint,
            rot,
            { symmetry, anatomicalLimits },
          );
        } else if (target.kind === 'mannequin') {
          target.fingerPose = applyMannequinFingerWithSymmetry(
            target.fingerPose,
            jointId as MannequinFingerJoint,
            rot,
            { symmetry, anatomicalLimits },
          );
        } else if (symmetry && isCarVehicleProp(target.prop) && (jointId === 'steerFL' || jointId === 'steerFR')) {
          setVehicleSteerDeg(target, rot[1]);
        } else {
          target.subPose = {
            ...(target.subPose ?? {}),
            [jointId]: clampJointRotation(jointId, rot, anatomicalLimits),
          };
        }
      }, { checkpoint });
      onSceneMutated(!checkpoint);
    },
    [symmetry, anatomicalLimits, onSceneMutated],
  );

  const jointDisplayLabel = useCallback((id: string): string => {
    const map = r3.joints as Record<string, string>;
    if (map[id]) return map[id];
    const m = /^(thumb|index|middle|ring|pinky)([123])([LR])?$/.exec(id);
    if (m) {
      const fNames = r3.fingerJointNames as Record<string, string>;
      const sideText = m[3] === 'L' ? `${r3.leftHand} ` : m[3] === 'R' ? `${r3.rightHand} ` : '';
      return `${sideText}${fNames[m[1]] ?? m[1]} ${m[2]}`;
    }
    return (r3.vehicleJoints as Record<string, string>)?.[id] ?? (r3.catJoints as Record<string, string>)[id] ?? id;
  }, [r3.joints, r3.catJoints, r3.fingerJointNames, r3.leftHand, r3.rightHand]);

  const hasFingerHandles = useMemo(() => handles.some((h) => h.fingerSide === 'L' || h.fingerSide === 'R'), [handles]);
  const visibleHandles = useMemo(() => {
    if (selectedObj?.kind !== 'mannequin') return handles;
    return handles.filter((h) => !h.fingerSide || h.fingerSide === expandedHand);
  }, [handles, selectedObj?.kind, expandedHand]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !selectedObj) return;
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const picked = pickNearestJointHandle(visibleHandles, px, py, hitRadius);
    if (!picked) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setSelectedJoint({ id: picked.id, kind: picked.kind });
    if (selectedObj.kind === 'mannequin' && hasFingerHandles) {
      if (picked.id === 'handL') setExpandedHand('L');
      else if (picked.id === 'handR') setExpandedHand('R');
      else if (picked.fingerSide) setExpandedHand(picked.fingerSide);
      else setExpandedHand(null);
    }
    const startRot: Vec3 = picked.kind === 'mannequin'
      ? [...(selectedObj.pose?.[picked.id as MannequinJoint] ?? [0, 0, 0])]
      : selectedObj.kind === 'mannequin'
        ? [...(selectedObj.fingerPose?.[picked.id as MannequinFingerJoint] ?? [0, 0, 0])]
        : [...(selectedObj.subPose?.[picked.id] ?? [0, 0, 0])];
    scene3dStore.checkpoint();
    dragRef.current = {
      pointerId: e.pointerId,
      jointId: picked.id,
      kind: picked.kind,
      objId: selectedObj.id,
      startX: e.clientX,
      startY: e.clientY,
      startRot,
    };
    setDragHud({ label: jointDisplayLabel(picked.id), rot: startRot, x: picked.screenX, y: picked.screenY });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    e.preventDefault();
    e.stopPropagation();
    const nextRot = applyJointDragDelta(
      d.jointId,
      d.startRot,
      e.clientX - d.startX,
      e.clientY - d.startY,
      { axisLock, anatomicalLimits },
    );
    writeJointRot(d.objId, d.kind, d.jointId, nextRot, false);
    const rect = containerRef.current?.getBoundingClientRect();
    setDragHud({
      label: jointDisplayLabel(d.jointId),
      rot: nextRot,
      x: rect ? e.clientX - rect.left : d.startX,
      y: rect ? e.clientY - rect.top : d.startY,
    });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    dragRef.current = null;
    setDragHud(null);
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    onSceneMutated(false);
  };

  if (!active || !selectedObj || !isArticulatedObject(selectedObj)) return null;

  const byId = new Map(visibleHandles.map((h) => [h.id, h]));
  const depthMin = visibleHandles[0]?.depth ?? 1;
  const depthMax = visibleHandles[visibleHandles.length - 1]?.depth ?? depthMin + 1;
  const depthSpan = Math.max(0.15, depthMax - depthMin);

  const isMannequin = selectedObj.kind === 'mannequin';
  const isHand = selectedObj.prop === 'hand_15joint';
  const isCat = selectedObj.prop === 'posable_cat';

  const applyMannequinHandGesture = (side: HandSide, gestureId: string) => {
    scene3dStore.update((d) => {
      const target = d.objects.find((o) => o.id === selectedObj.id);
      if (!target || target.kind !== 'mannequin') return;
      target.fingerPose = applyHandPresetToFingerPose(target.fingerPose, gestureId, side, fingerRestCurlsOf(target.mannequinPreset));
    });
    onSceneMutated(false);
  };

  const applyPresetPose = (poseId: string) => {
    if (isMannequin) {
      scene3dStore.update((d) => {
        const target = d.objects.find((o) => o.id === selectedObj.id);
        if (target) applyMannequinPosePreset(target, poseId, fingerRestCurlsOf(target.mannequinPreset));
      });
    } else if (isHand) {
      const p = HAND_POSES[poseId];
      if (!p) return;
      scene3dStore.update((d) => {
        const target = d.objects.find((o) => o.id === selectedObj.id);
        if (target) target.subPose = JSON.parse(JSON.stringify(p));
      });
    } else if (isCat) {
      const p = catPoses(selectedObj)[poseId];
      if (!p) return;
      scene3dStore.update((d) => {
        const target = d.objects.find((o) => o.id === selectedObj.id);
        if (target) target.subPose = JSON.parse(JSON.stringify(p));
      });
    }
    onSceneMutated(false);
  };

  const presetList = isVehicleProp(selectedObj.prop) ? [] : isMannequin ? POSE_IDS : isHand ? Object.keys(HAND_POSES) : Object.keys(catPoses(selectedObj));

  return (
    <div
      ref={containerRef}
      data-testid="r3d-oncanvas-joint-layer"
      className="pointer-events-none absolute inset-0 z-[18]"
    >
      {/* Interactive SVG bone lines + screen-adaptive joint spheres (drawn far-to-near so near spheres sit on top) */}
      <div
        className="pointer-events-auto absolute inset-0"
        style={{ touchAction: 'none' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible">
          {isMannequin && SKELETON_EDGES.map(([a, b]) => {
            const ha = byId.get(a);
            const hb = byId.get(b);
            if (!ha || !hb) return null;
            return (
              <line
                key={`${a}-${b}`}
                x1={ha.screenX}
                y1={ha.screenY}
                x2={hb.screenX}
                y2={hb.screenY}
                stroke="rgba(99, 102, 241, 0.55)"
                strokeWidth={2}
                strokeLinecap="round"
              />
            );
          })}
          {isMannequin && expandedHand && fingerEdgesFor(expandedHand).map(([a, b]) => {
            const ha = byId.get(a);
            const hb = byId.get(b);
            if (!ha || !hb) return null;
            return (
              <line
                key={`f-${a}-${b}`}
                x1={ha.screenX}
                y1={ha.screenY}
                x2={hb.screenX}
                y2={hb.screenY}
                stroke="rgba(16, 185, 129, 0.72)"
                strokeWidth={1.5}
                strokeLinecap="round"
              />
            );
          })}
        </svg>

        {[...visibleHandles].reverse().map((h) => {
          const isSel = selectedJoint?.id === h.id;
          const isFinger = Boolean(h.fingerSide);
          const nearFactor = 1 - Math.min(1, (h.depth - depthMin) / depthSpan);
          const baseRadius = isFinger ? Math.max(isTouch ? 9 : 5, handleRadius - 2) : handleRadius;
          const radius = isSel ? baseRadius + 2 : baseRadius;
          const opacity = isSel ? 1 : 0.65 + nearFactor * 0.34;
          return (
            <div
              key={`${h.kind}:${h.id}`}
              data-testid={`r3d-joint-handle-${h.id}`}
              title={jointDisplayLabel(h.id)}
              style={{
                left: h.screenX,
                top: h.screenY,
                width: radius * 2,
                height: radius * 2,
                opacity,
                transform: 'translate(-50%, -50%)',
              }}
              className={`pointer-events-none absolute flex items-center justify-center rounded-full border-2 shadow-md transition-transform ${
                isSel
                  ? 'border-amber-300 bg-amber-400/90 ring-4 ring-amber-400/35'
                  : isFinger
                  ? 'border-emerald-100 bg-emerald-500/85'
                  : h.id === 'hips' || h.id === 'head'
                  ? 'border-white bg-indigo-500/85'
                  : 'border-white/90 bg-cyan-500/80'
              }`}
            />
          );
        })}
      </div>

      {/* Live drag rotation badge */}
      {dragHud && (
        <div
          data-testid="r3d-joint-drag-hud"
          className="atelier-popover pointer-events-none absolute z-[24] rounded-lg px-2 py-1 text-[10px] font-medium shadow-lg"
          style={{ left: dragHud.x + 18, top: Math.max(8, dragHud.y - 26) }}
        >
          <span className="font-semibold">{dragHud.label}</span>{' '}
          <span className="opacity-80">
            X:{Math.round(dragHud.rot[0])}° Y:{Math.round(dragHud.rot[1])}° Z:{Math.round(dragHud.rot[2])}°
          </span>
        </div>
      )}

      {/* Floating Joint Fine-Tune Drawer (theme & glass-opacity adaptive via atelier-popover) */}
      <div
        data-testid="r3d-joint-finetune-drawer"
        onPointerDown={(e) => e.stopPropagation()}
        className="atelier-popover pointer-events-auto absolute bottom-3 left-1/2 z-[22] flex w-[min(460px,calc(100%-24px))] -translate-x-1/2 flex-col gap-2 rounded-2xl p-2.5 text-[11px] shadow-2xl"
      >
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 font-semibold">
            <PersonStanding className="h-3.5 w-3.5 text-indigo-400" />
            <span>
              {selectedJoint ? `${r3.jointFineTune}: ${jointDisplayLabel(selectedJoint.id)}` : r3.directJointPoseHint}
            </span>
          </div>
          <div className="flex items-center gap-1">
            {/* Single-axis lock */}
            {(['free', 'x', 'y', 'z'] as const).map((ax) => (
              <button
                key={ax}
                type="button"
                data-testid={`r3d-axis-lock-${ax}`}
                onClick={() => setAxisLock(ax)}
                title={r3.axisLockHint}
                className={`h-6 rounded px-1.5 text-[10px] font-semibold uppercase transition ${
                  axisLock === ax
                    ? 'bg-indigo-500 text-white'
                    : 'bg-black/15 opacity-80 hover:opacity-100'
                }`}
              >
                {ax === 'free' ? r3.axisFree : ax}
              </button>
            ))}
            <button
              type="button"
              data-testid="r3d-anatomical-limits-toggle"
              onClick={() => setAnatomicalLimits((v) => !v)}
              title={r3.anatomicalLimitsHint}
              className={`inline-flex h-6 items-center gap-1 rounded px-1.5 text-[10px] transition ${
                anatomicalLimits ? 'bg-emerald-500/25 text-emerald-300 ring-1 ring-emerald-400/50' : 'bg-black/15 opacity-70'
              }`}
            >
              <ShieldCheck className="h-3 w-3" />
              <span className="hidden sm:inline">{r3.anatomicalLimits}</span>
            </button>
            {(isMannequin || isCarVehicleProp(selectedObj.prop)) && (
              <button
                type="button"
                data-testid="r3d-symmetry-pose-toggle"
                onClick={() => setSymmetry((v) => !v)}
                title={r3.symmetryPoseHint}
                className={`inline-flex h-6 items-center gap-1 rounded px-1.5 text-[10px] transition ${
                  symmetry ? 'bg-cyan-500/25 text-cyan-200 ring-1 ring-cyan-400/50' : 'bg-black/15 opacity-70'
                }`}
              >
                <SplitSquareHorizontal className="h-3 w-3" />
                <span className="hidden sm:inline">{r3.symmetryPose}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              title={t.common.close}
              className="flex h-6 w-6 items-center justify-center rounded opacity-75 hover:bg-black/15 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Selected joint X / Y / Z precision sliders */}
        {selectedJoint && (
          <div className="grid grid-cols-3 gap-2">
            {(['X', 'Y', 'Z'] as const).map((axis, idx) => (
              <label key={axis} className="flex flex-col gap-0.5 text-[10px]">
                <div className="flex items-center justify-between">
                  <span className="font-semibold opacity-80">{axis}</span>
                  <span className="tabular-nums">{Math.round(currentJointRot[idx])}°</span>
                </div>
                <input
                  type="range"
                  min={-180}
                  max={180}
                  step={1}
                  value={currentJointRot[idx]}
                  onPointerDown={() => scene3dStore.checkpoint()}
                  onPointerUp={() => onSceneMutated(false)}
                  onPointerCancel={() => onSceneMutated(false)}
                  data-testid={`r3d-joint-slider-${axis.toLowerCase()}`}
                  onChange={(e) => {
                    const next: Vec3 = [...currentJointRot];
                    next[idx] = Number(e.target.value);
                    writeJointRot(selectedObj.id, selectedJoint.kind, selectedJoint.id, next, false);
                  }}
                  className="h-1.5 w-full accent-indigo-500"
                />
              </label>
            ))}
          </div>
        )}

        {/* Expandable Left / Right hand finger bar on mannequin */}
        {isMannequin && hasFingerHandles && (
          <div className="flex flex-wrap items-center gap-1 border-t border-white/10 pt-1.5" data-testid="r3d-oncanvas-finger-bar">
            {(['L', 'R'] as const).map((side) => {
              const activeSide = expandedHand === side;
              return (
                <button
                  key={side}
                  type="button"
                  data-testid={`r3d-expand-hand-${side}`}
                  onClick={() => setExpandedHand(activeSide ? null : side)}
                  className={`h-6 rounded-md px-2 text-[10px] font-medium transition [@media(pointer:coarse)]:h-8 ${
                    activeSide ? 'bg-emerald-500/30 text-emerald-200 ring-1 ring-emerald-400/60' : 'bg-black/15 opacity-85 hover:opacity-100'
                  }`}
                >
                  {side === 'L' ? r3.leftHand : r3.rightHand}
                </button>
              );
            })}
            {expandedHand ? (
              <>
                <div className="flex flex-1 items-center gap-1 overflow-x-auto">
                  {HAND_POSE_IDS.map((pid) => (
                    <button
                      key={pid}
                      type="button"
                      data-testid={`r3d-hand-gesture-${expandedHand}-${pid}`}
                      onClick={() => applyMannequinHandGesture(expandedHand, pid)}
                      className="h-6 shrink-0 rounded-md bg-emerald-500/15 px-1.5 text-[10px] text-emerald-100 transition hover:bg-emerald-500/35 [@media(pointer:coarse)]:h-8"
                    >
                      {(r3.handPoses as Record<string, string> | undefined)?.[pid] ?? pid}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  data-testid="r3d-collapse-fingers"
                  onClick={() => {
                    setExpandedHand(null);
                    if (selectedJoint?.kind === 'sub') setSelectedJoint(null);
                  }}
                  className="h-6 shrink-0 rounded-md bg-black/20 px-1.5 text-[10px] opacity-80 hover:opacity-100"
                >
                  {r3.collapseFingers}
                </button>
              </>
            ) : (
              <span className="truncate text-[10px] opacity-65">{r3.expandFingersHint}</span>
            )}
          </div>
        )}

        {/* Quick pose strip + reset joint */}
        <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
          {selectedJoint && (
            <button
              type="button"
              data-testid="r3d-joint-reset-one"
              onClick={() => writeJointRot(selectedObj.id, selectedJoint.kind, selectedJoint.id, [0, 0, 0], true)}
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-current/20 px-1.5 text-[10px] hover:bg-black/15"
            >
              <RotateCcw className="h-3 w-3" />
              {r3.resetJoint}
            </button>
          )}
          {presetList.map((pid) => {
            const label = isMannequin
              ? ((r3.poses as Record<string, string>)[pid] ?? pid)
              : isHand
                ? ((r3.handPoses as Record<string, string> | undefined)?.[pid] ?? pid)
                : ((r3.catPoses as Record<string, string> | undefined)?.[pid] ?? pid);
            return (
              <button
                key={pid}
                type="button"
                data-testid={`r3d-quick-pose-${pid}`}
                onClick={() => applyPresetPose(pid)}
                className="h-6 shrink-0 rounded-md bg-black/15 px-2 text-[10px] transition hover:bg-indigo-500/30"
              >
                {label}
              </button>
            );
          })}
          {axisLock !== 'free' && (
            <span className="ml-auto inline-flex shrink-0 items-center gap-0.5 text-[10px] text-amber-300">
              <Lock className="h-2.5 w-2.5" />
              {axisLock.toUpperCase()}
            </span>
          )}
        </div>
      </div>
    </div>
  );
};

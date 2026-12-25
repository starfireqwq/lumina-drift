import React, { useState } from 'react';
import {
  CAMERA_MAX_SCALE,
  CAMERA_MIN_SCALE,
  CameraFrameMeta,
  CameraMotionPresetId,
  DEFAULT_MULTIPLANE_FOCAL_LENGTH,
  KeyframeEasing,
  LayerModel,
  MAX_CAMERA_DIM,
  MAX_DEPTH_Z,
  MIN_CAMERA_DIM,
  MIN_DEPTH_Z,
  TransformKeyframe,
  buildCameraMotionPresetKeyframes,
  clampDepthZ,
  computeMultiplaneEdgeExposure,
  computeMultiplaneTransform,
  evaluateCameraFrame,
  evaluateTransformKeyframes,
  resolveLayerDepthZ,
  resolveOwnLayerDepthZ,
  transformToAffineMatrix,
} from '@atelier/shared';
import {
  AlertTriangle,
  Camera,
  ChevronLeft,
  ChevronRight,
  Diamond,
  Eye,
  EyeOff,
  Layers,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { MultiplaneSideView, type MultiplaneLayerEntry } from './MultiplaneSideView';
import { useI18n } from '../context/I18nContext';
import {
  adjacentKeyframeFrame,
  removeTransformKeyframe,
  upsertTransformKeyframe,
} from '../engine/AnimationEngine';
import { KeyframeCurveEditor } from './KeyframeCurveEditor';
import { ToolWindow } from './workspace/ToolWindow';

export interface CameraToolWindowProps {
  open: boolean;
  onClose: () => void;
  cameraLayer: LayerModel | null;
  canEdit: boolean;
  currentFrame: number;
  canvasWidth: number;
  canvasHeight: number;
  previewActive: boolean;
  onTogglePreview: () => void;
  onCreateCamera: (meta: CameraFrameMeta) => void;
  onUpdateCameraMeta: (meta: CameraFrameMeta) => void;
  onUpdateCameraKeyframes: (keyframes: TransformKeyframe[]) => void;
  onDeleteCamera: () => void;
  onGoToFrame: (frame: number) => void;
  layers?: LayerModel[];
  onUpdateLayerDepth?: (layerId: string, nextZ: number, options: { keepVisualSize: boolean; asKeyframe: boolean }) => void;
}

const degToRad = (deg: number) => (deg * Math.PI) / 180;
const radToDeg = (rad: number) => Math.round(((rad * 180) / Math.PI) * 10) / 10;

export const CameraToolWindow: React.FC<CameraToolWindowProps> = ({
  open,
  onClose,
  cameraLayer,
  canEdit,
  currentFrame,
  canvasWidth,
  canvasHeight,
  previewActive,
  onTogglePreview,
  onCreateCamera,
  onUpdateCameraMeta,
  onUpdateCameraKeyframes,
  onDeleteCamera,
  onGoToFrame,
  layers = [],
  onUpdateLayerDepth,
}) => {
  const { t } = useI18n();
  const [presetDuration, setPresetDuration] = useState(24);
  const [shakeAmplitude, setShakeAmplitude] = useState(18);
  const [curveOpen, setCurveOpen] = useState(true);
  const [multiplaneOpen, setMultiplaneOpen] = useState(false);
  const [keepVisualSize, setKeepVisualSize] = useState(true);
  if (!open) return null;

  const meta = cameraLayer?.meta?.camera ?? null;
  const keyframes = cameraLayer?.meta?.keyframes ?? [];
  const evaluated = meta
    ? evaluateCameraFrame(meta, keyframes, currentFrame, canvasWidth, canvasHeight)
    : null;
  const currentKf = keyframes.find((k) => Math.round(k.frame) === Math.round(currentFrame)) ?? null;
  const hasKeyAtCurrent = Boolean(currentKf);
  const prevKf = adjacentKeyframeFrame(keyframes, currentFrame, -1);
  const nextKf = adjacentKeyframeFrame(keyframes, currentFrame, 1);

  const commitTransform = (
    patch: Partial<{
      x: number;
      y: number;
      scale: number;
      rotationDeg: number;
      focusDistance: number;
      easing: KeyframeEasing;
      bezier: [number, number, number, number];
    }>
  ) => {
    if (!evaluated || !canEdit) return;
    const prev = currentKf;
    const scale =
      patch.scale !== undefined
        ? Math.max(CAMERA_MIN_SCALE, Math.min(CAMERA_MAX_SCALE, patch.scale))
        : evaluated.scaleX;
    const nextEasing: KeyframeEasing = patch.easing ?? prev?.easing ?? 'easeInOut';
    const nextBezier = patch.bezier ?? prev?.bezier;
    const nextFocus = patch.focusDistance !== undefined ? clampDepthZ(patch.focusDistance) : prev?.focusDistance;
    const kf: TransformKeyframe = {
      frame: Math.round(currentFrame),
      x: patch.x !== undefined ? patch.x : evaluated.transform.x,
      y: patch.y !== undefined ? patch.y : evaluated.transform.y,
      scaleX: Math.round(scale * 1000) / 1000,
      scaleY: Math.round(scale * 1000) / 1000,
      rotation: patch.rotationDeg !== undefined ? degToRad(patch.rotationDeg) : evaluated.rotation,
      pivotX: canvasWidth / 2,
      pivotY: canvasHeight / 2,
      opacity: 1,
      ...(nextFocus !== undefined ? { focusDistance: nextFocus } : {}),
      easing: nextEasing,
      ...(nextBezier ? { bezier: nextBezier } : {}),
    };
    onUpdateCameraKeyframes(upsertTransformKeyframe(keyframes, kf));
  };

  const applyMotionPreset = (preset: CameraMotionPresetId) => {
    if (!meta || !canEdit) return;
    const next = buildCameraMotionPresetKeyframes({
      preset,
      startFrame: currentFrame,
      durationFrames: preset === 'shake' ? Math.min(presetDuration, 16) : presetDuration,
      shakeAmplitude,
      existingKeyframes: keyframes,
      meta,
      canvasWidth,
      canvasHeight,
    });
    onUpdateCameraKeyframes(next);
  };

  const applyPresetSize = (aspectW: number, aspectH: number) => {
    const baseW = Math.round(canvasWidth * 0.85);
    const baseH = Math.round(canvasHeight * 0.85);
    let w = baseW;
    let h = Math.round((w * aspectH) / aspectW);
    if (h > baseH) {
      h = baseH;
      w = Math.round((h * aspectW) / aspectH);
    }
    const nextMeta: CameraFrameMeta = {
      width: Math.max(MIN_CAMERA_DIM, Math.min(MAX_CAMERA_DIM, w)),
      height: Math.max(MIN_CAMERA_DIM, Math.min(MAX_CAMERA_DIM, h)),
      showSafeArea: meta?.showSafeArea !== false,
    };
    if (meta) onUpdateCameraMeta(nextMeta);
    else onCreateCamera(nextMeta);
  };

  const chip = (active: boolean) =>
    `inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition disabled:opacity-40 ${
      active
        ? 'border-sky-400/70 bg-sky-500/20 text-sky-100'
        : 'border-neutral-700/80 bg-neutral-900/70 text-neutral-300 hover:bg-neutral-800 hover:text-white'
    }`;

  const numInputCls =
    'w-full min-w-0 rounded-md border border-neutral-700 bg-neutral-900 px-1.5 py-1 text-right font-mono text-[11px] text-neutral-100 outline-none focus:border-sky-400 disabled:opacity-45';

  return (
    <ToolWindow
      id="anim_camera"
      title={t.animation.camera}
      icon={<Camera className="h-3.5 w-3.5 text-sky-400" />}
      onClose={onClose}
      initial={{ x: -20, y: 76, w: 312, h: 0 }}
      minW={276}
      minH={180}
      bodyClassName="p-3 space-y-2.5 max-h-[78vh] overflow-y-auto"
    >
      <div className="space-y-2.5 text-xs" data-testid="camera-tool-window">
        {!cameraLayer || !meta || !evaluated ? (
          <div className="space-y-2.5">
            <p className="text-[11px] leading-relaxed text-neutral-400">{t.animation.cameraTooltip}</p>
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                disabled={!canEdit}
                data-testid="camera-preset-16-9"
                onClick={() => applyPresetSize(16, 9)}
                className={chip(false)}
              >
                16:9
              </button>
              <button
                type="button"
                disabled={!canEdit}
                onClick={() => applyPresetSize(1, 1)}
                className={chip(false)}
              >
                1:1
              </button>
              <button
                type="button"
                disabled={!canEdit}
                onClick={() => applyPresetSize(9, 16)}
                className={chip(false)}
              >
                9:16
              </button>
            </div>
            <button
              type="button"
              disabled={!canEdit}
              data-testid="camera-add-btn"
              onClick={() =>
                onCreateCamera({
                  width: Math.max(MIN_CAMERA_DIM, Math.round(canvasWidth * 0.85)),
                  height: Math.max(MIN_CAMERA_DIM, Math.round(canvasHeight * 0.85)),
                  showSafeArea: true,
                })
              }
              className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-sky-400/60 bg-sky-500/20 px-3 py-1.5 text-xs font-medium text-sky-100 transition hover:bg-sky-500/30 disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{t.animation.cameraAdd}</span>
            </button>
          </div>
        ) : (
          <>
            {/* Preview & Safe Area quick toggles */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="camera-preview-toggle"
                aria-pressed={previewActive}
                onClick={onTogglePreview}
                className={`flex-1 ${chip(previewActive)}`}
              >
                {previewActive ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                <span className="truncate">{t.animation.cameraPreview}</span>
              </button>
              <button
                type="button"
                disabled={!canEdit}
                aria-pressed={meta.showSafeArea !== false}
                data-testid="camera-safe-area-toggle"
                onClick={() => onUpdateCameraMeta({ ...meta, showSafeArea: meta.showSafeArea === false })}
                className={chip(meta.showSafeArea !== false)}
              >
                <span>{t.animation.cameraSafeArea}</span>
              </button>
            </div>

            {!canEdit && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200">
                {t.animation.cameraReadOnly}
              </div>
            )}

            {/* Frame size W x H */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-neutral-400">
                <span>{t.animation.cameraSize}</span>
                <div className="flex gap-1">
                  <button type="button" disabled={!canEdit} onClick={() => applyPresetSize(16, 9)} className="rounded border border-neutral-700/70 px-1.5 py-0.5 text-[10px] text-neutral-300 hover:bg-neutral-800 disabled:opacity-40">16:9</button>
                  <button type="button" disabled={!canEdit} onClick={() => applyPresetSize(1, 1)} className="rounded border border-neutral-700/70 px-1.5 py-0.5 text-[10px] text-neutral-300 hover:bg-neutral-800 disabled:opacity-40">1:1</button>
                  <button type="button" disabled={!canEdit} onClick={() => applyPresetSize(9, 16)} className="rounded border border-neutral-700/70 px-1.5 py-0.5 text-[10px] text-neutral-300 hover:bg-neutral-800 disabled:opacity-40">9:16</button>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <label className="flex items-center gap-1 text-[11px] text-neutral-400">
                  <span className="shrink-0">{t.animation.cameraWidth}</span>
                  <input
                    type="number"
                    min={MIN_CAMERA_DIM}
                    max={MAX_CAMERA_DIM}
                    step={8}
                    disabled={!canEdit}
                    data-testid="camera-width-input"
                    value={meta.width}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v)) {
                        onUpdateCameraMeta({ ...meta, width: Math.max(MIN_CAMERA_DIM, Math.min(MAX_CAMERA_DIM, Math.round(v))) });
                      }
                    }}
                    className={numInputCls}
                  />
                </label>
                <label className="flex items-center gap-1 text-[11px] text-neutral-400">
                  <span className="shrink-0">{t.animation.cameraHeight}</span>
                  <input
                    type="number"
                    min={MIN_CAMERA_DIM}
                    max={MAX_CAMERA_DIM}
                    step={8}
                    disabled={!canEdit}
                    data-testid="camera-height-input"
                    value={meta.height}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v)) {
                        onUpdateCameraMeta({ ...meta, height: Math.max(MIN_CAMERA_DIM, Math.min(MAX_CAMERA_DIM, Math.round(v))) });
                      }
                    }}
                    className={numInputCls}
                  />
                </label>
              </div>
            </div>

            {/* Position / Scale / Rotation keyframe values */}
            <div className="space-y-1.5 rounded-lg border border-neutral-800 bg-neutral-900/50 p-2">
              <div className="grid grid-cols-2 gap-1.5">
                <label className="flex items-center gap-1 text-[11px] text-neutral-400">
                  <span className="shrink-0">X</span>
                  <input
                    type="number"
                    step={5}
                    disabled={!canEdit}
                    data-testid="camera-x-input"
                    value={Math.round(evaluated.transform.x)}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v)) commitTransform({ x: v });
                    }}
                    className={numInputCls}
                  />
                </label>
                <label className="flex items-center gap-1 text-[11px] text-neutral-400">
                  <span className="shrink-0">Y</span>
                  <input
                    type="number"
                    step={5}
                    disabled={!canEdit}
                    data-testid="camera-y-input"
                    value={Math.round(evaluated.transform.y)}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v)) commitTransform({ y: v });
                    }}
                    className={numInputCls}
                  />
                </label>
              </div>

              <label className="flex items-center gap-2 text-[11px] text-neutral-400">
                <span className="w-12 shrink-0 truncate">{t.animation.cameraScale}</span>
                <input
                  type="range"
                  min={15}
                  max={250}
                  step={1}
                  disabled={!canEdit}
                  data-testid="camera-scale-slider"
                  value={Math.round(evaluated.scaleX * 100)}
                  onChange={(e) => commitTransform({ scale: Number(e.target.value) / 100 })}
                  className="min-w-0 flex-1 accent-sky-400"
                />
                <span className="w-10 shrink-0 text-right font-mono text-[10px] text-neutral-200">
                  {Math.round(evaluated.scaleX * 100)}%
                </span>
              </label>

              <label className="flex items-center gap-2 text-[11px] text-neutral-400">
                <span className="w-12 shrink-0 truncate">{t.animation.cameraRotation}</span>
                <input
                  type="range"
                  min={-180}
                  max={180}
                  step={1}
                  disabled={!canEdit}
                  data-testid="camera-rotation-slider"
                  value={Math.round(radToDeg(evaluated.rotation))}
                  onChange={(e) => commitTransform({ rotationDeg: Number(e.target.value) })}
                  className="min-w-0 flex-1 accent-sky-400"
                />
                <span className="w-10 shrink-0 text-right font-mono text-[10px] text-neutral-200">
                  {Math.round(radToDeg(evaluated.rotation))}°
                </span>
              </label>
            </div>

            {/* Phase 2.1: Integrated Bezier Speed Curve Editor */}
            <div className="space-y-1.5">
              <button
                type="button"
                onClick={() => setCurveOpen((v) => !v)}
                aria-expanded={curveOpen}
                data-testid="camera-curve-toggle"
                className="flex w-full items-center justify-between rounded-lg border border-neutral-800 bg-neutral-900/60 px-2 py-1 text-[11px] font-medium text-neutral-300 transition hover:bg-neutral-800 hover:text-white"
              >
                <span>{t.animation.curveEditorTitle}</span>
                <span className="font-mono text-[10px] text-sky-300">
                  {currentKf?.easing ?? 'easeInOut'} {curveOpen ? '▾' : '▸'}
                </span>
              </button>
              {curveOpen && (
                <KeyframeCurveEditor
                  mode="expanded"
                  testIdPrefix="camera-kf"
                  easing={currentKf?.easing ?? 'easeInOut'}
                  bezier={currentKf?.bezier}
                  disabled={!canEdit}
                  onChange={({ easing, bezier }) => commitTransform({ easing, bezier })}
                />
              )}
            </div>

            {/* Phase 2.1: One-click Camera Motion Presets */}
            <div className="space-y-1.5 rounded-lg border border-neutral-800 bg-neutral-900/50 p-2">
              <div className="flex items-center justify-between gap-2 text-[10px] font-medium text-neutral-300">
                <span className="inline-flex items-center gap-1">
                  <Sparkles className="h-3 w-3 text-sky-400" />
                  {t.animation.cameraMotionPresets}
                </span>
                <div className="flex items-center gap-1.5">
                  <label className="flex items-center gap-1 text-[9px] text-neutral-400">
                    <span>{t.animation.cameraPresetDuration}</span>
                    <input
                      type="number"
                      min={2}
                      max={240}
                      step={2}
                      disabled={!canEdit}
                      data-testid="camera-preset-duration-input"
                      value={presetDuration}
                      onChange={(e) => {
                        const v = Math.round(Number(e.target.value));
                        if (Number.isFinite(v)) setPresetDuration(Math.max(2, Math.min(240, v)));
                      }}
                      className="h-5 w-11 rounded border border-neutral-700 bg-neutral-950 px-1 text-right font-mono text-[10px] text-neutral-100 outline-none focus:border-sky-400"
                    />
                  </label>
                  <label className="flex items-center gap-1 text-[9px] text-neutral-400">
                    <span>{t.animation.cameraPresetShakeAmp}</span>
                    <input
                      type="number"
                      min={2}
                      max={120}
                      step={2}
                      disabled={!canEdit}
                      data-testid="camera-preset-amp-input"
                      value={shakeAmplitude}
                      onChange={(e) => {
                        const v = Math.round(Number(e.target.value));
                        if (Number.isFinite(v)) setShakeAmplitude(Math.max(2, Math.min(120, v)));
                      }}
                      className="h-5 w-11 rounded border border-neutral-700 bg-neutral-950 px-1 text-right font-mono text-[10px] text-neutral-100 outline-none focus:border-sky-400"
                    />
                  </label>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={!canEdit}
                  data-testid="camera-motion-zoom-in"
                  onClick={() => applyMotionPreset('zoomIn')}
                  className={chip(false)}
                >
                  {t.animation.cameraPresetZoomIn}
                </button>
                <button
                  type="button"
                  disabled={!canEdit}
                  data-testid="camera-motion-zoom-out"
                  onClick={() => applyMotionPreset('zoomOut')}
                  className={chip(false)}
                >
                  {t.animation.cameraPresetZoomOut}
                </button>
                <button
                  type="button"
                  disabled={!canEdit}
                  data-testid="camera-motion-pan"
                  onClick={() => applyMotionPreset('pan')}
                  className={chip(false)}
                >
                  {t.animation.cameraPresetPan}
                </button>
                <button
                  type="button"
                  disabled={!canEdit}
                  data-testid="camera-motion-shake"
                  onClick={() => applyMotionPreset('shake')}
                  className={chip(false)}
                >
                  {t.animation.cameraPresetShake}
                </button>
              </div>
            </div>

            {/* Keyframe actions & navigation */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={prevKf === null}
                onClick={() => prevKf !== null && onGoToFrame(prevKf)}
                title={t.animation.prevKeyframe}
                className={chip(false)}
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={!canEdit}
                data-testid="camera-keyframe-btn"
                onClick={() => {
                  if (hasKeyAtCurrent) {
                    onUpdateCameraKeyframes(removeTransformKeyframe(keyframes, currentFrame));
                  } else {
                    commitTransform({});
                  }
                }}
                className={`flex-1 ${chip(hasKeyAtCurrent)}`}
              >
                <Diamond className="h-3 w-3" />
                <span className="truncate">
                  {hasKeyAtCurrent ? t.animation.cameraRemoveKey : t.animation.cameraAddKey}
                </span>
              </button>
              <button
                type="button"
                disabled={nextKf === null}
                onClick={() => nextKf !== null && onGoToFrame(nextKf)}
                title={t.animation.nextKeyframe}
                className={chip(false)}
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* A2.2 Multiplane Depth & DOF */}
            {(() => {
              const mp = meta.multiplane ?? {};
              const mpEnabled = Boolean(mp.enabled);
              const focalLength = mp.focalLength ?? DEFAULT_MULTIPLANE_FOCAL_LENGTH;
              const dof = mp.dof ?? { enabled: false, focusDistance: 0, focusRange: 100, blurStrength: 2, maxBlurRadius: 24 };
              const effFocus = evaluated.transform.focusDistance ?? dof.focusDistance;
              const layerById = new Map(layers.map((l) => [l.id, l]));
              const eligible = layers.filter(
                (l) =>
                  !l.meta?.camera &&
                  !l.meta?.audio &&
                  !l.meta?.subtitle &&
                  !l.meta?.shot &&
                  !l.meta?.page &&
                  l.layerType !== 'mask' &&
                  l.layerType !== 'adjustment'
              );
              const exposureItems: Array<{
                id: string;
                name: string;
                padLeft: number;
                padRight: number;
                padTop: number;
                padBottom: number;
              }> = [];
              const sideEntries: MultiplaneLayerEntry[] = eligible.map((l) => {
                const worldZ = resolveLayerDepthZ(l, layerById, currentFrame);
                const ownZ = resolveOwnLayerDepthZ(l, currentFrame);
                const hasZKey = Boolean(l.meta?.keyframes?.some((k) => typeof k.z === 'number'));
                let exposed = false;
                if (mpEnabled && l.isVisible && l.layerType !== 'group' && (worldZ !== 0 || evaluated.transform.active)) {
                  const mpMat = computeMultiplaneTransform(worldZ, evaluated, canvasWidth, canvasHeight, focalLength);
                  const baseEv = evaluateTransformKeyframes(l.meta?.keyframes, currentFrame, canvasWidth / 2, canvasHeight / 2);
                  const baseMat = transformToAffineMatrix(baseEv);
                  const combined = mpMat.isIdentity ? baseMat : {
                    a: mpMat.a * baseMat.a + mpMat.c * baseMat.b,
                    b: mpMat.b * baseMat.a + mpMat.d * baseMat.b,
                    c: mpMat.a * baseMat.c + mpMat.c * baseMat.d,
                    d: mpMat.b * baseMat.c + mpMat.d * baseMat.d,
                    tx: mpMat.a * baseMat.tx + mpMat.c * baseMat.ty + mpMat.tx,
                    ty: mpMat.b * baseMat.tx + mpMat.d * baseMat.ty + mpMat.ty,
                    isIdentity: false,
                  };
                  const exp = computeMultiplaneEdgeExposure({ x: 0, y: 0, width: canvasWidth, height: canvasHeight }, combined, evaluated);
                  if (exp.exposed) {
                    exposed = true;
                    exposureItems.push({ id: l.id, name: l.name, ...exp });
                  }
                }
                return { id: l.id, name: l.name, z: ownZ, hasZKey, isGroup: l.layerType === 'group', exposed };
              });
              const updateMp = (patch: Partial<NonNullable<CameraFrameMeta['multiplane']>>) => {
                if (!canEdit) return;
                onUpdateCameraMeta({ ...meta, multiplane: { ...mp, ...patch } });
              };
              return (
                <div className="space-y-1.5 rounded-lg border border-neutral-800 bg-neutral-900/50 p-2" data-testid="camera-multiplane-section">
                  <div className="flex items-center justify-between gap-1.5">
                    <button
                      type="button"
                      data-testid="camera-multiplane-toggle"
                      onClick={() => setMultiplaneOpen((v) => !v)}
                      className="flex items-center gap-1 text-[11px] font-medium text-neutral-200 hover:text-white"
                    >
                      <Layers className="h-3 w-3 text-emerald-400" />
                      <span>{t.animation.multiplaneTitle}</span>
                    </button>
                    <label className="flex items-center gap-1 text-[10px] text-neutral-400 cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={!canEdit}
                        data-testid="camera-multiplane-enable"
                        checked={mpEnabled}
                        onChange={(e) => updateMp({ enabled: e.target.checked })}
                        className="accent-emerald-400"
                      />
                      <span>{t.animation.multiplaneEnabled}</span>
                    </label>
                  </div>
                  {(multiplaneOpen || mpEnabled) && (
                    <div className="space-y-2 pt-1">
                      <MultiplaneSideView
                        layers={sideEntries}
                        focalLength={focalLength}
                        dofEnabled={Boolean(dof.enabled)}
                        focusDistance={effFocus}
                        focusRange={dof.focusRange ?? 100}
                        canEdit={canEdit && Boolean(onUpdateLayerDepth)}
                        onCommitLayerZ={(layerId, nextZ) => {
                          if (!mpEnabled) updateMp({ enabled: true });
                          onUpdateLayerDepth?.(layerId, nextZ, { keepVisualSize, asKeyframe: false });
                        }}
                        onCommitFocusDistance={(nextFocus) => {
                          updateMp({ dof: { ...dof, enabled: true, focusDistance: clampDepthZ(nextFocus) } });
                        }}
                        labels={{
                          camera: t.animation.multiplaneCameraLabel,
                          focus: t.animation.multiplaneFocusLabel,
                          neutral: 'Z=0',
                        }}
                      />

                      <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-neutral-300">
                        <label className="flex items-center gap-1 cursor-pointer">
                          <input
                            type="checkbox"
                            data-testid="multiplane-keep-size"
                            checked={keepVisualSize}
                            onChange={(e) => setKeepVisualSize(e.target.checked)}
                            className="accent-emerald-400"
                          />
                          <span>{t.animation.multiplaneKeepSize}</span>
                        </label>
                        <label className="flex items-center gap-1 cursor-pointer">
                          <input
                            type="checkbox"
                            disabled={!canEdit}
                            data-testid="multiplane-follow-3d"
                            checked={Boolean(mp.followShared3DCamera)}
                            onChange={(e) => updateMp({ followShared3DCamera: e.target.checked })}
                            className="accent-sky-400"
                          />
                          <span>{t.animation.multiplaneFollow3D}</span>
                        </label>
                      </div>

                      <label className="flex items-center gap-1.5 text-[10px] text-neutral-400">
                        <span className="w-16 shrink-0 truncate">{t.animation.multiplaneFocal}</span>
                        <input
                          type="range"
                          min={300}
                          max={3000}
                          step={50}
                          disabled={!canEdit}
                          value={focalLength}
                          onChange={(e) => updateMp({ focalLength: Number(e.target.value) })}
                          className="min-w-0 flex-1 accent-sky-400"
                        />
                        <span className="w-10 text-right font-mono text-neutral-200">{focalLength}</span>
                      </label>

                      {/* DOF blur controls */}
                      <div className="space-y-1 rounded-md border border-neutral-800/80 bg-neutral-950/60 p-1.5">
                        <div className="flex items-center justify-between text-[10px]">
                          <label className="flex items-center gap-1 text-neutral-300 cursor-pointer">
                            <input
                              type="checkbox"
                              disabled={!canEdit}
                              data-testid="multiplane-dof-enable"
                              checked={Boolean(dof.enabled)}
                              onChange={(e) => updateMp({ enabled: true, dof: { ...dof, enabled: e.target.checked } })}
                              className="accent-emerald-400"
                            />
                            <span>{t.animation.multiplaneDof}</span>
                          </label>
                          <label className="flex items-center gap-1 text-neutral-400 cursor-pointer">
                            <input
                              type="checkbox"
                              disabled={!canEdit}
                              checked={Boolean(mp.mobileLowResPreview)}
                              onChange={(e) => updateMp({ mobileLowResPreview: e.target.checked })}
                              className="accent-emerald-400"
                            />
                            <span>{t.animation.multiplaneLowRes}</span>
                          </label>
                        </div>
                        {dof.enabled && (
                          <div className="space-y-1">
                            <div className="flex items-center gap-1 text-[10px] text-neutral-400">
                              <span className="w-14 shrink-0 truncate">{t.animation.multiplaneFocusLabel}</span>
                              <input
                                type="range"
                                min={MIN_DEPTH_Z}
                                max={MAX_DEPTH_Z}
                                step={10}
                                disabled={!canEdit}
                                data-testid="multiplane-focus-slider"
                                value={Math.round(effFocus)}
                                onChange={(e) => updateMp({ dof: { ...dof, focusDistance: Number(e.target.value) } })}
                                className="min-w-0 flex-1 accent-emerald-400"
                              />
                              <span className="w-9 text-right font-mono text-neutral-200">{Math.round(effFocus)}</span>
                              <button
                                type="button"
                                disabled={!canEdit}
                                data-testid="multiplane-focus-key-btn"
                                title={t.animation.multiplaneFocusKey}
                                onClick={() => commitTransform({ focusDistance: effFocus })}
                                className={`rounded border p-0.5 transition ${
                                  typeof currentKf?.focusDistance === 'number'
                                    ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                                    : 'border-neutral-700 text-neutral-400 hover:text-white'
                                }`}
                              >
                                <Diamond className="h-2.5 w-2.5" />
                              </button>
                            </div>
                            <label className="flex items-center gap-1.5 text-[10px] text-neutral-400">
                              <span className="w-14 shrink-0 truncate">{t.animation.multiplaneBlurStrength}</span>
                              <input
                                type="range"
                                min={0}
                                max={10}
                                step={0.2}
                                disabled={!canEdit}
                                value={dof.blurStrength}
                                onChange={(e) => updateMp({ dof: { ...dof, blurStrength: Number(e.target.value) } })}
                                className="min-w-0 flex-1 accent-emerald-400"
                              />
                              <span className="w-9 text-right font-mono text-neutral-200">{dof.blurStrength.toFixed(1)}</span>
                            </label>
                            <label className="flex items-center gap-1.5 text-[10px] text-neutral-400">
                              <span className="w-14 shrink-0 truncate">{t.animation.multiplaneFocusRange}</span>
                              <input
                                type="range"
                                min={0}
                                max={800}
                                step={20}
                                disabled={!canEdit}
                                value={dof.focusRange ?? 100}
                                onChange={(e) => updateMp({ dof: { ...dof, focusRange: Number(e.target.value) } })}
                                className="min-w-0 flex-1 accent-emerald-400"
                              />
                              <span className="w-9 text-right font-mono text-neutral-200">{dof.focusRange ?? 100}</span>
                            </label>
                          </div>
                        )}
                      </div>

                      {/* Layer depth list */}
                      {onUpdateLayerDepth && eligible.length > 0 && (
                        <div className="max-h-28 space-y-1 overflow-y-auto pr-0.5">
                          {sideEntries.map((entry) => (
                            <div key={entry.id} className="flex items-center gap-1 text-[10px]">
                              <span className={`w-16 truncate ${entry.exposed ? 'text-amber-300' : 'text-neutral-300'}`} title={entry.name}>
                                {entry.name}
                              </span>
                              <input
                                type="range"
                                min={MIN_DEPTH_Z}
                                max={MAX_DEPTH_Z}
                                step={10}
                                disabled={!canEdit}
                                data-testid={`multiplane-layer-slider-${entry.id}`}
                                value={Math.round(entry.z)}
                                onChange={(e) => {
                                  if (!mpEnabled) updateMp({ enabled: true });
                                  onUpdateLayerDepth(entry.id, Number(e.target.value), { keepVisualSize, asKeyframe: false });
                                }}
                                className="min-w-0 flex-1 accent-indigo-400"
                              />
                              <span className="w-9 text-right font-mono text-neutral-200">{Math.round(entry.z)}</span>
                              <button
                                type="button"
                                disabled={!canEdit}
                                title={t.animation.multiplaneDepthKey}
                                onClick={() => onUpdateLayerDepth(entry.id, entry.z, { keepVisualSize: false, asKeyframe: true })}
                                className={`rounded border p-0.5 ${
                                  entry.hasZKey ? 'border-purple-400 bg-purple-500/20 text-purple-200' : 'border-neutral-700 text-neutral-400 hover:text-white'
                                }`}
                              >
                                <Diamond className="h-2.5 w-2.5" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Edge exposure warning */}
                      {exposureItems.length > 0 && (
                        <div
                          data-testid="multiplane-edge-warning"
                          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-[10px] leading-snug text-amber-200 space-y-0.5"
                        >
                          <div className="flex items-center gap-1 font-medium">
                            <AlertTriangle className="h-3 w-3 shrink-0" />
                            <span>{t.animation.multiplaneEdgeWarning}</span>
                          </div>
                          {exposureItems.slice(0, 3).map((item) => (
                            <div key={item.id} className="truncate text-amber-100/85">
                              {item.name}: L+{item.padLeft} R+{item.padRight} T+{item.padTop} B+{item.padBottom} px
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}

            <div className="flex items-center justify-between gap-1.5 pt-0.5">
              <button
                type="button"
                disabled={!canEdit}
                data-testid="camera-reset-btn"
                onClick={() => commitTransform({ x: 0, y: 0, scale: 1, rotationDeg: 0 })}
                className={chip(false)}
              >
                <RotateCcw className="h-3 w-3" />
                <span>{t.animation.cameraReset}</span>
              </button>
              <button
                type="button"
                disabled={!canEdit}
                data-testid="camera-remove-btn"
                onClick={onDeleteCamera}
                className="inline-flex items-center gap-1 rounded-lg border border-red-500/40 bg-red-500/10 px-2 py-1 text-[11px] font-medium text-red-300 transition hover:bg-red-500/20 disabled:opacity-40"
              >
                <Trash2 className="h-3 w-3" />
                <span>{t.animation.cameraRemove}</span>
              </button>
            </div>
          </>
        )}
      </div>
    </ToolWindow>
  );
};

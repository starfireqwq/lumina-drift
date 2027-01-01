import React, { useState, useSyncExternalStore } from 'react';
import {
  DEFAULT_STABILIZER_V3,
  GRADIENT_TIP_PRESETS,
  normalizeBrushEngineV3,
  normalizeStabilizerMode,
  normalizeStrokeEndingStyle,
  type BrushEngineV3Config,
  type GradientTipPresetId,
  type LocalFilterBrushKindV3,
  type PaintOpModeV3,
  type ParametricTipShapeV3,
  type SensorCombineModeV3,
  type SensorSourceV3,
  type SensorTargetV3,
  type StabilizerConfigV3,
  type StabilizerMode,
  type StrokeEndingStyle,
  type TangentNormalProfileV3,
} from '@atelier/shared';
import type { BrushProperties } from '../engine/BrushRenderer';
import { useScene3D, useSelected3DObjectId } from './reference3d/scene3dHooks';
import { dispatchBindNormalLayerTo3D, normalPreviewStore } from '../engine/normalPreviewStore';
import { LightSphereControl } from './reference3d/LightSphereControl';
import {
  getGlobalStrokeEndingStyle,
  getMouseLiveTaper,
  getTouchLiveTaper,
  setGlobalStrokeEndingStyle,
  setMouseLiveTaper,
  setTouchLiveTaper,
  subscribeBrushPipelineV3Prefs,
} from '../engine/inputPreferences';
import {
  getBrushExperienceState,
  setBrushCursorShowTilt,
  setBrushCursorStyle,
  setLargeBrushGuard,
  subscribeBrushExperience,
  type BrushCursorStyle,
} from '../engine/brushExperiencePrefs';
import { useI18n } from '../context/I18nContext';
import { AtelierSwitch } from './AtelierSwitch';

interface BrushEngineV3ControlsProps {
  brushProps: BrushProperties;
  onChange: (patch: Partial<BrushProperties>) => void;
}

const SliderRow: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  testId?: string;
  onChange: (v: number) => void;
}> = ({ label, value, min, max, step = 0.01, unit = '%', testId, onChange }) => {
  const display = unit === '%' ? `${Math.round(value * 100)}%` : `${Math.round(value * 100) / 100}${unit}`;
  return (
    <div className="space-y-0.5">
      <div className="flex items-center justify-between gap-2 text-[10px] text-neutral-300">
        <span className="min-w-0 truncate">{label}</span>
        <span className="shrink-0 font-mono text-neutral-400">{display}</span>
      </div>
      <input
        type="range"
        data-testid={testId}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-indigo-500 h-1 bg-neutral-700 rounded-lg cursor-pointer"
      />
    </div>
  );
};

const Chip: React.FC<{
  active: boolean;
  label: string;
  testId?: string;
  onClick: () => void;
}> = ({ active, label, testId, onClick }) => (
  <button
    type="button"
    data-testid={testId}
    onClick={onClick}
    className={`px-2 py-1 rounded text-[10px] font-medium border transition-colors ${
      active
        ? 'bg-indigo-600 text-white border-indigo-400'
        : 'bg-neutral-900/70 text-neutral-300 border-neutral-700 hover:bg-neutral-800'
    }`}
  >
    {label}
  </button>
);

const SENSOR_SOURCES: readonly SensorSourceV3[] = [
  'pressure', 'tilt', 'velocity', 'distance', 'fade', 'random', 'angle',
  'twist', 'tiltDirection', 'time', 'strokeRandom',
] as const;

const SENSOR_TARGETS: readonly SensorTargetV3[] = [
  'size', 'opacity', 'flow', 'rotation', 'scatter', 'spacing', 'smudge', 'hue', 'roundness',
] as const;

export const BrushEngineV3Controls: React.FC<BrushEngineV3ControlsProps> = React.memo(({ brushProps: p, onChange }) => {
  const { t } = useI18n();
  const bv3 = t.brushV3;
  const bm5 = t.brushM5;
  const bm9 = t.brushM9;
  const targetId = useSelected3DObjectId();
  const normalTarget = useScene3D().objects.find(o => o.id === targetId);
  const normalPreview = useSyncExternalStore(normalPreviewStore.subscribe, normalPreviewStore.get, normalPreviewStore.get);
  const brushExp = useSyncExternalStore(subscribeBrushExperience, getBrushExperienceState, getBrushExperienceState);
  const [deviceTab, setDeviceTab] = useState<'mouse' | 'touch'>('mouse');
  const [sensorTarget, setSensorTarget] = useState<SensorTargetV3>('size');
  const [showSensorMatrix, setShowSensorMatrix] = useState(false);

  // Reactive subscription to device live-taper preferences
  const prefTick = useSyncExternalStore(
    subscribeBrushPipelineV3Prefs,
    () => `${getGlobalStrokeEndingStyle()}|${JSON.stringify(getMouseLiveTaper())}|${JSON.stringify(getTouchLiveTaper())}`,
    () => '',
  );
  void prefTick;
  const mouseTaper = getMouseLiveTaper();
  const touchTaper = getTouchLiveTaper();
  const activeDeviceTaper = deviceTab === 'mouse' ? mouseTaper : touchTaper;
  const patchDeviceTaper = (patch: Partial<typeof mouseTaper>) =>
    deviceTab === 'mouse' ? setMouseLiveTaper(patch) : setTouchLiveTaper(patch);

  const endingStyle: StrokeEndingStyle = normalizeStrokeEndingStyle(
    p.strokeEndingStyle ?? getGlobalStrokeEndingStyle(),
    'natural',
  );
  const stabMode: StabilizerMode = normalizeStabilizerMode(
    p.stabilizerMode ?? 'weighted',
    'weighted',
  );
  const stabCfg: Required<StabilizerConfigV3> = {
    ...DEFAULT_STABILIZER_V3,
    ...p.stabilizerConfig,
    mode: stabMode,
  };
  const v3 = normalizeBrushEngineV3(p.engineV3);

  const patchStab = (patch: Partial<StabilizerConfigV3>) => {
    const nextMode = patch.mode ?? stabMode;
    onChange({
      stabilizerMode: nextMode,
      stabilizerSpeedAdaptive: nextMode === 'weighted',
      stabilizerConfig: { ...stabCfg, ...patch, mode: nextMode },
    });
  };

  const patchV3 = (patch: Partial<BrushEngineV3Config>) => {
    onChange({
      engineV3: {
        ...p.engineV3,
        mode: patch.mode ?? v3.mode,
        ...patch,
      },
    });
  };

  const section = 'space-y-1.5 rounded-lg border border-neutral-800 bg-neutral-900/60 p-2';
  const head = 'text-[11px] font-semibold text-neutral-200';

  const endingOptions: Array<{ id: StrokeEndingStyle; label: string }> = [
    { id: 'natural', label: bv3.endingNatural },
    { id: 'crisp', label: bv3.endingCrisp },
    { id: 'soft', label: bv3.endingSoft },
    { id: 'off', label: bv3.endingOff },
  ];

  const stabOptions: Array<{ id: StabilizerMode; label: string }> = [
    { id: 'light', label: bv3.stabLight },
    { id: 'weighted', label: bv3.stabWeighted },
    { id: 'pulled_string', label: bv3.stabPulledString },
    { id: 'streamline', label: bv3.stabStreamline },
  ];

  const paintOpOptions: Array<{ id: PaintOpModeV3; label: string }> = [
    { id: 'standard', label: bv3.opStandard },
    { id: 'color_smudge', label: bv3.opColorSmudge },
    { id: 'bristle', label: bv3.opBristle },
    { id: 'impasto', label: bv3.opImpasto },
    { id: 'sketch', label: bv3.opSketch },
    { id: 'hatching', label: bv3.opHatching },
    { id: 'silhouette', label: bv3.opSilhouette },
    { id: 'ribbon', label: bv3.opRibbon },
    { id: 'particle', label: bv3.opParticle },
    { id: 'tangent_normal', label: bm9.opTangentNormal },
    { id: 'clone', label: bv3.opClone },
    { id: 'filter', label: bv3.opFilter },
  ];

  const shapeOptions: Array<{ id: ParametricTipShapeV3; label: string }> = [
    { id: 'circle', label: bv3.shapeCircle },
    { id: 'square', label: bv3.shapeSquare },
    { id: 'diamond', label: bv3.shapeDiamond },
    { id: 'star', label: bv3.shapeStar },
    { id: 'polygon', label: bv3.shapePolygon },
    { id: 'slit', label: bv3.shapeSlit },
  ];

  const filterOptions: Array<{ id: LocalFilterBrushKindV3; label: string }> = [
    { id: 'blur', label: bv3.filterBlur },
    { id: 'sharpen', label: bv3.filterSharpen },
    { id: 'dodge', label: bv3.filterDodge },
    { id: 'burn', label: bv3.filterBurn },
    { id: 'saturate', label: bv3.filterSaturate },
    { id: 'desaturate', label: bv3.filterDesaturate },
  ];

  const sourceLabels: Record<SensorSourceV3, string> = {
    pressure: bv3.srcPressure,
    tilt: bv3.srcTilt,
    velocity: bv3.srcVelocity,
    distance: bv3.srcDistance,
    fade: bv3.srcFade,
    random: bv3.srcRandom,
    angle: bv3.srcAngle,
    twist: bv3.srcTwist,
    tiltDirection: bv3.srcTiltDirection,
    time: bv3.srcTime,
    strokeRandom: bv3.srcStrokeRandom,
  };

  const targetLabels: Record<SensorTargetV3, string> = {
    size: bv3.tgtSize,
    opacity: bv3.tgtOpacity,
    flow: bv3.tgtFlow,
    rotation: bv3.tgtRotation,
    scatter: bv3.tgtScatter,
    roundness: bv3.tgtRoundness,
    spacing: bv3.tgtSpacing,
    smudge: bv3.tgtSmudge,
    hue: bv3.tgtHue,
  };

  const currentMatrixChannel = v3.sensorMatrix[sensorTarget] ?? {
    combine: 'multiply' as SensorCombineModeV3,
    minFloor: 0,
    bindings: [],
  };

  const updateSensorBinding = (source: SensorSourceV3, patch: Partial<{ enabled: boolean; strength: number; invert: boolean }>) => {
    const existing = currentMatrixChannel.bindings.find((b) => b.source === source);
    const nextBindings = existing
      ? currentMatrixChannel.bindings.map((b) => (b.source === source ? { ...b, ...patch } : b))
      : [...currentMatrixChannel.bindings, { source, enabled: true, strength: 0.75, ...patch }];
    patchV3({
      sensorMatrix: {
        ...v3.sensorMatrix,
        [sensorTarget]: { ...currentMatrixChannel, bindings: nextBindings },
      },
    });
  };

  return (
    <div className="space-y-2" data-testid="brush-engine-v3-controls">
      {/* 1. 4-Mode Brush Stabilizer */}
      <div className={section} data-testid="brush-v3-stabilizer-section">
        <div className={head}>{bv3.stabilizerTitle}</div>
        <div className="grid grid-cols-2 gap-1">
          {stabOptions.map((opt) => (
            <Chip
              key={opt.id}
              testId={`brush-stab-mode-${opt.id}`}
              active={stabMode === opt.id}
              label={opt.label}
              onClick={() => patchStab({ mode: opt.id })}
            />
          ))}
        </div>

        {stabMode === 'pulled_string' && (
          <div className="space-y-1.5 pt-1 border-t border-neutral-800/80" data-testid="brush-stab-rope-options">
            <SliderRow
              label={bv3.ropeRadius}
              testId="brush-stab-rope-radius"
              value={stabCfg.ropeRadiusPx}
              min={0}
              max={120}
              step={1}
              unit="px"
              onChange={(ropeRadiusPx) => patchStab({ ropeRadiusPx })}
            />
            <div className="flex items-center justify-between gap-2 text-[10px] text-neutral-300">
              <span>{bv3.zoomCompensation}</span>
              <AtelierSwitch
                testId="brush-stab-zoom-comp"
                checked={stabCfg.zoomCompensation}
                label={bv3.zoomCompensation}
                onChange={(zoomCompensation) => patchStab({ zoomCompensation })}
              />
            </div>
            <div className="flex items-center justify-between gap-2 text-[10px] text-neutral-300">
              <span>{bv3.finishLine}</span>
              <AtelierSwitch
                testId="brush-stab-finish-line"
                checked={stabCfg.finishLine}
                label={bv3.finishLine}
                onChange={(finishLine) => patchStab({ finishLine })}
              />
            </div>
          </div>
        )}

        {(stabMode === 'light' || stabMode === 'weighted') && (
          <div className="space-y-1.5 pt-1 border-t border-neutral-800/80" data-testid="brush-stab-pressure-options">
            <div className="flex items-center justify-between gap-2 text-[10px] text-neutral-300">
              <span>{bv3.customPressure}</span>
              <AtelierSwitch
                testId="brush-stab-custom-pressure"
                checked={stabCfg.customPressure}
                label={bv3.customPressure}
                onChange={(customPressure) => patchStab({ customPressure })}
              />
            </div>
            {stabCfg.customPressure && (
              <SliderRow
                label={bv3.pressureSmooth}
                testId="brush-stab-pressure-smooth"
                value={stabCfg.pressureSmoothing}
                min={0}
                max={1}
                step={0.05}
                onChange={(pressureSmoothing) => patchStab({ pressureSmoothing })}
              />
            )}
          </div>
        )}

        {stabMode === 'streamline' && (
          <div className="space-y-1.5 pt-1 border-t border-neutral-800/80" data-testid="brush-stab-streamline-options">
            <div className="flex items-center justify-between gap-2 text-[10px] text-neutral-300">
              <span>{bv3.cornerRelease}</span>
              <AtelierSwitch
                testId="brush-stab-corner-release"
                checked={stabCfg.cornerRelease}
                label={bv3.cornerRelease}
                onChange={(cornerRelease) => patchStab({ cornerRelease })}
              />
            </div>
            {stabCfg.cornerRelease && (
              <SliderRow
                label={bv3.cornerAngle}
                value={stabCfg.cornerAngleDeg}
                min={25}
                max={120}
                step={1}
                unit="°"
                onChange={(cornerAngleDeg) => patchStab({ cornerAngleDeg })}
              />
            )}
            <SliderRow
              label={bv3.pressureSmooth}
              value={stabCfg.pressureSmoothing}
              min={0}
              max={1}
              step={0.05}
              onChange={(pressureSmoothing) => patchStab({ pressureSmoothing })}
            />
            <SliderRow
              label={bv3.tiltSmooth}
              value={stabCfg.tiltSmoothing}
              min={0}
              max={1}
              step={0.05}
              onChange={(tiltSmoothing) => patchStab({ tiltSmoothing })}
            />
          </div>
        )}
      </div>

      {/* 1b. Dynamic Spring-Mass Trajectory & Cursor / Large-Brush Guard (M5) */}
      <div className={section} data-testid="brush-m5-spring-section">
        <div className="flex items-center justify-between gap-2">
          <span className={head}>{bm5.springTitle}</span>
          <AtelierSwitch
            testId="brush-spring-enabled"
            checked={v3.dynamicSpring.enabled}
            label={bm5.springTitle}
            onChange={(enabled) => patchV3({ dynamicSpring: { ...v3.dynamicSpring, enabled } })}
          />
        </div>
        <p className="text-[10px] text-neutral-400">{bm5.springDesc}</p>
        {v3.dynamicSpring.enabled && (
          <div className="space-y-1.5 pt-1 border-t border-neutral-800/80">
            <SliderRow
              label={bm5.springMass}
              testId="brush-spring-mass"
              value={v3.dynamicSpring.mass}
              min={0.05}
              max={1}
              step={0.01}
              onChange={(mass) => patchV3({ dynamicSpring: { ...v3.dynamicSpring, mass } })}
            />
            <SliderRow
              label={bm5.springDrag}
              testId="brush-spring-drag"
              value={v3.dynamicSpring.drag}
              min={0.15}
              max={0.98}
              step={0.01}
              onChange={(drag) => patchV3({ dynamicSpring: { ...v3.dynamicSpring, drag } })}
            />
          </div>
        )}
        <div className="pt-1.5 border-t border-neutral-800/80 space-y-1.5" data-testid="brush-m5-cursor-prefs">
          <div className={head}>{bm5.cursorTitle}</div>
          <div className="grid grid-cols-2 gap-1">
            {([
              ['outline', bm5.cursorOutline],
              ['circle', bm5.cursorCircle],
              ['crosshair', bm5.cursorCrosshair],
              ['dot', bm5.cursorDot],
            ] as Array<[BrushCursorStyle, string]>).map(([styleId, label]) => (
              <Chip
                key={styleId}
                testId={`brush-cursor-style-${styleId}`}
                active={brushExp.cursorStyle === styleId}
                label={label}
                onClick={() => setBrushCursorStyle(styleId)}
              />
            ))}
          </div>
          <div className="flex items-center justify-between gap-2 text-[10px] text-neutral-300">
            <span>{bm5.cursorShowTilt}</span>
            <AtelierSwitch
              testId="brush-cursor-tilt-toggle"
              checked={brushExp.cursorShowTilt}
              label={bm5.cursorShowTilt}
              onChange={setBrushCursorShowTilt}
            />
          </div>
          <div className="flex items-center justify-between gap-2 text-[10px] text-neutral-300">
            <span>{bm5.largeBrushGuard}</span>
            <AtelierSwitch
              testId="brush-large-guard-toggle"
              checked={brushExp.largeBrushGuard}
              label={bm5.largeBrushGuard}
              onChange={setLargeBrushGuard}
            />
          </div>
        </div>
      </div>

      {/* 2. Smooth Taper Curve & Mouse / Touch Live Ending */}
      {!p.isEraser && (
        <div className={section} data-testid="brush-v3-ending-section">
          <div className={head}>{bv3.endingTitle}</div>
          <div className="text-[10px] text-neutral-400">{bv3.endingStyle}</div>
          <div className="grid grid-cols-2 gap-1">
            {endingOptions.map((opt) => (
              <Chip
                key={opt.id}
                testId={`brush-ending-style-${opt.id}`}
                active={endingStyle === opt.id}
                label={opt.label}
                onClick={() => {
                  setGlobalStrokeEndingStyle(opt.id);
                  onChange({ strokeEndingStyle: opt.id });
                }}
              />
            ))}
          </div>

          <div className="pt-1 border-t border-neutral-800/80 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-medium text-neutral-300">{bv3.deviceTaperTitle}</span>
              <div className="flex gap-1">
                <Chip
                  testId="device-taper-tab-mouse"
                  active={deviceTab === 'mouse'}
                  label={bv3.deviceMouse}
                  onClick={() => setDeviceTab('mouse')}
                />
                <Chip
                  testId="device-taper-tab-touch"
                  active={deviceTab === 'touch'}
                  label={bv3.deviceTouch}
                  onClick={() => setDeviceTab('touch')}
                />
              </div>
            </div>
            <div className="flex items-center justify-between gap-2 text-[10px] text-neutral-300">
              <span>{bv3.deviceTaperEnabled}</span>
              <AtelierSwitch
                testId="device-taper-enabled"
                checked={activeDeviceTaper.enabled}
                label={bv3.deviceTaperEnabled}
                onChange={(enabled) => patchDeviceTaper({ enabled })}
              />
            </div>
            {activeDeviceTaper.enabled && (
              <div className="space-y-1.5">
                <SliderRow
                  label={bv3.startLength}
                  value={activeDeviceTaper.startLengthPx}
                  min={0}
                  max={160}
                  step={1}
                  unit="px"
                  onChange={(startLengthPx) => patchDeviceTaper({ startLengthPx })}
                />
                <SliderRow
                  label={bv3.endLength}
                  value={activeDeviceTaper.endLengthPx}
                  min={0}
                  max={220}
                  step={1}
                  unit="px"
                  onChange={(endLengthPx) => patchDeviceTaper({ endLengthPx })}
                />
                <SliderRow
                  label={bv3.minTipRatio}
                  value={activeDeviceTaper.minSizeRatio}
                  min={0.02}
                  max={0.6}
                  step={0.01}
                  onChange={(minSizeRatio) => patchDeviceTaper({ minSizeRatio })}
                />
                <SliderRow
                  label={bv3.liveVelocityTaper}
                  value={activeDeviceTaper.liveVelocityTaper}
                  min={0}
                  max={1}
                  step={0.05}
                  onChange={(liveVelocityTaper) => patchDeviceTaper({ liveVelocityTaper })}
                />
              </div>
            )}
          </div>
        </div>
      )}

      {/* 3. 9 Advanced PaintOp Engines */}
      {!p.isEraser && (
        <div className={section} data-testid="brush-v3-paintop-section">
          <div className={head}>{bv3.paintOpTitle}</div>
          <div className="grid grid-cols-3 gap-1">
            {paintOpOptions.map((opt) => (
              <Chip
                key={opt.id}
                testId={`brush-paintop-${opt.id}`}
                active={v3.mode === opt.id}
                label={opt.label}
                onClick={() => patchV3({ mode: opt.id })}
              />
            ))}
          </div>

          {v3.mode === 'color_smudge' && (
            <div className="space-y-1.5 pt-1 border-t border-neutral-800/80">
              <div className="flex gap-1">
                <Chip
                  active={v3.colorSmudge.mode === 'smearing'}
                  label={bv3.smudgeSmearing}
                  onClick={() => patchV3({ colorSmudge: { ...v3.colorSmudge, mode: 'smearing' } })}
                />
                <Chip
                  active={v3.colorSmudge.mode === 'dulling'}
                  label={bv3.smudgeDulling}
                  onClick={() => patchV3({ colorSmudge: { ...v3.colorSmudge, mode: 'dulling' } })}
                />
              </div>
              <SliderRow label={bv3.smudgeRate} value={v3.colorSmudge.smudgeRate} min={0} max={1}
                onChange={(smudgeRate) => patchV3({ colorSmudge: { ...v3.colorSmudge, smudgeRate } })} />
              <SliderRow label={bv3.smudgeRadius} value={v3.colorSmudge.smudgeRadius} min={0.25} max={2.5} step={0.05} unit="x"
                onChange={(smudgeRadius) => patchV3({ colorSmudge: { ...v3.colorSmudge, smudgeRadius } })} />
              <SliderRow label={bv3.smudgeLength} value={v3.colorSmudge.smudgeLength} min={0} max={1}
                onChange={(smudgeLength) => patchV3({ colorSmudge: { ...v3.colorSmudge, smudgeLength } })} />
              <SliderRow label={bv3.colorRate} value={v3.colorSmudge.colorRate} min={0} max={1}
                onChange={(colorRate) => patchV3({ colorSmudge: { ...v3.colorSmudge, colorRate } })} />
            </div>
          )}

          {v3.mode === 'bristle' && (
            <div className="space-y-1.5 pt-1 border-t border-neutral-800/80">
              <SliderRow label={bv3.bristleCount} value={v3.bristle.bristleCount} min={4} max={32} step={1} unit=""
                onChange={(bristleCount) => patchV3({ bristle: { ...v3.bristle, bristleCount } })} />
              <SliderRow label={bv3.bristleStiffness} value={v3.bristle.stiffness} min={0} max={1}
                onChange={(stiffness) => patchV3({ bristle: { ...v3.bristle, stiffness } })} />
              <SliderRow label={bv3.bristleSpread} value={v3.bristle.spread} min={0.2} max={2} step={0.05} unit="x"
                onChange={(spread) => patchV3({ bristle: { ...v3.bristle, spread } })} />
              <SliderRow label={bv3.bristleDepletion} value={v3.bristle.inkDepletion} min={0} max={1}
                onChange={(inkDepletion) => patchV3({ bristle: { ...v3.bristle, inkDepletion } })} />
              <SliderRow label={bv3.bristleRandom} value={v3.bristle.randomness} min={0} max={1}
                onChange={(randomness) => patchV3({ bristle: { ...v3.bristle, randomness } })} />
            </div>
          )}

          {v3.mode === 'sketch' && (
            <div className="space-y-1.5 pt-1 border-t border-neutral-800/80">
              <SliderRow label={bv3.connectRadius} value={v3.sketchHatch.connectRadius} min={8} max={120} step={1} unit="px"
                onChange={(connectRadius) => patchV3({ sketchHatch: { ...v3.sketchHatch, connectRadius } })} />
              <SliderRow label={bv3.lineDensity} value={v3.sketchHatch.lineDensity} min={0.05} max={1}
                onChange={(lineDensity) => patchV3({ sketchHatch: { ...v3.sketchHatch, lineDensity } })} />
              <SliderRow label={bv3.lineWeight} value={v3.sketchHatch.lineWeight} min={0.04} max={0.5}
                onChange={(lineWeight) => patchV3({ sketchHatch: { ...v3.sketchHatch, lineWeight } })} />
            </div>
          )}

          {v3.mode === 'hatching' && (
            <div className="space-y-1.5 pt-1 border-t border-neutral-800/80">
              <SliderRow label={bv3.hatchAngle} value={v3.sketchHatch.hatchAngle} min={-90} max={90} step={1} unit="°"
                onChange={(hatchAngle) => patchV3({ sketchHatch: { ...v3.sketchHatch, hatchAngle } })} />
              <SliderRow label={bv3.hatchSpacing} value={v3.sketchHatch.hatchSpacing} min={3} max={40} step={1} unit="px"
                onChange={(hatchSpacing) => patchV3({ sketchHatch: { ...v3.sketchHatch, hatchSpacing } })} />
              <div className="flex items-center justify-between gap-2 text-[10px] text-neutral-300">
                <span>{bv3.hatchLayers}</span>
                <div className="flex gap-1">
                  {([1, 2, 3] as const).map((n) => (
                    <Chip
                      key={n}
                      active={v3.sketchHatch.crossHatchLayers === n}
                      label={`${n}×`}
                      onClick={() => patchV3({ sketchHatch: { ...v3.sketchHatch, crossHatchLayers: n } })}
                    />
                  ))}
                </div>
              </div>
            </div>
          )}

          {v3.mode === 'clone' && (
            <div className="space-y-1.5 pt-1 border-t border-neutral-800/80">
              <SliderRow label={bv3.cloneOffsetX} value={v3.cloneFilter.sourceOffsetX} min={-400} max={400} step={2} unit="px"
                onChange={(sourceOffsetX) => patchV3({ cloneFilter: { ...v3.cloneFilter, sourceOffsetX } })} />
              <SliderRow label={bv3.cloneOffsetY} value={v3.cloneFilter.sourceOffsetY} min={-400} max={400} step={2} unit="px"
                onChange={(sourceOffsetY) => patchV3({ cloneFilter: { ...v3.cloneFilter, sourceOffsetY } })} />
              <div className="flex items-center justify-between gap-2 text-[10px] text-neutral-300">
                <span>{bv3.cloneAligned}</span>
                <AtelierSwitch
                  checked={v3.cloneFilter.aligned}
                  label={bv3.cloneAligned}
                  onChange={(aligned) => patchV3({ cloneFilter: { ...v3.cloneFilter, aligned } })}
                />
              </div>
            </div>
          )}

          {v3.mode === 'filter' && (
            <div className="space-y-1.5 pt-1 border-t border-neutral-800/80">
              <div className="text-[10px] text-neutral-400">{bv3.filterKind}</div>
              <div className="grid grid-cols-3 gap-1">
                {filterOptions.map((f) => (
                  <Chip
                    key={f.id}
                    active={v3.cloneFilter.filterKind === f.id}
                    label={f.label}
                    onClick={() => patchV3({ cloneFilter: { ...v3.cloneFilter, filterKind: f.id } })}
                  />
                ))}
              </div>
              <SliderRow label={bv3.filterStrength} value={v3.cloneFilter.filterStrength} min={0.05} max={1}
                onChange={(filterStrength) => patchV3({ cloneFilter: { ...v3.cloneFilter, filterStrength } })} />
            </div>
          )}

          {v3.mode === 'silhouette' && (
            <div className="space-y-1.5 pt-1 border-t border-neutral-800/80">
              <SliderRow label={bv3.silhouetteOpacity} value={v3.silhouette.fillOpacity} min={0.1} max={1}
                onChange={(fillOpacity) => patchV3({ silhouette: { ...v3.silhouette, fillOpacity } })} />
              <SliderRow label={bv3.silhouetteOutline} value={v3.silhouette.outlineWidth} min={0} max={8} step={0.5} unit="px"
                onChange={(outlineWidth) => patchV3({ silhouette: { ...v3.silhouette, outlineWidth } })} />
            </div>
          )}

          {v3.mode === 'impasto' && (
            <div className="space-y-1.5 pt-1 border-t border-neutral-800/80">
              <SliderRow label={bv3.impastoDepth} value={v3.impasto.depth} min={0.1} max={1}
                onChange={(depth) => patchV3({ impasto: { ...v3.impasto, depth } })} />
              <SliderRow label={bv3.impastoLightAngle} value={v3.impasto.lightAngle} min={0} max={360} step={5} unit="°"
                onChange={(lightAngle) => patchV3({ impasto: { ...v3.impasto, lightAngle } })} />
              <SliderRow label={bv3.impastoSpecular} value={v3.impasto.specular} min={0} max={1}
                onChange={(specular) => patchV3({ impasto: { ...v3.impasto, specular } })} />
              <SliderRow label={bv3.impastoShadow} value={v3.impasto.shadow} min={0} max={1}
                onChange={(shadow) => patchV3({ impasto: { ...v3.impasto, shadow } })} />
              <SliderRow label={bv3.impastoRidge} value={v3.impasto.ridge} min={0} max={1}
                onChange={(ridge) => patchV3({ impasto: { ...v3.impasto, ridge } })} />
            </div>
          )}

          {v3.mode === 'ribbon' && (
            <div className="space-y-1.5 pt-1 border-t border-neutral-800/80">
              <SliderRow label={bv3.ribbonStrands} value={v3.ribbonParticle.strandCount} min={2} max={10} step={1} unit=""
                onChange={(strandCount) => patchV3({ ribbonParticle: { ...v3.ribbonParticle, strandCount } })} />
              <SliderRow label={bv3.ribbonWidth} value={v3.ribbonParticle.ribbonWidth} min={0.4} max={3} step={0.1} unit="x"
                onChange={(ribbonWidth) => patchV3({ ribbonParticle: { ...v3.ribbonParticle, ribbonWidth } })} />
              <SliderRow label={bv3.ribbonTwist} value={v3.ribbonParticle.twist} min={0} max={2} step={0.05} unit=""
                onChange={(twist) => patchV3({ ribbonParticle: { ...v3.ribbonParticle, twist } })} />
              <SliderRow label={bv3.ribbonWave} value={v3.ribbonParticle.waveAmp} min={0} max={1}
                onChange={(waveAmp) => patchV3({ ribbonParticle: { ...v3.ribbonParticle, waveAmp } })} />
            </div>
          )}

          {v3.mode === 'particle' && (
            <div className="space-y-1.5 pt-1 border-t border-neutral-800/80">
              <SliderRow label={bv3.particleCount} value={v3.ribbonParticle.particleCount} min={1} max={24} step={1} unit=""
                onChange={(particleCount) => patchV3({ ribbonParticle: { ...v3.ribbonParticle, particleCount } })} />
              <SliderRow label={bv3.particleSpread} value={v3.ribbonParticle.particleSpread} min={0.2} max={4} step={0.1} unit="x"
                onChange={(particleSpread) => patchV3({ ribbonParticle: { ...v3.ribbonParticle, particleSpread } })} />
              <SliderRow label={bv3.particleDrift} value={v3.ribbonParticle.particleDrift} min={0} max={1}
                onChange={(particleDrift) => patchV3({ ribbonParticle: { ...v3.ribbonParticle, particleDrift } })} />
              <SliderRow label={bv3.particleJitter} value={v3.ribbonParticle.particleSizeJitter} min={0} max={1}
                onChange={(particleSizeJitter) => patchV3({ ribbonParticle: { ...v3.ribbonParticle, particleSizeJitter } })} />
            </div>
          )}

          {v3.mode === 'tangent_normal' && (
            <div className="space-y-2 pt-1.5 border-t border-neutral-800/80" data-testid="brush-v3-tangent-normal-section">
              <div className="grid grid-cols-2 gap-1">
                {([
                  ['dome', bm9.normalProfileDome],
                  ['ridge', bm9.normalProfileRidge],
                  ['bevel', bm9.normalProfileBevel],
                  ['tilt_follow', bm9.normalProfileTilt],
                ] as readonly [TangentNormalProfileV3, string][]).map(([pid, plabel]) => (
                  <Chip
                    key={pid}
                    testId={`normal-profile-${pid}`}
                    active={v3.tangentNormal.profile === pid}
                    label={plabel}
                    onClick={() => patchV3({ tangentNormal: { ...v3.tangentNormal, profile: pid } })}
                  />
                ))}
              </div>
              <SliderRow label={bm9.normalStrength} value={v3.tangentNormal.strength} min={0.1} max={2.0} step={0.05} unit="x"
                onChange={(strength) => patchV3({ tangentNormal: { ...v3.tangentNormal, strength } })} />
              <SliderRow label={bm9.normalTiltInfluence} value={v3.tangentNormal.tiltInfluence} min={0} max={1}
                onChange={(tiltInfluence) => patchV3({ tangentNormal: { ...v3.tangentNormal, tiltInfluence } })} />
              <SliderRow label={bm9.normalTangentFollow} value={v3.tangentNormal.tangentFollow} min={0} max={1}
                onChange={(tangentFollow) => patchV3({ tangentNormal: { ...v3.tangentNormal, tangentFollow } })} />
              <SliderRow label={bm9.normalHardness} value={v3.tangentNormal.hardness} min={0.05} max={1}
                onChange={(hardness) => patchV3({ tangentNormal: { ...v3.tangentNormal, hardness } })} />
              <label className="flex items-center justify-between text-[10px] text-neutral-300">
                <span>{bm9.normalInvertY}</span>
                <input
                  type="checkbox"
                  data-testid="normal-invert-y"
                  checked={v3.tangentNormal.invertY}
                  onChange={(e) => {
                    const invertY = e.target.checked;
                    patchV3({ tangentNormal: { ...v3.tangentNormal, invertY } });
                    normalPreviewStore.patch({ invertY });
                  }}
                />
              </label>

              {/* Live 2.5D Interactive Light Sphere Preview */}
              <div className="rounded-lg border border-neutral-800 bg-neutral-950/60 p-2 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold text-indigo-300">{bm9.normalPreview25D}</span>
                  <AtelierSwitch
                    testId="normal-25d-preview-toggle"
                    checked={normalPreview.enabled}
                    label={bm9.normalPreview25D}
                    onChange={(enabled) => normalPreviewStore.patch({ enabled, invertY: v3.tangentNormal.invertY })}
                  />
                </div>
                <div className="flex items-center gap-2">
                  <LightSphereControl
                    size={84}
                    light={normalPreview.light}
                    onChangeDirection={(azimuth, elevation) => {
                      normalPreviewStore.setLightDirection(azimuth, elevation);
                      if (!normalPreview.enabled) normalPreviewStore.patch({ enabled: true });
                    }}
                  />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="text-[10px] text-neutral-400">
                      {bm9.lightDirectionHint} ({normalPreview.light.azimuth}° / {normalPreview.light.elevation}°)
                    </div>
                    <SliderRow
                      label={bm9.normalSpecular}
                      value={normalPreview.specular}
                      min={0}
                      max={1}
                      onChange={(specular) => normalPreviewStore.patch({ specular })}
                    />
                    <button
                      type="button"
                      data-testid="normal-bind-3d-btn" disabled={!normalTarget}
                      onClick={() => dispatchBindNormalLayerTo3D()}
                      className="w-full rounded bg-indigo-600/90 px-2 py-1 text-[10px] font-medium text-white hover:bg-indigo-500"
                    >
                      {normalTarget ? bm9.bindTo3DNormalBtn + ' · ' + normalTarget.name : t.materialBrush.pickObjectFirst}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* M9.2 Gradient-Map Dynamic Brush Tip */}
          <div className="pt-1.5 border-t border-neutral-800/80 space-y-1.5" data-testid="brush-v3-gradient-tip-section">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold text-neutral-200">{bm9.gradientTipTitle}</span>
              <AtelierSwitch
                testId="brush-v3-gradient-tip-toggle"
                checked={v3.gradientMapTip.enabled}
                label={bm9.gradientTipTitle}
                onChange={(enabled) => patchV3({ gradientMapTip: { ...v3.gradientMapTip, enabled } })}
              />
            </div>
            {v3.gradientMapTip.enabled && (
              <div className="space-y-1.5">
                <div className="grid grid-cols-3 gap-1">
                  {([
                    ['fg_bg', bm9.gradientPresetFgBg],
                    ['petal_rose', bm9.gradientPresetPetal],
                    ['flame_ember', bm9.gradientPresetFlame],
                    ['aurora_neon', bm9.gradientPresetAurora],
                    ['feather_gold', bm9.gradientPresetFeather],
                  ] as readonly [GradientTipPresetId, string][]).map(([gid, glabel]) => (
                    <Chip
                      key={gid}
                      testId={`gradient-tip-preset-${gid}`}
                      active={v3.gradientMapTip.preset === gid}
                      label={glabel}
                      onClick={() => {
                        const mode = gid === 'fg_bg' ? 'fg_bg' : 'custom';
                        const stops = gid !== 'fg_bg' && gid !== 'custom'
                          ? [...GRADIENT_TIP_PRESETS[gid]]
                          : v3.gradientMapTip.stops;
                        patchV3({ gradientMapTip: { ...v3.gradientMapTip, mode, preset: gid, stops } });
                      }}
                    />
                  ))}
                </div>
                <SliderRow label={bm9.gradientContrast} value={v3.gradientMapTip.contrast} min={0.3} max={3.0} step={0.05} unit="x"
                  onChange={(contrast) => patchV3({ gradientMapTip: { ...v3.gradientMapTip, contrast } })} />
                <label className="flex items-center justify-between text-[10px] text-neutral-300">
                  <span>{bm9.gradientReverse}</span>
                  <input
                    type="checkbox"
                    checked={v3.gradientMapTip.reverse}
                    onChange={(e) => patchV3({ gradientMapTip: { ...v3.gradientMapTip, reverse: e.target.checked } })}
                  />
                </label>
              </div>
            )}
          </div>

          {/* M9.3 Kubelka-Munk Real Spectral Wet-Paint & Paper Grain Coupling */}
          <div className="pt-1.5 border-t border-neutral-800/80 space-y-1.5" data-testid="brush-v3-kubelka-wet-section">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold text-neutral-200">{bm9.kubelkaWetTitle}</span>
              <AtelierSwitch
                testId="brush-v3-kubelka-wet-toggle"
                checked={v3.kubelkaWet.enabled}
                label={bm9.kubelkaWetTitle}
                onChange={(enabled) => {
                  patchV3({ kubelkaWet: { ...v3.kubelkaWet, enabled } });
                  if (enabled && p.pigmentBlendMode !== 'kubelka_munk') {
                    onChange({ pigmentBlendMode: 'kubelka_munk' });
                  }
                }}
              />
            </div>
            {v3.kubelkaWet.enabled && (
              <div className="space-y-1.5">
                <p className="text-[10px] text-neutral-400">{bm9.kubelkaWetDesc}</p>
                <SliderRow label={bm9.kubelkaCharge} value={v3.kubelkaWet.charge} min={0} max={1}
                  testId="kubelka-charge-slider"
                  onChange={(charge) => patchV3({ kubelkaWet: { ...v3.kubelkaWet, charge } })} />
                <SliderRow label={bm9.kubelkaDilution} value={v3.kubelkaWet.dilution} min={0} max={1}
                  testId="kubelka-dilution-slider"
                  onChange={(dilution) => patchV3({ kubelkaWet: { ...v3.kubelkaWet, dilution } })} />
                <SliderRow label={bm9.kubelkaWetMix} value={v3.kubelkaWet.wetMix} min={0} max={1}
                  testId="kubelka-wetmix-slider"
                  onChange={(wetMix) => patchV3({ kubelkaWet: { ...v3.kubelkaWet, wetMix } })} />
                <SliderRow label={bm9.kubelkaPaperDeposition} value={v3.kubelkaWet.paperDeposition} min={0} max={1}
                  testId="kubelka-paper-slider"
                  onChange={(paperDeposition) => patchV3({ kubelkaWet: { ...v3.kubelkaWet, paperDeposition } })} />
              </div>
            )}
          </div>

          {/* Parametric Tip Generator */}
          <div className="pt-1.5 border-t border-neutral-800/80 space-y-1.5" data-testid="brush-v3-parametric-section">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold text-neutral-200">{bv3.parametricTitle}</span>
              <AtelierSwitch
                testId="brush-v3-parametric-toggle"
                checked={v3.parametricTip.enabled}
                label={bv3.parametricTitle}
                onChange={(enabled) => patchV3({ parametricTip: { ...v3.parametricTip, enabled } })}
              />
            </div>
            {v3.parametricTip.enabled && (
              <div className="space-y-1.5">
                <div className="grid grid-cols-3 gap-1">
                  {shapeOptions.map((s) => (
                    <Chip
                      key={s.id}
                      testId={`brush-parametric-shape-${s.id}`}
                      active={v3.parametricTip.shape === s.id}
                      label={s.label}
                      onClick={() => patchV3({ parametricTip: { ...v3.parametricTip, shape: s.id } })}
                    />
                  ))}
                </div>
                {(v3.parametricTip.shape === 'star' || v3.parametricTip.shape === 'polygon') && (
                  <SliderRow label={bv3.spikes} value={v3.parametricTip.spikes} min={3} max={16} step={1} unit=""
                    onChange={(spikes) => patchV3({ parametricTip: { ...v3.parametricTip, spikes } })} />
                )}
                {v3.parametricTip.shape === 'star' && (
                  <SliderRow label={bv3.spikeRatio} value={v3.parametricTip.spikeRatio} min={0.15} max={0.95}
                    onChange={(spikeRatio) => patchV3({ parametricTip: { ...v3.parametricTip, spikeRatio } })} />
                )}
                <SliderRow label={bv3.edgeFade} value={v3.parametricTip.fade} min={0} max={1}
                  onChange={(fade) => patchV3({ parametricTip: { ...v3.parametricTip, fade } })} />
                <SliderRow label={bv3.edgeNoise} value={v3.parametricTip.noise} min={0} max={1}
                  onChange={(noise) => patchV3({ parametricTip: { ...v3.parametricTip, noise } })} />
                <SliderRow label={bv3.hollow} value={v3.parametricTip.hollow} min={0} max={0.9}
                  onChange={(hollow) => patchV3({ parametricTip: { ...v3.parametricTip, hollow } })} />
                <SliderRow label={bv3.aspectRatio} value={v3.parametricTip.ratio} min={0.1} max={1}
                  onChange={(ratio) => patchV3({ parametricTip: { ...v3.parametricTip, ratio } })} />
              </div>
            )}
          </div>

          {/* Multi-Sensor Curve Matrix */}
          <div className="pt-1.5 border-t border-neutral-800/80 space-y-1.5" data-testid="brush-v3-sensor-matrix-section">
            <button
              type="button"
              data-testid="brush-v3-sensor-matrix-toggle"
              onClick={() => setShowSensorMatrix((s) => !s)}
              className="flex w-full items-center justify-between text-[10px] font-semibold text-neutral-200 hover:text-white"
            >
              <span>{bv3.sensorMatrixTitle}</span>
              <span className="text-neutral-400">{showSensorMatrix ? '▾' : '▸'}</span>
            </button>
            {showSensorMatrix && (
              <div className="space-y-1.5">
                <div className="flex flex-wrap gap-1">
                  {SENSOR_TARGETS.map((tgt) => (
                    <Chip
                      key={tgt}
                      active={sensorTarget === tgt}
                      label={targetLabels[tgt]}
                      onClick={() => setSensorTarget(tgt)}
                    />
                  ))}
                </div>
                <div className="flex items-center justify-between gap-1 text-[10px] text-neutral-400">
                  <span>{bv3.sensorCombine}</span>
                  <div className="flex gap-1">
                    {([
                      ['multiply', bv3.combineMultiply],
                      ['add', bv3.combineAdd],
                      ['min', bv3.combineMin],
                      ['max', bv3.combineMax],
                    ] as const).map(([cid, clabel]) => (
                      <Chip
                        key={cid}
                        active={currentMatrixChannel.combine === cid}
                        label={clabel}
                        onClick={() => patchV3({
                          sensorMatrix: {
                            ...v3.sensorMatrix,
                            [sensorTarget]: { ...currentMatrixChannel, combine: cid },
                          },
                        })}
                      />
                    ))}
                  </div>
                </div>
                <div className="space-y-1">
                  {SENSOR_SOURCES.map((src) => {
                    const binding = currentMatrixChannel.bindings.find((b) => b.source === src);
                    const enabled = Boolean(binding?.enabled);
                    const strength = binding?.strength ?? 0.75;
                    return (
                      <div key={src} className="rounded border border-neutral-800/70 bg-neutral-950/40 px-2 py-1 space-y-1">
                        <div className="flex items-center justify-between gap-2 text-[10px]">
                          <label className="flex items-center gap-1.5 text-neutral-300 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={enabled}
                              onChange={(e) => updateSensorBinding(src, { enabled: e.target.checked })}
                            />
                            <span>{sourceLabels[src]}</span>
                          </label>
                          {enabled && (
                            <span className="font-mono text-neutral-400">{Math.round(strength * 100)}%</span>
                          )}
                        </div>
                        {enabled && (
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.05}
                            value={strength}
                            onChange={(e) => updateSensorBinding(src, { strength: Number(e.target.value) })}
                            className="w-full accent-indigo-500 h-1 bg-neutral-700 rounded-lg cursor-pointer"
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
});

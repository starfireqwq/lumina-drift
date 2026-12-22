/** The camera's controls, the same wherever a camera is set: the ruler's options, the ruler window, the 3D panel. */
import React, { useState } from 'react';
import { Camera, ChevronDown } from 'lucide-react';
import {
  CAMERA_FOV_MIN,
  CAMERA_LENS_PRESETS_MM,
  CAMERA_PITCH_LIMIT,
  CAMERA_ROLL_LIMIT,
  CAMERA_YAW_LIMIT,
  LENS_PROJECTIONS,
  cameraFovMax,
  fovToLens,
  lensToFov,
  type CameraFromPointsError,
  type CameraPerspectiveConfig,
  type LensProjection,
} from '@atelier/shared';
import { RulerManager, type RulerState } from '../engine/RulerManager';
import { LENS_PRESET_IDS, LENS_PRESET_LABELS, fovForProjection, lensPresetIn, type LensPresetId } from '../engine/lensPresets';
import { scene3dStore } from '../engine/reference3d/scene3dStore';
import { useI18n } from '../context/I18nContext';
import { useScene3D } from './reference3d/scene3dHooks';
import { VpLockedNote } from './VpLockedNote';

/** Opened once, 「更多」 stays open wherever the controls show */
let moreOpen = false;

interface LensControlsProps {
  /** Start of the test ids */
  id: 'ruler' | 'camera' | 'r3d';
  camera: CameraPerspectiveConfig;
  canvasWidth: number;
  canvasHeight: number;
  onChange: (partial: Partial<CameraPerspectiveConfig>) => void;
  onPreset: (id: LensPresetId) => void;
  /** Before a change begins (undo), and once a drag ends */
  onStart?: () => void;
  onEnd?: () => void;
  /** The vanishing points are locked: said, with the way out */
  locked?: boolean;
  disabled?: boolean;
  /** Everything at once, for the wide window */
  full?: boolean;
}

export const LensControls: React.FC<LensControlsProps> = ({ id, camera, canvasWidth, canvasHeight, onChange, onPreset, onStart, onEnd, locked = false, disabled = false, full = false }) => {
  const { t } = useI18n();
  const [more, setMore] = useState(moreOpen);
  const projection = (camera.projection ?? 'rectilinear') as LensProjection;
  const mm = fovToLens(camera.fov);
  const preset = lensPresetIn(camera);
  const pick = (change: () => void) => { onStart?.(); change(); onEnd?.(); };
  const slider = (key: 'fov' | 'yaw' | 'pitch' | 'roll', label: string, min: number, max: number) => (
    <label className="block space-y-1">
      <span className="flex justify-between gap-2 text-neutral-400">
        <span>{label}</span>
        <span className="font-mono tabular-nums text-neutral-200">{Math.round(camera[key])}°</span>
      </span>
      <input
        type="range" data-testid={`${id}-${key}`} aria-label={label} min={min} max={max} step={1} value={Math.round(camera[key])}
        className="h-1.5 w-full cursor-pointer accent-indigo-400"
        onPointerDown={onStart}
        onKeyDown={(e) => { if (!e.repeat && /^(Arrow|Page|Home|End)/.test(e.key)) onStart?.(); }}
        onChange={(e) => onChange({ [key]: Number(e.target.value) })}
        onPointerUp={onEnd}
        onKeyUp={onEnd}
      />
    </label>
  );
  const chip = (on: boolean) => `rounded border px-1.5 py-1 [@media(pointer:coarse)]:py-2 disabled:cursor-not-allowed ${on
    ? 'border-indigo-400 bg-indigo-600 font-medium text-white'
    : 'border-neutral-700/80 bg-neutral-900/80 text-neutral-200 hover:bg-neutral-800'}`;
  return (
    <div className="space-y-1.5 text-[11px]" data-testid={`${id}-lens-controls`}>
      {locked && <VpLockedNote />}
      <fieldset disabled={locked || disabled} className="min-w-0 space-y-1.5 disabled:opacity-50">
        <div className="grid grid-cols-2 gap-1">
          {LENS_PRESET_IDS.map((p) => (
            <button key={p} type="button" data-testid={`${id}-preset-${p}`} aria-pressed={preset === p} onClick={() => { onPreset(p); onEnd?.(); }} className={chip(preset === p)}>
              {t.reference3d[LENS_PRESET_LABELS[p]]}
            </button>
          ))}
        </div>
        {slider('yaw', t.rulers.cameraYaw, -CAMERA_YAW_LIMIT, CAMERA_YAW_LIMIT)}
        {slider('pitch', t.rulers.cameraPitch, -CAMERA_PITCH_LIMIT, CAMERA_PITCH_LIMIT)}
        {slider('fov', t.rulers.cameraFov, CAMERA_FOV_MIN, cameraFovMax(projection))}
        {projection === 'rectilinear' && camera.fov > 110 && (
          <p className="text-[10px] leading-snug text-amber-300/90" data-testid={`${id}-wide-warning`}>{t.rulers.cameraWideWarn}</p>
        )}
      </fieldset>
      {!full && (
        <button type="button" data-testid={`${id}-more`} aria-expanded={more} onClick={() => { moreOpen = !more; setMore(moreOpen); }}
          className="flex w-full items-center justify-center gap-1 rounded py-0.5 text-neutral-400 hover:text-neutral-100 [@media(pointer:coarse)]:py-2">
          <span>{t.rulers.cameraMore}</span>
          <ChevronDown className={`h-3 w-3 transition-transform ${more ? 'rotate-180' : ''}`} />
        </button>
      )}
      {(full || more) && (
        <fieldset disabled={locked || disabled} className="min-w-0 space-y-1.5 disabled:opacity-50">
          {slider('roll', t.rulers.cameraRoll, -CAMERA_ROLL_LIMIT, CAMERA_ROLL_LIMIT)}
          {/* Millimetres only mean something where the picture is flat */}
          {projection === 'rectilinear' && <><div className="flex justify-between gap-2 text-neutral-400">
            <span>{t.rulers.cameraLens}</span>
            <span className="font-mono tabular-nums text-neutral-200">{Math.round(mm)} mm</span>
          </div>
          <div className="flex flex-wrap gap-1">
            {CAMERA_LENS_PRESETS_MM.map((v) => (
              <button key={v} type="button" data-testid={`${id}-lens-${v}`} aria-pressed={Math.abs(mm - v) < 0.5}
                onClick={() => pick(() => onChange({ fov: Math.round(lensToFov(v) * 10) / 10 }))} className={`min-w-[2.25rem] flex-1 ${chip(Math.abs(mm - v) < 0.5)}`}>
                {v}
              </button>
            ))}
          </div></>}
          <label className="block space-y-1">
            <span className="text-neutral-400">{t.rulers.cameraProjection}</span>
            <select data-testid={`${id}-projection`} value={projection}
              onChange={(e) => { const p = e.target.value as LensProjection; pick(() => onChange({ projection: p, fov: fovForProjection(p, camera.fov) })); }}
              className="h-7 w-full rounded border border-neutral-700 bg-neutral-900 px-1.5 text-neutral-200 outline-none focus:border-indigo-500">
              {LENS_PROJECTIONS.map((p) => <option key={p} value={p}>{t.lens[p]}</option>)}
            </select>
          </label>
          <button type="button" data-testid={`${id}-center`} className="atelier-btn atelier-btn--ghost !h-6 w-full text-[11px]"
            onClick={() => pick(() => onChange({ center: { x: Math.round(canvasWidth / 2), y: Math.round(canvasHeight / 2) }, frameWidth: Math.max(16, Math.round(canvasWidth)) }))}>
            {t.rulers.cameraCenterCanvas}
          </button>
        </fieldset>
      )}
    </div>
  );
};

/** One camera for the ruler and all 3D layers of this canvas, or one of its own for the 3D layer being edited */
export const CameraShareChoice: React.FC = () => {
  const { t } = useI18n();
  const shared = useScene3D().linkRuler;
  return (
    <div className="space-y-1 text-[11px]">
      <div role="radiogroup" aria-label={t.rulers.camera} className="grid grid-cols-2 gap-0.5 rounded-lg border border-neutral-700 bg-neutral-950/60 p-0.5">
        {([[true, t.reference3d.cameraShared], [false, t.reference3d.cameraOwn]] as const).map(([value, label]) => (
          <button key={String(value)} type="button" role="radio" aria-checked={shared === value} data-testid={value ? 'camera-shared' : 'camera-own'}
            onClick={() => scene3dStore.setCameraShared(value)}
            className={`rounded-md px-1.5 py-1 font-medium leading-tight [@media(pointer:coarse)]:py-2 ${shared === value ? 'bg-indigo-600 text-white shadow' : 'text-neutral-300 hover:bg-neutral-800 hover:text-white'}`}>
            {label}
          </button>
        ))}
      </div>
      <p className="text-[10px] leading-snug text-neutral-500">{shared ? t.reference3d.cameraSharedHint : t.reference3d.cameraOwnHint}</p>
    </div>
  );
};

/** Hand-placed vanishing points become the camera that sees them; says why when no lens could */
export const PointsToCamera: React.FC<{ state: RulerState; canvasWidth: number; canvasHeight: number; disabled?: boolean; onDone?: () => void }> = ({ state, canvasWidth, canvasHeight, disabled, onDone }) => {
  const { t } = useI18n();
  const { perspective } = state;
  const [failed, setFailed] = useState<{ why: CameraFromPointsError; at: RulerState['perspective'] } | null>(null);
  if (perspective.mode === 'camera' || perspective.mode === 'isometric') return null;
  const why = failed && failed.at === perspective ? failed.why : null;
  return (
    <div className="space-y-1">
      <button type="button" data-testid="points-to-camera" disabled={disabled} title={t.rulers.toCameraHint}
        className="atelier-btn !h-7 w-full text-[11px] [@media(pointer:coarse)]:!h-9"
        onClick={() => {
          const error = RulerManager.getInstance().turnIntoCamera(canvasWidth, canvasHeight);
          if (error === null) onDone?.();
          else if (error !== 'locked') setFailed({ why: error, at: perspective });
        }}>
        <Camera className="h-3.5 w-3.5" />
        {t.rulers.toCamera}
      </button>
      {why && (
        <p role="status" data-testid="points-to-camera-why" className="text-[10px] leading-snug text-amber-300/90">
          {why === 'too_wide' ? t.rulers.toCameraTooWide : why === 'impossible' ? t.rulers.toCameraImpossible : t.rulers.toCameraClose}
        </p>
      )}
    </div>
  );
};

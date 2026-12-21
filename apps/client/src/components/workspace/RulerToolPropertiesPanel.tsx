import React, { useEffect, useState, useSyncExternalStore } from 'react';
import {
  CAMERA_FOV_MIN,
  CAMERA_PITCH_LIMIT,
  CAMERA_ROLL_LIMIT,
  CAMERA_YAW_LIMIT,
  LENS_PROJECTIONS,
  cameraFovMax,
  type LensProjection,
} from '@atelier/shared';
import { Box, Grid3x3, Lock, Magnet, Palette, SlidersHorizontal, Trash2, Unlock } from 'lucide-react';
import { RulerManager, type RulerState } from '../../engine/RulerManager';
import { scene3dStore } from '../../engine/reference3d/scene3dStore';
import {
  DEFAULT_RULER_LINE_STYLE,
  getRulerLineStyle,
  subscribeRulerLineStyle,
  updateRulerLineStyle,
} from '../../utils/rulerLineStyle';
import { useI18n } from '../../context/I18nContext';
import { useScene3D } from '../reference3d/scene3dHooks';

interface Props {
  onOpenFullRulerModal: () => void;
  onOpen3DPanel?: () => void;
}

const QUICK_LINE_COLORS = ['', '#38bdf8', '#f472b6', '#34d399', '#facc15', '#a78bfa', '#f97316'] as const;

export const RulerToolPropertiesPanel: React.FC<Props> = ({ onOpenFullRulerModal, onOpen3DPanel }) => {
  const { t } = useI18n();
  const rulerMgr = RulerManager.getInstance();
  const [state, setState] = useState<RulerState>(() => rulerMgr.state);
  const scene3d = useScene3D();
  const lineStyle = useSyncExternalStore(
    subscribeRulerLineStyle,
    getRulerLineStyle,
    () => DEFAULT_RULER_LINE_STYLE,
  );

  useEffect(() => rulerMgr.subscribe((next) => setState({ ...next })), [rulerMgr]);

  const persp = state.perspective;
  const grid = persp.grid;
  const cam = persp.camera;
  const projection = (cam?.projection ?? 'rectilinear') as LensProjection;

  const setCameraPreset = (proj: LensProjection, fov: number, pitch?: number, height?: number) => {
    rulerMgr.setMode('perspective');
    rulerMgr.updatePerspective({ mode: 'camera', grid: { ...grid, enabled: true } });
    rulerMgr.updateCamera({
      projection: proj,
      fov,
      ...(pitch !== undefined ? { pitch, roll: 0 } : {}),
    });
    scene3dStore.update((d) => {
      d.linkRuler = true;
      if (height !== undefined) d.camera.height = height;
    }, { checkpoint: false });
  };

  return (
    <div className="space-y-2.5 text-[11px] text-neutral-200" data-testid="ruler-tool-properties">
      {/* Quick header controls: Snap toggle, Lock VP, Clear, Full Modal */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          data-testid="ruler-prop-snap-toggle"
          onClick={() => rulerMgr.toggleSnapEnabled()}
          className={`flex flex-1 items-center justify-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition ${
            state.snapEnabled
              ? 'border-indigo-400/60 bg-indigo-500/25 text-indigo-100'
              : 'border-neutral-700 bg-neutral-900 text-neutral-400 hover:text-neutral-200'
          }`}
        >
          <Magnet className="h-3.5 w-3.5" />
          <span>{t.rulers.snapToRuler}</span>
        </button>
        {state.mode === 'perspective' && (
          <button
            type="button"
            title={t.rulers.lockVanishingPoints}
            onClick={() => rulerMgr.updatePerspective({ vpLocked: !persp.vpLocked })}
            className={`flex h-7 w-7 items-center justify-center rounded-md border ${
              persp.vpLocked
                ? 'border-amber-400/60 bg-amber-500/20 text-amber-200'
                : 'border-neutral-700 bg-neutral-900 text-neutral-300 hover:bg-neutral-800'
            }`}
          >
            {persp.vpLocked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
          </button>
        )}
        {state.mode !== 'off' && (
          <button
            type="button"
            title={t.rulers.off}
            onClick={() => rulerMgr.setMode('off')}
            className="flex h-7 w-7 items-center justify-center rounded-md border border-neutral-700 bg-neutral-900 text-neutral-400 hover:border-rose-500/50 hover:text-rose-300"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Perspective Grid & Density */}
      {state.mode === 'perspective' && (
        <div className="space-y-1.5 rounded-lg border border-neutral-800 bg-neutral-900/60 p-2">
          <div className="flex items-center justify-between">
            <label className="flex items-center gap-1.5 font-medium text-neutral-200">
              <input
                type="checkbox"
                checked={Boolean(grid.enabled)}
                onChange={(e) => rulerMgr.updatePerspectiveGrid({ enabled: e.target.checked })}
              />
              <Grid3x3 className="h-3.5 w-3.5 text-indigo-400" />
              <span>{t.rulers.perspectiveGrid}</span>
            </label>
            <div className="flex items-center gap-1">
              {(['xy', 'xz', 'yz'] as const).map((plane) => (
                <button
                  key={plane}
                  type="button"
                  onClick={() => rulerMgr.updatePerspectiveGrid({ enabled: true, planes: { [plane]: !grid.planes[plane] } })}
                  className={`rounded px-1.5 py-0.5 text-[10px] font-mono uppercase ${
                    grid.planes[plane]
                      ? 'bg-indigo-600/35 text-indigo-100 ring-1 ring-indigo-400/50'
                      : 'bg-neutral-800 text-neutral-400 hover:text-neutral-200'
                  }`}
                >
                  {plane}
                </button>
              ))}
            </div>
          </div>

          <label className="block space-y-0.5">
            <div className="flex justify-between text-[10px] text-neutral-400">
              <span>{t.rulers.gridDensityLabel}</span>
              <span className="font-mono text-neutral-200">{Math.round(grid.spacing || 80)} px</span>
            </div>
            <input
              type="range"
              data-testid="ruler-prop-grid-spacing"
              min={20}
              max={240}
              step={4}
              value={Math.round(grid.spacing || 80)}
              onChange={(e) => rulerMgr.updatePerspectiveGrid({ enabled: true, spacing: Number(e.target.value) })}
              className="h-1.5 w-full accent-indigo-400"
            />
          </label>

          <label className="block space-y-0.5">
            <div className="flex justify-between text-[10px] text-neutral-400">
              <span>{t.rulers.perspectiveGridOpacity}</span>
              <span className="font-mono text-neutral-200">{Math.round((grid.opacity ?? 0.35) * 100)}%</span>
            </div>
            <input
              type="range"
              min={10}
              max={100}
              value={Math.round((grid.opacity ?? 0.35) * 100)}
              onChange={(e) => rulerMgr.updatePerspectiveGrid({ opacity: Number(e.target.value) / 100 })}
              className="h-1.5 w-full accent-indigo-400"
            />
          </label>
        </div>
      )}

      {/* Camera Perspective & 3D Camera Sync */}
      {state.mode === 'perspective' && persp.mode === 'camera' && cam && (
        <div className="space-y-1.5 rounded-lg border border-indigo-500/30 bg-indigo-950/20 p-2">
          <div className="flex items-center justify-between">
            <label className="flex items-center gap-1.5 text-[11px] font-medium text-indigo-200">
              <input
                type="checkbox"
                checked={scene3d.linkRuler}
                onChange={(e) => scene3dStore.update((d) => { d.linkRuler = e.target.checked; })}
              />
              <Box className="h-3.5 w-3.5" />
              <span>{t.reference3d.linkRuler}</span>
            </label>
            {onOpen3DPanel && (
              <button
                type="button"
                onClick={onOpen3DPanel}
                className="rounded border border-indigo-400/40 bg-indigo-500/20 px-1.5 py-0.5 text-[10px] text-indigo-100 hover:bg-indigo-500/30"
              >
                3D
              </button>
            )}
          </div>

          <select
            className="h-6 w-full rounded border border-neutral-700 bg-neutral-900 px-1.5 text-[11px]"
            value={projection}
            onChange={(e) => {
              const p = e.target.value as LensProjection;
              const sweet: Partial<Record<LensProjection, number>> = {
                panini: 125, fisheye: 155, equisolid: 175, stereographic: 225, orthographic: 150,
                cylindrical: 125, cylindricalVertical: 125, equirectangular: 165, mercator: 145,
              };
              const minWide = sweet[p];
              const nextFov = minWide && cam.fov < 100 ? Math.min(cameraFovMax(p), minWide) : Math.min(cameraFovMax(p), cam.fov);
              rulerMgr.updateCamera({ projection: p, fov: nextFov });
            }}
          >
            {LENS_PROJECTIONS.map((p) => (
              <option key={p} value={p}>{t.lens[p]}</option>
            ))}
          </select>

          <div className="grid grid-cols-2 gap-1">
            <button type="button" onClick={() => setCameraPreset('rectilinear', 50, 0, 1.5)} className="rounded border border-neutral-700 bg-neutral-900 px-1.5 py-1 text-[10px] hover:bg-neutral-800">{t.reference3d.lensPresetNormal}</button>
            <button type="button" onClick={() => setCameraPreset('panini', 128)} className="rounded border border-neutral-700 bg-neutral-900 px-1.5 py-1 text-[10px] hover:bg-neutral-800">{t.reference3d.lensPresetWide}</button>
            <button type="button" onClick={() => setCameraPreset('equisolid', 180)} className="rounded border border-neutral-700 bg-neutral-900 px-1.5 py-1 text-[10px] hover:bg-neutral-800">{t.reference3d.lensPresetFisheye}</button>
            <button type="button" onClick={() => setCameraPreset('stereographic', 265, -68, 3.6)} className="rounded border border-indigo-400/50 bg-indigo-500/20 px-1.5 py-1 text-[10px] text-indigo-100 hover:bg-indigo-500/30">{t.reference3d.lensPresetPlanet}</button>
          </div>

          <label className="block space-y-0.5">
            <div className="flex justify-between text-[10px] text-neutral-400">
              <span>{t.rulers.cameraFov}</span>
              <span className="font-mono text-neutral-200">{Math.round(cam.fov)}°</span>
            </div>
            <input type="range" min={CAMERA_FOV_MIN} max={cameraFovMax(projection)} value={Math.round(cam.fov)}
              onChange={(e) => rulerMgr.updateCamera({ fov: Number(e.target.value) })} className="h-1.5 w-full accent-indigo-400" />
          </label>
          <label className="block space-y-0.5">
            <div className="flex justify-between text-[10px] text-neutral-400">
              <span>{t.rulers.cameraYaw}</span>
              <span className="font-mono text-neutral-200">{Math.round(cam.yaw)}°</span>
            </div>
            <input type="range" min={-CAMERA_YAW_LIMIT} max={CAMERA_YAW_LIMIT} value={Math.round(cam.yaw)}
              onChange={(e) => rulerMgr.updateCamera({ yaw: Number(e.target.value) })} className="h-1.5 w-full accent-indigo-400" />
          </label>
          <label className="block space-y-0.5">
            <div className="flex justify-between text-[10px] text-neutral-400">
              <span>{t.rulers.cameraPitch}</span>
              <span className="font-mono text-neutral-200">{Math.round(cam.pitch)}°</span>
            </div>
            <input type="range" min={-CAMERA_PITCH_LIMIT} max={CAMERA_PITCH_LIMIT} value={Math.round(cam.pitch)}
              onChange={(e) => rulerMgr.updateCamera({ pitch: Number(e.target.value) })} className="h-1.5 w-full accent-indigo-400" />
          </label>
          <label className="block space-y-0.5">
            <div className="flex justify-between text-[10px] text-neutral-400">
              <span>{t.rulers.cameraRoll}</span>
              <span className="font-mono text-neutral-200">{Math.round(cam.roll)}°</span>
            </div>
            <input type="range" min={-CAMERA_ROLL_LIMIT} max={CAMERA_ROLL_LIMIT} value={Math.round(cam.roll)}
              onChange={(e) => rulerMgr.updateCamera({ roll: Number(e.target.value) })} className="h-1.5 w-full accent-indigo-400" />
          </label>
        </div>
      )}

      {/* Symmetry / Parallel / Concentric / Guides specific quick sliders */}
      {state.mode === 'symmetry' && (
        <div className="space-y-1.5 rounded-lg border border-neutral-800 bg-neutral-900/60 p-2">
          <div className="grid grid-cols-3 gap-1">
            {(['bilateral', '2-axis', 'radial'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => rulerMgr.updateSymmetry({ mode: m })}
                className={`rounded px-1.5 py-1 text-[10px] ${
                  state.symmetry.mode === m ? 'bg-indigo-600/35 text-indigo-100 ring-1 ring-indigo-400/50' : 'bg-neutral-800 text-neutral-300'
                }`}
              >
                {m === 'bilateral' ? t.rulers.symmetry : m === '2-axis' ? t.rulers.quadrants : t.rulers.radial}
              </button>
            ))}
          </div>
          {state.symmetry.mode === 'radial' && (
            <label className="block space-y-0.5">
              <div className="flex justify-between text-[10px] text-neutral-400">
                <span>{t.rulers.axesCount}</span>
                <span className="font-mono text-neutral-200">{state.symmetry.axesCount}</span>
              </div>
              <input type="range" min={2} max={32} value={state.symmetry.axesCount}
                onChange={(e) => rulerMgr.updateSymmetry({ axesCount: Number(e.target.value) })} className="h-1.5 w-full accent-indigo-400" />
            </label>
          )}
          <label className="block space-y-0.5">
            <div className="flex justify-between text-[10px] text-neutral-400">
              <span>{t.rulers.mirrorAxis}</span>
              <span className="font-mono text-neutral-200">{Math.round(state.symmetry.angleDeg ?? (state.symmetry.mode === 'bilateral' ? 90 : 0))}°</span>
            </div>
            <input type="range" min={0} max={359} value={((Math.round(state.symmetry.angleDeg ?? (state.symmetry.mode === 'bilateral' ? 90 : 0)) % 360) + 360) % 360}
              onChange={(e) => rulerMgr.updateSymmetry({ angleDeg: Number(e.target.value) })} className="h-1.5 w-full accent-indigo-400" />
          </label>
        </div>
      )}

      {state.mode === 'parallel' && (
        <div className="space-y-1.5 rounded-lg border border-neutral-800 bg-neutral-900/60 p-2">
          <label className="block space-y-0.5">
            <div className="flex justify-between text-[10px] text-neutral-400">
              <span>{t.rulers.parallelAngleShort}</span>
              <span className="font-mono text-neutral-200">{Math.round(state.parallel.angleDeg)}°</span>
            </div>
            <input type="range" min={-180} max={180} value={Math.round(state.parallel.angleDeg)}
              onChange={(e) => rulerMgr.updateParallel({ angleDeg: Number(e.target.value) })} className="h-1.5 w-full accent-indigo-400" />
          </label>
        </div>
      )}

      {state.mode === 'concentric' && (
        <div className="space-y-1.5 rounded-lg border border-neutral-800 bg-neutral-900/60 p-2">
          <label className="block space-y-0.5">
            <div className="flex justify-between text-[10px] text-neutral-400">
              <span>{t.rulers.gridDensityLabel}</span>
              <span className="font-mono text-neutral-200">{Math.round(state.concentric.stepRadius ?? 50)} px</span>
            </div>
            <input type="range" min={16} max={240} value={Math.round(state.concentric.stepRadius ?? 50)}
              onChange={(e) => rulerMgr.updateConcentric({ stepRadius: Number(e.target.value) })} className="h-1.5 w-full accent-indigo-400" />
          </label>
        </div>
      )}

      {state.mode === 'persp_ellipse' && (
        <div className="space-y-1.5 rounded-lg border border-neutral-800 bg-neutral-900/60 p-2">
          <label className="block space-y-0.5">
            <div className="flex justify-between text-[10px] text-neutral-400">
              <span>{t.rulers.perspEllipseAngle}</span>
              <span className="font-mono text-neutral-200">{Math.round(state.perspEllipse.angleDeg)}°</span>
            </div>
            <input type="range" min={-180} max={180} value={Math.round(state.perspEllipse.angleDeg)}
              onChange={(e) => rulerMgr.updatePerspEllipse({ angleDeg: Number(e.target.value) })} className="h-1.5 w-full accent-sky-400" />
          </label>
          <label className="block space-y-0.5">
            <div className="flex justify-between text-[10px] text-neutral-400">
              <span>{t.rulers.perspEllipseRatio}</span>
              <span className="font-mono text-neutral-200">{Math.round(state.perspEllipse.minorRatio * 100)}%</span>
            </div>
            <input type="range" min={8} max={100} value={Math.round(state.perspEllipse.minorRatio * 100)}
              onChange={(e) => rulerMgr.updatePerspEllipse({ minorRatio: Number(e.target.value) / 100 })} className="h-1.5 w-full accent-sky-400" />
          </label>
          <label className="flex items-center gap-1.5 text-[10px] text-neutral-300">
            <input type="checkbox" checked={state.perspEllipse.showTangentBox !== false}
              onChange={(e) => rulerMgr.updatePerspEllipse({ showTangentBox: e.target.checked })} />
            <span>{t.rulers.perspEllipseTangentBox}</span>
          </label>
        </div>
      )}

      {/* Canvas Grid quick toggle */}
      <div className="flex items-center justify-between rounded-lg border border-neutral-800 bg-neutral-900/60 px-2 py-1.5">
        <label className="flex items-center gap-1.5 text-[11px]">
          <input
            type="checkbox"
            checked={state.canvasGrid.enabled}
            onChange={(e) => rulerMgr.updateCanvasGrid({ enabled: e.target.checked })}
          />
          <span>{t.rulers.canvasGridTitle}</span>
        </label>
        {state.canvasGrid.enabled && (
          <input
            type="number"
            min={8}
            max={512}
            value={Math.round(state.canvasGrid.size)}
            onChange={(e) => rulerMgr.updateCanvasGrid({ size: Math.max(8, Math.min(512, Number(e.target.value) || 64)) })}
            className="h-6 w-14 rounded border border-neutral-700 bg-neutral-950 px-1.5 text-right font-mono text-[10px]"
          />
        )}
      </div>

      {/* Ruler Line Style: Custom Color + Thickness + Opacity + Outline */}
      <div className="space-y-1.5 rounded-lg border border-neutral-800 bg-neutral-900/60 p-2">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1 font-medium text-neutral-200">
            <Palette className="h-3.5 w-3.5 text-indigo-400" />
            {t.rulers.lineStyleTitle}
          </span>
          <label className="flex items-center gap-1 text-[10px] text-neutral-400">
            <input
              type="checkbox"
              checked={lineStyle.outline}
              onChange={(e) => updateRulerLineStyle({ outline: e.target.checked })}
            />
            <span>{t.rulers.lineStyleOutline}</span>
          </label>
        </div>

        {/* Custom line color swatches + native picker */}
        <div className="flex items-center gap-1" data-testid="ruler-prop-line-colors">
          {QUICK_LINE_COLORS.map((hex) => {
            const active = (lineStyle.color || '') === hex;
            return (
              <button
                key={hex || 'auto'}
                type="button"
                title={hex || t.rulers.lineColorAuto}
                onClick={() => updateRulerLineStyle({ color: hex })}
                className={`h-5 w-5 rounded-full border transition ${
                  active ? 'scale-110 border-white ring-2 ring-indigo-400/60' : 'border-neutral-600 hover:border-neutral-300'
                }`}
                style={{
                  background: hex || 'conic-gradient(#38bdf8 0 120deg, #f472b6 120deg 240deg, #34d399 240deg 360deg)',
                }}
              />
            );
          })}
          <input
            type="color"
            aria-label={t.rulers.lineColorCustom}
            value={lineStyle.color || '#38bdf8'}
            onChange={(e) => updateRulerLineStyle({ color: e.target.value })}
            className="ml-auto h-5 w-7 cursor-pointer rounded border border-neutral-700 bg-transparent p-0"
          />
        </div>

        <label className="block space-y-0.5">
          <div className="flex justify-between text-[10px] text-neutral-400">
            <span>{t.rulers.lineStyleWidth}</span>
            <span className="font-mono text-neutral-200">{lineStyle.width.toFixed(2).replace(/\.?0+$/, '')} px</span>
          </div>
          <input type="range" min={0.5} max={4} step={0.25} value={lineStyle.width}
            onChange={(e) => updateRulerLineStyle({ width: Number(e.target.value) })} className="h-1.5 w-full accent-indigo-400" />
        </label>

        <label className="block space-y-0.5">
          <div className="flex justify-between text-[10px] text-neutral-400">
            <span>{t.rulers.lineStyleOpacity}</span>
            <span className="font-mono text-neutral-200">{Math.round(lineStyle.opacity * 100)}%</span>
          </div>
          <input type="range" min={20} max={100} value={Math.round(lineStyle.opacity * 100)}
            onChange={(e) => updateRulerLineStyle({ opacity: Number(e.target.value) / 100 })} className="h-1.5 w-full accent-indigo-400" />
        </label>
      </div>

      <button
        type="button"
        onClick={onOpenFullRulerModal}
        className="flex w-full items-center justify-center gap-1.5 rounded-md border border-neutral-700 bg-neutral-800/80 px-2 py-1.5 text-[11px] text-neutral-200 hover:bg-neutral-700"
      >
        <SlidersHorizontal className="h-3.5 w-3.5" />
        <span>{t.rulers.openAdvancedRulerModal}</span>
      </button>
    </div>
  );
};

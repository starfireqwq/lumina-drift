import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { PERSPECTIVE_GRID_OPACITY, PERSPECTIVE_GRID_SPACING, perspectivePlaneAxes } from '@atelier/shared';
import { Camera, Grid3x3, Lock, Magnet, Palette, SlidersHorizontal, Trash2, Unlock } from 'lucide-react';
import { RulerManager, type RulerState } from '../../engine/RulerManager';
import { scene3dStore } from '../../engine/reference3d/scene3dStore';
import {
  DEFAULT_RULER_LINE_STYLE,
  getRulerLineStyle,
  subscribeRulerLineStyle,
  updateRulerLineStyle,
} from '../../utils/rulerLineStyle';
import { useI18n } from '../../context/I18nContext';
import { applyLensPreset, useScene3D } from '../reference3d/scene3dHooks';
import { CameraShareChoice, LensControls, PointsToCamera } from '../LensControls';

interface Props {
  canvasWidth: number;
  canvasHeight: number;
  onOpenFullRulerModal: () => void;
  onOpen3DPanel?: () => void;
}

const QUICK_LINE_COLORS = ['', '#38bdf8', '#f472b6', '#34d399', '#facc15', '#a78bfa', '#f97316'] as const;

export const RulerToolPropertiesPanel: React.FC<Props> = ({ canvasWidth, canvasHeight, onOpenFullRulerModal, onOpen3DPanel }) => {
  const { t } = useI18n();
  const rulerMgr = RulerManager.getInstance();
  const [state, setState] = useState<RulerState>(() => rulerMgr.state);
  useScene3D();
  const lineStyle = useSyncExternalStore(
    subscribeRulerLineStyle,
    getRulerLineStyle,
    () => DEFAULT_RULER_LINE_STYLE,
  );

  useEffect(() => rulerMgr.subscribe((next) => setState({ ...next })), [rulerMgr]);

  const persp = state.perspective;
  const grid = persp.grid;
  const cam = persp.camera;

  const locked = Boolean(persp.vpLocked);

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

          {persp.mode === 'camera' && rulerMgr.getLinkedFloorPlace() != null && (
            <label className="flex items-center gap-1.5 text-[10px] text-neutral-300" title={t.rulers.perspGridAlign3DHint}>
              <input
                type="checkbox"
                data-testid="ruler-prop-grid-align-3d"
                checked={Boolean(grid.alignFloor3D)}
                onChange={(e) => rulerMgr.updatePerspectiveGrid({
                  enabled: true,
                  alignFloor3D: e.target.checked,
                  floorSpacingMeters: Math.max(0.25, Math.min(5, Number.isFinite(grid.floorSpacingMeters) ? Number(grid.floorSpacingMeters) : 1)),
                })}
              />
              <span>{t.rulers.perspGridAlign3D}</span>
            </label>
          )}

          {persp.mode === 'camera' && rulerMgr.getLinkedFloorPlace() != null && grid.alignFloor3D ? (
            <label className="block space-y-0.5">
              <div className="flex justify-between text-[10px] text-neutral-400">
                <span>{t.rulers.perspGridSpacingMeters}</span>
                <span className="font-mono text-neutral-200">{(Math.max(0.25, Math.min(5, Number.isFinite(grid.floorSpacingMeters) ? Number(grid.floorSpacingMeters) : 1))).toFixed(2)} m</span>
              </div>
              <input
                type="range"
                data-testid="ruler-prop-grid-spacing-meters"
                min={0.25}
                max={5}
                step={0.25}
                value={Math.max(0.25, Math.min(5, Number.isFinite(grid.floorSpacingMeters) ? Number(grid.floorSpacingMeters) : 1))}
                onChange={(e) => rulerMgr.updatePerspectiveGrid({ enabled: true, floorSpacingMeters: Number(e.target.value) })}
                className="h-1.5 w-full accent-indigo-400"
              />
            </label>
          ) : (
            <label className="block space-y-0.5">
              <div className="flex justify-between text-[10px] text-neutral-400">
                <span>{t.rulers.gridDensityLabel}</span>
                <span className="font-mono text-neutral-200">{Math.round(grid.spacing || 80)} px</span>
              </div>
              <input
                type="range"
                data-testid="ruler-prop-grid-spacing"
                min={PERSPECTIVE_GRID_SPACING[0]}
                max={PERSPECTIVE_GRID_SPACING[1]}
                step={5}
                value={Math.round(grid.spacing || 80)}
                onChange={(e) => rulerMgr.updatePerspectiveGrid({ enabled: true, spacing: Number(e.target.value) })}
                className="h-1.5 w-full accent-indigo-400"
              />
            </label>
          )}

          <label className="block space-y-0.5">
            <div className="flex justify-between text-[10px] text-neutral-400">
              <span>{t.rulers.perspectiveGridOpacity}</span>
              <span className="font-mono text-neutral-200">{Math.round((grid.opacity ?? 0.35) * 100)}%</span>
            </div>
            <input
              type="range"
              min={PERSPECTIVE_GRID_OPACITY[0] * 100}
              max={PERSPECTIVE_GRID_OPACITY[1] * 100}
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
          <div className="flex items-center justify-between font-medium text-indigo-200">
            <span className="flex items-center gap-1.5"><Camera className="h-3.5 w-3.5" />{t.rulers.camera}</span>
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
          {!scene3dStore.unused() && <CameraShareChoice />}
          <LensControls id="ruler" camera={cam} canvasWidth={canvasWidth} canvasHeight={canvasHeight} locked={locked}
            onChange={(partial) => rulerMgr.updateCamera(partial)} onPreset={(id) => applyLensPreset(id, true)} />
        </div>
      )}
      {state.mode === 'perspective' && <PointsToCamera state={state} canvasWidth={canvasWidth} canvasHeight={canvasHeight} />}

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

      {state.mode === 'persp_ellipse' && (() => {
        const canSnapPlane = Boolean(perspectivePlaneAxes(state.perspective));
        const snapped = canSnapPlane && Boolean(state.perspEllipse.snapToPerspective);
        const activePlane = state.perspEllipse.plane ?? 'ground';
        return (
        <div className="space-y-1.5 rounded-lg border border-neutral-800 bg-neutral-900/60 p-2">
          <label className="flex items-center gap-1.5 text-[10px] text-neutral-300">
            <input
              type="checkbox"
              data-testid="ruler-prop-persp-ellipse-snap"
              disabled={!canSnapPlane}
              checked={snapped}
              onChange={(e) => rulerMgr.updatePerspEllipse({ snapToPerspective: e.target.checked, plane: activePlane })}
            />
            <span>{t.rulers.perspEllipseSnapPlane}</span>
          </label>
          {!canSnapPlane && (
            <p className="text-[10px] text-amber-300/90">{t.rulers.perspEllipseRectilinearOnly}</p>
          )}
          {snapped && (
            <div className="grid grid-cols-3 gap-1">
              {(['ground', 'left', 'right'] as const).map((plane) => {
                const label = plane === 'ground'
                  ? t.rulers.perspEllipsePlaneGround
                  : plane === 'left'
                    ? t.rulers.perspEllipsePlaneLeft
                    : t.rulers.perspEllipsePlaneRight;
                return (
                  <button
                    key={plane}
                    type="button"
                    data-testid={`ruler-prop-persp-ellipse-plane-${plane}`}
                    onClick={() => rulerMgr.updatePerspEllipse({ plane })}
                    className={`rounded px-1.5 py-1 text-[10px] ${
                      activePlane === plane ? 'bg-sky-600/45 text-sky-100 ring-1 ring-sky-400/60' : 'bg-neutral-800 text-neutral-300'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}
          {!snapped && (
            <>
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
            </>
          )}
          <label className="flex items-center gap-1.5 text-[10px] text-neutral-300">
            <input type="checkbox" checked={state.perspEllipse.showTangentBox !== false}
              onChange={(e) => rulerMgr.updatePerspEllipse({ showTangentBox: e.target.checked })} />
            <span>{t.rulers.perspEllipseTangentBox}</span>
          </label>
        </div>
        );
      })()}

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

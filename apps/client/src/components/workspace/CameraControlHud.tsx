import React, { useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Eye, Hand, RotateCcw } from 'lucide-react';
import type { EvaluatedCameraFrame, TransformKeyframe } from '@atelier/shared';
import { useI18n } from '../../context/I18nContext';
import { findAdjacentCameraKeyframe, type CameraControlMode, type CameraAxisLock } from './cameraOverlayLogic';

type Transform = EvaluatedCameraFrame['transform'];
const button = 'inline-flex h-8 sm:h-7 min-w-7 items-center justify-center gap-0.5 rounded-full px-1.5 hover:bg-white/15 disabled:opacity-30 aria-pressed:bg-sky-400 aria-pressed:text-slate-950';
const pill = 'flex max-w-full flex-wrap items-center justify-center gap-0.5 rounded-2xl border border-sky-300/25 bg-slate-950/95 p-0.5 sm:p-1 shadow-lg backdrop-blur-md';

export function CameraControlHud({
  mode, setMode, axisLock, setAxisLock, gesturePad, togglePad, tr, keyframes, currentFrame,
  onSelectFrame, onTogglePreview, live, commit, finish, busy,
}: {
  mode: CameraControlMode;
  setMode: (mode: CameraControlMode) => void;
  axisLock: CameraAxisLock;
  setAxisLock: (axis: CameraAxisLock) => void;
  gesturePad: boolean;
  togglePad: () => void;
  tr: Transform;
  keyframes: ReadonlyArray<TransformKeyframe> | null | undefined;
  currentFrame: number;
  onSelectFrame?: (frame: number) => void;
  onTogglePreview?: () => void;
  live: (tr: Transform) => void;
  commit: (tr: Transform) => void;
  finish: () => void;
  busy: boolean;
}) {
  const { t } = useI18n();
  const h = t.animation.cameraHud;
  const [collapsed, setCollapsed] = useState(false);
  const frame = Math.round(currentFrame);
  const prevKf = findAdjacentCameraKeyframe(keyframes, frame, -1);
  const nextKf = findAdjacentCameraKeyframe(keyframes, frame, 1);
  const keyed = keyframes?.some(k => Math.round(k.frame) === frame);
  const axisLabel = axisLock === 'none' ? h.axisFree : axisLock === 'x' ? h.axisLockX : h.axisLockY;
  const scaling = mode === 'scale';
  const degrees = Math.round(Math.atan2(Math.sin(tr.rotation), Math.cos(tr.rotation)) * 180 / Math.PI);
  const value = scaling ? Math.round(tr.scaleX * 100) : degrees;
  const adjust = (n: number) => scaling
    ? { ...tr, scaleX: n / 100, scaleY: n / 100 }
    : { ...tr, rotation: n * Math.PI / 180 };
  const collapseLabel = collapsed ? h.expandHud : h.collapseHud;

  return (
    <div data-testid="camera-control-hud"
      className="pointer-events-auto absolute bottom-2.5 sm:bottom-3 left-[calc(50%+26px)] sm:left-1/2 z-[22] flex w-max -translate-x-1/2 flex-col-reverse items-center gap-1 text-[11px] font-medium tabular-nums text-sky-50"
      style={{ maxWidth: 'min(calc(100vw - 68px), calc(100% - 12px))' }}
      onPointerDown={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
      <fieldset disabled={busy} className={pill + ' min-w-0'}>
        {!collapsed && <>
          {([['all', h.modeAll], ['move', h.modeMove], ['scale', h.modeScale], ['rotate', h.modeRotate]] as const)
            .map(([id, label]) => <button type="button" key={id} data-testid={`camera-mode-${id}`}
              className={button} aria-pressed={mode === id} onClick={() => setMode(id)}>{label}</button>)}
          <button type="button" data-testid="camera-axis-lock" title={axisLabel} aria-label={axisLabel}
            className={button + (axisLock !== 'none' ? ' bg-amber-400/25 text-amber-200' : '')}
            onClick={() => setAxisLock(axisLock === 'none' ? 'x' : axisLock === 'x' ? 'y' : 'none')}>
            {axisLock === 'none' ? 'XY' : axisLock.toUpperCase()}
          </button>
        </>}
        {(!collapsed || gesturePad) && <button type="button" className={button} data-testid="camera-hud-gesture-pad"
          aria-pressed={gesturePad} aria-label={h.gesturePad} title={h.gesturePadHint} onClick={togglePad}><Hand size={17}/></button>}
        {!collapsed && <>
          <div className="flex items-center">
            <button type="button" className={button} data-testid="camera-kf-prev" title={h.prevKeyframe} aria-label={h.prevKeyframe}
              disabled={prevKf === null || !onSelectFrame} onClick={() => prevKf !== null && onSelectFrame?.(prevKf)}><ChevronLeft size={16}/></button>
            <button type="button" className={button + (keyed ? ' bg-sky-400 text-slate-950' : '')} data-testid="camera-kf-badge"
              title={h.addKeyframe} onClick={() => commit(tr)}>◆ #{frame + 1}</button>
            <button type="button" className={button} data-testid="camera-kf-next" title={h.nextKeyframe} aria-label={h.nextKeyframe}
              disabled={nextKf === null || !onSelectFrame} onClick={() => nextKf !== null && onSelectFrame?.(nextKf)}><ChevronRight size={16}/></button>
          </div>
          {onTogglePreview && <button type="button" className={button} data-testid="camera-hud-preview"
            title={t.animation.cameraPreview} aria-label={t.animation.cameraPreview} onClick={onTogglePreview}><Eye size={17}/></button>}
          <button type="button" className={button} data-testid="camera-hud-reset" aria-label={h.resetCamera} title={h.resetCamera}
            onClick={() => commit({ ...tr, x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 })}><RotateCcw size={16}/></button>
        </>}
        <button type="button" className={button} data-testid="camera-hud-collapse" title={collapseLabel}
          aria-label={collapseLabel} aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
          {collapsed ? <>CAM<ChevronDown size={16}/></> : <ChevronUp size={16}/>}
        </button>
      </fieldset>
      {!collapsed && mode !== 'all' && <fieldset disabled={busy} className={pill + ' min-w-0 px-2'}>
        {mode === 'move' ? <>
          <span>X {Math.round(tr.x)} / Y {Math.round(tr.y)}</span>
          {([['left', '←', -10, 0], ['up', '↑', 0, -10], ['down', '↓', 0, 10], ['right', '→', 10, 0]] as const)
            .map(([id, arrow, dx, dy]) => <button type="button" key={id} className={button + ' text-base'}
              data-testid={`camera-nudge-${id}`} onClick={() => commit({ ...tr, x: tr.x + dx, y: tr.y + dy })}>{arrow}</button>)}
          <button type="button" className={button} data-testid="camera-reset-pos" title={h.resetCenter}
            onClick={() => commit({ ...tr, x: 0, y: 0 })}>0, 0</button>
        </> : <>
          <input type="range" className="h-8 sm:h-7 w-36 sm:w-40 min-w-16 touch-none accent-sky-400" data-testid={`camera-slider-${mode}`}
            aria-label={scaling ? h.modeScale : h.modeRotate} min={scaling ? 25 : -180} max={scaling ? 300 : 180}
            value={value} onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
            onChange={e => live(adjust(e.currentTarget.valueAsNumber))}
            onPointerUp={finish} onPointerCancel={finish} onKeyUp={finish} onBlur={() => { if (!busy) finish(); }}/>
          <span className="w-11 text-center font-mono">{value}{scaling ? '%' : '°'}</span>
          <button type="button" className={button + ' border border-sky-400/30 bg-sky-500/15 px-2 text-sky-200'} data-testid={`camera-reset-${mode}`}
            title={h.resetCamera} onClick={() => commit(adjust(scaling ? 100 : 0))}><RotateCcw size={11}/>{scaling ? '100%' : '0°'}</button>
        </>}
      </fieldset>}
    </div>
  );
}

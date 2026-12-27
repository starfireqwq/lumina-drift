import React, { useEffect, useRef, useState } from 'react';
import {
  STORYBOARD_ASPECT_PRESETS, formatStoryboardAspectLabel, parseStoryboardAspectInput,
  resolveStoryboardAspect, storyboardAspectKey, type StoryboardAspectSpec,
} from '@atelier/shared';
import { useI18n } from '../context/I18nContext';
import {
  createInitialCropRect, moveCropRect, resizeCropRectFromCorner, type CropCorner, type StoryboardCropRect,
} from '../engine/storyboardCapture';
import { loadStoryboardAspectHistory, recordStoryboardAspectHistory } from '../services/storyboardAspectHistory';

type Point = { x: number; y: number };
export interface StoryboardCaptureOverlayProps {
  open: boolean;
  cutLabel: string;
  canvasWidth: number;
  canvasHeight: number;
  storyboardAspectSpec?: StoryboardAspectSpec;
  cameraRect?: StoryboardCropRect | null;
  canvasToScreen: (cx: number, cy: number) => Point;
  screenToCanvas: (sx: number, sy: number) => Point;
  onConfirm: (result: { cropRect: StoryboardCropRect; aspect: number; spec: StoryboardAspectSpec }) => void;
  onCancel: () => void;
}

const corners: CropCorner[] = ['nw', 'ne', 'se', 'sw'];
const control = 'min-h-9 rounded-lg border border-neutral-600 bg-neutral-800 px-3 text-sm text-white hover:border-indigo-400';
const between = (a: Point, b: Point, k: number) => ({
  x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k,
});

export function StoryboardCaptureOverlay(props: StoryboardCaptureOverlayProps) {
  return props.open ? <CaptureSession {...props} /> : null;
}

function CaptureSession({
  cutLabel, canvasWidth: w, canvasHeight: h, storyboardAspectSpec, cameraRect,
  canvasToScreen, screenToCanvas, onConfirm, onCancel,
}: StoryboardCaptureOverlayProps) {
  const a = useI18n().t.storyboard.aspect;
  const follow = storyboardAspectSpec ?? STORYBOARD_ASPECT_PRESETS[0];
  const [choice, setChoice] = useState('followStoryboard');
  const [activeSpec, setSpec] = useState<StoryboardAspectSpec>(follow);
  const aspect = resolveStoryboardAspect(activeSpec, w, h);
  const [cropRect, setRect] = useState(() => createInitialCropRect(w, h, aspect));
  const [input, setInput] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [history] = useState(() => loadStoryboardAspectHistory());
  const [collapsed, setCollapsed] = useState(false);
  const [busy, setBusy] = useState(false);
  const drag = useRef<{ id: number; start: Point; rect: StoryboardCropRect; corner?: CropCorner } | null>(null);

  const apply = (spec: StoryboardAspectSpec, value: string) => {
    setChoice(value);
    setSpec(spec);
    setInvalid(false);
    setRect(createInitialCropRect(w, h, resolveStoryboardAspect(spec, w, h)));
  };
  const applyCustom = () => {
    const spec = parseStoryboardAspectInput(input);
    if (spec) apply(spec, 'custom');
    else setInvalid(true);
  };
  const confirmCapture = () => {
    if (busy) return;
    setBusy(true);
    if (activeSpec.mode !== 'canvas') recordStoryboardAspectHistory(activeSpec);
    onConfirm({ cropRect, aspect, spec: activeSpec });
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return;
      if (e.key === 'Enter' && e.target instanceof HTMLButtonElement && e.target.matches(':focus-visible') && !e.target.dataset.testid?.includes('handle-')) return;
      e.preventDefault();
      e.stopPropagation();
      if (busy || e.repeat) return;
      if (e.key === 'Escape') onCancel();
      else if (e.target instanceof HTMLInputElement && e.target.dataset.testid === 'storyboard-capture-custom-input') { applyCustom(); e.target.blur(); }
      else confirmCapture();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });

  const project = () => corners.map(c => canvasToScreen(
    cropRect.x + (c.endsWith('e') ? cropRect.width : 0),
    cropRect.y + (c.startsWith('s') ? cropRect.height : 0),
  ));
  const points = project();
  const [, refreshProjection] = useState(0);
  const [screen, setScreen] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  useEffect(() => {
    const resize = () => setScreen({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  useEffect(() => {
    let frame: number;
    const sync = () => {
      const next = project();
      if (next.some((p, i) => p.x !== points[i].x || p.y !== points[i].y)) refreshProjection(n => n + 1);
      frame = requestAnimationFrame(sync);
    };
    frame = requestAnimationFrame(sync);
    return () => cancelAnimationFrame(frame);
  });
  const [nw, ne, se, sw] = points;
  const center = between(nw, se, 0.5);
  const outline = points.map(p => p.x + ',' + p.y).join(' ');
  const begin = (e: React.PointerEvent, corner?: CropCorner) => {
    if (busy || drag.current || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, rect: cropRect, start: screenToCanvas(e.clientX, e.clientY), corner };
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId || busy) return;
    const p = screenToCanvas(e.clientX, e.clientY);
    const dx = p.x - d.start.x, dy = p.y - d.start.y;
    const r = d.rect;
    setRect(d.corner ? resizeCropRectFromCorner(r, d.corner,
      r.x + dx + (d.corner.endsWith('e') ? r.width : 0),
      r.y + dy + (d.corner.startsWith('s') ? r.height : 0), aspect, w, h)
      : moveCropRect(r, dx, dy, w, h));
  };
  const end = (e: React.PointerEvent) => {
    if (drag.current?.id === e.pointerId) drag.current = null;
  };
  return (
    <div data-testid="storyboard-capture-overlay" role="dialog" aria-modal="true" aria-label={a.captureTitle}
      className="fixed inset-0 z-[75] select-none overflow-hidden text-white"
      onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}>
      <svg className="absolute inset-0 h-full w-full touch-none">
        <path fill="rgba(0,0,0,0.58)" fillRule="evenodd"
          d={`M0 0 H${screen.width} V${screen.height} H0 Z M${outline} Z`} />
        <polygon data-testid="storyboard-capture-frame" points={outline} stroke="white" strokeWidth="1.5"
          fill="transparent" className="cursor-move touch-none" onPointerDown={e => begin(e)} />
        <g pointerEvents="none" stroke="white" strokeOpacity=".45">
          {[1 / 3, 2 / 3].map(k => {
            const top = between(nw, ne, k), bottom = between(sw, se, k);
            const left = between(nw, sw, k), right = between(ne, se, k);
            return <path key={k} d={`M${top.x} ${top.y}L${bottom.x} ${bottom.y} M${left.x} ${left.y}L${right.x} ${right.y}`} />;
          })}
          <path strokeOpacity=".9" d={`M${center.x - 9} ${center.y}h18 M${center.x} ${center.y - 9}v18`} />
        </g>
      </svg>
      <div className="pointer-events-none absolute -translate-x-1/2 whitespace-nowrap rounded-full bg-black/85 px-3 py-1 text-xs tabular-nums"
        style={{ left: Math.max(110, Math.min(screen.width - 110, center.x)), top: Math.max(4, Math.min(...points.map(p => p.y)) - 34) }}>
        {cutLabel} · {Math.round(cropRect.width)}×{Math.round(cropRect.height)} · {Number(aspect.toFixed(2))}:1
      </div>
      {corners.map((corner, i) => (
        <button key={corner} type="button" aria-label={corner.toUpperCase()} data-testid={'storyboard-capture-handle-' + corner}
          style={{ left: points[i].x, top: points[i].y, cursor: corner + '-resize' }}
          className="absolute grid h-9 w-9 -translate-x-1/2 -translate-y-1/2 touch-none place-items-center"
          onPointerDown={e => begin(e, corner)}>
          <span className="h-4 w-4 rounded-full border-2 border-white bg-indigo-500 shadow" />
        </button>
      ))}
      <fieldset disabled={busy} className={`absolute inset-x-2 mx-auto flex max-h-[42dvh] min-w-0 max-w-5xl flex-wrap items-center gap-2 overflow-y-auto rounded-xl border border-neutral-700 bg-neutral-950/95 p-2 shadow-xl ${collapsed ? 'bottom-2 w-fit' : 'top-2'}`}>
        <button type="button" className="mr-auto px-1 text-sm font-semibold" aria-expanded={!collapsed}
          onClick={() => setCollapsed(!collapsed)}>{a.captureTitle} {collapsed ? '▴' : '▾'}</button>
        <button type="button" data-testid="storyboard-capture-cancel" className={control} onClick={onCancel}>{a.cancelCapture}</button>
        <button type="button" data-testid="storyboard-capture-confirm" className={control + ' !bg-indigo-600'} onClick={confirmCapture}>{a.confirmCapture}</button>
        {!collapsed && <>
          <div className="flex w-full flex-wrap gap-2">
            <select aria-label={a.buttonLabel} data-testid="storyboard-capture-aspect-select"
              className={control + ' min-w-0 max-w-full flex-auto'} value={choice} onChange={e => {
                const id = e.target.value;
                e.currentTarget.blur();
                if (id === 'followStoryboard') return apply(follow, id);
                const preset = STORYBOARD_ASPECT_PRESETS.find(p => p.id === id);
                if (preset) apply({ ...preset, presetId: id }, id);
              }}>
              <option value="followStoryboard">{a.followStoryboard} · {formatStoryboardAspectLabel(follow, a.canvasDefault)}</option>
              {STORYBOARD_ASPECT_PRESETS.map(p => <option key={p.id} value={p.id}>{p.mode === 'canvas' ? a.fullCanvas : p.id}</option>)}
              {choice === 'custom' && <option value="custom">{formatStoryboardAspectLabel(activeSpec)}</option>}
            </select>
            <input data-testid="storyboard-capture-custom-input" aria-label={a.customTitle} placeholder="2.39:1 / 2048×858"
              className={control + ' w-40 min-w-0 flex-auto'} value={input} onChange={e => { setInput(e.target.value); setInvalid(false); }} />
            <button type="button" data-testid="storyboard-capture-apply-custom" className={control} onClick={applyCustom}>{a.applyBtn}</button>
            {cameraRect && <button type="button" data-testid="storyboard-capture-align-camera" className={control}
              onClick={() => setRect(createInitialCropRect(w, h, aspect, cameraRect))}>{a.alignCamera}</button>}
          </div>
          {invalid && <span role="alert" className="text-xs text-rose-300">{a.invalidRange}</span>}
          {!!history.length && <div className="flex w-full items-center gap-2 overflow-x-auto whitespace-nowrap text-xs">
            {a.recentTitle}
            {history.map(spec => <button type="button" key={storyboardAspectKey(spec)} className={control}
              onClick={() => apply(spec, 'custom')}>{formatStoryboardAspectLabel(spec)}</button>)}
          </div>}
          <small className="text-neutral-300">{a.captureHint}</small>
        </>}
      </fieldset>
    </div>
  );
}

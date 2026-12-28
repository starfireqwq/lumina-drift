import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CANVAS_MIN_DIMENSION as MIN, CANVAS_MAX_DIMENSION as MAX,
  INFINITE_WORLD_COORD_LIMIT as LIMIT, type InfiniteExportFrame,
} from '@atelier/shared';
import { ChevronUp, Crosshair, Frame, Grid3X3, Maximize2, Crop, LocateFixed } from 'lucide-react';
import type { CanvasViewport, ViewportState } from '../../engine/Viewport';
import { canvasPointToScreen, screenPointToCanvas, type WorldRect } from '../../utils/navigatorMath';
import { useI18n } from '../../context/I18nContext';

const integer = (n: number) => Number.isNaN(n) ? 0 : Math.round(n);
const dimension = (n: number) => Math.max(MIN, Math.min(MAX, integer(n)));
const coordinate = (n: number) => Math.max(-LIMIT, Math.min(LIMIT, integer(n)));

export function normalizeExportFrame(frame: InfiniteExportFrame): InfiniteExportFrame {
  return { x: coordinate(frame.x), y: coordinate(frame.y), width: dimension(frame.width), height: dimension(frame.height) };
}

// A saved frame must also keep its far edges inside the renderable world.
function visibleFrame(value: InfiniteExportFrame) {
  const rect = normalizeExportFrame(value);
  return { ...rect, x: Math.min(rect.x, LIMIT - rect.width), y: Math.min(rect.y, LIMIT - rect.height) };
}

export function computeConvertToFixedParams(targetRect: WorldRect, padding = 0) {
  const pad = Math.max(0, integer(padding));
  const rect = normalizeExportFrame({
    x: targetRect.x - pad, y: targetRect.y - pad,
    width: targetRect.width + pad * 2, height: targetRect.height + pad * 2,
  });
  return { width: rect.width, height: rect.height, offsetX: -rect.x || 0, offsetY: -rect.y || 0 };
}

// Keep the same getter alive across pointer updates, project saves and mode undo.
export function useInfiniteExportFrame(canvasId: string | undefined, saved?: InfiniteExportFrame | null) {
  const store = useMemo(() => {
    const key = 'infinite-export-frame:' + canvasId;
    let frame = saved ? visibleFrame(saved) : null;
    try {
      const raw = canvasId ? localStorage.getItem(key) : null;
      if (raw !== null) {
        const value = JSON.parse(raw);
        if (value === null) frame = null;
        else if ([value.x, value.y, value.width, value.height].every(Number.isFinite)) frame = visibleFrame(value);
      }
    } catch { /* The project copy remains available in private mode. */ }
    return { frame, key };
  }, [canvasId]);
  const [, refresh] = useState(0);
  const save = (frame: InfiniteExportFrame | null) => {
    store.frame = frame;
    try { localStorage.setItem(store.key, JSON.stringify(frame)); } catch { /* Save with the project. */ }
    refresh(n => n + 1);
  };
  return { store, save };
}

export function fitWorldRect(
  viewport: CanvasViewport, canvas: { width: number; height: number }, screen: { width: number; height: number },
  bounds: WorldRect | null, frameOnly = false,
) {
  const { rotation, zoom: current } = viewport.getState();
  const cos = Math.abs(Math.cos(rotation)), sin = Math.abs(Math.sin(rotation));
  const availableHeight = frameOnly ? Math.max(screen.height / 2, screen.height - 240) : screen.height;
  const zoom = bounds ? Math.min(frameOnly ? current : Infinity,
    screen.width * 0.9 / (bounds.width * cos + bounds.height * sin),
    availableHeight * 0.9 / (bounds.height * cos + bounds.width * sin)) : 1;
  // Viewport derives its minimum zoom from the nominal dimensions. Temporarily
  // use the full extent to fit distant quadrants below its usual 5% floor.
  if (zoom < 0.05) viewport.setCanvasDimensions(screen.width / zoom, screen.height / zoom);
  try { viewport.setState({ zoom }); }
  finally { if (zoom < 0.05) viewport.setCanvasDimensions(canvas.width, canvas.height); }
  viewport.panToCanvasPoint(bounds ? bounds.x + bounds.width / 2 : 0, bounds ? bounds.y + bounds.height / 2 : 0,
    screen.width, screen.height);
}

interface ViewProps {
  state: ViewportState;
  width: number;
  height: number;
  onFrame: (frame: InfiniteExportFrame) => void;
}

interface ToolbarProps extends ViewProps {
  viewWidth: number;
  viewHeight: number;
  frame: InfiniteExportFrame | null;
  grid: boolean;
  topRowOccupied?: boolean;
  onGrid: () => void;
  onOrigin: () => void;
  onFit: () => void;
  onDisableFrame: () => void;
  onConvert: () => void;
}

const toolbarKey = 'infinite-toolbar-expanded';

function getToolbarStorage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

export function readInfiniteToolbarExpanded(storage?: Pick<Storage, 'getItem'> | null): boolean {
  try { return storage?.getItem(toolbarKey) === 'true'; } catch { return false; }
}

export function writeInfiniteToolbarExpanded(expanded: boolean, storage?: Pick<Storage, 'setItem'> | null): void {
  try { storage?.setItem(toolbarKey, String(expanded)); } catch { /* Keep the in-memory preference. */ }
}

export function InfiniteCanvasToolbar(props: ToolbarProps) {
  const { t: { infiniteCanvas: labels } } = useI18n();
  const { state, width, height, viewWidth, viewHeight, frame, onFrame } = props;
  const toolbar = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(() => readInfiniteToolbarExpanded(getToolbarStorage()));
  const changeExpanded = React.useCallback((next: boolean) => {
    setExpanded(next);
    writeInfiniteToolbarExpanded(next, getToolbarStorage());
  }, []);

  useEffect(() => {
    if (!expanded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      changeExpanded(false);
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && toolbar.current?.contains(target)) return;
      if (target instanceof Element && target.closest('[data-corner]')) return;
      changeExpanded(false);
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [expanded, changeExpanded]);

  const center = screenPointToCanvas(viewWidth / 2, viewHeight / 2, state, width, height);
  const place = (w: number, h: number) => onFrame(visibleFrame({
    x: center.x - w / 2, y: center.y - h / 2, width: w, height: h,
  }));
  const button = (id: string, label: string, icon: React.ReactNode, action: () => void, pressed?: boolean) => (
    <button type="button" data-testid={id} title={label} aria-label={label} aria-pressed={pressed}
      className="flex size-8 shrink-0 items-center justify-center rounded-full hover:bg-white/15 aria-pressed:bg-indigo-600 [&_svg]:size-4"
      onClick={action}>{icon}</button>
  );
  return (
    <div ref={toolbar} className={`absolute z-30 flex w-max max-w-[96%] select-none flex-col items-center gap-1 text-xs text-white ${expanded ? 'left-1/2 -translate-x-1/2' : 'right-3 sm:left-3 sm:right-auto'} ${props.topRowOccupied ? 'top-14' : 'top-3 max-sm:top-14'}`}
      onPointerDown={e => e.stopPropagation()} onPointerMove={e => e.stopPropagation()} onPointerUp={e => e.stopPropagation()}
      onDoubleClick={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}>
      {!expanded ? (
        <button type="button" data-testid="infinite-toolbar-toggle" aria-expanded={false}
          aria-label={labels.expand} title={labels.expand} onClick={() => changeExpanded(true)}
          className="relative flex size-8 items-center justify-center rounded-full bg-neutral-900/80 text-lg text-indigo-300 shadow-lg hover:bg-neutral-900">
          ∞
          {frame && <span aria-hidden="true" className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-indigo-400" />}
        </button>
      ) : <>
        <div className="flex max-w-full items-center rounded-full bg-neutral-900/95 px-2 py-1 shadow-lg">
          <span className="shrink-0 whitespace-nowrap text-indigo-300" title={labels.infinite}>∞ <span className="max-sm:hidden">{labels.infinite}</span></span>
          <span className="mx-1.5 shrink-0 whitespace-nowrap font-mono text-[10px]">({Math.round(center.x)}, {Math.round(center.y)})</span>
          {button('infinite-grid-toggle', labels.grid, <Grid3X3 />, props.onGrid, props.grid)}
          {button('infinite-origin-btn', labels.origin, <Crosshair />, props.onOrigin)}
          {button('infinite-fit-content-btn', labels.fit, <Maximize2 />, props.onFit)}
          {button('infinite-export-frame-toggle', labels.frame, <Frame />, frame ? props.onDisableFrame : () => place(1920, 1080), !!frame)}
          {button('infinite-convert-fixed-btn', labels.convert, <Crop />, props.onConvert)}
          {button('infinite-toolbar-collapse', labels.collapse, <ChevronUp />, () => changeExpanded(false))}
        </div>
        {frame && <div className="flex max-w-full flex-wrap items-center justify-center rounded-xl bg-neutral-900/95 px-1 shadow-lg">
          {[[1920, 1080], [2048, 2048], [2480, 3508]].map(([w, h]) =>
            <button key={w} type="button" className="whitespace-nowrap rounded-lg px-1.5 py-2 text-[11px] hover:bg-white/15"
              onClick={() => place(w, h)}>{w}×{h}</button>)}
          {button('infinite-frame-center', labels.center, <LocateFixed />, () => place(frame.width, frame.height))}
        </div>}
      </>}
    </div>
  );
}

export function InfiniteExportFrameOverlay({ state, width, height, frame, onFrame }: ViewProps & { frame: InfiniteExportFrame }) {
  const { t: { infiniteCanvas: labels } } = useI18n();
  const [draft, setDraft] = useState<InfiniteExportFrame | null>(null);
  const drag = useRef<{ id: number; corner: number; x: number; y: number; start: InfiniteExportFrame } | null>(null);
  const { x, y, width: w, height: h } = draft ?? frame;
  const project = (cx: number, cy: number) => canvasPointToScreen(cx, cy, state, width, height);
  const points = [project(x, y), project(x + w, y), project(x + w, y + h), project(x, y + h)];
  const moveHandle = project(x + w / 2, y);
  if (w * state.zoom < 184) {
    moveHandle.y = Math.min(...points.map(p => p.y)) - 24;
  }
  const local = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return screenPointToCanvas(e.clientX - rect.left, e.clientY - rect.top, state, width, height);
  };
  const update = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    e.stopPropagation();
    const p = local(e), s = d.start;
    const dx = Math.round(p.x - d.x), dy = Math.round(p.y - d.y);
    if (d.corner === -1) return visibleFrame({ ...s, x: s.x + dx, y: s.y + dy });
    const left = d.corner === 0 || d.corner === 3, top = d.corner < 2;
    const width = dimension(s.width + (left ? -dx : dx)), height = dimension(s.height + (top ? -dy : dy));
    return visibleFrame({ width, height, x: left ? s.x + s.width - width : s.x, y: top ? s.y + s.height - height : s.y });
  };
  const handle = (corner: number, p: { x: number; y: number }) => (
    <g key={corner} transform={`translate(${p.x} ${p.y})`} data-corner={corner} pointerEvents="all"
      className={corner < 0 ? 'cursor-move' : corner % 2 ? 'cursor-nesw-resize' : 'cursor-nwse-resize'}>
      <title>{corner < 0 ? labels.move : labels.resize}</title>
      {corner < 0 ? <>
        <rect x="-72" y="-14" width="144" height="28" rx="8" fill="#3730a3" />
        <text textAnchor="middle" y="4" fontSize="12" fill="white">{w} × {h} px</text>
      </> : <>
        <circle r="16" fill="transparent" />
        <circle r="6" fill="white" stroke="#4f46e5" strokeWidth="2" />
      </>}
    </g>
  );
  return (
    <svg className="pointer-events-none absolute inset-0 z-20 size-full touch-none select-none" aria-label={labels.frame}
      onPointerDown={e => {
        const target = (e.target as Element).closest('[data-corner]');
        if (!target || e.button !== 0 || drag.current) return;
        e.preventDefault(); e.stopPropagation();
        drag.current = { id: e.pointerId, corner: Number(target.getAttribute('data-corner')), ...local(e), start: frame };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={e => { const next = update(e); if (next) setDraft(next); }}
      onPointerUp={e => {
        const next = update(e);
        if (next) { drag.current = null; setDraft(null); onFrame(next); }
      }}
      onPointerCancel={e => {
        if (drag.current?.id === e.pointerId) { e.stopPropagation(); drag.current = null; setDraft(null); }
      }}
      onLostPointerCapture={e => { if (drag.current?.id === e.pointerId) { drag.current = null; setDraft(null); } }}>
      <polygon points={points.map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke="#312e81" strokeWidth="3" />
      <polygon points={points.map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke="white" strokeWidth="2" strokeDasharray="8 5" />
      {points.map((p, i) => handle(i, p))}
      {handle(-1, moveHandle)}
    </svg>
  );
}

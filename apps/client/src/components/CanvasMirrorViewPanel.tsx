/**
 * 同步檢視窗 (New View): a second, local-only live view of the same canvas.
 * It draws the low-res composite proxy the navigator already keeps (one shared Pixi render, refreshed
 * at most every MIRROR_REFRESH_MS while the layers change) with its own zoom / pan, a horizontal
 * flip, a Rec.709 value check, paper on/off and composition guides. Nothing here touches the room.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Contrast, FlipHorizontal2, Grid3X3, Maximize2, MonitorSmartphone, StickyNote, ZoomIn, ZoomOut } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { ownerWindowOf } from './workspace/panelPopout';
import {
  DEFAULT_MIRROR_VIEW,
  MIRROR_PROXY_MAX_SIDE,
  applyRec709Grayscale,
  clampMirrorZoom,
  computeMirrorTransform,
  flipMirrorView,
  loadMirrorPrefs,
  mirrorCanvasToScreen,
  mirrorGuideLines,
  mirrorRefreshDelay,
  panMirrorBy,
  saveMirrorPrefs,
  zoomMirrorAt,
  type MirrorSize,
  type MirrorViewPrefs,
  type MirrorViewState,
} from './workspace/mirrorViewUtils';

export interface CanvasMirrorViewPanelProps {
  canvasWidth: number;
  canvasHeight: number;
  /** Copies the shared low-res proxy into `target` (see LayerManager.renderNavigatorPreview) */
  renderPreview: (target: HTMLCanvasElement, maxSide: number, options?: { paper?: boolean }) => boolean;
  /** Calls `refresh` whenever the visible layers change */
  subscribePreview: (refresh: () => void) => () => void;
  /** Keeps the shared proxy at least this sharp while the panel is open */
  retainResolution?: (maxSide: number) => () => void;
  /** Changes when the canvas engine (re)starts */
  previewRevision?: number;
}

const storage = () => (typeof localStorage === 'undefined' ? null : localStorage);

let checkerTile: HTMLCanvasElement | null = null;
const getCheckerTile = () => {
  if (checkerTile) return checkerTile;
  const tile = document.createElement('canvas');
  tile.width = tile.height = 16;
  const ctx = tile.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#c0c0c0';
    ctx.fillRect(0, 0, 16, 16);
    ctx.fillStyle = '#e0e0e0';
    ctx.fillRect(0, 0, 8, 8);
    ctx.fillRect(8, 8, 8, 8);
  }
  checkerTile = tile;
  return tile;
};

export function CanvasMirrorViewPanel({
  canvasWidth, canvasHeight, renderPreview, subscribePreview, retainResolution, previewRevision,
}: CanvasMirrorViewPanelProps) {
  const { t } = useI18n();
  const labels = t.mirrorView;
  const rootRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const proxyRef = useRef<HTMLCanvasElement | null>(null);
  const grayRef = useRef<HTMLCanvasElement | null>(null);
  const [prefs, setPrefs] = useState<MirrorViewPrefs>(() => loadMirrorPrefs(storage()));
  const [view, setView] = useState<MirrorViewState>(DEFAULT_MIRROR_VIEW);
  const [size, setSize] = useState<MirrorSize>({ w: 0, h: 0 });
  const prefsRef = useRef(prefs);
  const viewRef = useRef(view);
  const sizeRef = useRef(size);
  prefsRef.current = prefs;
  viewRef.current = view;
  sizeRef.current = size;
  const statsRef = useRef({ proxyFrames: 0, draws: 0 });
  const drawRafRef = useRef(0);
  const refreshRef = useRef<() => void>(() => {});
  const canvasSize = { w: canvasWidth, h: canvasHeight };

  useEffect(() => saveMirrorPrefs(prefs, storage()), [prefs]);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const measure = () => {
      const rect = host.getBoundingClientRect();
      setSize((prev) => (prev.w === Math.round(rect.width) && prev.h === Math.round(rect.height)
        ? prev : { w: Math.round(rect.width), h: Math.round(rect.height) }));
    };
    measure();
    // 獨立視窗: observe from the window the panel lives in
    const Observer = ownerWindowOf(host).ResizeObserver;
    if (typeof Observer === 'undefined') return;
    const observer = new Observer(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  const updateGray = useCallback(() => {
    const proxy = proxyRef.current;
    if (!proxy?.width || !proxy.height) return;
    const gray = grayRef.current ??= document.createElement('canvas');
    if (gray.width !== proxy.width) gray.width = proxy.width;
    if (gray.height !== proxy.height) gray.height = proxy.height;
    const ctx = gray.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.clearRect(0, 0, gray.width, gray.height);
    ctx.drawImage(proxy, 0, 0);
    const image = ctx.getImageData(0, 0, gray.width, gray.height);
    applyRec709Grayscale(image.data);
    ctx.putImageData(image, 0, 0);
  }, []);

  const draw = useCallback(() => {
    drawRafRef.current = 0;
    const canvas = canvasRef.current;
    const { w, h } = sizeRef.current;
    if (!canvas || w < 2 || h < 2) return;
    const dpr = Math.min(2, ownerWindowOf(canvas).devicePixelRatio || 1);
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw) canvas.width = pw;
    if (canvas.height !== ph) canvas.height = ph;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { grayscale, paper, guides } = prefsRef.current;
    const state = viewRef.current;
    const doc = { w: canvasWidth, h: canvasHeight };
    const { a, d, e, f } = computeMirrorTransform({ w, h }, doc, state);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pw, ph);
    // The canvas rectangle on screen (a < 0 when flipped)
    const x0 = Math.min(e, e + a * doc.w);
    const x1 = Math.max(e, e + a * doc.w);
    const y0 = f;
    const y1 = f + d * doc.h;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!paper) {
      const pattern = ctx.createPattern(getCheckerTile(), 'repeat');
      if (pattern) {
        ctx.fillStyle = pattern;
        ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      }
    }
    const source = grayscale ? grayRef.current : proxyRef.current;
    if (source?.width && source.height) {
      ctx.setTransform(a * dpr, 0, 0, d * dpr, e * dpr, f * dpr);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'medium';
      ctx.drawImage(source, 0, 0, doc.w, doc.h);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, Math.round(x1 - x0) - 1, Math.round(y1 - y0) - 1);
    if (guides) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0, y0, x1 - x0, y1 - y0);
      ctx.clip();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = 'rgba(129,140,248,0.85)';
      ctx.beginPath();
      for (const [from, to] of mirrorGuideLines(doc)) {
        const p = mirrorCanvasToScreen({ w, h }, doc, state, from);
        const q = mirrorCanvasToScreen({ w, h }, doc, state, to);
        ctx.moveTo(Math.round(p.x) + 0.5, Math.round(p.y) + 0.5);
        ctx.lineTo(Math.round(q.x) + 0.5, Math.round(q.y) + 0.5);
      }
      ctx.stroke();
      ctx.restore();
    }
    statsRef.current.draws++;
    const root = rootRef.current;
    if (root) {
      root.dataset.draws = String(statsRef.current.draws);
      root.dataset.proxyFrames = String(statsRef.current.proxyFrames);
      root.dataset.proxySize = proxyRef.current ? `${proxyRef.current.width}x${proxyRef.current.height}` : '0x0';
    }
  }, [canvasWidth, canvasHeight]);

  const requestDraw = useCallback(() => {
    if (!drawRafRef.current) drawRafRef.current = requestAnimationFrame(draw);
  }, [draw]);
  useEffect(() => () => cancelAnimationFrame(drawRafRef.current), []);

  // The proxy: refreshed on layer changes, at most every MIRROR_REFRESH_MS (15–20 fps)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = -Infinity;
    let disposed = false;
    const release = retainResolution?.(MIRROR_PROXY_MAX_SIDE);
    const refresh = () => {
      if (timer !== undefined || disposed) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (disposed) return;
        last = performance.now();
        const proxy = proxyRef.current ??= document.createElement('canvas');
        if (!renderPreview(proxy, MIRROR_PROXY_MAX_SIDE, { paper: prefsRef.current.paper })) return;
        statsRef.current.proxyFrames++;
        if (prefsRef.current.grayscale) updateGray();
        requestDraw();
      }, mirrorRefreshDelay(last, performance.now()));
    };
    refreshRef.current = refresh;
    const unsubscribe = subscribePreview(refresh);
    refresh();
    return () => {
      disposed = true;
      unsubscribe();
      clearTimeout(timer);
      release?.();
    };
    // previewRevision: a restarted engine is a new LayerManager, which needs its own resolution hold
  }, [renderPreview, subscribePreview, retainResolution, requestDraw, updateGray, previewRevision]);
  useEffect(() => refreshRef.current(), [prefs.paper]);
  useEffect(() => {
    if (prefs.grayscale) updateGray();
    requestDraw();
  }, [prefs.grayscale, prefs.guides, updateGray, requestDraw]);
  useEffect(() => requestDraw(), [view, size, requestDraw]);

  // Wheel zoom needs a non-passive listener (React's wheel handler cannot prevent scrolling)
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = host.getBoundingClientRect();
      const factor = Math.exp(-Math.max(-120, Math.min(120, event.deltaY)) * 0.0025);
      const anchor = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      setView((prev) => zoomMirrorAt(sizeRef.current, { w: canvasWidth, h: canvasHeight }, prev, factor, anchor));
    };
    host.addEventListener('wheel', onWheel, { passive: false });
    return () => host.removeEventListener('wheel', onWheel);
  }, [canvasWidth, canvasHeight]);

  // Drag to pan; two fingers pinch-zoom around their midpoint
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ distance: number; mid: { x: number; y: number } } | null>(null);
  const localPoint = (event: ReactPointerEvent) => {
    const rect = hostRef.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* no capture */ }
    pointersRef.current.set(event.pointerId, localPoint(event));
    if (pointersRef.current.size === 2) {
      const [p, q] = [...pointersRef.current.values()];
      pinchRef.current = { distance: Math.hypot(p.x - q.x, p.y - q.y) || 1, mid: { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 } };
    }
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const prev = pointersRef.current.get(event.pointerId);
    if (!prev) return;
    const next = localPoint(event);
    pointersRef.current.set(event.pointerId, next);
    if (pointersRef.current.size >= 2 && pinchRef.current) {
      const [p, q] = [...pointersRef.current.values()];
      const distance = Math.hypot(p.x - q.x, p.y - q.y) || 1;
      const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      const pinch = pinchRef.current;
      setView((state) => panMirrorBy(
        zoomMirrorAt(sizeRef.current, { w: canvasWidth, h: canvasHeight }, state, distance / pinch.distance, pinch.mid),
        mid.x - pinch.mid.x, mid.y - pinch.mid.y,
      ));
      pinchRef.current = { distance, mid };
      return;
    }
    setView((state) => panMirrorBy(state, next.x - prev.x, next.y - prev.y));
  };
  const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(event.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
  };

  const fit = () => setView((state) => ({ ...DEFAULT_MIRROR_VIEW, flipX: state.flipX }));
  const zoomBy = (factor: number) => setView((state) => zoomMirrorAt(size, canvasSize, state, factor, { x: size.w / 2, y: size.h / 2 }));
  const toggle = (key: keyof MirrorViewPrefs) => setPrefs((prev) => ({ ...prev, [key]: !prev[key] }));
  const zoomPct = Math.round(clampMirrorZoom(view.zoom) * 100);
  const toggleBtn = (on: boolean) => `atelier-icon-btn h-6 w-6 shrink-0 border ${on ? 'border-transparent' : 'border-neutral-700/70'}`;

  return (
    <div ref={rootRef} data-testid="mirror-view-panel" data-flip={view.flipX ? 'true' : 'false'}
      data-gray={prefs.grayscale ? 'true' : 'false'} data-paper={prefs.paper ? 'true' : 'false'} data-guides={prefs.guides ? 'true' : 'false'}
      data-zoom={zoomPct} className="flex h-full min-h-[180px] w-full min-w-0 flex-col bg-atelier-panel text-xs">
      <div className="atelier-mirror-bar flex shrink-0 flex-wrap items-center gap-0.5 border-b border-atelier-border px-1.5 py-1">
        <button type="button" data-testid="mirror-flip" aria-pressed={view.flipX} title={labels.flip} aria-label={labels.flip}
          onClick={() => setView(flipMirrorView)} className={toggleBtn(view.flipX)}><FlipHorizontal2 className="h-3.5 w-3.5" /></button>
        <button type="button" data-testid="mirror-gray" aria-pressed={prefs.grayscale} title={labels.grayscale} aria-label={labels.grayscale}
          onClick={() => toggle('grayscale')} className={toggleBtn(prefs.grayscale)}><Contrast className="h-3.5 w-3.5" /></button>
        <button type="button" data-testid="mirror-paper" aria-pressed={prefs.paper} title={labels.paper} aria-label={labels.paper}
          onClick={() => toggle('paper')} className={toggleBtn(prefs.paper)}><StickyNote className="h-3.5 w-3.5" /></button>
        <button type="button" data-testid="mirror-guides" aria-pressed={prefs.guides} title={labels.guides} aria-label={labels.guides}
          onClick={() => toggle('guides')} className={toggleBtn(prefs.guides)}><Grid3X3 className="h-3.5 w-3.5" /></button>
        <div className="ml-auto flex items-center gap-0.5">
          <button type="button" data-testid="mirror-zoom-out" title={labels.zoomOut} aria-label={labels.zoomOut}
            onClick={() => zoomBy(0.8)} className="atelier-icon-btn h-6 w-6 shrink-0"><ZoomOut className="h-3.5 w-3.5" /></button>
          <button type="button" data-testid="mirror-fit" title={labels.fit} aria-label={labels.fit} onClick={fit}
            className="h-6 min-w-[2.75rem] shrink-0 rounded-md px-1 text-center text-[10px] tabular-nums text-neutral-300 hover:bg-neutral-800">
            {labels.zoomValue.replace('{pct}', String(zoomPct))}
          </button>
          <button type="button" data-testid="mirror-zoom-in" title={labels.zoomIn} aria-label={labels.zoomIn}
            onClick={() => zoomBy(1.25)} className="atelier-icon-btn h-6 w-6 shrink-0"><ZoomIn className="h-3.5 w-3.5" /></button>
          <button type="button" title={labels.fit} aria-label={labels.fit} onClick={fit}
            className="atelier-icon-btn h-6 w-6 shrink-0"><Maximize2 className="h-3.5 w-3.5" /></button>
          <span title={labels.localOnly} aria-label={labels.localOnly} className="flex h-6 w-5 shrink-0 items-center justify-center text-emerald-400/80">
            <MonitorSmartphone className="h-3 w-3" aria-hidden />
          </span>
        </div>
      </div>
      <div ref={hostRef} data-testid="mirror-view-host" role="img" aria-label={labels.canvasAria}
        className="relative min-h-0 flex-1 cursor-grab overflow-hidden bg-neutral-950/60 active:cursor-grabbing"
        style={{ touchAction: 'none' }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerEnd} onPointerCancel={onPointerEnd}
        onDoubleClick={fit}>
        <canvas ref={canvasRef} data-testid="mirror-view-canvas" className="absolute inset-0 h-full w-full" />
      </div>
    </div>
  );
}

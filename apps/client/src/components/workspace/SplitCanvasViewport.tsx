/**
 * Split-View Multi-Viewport Live Mirror Panel (M7.2)
 *
 * Docked beside the main canvas so artists can zoom deep into lineart/details
 * while watching a synchronized 100% overview, horizontally flipped composition check,
 * grayscale value check, or high-contrast silhouette check with independent pan & zoom.
 */

import React, { useEffect, useRef, useState } from 'react';
import { Contrast, FlipHorizontal2, Maximize2, Sparkles, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';

export type SplitViewCheckMode = 'normal' | 'mirror' | 'grayscale' | 'silhouette';

interface SplitCanvasViewportProps {
  renderPreview: (target: HTMLCanvasElement, maxSide: number, options?: { paper?: boolean }) => boolean;
  subscribePreview: (refresh: () => void) => () => void;
  widthPercent: number;
  onResizePercent: (next: number) => void;
  onClose: () => void;
}

export const SplitCanvasViewport: React.FC<SplitCanvasViewportProps> = ({
  renderPreview,
  subscribePreview,
  widthPercent,
  onResizePercent,
  onClose,
}) => {
  const { t } = useI18n();
  const m7 = t.m7;
  const viewCanvasRef = useRef<HTMLCanvasElement>(null);
  const proxyCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<SplitViewCheckMode>('normal');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [tick, setTick] = useState(0);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  useEffect(() => {
    const unsub = subscribePreview(() => setTick((n) => n + 1));
    // Also refresh once shortly after mount in case layers settled
    const timer = window.setTimeout(() => setTick((n) => n + 1), 120);
    return () => {
      unsub();
      window.clearTimeout(timer);
    };
  }, [subscribePreview]);

  useEffect(() => {
    const dst = viewCanvasRef.current;
    const stage = stageRef.current;
    if (!dst || !stage) return;

    if (!proxyCanvasRef.current) proxyCanvasRef.current = document.createElement('canvas');
    const proxy = proxyCanvasRef.current;
    const ok = renderPreview(proxy, 960, { paper: true });

    const rect = stage.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cw = Math.max(80, Math.round(rect.width * dpr));
    const ch = Math.max(80, Math.round(rect.height * dpr));
    if (dst.width !== cw || dst.height !== ch) {
      dst.width = cw;
      dst.height = ch;
    }
    const ctx = dst.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#12131a';
    ctx.fillRect(0, 0, cw, ch);

    if (!ok || proxy.width === 0 || proxy.height === 0) return;

    const fit = Math.min((cw - 24) / proxy.width, (ch - 24) / proxy.height);
    const drawW = proxy.width * fit * zoom;
    const drawH = proxy.height * fit * zoom;

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (mode === 'grayscale') {
      ctx.filter = 'grayscale(100%)';
    } else if (mode === 'silhouette') {
      ctx.filter = 'grayscale(100%) contrast(280%)';
    } else {
      ctx.filter = 'none';
    }
    ctx.translate(cw / 2 + pan.x * dpr, ch / 2 + pan.y * dpr);
    if (mode === 'mirror') ctx.scale(-1, 1);
    ctx.drawImage(proxy, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();
  }, [renderPreview, mode, zoom, pan, tick, widthPercent]);

  const startResizeSplitter = (e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startPct = widthPercent;
    const totalW = Math.max(400, window.innerWidth);
    const onMove = (ev: PointerEvent) => {
      const deltaPct = ((startX - ev.clientX) / totalW) * 100;
      onResizePercent(Math.max(22, Math.min(55, Math.round((startPct + deltaPct) * 10) / 10)));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return (
    <div
      data-testid="split-canvas-viewport"
      style={{ width: `${widthPercent}%` }}
      className="relative flex h-full shrink-0 flex-col border-l border-neutral-700/80 bg-neutral-950 select-none"
    >
      {/* Draggable splitter handle */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={m7.splitResize}
        onPointerDown={startResizeSplitter}
        className="absolute inset-y-0 -left-1.5 z-20 w-3 cursor-col-resize hover:bg-indigo-500/30"
      />

      {/* Header controls */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 border-b border-neutral-800 bg-neutral-900/90 px-2 py-1 text-[11px] text-neutral-200">
        <span className="truncate font-semibold text-neutral-100">{m7.splitViewTitle}</span>
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {([
            ['normal', m7.splitNormal, Maximize2],
            ['mirror', m7.splitMirror, FlipHorizontal2],
            ['grayscale', m7.splitGrayscale, Contrast],
            ['silhouette', m7.splitSilhouette, Sparkles],
          ] as Array<[SplitViewCheckMode, string, React.ComponentType<{ className?: string }>]>).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              data-testid={`split-mode-${id}`}
              aria-pressed={mode === id}
              title={label}
              onClick={() => setMode(id)}
              className={`rounded p-1 transition-colors ${
                mode === id ? 'bg-indigo-600 text-white' : 'text-neutral-400 hover:bg-neutral-800 hover:text-white'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
            </button>
          ))}
          <button
            type="button"
            title={m7.splitZoomOut}
            onClick={() => setZoom((z) => Math.max(0.4, Math.round((z / 1.25) * 100) / 100))}
            className="rounded p-1 text-neutral-400 hover:bg-neutral-800 hover:text-white"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title={m7.splitZoomIn}
            onClick={() => setZoom((z) => Math.min(4, Math.round((z * 1.25) * 100) / 100))}
            className="rounded p-1 text-neutral-400 hover:bg-neutral-800 hover:text-white"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            data-testid="split-view-reset"
            title={m7.splitReset}
            onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}
            className="rounded px-1.5 py-0.5 text-[10px] text-neutral-300 hover:bg-neutral-800 hover:text-white"
          >
            100%
          </button>
          <button
            type="button"
            data-testid="split-view-close"
            title={t.common.close}
            onClick={onClose}
            className="rounded p-1 text-neutral-400 hover:bg-rose-600/80 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Synchronized preview stage */}
      <div
        ref={stageRef}
        onWheel={(e) => {
          e.preventDefault();
          const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
          setZoom((z) => Math.max(0.4, Math.min(4, Math.round(z * factor * 100) / 100)));
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          dragRef.current = { startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y };
        }}
        onPointerMove={(e) => {
          if (!dragRef.current) return;
          setPan({
            x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
            y: dragRef.current.origY + (e.clientY - dragRef.current.startY),
          });
        }}
        onPointerUp={() => { dragRef.current = null; }}
        onPointerCancel={() => { dragRef.current = null; }}
        className="relative min-h-0 flex-1 cursor-grab overflow-hidden active:cursor-grabbing"
      >
        <canvas ref={viewCanvasRef} data-testid="split-viewport-canvas" className="block h-full w-full" />
        <div
          className="pointer-events-none absolute bottom-2 left-2 rounded-full border border-white/10 px-2 py-0.5 text-[10px] text-neutral-300"
          style={{ backgroundColor: 'rgba(16, 17, 25, 0.84)' }}
        >
          {Math.round(zoom * 100)}% · {mode === 'mirror' ? m7.splitMirror : mode === 'grayscale' ? m7.splitGrayscale : mode === 'silhouette' ? m7.splitSilhouette : m7.splitNormal}
        </div>
      </div>
    </div>
  );
};

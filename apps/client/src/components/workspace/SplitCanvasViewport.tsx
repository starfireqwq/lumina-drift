/**
 * 即時分割副視口（M7.2 / 15.0a 效能與銳利度升級）
 *
 * - 優先使用 LayerManager.renderViewportRegion 直接以視口實際像素渲染可視區：
 *   無論畫布多大、放大至 800%，每一像素皆銳利不模糊，且即時同步作畫中的筆跡。
 * - 所有拖曳、縮放與筆畫更新透過單一 requestAnimationFrame 合併排程，降低延遲並避免多餘 React 重繪。
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Contrast, FlipHorizontal2, Maximize2, Sparkles, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';

export type SplitViewCheckMode = 'normal' | 'mirror' | 'grayscale' | 'silhouette';

export interface SplitViewportRegion {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface SplitCanvasViewportProps {
  renderPreview: (target: HTMLCanvasElement, maxSide: number, options?: { paper?: boolean }) => boolean;
  subscribePreview: (refresh: () => void) => () => void;
  canvasWidth?: number;
  canvasHeight?: number;
  renderRegion?: (
    target: HTMLCanvasElement,
    region: SplitViewportRegion,
    options?: { paper?: boolean; includePreview?: boolean },
  ) => boolean;
  retainResolution?: (maxSide: number) => () => void;
  widthPercent: number;
  onResizePercent: (next: number) => void;
  onClose: () => void;
}

const MIN_ZOOM = 0.4;
const MAX_ZOOM = 8;

export const SplitCanvasViewport: React.FC<SplitCanvasViewportProps> = ({
  renderPreview,
  subscribePreview,
  canvasWidth = 0,
  canvasHeight = 0,
  renderRegion,
  retainResolution,
  widthPercent,
  onResizePercent,
  onClose,
}) => {
  const { t } = useI18n();
  const m7 = t.m7;
  const viewCanvasRef = useRef<HTMLCanvasElement>(null);
  const scratchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const proxyCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  const [mode, setMode] = useState<SplitViewCheckMode>('normal');
  const [hudZoom, setHudZoom] = useState(1);

  const modeRef = useRef<SplitViewCheckMode>('normal');
  const zoomRef = useRef(1);
  const panRef = useRef({ x: 0, y: 0 });
  const rafRef = useRef(0);
  const renderPreviewRef = useRef(renderPreview);
  const renderRegionRef = useRef(renderRegion);
  const canvasSizeRef = useRef({ w: canvasWidth, h: canvasHeight });
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  modeRef.current = mode;
  renderPreviewRef.current = renderPreview;
  renderRegionRef.current = renderRegion;
  canvasSizeRef.current = { w: canvasWidth, h: canvasHeight };

  const drawNow = useCallback(() => {
    const dst = viewCanvasRef.current;
    const stage = stageRef.current;
    if (!dst || !stage) return;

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

    const curMode = modeRef.current;
    const curZoom = zoomRef.current;
    const curPan = panRef.current;
    const { w: docW, h: docH } = canvasSizeRef.current;

    const applyModeFilter = () => {
      if (curMode === 'grayscale') ctx.filter = 'grayscale(100%)';
      else if (curMode === 'silhouette') ctx.filter = 'grayscale(100%) contrast(280%)';
      else ctx.filter = 'none';
    };

    // 優先使用局部高解析渲染：依目前副視口縮放與平移精確對應畫布座標，放大不模糊
    const regionRenderer = renderRegionRef.current;
    if (regionRenderer && docW > 0 && docH > 0) {
      if (!scratchCanvasRef.current) scratchCanvasRef.current = document.createElement('canvas');
      const scratch = scratchCanvasRef.current;
      if (scratch.width !== cw || scratch.height !== ch) {
        scratch.width = cw;
        scratch.height = ch;
      }
      const fit = Math.min((cw - 24) / docW, (ch - 24) / docH);
      const scale = Math.max(0.001, fit * curZoom);
      const regionW = cw / scale;
      const regionH = ch / scale;
      // 鏡像模式下，往右拖曳對應畫布座標往左移，保持直覺跟手
      const panCanvasX = (curMode === 'mirror' ? curPan.x : -curPan.x) * dpr / scale;
      const panCanvasY = (-curPan.y * dpr) / scale;
      const region: SplitViewportRegion = {
        x: docW / 2 - regionW / 2 + panCanvasX,
        y: docH / 2 - regionH / 2 + panCanvasY,
        w: regionW,
        h: regionH,
      };
      if (regionRenderer(scratch, region, { paper: true, includePreview: true })) {
        ctx.save();
        applyModeFilter();
        if (curMode === 'mirror') {
          ctx.translate(cw, 0);
          ctx.scale(-1, 1);
        }
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(scratch, 0, 0, cw, ch);
        ctx.restore();
        return;
      }
    }

    // 備援路徑：無局部渲染器時動態提高共用預覽解析度
    if (!proxyCanvasRef.current) proxyCanvasRef.current = document.createElement('canvas');
    const proxy = proxyCanvasRef.current;
    const dynamicSide = Math.max(512, Math.min(2048, Math.ceil(Math.max(cw, ch) * Math.max(1, curZoom))));
    const ok = renderPreviewRef.current(proxy, dynamicSide, { paper: true });
    if (!ok || proxy.width === 0 || proxy.height === 0) return;

    const fit = Math.min((cw - 24) / proxy.width, (ch - 24) / proxy.height);
    const drawW = proxy.width * fit * curZoom;
    const drawH = proxy.height * fit * curZoom;

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    applyModeFilter();
    ctx.translate(cw / 2 + curPan.x * dpr, ch / 2 + curPan.y * dpr);
    if (curMode === 'mirror') ctx.scale(-1, 1);
    ctx.drawImage(proxy, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();
  }, []);

  const scheduleDraw = useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      drawNow();
    });
  }, [drawNow]);

  useEffect(() => {
    if (!retainResolution || renderRegion) return;
    return retainResolution(1536);
  }, [retainResolution, renderRegion]);

  useEffect(() => {
    const unsub = subscribePreview(scheduleDraw);
    scheduleDraw();
    const timer = window.setTimeout(scheduleDraw, 120);
    return () => {
      unsub();
      window.clearTimeout(timer);
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, [subscribePreview, scheduleDraw]);

  useEffect(() => {
    scheduleDraw();
  }, [mode, widthPercent, canvasWidth, canvasHeight, scheduleDraw]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => scheduleDraw());
    ro.observe(stage);
    return () => ro.disconnect();
  }, [scheduleDraw]);

  const setZoomSmooth = useCallback((nextZoom: number, pivotCssX?: number, pivotCssY?: number) => {
    const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(nextZoom * 100) / 100));
    const prev = zoomRef.current;
    if (clamped === prev) return;
    if (pivotCssX !== undefined && pivotCssY !== undefined && stageRef.current) {
      const rect = stageRef.current.getBoundingClientRect();
      const ox = pivotCssX - rect.width / 2;
      const oy = pivotCssY - rect.height / 2;
      const ratio = clamped / prev;
      panRef.current = {
        x: ox - (ox - panRef.current.x) * ratio,
        y: oy - (oy - panRef.current.y) * ratio,
      };
    }
    zoomRef.current = clamped;
    setHudZoom(clamped);
    scheduleDraw();
  }, [scheduleDraw]);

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
      {/* 可拖曳分割線 */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={m7.splitResize}
        onPointerDown={startResizeSplitter}
        className="absolute inset-y-0 -left-1.5 z-20 w-3 cursor-col-resize hover:bg-indigo-500/30"
      />

      {/* 頂部控制列 */}
      <div className="flex shrink-0 flex-col border-b border-neutral-800 bg-neutral-900/90 text-[11px] text-neutral-200">
        <div className="flex items-center justify-between gap-1 px-2 py-1">
          <span className="min-w-0 flex-1 truncate font-semibold text-neutral-100">{m7.splitViewTitle}</span>
          <button
            type="button"
            data-testid="split-view-close"
            title={t.common.close}
            aria-label={t.common.close}
            onClick={onClose}
            className="shrink-0 rounded p-1 text-neutral-400 hover:bg-rose-600/80 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="no-scrollbar flex items-center gap-0.5 overflow-x-auto border-t border-neutral-800/70 px-2 py-0.5">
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
              className={`shrink-0 rounded p-1 transition-colors ${
                mode === id ? 'bg-indigo-600 text-white' : 'text-neutral-400 hover:bg-neutral-800 hover:text-white'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
            </button>
          ))}
          <button
            type="button"
            title={m7.splitZoomOut}
            onClick={() => setZoomSmooth(zoomRef.current / 1.25)}
            className="shrink-0 rounded p-1 text-neutral-400 hover:bg-neutral-800 hover:text-white"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title={m7.splitZoomIn}
            onClick={() => setZoomSmooth(zoomRef.current * 1.25)}
            className="shrink-0 rounded p-1 text-neutral-400 hover:bg-neutral-800 hover:text-white"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            data-testid="split-view-reset"
            title={m7.splitReset}
            onClick={() => {
              panRef.current = { x: 0, y: 0 };
              zoomRef.current = 1;
              setHudZoom(1);
              scheduleDraw();
            }}
            className="ml-auto shrink-0 rounded px-1.5 py-0.5 text-[10px] text-neutral-300 hover:bg-neutral-800 hover:text-white"
          >
            100%
          </button>
        </div>
      </div>

      {/* 同步高解析預覽畫布 */}
      <div
        ref={stageRef}
        onWheel={(e) => {
          e.preventDefault();
          const rect = e.currentTarget.getBoundingClientRect();
          const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
          setZoomSmooth(zoomRef.current * factor, e.clientX - rect.left, e.clientY - rect.top);
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          dragRef.current = { startX: e.clientX, startY: e.clientY, origX: panRef.current.x, origY: panRef.current.y };
        }}
        onPointerMove={(e) => {
          if (!dragRef.current) return;
          panRef.current = {
            x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
            y: dragRef.current.origY + (e.clientY - dragRef.current.startY),
          };
          scheduleDraw();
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
          {Math.round(hudZoom * 100)}% · {mode === 'mirror' ? m7.splitMirror : mode === 'grayscale' ? m7.splitGrayscale : mode === 'silhouette' ? m7.splitSilhouette : m7.splitNormal}
        </div>
      </div>
    </div>
  );
};

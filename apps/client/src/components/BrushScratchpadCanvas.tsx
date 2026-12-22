/**
 * Brush Studio Interactive Pressure Scratchpad (M5.3)
 *
 * Lets artists test brush size, hardness, opacity, flow, spacing, scatter,
 * parametric tip shapes, v3 bristle/particle strokes, and dynamic spring physics
 * immediately inside Brush Settings / Brush Engine panels without closing them.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { DynamicSpringSolver, normalizeBrushEngineV3 } from '@atelier/shared';
import type { BrushProperties } from '../engine/BrushRenderer';
import { useI18n } from '../context/I18nContext';

type ScratchpadBg = 'dark' | 'light' | 'checker';

interface BrushScratchpadCanvasProps {
  brushProps: BrushProperties;
  height?: number;
  compact?: boolean;
}

const BG_CLASSES: Record<ScratchpadBg, string> = {
  dark: 'bg-neutral-950',
  light: 'bg-neutral-100',
  checker: 'bg-[repeating-conic-gradient(#3f3f46_0%_25%,#27272a_0%_50%)] bg-[length:12px_12px]',
};

export const BrushScratchpadCanvas: React.FC<BrushScratchpadCanvasProps> = ({
  brushProps,
  height = 132,
  compact = false,
}) => {
  const { t } = useI18n();
  const bm5 = t.brushM5;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawingRef = useRef(false);
  const lastPtRef = useRef<{ x: number; y: number; pressure: number } | null>(null);
  const springRef = useRef<DynamicSpringSolver | null>(null);
  const carryDistRef = useRef(0);
  const [bg, setBg] = useState<ScratchpadBg>('dark');
  const [livePressure, setLivePressure] = useState(0);
  const [hasStrokes, setHasStrokes] = useState(false);

  const clearCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (canvas && ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    setHasStrokes(false);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const syncSize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const nextW = Math.max(160, Math.round(rect.width * dpr));
      const nextH = Math.max(80, Math.round(height * dpr));
      if (canvas.width !== nextW || canvas.height !== nextH) {
        canvas.width = nextW;
        canvas.height = nextH;
      }
    };
    syncSize();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncSize) : null;
    ro?.observe(canvas);
    return () => ro?.disconnect();
  }, [height]);

  const stampDab = useCallback((
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    pressure: number,
    angleRad: number,
    dpr: number,
  ) => {
    const v3 = normalizeBrushEngineV3(brushProps.engineV3);
    const maxPreviewDia = Math.min(64, Math.max(2, brushProps.size));
    const minRatio = Math.max(0.05, Math.min(1, brushProps.minSize / Math.max(1, brushProps.size)));
    const diameter = Math.max(1.5, maxPreviewDia * (minRatio + (1 - minRatio) * pressure)) * dpr;
    const r = diameter * 0.5;
    const alpha = Math.max(0.04, Math.min(1, brushProps.opacity * Math.max(0.2, brushProps.flow) * (0.35 + 0.65 * pressure)));
    const ink = brushProps.isEraser
      ? (bg === 'light' ? '#e5e7eb' : '#27272a')
      : (bg === 'dark' && /^#0[0-9a-f]{5}$/i.test(brushProps.color) ? '#f4f4f5' : brushProps.color);

    const scatterPx = (brushProps.scatter ?? 0) * diameter;
    const sx = scatterPx > 0 ? (Math.random() - 0.5) * scatterPx : 0;
    const sy = scatterPx > 0 ? (Math.random() - 0.5) * scatterPx : 0;
    const dx = x + sx;
    const dy = y + sy;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(dx, dy);
    const rot = ((brushProps.tipAngle ?? 0) * Math.PI) / 180 + (brushProps.angleMode === 'fixed' ? 0 : angleRad);
    ctx.rotate(rot);

    if (v3.mode === 'bristle') {
      const count = Math.min(14, Math.max(4, Math.round(v3.bristle.bristleCount * 0.6)));
      ctx.fillStyle = ink;
      for (let i = 0; i < count; i++) {
        const u = count > 1 ? (i / (count - 1)) - 0.5 : 0;
        const offset = u * diameter * v3.bristle.spread;
        const br = Math.max(0.8, (diameter / count) * 0.65);
        ctx.beginPath();
        ctx.arc(0, offset, br, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      return;
    }

    if (v3.mode === 'particle') {
      const count = Math.min(12, Math.max(3, v3.ribbonParticle.particleCount));
      ctx.fillStyle = ink;
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2;
        const dist = Math.random() * r * v3.ribbonParticle.particleSpread;
        const pr = Math.max(0.8, r * (0.12 + Math.random() * 0.28));
        ctx.beginPath();
        ctx.arc(Math.cos(a) * dist, Math.sin(a) * dist, pr, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      return;
    }

    const roundness = Math.max(0.12, Math.min(1, v3.parametricTip.enabled ? v3.parametricTip.ratio : (brushProps.roundness ?? 1)));
    ctx.scale(1, roundness);

    if (v3.parametricTip.enabled && v3.parametricTip.shape !== 'circle') {
      ctx.fillStyle = ink;
      const shape = v3.parametricTip.shape;
      ctx.beginPath();
      if (shape === 'square') {
        ctx.rect(-r, -r, diameter, diameter);
      } else if (shape === 'slit') {
        ctx.rect(-r, -r * 0.25, diameter, r * 0.5);
      } else if (shape === 'diamond') {
        ctx.moveTo(0, -r);
        ctx.lineTo(r, 0);
        ctx.lineTo(0, r);
        ctx.lineTo(-r, 0);
        ctx.closePath();
      } else {
        const spikes = v3.parametricTip.spikes;
        const steps = shape === 'star' ? spikes * 2 : spikes;
        for (let i = 0; i < steps; i++) {
          const a = (i / steps) * Math.PI * 2 - Math.PI / 2;
          const mult = shape === 'star' && i % 2 === 1 ? v3.parametricTip.spikeRatio : 1;
          const px = Math.cos(a) * r * mult;
          const py = Math.sin(a) * r * mult;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
      }
      ctx.fill();
      ctx.restore();
      return;
    }

    const hardness = Math.max(0, Math.min(0.98, brushProps.hardness ?? 0.8));
    if (hardness >= 0.9) {
      ctx.fillStyle = ink;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
    } else {
      const grad = ctx.createRadialGradient(0, 0, r * hardness, 0, 0, r);
      grad.addColorStop(0, ink);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }, [bg, brushProps]);

  const toCanvasPt = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const dpr = canvas.width / Math.max(1, rect.width);
    const rawPressure = e.pointerType === 'pen' ? e.pressure : (e.buttons & 1 ? 0.72 : 0.5);
    return {
      x: (e.clientX - rect.left) * dpr,
      y: (e.clientY - rect.top) * dpr,
      pressure: Math.max(0.08, Math.min(1, rawPressure || 0.72)),
      dpr,
    };
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.stopPropagation();
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    canvas.setPointerCapture(e.pointerId);
    const pt = toCanvasPt(e);
    const v3 = normalizeBrushEngineV3(brushProps.engineV3);
    if (v3.dynamicSpring.enabled) {
      springRef.current = new DynamicSpringSolver(v3.dynamicSpring);
      springRef.current.reset(pt.x, pt.y, e.timeStamp || performance.now());
    } else {
      springRef.current = null;
    }
    drawingRef.current = true;
    carryDistRef.current = 0;
    lastPtRef.current = { x: pt.x, y: pt.y, pressure: pt.pressure };
    setLivePressure(pt.pressure);
    setHasStrokes(true);
    stampDab(ctx, pt.x, pt.y, pt.pressure, 0, pt.dpr);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || !lastPtRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const raw = toCanvasPt(e);
    const springSample = springRef.current?.step(raw.x, raw.y, e.timeStamp || performance.now());
    const tx = springSample ? springSample.x : raw.x;
    const ty = springSample ? springSample.y : raw.y;
    const prev = lastPtRef.current;
    const dx = tx - prev.x;
    const dy = ty - prev.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.5) return;

    const angle = Math.atan2(dy, dx);
    const maxPreviewDia = Math.min(64, Math.max(2, brushProps.size));
    const spacingPx = Math.max(1.5, maxPreviewDia * Math.max(0.04, brushProps.spacing) * raw.dpr);
    let walked = spacingPx - carryDistRef.current;
    while (walked <= dist) {
      const tRatio = walked / dist;
      const sx = prev.x + dx * tRatio;
      const sy = prev.y + dy * tRatio;
      const sp = prev.pressure + (raw.pressure - prev.pressure) * tRatio;
      stampDab(ctx, sx, sy, sp, angle, raw.dpr);
      walked += spacingPx;
    }
    carryDistRef.current = dist - (walked - spacingPx);
    lastPtRef.current = { x: tx, y: ty, pressure: raw.pressure };
    setLivePressure(raw.pressure);
  };

  const finishStroke = () => {
    drawingRef.current = false;
    lastPtRef.current = null;
    springRef.current = null;
    setLivePressure(0);
  };

  return (
    <div
      data-testid="brush-studio-scratchpad"
      className="rounded-xl border border-neutral-700/80 bg-neutral-900/75 p-2 space-y-1.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px]">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-semibold text-neutral-100 whitespace-nowrap">{bm5.scratchpadTitle}</span>
          {!compact && (
            <div className="flex items-center gap-1 text-[10px] text-neutral-400">
              <span>{bm5.scratchpadPressure}</span>
              <span className="h-1.5 w-14 overflow-hidden rounded-full bg-neutral-800">
                <span
                  className="block h-full bg-indigo-400 transition-[width] duration-75"
                  style={{ width: `${Math.round(livePressure * 100)}%` }}
                />
              </span>
            </div>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {([
            ['dark', bm5.bgDark],
            ['light', bm5.bgLight],
            ['checker', bm5.bgChecker],
          ] as Array<[ScratchpadBg, string]>).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              data-testid={`scratchpad-bg-${mode}`}
              onClick={() => setBg(mode)}
              className={`rounded px-1.5 py-0.5 text-[10px] border transition-colors ${
                bg === mode
                  ? 'border-indigo-400 bg-indigo-600/30 text-indigo-100'
                  : 'border-neutral-700 bg-neutral-900 text-neutral-400 hover:text-neutral-200'
              }`}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            data-testid="scratchpad-clear"
            onClick={clearCanvas}
            title={bm5.scratchpadClear}
            className="flex items-center gap-1 rounded border border-neutral-700 bg-neutral-900 px-1.5 py-0.5 text-[10px] text-neutral-300 hover:bg-neutral-800 hover:text-white"
          >
            <RotateCcw className="h-2.5 w-2.5" />
            <span>{bm5.scratchpadClear}</span>
          </button>
        </div>
      </div>

      <div className={`relative overflow-hidden rounded-lg border border-neutral-800 ${BG_CLASSES[bg]}`}>
        <canvas
          ref={canvasRef}
          data-testid="brush-scratchpad-canvas"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
          onLostPointerCapture={finishStroke}
          className="block w-full cursor-crosshair touch-none"
          style={{ height }}
        />
        {!hasStrokes && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[11px] text-neutral-500 select-none">
            {bm5.scratchpadHint}
          </div>
        )}
      </div>
    </div>
  );
};

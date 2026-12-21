import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Eraser, Eye, Paintbrush, RotateCcw, Sliders, X } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import {
  compositePaintOnAdjustment,
  computeAdjustedRgba,
  DEFAULT_PAINT_ADJUSTMENT_PARAMS,
  stampAdjustmentMaskDab,
  type PaintAdjustmentMode,
  type PaintAdjustmentParams,
} from '../engine/paintOnAdjustment';

export interface PaintOnAdjustmentModalProps {
  isOpen: boolean;
  onClose: () => void;
  layerName: string;
  canvasWidth: number;
  canvasHeight: number;
  readActiveLayerRgba: () => Promise<Uint8Array | null>;
  onCommitAdjustedRgba: (rgba: Uint8Array, label: string) => Promise<void>;
}

const PREVIEW_MAX_SIDE = 512;

export const PaintOnAdjustmentModal: React.FC<PaintOnAdjustmentModalProps> = ({
  isOpen,
  onClose,
  layerName,
  canvasWidth,
  canvasHeight,
  readActiveLayerRgba,
  onCommitAdjustedRgba,
}) => {
  const { t } = useI18n();
  const pa = t.paintAdjustment;

  const [mode, setMode] = useState<PaintAdjustmentMode>('brightnessContrast');
  const [params, setParams] = useState<PaintAdjustmentParams>({ ...DEFAULT_PAINT_ADJUSTMENT_PARAMS });
  const [brushSize, setBrushSize] = useState(32);
  const [strength, setStrength] = useState(65);
  const [hardness, setHardness] = useState(30);
  const [eraseMode, setEraseMode] = useState(false);
  const [showMaskOverlay, setShowMaskOverlay] = useState(false);
  const [committing, setCommitting] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fullSrcRef = useRef<Uint8Array | null>(null);
  const previewSrcRef = useRef<Uint8Array | null>(null);
  const previewAdjRef = useRef<Uint8Array | null>(null);
  const previewMaskRef = useRef<Uint8Array | null>(null);
  const paintingRef = useRef(false);
  const lastPtRef = useRef<{ x: number; y: number } | null>(null);

  const dims = useMemo(() => {
    const scale = Math.min(1, PREVIEW_MAX_SIDE / Math.max(1, canvasWidth, canvasHeight));
    return {
      w: Math.max(16, Math.round(canvasWidth * scale)),
      h: Math.max(16, Math.round(canvasHeight * scale)),
      scale,
    };
  }, [canvasWidth, canvasHeight]);

  const redraw = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    const src = previewSrcRef.current;
    const adj = previewAdjRef.current;
    const mask = previewMaskRef.current;
    if (!canvas || !ctx || !src || !adj || !mask) return;
    const comp = compositePaintOnAdjustment(src, adj, mask);
    if (showMaskOverlay) {
      for (let p = 0, i = 0; p < mask.length; p++, i += 4) {
        const m = mask[p];
        if (!m) continue;
        const tVal = (m / 255) * 0.45;
        comp[i] = Math.min(255, Math.round(comp[i] * (1 - tVal) + 244 * tVal));
        comp[i + 1] = Math.round(comp[i + 1] * (1 - tVal) + 63 * tVal);
        comp[i + 2] = Math.round(comp[i + 2] * (1 - tVal) + 94 * tVal);
        comp[i + 3] = Math.max(comp[i + 3], Math.round(m * 0.6));
      }
    }
    ctx.clearRect(0, 0, dims.w, dims.h);
    ctx.putImageData(new ImageData(new Uint8ClampedArray(comp), dims.w, dims.h), 0, 0);
  };

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    (async () => {
      const full = await readActiveLayerRgba();
      if (cancelled || !full) return;
      fullSrcRef.current = full;
      const { w, h } = dims;
      const scaled = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y++) {
        const sy = Math.min(canvasHeight - 1, Math.floor((y * canvasHeight) / h));
        for (let x = 0; x < w; x++) {
          const sx = Math.min(canvasWidth - 1, Math.floor((x * canvasWidth) / w));
          const si = (sy * canvasWidth + sx) * 4;
          const di = (y * w + x) * 4;
          scaled[di] = full[si];
          scaled[di + 1] = full[si + 1];
          scaled[di + 2] = full[si + 2];
          scaled[di + 3] = full[si + 3];
        }
      }
      previewSrcRef.current = scaled;
      previewMaskRef.current = new Uint8Array(w * h);
      previewAdjRef.current = computeAdjustedRgba(scaled, w, h, mode, params);
      redraw();
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen, dims.w, dims.h, canvasWidth, canvasHeight]);

  useEffect(() => {
    const src = previewSrcRef.current;
    if (!isOpen || !src) return;
    previewAdjRef.current = computeAdjustedRgba(src, dims.w, dims.h, mode, params);
    redraw();
  }, [mode, params, showMaskOverlay, isOpen]);

  const toPt = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / Math.max(1, rect.width)) * dims.w,
      y: ((e.clientY - rect.top) / Math.max(1, rect.height)) * dims.h,
    };
  };

  const paintBetween = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    const mask = previewMaskRef.current;
    if (!mask) return;
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    const step = Math.max(2, brushSize * 0.28);
    const count = Math.max(1, Math.ceil(dist / step));
    for (let i = 0; i <= count; i++) {
      const tVal = i / count;
      stampAdjustmentMaskDab(
        mask,
        dims.w,
        dims.h,
        a.x + (b.x - a.x) * tVal,
        a.y + (b.y - a.y) * tVal,
        brushSize,
        strength / 100,
        hardness / 100,
        eraseMode,
      );
    }
    redraw();
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    paintingRef.current = true;
    const pt = toPt(e);
    lastPtRef.current = pt;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    paintBetween(pt, pt);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!paintingRef.current || !lastPtRef.current) return;
    const pt = toPt(e);
    paintBetween(lastPtRef.current, pt);
    lastPtRef.current = pt;
  };

  const handlePointerUp = () => {
    paintingRef.current = false;
    lastPtRef.current = null;
  };

  const handleApply = async () => {
    const fullSrc = fullSrcRef.current;
    const prevMask = previewMaskRef.current;
    if (!fullSrc || !prevMask) return;
    setCommitting(true);
    try {
      // Upscale painted mask smoothly to full layer resolution
      const fullMask = new Uint8Array(canvasWidth * canvasHeight);
      for (let y = 0; y < canvasHeight; y++) {
        const fy = (y / Math.max(1, canvasHeight - 1)) * (dims.h - 1);
        const y0 = Math.floor(fy);
        const y1 = Math.min(dims.h - 1, y0 + 1);
        const ty = fy - y0;
        for (let x = 0; x < canvasWidth; x++) {
          const fx = (x / Math.max(1, canvasWidth - 1)) * (dims.w - 1);
          const x0 = Math.floor(fx);
          const x1 = Math.min(dims.w - 1, x0 + 1);
          const tx = fx - x0;
          const m00 = prevMask[y0 * dims.w + x0];
          const m10 = prevMask[y0 * dims.w + x1];
          const m01 = prevMask[y1 * dims.w + x0];
          const m11 = prevMask[y1 * dims.w + x1];
          const a = m00 + (m10 - m00) * tx;
          const b = m01 + (m11 - m01) * tx;
          fullMask[y * canvasWidth + x] = Math.round(a + (b - a) * ty);
        }
      }
      const fullAdj = computeAdjustedRgba(fullSrc, canvasWidth, canvasHeight, mode, params);
      const result = compositePaintOnAdjustment(fullSrc, fullAdj, fullMask);
      await onCommitAdjustedRgba(result, `${pa.title} (${pa.modes[mode]})`);
      onClose();
    } finally {
      setCommitting(false);
    }
  };

  if (!isOpen) return null;

  const slider = (label: string, value: number, min: number, max: number, onChange: (v: number) => void, suffix = '') => (
    <label className="space-y-0.5">
      <div className="flex justify-between text-[11px] text-neutral-400">
        <span>{label}</span>
        <span className="font-mono text-neutral-200">{value}{suffix}</span>
      </div>
      <input type="range" min={min} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-indigo-500" />
    </label>
  );

  return (
    <div
      data-testid="paint-on-adjustment-modal"
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/65 p-3 backdrop-blur-sm"
    >
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-neutral-700/80 bg-neutral-900 text-neutral-100 shadow-2xl">
        <div className="flex items-center justify-between border-b border-neutral-800 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <Sliders className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold">{pa.title} — {layerName}</h2>
          </div>
          <button type="button" onClick={onClose} className="atelier-icon-btn h-7 w-7" aria-label={t.common.close}>
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid min-h-0 flex-1 gap-3 overflow-y-auto p-4 md:grid-cols-[1fr_250px]">
          <div className="flex flex-col items-center justify-center rounded-xl border border-neutral-800 bg-neutral-950/70 p-2">
            <canvas
              ref={canvasRef}
              data-testid="paint-adjustment-canvas"
              width={dims.w}
              height={dims.h}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              className="max-h-[56vh] max-w-full cursor-crosshair touch-none rounded-lg border border-neutral-700 bg-neutral-800 shadow"
              style={{ aspectRatio: `${dims.w} / ${dims.h}` }}
            />
            <p className="mt-2 text-[11px] text-neutral-400">{pa.hint}</p>
          </div>

          <div className="flex flex-col gap-2.5 text-xs">
            <div className="grid grid-cols-2 gap-1">
              {(['brightnessContrast', 'hueSaturation', 'temperature', 'sharpen', 'blur'] as PaintAdjustmentMode[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  data-testid={`paint-adj-mode-${m}`}
                  onClick={() => setMode(m)}
                  className={`rounded-lg border px-2 py-1.5 text-[11px] font-medium ${
                    mode === m ? 'border-sky-400 bg-sky-600/80 text-white' : 'border-neutral-700 bg-neutral-800 text-neutral-300 hover:text-white'
                  }`}
                >
                  {pa.modes[m]}
                </button>
              ))}
            </div>

            <div className="space-y-1.5 rounded-lg border border-neutral-800 bg-neutral-950/50 p-2">
              {mode === 'brightnessContrast' && (
                <>
                  {slider(pa.brightness, params.brightness, -100, 100, (v) => setParams((p) => ({ ...p, brightness: v })))}
                  {slider(pa.contrast, params.contrast, -100, 100, (v) => setParams((p) => ({ ...p, contrast: v })))}
                </>
              )}
              {mode === 'hueSaturation' && (
                <>
                  {slider(pa.hue, params.hue, -180, 180, (v) => setParams((p) => ({ ...p, hue: v })), '°')}
                  {slider(pa.saturation, params.saturation, -100, 100, (v) => setParams((p) => ({ ...p, saturation: v })), '%')}
                </>
              )}
              {mode === 'temperature' && (
                <>
                  {slider(pa.temperature, params.temperature, -100, 100, (v) => setParams((p) => ({ ...p, temperature: v })))}
                  {slider(pa.tint, params.tint, -100, 100, (v) => setParams((p) => ({ ...p, tint: v })))}
                </>
              )}
              {mode === 'sharpen' && slider(pa.sharpen, params.sharpen, 0, 100, (v) => setParams((p) => ({ ...p, sharpen: v })), '%')}
              {mode === 'blur' && slider(pa.blurRadius, params.blurRadius, 1, 12, (v) => setParams((p) => ({ ...p, blurRadius: v })), ' px')}
            </div>

            <div className="flex gap-1">
              <button
                type="button"
                onClick={() => setEraseMode(false)}
                className={`flex h-8 flex-1 items-center justify-center gap-1 rounded-lg border text-[11px] ${
                  !eraseMode ? 'border-indigo-400 bg-indigo-600 text-white' : 'border-neutral-700 bg-neutral-800 text-neutral-300'
                }`}
              >
                <Paintbrush className="h-3.5 w-3.5" />
                <span>{pa.brushPaint}</span>
              </button>
              <button
                type="button"
                onClick={() => setEraseMode(true)}
                className={`flex h-8 flex-1 items-center justify-center gap-1 rounded-lg border text-[11px] ${
                  eraseMode ? 'border-rose-400 bg-rose-600 text-white' : 'border-neutral-700 bg-neutral-800 text-neutral-300'
                }`}
              >
                <Eraser className="h-3.5 w-3.5" />
                <span>{pa.brushErase}</span>
              </button>
            </div>

            {slider(pa.brushSize, brushSize, 6, 120, setBrushSize, ' px')}
            {slider(pa.brushStrength, strength, 10, 100, setStrength, '%')}
            {slider(pa.brushHardness, hardness, 0, 95, setHardness, '%')}

            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => setShowMaskOverlay((v) => !v)}
                className={`flex h-8 flex-1 items-center justify-center gap-1 rounded-lg border text-[11px] ${
                  showMaskOverlay ? 'border-rose-400/70 bg-rose-500/20 text-rose-200' : 'border-neutral-700 bg-neutral-800 text-neutral-300'
                }`}
              >
                <Eye className="h-3.5 w-3.5" />
                <span>{pa.showMask}</span>
              </button>
              <button
                type="button"
                onClick={() => { previewMaskRef.current?.fill(0); redraw(); }}
                className="flex h-8 flex-1 items-center justify-center gap-1 rounded-lg border border-neutral-700 bg-neutral-800 text-[11px] text-neutral-300"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>{pa.resetMask}</span>
              </button>
            </div>

            <button
              type="button"
              data-testid="paint-adj-apply-btn"
              disabled={committing}
              onClick={handleApply}
              className="mt-auto flex h-9 items-center justify-center rounded-lg bg-indigo-600 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
            >
              {committing ? t.common.loading : pa.apply}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

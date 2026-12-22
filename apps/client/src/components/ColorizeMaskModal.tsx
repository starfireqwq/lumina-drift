import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Eraser, Paintbrush, Sparkles, Trash2, Undo2, Wand2, X } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import {
  DEFAULT_COLORIZE_MASK_OPTIONS,
  type ColorizeMaskOptions,
  type ColorizeStrokeHint,
} from '../engine/colorizeMask';
import { runPixelJobInWorker, type PixelTaskOptions } from '../engine/pixelJobs';
import { usePixelTask } from '../hooks/usePixelTask';
import { premultipliedToStraight } from '../utils/premultiply';
import { PixelTaskNote, pixelTaskLabel } from './PixelTaskNote';

export interface ColorizeLayerOption {
  id: string;
  name: string;
}

export interface ColorizeMaskModalProps {
  isOpen: boolean;
  onClose: () => void;
  layers: readonly ColorizeLayerOption[];
  activeLayerId: string | null;
  currentColor: string;
  canvasWidth: number;
  canvasHeight: number;
  readLayerRgba: (layerId: string) => Promise<Uint8Array | null>;
  /** Makes the coloured layer right under the line art */
  onColorize: (lineartId: string, name: string, job: { strokes: ColorizeStrokeHint[]; options: Partial<ColorizeMaskOptions> }, options: PixelTaskOptions) => Promise<void>;
}

const PREVIEW_MAX_SIDE = 512;

export const ColorizeMaskModal: React.FC<ColorizeMaskModalProps> = ({
  isOpen,
  onClose,
  layers,
  activeLayerId,
  currentColor,
  canvasWidth,
  canvasHeight,
  readLayerRgba,
  onColorize,
}) => {
  const { t } = useI18n();
  const cm = t.colorizeMask;

  const [sourceLayerId, setSourceLayerId] = useState<string>(activeLayerId ?? layers[0]?.id ?? '');
  const [hintColor, setHintColor] = useState<string>(currentColor || '#f97316');
  const [isBgEraser, setIsBgEraser] = useState(false);
  const [brushRadius, setBrushRadius] = useState(10);
  const [gapClosingPx, setGapClosingPx] = useState(DEFAULT_COLORIZE_MASK_OPTIONS.gapClosingPx);
  const [edgeExpandPx, setEdgeExpandPx] = useState(DEFAULT_COLORIZE_MASK_OPTIONS.edgeExpandPx);
  const [lineThreshold, setLineThreshold] = useState(DEFAULT_COLORIZE_MASK_OPTIONS.lineThreshold);
  const [strokes, setStrokes] = useState<ColorizeStrokeHint[]>([]);
  const previewTask = usePixelTask();
  const applyTask = usePixelTask();
  const busy = previewTask.busy || applyTask.busy;
  const [previewReady, setPreviewReady] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawingRef = useRef<ColorizeStrokeHint | null>(null);
  const lineartPreviewRef = useRef<Uint8Array | null>(null);
  const filledPreviewRef = useRef<Uint8Array | null>(null);

  const previewDims = useMemo(() => {
    const scale = Math.min(1, PREVIEW_MAX_SIDE / Math.max(1, canvasWidth, canvasHeight));
    return {
      w: Math.max(16, Math.round(canvasWidth * scale)),
      h: Math.max(16, Math.round(canvasHeight * scale)),
      scale,
    };
  }, [canvasWidth, canvasHeight]);

  useEffect(() => {
    if (!isOpen) return;
    if (activeLayerId && layers.some((l) => l.id === activeLayerId)) {
      setSourceLayerId(activeLayerId);
    } else if (layers[0]) {
      setSourceLayerId(layers[0].id);
    }
    setHintColor(currentColor || '#f97316');
  }, [isOpen, activeLayerId, layers, currentColor]);

  // Load source lineart pixels and downscale for snappy interactive preview
  useEffect(() => {
    if (!isOpen || !sourceLayerId) return;
    let cancelled = false;
    (async () => {
      const full = await readLayerRgba(sourceLayerId);
      if (cancelled || !full) return;
      const pw = previewDims.w;
      const ph = previewDims.h;
      const scaled = new Uint8Array(pw * ph * 4);
      for (let y = 0; y < ph; y++) {
        const sy = Math.min(canvasHeight - 1, Math.floor((y * canvasHeight) / ph));
        for (let x = 0; x < pw; x++) {
          const sx = Math.min(canvasWidth - 1, Math.floor((x * canvasWidth) / pw));
          const si = (sy * canvasWidth + sx) * 4;
          const di = (y * pw + x) * 4;
          scaled[di] = full[si];
          scaled[di + 1] = full[si + 1];
          scaled[di + 2] = full[si + 2];
          scaled[di + 3] = full[si + 3];
        }
      }
      lineartPreviewRef.current = scaled; // premultiplied, like the layer
      filledPreviewRef.current = null;
      setPreviewReady(false);
      renderCanvas(strokes, null);
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen, sourceLayerId, previewDims.w, previewDims.h, canvasWidth, canvasHeight]);

  const renderCanvas = (currentStrokes: readonly ColorizeStrokeHint[], filled: Uint8Array | null) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const { w, h } = previewDims;
    ctx.clearRect(0, 0, w, h);

    // Subtle checkerboard backdrop
    ctx.fillStyle = '#e5e7eb';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#d1d5db';
    for (let y = 0; y < h; y += 16) {
      for (let x = ((y >> 4) & 1) * 16; x < w; x += 32) {
        ctx.fillRect(x, y, 16, 16);
      }
    }

    if (filled && filled.length === w * h * 4) {
      const off = document.createElement('canvas');
      off.width = w;
      off.height = h;
      off.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(premultipliedToStraight(filled)), w, h), 0, 0);
      ctx.drawImage(off, 0, 0);
    }

    const lineart = lineartPreviewRef.current;
    if (lineart && lineart.length === w * h * 4) {
      const off = document.createElement('canvas');
      off.width = w;
      off.height = h;
      off.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(premultipliedToStraight(lineart)), w, h), 0, 0);
      ctx.drawImage(off, 0, 0);
    }

    // Draw hint strokes on top for clarity
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const st of currentStrokes) {
      if (st.points.length === 0) continue;
      ctx.strokeStyle = st.color ?? 'rgba(15, 23, 42, 0.7)';
      ctx.lineWidth = Math.max(2, st.radius * 2);
      ctx.setLineDash(st.color ? [] : [4, 4]);
      ctx.beginPath();
      st.points.forEach((pt, idx) => {
        if (idx === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      });
      if (st.points.length === 1) {
        ctx.lineTo(st.points[0].x + 0.1, st.points[0].y + 0.1);
      }
      ctx.stroke();
    }
    ctx.restore();
  };

  useEffect(() => {
    if (!isOpen) return;
    renderCanvas(strokes, filledPreviewRef.current);
  }, [strokes, isOpen]);

  const toPreviewPt = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / Math.max(1, rect.width)) * previewDims.w,
      y: ((e.clientY - rect.top) / Math.max(1, rect.height)) * previewDims.h,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const pt = toPreviewPt(e);
    const stroke: ColorizeStrokeHint = {
      points: [pt],
      radius: brushRadius,
      color: isBgEraser ? null : hintColor,
    };
    drawingRef.current = stroke;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    renderCanvas([...strokes, stroke], filledPreviewRef.current);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const active = drawingRef.current;
    if (!active) return;
    const pt = toPreviewPt(e);
    const updated: ColorizeStrokeHint = { ...active, points: [...active.points, pt] };
    drawingRef.current = updated;
    renderCanvas([...strokes, updated], filledPreviewRef.current);
  };

  const handlePointerUp = () => {
    const active = drawingRef.current;
    if (!active) return;
    drawingRef.current = null;
    setStrokes((prev) => [...prev, active]);
  };

  const handleComputePreview = () => previewTask.run(async (options) => {
    const lineart = lineartPreviewRef.current;
    if (!lineart || strokes.length === 0) return;
    const [filled] = await runPixelJobInWorker({ type: 'colorize', pixels: lineart, width: previewDims.w, height: previewDims.h, strokes,
      options: { gapClosingPx, edgeExpandPx, lineThreshold } }, options);
    filledPreviewRef.current = filled;
    setPreviewReady(true);
    renderCanvas(strokes, filled);
  });

  const handleConvertToLayer = async () => {
    if (strokes.length === 0 || !sourceLayerId) return;
    const invScale = 1 / Math.max(1e-4, previewDims.scale);
    const scaledStrokes: ColorizeStrokeHint[] = strokes.map((s) => ({
      color: s.color,
      radius: Math.max(2, s.radius * invScale),
      points: s.points.map((p) => ({ x: p.x * invScale, y: p.y * invScale })),
    }));
    const srcName = layers.find((l) => l.id === sourceLayerId)?.name ?? '';
    const done = await applyTask.run((options) => onColorize(sourceLayerId, `${cm.layerPrefix} ${srcName}`.trim(),
      { strokes: scaledStrokes, options: { gapClosingPx, edgeExpandPx, lineThreshold } }, options));
    if (done) onClose();
  };

  if (!isOpen) return null;

  return (
    <div
      data-testid="colorize-mask-modal"
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/65 p-3 backdrop-blur-sm"
    >
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-neutral-700/80 bg-neutral-900 text-neutral-100 shadow-2xl">
        <div className="flex items-center justify-between border-b border-neutral-800 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <Wand2 className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold">{cm.title}</h2>
          </div>
          <button type="button" onClick={onClose} className="atelier-icon-btn h-7 w-7" aria-label={t.common.close}>
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid min-h-0 flex-1 gap-3 overflow-y-auto p-4 md:grid-cols-[1fr_240px]">
          <div className="flex flex-col items-center justify-center rounded-xl border border-neutral-800 bg-neutral-950/70 p-2">
            <canvas
              ref={canvasRef}
              data-testid="colorize-mask-canvas"
              width={previewDims.w}
              height={previewDims.h}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              className="max-h-[56vh] max-w-full cursor-crosshair touch-none rounded-lg border border-neutral-700 shadow"
              style={{ aspectRatio: `${previewDims.w} / ${previewDims.h}` }}
            />
            <p className="mt-2 text-[11px] text-neutral-400">{cm.hint}</p>
          </div>

          <div className="flex flex-col gap-2.5 text-xs">
            <label className="space-y-1">
              <span className="text-[11px] text-neutral-400">{cm.sourceLayer}</span>
              <select
                data-testid="colorize-source-layer"
                value={sourceLayerId}
                onChange={(e) => setSourceLayerId(e.target.value)}
                className="atelier-field h-8 w-full px-2 text-xs"
              >
                {layers.map((l) => (
                  <option key={l.id} value={l.id}>{l.name}</option>
                ))}
              </select>
            </label>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="colorize-mode-paint"
                onClick={() => setIsBgEraser(false)}
                className={`flex h-8 flex-1 items-center justify-center gap-1 rounded-lg border text-[11px] ${
                  !isBgEraser ? 'border-indigo-400 bg-indigo-600 text-white' : 'border-neutral-700 bg-neutral-800 text-neutral-300'
                }`}
              >
                <Paintbrush className="h-3.5 w-3.5" />
                <span>{cm.paintHint}</span>
              </button>
              <button
                type="button"
                data-testid="colorize-mode-bg"
                onClick={() => setIsBgEraser(true)}
                className={`flex h-8 flex-1 items-center justify-center gap-1 rounded-lg border text-[11px] ${
                  isBgEraser ? 'border-amber-400 bg-amber-600/80 text-white' : 'border-neutral-700 bg-neutral-800 text-neutral-300'
                }`}
              >
                <Eraser className="h-3.5 w-3.5" />
                <span>{cm.transparentHint}</span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="color"
                value={hintColor}
                onChange={(e) => { setHintColor(e.target.value); setIsBgEraser(false); }}
                className="h-8 w-10 cursor-pointer rounded border border-neutral-700 bg-neutral-950"
              />
              <div className="flex flex-1 flex-wrap gap-1">
                {['#f87171', '#fb923c', '#facc15', '#4ade80', '#38bdf8', '#a78bfa', '#f472b6', '#fde68a'].map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => { setHintColor(hex); setIsBgEraser(false); }}
                    className={`h-5 w-5 rounded border ${hintColor === hex && !isBgEraser ? 'scale-110 border-white' : 'border-neutral-600'}`}
                    style={{ backgroundColor: hex }}
                  />
                ))}
              </div>
            </div>

            <label className="space-y-0.5">
              <div className="flex justify-between text-[11px] text-neutral-400">
                <span>{cm.brushSize}</span>
                <span className="font-mono text-neutral-200">{brushRadius} px</span>
              </div>
              <input type="range" min={3} max={28} value={brushRadius} onChange={(e) => setBrushRadius(Number(e.target.value))} className="w-full accent-indigo-500" />
            </label>

            <label className="space-y-0.5">
              <div className="flex justify-between text-[11px] text-neutral-400">
                <span>{cm.gapClosing}</span>
                <span className="font-mono text-neutral-200">{gapClosingPx} px</span>
              </div>
              <input type="range" min={0} max={6} value={gapClosingPx} onChange={(e) => setGapClosingPx(Number(e.target.value))} className="w-full accent-indigo-500" />
            </label>

            <label className="space-y-0.5">
              <div className="flex justify-between text-[11px] text-neutral-400">
                <span>{cm.edgeExpand}</span>
                <span className="font-mono text-neutral-200">{edgeExpandPx} px</span>
              </div>
              <input type="range" min={0} max={4} value={edgeExpandPx} onChange={(e) => setEdgeExpandPx(Number(e.target.value))} className="w-full accent-indigo-500" />
            </label>

            <label className="space-y-0.5">
              <div className="flex justify-between text-[11px] text-neutral-400">
                <span>{cm.lineThreshold}</span>
                <span className="font-mono text-neutral-200">{lineThreshold}%</span>
              </div>
              <input type="range" min={10} max={85} value={lineThreshold} onChange={(e) => setLineThreshold(Number(e.target.value))} className="w-full accent-indigo-500" />
            </label>

            <div className="flex gap-1.5">
              <button
                type="button"
                disabled={strokes.length === 0}
                onClick={() => setStrokes((prev) => prev.slice(0, -1))}
                className="flex h-8 flex-1 items-center justify-center gap-1 rounded-lg border border-neutral-700 bg-neutral-800 text-[11px] text-neutral-200 disabled:opacity-40"
              >
                <Undo2 className="h-3.5 w-3.5" />
                <span>{cm.undoHint}</span>
              </button>
              <button
                type="button"
                disabled={strokes.length === 0}
                onClick={() => { setStrokes([]); filledPreviewRef.current = null; setPreviewReady(false); }}
                className="flex h-8 flex-1 items-center justify-center gap-1 rounded-lg border border-neutral-700 bg-neutral-800 text-[11px] text-neutral-200 disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{cm.clearHints}</span>
              </button>
            </div>

            <PixelTaskNote task={applyTask.busy || applyTask.problem ? applyTask : previewTask} className="mt-auto" />
            <button
              type="button"
              data-testid="colorize-preview-btn"
              disabled={strokes.length === 0 || busy}
              onClick={() => void handleComputePreview()}
              className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-amber-500/50 bg-amber-500/20 text-xs font-medium text-amber-100 hover:bg-amber-500/30 disabled:opacity-40"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>{pixelTaskLabel(previewTask, cm.computing) ?? cm.previewFill}</span>
            </button>

            <button
              type="button"
              data-testid="colorize-apply-btn"
              disabled={strokes.length === 0 || busy}
              onClick={handleConvertToLayer}
              className="flex h-9 items-center justify-center gap-1.5 rounded-lg bg-indigo-600 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
            >
              <span>{pixelTaskLabel(applyTask, cm.computing) ?? (previewReady ? cm.convertToLayer : cm.computeAndConvert)}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

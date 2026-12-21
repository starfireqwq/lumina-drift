/**
 * Smart Patch / Content-Aware Healing Modal (M6.2)
 *
 * Paint a mask over unwanted strokes, blemishes, or background clutter,
 * run exemplar-based texture inpainting, toggle before/after preview,
 * and apply back to the active layer in a single undoable step.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Eraser, Paintbrush, RotateCcw, Sparkles } from 'lucide-react';
import { smartPatchInpaint } from '@atelier/shared';
import { AtelierModal, modalButton } from './AtelierModal';
import { useI18n } from '../context/I18nContext';

interface SmartPatchModalProps {
  sourceRgba: Uint8Array;
  width: number;
  height: number;
  layerName: string;
  onApply: (patchedRgba: Uint8Array) => Promise<void> | void;
  onClose: () => void;
}

export const SmartPatchModal: React.FC<SmartPatchModalProps> = ({
  sourceRgba,
  width,
  height,
  layerName,
  onApply,
  onClose,
}) => {
  const { t } = useI18n();
  const m6 = t.toolsM6;

  // Preview working resolution (cap at 560px max side for snappy interactive painting)
  const scale = Math.min(1, 560 / Math.max(1, width, height));
  const pvW = Math.max(32, Math.round(width * scale));
  const pvH = Math.max(32, Math.round(height * scale));

  const viewCanvasRef = useRef<HTMLCanvasElement>(null);
  const maskCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const lastPtRef = useRef<{ x: number; y: number } | null>(null);

  const [brushSize, setBrushSize] = useState(28);
  const [eraseMask, setEraseMask] = useState(false);
  const [patchRadius, setPatchRadius] = useState(4);
  const [searchRadius, setSearchRadius] = useState(28);
  const [featherRadius, setFeatherRadius] = useState(2);
  const [showBefore, setShowBefore] = useState(false);
  const [running, setRunning] = useState(false);
  const [applying, setApplying] = useState(false);
  const [patchedPreview, setPatchedPreview] = useState<Uint8Array | null>(null);
  const [hasMask, setHasMask] = useState(false);

  // Downsampled preview source pixels
  const previewSourceRef = useRef<Uint8Array | null>(null);
  useEffect(() => {
    const srcC = document.createElement('canvas');
    srcC.width = width;
    srcC.height = height;
    const sctx = srcC.getContext('2d');
    if (sctx) {
      sctx.putImageData(new ImageData(new Uint8ClampedArray(sourceRgba), width, height), 0, 0);
    }
    const pvC = document.createElement('canvas');
    pvC.width = pvW;
    pvC.height = pvH;
    const pctx = pvC.getContext('2d');
    if (pctx) {
      pctx.drawImage(srcC, 0, 0, pvW, pvH);
      previewSourceRef.current = new Uint8Array(pctx.getImageData(0, 0, pvW, pvH).data);
    }
    const mC = document.createElement('canvas');
    mC.width = pvW;
    mC.height = pvH;
    maskCanvasRef.current = mC;
  }, [sourceRgba, width, height, pvW, pvH]);

  const redraw = useCallback(() => {
    const view = viewCanvasRef.current;
    const ctx = view?.getContext('2d');
    const base = showBefore ? previewSourceRef.current : (patchedPreview ?? previewSourceRef.current);
    if (!view || !ctx || !base) return;
    ctx.clearRect(0, 0, pvW, pvH);
    ctx.putImageData(new ImageData(new Uint8ClampedArray(base), pvW, pvH), 0, 0);
    if (!patchedPreview && maskCanvasRef.current) {
      ctx.save();
      ctx.globalAlpha = 0.55;
      ctx.drawImage(maskCanvasRef.current, 0, 0);
      ctx.restore();
    }
  }, [patchedPreview, showBefore, pvW, pvH]);

  useEffect(() => {
    redraw();
  }, [redraw]);

  const paintMaskAt = (x: number, y: number, prev: { x: number; y: number } | null) => {
    const mc = maskCanvasRef.current;
    const mctx = mc?.getContext('2d');
    if (!mc || !mctx) return;
    mctx.save();
    mctx.globalCompositeOperation = eraseMask ? 'destination-out' : 'source-over';
    mctx.strokeStyle = '#f43f5e';
    mctx.fillStyle = '#f43f5e';
    mctx.lineCap = 'round';
    mctx.lineJoin = 'round';
    mctx.lineWidth = Math.max(4, brushSize * scale);
    if (prev) {
      mctx.beginPath();
      mctx.moveTo(prev.x, prev.y);
      mctx.lineTo(x, y);
      mctx.stroke();
    } else {
      mctx.beginPath();
      mctx.arc(x, y, Math.max(2, (brushSize * scale) / 2), 0, Math.PI * 2);
      mctx.fill();
    }
    mctx.restore();
    setHasMask(true);
    setPatchedPreview(null);
    redraw();
  };

  const getMaskAlphaBytes = (targetW: number, targetH: number): Uint8Array => {
    const mc = maskCanvasRef.current;
    const out = new Uint8Array(targetW * targetH);
    if (!mc) return out;
    const tmp = document.createElement('canvas');
    tmp.width = targetW;
    tmp.height = targetH;
    const tctx = tmp.getContext('2d');
    if (!tctx) return out;
    tctx.drawImage(mc, 0, 0, targetW, targetH);
    const data = tctx.getImageData(0, 0, targetW, targetH).data;
    for (let i = 0; i < targetW * targetH; i++) {
      out[i] = data[i * 4 + 3] > 32 ? 255 : 0;
    }
    return out;
  };

  const handleRunPreview = () => {
    const base = previewSourceRef.current;
    if (!base || running) return;
    setRunning(true);
    try {
      const maskBytes = getMaskAlphaBytes(pvW, pvH);
      const result = smartPatchInpaint(base, maskBytes, pvW, pvH, {
        patchRadius,
        searchRadius,
        featherRadius,
      });
      setPatchedPreview(result);
      setShowBefore(false);
    } finally {
      setRunning(false);
    }
  };

  const handleClearMask = () => {
    const mc = maskCanvasRef.current;
    const mctx = mc?.getContext('2d');
    if (mc && mctx) mctx.clearRect(0, 0, pvW, pvH);
    setHasMask(false);
    setPatchedPreview(null);
    redraw();
  };

  const handleApply = async () => {
    if (applying) return;
    setApplying(true);
    try {
      const fullMask = getMaskAlphaBytes(width, height);
      const fullResult = smartPatchInpaint(sourceRgba, fullMask, width, height, {
        patchRadius,
        searchRadius,
        featherRadius,
      });
      await onApply(fullResult);
      onClose();
    } finally {
      setApplying(false);
    }
  };

  const toLocal = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / Math.max(1, rect.width)) * pvW,
      y: ((e.clientY - rect.top) / Math.max(1, rect.height)) * pvH,
    };
  };

  return (
    <AtelierModal
      title={`${m6.smartPatchTitle} — ${layerName}`}
      subtitle={m6.smartPatchSubtitle}
      icon={<Sparkles />}
      width="lg"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={handleClearMask} className={`${modalButton.secondary} mr-auto flex items-center gap-1`}>
            <RotateCcw className="h-3.5 w-3.5" />
            {m6.clearMask}
          </button>
          <button type="button" onClick={onClose} className={modalButton.secondary}>
            {t.common.cancel}
          </button>
          <button
            type="button"
            data-testid="smart-patch-preview-btn"
            disabled={!hasMask || running}
            onClick={handleRunPreview}
            className={modalButton.secondary}
          >
            {running ? m6.processing : m6.previewHeal}
          </button>
          <button
            type="button"
            data-testid="smart-patch-apply-btn"
            disabled={!hasMask || applying}
            onClick={() => void handleApply()}
            className={modalButton.primary}
          >
            {applying ? m6.processing : t.common.apply}
          </button>
        </>
      }
    >
      <div data-testid="smart-patch-modal" className="grid gap-4 md:grid-cols-[1fr_220px]">
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-neutral-300">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="smart-patch-mode-paint"
                onClick={() => setEraseMask(false)}
                className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] ${
                  !eraseMask ? 'border-rose-400 bg-rose-600/30 text-white' : 'border-neutral-700 bg-neutral-900 text-neutral-300'
                }`}
              >
                <Paintbrush className="h-3 w-3" />
                {m6.paintMask}
              </button>
              <button
                type="button"
                data-testid="smart-patch-mode-erase"
                onClick={() => setEraseMask(true)}
                className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] ${
                  eraseMask ? 'border-indigo-400 bg-indigo-600/30 text-white' : 'border-neutral-700 bg-neutral-900 text-neutral-300'
                }`}
              >
                <Eraser className="h-3 w-3" />
                {m6.eraseMask}
              </button>
            </div>
            {patchedPreview && (
              <button
                type="button"
                data-testid="smart-patch-compare-btn"
                onClick={() => setShowBefore((b) => !b)}
                className="rounded-md border border-indigo-400/60 bg-indigo-600/20 px-2 py-0.5 text-[11px] text-indigo-100"
              >
                {showBefore ? m6.showingBefore : m6.showingAfter}
              </button>
            )}
          </div>
          <div className="flex items-center justify-center overflow-hidden rounded-xl border border-neutral-800 bg-[repeating-conic-gradient(#27272a_0%_25%,#18181b_0%_50%)] bg-[length:14px_14px] p-2">
            <canvas
              ref={viewCanvasRef}
              data-testid="smart-patch-canvas"
              width={pvW}
              height={pvH}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                drawingRef.current = true;
                const pt = toLocal(e);
                lastPtRef.current = pt;
                paintMaskAt(pt.x, pt.y, null);
              }}
              onPointerMove={(e) => {
                if (!drawingRef.current) return;
                const pt = toLocal(e);
                paintMaskAt(pt.x, pt.y, lastPtRef.current);
                lastPtRef.current = pt;
              }}
              onPointerUp={() => { drawingRef.current = false; lastPtRef.current = null; }}
              onPointerCancel={() => { drawingRef.current = false; lastPtRef.current = null; }}
              className="max-h-[380px] max-w-full cursor-crosshair touch-none rounded shadow-lg"
            />
          </div>
        </div>

        <div className="space-y-3 rounded-xl border border-neutral-800 bg-neutral-900/60 p-3 text-xs">
          <label className="block space-y-1">
            <div className="flex justify-between text-neutral-300">
              <span>{m6.maskBrushSize}</span>
              <span className="font-mono text-neutral-400">{brushSize} px</span>
            </div>
            <input type="range" min={8} max={140} value={brushSize} onChange={(e) => setBrushSize(Number(e.target.value))} className="w-full accent-rose-500" />
          </label>
          <label className="block space-y-1">
            <div className="flex justify-between text-neutral-300">
              <span>{m6.patchRadius}</span>
              <span className="font-mono text-neutral-400">{patchRadius} px</span>
            </div>
            <input type="range" min={2} max={8} value={patchRadius} onChange={(e) => setPatchRadius(Number(e.target.value))} className="w-full accent-indigo-500" />
          </label>
          <label className="block space-y-1">
            <div className="flex justify-between text-neutral-300">
              <span>{m6.searchRadius}</span>
              <span className="font-mono text-neutral-400">{searchRadius} px</span>
            </div>
            <input type="range" min={12} max={64} value={searchRadius} onChange={(e) => setSearchRadius(Number(e.target.value))} className="w-full accent-indigo-500" />
          </label>
          <label className="block space-y-1">
            <div className="flex justify-between text-neutral-300">
              <span>{m6.featherRadius}</span>
              <span className="font-mono text-neutral-400">{featherRadius} px</span>
            </div>
            <input type="range" min={0} max={6} value={featherRadius} onChange={(e) => setFeatherRadius(Number(e.target.value))} className="w-full accent-indigo-500" />
          </label>
          <p className="text-[11px] leading-relaxed text-neutral-400">{m6.smartPatchHint}</p>
        </div>
      </div>
    </AtelierModal>
  );
};

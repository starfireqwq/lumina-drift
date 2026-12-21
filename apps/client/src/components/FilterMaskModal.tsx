/**
 * Non-Destructive Per-Layer Filter Mask Editor Modal (M6.3)
 *
 * Attach multiple toggleable filter masks to a layer, edit their filter parameters,
 * paint a grayscale strength mask (white = apply, black = protect), toggle mask invert,
 * save non-destructively onto `layer.filterMasks`, or bake directly into the layer pixels.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, Layers, Plus, Trash2, Wand2 } from 'lucide-react';
import {
  applyLayerFilterMasksToRgba,
  defaultFilterMaskParams,
  normalizeLayerFilterMasks,
  type FilterMaskKind,
  type LayerFilterMask,
} from '@atelier/shared';
import { AtelierModal, modalButton } from './AtelierModal';
import { useI18n } from '../context/I18nContext';

interface FilterMaskModalProps {
  sourceRgba: Uint8Array;
  width: number;
  height: number;
  layerName: string;
  initialMasks?: readonly LayerFilterMask[];
  onSaveMasks: (masks: LayerFilterMask[]) => void;
  onBakeToLayer: (bakedRgba: Uint8Array, masks: LayerFilterMask[]) => Promise<void> | void;
  onClose: () => void;
}

const MASK_KINDS: readonly FilterMaskKind[] = [
  'gaussian',
  'colorAdjust',
  'bloom',
  'chromatic',
  'oilPaint',
  'grayscale',
  'invert',
  'propagateColors',
] as const;

export const FilterMaskModal: React.FC<FilterMaskModalProps> = ({
  sourceRgba,
  width,
  height,
  layerName,
  initialMasks,
  onSaveMasks,
  onBakeToLayer,
  onClose,
}) => {
  const { t } = useI18n();
  const m6 = t.toolsM6;

  const scale = Math.min(1, 480 / Math.max(1, width, height));
  const pvW = Math.max(32, Math.round(width * scale));
  const pvH = Math.max(32, Math.round(height * scale));

  const [masks, setMasks] = useState<LayerFilterMask[]>(() => {
    const existing = normalizeLayerFilterMasks(initialMasks);
    return existing.length > 0
      ? existing
      : [{
          id: `fmask_${Date.now()}`,
          kind: 'gaussian',
          enabled: true,
          opacity: 1,
          inverted: false,
          params: defaultFilterMaskParams('gaussian'),
          maskDataUrl: null,
        }];
  });
  const [selectedId, setSelectedId] = useState<string>(() => masks[0]?.id ?? '');
  const [paintWhite, setPaintWhite] = useState(false); // default black brush hides filter locally
  const [brushSize, setBrushSize] = useState(32);
  const [baking, setBaking] = useState(false);

  const previewRef = useRef<HTMLCanvasElement>(null);
  const pvSourceRef = useRef<Uint8Array | null>(null);
  const maskBufsRef = useRef<Map<string, Uint8Array>>(new Map());
  const drawingRef = useRef(false);
  const lastPtRef = useRef<{ x: number; y: number } | null>(null);
  const [revision, setRevision] = useState(0);

  const selected = masks.find((m) => m.id === selectedId) ?? masks[0] ?? null;

  // Build preview source once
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
      pvSourceRef.current = new Uint8Array(pctx.getImageData(0, 0, pvW, pvH).data);
    }
    // Decode persisted maskDataUrls into pvW x pvH byte arrays
    for (const m of masks) {
      if (m.maskDataUrl && !maskBufsRef.current.has(m.id)) {
        const img = new Image();
        img.onload = () => {
          const c = document.createElement('canvas');
          c.width = pvW;
          c.height = pvH;
          const cx = c.getContext('2d');
          if (!cx) return;
          cx.drawImage(img, 0, 0, pvW, pvH);
          const d = cx.getImageData(0, 0, pvW, pvH).data;
          const buf = new Uint8Array(pvW * pvH);
          for (let i = 0; i < buf.length; i++) buf[i] = d[i * 4];
          maskBufsRef.current.set(m.id, buf);
          setRevision((r) => r + 1);
        };
        img.src = m.maskDataUrl;
      }
    }
  }, [sourceRgba, width, height, pvW, pvH]);

  const ensureMaskBuf = (id: string): Uint8Array => {
    let buf = maskBufsRef.current.get(id);
    if (!buf || buf.length !== pvW * pvH) {
      buf = new Uint8Array(pvW * pvH);
      buf.fill(255);
      maskBufsRef.current.set(id, buf);
    }
    return buf;
  };

  const renderPreview = useCallback(() => {
    const canvas = previewRef.current;
    const ctx = canvas?.getContext('2d');
    const src = pvSourceRef.current;
    if (!canvas || !ctx || !src) return;
    const composed = applyLayerFilterMasksToRgba(src, pvW, pvH, masks, maskBufsRef.current);
    ctx.putImageData(new ImageData(new Uint8ClampedArray(composed), pvW, pvH), 0, 0);
  }, [masks, pvW, pvH, revision]);

  useEffect(() => {
    renderPreview();
  }, [renderPreview]);

  const paintMaskDab = (x: number, y: number) => {
    if (!selected) return;
    const buf = ensureMaskBuf(selected.id);
    const rad = Math.max(2, (brushSize * scale) / 2);
    const r2 = rad * rad;
    const x0 = Math.max(0, Math.floor(x - rad));
    const x1 = Math.min(pvW - 1, Math.ceil(x + rad));
    const y0 = Math.max(0, Math.floor(y - rad));
    const y1 = Math.min(pvH - 1, Math.ceil(y + rad));
    const targetVal = paintWhite ? 255 : 0;
    for (let py = y0; py <= y1; py++) {
      const dy = py - y;
      for (let px = x0; px <= x1; px++) {
        const dx = px - x;
        const d2 = dx * dx + dy * dy;
        if (d2 > r2) continue;
        const falloff = 1 - Math.sqrt(d2) / rad;
        const alpha = Math.min(1, falloff * 1.4);
        const idx = py * pvW + px;
        buf[idx] = Math.round(buf[idx] * (1 - alpha) + targetVal * alpha);
      }
    }
    setRevision((r) => r + 1);
  };

  const encodeMasksForSave = (): LayerFilterMask[] =>
    masks.map((m) => {
      const buf = maskBufsRef.current.get(m.id);
      if (!buf) return m;
      const c = document.createElement('canvas');
      c.width = pvW;
      c.height = pvH;
      const cx = c.getContext('2d');
      if (!cx) return m;
      const img = cx.createImageData(pvW, pvH);
      for (let i = 0; i < buf.length; i++) {
        const v = buf[i];
        img.data[i * 4] = v;
        img.data[i * 4 + 1] = v;
        img.data[i * 4 + 2] = v;
        img.data[i * 4 + 3] = 255;
      }
      cx.putImageData(img, 0, 0);
      return { ...m, maskDataUrl: c.toDataURL('image/png') };
    });

  const buildFullResMaskMap = (): Map<string, Uint8Array> => {
    const out = new Map<string, Uint8Array>();
    for (const [id, pvBuf] of maskBufsRef.current.entries()) {
      const c = document.createElement('canvas');
      c.width = pvW;
      c.height = pvH;
      const cx = c.getContext('2d');
      if (!cx) continue;
      const img = cx.createImageData(pvW, pvH);
      for (let i = 0; i < pvBuf.length; i++) {
        const v = pvBuf[i];
        img.data[i * 4] = v;
        img.data[i * 4 + 1] = v;
        img.data[i * 4 + 2] = v;
        img.data[i * 4 + 3] = 255;
      }
      cx.putImageData(img, 0, 0);
      const fc = document.createElement('canvas');
      fc.width = width;
      fc.height = height;
      const fcx = fc.getContext('2d');
      if (!fcx) continue;
      fcx.drawImage(c, 0, 0, width, height);
      const fd = fcx.getImageData(0, 0, width, height).data;
      const fullBuf = new Uint8Array(width * height);
      for (let i = 0; i < fullBuf.length; i++) fullBuf[i] = fd[i * 4];
      out.set(id, fullBuf);
    }
    return out;
  };

  const patchSelected = (patch: Partial<LayerFilterMask>) => {
    if (!selected) return;
    setMasks((prev) => prev.map((m) => (m.id === selected.id ? { ...m, ...patch } : m)));
  };

  const patchSelectedParam = (key: string, val: number | boolean) => {
    if (!selected) return;
    patchSelected({ params: { ...selected.params, [key]: val } });
  };

  const addMask = (kind: FilterMaskKind) => {
    const next: LayerFilterMask = {
      id: `fmask_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind,
      enabled: true,
      opacity: 1,
      inverted: false,
      params: defaultFilterMaskParams(kind),
      maskDataUrl: null,
    };
    setMasks((prev) => [...prev, next]);
    setSelectedId(next.id);
  };

  const removeMask = (id: string) => {
    maskBufsRef.current.delete(id);
    setMasks((prev) => {
      const next = prev.filter((m) => m.id !== id);
      if (selectedId === id) setSelectedId(next[0]?.id ?? '');
      return next;
    });
  };

  const handleSave = () => {
    onSaveMasks(encodeMasksForSave());
    onClose();
  };

  const handleBake = async () => {
    if (baking) return;
    setBaking(true);
    try {
      const saved = encodeMasksForSave();
      const fullMap = buildFullResMaskMap();
      const baked = applyLayerFilterMasksToRgba(sourceRgba, width, height, saved, fullMap);
      await onBakeToLayer(baked, saved);
      onClose();
    } finally {
      setBaking(false);
    }
  };

  const toLocal = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / Math.max(1, rect.width)) * pvW,
      y: ((e.clientY - rect.top) / Math.max(1, rect.height)) * pvH,
    };
  };

  const filterKindLabel = (kind: FilterMaskKind): string =>
    (t.filters.items as Record<string, string>)[kind] ?? kind;

  return (
    <AtelierModal
      title={`${m6.filterMaskTitle} — ${layerName}`}
      subtitle={m6.filterMaskSubtitle}
      icon={<Wand2 />}
      width="lg"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className={modalButton.secondary}>
            {t.common.cancel}
          </button>
          <button
            type="button"
            data-testid="filter-mask-save-btn"
            onClick={handleSave}
            className={modalButton.secondary}
          >
            {m6.saveNonDestructive}
          </button>
          <button
            type="button"
            data-testid="filter-mask-bake-btn"
            disabled={baking}
            onClick={() => void handleBake()}
            className={modalButton.primary}
          >
            {baking ? m6.processing : m6.applyAndBake}
          </button>
        </>
      }
    >
      <div data-testid="filter-mask-modal" className="grid gap-4 md:grid-cols-[1fr_250px]">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="filter-mask-brush-reveal"
                onClick={() => setPaintWhite(true)}
                className={`rounded-md border px-2 py-0.5 text-[11px] ${
                  paintWhite ? 'border-white bg-white/20 text-white' : 'border-neutral-700 bg-neutral-900 text-neutral-300'
                }`}
              >
                {m6.maskRevealBrush}
              </button>
              <button
                type="button"
                data-testid="filter-mask-brush-hide"
                onClick={() => setPaintWhite(false)}
                className={`rounded-md border px-2 py-0.5 text-[11px] ${
                  !paintWhite ? 'border-indigo-400 bg-indigo-600/30 text-white' : 'border-neutral-700 bg-neutral-900 text-neutral-300'
                }`}
              >
                {m6.maskHideBrush}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!selected) return;
                  ensureMaskBuf(selected.id).fill(255);
                  setRevision((r) => r + 1);
                }}
                className="rounded-md border border-neutral-700 bg-neutral-900 px-2 py-0.5 text-[11px] text-neutral-300 hover:text-white"
              >
                {m6.maskFillAll}
              </button>
            </div>
            <label className="flex items-center gap-1.5 text-[11px] text-neutral-300">
              <span>{m6.maskBrushSize}</span>
              <input type="range" min={8} max={120} value={brushSize} onChange={(e) => setBrushSize(Number(e.target.value))} className="w-20 accent-indigo-500" />
            </label>
          </div>
          <div className="flex items-center justify-center overflow-hidden rounded-xl border border-neutral-800 bg-[repeating-conic-gradient(#27272a_0%_25%,#18181b_0%_50%)] bg-[length:14px_14px] p-2">
            <canvas
              ref={previewRef}
              data-testid="filter-mask-canvas"
              width={pvW}
              height={pvH}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                drawingRef.current = true;
                const pt = toLocal(e);
                lastPtRef.current = pt;
                paintMaskDab(pt.x, pt.y);
              }}
              onPointerMove={(e) => {
                if (!drawingRef.current) return;
                const pt = toLocal(e);
                paintMaskDab(pt.x, pt.y);
                lastPtRef.current = pt;
              }}
              onPointerUp={() => { drawingRef.current = false; lastPtRef.current = null; }}
              onPointerCancel={() => { drawingRef.current = false; lastPtRef.current = null; }}
              className="max-h-[360px] max-w-full cursor-crosshair touch-none rounded shadow-lg"
            />
          </div>
        </div>

        <div className="space-y-3 rounded-xl border border-neutral-800 bg-neutral-900/60 p-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1 font-semibold text-neutral-100">
              <Layers className="h-3.5 w-3.5" />
              {m6.maskStackTitle}
            </span>
            <button
              type="button"
              data-testid="filter-mask-add-btn"
              onClick={() => addMask('gaussian')}
              className="flex items-center gap-0.5 rounded border border-indigo-400/60 bg-indigo-600/20 px-1.5 py-0.5 text-[10px] text-indigo-100 hover:bg-indigo-600/40"
            >
              <Plus className="h-3 w-3" />
              {m6.addMask}
            </button>
          </div>

          <div className="max-h-32 space-y-1 overflow-y-auto">
            {masks.map((m) => (
              <div
                key={m.id}
                onClick={() => setSelectedId(m.id)}
                className={`flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 ${
                  selected?.id === m.id
                    ? 'border-indigo-400 bg-indigo-600/25 text-white'
                    : 'border-neutral-800 bg-neutral-950/50 text-neutral-300'
                }`}
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setMasks((prev) => prev.map((x) => (x.id === m.id ? { ...x, enabled: !x.enabled } : x)));
                  }}
                  className="text-neutral-400 hover:text-white"
                >
                  {m.enabled ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                </button>
                <span className="flex-1 truncate text-[11px]">{filterKindLabel(m.kind)}</span>
                <span className="font-mono text-[10px] text-neutral-400">{Math.round(m.opacity * 100)}%</span>
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); removeMask(m.id); }}
                  className="text-neutral-500 hover:text-rose-400"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>

          {selected && (
            <div className="space-y-2 border-t border-neutral-800 pt-2">
              <label className="block space-y-1">
                <span className="text-[11px] text-neutral-400">{m6.filterKind}</span>
                <select
                  data-testid="filter-mask-kind-select"
                  value={selected.kind}
                  onChange={(e) => {
                    const kind = e.target.value as FilterMaskKind;
                    patchSelected({ kind, params: defaultFilterMaskParams(kind) });
                  }}
                  className="w-full rounded-md border border-neutral-700 bg-neutral-950 px-2 py-1 text-xs text-neutral-100"
                >
                  {MASK_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {filterKindLabel(k)}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <div className="flex justify-between text-[11px] text-neutral-300">
                  <span>{t.toolOptions.opacity}</span>
                  <span className="font-mono text-neutral-400">{Math.round(selected.opacity * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(selected.opacity * 100)}
                  onChange={(e) => patchSelected({ opacity: Number(e.target.value) / 100 })}
                  className="w-full accent-indigo-500"
                />
              </label>

              {typeof selected.params.radius === 'number' && (
                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-neutral-300">
                    <span>{t.filters.params.radius}</span>
                    <span className="font-mono text-neutral-400">{selected.params.radius}</span>
                  </div>
                  <input
                    type="range"
                    min={1}
                    max={selected.kind === 'oilPaint' ? 8 : 24}
                    value={selected.params.radius}
                    onChange={(e) => patchSelectedParam('radius', Number(e.target.value))}
                    className="w-full accent-indigo-500"
                  />
                </label>
              )}

              {selected.kind === 'colorAdjust' && (
                <>
                  <label className="block space-y-1">
                    <div className="flex justify-between text-[11px] text-neutral-300">
                      <span>{t.filters.params.saturation}</span>
                      <span className="font-mono text-neutral-400">{Number(selected.params.saturation ?? 0)}</span>
                    </div>
                    <input
                      type="range"
                      min={-100}
                      max={100}
                      value={Number(selected.params.saturation ?? 0)}
                      onChange={(e) => patchSelectedParam('saturation', Number(e.target.value))}
                      className="w-full accent-indigo-500"
                    />
                  </label>
                  <label className="block space-y-1">
                    <div className="flex justify-between text-[11px] text-neutral-300">
                      <span>{t.filters.params.contrast}</span>
                      <span className="font-mono text-neutral-400">{Number(selected.params.contrast ?? 0)}</span>
                    </div>
                    <input
                      type="range"
                      min={-100}
                      max={100}
                      value={Number(selected.params.contrast ?? 0)}
                      onChange={(e) => patchSelectedParam('contrast', Number(e.target.value))}
                      className="w-full accent-indigo-500"
                    />
                  </label>
                </>
              )}

              <label className="flex items-center justify-between text-[11px] text-neutral-300 cursor-pointer">
                <span>{m6.invertMask}</span>
                <input
                  type="checkbox"
                  data-testid="filter-mask-invert"
                  checked={selected.inverted}
                  onChange={(e) => patchSelected({ inverted: e.target.checked })}
                />
              </label>
            </div>
          )}
        </div>
      </div>
    </AtelierModal>
  );
};

/**
 * Non-Destructive Per-Layer Filter Mask Editor Modal (M6.3)
 *
 * Attach multiple toggleable filter masks to a layer, edit their filter parameters,
 * paint a grayscale strength mask (white = apply, black = protect), toggle mask invert,
 * save non-destructively onto the layer, or bake into its pixels. Everything here is premultiplied
 * like the layer itself, and drawn with the same code as the canvas and the exports.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Eye, EyeOff, Layers, Plus, Trash2, Wand2 } from 'lucide-react';
import {
  defaultFilterMaskParams,
  FILTER_MASK_PARAMS,
  filterMaskParam,
  normalizeLayerFilterMasks,
  renderFilterMasks,
  filterMasksReach,
  showFilterMaskCoverage,
  FILTER_MASK_MAX_SIDE,
  scaleFilterMasks,
  type FilterMaskImage,
  type FilterMaskKind,
  type LayerFilterMask,
} from '@atelier/shared';
import { AtelierModal, modalButton } from './AtelierModal';
import { useI18n } from '../context/I18nContext';
import { hasMaskImage, loadFilterMaskImage, storeFilterMaskImage } from '../engine/filterMaskImages';
import { premultipliedToStraight, shrinkPremultiplied } from '../utils/premultiply';
import { FILTER_MASK_KINDS, filterMaskKindLabel, filterMaskParamLabel } from './filterMaskControls';

interface FilterMaskModalProps {
  sourceRgba: Uint8Array;
  width: number;
  height: number;
  layerName: string;
  initialMasks?: readonly LayerFilterMask[];
  onSaveMasks: (masks: LayerFilterMask[]) => void;
  /** Why this layer cannot be baked (shown, and the button is off) */
  bakeBlockedReason?: string | null;
  onBake: (masks: LayerFilterMask[], options: { signal: AbortSignal; onProgress: (done: number) => void }) => Promise<void>;
  onClose: () => void;
}

/** Longest side of the picture in this window, and of a freshly painted mask */
const PREVIEW_SIDE = 480;
const MASK_SIDE = FILTER_MASK_MAX_SIDE;
type PreviewMode = 'effect' | 'overlay' | 'gray' | 'original';
const whole = { zoom: 1, x: 0.5, y: 0.5 };

const newMask = (kind: FilterMaskKind): LayerFilterMask => ({
  id: `fmask_${crypto.randomUUID()}`, kind, enabled: true, opacity: 1, inverted: false, params: defaultFilterMaskParams(kind),
});

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const FilterMaskModal: React.FC<FilterMaskModalProps> = ({
  sourceRgba,
  width,
  height,
  layerName,
  initialMasks,
  onSaveMasks,
  bakeBlockedReason,
  onBake,
  onClose,
}) => {
  const { t } = useI18n();
  const m6 = t.toolsM6;

  const longSide = Math.max(1, width, height);
  const [view,setView] = useState(whole);
  const [pan,setPan] = useState(false);
  const panFrom = useRef<{x:number; y:number; left:number; top:number} | null>(null);
  const [mode,setMode] = useState<PreviewMode>('overlay');
  const [hatch,setHatch] = useState(false);
  const [tint,setTint] = useState(60);
  const mv = m6.maskView;
  const vw = Math.max(1,Math.round(width/view.zoom)), vh = Math.max(1,Math.round(height/view.zoom));
  const left = Math.max(0,Math.min(width-vw,Math.round(view.x*width-vw/2)));
  const top = Math.max(0,Math.min(height-vh,Math.round(view.y*height-vh/2)));
  const scale = Math.min(1, PREVIEW_SIDE / Math.max(vw,vh));
  const pvW = Math.max(1, Math.round(vw * scale));
  const pvH = Math.max(1, Math.round(vh * scale));
  const zoom = (factor:number) => setView({ zoom:Math.min(64,Math.max(1,view.zoom*factor)),
    x:(left+vw/2)/width, y:(top+vh/2)/height });
  const fitContent = () => {
    let l=width,r=-1,t=height,b=-1;
    for (let y=0,i=3;y<height;y++) for (let x=0;x<width;x++,i+=4) {
      if (!sourceRgba[i]) continue;
      l=Math.min(l,x); r=Math.max(r,x); t=Math.min(t,y); b=y;
    }
    setView(r<0 ? whole : {zoom:Math.max(1,Math.min(64,0.85*width/(r-l+1),0.85*height/(b-t+1))),
      x:(l+r+1)/(2*width),y:(t+b+1)/(2*height)});
    setPan(false);
  };

  const [masks, setMasks] = useState<LayerFilterMask[]>(() => {
    const existing = normalizeLayerFilterMasks(initialMasks);
    return existing.length > 0 ? existing : [newMask('gaussian')];
  });
  const [selectedId, setSelectedId] = useState<string>(() => masks[0]?.id ?? '');
  const [paintWhite, setPaintWhite] = useState(false); // default black brush hides filter locally
  const [brushSize, setBrushSize] = useState(32);
  /** Share done while baking (0..1) */
  const [baking, setBaking] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const bakeRef = useRef<AbortController | null>(null);
  const busy = saving || baking !== null;

  const previewRef = useRef<HTMLCanvasElement>(null);
  const paintedRef = useRef<Map<string, FilterMaskImage>>(new Map());
  /** Masks painted in this window, which have to be stored again */
  const changedRef = useRef<Set<string>>(new Set());
  const drawingRef = useRef(false);
  const lastPtRef = useRef<{ x: number; y: number } | null>(null);
  const [revision, setRevision] = useState(0);

  const selected = masks.find((m) => m.id === selectedId) ?? masks[0] ?? null;

  // Include neighbouring pixels for blur/shift, but paint and display only the viewport.
  const filters = useMemo(() => scaleFilterMasks(masks,scale),[masks,scale]);
  const reach = Math.ceil(filterMasksReach(filters));
  const sample = useMemo(() => {
    const sx = pvW/vw, sy = pvH/vh;
    const docW = width*sx, docH = height*sy;
    const dx = Math.min(reach,Math.floor(left*sx)), dy = Math.min(reach,Math.floor(top*sy));
    const w = dx+pvW+Math.min(reach,Math.floor((width-left-vw)*sx));
    const h = dy+pvH+Math.min(reach,Math.floor((height-top-vh)*sy));
    const region = { x:left*sx-dx, y:top*sy-dy, documentWidth:docW, documentHeight:docH };
    if (vw === width && vh === height) return { source:shrinkPremultiplied(sourceRgba,width,height,pvW,pvH), w,h,dx,dy,region };
    const source = new Uint8Array(w*h*4);
    for(let y=0,p=0;y<h;y++) {
      const y0=Math.max(0,Math.floor((region.y+y)/sy)), y1=Math.min(height,Math.max(y0+1,Math.floor((region.y+y+1)/sy)));
      for(let x=0;x<w;x++,p+=4) {
        const x0=Math.max(0,Math.floor((region.x+x)/sx)), x1=Math.min(width,Math.max(x0+1,Math.floor((region.x+x+1)/sx)));
        let r=0,g=0,b=0,a=0;
        for(let py=y0;py<y1;py++) for(let i=4*(py*width+x0);i<4*(py*width+x1);i+=4) {
          r+=sourceRgba[i]; g+=sourceRgba[i+1]; b+=sourceRgba[i+2]; a+=sourceRgba[i+3];
        }
        const n=(x1-x0)*(y1-y0);
        source[p]=Math.round(r/n); source[p+1]=Math.round(g/n);
        source[p+2]=Math.round(b/n); source[p+3]=Math.round(a/n);
      }
    }
    return {source,w,h,dx,dy,region};
  },[sourceRgba,width,height,left,top,vw,vh,pvW,pvH,reach]);

  // Bring in what was painted before
  useEffect(() => {
    let closed = false;
    for (const mask of masks) {
      if (!hasMaskImage(mask)) continue;
      void loadFilterMaskImage(mask).then((image) => {
        if (closed || !image || paintedRef.current.has(mask.id)) return;
        paintedRef.current.set(mask.id, { ...image, data: image.data.slice() });
        setRevision((r) => r + 1);
      });
    }
    return () => {
      closed = true;
      bakeRef.current?.abort();
    };
    // Only the masks the window opened with can have stored paint
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** The selected mask's paint is stored elsewhere and has not arrived */
  const waitingForPaint = Boolean(selected && hasMaskImage(selected) && !paintedRef.current.has(selected.id));

  const paintOf = (id: string): FilterMaskImage => {
    let image = paintedRef.current.get(id);
    if (!image) {
      const size = Math.min(1, MASK_SIDE / longSide);
      const w = Math.max(1, Math.round(width * size)), h = Math.max(1, Math.round(height * size));
      image = { width: w, height: h, data: new Uint8Array(w * h).fill(255) };
      paintedRef.current.set(id, image);
    }
    changedRef.current.add(id);
    return image;
  };

  // One preview per frame, however many brush moves came in
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const ctx = previewRef.current?.getContext('2d');
      if (!ctx) return;
      const {source,w,h,dx,dy,region}=sample;
      const shown = mode === 'original' || mode === 'gray' ? source
        : renderFilterMasks(source.slice(), w,h, filters, { images: paintedRef.current, region });
      const preview = premultipliedToStraight(shown);
      if ((mode === 'overlay' || mode === 'gray') && selected && !waitingForPaint) {
        showFilterMaskCoverage(preview,w,h,paintedRef.current.get(selected.id),selected.inverted,mode,tint/100,hatch,region);
      }
      ctx.putImageData(new ImageData(new Uint8ClampedArray(preview.buffer),w,h),-dx,-dy);
    });
    return () => cancelAnimationFrame(frame);
  }, [filters, sample, revision, mode, selected, waitingForPaint, tint, hatch]);

  /** `x`, `y` run from 0 to 1 across the canvas */
  const paintMaskDab = (x: number, y: number) => {
    if (!selected || waitingForPaint || busy) return;
    const { width: w, height: h, data } = paintOf(selected.id);
    const rad = Math.max(1.5, brushSize * (w / width) / 2);
    const cx = x * w, cy = y * h, target = paintWhite !== !!selected.inverted ? 255 : 0;
    for (let py = Math.max(0, Math.floor(cy - rad)); py <= Math.min(h - 1, Math.ceil(cy + rad)); py++) {
      for (let px = Math.max(0, Math.floor(cx - rad)); px <= Math.min(w - 1, Math.ceil(cx + rad)); px++) {
        const distance = Math.hypot(px - cx, py - cy);
        if (distance > rad) continue;
        const alpha = Math.min(1, (1 - distance / rad) * 1.4);
        const at = py * w + px;
        data[at] = Math.round(data[at] * (1 - alpha) + target * alpha);
      }
    }
    setRevision((r) => r + 1);
  };

  /** Dabs close enough together to make a line, from the last point to this one */
  const paintMaskLine = (to: { x: number; y: number }) => {
    const from = lastPtRef.current ?? to;
    const length = Math.hypot((to.x - from.x) * width, (to.y - from.y) * height);
    const steps = Math.max(1, Math.ceil(length / Math.max(1, brushSize / 5)));
    for (let i = 1; i <= steps; i++) paintMaskDab(from.x + (to.x - from.x) * i / steps, from.y + (to.y - from.y) * i / steps);
    lastPtRef.current = to;
  };

  /** The masks as the layer keeps them: paint goes to the attachment store, the layer holds its name */
  const storedMasks = (): Promise<LayerFilterMask[]> =>
    Promise.all(masks.map(async (mask) => {
      const { maskDataUrl: legacy, ...rest } = mask;
      const image = paintedRef.current.get(mask.id);
      if (image && (legacy || changedRef.current.has(mask.id))) return { ...rest, image: await storeFilterMaskImage(image) };
      return mask;
    }));

  const patchSelected = (patch: Partial<LayerFilterMask>) => {
    if (!selected) return;
    setMasks((prev) => prev.map((m) => (m.id === selected.id ? { ...m, ...patch } : m)));
  };

  const patchSelectedParam = (key: string, val: number | boolean) => {
    if (!selected) return;
    patchSelected({ params: { ...selected.params, [key]: val } });
  };

  const addMask = (kind: FilterMaskKind) => {
    const next = newMask(kind);
    setMasks((prev) => [...prev, next]);
    setSelectedId(next.id);
  };

  const removeMask = (id: string) => {
    paintedRef.current.delete(id);
    changedRef.current.delete(id);
    setMasks((prev) => {
      const next = prev.filter((m) => m.id !== id);
      if (selectedId === id) setSelectedId(next[0]?.id ?? '');
      return next;
    });
  };

  const handleSave = async () => {
    if (busy) return;
    setSaving(true);
    setProblem(null);
    try {
      onSaveMasks(await storedMasks());
      onClose();
    } catch (error) {
      setProblem(m6.maskSaveFailed.replace('{reason}', reasonOf(error)));
    } finally {
      setSaving(false);
    }
  };

  const handleBake = async () => {
    if (busy || bakeBlockedReason) return;
    const controller = bakeRef.current = new AbortController();
    setBaking(0);
    setProblem(null);
    try {
      await onBake(await storedMasks(), { signal: controller.signal, onProgress: setBaking });
      onClose();
    } catch (error) {
      if (!controller.signal.aborted) setProblem(m6.bakeFailed.replace('{reason}', reasonOf(error)));
    } finally {
      bakeRef.current = null;
      setBaking(null);
    }
  };

  const toLocal = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: (left + vw*(e.clientX - rect.left) / Math.max(1, rect.width))/width,
      y: (top + vh*(e.clientY - rect.top) / Math.max(1, rect.height))/height,
    };
  };

  const filterKindLabel = (kind: FilterMaskKind): string => filterMaskKindLabel(t, kind);

  return (
    <AtelierModal
      title={`${m6.filterMaskTitle} — ${layerName}`}
      subtitle={m6.filterMaskSubtitle}
      icon={<Wand2 />}
      width="lg"
      onClose={onClose}
      footer={
        <>
          <button type="button" data-testid="filter-mask-cancel-btn" onClick={() => (bakeRef.current ? bakeRef.current.abort() : onClose())} className={modalButton.secondary}>
            {t.common.cancel}
          </button>
          <button
            type="button"
            data-testid="filter-mask-save-btn"
            disabled={busy}
            onClick={() => void handleSave()}
            className={modalButton.secondary}
          >
            {m6.saveNonDestructive}
          </button>
          <button
            type="button"
            data-testid="filter-mask-bake-btn"
            disabled={busy || Boolean(bakeBlockedReason)}
            title={bakeBlockedReason ?? undefined}
            onClick={() => void handleBake()}
            className={modalButton.primary}
          >
            {baking === null ? m6.applyAndBake : `${m6.processing} ${Math.round(baking * 100)}%`}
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
                  if (waitingForPaint || busy) return;
                  paintOf(selected.id).data.fill(selected.inverted ? 0 : 255);
                  setRevision((r) => r + 1);
                }}
                className="rounded-md border border-neutral-700 bg-neutral-900 px-2 py-0.5 text-[11px] text-neutral-300 hover:text-white"
              >
                {m6.maskFillAll}
              </button>
            </div>
            <label className="flex items-center gap-1.5 text-[11px] text-neutral-300">
              <span>{m6.maskBrushSize}</span>
              <input type="range" min={8} max={Math.max(120, Math.round(longSide / 4))} value={brushSize} onChange={(e) => setBrushSize(Number(e.target.value))} className="w-20 accent-indigo-500" />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-1 text-[11px] text-neutral-300">
            {(['overlay','gray','effect','original'] as const).map(id =>
              <button type="button" key={id} data-testid={`mask-view-${id}`} aria-pressed={mode===id}
                onClick={()=>setMode(id)} className="rounded-md bg-neutral-800 px-2 py-1.5 aria-pressed:bg-indigo-700 aria-pressed:text-white">{mv[id]}</button>)}
            {mode === 'overlay' && <>
              <input type="range" min={5} max={100} value={tint} aria-label={mv.tint}
                className="w-16 accent-rose-500" onChange={e=>setTint(Number(e.target.value))}/>
              <label className="flex items-center gap-1"><input type="checkbox" checked={hatch} onChange={e=>setHatch(e.target.checked)}/>{mv.hatch}</label>
            </>}
          </div>
          <div className="flex flex-wrap gap-2 text-[11px] text-neutral-300">
            {mode === 'overlay' && <span className="text-rose-400">▧ {mv.red}</span>}
            {mode === 'gray' && <span>{mv.legend}</span>}
            {selected && <span>{filterKindLabel(selected.kind)} · {selected.enabled ? Math.round(selected.opacity*100)+'%' : mv.off}</span>}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-neutral-300 [&_button]:rounded-md [&_button]:bg-neutral-800 [&_button]:px-2 [&_button]:py-1.5">
            <button type="button" data-testid="mask-fit-content" onClick={fitContent}>{mv.fit}</button>
            <button type="button" onClick={()=>{setView(whole);setPan(false);}}>{mv.page}</button>
            <button type="button" aria-label={mv.zoomOut} onClick={()=>zoom(0.5)}>−</button>
            <span>{Math.round(view.zoom*100)}%</span>
            <button type="button" aria-label={mv.zoomIn} onClick={()=>zoom(2)}>＋</button>
            <button type="button" data-testid="mask-pan" aria-pressed={pan} className="aria-pressed:text-cyan-300" onClick={()=>setPan(!pan)}>{pan ? '✓ ' : ''}{mv.pan}</button>
          </div>
          <div className="flex items-center justify-center overflow-hidden rounded-xl border border-neutral-800 bg-[repeating-conic-gradient(#27272a_0%_25%,#18181b_0%_50%)] bg-[length:14px_14px] p-2">
            <canvas
              ref={previewRef}
              data-testid="filter-mask-canvas"
              width={pvW}
              height={pvH}
              onPointerDown={(e) => {
                if (!e.isPrimary || (mode==='original' && !pan)) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                if (pan) {
                  panFrom.current={x:e.clientX,y:e.clientY,left,top};
                  return;
                }
                drawingRef.current = true;
                lastPtRef.current = null;
                paintMaskLine(toLocal(e));
              }}
              onPointerMove={(e) => {
                if (!e.isPrimary) return;
                const start=panFrom.current;
                if (start) {
                  const rect=e.currentTarget.getBoundingClientRect();
                  const u=Math.min(width-vw,Math.max(0,start.left-(e.clientX-start.x)*vw/rect.width));
                  const v=Math.min(height-vh,Math.max(0,start.top-(e.clientY-start.y)*vh/rect.height));
                  setView({zoom:view.zoom,x:(u+vw/2)/width,y:(v+vh/2)/height});
                  return;
                }
                if (!drawingRef.current) return;
                paintMaskLine(toLocal(e));
              }}
              onLostPointerCapture={() => { panFrom.current=null; drawingRef.current = false; lastPtRef.current = null; }}
              style={{width: Math.min(PREVIEW_SIDE,360*pvW/pvH), cursor:pan?'grab':mode==='original'?'default':'crosshair'}}
              className="h-auto max-h-[360px] max-w-full touch-none rounded shadow-lg"
            />
          </div>
          {(problem || bakeBlockedReason || waitingForPaint) && (
            <p data-testid="filter-mask-note" role={problem ? 'alert' : undefined}
              className={`text-[11px] leading-relaxed ${problem ? 'text-rose-300' : 'text-neutral-400'}`}>
              {problem ?? (waitingForPaint ? m6.maskLoading : bakeBlockedReason)}
            </p>
          )}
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
                  {FILTER_MASK_KINDS.map((k) => (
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

              {FILTER_MASK_PARAMS[selected.kind].map(({ key, min, max, step = 1 }) => {
                const value = filterMaskParam(selected, key);
                return (
                  <label key={key} className="block space-y-1">
                    <div className="flex justify-between gap-2 text-[11px] text-neutral-300">
                      <span>{filterMaskParamLabel(t, key)}</span>
                      <span className="font-mono text-neutral-400">{value}</span>
                    </div>
                    <input
                      type="range"
                      data-testid={`filter-mask-param-${key}`}
                      min={min}
                      max={max}
                      step={step}
                      value={value}
                      onChange={(e) => patchSelectedParam(key, Number(e.target.value))}
                      className="w-full accent-indigo-500"
                    />
                  </label>
                );
              })}

              {selected.kind === 'heightToNormal' && (['fromAlpha','reverseHeight','invertY'] as const).map(key => (
                <label key={key} className="flex items-center justify-between text-[11px] text-neutral-300">
                  {filterMaskParamLabel(t, key)}
                  <input type="checkbox" checked={selected.params[key] === true} data-testid={'filter-mask-param-'+key}
                    onChange={e => patchSelectedParam(key, e.target.checked)} />
                </label>
              ))}
              {selected.kind === 'propagateColors' && (
                <label className="flex items-center justify-between text-[11px] text-neutral-300 cursor-pointer">
                  <span>{t.filters.params.preserveAlpha}</span>
                  <input
                    type="checkbox"
                    checked={Boolean(selected.params.preserveAlpha)}
                    onChange={(e) => patchSelectedParam('preserveAlpha', e.target.checked)}
                  />
                </label>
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

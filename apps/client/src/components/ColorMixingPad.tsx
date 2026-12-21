import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { RotateCcw, Trash2, Undo2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { normalizeHexColor } from '../utils/colorPaletteIO';
import {
  hexToRgba, rgbaToHex, sampleMixingBuffer, seedDefaultMixingPad, strokeMixingSegment,
  type MixingPadMode, type RgbaColor,
} from '../utils/mixingPadEngine';

export interface ColorMixingPadProps {
  currentColor: string;
  onPickColor: (hex: string) => void;
  compact?: boolean;
}

export type MixingPaperSurface = 'darkSlate' | 'warmPaper' | 'whiteSketch' | 'linenCanvas';

export const MIXING_PAPER_SURFACES: readonly { id: MixingPaperSurface; baseHex: string; swatch: string }[] = [
  { id: 'darkSlate', baseHex: '#262830', swatch: '#262830' },
  { id: 'warmPaper', baseHex: '#efe7d6', swatch: '#efe7d6' },
  { id: 'whiteSketch', baseHex: '#f6f7f9', swatch: '#f6f7f9' },
  { id: 'linenCanvas', baseHex: '#565b66', swatch: '#565b66' },
] as const;

export const MIXING_PAD_MAX_UNDO = 12;

const WIDTH = 240;
const HEIGHT = 156;
const STORAGE_KEY = 'atelier_mixing_pad_canvas_v1';
const SURFACE_STORAGE_KEY = 'atelier_mixing_pad_surface_v1';

type Point = { x: number; y: number };
type PadStroke = {
  pointerId: number;
  point: Point;
  mode: MixingPadMode;
  color: RgbaColor;
  carry: RgbaColor | null;
};

function canvasPoint(event: PointerEvent<HTMLCanvasElement>): Point {
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(WIDTH - 1, Math.floor((event.clientX - rect.left) * WIDTH / (rect.width || WIDTH)))),
    y: Math.max(0, Math.min(HEIGHT - 1, Math.floor((event.clientY - rect.top) * HEIGHT / (rect.height || HEIGHT)))),
  };
}

function loadSavedSurface(): MixingPaperSurface {
  try {
    const raw = localStorage.getItem(SURFACE_STORAGE_KEY);
    if (raw === 'darkSlate' || raw === 'warmPaper' || raw === 'whiteSketch' || raw === 'linenCanvas') {
      return raw;
    }
  } catch { /* ignore */ }
  return 'darkSlate';
}

/** Paint a textured mixing surface directly into an RGBA buffer (pure, no DOM). */
export function fillMixingPaperSurface(
  buffer: Uint8ClampedArray,
  width: number,
  height: number,
  surface: MixingPaperSurface,
): void {
  const meta = MIXING_PAPER_SURFACES.find((s) => s.id === surface) ?? MIXING_PAPER_SURFACES[0];
  const base = hexToRgba(meta.baseHex);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let delta = 0;
      if (surface === 'warmPaper') {
        // Fine watercolor paper grain
        const n = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
        delta = ((n - Math.floor(n)) - 0.5) * 14;
      } else if (surface === 'whiteSketch') {
        // Subtle toothy drawing paper
        const n = Math.sin(x * 19.31 + y * 53.17) * 29431.21;
        delta = ((n - Math.floor(n)) - 0.5) * 9;
      } else if (surface === 'linenCanvas') {
        // Cross-woven canvas linen threads
        const weave = ((x % 4 === 0 ? 5 : 0) + (y % 4 === 0 ? 5 : 0) - 4);
        delta = weave;
      }
      const idx = (y * width + x) * 4;
      buffer[idx] = Math.max(0, Math.min(255, Math.round(base.r + delta)));
      buffer[idx + 1] = Math.max(0, Math.min(255, Math.round(base.g + delta)));
      buffer[idx + 2] = Math.max(0, Math.min(255, Math.round(base.b + delta)));
      buffer[idx + 3] = 255;
    }
  }
}

function saveCanvas(canvas: HTMLCanvasElement) {
  try {
    localStorage.setItem(STORAGE_KEY, canvas.toDataURL('image/png'));
  } catch {
    // Drawing still works when local storage is disabled or full.
  }
}

export function ColorMixingPad({ currentColor, onPickColor, compact = false }: ColorMixingPadProps) {
  const { t: { studio } } = useI18n();
  const [mode, setMode] = useState<MixingPadMode | 'pick'>('paint');
  const [radius, setRadius] = useState(12);
  const [strength, setStrength] = useState(65);
  const [surface, setSurface] = useState<MixingPaperSurface>(loadSavedSurface);
  const [undoCount, setUndoCount] = useState(0);
  const [sampledColor, setSampledColor] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const padRef = useRef<{ context: CanvasRenderingContext2D; pixels: ImageData } | null>(null);
  const strokeRef = useRef<PadStroke | null>(null);
  const restoreRef = useRef<HTMLImageElement | null>(null);
  const undoStackRef = useRef<Uint8ClampedArray[]>([]);
  const saveTimer = useRef<number | null>(null);
  const dirtyRef = useRef(false);

  const pushUndoSnapshot = () => {
    const pad = padRef.current;
    if (!pad) return;
    undoStackRef.current.push(new Uint8ClampedArray(pad.pixels.data));
    if (undoStackRef.current.length > MIXING_PAD_MAX_UNDO) {
      undoStackRef.current.shift();
    }
    setUndoCount(undoStackRef.current.length);
  };

  const handleUndo = () => {
    const pad = padRef.current;
    const prev = undoStackRef.current.pop();
    if (!pad || !prev) return;
    restoreRef.current = null;
    strokeRef.current = null;
    pad.pixels.data.set(prev);
    pad.context.putImageData(pad.pixels, 0, 0);
    setUndoCount(undoStackRef.current.length);
    dirtyRef.current = true;
    scheduleSave();
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;

    const pixels = context.createImageData(WIDTH, HEIGHT);
    padRef.current = { context, pixels };
    fillMixingPaperSurface(pixels.data, WIDTH, HEIGHT, loadSavedSurface());
    seedDefaultMixingPad(pixels.data, WIDTH, HEIGHT);
    context.putImageData(pixels, 0, 0);

    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved && /^data:image\/[\w.+-]+(?:;[^,]*)?,/i.test(saved)) {
        const image = new Image();
        restoreRef.current = image;
        image.onload = () => {
          if (restoreRef.current !== image) return;
          restoreRef.current = null;
          try {
            context.clearRect(0, 0, WIDTH, HEIGHT);
            context.drawImage(image, 0, 0, WIDTH, HEIGHT);
            pixels.data.set(context.getImageData(0, 0, WIDTH, HEIGHT).data);
          } catch {
            context.putImageData(pixels, 0, 0);
          }
        };
        image.onerror = () => {
          if (restoreRef.current === image) restoreRef.current = null;
        };
        image.src = saved;
      }
    } catch {
      // The seeded pad is already ready to use.
    }

    const flushSave = () => {
      if (!dirtyRef.current) return;
      saveCanvas(canvas);
      dirtyRef.current = false;
    };
    window.addEventListener('pagehide', flushSave);
    return () => {
      window.removeEventListener('pagehide', flushSave);
      restoreRef.current = null;
      padRef.current = null;
      strokeRef.current = null;
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
      flushSave();
    };
  }, []);

  const scheduleSave = () => {
    if (saveTimer.current !== null) return;
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null;
      const canvas = canvasRef.current;
      if (!canvas || strokeRef.current || !dirtyRef.current) return;
      saveCanvas(canvas);
      dirtyRef.current = false;
    }, 180);
  };

  const drawTo = (stroke: PadStroke, point: Point) => {
    const pad = padRef.current;
    if (!pad) return;
    restoreRef.current = null;
    stroke.carry = strokeMixingSegment(pad.pixels.data, WIDTH, HEIGHT, stroke.point.x, stroke.point.y, point.x, point.y, {
      mode: stroke.mode,
      color: stroke.color,
      radius,
      strength: strength / 100,
      carryColor: stroke.carry,
    });
    stroke.point = point;
    pad.context.putImageData(pad.pixels, 0, 0);
    dirtyRef.current = true;
  };

  const handlePointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    const pad = padRef.current;
    if (!pad || strokeRef.current || (event.button !== 0 && event.button !== 2)) return;
    event.preventDefault();
    event.stopPropagation();
    const point = canvasPoint(event);
    if (mode === 'pick' || event.altKey || event.button === 2) {
      const sample = sampleMixingBuffer(pad.pixels.data, WIDTH, HEIGHT, point.x, point.y, 0);
      if (!sample) return;
      const hex = rgbaToHex(sample.r, sample.g, sample.b);
      setSampledColor(hex);
      onPickColor(hex);
      return;
    }

    pushUndoSnapshot();
    const stroke = {
      pointerId: event.pointerId,
      mode,
      point,
      color: hexToRgba(normalizeHexColor(currentColor) ?? '#000000'),
      carry: null,
    };
    strokeRef.current = stroke;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch {}
    drawTo(stroke, point);
  };

  const handlePointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    const stroke = strokeRef.current;
    if (stroke?.pointerId !== event.pointerId) return;
    event.stopPropagation();
    const point = canvasPoint(event);
    if (point.x !== stroke.point.x || point.y !== stroke.point.y) drawTo(stroke, point);
  };

  const finishStroke = (event: PointerEvent<HTMLCanvasElement>) => {
    const stroke = strokeRef.current;
    if (stroke?.pointerId !== event.pointerId) return;
    event.stopPropagation();
    if (event.type === 'pointerup') {
      const point = canvasPoint(event);
      if (point.x !== stroke.point.x || point.y !== stroke.point.y) drawTo(stroke, point);
    }
    strokeRef.current = null;
    scheduleSave();
  };

  const resetPad = (seed: boolean, targetSurface: MixingPaperSurface = surface) => {
    const pad = padRef.current;
    if (!pad) return;
    pushUndoSnapshot();
    restoreRef.current = null;
    strokeRef.current = null;
    fillMixingPaperSurface(pad.pixels.data, WIDTH, HEIGHT, targetSurface);
    if (seed) {
      seedDefaultMixingPad(pad.pixels.data, WIDTH, HEIGHT);
    }
    pad.context.putImageData(pad.pixels, 0, 0);
    dirtyRef.current = true;
    setSampledColor(null);
    scheduleSave();
  };

  const handleSwitchSurface = (nextSurface: MixingPaperSurface) => {
    setSurface(nextSurface);
    try { localStorage.setItem(SURFACE_STORAGE_KEY, nextSurface); } catch { /* ignore */ }
    resetPad(false, nextSurface);
  };

  const currentSurfaceHex = MIXING_PAPER_SURFACES.find((s) => s.id === surface)?.baseHex ?? '#262830';

  return (
    <div className={`flex flex-col ${compact ? 'gap-1.5' : 'gap-2'}`}>
      <div className="flex flex-wrap items-center gap-1" role="group" aria-label={studio.tabMixingPad}>
        {([
          ['paint', studio.mixingPaint],
          ['smudge', studio.mixingSmudge],
          ['pick', studio.mixingPick],
        ] as const).map(([value, label]) => (
          <button key={value} type="button" data-testid={`mixing-pad-mode-${value}`} aria-pressed={mode === value}
            onClick={() => setMode(value)}
            className={`min-h-7 flex-1 rounded-md px-1.5 text-[11px] ${mode === value ? 'bg-indigo-600 text-white' : 'bg-neutral-800 text-neutral-200 hover:bg-neutral-700'}`}>
            {label}
          </button>
        ))}
        <button type="button" data-testid="mixing-pad-undo" onClick={handleUndo} disabled={undoCount === 0}
          title={`${studio.mixingUndo} (${undoCount}/${MIXING_PAD_MAX_UNDO})`} aria-label={studio.mixingUndo}
          className="atelier-icon-btn h-7 w-7 disabled:opacity-40">
          <Undo2 className="h-3.5 w-3.5" />
        </button>
        <button type="button" data-testid="mixing-pad-clear" onClick={() => resetPad(false)}
          title={studio.mixingClear} aria-label={studio.mixingClear} className="atelier-icon-btn h-7 w-7">
          <Trash2 className="h-3.5 w-3.5" />
        </button>
        <button type="button" data-testid="mixing-pad-reset" onClick={() => resetPad(true)}
          title={studio.mixingReset} aria-label={studio.mixingReset} className="atelier-icon-btn h-7 w-7">
          <RotateCcw className="h-3.5 w-3.5" />
        </button>
      </div>
      {/* Paper surface switcher */}
      <div className="flex items-center justify-between gap-1 text-[10px] text-neutral-400">
        <span className="shrink-0">{studio.mixingPaperLabel}</span>
        <div className="flex items-center gap-1" role="group" aria-label={studio.mixingPaperLabel}>
          {MIXING_PAPER_SURFACES.map((item) => (
            <button
              key={item.id}
              type="button"
              data-testid={`mixing-paper-${item.id}`}
              aria-pressed={surface === item.id}
              title={studio.mixingPapers[item.id]}
              onClick={() => handleSwitchSurface(item.id)}
              className={`h-5 w-5 rounded border transition ${
                surface === item.id ? 'scale-105 border-indigo-400 ring-1 ring-indigo-400/70' : 'border-neutral-600 hover:border-neutral-400'
              }`}
              style={{ backgroundColor: item.swatch }}
            />
          ))}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 text-[11px] text-neutral-300">
        <label className="flex min-w-0 flex-col">
          <span className="flex justify-between gap-1"><span>{studio.mixingBrushSize}</span><span className="shrink-0 tabular-nums">{radius} px</span></span>
          <input type="range" min={4} max={28} value={radius} onChange={(event) => setRadius(event.currentTarget.valueAsNumber)} className="w-full accent-indigo-500" />
        </label>
        <label className="flex min-w-0 flex-col">
          <span className="flex justify-between gap-1"><span>{studio.mixingStrength}</span><span className="shrink-0 tabular-nums">{strength}%</span></span>
          <input type="range" min={10} max={100} value={strength} onChange={(event) => setStrength(event.currentTarget.valueAsNumber)} className="w-full accent-indigo-500" />
        </label>
      </div>
      <canvas ref={canvasRef} data-testid="mixing-pad-canvas" width={WIDTH} height={HEIGHT} aria-label={studio.tabMixingPad}
        style={{ width: '100%', height: 'auto', aspectRatio: `${WIDTH} / ${HEIGHT}`, backgroundColor: currentSurfaceHex }}
        className="block cursor-crosshair touch-none select-none rounded-md ring-1 ring-neutral-700"
        onPointerDown={handlePointerDown} onPointerMove={handlePointerMove} onPointerUp={finishStroke}
        onPointerCancel={finishStroke} onLostPointerCapture={finishStroke}
        onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); }} />
      <div data-testid="mixing-pad-sampled" aria-live="polite" className="flex min-h-6 items-center gap-1.5 text-[11px] text-neutral-300">
        {sampledColor ? (
          <>
            <span aria-hidden="true" className="h-4 w-4 rounded border border-neutral-500" style={{ backgroundColor: sampledColor }} />
            <span className="font-mono">{sampledColor}</span>
          </>
        ) : studio.mixingPickHint}
      </div>
    </div>
  );
}

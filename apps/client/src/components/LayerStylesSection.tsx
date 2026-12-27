import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowLeftRight, ChevronDown, ChevronRight, ClipboardCopy, ClipboardPaste, Download, ImagePlus, Plus, Rotate3d, RotateCcw, Sparkles, Trash2, Upload, X } from 'lucide-react';
import {
  applyLayerEffectsToRgba, FOIL_ENV_PRESETS, LAYER_EFFECT_BLENDS, LAYER_GRADIENT_EDGES, LAYER_GRADIENT_SHAPES, LAYER_PATTERN_SHAPES, layerPatternTile, layerShadowOffset,
  MAX_LAYER_GRADIENT_STOPS, normalizeHexColor, onLayerPatternImage, PAPER_TEXTURE_KINDS, scaleLayerEffects,
  type LayerEffectOverlayBlendMode, type LayerEffectsMeta, type LayerGradientStop, type LayerPatternId, type LayerPatternImageRef, type LayerPatternOverlayEffect,
} from '@atelier/shared';
import type { Translations } from '../locales';
import { buildGradientCss, GRADIENT_TOOL_PRESETS, loadCustomToolGradients, type GradientToolStop } from '../engine/gradientTool';
import { importLayerPattern, loadLayerPattern } from '../engine/layerPatternImages';
import {
  BUILT_IN_LAYER_STYLES, FOIL_KINDS, copiedLayerStyle, deleteLayerStyle, importLayerStyles, LAYER_STYLE_DEFAULTS, LAYER_STYLE_FILE_EXTENSION, LAYER_STYLE_KEYS,
  layerGradientEdit, layerStylePresets, layerStylesFile, lightAngleOf, MAX_LAYER_STYLE_PRESETS, saveLayerStyle, type FullLayerEffects, type LayerStyleKey, type LayerStyleOf,
} from '../engine/layerStyles';

export function MiniSlider({
  label, value, min, max, step = 1, suffix = '', testId, trackColor, disabled, onChange, onRelease,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  testId?: string;
  trackColor?: string;
  disabled?: boolean;
  onChange: (next: number) => void;
  onRelease?: () => void;
}) {
  return (
    <label className="flex items-center gap-1.5 text-[10px] text-neutral-300">
      <span className="w-[4.5rem] shrink-0 truncate" title={label}>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} data-testid={testId} disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))} onPointerUp={onRelease} onKeyUp={onRelease}
        data-opacity-track={trackColor}
        style={trackColor ? { ['--op-color' as string]: trackColor } : undefined}
        className={trackColor ? 'atelier-opacity-range min-w-0 flex-1' : 'h-1.5 min-w-0 flex-1 accent-indigo-500'} />
      <span className="w-9 shrink-0 text-right font-mono text-[10px] tabular-nums text-neutral-400">
        {Math.round(value * 10) / 10}{suffix}
      </span>
    </label>
  );
}

function Choice<V extends string>({ value, options, disabled, label, testId, onPick }: {
  value: V; options: ReadonlyArray<{ id: V; label: string; hint?: string }>; disabled?: boolean; label?: string; testId?: string; onPick: (value: V) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} data-testid={testId} className="flex items-center gap-1 text-[10px]">
      {options.map(({ id, label: text, hint }) => (
        <button key={id} type="button" role="radio" disabled={disabled} aria-checked={value === id} data-testid={testId && `${testId}-${id}`}
          title={hint ?? text} onClick={() => onPick(id)}
          className={`min-h-6 min-w-0 flex-1 truncate rounded px-1 py-0.5 transition ${value === id ? 'bg-indigo-600 text-white' : 'bg-neutral-800 text-neutral-400 hover:text-neutral-200'}`}>
          {text}
        </button>
      ))}
    </div>
  );
}

const selectClass = 'min-w-0 flex-1 rounded border border-neutral-700 bg-neutral-950 px-1.5 py-0.5 text-[10px] text-neutral-200';
const iconButton = 'grid h-6 w-6 shrink-0 place-items-center rounded text-neutral-400 transition hover:bg-neutral-800 hover:text-neutral-100 disabled:opacity-40';

function BlendSelect({ value, labels, disabled, onPick }: {
  value: LayerEffectOverlayBlendMode | undefined; labels: Translations['layers']['effects']; disabled?: boolean; onPick: (value: LayerEffectOverlayBlendMode) => void;
}) {
  const names = { normal: labels.blendNormal, multiply: labels.blendMultiply, screen: labels.blendScreen, overlay: labels.blendOverlay };
  return (
    <label className="flex items-center gap-1.5 text-[10px] text-neutral-300">
      <span className="w-[4.5rem] shrink-0 truncate" title={labels.blendMode}>{labels.blendMode}</span>
      <select disabled={disabled} value={value ?? 'normal'} onChange={(e) => onPick(e.target.value as LayerEffectOverlayBlendMode)} className={selectClass}>
        {LAYER_EFFECT_BLENDS.map((mode) => <option key={mode} value={mode}>{names[mode]}</option>)}
      </select>
    </label>
  );
}

/** Where the light comes from: turn the dial or drag the slider */
function AngleControl({ label, value, disabled, onChange, onRelease }: {
  label: string; value: number; disabled?: boolean; onChange: (angle: number) => void; onRelease: () => void;
}) {
  const turn = (event: React.PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - box.left - box.width / 2, y = event.clientY - box.top - box.height / 2;
    if (Math.hypot(x, y) < 2) return;
    const angle = (Math.atan2(-y, x) * 180) / Math.PI;
    onChange(Math.round(event.shiftKey ? Math.round(angle / 15) * 15 : angle));
  };
  const rad = (value * Math.PI) / 180;
  return (
    <div className="flex items-center gap-1.5">
      <button type="button" disabled={disabled} aria-hidden tabIndex={-1} data-testid="layer-style-angle-dial"
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); turn(e); }}
        onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) turn(e); }}
        onPointerUp={onRelease} onPointerCancel={onRelease}
        className="relative h-8 w-8 shrink-0 touch-none rounded-full border border-neutral-600 bg-neutral-950 disabled:opacity-40">
        <span className="absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-amber-300"
          style={{ left: `${50 + Math.cos(rad) * 34}%`, top: `${50 - Math.sin(rad) * 34}%` }} />
      </button>
      <div className="min-w-0 flex-1">
        <MiniSlider label={label} value={value} min={-180} max={180} suffix="°" disabled={disabled} testId="layer-style-angle" onChange={onChange} onRelease={onRelease} />
      </div>
    </div>
  );
}

const asToolStops = (stops: readonly LayerGradientStop[]): GradientToolStop[] => stops.map((stop, i) => ({ id: `${i}`, colorSource: 'custom', ...stop }));
const stopsCss = (stops: readonly LayerGradientStop[]) => buildGradientCss(asToolStops(stops), '#000000', '#ffffff');
const checker = 'repeating-conic-gradient(#52525b 0% 25%, #3f3f46 0% 50%) 0 0 / 8px 8px';

/** The colours of the gradient: drag a stop, tap the bar to add one */
function GradientStops({ stops, labels, tool, disabled, onChange, onRelease }: {
  stops: LayerGradientStop[]; labels: Translations['layers']['effects']; tool: Translations['toolOptions']; disabled?: boolean;
  onChange: (stops: LayerGradientStop[], commit?: boolean) => void; onRelease: () => void;
}) {
  const [picked, setPicked] = useState(0);
  const at = Math.min(picked, stops.length - 1), stop = stops[at];
  const dragging = useRef(false);
  /** Changes the picked stop; it may pass its neighbours */
  const patch = (change: Partial<LayerGradientStop>, from = stops, index = at, commit = false) => {
    const moved = { ...from[index], ...change };
    const next = [...from.slice(0, index), ...from.slice(index + 1)];
    const place = next.findIndex((other) => other.offset > moved.offset);
    next.splice(place < 0 ? next.length : place, 0, moved);
    setPicked(next.indexOf(moved));
    onChange(next, commit);
  };
  const offsetOf = (event: React.PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(1, (event.clientX - box.left) / Math.max(1, box.width)));
  };
  const down = (event: React.PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    const box = event.currentTarget.getBoundingClientRect(), offset = offsetOf(event);
    const reach = (event.pointerType === 'touch' ? 18 : 9) / Math.max(1, box.width);
    let nearest = 0;
    stops.forEach((other, i) => { if (Math.abs(other.offset - offset) < Math.abs(stops[nearest].offset - offset)) nearest = i; });
    event.currentTarget.setPointerCapture(event.pointerId);
    if (Math.abs(stops[nearest].offset - offset) <= reach) setPicked(nearest);
    else if (stops.length < MAX_LAYER_GRADIENT_STOPS) {
      const { color, opacity } = stops[nearest];
      patch({ offset }, [...stops, { offset, color, opacity }], stops.length);
    } else return;
    dragging.current = true;
  };
  const up = () => {
    if (!dragging.current) return;
    dragging.current = false;
    onRelease();
  };
  const presets = useMemo(() => [...GRADIENT_TOOL_PRESETS.map(({ config }) => config.stops), ...loadCustomToolGradients().map((preset) => preset.stops)]
    .filter((list) => list.length <= MAX_LAYER_GRADIENT_STOPS && list.every(({ colorSource }) => colorSource === 'custom'))
    .map((list) => list.map(({ offset, color, opacity }) => ({ offset, color, opacity }))), []);
  return (
    <div className="space-y-1.5">
      <div data-testid="layer-gradient-bar" title={tool.gradientAddStopHint} onPointerDown={down} onPointerUp={up} onPointerCancel={up}
        onPointerMove={(e) => { if (dragging.current) patch({ offset: offsetOf(e) }); }}
        className="relative mx-1.5 h-8 cursor-copy touch-none">
        <div className="absolute inset-x-0 top-0 h-5 overflow-hidden rounded" style={{ background: checker }}>
          <div className="absolute inset-0" style={{ background: stopsCss(stops) }} />
        </div>
        {stops.map((other, i) => (
          <span key={i} data-gradient-stop={i} className={`pointer-events-none absolute top-3.5 h-4 w-3 -translate-x-1/2 rounded-sm border-2 ${i === at ? 'z-10 border-indigo-400' : 'border-neutral-300'}`}
            style={{ left: `${other.offset * 100}%`, background: other.color }} />
        ))}
      </div>
      <div className="flex items-center gap-1">
        <input type="color" disabled={disabled} aria-label={tool.gradientStopColor} data-testid="layer-gradient-stop-color" value={normalizeHexColor(stop.color) ?? '#ffffff'}
          onChange={(e) => patch({ color: e.target.value })} onBlur={onRelease} className="h-5 w-7 shrink-0 rounded border border-neutral-600 bg-transparent" />
        <div className="flex min-w-0 flex-1 gap-1 overflow-x-auto py-0.5">
          {presets.map((list, i) => (
            <button key={i} type="button" disabled={disabled} aria-label={`${labels.gradientOverlay} ${i + 1}`} data-testid="layer-gradient-preset"
              onClick={() => { setPicked(0); onChange(list, true); }} className="relative h-5 w-7 shrink-0 overflow-hidden rounded border border-neutral-600" style={{ background: checker }}>
              <span className="absolute inset-0" style={{ background: stopsCss(list) }} />
            </button>
          ))}
        </div>
        <button type="button" disabled={disabled} title={tool.gradientReverse} aria-label={tool.gradientReverse} data-testid="layer-gradient-reverse" className={iconButton}
          onClick={() => { setPicked(stops.length - 1 - at); onChange(stops.map((other) => ({ ...other, offset: 1 - other.offset })).reverse(), true); }}><ArrowLeftRight className="h-3 w-3" /></button>
        <button type="button" disabled={disabled || stops.length <= 2} title={tool.gradientDeleteStop} aria-label={tool.gradientDeleteStop} data-testid="layer-gradient-delete" className={iconButton}
          onClick={() => { setPicked(Math.max(0, at - 1)); onChange(stops.filter((_, i) => i !== at), true); }}><Trash2 className="h-3 w-3" /></button>
      </div>
      <MiniSlider label={tool.gradientStopPosition} value={Math.round(stop.offset * 100)} min={0} max={100} suffix="%" disabled={disabled}
        onChange={(pct) => patch({ offset: pct / 100 })} onRelease={onRelease} />
      <MiniSlider label={tool.gradientStopOpacity} value={Math.round(stop.opacity * 100)} trackColor={stop.color} min={0} max={100} suffix="%" disabled={disabled}
        onChange={(pct) => patch({ opacity: pct / 100 })} onRelease={onRelease} />
    </div>
  );
}

/** Draws premultiplied or straight pixels into a small canvas */
function Swatch({ draw, deps, className }: { draw: (ctx: CanvasRenderingContext2D) => void; deps: readonly unknown[]; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, 56, 56);
    draw(ctx);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return <canvas ref={ref} width={56} height={56} aria-hidden className={className} />;
}

function PatternSwatch({ effect }: { effect: LayerPatternOverlayEffect }) {
  const [arrived, setArrived] = useState(0);
  const hash = effect.image?.hash;
  useEffect(() => {
    if (!effect.image) return;
    const stop = onLayerPatternImage((here) => { if (here === effect.image?.hash) setArrived((n) => n + 1); });
    void loadLayerPattern(effect.image);
    return stop;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hash]);
  return (
    <Swatch className="h-full w-full bg-neutral-200" deps={[effect.pattern, effect.color, hash, arrived]} draw={(ctx) => {
      const tile = layerPatternTile(effect);
      if (!tile) return;
      const shrink = hash ? Math.max(1, Math.max(tile.width, tile.height) / 56) : 1;
      const out = ctx.createImageData(56, 56);
      for (let y = 0; y < 56; y++) for (let x = 0; x < 56; x++) {
        const from = ((Math.floor(y * shrink) % tile.height) * tile.width + (Math.floor(x * shrink) % tile.width)) * 4, to = (y * 56 + x) * 4, alpha = tile.data[from + 3];
        for (let c = 0; c < 3; c++) out.data[to + c] = alpha ? (tile.data[from + c] * 255) / alpha : 0;
        out.data[to + 3] = alpha;
      }
      ctx.putImageData(out, 0, 0);
    }} />
  );
}

let sampleShape: Uint8ClampedArray | null = null;
/** A rounded star to show styles on */
function styleSample(): Uint8ClampedArray {
  if (sampleShape) return sampleShape;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 56;
  const ctx = canvas.getContext('2d')!;
  ctx.lineJoin = 'round';
  ctx.lineWidth = 6;
  ctx.fillStyle = ctx.strokeStyle = '#7C8CF8';
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const angle = (i * Math.PI) / 5 - Math.PI / 2, reach = i % 2 ? 9.5 : 18;
    ctx.lineTo(28 + Math.cos(angle) * reach, 29 + Math.sin(angle) * reach);
  }
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  return (sampleShape = ctx.getImageData(0, 0, 56, 56).data);
}
function StyleSwatch({ effects }: { effects: LayerEffectsMeta }) {
  return (
    <Swatch className="h-9 w-9" deps={[effects]} draw={(ctx) => {
      const out = ctx.createImageData(56, 56);
      out.data.set(applyLayerEffectsToRgba(new Uint8ClampedArray(styleSample()), 56, 56, scaleLayerEffects(effects, 0.4)));
      ctx.putImageData(out, 0, 0);
    }} />
  );
}

/** One look object per foil, so that its picture is drawn once */
const foilLooks = new Map<string, LayerEffectsMeta>();
function foilKindLook(id: string): LayerEffectsMeta {
  let look = foilLooks.get(id);
  if (!look) foilLooks.set(id, look = { enabled: true, foil: { ...LAYER_STYLE_DEFAULTS.foil, ...FOIL_KINDS.find((k) => k.id === id)!.foil, enabled: true } });
  return look;
}

function downloadText(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

const fill = (text: string, values: Record<string, string | number>) => Object.entries(values).reduce((out, [key, value]) => out.replace(`{${key}}`, String(value)), text);

interface LayerStylesSectionProps {
  draft: FullLayerEffects;
  canEdit: boolean;
  isGroup: boolean;
  t: Translations;
  /** The light of the canvas */
  light: number;
  /** How many layers a pasted style goes to */
  targetCount: number;
  onChange: (next: FullLayerEffects, commit: boolean) => void;
  onCommit: () => void;
  onLight: (angle: number, commit: boolean) => void;
  onReset: () => void;
  /** Opens the picture as a card to tilt */
  onLookAtFoil?: () => void;
  /** Puts a whole style on the picked layers */
  onApplyStyle: (effects: LayerEffectsMeta) => void;
}

/** Which effects are unfolded: stays when the panel shows another tab for a while */
let lastOpen: ReadonlySet<LayerStyleKey> = new Set(['border']);

/** 圖層樣式: every effect of the layer, its presets, and copying a style to other layers */
export function LayerStylesSection({ draft, canEdit, isGroup, t, light, targetCount, onChange, onCommit, onLight, onReset, onLookAtFoil, onApplyStyle }: LayerStylesSectionProps) {
  const labels = t.layers.effects, prop = t.layers.properties, tool = t.toolOptions;
  const [open, setOpen] = useState(() => lastOpen);
  useEffect(() => { lastOpen = open; }, [open]);
  const [showPresets, setShowPresets] = useState(false);
  const [name, setName] = useState('');
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
  const [ownImage, setOwnImage] = useState<LayerPatternImageRef | null>(draft.patternOverlay.image ?? null);
  const stylesFile = useRef<HTMLInputElement>(null), patternFile = useRef<HTMLInputElement>(null);
  const copied = useSyncExternalStore(copiedLayerStyle.subscribe, copiedLayerStyle.get);
  const saved = useSyncExternalStore(layerStylePresets.subscribe, layerStylePresets.get);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const isOn = (key: LayerStyleKey) => draft.enabled && draft[key].enabled;
  const anyOn = LAYER_STYLE_KEYS.some(isOn);
  const lightNow = lightAngleOf(draft) ?? light;

  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(null), 4000);
    return () => clearTimeout(timer);
  }, [status]);
  const image = draft.patternOverlay.image;
  useEffect(() => { if (image) setOwnImage(image); }, [image]);

  const update = <K extends LayerStyleKey>(key: K, patch: Partial<LayerStyleOf<K>>, commit = false) => {
    let cur = draftRef.current;
    if (!cur.enabled) {
      // All effects can be off at once: turning one on again must not bring the others back
      cur = { ...cur };
      for (const other of LAYER_STYLE_KEYS) (cur as Record<string, unknown>)[other] = { ...cur[other], enabled: false };
    }
    const effect = { ...cur[key], ...patch } as LayerStyleOf<K>;
    const next = { ...cur, enabled: effect.enabled || cur.enabled, [key]: effect };
    draftRef.current = next;
    onChange(next, commit);
  };
  const toggle = (key: LayerStyleKey, enabled: boolean) => {
    const fresh = enabled && JSON.stringify(draft[key]) === JSON.stringify(LAYER_STYLE_DEFAULTS[key]);
    if (enabled) setOpen((prev) => new Set(prev).add(key));
    if (key === 'dropShadow') {
      const drop = draft.dropShadow, distance = drop.distance ?? Math.round(Math.hypot(drop.offsetX, drop.offsetY) * 10) / 10;
      const lit = enabled && (fresh || drop.useLight), place = lit ? layerShadowOffset(lightNow, distance) : null;
      update('dropShadow', { enabled, ...(place ? { useLight: true, distance, offsetX: place.x, offsetY: place.y } : {}) }, true);
    } else if (key === 'innerShadow' || key === 'bevel') update(key, { enabled, ...(draft[key].useLight ? { angle: lightNow } : {}) }, true);
    else update(key, { enabled }, true);
  };
  const setLit = (key: 'dropShadow' | 'innerShadow' | 'bevel', useLight: boolean) => {
    if (key !== 'dropShadow') return update(key, { useLight, ...(useLight ? { angle: lightNow } : {}) }, true);
    if (!useLight) return update(key, { useLight: undefined, distance: undefined }, true);
    const distance = Math.round(Math.hypot(draft.dropShadow.offsetX, draft.dropShadow.offsetY) * 10) / 10, { x, y } = layerShadowOffset(lightNow, distance);
    update(key, { useLight, distance, offsetX: x, offsetY: y }, true);
  };

  /* The ends of the gradient can be dragged on the canvas while its settings are open */
  const gradient = draft.gradientOverlay;
  const editing = canEdit && isOn('gradientOverlay') && open.has('gradientOverlay');
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;
  const updateRef = useRef(update);
  updateRef.current = update;
  const { start, end } = gradient;
  useEffect(() => {
    if (!editing) return;
    layerGradientEdit.set({ start, end, move: (from, to) => updateRef.current('gradientOverlay', { start: from, end: to }), done: () => commitRef.current() });
  }, [editing, start.x, start.y, end.x, end.y]);
  useEffect(() => (editing ? () => layerGradientEdit.set(null) : undefined), [editing]);

  const pct = (key: Exclude<LayerStyleKey, 'bevel'>, color: string) => (
    <MiniSlider label={labels.opacity} value={Math.round(draft[key].opacity * 100)} trackColor={color} min={0} max={100} suffix="%" disabled={!canEdit} testId={`layer-style-${key}-opacity`}
      onChange={(value) => update(key, { opacity: value / 100 })} onRelease={onCommit} />
  );
  const slider = <K extends LayerStyleKey>(key: K, field: keyof LayerStyleOf<K> & string, label: string, min: number, max: number, suffix = 'px', step = 1) => (
    <MiniSlider label={label} value={Number((draft[key] as unknown as Record<string, unknown>)[field] ?? 0)} min={min} max={max} step={step} suffix={suffix} disabled={!canEdit}
      testId={`layer-style-${key}-${field}`} onChange={(value) => update(key, { [field]: value } as unknown as Partial<LayerStyleOf<K>>)} onRelease={onCommit} />
  );
  const color = (key: 'border' | 'dropShadow' | 'innerShadow' | 'outerGlow' | 'innerGlow' | 'colorOverlay' | 'foil') => (
    <input type="color" disabled={!canEdit} aria-label={`${labels[key]} ${labels.color}`} data-testid={`layer-style-${key}-color`} value={normalizeHexColor(draft[key].color) ?? '#000000'}
      onChange={(e) => update(key, { color: e.target.value, enabled: true })} onBlur={onCommit} className="h-5 w-7 shrink-0 cursor-pointer rounded border border-neutral-600 bg-transparent" />
  );
  const lightRow = (key: 'dropShadow' | 'innerShadow' | 'bevel') => {
    const lit = Boolean(draft[key].useLight);
    const own = key === 'dropShadow' ? 0 : draft[key].angle;
    return (
      <>
        <label className="flex items-center gap-1.5 text-[10px] text-neutral-300" title={labels.useLightHint}>
          <input type="checkbox" disabled={!canEdit} checked={lit} data-testid={`layer-style-${key}-light`} onChange={(e) => setLit(key, e.target.checked)} className="accent-indigo-500" />
          <span className="min-w-0 truncate">{labels.useLight}</span>
        </label>
        {lit
          ? <AngleControl label={labels.light} value={lightNow} disabled={!canEdit} onChange={(angle) => onLight(angle, false)} onRelease={() => onLight(lightNow, true)} />
          : key !== 'dropShadow' && <AngleControl label={labels.angle} value={own > 180 ? own - 360 : own} disabled={!canEdit} onChange={(angle) => update(key, { angle })} onRelease={onCommit} />}
      </>
    );
  };

  const share = (field: 'roughness' | 'crinkle' | 'grain' | 'iridescence' | 'iridescenceBlur', label: string) => (
    <MiniSlider label={label} value={Math.round((draft.foil[field] ?? 0) * 100)} min={0} max={100} suffix="%" disabled={!canEdit} testId={`layer-style-foil-${field}`}
      onChange={(value) => update('foil', { [field]: value / 100 })} onRelease={onCommit} />
  );

  const bodies: Record<LayerStyleKey, () => React.ReactNode> = {
    foil: () => {
      const { foil } = draft, material = t.materialBrush;
      const names = {
        gold: material.presetGoldFoil, matte: material.presetMatteFoil, silver: material.presetSilver, brushed: material.presetBrushedMetal,
        holoSilver: material.presetHoloSilver, holoWhite: material.presetHoloWhite, holoBlack: material.presetHoloBlack,
      };
      return (
        <>
          <div role="radiogroup" aria-label={labels.foil} className="flex flex-wrap gap-1">
            {FOIL_KINDS.map(({ id, foil: kind }) => {
              const chosen = (Object.keys(kind) as Array<keyof typeof kind>).every((k) => (k === 'color' ? kind.color.toLowerCase() === foil.color.toLowerCase() : kind[k] === foil[k]));
              return (
                <button key={id} type="button" role="radio" aria-checked={chosen} disabled={!canEdit} title={names[id]} aria-label={names[id]} data-testid={`layer-foil-${id}`}
                  onClick={() => update('foil', { ...kind, ownColor: false }, true)} className={`grid h-[38px] w-[38px] place-items-center overflow-hidden rounded border ${chosen ? 'border-indigo-400 ring-1 ring-indigo-400' : 'border-neutral-700'}`}>
                  <StyleSwatch effects={foilKindLook(id)} />
                </button>
              );
            })}
          </div>
          <label className="flex items-center gap-1.5 text-[10px] text-neutral-300">
            <input type="checkbox" disabled={!canEdit} checked={foil.ownColor} data-testid="layer-style-foil-own" onChange={(e) => update('foil', { ownColor: e.target.checked }, true)} className="accent-indigo-500" />
            <span className="min-w-0 truncate">{labels.foilOwnColor}</span>
          </label>
          {pct('foil', foil.color)}
          {share('roughness', material.roughnessLabel)}
          {share('iridescence', material.iridescenceLabel)}
          {share('iridescenceBlur', material.iridescenceBlurLabel)}
          <Choice value={foil.relief} disabled={!canEdit} label={labels.foilRelief} testId="layer-style-foil-relief" onPick={(relief) => update('foil', { relief }, true)}
            options={[{ id: 'flat', label: labels.foilFlat }, { id: 'up', label: labels.foilUp }, { id: 'down', label: labels.foilDown }]} />
          {foil.relief !== 'flat' && <>
            {slider('foil', 'reliefSize', labels.foilReliefSize, 1, 64)}
            <MiniSlider label={labels.depth} value={Math.round(foil.reliefDepth * 100)} min={5} max={500} suffix="%" disabled={!canEdit} testId="layer-style-foil-reliefDepth" onChange={(value) => update('foil', { reliefDepth: value / 100 })} onRelease={onCommit} />
          </>}
          <AngleControl label={material.lightAngleLabel} value={foil.angle > 180 ? foil.angle - 360 : foil.angle} disabled={!canEdit} onChange={(angle) => update('foil', { angle })} onRelease={onCommit} />
          <MiniSlider label={material.lightTiltLabel} value={Math.round(foil.tilt * 100)} min={-100} max={100} disabled={!canEdit} testId="layer-style-foil-tilt" onChange={(value) => update('foil', { tilt: value / 100 })} onRelease={onCommit} />
          {onLookAtFoil && (
            <button type="button" data-testid="layer-style-foil-look" title={labels.foilLookButtonHint} onClick={onLookAtFoil}
              className="flex min-h-7 w-full items-center justify-center gap-1 rounded bg-neutral-800 px-2 text-[10px] text-amber-200 hover:bg-neutral-700"><Rotate3d className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{labels.foilLook}</span></button>
          )}
          <details data-testid="layer-style-foil-more" className="group">
            <summary className="flex cursor-pointer select-none items-center gap-1 text-[10px] text-neutral-400 hover:text-neutral-200"><ChevronRight className="h-3 w-3 transition-transform group-open:rotate-90" />{labels.foilMore}</summary>
            <div className="space-y-1.5 pt-1.5">
              {share('crinkle', labels.foilCrinkle)}
              {share('grain', material.foilGrainLabel)}
              <MiniSlider label={labels.foilTexture} value={Math.round(foil.texture * 100)} min={25} max={400} suffix="%" disabled={!canEdit} testId="layer-style-foil-texture" onChange={(value) => update('foil', { texture: value / 100 })} onRelease={onCommit} />
              <MiniSlider label={material.bandsLabel} value={foil.bands} min={0.5} max={8} step={0.1} disabled={!canEdit} testId="layer-style-foil-bands" onChange={(bands) => update('foil', { bands })} onRelease={onCommit} />
              <label className="flex items-center gap-1.5 text-[10px] text-neutral-300">
                <span className="w-[4.5rem] shrink-0 truncate" title={material.envPresetLabel}>{material.envPresetLabel}</span>
                <select disabled={!canEdit} value={foil.env} data-testid="layer-style-foil-env" onChange={(e) => update('foil', { env: e.target.value as typeof foil.env }, true)} className={selectClass}>
                  {FOIL_ENV_PRESETS.map((env) => <option key={env} value={env}>{material.envPresets[env]}</option>)}
                </select>
              </label>
            </div>
          </details>
        </>
      );
    },
    border: () => {
      const { border } = draft;
      return (
        <>
          <MiniSlider label={labels.width} value={border.width} min={1} max={40} suffix="px" disabled={!canEdit} testId="layer-effect-border-width" onChange={(width) => update('border', { width })} onRelease={onCommit} />
          {pct('border', border.color)}
          {isGroup && (
            <Choice value={border.scope ?? 'outline'} disabled={!canEdit} label={prop.folderBorder} testId="layer-folder-border" onPick={(scope) => update('border', { scope }, true)}
              options={[{ id: 'outline', label: prop.folderBorderOutline, hint: prop.folderBorderOutlineHint }, { id: 'each', label: prop.folderBorderEach, hint: prop.folderBorderEachHint }]} />
          )}
          <Choice value={border.mode} disabled={!canEdit} testId="layer-effect-border-mode" onPick={(mode) => update('border', { mode }, true)}
            options={[{ id: 'edge', label: labels.borderEdge }, { id: 'watercolor', label: labels.borderWatercolor }]} />
          {border.mode === 'watercolor' && (
            <>
              <MiniSlider label={labels.watercolorDarkness} value={Math.round((border.watercolorDarkness ?? 0.55) * 100)} min={0} max={100} suffix="%" disabled={!canEdit}
                onChange={(value) => update('border', { watercolorDarkness: value / 100 })} onRelease={onCommit} />
              {slider('border', 'watercolorBlur', labels.watercolorBlur, 0, 32)}
            </>
          )}
        </>
      );
    },
    dropShadow: () => (
      <>
        {lightRow('dropShadow')}
        {draft.dropShadow.useLight ? (
          <MiniSlider label={labels.distance} value={draft.dropShadow.distance ?? 0} min={0} max={64} suffix="px" disabled={!canEdit} testId="layer-style-dropShadow-distance"
            onChange={(distance) => { const { x, y } = layerShadowOffset(lightNow, distance); update('dropShadow', { distance, offsetX: x, offsetY: y }); }} onRelease={onCommit} />
        ) : <>{slider('dropShadow', 'offsetX', labels.offsetX, -48, 48)}{slider('dropShadow', 'offsetY', labels.offsetY, -48, 48)}</>}
        {slider('dropShadow', 'blur', labels.blur, 0, 64)}{slider('dropShadow', 'spread', labels.spread, 0, 32)}{pct('dropShadow', draft.dropShadow.color)}
      </>
    ),
    innerShadow: () => (
      <>
        {lightRow('innerShadow')}
        {slider('innerShadow', 'distance', labels.distance, 0, 64)}{slider('innerShadow', 'blur', labels.blur, 0, 64)}{slider('innerShadow', 'choke', labels.choke, 0, 32)}
        {pct('innerShadow', draft.innerShadow.color)}
        <BlendSelect value={draft.innerShadow.blendMode} labels={labels} disabled={!canEdit} onPick={(blendMode) => update('innerShadow', { blendMode }, true)} />
      </>
    ),
    outerGlow: () => <>{slider('outerGlow', 'radius', labels.radius, 1, 64)}{slider('outerGlow', 'spread', labels.spread, 0, 32)}{pct('outerGlow', draft.outerGlow.color)}</>,
    innerGlow: () => (
      <>
        <Choice value={draft.innerGlow.source} disabled={!canEdit} testId="layer-style-innerGlow-source" onPick={(source) => update('innerGlow', { source }, true)}
          options={[{ id: 'edge', label: labels.glowEdge }, { id: 'center', label: labels.glowCenter }]} />
        {slider('innerGlow', 'radius', labels.radius, 1, 64)}{slider('innerGlow', 'choke', labels.choke, 0, 32)}{pct('innerGlow', draft.innerGlow.color)}
        <BlendSelect value={draft.innerGlow.blendMode} labels={labels} disabled={!canEdit} onPick={(blendMode) => update('innerGlow', { blendMode }, true)} />
      </>
    ),
    bevel: () => {
      const { bevel } = draft;
      const side = (part: 'highlight' | 'shadow') => {
        const colorKey = `${part}Color` as const, opacityKey = `${part}Opacity` as const, blendKey = `${part}Blend` as const;
        return (
          <div className="space-y-1 border-t border-neutral-800/80 pt-1">
            <div className="flex items-center justify-between text-[10px] text-neutral-300">
              <span>{part === 'highlight' ? labels.highlight : labels.shade}</span>
              <input type="color" disabled={!canEdit} aria-label={part === 'highlight' ? labels.highlight : labels.shade} data-testid={`layer-style-bevel-${colorKey}`} value={normalizeHexColor(bevel[colorKey]) ?? '#ffffff'}
                onChange={(e) => update('bevel', { [colorKey]: e.target.value })} onBlur={onCommit} className="h-4 w-6 rounded border border-neutral-600 bg-transparent" />
            </div>
            <MiniSlider label={labels.opacity} value={Math.round(bevel[opacityKey] * 100)} trackColor={bevel[colorKey]} min={0} max={100} suffix="%" disabled={!canEdit}
              onChange={(value) => update('bevel', { [opacityKey]: value / 100 })} onRelease={onCommit} />
            <BlendSelect value={bevel[blendKey]} labels={labels} disabled={!canEdit} onPick={(mode) => update('bevel', { [blendKey]: mode }, true)} />
          </div>
        );
      };
      return (
        <>
          <Choice value={bevel.style} disabled={!canEdit} testId="layer-style-bevel-style" onPick={(style) => update('bevel', { style }, true)}
            options={[{ id: 'inner', label: labels.bevelInner }, { id: 'outer', label: labels.bevelOuter }, { id: 'emboss', label: labels.bevelEmboss }]} />
          <Choice value={bevel.direction} disabled={!canEdit} testId="layer-style-bevel-direction" onPick={(direction) => update('bevel', { direction }, true)}
            options={[{ id: 'up', label: labels.bevelUp }, { id: 'down', label: labels.bevelDown }]} />
          {lightRow('bevel')}
          <MiniSlider label={labels.depth} value={Math.round(bevel.depth * 100)} min={5} max={500} suffix="%" disabled={!canEdit} testId="layer-style-bevel-depth" onChange={(value) => update('bevel', { depth: value / 100 })} onRelease={onCommit} />
          {slider('bevel', 'size', labels.size, 1, 64)}{slider('bevel', 'soften', labels.soften, 0, 32)}
          {side('highlight')}{side('shadow')}
        </>
      );
    },
    colorOverlay: () => (
      <>
        {pct('colorOverlay', draft.colorOverlay.color)}
        <BlendSelect value={draft.colorOverlay.blendMode} labels={labels} disabled={!canEdit} onPick={(blendMode) => update('colorOverlay', { blendMode }, true)} />
      </>
    ),
    gradientOverlay: () => {
      const edges = { clamp: tool.gradientEdgeClamp, repeat: tool.gradientEdgeRepeat, mirror: tool.gradientEdgeMirror, none: tool.gradientEdgeNone };
      const shapes = { linear: tool.gradientLinear, radial: tool.gradientRadial, ellipse: tool.gradientEllipse };
      const untouched = JSON.stringify([gradient.start, gradient.end]);
      return (
        <>
          <GradientStops stops={gradient.stops} labels={labels} tool={tool} disabled={!canEdit} onChange={(stops, commit) => update('gradientOverlay', { stops }, commit)} onRelease={onCommit} />
          <Choice value={gradient.shape} disabled={!canEdit} testId="layer-style-gradient-shape" onPick={(shape) => {
            // The plain top-to-bottom line would put a round gradient's middle on the canvas edge, and the other way round
            const line = JSON.stringify([LAYER_STYLE_DEFAULTS.gradientOverlay.start, LAYER_STYLE_DEFAULTS.gradientOverlay.end]), middle = { x: 0.5, y: 0.5 };
            const round = JSON.stringify([middle, LAYER_STYLE_DEFAULTS.gradientOverlay.end]);
            const place = shape !== 'linear' && untouched === line ? { start: middle } : shape === 'linear' && untouched === round ? { start: LAYER_STYLE_DEFAULTS.gradientOverlay.start } : {};
            update('gradientOverlay', { shape, ...place }, true);
          }} options={LAYER_GRADIENT_SHAPES.map((id) => ({ id, label: shapes[id] }))} />
          <div className="flex items-center gap-1 text-[10px] text-neutral-400">
            <span className="min-w-0 flex-1">{labels.gradientDragHint}</span>
            <button type="button" disabled={!canEdit} title={labels.gradientResetPlace} aria-label={labels.gradientResetPlace} data-testid="layer-style-gradient-reset" className={iconButton}
              onClick={() => update('gradientOverlay', { start: gradient.shape === 'linear' ? LAYER_STYLE_DEFAULTS.gradientOverlay.start : { x: 0.5, y: 0.5 }, end: LAYER_STYLE_DEFAULTS.gradientOverlay.end }, true)}>
              <RotateCcw className="h-3 w-3" /></button>
          </div>
          <label className="flex items-center gap-1.5 text-[10px] text-neutral-300">
            <span className="w-[4.5rem] shrink-0 truncate" title={tool.gradientEdgeMode}>{tool.gradientEdgeMode}</span>
            <select disabled={!canEdit} value={gradient.edgeMode} data-testid="layer-style-gradient-edge" onChange={(e) => update('gradientOverlay', { edgeMode: e.target.value as typeof gradient.edgeMode }, true)} className={selectClass}>
              {LAYER_GRADIENT_EDGES.map((edge) => <option key={edge} value={edge}>{edges[edge]}</option>)}
            </select>
          </label>
          {pct('gradientOverlay', gradient.stops[0].color)}
          <BlendSelect value={gradient.blendMode} labels={labels} disabled={!canEdit} onPick={(blendMode) => update('gradientOverlay', { blendMode }, true)} />
        </>
      );
    },
    patternOverlay: () => {
      const pattern = draft.patternOverlay;
      const nameOf = (id: LayerPatternId) => (t.paperTexture.kinds as Record<string, string>)[id] ?? (labels.patterns as Record<string, string>)[id] ?? id;
      const cell = (chosen: boolean) => `h-7 w-7 overflow-hidden rounded border ${chosen ? 'border-indigo-400 ring-1 ring-indigo-400' : 'border-neutral-700'}`;
      return (
        <>
          <div role="radiogroup" aria-label={labels.patternOverlay} className="flex flex-wrap gap-1">
            {[...LAYER_PATTERN_SHAPES, ...PAPER_TEXTURE_KINDS].map((id) => (
              <button key={id} type="button" role="radio" aria-checked={!pattern.image && pattern.pattern === id} disabled={!canEdit} title={nameOf(id)} aria-label={nameOf(id)} data-testid={`layer-pattern-${id}`}
                onClick={() => update('patternOverlay', { pattern: id, image: null }, true)} className={cell(!pattern.image && pattern.pattern === id)}>
                <PatternSwatch effect={{ ...LAYER_STYLE_DEFAULTS.patternOverlay, pattern: id, color: pattern.color }} />
              </button>
            ))}
            {ownImage && (
              <button type="button" role="radio" aria-checked={pattern.image?.hash === ownImage.hash} disabled={!canEdit} title={labels.ownPattern} aria-label={labels.ownPattern} data-testid="layer-pattern-own"
                onClick={() => update('patternOverlay', { image: ownImage }, true)} className={cell(pattern.image?.hash === ownImage.hash)}>
                <PatternSwatch effect={{ ...pattern, image: ownImage }} />
              </button>
            )}
            <button type="button" disabled={!canEdit} title={labels.importPattern} aria-label={labels.importPattern} data-testid="layer-pattern-import" onClick={() => patternFile.current?.click()}
              className="grid h-7 w-7 place-items-center rounded border border-dashed border-neutral-600 text-neutral-400 hover:text-neutral-100"><ImagePlus className="h-3.5 w-3.5" /></button>
            <input ref={patternFile} type="file" hidden accept="image/*" data-testid="layer-pattern-file" onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (file) void importLayerPattern(file).catch(() => null).then((ref) => {
                if (ref) updateRef.current('patternOverlay', { image: ref, enabled: true }, true);
                else setStatus({ text: labels.importPatternFailed, error: true });
              });
            }} />
          </div>
          {!pattern.image && (LAYER_PATTERN_SHAPES as readonly string[]).includes(pattern.pattern) && (
            <label className="flex items-center gap-1.5 text-[10px] text-neutral-300">
              <span className="w-[4.5rem] shrink-0 truncate">{labels.color}</span>
              <input type="color" disabled={!canEdit} data-testid="layer-style-patternOverlay-color" value={normalizeHexColor(pattern.color) ?? '#000000'} onChange={(e) => update('patternOverlay', { color: e.target.value })} onBlur={onCommit}
                className="h-5 w-7 rounded border border-neutral-600 bg-transparent" />
            </label>
          )}
          <MiniSlider label={labels.scale} value={Math.round(pattern.scale * 100)} min={5} max={400} suffix="%" disabled={!canEdit} testId="layer-style-patternOverlay-scale" onChange={(value) => update('patternOverlay', { scale: value / 100 })} onRelease={onCommit} />
          {slider('patternOverlay', 'angle', labels.angle, -180, 180, '°')}{pct('patternOverlay', pattern.color)}
          <BlendSelect value={pattern.blendMode} labels={labels} disabled={!canEdit} onPick={(blendMode) => update('patternOverlay', { blendMode }, true)} />
        </>
      );
    },
  };

  const pasteLabel = targetCount > 1 ? fill(labels.pasteStyleMany, { count: targetCount }) : labels.pasteStyle;
  const presetButton = (id: string, label: string, effects: LayerEffectsMeta, own: boolean) => (
    <div key={id} className="relative min-w-0">
      <button type="button" disabled={!canEdit} title={label} data-testid="layer-style-preset" data-preset={id} onClick={() => onApplyStyle(effects)}
        className="flex w-full flex-col items-center rounded border border-neutral-800 bg-neutral-700/50 p-0.5 text-[9px] text-neutral-200 hover:border-indigo-400 disabled:opacity-40">
        <StyleSwatch effects={effects} />
        <span className="w-full truncate text-center">{label}</span>
      </button>
      {own && (
        <button type="button" title={labels.deletePreset} aria-label={`${labels.deletePreset} ${label}`} data-testid="layer-style-preset-delete" onClick={() => deleteLayerStyle(id)}
          className="absolute right-0 top-0 grid h-5 w-5 place-items-center rounded-bl bg-neutral-900/80 text-neutral-400 hover:text-rose-400"><X className="h-3 w-3" /></button>
      )}
    </div>
  );

  return (
    <div data-testid="layer-properties-border-section" className="space-y-1.5">
      <div className="flex items-center gap-0.5">
        <button type="button" aria-expanded={showPresets} data-testid="layer-style-presets" onClick={() => setShowPresets((v) => !v)}
          className={`flex min-h-6 min-w-0 flex-1 items-center gap-1 rounded px-1.5 text-[10px] ${showPresets ? 'bg-neutral-700 text-white' : 'bg-neutral-800 text-neutral-300 hover:text-white'}`}>
          <Sparkles className="h-3 w-3 shrink-0" /><span className="truncate">{labels.presets}</span>
        </button>
        <button type="button" disabled={!anyOn} title={labels.copyStyle} aria-label={labels.copyStyle} data-testid="layer-style-copy" className={iconButton}
          onClick={() => { copiedLayerStyle.set(draft); setStatus({ text: labels.styleCopied }); }}><ClipboardCopy className="h-3.5 w-3.5" /></button>
        <button type="button" disabled={!canEdit || !copied} title={pasteLabel} aria-label={pasteLabel} data-testid="layer-style-paste" className={iconButton}
          onClick={() => { if (copied) onApplyStyle(copied); }}><ClipboardPaste className="h-3.5 w-3.5" /></button>
        <button type="button" disabled={!canEdit || !anyOn} title={labels.reset} aria-label={labels.reset} data-testid="layer-style-reset" className={iconButton} onClick={onReset}><RotateCcw className="h-3.5 w-3.5" /></button>
      </div>
      {status && <p role="status" data-testid="layer-style-status" className={`text-[10px] ${status.error ? 'text-rose-300' : 'text-emerald-300'}`}>{status.text}</p>}
      {showPresets && (
        <div className="space-y-1.5 rounded bg-neutral-900/70 p-1.5">
          {targetCount > 1 && <p className="text-[10px] text-indigo-300">{fill(labels.applyToMany, { count: targetCount })}</p>}
          <div className="grid grid-cols-4 gap-1">
            {BUILT_IN_LAYER_STYLES.map(({ id, effects }) => presetButton(id, labels.presetNames[id], effects, false))}
            {saved.map((preset) => presetButton(preset.id, preset.name, preset.effects, true))}
          </div>
          <form className="flex items-center gap-1" onSubmit={(e) => {
            e.preventDefault();
            if (saveLayerStyle(name, draft)) setName('');
          }}>
            <input value={name} maxLength={24} placeholder={labels.presetName} aria-label={labels.presetName} data-testid="layer-style-preset-name" onChange={(e) => setName(e.target.value)}
              className="min-w-0 flex-1 rounded border border-neutral-700 bg-neutral-950 px-1.5 py-1 text-[10px] text-white" />
            <button type="submit" disabled={!anyOn || saved.length >= MAX_LAYER_STYLE_PRESETS} title={labels.savePreset} aria-label={labels.savePreset} data-testid="layer-style-preset-save"
              className="grid h-6 w-6 shrink-0 place-items-center rounded bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-40"><Plus className="h-3.5 w-3.5" /></button>
            <button type="button" title={labels.importPresets} aria-label={labels.importPresets} data-testid="layer-style-import" className={iconButton} onClick={() => stylesFile.current?.click()}><Upload className="h-3.5 w-3.5" /></button>
            <button type="button" disabled={!saved.length} title={labels.exportPresets} aria-label={labels.exportPresets} data-testid="layer-style-export" className={iconButton}
              onClick={() => void layerStylesFile(saved).then((text) => downloadText(`lumina${LAYER_STYLE_FILE_EXTENSION}`, text))}><Download className="h-3.5 w-3.5" /></button>
            <input ref={stylesFile} type="file" hidden accept=".json,application/json" data-testid="layer-style-file" onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (file) void importLayerStyles(file).then(
                (count) => setStatus({ text: fill(labels.presetsImported, { count }) }),
                () => setStatus({ text: labels.presetsImportFailed, error: true }),
              );
            }} />
          </form>
        </div>
      )}

      {LAYER_STYLE_KEYS.map((key) => {
        const enabled = isOn(key), shown = enabled && open.has(key);
        const flip = () => setOpen((prev) => { const next = new Set(prev); if (!next.delete(key)) next.add(key); return next; });
        return (
          <div key={key} data-testid={`layer-style-${key}`} className="space-y-1.5 rounded bg-neutral-900/70 p-1.5">
            <div className="flex min-h-5 items-center gap-1.5">
              <label className="flex min-w-0 flex-1 items-center gap-1.5 text-[10px] text-neutral-200">
                <input type="checkbox" disabled={!canEdit} checked={enabled} data-testid={key === 'border' ? 'layer-effect-border-enable' : `layer-style-${key}-enable`}
                  onChange={(e) => toggle(key, e.target.checked)} className="accent-indigo-500" />
                <span className="truncate">{labels[key]}</span>
              </label>
              {key !== 'bevel' && key !== 'gradientOverlay' && key !== 'patternOverlay' && color(key)}
              <button type="button" disabled={!enabled} aria-expanded={shown} aria-label={`${labels[key]} ${labels.settings}`} data-testid={`layer-style-${key}-open`} onClick={flip}
                className="grid h-5 w-5 shrink-0 place-items-center rounded text-neutral-400 hover:text-neutral-100 disabled:opacity-30">
                {shown ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
              </button>
            </div>
            {shown && <div className="space-y-1.5 pl-0.5">{bodies[key]()}</div>}
          </div>
        );
      })}
    </div>
  );
}

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Palette, Save, SlidersHorizontal, Trash2 } from 'lucide-react';
import {
  buildCurveLUT, compileAdjustment, createDefaultAdjustment, evaluateAdjustmentKeys, exportAdjustmentsToCube, GRADIENT_PRESETS, normalizeAdjustment,
  type AdjustmentCurvePoint, type CubeLutSize, type GradientMapStop, type GradientPresetName, type LayerAdjustment, type LayerModel,
} from '@atelier/shared';
import { importCubeLutFile } from '../engine/lutAttachments';
import {
  buildGradientStopsFromActivePalette,
  deleteCustomGradientPreset,
  loadCustomGradientPresets,
  saveCustomGradientPreset,
  type CustomGradientPreset,
} from '../utils/gradientPresetStore';
import { useI18n } from '../context/I18nContext';
import { editCurvePoint, editGradientStop } from './workspace/adjustmentEditing';
import { usePanelWindow } from './workspace/panelPopout';
import { ToolWindow } from './workspace/ToolWindow';
import { ChannelHistogram } from './ChannelHistogram';
import { lutsFromRgba, type HistogramChannel, type HistogramSample } from '../engine/color/histogram';

interface Props {
  layer: LayerModel;
  open: boolean;
  readOnly?: boolean;
  embedded?: boolean;
  editedDraft: { current: LayerAdjustment | null };
  onPreview(adj: LayerAdjustment | null): void;
  onCommit(adj: LayerAdjustment): void;
  /** Timeline frame the keys row writes to; absent = no keys row (no timeline and no keys) */
  keyFrame?: number;
  /** Saves the draft as a keyframe at keyFrame */
  onAddKey?(adj: LayerAdjustment): void;
  onCancel(): void;
  getHistogram?: () => Promise<Uint32Array | null>;
  /** ≤ 65 536-pixel sample of what is under the adjustment: live L / R / G / B histograms for levels and curves */
  getHistogramSample?: () => Promise<HistogramSample | null>;
}

const HISTOGRAM_CHANNEL_OF: Record<'master' | 'red' | 'green' | 'blue', HistogramChannel> = {
  master: 'luminance', red: 'r', green: 'g', blue: 'b',
};

const channels = ['master', 'red', 'green', 'blue'] as const;
type Channel = typeof channels[number];
const tones = ['shadows', 'midtones', 'highlights'] as const;
type Tone = typeof tones[number];
const actionClass = 'atelier-btn atelier-btn--ghost disabled:opacity-40';
const inputClass = 'min-w-0 rounded border border-neutral-700 bg-neutral-950 px-2 py-1 text-neutral-100';

export function listenForAdjustmentDialogKeys(panelWin: Window, readOnly: boolean, onCancel: () => void, onCommit: () => void) {
  const onKey = (event: KeyboardEvent) => {
    if (event.isComposing || (event.key !== 'Escape' && event.key !== 'Enter')) return;
    const target = event.target && typeof (event.target as Element).closest === 'function' ? (event.target as Element) : null;
    const blockers = panelWin.document.querySelectorAll('[aria-modal="true"], [role="menu"]');
    if (Array.from(blockers).some((el) => !el.closest('[data-phase="closing"], [data-overlay-phase="closing"], .pointer-events-none'))) return;
    const keepDefault = event.key === 'Enter' && (readOnly || target?.closest(
      'textarea, [contenteditable]:not([contenteditable="false"]), input:not([type="range"]):not([type="checkbox"]):not([type="color"])',
    ));
    if (!keepDefault) event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    if (keepDefault) return;
    if (event.key === 'Escape') onCancel();
    else onCommit();
  };
  panelWin.addEventListener('keydown', onKey, true);
  return () => panelWin.removeEventListener('keydown', onKey, true);
}

export function AdjustmentLayerDialog({ layer, open, readOnly = false, embedded, editedDraft, onPreview, onCommit, onCancel, getHistogram, getHistogramSample, keyFrame, onAddKey }: Props) {
  const { t } = useI18n();
  const panelWin = usePanelWindow();
  const labels = t.studio.adjustment;
  const adjustmentKeys = layer.meta?.adjustmentKeys ?? [];
  const keyedValue = keyFrame !== undefined ? evaluateAdjustmentKeys(adjustmentKeys, keyFrame) : null;
  const [draft, setDraft] = useState(() => editedDraft.current ?? keyedValue ?? normalizeAdjustment(layer.meta?.adjustment) ?? createDefaultAdjustment('hsl'));
  const draftRef = useRef(draft);
  const callbacks = useRef({ onPreview, onCommit, onCancel, getHistogram, getHistogramSample });
  callbacks.current = { onPreview, onCommit, onCancel, getHistogram, getHistogramSample };
  const [histogramSample, setHistogramSample] = useState<HistogramSample | null>(null);
  const [channel, setChannel] = useState<Channel>('master');
  const [tone, setTone] = useState<Tone>('midtones');
  const [histogram, setHistogram] = useState<Uint32Array | null>(null);
  const [lutError, setLutError] = useState<string>('');
  const [lutExportSize, setLutExportSize] = useState<CubeLutSize>(33);
  const lutFileRef = useRef<HTMLInputElement | null>(null);
  const frame = useRef<number | null>(null);
  const kind = draft.kind;

  const update = (next: LayerAdjustment) => {
    if (!open || readOnly) return;
    const normalized = normalizeAdjustment(next)!;
    draftRef.current = normalized;
    editedDraft.current = normalized;
    setDraft(normalized);
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      callbacks.current.onPreview(draftRef.current);
    });
  };

  useEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, [open, readOnly]);

  useEffect(() => {
    if (open && !readOnly && editedDraft.current) callbacks.current.onPreview(editedDraft.current);
  }, [editedDraft, open, readOnly]);

  useEffect(() => {
    if (!open || (kind !== 'levels' && kind !== 'curves') || !callbacks.current.getHistogramSample) return;
    let active = true;
    void callbacks.current.getHistogramSample().then((sample) => {
      if (active) setHistogramSample(sample);
    }).catch(() => {});
    return () => { active = false; };
  }, [open, kind, layer.id]);

  // The live result of the current levels / curves settings, recounted from the sample on each change
  const liveLuts = useMemo(() => (kind === 'levels' || kind === 'curves' ? lutsFromRgba(compileAdjustment(draft).lut) : null), [draft, kind]);
  const liveHistogram = histogramSample && liveLuts
    ? <ChannelHistogram sample={histogramSample} luts={liveLuts} channel={HISTOGRAM_CHANNEL_OF[channel]}
      onChannelChange={(next) => setChannel((Object.keys(HISTOGRAM_CHANNEL_OF) as Channel[]).find((id) => HISTOGRAM_CHANNEL_OF[id] === next) ?? 'master')}
      testId="adjustment-histogram" />
    : null;

  useEffect(() => {
    if (!open || kind !== 'levels' || !callbacks.current.getHistogram) return;
    let active = true;
    void callbacks.current.getHistogram().then((bins) => {
      if (active) setHistogram(bins);
    }).catch(() => {});
    return () => { active = false; };
  }, [open, kind, layer.id]);

  useEffect(() => {
    if (!open) return;
    return listenForAdjustmentDialogKeys(panelWin, readOnly,
      () => callbacks.current.onCancel(), () => callbacks.current.onCommit(draftRef.current));
  }, [open, readOnly, panelWin]);

  const slider = (path: keyof typeof labels, value: number, min: number, max: number, onChange: (value: number) => void, step = 1) => (
    <NumericParam key={path} path={path} label={labels[path]} {...{ value, min, max, onChange, step }} />
  );
  const toggle = (path: keyof typeof labels, checked: boolean, onChange: (checked: boolean) => void) => (
    <label className="flex items-center gap-2 text-neutral-200">
      <input type="checkbox" data-testid={`adjustment-param-${path}`} checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {labels[path]}
    </label>
  );
  const channelLabels = { master: t.studio.channelRgb, red: t.studio.channelRed, green: t.studio.channelGreen, blue: t.studio.channelBlue };
  let controls: React.ReactNode;

  switch (kind) {
    case 'hsl': {
      const { params } = draft;
      const set = (patch: Partial<typeof params>) => update({ kind, params: { ...params, ...patch } });
      controls = <>
        {slider('hue', params.hue, params.colorize ? 0 : -180, params.colorize ? 360 : 180, (hue) => set({ hue }))}
        {slider('saturation', params.saturation, params.colorize ? 0 : -100, 100, (saturation) => set({ saturation }))}
        {slider('lightness', params.lightness, -100, 100, (lightness) => set({ lightness }))}
        {toggle('colorize', params.colorize, (colorize) => set({ colorize, hue: colorize ? 30 : 0, saturation: colorize ? 25 : 0, lightness: 0 }))}
      </>;
      break;
    }
    case 'levels': {
      const { params } = draft;
      const values = params[channel];
      const set = (key: keyof typeof values, value: number) =>
        update({ kind, params: { ...params, [channel]: { ...values, [key]: value } } });
      controls = <>
        <label className="flex items-center justify-between gap-2">
          {labels.channel}
          <select className={inputClass} data-testid="adjustment-channel" value={channel} onChange={(e) => setChannel(e.target.value as Channel)}>
            {channels.map((id) => <option key={id} value={id}>{channelLabels[id]}</option>)}
          </select>
        </label>
        {liveHistogram ?? (histogram && <ToneHistogram bins={histogram} label={labels.histogram} />)}
        {slider('inBlack', values.inBlack, 0, values.inWhite - 2, (v) => set('inBlack', v))}
        {slider('gamma', values.gamma, 0.1, 9.99, (v) => set('gamma', v), 0.01)}
        {slider('inWhite', values.inWhite, values.inBlack + 2, 255, (v) => set('inWhite', v))}
        {slider('outBlack', values.outBlack, 0, 255, (v) => set('outBlack', v))}
        {slider('outWhite', values.outWhite, 0, 255, (v) => set('outWhite', v))}
      </>;
      break;
    }
    case 'curves': {
      const { params } = draft;
      controls = <>
        <div role="group" aria-label={labels.channel} data-testid="adjustment-channel" className="flex flex-wrap gap-1">
          {channels.map((id) => (
            <button key={id} type="button" value={id} aria-pressed={channel === id}
              className={channel === id ? 'atelier-btn atelier-btn--primary' : actionClass} onClick={() => setChannel(id)}>
              {channelLabels[id]}
            </button>
          ))}
        </div>
        {liveHistogram}
        <CurveEditor key={channel} points={params[channel]} readOnly={readOnly}
          onChange={(points) => update({ kind, params: { ...params, [channel]: points } })} />
      </>;
      break;
    }
    case 'color_balance': {
      const { params } = draft;
      const values = params[tone];
      const set = (key: keyof typeof values, value: number) =>
        update({ kind, params: { ...params, [tone]: { ...values, [key]: value } } });
      controls = <>
        <label className="flex items-center justify-between gap-2">
          {labels.tone}
          <select className={inputClass} data-testid="adjustment-tone" value={tone} onChange={(e) => setTone(e.target.value as Tone)}>
            {tones.map((id) => <option key={id} value={id}>{labels[id]}</option>)}
          </select>
        </label>
        {slider('cyanRed', values.cyanRed, -100, 100, (v) => set('cyanRed', v))}
        {slider('magentaGreen', values.magentaGreen, -100, 100, (v) => set('magentaGreen', v))}
        {slider('yellowBlue', values.yellowBlue, -100, 100, (v) => set('yellowBlue', v))}
        {toggle('preserveLuminosity', params.preserveLuminosity, (preserveLuminosity) => update({ kind, params: { ...params, preserveLuminosity } }))}
      </>;
      break;
    }
    case 'gradient_map': {
      const { params } = draft;
      controls = <>
        <GradientEditor {...params} readOnly={readOnly}
          onChange={(stops) => update({ kind, params: { ...params, stops } })} />
        {toggle('reverse', params.reverse, (reverse) => update({ kind, params: { ...params, reverse } }))}
      </>;
      break;
    }
    case 'brightness_contrast': {
      const { params } = draft;
      controls = <>
        {slider('brightness', params.brightness, -150, 150, (brightness) => update({ kind, params: { ...params, brightness } }))}
        {slider('contrast', params.contrast, -50, 100, (contrast) => update({ kind, params: { ...params, contrast } }))}
      </>;
      break;
    }
    case 'lut': {
      const { params } = draft;
      const handleLutImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        setLutError('');
        try {
          const text = await file.text();
          const res = await importCubeLutFile(text, file.name.replace(/\.cube$/i, ''));
          if (!res.ok) {
            setLutError(labels.lutParseError.replace('{line}', String(res.line)).replace('{detail}', res.detail));
            return;
          }
          update({ kind: 'lut', params: { ...res.params, strength: params.strength } });
        } catch (err) {
          setLutError(err instanceof Error ? err.message : String(err));
        }
      };
      controls = <>
        <input ref={lutFileRef} type="file" accept=".cube,text/plain" className="hidden" onChange={(e) => { void handleLutImport(e); }} />
        <div className="flex items-center justify-between gap-2 rounded-lg border border-neutral-800 bg-neutral-950/60 px-2.5 py-2 text-xs">
          <div className="min-w-0">
            <div className="truncate font-medium text-neutral-100">{params.title || labels.lutNone}</div>
            {params.hash && <div className="text-[11px] text-neutral-400">{labels.lutSizeLabel.replace('{n}', String(params.size))}</div>}
          </div>
          <button type="button" data-testid="lut-import-btn" className="atelier-btn shrink-0" onClick={() => lutFileRef.current?.click()}>
            {labels.lutImport}
          </button>
        </div>
        {lutError && <p role="alert" data-testid="lut-error" className="rounded border border-rose-500/40 bg-rose-950/40 px-2 py-1 text-[11px] text-rose-200">{lutError}</p>}
        {slider('lutStrength', params.strength, 0, 100, (strength) => update({ kind: 'lut', params: { ...params, strength } }))}
      </>;
      break;
    }
  }

  const handleExportCube = () => {
    const content = exportAdjustmentsToCube([draftRef.current], lutExportSize, layer.name || 'Lumina LUT');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(layer.name || 'adjustment').replace(/[\\/:*?"<>|]/g, '_')}.cube`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <ToolWindow id="adjustment-layer" icon={<SlidersHorizontal />} dockPanel="filters" embedded={embedded}
      title={<>{t.layers.adjustment.kinds[kind]} <span className="ml-1.5 font-normal text-neutral-400">{layer.name}</span></>}
      initial={{ x: -120, y: 96, w: 376, h: 0 }} minW={270} minH={210} fitViewport
      closeOnEsc={false} onClose={onCancel} dataAttributes={{ 'data-testid': 'adjustment-dialog', 'data-adjustment-kind': kind }}
      footer={<>
        <button type="button" data-testid="adjustment-reset" className={`mr-auto ${actionClass}`} disabled={readOnly}
          onClick={() => update(createDefaultAdjustment(kind))}>{t.common.reset}</button>
        {kind !== 'lut' && (
          <div className="flex items-center gap-1">
            <select
              aria-label={labels.lutExportSize}
              value={lutExportSize}
              onChange={(e) => setLutExportSize(Number(e.target.value) as CubeLutSize)}
              className="rounded border border-neutral-700 bg-neutral-900 px-1 py-1 text-[10px] text-neutral-200"
            >
              <option value={17}>17</option>
              <option value={33}>33</option>
              <option value={65}>65</option>
            </select>
            <button type="button" data-testid="adjustment-export-cube" className={actionClass} onClick={handleExportCube}>
              {labels.lutExport}
            </button>
          </div>
        )}
        <button type="button" data-testid="adjustment-cancel" className={actionClass} onClick={onCancel}>{t.common.cancel}</button>
        <button type="button" data-testid="adjustment-ok" className="atelier-btn atelier-btn--primary disabled:opacity-40"
          disabled={readOnly} onClick={() => onCommit(draftRef.current)}>{t.common.confirm}</button>
      </>}
    >
      {readOnly && <p className="mb-3 text-neutral-300">{t.layers.adjustment.readOnly}</p>}
      {keyFrame !== undefined && (
        <div data-testid="adjustment-keys-row" className="mb-3 flex items-center gap-2 rounded-md border border-neutral-800 bg-neutral-950/50 px-2 py-1.5 text-[11px] text-neutral-400">
          <span aria-hidden="true" className={adjustmentKeys.length ? 'text-amber-300' : 'text-neutral-600'}>◆</span>
          <span className="min-w-0 flex-1 leading-snug">
            {adjustmentKeys.length
              ? t.layers.adjustment.keyInfo.replace('{count}', String(adjustmentKeys.length)).replace('{n}', String(keyFrame + 1))
              : t.layers.adjustment.keyNone}
          </span>
          {onAddKey && !adjustmentKeys.some((k) => k.frame === keyFrame) && (
            <button type="button" data-testid="adjustment-add-key" disabled={readOnly} className="atelier-btn shrink-0 disabled:opacity-40"
              onClick={() => onAddKey(draftRef.current)}>
              {t.layers.adjustment.keyAdd.replace('{n}', String(keyFrame + 1))}
            </button>
          )}
        </div>
      )}
      <fieldset disabled={readOnly} className="m-0 grid min-w-0 gap-3 border-0 p-0 disabled:opacity-60">{controls}</fieldset>
    </ToolWindow>
  );
}

function NumericParam({ path, label, value, min, max, step, onChange }: {
  path: string; label: string; value: number; min: number; max: number; step: number; onChange(value: number): void;
}) {
  const [typing, setTyping] = useState<string | null>(null);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_4.5rem] items-center gap-x-3 gap-y-1">
      <span className="col-span-2 text-neutral-200">{label}</span>
      <input aria-label={label} type="range" className="w-full min-w-0 accent-indigo-400"
        {...{ min, max, step, value }} onChange={(e) => { setTyping(null); onChange(e.currentTarget.valueAsNumber); }} />
      <input aria-label={label} className={`w-full tabular-nums ${inputClass}`} type="number" data-testid={`adjustment-param-${path}`}
        {...{ min, max, step }} value={typing ?? value} onBlur={() => setTyping(null)} onChange={(e) => {
          const { value: text, valueAsNumber: number } = e.currentTarget;
          setTyping(e.currentTarget.ownerDocument.activeElement === e.currentTarget ? text : null);
          if (Number.isFinite(number)) onChange(Math.max(min, Math.min(max, number)));
        }} />
    </div>
  );
}

function ToneHistogram({ bins, label }: { bins: Uint32Array; label: string }) {
  const peak = Math.max(1, ...bins);
  const bars = Array.from(bins, (count, i) => count ? `M${i + 0.5} 48v-${Math.max(1, count * 48 / peak)}` : '').join('');
  return <svg role="img" aria-label={label} viewBox="0 0 256 48" preserveAspectRatio="none"
    className="h-14 w-full rounded bg-neutral-950 text-indigo-300/70">
    <path d={bars} stroke="currentColor" />
  </svg>;
}

function CurveEditor({ points, readOnly, onChange }: {
  points: AdjustmentCurvePoint[]; readOnly: boolean; onChange(points: AdjustmentCurvePoint[]): void;
}) {
  const { t } = useI18n();
  const [active, setActive] = useState(0);
  const drag = useRef<{ index: number; pointerId: number } | null>(null);
  const lut = buildCurveLUT(points.map(({ x, y }) => ({ x: x / 255, y: y / 255 })));
  const line = Array.from(lut, (y, x) => `${x},${255 - y}`).join(' ');
  const index = Math.min(active, points.length - 1);
  const selected = points[index];

  const position = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: Math.round((e.clientX - rect.left) * 271 / rect.width - 8), y: Math.round(263 - (e.clientY - rect.top) * 271 / rect.height) };
  };
  const hit = (point: AdjustmentCurvePoint) => points.findIndex((p) => Math.hypot(p.x - point.x, p.y - point.y) <= 9);
  const remove = (i: number) => {
    onChange(editCurvePoint(points, i, null));
    setActive(Math.max(0, i - 1));
  };

  return <>
    <svg role="img" aria-label={t.studio.colorCurvesTitle} viewBox="-8 -8 271 271"
      className="mx-auto aspect-square w-full max-w-[250px] touch-none rounded border border-neutral-700 bg-neutral-950"
      onPointerDown={(e) => {
        if (readOnly || e.button !== 0 || drag.current) return;
        const point = position(e);
        let i = hit(point);
        if (i === -1) {
          const next = editCurvePoint(points, -1, point);
          if (next === points) return;
          i = next.findIndex((p) => p.x === Math.max(0, Math.min(255, point.x)));
          onChange(next);
        }
        setActive(i);
        drag.current = { index: i, pointerId: e.pointerId };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!readOnly && drag.current?.pointerId === e.pointerId) onChange(editCurvePoint(points, drag.current.index, position(e)));
      }}
      onPointerUp={(e) => {
        if (drag.current?.pointerId !== e.pointerId) return;
        const point = position(e);
        if (point.x < -16 || point.x > 271 || point.y < -16 || point.y > 271) remove(drag.current.index);
        drag.current = null;
      }}
      onLostPointerCapture={() => { drag.current = null; }}
      onDoubleClick={(e) => { if (!readOnly) remove(hit(position(e))); }}>
      <path d="M0 255H255V0H0Z M0 255L255 0 M64 0V255 M128 0V255 M192 0V255 M0 64H255 M0 128H255 M0 192H255"
        fill="none" className="stroke-neutral-700" />
      <polyline points={line} fill="none" strokeWidth="2" className="stroke-indigo-300" />
      {points.map(({ x, y }, i) => (
        <circle key={x} cx={x} cy={255 - y} r={5} className={i === index ? 'fill-indigo-300' : 'fill-neutral-100'} />
      ))}
    </svg>
    <div className="flex flex-wrap gap-1">
      <button type="button" data-testid="adjustment-curve-preset-invert" className={actionClass}
        onClick={() => { setActive(0); onChange([{ x: 0, y: 255 }, { x: 255, y: 0 }]); }}>{t.studio.adjustment.invert}</button>
      <button type="button" data-testid="adjustment-curve-reset" className={actionClass}
        onClick={() => { setActive(0); onChange([{ x: 0, y: 0 }, { x: 255, y: 255 }]); }}>{t.common.reset}</button>
      <button type="button" className={actionClass} disabled={index === 0 || index === points.length - 1}
        onClick={() => remove(index)}>{t.studio.adjustment.removePoint}</button>
    </div>
    <NumericParam key={`curve-x-${index}`} path="curve-x" label={t.studio.inputCoord} value={selected.x}
      min={index > 0 && index < points.length - 1 ? points[index - 1].x + 1 : selected.x}
      max={index > 0 && index < points.length - 1 ? points[index + 1].x - 1 : selected.x}
      step={1} onChange={(x) => onChange(editCurvePoint(points, index, { x, y: selected.y }))} />
    <NumericParam key={`curve-y-${index}`} path="curve-y" label={t.studio.outputCoord} value={selected.y} min={0} max={255}
      step={1} onChange={(y) => onChange(editCurvePoint(points, index, { x: selected.x, y }))} />
  </>;
}

function GradientEditor({ stops, reverse, readOnly, onChange }: {
  stops: GradientMapStop[]; reverse: boolean; readOnly: boolean; onChange(stops: GradientMapStop[]): void;
}) {
  const { t } = useI18n();
  const [active, setActive] = useState(0);
  const [customPresets, setCustomPresets] = useState<CustomGradientPreset[]>(() => loadCustomGradientPresets());
  const [customName, setCustomName] = useState('');
  const drag = useRef<{ index: number; pointerId: number } | null>(null);
  const index = Math.min(active, stops.length - 1);
  const selected = stops[index];
  const presets: Record<GradientPresetName, string> = {
    sunset: t.studio.presetSunset,
    cyberpunk: t.studio.presetCyberpunk,
    ink: t.studio.presetInk,
    warm_skin: t.studio.presetWarmSkin,
    cool_night: t.studio.presetCoolNight,
    dusk_backlight: t.studio.presetDuskBacklight,
    vintage_film: t.studio.presetVintageFilm,
    pastel_dream: t.studio.presetPastelDream,
    high_contrast_manga: t.studio.presetHighContrastManga,
    emerald_forest: t.studio.presetEmeraldForest,
  };
  const presetBar = (list: GradientMapStop[]) =>
    `linear-gradient(to right, ${list.map(({ offset, color }) => `${color} ${offset * 100}%`).join(', ')})`;
  const bar = `linear-gradient(to ${reverse ? 'left' : 'right'}, ${stops.map(({ offset, color }) => `${color} ${offset * 100}%`).join(', ')})`;
  const position = (e: React.PointerEvent<HTMLDivElement>) => {
    const bounds = e.currentTarget.getBoundingClientRect();
    const offset = (e.clientX - bounds.left) / bounds.width;
    return reverse ? 1 - offset : offset;
  };
  const add = (offset: number) => {
    const next = editGradientStop(stops, -1, offset);
    if (next === stops) return null;
    const i = next.findIndex((stop) => !stops.includes(stop));
    setActive(i);
    onChange(next);
    return i;
  };
  const addInLargestGap = () => {
    let length = 0;
    let offset = 0.5;
    const boundaries = [0, ...stops.map((stop) => stop.offset), 1];
    for (let i = 1; i < boundaries.length; i++) {
      const gap = boundaries[i] - boundaries[i - 1];
      if (gap <= length) continue;
      length = gap;
      offset = boundaries[i - 1] + gap / 2;
    }
    add(offset);
  };
  const handleSaveCustom = () => {
    if (readOnly) return;
    const fallbackName = `${t.studio.customGradientPresetDefault} #${customPresets.length + 1}`;
    const updated = saveCustomGradientPreset(customName.trim() || fallbackName, stops);
    setCustomPresets(updated);
    setCustomName('');
  };
  const handleLoadFromPalette = () => {
    if (readOnly) return;
    const built = buildGradientStopsFromActivePalette();
    if (!built) return;
    setActive(0);
    onChange(built.stops);
  };

  return <>
    <div className="grid grid-cols-2 gap-1">
      {(Object.keys(presets) as GradientPresetName[]).map((id) => (
        <button key={id} type="button" data-testid={`gradient-preset-${id}`} className={`${actionClass} flex flex-col items-stretch gap-1 text-left`}
          disabled={readOnly}
          onClick={() => { setActive(0); onChange(GRADIENT_PRESETS[id]); }}>
          <span className="h-2 w-full rounded-sm border border-white/10" style={{ background: presetBar(GRADIENT_PRESETS[id]) }} />
          <span className="truncate text-[10px]">{presets[id]}</span>
        </button>
      ))}
    </div>
    {customPresets.length > 0 && (
      <div className="space-y-1">
        <div className="text-[10px] font-medium text-neutral-400">{t.studio.customGradientPresetsTitle}</div>
        <div className="grid grid-cols-2 gap-1">
          {customPresets.map((preset) => (
            <div key={preset.id} className="group relative flex items-center">
              <button
                type="button"
                disabled={readOnly}
                onClick={() => { setActive(0); onChange(preset.stops); }}
                className={`${actionClass} flex w-full flex-col items-stretch gap-1 pr-6 text-left`}
              >
                <span className="h-2 w-full rounded-sm border border-white/10" style={{ background: presetBar(preset.stops) }} />
                <span className="truncate text-[10px]">{preset.name}</span>
              </button>
              <button
                type="button"
                disabled={readOnly}
                title={t.common.delete}
                aria-label={t.common.delete}
                onClick={() => setCustomPresets(deleteCustomGradientPreset(preset.id))}
                className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-0.5 text-neutral-400 hover:bg-rose-500/20 hover:text-rose-300"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      </div>
    )}
    <div className="flex items-center gap-1">
      <input
        type="text"
        value={customName}
        maxLength={40}
        disabled={readOnly}
        onChange={(e) => setCustomName(e.target.value)}
        placeholder={t.studio.customGradientNamePlaceholder}
        className="min-w-0 flex-1 rounded border border-neutral-700 bg-neutral-900 px-2 py-1 text-[11px] text-neutral-100 placeholder-neutral-500 focus:border-indigo-400 focus:outline-none"
      />
      <button type="button" data-testid="save-custom-gradient-preset" disabled={readOnly} onClick={handleSaveCustom} className={`${actionClass} inline-flex items-center gap-1 shrink-0`}>
        <Save className="h-3 w-3" />
        <span>{t.studio.saveGradientPreset}</span>
      </button>
    </div>
    <button
      type="button"
      data-testid="load-gradient-from-palette"
      disabled={readOnly}
      onClick={handleLoadFromPalette}
      className={`${actionClass} flex w-full items-center justify-center gap-1.5`}
    >
      <Palette className="h-3.5 w-3.5 text-indigo-300" />
      <span>{t.studio.loadGradientFromPalette}</span>
    </button>
    <div className="mx-2 h-10 touch-none"
      onPointerDown={(e) => {
        if (readOnly || e.button !== 0 || drag.current) return;
        const handle = e.target && typeof (e.target as Element).closest === 'function'
          ? (e.target as Element).closest<HTMLElement>('[data-stop-index]') : null;
        const i = handle ? Number(handle.dataset.stopIndex) : add(position(e));
        if (i === null) return;
        setActive(i);
        drag.current = { index: i, pointerId: e.pointerId };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!readOnly && drag.current?.pointerId === e.pointerId) onChange(editGradientStop(stops, drag.current.index, position(e)));
      }}
      onLostPointerCapture={() => { drag.current = null; }}>
      <div className="relative h-6 rounded border border-neutral-600" style={{ background: bar }}>
        {stops.map((stop, i) => (
          <button key={i} type="button" data-stop-index={i} onClick={() => setActive(i)} aria-pressed={i === index}
            aria-label={`${t.studio.adjustment.stopPosition} ${stop.offset}`}
            className={`absolute top-full h-4 w-4 -translate-x-1/2 rounded-sm border-2 ${i === index ? 'border-indigo-300' : 'border-neutral-500'}`}
            style={{ left: `${(reverse ? 1 - stop.offset : stop.offset) * 100}%`, backgroundColor: stop.color }} />
        ))}
      </div>
    </div>
    <NumericParam key={index} path="stopPosition" label={t.studio.adjustment.stopPosition} value={selected.offset} min={0} max={1} step={0.001}
      onChange={(offset) => onChange(editGradientStop(stops, index, offset))} />
    <label className="flex items-center gap-2">
      {t.studio.adjustment.stopColor}
      <input type="color" value={selected.color} data-testid="adjustment-param-stopColor"
        onChange={(e) => onChange(stops.map((stop, i) => i === index ? { ...stop, color: e.target.value } : stop))} />
    </label>
    <div className="flex flex-wrap gap-1">
      <button type="button" className={actionClass} disabled={stops.length >= 16} onClick={addInLargestGap}>{t.studio.addStop}</button>
      <button type="button" className={actionClass} disabled={stops.length <= 2}
        onClick={() => { setActive(Math.max(0, index - 1)); onChange(editGradientStop(stops, index, null)); }}>
        {t.studio.adjustment.removeStop}
      </button>
    </div>
  </>;
}

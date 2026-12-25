import React, { useEffect, useRef, useState } from 'react';
import { Copy, Sparkles, X } from 'lucide-react';
import { LIVE_ARRAY_MAX_COPIES, LIVE_FILL_GENERATORS, type LiveArray, type LiveFillGenerator, type LiveFillParams } from '@atelier/shared';
import { AtelierModal, modalButton } from './AtelierModal';
import { useI18n } from '../context/I18nContext';
import { FILL_PARAM_SPECS, defaultFillParams, type FillParamSpec } from '../engine/liveLayer/liveFill';
import { importLayerPattern } from '../engine/layerPatternImages';

/** 分身陣列: columns, rows and the step between copies */
export const LiveArrayDialog: React.FC<{
  initial: LiveArray;
  editing: boolean;
  onApply: (array: LiveArray) => void;
  onClose: () => void;
}> = ({ initial, editing, onApply, onClose }) => {
  const { t } = useI18n();
  const s = t.liveLayers;
  const [value, setValue] = useState<LiveArray>(initial);
  const over = value.cols * value.rows > LIVE_ARRAY_MAX_COPIES;
  const field = (key: keyof LiveArray, label: string, min: number, max: number) => (
    <label className="flex items-center justify-between gap-3 text-[11px] text-neutral-200">
      {label}
      <input type="number" min={min} max={max} step={1} value={value[key]} data-live-array={key}
        onChange={(e) => setValue((v) => ({ ...v, [key]: Math.round(Number(e.target.value) || 0) }))}
        className="w-24 rounded border border-neutral-700 bg-neutral-900 px-2 py-1 text-right font-mono tabular-nums text-neutral-100" />
    </label>
  );
  return (
    <AtelierModal title={s.arrayTitle} icon={<Copy />} width="sm" onClose={onClose}
      footer={<>
        <button type="button" className={modalButton.secondary} onClick={onClose}>{s.cancel}</button>
        <button type="button" className={modalButton.primary} data-action="live-array-apply" disabled={over || value.cols < 1 || value.rows < 1}
          onClick={() => { onApply(value); onClose(); }}>{editing ? s.apply : s.create}</button>
      </>}>
      <div className="space-y-2">
        {field('cols', s.cols, 1, LIVE_ARRAY_MAX_COPIES)}
        {field('rows', s.rows, 1, LIVE_ARRAY_MAX_COPIES)}
        {field('gapX', s.gapX, -100000, 100000)}
        {field('gapY', s.gapY, -100000, 100000)}
        <p className={`text-[11px] ${over ? 'text-rose-300' : 'text-neutral-500'}`}>{s.arrayHint}</p>
      </div>
    </AtelierModal>
  );
};

/**
 * 填充圖層 settings: a floating panel (not a modal) so the canvas stays in view while the
 * sliders move; every change is applied right away and baked in the background.
 */
export const LiveFillPanel: React.FC<{
  value: LiveFillParams;
  busy: number | null;
  onChange: (next: LiveFillParams) => void;
  onDone: () => void;
  onCancel: () => void;
}> = ({ value, busy, onChange, onDone, onCancel }) => {
  const { t } = useI18n();
  const s = t.liveLayers;
  const paperNames = t.paperTexture.kinds as Record<string, string>;
  const [draft, setDraft] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const push = (next: LiveFillParams, now = false) => {
    setDraft(next);
    if (timer.current) clearTimeout(timer.current);
    if (now) onChange(next);
    else timer.current = setTimeout(() => onChange(next), 180);
  };
  const setParam = (key: string, v: number | string) => push({ ...draft, params: { ...draft.params, [key]: v } });
  const label = (key: string) => (s.params as Record<string, string>)[key] ?? key;
  const row = (spec: FillParamSpec) => {
    const current = draft.params[spec.key];
    if (spec.kind === 'range') {
      const v = typeof current === 'number' ? current : spec.def;
      return (
        <label key={spec.key} className="block space-y-0.5">
          <span className="flex justify-between text-[11px] text-neutral-300">
            {label(spec.key)}<span className="font-mono tabular-nums text-indigo-300">{Math.round(v * 100) / 100}</span>
          </span>
          <input type="range" min={spec.min} max={spec.max} step={spec.step} value={v} aria-label={label(spec.key)} data-live-fill={spec.key}
            onChange={(e) => setParam(spec.key, Number(e.target.value))} className="w-full" />
        </label>
      );
    }
    if (spec.kind === 'select') {
      const optionLabel = (o: string) =>
        paperNames[o] ?? (s.params as Record<string, string>)[`opt_${o}`] ?? o;
      return (
        <label key={spec.key} className="flex items-center justify-between gap-2 text-[11px] text-neutral-300">
          {label(spec.key)}
          <select value={typeof current === 'string' ? current : spec.def} data-live-fill={spec.key}
            onChange={(e) => setParam(spec.key, e.target.value)}
            className="rounded border border-neutral-700 bg-neutral-900 px-1.5 py-0.5 text-neutral-100">
            {spec.options.map((o) => <option key={o} value={o}>{optionLabel(o)}</option>)}
          </select>
        </label>
      );
    }
    const color = typeof current === 'string' && current ? current : '';
    return (
      <div key={spec.key} className="flex items-center justify-between gap-2 text-[11px] text-neutral-300">
        {label(spec.key)}
        <span className="flex items-center gap-1.5">
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={!color} onChange={(e) => setParam(spec.key, e.target.checked ? '' : '#ffffff')} />
            {s.color2None}
          </label>
          {color && <input type="color" value={color} onChange={(e) => setParam(spec.key, e.target.value)} className="h-5 w-8" />}
        </span>
      </div>
    );
  };
  return (
    <div data-live-fill-panel className="fixed right-4 top-20 z-[80] w-72 rounded-xl border border-neutral-700 bg-neutral-900/95 p-3 text-xs text-neutral-200 shadow-2xl backdrop-blur">
      <div className="mb-2 flex items-center justify-between">
        <span className="flex items-center gap-1.5 font-semibold"><Sparkles size={14} className="text-indigo-400" />{s.fillTitle}</span>
        <button type="button" aria-label={s.cancel} onClick={onCancel} className="rounded p-1 text-neutral-400 hover:bg-neutral-800"><X size={14} /></button>
      </div>
      <div className="max-h-[60vh] space-y-2 overflow-y-auto pr-1">
        <label className="flex items-center justify-between gap-2 text-[11px] text-neutral-300">
          {s.generator}
          <select value={draft.generator} data-live-fill="generator"
            onChange={(e) => {
              const generator = e.target.value as LiveFillGenerator;
              push({ ...draft, generator, params: defaultFillParams(generator) }, true);
            }}
            className="rounded border border-neutral-700 bg-neutral-900 px-1.5 py-0.5 text-neutral-100">
            {LIVE_FILL_GENERATORS.map((g) => <option key={g} value={g}>{s.generators[g]}</option>)}
          </select>
        </label>
        <div className="flex items-center justify-between gap-2 text-[11px] text-neutral-300">
          {s.color}
          <input type="color" value={draft.color.slice(0, 7)} onChange={(e) => push({ ...draft, color: e.target.value })} className="h-5 w-8" />
        </div>
        <div className="flex items-center justify-between gap-2 text-[11px] text-neutral-300">
          {s.seed}
          <span className="flex items-center gap-1.5">
            <span className="font-mono tabular-nums text-neutral-400">{draft.seed}</span>
            <button type="button" data-live-fill="reseed" className="rounded border border-neutral-700 px-2 py-0.5 hover:bg-neutral-800"
              onClick={() => push({ ...draft, seed: Math.floor(Math.random() * 0x7fffffff) }, true)}>{s.reseed}</button>
          </span>
        </div>
        {FILL_PARAM_SPECS[draft.generator].map(row)}
        {draft.generator === 'pattern' && draft.params.kind === 'custom' && (
          <label className="flex cursor-pointer items-center justify-between gap-2 rounded border border-neutral-700 bg-neutral-950/60 px-2 py-1 text-[11px] text-neutral-200 hover:bg-neutral-800">
            <span>{draft.params.patternHash ? s.patternReplace : s.patternImport}</span>
            <input type="file" accept="image/*" className="hidden" onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              void importLayerPattern(file).then((ref) => {
                if (!ref) return;
                push({
                  ...draft,
                  params: { ...draft.params, kind: 'custom', patternHash: ref.hash, patternWidth: ref.width, patternHeight: ref.height },
                }, true);
              });
            }} />
          </label>
        )}
        {draft.generator === 'gradient' && (
          <LiveFillGradientStopsEditor
            value={draft}
            onChange={(stopsJson) => push({ ...draft, params: { ...draft.params, stopsJson } }, true)}
          />
        )}
      </div>
      <div className="mt-3 flex items-center justify-between gap-2">
        <span className="text-[11px] text-neutral-500">{busy !== null ? s.fillBusy.replace('{pct}', String(busy)) : ''}</span>
        <span className="flex gap-1.5">
          <button type="button" className={modalButton.secondary} onClick={onCancel}>{s.cancel}</button>
          <button type="button" className={modalButton.primary} data-action="live-fill-done"
            onClick={() => { if (timer.current) { clearTimeout(timer.current); onChange(draft); } onDone(); }}>{s.apply}</button>
        </span>
      </div>
    </div>
  );
};

interface FillStop { offset: number; color: string }

function parseStopsSafe(value: LiveFillParams): FillStop[] {
  const raw = typeof value.params.stopsJson === 'string' ? value.params.stopsJson : '';
  if (raw) {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length >= 2) {
        return arr.map((item) => ({
          offset: Math.max(0, Math.min(1, Number(item.offset ?? 0) || 0)),
          color: typeof item.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(item.color) ? item.color : '#000000',
        })).sort((a, b) => a.offset - b.offset);
      }
    } catch { /* fallback */ }
  }
  const c2 = typeof value.params.color2 === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.params.color2) ? value.params.color2 : '#ffffff';
  return [{ offset: 0, color: value.color.slice(0, 7) }, { offset: 1, color: c2 }];
}

const LiveFillGradientStopsEditor: React.FC<{ value: LiveFillParams; onChange: (stopsJson: string) => void }> = ({ value, onChange }) => {
  const { t } = useI18n();
  const s = t.liveLayers;
  const stops = parseStopsSafe(value);
  const emit = (next: FillStop[]) => onChange(JSON.stringify([...next].sort((a, b) => a.offset - b.offset)));
  const css = `linear-gradient(to right, ${stops.map((st) => `${st.color} ${Math.round(st.offset * 100)}%`).join(', ')})`;
  return (
    <div className="space-y-1.5 rounded border border-neutral-800 bg-neutral-950/60 p-2" data-testid="live-fill-stops-editor">
      <div className="h-3.5 w-full rounded border border-neutral-700" style={{ background: css }} />
      {stops.map((st, idx) => (
        <div key={idx} className="flex items-center gap-1.5 text-[10px]">
          <input type="color" value={st.color} onChange={(e) => emit(stops.map((x, i) => (i === idx ? { ...x, color: e.target.value } : x)))} className="h-5 w-7 shrink-0" />
          <input type="range" min={0} max={1} step={0.01} value={st.offset} onChange={(e) => emit(stops.map((x, i) => (i === idx ? { ...x, offset: Number(e.target.value) } : x)))} className="min-w-0 flex-1" />
          <span className="w-8 text-right font-mono text-neutral-400">{Math.round(st.offset * 100)}%</span>
          {stops.length > 2 && (
            <button type="button" onClick={() => emit(stops.filter((_, i) => i !== idx))} className="rounded px-1 text-rose-300 hover:bg-rose-950/40">×</button>
          )}
        </div>
      ))}
      <div className="flex gap-1.5">
        <button type="button" onClick={() => emit([...stops, { offset: 0.5, color: '#808080' }])} className="flex-1 rounded border border-neutral-700 px-1.5 py-0.5 text-[10px] hover:bg-neutral-800">{s.addStop}</button>
        <button type="button" onClick={() => emit(stops.map((st) => ({ ...st, offset: Math.round((1 - st.offset) * 100) / 100 })))} className="flex-1 rounded border border-neutral-700 px-1.5 py-0.5 text-[10px] hover:bg-neutral-800">{s.reverseStops}</button>
      </div>
    </div>
  );
};

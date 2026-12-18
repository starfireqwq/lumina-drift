import React, { useEffect, useMemo, useState } from 'react';
import { Palette } from 'lucide-react';
import { AtelierModal, modalButton } from './AtelierModal';
import { useI18n } from '../context/I18nContext';
import { colorKeyToHex, groupColors, type ColorHistogram } from '../engine/splitByColor';
import { DEFAULT_SPLIT_BY_COLOR, splitLayerNames, type SplitByColorSettings } from './workspace/useSplitLayerByColor';

const SETTINGS_KEY = 'atelier_split_by_color_v1';

const loadSettings = (): SplitByColorSettings => {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null') as Partial<SplitByColorSettings> | null;
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_SPLIT_BY_COLOR };
    const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
    return {
      tolerance: typeof raw.tolerance === 'number' && Number.isFinite(raw.tolerance) ? Math.max(0, Math.min(100, raw.tolerance)) : DEFAULT_SPLIT_BY_COLOR.tolerance,
      lockAlpha: bool(raw.lockAlpha, DEFAULT_SPLIT_BY_COLOR.lockAlpha),
      intoFolder: bool(raw.intoFolder, DEFAULT_SPLIT_BY_COLOR.intoFolder),
      hideOriginal: bool(raw.hideOriginal, DEFAULT_SPLIT_BY_COLOR.hideOriginal),
      order: raw.order === 'color' ? 'color' : 'area',
      swatchNames: bool(raw.swatchNames, DEFAULT_SPLIT_BY_COLOR.swatchNames),
    };
  } catch {
    return { ...DEFAULT_SPLIT_BY_COLOR };
  }
};

interface Props {
  layerName: string;
  analyze: () => Promise<ColorHistogram | null>;
  onSplit: (settings: SplitByColorSettings) => Promise<unknown>;
  onClose: () => void;
}

/** 依顏色拆分圖層: options plus a live preview of the colour groups */
export const SplitLayerByColorModal: React.FC<Props> = ({ layerName, analyze, onSplit, onClose }) => {
  const { t } = useI18n();
  const s = t.layers.splitByColor;
  const [settings, setSettings] = useState(loadSettings);
  const [histogram, setHistogram] = useState<ColorHistogram | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    analyze().then((h) => { if (live) setHistogram(h); }, () => { if (live) setHistogram(null); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const update = (patch: Partial<SplitByColorSettings>) => setSettings((prev) => {
    const next = { ...prev, ...patch };
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(next)); } catch { /* storage blocked */ }
    return next;
  });

  const groups = useMemo(() => (histogram && histogram.total ? groupColors(histogram, { tolerance: settings.tolerance }) : null), [histogram, settings.tolerance]);
  const names = useMemo(() => (groups ? splitLayerNames(layerName, groups, settings.tolerance, settings.swatchNames) : []), [groups, layerName, settings.tolerance, settings.swatchNames]);
  const canSplit = Boolean(groups && groups.colors.length >= 2) && !busy;

  const check = (key: 'lockAlpha' | 'intoFolder' | 'hideOriginal' | 'swatchNames', label: string) => (
    <label className="flex cursor-pointer items-center justify-between gap-2 text-[11px] text-neutral-200">
      {label}
      <input type="checkbox" data-setting={`split-color-${key}`} checked={settings[key]} onChange={(e) => update({ [key]: e.target.checked })} />
    </label>
  );

  return (
    <AtelierModal
      title={s.title}
      subtitle={s.subtitle.replace('{name}', () => layerName)}
      icon={<Palette />}
      width="md"
      onClose={onClose}
      footer={<>
        <button type="button" className={modalButton.secondary} onClick={onClose}>{t.common.cancel}</button>
        <button type="button" className={modalButton.primary} data-action="split-by-color" disabled={!canSplit}
          onClick={async () => {
            setBusy(true);
            try { await onSplit(settings); onClose(); } finally { setBusy(false); }
          }}>
          {busy ? s.working : s.split}
        </button>
      </>}
    >
      <div className="space-y-3">
        <label className="block space-y-1" title={s.toleranceHint}>
          <span className="flex justify-between text-[11px]">
            <span className="text-neutral-200">{s.tolerance}<span className="ml-1 text-neutral-500">{s.toleranceHint}</span></span>
            <span className="font-mono tabular-nums text-indigo-300">{settings.tolerance}%</span>
          </span>
          <input type="range" min={0} max={60} step={1} value={settings.tolerance} aria-label={s.tolerance}
            onChange={(e) => update({ tolerance: Number(e.target.value) })} className="w-full" />
        </label>
        <div className="grid gap-1.5 sm:grid-cols-2">
          {check('lockAlpha', s.lockAlpha)}
          {check('intoFolder', s.intoFolder)}
          {check('hideOriginal', s.hideOriginal)}
          {check('swatchNames', s.swatchNames)}
        </div>
        <div className="flex items-center justify-between gap-2 text-[11px] text-neutral-200">
          {s.order}
          <select className="atelier-input !h-7 text-[11px]" value={settings.order} aria-label={s.order}
            onChange={(e) => update({ order: e.target.value === 'color' ? 'color' : 'area' })}>
            <option value="area">{s.orderArea}</option>
            <option value="color">{s.orderColor}</option>
          </select>
        </div>
        <div className="rounded-lg border border-neutral-800 bg-neutral-900/60 p-2" data-testid="split-color-preview">
          {histogram === undefined ? (
            <p className="text-[11px] text-neutral-400">{s.analyzing}</p>
          ) : !groups ? (
            <p className="text-[11px] text-neutral-400">{s.empty}</p>
          ) : (
            <>
              <p className="mb-1.5 text-[11px] text-neutral-300">{groups.colors.length < 2 ? s.oneColor : s.preview.replace('{count}', String(groups.colors.length))}</p>
              <ul className="max-h-40 space-y-0.5 overflow-y-auto">
                {groups.colors.map((color, i) => (
                  <li key={color} className="flex items-center gap-2 text-[11px] text-neutral-300">
                    <span className="h-3.5 w-3.5 shrink-0 rounded border border-neutral-600" style={{ backgroundColor: colorKeyToHex(color) }} />
                    <span className="min-w-0 flex-1 truncate">{names[i]}</span>
                    <span className="font-mono tabular-nums text-neutral-500">{((groups.counts[i] / histogram!.total) * 100).toFixed(1)}%</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>
    </AtelierModal>
  );
};

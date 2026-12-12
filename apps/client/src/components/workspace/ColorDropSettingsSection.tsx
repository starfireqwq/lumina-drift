import React from 'react';
import { Droplet, RotateCcw } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { AtelierSwitch } from '../AtelierSwitch';
import { GAP_CLOSING_MAX_PX } from '../../engine/gapClosingFill';
import {
  COLOR_DROP_EXPAND_MAX, resetColorDropSettings, updateColorDropSettings, useColorDropSettings, type ColorDropReference,
} from './colorDropSettings';

/** Settings → Input: ColorDrop gap closing, reference layer and its two animations */
export const ColorDropSettingsSection: React.FC = () => {
  const { t } = useI18n();
  const c = t.colorDrop;
  const s = useColorDropSettings();
  const refs: Array<[ColorDropReference, string]> = [['auto', c.referenceAuto], ['all', c.referenceAll], ['bucket', c.referenceBucket]];
  return (
    <section className="flex flex-col gap-2.5 rounded-xl border border-neutral-800 p-3 text-xs" aria-label={c.settingsTitle} data-setting-section="colordrop">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h4 className="flex items-center gap-1.5 font-bold text-white">
            <Droplet className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
            <span className="min-w-0 break-words">{c.settingsTitle}</span>
          </h4>
          <p className="mt-0.5 text-[11px] text-neutral-400">{c.settingsDesc}</p>
        </div>
        <button type="button" data-setting="colordrop-reset" onClick={() => resetColorDropSettings()}
          className="flex shrink-0 items-center gap-1 rounded-lg bg-neutral-800 px-2 py-1 text-[11px] text-neutral-400 hover:text-white">
          <RotateCcw className="h-3 w-3" />
          <span>{c.resetDefaults}</span>
        </button>
      </div>

      <label className="flex flex-col gap-1">
        <span className="flex items-center justify-between gap-2">
          <span className="min-w-0 break-words font-medium text-neutral-100">{c.gapClosing}</span>
          <span className="shrink-0 tabular-nums text-neutral-300" data-colordrop-gap-value={s.gapClosing}>{s.gapClosing} px</span>
        </span>
        <input type="range" min={0} max={GAP_CLOSING_MAX_PX} step={1} value={s.gapClosing} data-setting="colordrop-gap"
          onChange={(e) => updateColorDropSettings({ gapClosing: Number(e.target.value) })} className="w-full accent-indigo-500" />
        <span className="text-[11px] text-neutral-400">{c.gapClosingDesc}</span>
      </label>

      <label className="flex flex-col gap-1">
        <span className="flex items-center justify-between gap-2">
          <span className="min-w-0 break-words font-medium text-neutral-100">{c.expand}</span>
          <span className="shrink-0 tabular-nums text-neutral-300" data-colordrop-expand-value={s.expand}>{s.expand} px</span>
        </span>
        <input type="range" min={0} max={COLOR_DROP_EXPAND_MAX} step={1} value={s.expand} data-setting="colordrop-expand"
          onChange={(e) => updateColorDropSettings({ expand: Number(e.target.value) })} className="w-full accent-indigo-500" />
        <span className="text-[11px] text-neutral-400">{c.expandDesc}</span>
      </label>

      <div className="flex flex-col gap-1">
        <span className="font-medium text-neutral-100">{c.reference}</span>
        <div role="radiogroup" aria-label={c.reference} className="flex flex-wrap gap-1">
          {refs.map(([id, label]) => (
            <button key={id} type="button" role="radio" aria-checked={s.reference === id} data-setting={`colordrop-ref-${id}`}
              onClick={() => updateColorDropSettings({ reference: id })}
              className={`min-w-0 break-words rounded-lg px-2 py-1 text-[11px] transition-colors ${s.reference === id ? 'bg-indigo-500/30 text-white ring-1 ring-indigo-400/70' : 'bg-neutral-800 text-neutral-300 hover:text-white'}`}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {([['jelly', c.jelly, c.jellyDesc], ['spread', c.spread, c.spreadDesc]] as const).map(([key, label, desc]) => (
        <div key={key} className="flex items-start justify-between gap-3">
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="break-words font-medium text-neutral-100">{label}</span>
            <span className="break-words text-[11px] text-neutral-400">{desc}</span>
          </span>
          <AtelierSwitch testId={`colordrop-${key}`} checked={s[key]} label={label}
            onChange={(next) => updateColorDropSettings({ [key]: next })} />
        </div>
      ))}
    </section>
  );
};

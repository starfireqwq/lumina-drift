import React, { useEffect, useMemo, useState } from 'react';
import { normalizePaintPalette, type LayerModel } from '@atelier/shared';
import { Ban, Check, CheckCheck, PaintBucket, Pipette, Plus, SkipForward, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { useIsCanvasBusyLocked } from '../hooks/useCanvasBusyLock';
import { celColorCels, celColorLayers } from '../engine/celColorLayers';
import { ToolWindow } from './workspace/ToolWindow';
import { usePhoneLayout } from './workspace/dockStore';
import { celColorStore, useCelColorStore } from './workspace/celColorStore';
import { useCelScopeStore } from './workspace/celScopeStore';
import type { CelColorOps } from './workspace/useCelColor';

const chip = (on: boolean) => `h-8 rounded-lg border px-2 text-[11px] transition-colors disabled:opacity-40 ${on
  ? 'border-indigo-400 bg-indigo-600 font-medium text-white' : 'border-neutral-700 bg-neutral-900/70 text-neutral-200 hover:border-neutral-500'}`;
const empty = 'repeating-conic-gradient(#52525b 0% 25%, #27272a 0% 50%) 50% / 10px 10px';

/** 跨格自動上色: the palette, how far the colours are carried, and the areas waiting for an answer */
export const CelColorWindow: React.FC<{ layers: LayerModel[]; ops: CelColorOps; brushColor: string }> = ({ layers, ops, brushColor }) => {
  const { t } = useI18n();
  const c = t.celColor;
  const { folderId, active, gap, pickedOnly, lineName, look, focus, stale, working } = useCelColorStore();
  const { picked } = useCelScopeStore();
  const locked = useIsCanvasBusyLocked() || working;
  const folder = layers.find((l) => l.id === folderId);
  const palette = useMemo(() => normalizePaintPalette(folder?.meta?.animation?.palette), [folder]);
  const cels = useMemo(() => (folderId ? celColorCels(layers, folderId) : []), [layers, folderId]);
  const asks = cels.reduce((n, cel) => n + cel.areas.filter((a) => a.state === 'ask').length, 0);
  const suggested = cels.reduce((n, cel) => n + cel.areas.filter((a) => a.state === 'ask' && a.color !== null).length, 0);
  const swatch = palette.find((s) => s.id === active);
  const phone = usePhoneLayout();
  const [more, setMore] = useState(false);
  const [name, setName] = useState('');
  useEffect(() => setName(swatch?.name ?? ''), [swatch?.id, swatch?.name]);
  useEffect(() => { if (folderId && !folder) celColorStore.close(); }, [folder, folderId]);
  const drawings = look ? celColorLayers(layers, look.celId, lineName) : null;
  const manyPicked = Boolean(picked && picked.folderId === folderId && picked.ids.length > 1);
  if (!folder) return null;

  const used = Boolean(swatch && cels.some((cel) => cel.areas.some((a) => a.color === swatch.id)));
  const waiting = focus ? cels.find((cel) => cel.celId === focus.celId)?.areas.find((a) => a.state === 'ask' && a.x === focus.x && a.y === focus.y) : undefined;
  const guess = waiting?.color ? palette.find((s) => s.id === waiting.color) : undefined;
  const here = look ? look.colors.filter((id, i) => id && look.states[i] !== 'ask').length : 0;
  /** Cels after the corrected one that have colours already */
  const again = stale ? cels.slice(cels.findIndex((cel) => cel.celId === stale) + 1).some((cel) => cel.areas.length) : false;
  const saveName = () => { if (swatch && name.trim() !== (swatch.name ?? '')) void ops.editSwatch(swatch.id, { name: name.trim() }); };

  return (
    <ToolWindow
      id="anim_cel_color"
      title={c.title}
      icon={<PaintBucket className="h-3.5 w-3.5 text-amber-300" />}
      onClose={celColorStore.close}
      initial={{ x: -300, y: 76, w: 280, h: 0 }}
      minW={256}
      minH={220}
      bodyClassName={`space-y-3 overflow-y-auto p-3 ${phone ? 'max-h-[45dvh]' : 'max-h-[75vh]'}`}
      dataAttributes={{ 'data-testid': 'cel-color' }}
      footer={(
        <button type="button" data-testid="cel-color-run" disabled={locked || !(here || again)} title={c.runHint} onClick={() => void ops.run(again ? stale! : undefined)}
          className={`h-9 w-full rounded-lg text-xs font-semibold text-white transition-colors disabled:opacity-45 ${again ? 'bg-amber-600 hover:bg-amber-500' : 'bg-indigo-600 hover:bg-indigo-500'}`}>
          {again ? c.rerun : c.run}
        </button>
      )}
    >
      <section className="space-y-1.5">
        {!phone && <h3 className="text-[11px] font-semibold text-neutral-300">{c.palette}</h3>}
        <div className={`flex gap-1.5 ${phone ? '-mx-1 overflow-x-auto px-1 py-1 [&>*]:shrink-0' : 'flex-wrap'}`} role="radiogroup" aria-label={c.palette}>
          <button type="button" role="radio" aria-checked={active === 0} data-testid="cel-color-none" title={c.none} aria-label={c.none} onClick={() => celColorStore.set({ active: 0 })}
            className={`flex h-9 w-9 items-center justify-center rounded-lg border-2 ${active === 0 ? 'border-white' : 'border-neutral-700'}`} style={{ background: empty }}>
            <Ban className="h-4 w-4 text-neutral-200" />
          </button>
          {palette.map((s) => (
            <button key={s.id} type="button" role="radio" aria-checked={active === s.id} data-testid={`cel-color-swatch-${s.id}`} title={s.name ?? s.color} aria-label={s.name ?? s.color}
              onClick={() => celColorStore.set({ active: s.id })}
              className={`h-9 w-9 rounded-lg border-2 transition-transform active:scale-95 ${active === s.id ? 'border-white ring-2 ring-indigo-500' : 'border-neutral-700 hover:border-neutral-400'}`} style={{ background: s.color }} />
          ))}
          <button type="button" data-testid="cel-color-add" disabled={locked} title={c.addColour} aria-label={c.addColour} onClick={() => void ops.addSwatch(brushColor)}
            className={`${phone ? 'order-first ' : ''}relative flex h-9 w-9 items-center justify-center rounded-lg border-2 border-dashed border-neutral-600 text-neutral-200 hover:border-neutral-400 disabled:opacity-40`}>
            <Plus className="h-4 w-4" />
            <span className="absolute -bottom-1 -right-1 h-3 w-3 rounded-full border border-neutral-300" style={{ background: brushColor }} />
          </button>
        </div>
        {swatch && (!phone || more) && (
          <div className="flex items-center gap-1.5">
            <input data-testid="cel-color-name" value={name} maxLength={40} placeholder={c.rename} aria-label={c.rename} onChange={(e) => setName(e.target.value)} onBlur={saveName}
              onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); }}
              className="h-8 min-w-0 flex-1 rounded-lg border border-neutral-700 bg-neutral-900/70 px-2 text-[11px] text-white outline-none focus:border-indigo-400" />
            <button type="button" data-testid="cel-color-change" disabled={locked || brushColor.toLowerCase() === swatch.color} title={c.useColour} aria-label={c.useColour} onClick={() => void ops.editSwatch(swatch.id, { color: brushColor })}
              className={`${chip(false)} flex items-center gap-1`}><Pipette className="h-3.5 w-3.5" /><span className="h-3.5 w-3.5 rounded border border-neutral-400" style={{ background: brushColor }} /></button>
            <button type="button" data-testid="cel-color-remove" disabled={locked || used} title={used ? c.removeUsed : c.remove} aria-label={c.remove} onClick={() => void ops.removeSwatch(swatch.id)} className={chip(false)}><Trash2 className="h-3.5 w-3.5" /></button>
          </div>
        )}
        {(!phone || !here) && <p className="text-[11px] leading-relaxed text-neutral-400">{c.clickHint}</p>}
      </section>

      <div className="space-y-1.5 rounded-lg border border-neutral-800 bg-neutral-900/50 p-2 text-[11px]">
        <p data-testid="cel-color-status" className="text-neutral-400">{!look ? '\u00a0' : here ? c.status.replace('{n}', String(here)) : c.statusNone}</p>
        {asks > 0 && (
          <>
            <div className="flex items-center justify-between gap-2">
              <span data-testid="cel-color-asks" className="text-amber-300">{c.asks.replace('{n}', String(asks))}</span>
              <button type="button" data-testid="cel-color-next" disabled={locked} onClick={ops.next} className={`${chip(false)} flex shrink-0 items-center gap-1`}><SkipForward className="h-3.5 w-3.5" />{c.next}</button>
            </div>
            {suggested > 0 && (
              <button type="button" data-testid="cel-color-accept-all" disabled={locked} title={c.acceptAllHint} onClick={() => void ops.acceptAll()} className={`${chip(false)} flex w-full items-center justify-center gap-1`}>
                <CheckCheck className="h-3.5 w-3.5" />{c.acceptAll.replace('{n}', String(suggested))}
              </button>
            )}
            {focus && waiting && (
              <div className="flex gap-1.5">
                {guess && (
                  <button type="button" data-testid="cel-color-accept" disabled={locked} title={`${c.guess}: ${guess.name ?? guess.color}`} onClick={() => void ops.resolve(guess.id)} className={`${chip(false)} flex flex-1 items-center justify-center gap-1`}>
                    <span className="h-3.5 w-3.5 shrink-0 rounded border border-neutral-400" style={{ background: guess.color }} /><Check className="h-3.5 w-3.5" />{c.accept}
                  </button>
                )}
                <button type="button" data-testid="cel-color-blank" disabled={locked} onClick={() => void ops.resolve(0)} className={`${chip(false)} flex flex-1 items-center justify-center gap-1`}><Ban className="h-3.5 w-3.5" />{c.skipHere}</button>
              </div>
            )}
          </>
        )}
      </div>

      {phone && (
        <button type="button" data-testid="cel-color-more" aria-expanded={more} onClick={() => setMore(!more)} className={`${chip(false)} flex w-full items-center justify-center gap-1`}>
          <SlidersHorizontal className="h-3.5 w-3.5" />{c.more}
        </button>
      )}
      {(!phone || more) && (
        <>
          {drawings && drawings.drawings.length > 1 && (
            <label className="flex items-center justify-between gap-2 text-[11px] text-neutral-300">
              <span className="shrink-0">{c.line}</span>
              <select data-testid="cel-color-line" value={lineName ?? ''} onChange={(e) => celColorStore.set({ lineName: e.target.value || null })}
                className="h-8 min-w-0 flex-1 rounded-lg border border-neutral-700 bg-neutral-900 px-2 text-[11px] text-white">
                <option value="">{c.lineAll}</option>
                {[...new Set(drawings.drawings.map((l) => l.name))].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
          )}

          <label className="block space-y-1 text-[11px] text-neutral-300" title={c.gapHint}>
            <span className="flex justify-between"><span>{c.gap}</span><span className="font-mono text-neutral-400">{gap} px</span></span>
            <input type="range" data-testid="cel-color-gap" min={0} max={20} step={1} value={gap} onChange={(e) => celColorStore.set({ gap: Number(e.target.value) })} className="w-full accent-indigo-500" />
          </label>

          <div className="space-y-1 text-[11px]">
            <div className="text-neutral-300">{c.range}</div>
            <div className="grid grid-cols-2 gap-1.5">
              <button type="button" data-testid="cel-color-after" aria-pressed={!pickedOnly || !manyPicked} onClick={() => celColorStore.set({ pickedOnly: false })} className={chip(!pickedOnly || !manyPicked)}>{c.rangeAfter}</button>
              <button type="button" data-testid="cel-color-picked" disabled={!manyPicked} aria-pressed={pickedOnly && manyPicked} onClick={() => celColorStore.set({ pickedOnly: true })} className={chip(pickedOnly && manyPicked)}>{c.rangePicked}</button>
            </div>
          </div>
        </>
      )}
    </ToolWindow>
  );
};

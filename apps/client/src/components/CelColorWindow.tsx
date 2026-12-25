import React, { useEffect, useMemo, useState } from 'react';
import { LINE_MODES, normalizeCelLook, normalizePaintPalette, SHADE_USES, type CelBlendPart, type ColourLineMode, type LayerModel, type ShadeUse } from '@atelier/shared';
import { Ban, Check, CheckCheck, Moon, PaintBucket, Pipette, Plus, SkipForward, SlidersHorizontal, Sun, Trash2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { useIsCanvasBusyLocked } from '../hooks/useCanvasBusyLock';
import { celColorCels, celColorLayers } from '../engine/celColorLayers';
import { getLocalizedBlendModeGroups } from './LayerPanel';
import { ToolWindow } from './workspace/ToolWindow';
import { usePhoneLayout } from './workspace/dockStore';
import { celColorStore, useCelColorStore } from './workspace/celColorStore';
import { useCelScopeStore } from './workspace/celScopeStore';
import type { CelColorOps } from './workspace/useCelColor';

const chip = (on: boolean) => `h-8 rounded-lg border px-2 text-[11px] transition-colors disabled:opacity-40 ${on
  ? 'border-indigo-400 bg-indigo-600 font-medium text-white' : 'border-neutral-700 bg-neutral-900/70 text-neutral-200 hover:border-neutral-500'}`;
const empty = 'repeating-conic-gradient(#52525b 0% 25%, #27272a 0% 50%) 50% / 10px 10px';

const picker = 'h-8 min-w-0 flex-1 rounded-lg border border-neutral-700 bg-neutral-900 px-2 text-[11px] text-white disabled:opacity-40';
const USE_ICON = { shadow: Moon, light: Sun };

/** Blend mode and strength of one kind of layer in every cel */
const BlendRow: React.FC<{ part: CelBlendPart; value: { mode: string; opacity: number }; disabled: boolean; onChange: (value: { mode: string; opacity: number }) => void }> = ({ part, value, disabled, onChange }) => {
  const { t } = useI18n();
  const c = t.celColor;
  const [opacity, setOpacity] = useState(Math.round(value.opacity * 100));
  useEffect(() => setOpacity(Math.round(value.opacity * 100)), [value.opacity]);
  const save = () => { if (opacity !== Math.round(value.opacity * 100)) onChange({ ...value, opacity: opacity / 100 }); };
  return (
    <div className="space-y-1">
      <label className="flex items-center gap-2">
        <span className="w-14 shrink-0 text-neutral-300">{c.parts[part]}</span>
        <select data-testid={`cel-color-blend-${part}`} aria-label={`${c.parts[part]} ${c.blend}`} value={value.mode} disabled={disabled} onChange={(e) => onChange({ mode: e.target.value, opacity: opacity / 100 })} className={picker}>
          {getLocalizedBlendModeGroups(t).map((g) => (
            <optgroup key={g.category} label={g.category}>{g.items.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}</optgroup>
          ))}
        </select>
      </label>
      <div className="flex items-center gap-2 pl-16">
        <input type="range" min={0} max={100} data-testid={`cel-color-opacity-${part}`} aria-label={`${c.parts[part]} ${c.opacity}`} value={opacity} disabled={disabled}
          onChange={(e) => setOpacity(Number(e.target.value))} onPointerUp={save} onKeyUp={save} onBlur={save} className="min-w-0 flex-1 accent-indigo-500" />
        <span className="w-9 text-right font-mono text-neutral-400">{opacity}%</span>
      </div>
    </div>
  );
};

/** 跨格自動上色: the palette, how far the colours are carried, and the areas waiting for an answer */
export const CelColorWindow: React.FC<{ layers: LayerModel[]; ops: CelColorOps; brushColor: string }> = ({ layers, ops, brushColor }) => {
  const { t } = useI18n();
  const c = t.celColor;
  const { folderId, active, gap, pickedOnly, lineName, borderId, look, focus, stale, working } = useCelColorStore();
  const { picked } = useCelScopeStore();
  const locked = useIsCanvasBusyLocked() || working;
  const folder = layers.find((l) => l.id === folderId);
  const palette = useMemo(() => normalizePaintPalette(folder?.meta?.animation?.palette), [folder]);
  const style = useMemo(() => normalizeCelLook(folder?.meta?.animation?.celLook), [folder]);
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
  // Layers that stay the same over the frames: not in this or another animation folder
  const borders = useMemo(() => {
    const inside = (l: LayerModel) => {
      let at: LayerModel | undefined = l;
      for (let i = 0; at && i < 12; i++) {
        if (at.id === folderId || at.meta?.animation) return true;
        const up: string | null | undefined = at.parentId;
        at = up ? layers.find((x) => x.id === up) : undefined;
      }
      return false;
    };
    return folderId ? layers.filter((l) => (l.layerType === 'raster' || l.layerType === 'vector') && !inside(l))
      .map((l) => ({ id: l.id, name: [layers.find((x) => x.id === l.parentId)?.name, l.name].filter(Boolean).join(' / ') })) : [];
  }, [layers, folderId]);
  const manyPicked = Boolean(picked && picked.folderId === folderId && picked.ids.length > 1);
  if (!folder) return null;

  const used = Boolean(swatch && cels.some((cel) => cel.areas.some((a) => a.color === swatch.id || a.shade === swatch.id)));
  const waiting = focus ? cels.find((cel) => cel.celId === focus.celId)?.areas.find((a) => a.state === 'ask' && a.x === focus.x && a.y === focus.y) : undefined;
  const guess = waiting?.color ? palette.find((s) => s.id === waiting.color) : undefined;
  const guessShade = waiting?.shade ? palette.find((s) => s.id === waiting.shade) : undefined;
  const here = look ? look.colors.filter((id, i) => (id || look.shades[i]) && look.states[i] !== 'ask').length : 0;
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
              className={`relative h-9 w-9 rounded-lg border-2 transition-transform active:scale-95 ${active === s.id ? 'border-white ring-2 ring-indigo-500' : 'border-neutral-700 hover:border-neutral-400'}`} style={{ background: s.color }}>
              {s.use && <span className="absolute -bottom-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-neutral-950 text-neutral-100">{React.createElement(USE_ICON[s.use], { className: 'h-2.5 w-2.5' })}</span>}
            </button>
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
        {swatch && (!phone || more) && (
          <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label={c.use} title={c.useHint}>
            {([undefined, ...SHADE_USES] as Array<ShadeUse | undefined>).map((use) => (
              <button key={use ?? 'base'} type="button" role="radio" aria-checked={swatch.use === use} data-testid={`cel-color-use-${use ?? 'base'}`} disabled={locked}
                onClick={() => { if (swatch.use !== use) void ops.setUse(swatch.id, use); }} className={`${chip(swatch.use === use)} flex items-center justify-center gap-1 !px-1`}>
                {use && React.createElement(USE_ICON[use], { className: 'h-3 w-3 shrink-0' })}
                <span className="truncate">{use === 'shadow' ? c.useShadow : use === 'light' ? c.useLight : c.useBase}</span>
              </button>
            ))}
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
                    <span className="h-3.5 w-3.5 shrink-0 rounded border border-neutral-400" style={{ background: guess.color }} />
                    {guessShade && <span className="-ml-2 h-3.5 w-3.5 shrink-0 rounded-full border border-neutral-400" style={{ background: guessShade.color }} />}<Check className="h-3.5 w-3.5" />{c.accept}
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

          {borders.length > 0 && (
            <label className="flex items-center justify-between gap-2 text-[11px] text-neutral-300" title={c.borderHint}>
              <span className="shrink-0">{c.border}</span>
              <select data-testid="cel-color-border" value={borders.some((l) => l.id === borderId) ? borderId! : ''} onChange={(e) => celColorStore.set({ borderId: e.target.value || null })} className={picker}>
                <option value="">{c.borderNone}</option>
                {borders.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </label>
          )}

          <div className="space-y-2 rounded-lg border border-neutral-800 bg-neutral-900/50 p-2 text-[11px]">
            <label className="flex min-h-7 cursor-pointer items-center justify-between gap-2 text-neutral-200" title={c.splitHint}>
              <span>{c.split}</span>
              <input type="checkbox" role="switch" data-testid="cel-color-split" checked={style.split} disabled={locked} onChange={(e) => void ops.setLook({ split: e.target.checked })} className="h-4 w-4 accent-indigo-500" />
            </label>
            {style.split && (
              <div className="flex items-center gap-2">
                <span className="w-14 shrink-0 text-neutral-300">{c.mode}</span>
                <select data-testid="cel-color-mode" aria-label={c.mode} value={style.mode} disabled={locked} className={picker}
                  onChange={(e) => void ops.setLook({ mode: e.target.value as ColourLineMode, ...(e.target.value === 'fixed' ? { color: brushColor } : {}) })}>
                  {LINE_MODES.map((m) => <option key={m} value={m}>{{ hide: c.modeHide, near: c.modeNear, own: c.modeOwn, fixed: c.modeFixed }[m]}</option>)}
                </select>
                {style.mode === 'fixed' && (
                  <button type="button" data-testid="cel-color-fixed" disabled={locked || brushColor.toLowerCase() === style.color} title={c.fixedHint} aria-label={c.fixedHint} onClick={() => void ops.setLook({ color: brushColor })}
                    className={`${chip(false)} flex shrink-0 items-center gap-1`}><span className="h-3.5 w-3.5 rounded border border-neutral-400" style={{ background: style.color }} /><Pipette className="h-3.5 w-3.5" /></button>
                )}
              </div>
            )}
            {([...(style.split && style.mode !== 'hide' ? ['lines'] : []), ...SHADE_USES.filter((use) => palette.some((s) => s.use === use))] as CelBlendPart[]).map((part) => (
              <BlendRow key={part} part={part} value={style.blend[part]} disabled={locked} onChange={(value) => void ops.setLook({ blend: { [part]: value } })} />
            ))}
          </div>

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

import React from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, Pause, PenLine, Play, SkipForward, X } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { MIN_FOUND } from '../engine/inbetweenJob';
import { useIsCanvasBusyLocked } from '../hooks/useCanvasBusyLock';
import { AtelierSwitch } from './AtelierSwitch';
import { TWEEN_BLUE, TWEEN_ORANGE } from './InbetweenOverlay';
import { ToolWindow } from './workspace/ToolWindow';
import { usePhoneLayout } from './workspace/dockStore';
import { inbetweenStore, useInbetweenStore } from './workspace/inbetweenStore';
import { spacingChart, useSpacingChart } from './workspace/spacingChartStore';
import type { InbetweenOps } from './workspace/useInbetween';

const button = 'h-8 rounded-lg border border-neutral-700 bg-neutral-900/70 px-2 text-[11px] text-neutral-200 transition-colors hover:border-neutral-500 disabled:opacity-40';

/** 自動產生中割: how well the two keys were matched, a look at each in-between, and the places named by hand */
export const InbetweenWindow: React.FC<{ ops: InbetweenOps }> = ({ ops }) => {
  const { t } = useI18n();
  const c = t.inbetween;
  const phone = usePhoneLayout();
  const { open } = useSpacingChart();
  const { loaded, look, result, finding, index, playing, start, gap, hand, redoHand, lineName, lineNames, guideMode, guides, addingGuide, history } = useInbetweenStore();
  const locked = useIsCanvasBusyLocked();
  if (!open) return null;
  const { stops, pins = [] } = open.draft;
  const n = stops.length;
  const gaps = look?.gaps ?? result?.gaps ?? [];
  const found = result ? Math.min(...result.found) : 0;
  const enough = found >= MIN_FOUND;
  const go = (to: number) => inbetweenStore.set({ index: Math.max(0, Math.min(n + 1, to)), playing: false });
  const key = (color: string, text: string) => <span className="flex min-w-0 items-center gap-1"><span className="h-2 w-2 shrink-0 rounded-full" style={{ background: color }} /><span className="truncate">{text}</span></span>;

  return (
    <ToolWindow
      id="anim_inbetween"
      title={c.title}
      icon={<PenLine className="h-3.5 w-3.5 text-sky-300" />}
      onClose={spacingChart.close}
      initial={{ x: -300, y: 76, w: 280, h: 0 }}
      minW={256}
      minH={220}
      bodyClassName={`space-y-3 overflow-y-auto p-3 text-[11px] ${phone ? 'max-h-[38dvh]' : 'max-h-[75vh]'}`}
      dataAttributes={{ 'data-testid': 'inbetween' }}
      footer={(
        <div className="flex w-full gap-1.5">
          <button type="button" data-testid="inbetween-back" title={c.back} aria-label={c.back} onClick={inbetweenStore.close} className={`${button} !h-9 shrink-0`}><ArrowLeft className="h-4 w-4" /></button>
          <button type="button" data-testid="inbetween-make" disabled={locked || finding || !enough} onClick={() => void ops.make()}
            className="h-9 min-w-0 flex-1 rounded-lg bg-indigo-600 text-xs font-semibold text-white transition-colors hover:bg-indigo-500 disabled:opacity-45">{c.make}</button>
        </div>
      )}
    >
      <div className="flex items-center gap-1.5">
        <button type="button" data-testid="inbetween-play" disabled={!result || !enough} aria-pressed={playing} title={playing ? c.pause : c.play} aria-label={playing ? c.pause : c.play}
          onClick={() => inbetweenStore.set({ playing: !playing, start: null })} className={`${button} shrink-0`}>{playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}</button>
        <button type="button" data-testid="inbetween-prev" aria-label={c.previous} title={c.previous} disabled={index <= 0} onClick={() => go(index - 1)} className={`${button} shrink-0 !px-1`}><ChevronLeft className="h-4 w-4" /></button>
        <input type="range" data-testid="inbetween-index" aria-label={c.look} min={0} max={n + 1} step={1} value={Math.min(index, n + 1)} onChange={(e) => go(Number(e.target.value))} className="min-w-0 flex-1 accent-indigo-500" />
        <button type="button" data-testid="inbetween-next" aria-label={c.following} title={c.following} disabled={index > n} onClick={() => go(index + 1)} className={`${button} shrink-0 !px-1`}><ChevronRight className="h-4 w-4" /></button>
        <span className="w-9 shrink-0 text-right font-mono text-neutral-400">{index === 0 || index > n ? '○' : `${index}/${n}`}</span>
      </div>

      <div className="space-y-1.5 rounded-lg border border-neutral-800 bg-neutral-900/50 p-2">
        <p data-testid="inbetween-status" className={loaded?.problem || (result && !enough) ? 'leading-relaxed text-amber-300' : 'text-neutral-300'}>
          {loaded?.problem ? c[loaded.problem.why].replace('{key}', loaded.problem.side === 'a' ? c.firstKey : c.secondKey)
            : finding || !result ? c.finding : (enough ? c.found : c.tooLittle).replace('{n}', String(Math.floor(found * 100)))}
        </p>
        {result && !finding && gaps.length > 0 && (
          <div className="flex items-center justify-between gap-2">
            <span data-testid="inbetween-gaps" className="text-amber-300">{c.gaps.replace('{n}', String(gaps.length))}</span>
            <button type="button" data-testid="inbetween-next-gap" onClick={ops.nextGap} className={`${button} flex shrink-0 items-center gap-1`}><SkipForward className="h-3.5 w-3.5" />{gap === null ? c.showGap : `${gap + 1}/${gaps.length}`}</button>
          </div>
        )}
      </div>

      <section className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-semibold text-neutral-300">{c.motionGuides}</h3>
          <AtelierSwitch label={c.motionGuides} checked={guideMode} testId="inbetween-guides"
            onChange={enabled => inbetweenStore.set({ guideMode: enabled, addingGuide: false, playing: false, start: null })} />
        </div>
        {guideMode && <>
          <div className="flex flex-wrap gap-1">
            <button type="button" className={button} disabled={!result || finding} data-testid="inbetween-add-guide"
              onClick={() => inbetweenStore.set({ addingGuide: !addingGuide, start: null, playing: false })}>
              {addingGuide ? c.cancelGuide : c.addGuide}
            </button>
            <button type="button" className={button} disabled={!guides.length} onClick={() => inbetweenStore.editGuides([])}>{c.clearGuides}</button>
            <button type="button" className={button} disabled={!history.length} onClick={inbetweenStore.undoGuide}>{c.undoGuide}</button>
          </div>
          <p className="leading-relaxed text-neutral-400">{c.guideHint}</p>
          <div className="flex flex-wrap gap-1">
            {guides.map((g, i) => <button type="button" key={g.id} className={button}
              aria-label={c.removeGuide + ' ' + (i+1)} title={c.removeGuide}
              onClick={() => inbetweenStore.editGuides(guides.filter(item => item.id !== g.id))}>
              {i+1} <X className="inline h-3 w-3" />
            </button>)}
          </div>
        </>}
      </section>
      <section className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-semibold text-neutral-300">{c.pins}</h3>
          {(pins.length > 0 || (start && !addingGuide)) && <button type="button" data-testid="inbetween-clear" onClick={() => { inbetweenStore.set({ start: null }); ops.setPins([]); }} className="text-neutral-400 underline-offset-2 hover:text-white hover:underline">{start && !pins.length ? c.cancelPin : c.clearPins}</button>}
        </div>
        <p data-testid="inbetween-hint" className="leading-relaxed text-neutral-400">{addingGuide ? null : start ? c.pinSecond : c.pinFirst}</p>
        <div className="flex gap-3 text-neutral-300">{key(TWEEN_BLUE, c.firstKey)}{key(TWEEN_ORANGE, c.secondKey)}</div>
        {pins.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {pins.map((_, i) => (
              <button key={i} type="button" data-testid={`inbetween-unpin-${i}`} title={c.removePin} aria-label={`${c.removePin} ${i + 1}`} onClick={() => ops.setPins(pins.filter((_p, k) => k !== i))}
                className={`${button} flex items-center gap-1 font-mono`}>{i + 1}<X className="h-3 w-3" /></button>
            ))}
          </div>
        )}
      </section>

      {lineNames.length > 1 && (
        <label className="flex items-center justify-between gap-2 text-neutral-300">
          <span className="shrink-0">{t.celColor.line}</span>
          <select data-testid="inbetween-line" value={lineName ?? ''} onChange={(e) => inbetweenStore.set({ lineName: e.target.value || null })}
            className="h-8 min-w-0 flex-1 rounded-lg border border-neutral-700 bg-neutral-900 px-2 text-white">
            <option value="">{t.celColor.lineAll}</option>
            {lineNames.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
      )}

      {hand.length > 0 && (
        <div className="space-y-1.5">
          <p data-testid="inbetween-hand" className="leading-relaxed text-neutral-400">{(redoHand ? c.handRedo : c.handKept).replace('{list}', hand.slice(0, 6).map((h) => h.label).join('、') + (hand.length > 6 ? '…' : ''))}</p>
          <div className="flex items-center justify-between gap-2 text-neutral-300">
            <span>{c.redoHand}</span>
            <AtelierSwitch checked={redoHand} onChange={(on) => inbetweenStore.set({ redoHand: on })} label={c.redoHand} testId="inbetween-redo-hand" />
          </div>
        </div>
      )}
    </ToolWindow>
  );
};

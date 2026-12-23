import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  MAX_INBETWEENS, moveSpacingStop, planSpacing, resampleSpacing, SPACING_EASES, spacingEaseOf, spacingStops,
  type SpacingEase,
} from '@atelier/shared';
import { AlignVerticalSpaceAround, Minus, PenLine, Plus } from 'lucide-react';
import type { AnimationTrack } from '../engine/AnimationEngine';
import { useI18n } from '../context/I18nContext';
import { useIsCanvasBusyLocked } from '../hooks/useCanvasBusyLock';
import { AtelierSwitch } from './AtelierSwitch';
import { ToolWindow } from './workspace/ToolWindow';
import { spacingChart, useSpacingChart } from './workspace/spacingChartStore';
import type { CelSpacingOps } from './workspace/useCelSpacing';

const HOLDS = [1, 2, 3, 4] as const;
const SCALE_H = 208;

/** 間距表: where the in-betweens of two keys lie, how many there are and how long each stays */
export const SpacingChartWindow: React.FC<{ tracks: AnimationTrack[]; ops: CelSpacingOps; onDraw: () => void }> = ({ tracks, ops, onDraw }) => {
  const { t } = useI18n();
  const s = t.spacingChart;
  const { open, showPath } = useSpacingChart();
  const busyLocked = useIsCanvasBusyLocked();
  const [segment, setSegment] = useState<Awaited<ReturnType<CelSpacingOps['inspect']>>>(null);
  const [active, setActive] = useState<number | null>(null);
  const [working, setWorking] = useState(false);
  const scaleRef = useRef<HTMLDivElement>(null);
  const entries = open ? tracks.find((tr) => tr.folderId === open.folderId)?.entries : undefined;
  const first = entries?.find((e) => e.id === open?.firstId);
  const second = entries?.find((e) => e.id === open?.secondId);
  const gone = Boolean(open) && (!first || !second);

  useEffect(() => { if (gone) spacingChart.close(); }, [gone]);
  useEffect(() => {
    if (!open || gone) return;
    let live = true;
    void ops.inspect(open.folderId, open.firstId, open.secondId).then((seg) => { if (live) setSegment(seg); });
    return () => { live = false; };
    // Read again when a cel of the track changes, not for each drag of a stop
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open?.folderId, open?.firstId, open?.secondId, entries, gone, working]);

  const draft = open?.draft;
  const plan = useMemo(() => (segment && draft ? planSpacing(segment.keyHold, segment.cels, draft, segment.was) : null), [segment, draft]);
  if (!open || !draft || gone) return null;

  const { stops, hold } = draft;
  const ease = spacingEaseOf(stops);
  const drawn = segment?.cels.filter((c) => c.keep).length ?? 0;
  const setCount = (n: number) => spacingChart.edit({ stops: resampleSpacing(stops, Math.max(1, Math.min(MAX_INBETWEENS, n))) });
  const names: Record<SpacingEase, string> = { even: s.even, slowOut: s.slowOut, slowIn: s.slowIn, slowBoth: s.slowBoth };
  const at = (e: React.PointerEvent) => {
    const r = scaleRef.current!.getBoundingClientRect();
    return (e.clientY - r.top) / r.height;
  };
  const chip = (on: boolean) => `h-8 rounded-lg border px-2 text-[11px] transition-colors ${on
    ? 'border-indigo-400 bg-indigo-600 font-medium text-white' : 'border-neutral-700 bg-neutral-900/70 text-neutral-200 hover:border-neutral-500'}`;
  const added = plan?.cels.filter((c) => c === null).length ?? 0;

  return (
    <ToolWindow
      id="anim_spacing"
      title={s.title}
      icon={<AlignVerticalSpaceAround className="h-3.5 w-3.5 text-sky-300" />}
      onClose={spacingChart.close}
      initial={{ x: -300, y: 76, w: 280, h: 0 }}
      minW={256}
      minH={220}
      bodyClassName="p-3 space-y-3 max-h-[75vh] overflow-y-auto"
      dataAttributes={{ 'data-testid': 'spacing-chart' }}
      footer={(
        <div className="flex w-full gap-1.5">
        <button type="button" data-testid="spacing-draw" title={t.inbetween.tooltip} disabled={working || busyLocked || !segment?.mayEdit} onClick={onDraw}
          className="flex h-9 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg border border-neutral-600 px-1.5 text-xs font-semibold text-white transition-colors hover:border-neutral-400 disabled:opacity-45">
          <PenLine className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{t.inbetween.title}</span>
        </button>
        <button type="button" data-testid="spacing-apply" disabled={!plan || working || busyLocked || !segment?.mayEdit}
          onClick={() => {
            setWorking(true);
            void ops.apply(open.folderId, open.firstId, open.secondId, draft).finally(() => setWorking(false));
          }}
          className="h-9 min-w-0 flex-1 rounded-lg bg-indigo-600 text-xs font-semibold text-white transition-colors hover:bg-indigo-500 disabled:opacity-45">
          {s.apply}
        </button>
        </div>
      )}
    >
      <div className="grid grid-cols-2 gap-1.5">
        {SPACING_EASES.map((e) => (
          <button key={e} type="button" data-testid={`spacing-${e}`} aria-pressed={ease === e}
            onClick={() => spacingChart.edit({ stops: spacingStops(e, stops.length) })} className={chip(ease === e)}>{names[e]}</button>
        ))}
      </div>

      <div className="flex gap-3 px-1">
        <div className="flex-1 text-[11px]">
          <div className="truncate font-semibold text-amber-300">○ {first!.label}</div>
          <div
            ref={scaleRef}
            data-testid="spacing-scale"
            style={{ height: SCALE_H }}
            className="relative my-1 touch-none cursor-ns-resize"
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              const to = at(e);
              const i = stops.reduce((best, v, k) => (Math.abs(v - to) < Math.abs(stops[best] - to) ? k : best), 0);
              e.currentTarget.setPointerCapture(e.pointerId);
              setActive(i);
            }}
            onPointerMove={(e) => { if (active !== null && e.buttons) spacingChart.edit({ stops: moveSpacingStop(stops, active, at(e)) }); }}
            onPointerUp={() => setActive(null)}
            onPointerCancel={() => setActive(null)}
          >
            <div className="absolute inset-y-0 left-3 w-px bg-neutral-500" />
            <div className="absolute left-0 top-0 h-px w-10 bg-amber-300" />
            <div className="absolute bottom-0 left-0 h-px w-10 bg-amber-300" />
            {stops.map((v, i) => (
              <div key={i} role="slider" tabIndex={0} data-testid={`spacing-stop-${i}`}
                aria-label={`${s.drawing} ${i + 1}`} aria-orientation="vertical" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v * 100)}
                onKeyDown={(e) => {
                  const d = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
                  if (!d) return;
                  e.preventDefault();
                  e.stopPropagation();
                  spacingChart.edit({ stops: moveSpacingStop(stops, i, v + d * (e.shiftKey ? 0.05 : 0.01)) });
                }}
                style={{ top: `${v * 100}%` }}
                className="group absolute left-0 flex -translate-y-1/2 items-center gap-2 outline-none">
                <span className={`block h-[3px] w-7 rounded-full transition-colors ${active === i ? 'bg-white' : 'bg-sky-400 group-hover:bg-sky-200 group-focus-visible:bg-white'}`} />
                {(stops.length <= 12 || active === i) && (
                  <span className={`pointer-events-none font-mono text-[10px] leading-none ${active === i ? 'text-white' : 'text-neutral-400'}`}>
                    {i + 1}<span className="ml-1.5 text-neutral-500">{Math.round(v * 100)}%</span>
                  </span>
                )}
              </div>
            ))}
          </div>
          <div className="truncate font-semibold text-amber-300">○ {second!.label}</div>
        </div>

        <div className="w-[104px] shrink-0 space-y-3 text-[11px] text-neutral-300">
          <div className="space-y-1">
            <div className="text-neutral-400">{s.count}</div>
            <div className="flex h-8 items-center justify-between rounded-lg border border-neutral-700 bg-neutral-900/70">
              <button type="button" data-testid="spacing-fewer" aria-label={s.fewer} title={s.fewer} disabled={stops.length <= 1} onClick={() => setCount(stops.length - 1)} className="flex h-full w-8 items-center justify-center disabled:opacity-40"><Minus className="h-3.5 w-3.5" /></button>
              <span data-testid="spacing-count" className="font-mono text-xs text-white">{stops.length}</span>
              <button type="button" data-testid="spacing-more" aria-label={s.more} title={s.more} disabled={stops.length >= MAX_INBETWEENS} onClick={() => setCount(stops.length + 1)} className="flex h-full w-8 items-center justify-center disabled:opacity-40"><Plus className="h-3.5 w-3.5" /></button>
            </div>
          </div>
          <div className="space-y-1">
            <div className="text-neutral-400">{s.hold}</div>
            <button type="button" data-testid="spacing-hold-keep" aria-pressed={!hold} onClick={() => spacingChart.edit({ hold: undefined })} className={`${chip(!hold)} w-full !px-1`}>{s.sameLength}</button>
            <div className="grid grid-cols-4 gap-1">
              {HOLDS.map((h) => (
                <button key={h} type="button" data-testid={`spacing-hold-${h}`} aria-pressed={hold === h} onClick={() => spacingChart.edit({ hold: h })} className={`${chip(hold === h)} !px-0 font-mono`}>{h}</button>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 text-[11px] text-neutral-300">
        <span>{s.showPath}</span>
        <AtelierSwitch checked={showPath} onChange={spacingChart.setShowPath} label={s.showPath} testId="spacing-show-path" />
      </div>

      <p data-testid="spacing-result" className={`text-[11px] leading-relaxed ${segment && !plan ? 'text-amber-300' : 'text-neutral-400'}`}>
        {!segment ? '\u00a0' : !segment.mayEdit ? s.notYours : !plan ? s.tooFew.replace('{n}', String(drawn)) : (
          <>
            {s.result.replace('{add}', String(added)).replace('{keep}', String(plan.cels.length - added)).replace('{total}', String(plan.after))}
            {plan.after !== plan.before && ` ${(plan.after > plan.before ? s.longer : s.shorter).replace('{n}', String(Math.abs(plan.after - plan.before)))}`}
          </>
        )}
      </p>
    </ToolWindow>
  );
};

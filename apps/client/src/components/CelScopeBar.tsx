import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, Layers2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import type { CelScope } from '../engine/celScope';
import { AtelierSwitch } from './AtelierSwitch';
import { KeyframeCurveEditor } from './KeyframeCurveEditor';
import { celScopeStore, useCelScopeStore } from './workspace/celScopeStore';

interface Props {
  /** Null: the cel on screen is not one of the picked ones, so an edit changes only that one */
  scope: CelScope | null;
  /** A transform or a filter window is open: it can differ from the first cel to the last */
  canRamp: boolean;
  /** Another bar (transform, touch selection) is at the top of the canvas: this one goes under it */
  belowBar: boolean;
  onSplitRepeats: (entryIds: string[]) => void;
}

/** 多格一起修改: says how many cels the next edit changes, with the switch to change just this one */
export const CelScopeBar: React.FC<Props> = ({ scope, canRamp, belowBar, onSplitRepeats }) => {
  const { t } = useI18n();
  const { off, ramp, end, easing, bezier } = useCelScopeStore();
  const [open, setOpen] = useState(false);
  const c = t.celScope;
  const root = useRef<HTMLDivElement>(null);
  // A tool opened over the canvas: the notes make room for it
  useEffect(() => setOpen(false), [belowBar, canRamp]);
  const [top, setTop] = useState(8);
  useLayoutEffect(() => {
    const area = root.current?.parentElement;
    if (!belowBar || !area) return setTop(8);
    // The other bar is loaded on demand and wraps to more rows on a narrow canvas
    let watched: Element | null = null;
    const place = () => {
      const bar = area.querySelector('[data-transform-overlay], [data-testid="touch-selection-bar"]');
      if (bar !== watched) {
        if (watched) size.unobserve(watched);
        watched = bar;
        if (bar) size.observe(bar);
      }
      setTop(bar ? Math.round(bar.getBoundingClientRect().bottom - area.getBoundingClientRect().top) + 6 : 8);
    };
    const size = new ResizeObserver(place);
    const added = new MutationObserver(place);
    added.observe(area, { childList: true, subtree: true });
    place();
    return () => { size.disconnect(); added.disconnect(); };
  }, [belowBar, !scope]);
  const place = 'atelier-popover atelier-menu-in pointer-events-auto absolute left-1/2 z-30 -translate-x-1/2 max-md:left-auto max-md:right-2 max-md:translate-x-0';
  if (!scope) {
    return (
      <div ref={root} style={{ top }} data-testid="cel-scope-hint" className={`${place} w-max max-w-[calc(100%-1rem)] max-md:max-w-[calc(100%-4.5rem)] rounded-full px-3 py-1.5 text-[11px] text-neutral-300`}>
        {c.onlyCurrent}
      </div>
    );
  }
  const count = new Set(scope.targets.map((target) => target.celId)).size;
  const reasons = c.reasons;
  const notes = scope.skipped.length + scope.repeats.length + scope.alsoShown.length;
  const names = (labels: string[]) => labels.slice(0, 8).join('、') + (labels.length > 8 ? '…' : '');
  const endButton = (which: 'first' | 'last', label: string) => (
    <button type="button" data-testid={`cel-scope-${which}`} aria-pressed={end === which} onClick={() => celScopeStore.setEnd(which)}
      className={`h-7 rounded-md px-2 text-[11px] font-medium transition ${end === which ? 'bg-indigo-600 text-white' : 'text-neutral-300 hover:bg-neutral-800'}`}>
      {label}
    </button>
  );
  return (
    <div ref={root} style={{ top }} data-testid="cel-scope-bar" role="group" aria-label={c.title} onPointerDown={(e) => e.stopPropagation()}
      className={`${place} w-max max-w-[calc(100%-1rem)] max-md:max-w-[calc(100%-4.5rem)] rounded-xl px-2.5 py-1.5`}>
      <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-[11px] text-neutral-100">
        <label className="flex cursor-pointer items-center gap-2" title={c.switchHint}>
          <Layers2 className="h-3.5 w-3.5 shrink-0 text-indigo-300" aria-hidden />
          <span className="whitespace-nowrap font-medium tabular-nums">{c.together.replace('{count}', String(count))}</span>
          <AtelierSwitch checked={!off} onChange={(on) => celScopeStore.setOff(!on)} label={c.together.replace("{count}", String(count))} testId="cel-scope-switch" />
        </label>
        {!off && canRamp && (
          <div className="flex flex-wrap items-center justify-center gap-1 border-l border-neutral-700 pl-2.5">
            <button type="button" data-testid="cel-scope-ramp" aria-pressed={ramp} title={c.rampHint} onClick={() => celScopeStore.setRamp(!ramp)}
              className={`h-7 whitespace-nowrap rounded-md px-2 font-medium transition ${ramp ? 'bg-indigo-600/30 text-indigo-100' : 'text-neutral-300 hover:bg-neutral-800'}`}>
              {c.ramp}
            </button>
            {ramp && (
              <>
                {endButton('first', c.first)}
                {endButton('last', c.last)}
                <div className="flex items-center pl-1" title={c.rampCurve}>
                  <KeyframeCurveEditor
                    mode="compact"
                    narrow
                    hidePresetSelect
                    testIdPrefix="cel-scope-ramp"
                    easing={easing}
                    bezier={bezier}
                    onChange={(next) => celScopeStore.setCurve(next)}
                  />
                </div>
              </>
            )}
          </div>
        )}
        {!off && notes > 0 && (
          <button type="button" data-testid="cel-scope-more" aria-expanded={open} onClick={() => setOpen((v) => !v)}
            className="flex h-7 items-center gap-0.5 rounded-md px-1.5 text-amber-200 transition hover:bg-neutral-800">
            {c.notes}<ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
          </button>
        )}
      </div>
      {!off && open && notes > 0 && (
        <ul data-testid="cel-scope-notes" className="mt-1.5 max-w-xs space-y-1.5 border-t border-neutral-800 pt-1.5 text-[11px] leading-snug text-neutral-300">
          {scope.skipped.length > 0 && (
            <li>{c.leftOut.replace('{count}', String(scope.skipped.length))
              .replace('{list}', names(scope.skipped.map(({ label, reason }) => `${label}（${reasons[reason]}）`)))}</li>
          )}
          {scope.repeats.length > 0 && (
            <li>
              {c.repeats.replace('{list}', names(scope.repeats.map((entry) => entry.label)))}
              <button type="button" data-testid="cel-scope-split" onClick={() => onSplitRepeats(scope.repeats.map((entry) => entry.id))}
                className="ml-1 rounded px-1 font-medium text-indigo-300 underline-offset-2 hover:underline">
                {c.split}
              </button>
            </li>
          )}
          {scope.alsoShown.length > 0 && <li>{c.alsoShown.replace('{list}', names(scope.alsoShown.map((entry) => entry.label)))}</li>}
        </ul>
      )}
    </div>
  );
};

import React from 'react';
import { ChevronLeft, ChevronRight, Copy, Minus, Plus, Trash2, X } from 'lucide-react';
import { MAX_HOLD } from '../../engine/AnimationEngine';
import { useI18n } from '../../context/I18nContext';

interface Props {
  count: number;
  tracks: number;
  /** Their length, or null when they differ */
  hold: number | null;
  /** Each this many frames longer (or shorter) than it is */
  onHoldBy?: (delta: number) => void;
  onShift?: (delta: number) => void;
  onCopy: () => void;
  onReverse?: () => void;
  onDelete?: () => void;
  onClear: () => void;
}

/** What can be done with several picked cels, below the tracks */
export const CelPickBar: React.FC<Props> = ({ count, tracks, hold, onHoldBy, onShift, onCopy, onReverse, onDelete, onClear }) => {
  const { t } = useI18n();
  const a = t.animation;
  const btn = 'flex h-6 min-w-6 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 text-neutral-300 hover:bg-white/10 hover:text-white disabled:opacity-40 [@media(pointer:coarse)]:h-7 [@media(pointer:coarse)]:min-w-8';
  return (
    <div role="toolbar" aria-label={a.pickedCels.replace('{count}', String(count))} data-testid="timeline-pick-bar" style={{ touchAction: 'pan-x' }}
      className="no-scrollbar flex h-8 shrink-0 items-center gap-1 overflow-x-auto border-t border-sky-500/40 bg-sky-950/40 px-2 max-sm:gap-0.5 max-sm:pr-1 text-[11px] text-neutral-300">
      <span className="shrink-0 font-bold text-sky-200" data-testid="timeline-pick-count">
        {(tracks > 1 ? a.pickedCelsTracks : a.pickedCels).replace('{count}', String(count)).replace('{tracks}', String(tracks))}
      </span>
      {onHoldBy && (
        <span className="flex shrink-0 items-center gap-0.5 pl-1">
          <span className="text-neutral-400">{a.celHoldFrames}</span>
          <button type="button" className={btn} data-testid="timeline-pick-hold-less" aria-label={`${a.celHoldFrames} -1`} disabled={hold === 1} onClick={() => onHoldBy(-1)}><Minus className="h-3 w-3" /></button>
          <span className="min-w-5 text-center font-mono font-bold text-white">{hold ?? '–'}</span>
          <button type="button" className={btn} data-testid="timeline-pick-hold-more" aria-label={`${a.celHoldFrames} +1`} disabled={hold === MAX_HOLD} onClick={() => onHoldBy(1)}><Plus className="h-3 w-3" /></button>
        </span>
      )}
      {onShift && (
        <span className="flex shrink-0 items-center gap-0.5 pl-1">
          <span className="text-neutral-400 max-sm:hidden">{a.shiftPicked}</span>
          <button type="button" className={btn} data-testid="timeline-pick-earlier" aria-label={a.shiftEarlier} title={a.shiftEarlier} onClick={() => onShift(-1)}><ChevronLeft className="h-3.5 w-3.5" /></button>
          <button type="button" className={btn} data-testid="timeline-pick-later" aria-label={a.shiftLater} title={a.shiftLater} onClick={() => onShift(1)}><ChevronRight className="h-3.5 w-3.5" /></button>
        </span>
      )}
      <button type="button" className={btn} data-testid="timeline-pick-copy" title={t.common.copy} aria-label={t.common.copy} onClick={onCopy}><Copy className="h-3.5 w-3.5" /><span className="max-sm:hidden">{t.common.copy}</span></button>
      {onReverse && count > 1 && <button type="button" className={btn} data-testid="timeline-pick-reverse" onClick={onReverse}>{t.celWorkflow.reverse}</button>}
      {onDelete && <button type="button" className={`${btn} hover:!text-rose-300`} data-testid="timeline-pick-delete" title={t.common.delete} aria-label={t.common.delete} onClick={onDelete}><Trash2 className="h-3.5 w-3.5" /><span className="max-sm:hidden">{t.common.delete}</span></button>}
      <button type="button" className={`${btn} ml-auto`} data-testid="timeline-pick-clear" aria-label={a.clearPick} title={a.clearPick} onClick={onClear}><X className="h-3.5 w-3.5" /></button>
    </div>
  );
};

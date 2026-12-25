import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { ROW_MAX, ROW_MIN, ROW_PRESETS } from '../../utils/timelineRows';

interface Props {
  x: number;
  y: number;
  name: string;
  /** null: this row cannot be folded (a video) */
  folded: boolean | null;
  onFold: () => void;
  onFoldAll: (on: boolean) => void;
  onUp?: () => void;
  onDown?: () => void;
  rowHeight: number;
  onRowHeight: (px: number) => void;
  onClose: () => void;
}

/** Menu of a name on the timeline: folding, its place among the tracks and the height of the tracks */
export const TrackMenu: React.FC<Props> = ({ x, y, name, folded, onFold, onFoldAll, onUp, onDown, rowHeight, onRowHeight, onClose }) => {
  const { t } = useI18n();
  const a = t.animation;
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (r) setAt({ left: Math.max(8, Math.min(window.innerWidth - r.width - 8, x)), top: Math.max(8, Math.min(window.innerHeight - r.height - 8, y)) });
  }, [x, y]);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) closeRef.current(); };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      closeRef.current();
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key, true);
    };
  }, []);
  const item = 'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-neutral-200 hover:bg-neutral-800 disabled:opacity-40 disabled:hover:bg-transparent';
  const icon = 'h-3.5 w-3.5 shrink-0 text-neutral-400';
  const row = (id: string, Icon: typeof ArrowUp, label: string, act?: () => void) => (
    <button type="button" role="menuitem" data-testid={`track-menu-${id}`} disabled={!act} className={item} onClick={() => { act?.(); onClose(); }}>
      <Icon className={icon} /><span className="flex-1 truncate">{label}</span>
    </button>
  );
  return (
    <div ref={ref} role="menu" aria-label={name} data-testid="track-menu" style={at} onContextMenu={(e) => e.preventDefault()}
      className="atelier-tl-row fixed z-50 w-52 rounded-xl border border-neutral-700/90 bg-neutral-900/95 p-1 shadow-2xl backdrop-blur">
      <div className="truncate px-2.5 pb-1 pt-1.5 text-[11px] font-bold text-neutral-400">{name}</div>
      {folded !== null && row('fold', folded ? ChevronDown : ChevronRight, folded ? a.unfoldTrack : a.foldTrack, onFold)}
      {row('fold-all', ChevronsDownUp, a.foldAllTracks, () => onFoldAll(true))}
      {row('unfold-all', ChevronsUpDown, a.unfoldAllTracks, () => onFoldAll(false))}
      <div className="my-1 h-px bg-neutral-800" />
      {row('up', ArrowUp, a.trackUp, onUp)}
      {row('down', ArrowDown, a.trackDown, onDown)}
      <div className="my-1 h-px bg-neutral-800" />
      <div className="px-2.5 py-1 text-xs text-neutral-300">
        <div className="mb-1 flex items-center justify-between gap-2">
          <span>{a.trackHeight}</span>
          <span className="flex gap-0.5">
            {([['small', a.sizeSmall], ['medium', a.sizeMedium], ['large', a.sizeLarge]] as const).map(([key, label]) => (
              <button key={key} type="button" data-testid={`track-menu-height-${key}`} aria-pressed={rowHeight === ROW_PRESETS[key]} onClick={() => onRowHeight(ROW_PRESETS[key])}
                className={`h-6 rounded-md px-2 text-[11px] ${rowHeight === ROW_PRESETS[key] ? 'bg-indigo-500/30 text-white' : 'text-neutral-400 hover:bg-white/10 hover:text-white'}`}>{label}</button>
            ))}
          </span>
        </div>
        <input type="range" min={ROW_MIN} max={ROW_MAX} value={rowHeight} aria-label={a.trackHeight} data-testid="track-menu-height"
          onChange={(e) => onRowHeight(Number(e.target.value))} className="h-1 w-full cursor-pointer accent-indigo-500" />
      </div>
    </div>
  );
};

import { pickable } from '../../utils/webApp';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Brush, Clock, Plus, Sliders, Star } from 'lucide-react';
import type { AtelierBrushPreset } from '@atelier/shared';
import { useI18n } from '../../context/I18nContext';
import { getBrushExperienceState, subscribeBrushExperience } from '../../engine/brushExperiencePrefs';
import { brushGroup, getBrushLibrary, subscribeBrushLibrary } from '../../services/brushLibrary';
import { brushDisplayName, brushGroupLabel } from '../../services/brushDisplayNames';
import { getBrushUsage, recentBrushes, subscribeBrushUsage } from '../../services/brushUsage';
import { BRUSH_FILE_ACCEPT, importBrushFile } from '../../services/brushFileImport';
import { resolveTheme } from '../../theme/themes';
import { BrushStroke } from '../BrushToolset';
import { OverlayPresence } from '../OverlayPresence';

const RECENT = '\u0000recent';
const FAVORITE = '\u0000favorite';
const MARGIN = 8;

export interface PickerBox { left: number; top: number; width: number; height: number; above: boolean }

/** Beside the button, on the side of it with more room, always inside the window */
export function placeBrushPicker(anchor: { left: number; right: number; top: number; bottom: number }, vw: number, vh: number): PickerBox {
  const width = Math.min(384, vw - MARGIN * 2);
  const roomAbove = anchor.top - MARGIN * 2;
  const roomBelow = vh - anchor.bottom - MARGIN * 2;
  const left = (x: number) => Math.round(Math.max(MARGIN, Math.min(vw - width - MARGIN, x)));
  // Lying phone: neither side has room for a list, so it goes beside the button instead
  if (Math.max(roomAbove, roomBelow) < 220) {
    const height = Math.min(520, vh - MARGIN * 2);
    const right = anchor.right + MARGIN;
    return { left: left(right + width <= vw - MARGIN ? right : anchor.left - MARGIN - width), top: Math.round((vh - height) / 2), width, height, above: false };
  }
  const above = roomAbove > roomBelow;
  const height = Math.round(Math.min(520, above ? roomAbove : roomBelow));
  return {
    left: left((anchor.left + anchor.right) / 2 - width / 2), width, height, above,
    top: Math.round(above ? anchor.top - MARGIN - height : anchor.bottom + MARGIN),
  };
}

export interface BrushPickerProps {
  /** The button it belongs to; null closes it */
  anchor: HTMLElement | null;
  selectedId: string | null;
  onPick: (preset: AtelierBrushPreset) => void;
  onOpenSettings: () => void;
  onClose: () => void;
}

/** 筆刷選單: brush groups on the left, brushes with their stroke on the right, over the canvas */
export function BrushPicker(props: BrushPickerProps) {
  const last = useRef(props.anchor);
  if (props.anchor) last.current = props.anchor;
  return createPortal(
    <OverlayPresence open={Boolean(props.anchor)} kind="popover">
      {last.current && <PickerWindow {...props} anchor={last.current} />}
    </OverlayPresence>, document.body);
}

function PickerWindow({ anchor, selectedId, onPick, onOpenSettings, onClose }: BrushPickerProps & { anchor: HTMLElement }) {
  const { t, themeId, customTheme } = useI18n();
  const labels = t.brushPreset;
  const isLight = resolveTheme(themeId, customTheme).base === 'light';
  const library = useSyncExternalStore(subscribeBrushLibrary, getBrushLibrary);
  const usage = useSyncExternalStore(subscribeBrushUsage, getBrushUsage);
  const favorites = useSyncExternalStore(subscribeBrushExperience, getBrushExperienceState).favoriteBrushIds;
  const recent = recentBrushes(library.brushes, usage);
  const starred = library.brushes.filter((brush) => favorites.includes(brush.id));
  const [chosen, setChosen] = useState<string>(() => {
    const selected = library.brushes.find((brush) => brush.id === selectedId);
    return selected ? brushGroup(selected) : recent.length ? RECENT : library.groups[0] ?? '';
  });
  const [box, setBox] = useState(() => placeBrushPicker(anchor.getBoundingClientRect(), window.innerWidth, window.innerHeight));
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);

  const groups = [
    ...(recent.length ? [{ id: RECENT, label: labels.recent, icon: Clock }] : []),
    ...(starred.length ? [{ id: FAVORITE, label: t.brushM5.tagFavorite, icon: Star }] : []),
    ...library.groups.map((id) => ({ id, label: brushGroupLabel(id, t), icon: Brush })),
  ];
  const group = groups.some((item) => item.id === chosen) ? chosen : groups[0]?.id ?? '';
  const brushes = group === RECENT ? recent : group === FAVORITE ? starred
    : library.brushes.filter((brush) => brushGroup(brush) === group);

  useEffect(() => {
    const place = () => setBox(placeBrushPicker(anchor.getBoundingClientRect(), window.innerWidth, window.innerHeight));
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      // The button itself closes it with its own click
      if (!root.current?.contains(target) && !anchor.contains(target)) onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('resize', place);
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [anchor, onClose]);

  // Opening a group shows the brush in use, wherever it is in the list
  useLayoutEffect(() => {
    if (!list.current) return;
    list.current.scrollTop = 0;
    list.current.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'center' });
  }, [group]);

  const importFile = async (picked: File) => {
    setImporting(true);
    setError('');
    try {
      const added = await importBrushFile(picked, group === RECENT || group === FAVORITE ? null : group || null, selectedId);
      setChosen(brushGroup(added[0]));
      onPick(added[0]);
    } catch {
      setError(labels.importError);
    } finally {
      setImporting(false);
    }
  };

  return (
    <div ref={root} role="dialog" aria-label={labels.groupsLabel} data-testid="brush-picker"
      onPointerDown={(e) => e.stopPropagation()}
      style={{ left: box.left, top: box.top, width: box.width, height: box.height, transformOrigin: box.above ? 'bottom' : 'top' }}
      className="atelier-popover pointer-events-auto fixed z-[70] flex flex-col overflow-hidden !rounded-2xl text-xs text-neutral-100 shadow-2xl">
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-neutral-700/60 pl-3 pr-1.5">
        <span className="min-w-0 flex-1 truncate text-sm font-semibold">{groups.find((item) => item.id === group)?.label}</span>
        <button type="button" data-testid="brush-picker-settings" onClick={onOpenSettings} title={t.studio.brushSettings}
          aria-label={t.studio.brushSettings} className="atelier-icon-btn h-9 w-9 shrink-0"><Sliders className="h-4 w-4" /></button>
        <button type="button" data-testid="brush-picker-import" disabled={importing} onClick={() => file.current?.click()}
          title={labels.importBrushes} aria-label={labels.importBrushes}
          className="atelier-icon-btn h-9 w-9 shrink-0 disabled:opacity-40"><Plus className={`h-5 w-5 ${importing ? 'animate-pulse' : ''}`} /></button>
        <input ref={file} type="file" hidden accept={pickable(BRUSH_FILE_ACCEPT)} onChange={(e) => {
          const picked = e.target.files?.[0];
          e.target.value = '';
          if (picked) void importFile(picked);
        }} />
      </div>
      {error && <p role="alert" className="shrink-0 bg-rose-500/15 px-3 py-1.5 text-rose-200">{error}</p>}
      <div className="flex min-h-0 flex-1">
        <div className="w-[36%] shrink-0 space-y-0.5 overflow-y-auto overscroll-contain border-r border-neutral-700/60 p-1.5">
          {groups.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" data-testid="brush-picker-group" aria-pressed={id === group} onClick={() => setChosen(id)}
              className={`flex min-h-10 w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left leading-tight ${
                id === group ? 'bg-indigo-600 text-white' : 'text-neutral-300 hover:bg-neutral-800'}`}>
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span className="line-clamp-2 min-w-0 break-words">{label}</span>
            </button>
          ))}
        </div>
        <div ref={list} className="min-w-0 flex-1 space-y-1 overflow-y-auto overscroll-contain p-1.5">
          {!brushes.length && <p className="px-2 py-4 text-neutral-400">{labels.emptyGroup}</p>}
          {brushes.map((brush) => (
            <button key={brush.id} type="button" data-testid="brush-picker-brush" aria-pressed={brush.id === selectedId}
              onClick={() => onPick(brush)}
              className={`flex w-full flex-col gap-0.5 rounded-lg px-2.5 py-1.5 text-left [&>canvas]:max-w-full ${
                brush.id === selectedId ? 'bg-indigo-600/45 ring-1 ring-indigo-400/70' : 'hover:bg-neutral-800/70'}`}
              style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 64px' }}>
              <span className="w-full truncate text-[11px] text-neutral-200">{brushDisplayName(brush, t)}</span>
              <BrushStroke brush={brush} isLight={isLight} />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

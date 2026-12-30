import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bookmark, Brush, ChevronDown, ChevronUp, PenLine, Sparkles, Stamp, Trash2, Upload } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { getUiScale } from '../../theme/uiScale';
import { useAnchoredPopover } from '../../utils/popoverPosition';
import { OverlayPresence } from '../OverlayPresence';
import type { SelectionStrokePosition } from '../../engine/selectionAdvanced';
import type { SavedSelection } from '../../engine/savedSelections';
import type { SelectionMode } from './ToolOptionsBar';

const STROKE_KEY = 'atelier_selection_stroke_prefs';

interface StrokePrefs { position: SelectionStrokePosition; width: number; color: string | null; smooth: number }

function loadPrefs(): StrokePrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(STROKE_KEY) || '{}') as Partial<StrokePrefs>;
    return {
      position: raw.position === 'inside' || raw.position === 'outside' ? raw.position : 'center',
      width: Number.isFinite(raw.width) ? Math.max(1, Math.min(200, Number(raw.width))) : 4,
      color: typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color) ? raw.color : null,
      smooth: Number.isFinite(raw.smooth) ? Math.max(1, Math.min(32, Number(raw.smooth))) : 4,
    };
  } catch {
    return { position: 'center', width: 4, color: null, smooth: 4 };
  }
}

const OP_SHAPES: Record<SelectionMode, string> = {
  replace: 'M2 2h9v9h-9z',
  add: 'M2 2h9v3h3v9h-9v-3h-3z',
  subtract: 'M2 2h9v3h-6v6h-3z',
  intersect: 'M5 5h6v6h-6z',
};
/** Two squares; the filled part is what stays selected */
const SelectionOpIcon: React.FC<{ op: SelectionMode }> = ({ op }) => (
  <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" aria-hidden>
    <path d={OP_SHAPES[op]} fill="currentColor" stroke="none" opacity=".75" />
    <path d={op === 'replace' ? 'M2 2h9v9h-9z' : 'M2 2h9v9h-9zM5 5h9v9h-9z'} />
  </svg>
);

/**
 * 選區進階 (in the selection actions): 描邊 inside / centre / outside with width and colour, 平滑
 * with a radius, and the project's saved selections (專案選區) to load back in any of the four ways.
 */
export const SelectionAdvancedPopover: React.FC<{
  /** Without one, only the saved selections are offered */
  hasSelection: boolean;
  brushColor: string;
  slots: SavedSelection[];
  onStroke: (opts: { position: SelectionStrokePosition; width: number; color: string }) => void;
  onSmooth: (radius: number) => void;
  onSaveSlot: (name: string) => Promise<boolean>;
  onLoadSlot: (id: string, mode: SelectionMode) => void;
  onRenameSlot: (id: string, name: string) => void;
  onMoveSlot: (id: string, by: -1 | 1) => void;
  onDeleteSlot: (id: string) => void;
  onMakeBrushTip?: () => void;
  onMakeColorStamp?: () => void;
  onMakeFoil?: () => void;
}> = ({ hasSelection, brushColor, slots, onStroke, onSmooth, onSaveSlot, onLoadSlot, onRenameSlot, onMoveSlot, onDeleteSlot, onMakeBrushTip, onMakeColorStamp, onMakeFoil }) => {
  const { t } = useI18n();
  const tr = t.selectionPlus;
  const [open, setOpen] = useState(false);
  const [prefs, setPrefs] = useState<StrokePrefs>(loadPrefs);
  const [slotName, setSlotName] = useState('');
  const [loadMode, setLoadMode] = useState<SelectionMode>('replace');
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const finishRename = () => {
    if (renaming?.name.trim()) onRenameSlot(renaming.id, renaming.name);
    setRenaming(null);
  };
  let n = slots.length + 1;
  while (slots.some((s) => s.name === `${tr.slotDefaultName} ${n}`)) n++;
  const nextName = `${tr.slotDefaultName} ${n}`;
  const loadModes: Array<{ id: SelectionMode; label: string }> = [
    { id: 'replace', label: t.toolOptions.selectionNew },
    { id: 'add', label: t.toolOptions.selectionAdd },
    { id: 'subtract', label: t.toolOptions.selectionSubtract },
    { id: 'intersect', label: t.toolOptions.selectionIntersect },
  ];
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const pos = useAnchoredPopover(open, btnRef, popRef, { align: 'right', gap: 6, margin: 8, fallbackWidth: Math.round(272 * getUiScale()) });
  const color = prefs.color ?? (/^#[0-9a-f]{6}$/i.test(brushColor) ? brushColor : '#000000');

  useEffect(() => {
    try { localStorage.setItem(STROKE_KEY, JSON.stringify(prefs)); } catch { /* private mode */ }
  }, [prefs]);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!btnRef.current?.contains(target) && !popRef.current?.contains(target)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);

  const positions: Array<{ id: SelectionStrokePosition; label: string }> = [
    { id: 'inside', label: tr.inside },
    { id: 'center', label: tr.center },
    { id: 'outside', label: tr.outside },
  ];

  return (
    <>
      <button ref={btnRef} type="button" data-testid="selection-advanced" aria-expanded={open} onClick={() => setOpen((v) => !v)}
        title={hasSelection ? tr.title : tr.slots} className="flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-1 text-[11px] text-indigo-100 hover:bg-indigo-800/50 aria-expanded:bg-indigo-700/60">
        {hasSelection ? <><Sparkles className="h-3.5 w-3.5" />{tr.button}</> : <><Bookmark className="h-3.5 w-3.5" />{tr.slots}</>}
      </button>
      {typeof document !== 'undefined' && createPortal(
        <OverlayPresence open={open} kind="popover">
          <div data-popover-portal="true" ref={pos.setPopoverEl} role="dialog" aria-label={hasSelection ? tr.title : tr.slots} data-selection-advanced
            style={{ left: pos.left, top: pos.top, maxHeight: pos.maxHeight }}
            className="atelier-popover fixed z-[95] w-[17rem] max-w-[calc(100vw-16px)] overflow-y-auto p-3 text-xs">
            {hasSelection && (
              <>
                {/* 描邊 */}
                <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-bold text-neutral-200"><PenLine className="h-3.5 w-3.5" />{tr.stroke}</div>
                <div role="radiogroup" aria-label={tr.strokePosition} className="mb-2 flex rounded-lg border border-neutral-700 bg-neutral-950/60 p-0.5">
                  {positions.map((p) => (
                    <button key={p.id} type="button" role="radio" aria-checked={prefs.position === p.id}
                      onClick={() => setPrefs((s) => ({ ...s, position: p.id }))}
                      className={`min-w-0 flex-1 truncate rounded-md px-1.5 py-1 text-[11px] font-medium transition ${prefs.position === p.id ? 'bg-indigo-600 text-white shadow' : 'text-neutral-300 hover:bg-neutral-800'}`}>
                      {p.label}
                    </button>
                  ))}
                </div>
                <div className="mb-2 flex items-center gap-2">
                  <label className="flex min-w-0 flex-1 items-center gap-1.5 text-neutral-300">
                    <span className="shrink-0">{tr.width}</span>
                    <input type="range" min={1} max={64} value={Math.min(64, prefs.width)} aria-label={tr.width}
                      onChange={(e) => setPrefs((s) => ({ ...s, width: Number(e.target.value) }))} className="min-w-0 flex-1" />
                    <input type="number" min={1} max={200} value={prefs.width} aria-label={`${tr.width} (px)`}
                      onChange={(e) => { const n = Number(e.target.value); if (Number.isFinite(n)) setPrefs((s) => ({ ...s, width: Math.max(1, Math.min(200, Math.round(n))) })); }}
                      className="atelier-field h-6 w-12 px-1 text-right" />
                  </label>
                  <input type="color" value={color} aria-label={tr.color} title={tr.color} data-testid="selection-stroke-color"
                    onChange={(e) => setPrefs((s) => ({ ...s, color: e.target.value }))}
                    className="h-6 w-8 shrink-0 cursor-pointer rounded border border-neutral-600 bg-transparent" />
                </div>
                <button type="button" data-testid="selection-stroke-apply" onClick={() => onStroke({ position: prefs.position, width: prefs.width, color })}
                  className="atelier-btn atelier-btn--primary mb-3 w-full justify-center">{tr.applyStroke}</button>

                {/* 平滑 */}
                <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-bold text-neutral-200"><Sparkles className="h-3.5 w-3.5" />{tr.smooth}</div>
                <div className="mb-3 flex items-center gap-2">
                  <input type="range" min={1} max={32} value={prefs.smooth} aria-label={tr.smoothRadius}
                    onChange={(e) => setPrefs((s) => ({ ...s, smooth: Number(e.target.value) }))} className="min-w-0 flex-1" />
                  <span className="w-10 shrink-0 text-right tabular-nums text-neutral-400">{prefs.smooth} px</span>
                  <button type="button" data-testid="selection-smooth-apply" onClick={() => onSmooth(prefs.smooth)} className="atelier-btn shrink-0">{tr.applySmooth}</button>
                </div>

                {onMakeFoil && (
                  <button type="button" data-testid="selection-make-foil" title={t.layers.effects.foilFromSelectionHint}
                    onClick={() => { setOpen(false); onMakeFoil(); }}
                    className="atelier-btn mb-1.5 w-full justify-center"><Sparkles className="h-3.5 w-3.5 text-amber-300" />{t.layers.effects.foilFromSelection}</button>
                )}
                {onMakeBrushTip && (
                  <div className="mb-3 flex gap-1.5">
                    <button type="button" data-testid="selection-make-brush-tip" title={tr.brushTipHint}
                      onClick={() => { setOpen(false); onMakeBrushTip(); }}
                      className="atelier-btn min-w-0 flex-1 justify-center"><Brush className="h-3.5 w-3.5" />{tr.brushTip}</button>
                    {onMakeColorStamp && (
                      <button type="button" data-testid="selection-make-color-stamp" title={tr.colorStampHint}
                        onClick={() => { setOpen(false); onMakeColorStamp(); }}
                        className="atelier-btn min-w-0 flex-1 justify-center"><Stamp className="h-3.5 w-3.5" />{tr.colorStamp}</button>
                    )}
                  </div>
                )}

              </>
            )}

            {/* 專案選區 */}
            <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-bold text-neutral-200" title={tr.slotsHint}><Bookmark className="h-3.5 w-3.5" />{tr.slots}</div>
            {hasSelection && <form className="mb-2 flex gap-1.5" onSubmit={(e) => { e.preventDefault(); void onSaveSlot(slotName || nextName).then((saved) => { if (saved) setSlotName(''); }); }}>
              <input value={slotName} onChange={(e) => setSlotName(e.target.value)} maxLength={40} placeholder={nextName}
                aria-label={tr.slotName} className="atelier-field h-7 min-w-0 flex-1 px-2" />
              <button type="submit" data-testid="selection-slot-save" className="atelier-btn shrink-0">{tr.saveSlot}</button>
            </form>}
            {slots.length === 0 ? (
              <p className="text-[11px] text-neutral-500">{tr.slotEmpty}</p>
            ) : (
              <>
                <div role="radiogroup" aria-label={tr.loadAs} className="mb-1.5 flex items-center gap-1 text-[11px] text-neutral-400">
                  <span className="min-w-0 flex-1 truncate">{tr.loadAs}</span>
                  {loadModes.map(({ id, label }) => (
                    <button key={id} type="button" role="radio" aria-checked={loadMode === id} aria-label={label} title={label} data-testid={`selection-load-${id}`}
                      onClick={() => setLoadMode(id)}
                      className={`grid h-7 w-7 place-items-center rounded-md transition ${loadMode === id ? 'bg-indigo-600 text-white shadow' : 'text-neutral-300 hover:bg-neutral-800'}`}>
                      <SelectionOpIcon op={id} />
                    </button>
                  ))}
                </div>
                <ul className="space-y-1" data-selection-slots>
                  {slots.map((s, i) => (
                    <li key={s.id} className="flex items-center rounded-md bg-neutral-900/60 py-0.5 pl-2 pr-0.5">
                      {renaming?.id === s.id ? (
                        <input autoFocus value={renaming.name} maxLength={40} aria-label={tr.slotName} className="atelier-field h-6 min-w-0 flex-1 px-1"
                          onFocus={(e) => e.target.select()} onChange={(e) => setRenaming({ id: s.id, name: e.target.value })}
                          onBlur={finishRename}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === 'Enter' && !e.nativeEvent.isComposing) finishRename();
                            if (e.key === 'Escape') setRenaming(null);
                          }} />
                      ) : (
                        <button type="button" onClick={() => setRenaming({ id: s.id, name: s.name })} title={`${s.name}（${tr.renameSlot}）`}
                          className="min-w-0 flex-1 truncate py-1 text-left hover:text-white">{s.name}</button>
                      )}
                      <button type="button" disabled={i === 0} onClick={() => onMoveSlot(s.id, -1)} title={tr.moveSlotUp} aria-label={`${tr.moveSlotUp}: ${s.name}`} className="atelier-icon-btn h-7 w-7 disabled:opacity-30"><ChevronUp className="h-3.5 w-3.5" /></button>
                      <button type="button" disabled={i === slots.length - 1} onClick={() => onMoveSlot(s.id, 1)} title={tr.moveSlotDown} aria-label={`${tr.moveSlotDown}: ${s.name}`} className="atelier-icon-btn h-7 w-7 disabled:opacity-30"><ChevronDown className="h-3.5 w-3.5" /></button>
                      <button type="button" onClick={() => onLoadSlot(s.id, loadMode)} title={tr.loadSlot} aria-label={`${tr.loadSlot}: ${s.name}`} className="atelier-icon-btn h-7 w-7"><Upload className="h-3.5 w-3.5" /></button>
                      <button type="button" onClick={() => onDeleteSlot(s.id)} title={tr.deleteSlot} aria-label={`${tr.deleteSlot}: ${s.name}`} className="atelier-icon-btn h-7 w-7 hover:!text-rose-300"><Trash2 className="h-3.5 w-3.5" /></button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </OverlayPresence>,
        document.body,
      )}
    </>
  );
};

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bookmark, Brush, PenLine, Sparkles, Stamp, Trash2, Upload } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { getUiScale } from '../../theme/uiScale';
import { useAnchoredPopover } from '../../utils/popoverPosition';
import { OverlayPresence } from '../OverlayPresence';
import type { SelectionStrokePosition } from '../../engine/selectionAdvanced';
import type { SelectionSlot } from '../../utils/selectionSlots';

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

/**
 * 選區進階 (in the selection actions): 描邊 inside / centre / outside with width and colour, 平滑
 * with a radius, and the per-canvas 選區暫存槽 to save and load frequent selections.
 */
export const SelectionAdvancedPopover: React.FC<{
  brushColor: string;
  slots: SelectionSlot[];
  onStroke: (opts: { position: SelectionStrokePosition; width: number; color: string }) => void;
  onSmooth: (radius: number) => void;
  onSaveSlot: (name: string) => void;
  onLoadSlot: (id: string) => void;
  onDeleteSlot: (id: string) => void;
  onMakeBrushTip?: () => void;
  onMakeColorStamp?: () => void;
}> = ({ brushColor, slots, onStroke, onSmooth, onSaveSlot, onLoadSlot, onDeleteSlot, onMakeBrushTip, onMakeColorStamp }) => {
  const { t } = useI18n();
  const tr = t.selectionPlus;
  const [open, setOpen] = useState(false);
  const [prefs, setPrefs] = useState<StrokePrefs>(loadPrefs);
  const [slotName, setSlotName] = useState('');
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
        title={tr.title} className="flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-1 text-[11px] text-indigo-100 hover:bg-indigo-800/50 aria-expanded:bg-indigo-700/60">
        <Sparkles className="h-3.5 w-3.5" />{tr.button}
      </button>
      {typeof document !== 'undefined' && createPortal(
        <OverlayPresence open={open} kind="popover">
          <div ref={pos.setPopoverEl} role="dialog" aria-label={tr.title} data-selection-advanced
            style={{ left: pos.left, top: pos.top, maxHeight: pos.maxHeight }}
            className="atelier-popover fixed z-[95] w-[17rem] max-w-[calc(100vw-16px)] overflow-y-auto p-3 text-xs">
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

            {/* 選區暫存槽 */}
            <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-bold text-neutral-200"><Bookmark className="h-3.5 w-3.5" />{tr.slots}</div>
            <form className="mb-2 flex gap-1.5" onSubmit={(e) => { e.preventDefault(); onSaveSlot(slotName || `${tr.slotDefaultName} ${slots.length + 1}`); setSlotName(''); }}>
              <input value={slotName} onChange={(e) => setSlotName(e.target.value)} maxLength={40} placeholder={`${tr.slotDefaultName} ${slots.length + 1}`}
                aria-label={tr.slotName} className="atelier-field h-7 min-w-0 flex-1 px-2" />
              <button type="submit" data-testid="selection-slot-save" className="atelier-btn shrink-0">{tr.saveSlot}</button>
            </form>
            {slots.length === 0 ? (
              <p className="text-[11px] text-neutral-500">{tr.slotEmpty}</p>
            ) : (
              <ul className="space-y-1" data-selection-slots>
                {slots.map((s) => (
                  <li key={s.id} className="flex items-center gap-1 rounded-md bg-neutral-900/60 py-0.5 pl-2 pr-0.5">
                    <span className="min-w-0 flex-1 truncate" title={s.name}>{s.name}</span>
                    <button type="button" onClick={() => onLoadSlot(s.id)} title={tr.loadSlot} aria-label={`${tr.loadSlot}: ${s.name}`} className="atelier-icon-btn h-6 w-6"><Upload className="h-3.5 w-3.5" /></button>
                    <button type="button" onClick={() => onDeleteSlot(s.id)} title={tr.deleteSlot} aria-label={`${tr.deleteSlot}: ${s.name}`} className="atelier-icon-btn h-6 w-6 hover:!text-rose-300"><Trash2 className="h-3.5 w-3.5" /></button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </OverlayPresence>,
        document.body,
      )}
    </>
  );
};

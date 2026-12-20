import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Plus, Type, X } from 'lucide-react';
import type { LayerTextMeta } from '@atelier/shared';
import { useI18n } from '../context/I18nContext';
import { useAnchoredPopover } from '../utils/popoverPosition';
import { OverlayPresence } from './OverlayPresence';
import { textToolButton } from './TextStylePopover';
import {
  BUILT_IN_TEXT_STYLES,
  TEXT_STYLE_MAX_SAVED,
  deleteTextStyle,
  getSavedTextStyles,
  saveTextStyle,
  subscribeSavedTextStyles,
  textStylePatch,
  type TextStylePreset,
} from '../engine/textStylePresets';

/** 文字樣式預設: the text editor's style menu (built-ins + the viewer's saved styles) */
export function TextStylePresetsMenu({ meta, onPatch }: { meta: LayerTextMeta; onPatch: (patch: Partial<LayerTextMeta>) => void }) {
  const { t: { textPlus: tp } } = useI18n();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const pos = useAnchoredPopover(open, button, panel, { align: 'left', fallbackWidth: 224 });
  const saved = useSyncExternalStore(subscribeSavedTextStyles, getSavedTextStyles, getSavedTextStyles);
  const builtInName = (preset: TextStylePreset) => preset.builtIn
    ? ({ dialogue: tp.styleDialogue, narration: tp.styleNarration, title: tp.styleTitle, sfx: tp.styleSfx })[preset.builtIn]
    : preset.name;

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (button.current?.contains(target) || panel.current?.contains(target)) return;
      setOpen(false);
    };
    window.addEventListener('pointerdown', outside, true);
    return () => window.removeEventListener('pointerdown', outside, true);
  }, [open]);

  const apply = (preset: TextStylePreset) => onPatch(textStylePatch(preset));
  const row = (preset: TextStylePreset, removable: boolean) => (
    <div key={preset.id} className="flex items-center gap-1">
      <button type="button" data-testid="text-style-preset" data-style-id={preset.id} onClick={() => apply(preset)}
        className="flex min-w-0 flex-1 items-center gap-2 rounded px-1.5 py-1 text-left hover:bg-neutral-800">
        <span aria-hidden className="shrink-0 rounded px-1 text-[13px] leading-none"
          style={{
            fontFamily: preset.style.fontFamily, fontWeight: preset.style.bold ? 700 : 400, fontStyle: preset.style.italic ? 'italic' : undefined,
            color: preset.style.color ?? '#ffffff',
            WebkitTextStroke: preset.style.strokeWidth ? `1px ${preset.style.strokeColor ?? '#000000'}` : undefined,
            background: (preset.style.color ?? '').toUpperCase() === '#FFFFFF' ? '#4b5563' : '#e5e7eb',
          }}>Aa</span>
        <span className="truncate">{builtInName(preset)}</span>
        <span className="ml-auto shrink-0 text-[10px] text-neutral-500">{preset.style.fontSize ? `${preset.style.fontSize}px` : ''}</span>
      </button>
      {removable && (
        <button type="button" aria-label={tp.styleDelete} title={tp.styleDelete} data-testid="text-style-delete"
          onClick={() => deleteTextStyle(preset.id)} className="grid h-6 w-6 shrink-0 place-items-center rounded text-neutral-500 hover:bg-red-900/50 hover:text-white">
          <X size={12} />
        </button>
      )}
    </div>
  );

  return (
    <>
      <button ref={button} type="button" data-testid="text-editor-styles" aria-label={tp.styles} title={`${tp.styles}\n${tp.styleHint}`}
        aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)} className={textToolButton}><Type size={15} /></button>
      {createPortal(
        <OverlayPresence open={open} kind="popover">
          <div ref={(el) => { panel.current = el; pos.setPopoverEl(el); }} data-text-editor-popover role="dialog" aria-label={tp.styles} inert={!open}
            className="atelier-popover fixed z-[93] grid w-56 max-w-[calc(100dvw-16px)] gap-1 overflow-y-auto p-2 text-xs"
            style={{ left: pos.left, top: pos.top, maxHeight: pos.maxHeight }}>
            <div className="text-[10px] font-bold text-neutral-500" title={tp.styleHint}>{tp.styles}</div>
            {BUILT_IN_TEXT_STYLES.map((preset) => row(preset, false))}
            {saved.length > 0 && <div className="mt-1 text-[10px] font-bold text-neutral-500">{tp.styleSaved}</div>}
            {saved.map((preset) => row(preset, true))}
            <form className="mt-1 flex items-center gap-1" onSubmit={(event) => {
              event.preventDefault();
              if (saveTextStyle(name, meta)) setName('');
            }}>
              <input value={name} maxLength={24} placeholder={tp.styleNamePlaceholder} aria-label={tp.styleNamePlaceholder} data-testid="text-style-name"
                onChange={(event) => setName(event.target.value)}
                className="min-w-0 flex-1 rounded border border-neutral-700 bg-neutral-900 px-1.5 py-1 text-[11px] text-white" />
              <button type="submit" disabled={saved.length >= TEXT_STYLE_MAX_SAVED} aria-label={tp.styleSave} title={tp.styleSave} data-testid="text-style-save"
                className="grid h-7 w-7 shrink-0 place-items-center rounded bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-40"><Plus size={14} /></button>
            </form>
          </div>
        </OverlayPresence>,
        document.body,
      )}
    </>
  );
}

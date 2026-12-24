import React from 'react';
import { Pin, X } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { useColorWheelLayout } from '../../engine/color/colorWheelLayout';
import { grayscaleFilterStyle } from '../../engine/color/grayscaleView';
import { colorHistoryStore, useColorHistoryState, type SwatchChange } from '../../services/colorHistoryStore';
import { normalizeHexColor } from '../../utils/colorPaletteIO';
import { setColorSlot, slotColor, useColorSlot, type ColorPanelProps } from './activeColorSlot';

/** Swatches keep their size: a wider panel shows more of them in a row */
export const SWATCH_GRID_STYLE: React.CSSProperties = { gridTemplateColumns: 'repeat(auto-fill, minmax(1.625rem, 1fr))' };

/** The 黑白色環 setting greys out every colour panel, not only the wheel */
export function useGrayWheelStyle(): React.CSSProperties | undefined {
  const { grayscale } = useColorWheelLayout();
  return grayscale ? { filter: grayscaleFilterStyle(true) } : undefined;
}

export const Swatch: React.FC<{
  hex: string;
  label?: string;
  selected: boolean;
  onPick: () => void;
  onRemove?: () => void;
  removeLabel?: string;
  removeTestId?: string;
  /** data-* attributes for the button */
  data: Record<`data-${string}`, string>;
}> = ({ hex, label = hex, selected, onPick, onRemove, removeLabel, removeTestId, data }) => (
  <div className="group relative">
    <button type="button" {...data} style={{ backgroundColor: hex }} title={label} aria-label={label} aria-pressed={selected}
      onClick={onPick}
      onContextMenu={onRemove && ((event) => { event.preventDefault(); onRemove(); })}
      className={`block aspect-square w-full rounded-md border transition hover:scale-105 active:scale-95 ${selected ? 'border-indigo-400 ring-1 ring-indigo-400' : 'border-neutral-600'}`} />
    {onRemove && (
      <button type="button" onClick={onRemove} data-testid={removeTestId} title={removeLabel} aria-label={`${removeLabel} ${label}`}
        className="pointer-events-none absolute -right-1 -top-1 rounded-full bg-neutral-900 p-0.5 text-white opacity-0 outline-offset-1 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100">
        <X className="h-3 w-3" />
      </button>
    )}
  </div>
);

/** Foreground / background: shows, and chooses, which of the two a swatch changes */
export const ColorSlotChips: React.FC<ColorPanelProps> = ({ brushProps, onUpdateBrushProps }) => {
  const { t } = useI18n();
  const slot = useColorSlot();
  const chip = (of: 'fg' | 'bg', label: string, className: string) => (
    <button type="button" data-color-slot={of} aria-pressed={slot === of} title={label} aria-label={label}
      onClick={() => { setColorSlot(of); onUpdateBrushProps({ isEraser: false }); }}
      style={{ backgroundColor: slotColor(brushProps, of) }}
      className={`absolute h-[1.125rem] w-[1.125rem] rounded border-2 ${className} ${slot === of ? 'z-10 border-indigo-400' : 'border-neutral-600'}`} />
  );
  return (
    <div className="relative h-7 w-7 shrink-0">
      {chip('bg', t.studio.backgroundColor, 'bottom-0 right-0')}
      {chip('fg', t.studio.foregroundColor, 'left-0 top-0')}
    </div>
  );
};

/** Keeps a colour in the palette in use */
export const PinColorButton: React.FC<{ color: string; onChange: (change: SwatchChange, desc: string) => void }> = ({ color, onChange }) => {
  const { t } = useI18n();
  const { pinnedSets, activeSetId } = useColorHistoryState();
  const hex = normalizeHexColor(color);
  const inUse = pinnedSets.find((set) => set.id === activeSetId) ?? pinnedSets[0];
  const label = t.studio.pinCurrentColor;
  const pin = () => {
    const before = colorHistoryStore.getState();
    if (colorHistoryStore.pinColorToActiveSet(color)) onChange({ kind: 'palettes', before, after: colorHistoryStore.getState() }, label);
  };
  return (
    <button type="button" data-testid="color-pin-current" onClick={pin} disabled={!hex || inUse.colors.some((swatch) => swatch.hex === hex)}
      title={label} aria-label={label} className="atelier-icon-btn h-7 w-7 shrink-0 disabled:opacity-40">
      <Pin className="h-3.5 w-3.5" />
    </button>
  );
};

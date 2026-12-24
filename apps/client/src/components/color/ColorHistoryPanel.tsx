import React from 'react';
import { Trash2 } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { colorHistoryStore, useColorHistoryState, type SwatchChange } from '../../services/colorHistoryStore';
import { normalizeHexColor } from '../../utils/colorPaletteIO';
import { useSlotColor, type ColorPanelProps } from './activeColorSlot';
import { GrayLockNote } from './GrayLockControls';
import { ColorSlotChips, PinColorButton, Swatch, SWATCH_GRID_STYLE, useGrayWheelStyle } from './SwatchGrid';

interface ColorHistoryPanelProps extends ColorPanelProps {
  onChange: (change: SwatchChange, desc: string) => void;
  /** Part of the colour sheet (touch layouts): its own title, no inner scrolling */
  inline?: boolean;
}

/** 顏色歷史: the colours used lately, newest first */
export const ColorHistoryPanel: React.FC<ColorHistoryPanelProps> = ({ brushProps, onUpdateBrushProps, onChange, inline = false }) => {
  const { t } = useI18n();
  const studio = t.studio;
  const { history } = useColorHistoryState();
  const { color, pickSwatch } = useSlotColor({ brushProps, onUpdateBrushProps });
  const current = normalizeHexColor(color);
  const gray = useGrayWheelStyle();

  const clear = () => {
    colorHistoryStore.clearHistory();
    onChange({ kind: 'history', colors: history }, studio.clearHistory);
  };

  return (
    <section aria-label={t.dock.panelNames.colorHistory} style={gray}
      className={`flex flex-col text-white ${inline ? 'gap-1' : 'h-full min-h-0'}`}>
      <div className={`flex flex-col gap-2 ${inline ? 'order-2' : 'min-h-0 flex-1 overflow-y-auto p-2'}`}>
        <GrayLockNote color={color} />
        {history.length ? (
          <div className="grid gap-1" style={SWATCH_GRID_STYLE} data-testid="color-history-list">
            {history.map((hex) => (
              // Picking leaves the order alone (the colour moves to the front once it is painted with)
              <Swatch key={hex} hex={hex} selected={hex === current} onPick={() => pickSwatch(hex, false)} data={{ 'data-color-swatch': hex }} />
            ))}
          </div>
        ) : <p className="py-2 text-center text-[11px] text-neutral-500">{studio.historyEmpty}</p>}
      </div>
      <div className={`flex shrink-0 items-center gap-1 ${inline ? 'order-1' : 'border-t border-neutral-800 px-2 py-1'}`}>
        {inline
          ? <h3 className="mr-auto text-[11px] font-medium text-neutral-200">{t.dock.panelNames.colorHistory}</h3>
          : <div className="mr-auto"><ColorSlotChips brushProps={brushProps} onUpdateBrushProps={onUpdateBrushProps} /></div>}
        <PinColorButton color={color} onChange={onChange} />
        <button type="button" data-testid="color-clear-history" onClick={clear}
          disabled={!history.length} title={studio.clearHistory} aria-label={studio.clearHistory} className="atelier-icon-btn h-7 w-7 disabled:opacity-40">
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
    </section>
  );
};

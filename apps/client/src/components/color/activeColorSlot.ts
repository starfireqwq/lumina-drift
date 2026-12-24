import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { BrushProperties } from '../../engine/BrushRenderer';
import { recordUsedColor } from '../../services/colorHistoryStore';
import { pickedColor } from './grayLock';

/**
 * Which colour every colour panel changes: the foreground (drawing) or the background one. The wheel,
 * the swatches, the colour history and the value-locked picker are separate panels, so they share it.
 */
export type ColorSlot = 'fg' | 'bg';

let slot: ColorSlot = 'fg';
const listeners = new Set<() => void>();

export const getColorSlot = (): ColorSlot => slot;
export function setColorSlot(next: ColorSlot): void {
  if (next === slot) return;
  slot = next;
  listeners.forEach((listener) => listener());
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export const useColorSlot = (): ColorSlot => useSyncExternalStore(subscribe, getColorSlot, getColorSlot);

type SlotColors = Pick<BrushProperties, 'color' | 'secondaryColor'>;

export const slotColor = (brush: SlotColors, of: ColorSlot): string =>
  (of === 'fg' ? brush.color || '#000000' : brush.secondaryColor || '#FFFFFF');

/** The brush settings that put `hex` into a slot. Picking a drawing colour also leaves the transparent colour. */
export const slotPatch = (of: ColorSlot, hex: string): Partial<BrushProperties> =>
  (of === 'fg' ? { color: hex, isEraser: false } : { secondaryColor: hex });

export const DEFAULT_COLORS: Partial<BrushProperties> = { color: '#000000', secondaryColor: '#FFFFFF', isEraser: false };
export const swappedColors = (brush: SlotColors): Partial<BrushProperties> =>
  ({ color: slotColor(brush, 'bg'), secondaryColor: slotColor(brush, 'fg'), isEraser: false });

export interface ColorPanelProps {
  brushProps: BrushProperties;
  onUpdateBrushProps: (props: Partial<BrushProperties>) => void;
}

/**
 * The colour in the chosen slot, and setters for it (`record` also puts the colour into the history):
 * `pick` as it is, `pickSwatch` for a ready-made colour, which 鎖定灰度 holds to the current grey
 */
export function useSlotColor({ brushProps, onUpdateBrushProps }: ColorPanelProps) {
  const active = useColorSlot();
  const pick = (hex: string, record = true) => {
    onUpdateBrushProps(slotPatch(active, hex));
    if (record) recordUsedColor(hex);
  };
  const color = slotColor(brushProps, active);
  const pickSwatch = (hex: string, record = true) => pick(pickedColor(hex, color), record);
  return { slot: active, color, pick, pickSwatch };
}

/** X swaps the two colours, D puts back black and white. For the workspace: the colour panel may be behind another tab. */
export function useColorKeys({ brushProps, onUpdateBrushProps }: ColorPanelProps): void {
  const latest = useRef({ brushProps, onUpdateBrushProps });
  latest.current = { brushProps, onUpdateBrushProps };
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;
      if (document.querySelector('[aria-modal="true"]')) return; // an open dialog owns the keyboard
      // Plain X / D only: Ctrl+D is deselect
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key !== 'x' && key !== 'd') return;
      e.preventDefault();
      latest.current.onUpdateBrushProps(key === 'x' ? swappedColors(latest.current.brushProps) : DEFAULT_COLORS);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);
}

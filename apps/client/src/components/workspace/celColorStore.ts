import { useSyncExternalStore } from 'react';
import type { PaintAreaState } from '@atelier/shared';

/** The cel on screen, cut into areas */
export interface CelColorLook {
  celId: string;
  width: number;
  height: number;
  labels: Uint16Array;
  /** Canvas px per entry of `labels`, and entries per row */
  step: number;
  across: number;
  colors: Array<number | null>;
  shades: number[];
  states: Array<PaintAreaState | null>;
}
export interface CelColorFocus { celId: string; x: number; y: number }

interface State {
  /** The animation folder being coloured; none: the window is closed */
  folderId: string | null;
  /** The palette entry a click gives; 0 = no colour */
  active: number | null;
  gap: number;
  /** Carry the colours to the cels picked on the timeline instead of everything after */
  pickedOnly: boolean;
  /** Which layer is the line art, by name, when a cel holds several */
  lineName: string | null;
  /** A layer outside the cels whose lines close areas too, such as the picture frame */
  borderId: string | null;
  look: CelColorLook | null;
  focus: CelColorFocus | null;
  /** An area was answered on this cel: the ones after it may now be matched better */
  stale: string | null;
  working: boolean;
}

const GAP_KEY = 'atelier_cel_color_gap_v1';
let state: State = {
  folderId: null, active: null, pickedOnly: false, lineName: null, borderId: null, look: null, focus: null, stale: null, working: false,
  gap: (() => { try { const n = Number(globalThis.localStorage?.getItem(GAP_KEY) ?? 3); return n >= 0 && n <= 20 ? n : 3; } catch { return 3; } })(),
};
const listeners = new Set<() => void>();
export const celColorStore = {
  get: () => state,
  subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
  set: (next: Partial<State>) => {
    state = { ...state, ...next };
    if (next.gap !== undefined) try { globalThis.localStorage?.setItem(GAP_KEY, String(next.gap)); } catch { /* kept for this session */ }
    listeners.forEach((l) => l());
  },
  close: () => { if (state.folderId) celColorStore.set({ folderId: null, look: null, focus: null, stale: null, lineName: null, borderId: null }); },
};
export const useCelColorStore = () => useSyncExternalStore(celColorStore.subscribe, celColorStore.get, celColorStore.get);

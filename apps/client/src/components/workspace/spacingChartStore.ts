import { useSyncExternalStore } from 'react';
import type { CelSpacing } from '@atelier/shared';

/** The spacing chart being edited; its window and the marks on the canvas show the same draft */
export interface OpenSpacingChart {
  folderId: string;
  firstId: string;
  secondId: string;
  draft: CelSpacing;
}

const SHOW_KEY = 'atelier_spacing_path_v1';
let state: { open: OpenSpacingChart | null; showPath: boolean } = {
  open: null,
  showPath: (() => { try { return globalThis.localStorage?.getItem(SHOW_KEY) !== '0'; } catch { return true; } })(),
};
const listeners = new Set<() => void>();
const set = (next: Partial<typeof state>) => {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
};

export const spacingChart = {
  get: () => state,
  subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
  open: (open: OpenSpacingChart) => set({ open }),
  close: () => { if (state.open) set({ open: null }); },
  edit: (patch: Partial<CelSpacing>) => { if (state.open) set({ open: { ...state.open, draft: { ...state.open.draft, ...patch } } }); },
  setShowPath: (showPath: boolean) => {
    try { globalThis.localStorage?.setItem(SHOW_KEY, showPath ? '1' : '0'); } catch { /* kept for this session */ }
    set({ showPath });
  },
};
export const useSpacingChart = () => useSyncExternalStore(spacingChart.subscribe, spacingChart.get, spacingChart.get);

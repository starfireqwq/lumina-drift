import { useSyncExternalStore } from 'react';
import type { KeyframeEasing } from '@atelier/shared';

export type RampEnd = 'first' | 'last';
interface CelScopeState {
  /** Cels picked on the timeline (one track) */
  picked: { folderId: string; ids: string[] } | null;
  /** The painter switched "change all of them" off for this pick */
  off: boolean;
  /** Different settings on the first and the last cel, spread over the ones between */
  ramp: boolean;
  /** Which of the two is being set */
  end: RampEnd;
  /** Easing curve for spreading values between the first and the last cel */
  easing: KeyframeEasing;
  bezier?: [number, number, number, number];
  /** Content cels drawn faintly while a transform is open: where it puts them */
  ghosts: ReadonlyMap<string, 'before' | 'after'> | null;
  /** Goes up when the pick was changed from outside the timeline (a repeat became its own drawing) */
  replaced: number;
}

let state: CelScopeState = { picked: null, off: false, ramp: false, end: 'last', easing: 'linear', bezier: undefined, ghosts: null, replaced: 0 };
const listeners = new Set<() => void>();
const set = (next: Partial<CelScopeState>) => {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
};

export const celScopeStore = {
  get: () => state,
  subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
  pick: (folderId: string | null, ids: readonly string[]) => {
    const picked = folderId && ids.length > 1 ? { folderId, ids: [...ids] } : null;
    const was = state.picked;
    if (!picked && !was) return;
    if (picked && was && picked.folderId === was.folderId && picked.ids.length === was.ids.length && picked.ids.every((id, i) => id === was.ids[i])) return;
    set(picked && was ? { picked } : { picked, off: false, ramp: false, end: 'last', easing: 'linear', bezier: undefined });
  },
  /** Entries that were swapped for new ones stay picked under their new ids */
  replace: (ids: ReadonlyMap<string, string>) => {
    if (state.picked) set({ picked: { ...state.picked, ids: state.picked.ids.map((id) => ids.get(id) ?? id) }, replaced: state.replaced + 1 });
  },
  setOff: (off: boolean) => set({ off }),
  setRamp: (ramp: boolean) => set({ ramp, end: 'last' }),
  setEnd: (end: RampEnd) => { if (state.end !== end) set({ end }); },
  setCurve: (next: { easing: KeyframeEasing; bezier?: [number, number, number, number] }) =>
    set({ easing: next.easing, bezier: next.bezier ? [...next.bezier] as [number, number, number, number] : undefined }),
  setGhosts: (ghosts: CelScopeState['ghosts']) => { if (state.ghosts !== ghosts) set({ ghosts }); },
};
export const useCelScopeStore = () => useSyncExternalStore(celScopeStore.subscribe, celScopeStore.get, celScopeStore.get);

import type { TweenMotionGuide } from '../../engine/inbetweenV2';
import { useSyncExternalStore } from 'react';
import type { TweenLoaded, TweenPicture, TweenResult } from '../../engine/inbetweenJob';

/** 自動產生中割, open on the key pair of the spacing chart (spacingChartStore) */
interface State {
  on: boolean;
  guideMode: boolean;
  addingGuide: boolean;
  guides: TweenMotionGuide[];
  history: TweenMotionGuide[][];
  /** The two keys as read, or null while reading */
  loaded: TweenLoaded | null;
  result: TweenResult | null;
  /** Something is being worked out for what is shown */
  finding: boolean;
  /** 0 = the first key, 1… = the in-betweens, the last = the second key */
  index: number;
  look: TweenPicture | null;
  playing: boolean;
  /** The first half of a pair: a place on the first key */
  start: { x: number; y: number } | null;
  gap: number | null;
  /** In-betweens with a drawing somebody made or changed by hand */
  hand: Array<{ id: string; label: string }>;
  redoHand: boolean;
  /** Which layer is the line art, by name, when a cel holds several */
  lineName: string | null;
  lineNames: string[];
}

const CLOSED: State = {
  guideMode: false, addingGuide: false, guides: [], history: [],
  on: false, loaded: null, result: null, finding: false, index: 1, look: null, playing: false, start: null, gap: null, hand: [], redoHand: false, lineName: null, lineNames: [],
};
let state = CLOSED;
const listeners = new Set<() => void>();
const put = (next: State) => { state = next; listeners.forEach((l) => l()); };
export const inbetweenStore = {
  get: () => state,
  subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
  set: (next: Partial<State>) => put({ ...state, ...next }),
  editGuides: (guides: TweenMotionGuide[]) => put({ ...state, guides, playing: false, addingGuide: false, start: null,
    history: [...state.history.slice(-39), state.guides] }),
  undoGuide: () => {
    if (state.history.length) put({ ...state, guides: state.history[state.history.length-1],
      history: state.history.slice(0,-1), playing: false, start: null, addingGuide: false });
  },
  open: () => put({ ...CLOSED, on: true }),
  close: () => { if (state.on) put(CLOSED); },
};
export const useInbetweenStore = () => useSyncExternalStore(inbetweenStore.subscribe, inbetweenStore.get, inbetweenStore.get);

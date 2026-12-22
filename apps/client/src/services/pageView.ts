import { useSyncExternalStore } from 'react';

export const EVENT_START_PAGES = 'atelier:start-pages';
export const dispatchStartPages = () => { window.dispatchEvent(new CustomEvent(EVENT_START_PAGES)); };

/** How this viewer looks at a multi-page work (their own choice, for every work) */
export interface PageView {
  /** The row of page pictures is open */
  strip: boolean;
  /** The facing page lies beside the current one */
  spread: boolean;
  /** The previous and next page shine through */
  trace: boolean;
}

const KEY = 'lumina_page_view_v1';
const read = (): PageView => {
  let saved: Partial<PageView> = {};
  try { saved = (JSON.parse(localStorage.getItem(KEY) || '{}') as Partial<PageView>) ?? {}; } catch { /* start from the defaults */ }
  return { strip: saved.strip !== false, spread: saved.spread === true, trace: saved.trace === true };
};
let state: PageView | null = null;
const listeners = new Set<() => void>();

export const pageView = {
  get: (): PageView => (state ??= read()),
  set(patch: Partial<PageView>) {
    state = { ...pageView.get(), ...patch };
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* storage full: this session still remembers */ }
    for (const fn of listeners) fn();
  },
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  },
};

export const usePageView = () => useSyncExternalStore(pageView.subscribe, pageView.get, pageView.get);

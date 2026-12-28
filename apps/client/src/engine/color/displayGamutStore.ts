import { useSyncExternalStore } from 'react';
import { detectDisplayP3Support } from './highColorDepth';

const key = 'atelier_display_p3_enabled_v1';
function preference() {
  try {
    const value = globalThis.localStorage?.getItem(key);
    return value !== 'false' && value !== '0';
  } catch { return true; }
}
const listeners = new Set<() => void>();
let snapshot = { supported: false, enabled: preference(), active: false };
let media: MediaQueryList | undefined;
export function getDisplayGamutSnapshot() {
  const supported = detectDisplayP3Support();
  const { enabled } = snapshot;
  if (supported !== snapshot.supported) snapshot = { supported, enabled, active: supported && enabled };
  return snapshot;
}
function notify() {
  getDisplayGamutSnapshot();
  listeners.forEach(listener => listener());
}
export function setDisplayP3Enabled(enabled: boolean) {
  try { globalThis.localStorage?.setItem(key, String(enabled)); } catch { /* session only */ }
  if (enabled === snapshot.enabled) return;
  snapshot = { ...snapshot, enabled, active: snapshot.supported && enabled };
  notify();
}
export function subscribeDisplayGamut(listener: () => void) {
  if (!listeners.size && typeof window !== 'undefined') {
    media = window.matchMedia?.('(color-gamut: p3)');
    media?.addEventListener?.('change', notify);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      media?.removeEventListener?.('change', notify);
      media = undefined;
    }
  };
}
export function useDisplayGamut() {
  return useSyncExternalStore(subscribeDisplayGamut, getDisplayGamutSnapshot, getDisplayGamutSnapshot);
}

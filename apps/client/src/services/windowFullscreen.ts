import { useSyncExternalStore } from 'react';

interface DesktopFullscreenBridge {
  getFullscreen?: () => Promise<boolean>;
  setFullscreen?: (next: boolean) => Promise<boolean>;
  toggleFullscreen?: () => Promise<boolean>;
  onFullscreenChange?: (callback: (isFullscreen: boolean) => void) => () => void;
}

let fullscreen = false;
const listeners = new Set<() => void>();

function getDesktopBridge(): DesktopFullscreenBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as Window & { atelierDesktop?: DesktopFullscreenBridge }).atelierDesktop;
}

function setLocalState(next: boolean): boolean {
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.windowFullscreen = next ? 'on' : 'off';
  }
  if (next !== fullscreen) {
    fullscreen = next;
    listeners.forEach((listener) => listener());
  }
  return next;
}

export function getWindowFullscreen(): boolean {
  return fullscreen;
}

export function subscribeWindowFullscreen(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useWindowFullscreen(): boolean {
  return useSyncExternalStore(subscribeWindowFullscreen, getWindowFullscreen, getWindowFullscreen);
}

function syncFromDocument(): boolean {
  return setLocalState(Boolean(document.fullscreenElement));
}

export async function setWindowFullscreen(next: boolean): Promise<boolean> {
  const desktop = getDesktopBridge();
  if (desktop?.setFullscreen) {
    return desktop.setFullscreen(next).then(setLocalState, getWindowFullscreen);
  }
  if (typeof document === 'undefined') return getWindowFullscreen();

  try {
    if (next) {
      await document.documentElement.requestFullscreen?.();
    } else {
      await document.exitFullscreen?.();
    }
  } catch {
    // The browser can deny fullscreen, including when user activation has expired.
  }
  return syncFromDocument();
}

export async function toggleWindowFullscreen(): Promise<boolean> {
  const desktop = getDesktopBridge();
  if (desktop?.toggleFullscreen) {
    return desktop.toggleFullscreen().then(setLocalState, getWindowFullscreen);
  }
  return setWindowFullscreen(!getWindowFullscreen());
}

export function initWindowFullscreen(): () => void {
  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.key === 'F11' || e.code === 'F11') && !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault();
      void toggleWindowFullscreen();
    }
  };

  const desktop = getDesktopBridge();
  if (desktop?.getFullscreen) {
    setLocalState(getWindowFullscreen());
    let awaitingInitialStatus = true;
    const unsubscribe = desktop.onFullscreenChange?.((next) => {
      awaitingInitialStatus = false;
      setLocalState(next);
    });
    void desktop.getFullscreen().then((next) => {
      if (awaitingInitialStatus) setLocalState(next);
    }, getWindowFullscreen);
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', onKeyDown, { capture: true });
    }
    return () => {
      awaitingInitialStatus = false;
      unsubscribe?.();
      if (typeof window !== 'undefined') {
        window.removeEventListener('keydown', onKeyDown, { capture: true });
      }
    };
  }

  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
  syncFromDocument();
  document.addEventListener('fullscreenchange', syncFromDocument);
  window.addEventListener('keydown', onKeyDown, { capture: true });
  return () => {
    document.removeEventListener('fullscreenchange', syncFromDocument);
    window.removeEventListener('keydown', onKeyDown, { capture: true });
  };
}

export function resetWindowFullscreenForTest(): void {
  listeners.clear();
  setLocalState(false);
}

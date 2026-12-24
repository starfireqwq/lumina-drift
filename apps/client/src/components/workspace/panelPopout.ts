import { createContext, useContext, useSyncExternalStore } from 'react';
import type { PanelId } from './dockStore';

/**
 * 獨立視窗: a panel pulled out of the app (desktop) or the browser tab (web) into its own OS window.
 * The window is a same-origin `about:blank` popup; the panel is portalled into it, so it keeps its
 * live React state (navigator preview, reference images, colour…) and needs no syncing. The dock layout
 * is untouched while a panel is out: closing the window (or dragging it back) shows it where it was.
 */
/** On the main window: the painter pressed something in a panel that has its own window */
export const POPOUT_PRESS_EVENT = 'atelier:popout-press';
export const POPOUT_PANELS: readonly PanelId[] = ['navigator', 'info', 'subView', 'mirrorView', 'color', 'swatches', 'colorHistory', 'valuePicker', 'history', 'layers', 'layerProps', 'reference3d', 'materials'];
export const canPopOutPanel = (id: PanelId) => POPOUT_PANELS.includes(id);
export const POPOUT_NAME_PREFIX = 'atelier-panel-';
export const popoutWindowName = (id: PanelId) => `${POPOUT_NAME_PREFIX}${id}`;
export const panelIdFromPopoutName = (name: string): PanelId | null => {
  if (!name.startsWith(POPOUT_NAME_PREFIX)) return null;
  const id = name.slice(POPOUT_NAME_PREFIX.length) as PanelId;
  return canPopOutPanel(id) ? id : null;
};

export interface PopoutBounds { x: number; y: number; w: number; h: number }
export interface ScreenArea { left: number; top: number; width: number; height: number }
/** Height of the window's own grip bar (drag it back into the app / dock button) */
export const POPOUT_HEADER_PX = 30;
export const POPOUT_MIN_W = 200;
export const POPOUT_MIN_H = 140;
const BOUNDS_KEY = 'atelier_popout_bounds';

/**
 * Where a new window opens: under the pointer that pulled it out (grip under the cursor), at the size
 * it had last time (else the panel's floating size), kept on the screen.
 */
export function popoutBoundsFor(
  size: { w: number; h: number },
  at: { screenX: number; screenY: number } | null,
  screen: ScreenArea,
  saved?: PopoutBounds | null,
): PopoutBounds {
  const w = Math.round(Math.max(POPOUT_MIN_W, Math.min(screen.width, saved?.w ?? size.w)));
  const h = Math.round(Math.max(POPOUT_MIN_H, Math.min(screen.height, saved?.h ?? size.h + POPOUT_HEADER_PX)));
  const x0 = at ? at.screenX - Math.min(80, w / 2) : saved?.x ?? screen.left + (screen.width - w) / 2;
  const y0 = at ? at.screenY - POPOUT_HEADER_PX / 2 : saved?.y ?? screen.top + (screen.height - h) / 3;
  const x = Math.round(Math.max(screen.left, Math.min(screen.left + screen.width - w, x0)));
  const y = Math.round(Math.max(screen.top, Math.min(screen.top + screen.height - h, y0)));
  return { x, y, w, h };
}

export const popoutFeatures = (b: PopoutBounds) => `popup=yes,width=${b.w},height=${b.h},left=${b.x},top=${b.y}`;

/** True when the pointer has left the page (a drag released there pulls the panel out) */
export const isOutsideViewport = (x: number, y: number, width: number, height: number, margin = 0) =>
  x < -margin || y < -margin || x > width + margin || y > height + margin;

/** Keys pressed in a panel window go on to the app's shortcuts, except while typing in a field */
export function shouldForwardPopoutKey(target: EventTarget | null): boolean {
  const el = target as Element | null;
  if (!el?.closest) return true;
  if (el.closest('textarea, select, [contenteditable]:not([contenteditable="false"])')) return false;
  const input = el.closest('input') as HTMLInputElement | null;
  return !input || ['range', 'checkbox', 'radio', 'button', 'color', 'submit', 'reset', 'file'].includes(input.type);
}

/* ------------------------------------------------------------------ screen ↔ app coordinates */

/** screenX − clientX of this page, learnt from real pointer events (exact, unlike outer/inner sizes) */
let clientOrigin: { x: number; y: number } | null = null;
export const learnClientOrigin = (ev: { screenX: number; screenY: number; clientX: number; clientY: number }) => {
  clientOrigin = { x: ev.screenX - ev.clientX, y: ev.screenY - ev.clientY };
};
export function screenToClient(
  screenX: number,
  screenY: number,
  win: Pick<Window, 'screenX' | 'screenY' | 'outerWidth' | 'innerWidth' | 'outerHeight' | 'innerHeight'> = window,
) {
  let origin = clientOrigin;
  if (!origin) {
    const border = Math.max(0, (win.outerWidth - win.innerWidth) / 2);
    origin = { x: win.screenX + border, y: win.screenY + Math.max(0, win.outerHeight - win.innerHeight - border) };
  }
  return { x: screenX - origin.x, y: screenY - origin.y };
}

/* ------------------------------------------------------------------ remembered sizes */

function readSavedBounds(): Partial<Record<PanelId, PopoutBounds>> {
  try {
    const raw = JSON.parse(localStorage.getItem(BOUNDS_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}
export const savedPopoutBounds = (id: PanelId): PopoutBounds | null => {
  const b = readSavedBounds()[id];
  return b && [b.x, b.y, b.w, b.h].every((n) => Number.isFinite(n)) ? b : null;
};
const saveBounds = (id: PanelId, win: Window) => {
  try {
    if (win.closed) return;
    const all = readSavedBounds();
    // Position of the window, size of its client area: that is what window.open() takes back
    // On Windows screenX is the visible frame edge, while window.open()'s left is the outer edge
    // including the invisible resize border, so saving screenX as-is moved the window 8 px left on
    // every reopen. Add that side border back (0 where the frame has none).
    const sideBorder = Math.max(0, Math.round((win.outerWidth - win.innerWidth) / 2));
    all[id] = { x: win.screenX + sideBorder, y: win.screenY, w: win.innerWidth, h: win.innerHeight };
    localStorage.setItem(BOUNDS_KEY, JSON.stringify(all));
  } catch {
    // storage full / window gone
  }
};

/* ------------------------------------------------------------------ windows to bring back next time */

/** Panels that were out when the app last closed (reopened where they were on the next start) */
export const OPEN_KEY = 'atelier_popout_open';
/** Set while the app page itself is going away: its windows close with it but stay on the list */
let appUnloading = false;
export function restorablePopouts(): PanelId[] {
  try {
    const raw = JSON.parse(localStorage.getItem(OPEN_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((id): id is PanelId => typeof id === 'string' && canPopOutPanel(id as PanelId)) : [];
  } catch {
    return [];
  }
}
const writeOpenList = (ids: PanelId[]) => {
  try {
    if (ids.length) localStorage.setItem(OPEN_KEY, JSON.stringify([...new Set(ids)]));
    else localStorage.removeItem(OPEN_KEY);
  } catch {
    // storage full
  }
};
const rememberOpen = (id: PanelId) => writeOpenList([...restorablePopouts().filter((x) => x !== id), id]);
const forgetOpen = (id: PanelId) => writeOpenList(restorablePopouts().filter((x) => x !== id));
/** The person chose not to bring them back (or they are not part of this workspace) */
export const forgetRestorablePopouts = (ids: readonly PanelId[]) => writeOpenList(restorablePopouts().filter((x) => !ids.includes(x)));

/* ------------------------------------------------------------------ the store */

export interface PopoutEntry {
  id: PanelId;
  win: Window;
  /** Node in the window's document the panel is portalled into */
  container: HTMLElement;
}

const entries = new Map<PanelId, PopoutEntry & { dispose: () => void }>();
let snapshot: readonly PopoutEntry[] = [];
const listeners = new Set<() => void>();
const emit = () => {
  snapshot = [...entries.values()].map(({ id, win, container }) => ({ id, win, container }));
  listeners.forEach((l) => l());
};
const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };
const getSnapshot = () => snapshot;

export const usePanelPopouts = () => useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
export const isPanelPoppedOut = (id: PanelId) => entries.has(id);
export const getPanelPopout = (id: PanelId) => entries.get(id) ?? null;

/** Copies the app's stylesheets into the window: linked sheets by absolute URL, inline ones as text */
function cloneStyles(from: Document, to: Document) {
  for (const sheet of Array.from(from.styleSheets)) {
    if (sheet.href) {
      const link = to.createElement('link');
      link.rel = 'stylesheet';
      link.href = sheet.href;
      to.head.appendChild(link);
      continue;
    }
    const style = to.createElement('style');
    try {
      style.textContent = Array.from(sheet.cssRules).map((r) => r.cssText).join('\n');
    } catch {
      style.textContent = (sheet.ownerNode as HTMLElement | null)?.textContent ?? '';
    }
    to.head.appendChild(style);
  }
}

/** Theme, motion, surface and interface-scale attributes follow the app while the window is open */
function mirrorRootAttributes(from: Document, to: Document): () => void {
  const sync = () => {
    const src = from.documentElement;
    const dst = to.documentElement;
    for (const attr of Array.from(dst.attributes)) if (!src.hasAttribute(attr.name)) dst.removeAttribute(attr.name);
    for (const attr of Array.from(src.attributes)) dst.setAttribute(attr.name, attr.value);
    to.body.className = from.body.className;
  };
  sync();
  if (typeof MutationObserver === 'undefined') return () => {};
  const observer = new MutationObserver(sync);
  observer.observe(from.documentElement, { attributes: true });
  observer.observe(from.body, { attributes: true, attributeFilter: ['class'] });
  return () => observer.disconnect();
}

function mountPopoutTitleBar(doc: Document, title: string): void {
  const desktop = (window as Window & { atelierDesktop?: { isElectron: boolean; platform: string } }).atelierDesktop;
  if (!desktop?.isElectron) return;
  const isMac = desktop.platform === 'darwin';
  const overlayLeft = 'env(titlebar-area-x, 0px)';
  // The overlay geometry is empty when Electron is using the diagnostic native frame.
  doc.body.style.setProperty('--atelier-popout-titlebar-height', isMac ? '28px' : 'min(28px, env(titlebar-area-height, 0px))');

  const bar = doc.createElement('div');
  bar.className = 'atelier-drag-region flex items-center overflow-hidden bg-neutral-950 text-[11px] text-neutral-300 select-none';
  bar.style.height = 'var(--atelier-popout-titlebar-height)';
  bar.style.paddingLeft = isMac ? '78px' : `calc(10px + ${overlayLeft})`;
  bar.style.paddingRight = isMac ? '10px' : `max(10px, calc(100vw - ${overlayLeft} - env(titlebar-area-width, calc(100vw - 140px))))`;
  bar.setAttribute('aria-hidden', 'true');
  const label = doc.createElement('span');
  label.className = 'min-w-0 truncate';
  label.textContent = title;
  bar.appendChild(label);
  doc.body.appendChild(bar);
}

export interface OpenPopoutOptions {
  title: string;
  /** The panel's floating size, used the first time */
  size: { w: number; h: number };
  /** Screen point the panel was dragged to (null: last place, else centred) */
  at: { screenX: number; screenY: number } | null;
}

/**
 * Opens the panel's window. Must run inside the user's gesture (the drag's release or a click), or the
 * browser blocks it. Returns false when the window could not be opened.
 */
export function openPanelPopout(id: PanelId, opts: OpenPopoutOptions): boolean {
  if (!canPopOutPanel(id) || typeof window.open !== 'function') return false;
  const existing = entries.get(id);
  if (existing && !existing.win.closed) {
    existing.win.focus();
    return true;
  }
  const scr = window.screen as Screen & { availLeft?: number; availTop?: number };
  const screenArea: ScreenArea = {
    left: scr.availLeft ?? 0,
    top: scr.availTop ?? 0,
    width: scr.availWidth || window.innerWidth,
    height: scr.availHeight || window.innerHeight,
  };
  const bounds = popoutBoundsFor(opts.size, opts.at, screenArea, savedPopoutBounds(id));
  let win: Window | null = null;
  try {
    win = window.open('', popoutWindowName(id), popoutFeatures(bounds));
  } catch {
    win = null;
  }
  if (!win) return false;
  let doc: Document;
  try {
    doc = win.document;
    doc.head.replaceChildren();
    doc.body.replaceChildren();
  } catch {
    win.close();
    return false;
  }
  const meta = doc.createElement('meta');
  meta.setAttribute('charset', 'utf-8');
  doc.head.appendChild(meta);
  doc.title = `${opts.title} · Lumina Drift`;
  cloneStyles(document, doc);
  const stopMirror = mirrorRootAttributes(document, doc);
  doc.body.style.margin = '0';
  doc.body.style.height = '100vh';
  doc.body.style.overflow = 'hidden';
  mountPopoutTitleBar(doc, opts.title);
  const container = doc.createElement('div');
  container.dataset.popoutRoot = id;
  container.className = 'atelier-no-drag';
  container.style.height = 'calc(100vh - var(--atelier-popout-titlebar-height, 0px))';
  doc.body.appendChild(container);
  const popup = win;

  // Shortcuts (undo, tools, brush size…) still drive the canvas while the window has the focus
  const forwardKey = (ev: KeyboardEvent) => {
    if (popup.document.querySelector('[role="dialog"]')) return;
    if (!shouldForwardPopoutKey(ev.target)) return;
    const copy = new KeyboardEvent(ev.type, {
      key: ev.key, code: ev.code, location: ev.location, repeat: ev.repeat,
      ctrlKey: ev.ctrlKey, shiftKey: ev.shiftKey, altKey: ev.altKey, metaKey: ev.metaKey,
      bubbles: true, cancelable: true,
    });
    if (!window.dispatchEvent(copy)) ev.preventDefault();
  };
  popup.addEventListener('keydown', forwardKey);
  popup.addEventListener('keyup', forwardKey);
  const touched = () => { lastUsedWindow = popup; };
  const pressed = () => { touched(); window.dispatchEvent(new Event(POPOUT_PRESS_EVENT)); };
  popup.addEventListener('pointerdown', pressed, true);
  popup.addEventListener('keydown', touched, true);

  let saveTimer = 0;
  const onResize = () => {
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => saveBounds(id, popup), 300);
  };
  popup.addEventListener('resize', onResize);
  // The user closed the window: the panel goes back where it was
  // Its window went away. When the whole app is quitting, the panel windows can close first: the list of
  // windows to reopen is only cut if the app is still here a moment later.
  const onGone = () => { if (!appUnloading && entries.get(id)?.win === popup) closePanelPopout(id, { deferForget: true }); };
  popup.addEventListener('pagehide', onGone);
  const poll = window.setInterval(() => { if (popup.closed) onGone(); }, 800);

  const dispose = () => {
    window.clearInterval(poll);
    window.clearTimeout(saveTimer);
    stopMirror();
    try {
      popup.removeEventListener('keydown', forwardKey);
      popup.removeEventListener('keyup', forwardKey);
      popup.removeEventListener('pointerdown', pressed, true);
      popup.removeEventListener('keydown', touched, true);
      popup.removeEventListener('resize', onResize);
      popup.removeEventListener('pagehide', onGone);
    } catch {
      // window already gone
    }
  };
  entries.set(id, { id, win: popup, container, dispose });
  rememberOpen(id);
  installPanelPopoutHooks();
  emit();
  popup.focus();
  return true;
}

/** Puts the panel back in the app and closes its window */
export function closePanelPopout(id: PanelId, opts: { deferForget?: boolean } = {}) {
  const entry = entries.get(id);
  if (!entry) return;
  saveBounds(id, entry.win);
  if (opts.deferForget) window.setTimeout(() => { if (!appUnloading && !entries.has(id)) forgetOpen(id); }, 600);
  else if (!appUnloading) forgetOpen(id);
  entries.delete(id);
  entry.dispose();
  emit();
  try {
    if (!entry.win.closed) entry.win.close();
  } catch {
    // already closed
  }
}

export const closeAllPanelPopouts = () => { for (const id of [...entries.keys()]) closePanelPopout(id); };

let unloadHooked = false;
export function installPanelPopoutHooks() {
  if (unloadHooked || typeof window === 'undefined') return;
  unloadHooked = true;
  // Reloading or leaving the app takes its panel windows with it
  // (they stay on the list, so the next start opens them again where they were)
  const leaving = () => {
    appUnloading = true;
    closeAllPanelPopouts();
  };
  window.addEventListener('beforeunload', () => {
    appUnloading = true;
    // Still here a moment later: leaving was cancelled
    window.setTimeout(() => { appUnloading = false; }, 1500);
  });
  window.addEventListener('pagehide', leaving);
  window.addEventListener('pageshow', () => { appUnloading = false; });
  window.addEventListener('pointermove', learnClientOrigin, { passive: true });
  window.addEventListener('pointerdown', learnClientOrigin, { passive: true });
  window.addEventListener('pointerdown', () => { lastUsedWindow = window; }, true);
  window.addEventListener('keydown', (ev) => { if (ev.isTrusted) lastUsedWindow = window; }, true);
}

/** The window the user last pressed or typed in: the app, or one of the panel windows */
let lastUsedWindow: Window | null = null;
/**
 * The panel window a dialog should open in: the one the user just used (e.g. a layers panel window
 * whose menu asked for the dialog), or null for the app window.
 */
export function dialogPopoutWindow(): (Window & typeof globalThis) | null {
  const win = lastUsedWindow;
  if (typeof window === 'undefined' || !win || win === window || win.closed) return null;
  for (const entry of entries.values()) if (entry.win === win) return win as Window & typeof globalThis;
  return null;
}

/** The window a node lives in (the app, or a panel window) */
export const ownerWindowOf = (node: Node | null | undefined): Window & typeof globalThis =>
  ((node?.ownerDocument ?? (node as Document | null))?.defaultView ?? window) as Window & typeof globalThis;

/** The window a panel is rendered in: the app, or its own window when it is popped out */
export const PanelWindowContext = createContext<(Window & typeof globalThis) | null>(null);
export const usePanelWindow = (): Window & typeof globalThis => useContext(PanelWindowContext) ?? window;

import { useSyncExternalStore } from 'react';
import { canvasPinRefStore, clampPinRefToViewport, pinRefDisplayHeight, type ViewportTransformLike } from '../engine/canvasPinRefs';
import {
  getSubViewState,
  getSubViewItemBlob,
  linkSubViewToPinRef,
  upsertSubViewFromPinRef,
} from './subViewStore';
import { closePanelPopout, isPanelPoppedOut, getPanelPopout } from '../components/workspace/panelPopout';
import { dockActions } from '../components/workspace/dockStore';

export type ReferenceDisplayMode = 'canvas' | 'floating' | 'popout';
export type ReferenceBoardTab = 'personal' | 'room';

export interface ReferenceDisplayState {
  mode: ReferenceDisplayMode;
  boardTab: ReferenceBoardTab;
  roomGrayscale: boolean;
  popoutNotice: string | null;
}

const MODE_STORAGE_KEY = 'atelier_ref_display_mode_v1';

function readInitialMode(): ReferenceDisplayMode {
  try {
    const saved = localStorage.getItem(MODE_STORAGE_KEY);
    if (saved === 'canvas' || saved === 'floating' || saved === 'popout') {
      // On fresh start, fall back from 'popout' until PanelPopoutHost confirms the OS window is alive
      return saved === 'popout' ? 'floating' : saved;
    }
  } catch {
    // ignore storage access errors
  }
  return 'floating';
}

function saveMode(mode: ReferenceDisplayMode): void {
  try {
    localStorage.setItem(MODE_STORAGE_KEY, mode);
  } catch {
    // ignore storage access errors
  }
}

let state: ReferenceDisplayState = {
  mode: typeof window !== 'undefined' ? readInitialMode() : 'floating',
  boardTab: 'personal',
  roomGrayscale: false,
  popoutNotice: null,
};

let noticeTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function emit(next: ReferenceDisplayState): void {
  state = next;
  for (const listener of listeners) listener();
}

export function getReferenceDisplayState(): ReferenceDisplayState {
  return state;
}

export function subscribeReferenceDisplay(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useReferenceDisplayState(): ReferenceDisplayState {
  return useSyncExternalStore(subscribeReferenceDisplay, getReferenceDisplayState, getReferenceDisplayState);
}

export function setReferenceDisplayModeState(mode: ReferenceDisplayMode): void {
  if (state.mode === mode) return;
  saveMode(mode);
  emit({ ...state, mode });
}

export function setReferenceBoardTab(boardTab: ReferenceBoardTab): void {
  if (state.boardTab === boardTab) return;
  emit({ ...state, boardTab });
}

export function setRoomRefGrayscale(roomGrayscale: boolean): void {
  if (state.roomGrayscale === roomGrayscale) return;
  emit({ ...state, roomGrayscale });
}

export function setReferencePopoutNotice(msg: string | null): void {
  if (noticeTimer) {
    clearTimeout(noticeTimer);
    noticeTimer = undefined;
  }
  emit({ ...state, popoutNotice: msg });
  if (msg) {
    noticeTimer = setTimeout(() => {
      noticeTimer = undefined;
      if (state.popoutNotice === msg) emit({ ...state, popoutNotice: null });
    }, 4000);
  }
}

/** Keeps display mode in sync when the OS pop-out window opens, docks back, or closes. */
export function syncReferenceModeWithPopout(poppedOut: boolean): void {
  if (poppedOut) {
    if (state.mode !== 'popout') setReferenceDisplayModeState('popout');
  } else if (state.mode === 'popout') {
    setReferenceDisplayModeState('floating');
  }
}

/** Converts a Blob to a lossless data URL without canvas re-encoding or downscaling. */
export function blobToLosslessDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read blob as data URL'));
    reader.readAsDataURL(blob);
  });
}

/** Converts a data URL back to a Blob with original bytes and MIME type intact. */
export function dataUrlToBlob(dataUrl: string): Blob {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) {
    return new Blob([], { type: 'image/png' });
  }
  const header = dataUrl.slice(0, commaIdx);
  const body = dataUrl.slice(commaIdx + 1);
  const mimeMatch = /^data:([^;,]+)/i.exec(header);
  const mime = mimeMatch?.[1] || 'image/png';
  const isBase64 = /;base64$/i.test(header);

  if (isBase64) {
    const binary = typeof atob === 'function'
      ? atob(body)
      : Buffer.from(body, 'base64').toString('binary');
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  }
  return new Blob([decodeURIComponent(body)], { type: mime });
}

export interface ReferenceModeSwitchContext {
  canvasId?: string;
  viewport?: ViewportTransformLike;
  viewW?: number;
  viewH?: number;
  canPopout: boolean;
  isTouchOrPhone: boolean;
  onOpenMobileSheet?: () => void;
  onCloseMobileSheet?: () => void;
  openPopout?: () => boolean;
  notSupportedMessage?: string;
  blockedMessage?: string;
  /** Optional explicit pin card id when switching from a specific on-canvas card */
  preferredPinRefId?: string;
}

async function syncActiveSubViewToCanvasPin(ctx: ReferenceModeSwitchContext): Promise<void> {
  if (!ctx.canvasId) return;
  const sv = getSubViewState();
  const active = sv.items[sv.activeIndex];
  if (!active || state.boardTab !== 'personal') return;

  let blob = await getSubViewItemBlob(active.id);
  if (!blob && active.objectUrl) {
    try {
      const resp = await fetch(active.objectUrl);
      blob = await resp.blob();
    } catch {
      blob = null;
    }
  }
  if (!blob) return;

  const dataUrl = await blobToLosslessDataUrl(blob);
  const vp = ctx.viewport ?? { x: 0, y: 0, zoom: 1 };
  const viewW = Math.max(240, ctx.viewW ?? 1000);
  const viewH = Math.max(200, ctx.viewH ?? 700);
  const zoom = Math.max(0.05, vp.zoom || 1);
  const desiredScreenW = Math.min(280, Math.max(160, viewW * 0.28));
  const worldWidth = Math.max(180, Math.min(3600, Math.round(desiredScreenW / zoom)));
  const worldHeight = pinRefDisplayHeight({
    width: worldWidth,
    naturalWidth: active.width,
    naturalHeight: active.height,
  });
  const rawX = (40 - vp.x) / zoom;
  const rawY = (60 - vp.y) / zoom;
  const safe = clampPinRefToViewport(rawX, rawY, worldWidth, worldHeight, vp, viewW, viewH, 64);

  const pin = canvasPinRefStore.upsertFromSubView(ctx.canvasId, {
    existingPinRefId: active.sourcePinRefId,
    sourceSubViewId: active.id,
    title: active.name,
    dataUrl,
    naturalWidth: active.width,
    naturalHeight: active.height,
    x: safe.x,
    y: safe.y,
    width: worldWidth,
    grayscale: Boolean(active.grayscale),
    flipX: Boolean(active.transform.flipH),
    rotation: active.transform.rotationDeg ? ((active.transform.rotationDeg + 180) % 360) - 180 : 0,
    opacity: Number.isFinite(active.opacity) ? active.opacity : 1,
  });
  linkSubViewToPinRef(active.id, pin.id);
}

async function syncSelectedPinToSubView(preferredPinRefId?: string): Promise<void> {
  const snap = canvasPinRefStore.getSnapshot();
  if (!snap.items.length) return;
  const target = (preferredPinRefId ? snap.items.find((it) => it.id === preferredPinRefId) : undefined)
    ?? (snap.selectedId ? snap.items.find((it) => it.id === snap.selectedId) : undefined)
    ?? snap.items[snap.items.length - 1];
  if (!target) return;
  await upsertSubViewFromPinRef(target);
}

/**
 * Switches the unified reference view seamlessly between:
 * - `'canvas'`: pinned directly on the canvas (zooms & pans with the canvas)
 * - `'floating'`: floating window kept above regular panels
 * - `'popout'`: standalone OS window outside the main application
 */
export async function switchReferenceDisplayMode(
  target: ReferenceDisplayMode,
  ctx: ReferenceModeSwitchContext,
): Promise<ReferenceDisplayMode> {
  if (target === 'canvas') {
    await syncActiveSubViewToCanvasPin(ctx);
    const pinSnap = canvasPinRefStore.getSnapshot();
    if (pinSnap.items.length > 0) {
      const vp = ctx.viewport ?? { x: 0, y: 0, zoom: 1 };
      const viewW = Math.max(240, ctx.viewW ?? 1000);
      const viewH = Math.max(200, ctx.viewH ?? 700);
      canvasPinRefStore.setVisible(true);
      const anyVisible = pinSnap.items.some((it) => {
        const zoom = Math.max(0.05, vp.zoom || 1);
        const hWorld = pinRefDisplayHeight(it);
        const sx = it.x * zoom + vp.x;
        const sy = it.y * zoom + vp.y;
        const sw = it.width * zoom;
        const sh = hWorld * zoom;
        return sx + sw >= 48 && sx <= viewW - 48 && sy + sh >= 48 && sy <= viewH - 48;
      });
      if (!anyVisible) {
        canvasPinRefStore.recallAllToViewport(vp, viewW, viewH);
      }
    } else {
      canvasPinRefStore.setVisible(true);
    }

    if (isPanelPoppedOut('subView')) closePanelPopout('subView');
    if (ctx.isTouchOrPhone) ctx.onCloseMobileSheet?.();
    else dockActions.hide('subView');

    setReferencePopoutNotice(null);
    setReferenceDisplayModeState('canvas');
    return 'canvas';
  }

  if (target === 'floating') {
    await syncSelectedPinToSubView(ctx.preferredPinRefId);
    canvasPinRefStore.setVisible(false);
    if (isPanelPoppedOut('subView')) closePanelPopout('subView');
    setReferenceDisplayModeState('floating');
    if (ctx.isTouchOrPhone) {
      ctx.onOpenMobileSheet?.();
    } else {
      dockActions.moveTo('subView', 'float');
      dockActions.activate('subView');
    }
    return 'floating';
  }

  // target === 'popout'
  await syncSelectedPinToSubView(ctx.preferredPinRefId);
  canvasPinRefStore.setVisible(false);

  if (!ctx.canPopout || ctx.isTouchOrPhone) {
    setReferencePopoutNotice(ctx.notSupportedMessage ?? 'Pop-out windows are not supported on this device; staying in floating mode.');
    setReferenceDisplayModeState('floating');
    if (ctx.isTouchOrPhone) {
      ctx.onOpenMobileSheet?.();
    } else {
      dockActions.moveTo('subView', 'float');
      dockActions.activate('subView');
    }
    return 'floating';
  }

  const existing = getPanelPopout('subView');
  if (existing && !existing.win.closed) {
    existing.win.focus();
    setReferencePopoutNotice(null);
    setReferenceDisplayModeState('popout');
    return 'popout';
  }

  dockActions.activate('subView');
  const opened = ctx.openPopout ? ctx.openPopout() : false;
  if (opened) {
    setReferencePopoutNotice(null);
    setReferenceDisplayModeState('popout');
    return 'popout';
  }

  setReferencePopoutNotice(ctx.blockedMessage ?? 'The pop-out window was blocked; staying in floating mode.');
  setReferenceDisplayModeState('floating');
  dockActions.moveTo('subView', 'float');
  return 'floating';
}

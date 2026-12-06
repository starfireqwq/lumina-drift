/**
 * P2P rooms save like the server rooms: the canvas is written to this device on its own, so it never
 * shows the unsaved "*" or asks to save on close the way a solo offline canvas does.
 */
export const P2P_AUTOSAVE_INTERVAL_MS = 30_000;

export interface AutoSavePolicyEnv {
  /** The whole app runs without a server */
  offlineMode: boolean;
  isOfflineCanvas: (canvasId: string) => boolean;
  /** Local canvas of the live P2P room, or null when no room is open */
  p2pCanvasId: string | null;
}

/** True when the canvas saves itself (server room, or the live P2P room's canvas) */
export function isAutoSavedCanvas(canvasId: string | null | undefined, env: AutoSavePolicyEnv): boolean {
  if (!canvasId) return false;
  if (env.p2pCanvasId) return canvasId === env.p2pCanvasId;
  return !env.offlineMode && !env.isOfflineCanvas(canvasId);
}

/** The P2P canvas that just stopped being a live room (save it one last time and leave it clean) */
export function endedP2PCanvas(previous: string | null, next: string | null): string | null {
  return previous && previous !== next ? previous : null;
}

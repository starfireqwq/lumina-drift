/** Screen frames the held spread picture stays up after the fill is written (hides a one-frame blink). */
export const SPREAD_HANDOFF_GRACE_FRAMES = 2;

export function spreadProgress(firstFrameAt: number | null, now: number, duration: number): number {
  return firstFrameAt === null ? 0 : Math.max(0, Math.min(1, (now - firstFrameAt) / duration));
}

export function spreadFrame(progress: number, liveVersion: number, initialVersion: number, writtenVersion: number | null) {
  if (liveVersion !== (writtenVersion ?? initialVersion)) return 'cancel';
  if (progress < 1) return 'spread';
  return writtenVersion === null ? 'hold' : 'handoff';
}

const browserClock = {
  requestFrame: (callback: () => void) => requestAnimationFrame(callback),
  cancelFrame: (id: number) => cancelAnimationFrame(id),
  setTimer: (callback: () => void, delay: number) => window.setTimeout(callback, delay),
  clearTimer: (id: number) => window.clearTimeout(id),
};

export function createSpreadPlayback(
  duration: number,
  canRender: () => boolean,
  requestRender: () => void,
  dispose: () => void,
  clock = browserClock,
) {
  let pumpId: number | null = null;
  let revealId: number | null = null;
  let timeoutId: number | null = null;
  let stopping = false;
  let holding = false;
  let cleaned = false;
  let resolveRevealed!: () => void;
  const revealed = new Promise<void>((resolve) => { resolveRevealed = resolve; });

  const clearDeadline = () => {
    if (timeoutId === null) return;
    clock.clearTimer(timeoutId);
    timeoutId = null;
  };
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    stopping = true;
    if (pumpId !== null) clock.cancelFrame(pumpId);
    if (revealId !== null) clock.cancelFrame(revealId);
    clearDeadline();
    try {
      dispose();
    } catch {
      // The animation must still release the waiting fill if the renderer has been torn down.
    } finally {
      resolveRevealed();
    }
  };

  const pump = () => {
    pumpId = null;
    try {
      if (stopping || !canRender()) return cleanup();
      if (holding) return;
      requestRender();
      // A synchronous render can stop playback from inside its render hooks.
      if (stopping) cleanup();
      else if (!holding && !cleaned) pumpId = clock.requestFrame(pump);
    } catch {
      cleanup();
    }
  };
  const stop = () => {
    if (stopping) return;
    stopping = true;
    // Leave the renderer's runner callbacks before removing hooks and destroying display objects.
    if (pumpId === null) pumpId = clock.requestFrame(pump);
  };
  const hold = () => {
    if (holding || stopping) return;
    holding = true;
    // Let the full frame reach the display before potentially expensive tile uploads.
    revealId = clock.requestFrame(() => {
      revealId = null;
      if (stopping) return;
      clearDeadline();
      resolveRevealed();
    });
  };
  const start = () => {
    // A timer also covers missing screen renders and suspended animation frames.
    timeoutId = clock.setTimer(cleanup, duration + 1_000);
    pump();
  };
  const waitForHandoff = () => {
    if (stopping) return;
    clearDeadline();
    timeoutId = clock.setTimer(cleanup, 1_000);
  };

  return { start, stop, hold, cleanup, revealed, waitForHandoff, isStopping: () => stopping };
}

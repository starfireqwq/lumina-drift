/**
 * How smoothly the canvas runs, measured only while something is going on: a loop that never rests
 * would itself keep the page busy and make every tile read-back wait for the next frame.
 */
export interface FrameStats {
  fps: number | null;
  /** The longest single frame of the last second in ms */
  worstMs: number | null;
  /** From lifting the pen to the finished stroke, in ms */
  strokeMs: number | null;
  /** False when nothing has moved for a moment: the numbers are the last ones measured */
  live: boolean;
}

const QUIET_AFTER = 800;
const PUBLISH_EVERY = 500;
const WINDOW = 1000;

let stats: FrameStats = { fps: null, worstMs: null, strokeMs: null, live: false };
const listeners = new Set<() => void>();
const busyNow = new Set<() => boolean>();
let frames: Array<{ at: number; ms: number }> = [];
let raf = 0;
let last = 0;
let activeUntil = 0;
let publishedAt = 0;

function publish(patch: Partial<FrameStats>) {
  stats = { ...stats, ...patch };
  listeners.forEach((fn) => fn());
}

export function summarizeFrames(list: ReadonlyArray<{ ms: number }>): Pick<FrameStats, 'fps' | 'worstMs'> {
  if (!list.length) return { fps: null, worstMs: null };
  const total = list.reduce((sum, frame) => sum + frame.ms, 0);
  return { fps: Math.round(list.length * 1000 / total), worstMs: Math.round(Math.max(...list.map((frame) => frame.ms))) };
}

const tick = (now: number) => {
  raf = 0;
  if (last) frames.push({ at: now, ms: now - last });
  last = now;
  while (frames.length && frames[0].at < now - WINDOW) frames.shift();
  const live = performance.now() < activeUntil || [...busyNow].some((fn) => fn());
  if (!live) {
    publish({ ...summarizeFrames(frames), live: false });
    frames = [];
    last = 0;
    return;
  }
  if (now - publishedAt >= PUBLISH_EVERY && frames.length > 5) {
    publishedAt = now;
    publish({ ...summarizeFrames(frames), live: true });
  }
  raf = requestAnimationFrame(tick);
};

function wake() {
  activeUntil = performance.now() + QUIET_AFTER;
  if (!raf) {
    publishedAt = performance.now();
    raf = requestAnimationFrame(tick);
  }
}

const INPUTS = ['pointermove', 'pointerdown', 'wheel', 'keydown'] as const;

/** Runs while anybody listens. `busy`: something moves without input, such as playback */
export function watchFrames(listener: () => void, busy: () => boolean): () => void {
  if (!listeners.size) for (const type of INPUTS) window.addEventListener(type, wake, { capture: true, passive: true });
  listeners.add(listener);
  busyNow.add(busy);
  const poll = window.setInterval(() => { if (!raf && busy()) wake(); }, 250);
  return () => {
    window.clearInterval(poll);
    listeners.delete(listener);
    busyNow.delete(busy);
    if (listeners.size) return;
    for (const type of INPUTS) window.removeEventListener(type, wake, { capture: true });
    cancelAnimationFrame(raf);
    raf = 0;
    last = 0;
    frames = [];
    stats = { ...stats, live: false };
  };
}

export const getFrameStats = (): FrameStats => stats;

export function noteStrokeTime(ms: number) {
  if (listeners.size) publish({ strokeMs: Math.round(ms) });
  else stats = { ...stats, strokeMs: Math.round(ms) };
}

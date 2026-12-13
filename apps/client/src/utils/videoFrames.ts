/** Rotoscope import: which moments of a video become cels */

/** Most cels one video import makes (each is a full canvas layer) */
export const MAX_VIDEO_FRAMES = 600;

/**
 * Seconds to grab, one every `step` timeline frames at `fps`, from `start` up to (not including)
 * `end`; at most MAX_VIDEO_FRAMES. Sampled in the middle of each frame's time so a seek lands on it.
 */
export function videoFrameTimes(start: number, end: number, fps: number, step: number): number[] {
  const f = Math.max(1, fps);
  const s = Math.max(1, Math.round(step));
  const from = Math.max(0, Number(start) || 0);
  const to = Number(end) || 0;
  const out: number[] = [];
  for (let k = 0; out.length < MAX_VIDEO_FRAMES; k += s) {
    const t = from + (k + 0.5) / f;
    if (t >= to) break;
    out.push(Math.round(t * 1e6) / 1e6);
  }
  return out;
}

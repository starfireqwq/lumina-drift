/** Rotoscope import: which moments of a video become cels */

/** Most cels one video import makes (each is a full canvas layer) */
export const MAX_VIDEO_FRAMES = 600;

/** Quick-pick FPS presets for importing a video clip into animation cels */
export const VIDEO_IMPORT_FPS_PRESETS = [6, 8, 12, 15, 24, 30] as const;

export type VideoImportRateMode = 'fps' | 'step';

export interface VideoFrameSamplePlan {
  times: number[];
  /** Timeline frames each imported cel should hold so playback matches source timing */
  hold: number;
  /** Effective sampling rate (frames per second) */
  sampleFps: number;
}

/**
 * Seconds to grab, one every `step` timeline frames at `fps`, from `start` up to (not including)
 * `end`; at most MAX_VIDEO_FRAMES. Sampled in the middle of each frame's time so a seek lands on it.
 */
export function videoFrameTimes(start: number, end: number, fps: number, step: number): number[] {
  const f = Math.max(0.25, Number(fps) || 1);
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

/**
 * Build a sampling plan either by explicit import FPS (e.g. 6 / 8 / 12 / 15 / 24 / 30 fps)
 * or by taking one frame every `step` timeline frames.
 */
export function planVideoFrameSamples(opts: {
  start: number;
  end: number;
  timelineFps: number;
  mode?: VideoImportRateMode;
  step?: number;
  importFps?: number;
  keepRealtimeHold?: boolean;
}): VideoFrameSamplePlan {
  const timelineFps = Math.max(1, Number(opts.timelineFps) || 12);
  const mode: VideoImportRateMode = opts.mode ?? (typeof opts.importFps === 'number' && Number.isFinite(opts.importFps) ? 'fps' : 'step');
  if (mode === 'fps') {
    const sampleFps = Math.max(1, Math.min(60, Math.round((Number(opts.importFps) || timelineFps) * 10) / 10));
    const times = videoFrameTimes(opts.start, opts.end, sampleFps, 1);
    const hold = opts.keepRealtimeHold === false
      ? 1
      : Math.max(1, Math.round(timelineFps / sampleFps));
    return { times, hold, sampleFps };
  }
  const step = Math.max(1, Math.round(opts.step ?? 1));
  const times = videoFrameTimes(opts.start, opts.end, timelineFps, step);
  return { times, hold: step, sampleFps: Math.round((timelineFps / step) * 100) / 100 };
}

/**
 * A video as a 檔案物件: which part of the file is shown, and when. Where it lies on the canvas is the
 * file recipe's matrix. Times inside the file are seconds, places on the timeline are frames.
 */
export interface LiveVideoParams {
  /** Length of the file in seconds */
  duration: number;
  /** Pictures per second in the file (0 = not known) */
  fps: number;
  /** Timeline frame of its first picture */
  start: number;
  /** The part that is shown, in seconds of the file */
  in: number;
  out: number;
  /** 2 = twice as fast */
  speed: number;
  /** Frames per second of a timeline that has no animation folder to say so */
  timeline?: number;
  /** The sound track with the same mark moves, is trimmed and changes speed along */
  link?: string;
}

export const LIVE_VIDEO_MAX_SECONDS = 4 * 3600;
export const LIVE_VIDEO_SPEEDS = [0.25, 0.5, 0.75, 1, 1.5, 2, 4] as const;
const MIN_SPEED = 0.05, MAX_SPEED = 20;
const MAX_FRAME = 6000;

const num = (value: unknown, fallback: number, min: number, max: number) => {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, n));
};

export function normalizeLiveVideo(value: unknown): LiveVideoParams | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const duration = num(raw.duration, 0, 0, LIVE_VIDEO_MAX_SECONDS);
  if (duration <= 0) return null;
  const from = num(raw.in, 0, 0, duration);
  const to = num(raw.out, duration, 0, duration);
  const video: LiveVideoParams = {
    duration,
    fps: num(raw.fps, 0, 0, 1000),
    start: Math.round(num(raw.start, 0, 0, MAX_FRAME)),
    in: from < to ? from : 0,
    out: from < to ? to : duration,
    speed: num(raw.speed, 1, MIN_SPEED, MAX_SPEED),
  };
  if (raw.timeline !== undefined) video.timeline = Math.round(num(raw.timeline, 24, 1, 60));
  if (typeof raw.link === 'string' && /^[\w-]{1,64}$/.test(raw.link)) video.link = raw.link;
  return video;
}

/** Timeline frames it covers */
export function liveVideoLength(video: Pick<LiveVideoParams, 'in' | 'out' | 'speed'>, fps: number): number {
  return Math.max(1, Math.round((video.out - video.in) / video.speed * fps - 1e-6));
}

/** Seconds into the file at a timeline frame (the middle of that frame); null while it is not shown */
export function liveVideoTime(video: LiveVideoParams, frame: number, fps: number): number | null {
  const at = frame - video.start;
  if (at < 0 || at >= liveVideoLength(video, fps)) return null;
  return Math.min(video.out - 1e-6, video.in + (at + 0.5) / fps * video.speed);
}

export const movedVideo = (video: LiveVideoParams, start: number): LiveVideoParams => ({ ...video, start: Math.round(start) });

/**
 * Head or tail moved to a timeline frame (`tail`: the last frame shown), as far as the file goes; what
 * stays keeps its place in time.
 */
export function trimmedVideo(video: LiveVideoParams, side: 'head' | 'tail', frame: number, fps: number): LiveVideoParams {
  const step = video.speed / fps;
  const last = video.start + liveVideoLength(video, fps) - 1;
  if (side === 'head') {
    const first = Math.max(0, video.start - Math.floor(video.in / step + 1e-6));
    const start = Math.max(first, Math.min(last, Math.round(frame)));
    if (start === video.start) return video;
    return { ...video, start, in: Math.max(0, video.in + (start - video.start) * step) };
  }
  const most = video.start + Math.max(1, Math.round((video.duration - video.in) / step - 1e-6)) - 1;
  const end = Math.max(video.start, Math.min(most, Math.round(frame)));
  if (end === last) return video;
  return { ...video, out: Math.min(video.duration, video.in + (end - video.start + 1) * step) };
}

/** Another speed: the same part of the file, from the same frame on */
export const videoAtSpeed = (video: LiveVideoParams, speed: number): LiveVideoParams =>
  ({ ...video, speed: num(speed, 1, MIN_SPEED, MAX_SPEED) });

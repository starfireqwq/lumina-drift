/**
 * E1 time-lapse finishing: a hold on the finished picture at the end, pacing the replay to a target
 * length, a social-media crop and a signature watermark, applied while the replay is recorded.
 */
export type TimeLapseEndHold = 0 | 1.5 | 3;
export type TimeLapseTarget = 0 | 15 | 30 | 60;
export type TimeLapseCrop = 'original' | '1:1' | '4:5' | '9:16';

export const TIMELAPSE_END_HOLDS: readonly TimeLapseEndHold[] = [0, 1.5, 3];
export const TIMELAPSE_TARGETS: readonly TimeLapseTarget[] = [0, 15, 30, 60];
export const TIMELAPSE_CROPS: readonly TimeLapseCrop[] = ['original', '1:1', '4:5', '9:16'];
export const TIMELAPSE_WATERMARK_MAX = 40;

export interface TimeLapseFinish {
  /** Seconds the finished picture stays on screen at the end */
  endHoldSec: TimeLapseEndHold;
  /** Replay length in seconds; 0 keeps the default pace */
  targetSec: TimeLapseTarget;
  crop: TimeLapseCrop;
  /** Signature drawn in the bottom-right corner; empty = none */
  watermark: string;
}

export const DEFAULT_TIMELAPSE_FINISH: TimeLapseFinish = { endHoldSec: 1.5, targetSec: 0, crop: 'original', watermark: '' };

export function normalizeTimeLapseFinish(raw: Partial<TimeLapseFinish> | null | undefined): TimeLapseFinish {
  const r = raw ?? {};
  return {
    endHoldSec: TIMELAPSE_END_HOLDS.includes(r.endHoldSec as TimeLapseEndHold) ? (r.endHoldSec as TimeLapseEndHold) : DEFAULT_TIMELAPSE_FINISH.endHoldSec,
    targetSec: TIMELAPSE_TARGETS.includes(r.targetSec as TimeLapseTarget) ? (r.targetSec as TimeLapseTarget) : 0,
    crop: TIMELAPSE_CROPS.includes(r.crop as TimeLapseCrop) ? (r.crop as TimeLapseCrop) : 'original',
    watermark: typeof r.watermark === 'string' ? Array.from(r.watermark).slice(0, TIMELAPSE_WATERMARK_MAX).join('') : '',
  };
}

/** Width / height of a crop, or null for the canvas's own shape */
export function cropAspect(crop: TimeLapseCrop): number | null {
  switch (crop) {
    case '1:1': return 1;
    case '4:5': return 4 / 5;
    case '9:16': return 9 / 16;
    default: return null;
  }
}

/** The centred part of the canvas a crop keeps */
export function timeLapseCropRect(width: number, height: number, crop: TimeLapseCrop): { sx: number; sy: number; sw: number; sh: number } {
  const aspect = cropAspect(crop);
  if (!aspect || width <= 0 || height <= 0) return { sx: 0, sy: 0, sw: width, sh: height };
  let sw = width;
  let sh = Math.round(width / aspect);
  if (sh > height) {
    sh = height;
    sw = Math.round(height * aspect);
  }
  return { sx: Math.floor((width - sw) / 2), sy: Math.floor((height - sh) / 2), sw, sh };
}

/**
 * How many operations should have played `elapsedMs` into a paced replay of `targetSec`. The first
 * operation shows at once and the last one lands right at the target, the rest evenly between, so the
 * replay part of the video lasts the chosen length even when the drawing has only a few operations.
 */
export function pacedOpTarget(totalOps: number, elapsedMs: number, targetSec: number): number {
  if (totalOps <= 0) return 0;
  if (!(targetSec > 0) || totalOps === 1) return totalOps;
  const t = Math.max(0, Math.min(1, elapsedMs / (targetSec * 1000)));
  return Math.min(totalOps, 1 + Math.floor(t * (totalOps - 1)));
}

/** Milliseconds the recorder keeps the final picture (a short tail even at 0 s so the last frame lands) */
export function endHoldMs(endHoldSec: number): number {
  return Math.max(200, Math.round((Number.isFinite(endHoldSec) ? endHoldSec : 0) * 1000));
}

/** Operations replayed per second at a given speed multiplier (1x = 30 ops/s, 64x = 1920 ops/s). */
export function computeReplayOpsPerSec(speed: number): number {
  const s = Number.isFinite(speed) && speed > 0 ? speed : 1;
  return 30 * s;
}

/**
 * Estimates total replay / exported video duration in seconds from op count, speed multiplier,
 * optional paced target length, and end-hold tail.
 */
export function estimateTimeLapseDurationSec(
  totalOps: number,
  speed: number,
  targetSec: number,
  endHoldSec: number,
): number {
  if (!(totalOps > 0)) return 0;
  const hold = Number.isFinite(endHoldSec) && endHoldSec > 0 ? endHoldSec : 0;
  if (Number.isFinite(targetSec) && targetSec > 0) {
    return targetSec + hold;
  }
  const replaySec = totalOps / computeReplayOpsPerSec(speed);
  return replaySec + hold;
}

/** Formats seconds into a compact human-readable duration (e.g. "22s", "1m 24s", "1h 02m"). */
export function formatTimeLapseDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0s';
  if (seconds < 10) return `${seconds.toFixed(1)}s`;
  const total = Math.round(seconds);
  if (total < 60) return `${total}s`;
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  if (mins < 60) return secs > 0 ? `${mins}m ${String(secs).padStart(2, '0')}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs}h ${String(remMins).padStart(2, '0')}m`;
}

/** Computes a bounded working canvas size to keep multi-layer replay memory & frame times low. */
export function computeReplayWorkSize(
  canvasWidth: number,
  canvasHeight: number,
  maxLongEdge: number,
): { width: number; height: number; scale: number } {
  const w = Math.max(1, Math.round(canvasWidth));
  const h = Math.max(1, Math.round(canvasHeight));
  const limit = Math.max(64, Math.round(maxLongEdge));
  const longest = Math.max(w, h);
  if (longest <= limit) return { width: w, height: h, scale: 1 };
  const scale = limit / longest;
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
    scale,
  };
}

/**
 * Caps the replay working long edge so that `layerCount` backing canvases stay within `budgetMB`
 * even on 200+ layer 6K-8K projects (never below `minLongEdge`).
 */
export function computeReplayMemoryBudgetedEdge(
  canvasWidth: number,
  canvasHeight: number,
  layerCount: number,
  requestedMaxEdge: number,
  budgetMB: number = 480,
  minLongEdge: number = 720,
): number {
  const w = Math.max(1, Math.round(canvasWidth));
  const h = Math.max(1, Math.round(canvasHeight));
  const count = Math.max(1, Math.round(layerCount));
  const aspectRatio = Math.min(w, h) / Math.max(w, h);
  const budgetBytes = Math.max(64, budgetMB) * 1024 * 1024;
  // bytes = count * (edge * edge * aspectRatio) * 4
  const budgetedEdge = Math.floor(Math.sqrt(budgetBytes / (count * aspectRatio * 4)));
  const clamped = Math.max(minLongEdge, Math.min(requestedMaxEdge, budgetedEdge));
  return Math.max(64, Math.min(Math.max(w, h), clamped));
}

/**
 * Scales pixel-based layer effect radii/offsets when compositing at a reduced working scale
 * so borders, drop shadows, and outer glows match the full-resolution artwork proportionally.
 */
export function scaleLayerEffectsForWorkScale<T extends {
  enabled?: boolean;
  border?: { enabled?: boolean; width?: number; watercolorBlur?: number } | null;
  dropShadow?: { enabled?: boolean; offsetX?: number; offsetY?: number; blur?: number; spread?: number } | null;
  outerGlow?: { enabled?: boolean; radius?: number; spread?: number } | null;
}>(effects: T | null | undefined, scale: number): T | null | undefined {
  if (!effects || !effects.enabled || !Number.isFinite(scale) || scale <= 0 || scale >= 0.999) {
    return effects;
  }
  return {
    ...effects,
    border: effects.border
      ? {
          ...effects.border,
          width: typeof effects.border.width === 'number' ? Math.max(1, effects.border.width * scale) : effects.border.width,
          watercolorBlur:
            typeof effects.border.watercolorBlur === 'number'
              ? Math.max(0, effects.border.watercolorBlur * scale)
              : effects.border.watercolorBlur,
        }
      : effects.border,
    dropShadow: effects.dropShadow
      ? {
          ...effects.dropShadow,
          offsetX: typeof effects.dropShadow.offsetX === 'number' ? effects.dropShadow.offsetX * scale : effects.dropShadow.offsetX,
          offsetY: typeof effects.dropShadow.offsetY === 'number' ? effects.dropShadow.offsetY * scale : effects.dropShadow.offsetY,
          blur: typeof effects.dropShadow.blur === 'number' ? Math.max(0, effects.dropShadow.blur * scale) : effects.dropShadow.blur,
          spread: typeof effects.dropShadow.spread === 'number' ? effects.dropShadow.spread * scale : effects.dropShadow.spread,
        }
      : effects.dropShadow,
    outerGlow: effects.outerGlow
      ? {
          ...effects.outerGlow,
          radius: typeof effects.outerGlow.radius === 'number' ? Math.max(0, effects.outerGlow.radius * scale) : effects.outerGlow.radius,
          spread: typeof effects.outerGlow.spread === 'number' ? effects.outerGlow.spread * scale : effects.outerGlow.spread,
        }
      : effects.outerGlow,
  };
}

/** Font size and padding of the watermark for an output frame */
export function watermarkLayout(width: number, height: number): { size: number; pad: number } {
  const short = Math.max(1, Math.min(width, height));
  return { size: Math.max(12, Math.round(short * 0.035)), pad: Math.max(8, Math.round(short * 0.03)) };
}

export interface FinishSurface {
  canvas: HTMLCanvasElement;
  syncFrame: () => void;
  dispose: () => void;
}

/** A recording canvas that draws the cropped replay scaled to the output and the signature on top */
export function createFinishSurface(source: HTMLCanvasElement, outW: number, outH: number, finish: Pick<TimeLapseFinish, 'crop' | 'watermark'>): FinishSurface {
  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
  }
  const { size, pad } = watermarkLayout(outW, outH);
  return {
    canvas,
    syncFrame: () => {
      if (!ctx) return;
      const r = timeLapseCropRect(source.width, source.height, finish.crop);
      ctx.clearRect(0, 0, outW, outH);
      ctx.drawImage(source, r.sx, r.sy, r.sw, r.sh, 0, 0, outW, outH);
      const mark = finish.watermark.trim();
      if (mark) {
        ctx.save();
        ctx.font = `600 ${size}px "Noto Sans TC","PingFang TC","Microsoft JhengHei",system-ui,sans-serif`;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'alphabetic';
        ctx.shadowColor = 'rgba(0,0,0,0.55)';
        ctx.shadowBlur = Math.round(size * 0.35);
        ctx.fillStyle = 'rgba(255,255,255,0.88)';
        ctx.fillText(mark, outW - pad, outH - pad);
        ctx.restore();
      }
    },
    dispose: () => {
      canvas.width = 0;
      canvas.height = 0;
    },
  };
}

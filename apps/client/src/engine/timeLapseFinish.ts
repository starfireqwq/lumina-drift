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

/**
 * E1 time-lapse finishing: a hold on the finished picture at the end, pacing the replay to a target
 * length, a social-media crop and a signature watermark, applied while the replay is recorded.
 */
export type TimeLapseEndHold = 0 | 1.5 | 3;
export type TimeLapseEndEffect = 'none' | 'fade' | 'expand' | 'zoom' | 'wipe';
export type TimeLapseTarget = 0 | 15 | 30 | 60;
export type TimeLapseCrop = 'original' | '1:1' | '4:5' | '9:16';

export const TIMELAPSE_END_HOLDS: readonly TimeLapseEndHold[] = [0, 1.5, 3];
export const TIMELAPSE_END_EFFECTS: readonly TimeLapseEndEffect[] = ['none', 'fade', 'expand', 'zoom', 'wipe'];
export const TIMELAPSE_TARGETS: readonly TimeLapseTarget[] = [0, 15, 30, 60];
export const TIMELAPSE_CROPS: readonly TimeLapseCrop[] = ['original', '1:1', '4:5', '9:16'];
export const TIMELAPSE_WATERMARK_MAX = 40;

export interface TimeLapseFinish {
  /** Seconds the finished picture stays on screen at the end */
  endHoldSec: TimeLapseEndHold;
  /** Showcase transition/outro effect applied while holding the finished artwork */
  endEffect: TimeLapseEndEffect;
  /** Replay length in seconds; 0 keeps the default pace */
  targetSec: TimeLapseTarget;
  crop: TimeLapseCrop;
  /** Signature drawn in the bottom-right corner; empty = none */
  watermark: string;
}

export const DEFAULT_TIMELAPSE_FINISH: TimeLapseFinish = {
  endHoldSec: 1.5,
  endEffect: 'none',
  targetSec: 0,
  crop: 'original',
  watermark: '',
};

export function normalizeTimeLapseFinish(raw: Partial<TimeLapseFinish> | null | undefined): TimeLapseFinish {
  const r = raw ?? {};
  return {
    endHoldSec: TIMELAPSE_END_HOLDS.includes(r.endHoldSec as TimeLapseEndHold) ? (r.endHoldSec as TimeLapseEndHold) : DEFAULT_TIMELAPSE_FINISH.endHoldSec,
    endEffect: TIMELAPSE_END_EFFECTS.includes(r.endEffect as TimeLapseEndEffect) ? (r.endEffect as TimeLapseEndEffect) : 'none',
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

/** Milliseconds the recorder keeps the final picture (a short tail even at 0 s so the last frame/effect lands) */
export function endHoldMs(endHoldSec: number, endEffect: TimeLapseEndEffect = 'none'): number {
  const base = Math.round((Number.isFinite(endHoldSec) ? endHoldSec : 0) * 1000);
  const minMs = endEffect !== 'none' ? 900 : 200;
  return Math.max(minMs, base);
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
  /** Renders a showcase transition/outro frame at normalized progress `t` in [0, 1]. */
  renderEndEffect?: (
    prevFrame: HTMLCanvasElement | null,
    finalFrame: HTMLCanvasElement,
    effect: TimeLapseEndEffect,
    t: number,
    bgColor: string,
  ) => void;
  dispose: () => void;
}

function easeOutCubic(x: number): number {
  const c = Math.max(0, Math.min(1, x));
  return 1 - (1 - c) ** 3;
}

function easeInOutQuad(x: number): number {
  const c = Math.max(0, Math.min(1, x));
  return c < 0.5 ? 2 * c * c : 1 - ((-2 * c + 2) ** 2) / 2;
}

/**
 * Pure renderer for the end showcase animation (`fade`, `expand`, `zoom`, `wipe`, `none`).
 * Draws onto `ctx` at `outW x outH` using the cropped regions of `prevSource` and `finalSource`.
 */
export function drawTimeLapseEndEffect(
  ctx: CanvasRenderingContext2D,
  prevSource: HTMLCanvasElement | null,
  finalSource: HTMLCanvasElement,
  outW: number,
  outH: number,
  crop: TimeLapseCrop,
  effect: TimeLapseEndEffect,
  t: number,
  bgColor: string,
): void {
  const progress = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 1));
  const rf = timeLapseCropRect(finalSource.width, finalSource.height, crop);
  const rp = prevSource ? timeLapseCropRect(prevSource.width, prevSource.height, crop) : rf;
  ctx.clearRect(0, 0, outW, outH);

  if (effect === 'none') {
    ctx.drawImage(finalSource, rf.sx, rf.sy, rf.sw, rf.sh, 0, 0, outW, outH);
    return;
  }

  if (effect === 'fade') {
    // Brief crossfade into final clean artwork (0..0.25), hold (0.25..0.65), smooth fade out (0.65..1.0)
    const reveal = easeOutCubic(Math.min(1, progress / 0.25));
    if (prevSource && reveal < 1) {
      ctx.drawImage(prevSource, rp.sx, rp.sy, rp.sw, rp.sh, 0, 0, outW, outH);
      ctx.save();
      ctx.globalAlpha = reveal;
      ctx.drawImage(finalSource, rf.sx, rf.sy, rf.sw, rf.sh, 0, 0, outW, outH);
      ctx.restore();
    } else {
      ctx.drawImage(finalSource, rf.sx, rf.sy, rf.sw, rf.sh, 0, 0, outW, outH);
    }
    if (progress > 0.65) {
      const fadeOut = easeInOutQuad((progress - 0.65) / 0.35);
      ctx.save();
      ctx.fillStyle = bgColor || '#0B0B0F';
      ctx.globalAlpha = fadeOut * 0.92;
      ctx.fillRect(0, 0, outW, outH);
      ctx.restore();
    }
    return;
  }

  if (effect === 'expand') {
    // Circular radial iris expansion from center revealing the final artwork with a soft luminous ring
    const reveal = easeOutCubic(Math.min(1, progress / 0.55));
    if (prevSource && reveal < 1) {
      ctx.drawImage(prevSource, rp.sx, rp.sy, rp.sw, rp.sh, 0, 0, outW, outH);
    } else {
      ctx.fillStyle = bgColor || '#FFFFFF';
      ctx.fillRect(0, 0, outW, outH);
    }
    const cx = outW / 2;
    const cy = outH / 2;
    const maxR = Math.hypot(cx, cy) * 1.05;
    const r = Math.max(1, maxR * reveal);
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(finalSource, rf.sx, rf.sy, rf.sw, rf.sh, 0, 0, outW, outH);
    ctx.restore();
    if (reveal > 0.02 && reveal < 0.98) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.lineWidth = Math.max(2, Math.min(outW, outH) * 0.012 * (1 - reveal * 0.6));
      ctx.stroke();
      ctx.restore();
    }
    return;
  }

  if (effect === 'zoom') {
    // Gentle zoom-in settle (1.06 -> 1.0) with soft brightness bloom
    const reveal = easeOutCubic(Math.min(1, progress / 0.6));
    const scale = 1.06 - 0.06 * reveal;
    const dw = outW * scale;
    const dh = outH * scale;
    const dx = (outW - dw) / 2;
    const dy = (outH - dh) / 2;
    if (prevSource && reveal < 1) {
      ctx.drawImage(prevSource, rp.sx, rp.sy, rp.sw, rp.sh, 0, 0, outW, outH);
    }
    ctx.save();
    ctx.globalAlpha = Math.min(1, 0.25 + 0.75 * reveal);
    ctx.drawImage(finalSource, rf.sx, rf.sy, rf.sw, rf.sh, dx, dy, dw, dh);
    ctx.restore();
    if (reveal < 0.85) {
      ctx.save();
      ctx.fillStyle = '#FFFFFF';
      ctx.globalAlpha = (1 - reveal / 0.85) * 0.22;
      ctx.fillRect(0, 0, outW, outH);
      ctx.restore();
    }
    return;
  }

  // 'wipe': diagonal light-curtain sweep from top-left to bottom-right revealing final artwork
  const reveal = easeInOutQuad(Math.min(1, progress / 0.55));
  if (prevSource && reveal < 1) {
    ctx.drawImage(prevSource, rp.sx, rp.sy, rp.sw, rp.sh, 0, 0, outW, outH);
  }
  const skew = outH * 0.28;
  const xLead = -skew + (outW + skew * 2) * reveal;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(xLead, 0);
  ctx.lineTo(xLead - skew, outH);
  ctx.lineTo(0, outH);
  ctx.closePath();
  ctx.clip();
  ctx.drawImage(finalSource, rf.sx, rf.sy, rf.sw, rf.sh, 0, 0, outW, outH);
  ctx.restore();

  if (reveal > 0.02 && reveal < 0.98) {
    const band = Math.max(18, outW * 0.08);
    ctx.save();
    const grad = ctx.createLinearGradient(xLead - band, 0, xLead + band * 0.5, 0);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.55, 'rgba(255,255,255,0.48)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(xLead - band, 0);
    ctx.lineTo(xLead + band * 0.5, 0);
    ctx.lineTo(xLead + band * 0.5 - skew, outH);
    ctx.lineTo(xLead - band - skew, outH);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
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
  const drawWatermark = () => {
    if (!ctx) return;
    const mark = finish.watermark.trim();
    if (!mark) return;
    ctx.save();
    ctx.font = `600 ${size}px "Noto Sans TC","PingFang TC","Microsoft JhengHei",system-ui,sans-serif`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = Math.round(size * 0.35);
    ctx.fillStyle = 'rgba(255,255,255,0.88)';
    ctx.fillText(mark, outW - pad, outH - pad);
    ctx.restore();
  };
  return {
    canvas,
    syncFrame: () => {
      if (!ctx) return;
      const r = timeLapseCropRect(source.width, source.height, finish.crop);
      ctx.clearRect(0, 0, outW, outH);
      ctx.drawImage(source, r.sx, r.sy, r.sw, r.sh, 0, 0, outW, outH);
      drawWatermark();
    },
    renderEndEffect: (prevFrame, finalFrame, effect, t, bgColor) => {
      if (!ctx) return;
      drawTimeLapseEndEffect(ctx, prevFrame, finalFrame, outW, outH, finish.crop, effect, t, bgColor);
      drawWatermark();
    },
    dispose: () => {
      canvas.width = 0;
      canvas.height = 0;
    },
  };
}

/**
 * 柔和紋理 (soft texturing): how much of a brush's paper grain shows at a pen pressure.
 * Light strokes glide over the paper almost smooth, firm strokes bring out the full grain, with a smooth
 * ramp between (no pressure band where the grain pops in). 0–1 in, 0–1 out.
 * `lightest` is how much grain is left at the lightest touch; `response` above 1 saves the grain for firm
 * strokes, below 1 brings it in early.
 */
export function softTextureStrength(pressure: number, lightest = 0, response = 1): number {
  const p = Number.isFinite(pressure) ? Math.max(0, Math.min(1, pressure)) : 1;
  const t = Math.max(0, Math.min(1, (p - 0.12) / 0.76));
  const ramp = t * t * (3 - 2 * t);
  const least = Math.max(0, Math.min(1, lightest));
  return least + (1 - least) * (response === 1 ? ramp : Math.pow(ramp, Math.max(0.1, response)));
}

export const GRAIN_RESPONSE_RANGE = [0.25, 4] as const;
const MAX_GRAIN_RUNS = 32;

/**
 * 紙紋跟著筆畫: moving grain needs its own offset every few pixels, however many dabs one frame brings.
 * Splits a batch of 7-float dabs into short runs; returns where each run ends.
 */
export function grainRuns(dabs: Float32Array, count: number, brushSize: number): number[] {
  const step = Math.max(6, brushSize * 0.15);
  const least = Math.ceil(count / MAX_GRAIN_RUNS);
  const ends: number[] = [];
  let start = 0;
  for (let i = 1; i < count; i++) {
    const far = Math.hypot(dabs[i * 7] - dabs[start * 7], dabs[i * 7 + 1] - dabs[start * 7 + 1]) >= step;
    if (far && i - start >= least) {
      ends.push(i);
      start = i;
    }
  }
  ends.push(count);
  return ends;
}

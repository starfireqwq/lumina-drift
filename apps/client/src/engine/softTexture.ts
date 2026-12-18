/**
 * 柔和紋理 (soft texturing): how much of a brush's paper grain shows at a pen pressure.
 * Light strokes glide over the paper almost smooth, firm strokes bring out the full grain, with a smooth
 * ramp between (no pressure band where the grain pops in). 0–1 in, 0–1 out.
 */
export function softTextureStrength(pressure: number): number {
  const p = Number.isFinite(pressure) ? Math.max(0, Math.min(1, pressure)) : 1;
  const t = Math.max(0, Math.min(1, (p - 0.12) / 0.76));
  return t * t * (3 - 2 * t);
}

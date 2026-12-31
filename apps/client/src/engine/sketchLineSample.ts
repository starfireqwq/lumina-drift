// Measure a finished drawing in its own coordinates. No reference pixels or
// positions are attached to a job, so the same settings work across poses.
export type LineSample = { lineWidth: number; smoothStrength: number };
export type LineSampleSource = {
  choices: { id: string; name: string }[];
  read: (id: string) => Promise<LineSample | null>;
};

export function sampleFinishedLines(rgba: Uint8Array, w: number, h: number): LineSample | null {
  if (w * h * 4 !== rgba.length || !w || !h) return null;
  // Input channels are premultiplied. Darkness also ignores opaque white paper.
  const ink = (k: number) =>
    Math.max(0, rgba[4 * k + 3] - (rgba[4 * k] + 2 * rgba[4 * k + 1] + rgba[4 * k + 2]) * 0.25);
  const widths = new Uint32Array(121),
    jitter = new Uint32Array(81);
  let total = 0,
    filled = 0;
  // Sample the centre of a thin run near the previous scan position.
  function neighbour(k: number, cross: number, step: number, n: number) {
    let x = -1;
    for (let d = 0; d <= 5; d++) {
      if (cross - d >= 0 && ink(k - d * step) >= 48) {
        x = cross - d;
        break;
      }
      if (cross + d < n && ink(k + d * step) >= 48) {
        x = cross + d;
        break;
      }
    }
    if (x < 0) return NaN;
    const start = k - cross * step;
    let a = x,
      b = x;
    while (a > 0 && x - a < 17 && ink(start + (a - 1) * step) >= 24) a--;
    while (b < n - 1 && b - x < 17 && ink(start + (b + 1) * step) >= 24) b++;
    if (b - a > 16) return NaN;
    let moment = 0,
      mass = 0;
    for (let j = a; j <= b; j++) {
      const v = ink(start + j * step);
      moment += v * j;
      mass += v;
    }
    return moment / mass;
  }
  for (const horizontal of [true, false]) {
    const cols = horizontal ? w : h,
      rows = horizontal ? h : w,
      step = horizontal ? 1 : w,
      pitch = horizontal ? w : 1;
    for (let r = 4; r < rows - 4; r += Math.max(1, Math.ceil(rows / 1200))) {
      const row = r * pitch;
      for (let x = 0; x < cols;) {
        if (ink(row + x * step) < 24) {
          x++;
          continue;
        }
        const first = x;
        let mass = 0,
          moment = 0,
          peak = 0;
        while (x < cols && ink(row + x * step) >= 24) {
          const v = ink(row + x * step);
          moment += x * v;
          mass += v;
          peak = Math.max(peak, v);
          x++;
        }
        filled += x - first;
        if (peak < 80 || x - first > 17 || first === 0 || x === cols) continue;
        const center = moment / mass,
          pos = Math.round(center);
        const a = neighbour(row + pos * step - 4 * pitch, pos, step, cols),
          b = neighbour(row + pos * step + 4 * pitch, pos, step, cols);
        const slope = (b - a) / 8;
        if (!Number.isFinite(slope) || Math.abs(slope) > 1.12 || Math.abs((a + b) / 2 - center) > 2) continue;
        // Correct oblique cuts before measuring width. Estimate unevenness
        // using the midpoint residual over eight pixels, excluding corners.
        const normal = Math.hypot(1, slope);
        const width = mass / (Math.max(peak, 160) * normal);
        if (width > 12) continue;
        widths[Math.round(width * 10)]++;
        jitter[Math.min(80, Math.round((Math.abs((a + b) / 2 - center) * 40) / normal))]++;
        total++;
      }
    }
  }
  if (total < 24 || filled > total * 50) return null;
  const quantile = (hist: Uint32Array, f: number) => {
    let n = 0;
    for (let k = 0; k < hist.length; k++) if ((n += hist[k]) >= total * f) return k;
    return hist.length - 1;
  };
  return {
    lineWidth: Math.max(0.5, Math.round(quantile(widths, 0.5) / 5) / 2),
    smoothStrength: Math.max(40, Math.round(78 - quantile(jitter, 0.7) * 1.65)),
  };
}

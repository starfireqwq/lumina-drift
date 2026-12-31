import type { Centerline, CenterPoint } from './cleanLineCore';

// Separate small, coherent ink islands before widening bundles. A short deliberate
// mark has pressure and a footprint even when its skeleton would be a single pixel.
export function takeSketchDetails(pixels: Uint8Array, w: number, h: number, threshold: number, scale: number) {
  const seen = new Uint8Array(w * h),
    body = pixels.slice(),
    details: Centerline[] = [];
  const cut = Math.max(6, Math.round(threshold * 0.84));
  const queue: number[] = [],
    pending: number[] = [];
  const capacity = Math.ceil(14 * scale + 1) ** 2;
  for (let i = 0; i < seen.length; i++) {
    if (seen[i] || pixels[4 * i + 3] < cut) continue;
    queue.length = 0;
    pending.push(i);
    seen[i] = 1;
    let xmin = w,
      xmax = 0,
      ymin = h,
      ymax = 0,
      peak = 0,
      total = 0,
      sx = 0,
      sy = 0;
    while (pending.length) {
      const k = pending.pop()!,
        x = k % w,
        y = (k / w) | 0,
        a = pixels[k * 4 + 3];
      if (queue.length < capacity) queue.push(k);
      xmin = Math.min(xmin, x);
      xmax = Math.max(xmax, x);
      ymin = Math.min(ymin, y);
      ymax = Math.max(ymax, y);
      peak = Math.max(peak, a);
      total += a;
      sx += a * x;
      sy += a * y;
      for (let v = Math.max(0, y - 1); v <= Math.min(h - 1, y + 1); v++)
        for (let u = Math.max(0, x - 1); u <= Math.min(w - 1, x + 1); u++) {
          const m = v * w + u;
          if (!seen[m] && pixels[m * 4 + 3] >= cut) {
            seen[m] = 1;
            pending.push(m);
          }
        }
    }
    const size = Math.max(xmax - xmin, ymax - ymin);
    if (size > 14 * scale || queue.length < 3 || peak < Math.max(25, threshold * 1.36) || total < 5 * cut) continue;
    const cx = sx / total,
      cy = sy / total;
    let xx = 0,
      xy = 0,
      yy = 0;
    for (const k of queue) {
      const dx = (k % w) - cx,
        dy = Math.floor(k / w) - cy,
        a = pixels[k * 4 + 3];
      xx += a * dx * dx;
      xy += a * dx * dy;
      yy += a * dy * dy;
    }
    const anisotropy = Math.hypot(xx - yy, 2 * xy) / (xx + yy || 1);
    if (size > 3 * scale && anisotropy < 0.88) continue;
    if (size <= 3 * scale && peak < Math.max(64, threshold * 2)) continue;
    const angle = Math.atan2(2 * xy, xx - yy) * 0.5,
      dx = Math.cos(angle),
      dy = Math.sin(angle);
    let lo = 0,
      hi = 0;
    for (const k of queue) {
      const t = ((k % w) - cx) * dx + (Math.floor(k / w) - cy) * dy;
      lo = Math.min(lo, t);
      hi = Math.max(hi, t);
      body.fill(0, k * 4, k * 4 + 4);
    }

    const idx = queue.find((k) => pixels[k * 4 + 3] === peak)! * 4;
    const channel = (c: number) => Math.min(255, (pixels[idx + c] * 255) / peak);
    const radius = size <= 3 * scale ? 0.72 : 0.55;
    const point = (t: number): CenterPoint => ({
      x: cx + t * dx,
      y: cy + t * dy,
      halfWidth: radius,
      baseRelWidth: radius,
      corner: false,
      r: channel(0),
      g: channel(1),
      b: channel(2),
      a: peak / 255,
    });
    const shrink = size <= 3 * scale ? 0.3 : 0.94;
    details.push({ closed: false, points: [point(lo * shrink), point(hi * shrink)] });
  }
  return { body, details };
}

// Decide after seam repair so that a faint cap can first contribute to a
// supported continuation. Paired lip marks and high pressure dots stay separate.
export function filterSketchDetails(
  details: Centerline[],
  lines: Centerline[],
  threshold: number,
  scale: number,
  radius: number,
) {
  const cell = 12 * scale;
  const grid = new Map<string, Centerline[]>();
  const key = (x: number, y: number) => Math.floor(x / cell) + ',' + Math.floor(y / cell);
  for (const l of details)
    for (const p of l.points) {
      const id = key(p.x, p.y);
      if (!grid.has(id)) grid.set(id, []);
      grid.get(id)!.push(l);
    }
  const near = (x: number, y: number, check: (l: Centerline) => boolean) => {
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++) {
        const g = grid.get(key(x + i * cell, y + j * cell));
        if (g?.some(check)) return true;
      }
    return false;
  };
  const shadows = new Set<Centerline>();
  if (radius > 0)
    for (const l of lines) {
      if (l.points.length < 12) continue;
      for (let i = 1; i < l.points.length - 1; i++) {
        const p = l.points[i],
          u = l.points[Math.max(0, i - 3)],
          v = l.points[Math.min(i + 3, l.points.length - 1)];
        const x = v.x - u.x,
          y = v.y - u.y,
          d = Math.hypot(x, y);
        if (!d) continue;
        near(p.x, p.y, (s) => {
          const [a, b] = s.points;
          if ((a.a ?? 1) > 0.65 || (p.a ?? 0) < (a.a ?? 1)) return false;
          const span = Math.hypot(a.x - b.x, a.y - b.y);
          if (span < 4 * scale || Math.abs((a.x - b.x) * x + (a.y - b.y) * y) < 0.94 * d * span) return false;
          if (Math.hypot((a.x + b.x) / 2 - p.x, (a.y + b.y) / 2 - p.y) < Math.min(3.5 * radius, 0.65 * span))
            shadows.add(s);
          return false;
        });
      }
    }
  return details.filter((l) => {
    const [a, b] = l.points,
      span = Math.hypot(a.x - b.x, a.y - b.y);
    if (span < 2 * scale) return (a.a ?? 1) * 255 >= 80;
    const paired = l.points.some((p) =>
      near(p.x, p.y, (s) => s !== l && s.points.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < cell)),
    );
    if (paired) return true;
    if (shadows.has(l)) return false;
    return span >= 9 * scale || (a.a ?? 1) * 255 >= Math.min(140, Math.max(74, threshold * 2));
  });
}

// A global boost intended for faint contours can turn the spaces inside
// miniature outlines into junctions. Estimate local coverage on a coarse grid.
export function faintInkDensity(pixels: Uint8Array, w: number, h: number, scale: number) {
  const cell = Math.max(3, Math.round(7 * scale)),
    stride = Math.ceil(w / cell) + 2;
  const hist = new Uint32Array(stride * (Math.ceil(h / cell) + 2)),
    density = new Float32Array(hist.length);
  const index = (x: number, y: number) => (Math.floor(y / cell) + 1) * stride + 1 + Math.floor(x / cell);
  for (let i = 0; i < w * h; i++) if (pixels[4 * i + 3] >= 25) hist[index(i % w, Math.floor(i / w))]++;
  for (let y = 0; y < h; y += cell)
    for (let x = 0; x < w; x += cell) {
      const i = index(x, y);
      let sum = 0;
      for (let j = i - stride; j <= i + stride; j += stride) sum += hist[j - 1] + hist[j] + hist[j + 1];
      density[i] = Math.max(0, Math.min(1, (sum / (cell * cell * 9) - 0.235) / 0.15));
    }
  return (x: number, y: number) => density[index(x, y)] || 0;
}

// A crowded neighborhood (many distinct contour ends) calls for a smaller gap
// radius. Count positions rather than arms so a single intersection isn't dense.
export function sketchCrowding(lines: Centerline[], scale: number) {
  const cell = Math.max(4, 28 * scale);
  const grid = new Map<string, CenterPoint[]>(),
    seen = new Set<string>();
  for (const l of lines)
    if (!l.closed && l.points.length > 1) {
      for (const p of [l.points[0], l.points[l.points.length - 1]]) {
        const id = Math.round(p.x) + ',' + Math.round(p.y);
        if (seen.has(id)) continue;
        seen.add(id);
        const key = Math.floor(p.x / cell) + ',' + Math.floor(p.y / cell);
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key)!.push(p);
      }
    }
  return (p: CenterPoint) => {
    const x = Math.floor(p.x / cell),
      y = Math.floor(p.y / cell);
    let count = 0;
    for (let a = x - 1; a <= x + 1; a++)
      for (let b = y - 1; b <= y + 1; b++) {
        for (const q of grid.get(a + ',' + b) ?? []) {
          if ((q.x - p.x) ** 2 + (q.y - p.y) ** 2 <= cell * cell && ++count >= 5) return true;
        }
      }
    return false;
  };
}

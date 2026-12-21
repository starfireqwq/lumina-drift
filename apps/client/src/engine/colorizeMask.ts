/**
 * v1.9.0 M4 — Smart Colorize Mask (智慧上色遮罩) Engine
 *
 * Pure RGBA multi-source barrier-weighted priority flood (Dial's bucket queue):
 * - Artists sketch quick color strokes underneath a line-art layer (plus optional transparent
 *   eraser hints for background).
 * - Computes clean flat color fills across closed and semi-closed line-art regions with
 *   optional gap closing and anti-halo under-line expansion.
 */

export interface ColorizeMaskOptions {
  /** Lineart darkness/alpha sensitivity threshold (0..100, default 32) */
  lineThreshold: number;
  /** Morphological gap closing radius in px (0..6, default 2) to seal semi-open line gaps */
  gapClosingPx: number;
  /** Under-line expansion radius in px (0..4, default 1) to eliminate white anti-alias fringes */
  edgeExpandPx: number;
  /** Optional explicit RGB treated as transparent background hint (e.g. sentinel marker) */
  transparentHintRgb?: [number, number, number] | null;
}

export const DEFAULT_COLORIZE_MASK_OPTIONS: ColorizeMaskOptions = {
  lineThreshold: 32,
  gapClosingPx: 2,
  edgeExpandPx: 1,
  transparentHintRgb: null,
};

export interface ColorizeStrokeHint {
  points: ReadonlyArray<{ x: number; y: number }>;
  radius: number;
  /** Hex '#rrggbb' or null for transparent/background hint */
  color: string | null;
}

const TRANSPARENT_SENTINEL: [number, number, number] = [1, 254, 1];

function parseHex(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  if (clean.length === 6) {
    const n = parseInt(clean, 16);
    if (Number.isFinite(n)) {
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }
  }
  return [99, 102, 241];
}

/** Rasterize hint strokes onto an RGBA hint buffer (alpha=255 for color hints, alpha=128 sentinel for background clear). */
export function rasterizeColorizeHints(
  width: number,
  height: number,
  strokes: ReadonlyArray<ColorizeStrokeHint>,
): Uint8Array {
  const buf = new Uint8Array(width * height * 4);
  const stampCircle = (cx: number, cy: number, r: number, rgb: [number, number, number], a: number) => {
    const rad = Math.max(1, Math.round(r));
    const r2 = rad * rad;
    const x0 = Math.max(0, Math.floor(cx - rad));
    const y0 = Math.max(0, Math.floor(cy - rad));
    const x1 = Math.min(width - 1, Math.ceil(cx + rad));
    const y1 = Math.min(height - 1, Math.ceil(cy + rad));
    for (let y = y0; y <= y1; y++) {
      const dy = y - cy;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        if (dx * dx + dy * dy > r2) continue;
        const idx = (y * width + x) * 4;
        buf[idx] = rgb[0];
        buf[idx + 1] = rgb[1];
        buf[idx + 2] = rgb[2];
        buf[idx + 3] = a;
      }
    }
  };

  for (const s of strokes) {
    if (s.points.length === 0) continue;
    const isBg = s.color === null;
    const rgb: [number, number, number] = isBg ? TRANSPARENT_SENTINEL : parseHex(s.color!);
    const alpha = isBg ? 128 : 255;
    stampCircle(s.points[0].x, s.points[0].y, s.radius, rgb, alpha);
    for (let i = 1; i < s.points.length; i++) {
      const p0 = s.points[i - 1];
      const p1 = s.points[i];
      const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
      const steps = Math.max(1, Math.ceil(dist / Math.max(1, s.radius * 0.45)));
      for (let k = 1; k <= steps; k++) {
        const t = k / steps;
        stampCircle(p0.x + (p1.x - p0.x) * t, p0.y + (p1.y - p0.y) * t, s.radius, rgb, alpha);
      }
    }
  }
  return buf;
}

/** Build a 0..255 lineart barrier map with optional morphological closing to seal small gaps. */
function buildBarrierField(
  lineartRgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  threshold: number,
  gapClosingPx: number,
): Uint8Array {
  const n = width * height;
  const raw = new Uint8Array(n);
  const threshNorm = Math.max(0.05, Math.min(0.95, (100 - threshold) / 100));

  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const a = lineartRgba[i + 3];
    if (a < 16) continue;
    // Works for both transparent-background black lines and opaque white-background scanned lineart
    const r = lineartRgba[i];
    const g = lineartRgba[i + 1];
    const b = lineartRgba[i + 2];
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    const darkness = (1 - lum) * (a / 255);
    const alphaStrength = a < 245 ? a / 255 : darkness;
    const strength = Math.max(darkness, alphaStrength * 0.85);
    if (strength >= threshNorm * 0.35) {
      raw[p] = Math.min(255, Math.round(strength * 255));
    }
  }

  const gapR = Math.max(0, Math.min(6, Math.round(gapClosingPx)));
  if (gapR === 0) return raw;

  // Binary close (dilate then erode) on strong line pixels to seal small gaps cleanly
  const dilated = new Uint8Array(n);
  const tmp = new Uint8Array(n);
  const binThresh = 96;
  // Horizontal dilate
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let mx = 0;
      const x0 = Math.max(0, x - gapR);
      const x1 = Math.min(width - 1, x + gapR);
      for (let k = x0; k <= x1; k++) {
        if (raw[row + k] >= binThresh) { mx = 255; break; }
      }
      tmp[row + x] = mx;
    }
  }
  // Vertical dilate
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - gapR);
    const y1 = Math.min(height - 1, y + gapR);
    for (let x = 0; x < width; x++) {
      let mx = 0;
      for (let k = y0; k <= y1; k++) {
        if (tmp[k * width + x]) { mx = 255; break; }
      }
      dilated[y * width + x] = mx;
    }
  }
  // Horizontal erode
  tmp.fill(0);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let mn = 255;
      const x0 = Math.max(0, x - gapR);
      const x1 = Math.min(width - 1, x + gapR);
      for (let k = x0; k <= x1; k++) {
        if (!dilated[row + k]) { mn = 0; break; }
      }
      tmp[row + x] = mn;
    }
  }
  // Vertical erode & merge closed bridge with original barrier
  const closed = new Uint8Array(raw);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - gapR);
    const y1 = Math.min(height - 1, y + gapR);
    for (let x = 0; x < width; x++) {
      let mn = 255;
      for (let k = y0; k <= y1; k++) {
        if (!tmp[k * width + x]) { mn = 0; break; }
      }
      if (mn && closed[y * width + x] < 190) {
        closed[y * width + x] = 190;
      }
    }
  }
  return closed;
}

/**
 * Compute flat colorized RGBA output from a line-art buffer and color hint buffer.
 */
export function computeColorizeMask(
  lineartRgba: Uint8Array | Uint8ClampedArray,
  hintsRgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  options: Partial<ColorizeMaskOptions> = {},
): Uint8Array {
  const opts = { ...DEFAULT_COLORIZE_MASK_OPTIONS, ...options };
  const n = width * height;
  const output = new Uint8Array(n * 4);
  if (width <= 0 || height <= 0) return output;

  const barrier = buildBarrierField(lineartRgba, width, height, opts.lineThreshold, opts.gapClosingPx);

  // Label 0 = unassigned, Label 1 = explicit transparent background, Labels >= 2 = palette colors
  const labels = new Uint16Array(n);
  const dist = new Uint32Array(n);
  dist.fill(0x7fffffff);

  const paletteR: number[] = [0, 0];
  const paletteG: number[] = [0, 0];
  const paletteB: number[] = [0, 0];
  const colorToLabel = new Map<number, number>();

  // Dial's bucketed priority queue (fast O(N) weighted Dijkstra for integer edge weights)
  const MAX_EDGE = 96;
  const BUCKET_COUNT = 256;
  const buckets: number[][] = Array.from({ length: BUCKET_COUNT }, () => []);
  let queued = 0;

  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const a = hintsRgba[i + 3];
    if (a < 64) continue;
    const r = hintsRgba[i];
    const g = hintsRgba[i + 1];
    const b = hintsRgba[i + 2];

    let label = 1;
    const isTransparentHint =
      a < 200 ||
      (opts.transparentHintRgb &&
        r === opts.transparentHintRgb[0] &&
        g === opts.transparentHintRgb[1] &&
        b === opts.transparentHintRgb[2]) ||
      (r === TRANSPARENT_SENTINEL[0] && g === TRANSPARENT_SENTINEL[1] && b === TRANSPARENT_SENTINEL[2]);

    if (!isTransparentHint) {
      // Quantize hint color slightly to keep label table compact
      const key = ((r & 0xfc) << 16) | ((g & 0xfc) << 8) | (b & 0xfc);
      const existing = colorToLabel.get(key);
      if (existing !== undefined) {
        label = existing;
      } else {
        label = paletteR.length;
        if (label < 65530) {
          paletteR.push(r);
          paletteG.push(g);
          paletteB.push(b);
          colorToLabel.set(key, label);
        } else {
          label = 2;
        }
      }
    }

    labels[p] = label;
    dist[p] = 0;
    buckets[0].push(p);
    queued++;
  }

  if (queued === 0) return output;

  const dx4 = [-1, 1, 0, 0];
  const dy4 = [0, 0, -1, 1];
  let curCost = 0;
  let remaining = queued;

  while (remaining > 0) {
    const bucket = buckets[curCost & (BUCKET_COUNT - 1)];
    if (bucket.length === 0) {
      curCost++;
      continue;
    }
    const p = bucket.pop()!;
    remaining--;
    if (dist[p] !== curCost) continue;

    const lbl = labels[p];
    const x = p % width;
    const y = (p - x) / width;

    for (let d = 0; d < 4; d++) {
      const nx = x + dx4[d];
      const ny = y + dy4[d];
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const np = ny * width + nx;
      const bVal = barrier[np];
      // Crossing open paper costs 1; crossing dense ink line costs up to MAX_EDGE
      const stepCost = bVal > 24 ? 1 + Math.round((bVal / 255) * (MAX_EDGE - 1)) : 1;
      const nextCost = curCost + stepCost;
      if (nextCost < dist[np]) {
        dist[np] = nextCost;
        labels[np] = lbl;
        buckets[nextCost & (BUCKET_COUNT - 1)].push(np);
        remaining++;
      }
    }
  }

  // Optional under-line edge expansion so fills tuck neatly behind anti-aliased line edges
  const expand = Math.max(0, Math.min(4, Math.round(opts.edgeExpandPx)));
  if (expand > 0) {
    let curLabels = labels;
    for (let pass = 0; pass < expand; pass++) {
      const nextLabels = new Uint16Array(curLabels);
      for (let y = 0; y < height; y++) {
        const row = y * width;
        for (let x = 0; x < width; x++) {
          const p = row + x;
          if (curLabels[p] >= 2 || barrier[p] < 40) continue;
          // If a line pixel touches a colored fill, tuck the fill color under the line
          for (let d = 0; d < 4; d++) {
            const nx = x + dx4[d];
            const ny = y + dy4[d];
            if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
            const nl = curLabels[ny * width + nx];
            if (nl >= 2) {
              nextLabels[p] = nl;
              break;
            }
          }
        }
      }
      curLabels = nextLabels;
    }
    labels.set(curLabels);
  }

  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const lbl = labels[p];
    if (lbl < 2) continue;
    output[i] = paletteR[lbl];
    output[i + 1] = paletteG[lbl];
    output[i + 2] = paletteB[lbl];
    output[i + 3] = 255;
  }

  return output;
}

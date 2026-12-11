/**
 * Narrow pocket absorption (細縫吸收) for reference-based fills.
 *
 * Where two lineart strokes converge or cross, they enclose thin slivers that a flood fill
 * cannot reach. A pocket is absorbed into the fill when it:
 *  - matches the seed colour like the flood itself (so it is "empty" in the reference),
 *  - is narrow everywhere (no (2r+1)² square fits inside it),
 *  - lies within about 2r px of the fill (only a line separates them),
 *  - does not touch the edge of the examined rect (it might continue beyond it).
 */
import { colorDistanceRgba } from './selection-mask';

type PixelBuffer = Uint8Array | Uint8ClampedArray;

/** Separable square sweep: dilate (any set) or erode (all set) with a (2r+1) window, clamped at edges. */
function sweepSquare(source: Uint8Array, w: number, h: number, radius: number, erode: boolean): Uint8Array {
  const scratch = new Uint8Array(source.length);
  const out = new Uint8Array(source.length);
  const pass = (src: Uint8Array, dst: Uint8Array, lines: number, length: number, lineStep: number, step: number) => {
    for (let line = 0; line < lines; line++) {
      const start = line * lineStep;
      let count = 0;
      let size = 0;
      for (let i = 0; i < Math.min(radius, length); i++) { count += src[start + i * step]; size++; }
      for (let i = 0; i < length; i++) {
        if (i + radius < length) { count += src[start + (i + radius) * step]; size++; }
        dst[start + i * step] = erode ? Number(count === size) : Number(count > 0);
        if (i >= radius) { count -= src[start + (i - radius) * step]; size--; }
      }
    }
  };
  pass(source, scratch, h, w, w, 1);
  pass(scratch, out, w, h, 1, w);
  return out;
}

export interface SliverAbsorbOptions {
  /** RGBA of the flood's seed pixel in the reference */
  seed: [number, number, number, number];
  tolerance: number;
  /** Half width in px: pockets thinner than 2r+1 px everywhere are absorbed */
  radius: number;
  /** Grow absorbed pockets by this many px (the bucket's expand) */
  expand?: number;
  /** Rect edges that are canvas edges: pockets may touch these */
  canvasEdges?: { left: boolean; top: boolean; right: boolean; bottom: boolean };
}

/**
 * Adds narrow pockets next to the fill to `mask` (0/255, w*h, same rect as `refPixels`).
 * Returns how many pixels were added.
 */
export function absorbNarrowPockets(
  refPixels: PixelBuffer, mask: Uint8Array, w: number, h: number, options: SliverAbsorbOptions,
): number {
  const radius = Math.max(1, Math.min(32, Math.round(options.radius)));
  const size = w * h;
  const [sr, sg, sb, sa] = options.seed;
  const candidate = new Uint8Array(size);
  const filled = new Uint8Array(size);
  let any = false;
  for (let i = 0, p = 0; i < size; i++, p += 4) {
    if (mask[i]) { filled[i] = 1; continue; }
    if (colorDistanceRgba(refPixels[p], refPixels[p + 1], refPixels[p + 2], refPixels[p + 3], sr, sg, sb, sa) <= options.tolerance) {
      candidate[i] = 1;
      any = true;
    }
  }
  if (!any) return 0;
  const core = sweepSquare(candidate, w, h, radius, true);
  const near = sweepSquare(filled, w, h, radius * 2, false);
  const edges = options.canvasEdges ?? { left: false, top: false, right: false, bottom: false };
  const queue = new Int32Array(size);
  const absorbed = new Uint8Array(size);
  let added = 0;
  for (let start = 0; start < size; start++) {
    if (candidate[start] !== 1) continue;
    // BFS one pocket; visited pixels are marked 2.
    let tail = 0;
    candidate[start] = 2;
    queue[tail++] = start;
    let wide = false;
    let open = false;
    let touches = false;
    for (let head = 0; head < tail; head++) {
      const i = queue[head];
      const x = i % w;
      const y = (i - x) / w;
      if (core[i]) wide = true;
      if (near[i]) touches = true;
      if ((x === 0 && !edges.left) || (x === w - 1 && !edges.right) ||
        (y === 0 && !edges.top) || (y === h - 1 && !edges.bottom)) open = true;
      if (x > 0 && candidate[i - 1] === 1) { candidate[i - 1] = 2; queue[tail++] = i - 1; }
      if (x < w - 1 && candidate[i + 1] === 1) { candidate[i + 1] = 2; queue[tail++] = i + 1; }
      if (y > 0 && candidate[i - w] === 1) { candidate[i - w] = 2; queue[tail++] = i - w; }
      if (y < h - 1 && candidate[i + w] === 1) { candidate[i + w] = 2; queue[tail++] = i + w; }
    }
    if (wide || open || !touches) continue;
    for (let k = 0; k < tail; k++) absorbed[queue[k]] = 1;
    added += tail;
  }
  if (!added) return 0;
  const grow = Math.max(0, Math.min(32, Math.round(options.expand ?? 0)));
  const paint = grow ? sweepSquare(absorbed, w, h, grow, false) : absorbed;
  added = 0;
  for (let i = 0; i < size; i++) {
    if (paint[i] && !mask[i]) { mask[i] = 255; added++; }
  }
  return added;
}

import { floodFillMagicWand, type SelectionMaskData } from '@atelier/shared';

/**
 * v1.6.0 round 3 — gap-closing flood fill (ColorDrop): a line drawing that is not quite closed still
 * fills only the shape the colour was dropped in.
 *
 * 1. Walls are pixels that differ from the seed colour by more than the tolerance.
 * 2. Every pixel gets its distance to the nearest wall (two-pass 3-4 chamfer transform, O(n)).
 * 3. The "core" is everything further than `gap` px from a wall: gaps up to 2 × gap px wide are shut.
 * 4. The core is flood-filled from the seed, then grown back towards the lines by gap + 1 px through
 *    similar pixels only, so the fill still reaches the lines without a halo.
 *
 * Never fills more than the plain contiguous fill (the result stays inside the seed's similar
 * region). Returns null when there is no core near the seed (the drop landed in a strip thinner
 * than the gap): the caller then falls back to the plain fill.
 */
/** Upper end of every gap-closing slider (bucket, ColorDrop, smart fill): gaps up to 2 × 32 px wide. */
export const GAP_CLOSING_MAX_PX = 32;
/** A gap setting as a whole number of px in 0..GAP_CLOSING_MAX_PX (anything unreadable is 0). */
export const clampGapPx = (gap: unknown) => {
  const n = Math.round(Number(gap));
  return Number.isFinite(n) ? Math.max(0, Math.min(GAP_CLOSING_MAX_PX, n)) : 0;
};
const INF = 0xffff;

/** In-place 3-4 chamfer transform of a field initialized to zero at walls and INF elsewhere. */
export function chamferDistanceTransform(dist: Uint16Array, width: number, height: number) {
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      let d = dist[i];
      if (!d) continue;
      if (x > 0) d = Math.min(d, dist[i - 1] + 3);
      if (y > 0) {
        d = Math.min(d, dist[i - width] + 3);
        if (x > 0) d = Math.min(d, dist[i - width - 1] + 4);
        if (x + 1 < width) d = Math.min(d, dist[i - width + 1] + 4);
      }
      dist[i] = d;
    }
  }
  for (let y = height - 1; y >= 0; y--) {
    const row = y * width;
    for (let x = width - 1; x >= 0; x--) {
      const i = row + x;
      let d = dist[i];
      if (!d) continue;
      if (x + 1 < width) d = Math.min(d, dist[i + 1] + 3);
      if (y + 1 < height) {
        d = Math.min(d, dist[i + width] + 3);
        if (x + 1 < width) d = Math.min(d, dist[i + width + 1] + 4);
        if (x > 0) d = Math.min(d, dist[i + width - 1] + 4);
      }
      dist[i] = d;
    }
  }
}

export function gapClosedFloodMask(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  seedX: number,
  seedY: number,
  tolerance: number,
  gap: number,
): SelectionMaskData | null {
  const g = clampGapPx(gap);
  if (g <= 0 || width <= 0 || height <= 0) return null;
  const sx = Math.round(seedX);
  const sy = Math.round(seedY);
  if (sx < 0 || sy < 0 || sx >= width || sy >= height) return null;
  const n = width * height;
  const similar = floodFillMagicWand(pixels, width, height, sx, sy, tolerance, false).data;
  if (!similar[sy * width + sx]) return null;

  // Distance to the nearest wall, in thirds of a pixel (3 = straight step, 4 = diagonal step)
  const dist = new Uint16Array(n);
  let walls = 0;
  for (let i = 0; i < n; i++) {
    if (similar[i]) dist[i] = INF;
    else walls++;
  }
  if (walls === 0) return null; // one colour everywhere: the plain fill already covers it
  chamferDistanceTransform(dist, width, height);
  const coreMin = g * 3;
  const isCore = (i: number) => dist[i] > coreMin;

  const mark = new Uint8Array(n); // 1 = filled, 2 = visited while looking for the core
  const queue = new Int32Array(n);

  // The drop may land close to a line: look for the nearest core pixel within 2 × gap steps
  let start = sy * width + sx;
  if (!isCore(start)) {
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    mark[start] = 2;
    const depth = new Uint8Array(n);
    let found = -1;
    while (head < tail && found < 0) {
      const i = queue[head++];
      if (depth[i] >= g * 2) continue;
      const x = i % width;
      const y = (i - x) / width;
      for (let dy = -1; dy <= 1 && found < 0; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const j = ny * width + nx;
          if (mark[j] || !similar[j]) continue;
          if (isCore(j)) { found = j; break; }
          mark[j] = 2;
          depth[j] = depth[i] + 1;
          queue[tail++] = j;
        }
      }
    }
    mark.fill(0);
    if (found < 0) return null;
    start = found;
  }

  // Flood the core (4-connected, so a diagonal pinch in the core does not leak)
  let head = 0;
  let tail = 0;
  queue[tail++] = start;
  mark[start] = 1;
  while (head < tail) {
    const i = queue[head++];
    const x = i % width;
    if (x > 0 && !mark[i - 1] && isCore(i - 1)) { mark[i - 1] = 1; queue[tail++] = i - 1; }
    if (x < width - 1 && !mark[i + 1] && isCore(i + 1)) { mark[i + 1] = 1; queue[tail++] = i + 1; }
    if (i >= width && !mark[i - width] && isCore(i - width)) { mark[i - width] = 1; queue[tail++] = i - width; }
    if (i + width < n && !mark[i + width] && isCore(i + width)) { mark[i + width] = 1; queue[tail++] = i + width; }
  }

  // A non-core neighbor bounds the chamfer distance by coreMin + 4. For a diagonally
  // adjacent, disconnected core, both intervening orthogonal pixels must be non-core.
  let boundary = 0;
  for (let q = 0; q < tail; q++) {
    const i = queue[q];
    if (dist[i] > coreMin + 4) continue;
    queue[q] = queue[boundary];
    queue[boundary++] = i;
  }
  // Grow back to the lines through similar pixels, gap + 1 rings (8-connected).
  let ringStart = 0;
  let ringEnd = boundary;
  for (let ring = 0; ring <= g; ring++) {
    const nextRingStart = tail;
    for (let q = ringStart; q < ringEnd; q++) {
      const i = queue[q];
      const x = i % width;
      const y = (i - x) / width;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if ((!dx && !dy) || nx < 0 || nx >= width) continue;
          const j = ny * width + nx;
          if (mark[j] || !similar[j]) continue;
          mark[j] = 1;
          queue[tail++] = j;
        }
      }
    }
    ringStart = nextRingStart;
    ringEnd = tail;
    if (ringStart === ringEnd) break;
  }

  const data = new Uint8Array(n);
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let q = 0; q < tail; q++) {
    const i = queue[q];
    data[i] = 255;
    const x = i % width;
    const y = (i - x) / width;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { data, width, height, bounds: { minX, minY, maxX, maxY }, activePixelCount: tail };
}

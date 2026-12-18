/**
 * AI Smart Enclose & Fill (智能閉合線稿填色 / Auto-Flatting Engine)
 *
 * Implements:
 * 1. Lasso-style boundary encirclement
 * 2. Reference layer lineart sampling (transparent or white-canvas lineart)
 * 3. Morphological gap-closing algorithm (bridges small line breaks)
 * 4. Dual-phase exterior flood isolation to capture fully or nearly closed regions
 * 5. Under-lineart expansion (dilation) to tuck fill under lineart borders seamlessly
 */

import { SelectionMaskData } from './selection-mask';

/** Upper end of the smart fill gap-closing slider (same as the bucket's), px. */
export const SMART_FILL_MAX_GAP_PX = 32;

export interface SmartFillOptions {
  gapClosingRadius?: number; // 0..SMART_FILL_MAX_GAP_PX px (gap bridging)
  expandRadius?: number; // 0..6 px (tuck under lineart)
  lineThreshold?: number; // 0..255 (line detection sensitivity)
  isWhiteBackgroundLineart?: boolean;
  /**
   * Sides of the passed buffer that are the canvas edge. The canvas edge closes lineart that runs
   * off the canvas, so areas there are not treated as outside.
   */
  canvasEdges?: { left?: boolean; top?: boolean; right?: boolean; bottom?: boolean };
}

type StrokePoint = { x: number; y: number };
type PixelBuffer = Uint8Array | Uint8ClampedArray;

export interface PaintUnfilledAreaOptions {
  brushRadius: number;
  gapClosingRadius?: number;
  expandRadius?: number;
  lineThreshold?: number;
  alphaThreshold?: number;
  isWhiteBackgroundLineart?: boolean;
  editPixels?: PixelBuffer;
}

function detectWhiteBackground(
  pixels: PixelBuffer, width: number, minX: number, minY: number, maxX: number, maxY: number,
): boolean {
  let opaqueWhite = 0;
  for (let x = minX; x <= maxX; x++) {
    for (const y of [minY, maxY]) {
      const i = (y * width + x) * 4;
      if (pixels[i + 3] > 240 && Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) > 245) opaqueWhite++;
    }
  }
  return opaqueWhite > (maxX - minX + 1) * 2 * 0.6;
}

/** Even-odd scanline rasterization of a closed polygon, sampled at pixel centres (matches pointInPolygon). */
export function rasterizePolygonEvenOdd(
  points: Array<{ x: number; y: number }>, originX: number, originY: number, w: number, h: number,
): Uint8Array {
  const mask = new Uint8Array(w * h);
  const n = points.length;
  if (n < 3) return mask;
  const crossings: number[] = [];
  for (let by = 0; by < h; by++) {
    const y = originY + by + 0.5;
    crossings.length = 0;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const yi = points[i].y, yj = points[j].y;
      if ((yi > y) === (yj > y)) continue;
      const xi = points[i].x, xj = points[j].x;
      crossings.push(((xj - xi) * (y - yi)) / (yj - yi) + xi);
    }
    if (crossings.length < 2) continue;
    crossings.sort((a, b) => a - b);
    const row = by * w;
    for (let k = 0; k + 1 < crossings.length; k += 2) {
      // Pixel centre cx is inside when crossings[k] <= cx < crossings[k + 1].
      const from = Math.max(0, Math.ceil(crossings[k] - originX - 0.5));
      const to = Math.min(w - 1, Math.ceil(crossings[k + 1] - originX - 0.5) - 1);
      if (from <= to) mask.fill(1, row + from, row + to + 1);
    }
  }
  return mask;
}

/**
 * Executes AI Smart Enclose & Fill on a reference lineart layer.
 *
 * Everything enclosed by lineart inside the lasso is filled. Gap closing only decides which
 * areas count as "outside"; narrow wedges and slivers between close lines are then claimed by
 * whichever side reaches them first, so they no longer stay white.
 *
 * Runs in O(pixels): scanline lasso, separable gap closing, BFS floods.
 *
 * @param lassoPoints Polygonal path drawn by the artist encircling the target region
 * @param refPixels RGBA flat pixel buffer of the reference lineart layer
 * @param width Canvas width
 * @param height Canvas height
 * @param options Smart fill tuning options (gap closing, under-line expansion)
 * @param onProgress Optional progress callback, 0..1
 */
export function computeSmartEncloseFillMask(
  lassoPoints: Array<{ x: number; y: number }>,
  refPixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  options: SmartFillOptions = {},
  onProgress?: (fraction: number) => void,
): SelectionMaskData {
  const {
    gapClosingRadius = 4,
    expandRadius = 2,
    lineThreshold = 180,
    isWhiteBackgroundLineart,
    canvasEdges,
  } = options;

  const empty = (): SelectionMaskData => ({
    width,
    height,
    data: new Uint8Array(width * height),
    bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    activePixelCount: 0,
  });
  if (lassoPoints.length < 3) return empty();

  // 1. Lasso bounding box with safety padding for gap closing & expansion
  const padding = Math.max(8, (gapClosingRadius + expandRadius) * 2);
  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;
  for (const pt of lassoPoints) {
    if (pt.x < minX) minX = Math.floor(pt.x);
    if (pt.y < minY) minY = Math.floor(pt.y);
    if (pt.x > maxX) maxX = Math.ceil(pt.x);
    if (pt.y > maxY) maxY = Math.ceil(pt.y);
  }
  const bMinX = Math.max(0, minX - padding);
  const bMinY = Math.max(0, minY - padding);
  const bMaxX = Math.min(width - 1, maxX + padding);
  const bMaxY = Math.min(height - 1, maxY + padding);
  const bW = bMaxX - bMinX + 1;
  const bH = bMaxY - bMinY + 1;
  const bSize = bW * bH;
  if (bW <= 0 || bH <= 0) return empty();
  onProgress?.(0.02);

  // 2. Lineart mask (1 = line). Opaque white references need contrast detection, not alpha.
  const whiteBackground = isWhiteBackgroundLineart ?? detectWhiteBackground(refPixels, width, bMinX, bMinY, bMaxX, bMaxY);
  const contrastMin = Math.max(8, (255 - lineThreshold) * 0.2);
  const lineMask = new Uint8Array(bSize);
  for (let by = 0; by < bH; by++) {
    let p = ((bMinY + by) * width + bMinX) * 4;
    const row = by * bW;
    for (let bx = 0; bx < bW; bx++, p += 4) {
      const a = refPixels[p + 3];
      let isLine: boolean;
      if (whiteBackground) {
        // Pale coloured and antialiased strokes still form a boundary on white.
        isLine = (255 - Math.min(refPixels[p], refPixels[p + 1], refPixels[p + 2])) * a / 255 >= contrastMin;
      } else {
        // Transparent lineart: any visible ink stroke
        isLine = a > 30 && (a > 80 || 0.299 * refPixels[p] + 0.587 * refPixels[p + 1] + 0.114 * refPixels[p + 2] < lineThreshold);
      }
      if (isLine) lineMask[row + bx] = 1;
    }
  }
  onProgress?.(0.15);

  // 3. Gap closing (separable dilation then erosion): seals small line breaks so colour does not leak.
  const closedLineMask = closeBarriers(lineMask, bW, bH, Math.max(0, Math.min(SMART_FILL_MAX_GAP_PX, Math.round(gapClosingRadius))));
  onProgress?.(0.35);

  // 4. Lasso polygon
  const inLasso = rasterizePolygonEvenOdd(lassoPoints, bMinX, bMinY, bW, bH);
  onProgress?.(0.45);

  // 5. Exterior: open pixels (in the closed lineart) connected to the box edge or outside the lasso.
  const EXTERIOR = 1;
  const FILL = 2;
  const label = new Uint8Array(bSize);
  const queue = new Int32Array(bSize);
  let tail = 0;
  // The box edge is open unless it is also the canvas edge.
  const openLeft = !(canvasEdges?.left && bMinX === 0);
  const openTop = !(canvasEdges?.top && bMinY === 0);
  const openRight = !(canvasEdges?.right && bMaxX === width - 1);
  const openBottom = !(canvasEdges?.bottom && bMaxY === height - 1);
  for (let i = 0; i < bSize; i++) {
    if (closedLineMask[i]) continue;
    const x = i % bW;
    if (!inLasso[i] || (openLeft && x === 0) || (openRight && x === bW - 1) ||
      (openTop && i < bW) || (openBottom && i >= bSize - bW)) {
      label[i] = EXTERIOR;
      queue[tail++] = i;
    }
  }
  const floodClosed = (from: number, value: number) => {
    for (let head = from; head < tail; head++) {
      const i = queue[head];
      const x = i % bW;
      if (x > 0 && !label[i - 1] && !closedLineMask[i - 1]) { label[i - 1] = value; queue[tail++] = i - 1; }
      if (x < bW - 1 && !label[i + 1] && !closedLineMask[i + 1]) { label[i + 1] = value; queue[tail++] = i + 1; }
      if (i >= bW && !label[i - bW] && !closedLineMask[i - bW]) { label[i - bW] = value; queue[tail++] = i - bW; }
      if (i < bSize - bW && !label[i + bW] && !closedLineMask[i + bW]) { label[i + bW] = value; queue[tail++] = i + bW; }
    }
  };
  floodClosed(0, EXTERIOR);
  onProgress?.(0.6);

  // 6. Enclosed core: open pixels inside the lasso that the exterior cannot reach.
  for (let i = 0; i < bSize; i++) {
    if (!label[i] && !closedLineMask[i]) {
      label[i] = FILL;
      queue[tail++] = i;
    }
  }

  // 7. Competing flood through every non-line pixel (including the pixels gap closing covered):
  //    the exterior and the enclosed areas grow at the same speed, so bridged gaps split halfway,
  //    while wedges where two lines converge go to the region they open into.
  for (let head = 0; head < tail; head++) {
    const i = queue[head];
    const value = label[i];
    const x = i % bW;
    if (x > 0 && !label[i - 1] && !lineMask[i - 1]) { label[i - 1] = value; queue[tail++] = i - 1; }
    if (x < bW - 1 && !label[i + 1] && !lineMask[i + 1]) { label[i + 1] = value; queue[tail++] = i + 1; }
    if (i >= bW && !label[i - bW] && !lineMask[i - bW]) { label[i - bW] = value; queue[tail++] = i - bW; }
    if (i < bSize - bW && !label[i + bW] && !lineMask[i + bW]) { label[i + bW] = value; queue[tail++] = i + bW; }
  }
  onProgress?.(0.75);

  // 8. Pockets nobody reached (thin cells sealed entirely by gap closing) lie fully inside the lasso
  //    and are enclosed by lineart, so they are filled too.
  for (let i = 0; i < bSize; i++) {
    if (!label[i] && !lineMask[i]) label[i] = FILL;
  }

  // 9. Under-lineart expansion: grow the fill into line pixels inside the lasso (an octagonal
  //    approximation of a disc, alternating 4- and 8-neighbour steps), hiding antialiased fringes.
  //    The far side of each line grows at the same time, so the fill stops at the middle of a
  //    line and never tints its outer edge.
  const expRad = Math.max(0, Math.min(6, Math.round(expandRadius)));
  if (expRad > 0) {
    const UNDER = 3;
    const BLOCKED = 4;
    const touchesLine = (i: number) => {
      const x = i % bW;
      return (x > 0 && lineMask[i - 1] === 1) || (x < bW - 1 && lineMask[i + 1] === 1) ||
        (i >= bW && lineMask[i - bW] === 1) || (i < bSize - bW && lineMask[i + bW] === 1);
    };
    let fillFront: number[] = [];
    let otherFront: number[] = [];
    for (let i = 0; i < bSize; i++) {
      if (lineMask[i] || !touchesLine(i)) continue;
      if (label[i] === FILL) fillFront.push(i);
      else otherFront.push(i);
    }
    const grow = (front: number[], value: number, diagonal: boolean) => {
      const next: number[] = [];
      for (const i of front) {
        const x = i % bW;
        const y = (i - x) / bW;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= bH) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            if (dx && dy && !diagonal) continue;
            const nx = x + dx;
            if (nx < 0 || nx >= bW) continue;
            const n = ny * bW + nx;
            if (label[n] || !lineMask[n]) continue;
            label[n] = value;
            next.push(n);
          }
        }
      }
      return next;
    };
    for (let step = 0; step < expRad && (fillFront.length || otherFront.length); step++) {
      const diagonal = step % 2 === 1;
      fillFront = grow(fillFront, UNDER, diagonal);
      otherFront = grow(otherFront, BLOCKED, diagonal);
    }
    for (let i = 0; i < bSize; i++) {
      if (label[i] === UNDER && inLasso[i]) label[i] = FILL;
    }
  }
  onProgress?.(0.9);

  // 10. Write the mask (only inside the lasso)
  const result = empty();
  const finalMask = result.data;
  let resMinX = width;
  let resMinY = height;
  let resMaxX = 0;
  let resMaxY = 0;
  let activeCount = 0;
  for (let by = 0; by < bH; by++) {
    const row = by * bW;
    const gy = bMinY + by;
    let rowHit = false;
    for (let bx = 0; bx < bW; bx++) {
      if (label[row + bx] !== FILL || !inLasso[row + bx]) continue;
      const gx = bMinX + bx;
      finalMask[gy * width + gx] = 255;
      activeCount++;
      rowHit = true;
      if (gx < resMinX) resMinX = gx;
      if (gx > resMaxX) resMaxX = gx;
    }
    if (rowHit) {
      if (gy < resMinY) resMinY = gy;
      resMaxY = gy;
    }
  }
  onProgress?.(1);
  if (activeCount) {
    result.bounds = { minX: resMinX, minY: resMinY, maxX: resMaxX, maxY: resMaxY };
    result.activePixelCount = activeCount;
  }
  return result;
}

/** Inclusive canvas coordinates for the fill solver and its reference readback. */
export function getPaintUnfilledAreaBounds(
  strokePoints: StrokePoint[],
  width: number,
  height: number,
  { brushRadius, gapClosingRadius = 0, expandRadius = 0 }: PaintUnfilledAreaOptions,
): SelectionMaskData['bounds'] | null {
  const padding = Math.max(1, brushRadius) + Math.max(64,
    Math.min(6, Math.abs(expandRadius)) + Math.max(0, Math.min(SMART_FILL_MAX_GAP_PX, gapClosingRadius)) * 2 + 8);
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const { x, y } of strokePoints) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  const minX = Math.max(0, Math.floor(left - padding));
  const minY = Math.max(0, Math.floor(top - padding));
  const maxX = Math.min(width - 1, Math.ceil(right + padding));
  const maxY = Math.min(height - 1, Math.ceil(bottom + padding));
  return minX <= maxX && minY <= maxY ? { minX, minY, maxX, maxY } : null;
}

function closeBarriers(barriers: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  if (!radius) return barriers;
  const scratch = new Uint8Array(barriers.length);
  const closed = new Uint8Array(barriers.length);

  function sweep(
    source: Uint8Array, target: Uint8Array, lines: number, length: number, lineStep: number, step: number, erode: boolean,
  ) {
    for (let line = 0; line < lines; line++) {
      const start = line * lineStep;
      let count = 0;
      let windowSize = 0;
      for (let i = 0; i < Math.min(radius, length); i++) {
        count += source[start + i * step];
        windowSize++;
      }
      for (let i = 0; i < length; i++) {
        if (i + radius < length) {
          count += source[start + (i + radius) * step];
          windowSize++;
        }
        target[start + i * step] = Number(erode ? count === windowSize : count > 0);
        if (i >= radius) {
          count -= source[start + (i - radius) * step];
          windowSize--;
        }
      }
    }
  }

  sweep(barriers, scratch, height, width, width, 1, false);
  sweep(scratch, closed, width, height, 1, width, false);
  sweep(closed, scratch, height, width, width, 1, true);
  sweep(scratch, closed, width, height, 1, width, true);
  for (let i = 0; i < closed.length; i++) closed[i] |= barriers[i];
  return closed;
}

/** Rasterize the union of segment capsules as horizontal spans, including the round ends. */
function rasterizeBrush(
  points: StrokePoint[], bounds: SelectionMaskData['bounds'], width: number, height: number,
  radius: number, spans: Int32Array,
): Uint8Array {
  const radiusSq = radius * radius;
  const brush = new Uint8Array(spans.length);
  const { minX, minY } = bounds;
  for (let i = 0; i < points.length; i++) {
    const a = points[Math.max(0, i - 1)];
    const b = points[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSq = dx * dx + dy * dy;
    if (i > 0 && !lengthSq) continue;
    const length = Math.sqrt(lengthSq);
    const nx = length ? (-dy / length) * radius : 0;
    const ny = length ? (dx / length) * radius : 0;
    const first = Math.max(minY, Math.ceil(Math.min(a.y, b.y) - radius));
    const last = Math.min(minY + height - 1, Math.floor(Math.max(a.y, b.y) + radius));
    for (let y = first; y <= last; y++) {
      let left = Infinity, right = -Infinity;
      const da = y - a.y;
      const db = y - b.y;
      if (da * da <= radiusSq) {
        const half = Math.sqrt(radiusSq - da * da);
        left = a.x - half;
        right = a.x + half;
      }
      if (db * db <= radiusSq) {
        const half = Math.sqrt(radiusSq - db * db);
        left = Math.min(left, b.x - half);
        right = Math.max(right, b.x + half);
      }
      if (dy !== 0) {
        for (let side = -1; side <= 1; side += 2) {
          const t = (da - side * ny) / dy;
          if (t < 0 || t > 1) continue;
          const x = a.x + t * dx + side * nx;
          left = Math.min(left, x);
          right = Math.max(right, x);
        }
      }
      // The capsule is convex. Only the two endpoints of each span need a distance check.
      if (left > right) continue;
      const inside = (x: number) => {
        const ax = x - a.x;
        const t = lengthSq ? Math.max(0, Math.min(1, (ax * dx + da * dy) / lengthSq)) : 0;
        return (ax - t * dx) ** 2 + (da - t * dy) ** 2 <= radiusSq;
      };
      let start = Math.max(minX, Math.floor(left));
      let end = Math.min(minX + width - 1, Math.ceil(right));
      while (start <= end && !inside(start)) start++;
      while (end >= start && !inside(end)) end--;
      if (start > end) continue;
      const row = (y - minY) * width;
      spans[row + start - minX]++;
      if (end - minX + 1 < width) spans[row + end - minX + 1]--;
    }
  }
  for (let y = 0; y < height; y++) {
    let coverage = 0;
    for (let i = y * width; i < (y + 1) * width; i++) {
      coverage += spans[i];
      brush[i] = Number(coverage > 0);
    }
  }
  return brush;
}

export function computePaintUnfilledAreaMask(
  strokePoints: StrokePoint[],
  refPixels: PixelBuffer,
  width: number,
  height: number,
  options: PaintUnfilledAreaOptions,
): SelectionMaskData {
  const result: SelectionMaskData = {
    width, height, data: new Uint8Array(width * height),
    bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 }, activePixelCount: 0,
  };
  const roi = getPaintUnfilledAreaBounds(strokePoints, width, height, options);
  if (!roi) return result;

  const { minX, minY, maxX, maxY } = roi;
  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  const size = w * h;
  const {
    gapClosingRadius = 0, expandRadius = 0, alphaThreshold = 30, lineThreshold = 180, editPixels,
  } = options;
  const white = options.isWhiteBackgroundLineart ?? detectWhiteBackground(refPixels, width, minX, minY, maxX, maxY);
  const contrast = Math.max(8, (255 - lineThreshold) * 0.2);
  const barriers = new Uint8Array(size);
  const editFilled = editPixels ? new Uint8Array(size) : null;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = ((minY + y) * width + minX + x) * 4;
      const alpha = refPixels[i + 3];
      const editAlpha = editPixels?.[i + 3] ?? 0;
      const isEditFilled = white ? editAlpha > 0 : editAlpha > alphaThreshold;
      if (editFilled && isEditFilled) editFilled[y * w + x] = 1;
      barriers[y * w + x] = Number(white
        ? (255 - Math.min(refPixels[i], refPixels[i + 1], refPixels[i + 2])) * alpha / 255 >= contrast || isEditFilled
        : alpha > alphaThreshold || isEditFilled);
    }
  }
  const closed = closeBarriers(barriers, w, h, Math.max(0, Math.min(SMART_FILL_MAX_GAP_PX, Math.round(gapClosingRadius))));
  const queue = new Int32Array(size);
  const brush = rasterizeBrush(strokePoints, roi, w, h, Math.max(1, options.brushRadius), queue);
  const exterior = new Uint8Array(size);
  let filled: Uint8Array = new Uint8Array(size);
  let tail = 0;

  function enqueue(i: number, visited: Uint8Array, blocked?: Uint8Array) {
    if (closed[i] || visited[i] || blocked?.[i]) return;
    visited[i] = 1;
    queue[tail++] = i;
  }

  function flood(visited: Uint8Array, blocked?: Uint8Array) {
    for (let head = 0; head < tail; head++) {
      const i = queue[head];
      const x = i % w;
      if (x > 0) enqueue(i - 1, visited, blocked);
      if (x < w - 1) enqueue(i + 1, visited, blocked);
      if (i >= w) enqueue(i - w, visited, blocked);
      if (i < size - w) enqueue(i + w, visited, blocked);
    }
  }

  for (let x = 0; x < w; x++) {
    enqueue(x, exterior);
    enqueue(size - w + x, exterior);
  }
  for (let row = w; row < size - w; row += w) {
    enqueue(row, exterior);
    enqueue(row + w - 1, exterior);
  }
  flood(exterior);

  tail = 0;
  for (let i = 0; i < size; i++) {
    if (brush[i]) enqueue(i, filled, exterior);
  }
  if (!tail) return result;
  flood(filled, exterior);

  const steps = Math.min(6, Math.round(Math.abs(expandRadius)));
  if (steps) {
    let next = brush;
    const expand = expandRadius > 0;
    for (let step = 0; step < steps; step++) {
      for (let i = 0; i < size; i++) {
        const x = i % w;
        const left = x > 0 && filled[i - 1];
        const right = x < w - 1 && filled[i + 1];
        const up = i >= w && filled[i - w];
        const down = i < size - w && filled[i + w];
        // Tuck under lineart barriers without entering open exterior, another pocket, or already-filled edit pixels.
        next[i] = Number(expand
          ? filled[i] || (closed[i] && !exterior[i] && !editFilled?.[i] && (left || right || up || down))
          : filled[i] && left && right && up && down);
      }
      [filled, next] = [next, filled];
    }
  }

  const bounds = { minX: width, minY: height, maxX: 0, maxY: 0 };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!filled[y * w + x]) continue;
      const gx = minX + x;
      const gy = minY + y;
      result.data[gy * width + gx] = 255;
      result.activePixelCount++;
      bounds.minX = Math.min(bounds.minX, gx);
      bounds.minY = Math.min(bounds.minY, gy);
      bounds.maxX = Math.max(bounds.maxX, gx);
      bounds.maxY = Math.max(bounds.maxY, gy);
    }
  }
  if (result.activePixelCount) result.bounds = bounds;
  return result;
}

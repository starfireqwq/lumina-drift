import {
  SparseSelectionMask, SPARSE_MASK_PIXEL_THRESHOLD, sparseMaskData, restoreSparseSnapshot,
  readSelectionMaskRect, featherDenseMask, decompressTileBuffer, evaluateDynamicChannel, type BrushDynamicChannel, type SelectionMaskData, type SelectionSnapshot } from '@atelier/shared';

export type SelectionCombineOpMode = 'replace' | 'add' | 'subtract' | 'intersect';

export function computeMarqueeRect(
  start: { x: number; y: number },
  current: { x: number; y: number },
  options?: { square?: boolean; fromCenter?: boolean },
): { x: number; y: number; width: number; height: number } {
  let dx = current.x - start.x;
  let dy = current.y - start.y;
  if (options?.square) {
    const size = Math.max(Math.abs(dx), Math.abs(dy));
    dx = Math.sign(dx) * size;
    dy = Math.sign(dy) * size;
  }
  const width = Math.abs(dx);
  const height = Math.abs(dy);
  if (options?.fromCenter) {
    return { x: start.x - width, y: start.y - height, width: width * 2, height: height * 2 };
  }
  return { x: start.x + Math.min(0, dx), y: start.y + Math.min(0, dy), width, height };
}

export function computeMaskBoundsAndCount(
  data: Uint8Array,
  width: number,
  height: number,
): SelectionMaskData {
  let activePixelCount = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      if (data[rowOff + x] > 0) {
        activePixelCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return {
    width,
    height,
    data,
    activePixelCount,
    bounds: activePixelCount > 0 ? { minX, minY, maxX, maxY } : { minX: 0, minY: 0, maxX: 0, maxY: 0 },
  };
}

/**
 * Merges a new mask into the current one: 'add' keeps the larger coverage per pixel, 'subtract' removes the
 * new mask's coverage, 'intersect' keeps the smaller one (so soft edges stay soft and a shape cut with
 * itself does not change). With nothing selected everything is open to paint, so 'intersect' is the new mask.
 */
export function combineSelectionMasks(
  prev: SelectionMaskData | null,
  next: SelectionMaskData,
  mode: SelectionCombineOpMode,
): SelectionMaskData {
  const w = next.width;
  const h = next.height;
  if (w * h > SPARSE_MASK_PIXEL_THRESHOLD) {
    const b = next.sparse ?? SparseSelectionMask.fromDense(next.data, w, h);
    if (mode === 'replace' || !prev?.activePixelCount) {
      return sparseMaskData(mode === 'subtract' ? new SparseSelectionMask(w, h) : b.clone());
    }
    const a = prev.sparse ?? SparseSelectionMask.fromDense(prev.data, w, h);
    return sparseMaskData(a.combine(b, mode));
  }
  if (mode === 'replace' || !prev || prev.activePixelCount === 0) {
    if (mode === 'subtract') {
      return {
        width: w,
        height: h,
        data: new Uint8Array(w * h),
        activePixelCount: 0,
        bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
      };
    }
    return next;
  }
  // Outside the shared area nothing stays selected
  const data = mode === 'intersect' ? new Uint8Array(w * h) : new Uint8Array(prev.data);
  const scan =
    mode === 'intersect'
      ? {
          minX: Math.max(prev.bounds.minX, next.bounds.minX),
          minY: Math.max(prev.bounds.minY, next.bounds.minY),
          maxX: Math.min(prev.bounds.maxX, next.bounds.maxX),
          maxY: Math.min(prev.bounds.maxY, next.bounds.maxY),
        }
      : mode === 'add'
      ? {
          minX: Math.min(prev.bounds.minX, next.bounds.minX),
          minY: Math.min(prev.bounds.minY, next.bounds.minY),
          maxX: Math.max(prev.bounds.maxX, next.bounds.maxX),
          maxY: Math.max(prev.bounds.maxY, next.bounds.maxY),
        }
      : prev.bounds;

  let count = 0;
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = Math.max(0, scan.minY); y <= Math.min(h - 1, scan.maxY); y++) {
    for (let x = Math.max(0, scan.minX); x <= Math.min(w - 1, scan.maxX); x++) {
      const i = y * w + x;
      const v =
        mode === 'add'
          ? Math.max(data[i], next.data[i])
          : mode === 'intersect'
          ? Math.min(prev.data[i], next.data[i])
          : Math.round(data[i] * (1 - next.data[i] / 255));
      data[i] = v;
      if (v > 0) {
        count++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return {
    width: w,
    height: h,
    data,
    activePixelCount: count,
    bounds: count > 0 ? { minX, minY, maxX, maxY } : { minX: 0, minY: 0, maxX: 0, maxY: 0 },
  };
}

/** A saved selection as a whole-canvas mask; what lies outside a canvas that is smaller now is cut off */
export function expandSelectionSnapshot(snap: SelectionSnapshot, width: number, height: number): SelectionMaskData {
  if (width * height > SPARSE_MASK_PIXEL_THRESHOLD || snap.width * snap.height > SPARSE_MASK_PIXEL_THRESHOLD) {
    return sparseMaskData(restoreSparseSnapshot(snap, width, height));
  }
  const full = new Uint8Array(width * height);
  const { minX, minY, maxX, maxY } = snap.bounds;
  const bw = Math.max(1, maxX - minX + 1);
  const bh = Math.max(1, maxY - minY + 1);
  const raw = snap.compression === 'lz4' ? decompressTileBuffer(snap.data, 'lz4', bw * bh) : snap.data;
  const copyW = Math.min(bw, width - minX);
  const copyH = Math.min(bh, height - minY);
  if (copyW > 0) {
    for (let y = 0; y < copyH; y++) full.set(raw.subarray(y * bw, y * bw + copyW), (minY + y) * width + minX);
  }
  return copyW === bw && copyH === bh
    ? { width, height, data: full, bounds: { ...snap.bounds }, activePixelCount: snap.activePixelCount }
    : computeMaskBoundsAndCount(full, width, height);
}

/** Radius the quick mask paints with at this pressure (0–1), as thin as the brush itself would get; null: no pressure */
export function maskBrushRadius(brush: { size: number; minSize?: number; dynamics?: { size?: BrushDynamicChannel } }, pressure: number | null): number {
  const full = brush.size / 2;
  if (pressure === null) return Math.max(0.5, full);
  const least = Math.min(brush.size, brush.minSize ?? brush.size) / Math.max(1, brush.size);
  const size = brush.dynamics?.size;
  const share = size
    ? evaluateDynamicChannel({ pressure: size.pressure, pressureCurve: size.pressureCurve, min: size.min ?? least }, { pressure, tilt: 1, velocity: 0, rand: 0 }, 1)
    : least + (1 - least) * pressure;
  return Math.max(0.5, full * share);
}

export function rasterizeRectMask(
  x: number,
  y: number,
  width: number,
  height: number,
  canvasWidth: number,
  canvasHeight: number,
): SelectionMaskData {

  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(canvasWidth, Math.floor(x + width));
  const y1 = Math.min(canvasHeight, Math.floor(y + height));
  if (canvasWidth * canvasHeight > SPARSE_MASK_PIXEL_THRESHOLD) {
    const sparse = new SparseSelectionMask(canvasWidth, canvasHeight);
    sparse.fillRect(x0, y0, x1 - x0, y1 - y0, 255);
    return sparseMaskData(sparse);
  }
  const data = new Uint8Array(canvasWidth * canvasHeight);
  if (x1 <= x0 || y1 <= y0) {
    return {
      width: canvasWidth,
      height: canvasHeight,
      data,
      activePixelCount: 0,
      bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    };
  }
  for (let py = y0; py < y1; py++) {
    data.fill(255, py * canvasWidth + x0, py * canvasWidth + x1);
  }
  return {
    width: canvasWidth,
    height: canvasHeight,
    data,
    activePixelCount: (x1 - x0) * (y1 - y0),
    bounds: { minX: x0, minY: y0, maxX: x1 - 1, maxY: y1 - 1 },
  };
}

export function rasterizeEllipseMask(
  x: number,
  y: number,
  width: number,
  height: number,
  canvasWidth: number,
  canvasHeight: number,
  antialias = false,
): SelectionMaskData {
  if (canvasWidth * canvasHeight > SPARSE_MASK_PIXEL_THRESHOLD) {
    const sparse = new SparseSelectionMask(canvasWidth, canvasHeight);
    const left = Math.max(0, Math.floor(x)), right = Math.min(canvasWidth, Math.ceil(x + width));
    const bottom = Math.min(canvasHeight, Math.ceil(y + height));
    if (right > left) for (let top = Math.max(0, Math.floor(y)); top < bottom;) {
      const h = Math.min(256 - top % 256, bottom - top);
      const strip = rasterizeEllipseMask(x - left, y - top, width, height, right - left, h, antialias);
      sparse.writeRect(left, top, right - left, h, strip.data);
      top += h;
    }
    return sparseMaskData(sparse);
  }
  const data = new Uint8Array(canvasWidth * canvasHeight);
  const rx = width / 2;
  const ry = height / 2;
  if (rx <= 0 || ry <= 0) {
    return {
      width: canvasWidth,
      height: canvasHeight,
      data,
      activePixelCount: 0,
      bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    };
  }
  const cx = x + rx;
  const cy = y + ry;
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(canvasWidth, Math.ceil(x + width));
  const y1 = Math.min(canvasHeight, Math.ceil(y + height));

  let count = 0;
  let minX = canvasWidth;
  let minY = canvasHeight;
  let maxX = -1;
  let maxY = -1;

  for (let py = y0; py < y1; py++) {
    const dy = (py + 0.5 - cy) / ry;
    const dy2 = dy * dy;
    if (!antialias && dy2 > 1) continue;
    const rowOff = py * canvasWidth;
    for (let px = x0; px < x1; px++) {
      const dx = (px + 0.5 - cx) / rx;
      const coverage = antialias ? ellipsePixelCoverage(px + 0.5 - cx, py + 0.5 - cy, rx, ry) : (dx * dx + dy2 <= 1 ? 255 : 0);
      if (coverage > 0) {
        data[rowOff + px] = coverage;
        count++;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
    }
  }
  return {
    width: canvasWidth,
    height: canvasHeight,
    data,
    activePixelCount: count,
    bounds: count > 0 ? { minX, minY, maxX, maxY } : { minX: 0, minY: 0, maxX: 0, maxY: 0 },
  };
}

function ellipsePixelCoverage(x: number, y: number, rx: number, ry: number): number {
  const farX = (Math.abs(x) + 0.375) / rx;
  const farY = (Math.abs(y) + 0.375) / ry;
  if (farX * farX + farY * farY <= 1) return 255;
  const nearX = Math.max(0, Math.abs(x) - 0.375) / rx;
  const nearY = Math.max(0, Math.abs(y) - 0.375) / ry;
  if (nearX * nearX + nearY * nearY > 1) return 0;

  let hits = 0;
  for (let sy = 0; sy < 4; sy++) {
    const dy = (y + (sy - 1.5) / 4) / ry;
    for (let sx = 0; sx < 4; sx++) {
      const dx = (x + (sx - 1.5) / 4) / rx;
      if (dx * dx + dy * dy <= 1) hits++;
    }
  }
  return Math.round(hits * 255 / 16);
}

export function computeMaskBoundsAndCountInRect(
  data: Uint8Array,
  width: number,
  height: number,
  rect: { minX: number; minY: number; maxX: number; maxY: number },
): SelectionMaskData {
  const x0 = Math.max(0, rect.minX);
  const y0 = Math.max(0, rect.minY);
  const x1 = Math.min(width - 1, rect.maxX);
  const y1 = Math.min(height - 1, rect.maxY);
  let activePixelCount = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = y0; y <= y1; y++) {
    const rowOff = y * width;
    for (let x = x0; x <= x1; x++) {
      if (data[rowOff + x] > 0) {
        activePixelCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return {
    width,
    height,
    data,
    activePixelCount,
    bounds: activePixelCount > 0 ? { minX, minY, maxX, maxY } : { minX: 0, minY: 0, maxX: 0, maxY: 0 },
  };
}

export function applySelectionPostProcess(mask: SelectionMaskData, featherRadius: number): SelectionMaskData {
  if (!(featherRadius >= 1) || !Number.isFinite(featherRadius) || mask.activePixelCount <= 0) return mask;
  if (mask.sparse) return sparseMaskData(mask.sparse.feather(featherRadius));
  const r = Math.round(featherRadius);
  const { data, width, height, bounds } = mask;
  const pad = r * 3;
  const feathered = featherMaskBuffer(data, width, height, r, bounds);
  return computeMaskBoundsAndCountInRect(feathered, width, height, {
    minX: Math.max(0, bounds.minX - pad),
    minY: Math.max(0, bounds.minY - pad),
    maxX: Math.min(width - 1, bounds.maxX + pad),
    maxY: Math.min(height - 1, bounds.maxY + pad),
  });
}

export function readMaskSubRect(
  mask: SelectionMaskData | null,
  x: number,
  y: number,
  width: number,
  height: number,
): Uint8Array | null {
  if (!mask || mask.activePixelCount <= 0) return null;
  return readSelectionMaskRect(mask, x, y, width, height);
}

/**
 * Applies a sub-rectangle mask patch onto an existing canvas selection mask.
 * - 'replace': overwrites only the target rect (allowing tiled writes across large canvases).
 * - 'add': takes max(existing, patch) within rect.
 * - 'subtract': attenuates existing coverage by (1 - patch / 255) within rect.
 * - 'intersect': takes min(existing, patch) within rect; outside it nothing changes.
 */
export function applyMaskRectPatch(
  prev: SelectionMaskData | null,
  canvasWidth: number,
  canvasHeight: number,
  x: number,
  y: number,
  width: number,
  height: number,
  patch: Uint8Array,
  mode: SelectionCombineOpMode = 'replace',
): SelectionMaskData {
  if (canvasWidth * canvasHeight > SPARSE_MASK_PIXEL_THRESHOLD) {
    const sparse = prev?.sparse?.clone() ?? (prev ? SparseSelectionMask.fromDense(prev.data, canvasWidth, canvasHeight)
      : new SparseSelectionMask(canvasWidth, canvasHeight));
    if (mode === 'replace') sparse.writeRect(x, y, width, height, patch);
    else for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
      const a = sparse.get(x + i, y + j), b = patch[j * width + i];
      sparse.set(x + i, y + j, mode === 'add' ? Math.max(a, b)
        : mode === 'intersect' ? Math.min(a, b) : Math.round(a * (1 - b / 255)));
    }
    return sparseMaskData(sparse);
  }
  const full = prev && prev.activePixelCount > 0 ? new Uint8Array(prev.data) : new Uint8Array(canvasWidth * canvasHeight);
  for (let row = 0; row < height; row++) {
    const gy = y + row;
    if (gy < 0 || gy >= canvasHeight) continue;
    const dstRow = gy * canvasWidth;
    const srcRow = row * width;
    for (let col = 0; col < width; col++) {
      const gx = x + col;
      if (gx < 0 || gx >= canvasWidth) continue;
      const dstIdx = dstRow + gx;
      const val = patch[srcRow + col];
      if (mode === 'replace') {
        full[dstIdx] = val;
      } else if (mode === 'add') {
        if (val > full[dstIdx]) full[dstIdx] = val;
      } else if (mode === 'intersect') {
        if (val < full[dstIdx]) full[dstIdx] = val;
      } else {
        full[dstIdx] = Math.round(full[dstIdx] * (1 - val / 255));
      }
    }
  }
  return computeMaskBoundsAndCount(full, canvasWidth, canvasHeight);
}

/** 3-pass separable box blur approximating Gaussian feathering (ROI-scoped, row-major cache-friendly) */
export const featherMaskBuffer = featherDenseMask;

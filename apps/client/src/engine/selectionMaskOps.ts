import { decompressTileBuffer, evaluateDynamicChannel, type BrushDynamicChannel, type SelectionMaskData, type SelectionSnapshot } from '@atelier/shared';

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
  const data = new Uint8Array(canvasWidth * canvasHeight);
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(canvasWidth, Math.floor(x + width));
  const y1 = Math.min(canvasHeight, Math.floor(y + height));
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
  const out = new Uint8Array(width * height);
  for (let row = 0; row < height; row++) {
    const sy = y + row;
    if (sy < 0 || sy >= mask.height) continue;
    const srcStart = sy * mask.width + x;
    const dstStart = row * width;
    const copyLen = Math.min(width, Math.max(0, mask.width - x));
    if (copyLen > 0 && x >= 0) {
      out.set(mask.data.subarray(srcStart, srcStart + copyLen), dstStart);
    }
  }
  return out;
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
export function featherMaskBuffer(
  data: Uint8Array,
  width: number,
  height: number,
  radius: number,
  bounds?: { minX: number; minY: number; maxX: number; maxY: number },
): Uint8Array {
  const r = Math.round(radius);
  if (r < 1 || width <= 0 || height <= 0) return data.slice();

  const pad = r * 3;
  const x0 = bounds ? Math.max(0, bounds.minX - pad) : 0;
  const y0 = bounds ? Math.max(0, bounds.minY - pad) : 0;
  const x1 = bounds ? Math.min(width - 1, bounds.maxX + pad) : width - 1;
  const y1 = bounds ? Math.min(height - 1, bounds.maxY + pad) : height - 1;
  if (x1 < x0 || y1 < y0) return new Uint8Array(width * height);

  const rw = x1 - x0 + 1;
  const rh = y1 - y0 + 1;
  const roiLen = rw * rh;
  let src = new Float32Array(roiLen);
  let dst = new Float32Array(roiLen);

  // Copy ROI from full mask
  for (let y = 0; y < rh; y++) {
    const srcOff = (y0 + y) * width + x0;
    const dstOff = y * rw;
    for (let x = 0; x < rw; x++) {
      src[dstOff + x] = data[srcOff + x];
    }
  }

  const win = 2 * r + 1;
  const inv = 1 / win;
  const colSum = new Float32Array(rw);
  const maxX = rw - 1;
  const maxY = rh - 1;

  for (let passIdx = 0; passIdx < 3; passIdx++) {
    // Horizontal pass (row-major)
    for (let y = 0; y < rh; y++) {
      const row = y * rw;
      const firstVal = src[row];
      let sum = firstVal * (r + 1);
      for (let k = 1; k <= r; k++) {
        sum += src[row + (k < rw ? k : maxX)];
      }
      if (rw > win + 1) {
        // Left clamped edge: x in [0, r]
        for (let x = 0; x <= r; x++) {
          dst[row + x] = sum * inv;
          sum += src[row + x + r + 1] - firstVal;
        }
        // Unclamped interior: x in [r + 1, rw - r - 2]
        const midEnd = rw - r - 1;
        for (let x = r + 1; x < midEnd; x++) {
          dst[row + x] = sum * inv;
          sum += src[row + x + r + 1] - src[row + x - r];
        }
        // Right clamped edge: x in [rw - r - 1, rw - 1]
        const lastVal = src[row + maxX];
        for (let x = midEnd; x < rw; x++) {
          dst[row + x] = sum * inv;
          sum += lastVal - src[row + x - r];
        }
      } else {
        for (let x = 0; x < rw; x++) {
          dst[row + x] = sum * inv;
          const addX = x + r + 1 < rw ? x + r + 1 : maxX;
          const subX = x - r > 0 ? x - r : 0;
          sum += src[row + addX] - src[row + subX];
        }
      }
    }

    // Swap: dst -> src for vertical pass
    let tmp = src;
    src = dst;
    dst = tmp;

    // Vertical pass (row-major rolling column sums for sequential L1/L2 cache access)
    for (let x = 0; x < rw; x++) {
      colSum[x] = src[x] * (r + 1);
    }
    for (let k = 1; k <= r; k++) {
      const kr = (k < rh ? k : maxY) * rw;
      for (let x = 0; x < rw; x++) {
        colSum[x] += src[kr + x];
      }
    }
    for (let y = 0; y < rh; y++) {
      const dstRow = y * rw;
      const addRow = (y + r + 1 < rh ? y + r + 1 : maxY) * rw;
      const subRow = (y - r > 0 ? y - r : 0) * rw;
      for (let x = 0; x < rw; x++) {
        dst[dstRow + x] = colSum[x] * inv;
        colSum[x] += src[addRow + x] - src[subRow + x];
      }
    }

    // Swap: dst -> src for next iteration / output
    tmp = src;
    src = dst;
    dst = tmp;
  }

  const out = new Uint8Array(width * height);
  for (let y = 0; y < rh; y++) {
    const srcOff = y * rw;
    const dstOff = (y0 + y) * width + x0;
    for (let x = 0; x < rw; x++) {
      const v = Math.round(src[srcOff + x]);
      out[dstOff + x] = v <= 0 ? 0 : v >= 255 ? 255 : v;
    }
  }
  return out;
}

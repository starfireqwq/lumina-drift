import { SparseSelectionMask, SPARSE_MASK_PIXEL_THRESHOLD } from './sparse-selection-mask';
/**
 * Professional Selection Mask Engine (Lasso & Magic Wand)
 *
 * Implements:
 * 1. Freehand Lasso polygon rasterization to binary mask (Uint8Array, 0 or 255)
 * 2. High-performance Flood Fill Magic Wand with:
 *    - RGBA Euclidean Color Tolerance (0..255)
 *    - Contiguous (connected 4-way BFS) vs Non-contiguous (global image scan)
 *    - Morphological Selection Expansion (Dilation) & Contraction (Erosion)
 * 3. Selection Bounding Box & Active Pixel Mask Checking
 */

export interface SelectionMaskData {
  width: number;
  height: number;
  // Dense coverage (0..255), or an empty buffer when sparse is present.
  data: Uint8Array;
  sparse?: SparseSelectionMask;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  activePixelCount: number;
}

export function sparseMaskData(sparse: SparseSelectionMask): SelectionMaskData {
  const { width, height } = sparse;
  const bounds = sparse.getBounds(), activePixelCount = sparse.getActivePixelCount();
  if (width * height <= SPARSE_MASK_PIXEL_THRESHOLD) return { width, height, bounds, activePixelCount, data: sparse.toDense() };
  return { width, height, bounds, activePixelCount, data: new Uint8Array(0), sparse };
}

export function getSelectionMaskAlpha(mask: SelectionMaskData, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= mask.width || y >= mask.height) return 0;
  return mask.sparse?.get(x, y) ?? mask.data[y * mask.width + x];
}

export function readSelectionMaskRect(mask: SelectionMaskData, x: number, y: number, w: number, h: number, out?: Uint8Array): Uint8Array {
  if (mask.sparse) return mask.sparse.readRect(x, y, w, h, out);
  const dst = out ? out.fill(0, 0, w * h) : new Uint8Array(w * h);
  const l = Math.max(x, 0), r = Math.min(x + w, mask.width);
  if (r > l) for (let j = Math.max(y, 0); j < Math.min(y + h, mask.height); j++) {
    dst.set(mask.data.subarray(j * mask.width + l, j * mask.width + r), (j - y) * w + l - x);
  }
  return dst;
}

// Legacy pixel tools index a read-only mask by linear offset. Keep identity stable for stale-work checks.
const views = new WeakMap<SparseSelectionMask, Uint8Array>();
export function selectionMaskView(mask: SelectionMaskData): Uint8Array {
  const { sparse, width, height } = mask;
  if (!sparse) return mask.data;
  const cached = views.get(sparse);
  if (cached) return cached;
  const length = width * height;
  const view = new Proxy(new Uint8Array(0), {
    get(target, key) {
      if (key === 'length' || key === 'byteLength') return length;
      if (key === 'subarray' || key === 'slice') return (start = 0, end = length) => {
        const a = Math.min(length, Math.max(0, start < 0 ? length + start : start));
        const b = Math.min(length, Math.max(a, end < 0 ? length + end : end));
        if (b - a > 134_217_728) throw new RangeError('Mask slice too large');
        const data = new Uint8Array(b - a);
        for (let i = a; i < b; i++) data[i - a] = sparse.get(i % width, Math.floor(i / width));
        return data;
      };
      if (typeof key === 'string' && Number.isInteger(+key)) {
        const i = +key;
        return i >= 0 && i < length ? sparse.get(i % width, Math.floor(i / width)) : undefined;
      }
      return Reflect.get(target, key, target);
    },
  });
  views.set(sparse, view);
  return view;
}

/**
 * Checks whether a 2D point (x, y) is inside a closed polygon using Jordan curve raycasting
 */
export function pointInPolygon(x: number, y: number, polygon: Array<{ x: number; y: number }>): boolean {
  let inside = false;
  const n = polygon.length;
  if (n < 3) return false;

  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;

    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 0.00001) + xi;
    if (intersect) inside = !inside;
  }

  return inside;
}

/**
 * Rasterizes a closed lasso polygon, optionally sampling a 4×4 grid per pixel.
 */
export function rasterizeLassoMask(
  points: Array<{ x: number; y: number }>,
  width: number,
  height: number,
  antialias = false,
): SelectionMaskData {
  const sparse = width * height > SPARSE_MASK_PIXEL_THRESHOLD ? new SparseSelectionMask(width, height) : undefined;
  const mask = new Uint8Array(sparse ? 0 : width * height);
  if (points.length < 3) {
    return {
      width,
      height,
      data: mask, ...(sparse ? { sparse } : {}),
      bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
      activePixelCount: 0,
    };
  }

  // Calculate polygon bounding box
  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;

  for (const p of points) {
    if (p.x < minX) minX = Math.max(0, Math.floor(p.x));
    if (p.y < minY) minY = Math.max(0, Math.floor(p.y));
    if (p.x > maxX) maxX = Math.min(width - 1, Math.ceil(p.x));
    if (p.y > maxY) maxY = Math.min(height - 1, Math.ceil(p.y));
  }

  if (minX > maxX || minY > maxY) {
    return {
      width,
      height,
      data: mask, ...(sparse ? { sparse } : {}),
      bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
      activePixelCount: 0,
    };
  }

  if (sparse) {
    // Limit supersampling scratch to one tile row. Compact solid interiors as strips finish.
    const w = maxX - minX + 1;
    for (let y = minY; y <= maxY;) {
      const h = Math.min(256 - y % 256, maxY - y + 1);
      const strip = rasterizeLassoMask(points.map(p => ({ x: p.x - minX, y: p.y - y })), w, h, antialias);
      sparse.writeRect(minX, y, w, h, strip.data);
      y += h;
    }
    return sparseMaskData(sparse);
  }
  if (antialias) {
    const intersections: number[] = [];
    const bounds = { minX: width, minY: height, maxX: -1, maxY: -1 };
    let activePixelCount = 0;
    for (let y = minY; y <= maxY; y++) {
      const row = y * width;
      for (let sy = 0; sy < 4; sy++) {
        const sampleY = y + (sy + 0.5) / 4;
        intersections.length = 0;
        for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
          const a = points[i];
          const b = points[j];
          if ((a.y > sampleY) !== (b.y > sampleY)) {
            intersections.push(a.x + (b.x - a.x) * (sampleY - a.y) / (b.y - a.y));
          }
        }
        intersections.sort((a, b) => a - b);
        // The even-odd rule fills between pairs of crossings. Each span covers [start, end).
        for (let i = 0; i + 1 < intersections.length; i += 2) {
          const start = Math.max(minX * 4, Math.ceil(intersections[i] * 4 - 0.5));
          const end = Math.min((maxX + 1) * 4, Math.ceil(intersections[i + 1] * 4 - 0.5));
          for (let x = Math.floor(start / 4); x * 4 < end && start < end; x++) {
            mask[row + x] += Math.min(end, (x + 1) * 4) - Math.max(start, x * 4);
          }
        }
      }
      for (let x = minX; x <= maxX; x++) {
        const hits = mask[row + x];
        if (!hits) continue;
        mask[row + x] = Math.round(hits * 255 / 16);
        activePixelCount++;
        bounds.minX = Math.min(bounds.minX, x);
        bounds.maxX = Math.max(bounds.maxX, x);
        bounds.minY = Math.min(bounds.minY, y);
        bounds.maxY = y;
      }
    }
    return {
      width, height, data: mask, ...(sparse ? { sparse } : {}), activePixelCount,
      bounds: activePixelCount ? bounds : { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    };
  }

  let activeCount = 0;

  // Scanline rasterization inside bounding box
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      if (pointInPolygon(x + 0.5, y + 0.5, points)) {
        mask[y * width + x] = 255;
        activeCount++;
      }
    }
  }

  return {
    width,
    height,
    data: mask, ...(sparse ? { sparse } : {}),
    bounds: { minX, minY, maxX, maxY },
    activePixelCount: activeCount,
  };
}

/**
 * Computes color distance between two RGBA pixels (0..255)
 */
export function colorDistanceRgba(
  r1: number,
  g1: number,
  b1: number,
  a1: number,
  r2: number,
  g2: number,
  b2: number,
  a2: number
): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  const da = a1 - a2;
  // Weighted perceptual color distance
  return Math.sqrt(0.299 * dr * dr + 0.587 * dg * dg + 0.114 * db * db + 0.25 * da * da);
}

/**
 * Magic Wand Selection based on Flood Fill and Color Tolerance
 *
 * @param pixels Flat RGBA Uint8Array / Uint8ClampedArray (size = width * height * 4)
 * @param width Canvas width
 * @param height Canvas height
 * @param startX Clicked start X coordinate
 * @param startY Clicked start Y coordinate
 * @param tolerance Color tolerance threshold (0..255, default = 32)
 * @param contiguous If true, flood-fill only adjacent connected pixels; if false, match all pixels across canvas
 */
export function floodFillMagicWand(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  startX: number,
  startY: number,
  tolerance: number = 32,
  contiguous: boolean = true,
  allowSparse = false,
): SelectionMaskData {
  // Bucket-fill callers still consume dense buffers. Only selection tools opt in.
  const sparse = allowSparse && width * height > SPARSE_MASK_PIXEL_THRESHOLD ? new SparseSelectionMask(width, height) : undefined;
  const mask = new Uint8Array(sparse ? 0 : width * height);
  const cx = Math.max(0, Math.min(width - 1, Math.round(startX)));
  const cy = Math.max(0, Math.min(height - 1, Math.round(startY)));

  const startIndex = (cy * width + cx) * 4;
  const targetR = pixels[startIndex];
  const targetG = pixels[startIndex + 1];
  const targetB = pixels[startIndex + 2];
  const targetA = pixels[startIndex + 3];

  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;
  let activeCount = 0;

  if (!contiguous) {
    // Non-contiguous: Scan all pixels across entire canvas
    const totalPixels = width * height;
    for (let i = 0; i < totalPixels; i++) {
      const offset = i * 4;
      const dist = colorDistanceRgba(
        pixels[offset],
        pixels[offset + 1],
        pixels[offset + 2],
        pixels[offset + 3],
        targetR,
        targetG,
        targetB,
        targetA
      );

      if (dist <= tolerance) {
        if (sparse) sparse.set(i % width, Math.floor(i / width), 255);
        else mask[i] = 255;
        activeCount++;
        const x = i % width;
        const y = Math.floor(i / width);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  } else {
    // Contiguous: 4-way BFS Queue Flood Fill
    const seen = sparse ? new SparseSelectionMask(width, height) : null;
    const visited = new Uint8Array(seen ? 0 : width * height);
    const queue: number[] = [];
    const enqueue = (x: number, y: number) => {
      const i = y * width + x;
      if (seen ? seen.get(x, y) : visited[i]) return;
      if (seen) seen.set(x, y, 255);
      else visited[i] = 1;
      queue.push(i);
    };
    enqueue(cx, cy);
    for (let head = 0; head < queue.length;) {
      const index = queue[head++];
      const x = index % width, y = Math.floor(index / width);
      if (head === 65536) {
        queue.splice(0, head);
        head = 0;
      }

      const offset = (y * width + x) * 4;
      const dist = colorDistanceRgba(
        pixels[offset],
        pixels[offset + 1],
        pixels[offset + 2],
        pixels[offset + 3],
        targetR,
        targetG,
        targetB,
        targetA
      );

      if (dist <= tolerance) {
        if (sparse) sparse.set(x, y, 255);
        else mask[y * width + x] = 255;
        activeCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;

        // Check 4 neighbors: North, South, West, East
        if (y > 0) enqueue(x, y - 1);
        if (y < height - 1) enqueue(x, y + 1);
        if (x > 0) enqueue(x - 1, y);
        if (x < width - 1) enqueue(x + 1, y);
      }
    }
  }

  if (sparse) return sparseMaskData(sparse);
  return {
    width,
    height,
    data: mask,
    bounds: activeCount > 0 ? { minX, minY, maxX, maxY } : { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    activePixelCount: activeCount,
  };
}

/**
 * Offsets a 2D closed polygon outward by distance (positive for expand, negative for contract)
 */
export function offsetPolygon(
  points: Array<{ x: number; y: number }>,
  distance: number
): Array<{ x: number; y: number }> {
  const n = points.length;
  if (n < 3 || distance === 0) return points.map((p) => ({ ...p }));

  // Signed area to determine winding (shoelace formula)
  let area = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    area += points[i].x * points[j].y - points[j].x * points[i].y;
  }
  const isClockwise = area > 0;

  const result: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < n; i++) {
    const prev = points[(i - 1 + n) % n];
    const curr = points[i];
    const next = points[(i + 1) % n];

    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const len1 = Math.hypot(v1x, v1y) || 0.0001;

    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const len2 = Math.hypot(v2x, v2y) || 0.0001;

    // Normal vectors in screen coordinates (Y down):
    const n1x = isClockwise ? v1y / len1 : -v1y / len1;
    const n1y = isClockwise ? -v1x / len1 : v1x / len1;

    const n2x = isClockwise ? v2y / len2 : -v2y / len2;
    const n2y = isClockwise ? -v2x / len2 : v2x / len2;

    let nx = (n1x + n2x) * 0.5;
    let ny = (n1y + n2y) * 0.5;
    const nLen = Math.hypot(nx, ny) || 0.0001;
    nx /= nLen;
    ny /= nLen;

    result.push({
      x: curr.x + nx * distance,
      y: curr.y + ny * distance,
    });
  }

  return result;
}

/**
 * High-performance Morphological Dilation:
 * Expands (dilates) the selection mask by radius pixels using boundary-edge disk stamping.
 * Runs in O(perimeter * rad) instead of O(W * H * rad^2), eliminating UI lag completely.
 */
export function expandSelectionMask(
  mask: Uint8Array,
  width: number,
  height: number,
  radius: number = 2,
  bounds?: { minX: number; minY: number; maxX: number; maxY: number }
): Uint8Array {
  if (radius <= 0) return new Uint8Array(mask);

  const rad = Math.min(32, Math.round(radius));
  const radSq = rad * rad;

  // Precompute disk neighborhood offsets
  const offsets: Array<[number, number]> = [];
  for (let dy = -rad; dy <= rad; dy++) {
    for (let dx = -rad; dx <= rad; dx++) {
      if (dx * dx + dy * dy <= radSq) {
        offsets.push([dx, dy]);
      }
    }
  }

  const minX = bounds ? Math.max(0, bounds.minX) : 0;
  const maxX = bounds ? Math.min(width - 1, bounds.maxX) : width - 1;
  const minY = bounds ? Math.max(0, bounds.minY) : 0;
  const maxY = bounds ? Math.min(height - 1, bounds.maxY) : height - 1;

  const output = new Uint8Array(mask);

  for (let y = minY; y <= maxY; y++) {
    const rowOffset = y * width;
    for (let x = minX; x <= maxX; x++) {
      const v = mask[rowOffset + x];
      if (v === 0) continue;

      // Full-coverage interior pixels whose 4-neighbors are also 255 cannot beat a boundary pixel
      if (
        v === 255 &&
        (x === 0 || mask[rowOffset + (x - 1)] === 255) &&
        (x === width - 1 || mask[rowOffset + (x + 1)] === 255) &&
        (y === 0 || mask[rowOffset - width + x] === 255) &&
        (y === height - 1 || mask[rowOffset + width + x] === 255)
      ) {
        continue;
      }

      for (let i = 0; i < offsets.length; i++) {
        const nx = x + offsets[i][0];
        const ny = y + offsets[i][1];
        if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
          const idx = ny * width + nx;
          if (v > output[idx]) output[idx] = v;
        }
      }
    }
  }

  return output;
}

/**
 * High-performance Morphological Erosion:
 * Contracts (erodes) the selection mask by radius pixels using grayscale disk erosion.
 * Supports both binary (0/255) and feathered/anti-aliased (0..255) masks.
 */
export function contractSelectionMask(
  mask: Uint8Array,
  width: number,
  height: number,
  radius: number = 2,
  bounds?: { minX: number; minY: number; maxX: number; maxY: number }
): Uint8Array {
  if (radius <= 0) return new Uint8Array(mask);

  const rad = Math.min(32, Math.round(radius));
  const radSq = rad * rad;

  // Precompute disk neighborhood offsets
  const offsets: Array<[number, number]> = [];
  for (let dy = -rad; dy <= rad; dy++) {
    for (let dx = -rad; dx <= rad; dx++) {
      if (dx * dx + dy * dy <= radSq) {
        offsets.push([dx, dy]);
      }
    }
  }

  const minX = bounds ? Math.max(0, bounds.minX - 1) : 0;
  const maxX = bounds ? Math.min(width - 1, bounds.maxX + 1) : width - 1;
  const minY = bounds ? Math.max(0, bounds.minY - 1) : 0;
  const maxY = bounds ? Math.min(height - 1, bounds.maxY + 1) : height - 1;

  const output = new Uint8Array(mask);

  for (let y = minY; y <= maxY; y++) {
    const rowOffset = y * width;
    for (let x = minX; x <= maxX; x++) {
      const v = mask[rowOffset + x];
      // Full-coverage pixels cannot lower any neighbor's value
      if (v === 255) continue;

      // Exterior zero pixels that do not touch any non-zero pixel cannot beat a boundary zero pixel
      if (v === 0) {
        const touchesSelected =
          (x > 0 && mask[rowOffset + (x - 1)] > 0) ||
          (x < width - 1 && mask[rowOffset + (x + 1)] > 0) ||
          (y > 0 && mask[rowOffset - width + x] > 0) ||
          (y < height - 1 && mask[rowOffset + width + x] > 0);
        if (!touchesSelected) continue;
      }

      for (let i = 0; i < offsets.length; i++) {
        const nx = x + offsets[i][0];
        const ny = y + offsets[i][1];
        if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
          const idx = ny * width + nx;
          if (v < output[idx]) output[idx] = v;
        }
      }
    }
  }

  return output;
}

/**
 * Strict Mask Guard:
 * Returns the effective alpha factor (0.0 to 1.0) at coordinate (x, y).
 * If selection mask is null, returns 1.0 (no restriction).
 * If pixel is outside mask, returns 0.0 (strictly restricted/blocked).
 */
export function getSelectionMaskFactor(
  mask: Uint8Array | SelectionMaskData | null,
  x: number,
  y: number,
  width: number,
  height: number
): number {
  if (!mask) return 1.0;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  if (ix < 0 || ix >= width || iy < 0 || iy >= height) return 0.0;
  return (mask instanceof Uint8Array ? mask[iy * width + ix] : getSelectionMaskAlpha(mask, ix, iy)) / 255.0;
}

/**
 * A3.1 Deform Keyframes (變形關鍵影格)
 * Shared types, binary mesh/weight attachment packing (`LDFM`), keyframe interpolation
 * (reusing `evaluateEasing` from `./keyframes`), fast vertex evaluation, and content
 * shape-change detection.
 *
 * Only compact keyframe numbers & the attachment SHA-256 hash live inside `LayerMeta`
 * (well under the 32 KB server limit); dense vertex/triangle/weight arrays live in
 * `layerAttachments`.
 */
import { type KeyframeEasing, evaluateEasing } from './keyframes';

export type DeformAnimMode = 'puppet' | 'mesh';

export type DeformMeshDensity = 'coarse' | 'normal' | 'dense';

export interface DeformBounds {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

export interface DeformContentSignature {
  bounds: DeformBounds;
  occupiedRatio: number;
  alphaHash: string;
}

export interface DeformShapeChangeResult {
  changed: boolean;
  reason?: 'bounds-iou' | 'bounds-expanded' | 'occupancy-shift';
  iou: number;
  occupancyDelta: number;
}

export interface DeformPinRest {
  id: string;
  restX: number;
  restY: number;
  weight?: number;
}

export interface DeformPinDelta {
  dx: number;
  dy: number;
  /** Local rigid rotation around the pin rest point in radians */
  rotation?: number;
}

export interface DeformKeyframe {
  frame: number;
  easing: KeyframeEasing;
  bezier?: [number, number, number, number];
  /** Puppet mode: per-pin displacement & optional rotation delta */
  pins?: Record<string, DeformPinDelta>;
  /** Mesh mode: flattened `[dx0, dy0, dx1, dy1, ...]` for `(gridCols + 1) * (gridRows + 1)` nodes */
  gridDeltas?: number[];
}

export interface DeformAnimMeta {
  enabled: boolean;
  mode: DeformAnimMode;
  /** SHA-256 hash referencing the packed `LDFM` binary mesh attachment */
  meshHash: string;
  density?: DeformMeshDensity;
  gridCols?: number;
  gridRows?: number;
  bounds: DeformBounds;
  contentSig?: DeformContentSignature;
  /** Puppet mode resting pin definitions */
  pins?: DeformPinRest[];
  keyframes: DeformKeyframe[];
}

export interface DeformMeshAttachmentData {
  mode: DeformAnimMode;
  vertexCount: number;
  triangleCount: number;
  controlCount: number;
  /** `[x0, y0, x1, y1, ...]` in canvas pixels */
  restPositions: Float32Array;
  /** `[u0, v0, u1, v1, ...]` normalized against canvas `[0..1]` */
  uvs: Float32Array;
  /** `[i0, i1, i2, ...]` triangle indices */
  indices: Uint32Array;
  /** Puppet mode flattened row-major weights `[vertexCount * controlCount]`; empty in mesh mode */
  weights: Float32Array;
}

export interface EvaluatedDeformState {
  active: boolean;
  pins: Record<string, { dx: number; dy: number; rotation: number }>;
  gridDeltas: number[];
}

const LDFM_MAGIC_0 = 0x4c; // 'L'
const LDFM_MAGIC_1 = 0x44; // 'D'
const LDFM_MAGIC_2 = 0x46; // 'F'
const LDFM_MAGIC_3 = 0x4d; // 'M'
const LDFM_VERSION = 1;
const LDFM_HEADER_BYTES = 24;
const LDFM_FLAG_PUPPET = 1;
const LDFM_FLAG_HAS_WEIGHTS = 2;

const finite = (v: number | undefined | null, fallback = 0): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

const clamp = (v: number, min: number, max: number): number =>
  v < min ? min : v > max ? max : v;

export function normalizeDeformGridSize(n: number | undefined | null, fallback = 4): number {
  const v = Math.round(finite(n, fallback));
  return clamp(v, 2, 8);
}

/**
 * Packs a `DeformMeshAttachmentData` into a compact little-endian binary blob (`LDFM` v1).
 */
export function packDeformMeshAttachment(data: DeformMeshAttachmentData): Uint8Array {
  const vCount = Math.max(0, data.vertexCount | 0);
  const tCount = Math.max(0, data.triangleCount | 0);
  const cCount = Math.max(0, data.controlCount | 0);
  const hasWeights = data.weights.length === vCount * cCount && vCount > 0 && cCount > 0;
  const wLen = hasWeights ? vCount * cCount : 0;

  if (data.restPositions.length !== vCount * 2) {
    throw new Error(`Invalid restPositions length: expected ${vCount * 2}, got ${data.restPositions.length}`);
  }
  if (data.uvs.length !== vCount * 2) {
    throw new Error(`Invalid uvs length: expected ${vCount * 2}, got ${data.uvs.length}`);
  }
  if (data.indices.length !== tCount * 3) {
    throw new Error(`Invalid indices length: expected ${tCount * 3}, got ${data.indices.length}`);
  }

  const totalBytes =
    LDFM_HEADER_BYTES +
    vCount * 2 * 4 +
    vCount * 2 * 4 +
    tCount * 3 * 4 +
    wLen * 4;

  const buf = new ArrayBuffer(totalBytes);
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);

  u8[0] = LDFM_MAGIC_0;
  u8[1] = LDFM_MAGIC_1;
  u8[2] = LDFM_MAGIC_2;
  u8[3] = LDFM_MAGIC_3;
  dv.setUint32(4, LDFM_VERSION, true);
  dv.setUint32(8, vCount, true);
  dv.setUint32(12, tCount, true);
  dv.setUint32(16, cCount, true);
  const flags =
    (data.mode === 'puppet' ? LDFM_FLAG_PUPPET : 0) |
    (hasWeights ? LDFM_FLAG_HAS_WEIGHTS : 0);
  dv.setUint32(20, flags, true);

  let offset = LDFM_HEADER_BYTES;
  const restView = new Float32Array(buf, offset, vCount * 2);
  restView.set(data.restPositions);
  offset += vCount * 2 * 4;

  const uvView = new Float32Array(buf, offset, vCount * 2);
  uvView.set(data.uvs);
  offset += vCount * 2 * 4;

  const idxView = new Uint32Array(buf, offset, tCount * 3);
  idxView.set(data.indices);
  offset += tCount * 3 * 4;

  if (wLen > 0) {
    const wView = new Float32Array(buf, offset, wLen);
    wView.set(data.weights);
  }

  return u8;
}

/**
 * Unpacks an `LDFM` v1 binary buffer back into typed arrays. Returns `null` on invalid data.
 */
export function unpackDeformMeshAttachment(bytes: Uint8Array | null | undefined): DeformMeshAttachmentData | null {
  if (!bytes || bytes.byteLength < LDFM_HEADER_BYTES) return null;
  if (
    bytes[0] !== LDFM_MAGIC_0 ||
    bytes[1] !== LDFM_MAGIC_1 ||
    bytes[2] !== LDFM_MAGIC_2 ||
    bytes[3] !== LDFM_MAGIC_3
  ) {
    return null;
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = dv.getUint32(4, true);
  if (version !== LDFM_VERSION) return null;
  const vertexCount = dv.getUint32(8, true);
  const triangleCount = dv.getUint32(12, true);
  const controlCount = dv.getUint32(16, true);
  const flags = dv.getUint32(20, true);
  const hasWeights = (flags & LDFM_FLAG_HAS_WEIGHTS) !== 0;
  const wLen = hasWeights ? vertexCount * controlCount : 0;

  const expected =
    LDFM_HEADER_BYTES +
    vertexCount * 2 * 4 +
    vertexCount * 2 * 4 +
    triangleCount * 3 * 4 +
    wLen * 4;
  if (expected !== bytes.byteLength) return null;

  // Copy through an aligned ArrayBuffer in case bytes.byteOffset isn't 4-byte aligned.
  const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  let offset = LDFM_HEADER_BYTES;
  const restPositions = new Float32Array(copy, offset, vertexCount * 2);
  offset += vertexCount * 2 * 4;
  const uvs = new Float32Array(copy, offset, vertexCount * 2);
  offset += vertexCount * 2 * 4;
  const indices = new Uint32Array(copy, offset, triangleCount * 3);
  offset += triangleCount * 3 * 4;
  const weights = wLen > 0 ? new Float32Array(copy, offset, wLen) : new Float32Array(0);

  return {
    mode: (flags & LDFM_FLAG_PUPPET) !== 0 ? 'puppet' : 'mesh',
    vertexCount,
    triangleCount,
    controlCount,
    restPositions,
    uvs,
    indices,
    weights,
  };
}

/**
 * Computes normalized smooth weights (inverse-distance radial basis with falloff power)
 * mapping each mesh vertex to each puppet pin. Always returns rows summing to 1.
 */
export function computePuppetPinWeights(
  restPositions: Float32Array,
  pins: ReadonlyArray<DeformPinRest>,
  referenceSpan?: number
): Float32Array {
  const vCount = restPositions.length / 2;
  const kCount = pins.length;
  if (vCount === 0 || kCount === 0) return new Float32Array(0);

  let span = finite(referenceSpan, 0);
  if (span <= 1) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < vCount; i++) {
      const x = restPositions[i * 2];
      const y = restPositions[i * 2 + 1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    span = Math.max(16, Math.hypot(maxX - minX, maxY - minY));
  }

  // Smooth epsilon prevents sharp kinks right at the pin while still pinning vertices firmly.
  const epsSq = Math.pow(Math.max(4, span * 0.045), 2);
  const out = new Float32Array(vCount * kCount);

  for (let v = 0; v < vCount; v++) {
    const vx = restPositions[v * 2];
    const vy = restPositions[v * 2 + 1];
    let sum = 0;
    const row = v * kCount;
    for (let k = 0; k < kCount; k++) {
      const pin = pins[k];
      const pw = clamp(finite(pin.weight, 1), 0.1, 5);
      const dx = vx - pin.restX;
      const dy = vy - pin.restY;
      const dSq = dx * dx + dy * dy;
      // Smooth inverse-cubic-like falloff (local influence + smooth global continuity)
      const w = pw / Math.pow(dSq + epsSq, 1.35);
      out[row + k] = w;
      sum += w;
    }
    if (sum > 0) {
      const inv = 1 / sum;
      for (let k = 0; k < kCount; k++) out[row + k] *= inv;
    } else {
      const eq = 1 / kCount;
      for (let k = 0; k < kCount; k++) out[row + k] = eq;
    }
  }
  return out;
}

/**
 * Generates a subdivided rectangular grid mesh covering `bounds` for smooth bicubic warping.
 */
export function buildSubdividedMeshGrid(
  bounds: DeformBounds,
  canvasWidth: number,
  canvasHeight: number,
  gridCols: number,
  gridRows: number,
  subdivisionsPerCell = 4
): DeformMeshAttachmentData {
  const cols = normalizeDeformGridSize(gridCols, 4);
  const rows = normalizeDeformGridSize(gridRows, 4);
  const sub = clamp(Math.round(finite(subdivisionsPerCell, 4)), 1, 8);
  const segX = cols * sub;
  const segY = rows * sub;
  const vertsX = segX + 1;
  const vertsY = segY + 1;
  const vertexCount = vertsX * vertsY;
  const triangleCount = segX * segY * 2;
  const controlCount = (cols + 1) * (rows + 1);

  const cw = Math.max(1, canvasWidth);
  const ch = Math.max(1, canvasHeight);
  const x0 = finite(bounds.minX, 0);
  const y0 = finite(bounds.minY, 0);
  const bw = Math.max(1, finite(bounds.width, cw));
  const bh = Math.max(1, finite(bounds.height, ch));

  const restPositions = new Float32Array(vertexCount * 2);
  const uvs = new Float32Array(vertexCount * 2);
  const indices = new Uint32Array(triangleCount * 3);

  let vi = 0;
  for (let r = 0; r < vertsY; r++) {
    const v = r / segY;
    const py = y0 + v * bh;
    const uvY = py / ch;
    for (let c = 0; c < vertsX; c++) {
      const u = c / segX;
      const px = x0 + u * bw;
      restPositions[vi * 2] = px;
      restPositions[vi * 2 + 1] = py;
      uvs[vi * 2] = px / cw;
      uvs[vi * 2 + 1] = uvY;
      vi++;
    }
  }

  let ii = 0;
  for (let r = 0; r < segY; r++) {
    for (let c = 0; c < segX; c++) {
      const a = r * vertsX + c;
      const b = a + 1;
      const d = a + vertsX;
      const e = d + 1;
      indices[ii++] = a;
      indices[ii++] = b;
      indices[ii++] = e;
      indices[ii++] = a;
      indices[ii++] = e;
      indices[ii++] = d;
    }
  }

  return {
    mode: 'mesh',
    vertexCount,
    triangleCount,
    controlCount,
    restPositions,
    uvs,
    indices,
    weights: new Float32Array(0),
  };
}

function sortDeformKeyframes(keyframes: ReadonlyArray<DeformKeyframe>): ReadonlyArray<DeformKeyframe> {
  for (let i = 1; i < keyframes.length; i++) {
    if (keyframes[i].frame < keyframes[i - 1].frame) {
      return [...keyframes].sort((a, b) => a.frame - b.frame);
    }
  }
  return keyframes;
}

/**
 * Evaluates interpolated pin deltas / mesh grid deltas at a given (possibly fractional) frame.
 * Reuses `evaluateEasing` from `./keyframes` so deform animations share identical curves.
 */
export function evaluateDeformKeyframeAt(
  meta: DeformAnimMeta | null | undefined,
  frame: number
): EvaluatedDeformState {
  const emptyPins: Record<string, { dx: number; dy: number; rotation: number }> = {};
  if (!meta || !meta.enabled || !meta.keyframes || meta.keyframes.length === 0) {
    const cols = normalizeDeformGridSize(meta?.gridCols, 4);
    const rows = normalizeDeformGridSize(meta?.gridRows, 4);
    return {
      active: false,
      pins: emptyPins,
      gridDeltas: meta?.mode === 'mesh' ? new Array((cols + 1) * (rows + 1) * 2).fill(0) : [],
    };
  }

  const sorted = sortDeformKeyframes(meta.keyframes);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  let k0 = first;
  let k1 = first;
  let e = 0;

  if (frame <= first.frame || sorted.length === 1) {
    k0 = first;
    k1 = first;
    e = 0;
  } else if (frame >= last.frame) {
    k0 = last;
    k1 = last;
    e = 1;
  } else {
    for (let i = 0; i < sorted.length - 1; i++) {
      if (frame >= sorted[i].frame && frame <= sorted[i + 1].frame) {
        k0 = sorted[i];
        k1 = sorted[i + 1];
        break;
      }
    }
    const span = Math.max(1e-6, k1.frame - k0.frame);
    e = evaluateEasing((frame - k0.frame) / span, k0.easing, k0.bezier);
  }

  if (meta.mode === 'puppet') {
    const pins: Record<string, { dx: number; dy: number; rotation: number }> = {};
    const ids = new Set<string>();
    if (meta.pins) for (const p of meta.pins) ids.add(p.id);
    if (k0.pins) for (const id of Object.keys(k0.pins)) ids.add(id);
    if (k1.pins) for (const id of Object.keys(k1.pins)) ids.add(id);
    for (const id of ids) {
      const a = k0.pins?.[id];
      const b = k1.pins?.[id];
      const ax = finite(a?.dx, 0);
      const ay = finite(a?.dy, 0);
      const ar = finite(a?.rotation, 0);
      const bx = finite(b?.dx, 0);
      const by = finite(b?.dy, 0);
      const br = finite(b?.rotation, 0);
      pins[id] = {
        dx: ax + (bx - ax) * e,
        dy: ay + (by - ay) * e,
        rotation: ar + (br - ar) * e,
      };
    }
    return { active: true, pins, gridDeltas: [] };
  }

  const cols = normalizeDeformGridSize(meta.gridCols, 4);
  const rows = normalizeDeformGridSize(meta.gridRows, 4);
  const count = (cols + 1) * (rows + 1) * 2;
  const gridDeltas = new Array<number>(count);
  const d0 = k0.gridDeltas;
  const d1 = k1.gridDeltas;
  for (let i = 0; i < count; i++) {
    const a = finite(d0?.[i], 0);
    const b = finite(d1?.[i], 0);
    gridDeltas[i] = a + (b - a) * e;
  }
  return { active: true, pins: emptyPins, gridDeltas };
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

/**
 * Evaluates deformed mesh vertex positions into `out` (or a new Float32Array if omitted).
 * Fast enough for real-time 60 FPS GPU mesh updates with zero heap allocations when `out` is reused.
 */
export function computeDeformedMeshPositions(
  attachment: DeformMeshAttachmentData,
  meta: DeformAnimMeta,
  frame: number,
  out?: Float32Array
): Float32Array {
  const vCount = attachment.vertexCount;
  const dst = out && out.length === vCount * 2 ? out : new Float32Array(vCount * 2);
  const evaluated = evaluateDeformKeyframeAt(meta, frame);
  if (!evaluated.active) {
    dst.set(attachment.restPositions);
    return dst;
  }

  if (meta.mode === 'puppet') {
    const pins = meta.pins ?? [];
    const kCount = pins.length;
    if (kCount === 0 || attachment.weights.length !== vCount * kCount) {
      dst.set(attachment.restPositions);
      return dst;
    }

    const pinCos = new Float32Array(kCount);
    const pinSin = new Float32Array(kCount);
    const pinDx = new Float32Array(kCount);
    const pinDy = new Float32Array(kCount);
    const pinRx = new Float32Array(kCount);
    const pinRy = new Float32Array(kCount);
    let anyMoved = false;

    for (let k = 0; k < kCount; k++) {
      const p = pins[k];
      const d = evaluated.pins[p.id];
      const dx = d?.dx ?? 0;
      const dy = d?.dy ?? 0;
      const rot = d?.rotation ?? 0;
      if (Math.abs(dx) > 1e-4 || Math.abs(dy) > 1e-4 || Math.abs(rot) > 1e-5) {
        anyMoved = true;
      }
      pinDx[k] = dx;
      pinDy[k] = dy;
      pinRx[k] = p.restX;
      pinRy[k] = p.restY;
      pinCos[k] = Math.cos(rot);
      pinSin[k] = Math.sin(rot);
    }

    if (!anyMoved) {
      dst.set(attachment.restPositions);
      return dst;
    }

    const rest = attachment.restPositions;
    const weights = attachment.weights;
    for (let v = 0; v < vCount; v++) {
      const rx = rest[v * 2];
      const ry = rest[v * 2 + 1];
      let x = 0;
      let y = 0;
      const row = v * kCount;
      for (let k = 0; k < kCount; k++) {
        const w = weights[row + k];
        if (w === 0) continue;
        const lx = rx - pinRx[k];
        const ly = ry - pinRy[k];
        const c = pinCos[k];
        const s = pinSin[k];
        x += w * (pinRx[k] + pinDx[k] + c * lx - s * ly);
        y += w * (pinRy[k] + pinDy[k] + s * lx + c * ly);
      }
      dst[v * 2] = x;
      dst[v * 2 + 1] = y;
    }
    return dst;
  }

  // Mesh mode: bicubic Catmull-Rom interpolation across control grid deltas
  const cols = normalizeDeformGridSize(meta.gridCols, 4);
  const rows = normalizeDeformGridSize(meta.gridRows, 4);
  const deltas = evaluated.gridDeltas;
  let anyMoved = false;
  for (let i = 0; i < deltas.length; i++) {
    if (Math.abs(deltas[i]) > 1e-4) {
      anyMoved = true;
      break;
    }
  }
  if (!anyMoved) {
    dst.set(attachment.restPositions);
    return dst;
  }

  const stride = cols + 1;
  const sampleDelta = (ci: number, ri: number, axis: 0 | 1): number => {
    const cx = clamp(ci, 0, cols);
    const ry = clamp(ri, 0, rows);
    return deltas[(ry * stride + cx) * 2 + axis] ?? 0;
  };

  const bx = meta.bounds.minX;
  const by = meta.bounds.minY;
  const bw = Math.max(1, meta.bounds.width);
  const bh = Math.max(1, meta.bounds.height);
  const rest = attachment.restPositions;

  for (let v = 0; v < vCount; v++) {
    const rx = rest[v * 2];
    const ry = rest[v * 2 + 1];
    const gx = clamp((rx - bx) / bw, 0, 1) * cols;
    const gy = clamp((ry - by) / bh, 0, 1) * rows;
    const c0 = Math.min(cols - 1, Math.floor(gx));
    const r0 = Math.min(rows - 1, Math.floor(gy));
    const fx = gx - c0;
    const fy = gy - r0;

    let rowX0 = 0;
    let rowX1 = 0;
    let rowX2 = 0;
    let rowX3 = 0;
    let rowY0 = 0;
    let rowY1 = 0;
    let rowY2 = 0;
    let rowY3 = 0;

    for (let j = -1; j <= 2; j++) {
      const rr = r0 + j;
      const dx = catmullRom(
        sampleDelta(c0 - 1, rr, 0),
        sampleDelta(c0, rr, 0),
        sampleDelta(c0 + 1, rr, 0),
        sampleDelta(c0 + 2, rr, 0),
        fx
      );
      const dy = catmullRom(
        sampleDelta(c0 - 1, rr, 1),
        sampleDelta(c0, rr, 1),
        sampleDelta(c0 + 1, rr, 1),
        sampleDelta(c0 + 2, rr, 1),
        fx
      );
      if (j === -1) { rowX0 = dx; rowY0 = dy; }
      else if (j === 0) { rowX1 = dx; rowY1 = dy; }
      else if (j === 1) { rowX2 = dx; rowY2 = dy; }
      else { rowX3 = dx; rowY3 = dy; }
    }

    dst[v * 2] = rx + catmullRom(rowX0, rowX1, rowX2, rowX3, fy);
    dst[v * 2 + 1] = ry + catmullRom(rowY0, rowY1, rowY2, rowY3, fy);
  }
  return dst;
}

/**
 * Returns a deterministic compact string signature for a deform state at a given frame,
 * used by `frameSignature` / `exportSegments` and GPU buffer diffing.
 */
export function deformStateSignature(meta: DeformAnimMeta | null | undefined, frame: number): string {
  if (!meta || !meta.enabled || !meta.meshHash) return '';
  const ev = evaluateDeformKeyframeAt(meta, frame);
  if (!ev.active) return '';
  if (meta.mode === 'puppet') {
    const ids = Object.keys(ev.pins).sort();
    return `p:${meta.meshHash.slice(0, 8)}:${ids.map((id) => {
      const p = ev.pins[id];
      return `${id}=${p.dx.toFixed(2)},${p.dy.toFixed(2)},${p.rotation.toFixed(3)}`;
    }).join(';')}`;
  }
  return `m:${meta.meshHash.slice(0, 8)}:${ev.gridDeltas.map((v) => v.toFixed(2)).join(',')}`;
}

/**
 * Computes an alpha bounding-box and occupancy fingerprint from an RGBA pixel buffer.
 */
export function computeBoundsSignatureFromAlpha(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  alphaThreshold = 12
): DeformContentSignature {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  let occupied = 0;

  for (let y = 0; y < h; y++) {
    const rowBase = y * w * 4;
    for (let x = 0; x < w; x++) {
      if (rgba[rowBase + x * 4 + 3] >= alphaThreshold) {
        occupied++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const bounds: DeformBounds =
    maxX < minX || maxY < minY
      ? { minX: 0, minY: 0, width: w, height: h }
      : { minX, minY, width: maxX - minX + 1, height: maxY - minY + 1 };

  // Compact 8x8 occupancy mask hex (64 bits => 16 hex chars)
  const cells = new Uint8Array(64);
  const bw = Math.max(1, bounds.width);
  const bh = Math.max(1, bounds.height);
  for (let gy = 0; gy < 8; gy++) {
    const sy = Math.min(h - 1, Math.floor(bounds.minY + ((gy + 0.5) * bh) / 8));
    for (let gx = 0; gx < 8; gx++) {
      const sx = Math.min(w - 1, Math.floor(bounds.minX + ((gx + 0.5) * bw) / 8));
      cells[gy * 8 + gx] = rgba[(sy * w + sx) * 4 + 3] >= alphaThreshold ? 1 : 0;
    }
  }
  let alphaHash = '';
  for (let i = 0; i < 64; i += 4) {
    const nibble = (cells[i] << 3) | (cells[i + 1] << 2) | (cells[i + 2] << 1) | cells[i + 3];
    alphaHash += nibble.toString(16);
  }

  return {
    bounds,
    occupiedRatio: occupied / (w * h),
    alphaHash,
  };
}

/**
 * Detects whether a layer's pixel silhouette changed drastically compared to when the
 * deform mesh was built, prompting the user to rebuild the mesh.
 */
export function detectDeformShapeChange(
  prevSig: DeformContentSignature | null | undefined,
  nextSig: DeformContentSignature | null | undefined
): DeformShapeChangeResult {
  if (!prevSig || !nextSig) {
    return { changed: false, iou: 1, occupancyDelta: 0 };
  }
  const a = prevSig.bounds;
  const b = nextSig.bounds;
  const ax1 = a.minX + a.width;
  const ay1 = a.minY + a.height;
  const bx1 = b.minX + b.width;
  const by1 = b.minY + b.height;

  const ix0 = Math.max(a.minX, b.minX);
  const iy0 = Math.max(a.minY, b.minY);
  const ix1 = Math.min(ax1, bx1);
  const iy1 = Math.min(ay1, by1);
  const inter = Math.max(0, ix1 - ix0) * Math.max(0, iy1 - iy0);
  const areaA = Math.max(1, a.width * a.height);
  const areaB = Math.max(1, b.width * b.height);
  const union = Math.max(1, areaA + areaB - inter);
  const iou = inter / union;

  const expandX = Math.max(a.minX - b.minX, bx1 - ax1) / Math.max(1, a.width);
  const expandY = Math.max(a.minY - b.minY, by1 - ay1) / Math.max(1, a.height);
  const occupancyDelta =
    prevSig.occupiedRatio > 0.0005
      ? Math.abs(nextSig.occupiedRatio - prevSig.occupiedRatio) / prevSig.occupiedRatio
      : nextSig.occupiedRatio > 0.01 ? 1 : 0;

  if (expandX > 0.12 || expandY > 0.12) {
    return { changed: true, reason: 'bounds-expanded', iou, occupancyDelta };
  }
  if (iou < 0.65) {
    return { changed: true, reason: 'bounds-iou', iou, occupancyDelta };
  }
  if (occupancyDelta > 0.35) {
    return { changed: true, reason: 'occupancy-shift', iou, occupancyDelta };
  }
  return { changed: false, iou, occupancyDelta };
}

export function upsertDeformKeyframe(
  keyframes: ReadonlyArray<DeformKeyframe>,
  next: DeformKeyframe
): DeformKeyframe[] {
  const f = Math.max(0, Math.round(next.frame));
  const normalized: DeformKeyframe = { ...next, frame: f };
  const idx = keyframes.findIndex((k) => k.frame === f);
  const copy = keyframes.slice();
  if (idx >= 0) copy[idx] = normalized;
  else copy.push(normalized);
  copy.sort((a, b) => a.frame - b.frame);
  return copy;
}

export function removeDeformKeyframe(
  keyframes: ReadonlyArray<DeformKeyframe>,
  frame: number
): DeformKeyframe[] {
  const f = Math.round(frame);
  return keyframes.filter((k) => k.frame !== f);
}

export function moveDeformKeyframe(
  keyframes: ReadonlyArray<DeformKeyframe>,
  fromFrame: number,
  toFrame: number
): DeformKeyframe[] {
  const from = Math.round(fromFrame);
  const to = Math.max(0, Math.round(toFrame));
  if (from === to) return keyframes.slice();
  const src = keyframes.find((k) => k.frame === from);
  if (!src) return keyframes.slice();
  return upsertDeformKeyframe(
    keyframes.filter((k) => k.frame !== from && k.frame !== to),
    { ...src, frame: to }
  );
}

export function updateDeformKeyframeEasing(
  keyframes: ReadonlyArray<DeformKeyframe>,
  frame: number,
  easing: KeyframeEasing,
  bezier?: [number, number, number, number]
): DeformKeyframe[] {
  const f = Math.round(frame);
  return keyframes.map((k) =>
    k.frame === f
      ? { ...k, easing, ...(easing === 'cubicBezier' && bezier ? { bezier } : { bezier: undefined }) }
      : k
  );
}

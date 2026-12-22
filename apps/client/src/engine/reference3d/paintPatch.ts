/** Squares of a 3D object's paint on their way to others in the room (room-3d.ts in @atelier/shared) */
import {
  PAINT3D_CHUNK_BYTES, PAINT3D_MASK, PAINT3D_PARTS, PAINT3D_SQUARE as SIDE, compressTileBuffer, decompressTileBuffer, packPaint3D, paint3DKey, unpackPaint3D,
  type Paint3DPart, type Paint3DRecord,
} from '@atelier/shared';

const TEXELS = SIDE * SIDE, BYTES = TEXELS * 4;

/** `mask`: the texels that change (one byte each); null: all of them. A square of four values is all that colour */
export interface PatchTile { mask: Uint8Array | null; parts: Partial<Record<Paint3DPart, Uint8ClampedArray>> }
export type Patch = Map<number, PatchTile>;

/** A square of one colour is kept as that colour */
export function allSame(texels: Uint32Array, value: number): boolean {
  for (let i = 0; i < texels.length; i++) if (texels[i] !== value) return false;
  return true;
}
export const texelsOf = (square: Uint8ClampedArray) => new Uint32Array(square.buffer, square.byteOffset, square.byteLength >> 2);
export function compact(square: Uint8ClampedArray): Uint8ClampedArray {
  const texels = texelsOf(square);
  return allSame(texels, texels[0]) ? square.slice(0, 4) : square;
}
export function expand(square: Uint8ClampedArray): Uint8ClampedArray {
  if (square.length > 4) return square;
  const out = new Uint8ClampedArray(BYTES);
  texelsOf(out).fill(texelsOf(square.slice())[0]);
  return out;
}

function squeeze(bytes: Uint8Array): Uint8Array {
  const { compression, data } = compressTileBuffer(bytes, 'lz4');
  const smaller = compression === 'lz4' && data.length < bytes.length, body = smaller ? data : bytes;
  const out = new Uint8Array(body.length + 1);
  out[0] = smaller ? 1 : 0;
  out.set(body, 1);
  return out;
}
function unsqueeze(bytes: Uint8Array, length: number): Uint8Array | null {
  const body = bytes.subarray(1), out = bytes[0] === 1 ? decompressTileBuffer(body, 'lz4', length) : body;
  return out.length === length ? out : null;
}

/** One value after the other changes little: colour by colour, each as the step from its neighbour */
export function encodeSquare(square: Uint8ClampedArray): Uint8Array {
  if (square.length === 4) return new Uint8Array(square);
  const flat = new Uint8Array(BYTES);
  for (let c = 0; c < 4; c++) for (let i = 0; i < TEXELS; i++) {
    const near = i % SIDE ? i - 1 : i - SIDE;
    flat[c * TEXELS + i] = square[i * 4 + c] - (near < 0 ? 0 : square[near * 4 + c]);
  }
  return squeeze(flat);
}
export function decodeSquare(bytes: Uint8Array): Uint8ClampedArray | null {
  if (bytes.length === 4) return new Uint8ClampedArray(bytes);
  const flat = unsqueeze(bytes, BYTES);
  if (!flat) return null;
  const out = new Uint8ClampedArray(BYTES);
  for (let c = 0; c < 4; c++) for (let i = 0; i < TEXELS; i++) {
    const near = i % SIDE ? i - 1 : i - SIDE;
    out[i * 4 + c] = (flat[c * TEXELS + i] + (near < 0 ? 0 : out[near * 4 + c])) & 255;
  }
  return out;
}

export function encodeMask(mask: Uint8Array): Uint8Array {
  const bits = new Uint8Array(TEXELS / 8);
  for (let i = 0; i < TEXELS; i++) if (mask[i]) bits[i >> 3] |= 1 << (i & 7);
  return squeeze(bits);
}
function decodeMask(bytes: Uint8Array): Uint8Array | null {
  const bits = unsqueeze(bytes, TEXELS / 8);
  return bits && Uint8Array.from({ length: TEXELS }, (_, i) => (bits[i >> 3] >> (i & 7)) & 1);
}

/** Work in slices, so that painting goes on meanwhile */
export function slices(ms = 8) {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < ms) return;
    await new Promise((done) => setTimeout(done));
    since = performance.now();
  };
}

/** Squares as messages small enough to send. Always at least one: it also carries what is known of the paint as a whole */
export function toChunks(records: Paint3DRecord[], most = PAINT3D_CHUNK_BYTES): Array<{ data: Uint8Array; ids: Set<number> }> {
  const chunks: ReturnType<typeof toChunks> = [];
  const chunk = (part: Paint3DRecord[]) => chunks.push({ data: packPaint3D(part), ids: new Set(part.map(([key]) => Math.floor(key / 8))) });
  let from = 0, bytes = 0;
  records.forEach(([, data], i) => {
    if (bytes && bytes + data.length + 8 > most) { chunk(records.slice(from, i)); from = i; bytes = 0; }
    bytes += data.length + 8;
  });
  chunk(records.slice(from));
  return chunks;
}

/** Null when it cannot be read */
export async function readPatch(data: Uint8Array, size: number): Promise<Patch | null> {
  const records = unpackPaint3D(data, size);
  if (!records) return null;
  const patch: Patch = new Map(), rest = slices();
  for (const [key, bytes] of records) {
    const id = Math.floor(key / 8), part = key % 8;
    let tile = patch.get(id);
    if (!tile) patch.set(id, (tile = { mask: null, parts: {} }));
    if (part === PAINT3D_MASK) tile.mask = decodeMask(bytes);
    else {
      const square = decodeSquare(bytes);
      if (!square) return null;
      tile.parts[PAINT3D_PARTS[part]] = square;
    }
    await rest();
  }
  return patch;
}

export const maskKey = (id: number) => paint3DKey(id, PAINT3D_MASK);
export const partKey = (id: number, part: Paint3DPart) => paint3DKey(id, PAINT3D_PARTS.indexOf(part));

/** The same squares for a texture of another width */
export function fitPatch(patch: Patch, from: number, to: number): Patch {
  if (from === to) return patch;
  const out: Patch = new Map(), across = from / SIDE, wide = to / SIDE;
  const tileAt = (id: number, parts: PatchTile['parts']) => {
    let tile = out.get(id);
    if (!tile) out.set(id, (tile = { mask: new Uint8Array(TEXELS), parts: {} }));
    for (const part of Object.keys(parts) as Paint3DPart[]) tile.parts[part] ??= new Uint8ClampedArray(BYTES);
    return tile;
  };
  for (const [id, { mask, parts }] of patch) {
    const x0 = (id % across) * SIDE, y0 = Math.floor(id / across) * SIDE;
    const wholes = Object.entries(parts).map(([part, square]) => [part as Paint3DPart, expand(square)] as const);
    if (to > from) {
      const k = to / from;
      for (let ty = 0; ty < k; ty++) for (let tx = 0; tx < k; tx++) {
        const tile = tileAt(((y0 * k) / SIDE + ty) * wide + (x0 * k) / SIDE + tx, parts);
        for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++) {
          const i = y * SIDE + x, j = Math.floor((ty * SIDE + y) / k) * SIDE + Math.floor((tx * SIDE + x) / k);
          if (mask && !mask[j]) continue;
          tile.mask![i] = 1;
          for (const [part, square] of wholes) texelsOf(tile.parts[part]!)[i] = texelsOf(square)[j];
        }
      }
      continue;
    }
    const k = from / to, tile = tileAt(Math.floor(y0 / k / SIDE) * wide + Math.floor(x0 / k / SIDE), parts);
    const left = (x0 / k) % SIDE, top = (y0 / k) % SIDE;
    for (let y = 0; y < SIDE / k; y++) for (let x = 0; x < SIDE / k; x++) {
      const i = (top + y) * SIDE + left + x, sources: number[] = [];
      for (let sy = 0; sy < k; sy++) for (let sx = 0; sx < k; sx++) {
        const j = (y * k + sy) * SIDE + x * k + sx;
        if (!mask || mask[j]) sources.push(j);
      }
      if (!sources.length) continue;
      tile.mask![i] = 1;
      for (const [part, square] of wholes) for (let c = 0; c < 4; c++) {
        tile.parts[part]![i * 4 + c] = Math.round(sources.reduce((sum, j) => sum + square[j * 4 + c], 0) / sources.length);
      }
    }
  }
  return out;
}

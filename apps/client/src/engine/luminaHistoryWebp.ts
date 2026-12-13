/**
 * Lossy WebP for the replay tiles inside a .lumina file: several times smaller than LZ4 for painted
 * areas, so the 512 MB limit holds far more of the drawing process. The file stores WebP; opening it
 * turns the tiles back into LZ4 so the replay and this device's history store work as before.
 *
 * Only where the browser can encode WebP (Electron, Chrome / Android WebView); elsewhere tiles stay LZ4.
 */
import { compressTileBuffer, decompressTileBuffer } from '@atelier/shared';
import type { LuminaHistoryOp, LuminaHistoryTile } from './luminaHistory';

export const HISTORY_WEBP_QUALITY = 0.85;

type Canvas2D = { canvas: OffscreenCanvas | HTMLCanvasElement; ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D };

const pooledCanvases = new Map<string, Canvas2D>();

function makeCanvas(w: number, h: number): Canvas2D | null {
  const key = `${w}x${h}`;
  const cached = pooledCanvases.get(key);
  if (cached) return cached;
  try {
    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        const entry = { canvas, ctx };
        if (pooledCanvases.size < 16) pooledCanvases.set(key, entry);
        return entry;
      }
      return null;
    }
    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        const entry = { canvas, ctx };
        if (pooledCanvases.size < 16) pooledCanvases.set(key, entry);
        return entry;
      }
      return null;
    }
  } catch {
    // No canvas here
  }
  return null;
}

async function canvasToWebp(c: Canvas2D): Promise<Blob | null> {
  if ('convertToBlob' in c.canvas) {
    return c.canvas.convertToBlob({ type: 'image/webp', quality: HISTORY_WEBP_QUALITY });
  }
  const el = c.canvas as HTMLCanvasElement;
  return new Promise((resolve) => el.toBlob((b) => resolve(b), 'image/webp', HISTORY_WEBP_QUALITY));
}

let webpSupport: Promise<boolean> | null = null;
/** True where canvas WebP encoding really produces WebP (Safari and old engines fall back to PNG) */
export function canEncodeHistoryWebp(): Promise<boolean> {
  webpSupport ??= (async () => {
    const c = makeCanvas(2, 2);
    if (!c) return false;
    try {
      const blob = await canvasToWebp(c);
      return blob?.type === 'image/webp';
    } catch {
      return false;
    }
  })();
  return webpSupport;
}

const webpCache = new WeakMap<Uint8Array, LuminaHistoryTile>();

/** Premultiplied LZ4/raw tile → WebP tile (same size); null when it can't be encoded */
async function tileToWebp(t: LuminaHistoryTile): Promise<LuminaHistoryTile | null> {
  if (t.compression === 'webp') return t;
  const cached = webpCache.get(t.data);
  if (cached) return cached;
  const w = Math.floor(Number(t.width));
  const h = Math.floor(Number(t.height));
  if (!(w > 0) || !(h > 0)) return null;
  const len = w * h * 4;
  const raw = (t.compression || 'lz4') === 'lz4' ? decompressTileBuffer(t.data, 'lz4', len) : t.data;
  if (raw.byteLength < len) return null;
  const c = makeCanvas(w, h);
  if (!c) return null;
  const img = c.ctx.createImageData(w, h);
  const px = img.data;
  for (let i = 0; i < len; i += 4) {
    const a = raw[i + 3];
    if (!a) continue;
    px[i] = Math.min(255, Math.round((raw[i] * 255) / a));
    px[i + 1] = Math.min(255, Math.round((raw[i + 1] * 255) / a));
    px[i + 2] = Math.min(255, Math.round((raw[i + 2] * 255) / a));
    px[i + 3] = a;
  }
  c.ctx.putImageData(img, 0, 0);
  const blob = await canvasToWebp(c);
  if (!blob || blob.type !== 'image/webp') return null;
  const data = new Uint8Array(await blob.arrayBuffer());
  // Keep LZ4 where it is already smaller (nearly empty tiles)
  const out: LuminaHistoryTile = data.byteLength < t.data.byteLength
    ? { ...t, compression: 'webp', data }
    : t;
  webpCache.set(t.data, out);
  return out;
}

/** WebP tile → premultiplied LZ4 tile of the same size */
async function tileFromWebp(t: LuminaHistoryTile): Promise<LuminaHistoryTile | null> {
  if (t.compression !== 'webp') return t;
  const w = Math.floor(Number(t.width));
  const h = Math.floor(Number(t.height));
  if (!(w > 0) || !(h > 0) || typeof createImageBitmap !== 'function') return null;
  const bitmap = await createImageBitmap(new Blob([t.data as BlobPart], { type: 'image/webp' }), {
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none',
  });
  try {
    const c = makeCanvas(w, h);
    if (!c) return null;
    c.ctx.clearRect(0, 0, w, h);
    c.ctx.drawImage(bitmap, 0, 0, w, h);
    const px = c.ctx.getImageData(0, 0, w, h).data;
    const raw = new Uint8Array(px.length);
    for (let i = 0; i < px.length; i += 4) {
      const a = px[i + 3];
      if (!a) continue;
      raw[i] = Math.round((px[i] * a) / 255);
      raw[i + 1] = Math.round((px[i + 1] * a) / 255);
      raw[i + 2] = Math.round((px[i + 2] * a) / 255);
      raw[i + 3] = a;
    }
    const packed = compressTileBuffer(raw, 'lz4');
    return { ...t, compression: packed.compression, data: packed.data };
  } finally {
    bitmap.close();
  }
}

async function mapTiles(
  ops: readonly LuminaHistoryOp[],
  fn: (t: LuminaHistoryTile) => Promise<LuminaHistoryTile | null>,
  onProgress?: (done: number, total: number) => void,
): Promise<LuminaHistoryOp[]> {
  const out: LuminaHistoryOp[] = [];
  let lastYield = Date.now();
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    const tiles: LuminaHistoryTile[] | undefined = Array.isArray(op?.payload?.tiles) ? op.payload.tiles : undefined;
    if (!tiles?.length) {
      out.push(op);
      continue;
    }
    const next: LuminaHistoryTile[] = [];
    for (const t of tiles) {
      const converted = await fn(t).catch(() => null);
      if (converted) next.push(converted);
    }
    if (next.length) out.push({ ...op, payload: { ...op.payload, tiles: next } });
    if (Date.now() - lastYield > 30) {
      onProgress?.(i + 1, ops.length);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      lastYield = Date.now();
    }
  }
  onProgress?.(ops.length, ops.length);
  return out;
}

/** Re-encodes the history's tiles as WebP where that is smaller; unchanged where WebP can't be encoded */
export async function historyTilesToWebp(
  ops: readonly LuminaHistoryOp[],
  onProgress?: (done: number, total: number) => void,
): Promise<LuminaHistoryOp[]> {
  if (!(await canEncodeHistoryWebp())) return [...ops];
  // A tile that fails to encode keeps its LZ4 bytes
  return mapTiles(ops, async (t) => (await tileToWebp(t)) ?? t, onProgress);
}

/** Turns WebP tiles from a file back into LZ4; a tile that can't be decoded is left out */
export async function historyTilesFromWebp(ops: readonly LuminaHistoryOp[]): Promise<LuminaHistoryOp[]> {
  if (!ops.some((op) => op?.payload?.tiles?.some?.((t: LuminaHistoryTile) => t?.compression === 'webp'))) return [...ops];
  return mapTiles(ops, tileFromWebp);
}

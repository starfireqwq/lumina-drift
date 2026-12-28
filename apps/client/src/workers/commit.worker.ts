import '../utils/enginePolyfills';
import {
  compressTileBuffer,
  decodeLTileAsync,
  decompressTileBuffer,
  packTileBases,
  readSolidLTileColor,
  type StoredTileCompression,
  type TileData,
} from '@atelier/shared';
import { applyColorOutline, applyErasePreserveOutline, type OutlineSettings } from '../engine/colorOutline';
import { bucketMask, paintGradientTiles, type GradientPaint } from '../engine/rasterToolPixels';
import { sampleTile, type TileSample, type TileSampleView } from '../engine/tileSample';

/** Commit work off the main thread: LZ4 / ltile codecs for tiles, and outline-brush rings */
type Request =
  | { id: number; kind: 'bucket'; args: Parameters<typeof bucketMask> }
  | { id: number; kind: 'gradient'; tiles: TileData[]; options: GradientPaint }
  | { id: number; kind: 'compress'; tiles: Array<{ col: number; row: number; width: number; height: number; raw: Uint8Array }> }
  /** Cold layer tiles (animation frames / hydration): compressed → premultiplied RGBA; null = empty / undecodable */
  | { id: number; kind: 'decode'; tiles: Array<{ data: Uint8Array; compression: StoredTileCompression; w: number; h: number }> }
  /** Tiles shrunk to their place in a thumbnail or low-resolution preview; null = nothing to show */
  | { id: number; kind: 'sample'; view: TileSampleView; tiles: Array<{ data: Uint8Array; compression: StoredTileCompression; w: number; h: number; col: number; row: number }> }
  /** Tiles before and after an edit → what a room needs to merge it (concurrent-merge.ts) */
  | { id: number; kind: 'bases'; before: TileData[]; after: TileData[] }
  /** Resident snapshot tiles: returns Uint8Array (mixed), packed RGBA uint32 (solid uniform), or null (empty) */
  | { id: number; kind: 'decodeSnapshot'; tiles: Array<{ data: Uint8Array; compression: StoredTileCompression; w: number; h: number }> }
  | {
      id: number;
      kind: 'outline';
      color: string;
      outline: OutlineSettings;
      erasePreserve?: boolean;
      /** px: a bw×bh window around a w×h tile that starts at (ox, oy) inside it */
      regions: Array<{ px: Uint8Array; bw: number; bh: number; ox: number; oy: number; w: number; h: number }>;
    };

/** An empty tile comes back as null (nothing to put on the GPU) */
export function decodeTileHere(t: { data: Uint8Array; compression: StoredTileCompression; w: number; h: number }): Uint8Array | null {
  const len = t.w * t.h * 4;
  if (len <= 0) return null;
  if (t.compression === 'ltile') {
    const solid = readSolidLTileColor(t.data);
    if (solid === 0) return null;
  }
  const raw = t.compression === 'lz4' || t.compression === 'ltile'
    ? decompressTileBuffer(t.data, t.compression, len)
    : t.data.slice(0, len);
  if (!raw || raw.length < len) return null;
  const u = new Uint32Array(raw.buffer, raw.byteOffset, len >> 2);
  for (let i = 0; i < u.length; i++) if (u[i]) return raw;
  return null;
}

/** decodeTileHere through the browser's own inflate, about twice as fast for file tiles */
async function decodeTileFast(t: { data: Uint8Array; compression: StoredTileCompression; w: number; h: number }): Promise<Uint8Array | null> {
  if (t.compression !== 'ltile' || typeof DecompressionStream !== 'function' || t.data.length <= 5) return decodeTileHere(t);
  try {
    const raw = await decodeLTileAsync(t.data, t.w * t.h * 4);
    const u = new Uint32Array(raw.buffer, raw.byteOffset, raw.length >> 2);
    for (let i = 0; i < u.length; i++) if (u[i]) return raw;
    return null;
  } catch {
    return decodeTileHere(t);
  }
}

/**
 * Decodes a snapshot tile and classifies it in one pass:
 * - `null`: completely transparent (all 0)
 * - `number`: uniform solid RGBA packed as `(r | (g << 8) | (b << 16) | (a << 24)) >>> 0` (zero buffer transfer!)
 * - `Uint8Array`: mixed pixels
 */
export function decodeSnapshotTileHere(
  t: { data: Uint8Array; compression: StoredTileCompression; w: number; h: number },
): Uint8Array | number | null {
  const len = t.w * t.h * 4;
  if (len <= 0) return null;
  if (t.compression === 'ltile') {
    const solid = readSolidLTileColor(t.data);
    if (solid !== null) return solid === 0 ? null : solid;
  }
  const raw = t.compression === 'lz4' || t.compression === 'ltile'
    ? decompressTileBuffer(t.data, t.compression, len)
    : t.data.slice(0, len);
  if (!raw || raw.length < len) return null;
  const u = new Uint32Array(raw.buffer, raw.byteOffset, len >> 2);
  const first = u[0];
  for (let i = 1; i < u.length; i++) {
    if (u[i] !== first) return raw;
  }
  if (first === 0) return null;
  return (raw[0] | (raw[1] << 8) | (raw[2] << 16) | (raw[3] << 24)) >>> 0;
}

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    if (data.kind === 'bucket') {
      const result = bucketMask(...data.args);
      self.postMessage({ id: data.id, result }, { transfer: result?.data ? [result.data.buffer] : [] });
      return;
    }
    if (data.kind === 'gradient') {
      const result = paintGradientTiles(data.tiles, data.options, new OffscreenCanvas(1, 1));
      self.postMessage({ id: data.id, result }, { transfer: result.map((tile) => (tile.data as Uint8Array).buffer as ArrayBuffer) });
      return;
    }
    if (data.kind === 'compress') {
      const tiles = data.tiles.map((t) => {
        const { compression, data: bytes } = compressTileBuffer(t.raw, 'lz4');
        return { col: t.col, row: t.row, width: t.width, height: t.height, compression, data: bytes, byteLength: bytes.byteLength };
      });
      self.postMessage({ id: data.id, result: tiles }, { transfer: tiles.map((t) => t.data.buffer as ArrayBuffer) });
      return;
    }
    if (data.kind === 'bases') {
      const result = packTileBases(data.before, data.after);
      self.postMessage({ id: data.id, result }, { transfer: result.flatMap((base) => (base.data ? [base.data.buffer as ArrayBuffer] : [])) });
      return;
    }
    if (data.kind === 'decode') {
      const out: Array<Uint8Array | null> = [];
      for (const t of data.tiles) out.push(await decodeTileFast(t));
      self.postMessage({ id: data.id, result: out }, { transfer: out.flatMap((p) => (p ? [p.buffer as ArrayBuffer] : [])) });
      return;
    }
    if (data.kind === 'sample') {
      const out: Array<TileSample | null> = [];
      for (const t of data.tiles) {
        const raw = await decodeTileFast(t);
        out.push(raw && sampleTile(data.view, t, raw));
      }
      self.postMessage({ id: data.id, result: out }, { transfer: out.flatMap((s) => (s ? [s.px.buffer] : [])) });
      return;
    }
    if (data.kind === 'decodeSnapshot') {
      const out = data.tiles.map((t) => decodeSnapshotTileHere(t));
      self.postMessage(
        { id: data.id, result: out },
        { transfer: out.flatMap((p) => (p instanceof Uint8Array ? [p.buffer as ArrayBuffer] : [])) },
      );
      return;
    }
    const rings = data.regions.map((r) => {
      const changed = data.erasePreserve
        ? applyErasePreserveOutline(r.px, r.bw, r.bh, data.outline)
        : applyColorOutline(r.px, r.bw, r.bh, data.color, data.outline);
      if (!changed) return null;
      const out = new Uint8Array(r.w * r.h * 4);
      for (let y = 0; y < r.h; y++) {
        const src = ((y + r.oy) * r.bw + r.ox) * 4;
        out.set(r.px.subarray(src, src + r.w * 4), y * r.w * 4);
      }
      return out;
    });
    self.postMessage({ id: data.id, result: rings }, { transfer: rings.flatMap((p) => (p ? [p.buffer] : [])) });
  } catch (error) {
    if (data.kind === 'compress') {
      const returnedRaw = data.tiles.map((t) => t.raw);
      const transfer = returnedRaw
        .filter((buf) => buf.byteOffset === 0 && buf.byteLength === buf.buffer.byteLength && buf.byteLength > 0)
        .map((buf) => buf.buffer as ArrayBuffer);
      self.postMessage({ id: data.id, error: String(error), returnedRaw }, { transfer });
      return;
    }
    self.postMessage({ id: data.id, error: String(error) });
  }
};

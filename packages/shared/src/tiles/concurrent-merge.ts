import type { TileCompression, TileData } from '../types/tiles';
import { compressTileBuffer, decompressTileBuffer } from './tile-compress';
import { tileToRgba } from './undo-merge';

/**
 * Two painters can edit the same 256×256 tile before either has seen the other's edit. Each sends the whole tile
 * as it looks on their own screen, so whichever arrives last used to wipe out the other's ink. Whoever orders the
 * edits (the server, or the host of a direct room) puts them together here instead, and a painter's screen does
 * the same with edits of its own that are not confirmed yet, so every copy ends up with the same pixels.
 */

/**
 * What a tile looked like before an edit, for the pixels that edit changed. `data` is missing when the tile was
 * blank. Unpacked it is one bit per pixel (changed or not) followed by the old RGBA of the changed pixels, 0 elsewhere.
 */
export interface TileBase {
  col: number;
  row: number;
  compression?: TileCompression;
  data?: Uint8Array;
}

const words = (px: Uint8Array) =>
  px.byteOffset % 4 === 0
    ? new Uint32Array(px.buffer, px.byteOffset, px.byteLength >> 2)
    : new Uint32Array(px.slice().buffer);

/**
 * Both edits start from `common`; `later` was ordered after `earlier`. Pixels only one of them changed are taken
 * as they are. Where both painted, the later paint goes over the earlier one the way it went over `common`, so a
 * soft edge does not cut a hole into the line below it. Premultiplied RGBA. With `keepEarlier` (an undo) the
 * earlier edit stays there instead.
 */
export function mergeConcurrentPixels(common: Uint8Array, earlier: Uint8Array, later: Uint8Array, keepEarlier = false): Uint8Array {
  const out = new Uint8Array(earlier.length);
  out.set(earlier);
  const c32 = words(common), e32 = words(earlier), l32 = words(later), o32 = words(out);
  const n = Math.min(c32.length, e32.length, l32.length);
  for (let p = 0; p < n; p++) {
    if (l32[p] === c32[p] || l32[p] === e32[p]) continue;
    if (e32[p] === c32[p]) { o32[p] = l32[p]; continue; }
    if (keepEarlier) continue;
    const i = p * 4;
    // How much of what was there the later edit covers: the least that explains every channel
    let cover = later[i + 3] > common[i + 3] ? (later[i + 3] - common[i + 3]) / (255 - common[i + 3]) : 0;
    for (let k = 0; k < 4; k++) {
      if (later[i + k] < common[i + k]) cover = Math.max(cover, (common[i + k] - later[i + k]) / common[i + k]);
    }
    const keep = 1 - cover;
    const at = (k: number) => Math.min(255, Math.max(0, Math.round(earlier[i + k] * keep + later[i + k] - common[i + k] * keep)));
    const a = at(3);
    out[i] = Math.min(a, at(0));
    out[i + 1] = Math.min(a, at(1));
    out[i + 2] = Math.min(a, at(2));
    out[i + 3] = a;
  }
  return out;
}

/** The part of `before` that an edit needs to be merged later on; null when the two do not fit together */
export function packTileBase(before: TileData | undefined, after: TileData): TileBase | null {
  if (!before || before.width !== after.width || before.height !== after.height) return null;
  const pixels = after.width * after.height;
  const old = tileToRgba(before);
  if (old.length !== pixels * 4) return null;
  const old32 = words(old);
  if (old32.every((px) => px === 0)) return { col: after.col, row: after.row };
  const now = tileToRgba(after);
  if (now.length !== pixels * 4) return null;
  const now32 = words(now);
  const mask = Math.ceil(pixels / 32) * 4;
  const packed = new Uint8Array(mask + pixels * 4);
  const packed32 = new Uint32Array(packed.buffer);
  for (let p = 0; p < pixels; p++) {
    if (old32[p] === now32[p]) continue;
    packed[p >> 3] |= 1 << (p & 7);
    packed32[(mask >> 2) + p] = old32[p];
  }
  const { compression, data } = compressTileBuffer(packed, 'lz4');
  return { col: after.col, row: after.row, compression, data };
}

export function packTileBases(before: readonly TileData[], after: readonly TileData[]): TileBase[] {
  const old = new Map(before.map((tile) => [`${tile.col}_${tile.row}`, tile]));
  return after.flatMap((tile) => packTileBase(old.get(`${tile.col}_${tile.row}`), tile) ?? []);
}

/** The tile before the edit, except that pixels the edit left alone are the ones of `after` */
export function unpackTileBase(base: TileBase | undefined, after: Uint8Array): Uint8Array | null {
  if (!base) return null;
  if (!(base.data instanceof Uint8Array)) return new Uint8Array(after.length);
  const pixels = after.length >> 2;
  const mask = Math.ceil(pixels / 32) * 4;
  const packed = decompressTileBuffer(base.data, base.compression ?? 'raw', mask + pixels * 4);
  if (packed.length !== mask + pixels * 4) return null;
  const out = new Uint8Array(after.length);
  for (let p = 0, i = 0; p < pixels; p++, i += 4) {
    const from = packed[p >> 3] & (1 << (p & 7)) ? packed : after;
    const o = from === packed ? mask + i : i;
    out[i] = from[o];
    out[i + 1] = from[o + 1];
    out[i + 2] = from[o + 2];
    out[i + 3] = from[o + 3];
  }
  return out;
}

export interface OrderedTileEdit {
  layerId: string;
  /** Who drew it: an edit is never merged against the same painter's own earlier ones */
  sender: string;
  /** The last edit the painter's screen showed when the tiles were read. Too low is safe, only slower */
  baseSeq: number;
  /** The place this edit gets in the order */
  seq: number;
  tiles: TileData[];
  /** Their tile before the edit; null when unknown, then the tile replaces what is there */
  baseOf: (tile: TileData, after: Uint8Array) => Uint8Array | null;
  isUndo?: boolean;
}

/** Sizes come from other people's devices: nothing larger than a tile could ever be is unpacked */
const MAX_MERGED_PIXELS = 1024 * 1024;

interface LatestTile {
  tile: TileData;
  seq: number;
  sender: string;
  /** The last edit by anyone else */
  otherSeq: number;
}

const bytesOf = (tile: TileData) => (tile.data instanceof Uint8Array ? tile.data.byteLength : String(tile.data).length);

/** Received tiles are often views into the message they came in, which would stay in memory as a whole */
const detached = (tile: TileData): TileData =>
  tile.data instanceof Uint8Array && tile.data.buffer.byteLength > tile.data.byteLength * 2 ? { ...tile, data: Uint8Array.from(tile.data) } : tile;

/**
 * Kept by whoever orders the edits of a room. Remembers the latest version of recently edited tiles, and merges an
 * edit whose painter had not seen that version. Everything else passes through without being decoded.
 */
export class ConcurrentTileMerger {
  private readonly latest = new Map<string, LatestTile>();
  private bytes = 0;

  constructor(private readonly maxBytes = 48 * 1024 * 1024) {}

  /** The tiles as they are after this edit: for the stored copy and for everyone in the room */
  order(edit: OrderedTileEdit): { tiles: TileData[]; merged: boolean } {
    let merged = false;
    const tiles = edit.tiles.map((tile) => {
      if (!tile) return tile;
      const key = `${edit.layerId}\0${tile.col}_${tile.row}`;
      const known = this.latest.get(key);
      const otherSeq = !known ? 0 : known.sender === edit.sender ? known.otherSeq : known.seq;
      let result = tile;
      if (known && otherSeq > edit.baseSeq && known.tile.width === tile.width && known.tile.height === tile.height &&
        tile.width * tile.height <= MAX_MERGED_PIXELS) {
        const after = tileToRgba(tile);
        const common = edit.baseOf(tile, after);
        const current = tileToRgba(known.tile);
        if (common && common.length === after.length && current.length === after.length) {
          const { compression, data } = compressTileBuffer(mergeConcurrentPixels(common, current, after, edit.isUndo), 'lz4');
          result = { ...tile, compression, data, byteLength: data.byteLength };
          merged = true;
        }
      }
      if (known) this.bytes -= bytesOf(known.tile);
      this.latest.delete(key); // the newest goes to the end
      this.latest.set(key, { tile: detached(result), seq: edit.seq, sender: edit.sender, otherSeq });
      this.bytes += bytesOf(result);
      return result;
    });
    for (const [key, old] of this.latest) {
      if (this.bytes <= this.maxBytes) break;
      this.latest.delete(key);
      this.bytes -= bytesOf(old.tile);
    }
    return { tiles, merged };
  }

  /** The layer changed in a way that did not come through here */
  forgetLayer(layerId: string): void {
    for (const [key, old] of this.latest) {
      if (!key.startsWith(`${layerId}\0`)) continue;
      this.latest.delete(key);
      this.bytes -= bytesOf(old.tile);
    }
  }

  clear(): void {
    this.latest.clear();
    this.bytes = 0;
  }
}

interface PendingEdit {
  id: string;
  isUndo: boolean;
  tiles: Map<string, { before?: TileData; after: TileData }>;
}

/**
 * Kept by a painter for the canvas on screen: edits of their own that the room has not confirmed, and under them
 * the confirmed version of those tiles. Edits and confirmations have to be passed in the order of the room.
 */
export class UnconfirmedTileEdits {
  private pending: PendingEdit[] = [];
  private readonly confirmed = new Map<string, TileData | undefined>();

  add(layerId: string, id: string, before: readonly TileData[] | undefined, after: readonly TileData[], isUndo = false): void {
    const old = new Map(before?.map((t) => [`${t.col}_${t.row}`, t]));
    const tiles: PendingEdit['tiles'] = new Map();
    for (const tile of after) {
      const at = `${tile.col}_${tile.row}`, key = `${layerId}\0${at}`;
      tiles.set(key, { before: old.get(at), after: tile });
      if (!this.confirmed.has(key)) this.confirmed.set(key, old.get(at));
    }
    this.pending.push({ id, isUndo, tiles });
  }

  /** Whether any of these tiles has an edit of ours that is not confirmed */
  covers(layerId: string, tiles: readonly TileData[]): boolean {
    return tiles.some((t) => this.confirmed.has(`${layerId}\0${t.col}_${t.row}`));
  }

  /** Someone else's edit: the tiles to show, with our unconfirmed edits still on top */
  receive(layerId: string, tiles: readonly TileData[]): TileData[] {
    return tiles.map((tile) => {
      const key = `${layerId}\0${tile.col}_${tile.row}`;
      if (!this.confirmed.has(key)) return tile;
      this.confirmed.set(key, tile);
      return this.show(key, tile);
    });
  }

  /**
   * One of our edits got its place in the order. `tiles` is what the room made of it where that differs from what
   * we sent; those are returned for the screen, with later edits of ours on top. A large edit travels in parts:
   * `part` names the tiles this confirmation is about.
   */
  settle(layerId: string, id: string, tiles: readonly TileData[] = [], part?: readonly { col: number; row: number }[]): TileData[] {
    const edit = this.pending.find((pending) => pending.id === id);
    const keys = part ? part.map((t) => `${layerId}\0${t.col}_${t.row}`) : [...edit?.tiles.keys() ?? []];
    for (const key of keys) {
      const own = edit?.tiles.get(key);
      if (!own) continue;
      this.confirmed.set(key, own.after);
      edit!.tiles.delete(key);
    }
    if (edit && !edit.tiles.size) this.pending.splice(this.pending.indexOf(edit), 1);
    const shown = this.receive(layerId, tiles);
    for (const key of keys) {
      if (!this.pending.some((p) => p.tiles.has(key))) this.confirmed.delete(key);
    }
    return shown;
  }

  clear(): void {
    this.pending = [];
    this.confirmed.clear();
  }

  private show(key: string, tile: TileData): TileData {
    let pixels = tileToRgba(tile);
    let changed = false;
    for (const edit of this.pending) {
      const own = edit.tiles.get(key);
      if (!own || own.after.width !== tile.width || own.after.height !== tile.height) continue;
      const after = tileToRgba(own.after);
      pixels = own.before ? mergeConcurrentPixels(tileToRgba(own.before), pixels, after, edit.isUndo) : after;
      changed = true;
    }
    return changed ? { ...tile, compression: 'raw', data: pixels, byteLength: pixels.byteLength } : tile;
  }
}

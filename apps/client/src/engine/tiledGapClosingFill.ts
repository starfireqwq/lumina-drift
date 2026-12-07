import { colorDistanceRgba, type Point2D } from '@atelier/shared';
import type { Rect } from './LayerManager';
import { chamferDistanceTransform, GAP_CLOSING_MAX_PX } from './gapClosingFill';
import { buildTiledMask, FULL_TILE_BITS as FULL, TILE_SIDE, type TiledFillOptions } from './tiledBucketFill';

/**
 * v1.6.0 round 4 — ColorDrop gap closing for canvases too big for one full-size read (the tiled
 * bucket path: ≥ 16M px, or no full-canvas textures). Same result as `gapClosedFloodMask`, keeping
 * only bitsets per 256 px tile:
 *
 * 1. A 1024 px block at a time, read the block plus a (gap + 1) px border and run the 3-4 chamfer
 *    distance transform there. A wall further than gap px (straight or diagonal) is at chamfer
 *    distance > 3 × gap, and the shortest chamfer path stays inside the box of its two ends, so the
 *    border is enough for an exact "core" (distance > 3 × gap) and "similar" bit for every pixel.
 * 2. From the drop, find the nearest core pixel within 2 × gap steps (same search order as the full
 *    version), then flood the core 4-connected across tiles.
 * 3. Grow back gap + 1 rings (8-connected) through similar pixels. Each output tile looks at the core
 *    fill within gap + 1 px of it, so the rings are exact across tile edges.
 *
 * Tiles that are all core (no line within gap px) take a shortcut in every step, so open areas of a
 * 13000 × 7000 canvas cost little more than reading them once.
 *
 * Returns null when a drop has no core near it (a strip thinner than the gap) or when the reference
 * changed: the caller then uses the plain tiled fill.
 */
const SIDE = TILE_SIDE;
const TILE_PIXELS = SIDE * SIDE;
const TILE_BYTES = TILE_PIXELS >> 3;
const BLOCK_TILES = 4;
const INF = 0xffff;
const UNSEEN = 255;
const WALL = 254;
const bit = (data: Uint8Array, index: number) => data[index >> 3] & (1 << (index & 7));
const mark = (data: Uint8Array, index: number) => { data[index >> 3] |= 1 << (index & 7); };
const EMPTY = new Uint8Array(TILE_BYTES);

interface TileInfo { core: Uint8Array; similar: Uint8Array; allCore: boolean }
const ALL_CORE: TileInfo = { core: FULL, similar: FULL, allCore: true };
const NO_CORE: TileInfo = { core: EMPTY, similar: EMPTY, allCore: false };

export async function tiledGapClosedFill(
  width: number, height: number, seeds: Point2D[], tolerance: number, gap: number, expand: number,
  read: (rect: Rect) => Promise<Uint8Array>, current: () => boolean,
  { isRectEmpty }: TiledFillOptions = {},
) {
  const g = Math.max(0, Math.min(GAP_CLOSING_MAX_PX, Math.round(gap)));
  if (g <= 0 || width <= 0 || height <= 0) return null;
  const halo = g + 1;
  const coreMin = g * 3;
  const cols = Math.ceil(width / SIDE);
  const rows = Math.ceil(height / SIDE);
  const keyAt = (x: number, y: number) => Math.floor(y / SIDE) * cols + Math.floor(x / SIDE);
  const localAt = (x: number, y: number) => (y % SIDE) * SIDE + x % SIDE;
  const inBounds = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height;
  const getRect = (key: number): Rect => {
    const x = key % cols * SIDE;
    const y = Math.floor(key / cols) * SIDE;
    return { x, y, w: Math.min(SIDE, width - x), h: Math.min(SIDE, height - y) };
  };
  /** A rect grown by the border, clipped to the canvas */
  const withHalo = (rect: Rect): Rect => {
    const x = Math.max(0, rect.x - halo);
    const y = Math.max(0, rect.y - halo);
    return { x, y, w: Math.min(width, rect.x + rect.w + halo) - x, h: Math.min(height, rect.y + rect.h + halo) - y };
  };
  const tilesOver = (rect: Rect) => {
    const keys: number[] = [];
    for (let ty = Math.floor(rect.y / SIDE); ty <= Math.floor((rect.y + rect.h - 1) / SIDE); ty++) {
      for (let tx = Math.floor(rect.x / SIDE); tx <= Math.floor((rect.x + rect.w - 1) / SIDE); tx++) keys.push(ty * cols + tx);
    }
    return keys;
  };
  let yieldAt = performance.now() + 12;
  const breathe = async () => {
    if (performance.now() < yieldAt) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    yieldAt = performance.now() + 12;
  };

  const result = new Map<number, Uint8Array>();
  const bounds = { minX: width, minY: height, maxX: -1, maxY: -1 };
  let count = 0;
  const addBounds = (x0: number, y0: number, x1: number, y1: number) => {
    if (x0 < bounds.minX) bounds.minX = x0;
    if (y0 < bounds.minY) bounds.minY = y0;
    if (x1 > bounds.maxX) bounds.maxX = x1;
    if (y1 > bounds.maxY) bounds.maxY = y1;
  };

  for (const seed of seeds) {
    const sx = Math.round(seed.x);
    const sy = Math.round(seed.y);
    if (!inBounds(sx, sy)) continue;
    const sample = { x: sx, y: sy, w: 1, h: 1 };
    const [r, gr, b, a] = isRectEmpty?.(sample) ? [0, 0, 0, 0] : await read(sample);
    if (!current()) return null;
    const emptyMatchesSeed = colorDistanceRgba(0, 0, 0, 0, r, gr, b, a) <= tolerance;

    // 1. core / similar bits, a 1024 px block (16 tiles) plus its border per read
    const info = new Map<number, TileInfo>();
    const tileInfo = async (key: number) => {
      const known = info.get(key);
      if (known) return known;
      const tx0 = Math.floor((key % cols) / BLOCK_TILES) * BLOCK_TILES;
      const ty0 = Math.floor(Math.floor(key / cols) / BLOCK_TILES) * BLOCK_TILES;
      const blockRect = { x: tx0 * SIDE, y: ty0 * SIDE, w: 0, h: 0 };
      blockRect.w = Math.min(width, (tx0 + BLOCK_TILES) * SIDE) - blockRect.x;
      blockRect.h = Math.min(height, (ty0 + BLOCK_TILES) * SIDE) - blockRect.y;
      const crop = withHalo(blockRect);
      const blockKeys = tilesOver(blockRect);
      if (isRectEmpty?.(crop)) {
        const block = emptyMatchesSeed ? ALL_CORE : NO_CORE;
        for (const k of blockKeys) info.set(k, block);
        return block;
      }
      const px = await read(crop);
      const cw = crop.w;
      const ch = crop.h;
      const dist = new Uint16Array(cw * ch);
      let walls = 0;
      for (let i = 0, p = 0; i < dist.length; i++, p += 4) {
        const dr = px[p] - r;
        const dg = px[p + 1] - gr;
        const db = px[p + 2] - b;
        const da = px[p + 3] - a;
        if (Math.sqrt(0.299 * dr * dr + 0.587 * dg * dg + 0.114 * db * db + 0.25 * da * da) <= tolerance) dist[i] = INF;
        else walls++;
      }
      if (!walls || walls === dist.length) {
        const block = walls ? NO_CORE : ALL_CORE;
        for (const k of blockKeys) info.set(k, block);
        await breathe();
        return block;
      }
      chamferDistanceTransform(dist, cw, ch);
      for (const k of blockKeys) {
        const rect = getRect(k);
        let core: Uint8Array | null = null;
        let similar: Uint8Array | null = null;
        let coreCount = 0;
        let similarCount = 0;
        for (let ly = 0; ly < rect.h; ly++) {
          const row = (rect.y + ly - crop.y) * cw + rect.x - crop.x;
          for (let lx = 0; lx < rect.w; lx++) {
            const d = dist[row + lx];
            if (!d) continue;
            const index = ly * SIDE + lx;
            similar ??= new Uint8Array(TILE_BYTES);
            mark(similar, index);
            similarCount++;
            if (d > coreMin) {
              core ??= new Uint8Array(TILE_BYTES);
              mark(core, index);
              coreCount++;
            }
          }
        }
        const area = rect.w * rect.h;
        info.set(k, coreCount === area ? ALL_CORE : similarCount === 0 ? NO_CORE : {
          core: core ?? EMPTY,
          similar: similarCount === area ? FULL : similar!,
          allCore: false,
        });
      }
      await breathe();
      return info.get(key)!;
    };
    const has = (which: 'core' | 'similar', x: number, y: number) => {
      const tile = info.get(keyAt(x, y));
      return !!tile && !!bit(tile[which], localAt(x, y));
    };

    // 2a. the nearest core pixel within 2 × gap steps of the drop (same order as gapClosedFloodMask)
    const reach = g * 2;
    const box = { x: Math.max(0, sx - reach - 1), y: Math.max(0, sy - reach - 1), w: 0, h: 0 };
    box.w = Math.min(width, sx + reach + 2) - box.x;
    box.h = Math.min(height, sy + reach + 2) - box.y;
    for (const key of tilesOver(box)) await tileInfo(key);
    if (!current()) return null;
    let start: [number, number] | null = has('core', sx, sy) ? [sx, sy] : null;
    if (!start) {
      const seen = new Set<number>([sy * width + sx]);
      const queue: Array<[number, number, number]> = [[sx, sy, 0]];
      for (let head = 0; head < queue.length && !start; head++) {
        const [x, y, depth] = queue[head];
        if (depth >= reach) continue;
        for (let dy = -1; dy <= 1 && !start; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            const ny = y + dy;
            if ((!dx && !dy) || !inBounds(nx, ny)) continue;
            const j = ny * width + nx;
            if (seen.has(j) || !has('similar', nx, ny)) continue;
            if (has('core', nx, ny)) { start = [nx, ny]; break; }
            seen.add(j);
            queue.push([nx, ny, depth + 1]);
          }
        }
      }
    }
    if (!start) return null;

    // 2b. flood the core, 4-connected, a tile at a time
    const coreFill = new Map<number, Uint8Array>();
    const fullCore = new Set<number>();
    const pending = new Map<number, Set<number>>([
      [keyAt(start[0], start[1]), new Set([localAt(start[0], start[1])])],
    ]);
    const queue = new Uint16Array(TILE_PIXELS);
    const visit = (next: number, index: number) => {
      if (fullCore.has(next)) return;
      const neighbor = info.get(next);
      if (neighbor && !bit(neighbor.core, index)) return;
      const other = coreFill.get(next);
      if (other && bit(other, index)) return;
      const list = pending.get(next);
      if (!list) pending.set(next, new Set([index]));
      else if (!neighbor?.allCore) list.add(index);
    };
    while (pending.size) {
      if (!current()) return null;
      const [key, entries] = pending.entries().next().value!;
      pending.delete(key);
      if (fullCore.has(key)) continue;
      const rect = getRect(key);
      const tile = await tileInfo(key);
      if (tile.core === EMPTY) continue;
      if (tile.allCore) {
        // Every pixel is core: the whole tile joins, and the flood carries on over all four edges
        coreFill.set(key, FULL);
        fullCore.add(key);
        const crossEdge = (x: number, y: number, step: number, length: number) => {
          if (!inBounds(x, y)) return;
          const next = keyAt(x, y);
          if (fullCore.has(next)) return;
          const index = localAt(x, y);
          const known = info.get(next);
          if (known?.allCore) visit(next, index);
          else if (known?.core !== EMPTY) {
            for (let i = 0; i < length; i++) visit(next, index + i * step);
          }
        };
        crossEdge(rect.x, rect.y - 1, 1, rect.w);
        crossEdge(rect.x, rect.y + rect.h, 1, rect.w);
        crossEdge(rect.x - 1, rect.y, SIDE, rect.h);
        crossEdge(rect.x + rect.w, rect.y, SIDE, rect.h);
        await breathe();
        continue;
      }
      const core = tile.core;
      let filled = coreFill.get(key);
      if (!filled) filled = new Uint8Array(TILE_BYTES);
      const done = filled;
      let tail = 0;
      const enqueue = (index: number) => {
        if (bit(done, index) || !bit(core, index)) return;
        mark(done, index);
        queue[tail++] = index;
      };
      for (const entry of entries) enqueue(entry);
      if (!tail) continue;
      coreFill.set(key, done);
      const crossEdge = (x: number, y: number) => {
        if (inBounds(x, y)) visit(keyAt(x, y), localAt(x, y));
      };
      for (let head = 0; head < tail; head++) {
        const index = queue[head];
        const lx = index % SIDE;
        const ly = (index - lx) / SIDE;
        const x = rect.x + lx;
        const y = rect.y + ly;
        if (lx > 0) enqueue(index - 1); else crossEdge(x - 1, y);
        if (lx + 1 < rect.w) enqueue(index + 1); else crossEdge(x + 1, y);
        if (ly > 0) enqueue(index - SIDE); else crossEdge(x, y - 1);
        if (ly + 1 < rect.h) enqueue(index + SIDE); else crossEdge(x, y + 1);
      }
      await breathe();
    }

    // 3. grow back gap + 1 rings through similar pixels, one output tile (plus border) at a time
    const outputs = new Set<number>();
    for (const key of coreFill.keys()) {
      const tx = key % cols;
      const ty = Math.floor(key / cols);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = tx + dx;
          const ny = ty + dy;
          if (nx >= 0 && ny >= 0 && nx < cols && ny < rows) outputs.add(ny * cols + nx);
        }
      }
    }
    for (const key of outputs) {
      if (!current()) return null;
      const rect = getRect(key);
      const prior = result.get(key);
      if (prior === FULL) continue;
      if (fullCore.has(key)) {
        // A tile that is all core fill is all filled
        let added = rect.w * rect.h;
        if (prior) {
          for (let ly = 0; ly < rect.h; ly++) for (let lx = 0; lx < rect.w; lx++) if (bit(prior, ly * SIDE + lx)) added--;
        }
        result.set(key, FULL);
        count += added;
        addBounds(rect.x, rect.y, rect.x + rect.w - 1, rect.y + rect.h - 1);
        continue;
      }
      const crop = withHalo(rect);
      const near = tilesOver(crop);
      for (const k of near) await tileInfo(k);
      const ownCore = coreFill.get(key);
      if (info.get(key)!.similar === EMPTY) continue;
      const cw = crop.w;
      const depth = new Uint8Array(cw * crop.h).fill(WALL);
      let canGrow = false;
      for (const k of near) {
        const similar = info.get(k)!.similar;
        if (similar === EMPTY) continue;
        const filled = coreFill.get(k);
        const tileRect = getRect(k);
        const x0 = Math.max(crop.x, tileRect.x);
        const x1 = Math.min(crop.x + crop.w, tileRect.x + tileRect.w);
        const y0 = Math.max(crop.y, tileRect.y);
        const y1 = Math.min(crop.y + crop.h, tileRect.y + tileRect.h);
        for (let y = y0; y < y1; y++) {
          const row = (y - crop.y) * cw - crop.x;
          if (filled === FULL) {
            depth.fill(0, row + x0, row + x1);
            continue;
          }
          if (similar === FULL && !filled) {
            depth.fill(UNSEEN, row + x0, row + x1);
            canGrow = true;
            continue;
          }
          const local = (y - tileRect.y) * SIDE - tileRect.x;
          for (let x = x0; x < x1; x++) {
            const index = local + x;
            const i = row + x;
            if (filled && bit(filled, index)) depth[i] = 0;
            else if (bit(similar, index)) { depth[i] = UNSEEN; canGrow = true; }
          }
        }
      }
      if (canGrow) {
        const ring = new Int32Array(depth.length);
        let tail = 0;
        // Only core pixels touching a similar, unfilled neighbor can start ring zero.
        for (let y = 0; y < crop.h; y++) {
          const row = y * cw;
          const above = y > 0;
          const below = y + 1 < crop.h;
          for (let x = 0; x < cw; x++) {
            const i = row + x;
            if (depth[i] !== 0) continue;
            const left = x > 0;
            const right = x + 1 < cw;
            if ((left && depth[i - 1] === UNSEEN) || (right && depth[i + 1] === UNSEEN) ||
              (above && (depth[i - cw] === UNSEEN || (left && depth[i - cw - 1] === UNSEEN) ||
                (right && depth[i - cw + 1] === UNSEEN))) ||
              (below && (depth[i + cw] === UNSEEN || (left && depth[i + cw - 1] === UNSEEN) ||
                (right && depth[i + cw + 1] === UNSEEN)))) ring[tail++] = i;
          }
        }
        canGrow = tail > 0;
        for (let head = 0; head < tail; head++) {
          const i = ring[head];
          const d = depth[i];
          if (d >= halo) continue;
          const x = i % cw;
          const y = (i - x) / cw;
          for (let ny = Math.max(0, y - 1); ny <= Math.min(crop.h - 1, y + 1); ny++) {
            for (let nx = Math.max(0, x - 1); nx <= Math.min(cw - 1, x + 1); nx++) {
              const j = ny * cw + nx;
              if (depth[j] !== UNSEEN) continue;
              depth[j] = d + 1;
              ring[tail++] = j;
            }
          }
        }
      }
      if (!canGrow && !ownCore) continue;
      let out = prior;
      for (let ly = 0; ly < rect.h; ly++) {
        const row = (rect.y + ly - crop.y) * cw + rect.x - crop.x;
        for (let lx = 0; lx < rect.w; lx++) {
          if (depth[row + lx] >= WALL) continue;
          const index = ly * SIDE + lx;
          if (canGrow || prior) {
            if (!out) { out = new Uint8Array(TILE_BYTES); result.set(key, out); }
            if (bit(out, index)) continue;
            mark(out, index);
          }
          count++;
          addBounds(rect.x + lx, rect.y + ly, rect.x + lx, rect.y + ly);
        }
      }
      if (!canGrow && !prior && ownCore) result.set(key, ownCore);
      await breathe();
    }
  }
  if (!count || !current()) return null;
  return buildTiledMask(width, height, result, count, bounds, expand, false);
}

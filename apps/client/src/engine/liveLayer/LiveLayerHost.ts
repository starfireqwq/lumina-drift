/**
 * Keeps live layers (第四批) up to date: watches their sources, redraws ("bakes") them into their
 * own tiles, commits the result and stamps meta.live.bake. Old versions only ever see the pixels.
 *
 * - A bake only writes tiles that really changed, so opening a project whose sources did not
 *   change writes nothing.
 * - Committing (upload / autosave) waits for the layer to stop changing: 5 s in a shared room,
 *   0.4 s alone.
 * - Pixels that differ from meta.live.bake.fingerprint were drawn by something that ignores the
 *   recipe (an old version): the layer is then detached and keeps them.
 */
import {
  compressTileBuffer,
  isAttachmentHash,
  LiveFingerprintBuilder,
  liveArrayOffsets,
  liveFileMatrix,
  liveFingerprintCellSums,
  liveFingerprintsMatch,
  liveSourceId,
  normalizeLiveLayerMeta,
  unpackPatternImage,
  type LayerModel,
  type LiveFileParams,
  type LiveLayerMeta,
  type TileCoord,
  type TileData,
} from '@atelier/shared';
import { layerAttachments } from '../../services/layerAttachments';
import type { LayerManager } from '../LayerManager';
import { originalKey, placeOriginal, type DecodedOriginal } from './fileSource';
import { composeCloneTile, parseTileKey, planClone, tileKeyOf, tileRect, tilesBounds, tilesInRect, type TileGrid, type TileKey } from './liveClone';
import { renderTransformSteps, stepsAsTranslation } from './liveTransform';
import { renderFillTiles } from './liveFillWorkerClient';

export interface LiveHostDeps {
  getLayers(): readonly LayerModel[];
  getManager(): LayerManager | null;
  grid(): TileGrid | null;
  dpi(): number | undefined;
  /** In a shared room: commits wait for 5 s without changes */
  isRoom(): boolean;
  /** Loaded and drawable: false while a project is still streaming in */
  isReady(): boolean;
  /** This user may redraw the layer (its pixels and meta) */
  canBake(layer: LayerModel): boolean;
  /** The layer is being transformed or otherwise held: try later */
  isBusy(layerId: string): boolean;
  commitTiles(layerId: string, tiles: TileData[], kind?: LiveLayerMeta['kind']): void;
  updateMeta(layerId: string, meta: LayerModel['meta']): void | Promise<void>;
  requestRender(): void;
  /** The layer gets its new pixels right after this (or it turned out to have them) */
  onWrite(layerId: string): void;
  onDetached(layer: LayerModel, reason: 'edited' | 'source-missing'): void;
  paperTile(kind: string): Uint8Array | null;
  /** The original of a file layer, or null when it cannot be read here (yet) */
  readOriginal(layer: LayerModel, live: Extract<LiveLayerMeta, { kind: 'file' }>): Promise<DecodedOriginal | null>;
  /** Busy indicator for slow bakes (fill on a big canvas) */
  onBakeProgress?(layerId: string, done: number, total: number): void;
}

type Dirty = Set<TileKey> | 'all';

interface LiveState {
  recipe: string;
  /** File objects: what their stored pixels show */
  mark: string;
  dirty: Dirty | null;
  running: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  abort: AbortController | null;
  /** Source version when the last bake started (catches changes nobody reported) */
  bakedVersion: string;
  seenVersion: string;
  /** Tiles waiting for the debounced commit */
  pending: Map<TileKey, TileData>;
  commitTimer: ReturnType<typeof setTimeout> | null;
  /** Fingerprint sums per tile of the layer as it is now (null until read once) */
  sums: Map<TileKey, Map<number, [number, number]>> | null;
  checked: boolean;
  suspect: boolean;
  rev: number;
  /** Fingerprint stamped by this session's last commit */
  lastFp?: string;
  /** live.bake.rev when the recipe changed: a later one means somebody has drawn it */
  asked: number;
}

const BAKE_DELAY = 120;
const ROOM_COMMIT_DELAY = 5000;
const SOLO_COMMIT_DELAY = 400;
/** Whoever changes a shared file object hands on its new pixels; the others step in when nothing has come by then */
const STAND_IN_DELAY = 4000;
const READ_CHUNK = 48;

const recipeKey = (live: LiveLayerMeta) => JSON.stringify([live.kind, live.params, live.detached ?? false]);

/** Two devices that drew the same file object the same way have the same mark */
export function fileRecipeMark(params: LiveFileParams): string {
  // The stored picture of a video is the first one shown
  const text = JSON.stringify([originalKey(params), liveFileMatrix(params), params.resample ?? null, ...(params.video ? [params.video.in] : [])]);
  let a = 0x811c9dc5, b = 0x1000193;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 0x01000193);
    b = Math.imul(b + text.charCodeAt(i), 0x85ebca6b) ^ (b >>> 13);
  }
  return `${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}`;
}

export class LiveLayerHost {
  private states = new Map<string, LiveState>();
  private ticker: ReturnType<typeof setInterval> | null = null;
  private disposed = false;
  private committing: string | null = null;
  /** File objects this user changed last, and into what */
  private mine = new Map<string, string>();

  constructor(private deps: LiveHostDeps) {
    this.ticker = setInterval(() => this.tick(), 1000);
  }

  dispose() {
    this.disposed = true;
    if (this.ticker) clearInterval(this.ticker);
    for (const [id, s] of this.states) {
      if (s.timer) clearTimeout(s.timer);
      s.abort?.abort();
      this.flushCommit(id);
    }
    this.states.clear();
  }

  /** Writes out every waiting commit now (before a save or export) */
  flushAll() {
    for (const id of this.states.keys()) this.flushCommit(id);
  }

  /** Resolves when this layer shows its recipe (or after `ms`: its file may be missing) */
  async drawn(layerId: string, ms = 2500): Promise<void> {
    const until = Date.now() + ms;
    for (let s = this.states.get(layerId); s && (s.running || s.dirty) && Date.now() < until && !this.disposed; s = this.states.get(layerId)) {
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
  }

  /** True while any live layer still has a bake running or queued */
  isSettled(): boolean {
    for (const s of this.states.values()) if (s.running || s.dirty) return false;
    return true;
  }

  /** This user changed the layer (or put it in): its new pixels go out from here */
  claim(layerId: string, meta: LayerModel['meta'] | undefined) {
    const live = normalizeLiveLayerMeta(meta?.live);
    if (live?.kind === 'file') this.mine.set(layerId, fileRecipeMark(live.params));
  }

  private live(layer: LayerModel | undefined): LiveLayerMeta | null {
    return layer && layer.layerType === 'raster' ? normalizeLiveLayerMeta(layer.meta?.live) : null;
  }

  /** Call when the layer list changed: new live layers, edited recipes, deleted sources */
  sync() {
    if (this.disposed) return;
    const layers = this.deps.getLayers();
    const byId = new Map(layers.map((l) => [l.id, l]));
    for (const id of [...this.states.keys()]) {
      const live = this.live(byId.get(id));
      if (!live || live.detached) this.drop(id);
    }
    for (const layer of layers) {
      const live = this.live(layer);
      if (!live || live.detached) continue;
      const src = liveSourceId(live);
      if (src && !byId.has(src)) {
        if (this.deps.canBake(layer)) this.detach(layer, live, 'source-missing');
        continue;
      }
      const key = recipeKey(live);
      const state = this.states.get(layer.id);
      if (!state) {
        // Drawn exactly like this before it was saved: nothing to do until something changes
        const drawn = live.kind === 'file' && Boolean(live.bake.fingerprint) && live.bake.recipe === fileRecipeMark(live.params);
        this.states.set(layer.id, {
          recipe: key, dirty: drawn ? null : 'all', asked: live.bake.rev, running: false, timer: null, abort: null, bakedVersion: '', seenVersion: '',
          mark: live.kind === 'file' ? fileRecipeMark(live.params) : '',
          pending: new Map(), commitTimer: null, sums: null, checked: live.kind === 'file' && Boolean(live.bake.recipe), suspect: false, rev: live.bake.rev,
        });
        this.schedule(layer.id, 400);
      } else if (state.recipe !== key) {
        const before = state.mark;
        state.recipe = key;
        if (live.kind === 'file') {
          state.mark = fileRecipeMark(live.params);
          // A video that starts later or plays faster: its stored picture is the same
          if (before === state.mark && live.params.video) continue;
        }
        state.dirty = 'all';
        state.asked = live.bake.rev;
        // An undo brings back the fingerprint of an earlier picture: that is no sign of an edit
        if (live.kind === 'file') state.checked = true;
        if (live.kind === 'fill' || live.kind === 'file') state.abort?.abort();
        this.schedule(layer.id, BAKE_DELAY);
      }
    }
  }

  /** Redraw this layer from its recipe now (e.g. after its linked file changed) */
  refresh(layerId: string) {
    const s = this.states.get(layerId);
    if (!s) return;
    s.dirty = 'all';
    this.schedule(layerId, 0);
  }

  /** Pixels of `layerId` changed (null = anywhere): redraw the live layers that read it */
  noteTiles(layerId: string, coords: readonly TileCoord[] | null) {
    const own = this.states.get(layerId);
    // Written by a tool or an undo, not by a bake: what was measured no longer holds
    if (own && this.committing !== layerId) own.sums = null;
    this.noteSource(layerId, coords);
  }

  private noteSource(layerId: string, coords: readonly TileCoord[] | null) {
    if (this.disposed || !this.states.size) return;
    const layers = this.deps.getLayers();
    const byId = new Map(layers.map((l) => [l.id, l]));
    // The changed layer and the folders it is in
    const chain = new Set<string>([layerId]);
    for (let p = byId.get(layerId)?.parentId ?? null, guard = 0; p && guard < 64; p = byId.get(p)?.parentId ?? null, guard++) chain.add(p);
    for (const [id, state] of this.states) {
      const live = this.live(byId.get(id));
      const src = liveSourceId(live);
      if (!live || !src || !chain.has(src)) continue;
      // A folder's effects can reach past the changed tiles: redraw a ring around them
      const ring = src !== layerId ? 1 : 0;
      if (!coords || live.kind === 'transform' && !stepsAsTranslation(live.params.steps)) state.dirty = 'all';
      else if (state.dirty !== 'all') {
        state.dirty ??= new Set();
        for (const c of coords) {
          for (let dr = -ring; dr <= ring; dr++) for (let dc = -ring; dc <= ring; dc++) state.dirty.add(tileKeyOf(c.col + dc, c.row + dr));
        }
      }
      this.schedule(id, BAKE_DELAY);
    }
  }

  /** Someone else wrote pixels into a live layer: check them against the recipe before the next bake */
  noteForeignEdit(layerId: string) {
    const s = this.states.get(layerId);
    if (!s) return;
    s.suspect = true;
    s.sums = null;
    // A file object always goes back to what its file says
    if (this.live(this.deps.getLayers().find((l) => l.id === layerId))?.kind === 'file') s.dirty = 'all';
    this.schedule(layerId, 600);
  }

  private drop(id: string) {
    const s = this.states.get(id);
    if (!s) return;
    if (s.timer) clearTimeout(s.timer);
    s.abort?.abort();
    this.flushCommit(id);
    this.states.delete(id);
  }

  private schedule(id: string, delay: number) {
    const s = this.states.get(id);
    if (!s || this.disposed) return;
    if (s.timer) clearTimeout(s.timer);
    s.timer = setTimeout(() => {
      s.timer = null;
      void this.run(id);
    }, delay);
  }

  private sourceVersion(src: string): string {
    const lm = this.deps.getManager();
    const layer = this.deps.getLayers().find((l) => l.id === src);
    if (!lm || !layer) return '';
    return layer.layerType === 'group' ? lm.getGroupCompositeVersion(src) : String(lm.getLayerVersion(src));
  }

  /** Changes nobody reported (remote ops, visibility in a folder…) show up as a new source version */
  private tick() {
    if (this.disposed || !this.deps.isReady()) return;
    const byId = new Map(this.deps.getLayers().map((l) => [l.id, l]));
    for (const [id, s] of this.states) {
      const src = liveSourceId(this.live(byId.get(id)));
      if (!src || s.running || s.dirty) continue;
      const v = this.sourceVersion(src);
      if (v !== s.bakedVersion && v === s.seenVersion) {
        s.dirty = 'all';
        this.schedule(id, 0);
      }
      s.seenVersion = v;
    }
  }

  private async run(id: string) {
    const s = this.states.get(id);
    if (!s || s.running || !s.dirty) return;
    const layer = this.deps.getLayers().find((l) => l.id === id);
    const live = this.live(layer);
    const lm = this.deps.getManager();
    const grid = this.deps.grid();
    if (!layer || !live || live.detached || !lm || !grid) return;
    if (!this.deps.isReady() || !lm.getLayerItem(id) || this.deps.isBusy(id) || !this.deps.canBake(layer)) {
      if (this.deps.canBake(layer)) this.schedule(id, 500);
      return;
    }
    if (live.kind === 'file' && s.suspect) {
      s.suspect = false;
      // The others' pixels are the ones this recipe asks for
      if (s.checked && live.bake.rev > s.asked && live.bake.recipe === fileRecipeMark(live.params) && this.mine.get(id) !== live.bake.recipe) {
        s.dirty = null;
        return;
      }
    }
    s.running = true;
    const dirty = s.dirty;
    s.dirty = null;
    const abort = new AbortController();
    s.abort = abort;
    try {
      // First look (or after a foreign write): were these pixels drawn by something else?
      if (!s.checked || s.suspect) {
        await this.readSums(id, s, lm, grid);
        const fp = this.fingerprint(s, grid);
        s.checked = true;
        const wasSuspect = s.suspect;
        s.suspect = false;
        if (live.bake.fingerprint && !liveFingerprintsMatch(live.bake.fingerprint, fp) && (!wasSuspect || !s.lastFp || !liveFingerprintsMatch(s.lastFp, fp))) {
          this.detach(layer, live, 'edited');
          return;
        }
      }
      const src = liveSourceId(live);
      if (src) s.bakedVersion = this.sourceVersion(src);
      const result = await this.compute(layer, live, dirty, lm, grid, abort.signal);
      if (!result || abort.signal.aborted || this.states.get(id) !== s) return;
      await this.write(id, s, result, lm, grid);
    } catch (error) {
      console.warn('[LiveLayer] bake failed', error);
    } finally {
      s.running = false;
      if (s.abort === abort) s.abort = null;
      if (s.dirty && this.states.get(id) === s) this.schedule(id, BAKE_DELAY);
    }
  }

  private allKeys(grid: TileGrid): TileKey[] {
    return tilesInRect(grid, 0, 0, grid.width, grid.height);
  }

  private occupied(layerId: string, grid: TileGrid): TileKey[] {
    const lm = this.deps.getManager();
    const layers = this.deps.getLayers();
    const layer = layers.find((l) => l.id === layerId);
    if (!lm || !layer) return [];
    const ids = layer.layerType === 'group'
      ? (() => {
        const out: string[] = [];
        const stack = [layerId];
        while (stack.length) {
          const p = stack.pop()!;
          for (const l of layers) if (l.parentId === p) {
            if (l.layerType === 'group') stack.push(l.id);
            else out.push(l.id);
          }
        }
        return out;
      })()
      : [layerId];
    const keys = new Set<TileKey>();
    for (const id of ids) {
      const coords = lm.occupiedTiles(id);
      if (!coords) return this.allKeys(grid);
      for (const c of coords) keys.add(tileKeyOf(c.col, c.row));
    }
    return [...keys];
  }

  /** Premultiplied pixels of the source's tiles (a folder: its composite); null = empty */
  private async readSource(sourceId: string, keys: readonly TileKey[], lm: LayerManager, grid: TileGrid) {
    const out = new Map<TileKey, Uint8Array | null>();
    const layer = this.deps.getLayers().find((l) => l.id === sourceId);
    const valid = keys.filter((k) => {
      const { col, row } = parseTileKey(k);
      const r = tileRect(grid, col, row);
      return col >= 0 && row >= 0 && r.w > 0 && r.h > 0;
    });
    for (let i = 0; i < valid.length; i += READ_CHUNK) {
      const chunk = valid.slice(i, i + READ_CHUNK);
      const coords = chunk.map(parseTileKey);
      let pixels: Uint8Array[];
      if (layer?.layerType === 'group') {
        pixels = await lm.readGroupRegionsAsync(sourceId, coords.map((c) => {
          const r = tileRect(grid, c.col, c.row);
          return { x: r.x, y: r.y, w: r.w, h: r.h };
        }));
      } else {
        pixels = (await lm.readTilesAsync(sourceId, coords)).map((t) => t.data as Uint8Array);
      }
      chunk.forEach((k, j) => {
        const px = pixels[j];
        let any = false;
        if (px) for (let a = 3; a < px.length; a += 4) if (px[a]) { any = true; break; }
        out.set(k, any ? px : null);
      });
    }
    return out;
  }

  private async compute(
    layer: LayerModel, live: LiveLayerMeta, dirty: Dirty, lm: LayerManager, grid: TileGrid, signal: AbortSignal,
  ): Promise<Map<TileKey, Uint8Array | null> | null> {
    const result = new Map<TileKey, Uint8Array | null>();
    const mine = () => this.occupied(layer.id, grid);
    if (live.kind === 'clone' || (live.kind === 'transform' && stepsAsTranslation(live.params.steps))) {
      const src = live.params.sourceId;
      const offsets = live.kind === 'clone' ? liveArrayOffsets(live.params) : [stepsAsTranslation(live.params.steps)!];
      const changed = dirty === 'all' ? this.occupied(src, grid) : [...dirty];
      const plan = planClone(grid, changed, offsets);
      const outputs = new Set(plan.outputs);
      if (dirty === 'all') for (const k of mine()) outputs.add(k);
      const source = await this.readSource(src, plan.needed, lm, grid);
      if (signal.aborted) return null;
      for (const key of outputs) {
        const { col, row } = parseTileKey(key);
        if (tileRect(grid, col, row).w <= 0 || col < 0 || row < 0) continue;
        result.set(key, composeCloneTile(grid, col, row, offsets, (c, r) => source.get(tileKeyOf(c, r))));
      }
      return result;
    }
    if (live.kind === 'transform') {
      const keys = this.occupied(live.params.sourceId, grid);
      const source = await this.readSource(live.params.sourceId, keys, lm, grid);
      if (signal.aborted) return null;
      const filled = [...source].filter(([, px]) => px);
      const bounds = tilesBounds(grid, filled.map(([k]) => k));
      const outputs = new Set(mine());
      if (bounds) {
        const canvas = document.createElement('canvas');
        canvas.width = bounds.w;
        canvas.height = bounds.h;
        const ctx = canvas.getContext('2d')!;
        for (const [key, px] of filled) {
          const { col, row } = parseTileKey(key);
          const r = tileRect(grid, col, row);
          const img = new ImageData(r.w, r.h);
          unpremultiplyInto(px!, img.data);
          ctx.putImageData(img, r.x - bounds.x, r.y - bounds.y);
        }
        const placed = renderTransformSteps({ canvas, x: bounds.x, y: bounds.y }, live.params.steps, { x: 0, y: 0, w: grid.width, h: grid.height }, live.params.resample);
        canvas.width = canvas.height = 0;
        if (placed) {
          canvasToTiles(placed.canvas, placed.x, placed.y, grid, result);
          placed.canvas.width = placed.canvas.height = 0;
        }
      }
      for (const k of outputs) if (!result.has(k)) result.set(k, null);
      return result;
    }
    if (live.kind === 'fill') {
      const keys = this.allKeys(grid);
      const jobs = keys.map((k) => {
        const { col, row } = parseTileKey(k);
        const r = tileRect(grid, col, row);
        return { col, row, x: r.x, y: r.y, w: r.w, h: r.h };
      });
      const paper = live.params.generator === 'paper' ? this.deps.paperTile(String(live.params.params.kind ?? 'coldPress')) : null;
      let patternTile: { width: number; height: number; data: Uint8Array } | null = null;
      if (live.params.generator === 'pattern' && live.params.params.kind === 'custom') {
        const hash = String(live.params.params.patternHash ?? '');
        const pw = Number(live.params.params.patternWidth ?? 0);
        const ph = Number(live.params.params.patternHeight ?? 0);
        if (isAttachmentHash(hash) && pw > 0 && ph > 0) {
          const bytes = await layerAttachments.waitFor(hash, 3000);
          const unpacked = bytes ? unpackPatternImage({ hash, width: pw, height: ph }, bytes) : null;
          if (unpacked) {
            const raw = unpacked.data as Uint8Array | Uint8ClampedArray;
            patternTile = {
              width: unpacked.width,
              height: unpacked.height,
              data: raw instanceof Uint8Array ? raw : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
            };
          }
        }
      }
      let done = 0;
      const ok = await renderFillTiles(live.params, { width: grid.width, height: grid.height, dpi: this.deps.dpi(), paper, patternTile }, jobs, (batch) => {
        for (const t of batch) result.set(tileKeyOf(t.col, t.row), t.px);
        done += batch.length;
        this.deps.onBakeProgress?.(layer.id, done, jobs.length);
      }, signal);
      this.deps.onBakeProgress?.(layer.id, jobs.length, jobs.length);
      return ok ? result : null;
    }
    // file
    const original = await this.deps.readOriginal(layer, live);
    if (!original || signal.aborted) return null;
    const outputs = new Set(mine());
    placeOriginal(original, live.params, grid, (canvas, x, y) => canvasToTiles(canvas, x, y, grid, result));
    for (const k of outputs) if (!result.has(k)) result.set(k, null);
    return result;
  }

  private async write(id: string, s: LiveState, result: Map<TileKey, Uint8Array | null>, lm: LayerManager, grid: TileGrid) {
    const keys = [...result.keys()];
    const occupied = new Set(this.occupied(id, grid));
    // Read what the layer holds now, so unchanged tiles are not written (or committed) again
    const compare = keys.filter((k) => result.get(k) || occupied.has(k));
    const current = new Map<TileKey, Uint8Array>();
    for (let i = 0; i < compare.length; i += READ_CHUNK) {
      const chunk = compare.slice(i, i + READ_CHUNK);
      const tiles = await lm.readTilesAsync(id, chunk.map(parseTileKey));
      tiles.forEach((t, j) => current.set(chunk[j], t.data as Uint8Array));
    }
    if (this.states.get(id) !== s) return;
    const changed: TileData[] = [];
    for (const key of compare) {
      const next = result.get(key) ?? null;
      const now = current.get(key);
      if (sameTile(now, next)) continue;
      const { col, row } = parseTileKey(key);
      const r = tileRect(grid, col, row);
      const { data, compression } = compressTileBuffer(next ?? new Uint8Array(r.w * r.h * 4), 'lz4');
      changed.push({ col, row, width: r.w, height: r.h, compression, data, byteLength: data.byteLength });
      if (s.sums) {
        if (next) s.sums.set(key, liveFingerprintCellSums(grid.width, grid.height, next, r.x, r.y, r.w, r.h));
        else s.sums.delete(key);
      }
    }
    this.deps.onWrite(id);
    if (!changed.length) return;
    lm.applyTiles(id, changed);
    for (const t of changed) s.pending.set(tileKeyOf(t.col, t.row), t);
    this.deps.requestRender();
    // Clones of this layer follow
    this.noteSource(id, changed.map((t) => ({ col: t.col, row: t.row })));
    if (s.commitTimer) clearTimeout(s.commitTimer);
    const live = this.live(this.deps.getLayers().find((l) => l.id === id));
    // A file object changes once per move, not while its source is being painted
    const delay = !this.deps.isRoom() ? SOLO_COMMIT_DELAY
      : live?.kind !== 'file' ? ROOM_COMMIT_DELAY
        : this.mine.get(id) === fileRecipeMark(live.params) ? SOLO_COMMIT_DELAY : STAND_IN_DELAY;
    s.commitTimer = setTimeout(() => this.flushCommit(id), delay);
  }

  private flushCommit(id: string) {
    const s = this.states.get(id);
    if (!s) return;
    if (s.commitTimer) clearTimeout(s.commitTimer);
    s.commitTimer = null;
    if (!s.pending.size) return;
    const layer = this.deps.getLayers().find((l) => l.id === id);
    const live = this.live(layer);
    const grid = this.deps.grid();
    const tiles = [...s.pending.values()];
    s.pending.clear();
    if (!layer || !live || !grid) return;
    // Only when the tiles are what the recipe says now
    const mark = live.kind === 'file' && !s.dirty && !s.running ? fileRecipeMark(live.params) : undefined;
    if (mark && live.bake.rev > s.asked && live.bake.recipe === mark && this.deps.isRoom() && this.mine.get(id) !== mark) return;
    this.committing = id;
    try {
      this.deps.commitTiles(id, tiles, live.kind);
    } finally {
      this.committing = null;
    }
    void (async () => {
      const lm = this.deps.getManager();
      if (!s.sums && lm) await this.readSums(id, s, lm, grid);
      const fingerprint = this.fingerprint(s, grid);
      s.lastFp = fingerprint;
      s.rev = Math.max(s.rev, live.bake.rev) + 1;
      const fresh = this.deps.getLayers().find((l) => l.id === id);
      const freshLive = this.live(fresh);
      if (!fresh || !freshLive || freshLive.detached) return;
      await this.deps.updateMeta(id, { ...fresh.meta, live: { ...freshLive, bake: { rev: s.rev, fingerprint, ...(mark && { recipe: mark }) } } });
    })();
  }

  private async readSums(id: string, s: LiveState, lm: LayerManager, grid: TileGrid) {
    const sums = new Map<TileKey, Map<number, [number, number]>>();
    const keys = this.occupied(id, grid);
    for (let i = 0; i < keys.length; i += READ_CHUNK) {
      const chunk = keys.slice(i, i + READ_CHUNK);
      const tiles = await lm.readTilesAsync(id, chunk.map(parseTileKey));
      tiles.forEach((t, j) => {
        const px = t.data as Uint8Array;
        const r = tileRect(grid, t.col, t.row);
        const cell = liveFingerprintCellSums(grid.width, grid.height, px, r.x, r.y, r.w, r.h);
        if (cell.size) sums.set(chunk[j], cell);
      });
    }
    s.sums = sums;
  }

  private fingerprint(s: LiveState, grid: TileGrid): string {
    const b = new LiveFingerprintBuilder(grid.width, grid.height);
    for (const cells of s.sums?.values() ?? []) for (const [cell, [a, g]] of cells) b.addCell(cell, a, g);
    return b.finish();
  }

  private detach(layer: LayerModel, live: LiveLayerMeta, reason: 'edited' | 'source-missing') {
    this.drop(layer.id);
    void this.deps.updateMeta(layer.id, { ...layer.meta, live: { ...live, detached: true, detachedReason: reason } });
    this.deps.onDetached(layer, reason);
  }
}

/** Cuts a canvas placed at (x, y) into premultiplied tiles of the grid */
export function canvasToTiles(canvas: HTMLCanvasElement, x: number, y: number, grid: TileGrid, into: Map<TileKey, Uint8Array | null>) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  for (const key of tilesInRect(grid, x, y, canvas.width, canvas.height)) {
    const { col, row } = parseTileKey(key);
    const r = tileRect(grid, col, row);
    const sx = Math.max(r.x, x), sy = Math.max(r.y, y);
    const ex = Math.min(r.x + r.w, x + canvas.width), ey = Math.min(r.y + r.h, y + canvas.height);
    if (ex <= sx || ey <= sy) continue;
    const data = ctx.getImageData(sx - x, sy - y, ex - sx, ey - sy).data;
    let tile: Uint8Array | null = null;
    const w = ex - sx;
    for (let j = 0; j < ey - sy; j++) {
      for (let i = 0; i < w; i++) {
        const si = (j * w + i) * 4;
        const a = data[si + 3];
        if (!a) continue;
        tile ??= new Uint8Array(r.w * r.h * 4);
        const di = ((sy - r.y + j) * r.w + (sx - r.x + i)) * 4;
        tile[di] = (data[si] * a + 127) / 255 | 0;
        tile[di + 1] = (data[si + 1] * a + 127) / 255 | 0;
        tile[di + 2] = (data[si + 2] * a + 127) / 255 | 0;
        tile[di + 3] = a;
      }
    }
    into.set(key, tile);
  }
}


function sameTile(a: Uint8Array | undefined, b: Uint8Array | null): boolean {
  if (!a) return !b;
  if (!b) {
    for (let i = 3; i < a.length; i += 4) if (a[i]) return false;
    return true;
  }
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    if (d > 2 || d < -2) return false;
  }
  return true;
}

function unpremultiplyInto(src: Uint8Array, dst: Uint8ClampedArray) {
  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3];
    if (!a) continue;
    if (a === 255) {
      dst[i] = src[i];
      dst[i + 1] = src[i + 1];
      dst[i + 2] = src[i + 2];
    } else {
      const k = 255 / a;
      dst[i] = src[i] * k;
      dst[i + 1] = src[i + 1] * k;
      dst[i + 2] = src[i + 2] * k;
    }
    dst[i + 3] = a;
  }
}

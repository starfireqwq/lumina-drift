/**
 * RAM Proxy (播放預快取): finished frames kept as small composite pictures, so playback of a frame
 * already seen only draws one texture instead of compositing every layer again.
 *
 * Pure bookkeeping: what a payload is (a GPU texture in the app, anything in tests) and how it is
 * freed are the caller's. Entries are keyed by a picture key (`frameSignature` + each shown layer's
 * pixel version), so frames that show the same picture (a held cel) share one entry, and any edit
 * changes the key: a stale picture is never returned, it just ages out of the LRU.
 */

export const MIB = 1024 * 1024;
/** Memory ceilings from the v1.6.0 spec: phones / tablets / small-memory machines, and desktops */
export const RAM_PROXY_BUDGET_BYTES = { constrained: 64 * MIB, desktop: 256 * MIB } as const;
/** A proxy frame is never larger than this on a side (constrained devices: the smaller one) */
export const RAM_PROXY_MAX_SIDE = { constrained: 1280, desktop: 2048 } as const;
/** Each frame is small enough that at least this many fit in the budget */
export const RAM_PROXY_MIN_FRAMES = 12;
export const RAM_PROXY_STORE_KEY = 'atelier_anim_ram_proxy';
/** Sliding-window radii around playhead (frames) for long timelines (e.g., 1,600 frames × 400 unique cels) */
export const SLIDING_WINDOW_AHEAD = { constrained: 48, desktop: 96 } as const;
export const SLIDING_WINDOW_BEHIND = { constrained: 16, desktop: 32 } as const;

export function ramProxyBudgetBytes(profile: { isConstrained: boolean }): number {
  return profile.isConstrained ? RAM_PROXY_BUDGET_BYTES.constrained : RAM_PROXY_BUDGET_BYTES.desktop;
}

/** Personal on / off (on unless turned off); storage blocked = on */
export function loadRamProxyEnabled(): boolean {
  try {
    return globalThis.localStorage?.getItem(RAM_PROXY_STORE_KEY) !== '0';
  } catch {
    return true;
  }
}

export function saveRamProxyEnabled(on: boolean): void {
  try {
    globalThis.localStorage?.setItem(RAM_PROXY_STORE_KEY, on ? '1' : '0');
  } catch {
    // storage blocked: kept for this session
  }
}

export interface ProxyFrameSize {
  width: number;
  height: number;
  /** proxy pixels per canvas pixel (<= 1) */
  scale: number;
  bytes: number;
}

/**
 * Size of one proxy frame: as sharp as the canvas is on screen (`displayScale` = screen pixels per
 * canvas pixel), never above 1:1, the side limit, the texture limit, or 1 / RAM_PROXY_MIN_FRAMES of
 * the budget. The scale snaps to steps of √2 so small zooms keep the cache.
 */
export function proxyFrameSize(
  canvasWidth: number,
  canvasHeight: number,
  opts: { displayScale: number; budgetBytes: number; maxTextureSize: number; constrained: boolean; minFrames?: number }
): ProxyFrameSize {
  const w = Math.max(1, Math.round(canvasWidth));
  const h = Math.max(1, Math.round(canvasHeight));
  const maxSide = Math.min(opts.constrained ? RAM_PROXY_MAX_SIDE.constrained : RAM_PROXY_MAX_SIDE.desktop, Math.max(64, opts.maxTextureSize));
  const minFrames = Math.max(1, opts.minFrames ?? RAM_PROXY_MIN_FRAMES);
  const perFrame = Math.max(64 * 64 * 4, opts.budgetBytes / minFrames);
  const wanted = Number.isFinite(opts.displayScale) && opts.displayScale > 0 ? opts.displayScale : 1;
  // Snap up to the next step of √2 (…, 0.25, 0.354, 0.5, 0.707, 1)
  const snapped = Math.min(1, Math.SQRT2 ** Math.ceil(Math.log(wanted) / Math.log(Math.SQRT2) - 1e-9));
  let scale = Math.min(snapped, maxSide / Math.max(w, h), Math.sqrt(perFrame / (4 * w * h)));
  scale = Math.max(scale, 16 / Math.max(w, h));
  const width = Math.max(1, Math.min(w, Math.round(w * scale)));
  const height = Math.max(1, Math.min(h, Math.round(h * scale)));
  return { width, height, scale: Math.min(1, width / w), bytes: width * height * 4 };
}

export interface AnimationFrameCacheStats {
  entries: number;
  uniquePictures: number;
  frames: number;
  deduplicatedFrames: number;
  dedupSavingsRatio: number;
  bytes: number;
  budgetBytes: number;
  hits: number;
  misses: number;
  evictions: number;
}

interface Entry<T> {
  payload: T;
  bytes: number;
  layerVersions?: Map<string, string>;
}

/**
 * Byte-bounded LRU of proxy pictures plus the frame → picture-key map the timeline's cache bar is
 * drawn from. `dispose` frees a payload that leaves the cache (evicted, replaced, deleted, cleared).
 * `onEvict` fires BEFORE `dispose` when an entry is evicted due to budget pressure so callers can
 * compress and spill pixels to disk before destroying the GPU texture.
 */
export class AnimationFrameCache<T> {
  private entries = new Map<string, Entry<T>>(); // insertion order = least recently used first
  private frameKeys = new Map<number, string>();
  private used = 0;
  private budget: number;
  private hits = 0;
  private misses = 0;
  private evictions = 0;
  private listeners = new Set<() => void>();
  private readonly dispose: (payload: T, key: string) => void;
  private readonly onEvict?: (
    key: string,
    payload: T,
    bytes: number,
    frames: number[],
    layerVersions?: ReadonlyMap<string, string>,
  ) => void;

  constructor(opts: {
    budgetBytes: number;
    dispose?: (payload: T, key: string) => void;
    onEvict?: (
      key: string,
      payload: T,
      bytes: number,
      frames: number[],
      layerVersions?: ReadonlyMap<string, string>,
    ) => void;
  }) {
    this.budget = Math.max(0, opts.budgetBytes);
    this.dispose = opts.dispose ?? (() => {});
    this.onEvict = opts.onEvict;
  }

  get budgetBytes(): number {
    return this.budget;
  }

  get usedBytes(): number {
    return this.used;
  }

  get size(): number {
    return this.entries.size;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  /** The picture for `key` (and marks it recently used), or undefined */
  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      this.misses++;
      return undefined;
    }
    this.hits++;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.payload;
  }

  /**
   * Keeps `payload` under `key`, evicting the least recently used pictures past the budget.
   * Returns false (and frees the payload) when one picture alone is over the budget.
   */
  put(
    key: string,
    payload: T,
    bytes: number,
    layerVersions?: ReadonlyMap<string, string>,
  ): boolean {
    const size = Math.max(0, Math.ceil(bytes));
    if (size > this.budget) {
      this.dispose(payload, key);
      return false;
    }
    const old = this.entries.get(key);
    if (old) {
      this.entries.delete(key);
      this.used -= old.bytes;
      if (old.payload !== payload) this.dispose(old.payload, key);
    }
    this.entries.set(key, {
      payload,
      bytes: size,
      layerVersions: layerVersions ? new Map(layerVersions) : undefined,
    });
    this.used += size;
    this.evictOver(this.budget);
    this.emit();
    return true;
  }

  /**
   * Window-aware put for long timelines (e.g. 6,000 frames under a bounded RAM budget):
   * evicts pictures outside `protectedKeys` (farthest from `anchorFrame` first, then LRU) before
   * touching anything inside the active playhead window.
   */
  putWithWindow(
    key: string,
    payload: T,
    bytes: number,
    protectedKeys?: ReadonlySet<string>,
    anchorFrame?: number,
    layerVersions?: ReadonlyMap<string, string>,
  ): boolean {
    const size = Math.max(0, Math.ceil(bytes));
    if (size > this.budget) {
      this.dispose(payload, key);
      return false;
    }
    const old = this.entries.get(key);
    if (old) {
      this.entries.delete(key);
      this.used -= old.bytes;
      if (old.payload !== payload) this.dispose(old.payload, key);
    }
    if (this.used + size > this.budget && protectedKeys && protectedKeys.size > 0) {
      const target = Math.max(0, this.budget - size);
      this.evictOutsideWindow(target, protectedKeys, anchorFrame);
      // Anti-thrash guard: if the incoming key is outside the active window and protected entries
      // alone already fill the budget, do not evict protected playhead-window pictures for it.
      if (this.used + size > this.budget && !protectedKeys.has(key)) {
        this.dispose(payload, key);
        return false;
      }
    }
    this.entries.set(key, {
      payload,
      bytes: size,
      layerVersions: layerVersions ? new Map(layerVersions) : undefined,
    });
    this.used += size;
    if (this.used > this.budget) {
      if (protectedKeys && protectedKeys.size > 0) {
        this.evictOutsideWindow(this.budget, protectedKeys, anchorFrame);
      }
      if (this.used > this.budget && anchorFrame !== undefined && Number.isFinite(anchorFrame)) {
        // If protected entries alone exceed budget, evict farthest from anchorFrame (excluding current `key`)
        this.evictOutsideWindow(this.budget, new Set([key]), anchorFrame);
      }
      this.evictOver(this.budget);
    }
    this.emit();
    return true;
  }

  /**
   * Evicts cached pictures outside `protectedKeys` (farthest from `anchorFrame` first, then LRU)
   * until `used <= limitBytes`. Returns number of evicted unique pictures.
   */
  evictOutsideWindow(limitBytes: number, protectedKeys: ReadonlySet<string>, anchorFrame?: number): number {
    if (this.used <= limitBytes || this.entries.size === 0) return 0;

    // Build minimum distance from anchorFrame for each cached key if anchorFrame is supplied
    let minDistByKey: Map<string, number> | null = null;
    if (anchorFrame !== undefined && Number.isFinite(anchorFrame)) {
      minDistByKey = new Map();
      for (const [frame, k] of this.frameKeys) {
        const d = Math.abs(frame - anchorFrame);
        const prev = minDistByKey.get(k);
        if (prev === undefined || d < prev) minDistByKey.set(k, d);
      }
    }

    const candidates: Array<{ key: string; dist: number; lruOrder: number }> = [];
    let order = 0;
    for (const key of this.entries.keys()) {
      order++;
      if (protectedKeys.has(key)) continue;
      candidates.push({
        key,
        dist: minDistByKey?.get(key) ?? Infinity,
        lruOrder: order,
      });
    }
    if (!candidates.length) return 0;

    candidates.sort((a, b) => (b.dist - a.dist) || (a.lruOrder - b.lruOrder));

    let evicted = 0;
    for (const c of candidates) {
      if (this.used <= limitBytes) break;
      const entry = this.entries.get(c.key);
      if (!entry) continue;
      this.evictEntry(c.key, entry);
      evicted++;
    }
    if (evicted > 0) this.emit();
    return evicted;
  }

  /** Binds multiple hold frames that share the exact same Unique Picture Key in one pass. */
  bindFrames(frames: Iterable<number>, key: string): void {
    let changed = false;
    const abandoned = new Set<string>();
    for (const frame of frames) {
      const prev = this.frameKeys.get(frame);
      if (prev === key) continue;
      this.frameKeys.set(frame, key);
      changed = true;
      if (prev !== undefined && this.entries.has(prev)) abandoned.add(prev);
    }
    if (!changed) return;
    if (abandoned.size > 0) {
      const live = new Set(this.frameKeys.values());
      for (const oldKey of abandoned) {
        if (live.has(oldKey)) continue;
        const entry = this.entries.get(oldKey);
        if (!entry) continue;
        this.entries.delete(oldKey);
        this.used -= entry.bytes;
        this.dispose(entry.payload, oldKey);
      }
    }
    this.emit();
  }

  /** Collects the unique picture keys currently bound to frames inside `windowFrames`. */
  keysForFrames(windowFrames: Iterable<number>): Set<string> {
    const keys = new Set<string>();
    for (const f of windowFrames) {
      const k = this.frameKeys.get(f);
      if (k !== undefined) keys.add(k);
    }
    return keys;
  }

  delete(key: string): boolean {
    const entry = this.entries.get(key);
    if (!entry) return false;
    this.entries.delete(key);
    this.used -= entry.bytes;
    this.dispose(entry.payload, key);
    this.emit();
    return true;
  }

  /** Frees every picture and forgets every frame */
  clear(): void {
    const had = this.entries.size > 0 || this.frameKeys.size > 0;
    const all = [...this.entries];
    this.entries.clear();
    this.frameKeys.clear();
    this.used = 0;
    for (const [key, entry] of all) this.dispose(entry.payload, key);
    if (had) this.emit();
  }

  setBudget(bytes: number): void {
    this.budget = Math.max(0, bytes);
    if (this.evictOver(this.budget)) this.emit();
  }

  /** Frame `frame` shows the picture `key` (several frames may share one) */
  bindFrame(frame: number, key: string): void {
    const prev = this.frameKeys.get(frame);
    if (prev === key) return;
    this.frameKeys.set(frame, key);
    if (prev !== undefined && this.entries.has(prev)) {
      let shared = false;
      for (const k of this.frameKeys.values()) if (k === prev) { shared = true; break; }
      if (!shared) {
        const entry = this.entries.get(prev)!;
        this.entries.delete(prev);
        this.used -= entry.bytes;
        this.dispose(entry.payload, prev);
      }
    }
    this.emit();
  }

  frameKey(frame: number): string | undefined {
    return this.frameKeys.get(frame);
  }

  /** Forgets frames whose picture changed (`keyOf` returns their key now, null = can't tell, keep) */
  revalidateFrames(frames: Iterable<number>, keyOf: (frame: number) => string | null): number {
    let dropped = 0;
    for (const frame of frames) {
      const known = this.frameKeys.get(frame);
      if (known === undefined) continue;
      const now = keyOf(frame);
      if (now !== null && now !== known) {
        this.frameKeys.delete(frame);
        dropped++;
      }
    }
    if (dropped) {
      this.dropUnreferenced();
      this.emit();
    }
    return dropped;
  }

  /** Forgets frames at or past `length` (the timeline got shorter) */
  trimFrames(length: number): void {
    let changed = false;
    for (const frame of [...this.frameKeys.keys()]) {
      if (frame >= length || frame < 0) {
        this.frameKeys.delete(frame);
        changed = true;
      }
    }
    if (changed) this.emit();
  }

  knownFrames(): number[] {
    return [...this.frameKeys.keys()].sort((a, b) => a - b);
  }

  /** Frames whose picture is in the cache now, ascending (the green cache bar) */
  cachedFrames(): number[] {
    const out: number[] = [];
    for (const [frame, key] of this.frameKeys) if (this.entries.has(key)) out.push(frame);
    return out.sort((a, b) => a - b);
  }

  isFrameCached(frame: number): boolean {
    const key = this.frameKeys.get(frame);
    return key !== undefined && this.entries.has(key);
  }

  stats(): AnimationFrameCacheStats {
    const cachedFrameCount = this.cachedFrames().length;
    const uniquePictures = this.entries.size;
    const deduplicatedFrames = Math.max(0, cachedFrameCount - uniquePictures);
    return {
      entries: uniquePictures,
      uniquePictures,
      frames: cachedFrameCount,
      deduplicatedFrames,
      dedupSavingsRatio: cachedFrameCount > 0 ? deduplicatedFrames / cachedFrameCount : 0,
      bytes: this.used,
      budgetBytes: this.budget,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
    };
  }

  /** Called after anything that can change `cachedFrames()` */
  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit() {
    for (const cb of [...this.listeners]) cb();
  }

  private framesForKey(key: string): number[] {
    const out: number[] = [];
    for (const [f, k] of this.frameKeys) {
      if (k === key) out.push(f);
    }
    return out;
  }

  private evictEntry(key: string, entry: Entry<T>): void {
    const boundFrames = this.onEvict ? this.framesForKey(key) : [];
    this.entries.delete(key);
    this.used -= entry.bytes;
    this.evictions++;
    if (this.onEvict) {
      try {
        this.onEvict(key, entry.payload, entry.bytes, boundFrames, entry.layerVersions);
      } catch {
        // ensure disposal still happens even if spill callback throws
      }
    }
    this.dispose(entry.payload, key);
  }

  /**
   * Fine-grained invalidation: removes only cached entries whose recorded layerVersions
   * include `layerId` with a version different from `currentVersion` (or unconditionally
   * when `currentVersion` is omitted). All unaffected frames remain cached.
   */
  invalidateByLayer(layerId: string, currentVersion?: string): number {
    let dropped = 0;
    for (const [key, entry] of [...this.entries]) {
      const lv = entry.layerVersions;
      if (!lv || !lv.has(layerId)) continue;
      if (currentVersion === undefined || lv.get(layerId) !== currentVersion) {
        this.entries.delete(key);
        this.used -= entry.bytes;
        this.dispose(entry.payload, key);
        for (const [f, k] of [...this.frameKeys]) {
          if (k === key) this.frameKeys.delete(f);
        }
        dropped++;
      }
    }
    if (dropped > 0) this.emit();
    return dropped;
  }

  invalidateByLayers(changedLayerIds: Iterable<string>): number {
    const set = new Set(changedLayerIds);
    if (set.size === 0) return 0;
    let dropped = 0;
    for (const [key, entry] of [...this.entries]) {
      const lv = entry.layerVersions;
      if (!lv) continue;
      let hit = false;
      for (const id of set) {
        if (lv.has(id)) { hit = true; break; }
      }
      if (!hit) continue;
      this.entries.delete(key);
      this.used -= entry.bytes;
      this.dispose(entry.payload, key);
      for (const [f, k] of [...this.frameKeys]) {
        if (k === key) this.frameKeys.delete(f);
      }
      dropped++;
    }
    if (dropped > 0) this.emit();
    return dropped;
  }

  private evictOver(limit: number): boolean {
    let evicted = false;
    while (this.used > limit && this.entries.size) {
      const [key, entry] = this.entries.entries().next().value as [string, Entry<T>];
      this.evictEntry(key, entry);
      evicted = true;
    }
    return evicted;
  }

  /** Pictures no frame shows any more are freed at once (an edit made them unreachable) */
  private dropUnreferenced() {
    const live = new Set(this.frameKeys.values());
    for (const [key, entry] of [...this.entries]) {
      if (live.has(key)) continue;
      this.entries.delete(key);
      this.used -= entry.bytes;
      this.dispose(entry.payload, key);
    }
  }
}

/** Runs of consecutive frames, for drawing the cache bar with few elements */
export function frameRuns(frames: ReadonlyArray<number>): Array<{ start: number; end: number }> {
  const sorted = [...new Set(frames)].filter((f) => Number.isFinite(f)).sort((a, b) => a - b);
  const runs: Array<{ start: number; end: number }> = [];
  for (const f of sorted) {
    const last = runs[runs.length - 1];
    if (last && f === last.end + 1) last.end = f;
    else runs.push({ start: f, end: f });
  }
  return runs;
}

/**
 * Frames to pre-render next, in playback order from the frame after `current` (wrapping inside
 * [start, end] when looping), skipping `isCached` ones, at most `limit`.
 */
export function prerenderOrder(
  current: number,
  start: number,
  end: number,
  loop: boolean,
  limit: number,
  isCached: (frame: number) => boolean
): number[] {
  const lo = Math.max(0, Math.min(start, end));
  const hi = Math.max(lo, end);
  const span = hi - lo + 1;
  const out: number[] = [];
  const from = current < lo || current > hi ? lo - 1 : current;
  for (let k = 1; k <= span && out.length < limit; k++) {
    let f = from + k;
    if (f > hi) {
      if (!loop) break;
      f = lo + ((f - lo) % span);
    }
    if (!isCached(f)) out.push(f);
  }
  // The frame on screen last (it is usually shown already)
  if (out.length < limit && current >= lo && current <= hi && !isCached(current) && !out.includes(current)) out.push(current);
  return out;
}

/**
 * Builds non-overlapping runs for RAM-cached vs disk-cached frames.
 * Frames present in both lists are classified as `ram` (higher tier wins).
 */
export function frameStatusRuns(
  ramFrames: ReadonlyArray<number>,
  diskFrames: ReadonlyArray<number>,
): {
  ram: Array<{ start: number; end: number }>;
  disk: Array<{ start: number; end: number }>;
} {
  const ramSet = new Set(ramFrames.filter((f) => Number.isFinite(f)));
  const diskOnly = diskFrames.filter((f) => Number.isFinite(f) && !ramSet.has(f));
  return {
    ram: frameRuns([...ramSet]),
    disk: frameRuns(diskOnly),
  };
}

export interface SlidingWindowPlanOptions {
  currentFrame: number;
  start: number;
  end: number;
  loop: boolean;
  /** Playback direction: 1 = forward (default), -1 = reverse */
  direction?: 1 | -1;
  aheadFrames?: number;
  behindFrames?: number;
  constrained?: boolean;
  /** Optional cap on unique pictures that fit within the RAM Proxy budget (prevents protected-set overflow). */
  maxUniquePictures?: number;
  isCached?: (frame: number) => boolean;
  keyOfFrame?: (frame: number) => string;
  limit?: number;
}

export interface SlidingWindowPlan {
  windowFrames: number[];
  windowSet: Set<number>;
  prefetchOrder: number[];
}

/**
 * Computes the playhead-centered sliding window (`[-behind, +ahead]`) and deduplicated prefetch
 * order (ahead first, then current, then behind) so long 1,600-frame × 400-cel timelines stream
 * smoothly within a bounded 64 MB RAM Proxy budget.
 */
export function computeSlidingWindowPlan(opts: SlidingWindowPlanOptions): SlidingWindowPlan {
  const lo = Math.max(0, Math.min(opts.start, opts.end));
  const hi = Math.max(lo, opts.end);
  const span = hi - lo + 1;
  const ahead = Math.max(
    0,
    Math.min(span - 1, opts.aheadFrames ?? (opts.constrained ? SLIDING_WINDOW_AHEAD.constrained : SLIDING_WINDOW_AHEAD.desktop)),
  );
  const behind = Math.max(
    0,
    Math.min(span - 1, opts.behindFrames ?? (opts.constrained ? SLIDING_WINDOW_BEHIND.constrained : SLIDING_WINDOW_BEHIND.desktop)),
  );
  const cur = Math.max(lo, Math.min(hi, Math.floor(opts.currentFrame)));

  const wrapOrClamp = (f: number): number | null => {
    if (f >= lo && f <= hi) return f;
    if (!opts.loop) return null;
    const offset = ((f - lo) % span + span) % span;
    return lo + offset;
  };

  const windowFrames: number[] = [];
  const windowSet = new Set<number>();
  const windowUniqueKeys = new Set<string>();
  const maxUnique = opts.maxUniquePictures && opts.maxUniquePictures > 0 ? Math.floor(opts.maxUniquePictures) : Infinity;

  const pushWindow = (rawFrame: number): boolean => {
    const f = wrapOrClamp(rawFrame);
    if (f === null || windowSet.has(f)) return true;
    if (opts.keyOfFrame && Number.isFinite(maxUnique)) {
      const k = opts.keyOfFrame(f);
      if (!windowUniqueKeys.has(k) && windowUniqueKeys.size >= maxUnique) return false;
      windowUniqueKeys.add(k);
    }
    windowSet.add(f);
    windowFrames.push(f);
    return true;
  };

  // Order: current -> ahead (1..ahead along `direction`) -> behind (1..behind opposite `direction`)
  const step = opts.direction === -1 ? -1 : 1;
  pushWindow(cur);
  // Reserve ~75% of unique capacity for current + ahead frames, remaining ~25% for behind scrub-back
  const aheadUniqueCap = Number.isFinite(maxUnique) ? Math.max(2, Math.floor(maxUnique * 0.75)) : Infinity;
  for (let k = 1; k <= ahead; k++) {
    const f = wrapOrClamp(cur + k * step);
    if (f === null || windowSet.has(f)) continue;
    if (opts.keyOfFrame && Number.isFinite(aheadUniqueCap)) {
      const key = opts.keyOfFrame(f);
      if (!windowUniqueKeys.has(key) && windowUniqueKeys.size >= aheadUniqueCap) break;
    }
    if (!pushWindow(cur + k * step)) break;
  }
  for (let k = 1; k <= behind; k++) {
    if (!pushWindow(cur - k * step)) break;
  }

  const limit = opts.limit ?? windowFrames.length;
  const prefetchOrder: number[] = [];
  const seenUniqueKeys = new Set<string>();

  // Priority for pre-rendering: ahead frames inside the fitted window first, then behind, then current
  const candidateOrder = windowFrames.filter((f) => f !== cur);
  candidateOrder.push(cur);

  for (const f of candidateOrder) {
    if (prefetchOrder.length >= limit) break;
    if (opts.isCached?.(f)) continue;
    if (opts.keyOfFrame) {
      const k = opts.keyOfFrame(f);
      if (seenUniqueKeys.has(k)) continue;
      seenUniqueKeys.add(k);
    }
    prefetchOrder.push(f);
  }

  return { windowFrames, windowSet, prefetchOrder };
}

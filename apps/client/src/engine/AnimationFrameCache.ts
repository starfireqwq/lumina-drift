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
  frames: number;
  bytes: number;
  budgetBytes: number;
  hits: number;
  misses: number;
  evictions: number;
}

interface Entry<T> {
  payload: T;
  bytes: number;
}

/**
 * Byte-bounded LRU of proxy pictures plus the frame → picture-key map the timeline's cache bar is
 * drawn from. `dispose` frees a payload that leaves the cache (evicted, replaced, deleted, cleared).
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

  constructor(opts: { budgetBytes: number; dispose?: (payload: T, key: string) => void }) {
    this.budget = Math.max(0, opts.budgetBytes);
    this.dispose = opts.dispose ?? (() => {});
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
  put(key: string, payload: T, bytes: number): boolean {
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
    this.entries.set(key, { payload, bytes: size });
    this.used += size;
    this.evictOver(this.budget);
    this.emit();
    return true;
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
    return {
      entries: this.entries.size,
      frames: this.cachedFrames().length,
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

  private evictOver(limit: number): boolean {
    let evicted = false;
    while (this.used > limit && this.entries.size) {
      const [key, entry] = this.entries.entries().next().value as [string, Entry<T>];
      this.entries.delete(key);
      this.used -= entry.bytes;
      this.evictions++;
      this.dispose(entry.payload, key);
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

/**
 * Brush images (tips, grain textures) are stored once per content in the brush library instead of
 * once per brush field. A Procreate set can reuse one large grain on dozens of brushes, and writing
 * every copy into one IndexedDB transaction is enough to crash an older Android tablet.
 */
export const BRUSH_ASSET_PREFIX = 'lumina-asset:';
/** Smaller data URLs stay inline: the indirection only pays off for real images. */
export const BRUSH_ASSET_MIN_LENGTH = 2048;
const MAX_DEPTH = 4;

export function isLargeDataUrl(value: unknown): value is string {
  return typeof value === 'string' && value.length >= BRUSH_ASSET_MIN_LENGTH && value.startsWith('data:');
}

/**
 * Length plus two independent 32-bit hashes. Fed with the bytes of an ASCII data URL it gives the
 * same key as {@link brushAssetKey} on the string, so a file can be keyed before it is decoded.
 */
export function createBrushAssetHasher() {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  let length = 0;
  return {
    bytes(view: Uint8Array) {
      for (let i = 0; i < view.length; i += 1) {
        const code = view[i];
        a = Math.imul(a ^ code, 0x01000193);
        b = Math.imul(b + code, 0x85ebca6b) ^ (b >>> 13);
      }
      length += view.length;
    },
    text(value: string) {
      for (let i = 0; i < value.length; i += 1) {
        const code = value.charCodeAt(i);
        a = Math.imul(a ^ code, 0x01000193);
        b = Math.imul(b + code, 0x85ebca6b) ^ (b >>> 13);
      }
      length += value.length;
    },
    key() {
      return `${length.toString(36)}-${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}`;
    },
  };
}

export function brushAssetKey(value: string): string {
  const hasher = createBrushAssetHasher();
  hasher.text(value);
  return hasher.key();
}

const UNCHANGED = Symbol('unchanged');

/**
 * Walks plain objects and arrays. `map` returns a replacement string, or undefined to keep the
 * value. A replacement always copies its container: equal strings compare equal in JS, so the copy
 * is how an interned instance replaces an equal but separate one.
 */
function mapStrings(value: unknown, depth: number, map: (text: string) => string | undefined): unknown {
  if (typeof value === 'string') return map(value) ?? UNCHANGED;
  if (depth >= MAX_DEPTH || !value || typeof value !== 'object') return UNCHANGED;
  if (Array.isArray(value)) {
    let copy: unknown[] | undefined;
    value.forEach((item, index) => {
      const next = mapStrings(item, depth + 1, map);
      if (next !== UNCHANGED) (copy ??= value.slice())[index] = next;
    });
    return copy ?? UNCHANGED;
  }
  if (Object.getPrototypeOf(value) !== Object.prototype) return UNCHANGED;
  let copy: Record<string, unknown> | undefined;
  for (const [key, item] of Object.entries(value)) {
    const next = mapStrings(item, depth + 1, map);
    if (next !== UNCHANGED) (copy ??= { ...(value as Record<string, unknown>) })[key] = next;
  }
  return copy ?? UNCHANGED;
}

function walk<T>(value: T, map: (text: string) => string | undefined): T {
  const next = mapStrings(value, 0, map);
  return next === UNCHANGED ? value : next as T;
}

export interface ExternalizedBrush<T> {
  /** The record to store, with each large image replaced by a reference. */
  record: T;
  /** Asset key → data URL for every image the brush uses. */
  assets: Map<string, string>;
  keys: string[];
}

/** `keyCache` lets one write hash each shared image once, however many brushes use it. */
export function externalizeBrushAssets<T>(brush: T, keyCache = new Map<string, string>()): ExternalizedBrush<T> {
  const assets = new Map<string, string>();
  const record = walk(brush, (text) => {
    if (!isLargeDataUrl(text)) return undefined;
    let key = keyCache.get(text);
    if (!key) {
      key = brushAssetKey(text);
      keyCache.set(text, key);
    }
    assets.set(key, text);
    return BRUSH_ASSET_PREFIX + key;
  });
  return { record, assets, keys: Array.from(assets.keys()) };
}

export interface ResolvedBrush<T> {
  brush: T;
  keys: string[];
  /** References with no stored image; they resolve to an empty string. */
  missing: string[];
  /** True when the record still carries large images inline (written before assets existed). */
  inline: boolean;
}

export function brushAssetReferences(record: unknown): string[] {
  const keys = new Set<string>();
  walk(record, (text) => {
    if (text.startsWith(BRUSH_ASSET_PREFIX)) keys.add(text.slice(BRUSH_ASSET_PREFIX.length));
    return undefined;
  });
  return Array.from(keys);
}

/**
 * Puts the images back. Equal images resolve to the same string instance, so a set that shares
 * one grain across many brushes holds it in memory once. `intern` also folds equal inline images.
 */
export function resolveBrushAssets<T>(
  record: T,
  assets: ReadonlyMap<string, string>,
  intern = new Map<string, string>(),
): ResolvedBrush<T> {
  const keys = new Set<string>();
  const missing = new Set<string>();
  let inline = false;
  const brush = walk(record, (text) => {
    if (text.startsWith(BRUSH_ASSET_PREFIX)) {
      const key = text.slice(BRUSH_ASSET_PREFIX.length);
      keys.add(key);
      const image = assets.get(key);
      if (image === undefined) {
        missing.add(key);
        return '';
      }
      return image;
    }
    if (!isLargeDataUrl(text)) return undefined;
    inline = true;
    const shared = intern.get(text);
    if (shared !== undefined) return shared;
    intern.set(text, text);
    return undefined;
  });
  return { brush, keys: Array.from(keys), missing: Array.from(missing), inline };
}

/**
 * Brush files (.asbrush / .asbrushpack) keep each image once in a top-level `assets` table and point
 * at it from the brushes. Older files carry every image inline, which still reads fine.
 */
export function externalizeBrushListAssets<T>(brushes: readonly T[]): { brushes: T[]; assets: Record<string, string> } {
  const keyCache = new Map<string, string>();
  const assets: Record<string, string> = {};
  const records = brushes.map((brush) => {
    const out = externalizeBrushAssets(brush, keyCache);
    for (const [key, image] of out.assets) assets[key] = image;
    return out.record;
  });
  return { brushes: records, assets };
}

/**
 * Puts the images of a parsed brush file back into its brushes and drops the `assets` table.
 * `known` holds images the reader already pulled out of the text (see readBrushJson).
 */
export function resolveBrushFileAssets(parsed: unknown, known: ReadonlyMap<string, string> = new Map()): unknown {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return parsed;
  const { assets: table, ...rest } = parsed as Record<string, unknown>;
  const images = new Map(known);
  if (table && typeof table === 'object' && !Array.isArray(table)) {
    for (const [key, value] of Object.entries(table as Record<string, unknown>)) {
      if (typeof value !== 'string') continue;
      const image = value.startsWith(BRUSH_ASSET_PREFIX) ? known.get(value.slice(BRUSH_ASSET_PREFIX.length)) : value;
      if (image !== undefined) images.set(key, image);
    }
  }
  if (!images.size) return table === undefined ? parsed : rest;
  const intern = new Map<string, string>();
  if (Array.isArray(rest.brushes)) {
    return { ...rest, brushes: rest.brushes.map((brush) => resolveBrushAssets(brush, images, intern).brush) };
  }
  return resolveBrushAssets(rest, images, intern).brush;
}
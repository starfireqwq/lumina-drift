/**
 * 依顏色拆分圖層: groups a layer's painted pixels by colour so each group can go on its own layer.
 *
 * Pixels are premultiplied RGBA (as layer tiles are); colours are compared un-premultiplied, so a
 * soft edge of a flat colour joins that colour. Colours used by many pixels become groups; small
 * leftovers (anti-aliasing between two colours, stray dabs) join the nearest group instead of
 * making layers of their own.
 */

export interface ColorHistogram {
  /** packed 0xRRGGBB (un-premultiplied) → painted pixel count */
  counts: Map<number, number>;
  total: number;
  /** the same for mostly opaque pixels only: just these can start a group */
  solid: Map<number, number>;
  solidTotal: number;
}

export interface SplitColorOptions {
  /** 0–100: how far a colour may be from a group's colour (largest channel difference, % of 255) */
  tolerance: number;
  /** most layers to make */
  maxGroups?: number;
  /** a colour needs this share of the painted pixels (0–1) to start its own group */
  minShare?: number;
}

export interface ColorGroups {
  /** group colours, most used first (packed 0xRRGGBB) */
  colors: number[];
  /** painted pixels in each group */
  counts: number[];
  /** every colour in the histogram → its group index */
  lookup: Map<number, number>;
}

export const SPLIT_COLOR_MAX_GROUPS = 64;
export const SPLIT_COLOR_DEFAULT_TOLERANCE = 12;
const DEFAULT_MIN_SHARE = 0.0005;
const MIN_SEED_PIXELS = 16;
/**
 * Below this alpha a pixel's colour is unreliable once un-premultiplied (8-bit rounding turns the
 * faint rim of #FF2020 into #FF0000, of #2060FF into #0000FF…), so it joins a group but never starts one.
 */
const SOLID_ALPHA = 128;

export function createColorHistogram(): ColorHistogram {
  return { counts: new Map(), total: 0, solid: new Map(), solidTotal: 0 };
}

/** The un-premultiplied colour of one premultiplied pixel */
export function pixelColorKey(r: number, g: number, b: number, a: number): number {
  if (a >= 255) return (r << 16) | (g << 8) | b;
  const k = 255 / a;
  const ur = Math.min(255, Math.round(r * k));
  const ug = Math.min(255, Math.round(g * k));
  const ub = Math.min(255, Math.round(b * k));
  return (ur << 16) | (ug << 8) | ub;
}

export function addPixelsToHistogram(h: ColorHistogram, rgba: Uint8Array): void {
  const { counts } = h;
  let lastKey = -1;
  let lastA = -1;
  let lastR = -1;
  let lastG = -1;
  let lastB = -1;
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a === 0) continue;
    const r = rgba[i]; const g = rgba[i + 1]; const b = rgba[i + 2];
    // Flat colour areas repeat the same pixel: skip the division and the map lookup's hash work
    const key = r === lastR && g === lastG && b === lastB && a === lastA ? lastKey : pixelColorKey(r, g, b, a);
    lastR = r; lastG = g; lastB = b; lastA = a; lastKey = key;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    h.total++;
    if (a >= SOLID_ALPHA) {
      h.solid.set(key, (h.solid.get(key) ?? 0) + 1);
      h.solidTotal++;
    }
  }
}

const channelDiff = (a: number, b: number) => Math.max(
  Math.abs(((a >> 16) & 255) - ((b >> 16) & 255)),
  Math.abs(((a >> 8) & 255) - ((b >> 8) & 255)),
  Math.abs((a & 255) - (b & 255)),
);

const distSq = (a: number, b: number) => {
  const dr = ((a >> 16) & 255) - ((b >> 16) & 255);
  const dg = ((a >> 8) & 255) - ((b >> 8) & 255);
  const db = (a & 255) - (b & 255);
  return dr * dr + dg * dg + db * db;
};

export function groupColors(h: ColorHistogram, options: SplitColorOptions): ColorGroups {
  const tol = Math.max(0, Math.min(100, options.tolerance)) * 2.55;
  const maxGroups = Math.max(1, Math.min(SPLIT_COLOR_MAX_GROUPS, Math.floor(options.maxGroups ?? SPLIT_COLOR_MAX_GROUPS)));
  // A layer of nothing but faint pixels still splits, by all of them
  const seedCounts = h.solidTotal > 0 ? h.solid : h.counts;
  const seedTotal = h.solidTotal > 0 ? h.solidTotal : h.total;
  const minSeed = Math.max(1, Math.min(MIN_SEED_PIXELS, seedTotal), Math.ceil(seedTotal * (options.minShare ?? DEFAULT_MIN_SHARE)));
  const bySeedCount = (a: [number, number], b: [number, number]) => b[1] - a[1] || a[0] - b[0];
  const sorted = [...h.counts.entries()].sort(bySeedCount);
  const candidates = seedCounts === h.counts ? sorted : [...seedCounts.entries()].sort(bySeedCount);
  const seeds: number[] = [];
  for (const [color, count] of candidates) {
    if (seeds.length >= maxGroups || count < minSeed) break;
    if (!seeds.some((s) => channelDiff(s, color) <= tol)) seeds.push(color);
  }
  if (!seeds.length && sorted.length) seeds.push(sorted[0][0]);
  const lookup = new Map<number, number>();
  const counts = new Array<number>(seeds.length).fill(0);
  for (const [color, count] of sorted) {
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < seeds.length; i++) {
      const d = distSq(seeds[i], color);
      if (d < bestD) { bestD = d; best = i; }
    }
    lookup.set(color, best);
    counts[best] += count;
  }
  return { colors: seeds, counts, lookup };
}

/** One tile's pixels split per group; null where a group has nothing in this tile */
export function splitPixelsByGroup(rgba: Uint8Array, groups: ColorGroups): Array<Uint8Array | null> {
  const out: Array<Uint8Array | null> = new Array(groups.colors.length).fill(null);
  let lastKey = -1;
  let lastPx = -1;
  let lastA = -1;
  let lastGroup = 0;
  const view = new Uint32Array(rgba.buffer, rgba.byteOffset, rgba.byteLength >> 2);
  const aligned = (rgba.byteOffset & 3) === 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a === 0) continue;
    const px = aligned ? view[i >> 2] : (rgba[i] | (rgba[i + 1] << 8) | (rgba[i + 2] << 16)) >>> 0;
    let group: number;
    if (px === lastPx && a === lastA) group = lastGroup;
    else {
      const key = pixelColorKey(rgba[i], rgba[i + 1], rgba[i + 2], a);
      group = key === lastKey ? lastGroup : groups.lookup.get(key) ?? 0;
      lastKey = key;
    }
    lastPx = px; lastA = a; lastGroup = group;
    let dst = out[group];
    if (!dst) dst = out[group] = new Uint8Array(rgba.length);
    dst[i] = rgba[i]; dst[i + 1] = rgba[i + 1]; dst[i + 2] = rgba[i + 2]; dst[i + 3] = a;
  }
  return out;
}

export const colorKeyToHex = (key: number) => `#${key.toString(16).padStart(6, '0').toUpperCase()}`;

export function hexToColorKey(hex: string): number | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  return m ? parseInt(m[1], 16) : null;
}

/** The name of the nearest named swatch within the tolerance, if any */
export function swatchNameFor(color: number, swatches: ReadonlyArray<{ hex: string; name?: string }>, tolerance: number): string | null {
  const tol = Math.max(0, Math.min(100, tolerance)) * 2.55;
  let best: string | null = null;
  let bestD = Infinity;
  for (const s of swatches) {
    const name = s.name?.trim();
    const key = name ? hexToColorKey(s.hex) : null;
    if (!name || key === null || channelDiff(key, color) > tol) continue;
    const d = distSq(key, color);
    if (d < bestD) { bestD = d; best = name; }
  }
  return best;
}

/** Hue (0–360, greys first by brightness) for the "by colour" layer order */
export function colorSortKey(color: number): number {
  const r = (color >> 16) & 255; const g = (color >> 8) & 255; const b = color & 255;
  const max = Math.max(r, g, b); const min = Math.min(r, g, b);
  if (max - min < 12) return -256 + (255 - max); // greys: before the hues, light to dark
  const d = max - min;
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return h * 60;
}

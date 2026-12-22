/** The paper grains: seamless grey tiles built from periodic noise, the same everywhere */
import type { PaperTextureKind } from '../types/canvas';

export const PAPER_TEXTURE_SIZE = 256;

const SEEDS: Record<PaperTextureKind, number> = {
  coldPress: 0x51a7e3, sketch: 0x2b9d14, linen: 0x7c3f02, washi: 0x1e66d9, kraft: 0x6f20b5, halftone: 0x33c18a,
};

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const smooth = (t: number) => t * t * (3 - 2 * t);
const mod = (v: number, n: number) => ((v % n) + n) % n;

/** Value noise on a cellsX × cellsY lattice that wraps at the tile edge (period = size) */
function periodicNoise(size: number, cellsX: number, cellsY: number, rand: () => number): Float32Array {
  const lattice = new Float32Array(cellsX * cellsY);
  for (let i = 0; i < lattice.length; i++) lattice[i] = rand();
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const v = (y * cellsY) / size;
    const j0 = Math.floor(v) % cellsY;
    const j1 = (j0 + 1) % cellsY;
    const ty = smooth(v - Math.floor(v));
    for (let x = 0; x < size; x++) {
      const u = (x * cellsX) / size;
      const i0 = Math.floor(u) % cellsX;
      const i1 = (i0 + 1) % cellsX;
      const tx = smooth(u - Math.floor(u));
      const a = lattice[j0 * cellsX + i0] + (lattice[j0 * cellsX + i1] - lattice[j0 * cellsX + i0]) * tx;
      const b = lattice[j1 * cellsX + i0] + (lattice[j1 * cellsX + i1] - lattice[j1 * cellsX + i0]) * tx;
      out[y * size + x] = a + (b - a) * ty;
    }
  }
  return out;
}

function fbm(size: number, octaves: Array<[cellsX: number, cellsY: number, weight: number]>, rand: () => number): Float32Array {
  const out = new Float32Array(size * size);
  let total = 0;
  for (const [cx, cy, w] of octaves) {
    const layer = periodicNoise(size, cx, cy, rand);
    for (let i = 0; i < out.length; i++) out[i] += layer[i] * w;
    total += w;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

/** Stretches a field to 0..1 (by its own min / max) */
function normalize01(field: Float32Array): Float32Array {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of field) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const span = hi - lo || 1;
  for (let i = 0; i < field.length; i++) field[i] = (field[i] - lo) / span;
  return field;
}

/** Light from the top left over a height field: the embossed look of a paper's tooth */
function emboss(height: Float32Array, size: number, strength: number): Float32Array {
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = height[y * size + mod(x + 1, size)] - height[y * size + mod(x - 1, size)];
      const dy = height[mod(y + 1, size) * size + x] - height[mod(y - 1, size) * size + x];
      out[y * size + x] = -(dx + dy) * strength;
    }
  }
  return out;
}

/** Adds soft strands (fibres) that wrap around the tile edges */
function drawFibres(field: Float32Array, size: number, rand: () => number, count: number,
  opts: { minLen: number; maxLen: number; width: number; amount: number; curl: number }) {
  for (let f = 0; f < count; f++) {
    let x = rand() * size;
    let y = rand() * size;
    let angle = rand() * Math.PI * 2;
    const length = opts.minLen + rand() * (opts.maxLen - opts.minLen);
    const width = opts.width * (0.6 + rand() * 0.8);
    const amount = opts.amount * (rand() < 0.5 ? -1 : 0.6) * (0.5 + rand() * 0.5);
    const turn = (rand() - 0.5) * opts.curl;
    const reach = Math.ceil(width * 2);
    for (let s = 0; s < length; s += 0.5) {
      angle += turn * 0.5;
      x += Math.cos(angle) * 0.5;
      y += Math.sin(angle) * 0.5;
      const fade = Math.sin((s / length) * Math.PI);
      for (let oy = -reach; oy <= reach; oy++) {
        for (let ox = -reach; ox <= reach; ox++) {
          const px = Math.floor(x) + ox;
          const py = Math.floor(y) + oy;
          const d2 = (px + 0.5 - x) ** 2 + (py + 0.5 - y) ** 2;
          const w = Math.exp(-d2 / (2 * width * width)) * 0.18 * fade;
          if (w < 0.002) continue;
          field[mod(py, size) * size + mod(px, size)] += amount * w;
        }
      }
    }
  }
}

/** Grey value 0..1 per pixel (1 = paper white) for one kind; deterministic */
function generateField(kind: PaperTextureKind, size: number): Float32Array {
  const rand = mulberry32(SEEDS[kind]);
  const s = size / 256;
  const cells = (n: number) => Math.max(1, Math.round(n * s));
  const out = new Float32Array(size * size);
  switch (kind) {
    case 'coldPress': {
      // 冷壓水彩紙: big soft bumps and pits, lit from the top left
      const h = normalize01(fbm(size, [[cells(6), cells(6), 0.42], [cells(12), cells(12), 0.3], [cells(24), cells(24), 0.18], [cells(64), cells(64), 0.1]], rand));
      const light = emboss(h, size, 2.6);
      for (let i = 0; i < out.length; i++) out[i] = 0.9 - 0.32 * (1 - h[i]) ** 2 + light[i];
      break;
    }
    case 'sketch': {
      // 細紋素描紙: a fine, even tooth with a faint horizontal grain
      const fine = normalize01(fbm(size, [[cells(128), cells(128), 0.55], [cells(64), cells(64), 0.3], [cells(128), cells(32), 0.15]], rand));
      const light = emboss(fine, size, 0.45);
      for (let i = 0; i < out.length; i++) out[i] = 0.93 - 0.2 * (1 - fine[i]) ** 1.6 + light[i];
      break;
    }
    case 'linen': {
      // 粗麻畫布: an over-under weave, 32 threads each way (8 px), slightly uneven threads
      const threads = 32;
      const pitch = size / threads;
      const unevenX = periodicNoise(size, cells(16), 1, rand);
      const unevenY = periodicNoise(size, 1, cells(16), rand);
      const fuzz = normalize01(fbm(size, [[cells(96), cells(96), 1]], rand));
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const cx = Math.floor(x / pitch);
          const cy = Math.floor(y / pitch);
          const fx = (x + 0.5) / pitch - cx;
          const fy = (y + 0.5) / pitch - cy;
          const warpOnTop = (cx + cy) % 2 === 0;
          const across = warpOnTop ? fx : fy; // across the thread on top
          const along = warpOnTop ? fy : fx;
          const thickness = 0.82 + 0.18 * (warpOnTop ? unevenX[y * size + x] : unevenY[y * size + x]);
          const profile = Math.max(0, 1 - Math.abs(across - 0.5) * 2 / thickness);
          const dip = Math.sin(along * Math.PI);
          const i = y * size + x;
          out[i] = 0.5 + 0.38 * Math.sqrt(profile) * (0.75 + 0.25 * dip) + 0.1 * (fuzz[i] - 0.5);
        }
      }
      break;
    }
    case 'washi': {
      // 和紙纖維: soft cloudy base with long fibres
      const base = normalize01(fbm(size, [[cells(4), cells(4), 0.5], [cells(10), cells(10), 0.3], [cells(40), cells(40), 0.2]], rand));
      for (let i = 0; i < out.length; i++) out[i] = 0.9 + 0.07 * (base[i] - 0.5);
      drawFibres(out, size, rand, Math.round(150 * s * s), { minLen: 30 * s, maxLen: 110 * s, width: 0.75, amount: 0.32, curl: 0.06 });
      break;
    }
    case 'kraft': {
      // 牛皮紙: mottled medium grain, short fibres and dark specks
      const mottle = normalize01(fbm(size, [[cells(16), cells(16), 0.5], [cells(48), cells(48), 0.35], [cells(128), cells(128), 0.15]], rand));
      for (let i = 0; i < out.length; i++) out[i] = 0.84 + 0.14 * (mottle[i] - 0.5);
      drawFibres(out, size, rand, Math.round(260 * s * s), { minLen: 6 * s, maxLen: 22 * s, width: 0.6, amount: 0.5, curl: 0.2 });
      const specks = Math.round(90 * s * s);
      for (let k = 0; k < specks; k++) {
        const cx = rand() * size;
        const cy = rand() * size;
        const r = 0.5 + rand() * 1.4;
        const dark = 0.15 + rand() * 0.2;
        for (let oy = -3; oy <= 3; oy++) {
          for (let ox = -3; ox <= 3; ox++) {
            const px = Math.floor(cx) + ox;
            const py = Math.floor(cy) + oy;
            const d = Math.hypot(px + 0.5 - cx, py + 0.5 - cy);
            const w = Math.max(0, Math.min(1, r + 0.5 - d));
            if (w > 0) out[mod(py, size) * size + mod(px, size)] -= dark * w;
          }
        }
      }
      break;
    }
    case 'halftone': {
      // 網點紙基: a print dot screen, rows offset by half a pitch (32 rows → it repeats exactly)
      const rows = 32;
      const pitch = size / rows;
      const grain = normalize01(fbm(size, [[cells(64), cells(64), 1]], rand));
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          let best = Infinity;
          const row = Math.floor(y / pitch);
          for (let r = row - 1; r <= row + 1; r++) {
            const cy = (r + 0.5) * pitch;
            const shift = mod(r, 2) === 0 ? 0 : pitch / 2;
            const col = Math.round((x - shift) / pitch - 0.5);
            for (let c = col - 1; c <= col + 1; c++) {
              const cx = (c + 0.5) * pitch + shift;
              best = Math.min(best, Math.hypot(x + 0.5 - cx, y + 0.5 - cy));
            }
          }
          const radius = pitch * 0.3;
          const dot = Math.max(0, Math.min(1, radius + 0.6 - best));
          const i = y * size + x;
          out[i] = 0.95 - 0.42 * dot + 0.04 * (grain[i] - 0.5);
        }
      }
      break;
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = Math.max(0, Math.min(1, out[i]));
  return out;
}

const tileCache = new Map<string, Uint8ClampedArray>();

/** The grey tile (0 = black … 255 = white), size × size, cached; deterministic per kind */
export function generatePaperTexture(kind: PaperTextureKind, size = PAPER_TEXTURE_SIZE): Uint8ClampedArray {
  const key = `${kind}:${size}`;
  let tile = tileCache.get(key);
  if (!tile) {
    const field = generateField(kind, size);
    tile = new Uint8ClampedArray(field.length);
    for (let i = 0; i < field.length; i++) tile[i] = Math.round(field[i] * 255);
    tileCache.set(key, tile);
  }
  return tile;
}

/** The tile as opaque grey RGBA (for the GPU and for previews) */
export function paperTextureRgba(kind: PaperTextureKind, size = PAPER_TEXTURE_SIZE): Uint8Array {
  const grey = generatePaperTexture(kind, size);
  const rgba = new Uint8Array(grey.length * 4);
  for (let i = 0; i < grey.length; i++) {
    rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = grey[i];
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

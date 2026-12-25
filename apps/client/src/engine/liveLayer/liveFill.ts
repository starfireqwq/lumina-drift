/**
 * Procedural fill layers (第四批 程序化填充): five fixed generators with sliders, no scripting.
 * Everything is drawn on the CPU from a seed, tile by tile, so every computer bakes the same
 * pixels; the output is premultiplied RGBA like any layer tile.
 */
import type { LiveFillGenerator, LiveFillParams } from '@atelier/shared';

export type FillParamSpec =
  | { key: string; kind: 'range'; min: number; max: number; step: number; def: number }
  | { key: string; kind: 'select'; options: readonly string[]; def: string }
  | { key: string; kind: 'color'; def: string; optional?: boolean };

export const PAPER_KINDS = ['coldPress', 'sketch', 'linen', 'washi', 'kraft', 'halftone'] as const;
export const GRADIENT_FILL_TYPES = ['linear', 'radial', 'ellipse'] as const;
export const GRADIENT_REPEAT_MODES = ['clamp', 'repeat', 'reflect'] as const;
export const PATTERN_FILL_KINDS = ['checker', 'stripes', 'dots', 'grid', 'brick', 'custom'] as const;

export const FILL_PARAM_SPECS: Record<LiveFillGenerator, readonly FillParamSpec[]> = {
  focusLines: [
    { key: 'cx', kind: 'range', min: 0, max: 1, step: 0.01, def: 0.5 },
    { key: 'cy', kind: 'range', min: 0, max: 1, step: 0.01, def: 0.5 },
    { key: 'innerX', kind: 'range', min: 0.02, max: 1.5, step: 0.01, def: 0.4 },
    { key: 'innerY', kind: 'range', min: 0.02, max: 1.5, step: 0.01, def: 0.35 },
    { key: 'count', kind: 'range', min: 12, max: 720, step: 1, def: 200 },
    { key: 'width', kind: 'range', min: 1, max: 80, step: 0.5, def: 10 },
    { key: 'jitter', kind: 'range', min: 0, max: 1, step: 0.01, def: 0.5 },
    { key: 'taper', kind: 'range', min: 0.05, max: 1, step: 0.01, def: 0.5 },
  ],
  speedLines: [
    { key: 'angle', kind: 'range', min: 0, max: 180, step: 1, def: 0 },
    { key: 'count', kind: 'range', min: 10, max: 900, step: 1, def: 240 },
    { key: 'width', kind: 'range', min: 0.5, max: 60, step: 0.5, def: 5 },
    { key: 'length', kind: 'range', min: 0.05, max: 1, step: 0.01, def: 0.35 },
    { key: 'jitter', kind: 'range', min: 0, max: 1, step: 0.01, def: 0.6 },
    { key: 'clear', kind: 'range', min: 0, max: 0.95, step: 0.01, def: 0 },
  ],
  halftone: [
    { key: 'lpi', kind: 'range', min: 5, max: 150, step: 1, def: 50 },
    { key: 'angle', kind: 'range', min: 0, max: 90, step: 1, def: 45 },
    { key: 'dotScale', kind: 'range', min: 0.5, max: 1.5, step: 0.01, def: 1 },
    { key: 'toneFrom', kind: 'range', min: 0, max: 1, step: 0.01, def: 0.6 },
    { key: 'toneTo', kind: 'range', min: 0, max: 1, step: 0.01, def: 0.05 },
    { key: 'gradAngle', kind: 'range', min: 0, max: 360, step: 1, def: 90 },
    { key: 'gradStart', kind: 'range', min: 0, max: 1, step: 0.01, def: 0 },
    { key: 'gradEnd', kind: 'range', min: 0, max: 1, step: 0.01, def: 1 },
  ],
  noise: [
    { key: 'scale', kind: 'range', min: 4, max: 2000, step: 1, def: 220 },
    { key: 'octaves', kind: 'range', min: 1, max: 6, step: 1, def: 4 },
    { key: 'contrast', kind: 'range', min: 0.2, max: 4, step: 0.05, def: 1.3 },
    { key: 'balance', kind: 'range', min: -1, max: 1, step: 0.01, def: 0 },
    { key: 'color2', kind: 'color', def: '', optional: true },
  ],
  paper: [
    { key: 'kind', kind: 'select', options: PAPER_KINDS, def: 'coldPress' },
    { key: 'scale', kind: 'range', min: 0.25, max: 8, step: 0.05, def: 1.5 },
    { key: 'strength', kind: 'range', min: 0, max: 1, step: 0.01, def: 0.6 },
  ],
  gradient: [
    { key: 'type', kind: 'select', options: GRADIENT_FILL_TYPES, def: 'linear' },
    { key: 'repeat', kind: 'select', options: GRADIENT_REPEAT_MODES, def: 'clamp' },
    { key: 'x0', kind: 'range', min: -0.5, max: 1.5, step: 0.01, def: 0.15 },
    { key: 'y0', kind: 'range', min: -0.5, max: 1.5, step: 0.01, def: 0.5 },
    { key: 'x1', kind: 'range', min: -0.5, max: 1.5, step: 0.01, def: 0.85 },
    { key: 'y1', kind: 'range', min: -0.5, max: 1.5, step: 0.01, def: 0.5 },
    { key: 'color2', kind: 'color', def: '#ffffff' },
  ],
  pattern: [
    { key: 'kind', kind: 'select', options: PATTERN_FILL_KINDS, def: 'checker' },
    { key: 'scale', kind: 'range', min: 0.15, max: 8, step: 0.05, def: 1 },
    { key: 'angle', kind: 'range', min: 0, max: 360, step: 1, def: 0 },
    { key: 'offsetX', kind: 'range', min: -1, max: 1, step: 0.01, def: 0 },
    { key: 'offsetY', kind: 'range', min: -1, max: 1, step: 0.01, def: 0 },
    { key: 'bgColor', kind: 'color', def: '', optional: true },
  ],
};

export function defaultFillParams(generator: LiveFillGenerator): Record<string, number | string | boolean> {
  const out: Record<string, number | string | boolean> = {};
  for (const spec of FILL_PARAM_SPECS[generator]) out[spec.key] = spec.def;
  return out;
}

function num(params: Record<string, unknown>, spec: readonly FillParamSpec[], key: string): number {
  const s = spec.find((x) => x.key === key);
  const v = params[key];
  if (!s || s.kind !== 'range') return typeof v === 'number' ? v : 0;
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(s.max, Math.max(s.min, v)) : s.def;
}

function str(params: Record<string, unknown>, spec: readonly FillParamSpec[], key: string): string {
  const s = spec.find((x) => x.key === key);
  const v = params[key];
  if (s?.kind === 'select') return typeof v === 'string' && s.options.includes(v) ? v : s.def;
  if (s?.kind === 'color') return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : s.def;
  return typeof v === 'string' ? v : '';
}

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hexRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-fA-F]{6})/.exec(hex);
  const n = m ? parseInt(m[1], 16) : 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export interface FillContext {
  width: number;
  height: number;
  /** For halftone LPI → pixels */
  dpi?: number;
  /** Grey 256×256 tile of a paper kind (0 = dark grain, 255 = paper) */
  paperTile?: (kind: string) => ArrayLike<number> | null;
  /** Custom RGBA pattern image tile (from layer attachment) */
  patternTile?: { width: number; height: number; data: Uint8Array | Uint8ClampedArray } | null;
}

/** Coverage 0..1 at the centre of pixel (x, y), plus an optional colour override */
type Shader = (x: number, y: number) => number;

/** Fills the rect with `color` × coverage (premultiplied); null when nothing is drawn there */
export type FillRenderer = (x: number, y: number, w: number, h: number) => Uint8Array | null;

export function createFillRenderer(fill: LiveFillParams, ctx: FillContext): FillRenderer {
  const [r, g, b] = hexRgb(fill.color);
  const spec = FILL_PARAM_SPECS[fill.generator];
  const p = fill.params;
  if (fill.generator === 'noise') return noiseRenderer(fill, ctx);
  if (fill.generator === 'gradient') return gradientFillRenderer(fill, ctx);
  if (fill.generator === 'pattern') return patternFillRenderer(fill, ctx);
  const shader: Shader | null =
    fill.generator === 'focusLines' ? focusLinesShader(fill.seed, p, spec, ctx)
      : fill.generator === 'speedLines' ? speedLinesShader(fill.seed, p, spec, ctx)
        : fill.generator === 'halftone' ? halftoneShader(p, spec, ctx)
          : paperShader(p, spec, ctx);
  return (x, y, w, h) => {
    if (!shader) return null;
    let out: Uint8Array | null = null;
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        const c = shader(x + i + 0.5, y + j + 0.5);
        if (c <= 0) continue;
        const a = Math.round(clamp01(c) * 255);
        if (!a) continue;
        out ??= new Uint8Array(w * h * 4);
        const o = (j * w + i) * 4;
        out[o] = (r * a + 127) / 255 | 0;
        out[o + 1] = (g * a + 127) / 255 | 0;
        out[o + 2] = (b * a + 127) / 255 | 0;
        out[o + 3] = a;
      }
    }
    return out;
  };
}

// 集中線: wedges from the inner ellipse out past the canvas edge, thin where they start
function focusLinesShader(seed: number, p: Record<string, unknown>, spec: readonly FillParamSpec[], ctx: FillContext): Shader {
  const rand = mulberry32(seed);
  const cx = num(p, spec, 'cx') * ctx.width;
  const cy = num(p, spec, 'cy') * ctx.height;
  const rx = Math.max(1, (num(p, spec, 'innerX') * ctx.width) / 2);
  const ry = Math.max(1, (num(p, spec, 'innerY') * ctx.height) / 2);
  const count = Math.round(num(p, spec, 'count'));
  const width = num(p, spec, 'width');
  const jitter = num(p, spec, 'jitter');
  const taper = num(p, spec, 'taper');
  const lines: Array<{ theta: number; start: number; w: number; dx: number; dy: number }> = [];
  for (let i = 0; i < count; i++) {
    const theta = ((i + (rand() - 0.5) * 0.9) / count) * Math.PI * 2 - Math.PI;
    const start = 1 + jitter * rand() * 1.2;
    const w = width * (0.45 + rand() * 0.55);
    // Direction on the canvas of ellipse angle theta
    const ex = rx * Math.cos(theta);
    const ey = ry * Math.sin(theta);
    const len = Math.hypot(ex, ey) || 1;
    lines.push({ theta, start, w, dx: ex / len, dy: ey / len });
  }
  lines.sort((a, b) => a.theta - b.theta);
  const thetas = lines.map((l) => l.theta);
  const minStart = lines.reduce((m, l) => Math.min(m, l.start), Infinity);
  const ramp = Math.max(0.05, taper * 2.5);
  const reach = width / 2 + 1.5;
  return (x, y) => {
    const px = x - cx;
    const py = y - cy;
    const ex = px / rx;
    const ey = py / ry;
    const rho = Math.hypot(ex, ey);
    if (rho < minStart || !lines.length) return 0;
    const phi = Math.atan2(ey, ex);
    // First line at or after phi, then walk both ways while lines are near enough
    let lo = 0, hi = thetas.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (thetas[mid] < phi) lo = mid + 1;
      else hi = mid;
    }
    let cover = 0;
    const n = lines.length;
    for (const dir of [1, -1]) {
      for (let k = 0; k < n; k++) {
        const idx = (((dir === 1 ? lo + k : lo - 1 - k) % n) + n) % n;
        const l = lines[idx];
        const along = px * l.dx + py * l.dy;
        const dist = Math.abs(px * l.dy - py * l.dx);
        if (along <= 0 || dist > reach) break;
        if (rho <= l.start) continue;
        const half = (l.w / 2) * Math.min(1, (rho - l.start) / ramp);
        const c = half + 0.5 - dist;
        if (c > cover) cover = c >= 1 ? 1 : c;
        if (cover >= 1) return 1;
      }
    }
    return cover;
  };
}

// 流線: parallel spindles along one angle, optionally kept out of an ellipse in the middle
function speedLinesShader(seed: number, p: Record<string, unknown>, spec: readonly FillParamSpec[], ctx: FillContext): Shader {
  const rand = mulberry32(seed);
  const angle = (num(p, spec, 'angle') * Math.PI) / 180;
  const ux = Math.cos(angle), uy = Math.sin(angle);
  const nx = -uy, ny = ux;
  const cx = ctx.width / 2, cy = ctx.height / 2;
  // Extent of the canvas along the line and across it
  const along = Math.abs(ctx.width * ux) + Math.abs(ctx.height * uy);
  const across = Math.abs(ctx.width * nx) + Math.abs(ctx.height * ny);
  const count = Math.round(num(p, spec, 'count'));
  const width = num(p, spec, 'width');
  const length = num(p, spec, 'length');
  const jitter = num(p, spec, 'jitter');
  const clear = num(p, spec, 'clear');
  const lines: Array<{ s: number; a: number; b: number; w: number }> = [];
  for (let i = 0; i < count; i++) {
    const s = (rand() - 0.5) * across;
    const len = along * Math.min(1.2, length * (1 - jitter / 2 + rand() * jitter));
    const mid = (rand() - 0.5) * (along + len * 0.5);
    lines.push({ s, a: mid - len / 2, b: mid + len / 2, w: width * (0.4 + rand() * 0.6) });
  }
  lines.sort((a, b) => a.s - b.s);
  const ss = lines.map((l) => l.s);
  const reach = width / 2 + 1.5;
  const clearR = clear * Math.hypot(ctx.width, ctx.height) / 2;
  return (x, y) => {
    const px = x - cx;
    const py = y - cy;
    let fade = 1;
    if (clearR > 0) {
      const d = Math.hypot(px, py) / clearR;
      if (d < 1) return 0;
      fade = Math.min(1, (d - 1) * 4);
    }
    const s = px * nx + py * ny;
    const t = px * ux + py * uy;
    let lo = 0, hi = ss.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ss[mid] < s - reach) lo = mid + 1;
      else hi = mid;
    }
    let cover = 0;
    for (let k = lo; k < lines.length && lines[k].s <= s + reach; k++) {
      const l = lines[k];
      if (t <= l.a || t >= l.b) continue;
      const len = l.b - l.a;
      const profile = Math.min(1, Math.min(t - l.a, l.b - t) / (len * 0.35));
      const c = (l.w / 2) * Math.sqrt(profile) + 0.5 - Math.abs(s - l.s);
      if (c > cover) cover = c >= 1 ? 1 : c;
    }
    return cover * fade;
  };
}

// 網點: round dots on a turned grid, their size from a linear tone gradient
function halftoneShader(p: Record<string, unknown>, spec: readonly FillParamSpec[], ctx: FillContext): Shader {
  const dpi = ctx.dpi && ctx.dpi > 0 ? ctx.dpi : 350;
  const cell = Math.max(2, dpi / num(p, spec, 'lpi'));
  const angle = (num(p, spec, 'angle') * Math.PI) / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const dotScale = num(p, spec, 'dotScale');
  const from = num(p, spec, 'toneFrom');
  const to = num(p, spec, 'toneTo');
  const ga = (num(p, spec, 'gradAngle') * Math.PI) / 180;
  const gx = Math.cos(ga), gy = Math.sin(ga);
  // Gradient position 0..1 across the canvas along its direction
  const corners = [0, gx * ctx.width, gy * ctx.height, gx * ctx.width + gy * ctx.height];
  const gMin = Math.min(...corners);
  const gSpan = Math.max(1e-6, Math.max(...corners) - gMin);
  const start = num(p, spec, 'gradStart');
  const end = num(p, spec, 'gradEnd');
  return (x, y) => {
    const pos = ((x * gx + y * gy) - gMin) / gSpan;
    const k = end === start ? (pos >= start ? 1 : 0) : clamp01((pos - start) / (end - start));
    const tone = from + (to - from) * k;
    if (tone <= 0) return 0;
    const u = (x * cos + y * sin) / cell;
    const v = (-x * sin + y * cos) / cell;
    const du = (u - Math.floor(u) - 0.5) * cell;
    const dv = (v - Math.floor(v) - 0.5) * cell;
    const radius = cell * Math.sqrt(tone / Math.PI) * dotScale;
    return clamp01(radius + 0.5 - Math.hypot(du, dv));
  };
}

// 紙紋: the paper grain tile, repeated, its dark grain as ink
function paperShader(p: Record<string, unknown>, spec: readonly FillParamSpec[], ctx: FillContext): Shader | null {
  const tile = ctx.paperTile?.(str(p, spec, 'kind'));
  if (!tile) return null;
  const size = Math.round(Math.sqrt(tile.length));
  let lo = 255, hi = 0;
  for (let i = 0; i < tile.length; i++) {
    if (tile[i] < lo) lo = tile[i];
    if (tile[i] > hi) hi = tile[i];
  }
  const span = Math.max(1, hi - lo);
  const scale = num(p, spec, 'scale');
  const strength = num(p, spec, 'strength');
  const at = (ix: number, iy: number) => tile[(((iy % size) + size) % size) * size + (((ix % size) + size) % size)];
  return (x, y) => {
    const fx = x / scale - 0.5;
    const fy = y / scale - 0.5;
    const ix = Math.floor(fx), iy = Math.floor(fy);
    const tx = fx - ix, ty = fy - iy;
    const top = at(ix, iy) + (at(ix + 1, iy) - at(ix, iy)) * tx;
    const bottom = at(ix, iy + 1) + (at(ix + 1, iy + 1) - at(ix, iy + 1)) * tx;
    const grey = top + (bottom - top) * ty;
    return ((hi - grey) / span) * strength;
  };
}

// 雜訊／雲霧: fractal gradient noise; one colour over transparency, or a blend of two colours
function noiseRenderer(fill: LiveFillParams, ctx: FillContext): FillRenderer {
  const spec = FILL_PARAM_SPECS.noise;
  const p = fill.params;
  const scale = num(p, spec, 'scale');
  const octaves = Math.round(num(p, spec, 'octaves'));
  const contrast = num(p, spec, 'contrast');
  const balance = num(p, spec, 'balance');
  const bg = str(p, spec, 'color2');
  const [r, g, b] = hexRgb(fill.color);
  const [r2, g2, b2] = bg ? hexRgb(bg) : [0, 0, 0];
  const noise = gradientNoise(fill.seed);
  const fbm = (x: number, y: number) => {
    let sum = 0, amp = 0.5, freq = 1 / scale, norm = 0;
    for (let o = 0; o < octaves; o++) {
      sum += noise(x * freq + o * 17.3, y * freq - o * 9.1) * amp;
      norm += amp;
      amp *= 0.5;
      freq *= 2;
    }
    return sum / norm; // about -0.7..0.7
  };
  // The finest octave is smooth over a few pixels: sample a coarse grid and interpolate
  const finest = scale / 2 ** (octaves - 1);
  const step = Math.max(1, Math.min(16, Math.floor(finest / 6)));
  return (x, y, w, h) => {
    const gw = Math.ceil(w / step) + 1;
    const gh = Math.ceil(h / step) + 1;
    const grid = new Float32Array(gw * gh);
    for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) grid[j * gw + i] = fbm(x + i * step + 0.5, y + j * step + 0.5);
    const out = new Uint8Array(w * h * 4);
    let any = false;
    for (let j = 0; j < h; j++) {
      const gj = Math.floor(j / step);
      const ty = (j - gj * step) / step;
      for (let i = 0; i < w; i++) {
        const gi = Math.floor(i / step);
        const tx = (i - gi * step) / step;
        const a0 = grid[gj * gw + gi] + (grid[gj * gw + gi + 1] - grid[gj * gw + gi]) * tx;
        const a1 = grid[(gj + 1) * gw + gi] + (grid[(gj + 1) * gw + gi + 1] - grid[(gj + 1) * gw + gi]) * tx;
        const n = a0 + (a1 - a0) * ty;
        const v = clamp01((n * 0.9 + balance * 0.5) * contrast + 0.5);
        const o = (j * w + i) * 4;
        if (bg) {
          out[o] = Math.round(r2 + (r - r2) * v);
          out[o + 1] = Math.round(g2 + (g - g2) * v);
          out[o + 2] = Math.round(b2 + (b - b2) * v);
          out[o + 3] = 255;
          any = true;
          continue;
        }
        const a = Math.round(v * 255);
        if (!a) continue;
        any = true;
        out[o] = (r * a + 127) / 255 | 0;
        out[o + 1] = (g * a + 127) / 255 | 0;
        out[o + 2] = (b * a + 127) / 255 | 0;
        out[o + 3] = a;
      }
    }
    return any ? out : null;
  };
}

/** 2D gradient noise (Perlin style) from a seed, about -0.7..0.7 */
export function gradientNoise(seed: number) {
  const rand = mulberry32(seed ^ 0x9e3779b9);
  const perm = new Uint8Array(512);
  const base = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [base[i], base[j]] = [base[j], base[i]];
  }
  for (let i = 0; i < 512; i++) perm[i] = base[i & 255];
  const gx = new Float32Array(256);
  const gy = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const a = rand() * Math.PI * 2;
    gx[i] = Math.cos(a);
    gy[i] = Math.sin(a);
  }
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  return (x: number, y: number) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const X = xi & 255, Y = yi & 255;
    const dot = (h: number, dx: number, dy: number) => gx[h] * dx + gy[h] * dy;
    const h00 = perm[perm[X] + Y], h10 = perm[perm[X + 1] + Y];
    const h01 = perm[perm[X] + Y + 1], h11 = perm[perm[X + 1] + Y + 1];
    const u = fade(xf), v = fade(yf);
    const a = dot(h00, xf, yf) + (dot(h10, xf - 1, yf) - dot(h00, xf, yf)) * u;
    const b = dot(h01, xf, yf - 1) + (dot(h11, xf - 1, yf - 1) - dot(h01, xf, yf - 1)) * u;
    return a + (b - a) * v;
  };
}

/* ───────────────────── 順序 23：漸層與圖樣填充圖層 ───────────────────── */

interface ParsedGradientStop {
  offset: number;
  r: number;
  g: number;
  b: number;
  a: number;
}

function parseFillGradientStops(fill: LiveFillParams): ParsedGradientStop[] {
  const raw = typeof fill.params.stopsJson === 'string' ? fill.params.stopsJson : '';
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length >= 2) {
        const stops: ParsedGradientStop[] = parsed
          .filter((item) => item && typeof item === 'object' && typeof item.color === 'string')
          .map((item) => {
            const [r, g, b] = hexRgb(String(item.color));
            const off = Number(item.offset ?? item.position ?? 0);
            const alpha = Number(item.opacity ?? item.alpha ?? 1);
            return {
              offset: clamp01(Number.isFinite(off) ? off : 0),
              r, g, b,
              a: clamp01(Number.isFinite(alpha) ? alpha : 1),
            };
          })
          .sort((u, v) => u.offset - v.offset);
        if (stops.length >= 2) return stops;
      }
    } catch {
      // Fallback to two-color gradient below
    }
  }
  const c1 = hexRgb(fill.color);
  const c2hex = typeof fill.params.color2 === 'string' && /^#[0-9a-fA-F]{6}$/.test(fill.params.color2)
    ? fill.params.color2
    : '#ffffff';
  const c2 = hexRgb(c2hex);
  return [
    { offset: 0, r: c1[0], g: c1[1], b: c1[2], a: 1 },
    { offset: 1, r: c2[0], g: c2[1], b: c2[2], a: 1 },
  ];
}

function evalGradientStops(stops: readonly ParsedGradientStop[], t: number): [number, number, number, number] {
  const u = clamp01(t);
  if (u <= stops[0].offset) return [stops[0].r, stops[0].g, stops[0].b, stops[0].a];
  const last = stops[stops.length - 1];
  if (u >= last.offset) return [last.r, last.g, last.b, last.a];
  for (let i = 0; i < stops.length - 1; i++) {
    const s0 = stops[i];
    const s1 = stops[i + 1];
    if (u >= s0.offset && u <= s1.offset) {
      const span = Math.max(1e-6, s1.offset - s0.offset);
      const k = (u - s0.offset) / span;
      return [
        s0.r + (s1.r - s0.r) * k,
        s0.g + (s1.g - s0.g) * k,
        s0.b + (s1.b - s0.b) * k,
        s0.a + (s1.a - s0.a) * k,
      ];
    }
  }
  return [last.r, last.g, last.b, last.a];
}

function gradientFillRenderer(fill: LiveFillParams, ctx: FillContext): FillRenderer {
  const spec = FILL_PARAM_SPECS.gradient;
  const p = fill.params;
  const type = str(p, spec, 'type');
  const repeat = str(p, spec, 'repeat');
  const x0 = num(p, spec, 'x0') * ctx.width;
  const y0 = num(p, spec, 'y0') * ctx.height;
  const x1 = num(p, spec, 'x1') * ctx.width;
  const y1 = num(p, spec, 'y1') * ctx.height;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const lenSq = Math.max(1e-4, dx * dx + dy * dy);
  const rad = Math.max(1, Math.hypot(dx, dy));
  const rx = Math.max(1, Math.abs(dx));
  const ry = Math.max(1, Math.abs(dy));
  const stops = parseFillGradientStops(fill);

  const mapRepeat = (t: number): number => {
    if (repeat === 'repeat') return t - Math.floor(t);
    if (repeat === 'reflect') {
      const m = ((t % 2) + 2) % 2;
      return m <= 1 ? m : 2 - m;
    }
    return clamp01(t);
  };

  return (x, y, w, h) => {
    const out = new Uint8Array(w * h * 4);
    let hasInk = false;
    for (let j = 0; j < h; j++) {
      const py = y + j + 0.5;
      for (let i = 0; i < w; i++) {
        const px = x + i + 0.5;
        let t = 0;
        if (type === 'radial') {
          t = Math.hypot(px - x0, py - y0) / rad;
        } else if (type === 'ellipse') {
          t = Math.hypot((px - x0) / rx, (py - y0) / ry);
        } else {
          t = ((px - x0) * dx + (py - y0) * dy) / lenSq;
        }
        const [r, g, b, a] = evalGradientStops(stops, mapRepeat(t));
        const aByte = Math.round(clamp01(a) * 255);
        if (!aByte) continue;
        hasInk = true;
        const o = (j * w + i) * 4;
        // Premultiplied RGBA
        out[o] = Math.min(aByte, Math.round((r * aByte) / 255));
        out[o + 1] = Math.min(aByte, Math.round((g * aByte) / 255));
        out[o + 2] = Math.min(aByte, Math.round((b * aByte) / 255));
        out[o + 3] = aByte;
      }
    }
    return hasInk ? out : null;
  };
}

function patternFillRenderer(fill: LiveFillParams, ctx: FillContext): FillRenderer {
  const spec = FILL_PARAM_SPECS.pattern;
  const p = fill.params;
  const kind = str(p, spec, 'kind');
  const scale = Math.max(0.15, num(p, spec, 'scale'));
  const angleRad = (num(p, spec, 'angle') * Math.PI) / 180;
  const cos = Math.cos(-angleRad);
  const sin = Math.sin(-angleRad);
  const ox = num(p, spec, 'offsetX') * ctx.width;
  const oy = num(p, spec, 'offsetY') * ctx.height;
  const [fgR, fgG, fgB] = hexRgb(fill.color);
  const bgHex = str(p, spec, 'bgColor');
  const hasBg = /^#[0-9a-fA-F]{6}$/.test(bgHex);
  const [bgR, bgG, bgB] = hasBg ? hexRgb(bgHex) : [0, 0, 0];
  const cell = Math.max(4, 32 * scale);
  const custom = kind === 'custom' && ctx.patternTile && ctx.patternTile.width > 0 && ctx.patternTile.height > 0
    ? ctx.patternTile
    : null;

  const sampleBuiltIn = (u: number, v: number): number => {
    const ux = ((u % cell) + cell) % cell / cell;
    const vy = ((v % cell) + cell) % cell / cell;
    switch (kind) {
      case 'stripes':
        return ux < 0.5 ? 1 : 0;
      case 'dots': {
        const d = Math.hypot(ux - 0.5, vy - 0.5);
        return clamp01((0.28 - d) * cell * 0.6 + 0.5);
      }
      case 'grid': {
        const lw = Math.max(0.05, 1.5 / cell);
        return (ux < lw || vy < lw) ? 1 : 0;
      }
      case 'brick': {
        const row = Math.floor(v / cell);
        const shift = (row & 1) ? 0.5 : 0;
        const bx = (((u / cell) + shift) % 1 + 1) % 1;
        const lw = Math.max(0.05, 1.5 / cell);
        return (vy < lw || bx < lw) ? 1 : 0;
      }
      case 'checker':
      default:
        return ((ux < 0.5) !== (vy < 0.5)) ? 1 : 0;
    }
  };

  return (x, y, w, h) => {
    let out: Uint8Array | null = null;
    for (let j = 0; j < h; j++) {
      const py = y + j + 0.5 - oy;
      for (let i = 0; i < w; i++) {
        const px = x + i + 0.5 - ox;
        const u = px * cos - py * sin;
        const v = px * sin + py * cos;
        if (custom) {
          const cw = custom.width;
          const ch = custom.height;
          const tx = (((u / scale) % cw) + cw) % cw;
          const ty = (((v / scale) % ch) + ch) % ch;
          const x0 = Math.floor(tx) % cw;
          const y0 = Math.floor(ty) % ch;
          const x1 = (x0 + 1) % cw;
          const y1 = (y0 + 1) % ch;
          const fx = tx - Math.floor(tx);
          const fy = ty - Math.floor(ty);
          const d = custom.data;
          const i00 = (y0 * cw + x0) * 4, i10 = (y0 * cw + x1) * 4;
          const i01 = (y1 * cw + x0) * 4, i11 = (y1 * cw + x1) * 4;
          const bilerp = (c: number) =>
            (d[i00 + c] * (1 - fx) + d[i10 + c] * fx) * (1 - fy) +
            (d[i01 + c] * (1 - fx) + d[i11 + c] * fx) * fy;
          const sa = Math.round(clamp01(bilerp(3) / 255) * 255);
          if (!sa && !hasBg) continue;
          out ??= new Uint8Array(w * h * 4);
          const o = (j * w + i) * 4;
          if (hasBg) {
            const k = sa / 255;
            out[o] = Math.round(bilerp(0) * k + bgR * (1 - k));
            out[o + 1] = Math.round(bilerp(1) * k + bgG * (1 - k));
            out[o + 2] = Math.round(bilerp(2) * k + bgB * (1 - k));
            out[o + 3] = 255;
          } else {
            out[o] = Math.min(sa, Math.round((bilerp(0) * sa) / 255));
            out[o + 1] = Math.min(sa, Math.round((bilerp(1) * sa) / 255));
            out[o + 2] = Math.min(sa, Math.round((bilerp(2) * sa) / 255));
            out[o + 3] = sa;
          }
          continue;
        }
        const cov = sampleBuiltIn(u, v);
        if (cov <= 0 && !hasBg) continue;
        out ??= new Uint8Array(w * h * 4);
        const o = (j * w + i) * 4;
        if (hasBg) {
          out[o] = Math.round(fgR * cov + bgR * (1 - cov));
          out[o + 1] = Math.round(fgG * cov + bgG * (1 - cov));
          out[o + 2] = Math.round(fgB * cov + bgB * (1 - cov));
          out[o + 3] = 255;
        } else {
          const a = Math.round(clamp01(cov) * 255);
          if (!a) continue;
          out[o] = Math.min(a, Math.round((fgR * a) / 255));
          out[o + 1] = Math.min(a, Math.round((fgG * a) / 255));
          out[o + 2] = Math.min(a, Math.round((fgB * a) / 255));
          out[o + 3] = a;
        }
      }
    }
    return out;
  };
}

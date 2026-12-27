/**
 * High-contrast procedural HDRI environment reflection & metallic foil micro-facet engine.
 *
 * Powers both:
 * 1) the foil style of a layer (layer-effects.ts), whose reflections lie on the canvas like real
 *    hot-stamped foil on card stock.
 * 2) 3D surface painting bump/roughness micro-crinkle facets & high-contrast studio env maps.
 */

export type FoilEnvPresetId =
  | 'studio_window'
  | 'warm_gallery'
  | 'moonlit_prism'
  | 'dramatic_ring';

export const FOIL_ENV_PRESETS: readonly FoilEnvPresetId[] = [
  'studio_window',
  'warm_gallery',
  'moonlit_prism',
  'dramatic_ring',
] as const;

export interface FoilRenderParams {
  /** Base tint color in #rrggbb */
  baseHex: string;
  /** 0..1 metallic reflectance */
  metallic: number;
  /** 0..1 surface smoothness (1 = mirror crisp contrast, 0 = satin diffused) */
  smoothness: number;
  /** 0..1 foil crinkle / micro-facet relief height */
  bump: number;
  /** 0..1 granular sparkle micro-facets along specular transition edges */
  foilGrain: number;
  /** Environment preset to reflect */
  envPreset: FoilEnvPresetId;
  /** Light azimuth in degrees (-180..180) */
  lightAngleDeg: number;
  /** Card / light tilt pitch (-1..1), sweeps the bright window band across the canvas */
  lightTilt: number;
  /** 彩光: rainbow (holographic) reflections, 0..1 */
  iridescence?: number;
  iridescenceBlur?: number;
  /** 反光密度: how many light bands cross the canvas (1 = one wide sweep) */
  bands?: number;
}

export const NOISE_SIZE = 512;
const NOISE_MASK = NOISE_SIZE - 1;
export const ENV_W = 256;
export const ENV_H = 128;

interface FoilNoiseField {
  /** Seamless multi-octave crinkle height in [-1, 1] */
  height: Float32Array;
  /** Normal X slope from height gradient */
  nx: Float32Array;
  /** Normal Y slope from height gradient */
  ny: Float32Array;
  /** High-frequency metallic micro-facet sparkle shift in [-1, 1] */
  sparkle: Float32Array;
}

let cachedNoise: FoilNoiseField | null = null;
const cachedEnvMaps = new Map<FoilEnvPresetId, Float32Array>();

function hash2i(ix: number, iy: number, seed: number): number {
  let n = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed, 1442695041);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function tileableValueNoise(x: number, y: number, period: number, seed: number): number {
  const px = ((x % period) + period) % period;
  const py = ((y % period) + period) % period;
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const x1 = (x0 + 1) % period;
  const y1 = (y0 + 1) % period;
  const tx = px - x0;
  const ty = py - y0;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const v00 = hash2i(x0, y0, seed);
  const v10 = hash2i(x1, y0, seed);
  const v01 = hash2i(x0, y1, seed);
  const v11 = hash2i(x1, y1, seed);
  const a = v00 + (v10 - v00) * sx;
  const b = v01 + (v11 - v01) * sx;
  return a + (b - a) * sy;
}

/** Seamless gradient noise (-1..1): no grid lines showing through, unlike value noise */
function tileableGradientNoise(x: number, y: number, period: number, seed: number): number {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const corner = (ix: number, iy: number, dx: number, dy: number) => {
    const angle = hash2i(((ix % period) + period) % period, ((iy % period) + period) % period, seed) * 6.2831853;
    return Math.cos(angle) * dx + Math.sin(angle) * dy;
  };
  const sx = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const sy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const a = corner(x0, y0, fx, fy) * (1 - sx) + corner(x0 + 1, y0, fx - 1, fy) * sx;
  const b = corner(x0, y0 + 1, fx, fy - 1) * (1 - sx) + corner(x0 + 1, y0 + 1, fx - 1, fy - 1) * sx;
  return (a * (1 - sy) + b * sy) * 1.5;
}

export function getFoilNoiseField(): FoilNoiseField {
  if (cachedNoise) return cachedNoise;
  const len = NOISE_SIZE * NOISE_SIZE;
  const height = new Float32Array(len);
  const nx = new Float32Array(len);
  const ny = new Float32Array(len);
  const sparkle = new Float32Array(len);

  for (let y = 0; y < NOISE_SIZE; y++) {
    for (let x = 0; x < NOISE_SIZE; x++) {
      const idx = y * NOISE_SIZE + x;
      // Crinkled leaf: soft dents, sharp creases where two dents meet, and a fine leathery tooth
      const at = (cells: number, seed: number, dx = 0, dy = 0) =>
        tileableGradientNoise((x / NOISE_SIZE) * cells + dx, (y / NOISE_SIZE) * cells + dy, cells, seed);
      const warpX = at(14, 5) * 0.8 + at(37, 15) * 0.35;
      const warpY = at(14, 71) * 0.8 + at(37, 43) * 0.35;
      const ridge = (cells: number, seed: number) => 1 - Math.min(1, Math.abs(at(cells, seed, warpX, warpY)) * 1.7);
      const h = at(9, 11) * 0.3 + ridge(23, 37) * 0.32 + ridge(53, 97) * 0.17 + at(97, 23, warpX, warpY) * 0.07;
      height[idx] = h * 2 - 0.5;

      // Fine flecks, a few pixels wide so they stay soft
      sparkle[idx] = at(167, 173) * 0.7 + at(83, 251) * 0.5;
    }
  }

  for (let y = 0; y < NOISE_SIZE; y++) {
    const ym = (y - 1) & NOISE_MASK;
    const yp = (y + 1) & NOISE_MASK;
    for (let x = 0; x < NOISE_SIZE; x++) {
      const xm = (x - 1) & NOISE_MASK;
      const xp = (x + 1) & NOISE_MASK;
      const idx = y * NOISE_SIZE + x;
      const dx = height[y * NOISE_SIZE + xp] - height[y * NOISE_SIZE + xm];
      const dy = height[yp * NOISE_SIZE + x] - height[ym * NOISE_SIZE + x];
      nx[idx] = dx * 5;
      ny[idx] = dy * 5;
    }
  }

  cachedNoise = { height, nx, ny, sparkle };
  return cachedNoise;
}

/**
 * Sample deterministic seamless foil micro-facet values at integer pixel coordinates.
 * Shared by 2D foil brush shading and 3D surface painting bump/roughness maps.
 */
export function sampleFoilMicroFacet(x: number, y: number): {
  height: number;
  nx: number;
  ny: number;
  sparkle: number;
} {
  const field = getFoilNoiseField();
  const ix = Math.floor(x) & NOISE_MASK;
  const iy = Math.floor(y) & NOISE_MASK;
  const idx = iy * NOISE_SIZE + ix;
  return {
    height: field.height[idx],
    nx: field.nx[idx],
    ny: field.ny[idx],
    sparkle: field.sparkle[idx],
  };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  if (e1 <= e0) return x < e0 ? 0 : 1;
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/**
 * Build a high-dynamic-range procedural studio environment table (RGB float32, values can exceed 1.0
 * up to ~2.8 inside studio softbox windows to reproduce authentic hot-stamped foil blow-out highlights).
 */
export function getFoilEnvMap(preset: FoilEnvPresetId): Float32Array {
  const existing = cachedEnvMaps.get(preset);
  if (existing) return existing;

  const data = new Float32Array(ENV_W * ENV_H * 3);
  for (let y = 0; y < ENV_H; y++) {
    const v = y / (ENV_H - 1); // 0 = top, 1 = bottom
    for (let x = 0; x < ENV_W; x++) {
      const u = x / ENV_W; // 0..1 azimuth wrap
      let r = 0.04;
      let g = 0.038;
      let b = 0.034;

      if (preset === 'studio_window') {
        // Ultra-dark studio room backdrop so unlit foil reads as rich deep dark-bronze/black
        const roomGrad = 0.014 + 0.032 * (1 - Math.abs(v - 0.45) * 1.4);
        r = roomGrad * 1.08;
        g = roomGrad * 0.96;
        b = roomGrad * 0.82;

        // Primary diagonal HDR skylight / studio window band (creates crisp dark->sparkle->blazing champagne transition)
        const diag = ((u + v * 0.42) % 1 + 1) % 1;
        const winCore = 0.55 * smoothstep(0.27, 0.43, diag) * (1 - smoothstep(0.44, 0.6, diag))
          + 0.45 * smoothstep(0.33, 0.39, diag) * (1 - smoothstep(0.48, 0.54, diag));
        const winVert = smoothstep(0.08, 0.16, v) * (1 - smoothstep(0.76, 0.88, v));
        // Subtle window mullion bar inside the bright band for photographic realism
        const mullion = 1 - 0.32 * Math.exp(-Math.pow((diag - 0.44) / 0.014, 2));
        const primary = winCore * winVert * mullion;
        r += primary * 2.55;
        g += primary * 2.42;
        b += primary * 2.02;

        // The half-lit wall beside the window: foil is dark on one side of the glare, mid-toned on the other
        const wall = smoothstep(0.5, 0.62, diag) * (1 - smoothstep(0.7, 0.86, diag));
        r += wall * 0.3;
        g += wall * 0.285;
        b += wall * 0.26;

        // Secondary subtle rim bounce strip on the opposite side
        const rimBand = smoothstep(0.66, 0.82, diag) * (1 - smoothstep(0.83, 0.97, diag)) * (1 - Math.abs(v - 0.52) * 1.5);
        const rim = Math.max(0, rimBand);
        r += rim * 0.6;
        g += rim * 0.56;
        b += rim * 0.49;

        // Tiny crisp ceiling accent pin-light
        const pinD = Math.hypot((u - 0.16) * 2.4, (v - 0.24) * 2.0);
        const pin = Math.exp(-pinD * pinD * 18) * 1.45;
        r += pin * 1.05;
        g += pin * 1.0;
        b += pin * 0.92;
      } else if (preset === 'warm_gallery') {
        r = 0.055;
        g = 0.036;
        b = 0.024;
        const d1 = Math.abs(((u - 0.34 + 1.5) % 1) - 0.5);
        const spot1 = smoothstep(0.11, 0.04, d1) * smoothstep(0.1, 0.25, v) * (1 - smoothstep(0.7, 0.9, v));
        const d2 = Math.abs(((u - 0.72 + 1.5) % 1) - 0.5);
        const spot2 = smoothstep(0.08, 0.025, d2) * smoothstep(0.15, 0.3, v) * (1 - smoothstep(0.65, 0.85, v));
        r += spot1 * 2.6 + spot2 * 1.5;
        g += spot1 * 2.15 + spot2 * 1.1;
        b += spot1 * 1.35 + spot2 * 0.65;
      } else if (preset === 'moonlit_prism') {
        r = 0.026;
        g = 0.034;
        b = 0.062;
        const diag = ((u - v * 0.35) % 1 + 1) % 1;
        const beam = smoothstep(0.36, 0.41, diag) * (1 - smoothstep(0.52, 0.58, diag));
        const prismEdge = smoothstep(0.31, 0.38, diag) * (1 - smoothstep(0.56, 0.63, diag)) * (1 - beam);
        r += beam * 2.25 + prismEdge * 0.95;
        g += beam * 2.38 + prismEdge * 0.55;
        b += beam * 2.6 + prismEdge * 1.35;
      } else {
        // dramatic_ring: crisp studio ring-light reflection with pitch-dark center & surround
        const dx = ((u - 0.5 + 1.5) % 1) - 0.5;
        const dy = (v - 0.48) * 0.75;
        const rad = Math.hypot(dx * 2.1, dy * 2.1);
        const ring = Math.exp(-Math.pow((rad - 0.34) / 0.065, 2));
        const soft = Math.exp(-Math.pow((rad - 0.34) / 0.18, 2)) * 0.35;
        r = 0.025 + ring * 2.45 + soft * 0.8;
        g = 0.024 + ring * 2.38 + soft * 0.76;
        b = 0.026 + ring * 2.22 + soft * 0.7;
      }

      const idx = (y * ENV_W + x) * 3;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
    }
  }

  cachedEnvMaps.set(preset, data);
  return data;
}

function parseHexRgb01(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  if (clean.length === 6) {
    const n = parseInt(clean, 16);
    if (Number.isFinite(n)) {
      return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
    }
  }
  return [0.96, 0.77, 0.26];
}

export function sampleFoilEnv(env: Float32Array, u: number, v: number): [number, number, number] {
  const wu = ((u % 1) + 1) % 1;
  const wv = clamp01(v);
  const fx = wu * ENV_W;
  const fy = wv * (ENV_H - 1);
  const x0 = Math.floor(fx) % ENV_W;
  const x1 = (x0 + 1) % ENV_W;
  const y0 = Math.floor(fy);
  const y1 = Math.min(ENV_H - 1, y0 + 1);
  const tx = fx - Math.floor(fx);
  const ty = fy - y0;

  const i00 = (y0 * ENV_W + x0) * 3;
  const i10 = (y0 * ENV_W + x1) * 3;
  const i01 = (y1 * ENV_W + x0) * 3;
  const i11 = (y1 * ENV_W + x1) * 3;

  const w00 = (1 - tx) * (1 - ty);
  const w10 = tx * (1 - ty);
  const w01 = (1 - tx) * ty;
  const w11 = tx * ty;

  return [
    env[i00] * w00 + env[i10] * w10 + env[i01] * w01 + env[i11] * w11,
    env[i00 + 1] * w00 + env[i10 + 1] * w10 + env[i01 + 1] * w01 + env[i11 + 1] * w11,
    env[i00 + 2] * w00 + env[i10 + 2] * w10 + env[i01 + 2] * w01 + env[i11 + 2] * w11,
  ];
}

export const FOIL_DEFAULT_BANDS = 1.6;
/** How far the roughest foil spreads a reflection, in environment units */
export const FOIL_BLUR = 0.16;

/** Everything the shading needs per stroke, worked out once. The shader of layer styles takes the same numbers. */
export interface FoilShading {
  /** Reflected tint and diffuse colour, linear light */
  base: [number, number, number];
  metallic: number;
  /** White gloss over dark foil: black leaf still mirrors the light */
  coat: number;
  baseLum: number;
  iridescence: number;
  iridescenceBlur: number;
  roughness: number;
  /** Canvas pixels → light frame: x' = (x·cos − y·sin)·scale … */
  cos: number;
  sin: number;
  scale: number;
  centerX: number;
  centerY: number;
  tiltU: number;
  tiltV: number;
  /** How far creases / flecks bend the reflection */
  crease: number;
  dent: number;
  fleck: number;
  /** Reflection blur, in environment units */
  blur: number;
  /** 0..1 fine frosted grain of rough leaf */
  frost: number;
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c: number) => clamp01(c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
const toSrgbByte = (c: number) => Math.round(toSrgb(c) * 255);

/** How frosted leaf of this roughness looks (foilMaterial3d.ts has the same curve) */
function foilFrost(roughness: number): number {
  const t = clamp01((roughness - 0.12) / 0.73);
  return t * t * (3 - 2 * t);
}

/** Places a blurred reflection is read at, besides its middle */
export const FOIL_TAPS = [[1, 0], [-1, 0], [0.5, 0.7], [-0.5, -0.7], [0.5, -0.7], [-0.5, 0.7], [0.45, 0], [-0.45, 0]] as const;

export function foilShading(canvasWidth: number, canvasHeight: number, params: FoilRenderParams): FoilShading {
  const base = parseHexRgb01(params.baseHex).map(toLinear) as [number, number, number];
  const metallic = clamp01(params.metallic);
  const smoothness = clamp01(params.smoothness);
  // Rough leaf: its creases soften and a fine grain takes over
  const frost = foilFrost(1 - smoothness) * metallic;
  const bump = clamp01(params.bump) * (1 - 0.8 * frost);
  const baseLum = base[0] * 0.2126 + base[1] * 0.7152 + base[2] * 0.0722;
  const az = (params.lightAngleDeg * Math.PI) / 180;
  const bands = Math.max(0.5, Math.min(8, params.bands ?? FOIL_DEFAULT_BANDS));
  return {
    base, metallic, baseLum,
    coat: 0.015 + 0.095 * (1 - baseLum) ** 6,
    iridescence: clamp01(params.iridescence ?? (params.envPreset === 'moonlit_prism' ? 0.25 : 0)),
    iridescenceBlur: clamp01(params.iridescenceBlur ?? 0),
    roughness: 1 - smoothness,
    cos: Math.cos(az), sin: Math.sin(az),
    scale: (2 * bands) / Math.max(1, canvasWidth, canvasHeight),
    centerX: canvasWidth / 2, centerY: canvasHeight / 2,
    tiltU: 0.44 + params.lightTilt * 0.5,
    tiltV: 0.48 - params.lightTilt * 0.14,
    crease: 0.075 * bump,
    dent: 0.16 * bump,
    fleck: 0.03 * clamp01(params.foilGrain),
    blur: (1 - smoothness) * FOIL_BLUR,
    frost,
  };
}

/** The crinkle field between its texels: broad dents need smooth values or they turn into steps */
function fieldBilinear(values: Float32Array, x: number, y: number): number {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const row0 = (y0 & NOISE_MASK) * NOISE_SIZE, row1 = ((y0 + 1) & NOISE_MASK) * NOISE_SIZE;
  const c0 = x0 & NOISE_MASK, c1 = (x0 + 1) & NOISE_MASK;
  const a = values[row0 + c0] + (values[row0 + c1] - values[row0 + c0]) * fx;
  const b = values[row1 + c0] + (values[row1 + c1] - values[row1 + c0]) * fx;
  return a + (b - a) * fy;
}

/** Keeps the up-down coordinate on the lit part of the room by folding it back at the ends */
const foldV = (v: number) => {
  const t = (((v - 0.2) / 0.5) % 2 + 2) % 2;
  return 0.2 + 0.5 * (t > 1 ? 2 - t : t);
};

/** Broad dents are the same field, this many times larger */
export const FOIL_DENT_SCALE = 5.3;

/** The foil's colour at a canvas position. The shader of layer styles (layerFoilShader.ts) holds the same steps: change both. */
export function sampleFoilReflectionRgb(
  cx: number, cy: number, canvasWidth: number, canvasHeight: number, params: FoilRenderParams,
): [number, number, number] {
  return shadeFoil(cx, cy, foilShading(canvasWidth, canvasHeight, params), getFoilEnvMap(params.envPreset), getFoilNoiseField());
}

function shadeFoil(cx: number, cy: number, s: FoilShading, env: Float32Array, field: FoilNoiseField): [number, number, number] {
  const nx = fieldBilinear(field.nx, cx, cy) * s.crease + fieldBilinear(field.nx, cx / FOIL_DENT_SCALE, cy / FOIL_DENT_SCALE) * s.dent;
  const ny = fieldBilinear(field.ny, cx, cy) * s.crease + fieldBilinear(field.ny, cx / FOIL_DENT_SCALE, cy / FOIL_DENT_SCALE) * s.dent;
  const fleck = fieldBilinear(field.sparkle, cx, cy) * s.fleck;
  const grainX = s.frost ? fieldBilinear(field.sparkle, cx + 189, cy + 71) * s.frost : 0;
  const grainY = s.frost ? fieldBilinear(field.sparkle, cx * 0.8 + cy * 0.6, cy * 0.8 - cx * 0.6) * s.frost : 0;
  const lit = foilLight(cx, cy, s, env, nx, ny, fleck, grainX, grainY, 1);
  return [toSrgbByte(lit[0]), toSrgbByte(lit[1]), toSrgbByte(lit[2])];
}

/** The light a spot of foil gives back, 0 to 1 and linear, from how its surface leans there */
function foilLight(
  cx: number, cy: number, s: FoilShading, env: Float32Array, nx: number, ny: number, fleck: number, grainX: number, grainY: number, facing: number,
): [number, number, number] {
  const px = (cx - s.centerX) * s.scale;
  const py = (cy - s.centerY) * s.scale;
  const rx = px * s.cos - py * s.sin;
  const ry = px * s.sin + py * s.cos;
  const u = s.tiltU + rx * 0.3 + nx + fleck + grainX * 0.035;
  const v = s.tiltV + ry * 0.12 + ny + grainY * 0.035;

  let [er, eg, eb] = sampleFoilEnv(env, u, foldV(v));
  if (s.blur > 0.004) {
    for (const [du, dv] of FOIL_TAPS) {
      const [r, g, b] = sampleFoilEnv(env, u + du * s.blur, foldV(v + dv * s.blur));
      er += r; eg += g; eb += b;
    }
    const share = 1 / (FOIL_TAPS.length + 1);
    er *= share; eg *= share; eb *= share;
  }
  const glint = (1 + (grainX + grainY) * 0.3) * facing;
  er *= glint; eg *= glint; eb *= glint;
  const lum = er * 0.2126 + eg * 0.7152 + eb * 0.0722;
  const diffuse = (1 - s.metallic) * (0.45 + lum * 0.4);
  // Where the light is strongest the leaf glows past its own colour
  const glow = Math.max(0, lum - 1.2) * 0.16;
  const depth = 0.55 + 0.45 * Math.min(1, lum);
  let mixAmt = 0, phase = 0, iriBlur = 0;
  if (s.iridescence > 0) {
    iriBlur = clamp01(s.iridescenceBlur + s.roughness * 0.35);
    const litLow = 0.26 + (0.14 - 0.26) * iriBlur;
    const litHigh = 1.02 + (1.55 - 1.02) * iriBlur;
    const t = clamp01((lum - litLow) / (litHigh - litLow));
    const litMask = t * t * (3 - 2 * t);
    mixAmt = Math.min(0.92, s.iridescence * litMask * 0.92);
    const phaseScale = 1 + (0.36 - 1) * iriBlur;
    const creaseScale = 1 + (0.18 - 1) * iriBlur;
    phase = (rx * 1.35 + ry * 0.6 + lum * 0.22) * phaseScale + (nx + ny) * 1.6 * creaseScale;
  }
  const baseGain = 0.38 + 0.62 * s.baseLum;
  // The gloss is a white lacquer, not the room's colour
  const gloss = lum * s.coat;
  const channel = (e: number, base: number, offset: number) => {
    // Shadows sink deeper into the foil's own colour, the way leaf does
    const metal = e * (base * (base + (1 - base) * depth) * s.metallic) + gloss + base * diffuse + glow;
    if (mixAmt === 0) return metal;
    const rawHue = 0.5 + 0.5 * Math.cos((phase + offset) * 6.2831853);
    const hue = rawHue + (0.5 - rawHue) * (0.52 * iriBlur);
    const foilTint = baseGain + (Math.max(base, 0.18) - baseGain) * 0.32;
    const eFilm = e / (1.0 + 0.42 * lum);
    const film = eFilm * (0.05 + hue * 1.45) * foilTint + metal * 0.12 + glow * (0.4 + hue * 0.7);
    return metal + (film - metal) * mixAmt;
  };
  return [toneFoil(channel(er, s.base[0], 0)), toneFoil(channel(eg, s.base[1], 0.667)), toneFoil(channel(eb, s.base[2], 0.333))];
}

/** Rolls highlights off gently so they keep the foil's hue */
function toneFoil(x: number): number {
  return (x * (1 + x / 4.5)) / (1 + x * 0.72);
}

/** Foil for a canvas-aligned block of pixels (RGBA); it draws swatches. */
export function renderFoilPatchRgba(
  bx: number, by: number, bw: number, bh: number, canvasWidth: number, canvasHeight: number, params: FoilRenderParams,
): Uint8Array {
  const out = new Uint8Array(bw * bh * 4);
  const shading = foilShading(canvasWidth, canvasHeight, params);
  const env = getFoilEnvMap(params.envPreset);
  const field = getFoilNoiseField();
  let ptr = 0;
  for (let row = 0; row < bh; row++) {
    for (let col = 0; col < bw; col++) {
      const [r, g, b] = shadeFoil(bx + col + 0.5, by + row + 0.5, shading, env, field);
      out[ptr] = r;
      out[ptr + 1] = g;
      out[ptr + 2] = b;
      out[ptr + 3] = 255;
      ptr += 4;
    }
  }
  return out;
}

/* ---------- Foil as a layer style ---------- */

export type LayerFoilRelief = 'flat' | 'up' | 'down';
export interface LayerFoilEffect {
  enabled: boolean;
  opacity: number;
  color: string;
  /** The foil takes the colours painted on the layer instead of `color` */
  ownColor: boolean;
  metallic: number;
  /** 0: a mirror, 1: frosted leaf */
  roughness: number;
  /** How crinkled the leaf is, and how strongly its flecks sparkle */
  crinkle: number;
  grain: number;
  /** How large crinkles and flecks are; at 1 they fit a picture of 2048 pixels */
  texture: number;
  iridescence: number;
  iridescenceBlur?: number;
  /** How many light bands cross the canvas */
  bands: number;
  env: FoilEnvPresetId;
  /** Where the light comes from, in degrees counter-clockwise from the right (90: above) */
  angle: number;
  /** Moves the bright band across the canvas, -1 to 1; -1, 0 and 1 look the same */
  tilt: number;
  relief: LayerFoilRelief;
  reliefSize: number;
  reliefDepth: number;
}

export const DEFAULT_LAYER_FOIL_EFFECT: LayerFoilEffect = {
  enabled: false, opacity: 1, color: '#F5C542', ownColor: false, metallic: 0.97, roughness: 0.12, crinkle: 0.3, grain: 0.5, texture: 1,
  iridescence: 0, iridescenceBlur: 0, bands: FOIL_DEFAULT_BANDS, env: 'studio_window', angle: 135, tilt: 0, relief: 'flat', reliefSize: 8, reliefDepth: 1,
};

/** How far the edge of a raised or sunken foil is rounded off */
export const layerFoilSoften = (foil: Pick<LayerFoilEffect, 'reliefSize'>): number => foil.reliefSize * 0.35;

/** Card turned by the viewer: `x` to the right and `y` up, -1 to 1. The band runs along the light, and turns when the card leans across it */
export function turnedFoilLight(foil: Pick<LayerFoilEffect, 'angle' | 'tilt'>, x: number, y: number): { angle: number; tilt: number } {
  const turn = ((foil.angle - 135) * Math.PI) / 180, along = x * Math.cos(turn) + y * Math.sin(turn), across = y * Math.cos(turn) - x * Math.sin(turn);
  const wrap = (v: number, half: number) => ((((v + half) % (2 * half)) + 2 * half) % (2 * half)) - half;
  return { angle: Math.round(wrap(foil.angle + across * 40, 180) * 10) / 10, tilt: Math.round(wrap(foil.tilt + along * 0.5, 1) * 1000) / 1000 };
}

export interface LayerFoilShading extends FoilShading {
  /** Canvas pixels per pixel of the crinkle field */
  texel: number;
  /** Towards the light on the canvas (y down), times how strongly the relief shows */
  lightX: number;
  lightY: number;
}

export function layerFoilShading(foil: LayerFoilEffect, canvasWidth: number, canvasHeight: number): LayerFoilShading {
  const s = foilShading(canvasWidth, canvasHeight, {
    baseHex: foil.color, metallic: foil.metallic, smoothness: 1 - foil.roughness, bump: foil.crinkle, foilGrain: foil.grain, iridescence: foil.iridescence,
    iridescenceBlur: foil.iridescenceBlur,
    bands: foil.bands, envPreset: foil.env, lightAngleDeg: foil.angle - 167, lightTilt: 0,
  });
  const turn = (foil.angle * Math.PI) / 180, steep = foil.relief === 'flat' ? 0 : (foil.relief === 'up' ? 1 : -1) * foil.reliefDepth * (foil.reliefSize / 2);
  return {
    ...s, tiltU: s.tiltU + foil.tilt, texel: (Math.max(1, canvasWidth, canvasHeight) / 2048) * foil.texture,
    lightX: Math.cos(turn) * steep, lightY: -Math.sin(turn) * steep,
  };
}

/** The crinkle field at half, a quarter … of its size, for pictures where a texel is smaller than a pixel */
const smallerFields: FoilNoiseField[] = [];
function fieldLevel(level: number): { field: FoilNoiseField; size: number } {
  if (level <= 0) return { field: getFoilNoiseField(), size: NOISE_SIZE };
  const size = NOISE_SIZE >> level;
  if (!smallerFields[level]) {
    const { field: from, size: wide } = fieldLevel(level - 1);
    const halve = (values: Float32Array) => {
      const out = new Float32Array(size * size);
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const i = y * 2 * wide + x * 2;
        out[y * size + x] = (values[i] + values[i + 1] + values[i + wide] + values[i + wide + 1]) / 4;
      }
      return out;
    };
    smallerFields[level] = { height: from.height, nx: halve(from.nx), ny: halve(from.ny), sparkle: halve(from.sparkle) };
  }
  return { field: smallerFields[level], size };
}
/** The field at a place given in its own full-size pixels */
function levelBilinear(values: Float32Array, size: number, x: number, y: number): number {
  const at = size / NOISE_SIZE, px = x * at - 0.5, py = y * at - 0.5, mask = size - 1;
  const x0 = Math.floor(px), y0 = Math.floor(py), fx = px - x0, fy = py - y0;
  const row0 = (y0 & mask) * size, row1 = ((y0 + 1) & mask) * size, c0 = x0 & mask, c1 = (x0 + 1) & mask;
  const a = values[row0 + c0] + (values[row0 + c1] - values[row0 + c0]) * fx, b = values[row1 + c0] + (values[row1 + c1] - values[row1 + c0]) * fx;
  return a + (b - a) * fy;
}
/** Which halving of the field to read when a pixel covers this many of its texels */
const levelFor = (texels: number) => Math.max(0, Math.min(6, Math.round(Math.log2(Math.max(1, texels)))));

/**
 * How the leaning side of a relief changes the light: which part of the room it mirrors, how directly it
 * faces the light, and the light it always shows. More bend than this puts dark parts of the room on the
 * lit side, and raised looks like pressed.
 */
export const FOIL_RELIEF = { bend: 0.05, facing: 0.85, edge: 0.4 } as const;

/**
 * Colours a layer's pixels (0 to 1, as shown on screen) as foil. `slopeX`, `slopeY`: how much higher the
 * relief is one pixel further on than one pixel before.
 */
export function layerFoilSampler(foil: LayerFoilEffect, canvasWidth: number, canvasHeight: number) {
  const s = layerFoilShading(foil, canvasWidth, canvasHeight), env = getFoilEnvMap(foil.env);
  const fine = fieldLevel(levelFor(1 / s.texel)), broad = fieldLevel(levelFor(1 / (s.texel * FOIL_DENT_SCALE)));
  const own: FoilShading = { ...s, base: [0, 0, 0] };
  return (cx: number, cy: number, slopeX: number, slopeY: number, color: [number, number, number]): void => {
    const x = cx / s.texel, y = cy / s.texel, { field: f, size } = fine;
    let nx = levelBilinear(f.nx, size, x, y) * s.crease + levelBilinear(broad.field.nx, broad.size, x / FOIL_DENT_SCALE, y / FOIL_DENT_SCALE) * s.dent;
    const ny = levelBilinear(f.ny, size, x, y) * s.crease + levelBilinear(broad.field.ny, broad.size, x / FOIL_DENT_SCALE, y / FOIL_DENT_SCALE) * s.dent;
    const fleck = levelBilinear(f.sparkle, size, x, y) * s.fleck;
    const grainX = s.frost ? levelBilinear(f.sparkle, size, x + 189, y + 71) * s.frost : 0;
    const grainY = s.frost ? levelBilinear(f.sparkle, size, x * 0.8 + y * 0.6, y * 0.8 - x * 0.6) * s.frost : 0;
    const lean = Math.max(-1, Math.min(1, -(slopeX * s.lightX + slopeY * s.lightY)));
    nx += lean * FOIL_RELIEF.bend;
    let shading: FoilShading = s;
    if (foil.ownColor) {
      for (let c = 0; c < 3; c++) own.base[c] = toLinear(color[c]);
      own.baseLum = own.base[0] * 0.2126 + own.base[1] * 0.7152 + own.base[2] * 0.0722;
      own.coat = 0.015 + 0.095 * (1 - own.baseLum) ** 6;
      shading = own;
    }
    const light = foilLight(cx, cy, shading, env, nx, ny, fleck, grainX, grainY, 1 + lean * FOIL_RELIEF.facing);
    // A slope towards the light always shows, also where the room is dark
    const edge = Math.max(0, lean) * FOIL_RELIEF.edge;
    for (let c = 0; c < 3; c++) color[c] += (toSrgb(light[c] + edge * (0.35 + 0.65 * shading.base[c])) - color[c]) * foil.opacity;
  };
}

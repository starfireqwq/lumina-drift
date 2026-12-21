/**
 * High-contrast procedural HDRI environment reflection & metallic foil micro-facet engine.
 *
 * Powers both:
 * 1) 2D metallic / hot-stamping foil brush strokes (real-time canvas-space reflections so
 *    strokes catch dramatic dark-bronze shadow, granular foil transition sparkles, and
 *    over-exposed champagne-white specular bands just like real hot-stamped foil on card stock).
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
  /** Optional rainbow / holographic iridescence intensity (0..1) */
  iridescence?: number;
}

const NOISE_SIZE = 256;
const NOISE_MASK = NOISE_SIZE - 1;
const ENV_W = 256;
const ENV_H = 128;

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

function getFoilNoiseField(): FoilNoiseField {
  if (cachedNoise) return cachedNoise;
  const len = NOISE_SIZE * NOISE_SIZE;
  const height = new Float32Array(len);
  const nx = new Float32Array(len);
  const ny = new Float32Array(len);
  const sparkle = new Float32Array(len);

  for (let y = 0; y < NOISE_SIZE; y++) {
    for (let x = 0; x < NOISE_SIZE; x++) {
      const idx = y * NOISE_SIZE + x;
      // 3-octave seamless foil crinkle: broad card warps + hammered micro-facets + fine paper tooth
      const n1 = tileableValueNoise((x / NOISE_SIZE) * 8, (y / NOISE_SIZE) * 8, 8, 11);
      const n2 = tileableValueNoise((x / NOISE_SIZE) * 24, (y / NOISE_SIZE) * 24, 24, 37);
      const n3 = tileableValueNoise((x / NOISE_SIZE) * 64, (y / NOISE_SIZE) * 64, 64, 97);
      const h = (n1 * 0.45 + n2 * 0.35 + n3 * 0.2) * 2 - 1;
      height[idx] = h;

      // Sharp glittery micro-grain with non-linear clusters so specular edges sparkle like real hot foil
      const g1 = tileableValueNoise((x / NOISE_SIZE) * 96, (y / NOISE_SIZE) * 96, 96, 173);
      const g2 = hash2i(x, y, 251);
      const raw = (g1 * 0.58 + g2 * 0.42) * 2 - 1;
      sparkle[idx] = Math.sign(raw) * Math.pow(Math.abs(raw), 0.72);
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
      nx[idx] = dx * 2.1;
      ny[idx] = dy * 2.1;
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
        const roomGrad = 0.032 + 0.055 * (1 - Math.abs(v - 0.45) * 1.4);
        r = roomGrad * 1.08;
        g = roomGrad * 0.96;
        b = roomGrad * 0.82;

        // Primary diagonal HDR skylight / studio window band (creates crisp dark->sparkle->blazing champagne transition)
        const diag = ((u + v * 0.42) % 1 + 1) % 1;
        const winCore = smoothstep(0.32, 0.37, diag) * (1 - smoothstep(0.51, 0.56, diag));
        const winVert = smoothstep(0.08, 0.16, v) * (1 - smoothstep(0.76, 0.88, v));
        // Subtle window mullion bar inside the bright band for photographic realism
        const mullion = 1 - 0.32 * Math.exp(-Math.pow((diag - 0.44) / 0.014, 2));
        const primary = winCore * winVert * mullion;
        r += primary * 2.55;
        g += primary * 2.42;
        b += primary * 2.02;

        // Secondary subtle rim bounce strip on the opposite side
        const rimBand = smoothstep(0.76, 0.80, diag) * (1 - smoothstep(0.84, 0.89, diag)) * (1 - Math.abs(v - 0.52) * 1.5);
        const rim = Math.max(0, rimBand);
        r += rim * 0.68;
        g += rim * 0.56;
        b += rim * 0.38;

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

function sampleEnvBilinear(env: Float32Array, u: number, v: number): [number, number, number] {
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

function tonemapFoilChannel(v: number): number {
  // ACES-like filmic shoulder that keeps darks deep and lets bright window reflections bloom into luminous cream-white
  const x = Math.max(0, v);
  return Math.round(clamp01((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)) * 255);
}

/**
 * Evaluate the reflected metallic/foil RGB color at canvas coordinate (cx, cy).
 */
export function sampleFoilReflectionRgb(
  cx: number,
  cy: number,
  canvasWidth: number,
  canvasHeight: number,
  params: FoilRenderParams,
): [number, number, number] {
  const env = getFoilEnvMap(params.envPreset);
  const field = getFoilNoiseField();
  const [br, bg, bb] = parseHexRgb01(params.baseHex);

  const metallic = clamp01(params.metallic);
  const smoothness = clamp01(params.smoothness);
  const bump = clamp01(params.bump);
  const grain = clamp01(params.foilGrain);
  const iridescence = clamp01(params.iridescence ?? (params.envPreset === 'moonlit_prism' ? 0.25 : 0));

  const nxIdx = (Math.floor(cx) & NOISE_MASK) + (Math.floor(cy) & NOISE_MASK) * NOISE_SIZE;
  const fnx = field.nx[nxIdx];
  const fny = field.ny[nxIdx];
  const sp = field.sparkle[nxIdx];

  // Gentle perspective / card-curvature view gradient across the canvas so elements at different
  // positions catch different parts of the studio room reflection (dark bronze on one side, blazing gold on the other).
  const px = (cx / Math.max(1, canvasWidth)) * 2 - 1;
  const py = (cy / Math.max(1, canvasHeight)) * 2 - 1;
  const azRad = (params.lightAngleDeg * Math.PI) / 180;
  const cosA = Math.cos(azRad);
  const sinA = Math.sin(azRad);

  // Rotate canvas position into the light's frame
  const rx = px * cosA - py * sinA;
  const ry = px * sinA + py * cosA;

  // Perturbed reflection coordinates in environment UV space
  const bumpAmp = 0.032 * bump;
  const grainAmp = 0.055 * grain * (0.4 + 0.6 * smoothness);
  const u = 0.44 + rx * 0.26 + params.lightTilt * 0.28 + fnx * bumpAmp + sp * grainAmp;
  const v = 0.48 + ry * 0.24 - params.lightTilt * 0.14 + fny * bumpAmp - sp * grainAmp * 0.45;

  // Roughness-driven multi-tap environment blur when smoothness < 1
  const rough = 1 - smoothness;
  let [er, eg, eb] = sampleEnvBilinear(env, u, v);
  if (rough > 0.08) {
    const spread = rough * 0.085;
    const [r1, g1, b1] = sampleEnvBilinear(env, u + spread, v);
    const [r2, g2, b2] = sampleEnvBilinear(env, u - spread, v);
    const [r3, g3, b3] = sampleEnvBilinear(env, u, v + spread * 0.8);
    const [r4, g4, b4] = sampleEnvBilinear(env, u, v - spread * 0.8);
    const blurMix = clamp01(rough * 1.15);
    const avgR = (er + r1 + r2 + r3 + r4) * 0.2;
    const avgG = (eg + g1 + g2 + g3 + g4) * 0.2;
    const avgB = (eb + b1 + b2 + b3 + b4) * 0.2;
    er = er + (avgR - er) * blurMix;
    eg = eg + (avgG - eg) * blurMix;
    eb = eb + (avgB - eb) * blurMix;
  }

  // Sparkle micro-glint boost along the bright transition shoulder (where specular energy crosses ~0.4..1.4)
  const envLum = er * 0.299 + eg * 0.587 + eb * 0.114;
  const transitionEdge = Math.exp(-Math.pow((envLum - 0.65) / 0.55, 2));
  const glint = Math.max(0, sp) * grain * transitionEdge * (1.1 + smoothness * 1.4);
  er += glint * 1.15;
  eg += glint * 1.02;
  eb += glint * 0.72;

  // Metallic conductor reflectance: metals tint specular reflections by albedo F0 and suppress diffuse light
  const f0r = 0.04 + (br - 0.04) * metallic;
  const f0g = 0.04 + (bg - 0.04) * metallic;
  const f0b = 0.04 + (bb - 0.04) * metallic;

  // Slight grazing Fresnel lift near specular peak so extreme highlights bloom to radiant ivory/champagne white
  const overExpose = Math.max(0, envLum - 1.15) * (0.28 + smoothness * 0.35);
  let outR = er * f0r + br * (1 - metallic) * (0.35 + envLum * 0.55) + overExpose * (0.95 + br * 0.2);
  let outG = eg * f0g + bg * (1 - metallic) * (0.35 + envLum * 0.55) + overExpose * (0.92 + bg * 0.18);
  let outB = eb * f0b + bb * (1 - metallic) * (0.35 + envLum * 0.55) + overExpose * (0.78 + bb * 0.16);

  if (iridescence > 0.01) {
    const phase = (u * 5.2 + v * 3.1 + sp * 0.22) * Math.PI * 2;
    const irR = 0.5 + 0.5 * Math.cos(phase);
    const irG = 0.5 + 0.5 * Math.cos(phase + 2.094);
    const irB = 0.5 + 0.5 * Math.cos(phase + 4.188);
    const irWeight = iridescence * (0.35 + Math.min(1, envLum) * 0.65);
    outR = outR * (1 - irWeight * 0.45) + outR * irR * irWeight * 1.15;
    outG = outG * (1 - irWeight * 0.45) + outG * irG * irWeight * 1.15;
    outB = outB * (1 - irWeight * 0.45) + outB * irB * irWeight * 1.15;
  }

  return [tonemapFoilChannel(outR), tonemapFoilChannel(outG), tonemapFoilChannel(outB)];
}

/**
 * Fill a canvas-aligned RGBA patch (bx, by, bw, bh) with real-time hot-stamped foil reflections.
 * Designed to be composited via `source-atop` onto any 2D brush stroke scratch buffer.
 */
export function renderFoilPatchRgba(
  bx: number,
  by: number,
  bw: number,
  bh: number,
  canvasWidth: number,
  canvasHeight: number,
  params: FoilRenderParams,
  reuse?: Uint8Array,
): Uint8Array {
  const needed = bw * bh * 4;
  const out = reuse && reuse.length >= needed ? reuse.subarray(0, needed) : new Uint8Array(needed);

  const env = getFoilEnvMap(params.envPreset);
  const field = getFoilNoiseField();
  const [br, bg, bb] = parseHexRgb01(params.baseHex);

  const metallic = clamp01(params.metallic);
  const smoothness = clamp01(params.smoothness);
  const bump = clamp01(params.bump);
  const grain = clamp01(params.foilGrain);
  const iridescence = clamp01(params.iridescence ?? (params.envPreset === 'moonlit_prism' ? 0.25 : 0));

  const azRad = (params.lightAngleDeg * Math.PI) / 180;
  const cosA = Math.cos(azRad);
  const sinA = Math.sin(azRad);
  const invW = 2 / Math.max(1, canvasWidth);
  const invH = 2 / Math.max(1, canvasHeight);
  const bumpAmp = 0.032 * bump;
  const grainAmp = 0.055 * grain * (0.4 + 0.6 * smoothness);
  const rough = 1 - smoothness;
  const doBlur = rough > 0.08;
  const blurSpread = rough * 0.085;
  const blurMix = clamp01(rough * 1.15);

  const f0r = 0.04 + (br - 0.04) * metallic;
  const f0g = 0.04 + (bg - 0.04) * metallic;
  const f0b = 0.04 + (bb - 0.04) * metallic;
  const diffScale = 1 - metallic;
  const tiltU = 0.44 + params.lightTilt * 0.28;
  const tiltV = 0.48 - params.lightTilt * 0.14;
  const glintMult = grain * (1.1 + smoothness * 1.4);
  const overMult = 0.28 + smoothness * 0.35;

  let ptr = 0;
  for (let row = 0; row < bh; row++) {
    const cy = by + row;
    const py = cy * invH - 1;
    const nyRow = (cy & NOISE_MASK) * NOISE_SIZE;
    const baseRx = -py * sinA;
    const baseRy = py * cosA;
    for (let col = 0; col < bw; col++) {
      const cx = bx + col;
      const px = cx * invW - 1;
      const nIdx = nyRow + (cx & NOISE_MASK);
      const fnx = field.nx[nIdx];
      const fny = field.ny[nIdx];
      const sp = field.sparkle[nIdx];

      const rx = px * cosA + baseRx;
      const ry = px * sinA + baseRy;
      const u = tiltU + rx * 0.26 + fnx * bumpAmp + sp * grainAmp;
      const v = tiltV + ry * 0.24 + fny * bumpAmp - sp * grainAmp * 0.45;

      let [er, eg, eb] = sampleEnvBilinear(env, u, v);
      if (doBlur) {
        const [r1, g1, b1] = sampleEnvBilinear(env, u + blurSpread, v);
        const [r2, g2, b2] = sampleEnvBilinear(env, u - blurSpread, v);
        const [r3, g3, b3] = sampleEnvBilinear(env, u, v + blurSpread * 0.8);
        const [r4, g4, b4] = sampleEnvBilinear(env, u, v - blurSpread * 0.8);
        er += ((er + r1 + r2 + r3 + r4) * 0.2 - er) * blurMix;
        eg += ((eg + g1 + g2 + g3 + g4) * 0.2 - eg) * blurMix;
        eb += ((eb + b1 + b2 + b3 + b4) * 0.2 - eb) * blurMix;
      }

      const envLum = er * 0.299 + eg * 0.587 + eb * 0.114;
      if (glintMult > 0.001 && sp > 0) {
        const diffLum = envLum - 0.65;
        const transitionEdge = Math.exp(-(diffLum * diffLum) / 0.3025);
        const glint = sp * transitionEdge * glintMult;
        er += glint * 1.15;
        eg += glint * 1.02;
        eb += glint * 0.72;
      }

      const overExpose = envLum > 1.15 ? (envLum - 1.15) * overMult : 0;
      const diffTerm = diffScale * (0.35 + envLum * 0.55);
      let outR = er * f0r + br * diffTerm + overExpose * (0.95 + br * 0.2);
      let outG = eg * f0g + bg * diffTerm + overExpose * (0.92 + bg * 0.18);
      let outB = eb * f0b + bb * diffTerm + overExpose * (0.78 + bb * 0.16);

      if (iridescence > 0.01) {
        const phase = (u * 5.2 + v * 3.1 + sp * 0.22) * 6.2831853;
        const irWeight = iridescence * (0.35 + (envLum > 1 ? 1 : envLum) * 0.65);
        outR = outR * (1 - irWeight * 0.45) + outR * (0.5 + 0.5 * Math.cos(phase)) * irWeight * 1.15;
        outG = outG * (1 - irWeight * 0.45) + outG * (0.5 + 0.5 * Math.cos(phase + 2.094)) * irWeight * 1.15;
        outB = outB * (1 - irWeight * 0.45) + outB * (0.5 + 0.5 * Math.cos(phase + 4.188)) * irWeight * 1.15;
      }

      out[ptr] = tonemapFoilChannel(outR);
      out[ptr + 1] = tonemapFoilChannel(outG);
      out[ptr + 2] = tonemapFoilChannel(outB);
      out[ptr + 3] = 255;
      ptr += 4;
    }
  }
  return out;
}

/**
 * Render an equirectangular environment canvas from our high-contrast HDRI map for 3D Three.js PMREM.
 */
export function drawHighContrastEnvToCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  preset: FoilEnvPresetId = 'studio_window',
): void {
  const env = getFoilEnvMap(preset);
  const img = ctx.createImageData(width, height);
  const dst = img.data;
  let p = 0;
  for (let y = 0; y < height; y++) {
    const v = y / Math.max(1, height - 1);
    for (let x = 0; x < width; x++) {
      const u = x / width;
      const [r, g, b] = sampleEnvBilinear(env, u, v);
      // Slight boost before 8-bit encoding so PMREM keeps intense window softbox contrast
      dst[p] = tonemapFoilChannel(r * 1.15);
      dst[p + 1] = tonemapFoilChannel(g * 1.15);
      dst[p + 2] = tonemapFoilChannel(b * 1.15);
      dst[p + 3] = 255;
      p += 4;
    }
  }
  ctx.putImageData(img, 0, 0);
}

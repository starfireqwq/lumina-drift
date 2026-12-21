/**
 * Gradient-Map Dynamic Brush Tip Engine (M9.2)
 *
 * Maps any grayscale/alpha brush tip luminance distribution into either:
 *  - Active foreground -> background 2-color gradient
 *  - Multi-stop custom / preset gradient (petals, flames, feathers, ribbons, neon tubes)
 */

export interface GradientTipStop {
  /** Stop position 0..1 (0 = outer/dark tip values, 1 = core/bright tip values) */
  pos: number;
  /** Hex color #rrggbb */
  color: string;
}

export type GradientTipPresetId =
  | 'fg_bg'
  | 'petal_rose'
  | 'flame_ember'
  | 'aurora_neon'
  | 'feather_gold'
  | 'custom';

export interface GradientMapTipConfigV3 {
  enabled: boolean;
  mode: 'fg_bg' | 'custom';
  preset: GradientTipPresetId;
  stops: GradientTipStop[];
  /** Reverse gradient direction (outer <-> core) */
  reverse: boolean;
  /** Gamma/contrast shaping 0.3..3.0 (1 = linear) */
  contrast: number;
  /** Map tip radial/alpha profile directly when tip is monochromatic */
  useAlphaAsHeight: boolean;
}

export const GRADIENT_TIP_PRESETS: Record<Exclude<GradientTipPresetId, 'fg_bg' | 'custom'>, readonly GradientTipStop[]> = {
  petal_rose: [
    { pos: 0.0, color: '#9d174d' },
    { pos: 0.45, color: '#f472b6' },
    { pos: 0.85, color: '#fce7f3' },
    { pos: 1.0, color: '#ffffff' },
  ],
  flame_ember: [
    { pos: 0.0, color: '#7c2d12' },
    { pos: 0.35, color: '#ea580c' },
    { pos: 0.72, color: '#facc15' },
    { pos: 1.0, color: '#fef9c3' },
  ],
  aurora_neon: [
    { pos: 0.0, color: '#312e81' },
    { pos: 0.38, color: '#06b6d4' },
    { pos: 0.76, color: '#34d399' },
    { pos: 1.0, color: '#ecfeff' },
  ],
  feather_gold: [
    { pos: 0.0, color: '#451a03' },
    { pos: 0.4, color: '#b45309' },
    { pos: 0.78, color: '#fbbf24' },
    { pos: 1.0, color: '#fffbeb' },
  ],
};

export const DEFAULT_GRADIENT_MAP_TIP_V3: GradientMapTipConfigV3 = {
  enabled: false,
  mode: 'fg_bg',
  preset: 'fg_bg',
  stops: [...GRADIENT_TIP_PRESETS.petal_rose],
  reverse: false,
  contrast: 1.0,
  useAlphaAsHeight: true,
};

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);

function parseHexRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.trim().replace(/^#/, '');
  const full = clean.length === 3 ? clean.replace(/(.)/g, '$1$1') : clean.slice(0, 6).padEnd(6, '0');
  const num = parseInt(full, 16) || 0;
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

export function normalizeGradientMapTipV3(raw?: Partial<GradientMapTipConfigV3> | null): GradientMapTipConfigV3 {
  const r = raw ?? {};
  const validPresets: readonly GradientTipPresetId[] = ['fg_bg', 'petal_rose', 'flame_ember', 'aurora_neon', 'feather_gold', 'custom'];
  const preset: GradientTipPresetId = validPresets.includes(r.preset as GradientTipPresetId)
    ? (r.preset as GradientTipPresetId)
    : 'fg_bg';
  const mode: 'fg_bg' | 'custom' = r.mode === 'custom' || (preset !== 'fg_bg') ? 'custom' : 'fg_bg';

  let stops: GradientTipStop[];
  if (Array.isArray(r.stops) && r.stops.length >= 2) {
    stops = r.stops
      .filter((s) => s && typeof s.color === 'string' && Number.isFinite(s.pos))
      .map((s) => ({ pos: clamp01(s.pos), color: s.color }))
      .sort((a, b) => a.pos - b.pos);
    if (stops.length < 2) stops = [...GRADIENT_TIP_PRESETS.petal_rose];
  } else if (preset !== 'fg_bg' && preset !== 'custom') {
    stops = [...GRADIENT_TIP_PRESETS[preset]];
  } else {
    stops = [...DEFAULT_GRADIENT_MAP_TIP_V3.stops];
  }

  return {
    enabled: Boolean(r.enabled),
    mode,
    preset,
    stops,
    reverse: Boolean(r.reverse),
    contrast: Number.isFinite(r.contrast) ? Math.max(0.3, Math.min(3.0, Number(r.contrast))) : 1.0,
    useAlphaAsHeight: r.useAlphaAsHeight !== false,
  };
}

/**
 * Samples the RGB color along a gradient-map brush tip at normalized value t in [0..1].
 */
export function sampleGradientTipRgb(
  t: number,
  fgRgb: { r: number; g: number; b: number },
  bgRgb: { r: number; g: number; b: number },
  cfg: GradientMapTipConfigV3,
): { r: number; g: number; b: number } {
  let u = clamp01(t);
  if (cfg.contrast !== 1) u = Math.pow(u, 1 / Math.max(0.3, cfg.contrast));
  if (cfg.reverse) u = 1 - u;

  if (cfg.mode === 'fg_bg' || cfg.preset === 'fg_bg') {
    return {
      r: Math.round(bgRgb.r + (fgRgb.r - bgRgb.r) * u),
      g: Math.round(bgRgb.g + (fgRgb.g - bgRgb.g) * u),
      b: Math.round(bgRgb.b + (fgRgb.b - bgRgb.b) * u),
    };
  }

  const stops = cfg.stops;
  if (stops.length === 0) return { ...fgRgb };
  if (u <= stops[0].pos) return parseHexRgb(stops[0].color);
  const last = stops[stops.length - 1];
  if (u >= last.pos) return parseHexRgb(last.color);

  for (let i = 1; i < stops.length; i++) {
    const prev = stops[i - 1];
    const curr = stops[i];
    if (u <= curr.pos) {
      const span = curr.pos - prev.pos;
      const f = span > 1e-5 ? (u - prev.pos) / span : 1;
      const c0 = parseHexRgb(prev.color);
      const c1 = parseHexRgb(curr.color);
      return {
        r: Math.round(c0.r + (c1.r - c0.r) * f),
        g: Math.round(c0.g + (c1.g - c0.g) * f),
        b: Math.round(c0.b + (c1.b - c0.b) * f),
      };
    }
  }
  return parseHexRgb(last.color);
}

/**
 * Maps a grayscale/alpha brush tip RGBA buffer into a full-color gradient-mapped tip RGBA buffer.
 * Preserves alpha coverage while remapping each pixel's luminance/height to the active gradient.
 */
export function applyGradientMapToTipRgba(
  srcRgba: Uint8Array | Uint8ClampedArray,
  fgRgb: { r: number; g: number; b: number },
  bgRgb: { r: number; g: number; b: number },
  cfg: GradientMapTipConfigV3,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(srcRgba.length);
  // Precompute 256-entry LUT for O(1) pixel remapping
  const lutR = new Uint8Array(256);
  const lutG = new Uint8Array(256);
  const lutB = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    const c = sampleGradientTipRgb(i / 255, fgRgb, bgRgb, cfg);
    lutR[i] = c.r;
    lutG[i] = c.g;
    lutB[i] = c.b;
  }

  for (let i = 0; i < srcRgba.length; i += 4) {
    const a = srcRgba[i + 3];
    if (a === 0) continue;
    const luma = (0.299 * srcRgba[i] + 0.587 * srcRgba[i + 1] + 0.114 * srcRgba[i + 2]) / 255;
    const height = cfg.useAlphaAsHeight ? Math.min(1, luma * (a / 255)) : luma;
    const idx = Math.max(0, Math.min(255, Math.round(height * 255)));
    out[i] = lutR[idx];
    out[i + 1] = lutG[idx];
    out[i + 2] = lutB[idx];
    out[i + 3] = a;
  }
  return out;
}

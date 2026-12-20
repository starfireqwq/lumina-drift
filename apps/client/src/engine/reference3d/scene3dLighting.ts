/**
 * Pure lighting helpers for the 3D scene:
 * - Cel-shading ramp generator (smooth <-> crisp 2-tone / 3-tone anime cel shading)
 * - Procedural equirectangular environment canvases for metallic / foil reflections
 */
import type { AmbientPresetId, ShadingStyle } from './scene3d';

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x < edge0 ? 0 : 1;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

export function hexToRgbNorm(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return [1, 1, 1];
  const n = parseInt(clean, 16);
  if (!Number.isFinite(n)) return [1, 1, 1];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/**
 * Evaluate the stylized shading ramp at normalized luminance `u` in [0, 1].
 * - `cel2`: crisp 2-tone cel split around `threshold`, controlled by `sharpness` (0 = soft, 1 = hard)
 * - `cel3`: crisp 3-tone cel split (shadow -> midtone -> highlight)
 */
export function evaluateCelRamp(
  u: number,
  shading: ShadingStyle,
  sharpness: number,
  threshold: number,
): number {
  const x = clamp01(u);
  if (shading === 'smooth') return x;
  const s = clamp01(sharpness);
  // Half-width of transition band: 0.28 when soft (s=0) down to 0.004 when razor-sharp (s=1)
  const halfBand = 0.004 + (1 - s) * (1 - s) * 0.28;
  const t1 = clamp01(threshold);
  if (shading === 'cel2') {
    const step = smoothstep(t1 - halfBand, t1 + halfBand, x);
    // Keep shadow value slightly above zero so shadowColor tinting stays legible
    return 0.22 + step * 0.78;
  }
  // cel3: shadow (< low), midtone, highlight (> high)
  const low = clamp01(t1 * 0.72);
  const high = clamp01(t1 + (1 - t1) * 0.45);
  const s1 = smoothstep(low - halfBand, low + halfBand, x);
  const s2 = smoothstep(high - halfBand, high + halfBand, x);
  return 0.18 + s1 * 0.42 + s2 * 0.4;
}

/**
 * Build an RGBA 256×1 gradient ramp matching the selected cel style, sharpness, threshold, and shadow tint.
 */
export function buildCelGradientData(
  shading: ShadingStyle,
  sharpness: number,
  threshold: number,
  shadowColor: string,
  width = 256,
): Uint8Array {
  const data = new Uint8Array(width * 4);
  const [sr, sg, sb] = hexToRgbNorm(shadowColor);
  for (let i = 0; i < width; i++) {
    const u = i / Math.max(1, width - 1);
    const v = evaluateCelRamp(u, shading, sharpness, threshold);
    // Blend from tinted shadowColor at the bottom into pure lit white at the top
    const litMix = clamp01((v - 0.18) / 0.82);
    const r = (sr * (1 - litMix) + 1 * litMix) * (0.35 + 0.65 * v);
    const g = (sg * (1 - litMix) + 1 * litMix) * (0.35 + 0.65 * v);
    const b = (sb * (1 - litMix) + 1 * litMix) * (0.35 + 0.65 * v);
    data[i * 4] = Math.round(clamp01(r) * 255);
    data[i * 4 + 1] = Math.round(clamp01(g) * 255);
    data[i * 4 + 2] = Math.round(clamp01(b) * 255);
    data[i * 4 + 3] = 255;
  }
  return data;
}

export interface AmbientPresetPalette {
  sky: string;
  ground: string;
  envIntensity: number;
}

export const AMBIENT_PRESET_PALETTES: Record<AmbientPresetId, AmbientPresetPalette> = {
  studio: { sky: '#f8fafc', ground: '#64748b', envIntensity: 1.0 },
  warmSun: { sky: '#fff1d6', ground: '#8c6d53', envIntensity: 1.15 },
  coolNight: { sky: '#93c5fd', ground: '#1e1b4b', envIntensity: 0.95 },
  metallicStudio: { sky: '#ffffff', ground: '#334155', envIntensity: 1.55 },
};

/**
 * Draw a procedural equirectangular reflection map on a 2D canvas.
 * High-contrast softbox panels make metallic & gold-foil brush strokes shimmer realistically.
 */
export function buildEnvironmentCanvas(preset: AmbientPresetId, tintHex?: string): HTMLCanvasElement {
  const w = 512;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const grad = ctx.createLinearGradient(0, 0, 0, h);
  if (preset === 'warmSun') {
    grad.addColorStop(0, '#38bdf8');
    grad.addColorStop(0.42, '#fde68a');
    grad.addColorStop(0.52, '#fb923c');
    grad.addColorStop(0.58, '#785a46');
    grad.addColorStop(1, '#29201a');
  } else if (preset === 'coolNight') {
    grad.addColorStop(0, '#0f172a');
    grad.addColorStop(0.45, '#1d4ed8');
    grad.addColorStop(0.52, '#38bdf8');
    grad.addColorStop(0.6, '#1e1b4b');
    grad.addColorStop(1, '#09090b');
  } else if (preset === 'metallicStudio') {
    grad.addColorStop(0, '#111827');
    grad.addColorStop(0.28, '#1f2937');
    grad.addColorStop(0.5, '#0b0f19');
    grad.addColorStop(0.75, '#1e293b');
    grad.addColorStop(1, '#090d16');
  } else {
    grad.addColorStop(0, '#e2e8f0');
    grad.addColorStop(0.48, '#f8fafc');
    grad.addColorStop(0.52, '#cbd5e1');
    grad.addColorStop(1, '#475569');
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Add bright softbox reflections so glossy / gold-foil surfaces catch crisp specular sweeps
  const drawSoftbox = (x: number, y: number, rw: number, rh: number, color: string, alpha = 1) => {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.filter = 'blur(8px)';
    ctx.fillRect(x, y, rw, rh);
    ctx.restore();
  };

  if (preset === 'metallicStudio') {
    // High-contrast studio light strips across all azimuths so rotating foil cards sweeps bright specular reflections
    drawSoftbox(0, 12, 512, 34, '#ffffff', 0.98);
    drawSoftbox(24, 58, 128, 72, '#fffbeb', 1.0);
    drawSoftbox(196, 52, 118, 80, '#ffffff', 1.0);
    drawSoftbox(366, 60, 122, 70, '#fef08a', 0.96);
    drawSoftbox(95, 146, 130, 32, '#fde68a', 0.72);
    drawSoftbox(295, 142, 140, 34, '#e0f2fe', 0.68);
  } else if (preset === 'warmSun') {
    ctx.save();
    const sun = ctx.createRadialGradient(340, 74, 4, 340, 74, 54);
    sun.addColorStop(0, '#ffffff');
    sun.addColorStop(0.35, '#fef08a');
    sun.addColorStop(1, 'rgba(254, 240, 138, 0)');
    ctx.fillStyle = sun;
    ctx.fillRect(280, 18, 120, 120);
    ctx.restore();
    drawSoftbox(64, 36, 140, 38, '#fff7ed', 0.65);
  } else if (preset === 'coolNight') {
    drawSoftbox(70, 34, 130, 36, '#bae6fd', 0.85);
    drawSoftbox(320, 54, 110, 40, '#c084fc', 0.72);
    drawSoftbox(205, 98, 90, 26, '#38bdf8', 0.65);
  } else {
    drawSoftbox(48, 22, 180, 48, '#ffffff', 0.9);
    drawSoftbox(286, 30, 160, 44, '#f1f5f9', 0.85);
  }

  if (tintHex && /^#[0-9a-f]{6}$/i.test(tintHex)) {
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = tintHex;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }
  return canvas;
}

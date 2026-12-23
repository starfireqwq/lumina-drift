/** The foil of pictures and 3D objects. The maths is in @atelier/shared, where files and the server draw it too. */
import { sampleFoilEnv, getFoilEnvMap, type FoilEnvPresetId } from '@atelier/shared';

export {
  ENV_H, ENV_W, FOIL_BLUR, FOIL_DEFAULT_BANDS, FOIL_DENT_SCALE, FOIL_ENV_PRESETS, FOIL_TAPS, foilShading, getFoilEnvMap, getFoilNoiseField,
  NOISE_SIZE, renderFoilPatchRgba, sampleFoilMicroFacet, sampleFoilReflectionRgb, type FoilEnvPresetId, type FoilRenderParams, type FoilShading,
} from '@atelier/shared';

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

function tonemapFoilChannel(v: number): number {
  // ACES-like filmic shoulder that keeps darks deep and lets bright window reflections bloom into luminous cream-white
  const x = Math.max(0, v);
  return Math.round(clamp01((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)) * 255);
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
      const [r, g, b] = sampleFoilEnv(env, u, v);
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

/** Paint on an object as files other programs understand */
import { FOIL_DENT_SCALE, NOISE_SIZE, getFoilNoiseField } from '../foilEnvReflection';
import type { PaintGeometry } from './surfaceRaster';

export interface PaintPixels {
  size: number;
  /** RGBA, rows from v = 0 up; see surfacePaint3d */
  albedo: Uint8ClampedArray;
  look: Uint8ClampedArray;
  relief: Uint8ClampedArray;
  glow?: Uint8ClampedArray;
  normal?: Uint8ClampedArray;
  glass?: Uint8ClampedArray;
}

/** How deep full relief goes, in metres (the bump scale the 3D views use) */
export const RELIEF_DEPTH = 0.02;
const pause = () => new Promise<void>((done) => setTimeout(done));

/** The world size of one texture width on this object, on average */
export function metresPerTexture({ pos, uv, index }: PaintGeometry): number {
  let world = 0, flat = 0;
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [index[t], index[t + 1], index[t + 2]];
    const e = [0, 1, 2].map((k) => pos[b * 3 + k] - pos[a * 3 + k]), f = [0, 1, 2].map((k) => pos[c * 3 + k] - pos[a * 3 + k]);
    world += Math.hypot(e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]);
    flat += Math.abs((uv[b * 2] - uv[a * 2]) * (uv[c * 2 + 1] - uv[a * 2 + 1]) - (uv[c * 2] - uv[a * 2]) * (uv[b * 2 + 1] - uv[a * 2 + 1]));
  }
  return flat > 1e-9 ? Math.max(1e-4, Math.sqrt(world / flat)) : 1;
}

/** Relief, foil creases and the laid-on normal map as one normal map, green towards v = 1. Null when the object is smooth */
export async function normalPixels({ size, relief, normal }: PaintPixels, metres: number): Promise<Uint8ClampedArray | null> {
  let bumpy = Boolean(normal);
  for (let i = 0; i < relief.length && !bumpy; i += 4) bumpy = relief[i] !== relief[0] || (relief[i + 2] > 0 && relief[i + 1] > 0);
  if (!bumpy) return null;
  const out = new Uint8ClampedArray(size * size * 4);
  let field: ReturnType<typeof getFoilNoiseField> | null = null;
  const N = NOISE_SIZE;
  const slope = (RELIEF_DEPTH / 255) * (size / metres) * 0.5;
  for (let y = 0; y < size; y++) {
    if (y % 256 === 255) await pause();
    const below = Math.max(0, y - 1) * size, above = Math.min(size - 1, y + 1) * size, row = y * size;
    for (let x = 0; x < size; x++) {
      const i = (row + x) * 4;
      let nx = (relief[(row + Math.max(0, x - 1)) * 4] - relief[(row + Math.min(size - 1, x + 1)) * 4]) * slope;
      let ny = (relief[(below + x) * 4] - relief[(above + x) * 4]) * slope;
      let nz = 1;
      if (relief[i + 2] > 0 && relief[i + 1] > 0) {
        // The same creases as foilMaterial3d shows: there they turn the reflection, by twice the slope
        field ??= getFoilNoiseField();
        const u = (x / size) * 2 * N, v = (y / size) * 2 * N, deep = (relief[i + 1] / 255) * (relief[i + 2] / 255) * Math.PI;
        const fine = (v & (N - 1)) * N + (u & (N - 1)), dent = ((v / FOIL_DENT_SCALE) & (N - 1)) * N + ((u / FOIL_DENT_SCALE) & (N - 1));
        nx += (field.nx[fine] * 0.075 + field.nx[dent] * 0.16) * deep;
        ny += (field.ny[fine] * 0.075 + field.ny[dent] * 0.16) * deep * 0.5;
      }
      if (normal) {
        nx += normal[i] / 127.5 - 1.0039;
        ny += normal[i + 1] / 127.5 - 1.0039;
        nz = Math.max(0.05, normal[i + 2] / 127.5 - 1);
      }
      const k = 127.5 / Math.hypot(nx, ny, nz);
      out[i] = nx * k + 128;
      out[i + 1] = ny * k + 128;
      out[i + 2] = nz * k + 127.5;
      out[i + 3] = 255;
    }
  }
  return out;
}

type Pick = (i: number) => number;
async function png(size: number, from: (out: Uint8ClampedArray, o: number, i: number) => void): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rows = 256, strip = new ImageData(size, rows);
  // Pictures run from the top down
  for (let y = 0; y < size; y += rows) {
    for (let r = 0; r < rows; r++) for (let x = 0; x < size; x++) from(strip.data, (r * size + x) * 4, ((size - 1 - y - r) * size + x) * 4);
    ctx.putImageData(strip, 0, y);
    await pause();
  }
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
  canvas.width = canvas.height = 0;
  if (!blob) throw new Error('texture could not be written');
  return new Uint8Array(await blob.arrayBuffer());
}
const grey = (pick: Pick) => (out: Uint8ClampedArray, o: number, i: number) => {
  out[o] = out[o + 1] = out[o + 2] = pick(i);
  out[o + 3] = 255;
};
const colour = (data: Uint8ClampedArray) => (out: Uint8ClampedArray, o: number, i: number) => {
  out[o] = data[i]; out[o + 1] = data[i + 1]; out[o + 2] = data[i + 2]; out[o + 3] = data[i + 3];
};

/** Every texture as its own picture. Names follow what game and render programs look for */
export async function textureFiles(name: string, px: PaintPixels, metres: number): Promise<Array<[string, Uint8Array]>> {
  const { size, albedo, look, relief, glow, glass } = px;
  const has = (data: Uint8ClampedArray, at: number, plain: number) => { for (let i = at; i < data.length; i += 4) if (data[i] !== plain) return true; return false; };
  const files: Array<[string, Uint8Array]> = [];
  const put = async (part: string, from: Parameters<typeof png>[1]) => { files.push([`${name}_${part}.png`, await png(size, from)]); };
  await put('BaseColor', colour(albedo));
  await put('Roughness', grey((i) => look[i + 1]));
  await put('Metallic', grey((i) => look[i + 2]));
  if (has(relief, 0, relief[0])) await put('Height', grey((i) => relief[i]));
  const normal = await normalPixels(px, metres);
  if (normal) await put('Normal', colour(normal));
  if (glow && [0, 1, 2].some((c) => has(glow, c, 0))) await put('Emissive', colour(glow));
  if (glass && has(glass, 0, 0)) await put('Transmission', grey((i) => glass[i]));
  if (has(look, 0, 0)) await put('Iridescence', grey((i) => look[i]));
  if (has(relief, 2, 0)) await put('FoilMask', grey((i) => (relief[i + 2] >= 128 ? 255 : 0)));
  return files;
}

import { BufferImageSource, defaultFilterVert, Filter, GlProgram } from 'pixi.js';

export interface Rgba16fCapabilities {
  supported: boolean;
  webgl2: boolean;
  colorBufferFloat: boolean;
  colorBufferHalfFloat: boolean;
  halfFloatLinear: boolean;
}
export function detectRgba16fSupport(renderer?: unknown): Rgba16fCapabilities {
  const caps = { supported: false, webgl2: false, colorBufferFloat: false, colorBufferHalfFloat: false, halfFloatLinear: false };
  try {
    const r = renderer as { gl?: WebGL2RenderingContext; context?: { gl?: WebGL2RenderingContext } };
    const gl = r?.gl ?? r?.context?.gl;
    if (!gl || typeof gl.fenceSync !== 'function') return caps;
    caps.webgl2 = caps.halfFloatLinear = true; // Linear half sampling is core in WebGL2.
    caps.colorBufferFloat = !!gl.getExtension('EXT_color_buffer_float');
    caps.colorBufferHalfFloat = !!gl.getExtension('EXT_color_buffer_half_float');
    caps.supported = !(globalThis as any).__ATELIER_FORCE_DISABLE_RGBA16F__ &&
      (caps.colorBufferFloat || caps.colorBufferHalfFloat);
  } catch { /* unavailable context */ }
  return caps;
}

export function detectDisplayP3Support(gl?: unknown): boolean {
  try {
    const p3 = (globalThis as any).__ATELIER_FORCE_DISPLAY_P3__ ??
      (typeof window !== 'undefined' && window.matchMedia?.('(color-gamut: p3)').matches);
    return !!p3 && (gl === undefined || (!!gl && typeof gl === 'object' && 'drawingBufferColorSpace' in gl));
  } catch { return false; }
}

type Space = 'srgb' | 'display-p3';
export function applyCanvasDisplayColorSpace(gl: unknown, canvasColorSpace: Space | undefined, displayP3Enabled: boolean): Space {
  try {
    if (gl && typeof gl === 'object' && 'drawingBufferColorSpace' in gl) {
      const target = displayP3Enabled && canvasColorSpace === 'display-p3' && detectDisplayP3Support(gl);
      try { gl.drawingBufferColorSpace = target ? 'display-p3' : 'srgb'; }
      catch { if (target) gl.drawingBufferColorSpace = 'srgb'; }
      return gl.drawingBufferColorSpace === 'display-p3' ? 'display-p3' : 'srgb';
    }
  } catch { /* read-only or lost context */ }
  return 'srgb';
}

export function float32ToUint16(v: number) { return v > 0 ? Math.min(65535, Math.round(v * 65535)) : 0; }
export function uint16ToFloat32(v: number) { return v / 65535; }

// Allocate only on first high-depth use. Half values are exact in double precision.
// Walk adjacent midpoints to round directly without an intermediate float32 rounding.
function halfValue(bits: number) {
  const exponent = bits >> 10;
  return exponent ? (1024 + (bits & 1023)) * 2 ** (exponent - 25) : bits * 2 ** -24;
}
function buildTables() {
  const forward = new Uint16Array(65536);
  const reverse = new Uint16Array(65536);
  for (let h = 0; h <= 0x7c00; h++) reverse[h] = float32ToUint16(halfValue(h));
  let h = 0;
  for (let v = 0; v <= 65535; v++) {
    while ((halfValue(h) + halfValue(h + 1)) * 65535 < 2 * v) h++;
    forward[v] = h;
  }
  return { forward, reverse };
}
let tables: ReturnType<typeof buildTables> | undefined;
export function uint16ToHalf(v: number) { return (tables ??= buildTables()).forward[v]; }
export function halfToUint16(h: number) { return (tables ??= buildTables()).reverse[h]; }
export function rgba16ToHalfBuffer(src: Uint16Array, dst: Uint16Array = new Uint16Array(src.length)) {
  const lut = (tables ??= buildTables()).forward;
  for (let i = 0; i < src.length; i++) dst[i] = lut[src[i]];
  return dst;
}
export function float32RgbaToUint16(src: Float32Array, dst: Uint16Array = new Uint16Array(src.length)) {
  for (let i = 0; i < src.length; i++) dst[i] = float32ToUint16(src[i]);
  return dst;
}
export function float32RgbaToBytesLE16(src: Float32Array, dst: Uint8Array = new Uint8Array(src.length * 2)) {
  for (let i = 0; i < src.length; i++) {
    const v = float32ToUint16(src[i]);
    dst[i * 2] = v;
    dst[i * 2 + 1] = v >>> 8;
  }
  return dst;
}

export const BLUE_NOISE_SIZE = 64;
let noise: Uint8Array | undefined;
export function getBlueNoise64(): Uint8Array {
  if (noise) return noise;
  // Rank the emptiest void on a torus, using Gaussian density and seeded tie breaks.
  const ranks = new Uint8Array(4096);
  const density = new Float64Array(4096);
  let seed = 1927;
  for (let i = 0; i < 4096; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    density[i] = seed * 1e-16;
  }
  for (let rank = 0; rank < 4096; rank++) {
    let k = 0;
    for (let i = 1; i < 4096; i++) if (density[i] < density[k]) k = i;
    ranks[k] = rank >> 4;
    density[k] = Infinity;
    for (let y = -7; y <= 7; y++) for (let x = -7; x <= 7; x++) {
      density[(((k >> 6) + y) & 63) * 64 + ((k + x) & 63)] += Math.exp(-(x*x + y*y) / 4.5);
    }
  }
  return noise = ranks;
}

export function ditherRgba16ToRgba8(src: Uint16Array, width: number, height: number,
  dst: Uint8Array = new Uint8Array(width * height * 4)) {
  const n = getBlueNoise64();
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) {
    const a = dst[i + 3] = Math.round(src[i + 3] / 257);
    const tri = (n[(y & 63) * 64 + (x & 63)] - n[((y + 23) & 63) * 64 + ((x + 37) & 63)]) / 256;
    for (let j = i; j < i + 3; j++) dst[j] = Math.min(a, Math.max(0, Math.round(src[j] / 257 + tri * 0.5)));
  }
  return dst;
}

export const BLUE_NOISE_DITHER_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vTextureCoord;
out vec4 finalColor;
uniform sampler2D uTexture;
uniform sampler2D uNoise;
void main() {
  vec4 c = texture(uTexture, vTextureCoord);
  vec2 uv = gl_FragCoord.xy / 64.0;
  float tri = texture(uNoise, uv).r - texture(uNoise, uv + vec2(37.0,23.0)/64.0).r;
  vec3 rgb = clamp(c.rgb + tri * (0.5 / 256.0), 0.0, c.a);
  if (c.r <= 0.0 || c.r >= 1.0) rgb.r = c.r;
  if (c.g <= 0.0 || c.g >= 1.0) rgb.g = c.g;
  if (c.b <= 0.0 || c.b >= 1.0) rgb.b = c.b;
  finalColor = c.a > 0.0 ? vec4(min(rgb, vec3(c.a)), c.a) : vec4(0.0);
}`;

export class BlueNoiseDitherFilter extends Filter {
  private readonly noiseSource: BufferImageSource;
  constructor() {
    const ranks = getBlueNoise64();
    const rgba = new Uint8Array(64 * 64 * 4);
    for (let i = 0; i < ranks.length; i++) {
      const offset = i * 4;
      rgba[offset] = rgba[offset + 1] = rgba[offset + 2] = ranks[i];
      rgba[offset + 3] = 255;
    }
    const source = new BufferImageSource({ resource: rgba, width: 64, height: 64,
      format: 'rgba8unorm', addressMode: 'repeat', scaleMode: 'nearest', alphaMode: 'no-premultiply-alpha' });
    super({ glProgram: GlProgram.from({ vertex: defaultFilterVert, fragment: BLUE_NOISE_DITHER_FRAGMENT,
      preferredFragmentPrecision: 'highp', name: 'blue-noise-dither' }),
      resources: { uNoise: source }, resolution: 'inherit' });
    this.noiseSource = source;
  }
  setEnabled(enabled: boolean) { this.enabled = enabled; }
  override destroy() {
    super.destroy();
    this.noiseSource.destroy();
  }
}

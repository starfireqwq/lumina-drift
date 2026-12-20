/**
 * WebGL2 GPU fragment-shader fast path for procedural live fill layers (halftone & noise).
 * Uses the exact same math and seeded Perlin gradient table (`mulberry32(seed ^ 0x9e3779b9)`)
 * as CPU `liveFill.ts` so GPU-baked and CPU-baked tiles match within rounding and preserve
 * cross-device live-layer fingerprints. Returns null when WebGL2 is unavailable so callers
 * seamlessly fall back to the CPU worker.
 */
import type { LiveFillParams } from '@atelier/shared';
import { FILL_PARAM_SPECS, mulberry32 } from './liveFill';
import type { FillTileJob, FillTileResult } from './liveFillWorkerClient';

const VERT_SRC = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
void main() {
  gl_Position = vec4(POS[gl_VertexID], 0.0, 1.0);
}
`;

const HALFTONE_FRAG_SRC = `#version 300 es
precision highp float;
uniform vec2 u_tileOrigin;
uniform float u_tileH;
uniform vec3 u_color;
uniform float u_cell;
uniform vec2 u_rot; // cos(angle), sin(angle)
uniform float u_dotScale;
uniform float u_toneFrom;
uniform float u_toneTo;
uniform vec2 u_gradDir; // cos(ga), sin(ga)
uniform float u_gMin;
uniform float u_gSpan;
uniform float u_gradStart;
uniform float u_gradEnd;
out vec4 fragColor;

void main() {
  // gl_FragCoord gives pixel centers (i + 0.5); flip Y from bottom-up WebGL to top-down canvas
  float px = u_tileOrigin.x + gl_FragCoord.x;
  float py = u_tileOrigin.y + (u_tileH - gl_FragCoord.y);
  float pos = ((px * u_gradDir.x + py * u_gradDir.y) - u_gMin) / u_gSpan;
  float k;
  if (abs(u_gradEnd - u_gradStart) < 1e-6) {
    k = pos >= u_gradStart ? 1.0 : 0.0;
  } else {
    k = clamp((pos - u_gradStart) / (u_gradEnd - u_gradStart), 0.0, 1.0);
  }
  float tone = u_toneFrom + (u_toneTo - u_toneFrom) * k;
  if (tone <= 0.0) {
    fragColor = vec4(0.0);
    return;
  }
  float u = (px * u_rot.x + py * u_rot.y) / u_cell;
  float v = (-px * u_rot.y + py * u_rot.x) / u_cell;
  float du = (u - floor(u) - 0.5) * u_cell;
  float dv = (v - floor(v) - 0.5) * u_cell;
  float radius = u_cell * sqrt(tone / 3.141592653589793) * u_dotScale;
  float cov = clamp(radius + 0.5 - length(vec2(du, dv)), 0.0, 1.0);
  if (cov <= 0.0) {
    fragColor = vec4(0.0);
    return;
  }
  fragColor = vec4(u_color * cov, cov);
}
`;

const NOISE_FRAG_SRC = `#version 300 es
precision highp float;
uniform vec2 u_tileOrigin;
uniform float u_tileH;
uniform float u_scale;
uniform int u_octaves;
uniform float u_contrast;
uniform float u_balance;
uniform vec3 u_color1;
uniform vec3 u_color2;
uniform int u_hasColor2;
uniform sampler2D u_lut; // 256x1 RGBA32F: r = perm[i], g = gx[i], b = gy[i]
out vec4 fragColor;

int permAt(int idx) {
  int i = idx & 255;
  return int(floor(texelFetch(u_lut, ivec2(i, 0), 0).r + 0.5));
}

float gradDot(int h, float dx, float dy) {
  vec4 g = texelFetch(u_lut, ivec2(h & 255, 0), 0);
  return g.g * dx + g.b * dy;
}

float fade(float t) {
  return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}

float perlin(float x, float y) {
  float fxi = floor(x);
  float fyi = floor(y);
  int xi = int(fxi);
  int yi = int(fyi);
  float xf = x - fxi;
  float yf = y - fyi;
  int X = xi & 255;
  int Y = yi & 255;
  int pX = permAt(X);
  int pX1 = permAt((X + 1) & 255);
  int h00 = permAt((pX + Y) & 255);
  int h10 = permAt((pX1 + Y) & 255);
  int h01 = permAt((pX + Y + 1) & 255);
  int h11 = permAt((pX1 + Y + 1) & 255);
  float u = fade(xf);
  float v = fade(yf);
  float a = mix(gradDot(h00, xf, yf), gradDot(h10, xf - 1.0, yf), u);
  float b = mix(gradDot(h01, xf, yf - 1.0), gradDot(h11, xf - 1.0, yf - 1.0), u);
  return mix(a, b, v);
}

void main() {
  float px = u_tileOrigin.x + gl_FragCoord.x;
  float py = u_tileOrigin.y + (u_tileH - gl_FragCoord.y);
  float sum = 0.0;
  float amp = 0.5;
  float freq = 1.0 / max(1.0, u_scale);
  float norm = 0.0;
  for (int o = 0; o < 6; o++) {
    if (o >= u_octaves) break;
    float fo = float(o);
    sum += perlin(px * freq + fo * 17.3, py * freq - fo * 9.1) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.0;
  }
  float n = norm > 0.0 ? sum / norm : 0.0;
  float v = clamp((n * 0.9 + u_balance * 0.5) * u_contrast + 0.5, 0.0, 1.0);
  if (u_hasColor2 == 1) {
    vec3 col = mix(u_color2, u_color1, v);
    fragColor = vec4(col, 1.0);
  } else {
    if (v <= 0.001) {
      fragColor = vec4(0.0);
    } else {
      fragColor = vec4(u_color1 * v, v);
    }
  }
}
`;

interface GpuState {
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  halftoneProg: WebGLProgram;
  noiseProg: WebGLProgram;
  lutTex: WebGLTexture;
  lastSeed: number | null;
}

let cachedGpu: GpuState | null | undefined;

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const s = gl.createShader(type);
  if (!s) return null;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    gl.deleteShader(s);
    return null;
  }
  return s;
}

function link(gl: WebGL2RenderingContext, vertSrc: string, fragSrc: string): WebGLProgram | null {
  const vs = compile(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compile(gl, gl.FRAGMENT_SHADER, fragSrc);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const prog = gl.createProgram();
  if (!prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

function buildSeedLut(seed: number): Float32Array {
  const rand = mulberry32(seed ^ 0x9e3779b9);
  const base = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [base[i], base[j]] = [base[j], base[i]];
  }
  const data = new Float32Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const a = rand() * Math.PI * 2;
    data[i * 4] = base[i];
    data[i * 4 + 1] = Math.cos(a);
    data[i * 4 + 2] = Math.sin(a);
    data[i * 4 + 3] = 0;
  }
  return data;
}

function getGpuState(): GpuState | null {
  if (cachedGpu !== undefined) {
    if (cachedGpu && cachedGpu.gl.isContextLost()) cachedGpu = undefined;
    else return cachedGpu;
  }
  if (typeof document === 'undefined') {
    cachedGpu = null;
    return null;
  }
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
    });
    if (!gl) {
      cachedGpu = null;
      return null;
    }
    const halftoneProg = link(gl, VERT_SRC, HALFTONE_FRAG_SRC);
    const noiseProg = link(gl, VERT_SRC, NOISE_FRAG_SRC);
    const lutTex = gl.createTexture();
    if (!halftoneProg || !noiseProg || !lutTex) {
      cachedGpu = null;
      return null;
    }
    gl.bindTexture(gl.TEXTURE_2D, lutTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    cachedGpu = { canvas, gl, halftoneProg, noiseProg, lutTex, lastSeed: null };
    return cachedGpu;
  } catch {
    cachedGpu = null;
    return null;
  }
}

function hexRgbNorm(hex: string): [number, number, number] {
  const m = /^#?([0-9a-fA-F]{6})/.exec(hex);
  const n = m ? parseInt(m[1], 16) : 0;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function numParam(fill: LiveFillParams, key: string): number {
  const spec = FILL_PARAM_SPECS[fill.generator].find((s) => s.key === key);
  const raw = fill.params[key];
  if (!spec || spec.kind !== 'range') return typeof raw === 'number' ? raw : 0;
  return typeof raw === 'number' && Number.isFinite(raw) ? Math.min(spec.max, Math.max(spec.min, raw)) : spec.def;
}

export function canRenderFillOnGpu(generator: LiveFillParams['generator']): boolean {
  return generator === 'halftone' || generator === 'noise';
}

/**
 * Renders supported procedural fill tiles (`halftone`, `noise`) via WebGL2 fragment shader.
 * Returns `null` when GPU rendering is unavailable so the caller can fall back to the CPU worker.
 */
export async function renderFillTilesGpu(
  fill: LiveFillParams,
  ctx: { width: number; height: number; dpi?: number },
  tiles: FillTileJob[],
  onBatch: (batch: FillTileResult[]) => void,
  signal?: AbortSignal,
): Promise<boolean | null> {
  if (!canRenderFillOnGpu(fill.generator)) return null;
  const gpu = getGpuState();
  if (!gpu) return null;

  const { gl, canvas } = gpu;
  const prog = fill.generator === 'halftone' ? gpu.halftoneProg : gpu.noiseProg;
  gl.useProgram(prog);
  gl.disable(gl.BLEND);

  const [r1, g1, b1] = hexRgbNorm(fill.color);
  if (fill.generator === 'halftone') {
    const dpi = ctx.dpi && ctx.dpi > 0 ? ctx.dpi : 350;
    const cell = Math.max(2, dpi / Math.max(1, numParam(fill, 'lpi')));
    const angleRad = (numParam(fill, 'angle') * Math.PI) / 180;
    const gradRad = (numParam(fill, 'gradAngle') * Math.PI) / 180;
    const gx = Math.cos(gradRad);
    const gy = Math.sin(gradRad);
    const corners = [0, gx * ctx.width, gy * ctx.height, gx * ctx.width + gy * ctx.height];
    const gMin = Math.min(...corners);
    const gSpan = Math.max(1e-6, Math.max(...corners) - gMin);
    gl.uniform3f(gl.getUniformLocation(prog, 'u_color'), r1, g1, b1);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_cell'), cell);
    gl.uniform2f(gl.getUniformLocation(prog, 'u_rot'), Math.cos(angleRad), Math.sin(angleRad));
    gl.uniform1f(gl.getUniformLocation(prog, 'u_dotScale'), numParam(fill, 'dotScale'));
    gl.uniform1f(gl.getUniformLocation(prog, 'u_toneFrom'), numParam(fill, 'toneFrom'));
    gl.uniform1f(gl.getUniformLocation(prog, 'u_toneTo'), numParam(fill, 'toneTo'));
    gl.uniform2f(gl.getUniformLocation(prog, 'u_gradDir'), gx, gy);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_gMin'), gMin);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_gSpan'), gSpan);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_gradStart'), numParam(fill, 'gradStart'));
    gl.uniform1f(gl.getUniformLocation(prog, 'u_gradEnd'), numParam(fill, 'gradEnd'));
  } else {
    if (gpu.lastSeed !== fill.seed) {
      const lutData = buildSeedLut(fill.seed);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, gpu.lutTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 256, 1, 0, gl.RGBA, gl.FLOAT, lutData);
      gpu.lastSeed = fill.seed;
    } else {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, gpu.lutTex);
    }
    const c2Raw = typeof fill.params.color2 === 'string' && /^#[0-9a-fA-F]{6}$/.test(fill.params.color2) ? fill.params.color2 : '';
    const [r2, g2, b2] = c2Raw ? hexRgbNorm(c2Raw) : [0, 0, 0];
    gl.uniform1i(gl.getUniformLocation(prog, 'u_lut'), 0);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_scale'), numParam(fill, 'scale'));
    gl.uniform1i(gl.getUniformLocation(prog, 'u_octaves'), Math.round(numParam(fill, 'octaves')));
    gl.uniform1f(gl.getUniformLocation(prog, 'u_contrast'), numParam(fill, 'contrast'));
    gl.uniform1f(gl.getUniformLocation(prog, 'u_balance'), numParam(fill, 'balance'));
    gl.uniform3f(gl.getUniformLocation(prog, 'u_color1'), r1, g1, b1);
    gl.uniform3f(gl.getUniformLocation(prog, 'u_color2'), r2, g2, b2);
    gl.uniform1i(gl.getUniformLocation(prog, 'u_hasColor2'), c2Raw ? 1 : 0);
  }

  const locOrigin = gl.getUniformLocation(prog, 'u_tileOrigin');
  const locTileH = gl.getUniformLocation(prog, 'u_tileH');

  const BATCH_SIZE = 16;
  let batch: FillTileResult[] = [];
  for (let i = 0; i < tiles.length; i++) {
    if (signal?.aborted) return false;
    const t = tiles[i];
    if (canvas.width !== t.w || canvas.height !== t.h) {
      canvas.width = t.w;
      canvas.height = t.h;
    }
    gl.viewport(0, 0, t.w, t.h);
    gl.uniform2f(locOrigin, t.x, t.y);
    gl.uniform1f(locTileH, t.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    const raw = new Uint8Array(t.w * t.h * 4);
    gl.readPixels(0, 0, t.w, t.h, gl.RGBA, gl.UNSIGNED_BYTE, raw);
    const flipped = new Uint8Array(raw.length);
    const rowBytes = t.w * 4;
    let nonEmpty = false;
    for (let y = 0; y < t.h; y++) {
      const srcOff = (t.h - 1 - y) * rowBytes;
      const dstOff = y * rowBytes;
      flipped.set(raw.subarray(srcOff, srcOff + rowBytes), dstOff);
      if (!nonEmpty) {
        for (let k = 3; k < rowBytes; k += 4) {
          if (raw[srcOff + k] > 0) {
            nonEmpty = true;
            break;
          }
        }
      }
    }
    batch.push({ col: t.col, row: t.row, px: nonEmpty ? flipped : null });
    if (batch.length >= BATCH_SIZE || i === tiles.length - 1) {
      onBatch(batch);
      batch = [];
      if (i + 1 < tiles.length) {
        await new Promise((r) => setTimeout(r, 0));
      }
    }
  }
  return true;
}

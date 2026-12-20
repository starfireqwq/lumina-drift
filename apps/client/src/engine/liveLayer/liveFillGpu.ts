/**
 * WebGL2 GPU fragment-shader fast path for procedural live fill layers (halftone & noise).
 * Produces premultiplied RGBA tiles matching `liveFill.ts` and returns null when WebGL2
 * is unavailable (Node tests, headless environments, or unsupported generators) so callers
 * seamlessly fall back to the CPU worker.
 */
import type { LiveFillParams } from '@atelier/shared';
import { FILL_PARAM_SPECS } from './liveFill';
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
uniform vec2 u_canvasSize;
uniform vec3 u_color;
uniform float u_spacing;
uniform vec2 u_rot; // cos(a), sin(a)
uniform float u_dotScale;
uniform float u_toneFrom;
uniform float u_toneTo;
uniform vec2 u_gradDir; // cos(ga), sin(ga)
uniform float u_gradStart;
uniform float u_gradEnd;
out vec4 fragColor;

void main() {
  // WebGL gl_FragCoord.y is bottom-up; flip to top-down canvas pixel center
  float px = u_tileOrigin.x + gl_FragCoord.x;
  float py = u_tileOrigin.y + (u_tileH - gl_FragCoord.y);
  float nx = px / max(1.0, u_canvasSize.x) - 0.5;
  float ny = py / max(1.0, u_canvasSize.y) - 0.5;
  float proj = nx * u_gradDir.x + ny * u_gradDir.y + 0.5;
  float span = max(0.0001, u_gradEnd - u_gradStart);
  float t = clamp((proj - u_gradStart) / span, 0.0, 1.0);
  float tone = mix(u_toneFrom, u_toneTo, t);
  if (tone <= 0.001) {
    fragColor = vec4(0.0);
    return;
  }
  float rx = px * u_rot.x + py * u_rot.y;
  float ry = -px * u_rot.y + py * u_rot.x;
  float cx = (floor(rx / u_spacing) + 0.5) * u_spacing;
  float cy = (floor(ry / u_spacing) + 0.5) * u_spacing;
  float dist = length(vec2(rx - cx, ry - cy));
  float maxR = 0.56418958 * u_spacing * u_dotScale;
  float r = sqrt(clamp(tone, 0.0, 1.0)) * maxR;
  float cov = clamp(r + 0.5 - dist, 0.0, 1.0);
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
uniform float u_seed;
uniform vec3 u_color1;
uniform vec3 u_color2;
uniform int u_hasColor2;
out vec4 fragColor;

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx + u_seed) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

void main() {
  float px = u_tileOrigin.x + gl_FragCoord.x;
  float py = u_tileOrigin.y + (u_tileH - gl_FragCoord.y);
  vec2 p = vec2(px, py) / max(1.0, u_scale);
  float amp = 0.5;
  float freq = 1.0;
  float sum = 0.0;
  float norm = 0.0;
  for (int o = 0; o < 6; o++) {
    if (o >= u_octaves) break;
    sum += valueNoise(p * freq) * amp;
    norm += amp;
    freq *= 2.0;
    amp *= 0.5;
  }
  float v = norm > 0.0 ? sum / norm : 0.0;
  v = clamp((v - 0.5) * u_contrast + 0.5 + u_balance * 0.5, 0.0, 1.0);
  if (u_hasColor2 == 1) {
    vec3 col = mix(u_color2, u_color1, v);
    fragColor = vec4(col, 1.0);
  } else {
    if (v <= 0.002) {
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
    if (!halftoneProg || !noiseProg) {
      cachedGpu = null;
      return null;
    }
    cachedGpu = { canvas, gl, halftoneProg, noiseProg };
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
    const dpi = ctx.dpi && ctx.dpi > 0 ? ctx.dpi : 300;
    const lpi = numParam(fill, 'lpi');
    const spacing = Math.max(2, dpi / Math.max(1, lpi));
    const angleRad = (numParam(fill, 'angle') * Math.PI) / 180;
    const gradRad = (numParam(fill, 'gradAngle') * Math.PI) / 180;
    gl.uniform2f(gl.getUniformLocation(prog, 'u_canvasSize'), ctx.width, ctx.height);
    gl.uniform3f(gl.getUniformLocation(prog, 'u_color'), r1, g1, b1);
    gl.uniform1f(gl.getUniformLocation(prog, 'u_spacing'), spacing);
    gl.uniform2f(gl.getUniformLocation(prog, 'u_rot'), Math.cos(angleRad), Math.sin(angleRad));
    gl.uniform1f(gl.getUniformLocation(prog, 'u_dotScale'), numParam(fill, 'dotScale'));
    gl.uniform1f(gl.getUniformLocation(prog, 'u_toneFrom'), numParam(fill, 'toneFrom'));
    gl.uniform1f(gl.getUniformLocation(prog, 'u_toneTo'), numParam(fill, 'toneTo'));
    gl.uniform2f(gl.getUniformLocation(prog, 'u_gradDir'), Math.cos(gradRad), Math.sin(gradRad));
    gl.uniform1f(gl.getUniformLocation(prog, 'u_gradStart'), numParam(fill, 'gradStart'));
    gl.uniform1f(gl.getUniformLocation(prog, 'u_gradEnd'), numParam(fill, 'gradEnd'));
  } else {
    const c2Raw = typeof fill.params.color2 === 'string' && /^#[0-9a-fA-F]{6}$/.test(fill.params.color2) ? fill.params.color2 : '';
    const [r2, g2, b2] = c2Raw ? hexRgbNorm(c2Raw) : [0, 0, 0];
    gl.uniform1f(gl.getUniformLocation(prog, 'u_scale'), numParam(fill, 'scale'));
    gl.uniform1i(gl.getUniformLocation(prog, 'u_octaves'), Math.round(numParam(fill, 'octaves')));
    gl.uniform1f(gl.getUniformLocation(prog, 'u_contrast'), numParam(fill, 'contrast'));
    gl.uniform1f(gl.getUniformLocation(prog, 'u_balance'), numParam(fill, 'balance'));
    gl.uniform1f(gl.getUniformLocation(prog, 'u_seed'), ((fill.seed >>> 0) % 10000) * 0.137);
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
    // Flip rows from bottom-up WebGL readback to top-down canvas tile order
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

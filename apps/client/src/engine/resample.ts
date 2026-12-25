import type { LiveAffine, ResampleKind } from '@atelier/shared';

/**
 * Moving, scaling, rotating and warping pixels without the softness of plain smoothing.
 *
 * Every output pixel is weighed from the source with a kernel that grows when the picture shrinks, so
 * enlarged lines stay sharp and reduced ones do not break up. Colours are weighed with premultiplied
 * alpha: no dark or light rim along transparent edges.
 */
/** Source pixels on each side that a kernel looks at, at the original size */
export const KERNEL_RADIUS: Record<ResampleKind, number> = { nearest: 0.5, linear: 1, cubic: 2, sharp: 3 };
const KIND_INDEX: Record<ResampleKind, number> = { nearest: 0, linear: 1, cubic: 2, sharp: 3 };

function invert([a, b, c, d, e, f]: LiveAffine): LiveAffine | null {
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-12) return null;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

export type ResampleRect = { x: number; y: number; w: number; h: number };

/** Weight of a source pixel `d` pixels away (the shader below uses the same formulas) */
export function kernelWeight(kind: ResampleKind, d: number): number {
  const x = Math.abs(d);
  if (kind === 'nearest') return x <= 0.5 ? 1 : 0;
  if (kind === 'linear') return Math.max(0, 1 - x);
  if (kind === 'cubic') {
    if (x >= 2) return 0;
    return x < 1 ? 1.5 * x * x * x - 2.5 * x * x + 1 : -0.5 * x * x * x + 2.5 * x * x - 4 * x + 2;
  }
  if (x >= 3) return 0;
  if (x < 1e-5) return 1;
  const p = Math.PI * x;
  return (3 * Math.sin(p) * Math.sin(p / 3)) / (p * p);
}

/** How many source pixels one output pixel spans, along the source's own axes (never below 1) */
export function footprint(inverse: LiveAffine): { x: number; y: number } {
  const span = (a: number, b: number) => {
    const n = Math.hypot(a, b);
    return n < 1.01 ? 1 : n;
  };
  return { x: span(inverse[0], inverse[2]), y: span(inverse[1], inverse[3]) };
}

/** Halvings to do first so that the kernel stays small: past 1/8 it would read thousands of pixels each time */
export function halvings(span: number): number {
  return Math.max(0, Math.ceil(Math.log2(span / 8)));
}

/** Part of the source that `out` needs, a little larger than its kernel */
export function sourceRectFor(out: ResampleRect, inverse: LiveAffine, kind: ResampleKind): ResampleRect {
  const f = footprint(inverse);
  const xs: number[] = [], ys: number[] = [];
  for (const [x, y] of [[out.x, out.y], [out.x + out.w, out.y], [out.x, out.y + out.h], [out.x + out.w, out.y + out.h]]) {
    xs.push(inverse[0] * x + inverse[2] * y + inverse[4]);
    ys.push(inverse[1] * x + inverse[3] * y + inverse[5]);
  }
  const px = Math.ceil(KERNEL_RADIUS[kind] * f.x) + 1, py = Math.ceil(KERNEL_RADIUS[kind] * f.y) + 1;
  const x = Math.floor(Math.min(...xs)) - px, y = Math.floor(Math.min(...ys)) - py;
  return { x, y, w: Math.ceil(Math.max(...xs)) + px - x, h: Math.ceil(Math.max(...ys)) + py - y };
}

const VERTEX = `#version 300 es
in vec2 aPos;
in vec2 aSrc;
uniform vec2 uOut;
out vec2 vSrc;
void main() {
  vSrc = aSrc;
  gl_Position = vec4(aPos / uOut * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uTex;
uniform int uKind;
uniform vec4 uInverse; // a, b, c, d of output to source
uniform vec2 uOffset;
uniform bool uWarp;
in vec2 vSrc;
out vec4 color;
const float PI = 3.141592653589793;
float weigh(float d) {
  float x = abs(d);
  if (uKind == 1) return max(0.0, 1.0 - x);
  if (uKind == 2) {
    if (x >= 2.0) return 0.0;
    return x < 1.0 ? (1.5 * x - 2.5) * x * x + 1.0 : ((-0.5 * x + 2.5) * x - 4.0) * x + 2.0;
  }
  if (x >= 3.0) return 0.0;
  if (x < 1e-3) return 1.0;
  float p = PI * x;
  return 3.0 * sin(p) * sin(p / 3.0) / (p * p);
}
vec4 at(ivec2 p, ivec2 size) {
  return p.x < 0 || p.y < 0 || p.x >= size.x || p.y >= size.y ? vec4(0.0) : texelFetch(uTex, p, 0);
}
void main() {
  ivec2 size = textureSize(uTex, 0);
  vec2 s;
  vec2 span;
  if (uWarp) {
    s = vSrc;
    vec2 dx = dFdx(vSrc), dy = dFdy(vSrc);
    span = vec2(length(vec2(dx.x, dy.x)), length(vec2(dx.y, dy.y)));
  } else {
    s = vec2(uInverse.x * gl_FragCoord.x + uInverse.z * gl_FragCoord.y, uInverse.y * gl_FragCoord.x + uInverse.w * gl_FragCoord.y) + uOffset;
    span = vec2(length(uInverse.xz), length(uInverse.yw));
  }
  if (uKind == 0) { color = at(ivec2(floor(s)), size); return; }
  span = vec2(span.x < 1.01 ? 1.0 : min(span.x, 16.0), span.y < 1.01 ? 1.0 : min(span.y, 16.0));
  float radius = float(uKind == 1 ? 1 : uKind == 2 ? 2 : 3);
  vec2 c = s - 0.5;
  ivec2 lo = ivec2(ceil(c - radius * span)), hi = ivec2(floor(c + radius * span));
  vec4 sum = vec4(0.0);
  float total = 0.0;
  for (int y = lo.y; y <= hi.y; y++) {
    float wy = weigh((float(y) - c.y) / span.y);
    if (wy == 0.0) continue;
    for (int x = lo.x; x <= hi.x; x++) {
      float w = wy * weigh((float(x) - c.x) / span.x);
      if (w == 0.0) continue;
      sum += at(ivec2(x, y), size) * w;
      total += w;
    }
  }
  sum /= total;
  if (uKind > 1 && span.x == 1.0 && span.y == 1.0) {
    // No halo beside a line: never past the four pixels the point lies between
    ivec2 p = ivec2(floor(c));
    vec4 a = at(p, size), b = at(p + ivec2(1, 0), size), d = at(p + ivec2(0, 1), size), e = at(p + ivec2(1, 1), size);
    sum = clamp(sum, min(min(a, b), min(d, e)), max(max(a, b), max(d, e)));
  }
  float alpha = clamp(sum.a, 0.0, 1.0);
  color = vec4(clamp(sum.rgb, 0.0, alpha), alpha);
}`;

const OUT_SIDE = 2048;

interface Gpu {
  gl: WebGL2RenderingContext;
  canvas: HTMLCanvasElement;
  program: WebGLProgram;
  uniforms: Record<'uTex' | 'uKind' | 'uInverse' | 'uOffset' | 'uWarp' | 'uOut', WebGLUniformLocation | null>;
  buffer: WebGLBuffer;
  /** Largest picture handed over in one piece */
  limit: number;
  samples: number;
}

let shared: Gpu | null | undefined;
let idle: ReturnType<typeof setTimeout> | null = null;

function openGpu(): Gpu | null {
  if (shared && !shared.gl.isContextLost()) return shared;
  // One that failed stays failed; one that was lost is made again
  if (shared === null || typeof document === 'undefined') return null;
  shared = null;
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, preserveDrawingBuffer: false });
  if (!gl) return null;
  const program = gl.createProgram()!;
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.bindAttribLocation(program, 0, 'aPos');
  gl.bindAttribLocation(program, 1, 'aSrc');
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn('[resample] shader', gl.getProgramInfoLog(program));
    return null;
  }
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  shared = {
    gl, canvas, program, buffer: gl.createBuffer()!,
    uniforms: { uTex: uniform('uTex'), uKind: uniform('uKind'), uInverse: uniform('uInverse'), uOffset: uniform('uOffset'), uWarp: uniform('uWarp'), uOut: uniform('uOut') },
    limit: Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), 8192),
    samples: Math.min(4, gl.getParameter(gl.MAX_SAMPLES)),
  };
  return shared;
}

/** The context holds a drawing surface: give it back when nothing was transformed for a while */
function closeLater() {
  if (idle !== null) clearTimeout(idle);
  idle = setTimeout(() => {
    idle = null;
    shared?.gl.getExtension('WEBGL_lose_context')?.loseContext();
    shared = undefined;
  }, 60_000);
}

function makeCanvas(w: number, h: number) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas;
}

function halve(source: HTMLCanvasElement, x: number, y: number): HTMLCanvasElement {
  const out = makeCanvas(Math.max(1, Math.ceil(source.width / x)), Math.max(1, Math.ceil(source.height / y)));
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, source.width / x, source.height / y);
  return out;
}

function upload(gpu: Gpu, source: HTMLCanvasElement): WebGLTexture {
  const { gl } = gpu;
  const texture = gl.createTexture()!;
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
  return texture;
}

/** Output rows run downwards like the canvas: the surface is flipped once, when it is copied out */
function begin(gpu: Gpu, w: number, h: number, kind: ResampleKind, warp: boolean, vertices: Float32Array) {
  const { gl, canvas, uniforms } = gpu;
  if (canvas.width < w || canvas.height < h) {
    canvas.width = Math.max(canvas.width, w);
    canvas.height = Math.max(canvas.height, h);
  }
  gl.useProgram(gpu.program);
  gl.disable(gl.BLEND);
  gl.disable(gl.CULL_FACE);
  gl.viewport(0, 0, w, h);
  gl.uniform1i(uniforms.uTex, 0);
  gl.uniform1i(uniforms.uKind, KIND_INDEX[kind]);
  gl.uniform1i(uniforms.uWarp, warp ? 1 : 0);
  gl.uniform2f(uniforms.uOut, w, h);
  gl.bindBuffer(gl.ARRAY_BUFFER, gpu.buffer);
  gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STREAM_DRAW);
  gl.enableVertexAttribArray(0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
}

/** Row 0 of the surface is its lowest: copied out upside down it is the picture's first */
function copyOut(gpu: Gpu, into: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  into.save();
  into.imageSmoothingEnabled = false;
  into.setTransform(1, 0, 0, -1, x, y + h);
  into.drawImage(gpu.canvas, 0, gpu.canvas.height - h, w, h, 0, 0, w, h);
  into.restore();
}

/**
 * Calls `piece` with parts of the placed picture that together cover `out`. `matrix` maps source pixels
 * to the output. The canvas passed on is reused for the next part. False: nothing drawn, use plain smoothing.
 */
export function resamplePieces(
  source: HTMLCanvasElement, matrix: LiveAffine, out: ResampleRect, kind: ResampleKind,
  piece: (canvas: HTMLCanvasElement, x: number, y: number) => void, side = OUT_SIDE,
): boolean {
  const gpu = openGpu();
  let inverse = invert(matrix);
  if (!gpu || !inverse || !source.width || !source.height) return false;
  const { gl } = gpu;
  let from = source;
  if (kind !== 'nearest') {
    const f = footprint(inverse);
    const nx = 2 ** halvings(f.x), ny = 2 ** halvings(f.y);
    for (let x = nx, y = ny; x > 1 || y > 1; x = Math.max(1, x / 2), y = Math.max(1, y / 2)) {
      const next = halve(from, x > 1 ? 2 : 1, y > 1 ? 2 : 1);
      if (from !== source) from.width = from.height = 0;
      from = next;
    }
    inverse = [inverse[0] / nx, inverse[1] / ny, inverse[2] / nx, inverse[3] / ny, inverse[4] / nx, inverse[5] / ny];
  }
  const m = inverse;
  const whole = from.width <= gpu.limit && from.height <= gpu.limit ? upload(gpu, from) : null;
  const buffer = makeCanvas(1, 1);
  const paint = buffer.getContext('2d')!;
  const draw = (r: ResampleRect): void => {
    const need = sourceRectFor(r, m, kind);
    const x0 = Math.max(0, need.x), y0 = Math.max(0, need.y);
    const x1 = Math.min(from.width, need.x + need.w), y1 = Math.min(from.height, need.y + need.h);
    if (x1 <= x0 || y1 <= y0) return;
    let texture = whole;
    let ox = 0, oy = 0;
    if (!texture) {
      if ((x1 - x0 > gpu.limit || y1 - y0 > gpu.limit) && (r.w > 1 || r.h > 1)) {
        const w = Math.ceil(r.w / 2), h = Math.ceil(r.h / 2);
        for (const [x, y, pw, ph] of [[0, 0, w, h], [w, 0, r.w - w, h], [0, h, w, r.h - h], [w, h, r.w - w, r.h - h]]) {
          if (pw > 0 && ph > 0) draw({ x: r.x + x, y: r.y + y, w: pw, h: ph });
        }
        return;
      }
      const part = makeCanvas(x1 - x0, y1 - y0);
      part.getContext('2d')!.drawImage(from, -x0, -y0);
      texture = upload(gpu, part);
      part.width = part.height = 0;
      ox = x0;
      oy = y0;
    }
    begin(gpu, r.w, r.h, kind, false, new Float32Array([0, 0, 0, 0, r.w, 0, 0, 0, 0, r.h, 0, 0, r.w, r.h, 0, 0]));
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform4f(gpu.uniforms.uInverse, m[0], m[1], m[2], m[3]);
    gl.uniform2f(gpu.uniforms.uOffset, m[0] * r.x + m[2] * r.y + m[4] - ox, m[1] * r.x + m[3] * r.y + m[5] - oy);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (texture !== whole) gl.deleteTexture(texture);
    if (buffer.width !== r.w || buffer.height !== r.h) {
      buffer.width = r.w;
      buffer.height = r.h;
    } else paint.clearRect(0, 0, r.w, r.h);
    copyOut(gpu, paint, 0, 0, r.w, r.h);
    piece(buffer, r.x, r.y);
  };
  try {
    for (let y = 0; y < out.h; y += side) {
      for (let x = 0; x < out.w; x += side) {
        draw({ x: out.x + x, y: out.y + y, w: Math.min(side, out.w - x), h: Math.min(side, out.h - y) });
      }
    }
    return !gl.isContextLost();
  } finally {
    if (whole) gl.deleteTexture(whole);
    if (from !== source) from.width = from.height = 0;
    buffer.width = buffer.height = 0;
    closeLater();
  }
}

/** The part `out` of the placed picture as one canvas, or null where the GPU cannot do it */
export function resampleToCanvas(source: HTMLCanvasElement, matrix: LiveAffine, out: ResampleRect, kind: ResampleKind): HTMLCanvasElement | null {
  const result = makeCanvas(out.w, out.h);
  const ctx = result.getContext('2d')!;
  if (resamplePieces(source, matrix, out, kind, (canvas, x, y) => ctx.drawImage(canvas, x - out.x, y - out.y))) return result;
  result.width = result.height = 0;
  return null;
}

/**
 * Triangles of a grid. `vertices` holds x, y on the output (relative to its corner) and x, y in source
 * pixels, three vertices a triangle. Outer edges are smoothed; null where the GPU cannot do it.
 */
export function resampleTriangles(source: HTMLCanvasElement, vertices: Float32Array, w: number, h: number, kind: ResampleKind): HTMLCanvasElement | null {
  const gpu = openGpu();
  if (!gpu || source.width > gpu.limit || source.height > gpu.limit || !source.width || !source.height || !vertices.length) return null;
  const { gl } = gpu;
  const result = makeCanvas(w, h);
  const ctx = result.getContext('2d')!;
  const texture = upload(gpu, source);
  const frame = gl.createFramebuffer();
  const color = gl.createRenderbuffer();
  const moved = new Float32Array(vertices);
  try {
    for (let y = 0; y < h; y += OUT_SIDE) {
      for (let x = 0; x < w; x += OUT_SIDE) {
        const pw = Math.min(OUT_SIDE, w - x), ph = Math.min(OUT_SIDE, h - y);
        for (let i = 0; i < moved.length; i += 4) {
          moved[i] = vertices[i] - x;
          moved[i + 1] = vertices[i + 1] - y;
        }
        begin(gpu, pw, ph, kind, true, moved);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
        gl.bindRenderbuffer(gl.RENDERBUFFER, color);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, gpu.samples, gl.RGBA8, pw, ph);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        // A fold lies over what is under it
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.drawArrays(gl.TRIANGLES, 0, moved.length / 4);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, frame);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
        gl.blitFramebuffer(0, 0, pw, ph, 0, 0, pw, ph, gl.COLOR_BUFFER_BIT, gl.NEAREST);
        copyOut(gpu, ctx, x, y, pw, ph);
      }
    }
    if (!gl.isContextLost()) return result;
    result.width = result.height = 0;
    return null;
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(frame);
    gl.deleteRenderbuffer(color);
    gl.deleteTexture(texture);
    closeLater();
  }
}

const KIND_KEY = 'lumina_resample_kind_v1';

/** What the transform tools use; each remembers its own last choice */
export function resampleChoice(tool: 'transform' | 'warp'): ResampleKind {
  try {
    const kind = JSON.parse(localStorage.getItem(KIND_KEY) || '{}')[tool];
    if (kind in KIND_INDEX) return kind;
  } catch { /* the default */ }
  return 'cubic';
}

export function chooseResample(tool: 'transform' | 'warp', kind: ResampleKind): void {
  try {
    localStorage.setItem(KIND_KEY, JSON.stringify({ transform: resampleChoice('transform'), warp: resampleChoice('warp'), [tool]: kind }));
  } catch { /* only for this time */ }
}

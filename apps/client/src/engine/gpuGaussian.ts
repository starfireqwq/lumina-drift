/**
 * 高斯模糊 on the GPU (WebGL2 on an OffscreenCanvas, so it runs inside the filter worker). The same
 * two passes and kernel as applyGaussianBlur in @atelier/shared: a horizontal pass rounded to whole
 * bytes, then a vertical pass, both clamping at the picture's edges. Big pictures go through in
 * horizontal strips (each with the kernel's reach of extra rows above and below), so a strip never
 * needs a texture taller than the GPU allows. Returns null when WebGL2 is missing or fails; the
 * caller then runs the CPU version.
 */

const VERTEX = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }`;

/** Pass 1: rows, read from an RGBA8UI texture, rounded into an RGBA8UI target */
const HORIZONTAL = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform usampler2D u_src;
uniform float u_w[33];
uniform int u_rad;
out uvec4 o_color;
void main() {
  ivec2 size = textureSize(u_src, 0);
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 sum = vec4(texelFetch(u_src, p, 0)) * u_w[0];
  for (int k = 1; k <= 32; k++) {
    if (k > u_rad) break;
    vec4 l = vec4(texelFetch(u_src, ivec2(max(p.x - k, 0), p.y), 0));
    vec4 r = vec4(texelFetch(u_src, ivec2(min(p.x + k, size.x - 1), p.y), 0));
    sum += (l + r) * u_w[k];
  }
  o_color = uvec4(floor(sum + 0.5));
}`;

/** Pass 2: columns of the rounded rows, written as bytes (k / 255 lands exactly on byte k) */
const VERTICAL = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform usampler2D u_src;
uniform float u_w[33];
uniform int u_rad;
uniform int u_offset;
out vec4 o_color;
void main() {
  ivec2 size = textureSize(u_src, 0);
  ivec2 p = ivec2(int(gl_FragCoord.x), int(gl_FragCoord.y) + u_offset);
  vec4 sum = vec4(texelFetch(u_src, p, 0)) * u_w[0];
  for (int k = 1; k <= 32; k++) {
    if (k > u_rad) break;
    vec4 u = vec4(texelFetch(u_src, ivec2(p.x, max(p.y - k, 0)), 0));
    vec4 d = vec4(texelFetch(u_src, ivec2(p.x, min(p.y + k, size.y - 1)), 0));
    sum += (u + d) * u_w[k];
  }
  o_color = floor(sum + 0.5) / 255.0;
}`;

const kernelRadius = (radius: number) => Math.max(1, Math.min(32, Math.round(radius)));

/** The kernel applyGaussianBlur uses: half of it (centre first), as 32-bit floats */
export function gaussianHalfKernel(radius: number) {
  const rad = kernelRadius(radius);
  const sigma = Math.max(0.5, rad / 2.5);
  const twoSigmaSq = 2 * sigma * sigma;
  const full = new Float32Array(rad * 2 + 1);
  let sum = 0;
  for (let i = -rad; i <= rad; i++) {
    const w = Math.exp(-(i * i) / twoSigmaSq);
    full[i + rad] = w;
    sum += w;
  }
  for (let i = 0; i < full.length; i++) full[i] /= sum;
  const half = new Float32Array(33);
  for (let k = 0; k <= rad; k++) half[k] = full[rad + k];
  return { rad, half };
}

type Program = { program: WebGLProgram; src: WebGLUniformLocation | null; w: WebGLUniformLocation | null; rad: WebGLUniformLocation | null; offset: WebGLUniformLocation | null };
type State = { gl: WebGL2RenderingContext; horizontal: Program; vertical: Program; vao: WebGLVertexArrayObject; maxSize: number };

let state: State | null | undefined;

function compile(gl: WebGL2RenderingContext, fragment: string): Program | null {
  const shader = (type: number, source: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, source);
    gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
  };
  const vs = shader(gl.VERTEX_SHADER, VERTEX);
  const fs = shader(gl.FRAGMENT_SHADER, fragment);
  if (!vs || !fs) return null;
  const program = gl.createProgram()!;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.bindAttribLocation(program, 0, 'a_pos');
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  return {
    program,
    src: gl.getUniformLocation(program, 'u_src'),
    w: gl.getUniformLocation(program, 'u_w'),
    rad: gl.getUniformLocation(program, 'u_rad'),
    offset: gl.getUniformLocation(program, 'u_offset'),
  };
}

function setup(): State | null {
  if (state !== undefined) return state && !state.gl.isContextLost() ? state : null;
  state = null;
  try {
    if (typeof OffscreenCanvas === 'undefined') return null;
    const gl = new OffscreenCanvas(1, 1).getContext('webgl2', {
      alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false,
    }) as WebGL2RenderingContext | null;
    if (!gl) return null;
    const horizontal = compile(gl, HORIZONTAL);
    const vertical = compile(gl, VERTICAL);
    if (!horizontal || !vertical) return null;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
    state = { gl, horizontal, vertical, vao, maxSize: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number };
  } catch {
    state = null;
  }
  return state;
}

function texture(gl: WebGL2RenderingContext, format: number, width: number, height: number, data: Uint8Array | null) {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height);
  if (data) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA_INTEGER, gl.UNSIGNED_BYTE, data);
  return tex;
}

/** ms per pixel for moving it to the GPU and back, and per kernel read; null = not measured yet */
let cost: { move: number; read: number } | null = null;
/** How the last sizeable blur compared with what `cost` said */
let correction = 1;
const PROBE_W = 1024;
const PROBE_H = 512;

const taps = (radius: number) => kernelRadius(radius) * 2 + 1;
const expectedMs = (pixels: number, radius: number) => (cost ? pixels * (cost.move + cost.read * taps(radius)) : Infinity);

/** About how long gpuGaussianBlur takes for this size here, from small trials and the last blur; Infinity without a GPU */
export function gpuGaussianMs(width: number, height: number, radius: number): number {
  const s = setup();
  if (!s || width > s.maxSize) return Infinity;
  if (!cost) {
    const probe = new Uint8Array(PROBE_W * PROBE_H * 4);
    const time = (r: number) => {
      const started = performance.now();
      return gpuGaussianBlur(probe, PROBE_W, PROBE_H, r) ? performance.now() - started : NaN;
    };
    time(1); // compiles the shaders
    const least = Math.min(time(1), time(1));
    const most = Math.min(time(32), time(32));
    if (Number.isNaN(least + most)) return Infinity;
    const read = Math.max(0, most - least) / (taps(32) - taps(1));
    cost = { move: Math.max(0.01, least - read * taps(1)) / (PROBE_W * PROBE_H), read: read / (PROBE_W * PROBE_H) };
  }
  return expectedMs(width * height, radius) * correction;
}

/** Rows per strip (plus the reach above and below): about 50 MB of textures for a 6000-wide picture */
const STRIP_ROWS = 2048;

/**
 * Premultiplied RGBA in, blurred RGBA out (no selection mask: the caller blends that in), or null
 * when the GPU can't do it here.
 */
export function gpuGaussianBlur(pixels: Uint8Array, width: number, height: number, radius: number): Uint8Array | null {
  if (width < 1 || height < 1 || pixels.length < width * height * 4) return null;
  const s = setup();
  if (!s) return null;
  const { gl } = s;
  const { rad, half } = gaussianHalfKernel(radius);
  const rows = Math.min(STRIP_ROWS, s.maxSize - rad * 2);
  if (width > s.maxSize || rows < 1) return null;
  const started = performance.now();
  const output = new Uint8Array(width * height * 4);
  const fbo = gl.createFramebuffer();
  const made: WebGLTexture[] = [];
  try {
    gl.bindVertexArray(s.vao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    for (const p of [s.horizontal, s.vertical]) {
      gl.useProgram(p.program);
      gl.uniform1i(p.src, 0);
      gl.uniform1fv(p.w, half);
      gl.uniform1i(p.rad, rad);
    }
    gl.activeTexture(gl.TEXTURE0);
    for (let y0 = 0; y0 < height; y0 += rows) {
      const y1 = Math.min(height, y0 + rows);
      const top = Math.max(0, y0 - rad);
      const bottom = Math.min(height, y1 + rad);
      const h = bottom - top;
      const source = texture(gl, gl.RGBA8UI, width, h, pixels.subarray(top * width * 4, bottom * width * 4));
      const across = texture(gl, gl.RGBA8UI, width, h, null);
      made.push(source, across);
      // Pass 1 over every row of the strip
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, across, 0);
      gl.viewport(0, 0, width, h);
      gl.useProgram(s.horizontal.program);
      gl.bindTexture(gl.TEXTURE_2D, source);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      // Pass 2 only for the strip's own rows
      const out = gl.createTexture()!;
      made.push(out);
      gl.bindTexture(gl.TEXTURE_2D, out);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, y1 - y0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
      gl.viewport(0, 0, width, y1 - y0);
      gl.useProgram(s.vertical.program);
      gl.uniform1i(s.vertical.offset, y0 - top);
      gl.bindTexture(gl.TEXTURE_2D, across);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.readPixels(0, 0, width, y1 - y0, gl.RGBA, gl.UNSIGNED_BYTE, output.subarray(y0 * width * 4, y1 * width * 4));
      for (const t of made.splice(0)) gl.deleteTexture(t);
    }
    if (gl.getError() !== gl.NO_ERROR || gl.isContextLost()) return null;
    // Small pictures say little about big ones (their fixed cost weighs more)
    if (cost && width * height >= PROBE_W * PROBE_H * 2) {
      correction = Math.max(0.1, Math.min(10, (performance.now() - started) / expectedMs(width * height, radius)));
    }
    return output;
  } catch {
    return null;
  } finally {
    for (const t of made) gl.deleteTexture(t);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
  }
}

let floatPass: Program | undefined;

/** Keep both passes in RGBA32F so even the bright end retains the full UNORM16 range. */
export function gpuGaussianBlur16(rgba16: Uint16Array, width: number, height: number, radius: number): Uint16Array | null {
  const s = setup();
  if (!s || width < 1 || height < 1 || Math.max(width, height) > s.maxSize ||
      rgba16.length !== width * height * 4) return null;
  const { gl } = s;
  const textures: WebGLTexture[] = [];
  let fbo: WebGLFramebuffer | null = null;
  try {
    if (!gl.getExtension('EXT_color_buffer_float')) return null;
    floatPass ??= compile(gl, `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D u_src;
uniform int u_rad;
uniform int u_offset;
uniform float u_w[33];
out vec4 color;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 end = textureSize(u_src, 0) - 1;
  ivec2 stepDir = ivec2(1 - u_offset, u_offset);
  vec4 sum = texelFetch(u_src, p, 0) * u_w[0];
  for (int k = 1; k <= u_rad; ++k) {
    sum += (texelFetch(u_src, max(p - k * stepDir, ivec2(0)), 0)
          + texelFetch(u_src, min(p + k * stepDir, end), 0)) * u_w[k];
  }
  color = sum;
}`) ?? undefined;
    if (!floatPass) return null;
    fbo = gl.createFramebuffer();
    if (!fbo) return null;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.bindVertexArray(s.vao);
    gl.activeTexture(gl.TEXTURE0);
    const buf = Float32Array.from(rgba16);
    for (let i = 0; i < 2; i++) {
      const tex = gl.createTexture();
      if (!tex) return null;
      textures.push(tex);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, i ? null : buf);
    }
    const { rad, half } = gaussianHalfKernel(radius);
    gl.viewport(0, 0, width, height);
    gl.useProgram(floatPass.program);
    gl.uniform1i(floatPass.src, 0);
    gl.uniform1i(floatPass.rad, rad);
    gl.uniform1fv(floatPass.w, half);
    for (let pass = 0; pass < 2; pass++) {
      gl.bindTexture(gl.TEXTURE_2D, textures[pass]);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, textures[1 - pass], 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
      gl.uniform1i(floatPass.offset, pass);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, buf);
    if (gl.getError() !== gl.NO_ERROR || gl.isContextLost()) return null;
    return Uint16Array.from(buf, v => Math.min(65535, Math.max(0, Math.round(v))));
  } catch {
    return null;
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
    for (const tex of textures) gl.deleteTexture(tex);
  }
}

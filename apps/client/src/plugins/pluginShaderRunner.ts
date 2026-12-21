import type { FilterValues } from '@atelier/shared';
import type { FilterResult } from '../engine/filterWorkerClient';
import type { PluginFilterDeclaration, PluginFilterParam } from './pluginApi';

export const MAX_PLUGIN_SHADER_BYTES = 32 * 1024;

const FORBIDDEN_GLSL_PATTERNS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  { pattern: /^\s*#\s*version\b/m, reason: 'Do not include #version; the sandbox manages shader headers.' },
  { pattern: /^\s*#\s*extension\b/m, reason: '#extension directives are disallowed in sandboxed shader plugins.' },
  { pattern: /^\s*#\s*pragma\b/m, reason: '#pragma directives are disallowed in sandboxed shader plugins.' },
  { pattern: /^\s*#\s*include\b/m, reason: '#include directives are disallowed in sandboxed shader plugins.' },
  { pattern: /\bwhile\s*\(/, reason: 'while loops are disallowed in sandboxed GLSL filters; use bounded for loops.' },
  { pattern: /\bdo\s*\{/, reason: 'do-while loops are disallowed in sandboxed GLSL filters; use bounded for loops.' },
  { pattern: /\bfor\s*\(\s*;\s*;\s*\)/, reason: 'Unbounded for(;;) loops are disallowed in sandboxed GLSL filters.' },
];

const ENTRY_LUMINA_FILTER_RE = /\bvec4\s+luminaFilter\s*\(\s*vec2\s+\w+\s*,\s*vec4\s+\w+\s*\)/;
const ENTRY_MAIN_RE = /\bvoid\s+main\s*\(\s*(?:void\s*)?\)/;

/**
 * Validates user/community GLSL fragment shader source before installation or execution.
 * Throws a descriptive Error if any sandbox rule is violated.
 */
export function validatePluginGlsl(source: string): string {
  if (typeof source !== 'string' || !source.trim()) {
    throw new Error('GLSL fragmentShader must be a non-empty string.');
  }
  const byteLength = new TextEncoder().encode(source).byteLength;
  if (byteLength > MAX_PLUGIN_SHADER_BYTES) {
    throw new Error(`GLSL fragmentShader exceeds ${Math.round(MAX_PLUGIN_SHADER_BYTES / 1024)} KiB limit.`);
  }
  for (const rule of FORBIDDEN_GLSL_PATTERNS) {
    if (rule.pattern.test(source)) {
      throw new Error(rule.reason);
    }
  }
  if (!ENTRY_LUMINA_FILTER_RE.test(source) && !ENTRY_MAIN_RE.test(source)) {
    throw new Error('GLSL fragmentShader must define "vec4 luminaFilter(vec2 uv, vec4 color)" or "void main()".');
  }
  return source;
}

function uniformDeclarationForParam(param: PluginFilterParam): string {
  const safeKey = param.key.replace(/[^A-Za-z0-9_]/g, '_');
  if (param.kind === 'color') {
    return `uniform vec4 u_${safeKey};`;
  }
  return `uniform float u_${safeKey};`;
}

/**
 * Builds the complete sandboxed GLSL ES 1.00 fragment shader source from a plugin filter declaration.
 */
export function buildPluginFragmentShader(
  source: string,
  params: readonly PluginFilterParam[],
): string {
  validatePluginGlsl(source);
  const paramUniforms = params.map(uniformDeclarationForParam).join('\n');
  const hasMain = ENTRY_MAIN_RE.test(source);
  const wrapper = hasMain
    ? ''
    : `
void main() {
  vec4 src = texture2D(u_image, v_uv);
  vec4 outColor = luminaFilter(v_uv, src);
  gl_FragColor = clamp(outColor, 0.0, 1.0);
}
`;
  return `precision highp float;
varying vec2 v_uv;
uniform sampler2D u_image;
uniform vec2 u_resolution;
uniform vec2 u_texelSize;
${paramUniforms}

${source}
${wrapper}`;
}

const VERTEX_SHADER_SOURCE = `attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

function parseHexToRgba01(value: unknown, fallback = '#ffffff'): [number, number, number, number] {
  const raw = typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value.trim()) ? value.trim() : fallback;
  const n = parseInt(raw.slice(1), 16);
  return [
    ((n >> 16) & 0xff) / 255,
    ((n >> 8) & 0xff) / 255,
    (n & 0xff) / 255,
    1.0,
  ];
}

function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Failed to allocate WebGL shader.');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) || 'Unknown GLSL compilation error';
    gl.deleteShader(shader);
    throw new Error(`GLSL compilation failed: ${info.trim()}`);
  }
  return shader;
}

export interface RunPluginGlslFilterOptions {
  decl: PluginFilterDeclaration;
  pixels: Uint8Array;
  width: number;
  height: number;
  values: FilterValues;
  mask?: Uint8Array | null;
}

/**
 * Executes a declared GLSL fragment shader filter on an offscreen WebGL surface with full cleanup
 * and selection-mask blending.
 */
export function runPluginGlslFilter(options: RunPluginGlslFilterOptions): FilterResult {
  const { decl, pixels, width, height, values, mask } = options;
  if (!decl.fragmentShader) {
    throw new Error(`GLSL filter "${decl.id}" is missing fragmentShader source.`);
  }
  if (width <= 0 || height <= 0 || pixels.byteLength < width * height * 4) {
    throw new Error('Invalid pixel buffer dimensions for GLSL filter.');
  }

  const fragmentSource = buildPluginFragmentShader(decl.fragmentShader, decl.params);
  if (typeof document === 'undefined') {
    throw new Error('WebGL offscreen canvas is unavailable in this environment.');
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const gl = (
    canvas.getContext('webgl2', { premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false }) ??
    canvas.getContext('webgl', { premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false })
  ) as WebGLRenderingContext | null;
  if (!gl) {
    throw new Error('WebGL context is unavailable for GLSL plugin filter.');
  }

  let vert: WebGLShader | null = null;
  let frag: WebGLShader | null = null;
  let program: WebGLProgram | null = null;
  let buffer: WebGLBuffer | null = null;
  let texture: WebGLTexture | null = null;

  try {
    vert = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
    frag = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
    program = gl.createProgram();
    if (!program) throw new Error('Failed to create WebGL program.');
    gl.attachShader(program, vert);
    gl.attachShader(program, frag);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) || 'Unknown WebGL link error';
      throw new Error(`GLSL program link failed: ${log.trim()}`);
    }

    gl.viewport(0, 0, width, height);
    gl.useProgram(program);

    buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );
    const posLoc = gl.getAttribLocation(program, 'a_pos');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      width,
      height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      pixels,
    );

    const imgLoc = gl.getUniformLocation(program, 'u_image');
    if (imgLoc) gl.uniform1i(imgLoc, 0);
    const resLoc = gl.getUniformLocation(program, 'u_resolution');
    if (resLoc) gl.uniform2f(resLoc, width, height);
    const texelLoc = gl.getUniformLocation(program, 'u_texelSize');
    if (texelLoc) gl.uniform2f(texelLoc, 1 / width, 1 / height);

    for (const param of decl.params) {
      const safeKey = param.key.replace(/[^A-Za-z0-9_]/g, '_');
      const loc = gl.getUniformLocation(program, `u_${safeKey}`);
      if (!loc) continue;
      const rawVal = values[param.key];
      if (param.kind === 'color') {
        const [r, g, b, a] = parseHexToRgba01(rawVal, param.initial);
        gl.uniform4f(loc, r, g, b, a);
      } else if (param.kind === 'toggle') {
        const bVal = typeof rawVal === 'boolean' ? rawVal : param.initial;
        gl.uniform1f(loc, bVal ? 1.0 : 0.0);
      } else if (param.kind === 'select') {
        const strVal = typeof rawVal === 'string' ? rawVal : param.initial;
        const idx = Math.max(0, param.options.findIndex((o) => o.value === strVal));
        gl.uniform1f(loc, idx);
      } else {
        const numVal = typeof rawVal === 'number' && Number.isFinite(rawVal) ? rawVal : param.initial;
        gl.uniform1f(loc, Math.max(param.min, Math.min(param.max, numVal)));
      }
    }

    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    const output = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, output);

    // Apply selection mask blending when a mask is active
    if (mask && mask.length === width * height) {
      for (let i = 0; i < width * height; i++) {
        const m = mask[i];
        if (m === 255) continue;
        const p = i * 4;
        if (m === 0) {
          output[p] = pixels[p];
          output[p + 1] = pixels[p + 1];
          output[p + 2] = pixels[p + 2];
          output[p + 3] = pixels[p + 3];
        } else {
          const t = m / 255;
          const inv = 1 - t;
          output[p] = Math.round(pixels[p] * inv + output[p] * t);
          output[p + 1] = Math.round(pixels[p + 1] * inv + output[p + 1] * t);
          output[p + 2] = Math.round(pixels[p + 2] * inv + output[p + 2] * t);
          output[p + 3] = Math.round(pixels[p + 3] * inv + output[p + 3] * t);
        }
      }
    }

    return { output };
  } finally {
    if (texture) gl.deleteTexture(texture);
    if (buffer) gl.deleteBuffer(buffer);
    if (program) gl.deleteProgram(program);
    if (vert) gl.deleteShader(vert);
    if (frag) gl.deleteShader(frag);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    canvas.width = 0;
    canvas.height = 0;
  }
}

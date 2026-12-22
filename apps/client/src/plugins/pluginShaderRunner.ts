import type { FilterValues } from '@atelier/shared';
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
  // The plugin always works in whole-canvas coordinates and straight colour. Its reads and its position go
  // through the helpers below, so a big canvas can be worked on in overlapping tiles without it noticing.
  const body = source
    .replace(/\btexture2D\b/g, 'lumina_texture2D')
    .replace(/\btexture2DProj\b/g, 'lumina_texture2DProj')
    .replace(/\bgl_FragCoord\b/g, 'lumina_fragCoord')
    .replace(ENTRY_MAIN_RE, 'void lumina_pluginMain()');
  return `precision highp float;
uniform sampler2D u_image;
uniform vec2 u_resolution;
uniform vec2 u_texelSize;
uniform vec2 lumina_region;
uniform vec2 lumina_scale;
uniform vec2 lumina_core;
uniform vec4 lumina_tile;
vec2 v_uv;
vec4 lumina_fragCoord;
${paramUniforms}

vec4 lumina_texture2D(sampler2D image, vec2 uv) {
  vec2 at = (uv * u_resolution - lumina_region) * lumina_scale - lumina_tile.xy;
  vec4 c = texture2D(image, at / lumina_tile.zw);
  return c.a > 0.0 ? vec4(min(c.rgb / c.a, 1.0), c.a) : vec4(0.0);
}
vec4 lumina_texture2D(sampler2D image, vec2 uv, float bias) { return lumina_texture2D(image, uv); }
vec4 lumina_texture2DProj(sampler2D image, vec3 p) { return lumina_texture2D(image, p.xy / p.z); }
vec4 lumina_texture2DProj(sampler2D image, vec4 p) { return lumina_texture2D(image, p.xy / p.w); }

${body}

void main() {
  vec2 at = lumina_region + (floor(gl_FragCoord.xy) + 0.5 + lumina_core) / lumina_scale;
  v_uv = at / u_resolution;
  lumina_fragCoord = vec4(at, gl_FragCoord.zw);
${hasMain
    ? '  lumina_pluginMain();\n  vec4 result = clamp(gl_FragColor, 0.0, 1.0);'
    : '  vec4 result = clamp(luminaFilter(v_uv, lumina_texture2D(u_image, v_uv)), 0.0, 1.0);'}
  gl_FragColor = vec4(result.rgb * result.a, result.a);
}
`;
}

/** A shader that only uses its own pixel can be cut anywhere; one that reads the picture must say how far */
export const readsImage = (source: string) => /\bu_image\b/.test(source);

const VERTEX_SHADER_SOURCE = `attribute vec2 a_pos;
void main() {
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

/** Where the pixels handed over sit on the canvas (canvas pixels); the pixels may be a smaller copy of that area */
export interface FilterRegion {
  x: number;
  y: number;
  w: number;
  h: number;
  canvasWidth: number;
  canvasHeight: number;
}

export interface FilterTile {
  /** The part this pass works out, in source pixels */
  core: { x: number; y: number; w: number; h: number };
  /** The part it needs to read for that */
  read: { x: number; y: number; w: number; h: number };
}

/** Longest side worked on in one go when the shader's reach is known: short enough not to hold up the page */
const COMFORTABLE_SIDE = 2048;

/** Cuts `area` into tiles whose reads (the tile plus `pad` on each side) are at most `maxSide` long */
export function planFilterTiles(
  width: number, height: number, area: FilterTile['core'], pad: number, maxSide: number,
): FilterTile[] {
  const step = maxSide - pad * 2;
  if (step < 1) throw new Error('This filter reads farther than the graphics card allows.');
  const tiles: FilterTile[] = [];
  for (let y = area.y; y < area.y + area.h; y += step) {
    for (let x = area.x; x < area.x + area.w; x += step) {
      const core = { x, y, w: Math.min(step, area.x + area.w - x), h: Math.min(step, area.y + area.h - y) };
      const left = Math.max(0, x - pad);
      const top = Math.max(0, y - pad);
      tiles.push({
        core,
        read: { x: left, y: top, w: Math.min(width, x + core.w + pad) - left, h: Math.min(height, y + core.h + pad) - top },
      });
    }
  }
  return tiles;
}

/** The biggest square up to `side` long around `bounds` (inclusive), or null when the bounds are bigger than that */
export function windowAround(
  bounds: { minX: number; minY: number; maxX: number; maxY: number }, width: number, height: number, side: number,
) {
  const w = bounds.maxX - bounds.minX + 1;
  const h = bounds.maxY - bounds.minY + 1;
  if (w > side || h > side) return null;
  const ww = Math.min(side, width);
  const wh = Math.min(side, height);
  return {
    x: Math.max(0, Math.min(width - ww, Math.round(bounds.minX + w / 2 - ww / 2))),
    y: Math.max(0, Math.min(height - wh, Math.round(bounds.minY + h / 2 - wh / 2))),
    w: ww,
    h: wh,
  };
}

function maskBounds(mask: Uint8Array, width: number, height: number) {
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!mask[y * width + x]) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      maxY = y;
    }
  }
  return maxX < 0 ? null : { minX, minY, maxX, maxY };
}

/** The shader has to see the whole picture and the picture is bigger than the graphics card can hold */
export class FilterTooLargeError extends Error {
  constructor() {
    super('The picture is too large for a filter that reads all of it at once.');
    this.name = 'FilterTooLargeError';
  }
}

export interface RunPluginGlslFilterOptions {
  /** Premultiplied RGBA */
  pixels: Uint8Array;
  width: number;
  height: number;
  values: FilterValues;
  mask?: Uint8Array | null;
  region?: FilterRegion;
  isCancelled?: () => boolean;
}

/** One declared shader, compiled once and reused for every tile and preview until it is disposed */
export class PluginShaderSession {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGLRenderingContext;
  private readonly program: WebGLProgram;
  private readonly texture: WebGLTexture | null;
  private readonly locations = new Map<string, WebGLUniformLocation | null>();
  private readonly maxSide: number;

  constructor(readonly decl: PluginFilterDeclaration) {
    if (!decl.fragmentShader) throw new Error(`GLSL filter "${decl.id}" is missing fragmentShader source.`);
    const fragmentSource = buildPluginFragmentShader(decl.fragmentShader, decl.params);
    if (typeof document === 'undefined') throw new Error('WebGL offscreen canvas is unavailable in this environment.');
    this.canvas = document.createElement('canvas');
    const attributes = { premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false, depth: false };
    const gl = (this.canvas.getContext('webgl2', attributes) ?? this.canvas.getContext('webgl', attributes)) as WebGLRenderingContext | null;
    if (!gl) throw new Error('WebGL context is unavailable for GLSL plugin filter.');
    this.gl = gl;
    try {
      const vert = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
      const frag = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
      const program = gl.createProgram();
      if (!program) throw new Error('Failed to create WebGL program.');
      gl.attachShader(program, vert);
      gl.attachShader(program, frag);
      gl.linkProgram(program);
      gl.deleteShader(vert);
      gl.deleteShader(frag);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error(`GLSL program link failed: ${(gl.getProgramInfoLog(program) || 'Unknown WebGL link error').trim()}`);
      }
      this.program = program;
      gl.useProgram(program);
      gl.disable(gl.DITHER);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
      const position = gl.getAttribLocation(program, 'a_pos');
      gl.enableVertexAttribArray(position);
      gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
      this.texture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      const viewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array | null;
      this.maxSide = Math.min(
        gl.getParameter(gl.MAX_TEXTURE_SIZE) as number, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number,
        viewport?.[0] ?? Infinity, viewport?.[1] ?? Infinity,
      );
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  get lost() {
    return this.gl.isContextLost();
  }

  /** Resolves to null when cancelled. The page gets a turn between tiles. */
  async run(options: RunPluginGlslFilterOptions): Promise<Uint8Array<ArrayBuffer> | null> {
    const { pixels, width, height, values, isCancelled } = options;
    if (width <= 0 || height <= 0 || pixels.byteLength < width * height * 4) {
      throw new Error('Invalid pixel buffer dimensions for GLSL filter.');
    }
    const mask = options.mask?.length === width * height ? options.mask : null;
    const region = options.region ?? { x: 0, y: 0, w: width, h: height, canvasWidth: width, canvasHeight: height };
    const whole = { x: 0, y: 0, w: width, h: height };
    let tiles: FilterTile[];
    if (!this.decl.wholeImage) {
      const reach = this.decl.tilePadding;
      const pad = reach ? Math.ceil(reach * Math.max(width / region.w, height / region.h)) + 1 : 0;
      tiles = planFilterTiles(width, height, whole, pad, Math.min(this.maxSide, Math.max(COMFORTABLE_SIDE, pad * 4)));
    } else if (width <= this.maxSide && height <= this.maxSide) {
      tiles = [{ core: whole, read: whole }];
    } else {
      const bounds = mask && maskBounds(mask, width, height);
      const area = bounds && windowAround(bounds, width, height, this.maxSide);
      if (!area) throw new FilterTooLargeError();
      tiles = [{ core: area, read: area }];
    }

    const output = new Uint8Array(pixels.subarray(0, width * height * 4));
    for (const [index, tile] of tiles.entries()) {
      if (index) await new Promise((resolve) => setTimeout(resolve, 0));
      if (isCancelled?.()) return null;
      this.runTile(tile, pixels, output, width, height, region, values, mask);
    }
    return output;
  }

  private uniform(name: string) {
    let location = this.locations.get(name);
    if (location === undefined) this.locations.set(name, location = this.gl.getUniformLocation(this.program, name));
    return location;
  }

  private runTile(
    { core, read }: FilterTile, pixels: Uint8Array, output: Uint8Array, width: number, height: number,
    region: FilterRegion, values: FilterValues, mask: Uint8Array | null,
  ) {
    const { gl, canvas, decl } = this;
    while (gl.getError() !== gl.NO_ERROR) { /* drop anything an earlier tile left behind */
      if (gl.isContextLost()) break;
    }
    if (canvas.width !== core.w) canvas.width = core.w;
    if (canvas.height !== core.h) canvas.height = core.h;
    if (!gl.isContextLost() && (gl.drawingBufferWidth !== core.w || gl.drawingBufferHeight !== core.h)) {
      throw new Error('The graphics card could not make a picture this large.');
    }
    gl.viewport(0, 0, core.w, core.h);

    let source = pixels;
    if (read.w !== width || read.h !== height) {
      source = new Uint8Array(read.w * read.h * 4);
      for (let row = 0; row < read.h; row++) {
        const from = ((read.y + row) * width + read.x) * 4;
        source.set(pixels.subarray(from, from + read.w * 4), row * read.w * 4);
      }
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, read.w, read.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);

    gl.uniform1i(this.uniform('u_image'), 0);
    gl.uniform2f(this.uniform('u_resolution'), region.canvasWidth, region.canvasHeight);
    gl.uniform2f(this.uniform('u_texelSize'), 1 / region.canvasWidth, 1 / region.canvasHeight);
    gl.uniform2f(this.uniform('lumina_region'), region.x, region.y);
    gl.uniform2f(this.uniform('lumina_scale'), width / region.w, height / region.h);
    gl.uniform2f(this.uniform('lumina_core'), core.x, core.y);
    gl.uniform4f(this.uniform('lumina_tile'), read.x, read.y, read.w, read.h);
    for (const param of decl.params) {
      const location = this.uniform(`u_${param.key.replace(/[^A-Za-z0-9_]/g, '_')}`);
      if (!location) continue;
      const value = values[param.key];
      if (param.kind === 'color') {
        gl.uniform4f(location, ...parseHexToRgba01(value, param.initial));
      } else if (param.kind === 'toggle') {
        gl.uniform1f(location, (typeof value === 'boolean' ? value : param.initial) ? 1 : 0);
      } else if (param.kind === 'select') {
        const chosen = typeof value === 'string' ? value : param.initial;
        gl.uniform1f(location, Math.max(0, param.options.findIndex((option) => option.value === chosen)));
      } else {
        const number = typeof value === 'number' && Number.isFinite(value) ? value : param.initial;
        gl.uniform1f(location, Math.max(param.min, Math.min(param.max, number)));
      }
    }

    gl.drawArrays(gl.TRIANGLES, 0, 6);
    const result = new Uint8Array(core.w * core.h * 4);
    gl.readPixels(0, 0, core.w, core.h, gl.RGBA, gl.UNSIGNED_BYTE, result);
    const error = gl.getError();
    if (gl.isContextLost()) throw new Error('The graphics card stopped responding while the filter was running.');
    if (error !== gl.NO_ERROR) {
      throw new Error(error === gl.OUT_OF_MEMORY ? 'Not enough graphics memory.' : `WebGL error 0x${error.toString(16)}.`);
    }

    for (let row = 0; row < core.h; row++) {
      const to = (core.y + row) * width + core.x;
      if (!mask) {
        output.set(result.subarray(row * core.w * 4, (row + 1) * core.w * 4), to * 4);
        continue;
      }
      for (let col = 0; col < core.w; col++) {
        const t = mask[to + col] / 255;
        if (!t) continue;
        const from = (row * core.w + col) * 4;
        const at = (to + col) * 4;
        for (let c = 0; c < 4; c++) output[at + c] = Math.round(pixels[at + c] * (1 - t) + result[from + c] * t);
      }
    }
  }

  dispose() {
    // Dropping the context frees its program, buffer and texture with it
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    this.canvas.width = 0;
    this.canvas.height = 0;
  }
}

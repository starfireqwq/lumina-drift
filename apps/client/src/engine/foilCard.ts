export function resolveFoilPreviewSides(device: { isConstrained: boolean; isMobileOrTablet: boolean; deviceMemoryGb: number }, phone: boolean) {
  if (phone || device.deviceMemoryGb <= 4) return { interactive: 448, settled: 640 };
  if (device.isConstrained || device.isMobileOrTablet) return { interactive: 512, settled: 768 };
  return { interactive: 768, settled: 1024 };
}

export function quantizeFoilTilt(x: number, y: number, interactive: boolean) {
  const digits = interactive ? 3 : 4;
  x = Number(x.toFixed(digits)) || 0;
  y = Number(y.toFixed(digits)) || 0;
  return { x, y, key: `${x.toFixed(digits)}:${y.toFixed(digits)}` };
}

type FoilNode = {
  effects?: { enabled?: boolean; foil?: { enabled?: boolean; opacity: number } | null } | null;
  children?: readonly FoilNode[];
  clipToBelow?: boolean;
};

/** First dynamic sibling, or -1 when a single still serves all angles. */
export function findStaticBaseCutoff(nodes: readonly FoilNode[]): number {
  const dynamic = ({ effects, children }: FoilNode): boolean =>
    Boolean(effects?.enabled && effects.foil?.enabled && effects.foil.opacity > 0) || !!children?.some(dynamic);
  let index = nodes.findIndex(dynamic);
  while (index > 0 && nodes[index].clipToBelow) index--;
  return index;
}

/** How far the card of the tilt preview leans at the end of its way, in degrees */
export const CARD_LEAN = 28;
/** The eye is this many card lengths away, and the card takes at most this share of the picture */
const EYE = 2.8, SHARE = 0.84;

export interface CardLook {
  /** Leaning to the right and up, -1 to 1 */
  x: number;
  y: number;
  /** The card fills the picture and stays flat */
  shineOnly: boolean;
  /** Behind the card; null: see-through */
  background: string | null;
}

/** Where a corner (`u` right, `v` down, -1 to 1) of a card `w` × `h` lands on a picture of that size: clip space with its depth divisor */
export function cardCorner(u: number, v: number, x: number, y: number, w: number, h: number): [number, number, number] {
  const [right, down, depth] = corner(u, v, x, y, w, h), fit = roomFor(w, h);
  return [right * fit, down * fit, depth];
}

/** How much smaller a card of these proportions has to be so that no corner leaves the picture, even leaning all the way */
let room = { w: 0, h: 0, fit: 1 };
function roomFor(w: number, h: number): number {
  if (room.w === w && room.h === h) return room.fit;
  let far = 0;
  for (const x of [0, 1]) for (const y of [0, 1]) for (const u of [-1, 1]) for (const v of [-1, 1]) {
    const [right, down, depth] = corner(u, v, x, y, w, h);
    far = Math.max(far, Math.abs(right / depth), Math.abs(down / depth));
  }
  room = { w, h, fit: Math.min(1, 0.98 / far) };
  return room.fit;
}

function corner(u: number, v: number, x: number, y: number, w: number, h: number): [number, number, number] {
  const turn = (x * CARD_LEAN * Math.PI) / 180, nod = (y * CARD_LEAN * Math.PI) / 180, px = (u * w * SHARE) / 2, py = (v * h * SHARE) / 2;
  const back = -px * Math.sin(turn), side = px * Math.cos(turn), down = py * Math.cos(nod) - back * Math.sin(nod), near = py * Math.sin(nod) + back * Math.cos(nod);
  return [side / (w / 2), -down / (h / 2), 1 - near / (EYE * Math.max(w, h) * SHARE)];
}

const VERTEX = 'attribute vec2 at; attribute vec3 to; varying vec2 uv; void main() { uv = at; gl_Position = vec4(to.xy, 0.0, to.z); }';
const FRAGMENT = `
precision mediump float;
varying vec2 uv;
uniform sampler2D card;
uniform bool shadow;
uniform vec3 edges[4];
uniform vec2 aspect;
void main() {
  if (!shadow) {
    gl_FragColor = texture2D(card, uv);
    return;
  }
  vec3 p = vec3(uv * aspect - vec2(0., 0.012), 1.);
  float d = min(min(dot(edges[0], p), dot(edges[1], p)),
                min(dot(edges[2], p), dot(edges[3], p)));
  gl_FragColor = vec4(0., 0., 0., 0.45 * smoothstep(-0.05, 0.05, d));
}`;
const FULL = new Float32Array([0,0,-1,1,1, 1,0,1,1,1, 0,1,-1,-1,1, 1,1,1,-1,1]);

/** Draws a picture as a card in perspective. The preview and the export both go through here, so they show the same */
export class FoilCard {
  private readonly surface: HTMLCanvasElement;
  private program!: WebGLProgram;
  private shadowUniforms?: { shadow: WebGLUniformLocation | null; aspect: WebGLUniformLocation | null; edges: WebGLUniformLocation | null };
  private gl: WebGLRenderingContext | null = null;
  private maxSize = 0;
  private scaled: HTMLCanvasElement | null = null;

  constructor(target?: HTMLCanvasElement, affineOnly = false) {
    this.surface = target ?? document.createElement('canvas');
    if (affineOnly) return;
    const options = { alpha: true, antialias: true, premultipliedAlpha: true, depth: false, preserveDrawingBuffer: true };
    for (const kind of ['webgl', 'webgl2'] as const) {
      try {
        this.gl = this.surface.getContext(kind, options) as WebGLRenderingContext | null;
        if (this.gl) {
          this.setup(this.gl);
          return;
        }
      } catch {
        if (this.gl) {
          this.close();
          return;
        }
      }
    }
  }

  private setup(gl: WebGLRenderingContext): void {
    const program = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || 'card shader');
    this.program = program;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    for (const [name, size, offset] of [['at', 2, 0], ['to', 3, 8]] as const) {
      const place = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(place);
      gl.vertexAttribPointer(place, size, gl.FLOAT, false, 20, offset);
    }
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
    for (const filter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, filter, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
    this.maxSize = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), gl.getParameter(gl.MAX_RENDERBUFFER_SIZE));
  }

  /** A lost GL canvas must be replaced before 2D can take over. */
  drawLive(picture: HTMLCanvasElement, look: CardLook, target: HTMLCanvasElement): boolean {
    if (target !== this.surface) return false;
    if (this.gl) {
      try { return this.turn(this.gl, picture, look, picture.width, picture.height, true); }
      catch { return false; }
    }
    if (!target.getContext('2d')) return false;
    if (target.width !== picture.width) target.width = picture.width;
    if (target.height !== picture.height) target.height = picture.height;
    this.draw(picture, look, target);
    return true;
  }

  /** `out` gets the picture at its own size */
  draw(picture: HTMLCanvasElement, look: CardLook, out: HTMLCanvasElement): void {
    const paint = out.getContext('2d')!, { width, height } = out;
    paint.save();
    paint.clearRect(0, 0, width, height);
    if (look.background && look.shineOnly) {
      paint.fillStyle = look.background;
      paint.fillRect(0, 0, width, height);
    }
    paint.imageSmoothingQuality = 'high';
    if (look.shineOnly) paint.drawImage(picture, 0, 0, width, height);
    else {
      let drawn = false;
      if (this.gl) {
        try {
          if (this.turn(this.gl, picture, look, width, height)) {
            paint.drawImage(this.surface, 0, 0, width, height);
            drawn = true;
          }
        } catch {
          // A failed upload or lost context must not discard this frame.
        }
        if (!drawn) this.close();
      }
      if (!drawn) {
        if (look.background) {
          paint.fillStyle = look.background;
          paint.fillRect(0, 0, width, height);
        }
        this.drawAffine(paint, picture, look, width, height);
      }
    }
    paint.restore();
  }

  // Average opposite projected edges to approximate perspective without seams.
  private drawAffine(paint: CanvasRenderingContext2D, picture: HTMLCanvasElement, { x, y }: CardLook, w: number, h: number): void {
    const project = (u: number, v: number) => {
      const [px, py, depth] = cardCorner(u, v, x, y, w, h);
      return { x: (1 + px / depth) * w / 2, y: (1 - py / depth) * h / 2 };
    };
    const a = project(-1, -1), b = project(1, -1), c = project(-1, 1), d = project(1, 1);
    paint.transform(
      (b.x + d.x - a.x - c.x) / (2 * w), (b.y + d.y - a.y - c.y) / (2 * w),
      (c.x + d.x - a.x - b.x) / (2 * h), (c.y + d.y - a.y - b.y) / (2 * h),
      (a.x + b.x + c.x + d.x) / 4, (a.y + b.y + c.y + d.y) / 4,
    );
    paint.drawImage(picture, -w / 2, -h / 2, w, h);
  }

  private turn(gl: WebGLRenderingContext, picture: HTMLCanvasElement, { x, y, background, shineOnly }: CardLook, width: number, height: number, live = false): boolean {
    const { surface, maxSize } = this;
    if (gl.isContextLost() || !maxSize) return false;
    const scale = Math.min(1, maxSize / Math.max(width, height));
    width = Math.max(1, Math.round(width * scale));
    height = Math.max(1, Math.round(height * scale));
    const textureScale = maxSize / Math.max(picture.width, picture.height);
    if (textureScale < 1) {
      const scaled = this.scaled ??= document.createElement('canvas');
      const w = Math.max(1, Math.round(picture.width * textureScale));
      const h = Math.max(1, Math.round(picture.height * textureScale));
      if (scaled.width !== w) scaled.width = w;
      if (scaled.height !== h) scaled.height = h;
      const ctx = scaled.getContext('2d');
      if (!ctx) return false;
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(picture, 0, 0, w, h);
      picture = scaled;
    }
    if (surface.width !== width || surface.height !== height) {
      surface.width = width;
      surface.height = height;
    }
    gl.viewport(0, 0, width, height);
    if (background) {
      const rgb = parseInt(background.slice(1), 16);
      gl.clearColor((rgb >> 16) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255, 1);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    } else gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    const corners = shineOnly ? FULL : new Float32Array(
      ([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).flatMap(([u, v]) =>
        [(u + 1) / 2, (v + 1) / 2, ...cardCorner(u, v, x, y, width, height)]),
    );
    if (background && !shineOnly) {
      // Inward unit normals in screen coordinates, scaled by the long side.
      const side = Math.max(width, height), sx = width / side, sy = height / side;
      const points = [2, 7, 17, 12].map(i => [
        (1 + corners[i] / corners[i + 2]) * sx / 2, (1 - corners[i + 1] / corners[i + 2]) * sy / 2,
      ]);
      const edges = points.flatMap(([ax, ay], i) => {
        const [bx, by] = points[(i + 1) % 4], dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
        return [-dy / len, dx / len, (dy * ax - dx * ay) / len];
      });
      const { shadow, aspect, edges: planes } = this.shadowUniforms ??= {
        shadow: gl.getUniformLocation(this.program, 'shadow'),
        aspect: gl.getUniformLocation(this.program, 'aspect'),
        edges: gl.getUniformLocation(this.program, 'edges[0]'),
      };
      gl.uniform1i(shadow, 1);
      gl.uniform2f(aspect, sx, sy);
      gl.uniform3fv(planes, edges);
      gl.bufferData(gl.ARRAY_BUFFER, FULL, gl.STATIC_DRAW);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.uniform1i(shadow, 0);
    }
    gl.bufferData(gl.ARRAY_BUFFER, corners, gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    // The compositor presents live frames. Only export needs an immediate copy.
    if (live) return !gl.isContextLost();
    gl.flush();
    return !gl.isContextLost() && gl.getError() === gl.NO_ERROR;
  }

  close(): void {
    try { this.gl?.getExtension('WEBGL_lose_context')?.loseContext(); } catch { /* Already lost. */ }
    this.gl = null;
    if (this.scaled) this.scaled.width = this.scaled.height = 0;
    this.scaled = null;
    this.surface.width = this.surface.height = 0;
  }
}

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
const FRAGMENT = 'precision mediump float; varying vec2 uv; uniform sampler2D card; void main() { gl_FragColor = texture2D(card, uv); }';

/** Draws a picture as a card in perspective. The preview and the export both go through here, so they show the same */
export class FoilCard {
  private readonly surface = document.createElement('canvas');
  private readonly gl: WebGLRenderingContext;
  private readonly points: WebGLBuffer;
  private readonly maxSize: number;

  constructor() {
    const gl = this.surface.getContext('webgl', { alpha: true, antialias: true, premultipliedAlpha: true, depth: false });
    if (!gl) throw new Error('no 3D context for the card');
    this.gl = gl;
    const program = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || 'card shader');
    gl.useProgram(program);
    this.points = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.points);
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

  /** `out` gets the picture at its own size */
  draw(picture: HTMLCanvasElement, look: CardLook, out: HTMLCanvasElement): void {
    const paint = out.getContext('2d', { willReadFrequently: true })!, { width, height } = out;
    paint.save();
    paint.clearRect(0, 0, width, height);
    if (look.background) {
      paint.fillStyle = look.background;
      paint.fillRect(0, 0, width, height);
    }
    paint.imageSmoothingQuality = 'high';
    if (look.shineOnly) paint.drawImage(picture, 0, 0, width, height);
    else {
      this.turn(picture, look, width, height);
      if (look.background) {
        const side = Math.max(width, height);
        paint.shadowColor = 'rgba(0, 0, 0, 0.45)';
        paint.shadowBlur = side * 0.04;
        paint.shadowOffsetY = side * 0.012;
      }
      paint.drawImage(this.surface, 0, 0, width, height);
    }
    paint.restore();
  }

  private turn(picture: HTMLCanvasElement, { x, y }: CardLook, width: number, height: number): void {
    const { gl, surface } = this;
    if (gl.isContextLost()) throw new Error('the card lost its 3D context');
    if (Math.max(width, height, picture.width, picture.height) > this.maxSize) throw new Error('the picture is too large for the card');
    if (surface.width !== width || surface.height !== height) {
      surface.width = width;
      surface.height = height;
    }
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    const corners = ([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).flatMap(([u, v]) => [(u + 1) / 2, (v + 1) / 2, ...cardCorner(u, v, x, y, width, height)]);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(corners), gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  close(): void {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    this.surface.width = this.surface.height = 0;
  }
}

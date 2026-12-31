import { Container, Filter, GlProgram, Matrix, Sprite, Texture, TexturePool, UniformGroup, type FilterSystem, type RenderSurface } from 'pixi.js';
import {
  filterMaskBlurRadius, filterMaskParam, filterMaskReach, filterMaskShift, isActiveFilterMask,
  type FilterMaskKind, type LayerFilterMask,
} from '@atelier/shared';
import { loadFilterMaskImage } from '../filterMaskImages';
import { resolveCanvasWorldTransform } from './blendFilters';

const ZERO_ANCHOR = { x: 0, y: 0 };
const UNIT_SPRITE_TEXTURE = { orig: { width: 1, height: 1 } };

interface GlobalUniformRendererLike {
  globalUniforms?: {
    globalUniformData?: {
      worldTransformMatrix?: Matrix;
    };
  };
}

/**
 * Follows renderFilterMasks in @atelier/shared step by step: whole canvas pixels, a rounded pass in
 * each direction for blurs, premultiplied colour. The uniforms turn canvas pixels into texture
 * coordinates, so the look keeps its size on the picture at every zoom and rotation.
 */
export const canvasFilterVert = `
in vec2 aPosition;
out vec2 vTextureCoord;
out vec2 vCanvas;

uniform vec4 uInputSize;
uniform vec4 uOutputFrame;
uniform vec4 uOutputTexture;
uniform mat3 uCanvasMatrix;

void main(void) {
  vec2 position = aPosition * uOutputFrame.zw + uOutputFrame.xy;
  position.x = position.x * (2.0 / uOutputTexture.x) - 1.0;
  position.y = position.y * (2.0 * uOutputTexture.z / uOutputTexture.y) - uOutputTexture.z;
  gl_Position = vec4(position, 0.0, 1.0);
  vTextureCoord = aPosition * (uOutputFrame.zw * uInputSize.zw);
  vCanvas = (uCanvasMatrix * vec3(vTextureCoord, 1.0)).xy;
}
`;

export const canvasSampling = `#version 300 es
precision highp float;
precision highp int;

in vec2 vTextureCoord;
in vec2 vCanvas;
out vec4 finalColor;

uniform sampler2D uTexture;
uniform vec4 uInputClamp;
uniform mat3 uTextureMatrix;
uniform vec2 uCanvasResolution;
uniform float uStride;

bool offCanvas() {
  return any(lessThan(vCanvas, vec2(0.0))) || any(greaterThan(vCanvas, uCanvasResolution));
}

/** The layer d canvas pixels from here, stopping at the canvas edge */
vec4 near(vec2 d) {
  vec2 at = clamp(vCanvas + d, vec2(0.5), max(uCanvasResolution - 0.5, vec2(0.5)));
  // Keep the exact position when nothing was clamped, so the untouched pixel is read as it is
  vec2 uv = d == vec2(0.0) ? vTextureCoord : (uTextureMatrix * vec3(at, 1.0)).xy;
  return texture(uTexture, clamp(uv, uInputClamp.xy, uInputClamp.zw));
}
`;

/** One direction of applyGaussianBlur (zoomed out, it steps over canvas pixels the screen cannot show) */
const blurFrag = `${canvasSampling}
uniform vec2 uDirection;
uniform float uRadius;

void main(void) {
  if (offCanvas()) { finalColor = texture(uTexture, vTextureCoord); return; }
  float sigma = max(0.5, uRadius / 2.5);
  vec4 sum = near(vec2(0.0));
  float total = 1.0;
  for (int i = 1; i <= 32; i++) {
    float k = float(i) * uStride;
    if (k > uRadius) break;
    float w = exp(-(k * k) / (2.0 * sigma * sigma));
    sum += (near(uDirection * k) + near(-uDirection * k)) * w;
    total += 2.0 * w;
  }
  finalColor = sum / total;
}
`;

/** One pass of colour spreading (spreadPass) */
const spreadFrag = `${canvasSampling}
uniform float uThreshold;

void main(void) {
  vec4 src = texture(uTexture, vTextureCoord);
  if (offCanvas() || src.a * 255.0 > uThreshold - 0.5) { finalColor = src; return; }
  vec4 sum = vec4(0.0);
  float total = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      if (x == 0 && y == 0) continue;
      vec2 d = vec2(float(x), float(y)) * uStride;
      vec2 at = vCanvas + d;
      if (any(lessThan(at, vec2(0.0))) || any(greaterThan(at, uCanvasResolution))) continue;
      vec4 px = near(d);
      if (px.a * 255.0 < uThreshold - 0.5) continue;
      float w = x != 0 && y != 0 ? 0.707 : 1.0;
      sum += px * w;
      total += w;
    }
  }
  finalColor = total > 0.0 ? sum / total : src;
}
`;

const filterMaskFrag = `${canvasSampling}
uniform sampler2D uPassTexture;
uniform sampler2D uMaskTexture;
uniform float uKind;
uniform float uOpacity;
uniform float uInverted;
uniform float uHasMask;
uniform vec4 uParamA;
uniform vec4 uParamB;

vec3 rgb2hsl(vec3 c) {
  float maxC = max(max(c.r, c.g), c.b);
  float minC = min(min(c.r, c.g), c.b);
  float l = 0.5 * (maxC + minC);
  float d = maxC - minC;
  if (d < 0.00001) return vec3(0.0, 0.0, l);
  float s = d / (1.0 - abs(2.0 * l - 1.0));
  float h = 0.0;
  if (maxC == c.r) h = mod((c.g - c.b) / d, 6.0);
  else if (maxC == c.g) h = (c.b - c.r) / d + 2.0;
  else h = (c.r - c.g) / d + 4.0;
  return vec3(fract(h / 6.0), clamp(s, 0.0, 1.0), l);
}

float hue2rgb(float p, float q, float t) {
  if (t < 0.0) t += 1.0;
  if (t > 1.0) t -= 1.0;
  if (t < 1.0 / 6.0) return p + (q - p) * 6.0 * t;
  if (t < 0.5) return q;
  if (t < 2.0 / 3.0) return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
  return p;
}

vec3 hsl2rgb(vec3 hsl) {
  float h = fract(hsl.x);
  float s = clamp(hsl.y, 0.0, 1.0);
  float l = clamp(hsl.z, 0.0, 1.0);
  if (s < 0.00001) return vec3(l);
  float q = l < 0.5 ? l * (1.0 + s) : l + s - l * s;
  float p = 2.0 * l - q;
  return vec3(
    hue2rgb(p, q, h + 1.0 / 3.0),
    hue2rgb(p, q, h),
    hue2rgb(p, q, h - 1.0 / 3.0)
  );
}

vec3 straightBytes(vec4 c) {
  float a = floor(c.a * 255.0 + 0.5);
  return a < 0.5 ? vec3(0.0) : min(vec3(255.0), floor(floor(c.rgb * 255.0 + 0.5) * 255.0 / a + 0.501));
}

// Height is either alpha or alpha-weighted luminance. The texture is premultiplied.
float heightSample(vec2 d) {
  vec4 p = near(d);
  return uParamA.z > 0.5 ? p.a : dot(p.rgb, vec3(0.299,0.587,0.114));
}
float heightAt(vec2 d) {
  int radius = int(clamp(floor(uParamA.y + 0.5), 0., 2.));
  if (radius == 0) return heightSample(d);
  vec2 offset = clamp(vCanvas + d, vec2(0.5), max(uCanvasResolution - 0.5, vec2(0.5))) - vCanvas;
  float total = 0.;
  for (int y=-2; y<=2; ++y) for (int x=-2; x<=2; ++x) {
    if (abs(x)<=radius && abs(y)<=radius) total += heightSample(offset + vec2(float(x), float(y)));
  }
  float side = float(2*radius+1);
  return total / (side*side);
}
vec3 normalFromHeight() {
  float tl=heightAt(vec2(-1.,-1.)), tc=heightAt(vec2(0.,-1.)), tr=heightAt(vec2(1.,-1.));
  float ml=heightAt(vec2(-1.,0.)), mr=heightAt(vec2(1.,0.));
  float bl=heightAt(vec2(-1.,1.)), bc=heightAt(vec2(0.,1.)), br=heightAt(vec2(1.,1.));
  float k = max(0.1,uParamA.x)*0.06*(uParamA.w>0.5 ? -1. : 1.);
  float dx = tr+2.*mr+br-tl-2.*ml-bl;
  float dy = bl+2.*bc+br-tl-2.*tc-tr;
  return normalize(vec3(-dx*k,dy*k*(uParamB.x>0.5 ? 1. : -1.),1.))*0.5+0.5;
}

/** The mean colour of the most common brightness nearby (oilPaintEffect) */
vec4 oilPaint(vec4 src, float radius, float levels) {
  if (src.a < 0.002) return vec4(0.0);
  int bins = int(clamp(floor(levels + 0.5), 4.0, 32.0));
  int r = int(clamp(floor(radius + 0.5), 1.0, 8.0) / uStride);
  int count[32];
  vec3 sums[32];
  for (int i = 0; i < 32; i++) { count[i] = 0; sums[i] = vec3(0.0); }
  int best = 0;
  int bestCount = 0;
  for (int y = -r; y <= r; y++) {
    for (int x = -r; x <= r; x++) {
      vec2 d = vec2(float(x), float(y)) * uStride;
      vec2 at = vCanvas + d;
      if (any(lessThan(at, vec2(0.0))) || any(greaterThan(at, uCanvasResolution))) continue;
      vec4 px = near(d);
      if (px.a * 255.0 < 7.5) continue;
      vec3 c = straightBytes(px);
      int bin = min(bins - 1, int(floor(dot(c, vec3(0.299, 0.587, 0.114)) * float(bins - 1) / 255.0 + 0.501)));
      count[bin]++;
      sums[bin] += c;
      if (count[bin] > bestCount) { bestCount = count[bin]; best = bin; }
    }
  }
  if (bestCount == 0) return src;
  return vec4(floor(sums[best] / float(bestCount) + 0.5) / 255.0 * src.a, src.a);
}

void main(void) {
  vec4 src = texture(uTexture, vTextureCoord);
  finalColor = src;
  if (offCanvas()) return;
  float maskVal = uHasMask > 0.5 ? texture(uMaskTexture, vCanvas / uCanvasResolution).r : 1.0;
  if (uInverted > 0.5) maskVal = 1.0 - maskVal;
  float mixAmount = clamp(uOpacity * maskVal, 0.0, 1.0);
  if (mixAmount <= 0.0001) return;

  vec3 straight = src.a > 0.0001 ? clamp(src.rgb / src.a, 0.0, 1.0) : vec3(0.0);
  vec4 pass = texture(uPassTexture, vTextureCoord);
  vec4 filtered = src;
  int kind = int(uKind + 0.5);

  if (kind == 0) {
    filtered = pass;
  } else if (kind == 1) {
    // colorAdjust: uParamA = (hueDeg, satPct, lightPct, brightPct), uParamB.x = contrastPct
    vec3 hsl = rgb2hsl(straight);
    hsl.x = fract(hsl.x + uParamA.x / 360.0);
    hsl.y = clamp(hsl.y * (1.0 + uParamA.y / 100.0), 0.0, 1.0);
    hsl.z = clamp(hsl.z + uParamA.z / 100.0, 0.0, 1.0);
    vec3 rgb = clamp(hsl2rgb(hsl) + uParamA.w / 100.0, 0.0, 1.0);
    rgb = clamp((rgb - 0.5) * (1.0 + uParamB.x / 100.0) + 0.5, 0.0, 1.0);
    filtered = vec4(rgb * src.a, src.a);
  } else if (kind == 2) {
    // levels: uParamA = (inBlack, inWhite, gamma, outBlack), uParamB.x = outWhite
    float inSpan = max(0.004, (uParamA.y - uParamA.x) / 255.0);
    vec3 norm = pow(clamp((straight - uParamA.x / 255.0) / inSpan, 0.0, 1.0), vec3(1.0 / max(0.1, uParamA.z)));
    vec3 mapped = mix(vec3(uParamA.w / 255.0), vec3(uParamB.x / 255.0), norm);
    filtered = vec4(clamp(mapped, 0.0, 1.0) * src.a, src.a);
  } else if (kind == 3 || kind == 4) {
    // bloom / glow: uParamA = (threshold, radius, intensity, warmth)
    vec3 blurStraight = pass.a > 0.0001 ? pass.rgb / pass.a : vec3(0.0);
    float luma = dot(blurStraight, vec3(0.2126, 0.7152, 0.0722));
    float low = clamp(uParamA.x / 255.0, 0.0, 0.99) * 0.85;
    float add = smoothstep(low, 1.0, luma) * (uParamA.z / 100.0);
    float warmth = kind == 3 ? uParamA.w : 0.0;
    vec3 tint = vec3(1.0 + warmth * 0.003, 1.0 + warmth * 0.001, max(0.6, 1.0 - warmth * 0.003));
    float outA = clamp(max(src.a, pass.a * add * 0.65), 0.0, 1.0);
    filtered = vec4(clamp(src.rgb + pass.rgb * add * tint, 0.0, outA), outA);
  } else if (kind == 5) {
    // chromatic aberration: uParamA.xy = whole canvas pixels
    vec4 sR = near(uParamA.xy);
    vec4 sB = near(-uParamA.xy);
    filtered = vec4(sR.r, src.g, sB.b, max(src.a, max(sR.a, sB.a)));
  } else if (kind == 6) {
    filtered = oilPaint(src, uParamA.x, uParamA.y);
  } else if (kind == 7) {
    filtered = vec4(vec3(dot(straight, vec3(0.299, 0.587, 0.114))) * src.a, src.a);
  } else if (kind == 8) {
    filtered = vec4((1.0 - straight) * src.a, src.a);
  } else if (kind == 10) {
    filtered = vec4(normalFromHeight()*src.a,src.a);
  } else if (kind == 9) {
    // propagateColors: uParamA.y = keep the layer's own alpha
    filtered = uParamA.y > 0.5 && pass.a > 0.0001 ? vec4(pass.rgb * (src.a / pass.a), src.a) : pass;
  }

  finalColor = mix(src, filtered, mixAmount);
}
`;

const KIND_INDEX: Record<FilterMaskKind, number> = {
  gaussian: 0,
  colorAdjust: 1,
  levels: 2,
  bloom: 3,
  glow: 4,
  chromatic: 5,
  oilPaint: 6,
  grayscale: 7,
  invert: 8,
  propagateColors: 9,
  heightToNormal: 10,
};

/** The settings each kind reads from uParamA then uParamB */
const KIND_PARAMS: Partial<Record<FilterMaskKind, readonly string[]>> = {
  colorAdjust: ['hue', 'saturation', 'lightness', 'brightness', 'contrast'],
  levels: ['inBlack', 'inWhite', 'gamma', 'outBlack', 'outWhite'],
  bloom: ['threshold', 'radius', 'intensity', 'warmth'],
  glow: ['threshold', 'radius', 'intensity'],
  oilPaint: ['radius', 'levels'],
};

function packMaskParams(mask: LayerFilterMask): [Float32Array, Float32Array] {
  const values = new Float32Array(8);
  if (mask.kind === 'heightToNormal') values.set([
    filterMaskParam(mask, 'strength'), filterMaskParam(mask, 'normalSmoothing'),
    Number(mask.params.fromAlpha === true), Number(mask.params.reverseHeight === true), Number(mask.params.invertY === true),
  ]);
  else if (mask.kind === 'chromatic') values.set(filterMaskShift(mask));
  else if (mask.kind === 'propagateColors') values[1] = mask.params?.preserveAlpha ? 1 : 0;
  else values.set((KIND_PARAMS[mask.kind] ?? []).map((key) => filterMaskParam(mask, key)));
  return [values.slice(0, 4), values.slice(4)];
}

export const hasActiveFilterMasks = (masks?: readonly LayerFilterMask[] | null): boolean =>
  Boolean(masks?.some(isActiveFilterMask));

export function filterMasksCacheKey(masks?: readonly LayerFilterMask[] | null): string {
  return (masks ?? [])
    .filter(isActiveFilterMask)
    .map((m) => `${m.id}:${m.kind}:${m.opacity}:${m.inverted ? 1 : 0}:${JSON.stringify(m.params)}:${m.image?.hash ?? ''}:${m.maskDataUrl?.length ?? 0}:${m.maskDataUrl?.slice(-12) ?? ''}`)
    .join('|');
}

/** Padding is measured on screen; past this the edge of the view is a little off instead of slow */
const MAX_PADDING = 512;

/** How many screen pixels one canvas pixel takes inside `container` */
export function containerScale(container: Container | null): number {
  const m = container?.worldTransform;
  const scale = m ? Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d)) : 1;
  return Number.isFinite(scale) && scale > 0 ? scale : 1;
}

/** Keeps a filter's padding in step with the zoom: `reach` canvas pixels, whatever they take on screen */
export function followZoomPadding(filter: Filter, reach: () => number, container: () => Container | null): void {
  Object.defineProperty(filter, 'padding', {
    configurable: true,
    get: () => Math.min(MAX_PADDING, Math.ceil(reach() * Math.max(1, containerScale(container())))),
    set: () => undefined,
  });
}

type CanvasUniforms = {
  uCanvasMatrix: { value: Matrix; type: 'mat3x3<f32>' };
  uTextureMatrix: { value: Matrix; type: 'mat3x3<f32>' };
  uCanvasResolution: { value: Float32Array; type: 'vec2<f32>' };
  uStride: { value: number; type: 'f32' };
};

export const canvasUniforms = (width: number, height: number): CanvasUniforms => ({
  uCanvasMatrix: { value: new Matrix(), type: 'mat3x3<f32>' },
  uTextureMatrix: { value: new Matrix(), type: 'mat3x3<f32>' },
  uCanvasResolution: { value: new Float32Array([width, height]), type: 'vec2<f32>' },
  uStride: { value: 1, type: 'f32' },
});

/** An extra pass that runs before a filter's own shader */
export class CanvasPassFilter extends Filter {
  readonly group: UniformGroup;

  constructor(name: string, fragment: string, group: UniformGroup, textures: Record<string, Texture['source']> = {}) {
    super({ glProgram: GlProgram.from({ vertex: canvasFilterVert, fragment, name }), resolution: 'inherit', resources: { passUniforms: group, ...textures } });
    this.group = group;
  }
}

const liveFilterProgram = () => GlProgram.from({ vertex: canvasFilterVert, fragment: filterMaskFrag, name: 'lumina-live-filter-mask' });
/** For building them ahead of their first use */
export const filterMaskPrograms = () => [
  liveFilterProgram(),
  GlProgram.from({ vertex: canvasFilterVert, fragment: blurFrag, name: 'lumina-filter-mask-blur' }),
  GlProgram.from({ vertex: canvasFilterVert, fragment: spreadFrag, name: 'lumina-filter-mask-spread' }),
];

/** Fills in canvasUniforms: where the canvas's pixels are in a filter's input */
export class CanvasPlacement {
  private readonly combinedWorld = new Matrix();
  private readonly refProxy: Sprite;

  constructor(private readonly container: () => Container | null) {
    const { combinedWorld } = this;
    this.refProxy = {
      get worldTransform() { return combinedWorld; },
      get renderGroup() { return container()?.renderGroup ?? null; },
      get parentRenderGroup() { return container()?.parentRenderGroup ?? null; },
      texture: UNIT_SPRITE_TEXTURE,
      anchor: ZERO_ANCHOR,
    } as unknown as Sprite;
  }

  /** Returns the stride: canvas pixels per texture pixel, 1 or more */
  public place(filterManager: FilterSystem, input: Texture, main: UniformGroup, others: Iterable<UniformGroup>): number {
    const u = main.uniforms as { uCanvasMatrix: Matrix; uTextureMatrix: Matrix; uStride: number };
    const container = this.container();
    if (container) {
      const globalMat = (filterManager.renderer as GlobalUniformRendererLike | undefined)
        ?.globalUniforms?.globalUniformData?.worldTransformMatrix;
      resolveCanvasWorldTransform(container, globalMat, this.combinedWorld);
      filterManager.calculateSpriteMatrix(u.uCanvasMatrix, this.refProxy);
    } else {
      u.uCanvasMatrix.set(input.source.width, 0, 0, input.source.height, 0, 0);
    }
    u.uTextureMatrix.copyFrom(u.uCanvasMatrix).invert();
    // Above 1 when zoomed out
    const m = u.uCanvasMatrix;
    const perPixel = Math.hypot(m.a, m.b) / Math.max(1, input.source.pixelWidth);
    u.uStride = Math.max(1, Math.floor(perPixel + 0.001));
    main.update();
    for (const group of others) {
      const pass = group.uniforms as typeof u;
      pass.uCanvasMatrix.copyFrom(u.uCanvasMatrix);
      pass.uTextureMatrix.copyFrom(u.uTextureMatrix);
      pass.uStride = u.uStride;
      group.update();
    }
    return u.uStride;
  }
}

export class LiveLayerFilterMaskFilter extends Filter {
  private readonly fmUniforms: UniformGroup;
  private refContainer: Container | null;
  private readonly placement = new CanvasPlacement(() => this.refContainer);
  private readonly passes: CanvasPassFilter[];
  private ownedMaskTexture: Texture | null = null;
  private disposed = false;

  constructor(
    mask: LayerFilterMask,
    canvasWidth: number,
    canvasHeight: number,
    refContainer: Container | null = null,
    onMaskTextureReady?: () => void,
  ) {
    const [paramA, paramB] = packMaskParams(mask);
    const fmUniforms = new UniformGroup({
      ...canvasUniforms(canvasWidth, canvasHeight),
      uKind: { value: KIND_INDEX[mask.kind] ?? 0, type: 'f32' },
      uOpacity: { value: Math.max(0, Math.min(1, mask.opacity ?? 1)), type: 'f32' },
      uInverted: { value: mask.inverted ? 1 : 0, type: 'f32' },
      uHasMask: { value: 0, type: 'f32' },
      uParamA: { value: paramA, type: 'vec4<f32>' },
      uParamB: { value: paramB, type: 'vec4<f32>' },
    });
    super({
      glProgram: liveFilterProgram(),
      resolution: 'inherit',
      resources: {
        fmUniforms,
        uPassTexture: Texture.EMPTY.source,
        uMaskTexture: Texture.WHITE.source,
      },
    });
    this.fmUniforms = fmUniforms;
    this.refContainer = refContainer;
    const reach = filterMaskReach(mask);
    followZoomPadding(this, () => reach, () => this.refContainer);

    const radius = filterMaskBlurRadius(mask);
    if (radius) {
      this.passes = [[1, 0], [0, 1]].map((direction) => new CanvasPassFilter('lumina-filter-mask-blur', blurFrag, new UniformGroup({
        ...canvasUniforms(canvasWidth, canvasHeight),
        uDirection: { value: new Float32Array(direction), type: 'vec2<f32>' },
        uRadius: { value: radius, type: 'f32' },
      })));
    } else if (mask.kind === 'propagateColors') {
      const pass = new CanvasPassFilter('lumina-filter-mask-spread', spreadFrag, new UniformGroup({
        ...canvasUniforms(canvasWidth, canvasHeight),
        uThreshold: { value: Math.max(1, Math.min(254, Math.round(filterMaskParam(mask, 'alphaThreshold')))), type: 'f32' },
      }));
      this.passes = new Array<CanvasPassFilter>(reach).fill(pass);
    } else {
      this.passes = [];
    }

    void loadFilterMaskImage(mask).then((image) => {
      if (this.disposed || !image) return;
      // One grey byte per pixel, spread to RGBA: single-channel uploads need an unpack alignment Pixi does not set
      const rgba = new Uint8Array(image.width * image.height * 4);
      for (let i = 0; i < image.width * image.height; i++) rgba.fill(image.data[i], i * 4, i * 4 + 4);
      const texture = Texture.from({ resource: rgba, width: image.width, height: image.height, alphaMode: 'premultiplied-alpha', scaleMode: 'linear', addressMode: 'clamp-to-edge' }, true);
      this.ownedMaskTexture = texture;
      this.resources.uMaskTexture = texture.source;
      this.fmUniforms.uniforms.uHasMask = 1;
      this.fmUniforms.update();
      onMaskTextureReady?.();
    });
  }

  public override apply(filterManager: FilterSystem, input: Texture, output: RenderSurface, clearMode: boolean): void {
    const stride = this.placement.place(filterManager, input, this.fmUniforms, new Set(this.passes.map(({ group }) => group)));
    // Spreading takes one pass per canvas pixel; zoomed out, each pass covers `stride` of them
    const passes = this.passes[0]?.group.uniforms.uDirection ? this.passes : this.passes.slice(0, Math.ceil(this.passes.length / stride));
    let current: Texture | null = null;
    for (const pass of passes) {
      const next = TexturePool.getSameSizeTexture(input);
      filterManager.applyFilter(pass, current ?? input, next, true);
      if (current) TexturePool.returnTexture(current);
      current = next;
    }
    if (current) this.resources.uPassTexture = current.source;
    filterManager.applyFilter(this, input, output, clearMode);
    if (current) {
      this.resources.uPassTexture = Texture.EMPTY.source;
      TexturePool.returnTexture(current);
    }
  }

  public override destroy(): void {
    this.disposed = true;
    this.ownedMaskTexture?.destroy(true);
    this.ownedMaskTexture = null;
    for (const pass of new Set(this.passes)) pass.destroy();
    super.destroy();
  }
}

export function createLiveFilterMaskStack(
  masks: readonly LayerFilterMask[] | null | undefined,
  canvasWidth: number,
  canvasHeight: number,
  refContainer: Container | null = null,
  onMaskTextureReady?: () => void,
): LiveLayerFilterMaskFilter[] {
  return (masks ?? [])
    .filter(isActiveFilterMask)
    .map((mask) => new LiveLayerFilterMaskFilter(mask, canvasWidth, canvasHeight, refContainer, onMaskTextureReady));
}

const DEPTH_BLUR_PASSTHROUGH_FRAG = `
in vec2 vTextureCoord;
out vec4 finalColor;
uniform sampler2D uTexture;
void main(void) {
  finalColor = texture(uTexture, vTextureCoord);
}
`;

/**
 * Separable Gaussian blur filter used by A2.2 Multiplane Depth-of-Field.
 * Shares the exact same `blurFrag` kernel (`sigma = max(0.5, radius / 2.5)`) as `applyGaussianBlur`,
 * guaranteeing preview and export match within <= 2 per channel.
 */
export class DepthBlurFilter extends Filter {
  private readonly placement: CanvasPlacement;
  private readonly horizPass: CanvasPassFilter;
  private readonly vertPass: CanvasPassFilter;
  private refContainer: Container | null;
  private radiusValue: number;
  private previewResolutionScale = 1;

  constructor(
    radius: number,
    canvasWidth: number,
    canvasHeight: number,
    refContainer: Container | null = null,
  ) {
    const safeR = Math.max(0.35, Math.min(32, Number.isFinite(radius) ? radius : 1));
    super({
      glProgram: GlProgram.from({
        vertex: canvasFilterVert,
        fragment: DEPTH_BLUR_PASSTHROUGH_FRAG,
        name: 'lumina-depth-blur-out',
      }),
      resolution: 'inherit',
      resources: {},
    });
    this.refContainer = refContainer;
    this.radiusValue = safeR;
    this.placement = new CanvasPlacement(() => this.refContainer);
    this.horizPass = new CanvasPassFilter(
      'lumina-depth-blur-h',
      blurFrag,
      new UniformGroup({
        ...canvasUniforms(canvasWidth, canvasHeight),
        uDirection: { value: new Float32Array([1, 0]), type: 'vec2<f32>' },
        uRadius: { value: safeR, type: 'f32' },
      }),
    );
    this.vertPass = new CanvasPassFilter(
      'lumina-depth-blur-v',
      blurFrag,
      new UniformGroup({
        ...canvasUniforms(canvasWidth, canvasHeight),
        uDirection: { value: new Float32Array([0, 1]), type: 'vec2<f32>' },
        uRadius: { value: safeR, type: 'f32' },
      }),
    );
    followZoomPadding(this, () => Math.ceil(this.radiusValue) + 2, () => this.refContainer);
  }

  public get radius(): number {
    return this.radiusValue;
  }

  public setParams(radius: number, canvasWidth: number, canvasHeight: number, refContainer?: Container | null): void {
    const safeR = Math.max(0.35, Math.min(32, Number.isFinite(radius) ? radius : 1));
    this.radiusValue = safeR;
    if (refContainer !== undefined) this.refContainer = refContainer;
    for (const pass of [this.horizPass, this.vertPass]) {
      const u = pass.group.uniforms as { uRadius: number; uCanvasResolution: Float32Array };
      u.uRadius = safeR;
      u.uCanvasResolution[0] = canvasWidth;
      u.uCanvasResolution[1] = canvasHeight;
      pass.group.update();
    }
  }

  public setPreviewScale(scale: number): void {
    const clamped = Math.max(0.25, Math.min(1, Number.isFinite(scale) ? scale : 1));
    if (Math.abs(clamped - this.previewResolutionScale) < 1e-3) return;
    this.previewResolutionScale = clamped;
    this.resolution = clamped >= 0.999 ? 'inherit' : clamped;
  }

  public override apply(filterManager: FilterSystem, input: Texture, output: RenderSurface, clearMode: boolean): void {
    const dummy = this.horizPass.group;
    this.placement.place(filterManager, input, dummy, new Set([this.horizPass.group, this.vertPass.group]));
    const mid = TexturePool.getSameSizeTexture(input);
    try {
      filterManager.applyFilter(this.horizPass, input, mid, true);
      filterManager.applyFilter(this.vertPass, mid, output, clearMode);
    } finally {
      TexturePool.returnTexture(mid);
    }
  }

  public override destroy(): void {
    this.horizPass.destroy();
    this.vertPass.destroy();
    super.destroy();
  }
}

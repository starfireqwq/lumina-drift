import {
  BlendModeFilter,
  Filter,
  GlProgram,
  Matrix,
  UniformGroup,
  type Container,
  type FilterSystem,
  type RenderSurface,
  type Sprite,
  type Texture,
} from 'pixi.js';
// Overlay, soft light, colour dodge… are filter-based in Pixi 8 and fall back to normal without this
import 'pixi.js/advanced-blend-modes';
import {
  ColorBurnBlend,
  ColorDodgeBlend,
  DarkenBlend,
  DifferenceBlend,
  ExclusionBlend,
  HardLightBlend,
  LightenBlend,
  OverlayBlend,
  SoftLightBlend,
  SubtractBlend,
} from 'pixi.js';
import type { BlendMode } from '@atelier/shared';

/** Blend modes handled natively by WebGL/WebGPU fixed-function blend states without a backdrop filter. */
const HARDWARE_BLEND_MODES = new Set<string>(['normal', 'multiply', 'screen', 'add', 'erase']);

/**
 * True when `mode` (a `mapPixiBlendMode` result) must run through a container-level BlendModeFilter
 * instead of `display.blendMode`. Setting advanced filter-based blend modes directly on a sparse
 * tiled layer container makes PixiJS 8 propagate the blend onto individual 256x256 tile sprites,
 * which corrupts backdrop UVs and duplicates tiles across the canvas.
 */
export function isFilterBlendMode(mode: string): boolean {
  return !HARDWARE_BLEND_MODES.has(mode);
}

/** mapPixiBlendMode's filter-based modes (kept exported for compatibility) */
export const ADVANCED_BLEND_FILTERS: Record<string, new () => Filter> = {
  overlay: OverlayBlend,
  darken: DarkenBlend,
  lighten: LightenBlend,
  'color-dodge': ColorDodgeBlend,
  'color-burn': ColorBurnBlend,
  'hard-light': HardLightBlend,
  'soft-light': SoftLightBlend,
  difference: DifferenceBlend,
  exclusion: ExclusionBlend,
  subtract: SubtractBlend,
};

export function createGroupBlendFilter(mode: string): Filter | undefined {
  const shared: Record<string, string> = {
    multiply: 'b * s',
    darken: 'min(b, s)',
    'color-burn': 'colorBurn(b, s)',
    'linear-burn': 'max(vec3(0.0), b + s - vec3(1.0))',
    'darker-color': 'mix(b, s, step(lum(s), lum(b)))',
    lighten: 'max(b, s)',
    'color-dodge': 'colorDodge(b, s)',
    'lighter-color': 'mix(b, s, step(lum(b), lum(s)))',
    overlay: 'mix(2.0 * b * s, vec3(1.0) - 2.0 * (vec3(1.0) - b) * (vec3(1.0) - s), step(vec3(0.5), b))',
    'hard-light': 'mix(2.0 * b * s, vec3(1.0) - 2.0 * (vec3(1.0) - b) * (vec3(1.0) - s), step(vec3(0.5), s))',
    'soft-light': 'mix(b - (vec3(1.0) - 2.0 * s) * b * (vec3(1.0) - b), b + (2.0 * s - vec3(1.0)) * (softCurve(b) - b), step(vec3(0.5), s))',
    'vivid-light': 'vividLight(b, s)',
    'linear-light': 'clamp(b + 2.0 * s - vec3(1.0), vec3(0.0), vec3(1.0))',
    'pin-light': 'mix(min(b, 2.0 * s), max(b, 2.0 * s - vec3(1.0)), step(vec3(0.5), s))',
    'hard-mix': 'step(vec3(1.0), b + s)',
    difference: 'abs(b - s)',
    exclusion: 'b + s - 2.0 * b * s',
    subtract: 'max(vec3(0.0), b - s)',
    divide: 'divideBlend(b, s)',
    hue: 'setLum(setSat(s, sat(b)), lum(b))',
    saturation: 'setLum(setSat(b, sat(s)), lum(b))',
    color: 'setLum(s, lum(b))',
    luminosity: 'setLum(b, lum(s))',
  };
  const expression = shared[mode];
  if (!expression) return;
  const glFunctions = `
    vec3 softCurve(vec3 b) {
      return mix(((16.0 * b - 12.0) * b + 4.0) * b, sqrt(b), step(vec3(0.25), b));
    }
    vec3 colorDodge(vec3 b, vec3 s) {
      vec3 d = min(vec3(1.0), b / max(vec3(0.00001), vec3(1.0) - s));
      return mix(d, vec3(0.0), step(b, vec3(0.0)));
    }
    vec3 colorBurn(vec3 b, vec3 s) {
      vec3 d = vec3(1.0) - min(vec3(1.0), (vec3(1.0) - b) / max(vec3(0.00001), s));
      return mix(d, vec3(1.0), step(vec3(1.0), b));
    }
    vec3 vividLight(vec3 b, vec3 s) {
      vec3 burn = colorBurn(b, 2.0 * s);
      vec3 dodge = colorDodge(b, 2.0 * (s - vec3(0.5)));
      return mix(burn, dodge, step(vec3(0.5), s));
    }
    vec3 divideBlend(vec3 b, vec3 s) {
      vec3 d = min(vec3(1.0), b / max(vec3(0.00001), s));
      return mix(d, vec3(0.0), step(b, vec3(0.0)));
    }
    float lum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }
    float lo(vec3 c) { return min(c.r, min(c.g, c.b)); }
    float hi(vec3 c) { return max(c.r, max(c.g, c.b)); }
    float sat(vec3 c) { return hi(c) - lo(c); }
    vec3 setSat(vec3 c, float s) {
      float mn = lo(c), mx = hi(c);
      float cur = mx - mn;
      if (cur <= 0.00001) return vec3(0.0);
      return (c - vec3(mn)) * (s / cur);
    }
    vec3 setLum(vec3 c, float l) {
      c += l - lum(c);
      float n = lo(c), x = hi(c);
      if (n < 0.0) c = l + (c - l) * l / max(l - n, 0.00001);
      if (x > 1.0) c = l + (c - l) * (1.0 - l) / max(x - l, 0.00001);
      return clamp(c, 0.0, 1.0);
    }`;
  const gpuFunctions = `
    fn softCurve(b: vec3<f32>) -> vec3<f32> {
      return mix(((16.0 * b - vec3<f32>(12.0)) * b + vec3<f32>(4.0)) * b, sqrt(b), step(vec3<f32>(0.25), b));
    }
    fn colorDodge(b: vec3<f32>, s: vec3<f32>) -> vec3<f32> {
      let d = min(vec3<f32>(1.0), b / max(vec3<f32>(0.00001), vec3<f32>(1.0) - s));
      return mix(d, vec3<f32>(0.0), step(b, vec3<f32>(0.0)));
    }
    fn colorBurn(b: vec3<f32>, s: vec3<f32>) -> vec3<f32> {
      let d = vec3<f32>(1.0) - min(vec3<f32>(1.0), (vec3<f32>(1.0) - b) / max(vec3<f32>(0.00001), s));
      return mix(d, vec3<f32>(1.0), step(vec3<f32>(1.0), b));
    }
    fn vividLight(b: vec3<f32>, s: vec3<f32>) -> vec3<f32> {
      let burn = colorBurn(b, 2.0 * s);
      let dodge = colorDodge(b, 2.0 * (s - vec3<f32>(0.5)));
      return mix(burn, dodge, step(vec3<f32>(0.5), s));
    }
    fn divideBlend(b: vec3<f32>, s: vec3<f32>) -> vec3<f32> {
      let d = min(vec3<f32>(1.0), b / max(vec3<f32>(0.00001), s));
      return mix(d, vec3<f32>(0.0), step(b, vec3<f32>(0.0)));
    }
    fn lum(c: vec3<f32>) -> f32 { return dot(c, vec3<f32>(0.3, 0.59, 0.11)); }
    fn lo(c: vec3<f32>) -> f32 { return min(c.r, min(c.g, c.b)); }
    fn hi(c: vec3<f32>) -> f32 { return max(c.r, max(c.g, c.b)); }
    fn sat(c: vec3<f32>) -> f32 { return hi(c) - lo(c); }
    fn setSat(c: vec3<f32>, s: f32) -> vec3<f32> {
      let mn = lo(c);
      let mx = hi(c);
      let cur = mx - mn;
      if (cur <= 0.00001) { return vec3<f32>(0.0); }
      return (c - vec3<f32>(mn)) * (s / cur);
    }
    fn setLum(color: vec3<f32>, l: f32) -> vec3<f32> {
      let grey = vec3<f32>(l);
      var c = color + vec3<f32>(l - lum(color));
      let n = lo(c);
      let x = hi(c);
      if (n < 0.0) { c = grey + (c - grey) * (l / max(l - n, 0.00001)); }
      if (x > 1.0) { c = grey + (c - grey) * ((1.0 - l) / max(x - l, 0.00001)); }
      return clamp(c, vec3<f32>(0.0), vec3<f32>(1.0));
    }`;
  // Emit the source contribution only. Normal source-over adds the remaining backdrop.
  const filter = new BlendModeFilter({
    gl: {
      functions: glFunctions,
      main: `
        vec3 b = clamp(back.rgb / max(back.a, 0.00001), 0.0, 1.0);
        vec3 s = clamp(front.rgb / max(front.a, 0.00001), 0.0, 1.0);
        finalColor = vec4(front.rgb * (1.0 - back.a) + (${expression}) * (front.a * back.a), front.a);
      `,
    },
    gpu: {
      functions: gpuFunctions,
      main: `
        let b = clamp(back.rgb / max(back.a, 0.00001), vec3<f32>(0.0), vec3<f32>(1.0));
        let s = clamp(front.rgb / max(front.a, 0.00001), vec3<f32>(0.0), vec3<f32>(1.0));
        out = vec4<f32>(front.rgb * (1.0 - back.a) + (${expression.replaceAll('vec3(', 'vec3<f32>(')}) * (front.a * back.a), front.a);
      `,
    },
  });
  filter.clipToViewport = true;
  filter.resolution = 'inherit';
  return filter;
}

const screentoneVert = `in vec2 aPosition;
out vec2 vTextureCoord;
out vec2 vCanvasCoord;

uniform vec4 uInputSize;
uniform vec4 uOutputFrame;
uniform vec4 uOutputTexture;
uniform mat3 uCanvasMatrix;

vec4 filterVertexPosition(vec2 position)
{
    vec2 p = position * uOutputFrame.zw + uOutputFrame.xy;
    p.x = p.x * (2.0 / uOutputTexture.x) - 1.0;
    p.y = p.y * (2.0 * uOutputTexture.z / uOutputTexture.y) - uOutputTexture.z;
    return vec4(p, 0.0, 1.0);
}

void main(void)
{
    gl_Position = filterVertexPosition(aPosition);
    vTextureCoord = aPosition * (uOutputFrame.zw * uInputSize.zw);
    vCanvasCoord = (uCanvasMatrix * vec3(vTextureCoord, 1.0)).xy;
}
`;

const screentoneFrag = `#version 300 es
precision highp float;
in vec2 vTextureCoord;
in vec2 vCanvasCoord;
out vec4 finalColor;
uniform sampler2D uTexture;
uniform vec2 uResolution;
uniform float uDensity;
uniform float uAngle;
uniform float uDotScale;

void main() {
    // Compute canvas-space grid coordinates and screen derivatives in uniform control flow
    // before any per-pixel early return (required by GLSL ES 3.00).
    float cosA = cos(uAngle);
    float sinA = sin(uAngle);
    vec2 rotP = vec2(
        vCanvasCoord.x * cosA - vCanvasCoord.y * sinA,
        vCanvasCoord.x * sinA + vCanvasCoord.y * cosA
    );
    float cellSize = max(2.0, uResolution.x / max(1.0, uDensity));
    vec2 gridPos = rotP / cellSize;
    float pxInCell = max(length(dFdx(gridPos)), length(dFdy(gridPos)));

    vec4 sampleCol = texture(uTexture, vTextureCoord);
    if (sampleCol.a <= 0.001) {
        finalColor = vec4(0.0);
        return;
    }

    // Unpremultiply RGB for accurate perceptual luminance on semi-transparent paint
    vec3 rgb = clamp(sampleCol.rgb / sampleCol.a, 0.0, 1.0);
    float lum = dot(rgb, vec3(0.299, 0.587, 0.114));
    float maxRadius = 0.5 * clamp(uDotScale, 0.5, 1.8);
    float dotRadius = maxRadius * sqrt(clamp(1.0 - lum, 0.0, 1.0));
    if (dotRadius <= 0.0001) {
        finalColor = vec4(0.0);
        return;
    }

    vec2 cellCoord = fract(gridPos) - vec2(0.5);
    float dist = length(cellCoord);
    float edgeSmooth = max(0.001, pxInCell * 0.75);
    float dotAlpha = 1.0 - smoothstep(dotRadius - edgeSmooth, dotRadius + edgeSmooth, dist);

    // Smoothly blend toward average dot area when zoomed far out past Nyquist to avoid moire
    float moireBlend = smoothstep(0.35, 0.85, pxInCell);
    if (moireBlend > 0.0) {
        float avgCoverage = clamp(3.14159265 * dotRadius * dotRadius, 0.0, 1.0);
        dotAlpha = mix(dotAlpha, avgCoverage, moireBlend);
    }

    // Keep premultiplied alpha valid so gaps between dots remain transparent
    finalColor = sampleCol * dotAlpha;
}
`;

const UNIT_SPRITE_TEXTURE = { orig: { width: 1, height: 1 } };
const ZERO_ANCHOR = { x: 0, y: 0 };

type RenderGroupLike = {
  worldTransform: Matrix;
  renderGroupParent?: RenderGroupLike | null;
};

type GlobalUniformRendererLike = {
  globalUniforms?: {
    globalUniformData?: {
      worldTransformMatrix?: Matrix;
    };
  };
};

/**
 * Computes the affine matrix mapping canvas pixels (`refContainer` local space) into the
 * active render pass target space. Replaces the root render group's transform whenever
 * `renderer.render({ container, target, transform })` overrides `globalUniforms.worldTransformMatrix`.
 */
export function resolveCanvasWorldTransform(
  refContainer: Pick<Container, 'worldTransform' | 'renderGroup' | 'parentRenderGroup'>,
  globalWorldTransform: Matrix | null | undefined,
  out = new Matrix(),
): Matrix {
  out.copyFrom(refContainer.worldTransform);
  if (!globalWorldTransform) return out;
  const activeGroup = (refContainer.renderGroup ?? refContainer.parentRenderGroup) as RenderGroupLike | null | undefined;
  const groupWorld = activeGroup?.worldTransform;
  if (groupWorld && groupWorld === globalWorldTransform) return out;
  if (
    groupWorld &&
    Math.abs(groupWorld.a - globalWorldTransform.a) < 1e-6 &&
    Math.abs(groupWorld.b - globalWorldTransform.b) < 1e-6 &&
    Math.abs(groupWorld.c - globalWorldTransform.c) < 1e-6 &&
    Math.abs(groupWorld.d - globalWorldTransform.d) < 1e-6 &&
    Math.abs(groupWorld.tx - globalWorldTransform.tx) < 1e-4 &&
    Math.abs(groupWorld.ty - globalWorldTransform.ty) < 1e-4
  ) {
    return out;
  }
  if (
    groupWorld &&
    (groupWorld.a !== 1 || groupWorld.b !== 0 || groupWorld.c !== 0 || groupWorld.d !== 1 || groupWorld.tx !== 0 || groupWorld.ty !== 0)
  ) {
    out.prepend(new Matrix().copyFrom(groupWorld).invert());
  }
  out.prepend(globalWorldTransform);
  return out;
}

export class ScreentoneFilter extends Filter {
  private readonly screentoneUniforms: UniformGroup;
  private refContainer: Container | null;
  private readonly combinedWorld = new Matrix();
  private readonly refProxy: Sprite;
  private paramsKey = '';

  constructor(
    density: number,
    angleRad: number,
    dotScale: number,
    canvasWidth: number,
    canvasHeight: number,
    refContainer: Container | null = null,
  ) {
    const screentoneUniforms = new UniformGroup({
      uCanvasMatrix: { value: new Matrix(), type: 'mat3x3<f32>' },
      uResolution: { value: new Float32Array([canvasWidth, canvasHeight]), type: 'vec2<f32>' },
      uDensity: { value: density, type: 'f32' },
      uAngle: { value: angleRad, type: 'f32' },
      uDotScale: { value: dotScale, type: 'f32' },
    });
    super({
      glProgram: GlProgram.from({
        vertex: screentoneVert,
        fragment: screentoneFrag,
        name: 'lumina-screentone-filter',
      }),
      resolution: 'inherit',
      resources: { screentoneUniforms },
    });
    this.screentoneUniforms = screentoneUniforms;
    this.refContainer = refContainer;
    const self = this;
    this.refProxy = {
      get worldTransform() {
        return self.combinedWorld;
      },
      get renderGroup() {
        return self.refContainer?.renderGroup ?? null;
      },
      get parentRenderGroup() {
        return self.refContainer?.parentRenderGroup ?? null;
      },
      texture: UNIT_SPRITE_TEXTURE,
      anchor: ZERO_ANCHOR,
    } as unknown as Sprite;
    this.setParams(density, angleRad, dotScale, canvasWidth, canvasHeight);
  }

  public setReferenceContainer(container: Container | null): void {
    this.refContainer = container;
  }

  public setParams(density: number, angleRad: number, dotScale: number, canvasWidth?: number, canvasHeight?: number): void {
    const u = this.screentoneUniforms.uniforms;
    const res = u.uResolution as Float32Array;
    const w = canvasWidth ?? res[0];
    const h = canvasHeight ?? res[1];
    const key = `${density}|${angleRad}|${dotScale}|${w}|${h}`;
    if (key === this.paramsKey) return;
    this.paramsKey = key;
    res[0] = w;
    res[1] = h;
    u.uDensity = density;
    u.uAngle = angleRad;
    u.uDotScale = dotScale;
    this.screentoneUniforms.update();
  }

  public override apply(filterManager: FilterSystem, input: Texture, output: RenderSurface, clearMode: boolean): void {
    const u = this.screentoneUniforms.uniforms;
    const canvasMatrix = u.uCanvasMatrix as Matrix;
    if (this.refContainer) {
      const globalMat = (filterManager.renderer as GlobalUniformRendererLike | undefined)
        ?.globalUniforms?.globalUniformData?.worldTransformMatrix;
      resolveCanvasWorldTransform(this.refContainer, globalMat, this.combinedWorld);
      filterManager.calculateSpriteMatrix(canvasMatrix, this.refProxy);
    } else {
      canvasMatrix.set(input.source.width, 0, 0, input.source.height, 0, 0);
    }
    this.screentoneUniforms.update();
    filterManager.applyFilter(this, input, output, clearMode);
  }
}

export function createScreentoneFilter(
  density: number,
  angleRad: number,
  dotScale: number,
  canvasWidth: number,
  canvasHeight: number,
  refContainer: Container | null = null,
): ScreentoneFilter {
  return new ScreentoneFilter(density, angleRad, dotScale, canvasWidth, canvasHeight, refContainer);
}

export function mapPixiBlendMode(blendMode: BlendMode) {
  const normalized = blendMode.toLowerCase().replace(/_/g, '-');
  switch (normalized) {
    case 'multiply':
      return 'multiply';
    case 'screen':
      return 'screen';
    case 'overlay':
      return 'overlay';
    case 'darken':
      return 'darken';
    case 'lighten':
      return 'lighten';
    case 'color-dodge':
      return 'color-dodge';
    case 'color-burn':
      return 'color-burn';
    case 'linear-burn':
      return 'linear-burn';
    case 'darker-color':
      return 'darker-color';
    case 'lighter-color':
      return 'lighter-color';
    case 'hard-light':
      return 'hard-light';
    case 'soft-light':
      return 'soft-light';
    case 'vivid-light':
      return 'vivid-light';
    case 'linear-light':
      return 'linear-light';
    case 'pin-light':
      return 'pin-light';
    case 'hard-mix':
      return 'hard-mix';
    case 'difference':
      return 'difference';
    case 'exclusion':
      return 'exclusion';
    case 'subtract':
      return 'subtract';
    case 'divide':
      return 'divide';
    case 'hue':
      return 'hue';
    case 'saturation':
      return 'saturation';
    case 'color':
      return 'color';
    case 'luminosity':
      return 'luminosity';
    case 'add':
    case 'linear-dodge':
    case 'glow':
      return 'add';
    case 'erase':
      return 'erase';
    default:
      return 'normal';
  }
}

/**
 * A3.3 GPU Motion Blur Filter (動態模糊濾鏡)
 * Operates strictly in canvas pixel coordinates via `CanvasPlacement` + `followZoomPadding`
 * so the streak direction matches subframe-accumulated exports regardless of zoom or DPR.
 * Only attached when motion speed > 0 (stationary frames never touch this filter).
 */
import { Container, Filter, GlProgram, UniformGroup, type FilterSystem, type RenderSurface, type Texture } from 'pixi.js';
import {
  CanvasPlacement,
  canvasFilterVert,
  canvasSampling,
  canvasUniforms,
  followZoomPadding,
} from './filterMaskFilters';

const motionBlurFrag = `${canvasSampling}
uniform vec2 uVelocity;
uniform float uAngularDelta;
uniform vec2 uPivot;
uniform float uSamples;

void main(void) {
  if (offCanvas()) { finalColor = texture(uTexture, vTextureCoord); return; }
  float speed = length(uVelocity);
  if (speed < 0.05 && abs(uAngularDelta) < 0.0005) {
    finalColor = texture(uTexture, vTextureCoord);
    return;
  }
  int n = int(clamp(floor(uSamples + 0.5), 2.0, 32.0));
  vec4 acc = vec4(0.0);
  float invN = 1.0 / float(n);
  vec2 rel = vCanvas - uPivot;
  for (int i = 0; i < 32; i++) {
    if (i >= n) break;
    float t = ((float(i) + 0.5) * invN) - 0.5;
    vec2 shift = uVelocity * t;
    if (abs(uAngularDelta) >= 0.0005) {
      float ang = -uAngularDelta * t;
      float ca = cos(ang);
      float sa = sin(ang);
      vec2 rotRel = vec2(rel.x * ca - rel.y * sa, rel.x * sa + rel.y * ca);
      shift += (rotRel - rel);
    }
    vec2 at = clamp(vCanvas - shift, vec2(0.5), max(uCanvasResolution - 0.5, vec2(0.5)));
    vec2 uv = (uTextureMatrix * vec3(at, 1.0)).xy;
    acc += texture(uTexture, clamp(uv, uInputClamp.xy, uInputClamp.zw));
  }
  finalColor = acc * invN;
}
`;

export interface MotionBlurRenderParams {
  vx: number;
  vy: number;
  angularDelta: number;
  pivotX: number;
  pivotY: number;
  samples: number;
}

export class MotionBlurFilter extends Filter {
  private readonly placement: CanvasPlacement;
  private readonly group: UniformGroup;
  private refContainer: Container | null;
  private reachPx = 0;

  constructor(
    params: MotionBlurRenderParams,
    canvasWidth: number,
    canvasHeight: number,
    refContainer: Container | null = null
  ) {
    const group = new UniformGroup({
      ...canvasUniforms(canvasWidth, canvasHeight),
      uVelocity: { value: new Float32Array([params.vx, params.vy]), type: 'vec2<f32>' },
      uAngularDelta: { value: params.angularDelta, type: 'f32' },
      uPivot: { value: new Float32Array([params.pivotX, params.pivotY]), type: 'vec2<f32>' },
      uSamples: { value: Math.max(2, Math.min(32, Math.round(params.samples))), type: 'f32' },
    });
    super({
      glProgram: GlProgram.from({
        vertex: canvasFilterVert,
        fragment: motionBlurFrag,
        name: 'lumina-motion-blur',
      }),
      resolution: 'inherit',
      resources: { motionBlurUniforms: group },
    });
    this.refContainer = refContainer;
    this.group = group;
    this.placement = new CanvasPlacement(() => this.refContainer);
    this.reachPx = Math.ceil(Math.hypot(params.vx, params.vy) * 0.55) + 4;
    followZoomPadding(this, () => this.reachPx, () => this.refContainer);
  }

  public setParams(
    params: MotionBlurRenderParams,
    canvasWidth: number,
    canvasHeight: number,
    refContainer?: Container | null
  ): void {
    if (refContainer !== undefined) this.refContainer = refContainer;
    const u = this.group.uniforms as {
      uVelocity: Float32Array;
      uAngularDelta: number;
      uPivot: Float32Array;
      uSamples: number;
      uCanvasResolution: Float32Array;
    };
    u.uVelocity[0] = params.vx;
    u.uVelocity[1] = params.vy;
    u.uAngularDelta = params.angularDelta;
    u.uPivot[0] = params.pivotX;
    u.uPivot[1] = params.pivotY;
    u.uSamples = Math.max(2, Math.min(32, Math.round(params.samples)));
    u.uCanvasResolution[0] = canvasWidth;
    u.uCanvasResolution[1] = canvasHeight;
    this.reachPx = Math.ceil(Math.hypot(params.vx, params.vy) * 0.55) + 4;
    this.group.update();
  }

  public override apply(filterManager: FilterSystem, input: Texture, output: RenderSurface, clearMode: boolean): void {
    this.placement.place(filterManager, input, this.group, new Set([this.group]));
    filterManager.applyFilter(this, input, output, clearMode);
  }
}

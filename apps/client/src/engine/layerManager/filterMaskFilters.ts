import { Container, Filter, GlProgram, Matrix, Sprite, Texture, UniformGroup, type FilterSystem, type RenderSurface } from 'pixi.js';
import type { FilterMaskKind, LayerFilterMask } from '@atelier/shared';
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

const filterMaskVert = `
in vec2 aPosition;
out vec2 vTextureCoord;
out vec2 vCanvasUv;

uniform vec4 uInputSize;
uniform vec4 uOutputFrame;
uniform vec4 uOutputTexture;
uniform mat3 uCanvasMatrix;
uniform vec2 uCanvasResolution;

vec4 filterVertexPosition(void) {
  vec2 position = aPosition * uOutputFrame.zw + uOutputFrame.xy;
  position.x = position.x * (2.0 / uOutputTexture.x) - 1.0;
  position.y = position.y * (2.0 * uOutputTexture.z / uOutputTexture.y) - uOutputTexture.z;
  return vec4(position, 0.0, 1.0);
}

vec2 filterTextureCoord(void) {
  return aPosition * (uOutputFrame.zw * uInputSize.zw);
}

void main(void) {
  gl_Position = filterVertexPosition();
  vTextureCoord = filterTextureCoord();
  vec2 canvasPos = (uCanvasMatrix * vec3(vTextureCoord, 1.0)).xy;
  vCanvasUv = canvasPos / max(uCanvasResolution, vec2(1.0));
}
`;

const filterMaskFrag = `
precision highp float;

in vec2 vTextureCoord;
in vec2 vCanvasUv;
out vec4 finalColor;

uniform sampler2D uTexture;
uniform sampler2D uMaskTexture;
uniform vec4 uInputSize;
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

vec4 sampleBlur(vec2 uv, float radiusPx) {
  vec2 texel = uInputSize.zw;
  float r = clamp(radiusPx, 0.5, 24.0);
  vec4 acc = texture(uTexture, uv) * 0.22;
  float wSum = 0.22;
  for (int i = 1; i <= 4; i++) {
    float fi = float(i) * 0.25 * r;
    float w = exp(-0.18 * float(i * i));
    acc += texture(uTexture, uv + vec2(fi * texel.x, 0.0)) * w * 0.5;
    acc += texture(uTexture, uv - vec2(fi * texel.x, 0.0)) * w * 0.5;
    acc += texture(uTexture, uv + vec2(0.0, fi * texel.y)) * w * 0.5;
    acc += texture(uTexture, uv - vec2(0.0, fi * texel.y)) * w * 0.5;
    float diag = fi * 0.7071;
    acc += texture(uTexture, uv + vec2(diag * texel.x, diag * texel.y)) * w * 0.35;
    acc += texture(uTexture, uv + vec2(-diag * texel.x, diag * texel.y)) * w * 0.35;
    acc += texture(uTexture, uv + vec2(diag * texel.x, -diag * texel.y)) * w * 0.35;
    acc += texture(uTexture, uv + vec2(-diag * texel.x, -diag * texel.y)) * w * 0.35;
    wSum += w * 3.4;
  }
  return acc / max(wSum, 0.0001);
}

void main(void) {
  vec4 src = texture(uTexture, vTextureCoord);
  float maskVal = 1.0;
  if (uHasMask > 0.5) {
    vec2 muv = clamp(vCanvasUv, 0.0, 1.0);
    vec4 ms = texture(uMaskTexture, muv);
    maskVal = dot(ms.rgb, vec3(0.299, 0.587, 0.114));
  }
  if (uInverted > 0.5) maskVal = 1.0 - maskVal;
  float mixAmount = clamp(uOpacity * maskVal, 0.0, 1.0);
  if (mixAmount <= 0.0001) {
    finalColor = src;
    return;
  }

  vec3 straight = src.a > 0.0001 ? clamp(src.rgb / src.a, 0.0, 1.0) : vec3(0.0);
  vec4 filtered = src;
  int kind = int(uKind + 0.5);

  if (kind == 0) {
    // gaussian blur (premultiplied-safe)
    filtered = sampleBlur(vTextureCoord, uParamA.x);
  } else if (kind == 1) {
    // colorAdjust: uParamA = (hueDeg, satPct, lightPct, brightPct), uParamB.x = contrastPct
    vec3 hsl = rgb2hsl(straight);
    hsl.x = fract(hsl.x + uParamA.x / 360.0);
    hsl.y = clamp(hsl.y * (1.0 + uParamA.y / 100.0), 0.0, 1.0);
    hsl.z = clamp(hsl.z + uParamA.z / 100.0, 0.0, 1.0);
    vec3 rgb = hsl2rgb(hsl);
    rgb = clamp(rgb + uParamA.w / 100.0, 0.0, 1.0);
    float cFactor = 1.0 + uParamB.x / 100.0;
    rgb = clamp((rgb - 0.5) * cFactor + 0.5, 0.0, 1.0);
    filtered = vec4(rgb * src.a, src.a);
  } else if (kind == 2) {
    // levels: uParamA = (inBlack, inWhite, gamma, outBlack), uParamB.x = outWhite
    float inSpan = max(0.004, (uParamA.y - uParamA.x) / 255.0);
    vec3 norm = clamp((straight - uParamA.x / 255.0) / inSpan, 0.0, 1.0);
    float invGamma = 1.0 / max(0.1, uParamA.z);
    norm = pow(norm, vec3(invGamma));
    vec3 mapped = mix(vec3(uParamA.w / 255.0), vec3(uParamB.x / 255.0), norm);
    filtered = vec4(clamp(mapped, 0.0, 1.0) * src.a, src.a);
  } else if (kind == 3 || kind == 4) {
    // bloom / glow: uParamA = (threshold, radius, intensity, warmth)
    vec4 blur = sampleBlur(vTextureCoord, max(1.0, uParamA.y));
    vec3 blurStraight = blur.a > 0.0001 ? blur.rgb / blur.a : vec3(0.0);
    float luma = dot(blurStraight, vec3(0.2126, 0.7152, 0.0722));
    float thresh = clamp(uParamA.x / 255.0, 0.0, 0.99);
    float glowAmt = smoothstep(thresh * 0.85, 1.0, luma) * (uParamA.z / 100.0);
    vec3 warmTint = kind == 3
      ? vec3(1.0 + uParamA.w * 0.003, 1.0 + uParamA.w * 0.001, max(0.6, 1.0 - uParamA.w * 0.003))
      : vec3(1.0);
    vec3 addRgb = blur.rgb * glowAmt * warmTint;
    float outA = clamp(max(src.a, blur.a * glowAmt * 0.65), 0.0, 1.0);
    filtered = vec4(clamp(src.rgb + addRgb, 0.0, outA), outA);
  } else if (kind == 5) {
    // chromatic aberration: uParamA = (shiftX, shiftY, angleDeg, 0)
    float rad = radians(uParamA.z);
    vec2 baseShift = vec2(uParamA.x, uParamA.y);
    vec2 rotShift = vec2(
      baseShift.x * cos(rad) - baseShift.y * sin(rad),
      baseShift.x * sin(rad) + baseShift.y * cos(rad)
    ) * uInputSize.zw;
    vec4 sR = texture(uTexture, vTextureCoord + rotShift);
    vec4 sB = texture(uTexture, vTextureCoord - rotShift);
    float outA = max(src.a, max(sR.a, sB.a));
    filtered = vec4(sR.r, src.g, sB.b, outA);
  } else if (kind == 6) {
    // oilPaint: posterize + subtle smooth
    vec4 smoothPx = sampleBlur(vTextureCoord, max(1.0, uParamA.x));
    vec3 smStraight = smoothPx.a > 0.0001 ? smoothPx.rgb / smoothPx.a : vec3(0.0);
    float lv = max(2.0, uParamA.y);
    vec3 quant = floor(smStraight * lv + 0.5) / lv;
    filtered = vec4(clamp(quant, 0.0, 1.0) * smoothPx.a, smoothPx.a);
  } else if (kind == 7) {
    // grayscale
    float g = dot(straight, vec3(0.299, 0.587, 0.114));
    filtered = vec4(vec3(g) * src.a, src.a);
  } else if (kind == 8) {
    // invert
    filtered = vec4((1.0 - straight) * src.a, src.a);
  } else if (kind == 9) {
    // propagateColors: expand nearby opaque RGB into edge alpha
    vec4 blur = sampleBlur(vTextureCoord, max(1.0, uParamA.x));
    if (src.a < 0.05 && blur.a > 0.01) {
      vec3 expRgb = blur.rgb / blur.a;
      float outA = uParamA.y > 0.5 ? src.a : clamp(blur.a, 0.0, 1.0);
      filtered = vec4(expRgb * outA, outA);
    } else {
      filtered = src;
    }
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
};

function packMaskParams(mask: LayerFilterMask): [Float32Array, Float32Array] {
  const p = mask.params ?? {};
  const num = (k: string, fb: number) => {
    const v = p[k];
    return typeof v === 'number' && Number.isFinite(v) ? v : fb;
  };
  switch (mask.kind) {
    case 'gaussian':
      return [new Float32Array([num('radius', 6), 0, 0, 0]), new Float32Array([0, 0, 0, 0])];
    case 'colorAdjust':
      return [
        new Float32Array([num('hue', 0), num('saturation', 0), num('lightness', 0), num('brightness', 0)]),
        new Float32Array([num('contrast', 0), 0, 0, 0]),
      ];
    case 'levels':
      return [
        new Float32Array([num('inBlack', 0), num('inWhite', 255), num('gamma', 1), num('outBlack', 0)]),
        new Float32Array([num('outWhite', 255), 0, 0, 0]),
      ];
    case 'bloom':
      return [
        new Float32Array([num('threshold', 170), num('radius', 10), num('intensity', 75), num('warmth', 15)]),
        new Float32Array([0, 0, 0, 0]),
      ];
    case 'glow':
      return [
        new Float32Array([num('threshold', 180), num('radius', 10), num('intensity', 65), 0]),
        new Float32Array([0, 0, 0, 0]),
      ];
    case 'chromatic':
      return [
        new Float32Array([num('shiftX', 5), num('shiftY', 0), num('angle', 0), 0]),
        new Float32Array([0, 0, 0, 0]),
      ];
    case 'oilPaint':
      return [
        new Float32Array([num('radius', 3), num('levels', 14), 0, 0]),
        new Float32Array([0, 0, 0, 0]),
      ];
    case 'propagateColors':
      return [
        new Float32Array([num('radius', 4), p.preserveAlpha ? 1 : 0, num('alphaThreshold', 12), 0]),
        new Float32Array([0, 0, 0, 0]),
      ];
    case 'grayscale':
    case 'invert':
    default:
      return [new Float32Array([0, 0, 0, 0]), new Float32Array([0, 0, 0, 0])];
  }
}

export function hasActiveFilterMasks(masks?: readonly LayerFilterMask[] | null): boolean {
  if (!masks || masks.length === 0) return false;
  return masks.some((m) => m && m.enabled && (m.opacity ?? 1) > 0.001);
}

export function filterMasksCacheKey(masks?: readonly LayerFilterMask[] | null): string {
  if (!masks || masks.length === 0) return '';
  const active = masks.filter((m) => m && m.enabled && (m.opacity ?? 1) > 0.001);
  if (active.length === 0) return '';
  return active
    .map((m) => `${m.id}:${m.kind}:${m.opacity}:${m.inverted ? 1 : 0}:${JSON.stringify(m.params)}:${m.maskDataUrl?.length ?? 0}:${m.maskDataUrl?.slice(-12) ?? ''}`)
    .join('|');
}

export class LiveLayerFilterMaskFilter extends Filter {
  private readonly fmUniforms: UniformGroup;
  private refContainer: Container | null;
  private readonly combinedWorld = new Matrix();
  private readonly refProxy: Sprite;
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
      uCanvasMatrix: { value: new Matrix(), type: 'mat3x3<f32>' },
      uCanvasResolution: { value: new Float32Array([canvasWidth, canvasHeight]), type: 'vec2<f32>' },
      uKind: { value: KIND_INDEX[mask.kind] ?? 0, type: 'f32' },
      uOpacity: { value: Math.max(0, Math.min(1, mask.opacity ?? 1)), type: 'f32' },
      uInverted: { value: mask.inverted ? 1 : 0, type: 'f32' },
      uHasMask: { value: 0, type: 'f32' },
      uParamA: { value: paramA, type: 'vec4<f32>' },
      uParamB: { value: paramB, type: 'vec4<f32>' },
    });
    const blurPad =
      mask.kind === 'gaussian' || mask.kind === 'bloom' || mask.kind === 'glow'
        ? Math.min(24, Math.ceil(Number(mask.params?.radius ?? 8)))
        : mask.kind === 'chromatic'
          ? Math.min(20, Math.ceil(Math.hypot(Number(mask.params?.shiftX ?? 5), Number(mask.params?.shiftY ?? 0))))
          : 0;
    super({
      glProgram: GlProgram.from({
        vertex: filterMaskVert,
        fragment: filterMaskFrag,
        name: 'lumina-live-filter-mask',
      }),
      padding: blurPad,
      resolution: 'inherit',
      resources: {
        fmUniforms,
        uMaskTexture: Texture.WHITE.source,
      },
    });
    this.fmUniforms = fmUniforms;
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

    if (mask.maskDataUrl && typeof Image !== 'undefined') {
      const img = new Image();
      img.onload = () => {
        if (this.disposed) return;
        const tex = Texture.from(img);
        this.ownedMaskTexture = tex;
        this.resources.uMaskTexture = tex.source;
        this.fmUniforms.uniforms.uHasMask = 1;
        this.fmUniforms.update();
        onMaskTextureReady?.();
      };
      img.src = mask.maskDataUrl;
    }
  }

  public override apply(filterManager: FilterSystem, input: Texture, output: RenderSurface, clearMode: boolean): void {
    const u = this.fmUniforms.uniforms;
    const canvasMatrix = u.uCanvasMatrix as Matrix;
    if (this.refContainer) {
      const globalMat = (filterManager.renderer as GlobalUniformRendererLike | undefined)
        ?.globalUniforms?.globalUniformData?.worldTransformMatrix;
      resolveCanvasWorldTransform(this.refContainer, globalMat, this.combinedWorld);
      filterManager.calculateSpriteMatrix(canvasMatrix, this.refProxy);
    } else {
      canvasMatrix.set(input.source.width, 0, 0, input.source.height, 0, 0);
    }
    this.fmUniforms.update();
    filterManager.applyFilter(this, input, output, clearMode);
  }

  public override destroy(): void {
    this.disposed = true;
    this.ownedMaskTexture?.destroy(true);
    this.ownedMaskTexture = null;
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
  if (!masks || masks.length === 0) return [];
  const out: LiveLayerFilterMaskFilter[] = [];
  for (const mask of masks) {
    if (!mask || !mask.enabled || (mask.opacity ?? 1) <= 0.001) continue;
    out.push(new LiveLayerFilterMaskFilter(mask, canvasWidth, canvasHeight, refContainer, onMaskTextureReady));
  }
  return out;
}

import {
  Filter,
  GlProgram,
  Texture,
  TexturePool,
  UniformGroup,
  type Container,
  type FilterSystem,
  type RenderSurface,
} from 'pixi.js';
import {
  computeLayerEffectsPadding,
  hasActiveLayerEffects,
  hexToRgb01,
  layerEffectBlurRadius,
  layerEffectsKey,
  type LayerEffectOverlayBlendMode,
  type LayerEffectsMeta,
} from '@atelier/shared';
import {
  canvasFilterVert, CanvasPassFilter, CanvasPlacement, canvasSampling, canvasUniforms, followZoomPadding,
} from './layerManager/filterMaskFilters';

const OVERLAY_BLEND_ID: Record<LayerEffectOverlayBlendMode, number> = {
  normal: 0,
  multiply: 1,
  screen: 2,
  overlay: 3,
};

/** Reads a texture made by an earlier pass at the exact pixel, never between two */
const readExact = `
vec4 exact(sampler2D map, vec2 uv) {
  return texelFetch(map, ivec2(uv * vec2(textureSize(map, 0))), 0);
}

/** The layer d canvas pixels from here; nothing is painted outside the canvas */
vec4 inside(vec2 d) {
  vec2 at = vCanvas + d;
  if (any(lessThan(at, vec2(0.0))) || any(greaterThan(at, uCanvasResolution))) return vec4(0.0);
  return near(d);
}
`;

/** Canvas pixels to the nearest painted pixel in this column (255: none within reach) */
const columnFrag = `${canvasSampling}${readExact}
uniform float uReach;

void main(void) {
  float found = 255.0;
  for (int i = 0; i <= 80; i++) {
    float k = float(i) * uStride;
    if (k > uReach) break;
    if (max(inside(vec2(0.0, k)).a, inside(vec2(0.0, -k)).a) * 255.0 > 15.5) { found = k; break; }
  }
  finalColor = vec4(found / 255.0, 0.0, 0.0, 1.0);
}
`;

/** Straight-line distance to the nearest painted pixel, in 1/255 canvas pixels over two channels */
const distanceFrag = `${canvasSampling}${readExact}
uniform float uReach;

float column(float x) {
  vec2 uv = (uTextureMatrix * vec3(vCanvas + vec2(x, 0.0), 1.0)).xy;
  if (any(lessThan(uv, uInputClamp.xy)) || any(greaterThan(uv, uInputClamp.zw))) return 65025.0;
  float d = floor(exact(uTexture, uv).r * 255.0 + 0.5);
  return d > 254.5 ? 65025.0 : d * d;
}

void main(void) {
  float best = column(0.0);
  for (int i = 1; i <= 80; i++) {
    float k = float(i) * uStride;
    if (k > uReach || k * k >= best) break;
    best = min(best, k * k + min(column(k), column(-k)));
  }
  float d = min(254.0, sqrt(best));
  finalColor = vec4(floor(d) / 255.0, fract(d), 0.0, 1.0);
}
`;

const readDistance = `
uniform sampler2D uDistance;

float distanceAt(vec2 uv) {
  vec2 d = exact(uDistance, uv).rg;
  return floor(d.r * 255.0 + 0.5) + d.g;
}
`;

/** Weight of a pixel k away after three box blurs of radius r in a row */
const blurWeights = `
vec3 blurWeight(float k, vec3 r) {
  vec3 j = 3.0 * r - k;
  vec3 far = j - (2.0 * r + 1.0);
  vec3 w = step(0.0, j) * (j + 1.0) * (j + 2.0) - 3.0 * step(0.0, far) * (far + 1.0) * (far + 2.0);
  return max(w, vec3(0.0));
}
`;

/**
 * The shapes behind the layer, blurred across: shadow (moved and spread), glow (spread) and, for the
 * watercolour edge, the layer's own coverage. The second pass blurs them down.
 */
const shapesFrag = `${canvasSampling}${readExact}${readDistance}${blurWeights}
uniform vec3 uRadii;
uniform vec2 uShift;
uniform vec2 uSpread;

float shape(vec2 d, float spread) {
  float a = inside(d).a;
  if (spread <= 0.0) return a;
  vec2 uv = d == vec2(0.0) ? vTextureCoord : (uTextureMatrix * vec3(vCanvas + d, 1.0)).xy;
  if (any(lessThan(uv, uInputClamp.xy)) || any(greaterThan(uv, uInputClamp.zw))) return a;
  return max(a, clamp((spread - distanceAt(uv)) / uStride + 0.5, 0.0, 1.0));
}

vec3 shapes(float k) {
  // Blurs repeat the last pixel at the canvas edge
  float x = clamp(vCanvas.x + k, min(vCanvas.x, 0.5), max(vCanvas.x, uCanvasResolution.x - 0.5)) - vCanvas.x;
  return vec3(shape(vec2(x, 0.0) - uShift, uSpread.x), shape(vec2(x, 0.0), uSpread.y), inside(vec2(x, 0.0)).a);
}

void main(void) {
  vec3 total = blurWeight(0.0, uRadii);
  vec3 sum = shapes(0.0) * total;
  float reach = 3.0 * max(uRadii.x, max(uRadii.y, uRadii.z));
  for (int i = 1; i <= 110; i++) {
    float k = float(i) * uStride;
    if (k > reach) break;
    vec3 w = blurWeight(k, uRadii);
    sum += (shapes(k) + shapes(-k)) * w;
    total += 2.0 * w;
  }
  finalColor = vec4(sum / total, 1.0);
}
`;

const downFrag = `${canvasSampling}${blurWeights}
uniform vec3 uRadii;

void main(void) {
  vec3 total = blurWeight(0.0, uRadii);
  vec3 sum = near(vec2(0.0)).rgb * total;
  float reach = 3.0 * max(uRadii.x, max(uRadii.y, uRadii.z));
  for (int i = 1; i <= 110; i++) {
    float k = float(i) * uStride;
    if (k > reach) break;
    vec3 w = blurWeight(k, uRadii);
    sum += (near(vec2(0.0, k)).rgb + near(vec2(0.0, -k)).rgb) * w;
    total += 2.0 * w;
  }
  finalColor = vec4(sum / total, 1.0);
}
`;

const overlayBlend = `
// Overlay: x=enabled(0/1), y=opacity, z=blendMode(0=normal,1=multiply,2=screen,3=overlay)
uniform vec4 uOverlayParams;
uniform vec3 uOverlayColor;

vec3 withOverlay(vec3 base) {
  if (uOverlayParams.x < 0.5) return base;
  vec3 ov = uOverlayColor;
  float mode = uOverlayParams.z;
  vec3 mixed = mode < 0.5 ? ov
    : mode < 1.5 ? base * ov
    : mode < 2.5 ? vec3(1.0) - (vec3(1.0) - base) * (vec3(1.0) - ov)
    : mix(2.0 * base * ov, vec3(1.0) - 2.0 * (vec3(1.0) - base) * (vec3(1.0) - ov), step(0.5, base));
  return mix(base, mixed, uOverlayParams.y);
}
`;

/** The colour that runs out of a watercolour edge, one direction at a time */
const bleedFrag = `${canvasSampling}${blurWeights}${overlayBlend}
uniform vec2 uDirection;
uniform float uRadius;

vec4 paint(vec2 d) {
  vec4 px = near(d);
  return px.a > 0.0 ? vec4(withOverlay(clamp(px.rgb / px.a, 0.0, 1.0)) * px.a, px.a) : vec4(0.0);
}

void main(void) {
  float total = blurWeight(0.0, vec3(uRadius)).x;
  vec4 sum = paint(vec2(0.0)) * total;
  for (int i = 1; i <= 110; i++) {
    float k = float(i) * uStride;
    if (k > 3.0 * uRadius) break;
    float w = blurWeight(k, vec3(uRadius)).x;
    sum += (paint(uDirection * k) + paint(-uDirection * k)) * w;
    total += 2.0 * w;
  }
  finalColor = sum / total;
}
`;

/** Follows applyLayerEffectsToRgba in @atelier/shared step by step, so files look like the canvas */
const fragment = `${canvasSampling}${readExact}${readDistance}${overlayBlend}
uniform sampler2D uShapes;
uniform sampler2D uBleed;

// Border: x=enabled(0/1), y=mode(0=edge,1=watercolor), z=width, w=opacity
uniform vec4 uBorderParams;
// Border extra: x=antiAlias(0/1), y=wcDarkness, z=wcBlur, w=0
uniform vec4 uBorderExtra;
uniform vec3 uBorderColor;
uniform float uShadowOpacity;
uniform vec3 uShadowColor;
uniform float uGlowOpacity;
uniform vec3 uGlowColor;

vec4 over(vec3 color, float alpha, vec4 below) {
  float a = clamp(alpha, 0.0, 1.0);
  return vec4(color * a, a) + below * (1.0 - a);
}

void main(void) {
  vec4 src = texture(uTexture, vTextureCoord);
  // Edges repeat the last pixel, which must not run on past the canvas
  if (offCanvas()) { finalColor = src; return; }
  vec3 shape = exact(uShapes, vTextureCoord).rgb;
  vec4 acc = vec4(0.0);

  if (uShadowOpacity > 0.0) acc = over(uShadowColor, shape.r * uShadowOpacity, acc);
  if (uGlowOpacity > 0.0) acc = over(uGlowColor, shape.g * uGlowOpacity, acc);

  bool border = uBorderParams.x > 0.5 && uBorderParams.z > 0.0 && uBorderParams.w > 0.0;
  if (border && uBorderParams.y < 0.5) {
    float d = distanceAt(vTextureCoord);
    float cover = uBorderExtra.x > 0.5 ? clamp((uBorderParams.z - d) / uStride + 0.5, 0.0, 1.0) : step(d, uBorderParams.z);
    acc = over(uBorderColor, cover * uBorderParams.w, acc);
  }

  bool watercolor = border && uBorderParams.y >= 0.5;
  float darkness = watercolor ? uBorderExtra.y * uBorderParams.w : 0.0;
  if (watercolor && uBorderExtra.z > 0.0) {
    vec4 bleed = exact(uBleed, vTextureCoord);
    if (bleed.a > 0.001) acc = over(min(bleed.rgb / bleed.a, vec3(1.0)), bleed.a * (1.0 - src.a) * darkness * 0.42, acc);
  }

  if (src.a > 0.0) {
    vec3 rgb = withOverlay(clamp(src.rgb / src.a, 0.0, 1.0));
    float outA = src.a;
    if (watercolor) {
      float edge = clamp((outA - shape.b) / max(0.2, outA) * 1.85, 0.0, 1.0);
      float strength = edge * darkness;
      // Pigment pooling: darker and denser at the rim
      rgb = mix(rgb, rgb * (vec3(0.28) + 0.44 * rgb), strength);
      outA = min(1.0, outA + strength * 0.25 * outA);
    }
    acc = over(rgb, outA, acc);
  }

  finalColor = acc;
}
`;

const EMPTY = Texture.EMPTY.source;

const effectsProgram = () => GlProgram.from({ vertex: canvasFilterVert, fragment, name: 'lumina-layer-effects-filter', preferredFragmentPrecision: 'highp' });
/** For building them ahead of their first use */
export const layerEffectsPrograms = () => [
  effectsProgram(),
  ...([['column', columnFrag], ['distance', distanceFrag], ['across', shapesFrag], ['down', downFrag], ['bleed', bleedFrag]] as const)
    .map(([name, source]) => GlProgram.from({ vertex: canvasFilterVert, fragment: source, name: `lumina-effects-${name}` })),
];

export class LayerEffectsFilter extends Filter {
  private readonly fxUniforms: UniformGroup;
  private readonly placement = new CanvasPlacement(() => this.refContainer);
  private readonly column: CanvasPassFilter;
  private readonly distance: CanvasPassFilter;
  private readonly across: CanvasPassFilter;
  private readonly down: CanvasPassFilter;
  private readonly bleeds: CanvasPassFilter[];
  private currentKey = '';
  private basePadding = 0;
  private needs = { distance: false, shapes: false, bleed: false };
  private refContainer: Container | null = null;

  constructor(effects: LayerEffectsMeta, canvasWidth: number, canvasHeight: number, refContainer?: Container | null) {
    const placed = () => canvasUniforms(canvasWidth, canvasHeight);
    const overlay = () => ({
      uOverlayParams: { value: new Float32Array(4), type: 'vec4<f32>' as const },
      uOverlayColor: { value: new Float32Array(3), type: 'vec3<f32>' as const },
    });
    const radii = () => ({ uRadii: { value: new Float32Array(3), type: 'vec3<f32>' as const } });
    const fxUniforms = new UniformGroup({
      ...placed(),
      ...overlay(),
      uBorderParams: { value: new Float32Array(4), type: 'vec4<f32>' },
      uBorderExtra: { value: new Float32Array(4), type: 'vec4<f32>' },
      uBorderColor: { value: new Float32Array(3), type: 'vec3<f32>' },
      uShadowOpacity: { value: 0, type: 'f32' },
      uShadowColor: { value: new Float32Array(3), type: 'vec3<f32>' },
      uGlowOpacity: { value: 0, type: 'f32' },
      uGlowColor: { value: new Float32Array(3), type: 'vec3<f32>' },
    });
    super({
      glProgram: effectsProgram(),
      resolution: 'inherit',
      padding: computeLayerEffectsPadding(effects),
      resources: { fxUniforms, uDistance: EMPTY, uShapes: EMPTY, uBleed: EMPTY },
    });
    this.fxUniforms = fxUniforms;
    const reach = () => ({ uReach: { value: 0, type: 'f32' as const } });
    this.column = new CanvasPassFilter('lumina-effects-column', columnFrag, new UniformGroup({ ...placed(), ...reach() }));
    this.distance = new CanvasPassFilter('lumina-effects-distance', distanceFrag, new UniformGroup({ ...placed(), ...reach() }));
    this.across = new CanvasPassFilter('lumina-effects-across', shapesFrag, new UniformGroup({
      ...placed(), ...radii(),
      uShift: { value: new Float32Array(2), type: 'vec2<f32>' },
      uSpread: { value: new Float32Array(2), type: 'vec2<f32>' },
    }), { uDistance: EMPTY });
    this.down = new CanvasPassFilter('lumina-effects-down', downFrag, new UniformGroup({ ...placed(), ...radii() }));
    this.bleeds = [[1, 0], [0, 1]].map((direction) => new CanvasPassFilter('lumina-effects-bleed', bleedFrag, new UniformGroup({
      ...placed(), ...overlay(),
      uDirection: { value: new Float32Array(direction), type: 'vec2<f32>' },
      uRadius: { value: 0, type: 'f32' },
    })));
    this.refContainer = refContainer ?? null;
    this.setEffects(effects);
    followZoomPadding(this, () => this.basePadding, () => this.refContainer);
  }

  private get passes(): CanvasPassFilter[] {
    return [this.column, this.distance, this.across, this.down, ...this.bleeds];
  }

  public setEffects(effects: LayerEffectsMeta): void {
    const key = layerEffectsKey(effects);
    if (key === this.currentKey) return;
    this.currentKey = key;
    this.basePadding = computeLayerEffectsPadding(effects);

    const u = this.fxUniforms.uniforms;
    const active = hasActiveLayerEffects(effects);
    const on = <T extends { enabled: boolean; opacity: number }>(fx: T | null | undefined): T | null =>
      (active && fx?.enabled && fx.opacity > 0 ? fx : null);

    const b = on(effects.border);
    const watercolor = b?.mode === 'watercolor';
    (u.uBorderParams as Float32Array).set([b ? 1 : 0, watercolor ? 1 : 0, b?.width ?? 0, b?.opacity ?? 0]);
    (u.uBorderExtra as Float32Array).set([
      b?.antiAlias === false ? 0 : 1,
      b?.watercolorDarkness ?? 0.55,
      Math.round(b?.watercolorBlur ?? 3),
      0,
    ]);
    (u.uBorderColor as Float32Array).set(hexToRgb01(b?.color ?? '#111827'));

    const s = on(effects.dropShadow);
    u.uShadowOpacity = s?.opacity ?? 0;
    (u.uShadowColor as Float32Array).set(hexToRgb01(s?.color ?? '#000000'));

    const g = on(effects.outerGlow);
    u.uGlowOpacity = g?.opacity ?? 0;
    (u.uGlowColor as Float32Array).set(hexToRgb01(g?.color ?? '#60A5FA'));

    const o = on(effects.colorOverlay);
    const overlayParams = [o ? 1 : 0, o?.opacity ?? 0, OVERLAY_BLEND_ID[o?.blendMode ?? 'normal'] ?? 0, 0];
    const overlayColor = hexToRgb01(o?.color ?? '#6366F1');
    (u.uOverlayParams as Float32Array).set(overlayParams);
    (u.uOverlayColor as Float32Array).set(overlayColor);

    const spreads = [s?.spread ?? 0, g?.spread ?? 0];
    const reach = Math.max(b && !watercolor ? b.width : 0, ...spreads);
    for (const pass of [this.column, this.distance]) pass.group.uniforms.uReach = Math.ceil(reach) + 1;
    const radii = [layerEffectBlurRadius(s?.blur ?? 0), layerEffectBlurRadius(g?.radius ?? 0), watercolor ? layerEffectBlurRadius(Math.max(1, b.width)) : 0];
    for (const pass of [this.across, this.down]) (pass.group.uniforms.uRadii as Float32Array).set(radii);
    (this.across.group.uniforms.uShift as Float32Array).set([Math.round(s?.offsetX ?? 0), Math.round(s?.offsetY ?? 0)]);
    (this.across.group.uniforms.uSpread as Float32Array).set(spreads);
    this.bleeds.forEach(({ group }, i) => {
      // The colour goes on once, before the first direction
      (group.uniforms.uOverlayParams as Float32Array).set(i === 0 ? overlayParams : [0, 0, 0, 0]);
      (group.uniforms.uOverlayColor as Float32Array).set(overlayColor);
      group.uniforms.uRadius = layerEffectBlurRadius(b?.watercolorBlur ?? 3);
    });
    this.needs = {
      distance: reach > 0,
      shapes: Boolean(s || g || watercolor),
      bleed: Boolean(watercolor && layerEffectBlurRadius(b.watercolorBlur ?? 3) > 0),
    };
    this.fxUniforms.update();
  }

  public override apply(filterManager: FilterSystem, input: Texture, output: RenderSurface, clearMode: boolean): void {
    this.placement.place(filterManager, input, this.fxUniforms, this.passes.map(({ group }) => group));
    const made: Texture[] = [];
    const run = (from: Texture, passes: readonly CanvasPassFilter[]): Texture => {
      let current = from;
      for (const pass of passes) {
        const next = TexturePool.getSameSizeTexture(input);
        filterManager.applyFilter(pass, current, next, true);
        if (current !== from) TexturePool.returnTexture(current);
        current = next;
      }
      made.push(current);
      return current;
    };
    const distance = this.needs.distance ? run(input, [this.column, this.distance]).source : EMPTY;
    this.resources.uDistance = this.across.resources.uDistance = distance;
    this.resources.uShapes = this.needs.shapes ? run(input, [this.across, this.down]).source : EMPTY;
    this.resources.uBleed = this.needs.bleed ? run(input, this.bleeds).source : EMPTY;
    filterManager.applyFilter(this, input, output, clearMode);
    this.resources.uDistance = this.across.resources.uDistance = EMPTY;
    this.resources.uShapes = this.resources.uBleed = EMPTY;
    for (const texture of made) TexturePool.returnTexture(texture);
  }

  public override destroy(): void {
    for (const pass of this.passes) pass.destroy();
    super.destroy();
  }
}

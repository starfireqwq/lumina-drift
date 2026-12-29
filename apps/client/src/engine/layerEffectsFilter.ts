import {
  BufferImageSource,
  Filter,
  GlProgram,
  Texture,
  TexturePool,
  UniformGroup,
  type Container,
  type FilterSystem,
  type Matrix,
  type RenderSurface,
} from 'pixi.js';
import {
  computeLayerEffectsPadding,
  hasActiveLayerEffects,
  hexToRgb01,
  layerEffectBlurRadius,
  layerEffectsKey,
  layerFoilSoften,
  layerPatternPeriod,
  layerPatternTile,
  layerShadowOffset,
  MAX_LAYER_GRADIENT_STOPS,
  onLayerPatternImage,
  turnedFoilLight,
  type LayerBevelStyle,
  type LayerEffectOverlayBlendMode,
  type LayerEffectsMeta,
  type LayerPatternTile,
} from '@atelier/shared';
import {
  canvasFilterVert, CanvasPassFilter, CanvasPlacement, canvasSampling, canvasUniforms, followZoomPadding,
} from './layerManager/filterMaskFilters';
import { layerFoilGlsl, layerFoilTextures, layerFoilUniforms, setLayerFoilUniforms } from './layerFoilShader';
import { loadLayerPattern } from './layerPatternImages';

const OVERLAY_BLEND_ID: Record<LayerEffectOverlayBlendMode, number> = {
  normal: 0,
  multiply: 1,
  screen: 2,
  overlay: 3,
};
const GRADIENT_SHAPE_ID = { linear: 0, radial: 1, ellipse: 2 };
const GRADIENT_EDGE_ID = { clamp: 0, repeat: 1, mirror: 2, none: 3 };
const BEVEL_FROM: Record<LayerBevelStyle, number> = { inner: 0, outer: 1, emboss: 0.5 };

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

/** Canvas pixels to the nearest pixel at least half covered (red) and to the nearest other one (green) in this column */
const edgeColumnFrag = `${canvasSampling}${readExact}
uniform float uReach;

void main(void) {
  vec2 found = vec2(255.0);
  for (int i = 0; i <= 80; i++) {
    float k = float(i) * uStride;
    if (k > uReach) break;
    // Past the canvas edge the layer goes on like its last pixel, so there is nothing new to find
    float a = near(vec2(0.0, k)).a * 255.0, b = near(vec2(0.0, -k)).a * 255.0;
    if (found.r > 254.0 && max(a, b) > 127.4) found.r = k;
    if (found.g > 254.0 && min(a, b) < 127.4) found.g = k;
    if (max(found.r, found.g) < 254.0) break;
  }
  finalColor = vec4(found / 255.0, 0.0, 1.0);
}
`;

/** Distance to the layer's edge (signedDistances): size over two channels, blue 1 inside */
const edgeFrag = `${canvasSampling}${readExact}
uniform float uReach;

vec2 column(float x) {
  vec2 at = vCanvas + vec2(x, 0.0);
  vec2 uv = (uTextureMatrix * vec3(at, 1.0)).xy;
  if (at.x < 0.0 || at.x > uCanvasResolution.x || any(lessThan(uv, uInputClamp.xy)) || any(greaterThan(uv, uInputClamp.zw))) return vec2(65025.0);
  vec2 d = floor(exact(uTexture, uv).rg * 255.0 + 0.5);
  return mix(d * d, vec2(65025.0), step(vec2(254.5), d));
}

void main(void) {
  vec2 own = column(0.0);
  bool filled = own.r < 0.5;
  float best = filled ? own.g : own.r;
  for (int i = 1; i <= 80; i++) {
    float k = float(i) * uStride;
    if (k > uReach || k * k >= best) break;
    vec2 d = min(column(k), column(-k));
    best = min(best, k * k + (filled ? d.g : d.r));
  }
  float d = clamp(sqrt(best) - 0.5 * uStride, 0.0, 254.0);
  finalColor = vec4(floor(d) / 255.0, fract(d), filled ? 1.0 : 0.0, 1.0);
}
`;

const readEdge = `
uniform sampler2D uEdge;

/** Above 0 inside the layer, below 0 outside; past the canvas edge like the last pixel */
float edgeAt(vec2 d) {
  vec2 at = clamp(vCanvas + d, vec2(0.5), max(uCanvasResolution - 0.5, vec2(0.5)));
  vec2 uv = d == vec2(0.0) ? vTextureCoord : clamp((uTextureMatrix * vec3(at, 1.0)).xy, uInputClamp.xy, uInputClamp.zw);
  vec3 e = exact(uEdge, uv).rgb;
  return (floor(e.r * 255.0 + 0.5) + e.g) * (e.b > 0.5 ? 1.0 : -1.0);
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

/** The gap around the layer, blurred across for the inner shadow (red, moved) and the inner glow (green) */
const gapsFrag = `${canvasSampling}${readExact}${readEdge}${blurWeights}
uniform vec3 uRadii;
uniform vec2 uShift;
uniform vec2 uSpread;

float gap(vec2 d, float choke) {
  float open = 1.0 - near(d).a;
  return choke > 0.0 ? max(open, clamp((choke - 0.5 - edgeAt(d)) / uStride + 0.5, 0.0, 1.0)) : open;
}

vec3 gaps(float k) {
  float x = clamp(vCanvas.x + k, min(vCanvas.x, 0.5), max(vCanvas.x, uCanvasResolution.x - 0.5)) - vCanvas.x;
  return vec3(gap(vec2(x, 0.0) - uShift, uSpread.x), gap(vec2(x, 0.0), uSpread.y), 0.0);
}

void main(void) {
  vec3 total = blurWeight(0.0, uRadii);
  vec3 sum = gaps(0.0) * total;
  float reach = 3.0 * max(uRadii.x, uRadii.y);
  for (int i = 1; i <= 110; i++) {
    float k = float(i) * uStride;
    if (k > reach) break;
    vec3 w = blurWeight(k, uRadii);
    sum += (gaps(k) + gaps(-k)) * w;
    total += 2.0 * w;
  }
  finalColor = vec4(sum / total, 1.0);
}
`;

/** A number from 0 to 1 over two channels: slopes show every step of a single one */
const heightCodec = `
vec4 packed(float v) {
  float n = floor(clamp(v, 0.0, 1.0) * 65535.0 + 0.5);
  float high = floor(n / 256.0);
  return vec4(high / 255.0, (n - high * 256.0) / 255.0, 0.0, 1.0);
}
float unpacked(vec4 c) {
  return (floor(c.r * 255.0 + 0.5) * 256.0 + floor(c.g * 255.0 + 0.5)) / 65535.0;
}
`;

/** The height of a bevel, softened in one direction at a time */
const heightFrag = `${canvasSampling}${readExact}${readEdge}${blurWeights}${heightCodec}
uniform vec2 uDirection;
uniform float uRadius;
uniform float uBevelFrom;
uniform float uBevelSize;

float heightAt(vec2 d) {
  if (uDirection.x > 0.5) return clamp(uBevelFrom + edgeAt(d) / uBevelSize, 0.0, 1.0);
  vec2 at = clamp(vCanvas + d, vec2(0.5), max(uCanvasResolution - 0.5, vec2(0.5)));
  vec2 uv = d == vec2(0.0) ? vTextureCoord : clamp((uTextureMatrix * vec3(at, 1.0)).xy, uInputClamp.xy, uInputClamp.zw);
  return unpacked(exact(uTexture, uv));
}

void main(void) {
  float total = blurWeight(0.0, vec3(uRadius)).x;
  float sum = heightAt(vec2(0.0)) * total;
  for (int i = 1; i <= 110; i++) {
    float k = float(i) * uStride;
    if (k > 3.0 * uRadius) break;
    float w = blurWeight(k, vec3(uRadius)).x;
    sum += (heightAt(uDirection * k) + heightAt(-uDirection * k)) * w;
    total += 2.0 * w;
  }
  finalColor = packed(sum / total);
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

// Pattern: x=enabled, y=opacity, z=blendMode; its turn (cos, sin) over one repeat, in repeats per canvas pixel
uniform sampler2D uPattern;
uniform vec4 uPatternParams;
uniform vec4 uPatternTurn;
// Gradient: x=stops (0=off), y=opacity, z=blendMode, w=shape + 4 * edge; line: start and direction in canvas pixels
uniform vec4 uGradientParams;
uniform vec4 uGradientLine;
uniform vec4 uGradientColors[${MAX_LAYER_GRADIENT_STOPS}];
uniform vec4 uGradientOffsets[${MAX_LAYER_GRADIENT_STOPS / 4}];

vec3 blended(vec3 base, vec3 ov, float mode, float strength) {
  vec3 mixed = mode < 0.5 ? ov
    : mode < 1.5 ? base * ov
    : mode < 2.5 ? vec3(1.0) - (vec3(1.0) - base) * (vec3(1.0) - ov)
    : mix(2.0 * base * ov, vec3(1.0) - 2.0 * (vec3(1.0) - base) * (vec3(1.0) - ov), step(0.5, base));
  return mix(base, mixed, strength);
}

vec4 patternAt(vec2 at) {
  ivec2 size = textureSize(uPattern, 0);
  vec2 uv = vec2(dot(at, uPatternTurn.xy), dot(at, uPatternTurn.zw)) * vec2(size) - 0.5;
  ivec2 cell = ivec2(floor(uv));
  vec2 f = uv - floor(uv);
  ivec2 a = ((cell % size) + size) % size;
  ivec2 b = (a + 1) % size;
  return mix(
    mix(texelFetch(uPattern, a, 0), texelFetch(uPattern, ivec2(b.x, a.y), 0), f.x),
    mix(texelFetch(uPattern, ivec2(a.x, b.y), 0), texelFetch(uPattern, b, 0), f.x), f.y);
}

/** Zoomed out, one screen pixel shows several canvas pixels of the pattern */
vec4 patternColor(vec2 at) {
  int n = int(clamp(uStride, 1.0, 4.0));
  vec4 sum = vec4(0.0);
  for (int y = 0; y < n; y++) {
    for (int x = 0; x < n; x++) sum += patternAt(at + ((vec2(float(x), float(y)) + 0.5) / float(n) - 0.5) * (n > 1 ? uStride : 0.0));
  }
  sum /= float(n * n);
  return vec4(sum.a > 0.0 ? min(sum.rgb / sum.a, vec3(1.0)) : vec3(0.0), sum.a);
}

vec4 gradientColor(vec2 at) {
  float shape = mod(uGradientParams.w, 4.0), edge = floor(uGradientParams.w / 4.0 + 0.01);
  vec2 p = at - uGradientLine.xy, line = uGradientLine.zw;
  float length2 = max(0.000001, dot(line, line));
  float u = dot(p, line) / length2, v = (p.y * line.x - p.x * line.y) / length2 * (shape > 1.5 ? 2.0 : 1.0);
  float t = shape < 0.5 ? u : length(vec2(u, v));
  if (edge > 2.5) { if (t < 0.0 || t > 1.0) return vec4(0.0); }
  else if (edge > 1.5) t = 1.0 - abs(t - 2.0 * floor(t / 2.0) - 1.0);
  else if (edge > 0.5) t -= floor(t);
  int count = int(uGradientParams.x + 0.5), from = 0, to = 0;
  for (int i = 0; i < count; i++) {
    to = i;
    if (t < uGradientOffsets[i / 4][i % 4]) break;
    from = i;
  }
  float start = uGradientOffsets[from / 4][from % 4], span = uGradientOffsets[to / 4][to % 4] - start;
  return mix(uGradientColors[from], uGradientColors[to], span > 0.000001 ? clamp((t - start) / span, 0.0, 1.0) : 0.0);
}

/** The layer's own colour under its overlays; at is a canvas position */
vec3 withOverlay(vec3 base, vec2 at) {
  if (uPatternParams.x > 0.5) {
    vec4 p = patternColor(at);
    base = blended(base, p.rgb, uPatternParams.z, p.a * uPatternParams.y);
  }
  if (uGradientParams.x > 0.5) {
    vec4 g = gradientColor(at);
    base = blended(base, g.rgb, uGradientParams.z, g.a * uGradientParams.y);
  }
  return uOverlayParams.x < 0.5 ? base : blended(base, uOverlayColor, uOverlayParams.z, uOverlayParams.y);
}
`;

/** The colour that runs out of a watercolour edge, one direction at a time */
const bleedFrag = `${canvasSampling}${blurWeights}${overlayBlend}
uniform vec2 uDirection;
uniform float uRadius;

vec4 paint(vec2 d) {
  vec4 px = near(d);
  return px.a > 0.0 ? vec4(withOverlay(clamp(px.rgb / px.a, 0.0, 1.0), clamp(vCanvas + d, vec2(0.5), max(uCanvasResolution - 0.5, vec2(0.5)))) * px.a, px.a) : vec4(0.0);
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
const fragment = `${canvasSampling}${readExact}${readDistance}${overlayBlend}${heightCodec}${layerFoilGlsl}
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
uniform sampler2D uGaps;
uniform sampler2D uHeights;
// Colour and opacity; modes: x=inner shadow, y=inner glow, z=glow from the centre(0/1)
uniform vec4 uInnerShadow;
uniform vec4 uInnerGlow;
uniform vec4 uInnerModes;
// x,y: how much a slope to the right and down is lit; z=on the layer(0/1), w=around it(0/1)
uniform vec4 uBevel;
uniform vec4 uBevelLight;
uniform vec4 uBevelDark;
uniform vec4 uBevelModes;

vec2 besides(vec2 d) {
  vec2 at = clamp(vCanvas + d, vec2(0.5), max(uCanvasResolution - 0.5, vec2(0.5)));
  return clamp((uTextureMatrix * vec3(at, 1.0)).xy, uInputClamp.xy, uInputClamp.zw);
}
/** How much higher the relief gets to the right and down */
vec2 slopeOf(sampler2D heights) {
  return vec2(
    unpacked(exact(heights, besides(vec2(uStride, 0.0)))) - unpacked(exact(heights, besides(vec2(-uStride, 0.0)))),
    unpacked(exact(heights, besides(vec2(0.0, uStride)))) - unpacked(exact(heights, besides(vec2(0.0, -uStride))))) / uStride;
}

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

  float lit = 0.0;
  if (uBevel.z + uBevel.w > 0.5) {
    lit = clamp(dot(slopeOf(uHeights), uBevel.xy), -1.0, 1.0);
    vec4 side = lit > 0.0 ? uBevelLight : uBevelDark;
    if (uBevel.w > 0.5) acc = over(side.rgb, abs(lit) * side.a * (1.0 - src.a), acc);
  }

  bool watercolor = border && uBorderParams.y >= 0.5;
  float darkness = watercolor ? uBorderExtra.y * uBorderParams.w : 0.0;
  if (watercolor && uBorderExtra.z > 0.0) {
    vec4 bleed = exact(uBleed, vTextureCoord);
    if (bleed.a > 0.001) acc = over(min(bleed.rgb / bleed.a, vec3(1.0)), bleed.a * (1.0 - src.a) * darkness * 0.42, acc);
  }

  if (src.a > 0.0) {
    vec3 rgb = withOverlay(clamp(src.rgb / src.a, 0.0, 1.0), vCanvas);
    float outA = src.a;
    if (watercolor) {
      float edge = clamp((outA - shape.b) / max(0.2, outA) * 1.85, 0.0, 1.0);
      float strength = edge * darkness;
      // Pigment pooling: darker and denser at the rim
      rgb = mix(rgb, rgb * (vec3(0.28) + 0.44 * rgb), strength);
      outA = min(1.0, outA + strength * 0.25 * outA);
    }
    if (uFoilOpacity > 0.0) rgb = foiled(rgb, uFoilLight.z > 0.5 ? slopeOf(uFoilHeights) : vec2(0.0));
    vec2 gaps = uInnerShadow.a + uInnerGlow.a > 0.0 ? exact(uGaps, vTextureCoord).rg : vec2(0.0);
    if (uInnerGlow.a > 0.0) rgb = blended(rgb, uInnerGlow.rgb, uInnerModes.y, (uInnerModes.z > 0.5 ? 1.0 - gaps.g : gaps.g) * uInnerGlow.a);
    if (uInnerShadow.a > 0.0) rgb = blended(rgb, uInnerShadow.rgb, uInnerModes.x, gaps.r * uInnerShadow.a);
    if (uBevel.z > 0.5) {
      rgb = lit > 0.0 ? blended(rgb, uBevelLight.rgb, uBevelModes.x, lit * uBevelLight.a)
        : blended(rgb, uBevelDark.rgb, uBevelModes.y, -lit * uBevelDark.a);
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
  ...([
    ['column', columnFrag], ['distance', distanceFrag], ['across', shapesFrag], ['down', downFrag], ['bleed', bleedFrag],
    ['edge-column', edgeColumnFrag], ['edge', edgeFrag], ['gaps', gapsFrag], ['height', heightFrag],
  ] as const)
    .map(([name, source]) => GlProgram.from({ vertex: canvasFilterVert, fragment: source, name: `lumina-effects-${name}` })),
];

const overlayUniforms = () => ({
  uOverlayParams: { value: new Float32Array(4), type: 'vec4<f32>' as const },
  uOverlayColor: { value: new Float32Array(3), type: 'vec3<f32>' as const },
  uPatternParams: { value: new Float32Array(4), type: 'vec4<f32>' as const },
  uPatternTurn: { value: new Float32Array(4), type: 'vec4<f32>' as const },
  uGradientParams: { value: new Float32Array(4), type: 'vec4<f32>' as const },
  uGradientLine: { value: new Float32Array(4), type: 'vec4<f32>' as const },
  uGradientColors: { value: new Float32Array(4 * MAX_LAYER_GRADIENT_STOPS), type: 'vec4<f32>' as const, size: MAX_LAYER_GRADIENT_STOPS },
  uGradientOffsets: { value: new Float32Array(MAX_LAYER_GRADIENT_STOPS), type: 'vec4<f32>' as const, size: MAX_LAYER_GRADIENT_STOPS / 4 },
});

/** Every layer style on screen, so that a preview can turn the light of all foil at once */
const living = new Set<LayerEffectsFilter>();
// Each retained view owns its textures. Ordinary painting never enters this scope.
const sessions = new Set<symbol>();
let activeTilt: symbol | undefined;
export function retainFoilTiltCache(): symbol {
  const id = Symbol('foil');
  sessions.add(id);
  return id;
}

export function releaseFoilTiltCache(id: symbol): void {
  if (sessions.delete(id)) for (const filter of living) filter.dropTiltCache(id);
}

const cachedInputs = ['uDistance', 'uShapes', 'uBleed', 'uGaps', 'uHeights', 'uFoilHeights'] as const;
type TiltMaps = {
  source: Texture['source'];
  key: string;
  textures: Set<Texture>;
  inputs: Texture['source'][];
};

/** Draws with the light of all foil as on a card leaning `x` to the right and `y` up; afterwards it is as before */
export function withTurnedFoil<T>(x: number, y: number, draw: () => T, session?: symbol): T {
  const previous = activeTilt;
  activeTilt = session && sessions.has(session) ? session : undefined;
  try {
    for (const filter of living) filter.turnFoil(x, y);
    return draw();
  } finally {
    activeTilt = previous;
    for (const filter of living) filter.turnFoil(0, 0);
  }
}

export class LayerEffectsFilter extends Filter {
  private readonly fxUniforms: UniformGroup;
  private readonly placement = new CanvasPlacement(() => this.refContainer);
  private readonly column: CanvasPassFilter;
  private readonly distance: CanvasPassFilter;
  private readonly across: CanvasPassFilter;
  private readonly down: CanvasPassFilter;
  private readonly bleeds: CanvasPassFilter[];
  private readonly edgeColumn: CanvasPassFilter;
  private readonly edge: CanvasPassFilter;
  private readonly gaps: CanvasPassFilter;
  private readonly gapsDown: CanvasPassFilter;
  private readonly heights: CanvasPassFilter[];
  private readonly foilHeights: CanvasPassFilter[];
  private effects: LayerEffectsMeta | null = null;
  private patternTile: LayerPatternTile | null = null;
  private patternSource: BufferImageSource | null = null;
  private readonly stopListening: () => void;
  private currentKey = '';
  private readonly tiltMaps = new Map<symbol, TiltMaps>();

  dropTiltCache(session?: symbol): void {
    for (const [id, maps] of this.tiltMaps) {
      if (session && id !== session) continue;
      this.tiltMaps.delete(id);
      for (const texture of maps.textures) TexturePool.returnTexture(texture);
    }
  }

  private basePadding = 0;
  private needs = { distance: false, distanceForFinal: false, shapes: false, bleed: false, edge: false, gaps: false, heights: false, foilHeights: false };
  private refContainer: Container | null = null;

  constructor(
    effects: LayerEffectsMeta, private readonly canvasWidth: number, private readonly canvasHeight: number,
    refContainer?: Container | null,
  ) {
    const placed = () => canvasUniforms(canvasWidth, canvasHeight);
    const radii = () => ({ uRadii: { value: new Float32Array(3), type: 'vec3<f32>' as const } });
    const fxUniforms = new UniformGroup({
      ...placed(),
      ...overlayUniforms(),
      uBorderParams: { value: new Float32Array(4), type: 'vec4<f32>' },
      uBorderExtra: { value: new Float32Array(4), type: 'vec4<f32>' },
      uBorderColor: { value: new Float32Array(3), type: 'vec3<f32>' },
      uShadowOpacity: { value: 0, type: 'f32' },
      uShadowColor: { value: new Float32Array(3), type: 'vec3<f32>' },
      uGlowOpacity: { value: 0, type: 'f32' },
      uGlowColor: { value: new Float32Array(3), type: 'vec3<f32>' },
      uInnerShadow: { value: new Float32Array(4), type: 'vec4<f32>' },
      uInnerGlow: { value: new Float32Array(4), type: 'vec4<f32>' },
      uInnerModes: { value: new Float32Array(4), type: 'vec4<f32>' },
      uBevel: { value: new Float32Array(4), type: 'vec4<f32>' },
      uBevelLight: { value: new Float32Array(4), type: 'vec4<f32>' },
      uBevelDark: { value: new Float32Array(4), type: 'vec4<f32>' },
      uBevelModes: { value: new Float32Array(4), type: 'vec4<f32>' },
      ...layerFoilUniforms(),
    });
    super({
      glProgram: effectsProgram(),
      resolution: 'inherit',
      padding: computeLayerEffectsPadding(effects),
      resources: { fxUniforms, uDistance: EMPTY, uShapes: EMPTY, uBleed: EMPTY, uPattern: EMPTY, uGaps: EMPTY, uHeights: EMPTY, uFoilNoise: EMPTY, uFoilRoom: EMPTY, uFoilHeights: EMPTY },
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
      ...placed(), ...overlayUniforms(),
      uDirection: { value: new Float32Array(direction), type: 'vec2<f32>' },
      uRadius: { value: 0, type: 'f32' },
    }), { uPattern: EMPTY }));
    this.edgeColumn = new CanvasPassFilter('lumina-effects-edge-column', edgeColumnFrag, new UniformGroup({ ...placed(), ...reach() }));
    this.edge = new CanvasPassFilter('lumina-effects-edge', edgeFrag, new UniformGroup({ ...placed(), ...reach() }));
    this.gaps = new CanvasPassFilter('lumina-effects-gaps', gapsFrag, new UniformGroup({
      ...placed(), ...radii(),
      uShift: { value: new Float32Array(2), type: 'vec2<f32>' },
      uSpread: { value: new Float32Array(2), type: 'vec2<f32>' },
    }), { uEdge: EMPTY });
    this.gapsDown = new CanvasPassFilter('lumina-effects-down', downFrag, new UniformGroup({ ...placed(), ...radii() }));
    const heightPasses = () => [[1, 0], [0, 1]].map((direction) => new CanvasPassFilter('lumina-effects-height', heightFrag, new UniformGroup({
      ...placed(),
      uDirection: { value: new Float32Array(direction), type: 'vec2<f32>' },
      uRadius: { value: 0, type: 'f32' },
      uBevelFrom: { value: 0, type: 'f32' },
      uBevelSize: { value: 1, type: 'f32' },
    }), { uEdge: EMPTY }));
    this.heights = heightPasses();
    this.foilHeights = heightPasses();
    this.refContainer = refContainer ?? null;
    living.add(this);
    this.setEffects(effects);
    this.stopListening = onLayerPatternImage((hash) => {
      if (this.effects?.patternOverlay?.image?.hash !== hash) return;
      this.currentKey = '';
      this.setEffects(this.effects);
    });
    followZoomPadding(this, () => this.basePadding, () => this.refContainer);
  }

  private get passes(): CanvasPassFilter[] {
    return [this.column, this.distance, this.across, this.down, ...this.bleeds, this.edgeColumn, this.edge, this.gaps, this.gapsDown, ...this.heights, ...this.foilHeights];
  }

  public setEffects(effects: LayerEffectsMeta): void {
    const key = layerEffectsKey(effects);
    if (key === this.currentKey) return;
    this.dropTiltCache();
    this.currentKey = key;
    this.effects = effects;

    const u = this.fxUniforms.uniforms;
    const active = hasActiveLayerEffects(effects);
    // followZoomPadding reads this value directly, including when effects are disabled.
    this.basePadding = active ? computeLayerEffectsPadding(effects) : 0;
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
    const pattern = on(effects.patternOverlay), tile = pattern && layerPatternTile(pattern);
    if (pattern?.image && !tile) void loadLayerPattern(pattern.image);
    this.usePattern(tile);
    const patternParams = [tile ? 1 : 0, pattern?.opacity ?? 0, OVERLAY_BLEND_ID[pattern?.blendMode ?? 'normal'], 0];
    const patternTurn = [0, 0, 0, 0];
    if (pattern && tile) {
      const { width, height } = layerPatternPeriod(pattern), turn = (pattern.angle * Math.PI) / 180, cos = Math.cos(turn), sin = Math.sin(turn);
      patternTurn.splice(0, 4, cos / width, sin / width, -sin / height, cos / height);
    }
    const gradient = on(effects.gradientOverlay), { canvasWidth: cw, canvasHeight: ch } = this;
    const gradientParams = gradient
      ? [gradient.stops.length, gradient.opacity, OVERLAY_BLEND_ID[gradient.blendMode], GRADIENT_SHAPE_ID[gradient.shape] + 4 * GRADIENT_EDGE_ID[gradient.edgeMode]]
      : [0, 0, 0, 0];
    const gradientLine = gradient
      ? [gradient.start.x * cw, gradient.start.y * ch, (gradient.end.x - gradient.start.x) * cw, (gradient.end.y - gradient.start.y) * ch]
      : [0, 0, 0, 0];
    const setOverlays = (group: UniformGroup, show: boolean) => {
      const to = group.uniforms as Record<string, Float32Array>;
      const off = [0, 0, 0, 0];
      to.uOverlayParams.set(show ? overlayParams : off);
      to.uOverlayColor.set(overlayColor);
      to.uPatternParams.set(show ? patternParams : off);
      to.uPatternTurn.set(patternTurn);
      to.uGradientParams.set(show ? gradientParams : off);
      to.uGradientLine.set(gradientLine);
      gradient?.stops.forEach((stop, i) => {
        to.uGradientColors.set([...hexToRgb01(stop.color), stop.opacity], i * 4);
        to.uGradientOffsets[i] = stop.offset;
      });
    };
    setOverlays(this.fxUniforms, true);

    const spreads = [s?.spread ?? 0, g?.spread ?? 0];
    const reach = Math.max(b && !watercolor ? b.width : 0, ...spreads);
    for (const pass of [this.column, this.distance]) pass.group.uniforms.uReach = Math.ceil(reach) + 1;
    const radii = [layerEffectBlurRadius(s?.blur ?? 0), layerEffectBlurRadius(g?.radius ?? 0), watercolor ? layerEffectBlurRadius(Math.max(1, b.width)) : 0];
    for (const pass of [this.across, this.down]) (pass.group.uniforms.uRadii as Float32Array).set(radii);
    (this.across.group.uniforms.uShift as Float32Array).set([Math.round(s?.offsetX ?? 0), Math.round(s?.offsetY ?? 0)]);
    (this.across.group.uniforms.uSpread as Float32Array).set(spreads);
    this.bleeds.forEach(({ group }, i) => {
      // The colour goes on once, before the first direction
      setOverlays(group, i === 0);
      group.uniforms.uRadius = layerEffectBlurRadius(b?.watercolorBlur ?? 3);
    });

    const vec = (name: string) => u[name] as Float32Array;
    const inShadow = on(effects.innerShadow), inGlow = on(effects.innerGlow);
    vec('uInnerShadow').set([...hexToRgb01(inShadow?.color ?? '#000000'), inShadow?.opacity ?? 0]);
    vec('uInnerGlow').set([...hexToRgb01(inGlow?.color ?? '#000000'), inGlow?.opacity ?? 0]);
    vec('uInnerModes').set([OVERLAY_BLEND_ID[inShadow?.blendMode ?? 'normal'], OVERLAY_BLEND_ID[inGlow?.blendMode ?? 'normal'], inGlow?.source === 'center' ? 1 : 0, 0]);
    const moved = layerShadowOffset(inShadow?.angle ?? 0, inShadow?.distance ?? 0);
    const gapRadii = [layerEffectBlurRadius(inShadow?.blur ?? 0), layerEffectBlurRadius(inGlow?.radius ?? 0), 0];
    for (const pass of [this.gaps, this.gapsDown]) (pass.group.uniforms.uRadii as Float32Array).set(gapRadii);
    (this.gaps.group.uniforms.uShift as Float32Array).set([moved.x, moved.y]);
    const chokes = [inShadow?.choke ?? 0, inGlow?.choke ?? 0];
    (this.gaps.group.uniforms.uSpread as Float32Array).set(chokes);

    const bevel = active && effects.bevel?.enabled && Math.max(effects.bevel.highlightOpacity, effects.bevel.shadowOpacity) > 0 ? effects.bevel : null;
    vec('uBevel').fill(0);
    if (bevel) {
      const turn = (bevel.angle * Math.PI) / 180, steep = (bevel.depth * bevel.size * (bevel.direction === 'down' ? 1 : -1)) / 2;
      vec('uBevel').set([Math.cos(turn) * steep, -Math.sin(turn) * steep, bevel.style === 'outer' ? 0 : 1, bevel.style === 'inner' ? 0 : 1]);
      vec('uBevelLight').set([...hexToRgb01(bevel.highlightColor), bevel.highlightOpacity]);
      vec('uBevelDark').set([...hexToRgb01(bevel.shadowColor), bevel.shadowOpacity]);
      vec('uBevelModes').set([OVERLAY_BLEND_ID[bevel.highlightBlend], OVERLAY_BLEND_ID[bevel.shadowBlend], 0, 0]);
      for (const { group: { uniforms } } of this.heights) {
        uniforms.uRadius = layerEffectBlurRadius(bevel.soften);
        uniforms.uBevelFrom = BEVEL_FROM[bevel.style];
        uniforms.uBevelSize = bevel.size;
      }
    }
    const foil = on(effects.foil), raised = foil && foil.relief !== 'flat' ? foil : null;
    setLayerFoilUniforms(this.fxUniforms, foil, this.canvasWidth, this.canvasHeight);
    if (foil) {
      const { noise, room } = layerFoilTextures(foil.env);
      this.resources.uFoilNoise = noise;
      this.resources.uFoilRoom = room;
    }
    if (raised) {
      for (const { group: { uniforms } } of this.foilHeights) {
        uniforms.uRadius = layerEffectBlurRadius(layerFoilSoften(raised));
        uniforms.uBevelFrom = BEVEL_FROM.inner;
        uniforms.uBevelSize = raised.reliefSize;
      }
    }
    const edgeReach = Math.max(bevel?.size ?? 0, raised?.reliefSize ?? 0, ...chokes);
    for (const pass of [this.edgeColumn, this.edge]) pass.group.uniforms.uReach = Math.ceil(edgeReach) + 2;
    this.needs = {
      edge: edgeReach > 0 && Boolean(inShadow || inGlow || bevel || raised),
      gaps: Boolean(inShadow || inGlow),
      heights: Boolean(bevel),
      foilHeights: Boolean(raised),
      distance: reach > 0,
      // Only the solid border branch samples distanceAt in the final fragment.
      distanceForFinal: Boolean(b && !watercolor && b.width > 0),
      shapes: Boolean(s || g || watercolor),
      bleed: Boolean(watercolor && layerEffectBlurRadius(b.watercolorBlur ?? 3) > 0),
    };
    this.fxUniforms.update();
  }

  turnFoil(x: number, y: number): void {
    const foil = this.effects?.foil;
    if (!this.effects?.enabled || !foil?.enabled || !(foil.opacity > 0)) return;
    setLayerFoilUniforms(this.fxUniforms, { ...foil, ...(x || y ? turnedFoilLight(foil, x, y) : {}) }, this.canvasWidth, this.canvasHeight);
    this.fxUniforms.update();
  }

  /** Hands the shaders the pattern's tile, sent to the graphics card once */
  private usePattern(tile: LayerPatternTile | null): void {
    if (tile === this.patternTile) return;
    this.patternSource?.destroy();
    this.patternTile = tile;
    this.patternSource = tile && new BufferImageSource({
      resource: tile.data, width: tile.width, height: tile.height, alphaMode: 'premultiplied-alpha', scaleMode: 'nearest',
    });
    for (const { resources } of [this, ...this.bleeds]) resources.uPattern = this.patternSource ?? EMPTY;
  }

  public override apply(filterManager: FilterSystem, input: Texture, output: RenderSurface, clearMode: boolean): void {
    const stride = this.placement.place(filterManager, input, this.fxUniforms, this.passes.map(({ group }) => group));
    const session = activeTilt;
    let key = '';
    if (session) {
      // tx/ty are the canvas origin. A pooled source can also change its frame.
      const m = this.fxUniforms.uniforms.uCanvasMatrix as Matrix;
      const { pixelWidth, pixelHeight, resolution } = input.source;
      const { x, y, width, height } = input.frame;
      key = [pixelWidth, pixelHeight, resolution, x, y, width, height, stride,
        m.a, m.b, m.c, m.d, m.tx, m.ty, this.currentKey].join(':');
      const maps = this.tiltMaps.get(session);
      if (maps && maps.source === input.source && maps.key === key) {
        try {
          cachedInputs.forEach((name, i) => { this.resources[name] = maps.inputs[i]; });
          filterManager.applyFilter(this, input, output, clearMode);
        } finally {
          for (const name of cachedInputs) this.resources[name] = EMPTY;
        }
        return;
      }
      if (maps) this.dropTiltCache(session);
    }
    const live = new Set<Texture>();
    const release = (tex: Texture) => {
      if (live.delete(tex)) TexturePool.returnTexture(tex);
    };
    const run = (passes: readonly CanvasPassFilter[]): Texture => {
      let current = input;
      for (const pass of passes) {
        const next = TexturePool.getSameSizeTexture(input);
        live.add(next);
        filterManager.applyFilter(pass, current, next, true);
        if (current !== input) release(current);
        current = next;
      }
      return current;
    };
    const edgeReaders = [this.gaps, ...this.heights, ...this.foilHeights];
    try {
      const distance = this.needs.distance ? run([this.column, this.distance]) : null;
      this.across.resources.uDistance = distance?.source ?? EMPTY;
      this.resources.uDistance = this.needs.distanceForFinal ? distance?.source ?? EMPTY : EMPTY;
      this.resources.uShapes = this.needs.shapes ? run([this.across, this.down]).source : EMPTY;
      this.across.resources.uDistance = EMPTY;
      if (distance && !this.needs.distanceForFinal) release(distance);

      this.resources.uBleed = this.needs.bleed ? run(this.bleeds).source : EMPTY;
      const edge = this.needs.edge ? run([this.edgeColumn, this.edge]) : null;
      for (const pass of edgeReaders) pass.resources.uEdge = edge?.source ?? EMPTY;
      this.resources.uGaps = this.needs.gaps ? run([this.gaps, this.gapsDown]).source : EMPTY;
      this.resources.uHeights = this.needs.heights ? run(this.heights).source : EMPTY;
      this.resources.uFoilHeights = this.needs.foilHeights ? run(this.foilHeights).source : EMPTY;
      for (const pass of edgeReaders) pass.resources.uEdge = EMPTY;
      if (edge && !session) release(edge);

      filterManager.applyFilter(this, input, output, clearMode);
      if (session && live.size) {
        const inputs = cachedInputs.map(name => this.resources[name]);
        this.tiltMaps.set(session, { source: input.source, key, textures: new Set(live), inputs });
        live.clear();
      }
    } finally {
      this.resources.uDistance = this.across.resources.uDistance = EMPTY;
      this.resources.uShapes = this.resources.uBleed = this.resources.uGaps = this.resources.uHeights = this.resources.uFoilHeights = EMPTY;
      for (const pass of edgeReaders) pass.resources.uEdge = EMPTY;
      for (const texture of live) release(texture);
    }
  }

  public override destroy(): void {
    this.dropTiltCache();
    this.stopListening();
    living.delete(this);
    for (const pass of this.passes) pass.destroy();
    super.destroy();
    this.patternSource?.destroy();
  }
}

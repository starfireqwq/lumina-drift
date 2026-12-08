import { BlendModeFilter, defaultFilterVert, Filter } from 'pixi.js';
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

/** mapPixiBlendMode's filter-based modes: on a filtered layer this filter is appended to do the blend */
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
    overlay: 'mix(2.0 * b * s, vec3(1.0) - 2.0 * (vec3(1.0) - b) * (vec3(1.0) - s), step(vec3(0.5), b))',
    'hard-light': 'mix(2.0 * b * s, vec3(1.0) - 2.0 * (vec3(1.0) - b) * (vec3(1.0) - s), step(vec3(0.5), s))',
    'soft-light': 'mix(b - (vec3(1.0) - 2.0 * s) * b * (vec3(1.0) - b), b + (2.0 * s - vec3(1.0)) * (softCurve(b) - b), step(vec3(0.5), s))',
    darken: 'min(b, s)',
    lighten: 'max(b, s)',
    'color-dodge': 'mix(min(vec3(1.0), b / max(vec3(0.00001), vec3(1.0) - s)), vec3(0.0), step(b, vec3(0.0)))',
    'color-burn': 'mix(vec3(1.0) - min(vec3(1.0), (vec3(1.0) - b) / max(vec3(0.00001), s)), vec3(1.0), step(vec3(1.0), b))',
    difference: 'abs(b - s)',
    exclusion: 'b + s - 2.0 * b * s',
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
    float lum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }
    float lo(vec3 c) { return min(c.r, min(c.g, c.b)); }
    float hi(vec3 c) { return max(c.r, max(c.g, c.b)); }
    float sat(vec3 c) { return hi(c) - lo(c); }
    vec3 setSat(vec3 c, float s) { return (c - lo(c)) * (s / max(sat(c), 0.00001)); }
    vec3 setLum(vec3 c, float l) {
      c += l - lum(c);
      float n = lo(c), x = hi(c);
      if (n < 0.0) c = l + (c - l) * l / max(l - n, 0.00001);
      if (x > 1.0) c = l + (c - l) * (1.0 - l) / max(x - l, 0.00001);
      return c;
    }`;
  const gpuFunctions = `
    fn softCurve(b: vec3<f32>) -> vec3<f32> {
      return mix(((16.0 * b - vec3<f32>(12.0)) * b + vec3<f32>(4.0)) * b, sqrt(b), step(vec3<f32>(0.25), b));
    }
    fn lum(c: vec3<f32>) -> f32 { return dot(c, vec3<f32>(0.3, 0.59, 0.11)); }
    fn lo(c: vec3<f32>) -> f32 { return min(c.r, min(c.g, c.b)); }
    fn hi(c: vec3<f32>) -> f32 { return max(c.r, max(c.g, c.b)); }
    fn sat(c: vec3<f32>) -> f32 { return hi(c) - lo(c); }
    fn setSat(c: vec3<f32>, s: f32) -> vec3<f32> { return (c - vec3<f32>(lo(c))) * (s / max(sat(c), 0.00001)); }
    fn setLum(color: vec3<f32>, l: f32) -> vec3<f32> {
      let grey = vec3<f32>(l);
      var c = color + vec3<f32>(l - lum(color));
      let n = lo(c);
      let x = hi(c);
      if (n < 0.0) { c = grey + (c - grey) * (l / max(l - n, 0.00001)); }
      if (x > 1.0) { c = grey + (c - grey) * ((1.0 - l) / max(x - l, 0.00001)); }
      return c;
    }`;
  // Emit the source contribution only. Normal source-over adds the remaining backdrop.
  return new BlendModeFilter({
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
}

export function createScreentoneFilter(density: number, angleRad: number, dotScale: number, canvasWidth: number, canvasHeight: number): Filter {
  const fragShader = `#version 300 es
      precision highp float;
      in vec2 vTextureCoord;
      out vec4 finalColor;
      uniform sampler2D uTexture;
      uniform vec2 uResolution;
      uniform float uDensity;
      uniform float uAngle;
      uniform float uDotScale;

      void main() {
          vec4 sampleCol = texture(uTexture, vTextureCoord);
          if (sampleCol.a <= 0.001) {
              finalColor = vec4(0.0);
              return;
          }

          vec2 p = vTextureCoord * uResolution;
          float cosA = cos(uAngle);
          float sinA = sin(uAngle);
          mat2 rot = mat2(cosA, -sinA, sinA, cosA);
          vec2 rotP = rot * p;

          float cellSize = max(2.0, uResolution.x / max(1.0, uDensity));
          vec2 cellId = floor(rotP / cellSize);
          vec2 cellCoord = fract(rotP / cellSize) - vec2(0.5);

          // Calculate perceptual luminance
          float lum = dot(sampleCol.rgb, vec3(0.299, 0.587, 0.114));
          float maxRadius = 0.5 * clamp(uDotScale, 0.5, 1.8);
          float dotRadius = maxRadius * sqrt(clamp(1.0 - lum, 0.0, 1.0));

          float dist = length(cellCoord);
          float edgeSmooth = fwidth(dist) * 1.5;
          float dotAlpha = smoothstep(dotRadius + edgeSmooth, dotRadius - edgeSmooth, dist);

          // Halftone dots: Preserve original color, modulate opacity/density
          finalColor = vec4(sampleCol.rgb, sampleCol.a * dotAlpha);
      }
    `;

  return Filter.from({
    gl: {
      vertex: defaultFilterVert,
      fragment: fragShader,
    },
    resources: {
      screentoneUniforms: {
        uResolution: { value: [canvasWidth, canvasHeight], type: 'vec2<f32>' },
        uDensity: { value: density, type: 'f32' },
        uAngle: { value: angleRad, type: 'f32' },
        uDotScale: { value: dotScale, type: 'f32' },
      },
    },
  });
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
    case 'hard-light':
      return 'hard-light';
    case 'soft-light':
      return 'soft-light';
    case 'difference':
      return 'difference';
    case 'exclusion':
      return 'exclusion';
    case 'add':
    case 'linear-dodge':
    case 'glow':
      return 'add';
    case 'linear-burn':
      return 'multiply';
    case 'vivid-light':
    case 'linear-light':
      return 'hard-light';
    case 'pin-light':
    case 'hard-mix':
      return 'overlay';
    case 'subtract':
      return 'subtract';
    case 'divide':
      return 'screen';
    case 'erase':
      return 'erase';
    default:
      return 'normal';
  }
}

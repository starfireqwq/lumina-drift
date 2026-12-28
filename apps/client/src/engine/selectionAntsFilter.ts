import type { SelectionMaskData, SparseSelectionMask } from '@atelier/shared';
import { defaultFilterVert, Filter, GlProgram, UniformGroup } from 'pixi.js';

export type SelectionBounds = { minX: number; minY: number; maxX: number; maxY: number };
export type SelectionMaskWindow = SelectionBounds & { stride: number; isWindowed: boolean };

// Mask bounds are inclusive, while viewport coordinates may be fractional.
export function computeSelectionMaskWindow(bounds: SelectionBounds, viewport: SelectionBounds | null = null, maxSide = 2048): SelectionMaskWindow | null {
  let { minX, minY, maxX, maxY } = bounds;
  if (maxX < minX || maxY < minY) return null;
  if (viewport && Math.max(maxX - minX + 1, maxY - minY + 1) > maxSide) {
    const padX = Math.max(64, Math.ceil((viewport.maxX - viewport.minX) * 0.35));
    const padY = Math.max(64, Math.ceil((viewport.maxY - viewport.minY) * 0.35));
    minX = Math.max(minX, Math.floor(viewport.minX) - padX);
    minY = Math.max(minY, Math.floor(viewport.minY) - padY);
    maxX = Math.min(maxX, Math.ceil(viewport.maxX) + padX);
    maxY = Math.min(maxY, Math.ceil(viewport.maxY) + padY);
    if (maxX < minX || maxY < minY) return null;
  }
  const stride = Math.max(1, Math.ceil(Math.max(maxX - minX + 1, maxY - minY + 1) / maxSide));
  const isWindowed = minX !== bounds.minX || minY !== bounds.minY || maxX !== bounds.maxX || maxY !== bounds.maxY;
  return { minX, minY, maxX, maxY, stride, isWindowed };
}

export function shouldRebuildSelectionWindow(
  cached: SelectionMaskWindow | null, bounds: SelectionBounds, viewport: SelectionBounds | null, maxSide = 2048,
): boolean {
  const ideal = computeSelectionMaskWindow(bounds, viewport, maxSide);
  if (!cached || !ideal) return cached !== ideal;
  if (ideal.stride > cached.stride * 1.5 || cached.stride > ideal.stride * 1.5) return true;
  if (!viewport) return cached.isWindowed;
  // Keep a smaller guard band inside the prefetched margin. Real mask edges need no guard.
  const dx = Math.max(16, (viewport.maxX - viewport.minX) * 0.1);
  const dy = Math.max(16, (viewport.maxY - viewport.minY) * 0.1);
  return (cached.minX > bounds.minX && viewport.minX - dx <= cached.minX)
    || (cached.minY > bounds.minY && viewport.minY - dy <= cached.minY)
    || (cached.maxX < bounds.maxX && viewport.maxX + dx >= cached.maxX)
    || (cached.maxY < bounds.maxY && viewport.maxY + dy >= cached.maxY);
}

export function buildSelectionMaskBuffer(mask: Uint8Array | SelectionMaskData | SparseSelectionMask, rowWidth: number, win: SelectionMaskWindow, quickMask = false) {
  const sparse = mask instanceof Uint8Array ? undefined : 'get' in mask ? mask : mask.sparse;
  const data = mask instanceof Uint8Array ? mask : 'data' in mask ? mask.data : undefined;
  const { minX, minY, maxX, maxY, stride } = win;
  const width = Math.ceil((maxX - minX + 1) / stride);
  const height = Math.ceil((maxY - minY + 1) / stride);
  const resource = new Uint8Array(width * height * 4);
  let k = 0;
  for (let y = minY; y <= maxY; y += stride) {
    const endY = Math.min(y + stride, maxY + 1);
    for (let x = minX; x <= maxX; x += stride, k += 4) {
      let cov = sparse ? sparse.get(x, y) : data![y * rowWidth + x];
      if (stride > 1 && (quickMask || !cov) && cov !== 255 &&
          (!sparse || sparse.uniform(x, y, Math.min(stride, maxX + 1 - x), endY - y) !== 0)) {
        const endX = Math.min(x + stride, maxX + 1);
        // Binary max pooling can stop as soon as any coverage is found.
        rows: for (let j = y; j < endY; j++) {
          const row = j * rowWidth;
          for (let i = x; i < endX; i++) {
            cov = Math.max(cov, sparse ? sparse.get(i, j) : data![row + i]);
            if (cov === 255 || (!quickMask && cov)) break rows;
          }
        }
      }
      if (!cov) continue;
      if (quickMask) {
        const a = Math.max(1, Math.round(cov * 122 / 255));
        resource[k] = Math.round(239 * a / 255);
        resource[k + 1] = resource[k + 2] = Math.round(68 * a / 255);
        resource[k + 3] = a;
      } else {
        resource[k] = resource[k + 3] = 255;
      }
    }
  }
  return { resource, width, height };
}

export function computeAntsDashPx(resolution: number) {
  return Math.max(4, Math.round(4.5 * Math.min(3, Math.max(1, resolution || 1))));
}

export function resolveAntsStepIntervalMs() {
  return 140;
}

export function shouldAnimateSelectionAnts(state: {
  hasSelection: boolean;
  quickMaskMode: boolean;
  enabled: boolean;
  documentHidden: boolean;
  windowFocused: boolean;
  interacting: boolean;
  reducedMotion: boolean;
}) {
  return state.hasSelection && !state.quickMaskMode && state.enabled && !state.documentHidden
    && state.windowFocused && !state.interacting && !state.reducedMotion;
}

const fragment = `
in vec2 vTextureCoord;
out vec4 finalColor;
uniform sampler2D uTexture;
uniform vec4 uInputSize;
uniform vec4 uInputPixel;
uniform vec4 uInputClamp;
uniform float uPhase;
uniform float uDashPx;
uniform vec4 uTintColor;
uniform float uAntsAlpha;

float coverage(vec2 uv) {
  if (any(lessThan(uv, uInputClamp.xy)) || any(greaterThan(uv, uInputClamp.zw))) return 0.0;
  return texture2D(uTexture, uv).r;
}

void main() {
  float center = texture2D(uTexture, vTextureCoord).r;
  // Pixi's uInputSize is logical. Convert its step to one backing texel at inherited resolution.
  vec2 px = uInputSize.zw;
  px *= uInputSize.xy / uInputPixel.xy;
  float left = coverage(vTextureCoord - vec2(px.x, 0.0));
  float right = coverage(vTextureCoord + vec2(px.x, 0.0));
  float up = coverage(vTextureCoord - vec2(0.0, px.y));
  float down = coverage(vTextureCoord + vec2(0.0, px.y));
  bool isEdge = center > 0.5 && (left <= 0.5 || right <= 0.5 || up <= 0.5 || down <= 0.5);
  if (isEdge) {
    float phase = mod(floor(gl_FragCoord.x) + floor(gl_FragCoord.y) + uPhase, uDashPx * 2.0);
    float c = phase < uDashPx ? 1.0 : 0.067;
    finalColor = vec4(vec3(c) * uAntsAlpha, uAntsAlpha);
  } else {
    finalColor = center > 0.5 ? uTintColor : vec4(0.0);
  }
}
`;

export class SelectionAntsFilter extends Filter {
  private readonly antsUniforms: UniformGroup;

  constructor() {
    const antsUniforms = new UniformGroup({
      uPhase: { value: 0, type: 'f32' },
      uDashPx: { value: computeAntsDashPx(1), type: 'f32' },
      uTintColor: { value: new Float32Array([59 / 255 * 0.06, 130 / 255 * 0.06, 246 / 255 * 0.06, 0.06]), type: 'vec4<f32>' },
      uAntsAlpha: { value: 0.95, type: 'f32' },
    });
    super({
      glProgram: GlProgram.from({ vertex: defaultFilterVert, fragment, preferredFragmentPrecision: 'highp', name: 'selection-ants' }),
      padding: 2,
      resolution: 'inherit',
      resources: { antsUniforms },
    });
    this.antsUniforms = antsUniforms;
  }

  setPhase(phase: number) {
    if (this.antsUniforms.uniforms.uPhase === phase) return;
    this.antsUniforms.uniforms.uPhase = phase;
    this.antsUniforms.update();
  }

  setDashPx(dashPx: number) {
    if (this.antsUniforms.uniforms.uDashPx === dashPx) return;
    this.antsUniforms.uniforms.uDashPx = dashPx;
    this.antsUniforms.update();
  }
}

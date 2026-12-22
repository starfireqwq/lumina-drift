import {
  evaluateDynamicChannel,
  evaluatePressureCurve,
  evaluateStrokeTaper,
  isStrokeTaperActive,
  MIN_BRUSH_SPACING,
  normalizeStrokeTaper,
} from '@atelier/shared';
import type { BrushProperties } from './BrushRenderer';
import { dabsPerStep, scatterDab } from './dabScatter';

export const DEFAULT_BRUSH_PROPERTIES: Readonly<BrushProperties> = {
  size: 24,
  minSize: 0.8,
  color: '#3B82F6',
  secondaryColor: '#FFFFFF',
  opacity: 1.0,
  flow: 1.0,
  hardness: 0.8,
  antiAlias: 'medium',
  spacing: MIN_BRUSH_SPACING,
  isEraser: false,
  stabilizerLevel: 3,
  scatter: 0,
  customBrushUrl: null,
  pressureCurve: 'linear',
  colorMixing: 0, // a plain pen by default; mixer presets / the 混色 slider turn pickup on
  paintAmount: 0.7,
  snapToRuler: true,
};

export interface BrushPreviewDab {
  x: number;
  y: number;
  size: number;
  alpha: number;
  angle: number;
  pressure: number;
  tilt: number;
}

interface BrushPreviewOptions {
  width: number;
  height: number;
  steps?: number;
  maxSize?: number;
}

export function computeBrushPreviewDabs(
  props: BrushProperties,
  { width, height, steps: sampleCount = 220, maxSize = Math.min(props.size, height * 0.55) }: BrushPreviewOptions,
): BrushPreviewDab[] {
  const steps = Math.floor(sampleCount);
  if (!Number.isFinite(steps) || steps < 1 || !Number.isFinite(maxSize) || maxSize <= 0) return [];
  // Keep the minimum relative to the brush diameter when the preview scales it.
  const minSizeRatio = props.size > 0 ? Math.max(0, Math.min(1, props.minSize / props.size)) : 0;
  const minSize = maxSize * minSizeRatio;
  const minDabSize = Math.min(0.15, maxSize);
  const dabs: BrushPreviewDab[] = [];
  const samplePath = (t: number) => ({
    x: 12 + t * (width - 24),
    y: height / 2 + Math.sin(t * Math.PI * 2) * height * 0.22,
  });
  // Start / end taper on the sample stroke, scaled so both ends show on the short preview
  const taperCfg = !props.isEraser && isStrokeTaperActive(props.strokeTaper) ? normalizeStrokeTaper(props.strokeTaper) : null;
  let pathTotal = 0;
  for (let i = 1; i <= steps; i++) {
    const a = samplePath((i - 1) / steps);
    const b = samplePath(i / steps);
    pathTotal += Math.hypot(b.x - a.x, b.y - a.y);
  }
  const taperScale = taperCfg
    ? Math.min(1, (pathTotal * 0.4) / Math.max(1, taperCfg.taperStartPx, taperCfg.taperEndPx)) : 1;
  const previewTaper = taperCfg && {
    ...taperCfg,
    taperStartPx: taperCfg.taperStartPx * taperScale,
    taperEndPx: taperCfg.taperEndPx * taperScale,
  };
  const dyn = props.dynamics;
  const sizeDynamics = dyn?.size && { ...dyn.size, min: dyn.size.min ?? minSizeRatio };
  const isPencilPreview = props.brushType === 'pencil';
  let pathAt = 0;
  let pathPrev = samplePath(0);
  let prev = { x: 10, y: height / 2 };
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const { x, y } = samplePath(t);
    pathAt += Math.hypot(x - pathPrev.x, y - pathPrev.y);
    pathPrev = { x, y };
    const taperFactor = previewTaper ? evaluateStrokeTaper(pathAt, Math.max(0, pathTotal - pathAt), previewTaper) : 1;
    const swell = i === steps ? 0 : Math.sin(Math.PI * t);
    const pressure = evaluatePressureCurve(Math.min(1, swell * 1.35), props.pressureCurve ?? 'linear');
    const tilt = 0.5 * t;
    const dynInput = { pressure, tilt, velocity: swell, rand: (i * 0.6180339) % 1 };
    const size = (sizeDynamics
      ? Math.max(Math.min(1, maxSize), maxSize * evaluateDynamicChannel(sizeDynamics, dynInput, 1))
      : minSize + (maxSize - minSize) * pressure) * taperFactor;
    const minStep = isPencilPreview ? (size < 4 ? Math.max(0.25, size * 0.2) : 0.8) : (size < 4 ? 0.35 : 0.8);
    const effectiveSpacing = isPencilPreview
      ? Math.max(minStep, size * Math.max(0.10, props.spacing))
      : Math.max(minStep, size * Math.max(MIN_BRUSH_SPACING, props.spacing));
    const dist = Math.hypot(x - prev.x, y - prev.y);
    // Always sample the endpoint so spacing cannot truncate the taper.
    if (i > 0 && i < steps && dist < effectiveSpacing) continue;
    const angle = Math.atan2(y - prev.y, x - prev.x);
    const flowMult = dyn?.flow ? evaluateDynamicChannel(dyn.flow, dynInput, 1) : 1;
    let alpha: number;
    if (isPencilPreview) {
      const opMult = dyn?.opacity ? evaluateDynamicChannel(dyn.opacity, dynInput, 1) : Math.pow(pressure, 0.75);
      const toothComp = pressure > 0.7 ? 1 + ((pressure - 0.7) / 0.3) * 0.75 : 1;
      const rawLoad = Math.min(0.999, Math.max(0, props.flow * flowMult * opMult));
      const inkLoad = Math.min(0.9995, 1 - Math.pow(1 - rawLoad, toothComp));
      const passAlpha = Math.min(0.9995, props.opacity * inkLoad);
      const sampleStep = i > 0 ? Math.max(effectiveSpacing, dist) : effectiveSpacing;
      const overlap = Math.max(1.0, (0.72 * size) / sampleStep);
      alpha = 1 - Math.pow(1 - passAlpha, 1 / overlap);
    } else {
      const opMult = dyn?.opacity ? evaluateDynamicChannel(dyn.opacity, dynInput, 1) : (0.2 + 0.8 * pressure);
      alpha = props.flow * flowMult * props.opacity * opMult;
    }
    if (previewTaper?.taperOpacity) alpha *= taperFactor;
    const stamp = { x, y, size: Math.max(minDabSize, size), alpha, angle, pressure, tilt };
    if ((props.dabCount ?? 1) > 1 || props.scatterBoth) {
      // Fixed pseudo-random offsets, so the sample stroke does not flicker while a slider moves
      const scatter = props.scatter * (dyn?.scatter ? evaluateDynamicChannel(dyn.scatter, dynInput, 1) : 1);
      const rand = (salt: number) => { const v = Math.sin((i + 1) * 12.9898 + salt * 78.233) * 43758.5453; return v - Math.floor(v); };
      const count = dabsPerStep(props.dabCount, dyn?.count, { ...dynInput, rand: rand(99) });
      for (let n = 0; n < count; n++) {
        dabs.push(scatterDab(stamp, angle, scatter, Boolean(props.scatterBoth), () => rand(n * 3), () => rand(n * 3 + 1), () => rand(n * 3 + 2)));
      }
    } else dabs.push(stamp);
    prev = { x, y };
  }
  return dabs;
}

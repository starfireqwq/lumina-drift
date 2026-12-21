/**
 * Advanced Brush Pressure Curve & Dynamics Mapping
 *
 * Maps raw hardware pressure (0.0 to 1.0 from Pointer Events API)
 * to dynamic brush tip size and opacity/flow, supporting CSP/Krita-style
 * custom pressure response curves.
 */

import { evaluateCurveNodes, type CurveNode } from '../filters/node-curve';

/** Nodes that follow an older two-handle curve closely, for editing it as a multi-node curve */
export function bezierToCurveNodes(pts: [number, number, number, number]): CurveNode[] {
  const [p1x, p1y, p2x, p2y] = pts;
  if (Math.abs(p1x - p1y) < 1e-6 && Math.abs(p2x - p2y) < 1e-6) return [{ x: 0, y: 0 }, { x: 1, y: 1 }];
  // Sampled along the curve, denser at the start where pen curves bend most
  const at = (t: number, a: number, b: number) => 3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t;
  const round = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 1000) / 1000;
  const nodes: CurveNode[] = [];
  for (const t of [0, 0.04, 0.12, 0.25, 0.42, 0.62, 0.82, 1]) {
    const x = round(at(t, p1x, p2x));
    if (!nodes.length || x - nodes[nodes.length - 1].x >= 0.01 || t === 1) nodes.push({ x, y: round(at(t, p1y, p2y)) });
  }
  return nodes;
}

export type PressureCurveType = 'linear' | 'soft' | 'hard' | 's-curve' | 'custom';

export interface PressureCurveConfig {
  type: PressureCurveType;
  // Cubic Bezier control points: [p1x, p1y, p2x, p2y] in [0..1] (older curves; `nodes` wins when set)
  bezierPoints?: [number, number, number, number];
  /** Multi-node curve in 0..1, x ascending, first x = 0 and last x = 1; corner nodes bend sharply */
  nodes?: CurveNode[];
  // Minimum pressure threshold to register a stroke
  deadZone?: number;
}

/**
 * Evaluates pressure response for a given raw input pressure (0..1)
 */
export function evaluatePressureCurve(
  rawPressure: number,
  config?: PressureCurveType | PressureCurveConfig
): number {
  const p = Math.max(0.0, Math.min(1.0, rawPressure));

  if (!config) return p;

  const type = typeof config === 'string' ? config : config.type;
  const deadZone = (typeof config === 'object' && config.deadZone) ? config.deadZone : 0.0;

  // Apply dead zone threshold
  if (p < deadZone) return 0.0;
  const normalizedP = deadZone >= 1.0 ? 1.0 : (p - deadZone) / (1.0 - deadZone);

  switch (type) {
    case 'linear':
      return normalizedP;

    case 'soft':
      // Krita-like responsive light touch (easier entry without losing control)
      return Math.pow(normalizedP, 0.72);

    case 'hard':
      // Requires firmer pressing to expand tip size (concave curve)
      return Math.pow(normalizedP, 1.75);

    case 's-curve': {
      // Gentle S-curve blending linear response with Hermite smoothing so light strokes stay expressive
      const smooth = normalizedP * normalizedP * (3.0 - 2.0 * normalizedP);
      return normalizedP * 0.55 + smooth * 0.45;
    }

    case 'custom': {
      if (typeof config === 'object' && config.nodes && config.nodes.length >= 2) {
        return evaluateCurveNodes(config.nodes, normalizedP);
      }
      if (typeof config === 'object' && config.bezierPoints) {
        return evaluateCubicBezierPressure(normalizedP, config.bezierPoints);
      }
      return normalizedP;
    }

    default:
      return normalizedP;
  }
}

/**
 * Evaluates a 1D cubic Bezier curve defined by P0=(0,0), P1=(p1x,p1y), P2=(p2x,p2y), P3=(1,1)
 * Finds y for a given x using bounded bisection.
 */
export function evaluateCubicBezierPressure(x: number, pts: [number, number, number, number]): number {
  const [p1x, p1y, p2x, p2y] = pts;
  if (x === 0 || x === 1 || (p1x === p1y && p2x === p2y)) return x;

  // Solve x(t) = x for t in [0..1]
  let low = 0.0;
  let high = 1.0;
  let t = x;

  for (let iter = 0; iter < 20; iter++) {
    const currentX = 3 * (1 - t) * (1 - t) * t * p1x + 3 * (1 - t) * t * t * p2x + t * t * t;
    if (Math.abs(currentX - x) < 0.000001) break;
    if (currentX < x) {
      low = t;
    } else {
      high = t;
    }
    t = (low + high) * 0.5;
  }

  // Compute y(t)
  const y = 3 * (1 - t) * (1 - t) * t * p1y + 3 * (1 - t) * t * t * p2y + t * t * t;
  return Math.max(0.0, Math.min(1.0, y));
}

/**
 * Calculates dynamic brush tip size and opacity based on pressure curve
 */
export function mapBrushDynamics(
  rawPressure: number,
  baseSize: number,
  minSize: number,
  baseOpacity: number,
  config?: PressureCurveType | PressureCurveConfig
): { size: number; opacity: number; mappedPressure: number } {
  const mapped = evaluatePressureCurve(rawPressure, config);

  // Dynamic Size: minSize + (baseSize - minSize) * mappedPressure, allowing fine < 1px needle taper
  const effectiveMin = Math.min(minSize, baseSize);
  const floorSize = Math.min(0.35, effectiveMin);
  const size = Math.max(floorSize > 0 ? floorSize : 0.35, effectiveMin + (baseSize - effectiveMin) * mapped);

  // Dynamic Opacity: keep light strokes clear and crisp (Krita-like curve)
  const opacity = Math.max(0.01, Math.min(1.0, baseOpacity * (0.35 + 0.65 * Math.pow(mapped, 0.8))));

  return {
    size,
    opacity,
    mappedPressure: mapped,
  };
}

/**
 * Global Stylus Pressure First-Order Low-Pass Filter (M9.2)
 *
 * Smooths raw hardware stylus pressure jitter based on actual sample delta time (dtMs).
 * `smoothing` in [0..1] (0 = bypass raw pressure, 1 = strongest low-pass smoothing).
 */
export function stepPressureLowPass(
  prevSmoothed: number,
  rawPressure: number,
  dtMs: number,
  smoothing: number,
): number {
  const s = Number.isFinite(smoothing) ? Math.max(0, Math.min(1, smoothing)) : 0;
  const raw = Number.isFinite(rawPressure) ? Math.max(0, Math.min(1, rawPressure)) : 0.5;
  if (s <= 0.001) return raw;
  const prev = Number.isFinite(prevSmoothed) ? Math.max(0, Math.min(1, prevSmoothed)) : raw;
  const dt = Number.isFinite(dtMs) ? Math.max(0.5, Math.min(120, dtMs)) : 8;
  // Exponential time constant tau: 2ms at very light smoothing -> 90ms at 100% smoothing
  const tauMs = 2 + Math.pow(s, 1.35) * 88;
  const alpha = 1 - Math.exp(-dt / tauMs);
  return Math.max(0, Math.min(1, prev + (raw - prev) * alpha));
}

export class GlobalPressureLowPassFilter {
  private smoothed: number | null = null;
  private lastTimeMs: number | null = null;

  public reset(): void {
    this.smoothed = null;
    this.lastTimeMs = null;
  }

  public filter(rawPressure: number, timeStampMs: number, smoothing: number): number {
    const raw = Number.isFinite(rawPressure) ? Math.max(0, Math.min(1, rawPressure)) : 0.5;
    if (this.smoothed === null || this.lastTimeMs === null || smoothing <= 0.001) {
      this.smoothed = raw;
      this.lastTimeMs = timeStampMs;
      return raw;
    }
    const dt = Math.max(0.5, timeStampMs - this.lastTimeMs);
    this.smoothed = stepPressureLowPass(this.smoothed, raw, dt, smoothing);
    this.lastTimeMs = timeStampMs;
    return this.smoothed;
  }
}

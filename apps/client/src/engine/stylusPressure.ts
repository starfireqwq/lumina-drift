import { bezierToCurveNodes, normalizeCurveNodes, type CurveNode, type PressureCurveConfig } from '@atelier/shared';

const KEY = 'atelier_stylus_pressure_curve';
const SMOOTHING_KEY = 'atelier_global_pressure_smoothing';
const smoothingListeners = new Set<() => void>();
export const DEFAULT_PRESSURE_CURVE: PressureCurveConfig = { type: 'custom', bezierPoints: [0.25, 0.25, 0.75, 0.75], deadZone: 0 };
export const MAX_STYLUS_DEAD_ZONE = 0.2;

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

export function constrainStylusCurve(curve: PressureCurveConfig): PressureCurveConfig {
  const [x1, y1, x2, y2] = curve.bezierPoints ?? DEFAULT_PRESSURE_CURVE.bezierPoints!;
  const nodes = curve.nodes ? normalizeCurveNodes(curve.nodes) : null;
  const next: PressureCurveConfig = {
    ...curve,
    bezierPoints: [clamp(x1, 0, 1), clamp(y1, 0, 1), clamp(x2, 0, 1), clamp(y2, 0, 1)],
    deadZone: clamp(curve.deadZone ?? 0, 0, MAX_STYLUS_DEAD_ZONE),
  };
  if (nodes) next.nodes = nodes;
  else delete next.nodes;
  return next;
}

/** The curve's nodes for the editor: its own, or ones that follow an older two-handle curve */
export function stylusCurveNodes(curve: PressureCurveConfig): CurveNode[] {
  return (curve.nodes && normalizeCurveNodes(curve.nodes)) || bezierToCurveNodes(curve.bezierPoints ?? DEFAULT_PRESSURE_CURVE.bezierPoints!);
}

const validNodes = (nodes: unknown) => Array.isArray(nodes) && nodes.length >= 2 && nodes.length <= 64
  && nodes.every((p) => p && typeof p === 'object' && Number.isFinite((p as CurveNode).x) && Number.isFinite((p as CurveNode).y));

export function readStylusPressureCurve(): PressureCurveConfig | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? 'null') as PressureCurveConfig | null;
    const deadOk = value && (value.deadZone === undefined || Number.isFinite(value.deadZone) && value.deadZone >= 0 && value.deadZone <= 0.5);
    const bezierOk = value?.bezierPoints?.length === 4 && value.bezierPoints.every((point) => Number.isFinite(point) && point >= 0 && point <= 1);
    if (value?.type === 'custom' && deadOk && (validNodes(value.nodes) || bezierOk)) {
      if (!validNodes(value.nodes)) delete value.nodes;
      return constrainStylusCurve(value);
    }
  } catch {
    // Older or unavailable settings fall back to the brush's existing response.
  }
}

export function saveStylusPressureCurve(curve: PressureCurveConfig) {
  localStorage.setItem(KEY, JSON.stringify(constrainStylusCurve(curve)));
}

/** Global stylus pressure first-order low-pass smoothing (0..1, 0 = off / raw hardware) */
export function readGlobalPressureSmoothing(): number {
  try {
    const raw = Number(localStorage.getItem(SMOOTHING_KEY));
    if (Number.isFinite(raw)) return clamp(raw, 0, 1);
  } catch { /* ignore */ }
  return 0;
}

export function saveGlobalPressureSmoothing(value: number) {
  const next = clamp(Number.isFinite(value) ? value : 0, 0, 1);
  try {
    localStorage.setItem(SMOOTHING_KEY, String(next));
  } catch { /* ignore */ }
  smoothingListeners.forEach((fn) => fn());
}

export function subscribeGlobalPressureSmoothing(fn: () => void): () => void {
  smoothingListeners.add(fn);
  return () => { smoothingListeners.delete(fn); };
}

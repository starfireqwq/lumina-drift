import { useSyncExternalStore } from 'react';

/**
 * Lasso stabilization v3 (套索防抖) for every lasso outline: lasso select, lasso fill, smart fill
 * and lasso erase. Upgrades to:
 * - Corner-preserving bilateral smoothing (geometric turn angle + slow-pause hard corner anchors)
 * - Speed-adaptive smoothing radius (strong smoothing during fast sweeps, fine detail when slow)
 * - Optional pulled-string delay ring
 */
export const LASSO_STABILIZER_STORAGE_KEY = 'atelier_lasso_stabilizer_v1';
export const LASSO_STABILIZER_CONFIG_KEY = 'atelier_lasso_stabilizer_config_v3';
export const DEFAULT_LASSO_STABILIZER = 30;

export type LassoPoint = { x: number; y: number; time?: number };
type Pt = LassoPoint;

export interface LassoStabilizerConfig {
  /** Overall smoothing strength 0–100 */
  strength: number;
  /** Preserve sharp corners via bilateral direction weights + hard corner anchors */
  cornerProtection: boolean;
  /** Minimum turn angle (degrees) to lock a hard corner anchor (25–120) */
  cornerAngleDeg: number;
  /** Dwell duration (ms) at near-zero movement to lock a hard corner anchor (80–400) */
  pauseAnchorMs: number;
  /** Scale smoothing window dynamically with pointer speed */
  speedAdaptive: boolean;
  /** Optional pulled-string ring mode for deliberate outlines */
  pulledString: boolean;
  /** Pulled-string ring radius in canvas px when enabled (0 = auto from strength) */
  ropeRadiusPx: number;
}

export const DEFAULT_LASSO_STABILIZER_CONFIG: LassoStabilizerConfig = {
  strength: DEFAULT_LASSO_STABILIZER,
  cornerProtection: true,
  cornerAngleDeg: 58,
  pauseAnchorMs: 160,
  speedAdaptive: true,
  pulledString: false,
  ropeRadiusPx: 0,
};

const clampLevel = (n: unknown): number =>
  typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : DEFAULT_LASSO_STABILIZER;

const clampNum = (n: unknown, lo: number, hi: number, fallback: number): number =>
  typeof n === 'number' && Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback;

function normalizeConfig(raw: Partial<LassoStabilizerConfig> | null | undefined, legacyStrength?: number): LassoStabilizerConfig {
  const baseStrength = legacyStrength !== undefined ? clampLevel(legacyStrength) : DEFAULT_LASSO_STABILIZER;
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_LASSO_STABILIZER_CONFIG, strength: baseStrength };
  }
  return {
    strength: raw.strength !== undefined ? clampLevel(raw.strength) : baseStrength,
    cornerProtection: raw.cornerProtection !== undefined ? Boolean(raw.cornerProtection) : DEFAULT_LASSO_STABILIZER_CONFIG.cornerProtection,
    cornerAngleDeg: clampNum(raw.cornerAngleDeg, 25, 120, DEFAULT_LASSO_STABILIZER_CONFIG.cornerAngleDeg),
    pauseAnchorMs: clampNum(raw.pauseAnchorMs, 80, 400, DEFAULT_LASSO_STABILIZER_CONFIG.pauseAnchorMs),
    speedAdaptive: raw.speedAdaptive !== undefined ? Boolean(raw.speedAdaptive) : DEFAULT_LASSO_STABILIZER_CONFIG.speedAdaptive,
    pulledString: raw.pulledString !== undefined ? Boolean(raw.pulledString) : DEFAULT_LASSO_STABILIZER_CONFIG.pulledString,
    ropeRadiusPx: clampNum(raw.ropeRadiusPx, 0, 120, DEFAULT_LASSO_STABILIZER_CONFIG.ropeRadiusPx),
  };
}

function loadConfig(): LassoStabilizerConfig {
  let legacyStrength: number | undefined;
  try {
    const rawLegacy = globalThis.localStorage?.getItem(LASSO_STABILIZER_STORAGE_KEY);
    if (rawLegacy !== null && rawLegacy !== undefined) legacyStrength = clampLevel(Number(rawLegacy));
  } catch { /* ignore */ }
  try {
    const rawCfg = globalThis.localStorage?.getItem(LASSO_STABILIZER_CONFIG_KEY);
    if (rawCfg) return normalizeConfig(JSON.parse(rawCfg), legacyStrength);
  } catch { /* ignore */ }
  return normalizeConfig(undefined, legacyStrength);
}

let cachedConfig: LassoStabilizerConfig | null = null;
const listeners = new Set<() => void>();

export function getLassoStabilizerConfig(): LassoStabilizerConfig {
  if (!cachedConfig) cachedConfig = loadConfig();
  return cachedConfig;
}

export function setLassoStabilizerConfig(patch: Partial<LassoStabilizerConfig>): LassoStabilizerConfig {
  const next = normalizeConfig({ ...getLassoStabilizerConfig(), ...patch });
  cachedConfig = next;
  try {
    globalThis.localStorage?.setItem(LASSO_STABILIZER_CONFIG_KEY, JSON.stringify(next));
    globalThis.localStorage?.setItem(LASSO_STABILIZER_STORAGE_KEY, String(next.strength));
  } catch {
    // Session only
  }
  listeners.forEach((l) => l());
  return next;
}

export function useLassoStabilizerConfig(): LassoStabilizerConfig {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    getLassoStabilizerConfig,
    getLassoStabilizerConfig,
  );
}

export function getLassoStabilizer(): number {
  return getLassoStabilizerConfig().strength;
}

export function setLassoStabilizer(next: number): void {
  const v = clampLevel(next);
  if (v === getLassoStabilizer()) return;
  setLassoStabilizerConfig({ strength: v });
}

export function useLassoStabilizer(): number {
  return useLassoStabilizerConfig().strength;
}

export function getEffectiveLassoRopeRadius(cfg: Pick<LassoStabilizerConfig, 'strength' | 'pulledString' | 'ropeRadiusPx'>): number {
  if (!cfg.pulledString || cfg.strength <= 0) return 0;
  return cfg.ropeRadiusPx > 0 ? cfg.ropeRadiusPx : Math.max(8, cfg.strength * 0.48);
}

/** Applies pulled-string tracking to a raw lasso point sequence */
export function applyLassoPulledString(points: readonly Pt[], radius: number): Pt[] {
  if (radius <= 0.5 || points.length < 2) return points.map((p) => ({ ...p }));
  const out: Pt[] = [{ ...points[0] }];
  let ax = points[0].x;
  let ay = points[0].y;
  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    const dx = p.x - ax;
    const dy = p.y - ay;
    const dist = Math.hypot(dx, dy);
    if (dist > radius) {
      const pull = dist - radius;
      ax += (dx / dist) * pull;
      ay += (dy / dist) * pull;
      out.push({ x: ax, y: ay, time: p.time });
    }
  }
  return out;
}

const SPACING = 2;

/** Points every `spacing` px along the path, carrying interpolated timestamps when present. */
export function resamplePath(points: readonly Pt[], spacing = SPACING): Pt[] {
  if (points.length < 2) return points.map((p) => ({ ...p }));
  const out: Pt[] = [{ ...points[0] }];
  let carry = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len <= 0) continue;
    let d = spacing - carry;
    while (d <= len) {
      const t = d / len;
      const time = a.time !== undefined && b.time !== undefined ? a.time + (b.time - a.time) * t : b.time;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, time });
      d += spacing;
    }
    carry = len - (d - spacing);
  }
  const last = points[points.length - 1];
  const tail = out[out.length - 1];
  if (tail.x !== last.x || tail.y !== last.y) out.push({ ...last });
  return out;
}

/** Samples in each half of a trend arm: 8 resampled points = 16 px, longer than one hand-tremor wave */
const TREND_HALF = 8;

/**
 * Unit direction of the path leaving (`dir` 1) or arriving at (`dir` -1) every point, taken between the
 * centroids of the near and far half of an arm. Hand tremor averages out, a real corner does not.
 */
function trendDirections(points: readonly Pt[], dir: 1 | -1): { x: Float64Array; y: Float64Array } {
  const n = points.length;
  const sx = new Float64Array(n + 1);
  const sy = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    sx[i + 1] = sx[i] + points[i].x;
    sy[i + 1] = sy[i] + points[i].y;
  }
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const room = dir === 1 ? n - 1 - i : i;
    const half = Math.min(TREND_HALF, Math.floor((room + 1) / 2));
    if (half < 1) continue;
    const near = dir === 1 ? i : i - half + 1;
    const far = dir === 1 ? i + half : i - 2 * half + 1;
    const dx = dir * ((sx[far + half] - sx[far]) - (sx[near + half] - sx[near]));
    const dy = dir * ((sy[far + half] - sy[far]) - (sy[near + half] - sy[near]));
    const len = Math.hypot(dx, dy);
    if (len > 1e-6) {
      x[i] = dx / len;
      y[i] = dy / len;
    }
  }
  return { x, y };
}

/**
 * Detects hard corner anchor indices via:
 * 1) Sharp geometric turn angle >= cornerAngleDeg, both locally and in the path's overall direction,
 *    so the zigzag of a shaky hand is not mistaken for a row of corners
 * 2) Slow pause / dwell >= pauseAnchorMs between consecutive raw samples
 */
export function detectLassoCornerAnchors(
  points: readonly Pt[],
  cornerAngleDeg = DEFAULT_LASSO_STABILIZER_CONFIG.cornerAngleDeg,
  pauseAnchorMs = DEFAULT_LASSO_STABILIZER_CONFIG.pauseAnchorMs,
): Set<number> {
  const anchors = new Set<number>();
  const n = points.length;
  if (n < 3) return anchors;
  anchors.add(0);
  anchors.add(n - 1);

  const chordSpan = Math.max(1, Math.min(3, Math.floor(n / 6)));
  const arriving = trendDirections(points, -1);
  const leaving = trendDirections(points, 1);
  const turns = new Float64Array(n);
  for (let i = 1; i < n - 1; i++) {
    // 1. Dwell pause anchor
    const prev = points[i - 1];
    const curr = points[i];
    if (prev.time !== undefined && curr.time !== undefined) {
      const dt = curr.time - prev.time;
      const d = Math.hypot(curr.x - prev.x, curr.y - prev.y);
      if (dt >= pauseAnchorMs && d < 6) {
        anchors.add(i);
        continue;
      }
    }
    // 2. Geometric angle corner anchor
    const pPrev = points[Math.max(0, i - chordSpan)];
    const pNext = points[Math.min(n - 1, i + chordSpan)];
    const v1x = curr.x - pPrev.x;
    const v1y = curr.y - pPrev.y;
    const v2x = pNext.x - curr.x;
    const v2y = pNext.y - curr.y;
    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);
    if (len1 > 1.5 && len2 > 1.5) {
      const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (len1 * len2)));
      const turnDeg = (Math.acos(cos) * 180) / Math.PI;
      if (turnDeg >= cornerAngleDeg) {
        const trend = Math.max(-1, Math.min(1, arriving.x[i] * leaving.x[i] + arriving.y[i] * leaving.y[i]));
        const trendDeg = (Math.acos(trend) * 180) / Math.PI;
        if (trendDeg >= cornerAngleDeg) turns[i] = trendDeg;
      }
    }
  }
  // One anchor per corner: keep the sharpest sample, or the tremor around it would be locked in too
  for (let i = 1; i < n - 1; i++) {
    if (!turns[i]) continue;
    let sharpest = true;
    for (let j = Math.max(1, i - chordSpan); j <= Math.min(n - 2, i + chordSpan); j++) {
      if (turns[j] > turns[i] || (turns[j] === turns[i] && j < i)) { sharpest = false; break; }
    }
    if (sharpest) anchors.add(i);
  }
  return anchors;
}

/**
 * Smooths a hand-drawn lasso path using corner-preserving bilateral filtering with optional
 * speed-adaptive radius and pulled-string pre-filter.
 *
 * Accepts either a numeric strength (backward-compatible) or a full/partial `LassoStabilizerConfig`.
 */
export function stabilizeLassoPath(
  points: readonly Pt[],
  strengthOrConfig: number | Partial<LassoStabilizerConfig>,
): Pt[] {
  const cfg = typeof strengthOrConfig === 'number'
    ? { ...getLassoStabilizerConfig(), strength: clampLevel(strengthOrConfig) }
    : normalizeConfig({ ...getLassoStabilizerConfig(), ...strengthOrConfig });

  const s = cfg.strength;
  if (s <= 0 || points.length < 3) return points.map((p) => ({ ...p }));

  // Optional pulled-string pass before resampling
  const ropeR = getEffectiveLassoRopeRadius(cfg);
  const working = ropeR > 0 ? applyLassoPulledString(points, ropeR) : points;
  if (working.length < 3) return working.map((p) => ({ ...p }));

  let pts = resamplePath(working, SPACING);
  const n = pts.length;
  if (n < 3) return pts;

  // Estimate local pointer speeds (px/ms) for speed-adaptive smoothing radius
  const localSpeeds = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    const d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    const t0 = pts[i - 1].time;
    const t1 = pts[i].time;
    const dt = t0 !== undefined && t1 !== undefined && t1 > t0 ? t1 - t0 : 8;
    localSpeeds[i] = d / Math.max(1, dt);
  }
  localSpeeds[0] = localSpeeds[1];

  const baseRadius = Math.max(1, Math.round(s * 0.2));

  // Fast path if cornerProtection is explicitly off and speedAdaptive is off
  if (!cfg.cornerProtection && !cfg.speedAdaptive) {
    for (let pass = 0; pass < 2; pass++) {
      const sx = new Float64Array(n + 1);
      const sy = new Float64Array(n + 1);
      for (let i = 0; i < n; i++) {
        sx[i + 1] = sx[i] + pts[i].x;
        sy[i + 1] = sy[i] + pts[i].y;
      }
      const next: Pt[] = new Array(n);
      for (let i = 0; i < n; i++) {
        const k = Math.min(baseRadius, i, n - 1 - i);
        const lo = i - k;
        const hi = i + k + 1;
        const c = hi - lo;
        next[i] = { x: (sx[hi] - sx[lo]) / c, y: (sy[hi] - sy[lo]) / c, time: pts[i].time };
      }
      pts = next;
    }
    return pts;
  }

  // Detect hard corner anchors on resampled path (endpoints + sharp turns + dwell pauses)
  const anchors = cfg.cornerProtection
    ? detectLassoCornerAnchors(pts, cfg.cornerAngleDeg, cfg.pauseAnchorMs)
    : new Set<number>([0, n - 1]);

  // Unit tangents for bilateral range weighting, from the overall direction so tremor still gets averaged
  const computeTangents = (arr: readonly Pt[]) => {
    const tx = new Float64Array(arr.length);
    const ty = new Float64Array(arr.length);
    const arriving = trendDirections(arr, -1);
    const leaving = trendDirections(arr, 1);
    for (let i = 0; i < arr.length; i++) {
      const dx = arriving.x[i] + leaving.x[i];
      const dy = arriving.y[i] + leaving.y[i];
      const len = Math.hypot(dx, dy) || 1;
      tx[i] = dx / len;
      ty[i] = dy / len;
    }
    return { tx, ty };
  };

  // Run two passes of corner-preserving bilateral smoothing between locked anchors
  for (let pass = 0; pass < 2; pass++) {
    const { tx, ty } = computeTangents(pts);
    const next: Pt[] = new Array(n);
    for (let i = 0; i < n; i++) {
      if (anchors.has(i)) {
        next[i] = { ...pts[i] };
        continue;
      }
      // Speed-adaptive radius: fast sweep (1.5+ px/ms) uses full radius; slow precision (< 0.25 px/ms) shrinks to 45%
      let r = baseRadius;
      if (cfg.speedAdaptive) {
        const speedNorm = Math.max(0, Math.min(1, (localSpeeds[i] - 0.15) / 1.35));
        r = Math.max(1, Math.round(baseRadius * (0.45 + 0.55 * speedNorm)));
      }
      const sigmaS = Math.max(1, r * 0.55);
      const twoSigmaS2 = 2 * sigmaS * sigmaS;

      let wx = pts[i].x;
      let wy = pts[i].y;
      let wSum = 1;

      // Walk left and right, stopping at any hard corner anchor so smoothing never bleeds across sharp corners
      for (const dir of [-1, 1] as const) {
        for (let step = 1; step <= r; step++) {
          const j = i + dir * step;
          if (j < 0 || j >= n) break;
          const spatialW = Math.exp(-(step * step) / twoSigmaS2);
          let rangeW = 1;
          if (cfg.cornerProtection) {
            // Dot product of unit tangents: close to 1 on smooth curve, low across bend
            const dot = Math.max(0, tx[i] * tx[j] + ty[i] * ty[j]);
            rangeW = dot * dot;
          }
          const w = spatialW * rangeW;
          wx += pts[j].x * w;
          wy += pts[j].y * w;
          wSum += w;
          if (anchors.has(j)) break;
        }
      }
      next[i] = { x: wx / wSum, y: wy / wSum, time: pts[i].time };
    }
    pts = next;
  }
  return pts;
}

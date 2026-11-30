/**
 * 色域遮罩 (gamut mask, v1.6 Phase 4.3).
 *
 * A polygon on the hue–saturation disk (angle = hue, as the colour ring draws it; radius =
 * saturation). Only the colours inside it belong to the picture's palette. The polygon comes from a
 * preset shape and turns with `rotation`; with `snap` on, a colour picked on the wheel outside the
 * polygon moves to the nearest colour inside it (value / brightness is kept).
 * A per-viewer setting (localStorage): it never touches the canvas or the room.
 */
import { useSyncExternalStore } from 'react';

export const GAMUT_MASK_PRESETS = ['complementary', 'analogous', 'triad', 'splitComplementary', 'atmosphere'] as const;
export type GamutMaskPreset = (typeof GAMUT_MASK_PRESETS)[number];

export interface GamutMaskSettings {
  enabled: boolean;
  preset: GamutMaskPreset;
  /** Degrees, added to every vertex hue */
  rotation: number;
  /** Pull wheel picks into the mask */
  snap: boolean;
}

export const DEFAULT_GAMUT_MASK: GamutMaskSettings = { enabled: false, preset: 'triad', rotation: 0, snap: true };

/** Vertices as [hue°, saturation 0–1] before rotation (each shape drawn around hue 0) */
export const GAMUT_PRESET_SHAPES: Record<GamutMaskPreset, ReadonlyArray<readonly [number, number]>> = {
  // 互補: a narrow band through the grey centre joining two opposite hues
  complementary: [[0, 0.95], [90, 0.22], [180, 0.95], [270, 0.22]],
  // 類比: a wedge of neighbouring hues reaching a little past grey
  analogous: [[180, 0.12], [322, 0.95], [0, 1], [38, 0.95]],
  // 三元組: a triangle with corners on three evenly spaced hues
  triad: [[0, 0.95], [120, 0.95], [240, 0.95]],
  // 分割互補: one hue and the two beside its complement
  splitComplementary: [[0, 0.95], [150, 0.82], [210, 0.82]],
  // 氣氛主色: a small triangle leaning toward one hue, every colour muted by the same light
  atmosphere: [[0, 0.82], [105, 0.34], [255, 0.34]],
};

export interface DiskPoint { x: number; y: number }

const wrapHue = (h: number) => ((h % 360) + 360) % 360;

export function normalizeGamutMask(raw?: Partial<GamutMaskSettings> | null): GamutMaskSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_GAMUT_MASK };
  const rotation = typeof raw.rotation === 'number' && Number.isFinite(raw.rotation) ? wrapHue(Math.round(raw.rotation)) : 0;
  return {
    enabled: raw.enabled === true,
    preset: (GAMUT_MASK_PRESETS as readonly string[]).includes(raw.preset as string) ? raw.preset as GamutMaskPreset : DEFAULT_GAMUT_MASK.preset,
    rotation,
    snap: raw.snap !== false,
  };
}

/** Hue (degrees) and saturation (0–1) → point on the unit disk, same angle as the colour ring */
export function hsToDisk(hue: number, saturation: number): DiskPoint {
  const a = (wrapHue(hue) * Math.PI) / 180;
  const s = Math.max(0, Math.min(1, saturation));
  return { x: Math.cos(a) * s, y: Math.sin(a) * s };
}

export function diskToHs(p: DiskPoint): { hue: number; saturation: number } {
  const saturation = Math.min(1, Math.hypot(p.x, p.y));
  const hue = saturation < 1e-9 ? 0 : wrapHue((Math.atan2(p.y, p.x) * 180) / Math.PI);
  return { hue, saturation };
}

/** The mask polygon on the unit disk, rotated */
export function gamutPolygon(settings: Pick<GamutMaskSettings, 'preset' | 'rotation'>): DiskPoint[] {
  return GAMUT_PRESET_SHAPES[settings.preset].map(([h, s]) => hsToDisk(h + settings.rotation, s));
}

/** Even-odd point in polygon; points on an edge count as inside */
export function isInsidePolygon(p: DiskPoint, poly: readonly DiskPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    // On the edge (within a hair): inside
    const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    const within = (p.x - a.x) * (p.x - b.x) + (p.y - a.y) * (p.y - b.y);
    if (Math.abs(cross) < 1e-9 && within <= 1e-12) return true;
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function closestOnSegment(p: DiskPoint, a: DiskPoint, b: DiskPoint): DiskPoint {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return { x: a.x + dx * t, y: a.y + dy * t };
}

/** The nearest point of the polygon (the point itself when it is inside) */
export function snapToPolygon(p: DiskPoint, poly: readonly DiskPoint[]): { point: DiskPoint; snapped: boolean; distance: number } {
  if (poly.length < 3 || isInsidePolygon(p, poly)) return { point: { ...p }, snapped: false, distance: 0 };
  let best = poly[0];
  let bestD = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const q = closestOnSegment(p, poly[j], poly[i]);
    const d = Math.hypot(q.x - p.x, q.y - p.y);
    if (d < bestD) {
      bestD = d;
      best = q;
    }
  }
  return { point: best, snapped: true, distance: bestD };
}

export function isInsideGamut(hue: number, saturation: number, settings: Pick<GamutMaskSettings, 'preset' | 'rotation'>): boolean {
  return isInsidePolygon(hsToDisk(hue, saturation), gamutPolygon(settings));
}

/**
 * A wheel pick [h, s, v] pulled into the mask when it is on and snapping. Value is kept; an exact
 * grey keeps the hue it had (the ring does not jump).
 */
export function snapHsvToGamut(
  hsv: [number, number, number], settings: GamutMaskSettings, opts: { keepHue?: boolean } = {},
): [number, number, number] {
  if (!settings.enabled || !settings.snap) return hsv;
  if (opts.keepHue) {
    // Dragging in the S/V square: stay on this hue and take the nearest allowed saturation
    const ranges = gamutSaturationRanges(hsv[0], settings);
    if (ranges.length) {
      if (ranges.some(([lo, hi]) => hsv[1] >= lo - 1e-9 && hsv[1] <= hi + 1e-9)) return hsv;
      let best = hsv[1];
      let bestD = Infinity;
      for (const [lo, hi] of ranges) {
        for (const edge of [lo, hi]) {
          const d = Math.abs(edge - hsv[1]);
          if (d < bestD) {
            bestD = d;
            best = edge;
          }
        }
      }
      return [hsv[0], Math.round(best * 10000) / 10000, hsv[2]];
    }
  }
  const poly = gamutPolygon(settings);
  const { point, snapped } = snapToPolygon(hsToDisk(hsv[0], hsv[1]), poly);
  if (!snapped) return hsv;
  const { hue, saturation } = diskToHs(point);
  return [saturation < 1e-6 ? hsv[0] : Math.round(hue * 100) / 100, Math.round(saturation * 10000) / 10000, hsv[2]];
}

/**
 * Saturation intervals [s0, s1] inside the mask along the ray of one hue (for dimming the S/V square
 * and the ring). Empty when the hue misses the mask.
 */
export function gamutSaturationRanges(hue: number, settings: Pick<GamutMaskSettings, 'preset' | 'rotation'>): Array<[number, number]> {
  const poly = gamutPolygon(settings);
  const dir = hsToDisk(hue, 1);
  const hits: number[] = [0, 1];
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j];
    const b = poly[i];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const denom = dir.x * ey - dir.y * ex;
    if (Math.abs(denom) < 1e-12) continue;
    const t = (a.x * ey - a.y * ex) / denom; // along the ray
    const u = (a.x * dir.y - a.y * dir.x) / denom; // along the edge
    if (t > 0 && t < 1 && u >= 0 && u <= 1) hits.push(t);
  }
  hits.sort((a, b) => a - b);
  const ranges: Array<[number, number]> = [];
  for (let k = 0; k + 1 < hits.length; k++) {
    const s0 = hits[k];
    const s1 = hits[k + 1];
    if (s1 - s0 < 1e-9) continue;
    const mid = (s0 + s1) / 2;
    if (!isInsidePolygon({ x: dir.x * mid, y: dir.y * mid }, poly)) continue;
    const last = ranges[ranges.length - 1];
    if (last && Math.abs(last[1] - s0) < 1e-9) last[1] = s1;
    else ranges.push([s0, s1]);
  }
  return ranges;
}

/** Highest saturation the mask allows for a hue (0 when the hue is outside) */
export function gamutMaxSaturation(hue: number, settings: Pick<GamutMaskSettings, 'preset' | 'rotation'>): number {
  const ranges = gamutSaturationRanges(hue, settings);
  return ranges.length ? ranges[ranges.length - 1][1] : 0;
}

/* ───────────────────────── per-viewer setting ───────────────────────── */

export const GAMUT_MASK_STORE_KEY = 'atelier_gamut_mask_v1';
const listeners = new Set<() => void>();
let cached: GamutMaskSettings | null = null;

export function loadGamutMask(): GamutMaskSettings {
  try {
    return normalizeGamutMask(JSON.parse(globalThis.localStorage?.getItem(GAMUT_MASK_STORE_KEY) || 'null'));
  } catch {
    return { ...DEFAULT_GAMUT_MASK };
  }
}

export function saveGamutMask(next: Partial<GamutMaskSettings>): GamutMaskSettings {
  const value = normalizeGamutMask({ ...getGamutMask(), ...next });
  cached = value;
  try {
    globalThis.localStorage?.setItem(GAMUT_MASK_STORE_KEY, JSON.stringify(value));
  } catch {
    // Storage full or blocked: kept for this session
  }
  for (const listener of [...listeners]) listener();
  return value;
}

export function getGamutMask(): GamutMaskSettings {
  cached ??= loadGamutMask();
  return cached;
}

export function subscribeGamutMask(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useGamutMask(): GamutMaskSettings {
  return useSyncExternalStore(subscribeGamutMask, getGamutMask, () => DEFAULT_GAMUT_MASK);
}

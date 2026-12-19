import {
  perspectivePlaneAxes,
  perspectiveRectFromCorners,
  snapPerspectivePoint,
  type PerspectivePlane,
  type Point2D,
} from '@atelier/shared';
import { RulerManager } from './RulerManager';

/**
 * Shapes and selections follow the perspective ruler: lines and polygon-lasso edges snap to the
 * vanishing points, rectangles / ellipses / polygons are drawn on a perspective plane.
 * 'off' leaves them flat; 'auto' picks the plane from the drag (flat drag = ground, tall = wall).
 */
export type RulerShapeSnapMode = 'off' | 'auto' | PerspectivePlane;
export const RULER_SHAPE_SNAP_MODES: readonly RulerShapeSnapMode[] = ['off', 'auto', 'ground', 'left', 'right'];
const KEY = 'atelier_ruler_shape_snap_v1';
const listeners = new Set<() => void>();
let cached: RulerShapeSnapMode | null = null;

export function getRulerShapeSnapMode(): RulerShapeSnapMode {
  if (cached) return cached;
  let raw: string | null = null;
  try { raw = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null; } catch { /* storage blocked */ }
  cached = (RULER_SHAPE_SNAP_MODES as readonly string[]).includes(raw ?? '') ? (raw as RulerShapeSnapMode) : 'auto';
  return cached;
}

export function setRulerShapeSnapMode(next: RulerShapeSnapMode) {
  if (!RULER_SHAPE_SNAP_MODES.includes(next) || next === getRulerShapeSnapMode()) return;
  cached = next;
  try { localStorage.setItem(KEY, next); } catch { /* storage blocked: this session only */ }
  for (const fn of listeners) fn();
}

export function subscribeRulerShapeSnapMode(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The perspective ruler that shapes and selections should follow right now, or null. */
function activePerspective() {
  if (getRulerShapeSnapMode() === 'off') return null;
  const state = RulerManager.getInstance().state;
  if (state.mode !== 'perspective' || state.boundSource?.enabled === false) return null;
  return state.perspective;
}

/** Snaps the end of a straight edge drawn from `anchor` (lines, arrows, polygon lasso). */
export function snapEdgeToPerspective(anchor: Point2D, point: Point2D): Point2D {
  const perspective = activePerspective();
  if (!perspective || Math.hypot(point.x - anchor.x, point.y - anchor.y) < 2) return point;
  const snapped = snapPerspectivePoint(point, anchor, perspective);
  return snapped.snapped ? snapped.point : point;
}

/** Corners [tl, tr, br, bl] of a rectangle on a perspective plane between opposite corners, or null. */
export function perspectiveQuadFor(a: Point2D, c: Point2D): [Point2D, Point2D, Point2D, Point2D] | null {
  const perspective = activePerspective();
  if (!perspective || !perspectivePlaneAxes(perspective)) return null;
  const mode = getRulerShapeSnapMode();
  return perspectiveRectFromCorners(perspective, a, c, mode === 'off' ? 'auto' : mode)?.quad ?? null;
}

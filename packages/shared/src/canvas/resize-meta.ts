import type { TransformKeyframe } from '../animation/keyframes';
import type { TweenPin } from '../animation/spacing';
import type { LayerRulerMeta } from '../ruler/layer-ruler';
import type { PerspectiveConfig, Point2D } from '../ruler/ruler-math';
import { movedLiveLayer, normalizeLiveLayerMeta } from '../live/live-layer';
import type { LayerMeta } from '../types/models';

export interface CanvasResizeMove {
  /** How far the picture moves on the canvas, in pixels */
  dx: number;
  dy: number;
  from: { width: number; height: number };
  to: { width: number; height: number };
}

type RulerPlaces = Pick<LayerRulerMeta, 'symmetry' | 'perspective' | 'concentric' | 'perspEllipse' | 'radialLine' | 'curve'>;

/** Rulers whose points lie on the canvas, moved with the picture. Directions and sizes stay */
export function movedRulers<T extends RulerPlaces>(rulers: T, dx: number, dy: number): T {
  const p = <P extends Point2D>(at: P): P => ({ ...at, x: at.x + dx, y: at.y + dy });
  const centred = <C extends { centerX: number; centerY: number }>(c: C): C => ({ ...c, centerX: c.centerX + dx, centerY: c.centerY + dy });
  const points = (c: Pick<PerspectiveConfig, 'horizonY' | 'vp1' | 'vp2' | 'vp3'>) => ({ horizonY: c.horizonY + dy, vp1: p(c.vp1), vp2: p(c.vp2), vp3: p(c.vp3) });
  const { symmetry, perspective: persp, concentric, perspEllipse, radialLine, curve } = rulers;
  return {
    ...rulers,
    ...(symmetry ? { symmetry: centred(symmetry) } : {}),
    ...(concentric ? { concentric: centred(concentric) } : {}),
    ...(perspEllipse ? { perspEllipse: centred(perspEllipse) } : {}),
    ...(radialLine ? { radialLine: centred(radialLine) } : {}),
    ...(curve ? {
      curve: { ...curve, anchors: curve.anchors.map((a) => ({ ...p(a), ...(a.handleIn ? { handleIn: p(a.handleIn) } : {}), ...(a.handleOut ? { handleOut: p(a.handleOut) } : {}) })) },
    } : {}),
    ...(persp ? {
      perspective: {
        ...persp, ...points(persp),
        ...(persp.manual ? { manual: points(persp.manual) } : {}),
        ...(persp.camera ? { camera: { ...persp.camera, center: p(persp.camera.center) } } : {}),
        grid: { ...persp.grid, ...(persp.grid?.gridOrigin ? { gridOrigin: p(persp.grid.gridOrigin) } : {}) },
      },
    } : {}),
  };
}

/**
 * What a layer stores in canvas pixels, after the canvas was resized: it stays where it was on the picture.
 * null: nothing on this layer moves
 */
export function resizedLayerMeta(meta: LayerMeta | null | undefined, { dx, dy, from, to }: CanvasResizeMove): LayerMeta | null {
  if (!meta) return null;
  const out: LayerMeta = { ...meta }, moves = dx !== 0 || dy !== 0;
  let changed = false;
  if (moves && meta.text) {
    out.text = { ...meta.text, x: Math.round(meta.text.x + dx), y: Math.round(meta.text.y + dy) };
    changed = true;
  }
  if (moves && meta.ruler) {
    out.ruler = movedRulers(meta.ruler, dx, dy);
    changed = true;
  }
  const spacing = meta.cel?.spacing;
  if (moves && meta.cel && (spacing?.path || spacing?.pins?.length)) {
    const { path, pins } = spacing;
    out.cel = {
      ...meta.cel,
      spacing: {
        ...spacing,
        ...(path ? { path: path.map((at) => ({ x: at.x + dx, y: at.y + dy })) as typeof path } : {}),
        ...(pins ? { pins: pins.map(([x0, y0, x1, y1]): TweenPin => [x0 + dx, y0 + dy, x1 + dx, y1 + dy]) } : {}),
      },
    };
    changed = true;
  }
  if (moves && Array.isArray(meta.celPaint?.areas)) {
    // x, y, palette id, state
    out.celPaint = { ...meta.celPaint, areas: meta.celPaint.areas.map((v, i) => (i % 4 === 0 ? v + dx : i % 4 === 1 ? v + dy : v)) };
    changed = true;
  }
  const live = normalizeLiveLayerMeta(meta.live);
  if (live) {
    out.live = movedLiveLayer(live, dx, dy);
    changed = true;
  }
  if (meta.keyframes?.length) {
    // A camera frame is measured from the middle of the canvas, which moves differently from the picture
    const midX = meta.camera ? (to.width - from.width) / 2 : dx, midY = meta.camera ? (to.height - from.height) / 2 : dy;
    if (midX || midY || moves) {
      out.keyframes = meta.keyframes.map((k): TransformKeyframe => ({ ...k, pivotX: k.pivotX + midX, pivotY: k.pivotY + midY, x: k.x + dx - midX, y: k.y + dy - midY }));
      changed = true;
    }
  }
  return changed ? out : null;
}

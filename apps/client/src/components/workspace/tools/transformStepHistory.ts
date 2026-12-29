import type { TransformBox } from '../../TransformOverlay';

export const MAX_TRANSFORM_STEPS = 100;

export interface TransformStepHistory {
  past: TransformBox[];
  present: TransformBox;
  future: TransformBox[];
}

export function cloneTransformBox(box: TransformBox): TransformBox {
  return { ...box };
}

export function sameTransformBox(a: TransformBox, b: TransformBox, eps = 1e-4): boolean {
  const near = (x: number, y: number) => Math.abs(x - y) <= eps;
  if (!near(a.x, b.x) || !near(a.y, b.y) || !near(a.width, b.width) ||
      !near(a.height, b.height) || !near(a.rotation, b.rotation) ||
      !near(a.pivotX ?? 0.5, b.pivotX ?? 0.5) || !near(a.pivotY ?? 0.5, b.pivotY ?? 0.5)) return false;
  const u = a.basis, v = b.basis;
  if (!u || !v) return u === v;
  return near(u.a, v.a) && near(u.b, v.b) && near(u.c, v.c) &&
    near(u.d, v.d) && near(u.tx, v.tx) && near(u.ty, v.ty);
}

export function createTransformStepHistory(initial: TransformBox): TransformStepHistory {
  return { past: [], present: cloneTransformBox(initial), future: [] };
}

export function commitTransformStep(history: TransformStepHistory, next: TransformBox): TransformStepHistory {
  if (sameTransformBox(history.present, next)) return history;
  return {
    past: [...history.past, history.present].slice(-MAX_TRANSFORM_STEPS),
    present: cloneTransformBox(next),
    future: [],
  };
}

export function undoTransformStep(history: TransformStepHistory): TransformStepHistory {
  const { past, present, future } = history;
  if (!past.length) return history;
  return { past: past.slice(0, -1), present: past[past.length - 1], future: [present, ...future] };
}

export function redoTransformStep(history: TransformStepHistory): TransformStepHistory {
  const { past, present, future } = history;
  if (!future.length) return history;
  return { past: [...past, present], present: future[0], future: future.slice(1) };
}

export const canUndoTransformStep = (h: TransformStepHistory) => h.past.length > 0;
export const canRedoTransformStep = (h: TransformStepHistory) => h.future.length > 0;

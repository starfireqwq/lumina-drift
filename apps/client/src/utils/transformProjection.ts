type Point = { x: number; y: number };

export interface TransformBox {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  /** Normalized pivot offset relative to box size (default 0.5, 0.5 = center) */
  pivotX?: number;
  pivotY?: number;
  /**
   * Set once the frame alone has been turned (Alt + rotate): where the lifted content sits inside the
   * frame. A lifted pixel p lands at centre + R(rotation)·diag(width, height)·(L·(p − liftedCentre) + t),
   * L = [a c; b d]. Without it L = diag(1 / liftedWidth, 1 / liftedHeight) and t = 0 (the content fills
   * the frame), which is the plain scale-and-rotate free transform.
   */
  basis?: TransformBasis;
}

export interface TransformBasis { a: number; b: number; c: number; d: number; tx: number; ty: number }

/** x' = a·x + c·y + e, y' = b·x + d·y + f */
export interface Affine2D { a: number; b: number; c: number; d: number; e: number; f: number }

export const applyAffine2D = (m: Affine2D, p: Point): Point => ({ x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f });

const boxCentre = (box: TransformBox): Point => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

export function boxBasis(lifted: TransformBox, box: TransformBox): TransformBasis {
  return box.basis ?? { a: 1 / (lifted.width || 1), b: 0, c: 0, d: 1 / (lifted.height || 1), tx: 0, ty: 0 };
}

/**
 * The map from the lifted content (canvas coordinates where it was lifted) to where the transform
 * puts it. Plain boxes give scale about the centres plus rotation; a turned frame adds the slant.
 */
export function transformBoxAffine(lifted: TransformBox, box: TransformBox): Affine2D {
  const L = boxBasis(lifted, box);
  const cos = Math.cos(box.rotation);
  const sin = Math.sin(box.rotation);
  // R·diag(w, h)
  const r = { a: cos * box.width, b: sin * box.width, c: -sin * box.height, d: cos * box.height };
  const a = r.a * L.a + r.c * L.b;
  const b = r.b * L.a + r.d * L.b;
  const c = r.a * L.c + r.c * L.d;
  const d = r.b * L.c + r.d * L.d;
  const centre = boxCentre(box);
  const from = boxCentre(lifted);
  const ox = centre.x + r.a * L.tx + r.c * L.ty;
  const oy = centre.y + r.b * L.tx + r.d * L.ty;
  return { a, b, c, d, e: ox - a * from.x - c * from.y, f: oy - b * from.x - d * from.y };
}

/** Canvas bounds of the lifted rectangle after the transform */
export function transformedLiftBounds(lifted: TransformBox, box: TransformBox) {
  const m = transformBoxAffine(lifted, box);
  const corners = [
    { x: lifted.x, y: lifted.y }, { x: lifted.x + lifted.width, y: lifted.y },
    { x: lifted.x + lifted.width, y: lifted.y + lifted.height }, { x: lifted.x, y: lifted.y + lifted.height },
  ].map(p => applyAffine2D(m, p));
  const xs = corners.map(p => p.x);
  const ys = corners.map(p => p.y);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

/**
 * Turns the frame alone by `angle` (CSP: rotate the bounding box, not the picture). The content keeps
 * its place; the frame grows to hold it at the new angle, so later handle drags scale along the new
 * axes (a slanted stretch).
 */
export function rotateTransformFrame(lifted: TransformBox, box: TransformBox, angle: number): TransformBox {
  const m = transformBoxAffine(lifted, box);
  const rotation = box.rotation + angle;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const toFrame = (p: Point) => ({ x: p.x * cos + p.y * sin, y: -p.x * sin + p.y * cos });
  const corners = [
    { x: lifted.x, y: lifted.y }, { x: lifted.x + lifted.width, y: lifted.y },
    { x: lifted.x + lifted.width, y: lifted.y + lifted.height }, { x: lifted.x, y: lifted.y + lifted.height },
  ].map(p => toFrame(applyAffine2D(m, p)));
  const minX = Math.min(...corners.map(p => p.x)); const maxX = Math.max(...corners.map(p => p.x));
  const minY = Math.min(...corners.map(p => p.y)); const maxY = Math.max(...corners.map(p => p.y));
  const width = Math.max(1e-6, maxX - minX);
  const height = Math.max(1e-6, maxY - minY);
  const mid = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
  const centre = { x: mid.x * cos - mid.y * sin, y: mid.x * sin + mid.y * cos };
  // L' = diag(1/w', 1/h')·R(−θ')·M ; t' = diag(1/w', 1/h')·R(−θ')·(image of the lifted centre − c')
  const rm = { a: cos * m.a + sin * m.b, b: -sin * m.a + cos * m.b, c: cos * m.c + sin * m.d, d: -sin * m.c + cos * m.d };
  const origin = applyAffine2D(m, boxCentre(lifted));
  const offset = toFrame({ x: origin.x - centre.x, y: origin.y - centre.y });
  return {
    x: centre.x - width / 2, y: centre.y - height / 2, width, height, rotation,
    basis: { a: rm.a / width, b: rm.b / height, c: rm.c / width, d: rm.d / height, tx: offset.x / width, ty: offset.y / height },
  };
}

/**
 * A frame that lies on `corners` (clockwise from the content's top left) while the content, lifted from
 * `lifted`, stays where it is. A slanted picture gets the upright frame.
 */
export function frameOnCorners(lifted: TransformBox, corners: readonly Point[]): TransformBox {
  const [p, q, , s] = corners;
  const width = Math.hypot(q.x - p.x, q.y - p.y), height = Math.hypot(s.x - p.x, s.y - p.y);
  const dot = (q.x - p.x) * (s.x - p.x) + (q.y - p.y) * (s.y - p.y);
  if (width < 1e-6 || height < 1e-6 || Math.abs(dot) > 1e-4 * width * height) return lifted;
  const rotation = Math.atan2(q.y - p.y, q.x - p.x);
  if (Math.abs(rotation) < 1e-6) return lifted;
  const cos = Math.cos(rotation), sin = Math.sin(rotation);
  const centre = { x: (q.x + s.x) / 2, y: (q.y + s.y) / 2 };
  const from = boxCentre(lifted);
  const dx = from.x - centre.x, dy = from.y - centre.y;
  return {
    x: centre.x - width / 2, y: centre.y - height / 2, width, height, rotation,
    basis: { a: cos / width, b: -sin / height, c: sin / width, d: cos / height, tx: (dx * cos + dy * sin) / width, ty: (dy * cos - dx * sin) / height },
  };
}

/**
 * CSS matrix (transform-origin 0 0) that places the lifted preview image (its natural size is the
 * lifted size) inside the frame element drawn by projectTransformBox.
 */
export function previewImageMatrix(lifted: TransformBox, box: TransformBox, zoom: number): string {
  const L = boxBasis(lifted, box);
  const W = Math.abs(box.width) * zoom;
  const H = Math.abs(box.height) * zoom;
  const hw = lifted.width / 2;
  const hh = lifted.height / 2;
  const e = W * (L.tx - L.a * hw - L.c * hh) + W / 2;
  const f = H * (L.ty - L.b * hw - L.d * hh) + H / 2;
  return `matrix(${W * L.a}, ${H * L.b}, ${W * L.c}, ${H * L.d}, ${e}, ${f})`;
}

export function getBoxPivotCanvasPoint(box: TransformBox): Point {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const ox = ((box.pivotX ?? 0.5) - 0.5) * box.width;
  const oy = ((box.pivotY ?? 0.5) - 0.5) * box.height;
  const cos = Math.cos(box.rotation);
  const sin = Math.sin(box.rotation);
  return { x: cx + ox * cos - oy * sin, y: cy + ox * sin + oy * cos };
}

export function projectTransformBox(box: TransformBox, zoom: number, project: (x: number, y: number) => Point) {
  const centerX = box.x + box.width / 2;
  const centerY = box.y + box.height / 2;
  const center = project(centerX, centerY);
  const cos = Math.cos(box.rotation);
  const sin = Math.sin(box.rotation);
  const axisX = project(centerX + cos * Math.sign(box.width), centerY + sin * Math.sign(box.width));
  const axisY = project(centerX - sin * Math.sign(box.height), centerY + cos * Math.sign(box.height));
  const width = Math.abs(box.width) * zoom;
  const height = Math.abs(box.height) * zoom;

  return {
    left: center.x - width / 2,
    top: center.y - height / 2,
    width,
    height,
    matrix: [
      (axisX.x - center.x) / zoom,
      (axisX.y - center.y) / zoom,
      (axisY.x - center.x) / zoom,
      (axisY.y - center.y) / zoom,
    ],
  };
}

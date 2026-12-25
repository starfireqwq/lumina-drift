/**
 * 停筆變形 editing after the pen lifts: the shape's nodes, its frame (an oriented bounding box with
 * scale and rotate handles) and how dragging either changes the shape. Pure geometry, canvas units.
 */
import {
  applyAffine, arcMidpoint, arcThroughPoints, buildArrowPoints, buildHeartCorners, buildStarCorners,
  heartAxes, quickShapeOutline, rectangleCorners, supportsCornerRoundness, supportsHeartFullness, transformQuickShape,
  type Affine, type Point, type QuickShapeCandidate,
} from './quickShape';

export type QuickShapeNodeRole = 'end' | 'corner' | 'edge' | 'axis' | 'mid' | 'node' | 'center';

export interface QuickShapeNode {
  id: string;
  point: Point;
  role: QuickShapeNodeRole;
}

const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y });
const mul = (a: Point, k: number): Point => ({ x: a.x * k, y: a.y * k });
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y;
const len = (a: Point) => Math.hypot(a.x, a.y);
const rot = (p: Point, angle: number): Point => ({
  x: p.x * Math.cos(angle) - p.y * Math.sin(angle), y: p.x * Math.sin(angle) + p.y * Math.cos(angle),
});
const mean = (pts: readonly Point[]): Point => mul(pts.reduce(add, { x: 0, y: 0 }), 1 / Math.max(1, pts.length));
const finite = (p: Point) => Number.isFinite(p.x) && Number.isFinite(p.y);
const MIN = 2;

/** Kinds whose proportions stay locked when the frame is scaled (a circle stays round) */
export const isAspectLockedKind = (kind: QuickShapeCandidate['kind']) => kind === 'circle' || kind === 'square';

export function quickShapeCenter(shape: QuickShapeCandidate): Point {
  if ('center' in shape) return shape.center;
  if (shape.kind === 'line' || shape.kind === 'arrow') return mul(add(shape.start, shape.end), 0.5);
  return mean(shape.kind === 'curve' || shape.kind === 'polyline' ? shape.points : shape.corners);
}

function axisPoints(center: Point, rx: number, ry: number, rotation: number): Point[] {
  return [
    add(center, rot({ x: rx, y: 0 }, rotation)), add(center, rot({ x: 0, y: ry }, rotation)),
    add(center, rot({ x: -rx, y: 0 }, rotation)), add(center, rot({ x: 0, y: -ry }, rotation)),
  ];
}

/** The draggable nodes of a shape (the frame handles are separate) */
export function quickShapeNodes(shape: QuickShapeCandidate): QuickShapeNode[] {
  const nodes: QuickShapeNode[] = [];
  switch (shape.kind) {
    case 'line':
    case 'arrow':
      nodes.push({ id: 'p0', point: shape.start, role: 'end' }, { id: 'p1', point: shape.end, role: 'end' });
      break;
    case 'arc':
      nodes.push(
        { id: 'p0', point: shape.start, role: 'end' }, { id: 'mid', point: arcMidpoint(shape), role: 'mid' },
        { id: 'p1', point: shape.end, role: 'end' },
      );
      break;
    case 'curve':
    case 'polyline':
      shape.points.forEach((point, i) => nodes.push({
        id: `n${i}`, point, role: i === 0 || i === shape.points.length - 1 ? 'end' : 'node',
      }));
      break;
    case 'circle':
      axisPoints(shape.center, shape.radius, shape.radius, shape.rotation).forEach((point, i) => nodes.push({ id: `a${i}`, point, role: 'axis' }));
      break;
    case 'ellipse':
      axisPoints(shape.center, shape.rx, shape.ry, shape.rotation).forEach((point, i) => nodes.push({ id: `a${i}`, point, role: 'axis' }));
      break;
    case 'star':
      nodes.push(
        { id: 'outer', point: shape.corners[0], role: 'axis' },
        { id: 'inner', point: shape.corners[1], role: 'mid' },
      );
      break;
    case 'heart': {
      const axes = heartAxes(shape);
      [
        add(shape.center, axes.x),
        add(shape.center, axes.y),
        sub(shape.center, axes.x),
        sub(shape.center, axes.y),
      ].forEach((point, i) => nodes.push({ id: `a${i}`, point, role: 'axis' }));
      break;
    }
    case 'rectangle':
    case 'square':
      shape.corners.forEach((point, i) => nodes.push({ id: `n${i}`, point, role: 'corner' }));
      shape.corners.forEach((point, i) => nodes.push({
        id: `e${i}`, point: mul(add(point, shape.corners[(i + 1) % 4]), 0.5), role: 'edge',
      }));
      break;
    default:
      shape.corners.forEach((point, i) => nodes.push({ id: `n${i}`, point, role: 'corner' }));
  }
  nodes.push({ id: 'center', point: quickShapeCenter(shape), role: 'center' });
  return nodes;
}

export function translateQuickShape(shape: QuickShapeCandidate, delta: Point): QuickShapeCandidate {
  return transformQuickShape(shape, { a: 1, b: 0, c: 0, d: 1, e: delta.x, f: delta.y });
}

export interface NodeDragOptions {
  /** Ellipse / circle: the centre stays put and the dragged axis grows both ways (double-click the centre) */
  centerAnchor?: boolean;
}

/**
 * The shape after dragging one node to `point`. `shape` is the shape when the drag started, so a
 * drag is always computed from the same base (no drift).
 */
export function dragQuickShapeNode(
  shape: QuickShapeCandidate, nodeId: string, point: Point, options: NodeDragOptions = {},
): QuickShapeCandidate {
  if (!finite(point)) return shape;
  if (nodeId === 'center') return translateQuickShape(shape, sub(point, quickShapeCenter(shape)));
  switch (shape.kind) {
    case 'line': {
      const start = nodeId === 'p0' ? point : shape.start;
      const end = nodeId === 'p1' ? point : shape.end;
      return { ...shape, start, end, length: len(sub(end, start)) };
    }
    case 'arrow': {
      const start = nodeId === 'p0' ? point : shape.start;
      const end = nodeId === 'p1' ? point : shape.end;
      const shaft = Math.max(MIN, len(sub(end, start)));
      const headLength = Math.max(4, Math.min(shaft * 0.45, shape.headLength));
      const headWidth = Math.max(3, Math.min(shaft * 0.4, shape.headWidth));
      return { ...shape, start, end, headLength, headWidth, points: buildArrowPoints(start, end, headLength, headWidth) };
    }
    case 'star': {
      const dist = Math.max(MIN, len(sub(point, shape.center)));
      if (nodeId === 'outer') {
        const rotation = Math.atan2(point.y - shape.center.y, point.x - shape.center.x);
        const outerRadius = dist;
        const innerRadius = Math.min(outerRadius * 0.85, shape.innerRadius);
        return { ...shape, outerRadius, innerRadius, rotation, corners: buildStarCorners(shape.center, outerRadius, innerRadius, rotation, shape.pointsCount) };
      }
      if (nodeId === 'inner') {
        const innerRadius = Math.max(MIN, Math.min(shape.outerRadius * 0.88, dist));
        return { ...shape, innerRadius, corners: buildStarCorners(shape.center, shape.outerRadius, innerRadius, shape.rotation, shape.pointsCount) };
      }
      return shape;
    }
    case 'heart': {
      const index = Number(nodeId.slice(1));
      if (!nodeId.startsWith('a') || !(index >= 0 && index < 4)) return shape;
      const axes = heartAxes(shape);
      const isX = index % 2 === 0;
      const vec = isX ? axes.x : axes.y;
      const oldLen = Math.max(1e-6, len(vec));
      const axisDir = { x: vec.x / oldLen, y: vec.y / oldLen };
      const nextLen = Math.max(MIN, Math.abs(dot(sub(point, shape.center), axisDir)));
      const rx = isX ? nextLen : shape.rx;
      const ry = isX ? shape.ry : nextLen;
      const hasCustomAxes = Boolean(shape.axisX && shape.axisY);
      const axisX = hasCustomAxes ? (isX ? mul(axisDir, nextLen) : axes.x) : undefined;
      const axisY = hasCustomAxes ? (isX ? axes.y : mul(axisDir, nextLen)) : undefined;
      const corners = buildHeartCorners(shape.center, rx, ry, shape.rotation, 96, {
        bottomFullness: shape.bottomFullness,
        cornerRoundness: shape.cornerRoundness,
        axisX,
        axisY,
      });
      const updated: Extract<QuickShapeCandidate, { kind: 'heart' }> = { ...shape, rx, ry, corners };
      if (axisX && axisY) {
        updated.axisX = axisX;
        updated.axisY = axisY;
      } else {
        delete updated.axisX;
        delete updated.axisY;
      }
      return updated;
    }
    case 'arc': {
      const start = nodeId === 'p0' ? point : shape.start;
      const end = nodeId === 'p1' ? point : shape.end;
      const mid = nodeId === 'mid' ? point : arcMidpoint(shape);
      const arc = arcThroughPoints(start, mid, end);
      return arc ? { ...arc, score: shape.score } : shape;
    }
    case 'curve':
    case 'polyline':
    case 'polygon':
    case 'triangle':
    case 'quadrilateral': {
      const index = Number(nodeId.slice(1));
      const list = shape.kind === 'curve' || shape.kind === 'polyline' ? shape.points : shape.corners;
      if (!nodeId.startsWith('n') || !(index >= 0 && index < list.length)) return shape;
      const next = list.map((p, i) => i === index ? point : p);
      return shape.kind === 'curve' || shape.kind === 'polyline'
        ? { ...shape, points: next } : { ...shape, corners: next } as QuickShapeCandidate;
    }
    case 'circle':
    case 'ellipse': {
      const index = Number(nodeId.slice(1));
      if (!nodeId.startsWith('a') || !(index >= 0 && index < 4)) return shape;
      const rx = shape.kind === 'circle' ? shape.radius : shape.rx;
      const ry = shape.kind === 'circle' ? shape.radius : shape.ry;
      const axis = rot(index % 2 === 0 ? { x: 1, y: 0 } : { x: 0, y: 1 }, shape.rotation);
      const sign = index < 2 ? 1 : -1;
      const semi = index % 2 === 0 ? rx : ry;
      if (options.centerAnchor) {
        const next = Math.max(MIN, Math.abs(dot(sub(point, shape.center), axis)));
        if (shape.kind === 'circle') return { ...shape, radius: next };
        return index % 2 === 0 ? { ...shape, rx: next } : { ...shape, ry: next };
      }
      // The opposite end of this axis stays put
      const opposite = add(shape.center, mul(axis, -sign * semi));
      const along = dot(sub(point, opposite), axis) * sign;
      const extent = Math.max(2 * MIN, along);
      const center = add(opposite, mul(axis, sign * extent / 2));
      if (shape.kind === 'circle') return { ...shape, center, radius: extent / 2 };
      return index % 2 === 0 ? { ...shape, center, rx: extent / 2 } : { ...shape, center, ry: extent / 2 };
    }
    case 'rectangle':
    case 'square': {
      const corner = nodeId.startsWith('n');
      const index = Number(nodeId.slice(1));
      if (!(index >= 0 && index < 4) || (!corner && !nodeId.startsWith('e'))) return shape;
      // Work in the rectangle's own frame: the opposite corner (or edge) stays put
      const local = (p: Point) => rot(sub(p, shape.center), -shape.rotation);
      const hw = shape.width / 2; const hh = shape.height / 2;
      const signs = [{ x: -1, y: -1 }, { x: 1, y: -1 }, { x: 1, y: 1 }, { x: -1, y: 1 }];
      const p = local(point);
      let minX = -hw; let maxX = hw; let minY = -hh; let maxY = hh;
      if (corner) {
        const s = signs[index];
        if (s.x > 0) maxX = Math.max(minX + MIN, p.x); else minX = Math.min(maxX - MIN, p.x);
        if (s.y > 0) maxY = Math.max(minY + MIN, p.y); else minY = Math.min(maxY - MIN, p.y);
      } else {
        // Edge i runs from corner i to corner i+1: 0 top, 1 right, 2 bottom, 3 left
        if (index === 0) minY = Math.min(maxY - MIN, p.y);
        if (index === 1) maxX = Math.max(minX + MIN, p.x);
        if (index === 2) maxY = Math.max(minY + MIN, p.y);
        if (index === 3) minX = Math.min(maxX - MIN, p.x);
      }
      let width = maxX - minX;
      let height = maxY - minY;
      if (shape.kind === 'square') {
        // Keep it square, anchored at the fixed corner / edge
        const side = corner ? Math.max(width, height) : (index % 2 === 0 ? height : width);
        if (corner) {
          const s = signs[index];
          if (s.x > 0) maxX = minX + side; else minX = maxX - side;
          if (s.y > 0) maxY = minY + side; else minY = maxY - side;
        } else if (index % 2 === 0) {
          const cx = (minX + maxX) / 2; minX = cx - side / 2; maxX = cx + side / 2;
        } else {
          const cy = (minY + maxY) / 2; minY = cy - side / 2; maxY = cy + side / 2;
        }
        width = side; height = side;
      }
      const center = add(shape.center, rot({ x: (minX + maxX) / 2, y: (minY + maxY) / 2 }, shape.rotation));
      return { ...shape, center, width, height, corners: rectangleCorners(center, width, height, shape.rotation) };
    }
  }
}

/* ---------- The frame: an oriented box around the shape ---------- */

export interface QuickShapeFrame {
  center: Point;
  width: number;
  height: number;
  /** Radians; the frame's x axis */
  rotation: number;
}

/** The box around the shape with its axes at `rotation` */
export function quickShapeFrame(shape: QuickShapeCandidate, rotation: number): QuickShapeFrame {
  const outline = quickShapeOutline(shape);
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const p of outline) {
    const r = rot(p, -rotation);
    minX = Math.min(minX, r.x); maxX = Math.max(maxX, r.x);
    minY = Math.min(minY, r.y); maxY = Math.max(maxY, r.y);
  }
  if (!Number.isFinite(minX)) return { center: quickShapeCenter(shape), width: 0, height: 0, rotation };
  return {
    center: rot({ x: (minX + maxX) / 2, y: (minY + maxY) / 2 }, rotation),
    width: maxX - minX, height: maxY - minY, rotation,
  };
}

/** The frame's natural rotation for a shape: along a rectangle, ellipse or heart, upright otherwise */
export function defaultFrameRotation(shape: QuickShapeCandidate): number {
  return shape.kind === 'rectangle' || shape.kind === 'square' || shape.kind === 'ellipse' || shape.kind === 'heart'
    ? shape.rotation
    : 0;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));

export function setQuickShapeCornerRoundness(
  shape: QuickShapeCandidate, roundness: number,
): QuickShapeCandidate {
  if (!supportsCornerRoundness(shape.kind)) return shape;
  const cornerRoundness = clamp01(roundness);
  if (shape.kind === 'heart') {
    const corners = buildHeartCorners(shape.center, shape.rx, shape.ry, shape.rotation, 96, {
      bottomFullness: shape.bottomFullness,
      cornerRoundness,
      axisX: shape.axisX,
      axisY: shape.axisY,
    });
    return { ...shape, cornerRoundness, corners };
  }
  return { ...shape, cornerRoundness } as QuickShapeCandidate;
}

export function setQuickShapeHeartFullness(
  shape: QuickShapeCandidate, fullness: number,
): QuickShapeCandidate {
  if (!supportsHeartFullness(shape.kind) || shape.kind !== 'heart') return shape;
  const bottomFullness = clamp01(fullness);
  const corners = buildHeartCorners(shape.center, shape.rx, shape.ry, shape.rotation, 96, {
    bottomFullness,
    cornerRoundness: shape.cornerRoundness,
    axisX: shape.axisX,
    axisY: shape.axisY,
  });
  return { ...shape, bottomFullness, corners };
}

export type FrameHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'rotate' | 'move';

const HANDLE_SIGNS: Record<Exclude<FrameHandle, 'rotate' | 'move'>, { x: number; y: number }> = {
  nw: { x: -1, y: -1 }, n: { x: 0, y: -1 }, ne: { x: 1, y: -1 }, e: { x: 1, y: 0 },
  se: { x: 1, y: 1 }, s: { x: 0, y: 1 }, sw: { x: -1, y: 1 }, w: { x: -1, y: 0 },
};

export function frameHandlePoint(frame: QuickShapeFrame, handle: Exclude<FrameHandle, 'move'>, rotateOffset = 0): Point {
  if (handle === 'rotate') {
    return add(frame.center, rot({ x: 0, y: -frame.height / 2 - rotateOffset }, frame.rotation));
  }
  const s = HANDLE_SIGNS[handle];
  return add(frame.center, rot({ x: s.x * frame.width / 2, y: s.y * frame.height / 2 }, frame.rotation));
}

export function frameCorners(frame: QuickShapeFrame): [Point, Point, Point, Point] {
  return [frameHandlePoint(frame, 'nw'), frameHandlePoint(frame, 'ne'), frameHandlePoint(frame, 'se'), frameHandlePoint(frame, 'sw')];
}

/** Scale by (sx, sy) along the frame's axes, about `anchor` */
function frameScale(frame: QuickShapeFrame, anchor: Point, sx: number, sy: number): Affine {
  const c = Math.cos(frame.rotation); const s = Math.sin(frame.rotation);
  // R·diag(sx, sy)·Rᵀ
  const a = c * c * sx + s * s * sy;
  const b = c * s * (sx - sy);
  const d = s * s * sx + c * c * sy;
  return { a, b, c: b, d, e: anchor.x - a * anchor.x - b * anchor.y, f: anchor.y - b * anchor.x - d * anchor.y };
}

function rotationAbout(center: Point, angle: number): Affine {
  const c = Math.cos(angle); const s = Math.sin(angle);
  return { a: c, b: s, c: -s, d: c, e: center.x - c * center.x + s * center.y, f: center.y - s * center.x - c * center.y };
}

export interface FrameDragOptions {
  /** Keep proportions (Shift, or always for circles and squares) */
  keepAspect?: boolean;
  /** Scale about the centre instead of the opposite handle (Alt) */
  fromCenter?: boolean;
  /** Rotate handle: turn the frame only, the shape stays (Alt) */
  frameOnly?: boolean;
  /** Rotate handle: snap to 15° steps (Shift) */
  snapAngle?: boolean;
}

export interface FrameDragResult {
  shape: QuickShapeCandidate;
  frameRotation: number;
}

/**
 * Dragging a frame handle from `start` to `point`. `shape` / `frameRotation` are the state when the
 * drag began. Scaling is along the frame's axes, so after the frame alone has been turned, scaling
 * stretches the shape along that new direction (a slanted stretch, like turning a ruler first).
 */
export function dragQuickShapeFrame(
  shape: QuickShapeCandidate, frameRotation: number, handle: FrameHandle, start: Point, point: Point,
  options: FrameDragOptions = {},
): FrameDragResult {
  if (!finite(point) || !finite(start)) return { shape, frameRotation };
  const frame = quickShapeFrame(shape, frameRotation);
  if (handle === 'move') return { shape: translateQuickShape(shape, sub(point, start)), frameRotation };
  if (handle === 'rotate') {
    let turn = Math.atan2(point.y - frame.center.y, point.x - frame.center.x) -
      Math.atan2(start.y - frame.center.y, start.x - frame.center.x);
    if (options.snapAngle) {
      const step = Math.PI / 12;
      turn = Math.round((frameRotation + turn) / step) * step - frameRotation;
    }
    if (options.frameOnly) return { shape, frameRotation: frameRotation + turn };
    return { shape: transformQuickShape(shape, rotationAbout(frame.center, turn)), frameRotation: frameRotation + turn };
  }
  const sign = HANDLE_SIGNS[handle];
  const local = (p: Point) => rot(sub(p, frame.center), -frame.rotation);
  // Follow the handle by the pointer's movement, so grabbing it slightly off-centre does not jump
  const p = local(add(frameHandlePoint(frame, handle), sub(point, start)));
  const hw = frame.width / 2; const hh = frame.height / 2;
  const anchorLocal = options.fromCenter ? { x: 0, y: 0 } : { x: -sign.x * hw, y: -sign.y * hh };
  const reachX = sign.x * hw - anchorLocal.x;
  const reachY = sign.y * hh - anchorLocal.y;
  let sx = sign.x && Math.abs(reachX) > 1e-9 ? (p.x - anchorLocal.x) / reachX : 1;
  let sy = sign.y && Math.abs(reachY) > 1e-9 ? (p.y - anchorLocal.y) / reachY : 1;
  // A degenerate (flat) side cannot be scaled; leave it as is
  if (!(frame.width > 1e-6)) sx = 1;
  if (!(frame.height > 1e-6)) sy = 1;
  const minScaleX = frame.width > 0 ? MIN / frame.width : 1;
  const minScaleY = frame.height > 0 ? MIN / frame.height : 1;
  if (options.keepAspect || isAspectLockedKind(shape.kind)) {
    const k = sign.x && sign.y ? Math.max(Math.abs(sx), Math.abs(sy)) : sign.x ? Math.abs(sx) : Math.abs(sy);
    sx = Math.max(minScaleX, k) * (sign.x && sx < 0 ? -1 : 1);
    sy = Math.max(minScaleY, k) * (sign.y && sy < 0 ? -1 : 1);
  } else {
    sx = Math.sign(sx || 1) * Math.max(minScaleX, Math.abs(sx));
    sy = Math.sign(sy || 1) * Math.max(minScaleY, Math.abs(sy));
  }
  const anchor = add(frame.center, rot(anchorLocal, frame.rotation));
  return { shape: transformQuickShape(shape, frameScale(frame, anchor, sx, sy)), frameRotation };
}

export { applyAffine };

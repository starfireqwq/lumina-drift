import type { TextShapeBoxMeta, TextShapeKind } from '../types/models';

export const TEXT_SHAPE_KINDS: readonly TextShapeKind[] = ['rect', 'ellipse', 'speech', 'thought', 'spiky'] as const;

export const DEFAULT_TEXT_SHAPE_BOX: Readonly<TextShapeBoxMeta> = Object.freeze({
  shape: 'speech',
  padding: 20,
  showOutline: true,
  fillColor: '#ffffff',
  fillOpacity: 0.94,
  strokeColor: '#111827',
  strokeWidth: 2.5,
});

export interface ShapeChordSpan {
  /** Start offset along the flow axis (x for horizontal, y for vertical) in local box coords */
  start: number;
  /** Room along the flow axis that stays inside the shape for the whole band; 0 when there is none */
  span: number;
  /** Center offset along the flow axis */
  center: number;
}

/** The padding actually used: it never eats more than 42% of the shorter side */
export const shapeTextPadding = (width: number, height: number, padding: number): number =>
  Math.max(0, Math.min(Math.min(width, height) * 0.42, padding));

/**
 * The room for a line of text lying in the band `[crossPos, crossPos + bandThickness]`, measured on the outline that
 * is really drawn (moved in by the padding): the stretch around the middle that is inside for the whole band.
 */
export function shapeSafeChordAt(
  shape: TextShapeKind,
  width: number,
  height: number,
  padding: number,
  crossPos: number,
  bandThickness: number,
  vertical: boolean,
): ShapeChordSpan {
  const flowTotal = vertical ? height : width;
  const center = flowTotal * 0.5;
  const pad = shapeTextPadding(width, height, padding);
  const none = { start: center, span: 0, center };
  const low = crossPos;
  const high = crossPos + Math.max(0.01, bandThickness);
  if (shape === 'rect') {
    const crossTotal = vertical ? width : height;
    if (low < pad - 0.01 || high > crossTotal - pad + 0.01) return none;
    return { start: pad, span: flowTotal - pad * 2, center };
  }
  // The tail of a speech balloon is not for text
  const outline = buildTextShapeOutlinePoints(shape === 'speech' ? 'ellipse' : shape, width, height, pad);
  const cross = (p: ShapeOutlinePoint) => (vertical ? p.x : p.y);
  const flow = (p: ShapeOutlinePoint) => (vertical ? p.y : p.x);
  let start = -Infinity;
  let end = Infinity;
  // Every shape is seen whole from its middle, so the nearest edge on each side of it is the limit
  for (let i = 0; i < outline.length; i++) {
    const p = outline[i];
    const q = outline[(i + 1) % outline.length];
    const [p0, q0] = [cross(p), cross(q)];
    if (Math.max(p0, q0) < low || Math.min(p0, q0) > high) continue;
    const at = (y: number) => (p0 === q0 ? flow(p) : flow(p) + (flow(q) - flow(p)) * (y - p0) / (q0 - p0));
    const ends = p0 === q0 ? [flow(p), flow(q)]
      : [at(Math.max(low, Math.min(p0, q0))), at(Math.min(high, Math.max(p0, q0)))];
    if (Math.min(...ends) <= center && Math.max(...ends) >= center) return none;
    if (ends[0] < center) start = Math.max(start, ...ends);
    else end = Math.min(end, ...ends);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return none;
  // Lines are centred on the middle of the shape
  const half = Math.min(center - start, end - center);
  return { start: center - half, span: half * 2, center };
}

export interface ShapeOutlinePoint {
  x: number;
  y: number;
}

/**
 * Generates deterministic closed polygon outline points for rendering and interactive SVG preview
 * of a Text-in-Shape container in local box coordinates `(0..width, 0..height)`.
 */
export function buildTextShapeOutlinePoints(
  shape: TextShapeKind,
  width: number,
  height: number,
  inset = 0,
): ShapeOutlinePoint[] {
  const w = Math.max(12, width - inset * 2);
  const h = Math.max(12, height - inset * 2);
  const ox = inset;
  const oy = inset;
  const cx = ox + w * 0.5;
  const cy = oy + h * 0.5;
  const rx = w * 0.5;
  const ry = h * 0.5;

  if (shape === 'rect') {
    const r = Math.min(18, w * 0.18, h * 0.18);
    const pts: ShapeOutlinePoint[] = [];
    const corners = [
      { cx: ox + w - r, cy: oy + r, a0: -Math.PI / 2, a1: 0 },
      { cx: ox + w - r, cy: oy + h - r, a0: 0, a1: Math.PI / 2 },
      { cx: ox + r, cy: oy + h - r, a0: Math.PI / 2, a1: Math.PI },
      { cx: ox + r, cy: oy + r, a0: Math.PI, a1: Math.PI * 1.5 },
    ];
    for (const corner of corners) {
      for (let i = 0; i <= 5; i++) {
        const a = corner.a0 + ((corner.a1 - corner.a0) * i) / 5;
        pts.push({ x: corner.cx + Math.cos(a) * r, y: corner.cy + Math.sin(a) * r });
      }
    }
    return pts;
  }

  if (shape === 'ellipse') {
    const pts: ShapeOutlinePoint[] = [];
    const steps = 64;
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      pts.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
    }
    return pts;
  }

  if (shape === 'speech') {
    // Classic comic oval speech balloon with a subtle bottom-left pointer tail integrated on the contour
    const pts: ShapeOutlinePoint[] = [];
    const steps = 64;
    const tailStart = 112 * (Math.PI / 180);
    const tailMid = 122 * (Math.PI / 180);
    const tailEnd = 132 * (Math.PI / 180);
    let tailInserted = false;
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      if (a >= tailStart && a <= tailEnd) {
        if (!tailInserted) {
          pts.push({ x: cx + Math.cos(tailStart) * rx, y: cy + Math.sin(tailStart) * ry });
          pts.push({
            x: cx + Math.cos(tailMid) * rx * 1.18,
            y: cy + Math.sin(tailMid) * ry * 1.22,
          });
          pts.push({ x: cx + Math.cos(tailEnd) * rx, y: cy + Math.sin(tailEnd) * ry });
          tailInserted = true;
        }
        continue;
      }
      pts.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
    }
    return pts;
  }

  if (shape === 'thought') {
    // Scalloped cloud bubble contour
    const lobes = 12;
    const samplesPerLobe = 8;
    const total = lobes * samplesPerLobe;
    const pts: ShapeOutlinePoint[] = [];
    for (let i = 0; i < total; i++) {
      const a = (i / total) * Math.PI * 2;
      const bump = Math.abs(Math.sin((a * lobes) / 2));
      const scale = 0.86 + 0.14 * Math.pow(bump, 0.72);
      pts.push({
        x: cx + Math.cos(a) * rx * scale,
        y: cy + Math.sin(a) * ry * scale,
      });
    }
    return pts;
  }

  // 'spiky': dramatic shout balloon with alternating peaks and inner valleys
  const spikes = 16;
  const pts: ShapeOutlinePoint[] = [];
  for (let i = 0; i < spikes * 2; i++) {
    const a = (i / (spikes * 2)) * Math.PI * 2;
    const isPeak = i % 2 === 0;
    const jitter = isPeak ? (i % 4 === 0 ? 1.0 : 0.94) : 0.73;
    pts.push({
      x: cx + Math.cos(a) * rx * jitter,
      y: cy + Math.sin(a) * ry * jitter,
    });
  }
  return pts;
}

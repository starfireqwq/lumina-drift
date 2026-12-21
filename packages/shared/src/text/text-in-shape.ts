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
  /** Usable flow-axis length inside the shape at this cross-axis slice */
  span: number;
  /** Center offset along the flow axis */
  center: number;
}

export interface ShapeInnerRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Returns the usable half-span fraction in [0, 1] at normalized cross-axis coordinate `u` in [-1, 1]
 * relative to the shape's center.
 */
export function shapeHalfSpanFraction(shape: TextShapeKind, normalizedCross: number): number {
  const u = Math.max(-1, Math.min(1, normalizedCross));
  if (shape === 'rect') return 1;
  const ellipseChord = Math.sqrt(Math.max(0, 1 - u * u));
  if (shape === 'ellipse' || shape === 'speech') {
    return ellipseChord;
  }
  if (shape === 'thought') {
    // Cloud lobes indent slightly inward relative to the outer bounding ellipse
    return ellipseChord * 0.86;
  }
  // 'spiky': jagged inner valley envelope sits inside ~72% of the outer bounding ellipse
  return ellipseChord * 0.72;
}

/**
 * Computes the conservative usable inner bounding box along the cross axis after padding and shape envelope.
 */
export function computeShapeInnerRect(
  shape: TextShapeKind,
  width: number,
  height: number,
  padding: number,
): ShapeInnerRect {
  const safeW = Math.max(24, width);
  const safeH = Math.max(24, height);
  const pad = Math.max(0, Math.min(Math.min(safeW, safeH) * 0.42, padding));
  const envelopeScale = shape === 'spiky' ? 0.78 : shape === 'thought' ? 0.88 : shape === 'rect' ? 1 : 0.96;
  const innerW = Math.max(16, (safeW - pad * 2) * envelopeScale);
  const innerH = Math.max(16, (safeH - pad * 2) * envelopeScale);
  return {
    x: (safeW - innerW) * 0.5,
    y: (safeH - innerH) * 0.5,
    width: innerW,
    height: innerH,
  };
}

/**
 * Computes the safe usable flow-axis span (`start`, `span`, `center`) for a text line/column
 * occupying `[crossPos, crossPos + bandThickness]` inside a shape of `(width, height)` with inner `padding`.
 *
 * Samples top, middle, and bottom of the line band and takes the narrowest chord so glyph corners
 * remain cleanly inside curved or scalloped contours.
 */
export function shapeSafeChordAt(
  shape: TextShapeKind,
  width: number,
  height: number,
  padding: number,
  crossPos: number,
  bandThickness: number,
  vertical: boolean,
  minSpan = 24,
): ShapeChordSpan {
  const safeW = Math.max(24, width);
  const safeH = Math.max(24, height);
  const flowTotal = vertical ? safeH : safeW;
  const crossTotal = vertical ? safeW : safeH;
  const maxPad = Math.min(safeW, safeH) * 0.42;
  const pad = Math.max(0, Math.min(maxPad, padding));

  const flowRadius = Math.max(8, flowTotal * 0.5 - pad);
  const crossRadius = Math.max(8, crossTotal * 0.5 - pad);
  const crossCenter = crossTotal * 0.5;
  const flowCenter = flowTotal * 0.5;

  if (shape === 'rect') {
    const span = Math.max(minSpan, flowRadius * 2);
    return {
      start: flowCenter - span * 0.5,
      span,
      center: flowCenter,
    };
  }

  const band = Math.max(1, bandThickness);
  const samples = [
    crossPos + band * 0.15,
    crossPos + band * 0.5,
    crossPos + band * 0.85,
  ];
  let minFrac = 1;
  for (const s of samples) {
    const u = (s - crossCenter) / crossRadius;
    if (Math.abs(u) >= 0.995) {
      minFrac = Math.min(minFrac, 0.22);
    } else {
      minFrac = Math.min(minFrac, shapeHalfSpanFraction(shape, u));
    }
  }
  const clampedMin = Math.min(flowRadius * 2, Math.max(16, minSpan));
  const span = Math.max(clampedMin, Math.min(flowRadius * 2, flowRadius * 2 * minFrac));
  return {
    start: flowCenter - span * 0.5,
    span,
    center: flowCenter,
  };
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

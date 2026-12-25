import {
  renderVectorStrokeToCanvas,
  traceAnchorLoopOnCanvas,
  type VectorBrushSnapshot,
  type VectorStroke,
} from '@atelier/shared';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashCoord(x: number, y: number, seed: number): number {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.padEnd(6, '0').slice(0, 6);
  const n = parseInt(full, 16);
  if (!Number.isFinite(n)) return [0, 0, 0];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export interface DeterministicDab {
  x: number;
  y: number;
  width: number;
  angle: number;
  opacity: number;
}

/**
 * Resamples a vector stroke at fixed arc-length spacing and produces a deterministic dab sequence
 * from `stroke.brush.seed`. Calling twice on the same stroke always yields identical dabs.
 */
export function buildDeterministicVectorDabs(stroke: VectorStroke): DeterministicDab[] {
  const brush = stroke.brush;
  if (!brush || stroke.anchors.length === 0) return [];
  const snap: VectorBrushSnapshot = brush.snapshot ?? {};
  const spacingRatio = Math.max(0.05, Math.min(1.5, snap.spacing ?? 0.14));
  const scatter = Math.max(0, Math.min(3, snap.scatter ?? 0));
  const scatterBoth = Boolean(snap.scatterBoth);
  const sizeJitter = Math.max(0, Math.min(1, snap.sizeJitter ?? 0));
  const opacityJitter = Math.max(0, Math.min(1, snap.opacityJitter ?? 0));
  const angleJitter = Math.max(0, Math.min(1, snap.angleJitter ?? 0));
  const baseAngle = ((snap.angle ?? 0) * Math.PI) / 180;
  const angleMode = snap.angleMode ?? 'direction';
  const dabCount = Math.max(1, Math.min(8, Math.round(snap.dabCount ?? 1)));
  const rand = mulberry32(brush.seed);

  const sampled: Array<{ x: number; y: number; width: number }> = [];
  const { anchors } = stroke;
  const segCount = stroke.closed && anchors.length > 2 ? anchors.length : anchors.length - 1;
  if (anchors.length === 1) {
    const a = anchors[0];
    sampled.push({ x: a.x, y: a.y, width: Math.max(0.5, a.width || stroke.baseWidth || 2) });
  } else {
    for (let i = 0; i < segCount; i++) {
      const a0 = anchors[i];
      const a1 = anchors[(i + 1) % anchors.length];
      const cp1x = a0.cp2x ?? a0.x;
      const cp1y = a0.cp2y ?? a0.y;
      const cp2x = a1.cp1x ?? a1.x;
      const cp2y = a1.cp1y ?? a1.y;
      const approxLen = Math.hypot(cp1x - a0.x, cp1y - a0.y) + Math.hypot(cp2x - cp1x, cp2y - cp1y) + Math.hypot(a1.x - cp2x, a1.y - cp2y);
      const steps = Math.max(4, Math.min(256, Math.ceil(approxLen / 2.5)));
      const w0 = Math.max(0.5, a0.width || stroke.baseWidth || 2);
      const w1 = Math.max(0.5, a1.width || stroke.baseWidth || 2);
      for (let s = i === 0 ? 0 : 1; s <= steps; s++) {
        const t = s / steps;
        const mt = 1 - t;
        const x = mt * mt * mt * a0.x + 3 * mt * mt * t * cp1x + 3 * mt * t * t * cp2x + t * t * t * a1.x;
        const y = mt * mt * mt * a0.y + 3 * mt * mt * t * cp1y + 3 * mt * t * t * cp2y + t * t * t * a1.y;
        const width = w0 + (w1 - w0) * t;
        sampled.push({ x, y, width });
      }
    }
  }
  if (sampled.length === 0) return [];
  if (sampled.length === 1) {
    const p = sampled[0];
    return [{
      x: p.x,
      y: p.y,
      width: Math.max(0.5, p.width),
      angle: baseAngle,
      opacity: Math.max(0.05, Math.min(1, stroke.opacity * (snap.flow ?? 1))),
    }];
  }

  const dabs: DeterministicDab[] = [];
  let carry = 0;
  const emitAt = (x: number, y: number, w: number, tangentAngle: number) => {
    const width = Math.max(0.5, w);
    const nx = -Math.sin(tangentAngle);
    const ny = Math.cos(tangentAngle);
    for (let k = 0; k < dabCount; k++) {
      const sideOff = scatter > 0 ? (rand() * 2 - 1) * scatter * width : 0;
      const alongOff = scatter > 0 && scatterBoth ? (rand() * 2 - 1) * scatter * width : 0;
      const sizeMul = sizeJitter > 0 ? 1 - rand() * sizeJitter : 1;
      const opMul = opacityJitter > 0 ? 1 - rand() * opacityJitter : 1;
      const angOff = angleJitter > 0 ? (rand() * 2 - 1) * angleJitter * Math.PI : 0;
      const angle = angleMode === 'fixed' ? baseAngle + angOff : tangentAngle + baseAngle + angOff;
      dabs.push({
        x: x + nx * sideOff + Math.cos(tangentAngle) * alongOff,
        y: y + ny * sideOff + Math.sin(tangentAngle) * alongOff,
        width: Math.max(0.5, width * sizeMul),
        angle,
        opacity: Math.max(0.02, Math.min(1, stroke.opacity * (snap.flow ?? 1) * opMul)),
      });
    }
  };

  emitAt(sampled[0].x, sampled[0].y, sampled[0].width, Math.atan2(sampled[1].y - sampled[0].y, sampled[1].x - sampled[0].x));
  for (let i = 1; i < sampled.length; i++) {
    const prev = sampled[i - 1];
    const curr = sampled[i];
    const dx = curr.x - prev.x;
    const dy = curr.y - prev.y;
    const segLen = Math.hypot(dx, dy);
    if (segLen < 1e-4) continue;
    const tangent = Math.atan2(dy, dx);
    let dist = carry;
    while (dist < segLen) {
      const t = dist / segLen;
      const w = Math.max(0.5, prev.width + (curr.width - prev.width) * t);
      const step = Math.max(0.75, w * spacingRatio);
      const px = prev.x + dx * t;
      const py = prev.y + dy * t;
      emitAt(px, py, w, tangent);
      dist += step;
    }
    carry = dist - segLen;
  }
  return dabs;
}

/**
 * Deterministic canvas-space grain multiplier (0..1) so tiles rendered independently have zero seams.
 */
function sampleCanvasGrain(x: number, y: number, scale: number, seed: number): number {
  const step = Math.max(1, 2.5 * scale);
  const gx = Math.floor(x / step);
  const gy = Math.floor(y / step);
  const fx = x / step - gx;
  const fy = y / step - gy;
  const v00 = hashCoord(gx, gy, seed);
  const v10 = hashCoord(gx + 1, gy, seed);
  const v01 = hashCoord(gx, gy + 1, seed);
  const v11 = hashCoord(gx + 1, gy + 1, seed);
  const a = v00 + (v10 - v00) * fx;
  const b = v01 + (v11 - v01) * fx;
  return a + (b - a) * fy;
}

/**
 * Renders a vector stroke bound to an advanced brush snapshot deterministically.
 * Falls back cleanly to `renderVectorStrokeToCanvas` when `stroke.brush` is absent.
 */
export function renderVectorBrushStrokeToCanvas(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  stroke: VectorStroke,
  area?: { x: number; y: number; w: number; h: number },
): void {
  if (!stroke.brush) {
    renderVectorStrokeToCanvas(ctx, stroke, area);
    return;
  }

  // Closed boolean fill (order 23) renders beneath the brushed perimeter
  if (stroke.closed && (stroke.fillColor || (stroke.holes && stroke.holes.length > 0))) {
    ctx.save();
    ctx.fillStyle = stroke.fillColor ?? stroke.color;
    ctx.globalAlpha = stroke.opacity;
    ctx.beginPath();
    traceAnchorLoopOnCanvas(ctx, stroke.anchors);
    if (stroke.holes) {
      for (const hole of stroke.holes) traceAnchorLoopOnCanvas(ctx, hole);
    }
    ctx.fill('evenodd');
    ctx.restore();
    if (stroke.fillColor && stroke.baseWidth <= 0.25) return;
  }

  const snap = stroke.brush.snapshot ?? {};
  const hardness = Math.max(0.05, Math.min(1, snap.hardness ?? 0.85));
  const roundness = Math.max(0.15, Math.min(1, snap.roundness ?? 1));
  const tipShape = snap.tipShape ?? 'round';
  const grainStrength = Math.max(0, Math.min(1, snap.grainStrength ?? 0));
  const grainScale = Math.max(0.25, Math.min(4, snap.grainScale ?? 1));
  const bristleCount = Math.max(2, Math.min(12, Math.round(snap.bristleCount ?? 6)));
  const edgeDarkening = Math.max(0, Math.min(1, snap.edgeDarkening ?? 0));
  const [cr, cg, cb] = parseHexRgb(stroke.color);
  const dabs = buildDeterministicVectorDabs(stroke);
  const bristleRand = mulberry32((stroke.brush.seed ^ 0x5bd1e995) >>> 0);
  const bristles = tipShape === 'bristle'
    ? Array.from({ length: bristleCount }, (_, idx) => ({
      offset: bristleCount > 1 ? (idx / (bristleCount - 1) - 0.5) * 0.92 : 0,
      scale: 0.18 + bristleRand() * 0.16,
      alpha: 0.45 + bristleRand() * 0.55,
    }))
    : null;

  ctx.save();
  for (let i = 0; i < dabs.length; i++) {
    const dab = dabs[i];
    const r = dab.width * 0.5;
    if (area) {
      const pad = r + 3;
      if (dab.x + pad < area.x || dab.x - pad > area.x + area.w || dab.y + pad < area.y || dab.y - pad > area.y + area.h) {
        continue;
      }
    }
    const grainMul = grainStrength > 0
      ? 1 - grainStrength * (1 - sampleCanvasGrain(dab.x, dab.y, grainScale, stroke.brush.seed))
      : 1;
    const alpha = Math.max(0.01, Math.min(1, dab.opacity * grainMul));
    ctx.save();
    ctx.translate(dab.x, dab.y);
    ctx.rotate(dab.angle);
    ctx.scale(1, roundness);

    if (bristles) {
      for (let b = 0; b < bristles.length; b++) {
        const br = bristles[b];
        const by = br.offset * dab.width;
        const brR = Math.max(0.35, r * br.scale);
        ctx.fillStyle = `rgba(${cr},${cg},${cb},${(alpha * br.alpha).toFixed(4)})`;
        ctx.beginPath();
        ctx.arc(0, by, brR, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (tipShape === 'square' || tipShape === 'diamond') {
      if (tipShape === 'diamond') ctx.rotate(Math.PI / 4);
      ctx.fillStyle = `rgba(${cr},${cg},${cb},${alpha.toFixed(4)})`;
      ctx.fillRect(-r, -r, dab.width, dab.width);
    } else if (hardness < 0.92 && r > 1.2) {
      const grad = ctx.createRadialGradient(0, 0, r * hardness * 0.65, 0, 0, r);
      grad.addColorStop(0, `rgba(${cr},${cg},${cb},${alpha.toFixed(4)})`);
      if (edgeDarkening > 0) {
        const dr = Math.round(cr * (1 - edgeDarkening * 0.45));
        const dg = Math.round(cg * (1 - edgeDarkening * 0.45));
        const db = Math.round(cb * (1 - edgeDarkening * 0.45));
        grad.addColorStop(0.82, `rgba(${dr},${dg},${db},${(alpha * 0.72).toFixed(4)})`);
      }
      grad.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillStyle = `rgba(${cr},${cg},${cb},${alpha.toFixed(4)})`;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      if (edgeDarkening > 0 && r > 1.5) {
        const dr = Math.round(cr * (1 - edgeDarkening * 0.45));
        const dg = Math.round(cg * (1 - edgeDarkening * 0.45));
        const db = Math.round(cb * (1 - edgeDarkening * 0.45));
        ctx.strokeStyle = `rgba(${dr},${dg},${db},${(alpha * edgeDarkening * 0.6).toFixed(4)})`;
        ctx.lineWidth = Math.max(0.75, r * 0.16);
        ctx.stroke();
      }
    }
    ctx.restore();
  }
  ctx.restore();
}

/** Counts strokes on exported vector layers that use an advanced brush binding. */
export function countBrushedVectorStrokes(
  vectorStrokes: Record<string, VectorStroke[] | undefined>,
  layerIds: Iterable<string>,
): number {
  let count = 0;
  for (const id of layerIds) {
    const list = vectorStrokes[id];
    if (!list) continue;
    for (const s of list) {
      if (s.brush) count += 1;
    }
  }
  return count;
}

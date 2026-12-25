import React, { useRef } from 'react';
import type { LiveFillParams } from '@atelier/shared';

interface LiveFillHandlesOverlayProps {
  value: LiveFillParams;
  canvasWidth: number;
  canvasHeight: number;
  viewportKey: string;
  canvasToScreen: (cx: number, cy: number) => { x: number; y: number };
  screenToCanvas: (sx: number, sy: number) => { x: number; y: number };
  onChange: (next: LiveFillParams) => void;
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const round2 = (v: number) => Math.round(v * 100) / 100;

/**
 * Interactive on-canvas drag handles while editing a procedural live fill layer:
 * - focusLines: center (cx, cy) + inner ellipse radii (innerX, innerY)
 * - speedLines: direction angle (angle) + clear center radius (clear)
 * - halftone: gradient start/end axis (gradAngle, gradStart, gradEnd)
 */
export const LiveFillHandlesOverlay: React.FC<LiveFillHandlesOverlayProps> = ({
  value,
  canvasWidth,
  canvasHeight,
  canvasToScreen,
  screenToCanvas,
  onChange,
}) => {
  const valueRef = useRef(value);
  valueRef.current = value;

  if (canvasWidth <= 0 || canvasHeight <= 0) return null;
  const gen = value.generator;
  if (gen !== 'focusLines' && gen !== 'speedLines' && gen !== 'halftone' && gen !== 'gradient' && gen !== 'pattern') return null;

  const startDrag = (onMoveCanvas: (cx: number, cy: number) => void) => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const target = e.currentTarget as Element;
    target.setPointerCapture?.(e.pointerId);
    const handleMove = (ev: PointerEvent) => {
      const pt = screenToCanvas(ev.clientX, ev.clientY);
      onMoveCanvas(pt.x, pt.y);
    };
    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
  };

  const patchParams = (patch: Record<string, number>) => {
    const cur = valueRef.current;
    onChange({ ...cur, params: { ...cur.params, ...patch } });
  };

  if (gen === 'focusLines') {
    const cx = Number(value.params.cx ?? 0.5) * canvasWidth;
    const cy = Number(value.params.cy ?? 0.5) * canvasHeight;
    const rx = Number(value.params.innerX ?? 0.4) * canvasWidth * 0.5;
    const ry = Number(value.params.innerY ?? 0.35) * canvasHeight * 0.5;
    const cScreen = canvasToScreen(cx, cy);
    const rxScreen = canvasToScreen(cx + rx, cy);
    const ryScreen = canvasToScreen(cx, cy + ry);
    const screenRx = Math.hypot(rxScreen.x - cScreen.x, rxScreen.y - cScreen.y);
    const screenRy = Math.hypot(ryScreen.x - cScreen.x, ryScreen.y - cScreen.y);
    const rotDeg = (Math.atan2(rxScreen.y - cScreen.y, rxScreen.x - cScreen.x) * 180) / Math.PI;

    return (
      <svg
        data-testid="live-fill-handles"
        className="pointer-events-none absolute inset-0 z-30 h-full w-full overflow-visible"
      >
        <ellipse
          cx={cScreen.x}
          cy={cScreen.y}
          rx={Math.max(4, screenRx)}
          ry={Math.max(4, screenRy)}
          transform={`rotate(${rotDeg} ${cScreen.x} ${cScreen.y})`}
          fill="none"
          stroke="#22d3ee"
          strokeWidth={1.5}
          strokeDasharray="5 4"
        />
        <line x1={cScreen.x} y1={cScreen.y} x2={rxScreen.x} y2={rxScreen.y} stroke="#22d3ee" strokeWidth={1.2} />
        <line x1={cScreen.x} y1={cScreen.y} x2={ryScreen.x} y2={ryScreen.y} stroke="#22d3ee" strokeWidth={1.2} />
        {/* Center handle */}
        <circle
          cx={cScreen.x}
          cy={cScreen.y}
          r={7}
          fill="#0e7490"
          stroke="#ffffff"
          strokeWidth={2}
          className="pointer-events-auto cursor-move"
          onPointerDown={startDrag((x, y) => {
            patchParams({
              cx: round2(clamp(x / canvasWidth, 0, 1)),
              cy: round2(clamp(y / canvasHeight, 0, 1)),
            });
          })}
        />
        {/* Inner-X radius handle */}
        <circle
          cx={rxScreen.x}
          cy={rxScreen.y}
          r={6}
          fill="#22d3ee"
          stroke="#0f172a"
          strokeWidth={2}
          className="pointer-events-auto cursor-ew-resize"
          onPointerDown={startDrag((x) => {
            const curCx = Number(valueRef.current.params.cx ?? 0.5) * canvasWidth;
            patchParams({ innerX: round2(clamp((Math.abs(x - curCx) * 2) / canvasWidth, 0.02, 1.5)) });
          })}
        />
        {/* Inner-Y radius handle */}
        <circle
          cx={ryScreen.x}
          cy={ryScreen.y}
          r={6}
          fill="#22d3ee"
          stroke="#0f172a"
          strokeWidth={2}
          className="pointer-events-auto cursor-ns-resize"
          onPointerDown={startDrag((_, y) => {
            const curCy = Number(valueRef.current.params.cy ?? 0.5) * canvasHeight;
            patchParams({ innerY: round2(clamp((Math.abs(y - curCy) * 2) / canvasHeight, 0.02, 1.5)) });
          })}
        />
      </svg>
    );
  }

  if (gen === 'speedLines') {
    const cx = canvasWidth * 0.5;
    const cy = canvasHeight * 0.5;
    const angleDeg = Number(value.params.angle ?? 0);
    const rad = (angleDeg * Math.PI) / 180;
    const arm = Math.min(canvasWidth, canvasHeight) * 0.28;
    const clearR = Number(value.params.clear ?? 0) * Math.min(canvasWidth, canvasHeight) * 0.5;
    const cScreen = canvasToScreen(cx, cy);
    const tipScreen = canvasToScreen(cx + Math.cos(rad) * arm, cy + Math.sin(rad) * arm);
    const clearScreen = canvasToScreen(cx + Math.cos(rad + Math.PI / 2) * Math.max(16, clearR), cy + Math.sin(rad + Math.PI / 2) * Math.max(16, clearR));
    const screenClearR = Math.hypot(clearScreen.x - cScreen.x, clearScreen.y - cScreen.y);

    return (
      <svg
        data-testid="live-fill-handles"
        className="pointer-events-none absolute inset-0 z-30 h-full w-full overflow-visible"
      >
        {clearR > 1 && (
          <circle cx={cScreen.x} cy={cScreen.y} r={screenClearR} fill="none" stroke="#38bdf8" strokeWidth={1.2} strokeDasharray="4 4" />
        )}
        <line x1={cScreen.x} y1={cScreen.y} x2={tipScreen.x} y2={tipScreen.y} stroke="#22d3ee" strokeWidth={2} />
        <circle cx={cScreen.x} cy={cScreen.y} r={4} fill="#ffffff" stroke="#0f172a" strokeWidth={1.5} />
        {/* Angle handle */}
        <circle
          cx={tipScreen.x}
          cy={tipScreen.y}
          r={7}
          fill="#22d3ee"
          stroke="#0f172a"
          strokeWidth={2}
          className="pointer-events-auto cursor-grab"
          onPointerDown={startDrag((x, y) => {
            let deg = (Math.atan2(y - cy, x - cx) * 180) / Math.PI;
            while (deg < 0) deg += 180;
            while (deg > 180) deg -= 180;
            patchParams({ angle: Math.round(clamp(deg, 0, 180)) });
          })}
        />
        {/* Clear radius handle */}
        <circle
          cx={clearScreen.x}
          cy={clearScreen.y}
          r={6}
          fill="#38bdf8"
          stroke="#0f172a"
          strokeWidth={2}
          className="pointer-events-auto cursor-pointer"
          onPointerDown={startDrag((x, y) => {
            const d = Math.hypot(x - cx, y - cy);
            const norm = d / (Math.min(canvasWidth, canvasHeight) * 0.5);
            patchParams({ clear: round2(clamp(norm, 0, 0.95)) });
          })}
        />
      </svg>
    );
  }

  // halftone gradient axis handles
  const gradAngle = Number(value.params.gradAngle ?? 90);
  const gradStart = Number(value.params.gradStart ?? 0);
  const gradEnd = Number(value.params.gradEnd ?? 1);
  const rad = (gradAngle * Math.PI) / 180;
  const dx = Math.cos(rad);
  const dy = Math.sin(rad);
  const startCx = (0.5 + (gradStart - 0.5) * dx) * canvasWidth;
  const startCy = (0.5 + (gradStart - 0.5) * dy) * canvasHeight;
  const endCx = (0.5 + (gradEnd - 0.5) * dx) * canvasWidth;
  const endCy = (0.5 + (gradEnd - 0.5) * dy) * canvasHeight;
  const p0 = canvasToScreen(startCx, startCy);
  const p1 = canvasToScreen(endCx, endCy);

  const updateGradientEndpoints = (sx: number, sy: number, ex: number, ey: number) => {
    const nx0 = sx / canvasWidth - 0.5;
    const ny0 = sy / canvasHeight - 0.5;
    const nx1 = ex / canvasWidth - 0.5;
    const ny1 = ey / canvasHeight - 0.5;
    const vx = nx1 - nx0;
    const vy = ny1 - ny0;
    const len = Math.hypot(vx, vy);
    if (len < 0.01) return;
    let deg = (Math.atan2(vy, vx) * 180) / Math.PI;
    if (deg < 0) deg += 360;
    const ux = vx / len;
    const uy = vy / len;
    const gStart = clamp(nx0 * ux + ny0 * uy + 0.5, 0, 1);
    const gEnd = clamp(nx1 * ux + ny1 * uy + 0.5, 0, 1);
    patchParams({
      gradAngle: Math.round(deg),
      gradStart: round2(Math.min(gStart, gEnd)),
      gradEnd: round2(Math.max(gStart, gEnd)),
    });
  };

  if (gen === 'gradient') {
    const x0 = Number(value.params.x0 ?? 0.15) * canvasWidth;
    const y0 = Number(value.params.y0 ?? 0.5) * canvasHeight;
    const x1 = Number(value.params.x1 ?? 0.85) * canvasWidth;
    const y1 = Number(value.params.y1 ?? 0.5) * canvasHeight;
    const p0 = canvasToScreen(x0, y0);
    const p1 = canvasToScreen(x1, y1);
    const gType = String(value.params.type ?? 'linear');
    const radius = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    const rx = Math.abs(p1.x - p0.x);
    const ry = Math.abs(p1.y - p0.y);
    return (
      <svg data-testid="live-fill-handles" className="pointer-events-none absolute inset-0 z-30 h-full w-full overflow-visible">
        {gType === 'radial' && (
          <circle cx={p0.x} cy={p0.y} r={Math.max(4, radius)} fill="none" stroke="#38bdf8" strokeWidth={1.3} strokeDasharray="5 4" />
        )}
        {gType === 'ellipse' && (
          <ellipse cx={p0.x} cy={p0.y} rx={Math.max(4, rx)} ry={Math.max(4, ry)} fill="none" stroke="#38bdf8" strokeWidth={1.3} strokeDasharray="5 4" />
        )}
        <line x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y} stroke="#38bdf8" strokeWidth={1.8} strokeDasharray="4 3" />
        <circle
          cx={p0.x} cy={p0.y} r={7} fill="#0284c7" stroke="#ffffff" strokeWidth={2}
          className="pointer-events-auto cursor-move"
          onPointerDown={startDrag((x, y) => patchParams({
            x0: round2(clamp(x / canvasWidth, -0.5, 1.5)),
            y0: round2(clamp(y / canvasHeight, -0.5, 1.5)),
          }))}
        />
        <circle
          cx={p1.x} cy={p1.y} r={7} fill="#bae6fd" stroke="#0f172a" strokeWidth={2}
          className="pointer-events-auto cursor-move"
          onPointerDown={startDrag((x, y) => patchParams({
            x1: round2(clamp(x / canvasWidth, -0.5, 1.5)),
            y1: round2(clamp(y / canvasHeight, -0.5, 1.5)),
          }))}
        />
      </svg>
    );
  }

  if (gen === 'pattern') {
    const ox = Number(value.params.offsetX ?? 0) * canvasWidth;
    const oy = Number(value.params.offsetY ?? 0) * canvasHeight;
    const cx = canvasWidth * 0.5 + ox;
    const cy = canvasHeight * 0.5 + oy;
    const scale = Number(value.params.scale ?? 1);
    const angleDeg = Number(value.params.angle ?? 0);
    const rad = (angleDeg * Math.PI) / 180;
    const arm = 80 * Math.max(0.25, Math.min(4, scale));
    const pCenter = canvasToScreen(cx, cy);
    const pTip = canvasToScreen(cx + Math.cos(rad) * arm, cy + Math.sin(rad) * arm);
    return (
      <svg data-testid="live-fill-handles" className="pointer-events-none absolute inset-0 z-30 h-full w-full overflow-visible">
        <line x1={pCenter.x} y1={pCenter.y} x2={pTip.x} y2={pTip.y} stroke="#a78bfa" strokeWidth={1.6} strokeDasharray="4 3" />
        <circle
          cx={pCenter.x} cy={pCenter.y} r={7} fill="#7c3aed" stroke="#ffffff" strokeWidth={2}
          className="pointer-events-auto cursor-move"
          onPointerDown={startDrag((x, y) => patchParams({
            offsetX: round2(clamp((x - canvasWidth * 0.5) / canvasWidth, -1, 1)),
            offsetY: round2(clamp((y - canvasHeight * 0.5) / canvasHeight, -1, 1)),
          }))}
        />
        <circle
          cx={pTip.x} cy={pTip.y} r={6.5} fill="#ddd6fe" stroke="#0f172a" strokeWidth={2}
          className="pointer-events-auto cursor-grab"
          onPointerDown={startDrag((x, y) => {
            const curOx = Number(valueRef.current.params.offsetX ?? 0) * canvasWidth;
            const curOy = Number(valueRef.current.params.offsetY ?? 0) * canvasHeight;
            const dx = x - (canvasWidth * 0.5 + curOx);
            const dy = y - (canvasHeight * 0.5 + curOy);
            const nextAngle = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
            const nextScale = clamp(Math.hypot(dx, dy) / 80, 0.15, 8);
            patchParams({ angle: Math.round(nextAngle), scale: round2(nextScale) });
          })}
        />
      </svg>
    );
  }

  return (
    <svg
      data-testid="live-fill-handles"
      className="pointer-events-none absolute inset-0 z-30 h-full w-full overflow-visible"
    >
      <line x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y} stroke="#f59e0b" strokeWidth={1.8} strokeDasharray="5 4" />
      <circle
        cx={p0.x}
        cy={p0.y}
        r={7}
        fill="#f59e0b"
        stroke="#0f172a"
        strokeWidth={2}
        className="pointer-events-auto cursor-move"
        onPointerDown={startDrag((x, y) => updateGradientEndpoints(x, y, endCx, endCy))}
      />
      <circle
        cx={p1.x}
        cy={p1.y}
        r={7}
        fill="#fef08a"
        stroke="#0f172a"
        strokeWidth={2}
        className="pointer-events-auto cursor-move"
        onPointerDown={startDrag((x, y) => updateGradientEndpoints(startCx, startCy, x, y))}
      />
    </svg>
  );
};

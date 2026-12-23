import React, { useEffect, useRef } from 'react';
import type { TweenPin } from '@atelier/shared';
import type { TweenPicture } from '../engine/inbetweenJob';
import { useInbetweenStore } from './workspace/inbetweenStore';
import { useSpacingChart } from './workspace/spacingChartStore';

interface Props {
  canvasToScreen: (cx: number, cy: number) => { x: number; y: number };
  screenToCanvas: (sx: number, sy: number) => { x: number; y: number };
  canvas: { width: number; height: number };
  setPins: (pins: TweenPin[]) => void;
}

export const TWEEN_BLUE = '#2563eb', TWEEN_ORANGE = '#ea580c';

/** The two keys in blue and orange with the drawing between them. Only on this screen, never in an exported file */
export const InbetweenOverlay: React.FC<Props> = ({ canvasToScreen, screenToCanvas, canvas, setPins }) => {
  const { on, loaded, look, start, result, gap, index, playing } = useInbetweenStore();
  const { open } = useSpacingChart();
  const ref = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ pin: number; end: 0 | 2; id: number } | null>(null);
  const [moved, setMoved] = React.useState<TweenPin[] | null>(null);
  const w = loaded?.a.width ?? 1, h = loaded?.a.height ?? 1;

  useEffect(() => {
    const g = ref.current?.getContext('2d');
    if (!g || !loaded) return;
    const image = g.createImageData(w, h), out = new Uint32Array(image.data.buffer);
    // Paper first, so the frame on screen does not get in the way
    out.fill(0xf2ffffff);
    const lay = ({ pixels }: TweenPicture, r: number, gr: number, b: number, strength: number) => {
      for (let p = 0, i = 3; p < out.length; p++, i += 4) {
        const a = (pixels[i] / 255) * strength;
        if (!a) continue;
        const d = p * 4;
        image.data[d] += (r - image.data[d]) * a; image.data[d + 1] += (gr - image.data[d + 1]) * a; image.data[d + 2] += (b - image.data[d + 2]) * a;
        image.data[d + 3] = 255;
      }
    };
    // The key to point at next stands out
    lay(loaded.b, 234, 88, 12, playing ? 0.12 : start ? 0.95 : 0.4);
    lay(loaded.a, 37, 99, 235, playing ? 0.12 : start ? 0.25 : 0.5);
    if (look && !start) lay(look, 9, 9, 11, 1);
    g.putImageData(image, 0, 0);
  }, [loaded, look, start, playing, w, h]);

  if (!on || !loaded || !open) return null;
  const o = canvasToScreen(0, 0), x = canvasToScreen(canvas.width, 0), y = canvasToScreen(0, canvas.height);
  const matrix = [(x.x - o.x) / w, (x.y - o.y) / w, (y.x - o.x) / h, (y.y - o.y) / h, o.x, o.y].map((v) => v.toFixed(5)).join(',');
  const pins = moved ?? open.draft.pins ?? [];
  const box = (g: { x: number; y: number; w: number; h: number }) => {
    const pad = Math.max(8, canvas.width / 160);
    return [[g.x - pad, g.y - pad], [g.x + g.w + pad, g.y - pad], [g.x + g.w + pad, g.y + g.h + pad], [g.x - pad, g.y + g.h + pad]]
      .map(([u, v]) => canvasToScreen(u, v)).map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  };
  const grab = (pin: number, end: 0 | 2) => ({
    className: 'pointer-events-auto cursor-move touch-none',
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      e.stopPropagation(); e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { pin, end, id: e.pointerId };
      setMoved(pins);
    },
    onPointerMove: (e: React.PointerEvent) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      const to = screenToCanvas(e.clientX, e.clientY);
      setMoved(pins.map((p, i) => (i === d.pin ? p.map((v, k) => (k === d.end ? to.x : k === d.end + 1 ? to.y : v)) as TweenPin : p)));
    },
    onPointerUp: () => { if (drag.current && moved) setPins(moved.map((p) => p.map((v) => Math.round(v * 10) / 10) as TweenPin)); drag.current = null; setMoved(null); },
    onPointerCancel: () => { drag.current = null; setMoved(null); },
  });
  const mark = (at: { x: number; y: number }, color: string, label: string) => (
    <g transform={`translate(${at.x}, ${at.y})`}>
      <circle r={16} fill="transparent" />
      <circle r={8} fill={color} stroke="#ffffff" strokeWidth={1.5} />
      <text textAnchor="middle" dominantBaseline="central" fontSize={9} fontWeight={700} fill="#ffffff">{label}</text>
    </g>
  );
  return (
    <div className="pointer-events-none absolute inset-0 z-[21] select-none overflow-hidden" data-testid="inbetween-overlay" data-index={index} data-look={look ? 'ready' : undefined}>
      <canvas ref={ref} width={w} height={h} className="absolute left-0 top-0 max-w-none" style={{ width: w, height: h, transformOrigin: '0 0', transform: `matrix(${matrix})` }} />
      <svg className="absolute inset-0 h-full w-full overflow-visible">
        {!playing && !start && result?.gaps.map((g, i) => (
          <polygon key={i} data-testid={`inbetween-gap-${i}`} points={box(g)} fill={gap === i ? 'rgba(220,38,38,0.12)' : 'none'} stroke="#dc2626" strokeWidth={gap === i ? 2.5 : 1.25} strokeDasharray="5 4" />
        ))}
        {!playing && pins.map(([ax, ay, bx, by], i) => {
          const a = canvasToScreen(ax, ay), b = canvasToScreen(bx, by);
          return (
            <g key={i}>
              <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#52525b" strokeWidth={1.25} strokeDasharray="3 3" />
              <g {...grab(i, 0)} data-testid={`inbetween-pin-a-${i}`}>{mark(a, TWEEN_BLUE, String(i + 1))}</g>
              <g {...grab(i, 2)} data-testid={`inbetween-pin-b-${i}`}>{mark(b, TWEEN_ORANGE, String(i + 1))}</g>
            </g>
          );
        })}
        {start && mark(canvasToScreen(start.x, start.y), TWEEN_BLUE, String(pins.length + 1))}
      </svg>
    </div>
  );
};

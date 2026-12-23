import React, { useEffect, useRef } from 'react';
import { useCelColorStore } from './workspace/celColorStore';

const MAX_SIDE = 1280;

/** Stripes over the areas 跨格自動上色 wants an answer for. Only on this screen, never in an exported file */
export const CelColorOverlay: React.FC<{ canvasToScreen: (cx: number, cy: number) => { x: number; y: number } }> = ({ canvasToScreen }) => {
  const { look, focus } = useCelColorStore();
  const ref = useRef<HTMLCanvasElement>(null);
  const width = look?.width ?? 1, height = look?.height ?? 1;
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));

  useEffect(() => {
    const g = ref.current?.getContext('2d');
    if (!g || !look) return;
    const image = g.createImageData(w, h);
    const ask = look.states.map((s) => s === 'ask');
    if (ask.some(Boolean)) {
      for (let y = 0; y < h; y++) {
        const row = Math.floor(Math.min(height - 1, (y + 0.5) / scale) / look.step) * look.across;
        for (let x = 0; x < w; x++) {
          const id = look.labels[row + Math.floor(Math.min(width - 1, (x + 0.5) / scale) / look.step)];
          if (!id || !ask[id - 1]) continue;
          const dark = (x + y) % 10 < 5;
          image.data.set(dark ? [24, 24, 27, 150] : [251, 191, 36, 215], (y * w + x) * 4);
        }
      }
    }
    g.putImageData(image, 0, 0);
  }, [look, w, h, width, height, scale]);

  if (!look) return null;
  const o = canvasToScreen(0, 0), x = canvasToScreen(width, 0), y = canvasToScreen(0, height);
  const matrix = [(x.x - o.x) / w, (x.y - o.y) / w, (y.x - o.x) / h, (y.y - o.y) / h, o.x, o.y].map((v) => v.toFixed(5)).join(',');
  const at = focus && focus.celId === look.celId ? canvasToScreen(focus.x, focus.y) : null;
  return (
    <div className="pointer-events-none absolute inset-0 z-[21] select-none overflow-hidden" data-testid="cel-color-overlay" data-asks={look.states.filter((s) => s === 'ask').length}>
      <canvas ref={ref} width={w} height={h} className="absolute left-0 top-0 max-w-none" style={{ width: w, height: h, transformOrigin: '0 0', transform: `matrix(${matrix})` }} />
      {at && (
        <span data-testid="cel-color-focus" className="absolute -ml-5 -mt-5 h-10 w-10 rounded-full border-2 border-white shadow-[0_0_0_2px_rgba(9,9,11,0.8)] motion-safe:animate-pulse" style={{ left: at.x, top: at.y }} />
      )}
    </div>
  );
};

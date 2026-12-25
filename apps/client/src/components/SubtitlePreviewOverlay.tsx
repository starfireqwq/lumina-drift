import React, { useMemo } from 'react';
import type { SubtitleLikeLayer } from '@atelier/shared';
import { drawSubtitlesOnCanvas } from '../engine/subtitleRenderer';

export interface SubtitlePreviewOverlayProps {
  subtitleLayers: SubtitleLikeLayer[];
  currentFrame: number;
  canvasWidth: number;
  canvasHeight: number;
  canvasToScreen: (cx: number, cy: number) => { x: number; y: number };
  showSafeBoxGuide?: boolean;
}

/**
 * Live canvas overlay for A2.4 subtitles. Uses the exact same `drawSubtitlesOnCanvas` renderer
 * as final video/GIF burn-in so preview and export are identical.
 * Maps canvas pixels to screen coordinates via `canvasToScreen` (handles center-origin pan, zoom, rotation, and mirror).
 */
export const SubtitlePreviewOverlay: React.FC<SubtitlePreviewOverlayProps> = ({
  subtitleLayers,
  currentFrame,
  canvasWidth,
  canvasHeight,
  canvasToScreen,
  showSafeBoxGuide = false,
}) => {
  const visibleLayers = useMemo(
    () => subtitleLayers.filter((l) => l.isVisible !== false && l.meta?.subtitle),
    [subtitleLayers]
  );

  const canvasRef = React.useRef<HTMLCanvasElement>(null);

  React.useEffect(() => {
    const el = canvasRef.current;
    if (!el || visibleLayers.length === 0 || canvasWidth <= 0 || canvasHeight <= 0) return;
    const w = Math.max(1, Math.round(canvasWidth));
    const h = Math.max(1, Math.round(canvasHeight));
    if (el.width !== w) el.width = w;
    if (el.height !== h) el.height = h;
    const ctx = el.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    for (const layer of visibleLayers) {
      const sub = layer.meta!.subtitle!;
      drawSubtitlesOnCanvas(ctx, sub.cues, currentFrame, sub.style, w, h, {
        drawSafeBox: showSafeBoxGuide && Boolean(sub.style.showSafeBox),
      });
    }
  }, [visibleLayers, currentFrame, canvasWidth, canvasHeight, showSafeBoxGuide]);

  if (visibleLayers.length === 0 || canvasWidth <= 0 || canvasHeight <= 0) return null;

  const o = canvasToScreen(0, 0);
  const vx = canvasToScreen(1, 0);
  const vy = canvasToScreen(0, 1);
  const matrix = `matrix(${vx.x - o.x}, ${vx.y - o.y}, ${vy.x - o.x}, ${vy.y - o.y}, ${o.x}, ${o.y})`;

  return (
    <div
      data-testid="subtitle-preview-overlay"
      className="pointer-events-none absolute inset-0 overflow-hidden z-[21]"
    >
      <canvas
        ref={canvasRef}
        style={{
          transformOrigin: '0 0',
          transform: matrix,
          width: `${canvasWidth}px`,
          height: `${canvasHeight}px`,
        }}
        className="block pointer-events-none"
      />
    </div>
  );
};

/**
 * 3D 參考 on the canvas: the scene seen through the perspective ruler's camera, laid over the
 * drawing as a see-through guide (never painted into a layer; 轉成圖層 does that on request).
 * Renders only when the scene, the camera or the canvas size change; panning and zooming just move it.
 */
import { useEffect, useRef, useState } from 'react';
import type { ViewportState } from '../../engine/Viewport';
import { effectiveLens, useRulerState, useScene3D } from './scene3dHooks';
import { onPictureAsyncChange, renderScenePicture } from './pictureHost';

interface Props {
  canvasWidth: number;
  canvasHeight: number;
  canvasToScreen: (cx: number, cy: number) => { x: number; y: number };
  subscribeViewport?: (cb: () => void) => () => void;
  getViewportSnapshot?: () => ViewportState;
}

/** Longest side of the on-screen guide (the layer version renders at full size) */
const OVERLAY_MAX_SIDE = 1800;

export function Reference3DOverlay({ canvasWidth, canvasHeight, canvasToScreen, subscribeViewport }: Props) {
  const scene = useScene3D();
  const ruler = useRulerState();
  const holderRef = useRef<HTMLDivElement>(null);
  const toScreenRef = useRef(canvasToScreen);
  toScreenRef.current = canvasToScreen;
  const [asyncTick, setAsyncTick] = useState(0);
  const visible = scene.overlay.visible && scene.objects.some((o) => o.visible);
  const lens = effectiveLens(scene, ruler);
  const lensKey = JSON.stringify(lens);
  const sceneKey = JSON.stringify(scene);

  useEffect(() => onPictureAsyncChange(() => setAsyncTick((n) => n + 1)), []);

  useEffect(() => {
    if (!visible) return;
    let alive = true;
    const timer = setTimeout(() => {
      const fit = Math.min(1, OVERLAY_MAX_SIDE / Math.max(canvasWidth, canvasHeight));
      void renderScenePicture({
        scene,
        lens,
        canvasWidth,
        canvasHeight,
        outWidth: Math.round(canvasWidth * fit),
        outHeight: Math.round(canvasHeight * fit),
        style: scene.overlay.style,
      }).then((picture) => {
        const holder = holderRef.current;
        if (!alive || !holder) return;
        picture.style.width = '100%';
        picture.style.height = '100%';
        picture.style.display = 'block';
        holder.replaceChildren(picture);
      }).catch((error) => console.warn('[3d] overlay render failed:', error));
    }, 50);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, sceneKey, lensKey, canvasWidth, canvasHeight, asyncTick]);

  // Follow pan / zoom / rotate / mirror with a CSS matrix from three canvas corners
  useEffect(() => {
    if (!visible) return;
    const place = () => {
      const el = holderRef.current;
      if (!el) return;
      const canvasToScreen = toScreenRef.current;
      const o = canvasToScreen(0, 0);
      const x = canvasToScreen(canvasWidth, 0);
      const y = canvasToScreen(0, canvasHeight);
      const a = (x.x - o.x) / canvasWidth;
      const b = (x.y - o.y) / canvasWidth;
      const c = (y.x - o.x) / canvasHeight;
      const d = (y.y - o.y) / canvasHeight;
      el.style.transform = `matrix(${a}, ${b}, ${c}, ${d}, ${o.x}, ${o.y})`;
    };
    place();
    const unsubscribe = subscribeViewport?.(place);
    window.addEventListener('resize', place);
    return () => {
      unsubscribe?.();
      window.removeEventListener('resize', place);
    };
  }, [visible, subscribeViewport, canvasWidth, canvasHeight]);

  if (!visible) return null;
  return (
    <div className="pointer-events-none absolute inset-0 z-[5] overflow-hidden" data-testid="reference3d-overlay">
      <div
        ref={holderRef}
        className="absolute left-0 top-0 origin-top-left"
        style={{ width: canvasWidth, height: canvasHeight, opacity: scene.overlay.opacity }}
      />
    </div>
  );
}

import { detectConstrainedDevice } from '../engine/gpuProfile';
import { isFixedWebApp } from './webApp';

/** Phones and tablets draw the finished picture in one piece up to here (see LayerManager.renderCompositeCanvas) */
export const TOUCH_SAFE_PIXELS = 16_777_216;

/** Where a browser on a phone or tablet stops being safe; null where the size is no matter */
export function safeCanvasPixels(touch = detectConstrainedDevice().isMobileOrTablet, web = isFixedWebApp()): number | null {
  return web && touch ? TOUCH_SAFE_PIXELS : null;
}

/** The largest canvas of the same shape that is still safe, or null when the size is fine as it is */
export function saferCanvasSize(width: number, height: number, limit = safeCanvasPixels()): { width: number; height: number } | null {
  if (limit === null || !(width > 0 && height > 0) || width * height <= limit) return null;
  const scale = Math.sqrt(limit / (width * height));
  // Round numbers are easier to remember, and the short side must not vanish
  const fit = (side: number) => Math.max(16, Math.floor((side * scale) / 10) * 10);
  return { width: fit(width), height: fit(height) };
}

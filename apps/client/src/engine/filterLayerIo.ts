import type { RenderTexture } from 'pixi.js';
import { cutPixels, pageTurns, sameBytes, sameRect, strips } from './filterArea';
import type { LayerManager, Rect } from './LayerManager';

/**
 * Moving a filter's pixels between the GPU and this thread in strips, so a 200 MB layer never holds
 * the page up. Each returns null / false once `stale` says the work is no longer wanted.
 */

/** Pixels per strip: 16 MB */
const STRIP = 4 * 1048576;

const versionOf = (lm: LayerManager, layerId: string) => lm.getLayerItem(layerId)?.version;

/** A layer's premultiplied pixels inside `rect`, all of one moment */
export async function readLayerArea(lm: LayerManager, layerId: string, rect: Rect, stale: () => boolean): Promise<Uint8Array | null> {
  const parts = strips(rect, STRIP);
  if (parts.length > 1) {
    const version = versionOf(lm, layerId);
    const out = new Uint8Array(rect.w * rect.h * 4);
    let whole = true;
    for (const part of parts) {
      const [pixels] = await lm.readAsync(layerId, [part]);
      if (stale()) return null;
      if (versionOf(lm, layerId) !== version) {
        whole = false;
        break;
      }
      out.set(pixels, (part.y - rect.y) * rect.w * 4);
    }
    if (whole) return out;
    // Edited while it was read: once more, in one go
  }
  const [pixels] = await lm.readAsync(layerId, [rect]);
  return stale() ? null : pixels;
}

/** Whether the layer still holds `pixels` inside `rect`; null = no longer wanted */
export async function layerAreaIs(lm: LayerManager, layerId: string, rect: Rect, pixels: Uint8Array, stale: () => boolean): Promise<boolean | null> {
  for (const part of strips(rect, STRIP)) {
    const [now] = await lm.readAsync(layerId, [part]);
    if (stale()) return null;
    const at = (part.y - rect.y) * rect.w * 4;
    if (!sameBytes(now, pixels.subarray(at, at + part.w * part.h * 4))) return false;
  }
  return true;
}

/** Puts pixels covering `rect` on a canvas-sized preview texture */
export async function paintPreviewArea(lm: LayerManager, texture: RenderTexture, rect: Rect, pixels: Uint8Array, stale: () => boolean): Promise<boolean> {
  const turn = pageTurns();
  for (const part of strips(rect, STRIP)) {
    if (stale() || texture.destroyed) return false;
    const at = (part.y - rect.y) * rect.w * 4;
    lm.paintTexture(texture, part, sameRect(part, rect) ? pixels : pixels.subarray(at, at + part.w * part.h * 4));
    await turn();
  }
  return !stale() && !texture.destroyed;
}

/** The selection over `rect`, cut out of the canvas-sized mask */
export const maskOver = (mask: Uint8Array | null | undefined, width: number, height: number, rect: Rect) =>
  mask ? cutPixels(mask, { x: 0, y: 0, w: width, h: height }, rect, 1) : null;

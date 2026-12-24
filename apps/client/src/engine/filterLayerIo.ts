import type { RenderTexture } from 'pixi.js';
import { cutPixels, pageTurns, sameBytes, sameRect, strips } from './filterArea';
import type { LayerManager, Rect } from './LayerManager';

/**
 * Moving a filter's pixels between the GPU and this thread in strips, so a 200 MB layer never holds
 * the page up. Each returns null / false once `stale` says the work is no longer wanted.
 */

/** Pixels per strip: 16 MB */
const STRIP = 4 * 1048576;
/** Strips end on tile edges, so no tile is read twice */
const TILE_ROWS = 256;

const versionOf = (lm: LayerManager, layerId: string) => lm.getLayerItem(layerId)?.version;

/** Strips on their way from the GPU at a time: the next is asked for while one is being copied */
const IN_FLIGHT = 3;

/** Reads `rect` strip by strip and hands each to `use` (in no fixed order) until one returns false */
async function readStrips(lm: LayerManager, layerId: string, rect: Rect, use: (part: Rect, pixels: Uint8Array) => boolean): Promise<boolean> {
  const parts = strips(rect, STRIP, TILE_ROWS);
  let next = 0;
  let going = true;
  await Promise.all(Array.from({ length: Math.min(IN_FLIGHT, parts.length) }, async () => {
    while (going && next < parts.length) {
      const part = parts[next++];
      const [pixels] = await lm.readAsync(layerId, [part]);
      if (going && !use(part, pixels)) going = false;
    }
  }));
  return going;
}

/** A layer's premultiplied pixels inside `rect`, all of one moment */
export async function readLayerArea(lm: LayerManager, layerId: string, rect: Rect, stale: () => boolean): Promise<Uint8Array | null> {
  if (strips(rect, STRIP, TILE_ROWS).length > 1) {
    const version = versionOf(lm, layerId);
    const out = new Uint8Array(rect.w * rect.h * 4);
    const whole = await readStrips(lm, layerId, rect, (part, pixels) => {
      if (stale() || versionOf(lm, layerId) !== version) return false;
      out.set(pixels, (part.y - rect.y) * rect.w * 4);
      return true;
    });
    if (stale()) return null;
    if (whole) return out;
    // Edited while it was read: once more, in one go
  }
  const [pixels] = await lm.readAsync(layerId, [rect]);
  return stale() ? null : pixels;
}

/** Whether the layer still holds `pixels` inside `rect`; null = no longer wanted */
export async function layerAreaIs(lm: LayerManager, layerId: string, rect: Rect, pixels: Uint8Array, stale: () => boolean): Promise<boolean | null> {
  const same = await readStrips(lm, layerId, rect, (part, now) => {
    const at = (part.y - rect.y) * rect.w * 4;
    return !stale() && sameBytes(now, pixels.subarray(at, at + part.w * part.h * 4));
  });
  return stale() ? null : same;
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

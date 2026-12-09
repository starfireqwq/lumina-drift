/**
 * Zoom (screen pixels per canvas pixel) from which canvas pixels are shown as sharp squares.
 *
 * Below this, nearest-neighbour magnification at a non-integer zoom (125 %, 176 %, 277 % …) maps
 * canvas pixels to alternating 1/2 or 2/3 screen pixels, so anti-aliased lines turn into uneven
 * stair steps. Bilinear keeps them smooth; from 400 % each canvas pixel is big enough that a
 * clean pixel grid is what painters expect (CSP / Krita style).
 */
export const PIXELATED_MIN_DEVICE_SCALE = 4;

export function shouldPixelate(deviceScale: number): boolean {
  return deviceScale >= PIXELATED_MIN_DEVICE_SCALE - 1e-6;
}

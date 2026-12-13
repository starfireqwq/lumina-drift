/**
 * 一鍵灰階檢視: shows the canvas (and, as a toy, the colour wheels) in greys so values can be checked.
 * Display only: nothing here touches layer pixels, the file or the room.
 *
 * The grey is Rec.709 luminance taken in linear light and encoded back to sRGB, the same grey the
 * mirror view's grayscale check uses (see rec709Gray). CSS `grayscale()` mixes the sRGB-encoded
 * values instead, which makes saturated blues and reds read far too dark, so an SVG filter with
 * `color-interpolation-filters="linearRGB"` does the conversion; the compositor runs it on the GPU,
 * so it costs the same on a 6000 px canvas as on a small one.
 */
import { useSyncExternalStore } from 'react';

export const GRAYSCALE_FILTER_ID = 'atelier-luma-gray';
export const GRAYSCALE_FILTER_CSS = `url(#${GRAYSCALE_FILTER_ID})`;

/** Rec.709 / sRGB luminance weights, one row per output channel */
export const REC709_GRAY_MATRIX = [
  '0.2126 0.7152 0.0722 0 0',
  '0.2126 0.7152 0.0722 0 0',
  '0.2126 0.7152 0.0722 0 0',
  '0 0 0 1 0',
].join(' ');

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Puts the hidden <svg><filter> into the page once; later calls do nothing */
export function ensureGrayscaleFilterDefs(doc: Document | undefined = globalThis.document): void {
  if (!doc?.body || doc.getElementById(GRAYSCALE_FILTER_ID)) return;
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('width', '0');
  svg.setAttribute('height', '0');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('style', 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none');
  const filter = doc.createElementNS(SVG_NS, 'filter');
  filter.setAttribute('id', GRAYSCALE_FILTER_ID);
  filter.setAttribute('color-interpolation-filters', 'linearRGB');
  // Whole element, no blur margin: the default -10% / 120% region would be wasted work
  filter.setAttribute('x', '0');
  filter.setAttribute('y', '0');
  filter.setAttribute('width', '1');
  filter.setAttribute('height', '1');
  const matrix = doc.createElementNS(SVG_NS, 'feColorMatrix');
  matrix.setAttribute('type', 'matrix');
  matrix.setAttribute('values', REC709_GRAY_MATRIX);
  filter.appendChild(matrix);
  svg.appendChild(filter);
  doc.body.appendChild(svg);
}

/** CSS `filter` value for an element that should show in greys, or undefined for normal colour */
export function grayscaleFilterStyle(on: boolean): string | undefined {
  if (!on) return undefined;
  ensureGrayscaleFilterDefs();
  return GRAYSCALE_FILTER_CSS;
}

// ---------------------------------------------------------------- canvas toggle (this session only)

const listeners = new Set<() => void>();
let canvasGray = false;

export function isGrayscaleView(): boolean {
  return canvasGray;
}

export function setGrayscaleView(on: boolean): void {
  if (canvasGray === on) return;
  canvasGray = on;
  for (const listener of [...listeners]) listener();
}

export function toggleGrayscaleView(): boolean {
  setGrayscaleView(!canvasGray);
  return canvasGray;
}

export function subscribeGrayscaleView(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useGrayscaleView(): boolean {
  return useSyncExternalStore(subscribeGrayscaleView, isGrayscaleView, () => false);
}

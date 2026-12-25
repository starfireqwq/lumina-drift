/**
 * Canvas display-only color inspection filters:
 * - Grayscale (Rec.709 luminance in linear RGB)
 * - Color-vision deficiency simulations (protanopia / deuteranopia / tritanopia, Viénot 1999 linear RGB)
 * - Quantized value steps (3..7 discrete luminance levels)
 *
 * Strictly display-only: never touches layer pixels, saved files, exports, or other room members.
 */
import { useSyncExternalStore } from 'react';

export const GRAYSCALE_FILTER_ID = 'atelier-luma-gray';
export const GRAYSCALE_FILTER_CSS = `url(#${GRAYSCALE_FILTER_ID})`;

export const PROTANOPIA_FILTER_ID = 'atelier-cvd-protanopia';
export const DEUTERANOPIA_FILTER_ID = 'atelier-cvd-deuteranopia';
export const TRITANOPIA_FILTER_ID = 'atelier-cvd-tritanopia';

export type CanvasColorViewMode =
  | 'normal'
  | 'grayscale'
  | 'protanopia'
  | 'deuteranopia'
  | 'tritanopia'
  | 'value_steps';

export const CANVAS_COLOR_VIEW_MODES: readonly CanvasColorViewMode[] = [
  'normal',
  'grayscale',
  'protanopia',
  'deuteranopia',
  'tritanopia',
  'value_steps',
];

export interface CanvasColorViewState {
  mode: CanvasColorViewMode;
  /** Number of discrete luminance bands when mode === 'value_steps' (3..7). */
  valueSteps: number;
}

/** Rec.709 / sRGB luminance weights, one row per output channel */
export const REC709_GRAY_MATRIX = [
  '0.2126 0.7152 0.0722 0 0',
  '0.2126 0.7152 0.0722 0 0',
  '0.2126 0.7152 0.0722 0 0',
  '0 0 0 1 0',
].join(' ');

/** Viénot 1999 linear-RGB CVD simulation matrices (5x4 SVG feColorMatrix format) */
export const CVD_MATRICES: Record<'protanopia' | 'deuteranopia' | 'tritanopia', string> = {
  protanopia: [
    '0.152286 1.052583 -0.204868 0 0',
    '0.114503 0.786281 0.099216 0 0',
    '-0.003882 -0.048116 1.051998 0 0',
    '0 0 0 1 0',
  ].join(' '),
  deuteranopia: [
    '0.367322 0.860646 -0.227968 0 0',
    '0.280085 0.672501 0.047413 0 0',
    '-0.011820 0.042940 0.968881 0 0',
    '0 0 0 1 0',
  ].join(' '),
  tritanopia: [
    '1.255528 -0.076749 -0.178779 0 0',
    '-0.078411 0.930809 0.147602 0 0',
    '0.004733 0.691367 0.303900 0 0',
    '0 0 0 1 0',
  ].join(' '),
};

export const VALUE_STEPS_MIN = 3;
export const VALUE_STEPS_MAX = 7;

export function clampValueSteps(steps: number): number {
  if (!Number.isFinite(steps)) return 5;
  return Math.max(VALUE_STEPS_MIN, Math.min(VALUE_STEPS_MAX, Math.round(steps)));
}

export function valueStepsFilterId(steps: number): string {
  return `atelier-value-steps-${clampValueSteps(steps)}`;
}

/** Discrete lookup table string for SVG feFuncR/G/B (e.g. 3 → "0 0.5 1"). */
export function buildValueStepsTable(steps: number): string {
  const n = clampValueSteps(steps);
  return Array.from({ length: n }, (_, i) => (i / (n - 1)).toFixed(4).replace(/\.?0+$/, '')).join(' ');
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function appendMatrixFilter(svg: SVGSVGElement, doc: Document, id: string, values: string) {
  if (doc.getElementById(id)) return;
  const filter = doc.createElementNS(SVG_NS, 'filter');
  filter.setAttribute('id', id);
  filter.setAttribute('color-interpolation-filters', 'linearRGB');
  filter.setAttribute('x', '0');
  filter.setAttribute('y', '0');
  filter.setAttribute('width', '1');
  filter.setAttribute('height', '1');
  const matrix = doc.createElementNS(SVG_NS, 'feColorMatrix');
  matrix.setAttribute('type', 'matrix');
  matrix.setAttribute('values', values);
  filter.appendChild(matrix);
  svg.appendChild(filter);
}

function appendValueStepsFilter(svg: SVGSVGElement, doc: Document, steps: number) {
  const id = valueStepsFilterId(steps);
  if (doc.getElementById(id)) return;
  const filter = doc.createElementNS(SVG_NS, 'filter');
  filter.setAttribute('id', id);
  filter.setAttribute('color-interpolation-filters', 'linearRGB');
  filter.setAttribute('x', '0');
  filter.setAttribute('y', '0');
  filter.setAttribute('width', '1');
  filter.setAttribute('height', '1');
  const matrix = doc.createElementNS(SVG_NS, 'feColorMatrix');
  matrix.setAttribute('type', 'matrix');
  matrix.setAttribute('values', REC709_GRAY_MATRIX);
  filter.appendChild(matrix);

  const transfer = doc.createElementNS(SVG_NS, 'feComponentTransfer');
  const tableValues = buildValueStepsTable(steps);
  for (const tag of ['feFuncR', 'feFuncG', 'feFuncB'] as const) {
    const fn = doc.createElementNS(SVG_NS, tag);
    fn.setAttribute('type', 'discrete');
    fn.setAttribute('tableValues', tableValues);
    transfer.appendChild(fn);
  }
  filter.appendChild(transfer);
  svg.appendChild(filter);
}

/** Puts all hidden color-view <svg><filter> definitions into the page once; later calls do nothing. */
export function ensureGrayscaleFilterDefs(doc: Document | undefined = globalThis.document): void {
  if (!doc?.body) return;
  let svg = doc.getElementById('atelier-color-view-defs') as SVGSVGElement | null;
  if (!svg) {
    svg = doc.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('id', 'atelier-color-view-defs');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('width', '0');
    svg.setAttribute('height', '0');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('style', 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none');
    doc.body.appendChild(svg);
  }
  appendMatrixFilter(svg, doc, GRAYSCALE_FILTER_ID, REC709_GRAY_MATRIX);
  appendMatrixFilter(svg, doc, PROTANOPIA_FILTER_ID, CVD_MATRICES.protanopia);
  appendMatrixFilter(svg, doc, DEUTERANOPIA_FILTER_ID, CVD_MATRICES.deuteranopia);
  appendMatrixFilter(svg, doc, TRITANOPIA_FILTER_ID, CVD_MATRICES.tritanopia);
  for (let s = VALUE_STEPS_MIN; s <= VALUE_STEPS_MAX; s++) {
    appendValueStepsFilter(svg, doc, s);
  }
}

/** CSS `filter` value for an element that should show in greys, or undefined for normal colour */
export function grayscaleFilterStyle(on: boolean): string | undefined {
  if (!on) return undefined;
  ensureGrayscaleFilterDefs();
  return GRAYSCALE_FILTER_CSS;
}

/** CSS `filter` value for any canvas color inspection mode (normal returns undefined). */
export function colorViewFilterStyle(state: CanvasColorViewState): string | undefined {
  if (state.mode === 'normal') return undefined;
  ensureGrayscaleFilterDefs();
  switch (state.mode) {
    case 'grayscale':
      return `url(#${GRAYSCALE_FILTER_ID})`;
    case 'protanopia':
      return `url(#${PROTANOPIA_FILTER_ID})`;
    case 'deuteranopia':
      return `url(#${DEUTERANOPIA_FILTER_ID})`;
    case 'tritanopia':
      return `url(#${TRITANOPIA_FILTER_ID})`;
    case 'value_steps':
      return `url(#${valueStepsFilterId(state.valueSteps)})`;
  }
}

// ---------------------------------------------------------------- canvas state (this session only)

const listeners = new Set<() => void>();
let colorViewState: CanvasColorViewState = { mode: 'normal', valueSteps: 5 };

function emit() {
  for (const listener of [...listeners]) listener();
}

export function getColorViewState(): CanvasColorViewState {
  return colorViewState;
}

export function setColorViewMode(mode: CanvasColorViewMode, valueSteps?: number): void {
  const nextSteps = valueSteps === undefined ? colorViewState.valueSteps : clampValueSteps(valueSteps);
  if (colorViewState.mode === mode && colorViewState.valueSteps === nextSteps) return;
  colorViewState = { mode, valueSteps: nextSteps };
  emit();
}

export function isGrayscaleView(): boolean {
  return colorViewState.mode === 'grayscale';
}

export function setGrayscaleView(on: boolean): void {
  setColorViewMode(on ? 'grayscale' : 'normal');
}

export function toggleGrayscaleView(): boolean {
  setGrayscaleView(colorViewState.mode !== 'grayscale');
  return colorViewState.mode === 'grayscale';
}

export function subscribeGrayscaleView(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useGrayscaleView(): boolean {
  return useSyncExternalStore(subscribeGrayscaleView, isGrayscaleView, () => false);
}

export function useColorViewState(): CanvasColorViewState {
  return useSyncExternalStore(subscribeGrayscaleView, getColorViewState, () => colorViewState);
}

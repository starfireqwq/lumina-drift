/**
 * New View (同畫布即時同步檢視窗) maths: the proxy refresh rate, the view transform (zoom / pan /
 * horizontal flip of the low-res proxy) and the Rec.709 value check.
 * Pure functions: the panel draws with them and the unit tests check them.
 */

/** The proxy refreshes at most every 60 ms (≈16.7 fps, inside the 15–20 fps budget) */
export const MIRROR_REFRESH_MS = 60;
export const MIRROR_MIN_FPS = 15;
export const MIRROR_MAX_FPS = 20;
/** Long side of the low-res proxy the panel asks for (shared with the navigator's render) */
export const MIRROR_PROXY_MAX_SIDE = 512;
export const MIRROR_ZOOM_MIN = 0.25;
export const MIRROR_ZOOM_MAX = 8;
/** Empty margin around the canvas when it is fitted into the panel */
export const MIRROR_FIT_PADDING = 8;

export interface MirrorViewState {
  /** 1 = fit the whole canvas in the panel */
  zoom: number;
  /** Offset of the canvas centre from the panel centre, in CSS pixels */
  panX: number;
  panY: number;
  flipX: boolean;
}

export const DEFAULT_MIRROR_VIEW: MirrorViewState = Object.freeze({ zoom: 1, panX: 0, panY: 0, flipX: false });

export interface MirrorSize { w: number; h: number }
export interface MirrorPoint { x: number; y: number }

/** Delay before the next proxy refresh may run */
export const mirrorRefreshDelay = (lastRefreshMs: number, nowMs: number, intervalMs = MIRROR_REFRESH_MS) =>
  Math.max(0, intervalMs - (nowMs - lastRefreshMs));

export const clampMirrorZoom = (zoom: number) =>
  Number.isFinite(zoom) ? Math.min(MIRROR_ZOOM_MAX, Math.max(MIRROR_ZOOM_MIN, zoom)) : 1;

/** Scale that fits the whole canvas into the panel */
export function mirrorFitScale(view: MirrorSize, canvas: MirrorSize, padding = MIRROR_FIT_PADDING): number {
  if (canvas.w <= 0 || canvas.h <= 0) return 1;
  const w = Math.max(1, view.w - padding * 2);
  const h = Math.max(1, view.h - padding * 2);
  return Math.max(1e-4, Math.min(w / canvas.w, h / canvas.h));
}

/**
 * Canvas → panel transform as a 2D matrix (a, 0, 0, d, e, f): screen = (a·x + e, d·y + f).
 * a is negative when the view is flipped horizontally.
 */
export function computeMirrorTransform(view: MirrorSize, canvas: MirrorSize, state: MirrorViewState) {
  const scale = mirrorFitScale(view, canvas) * clampMirrorZoom(state.zoom);
  const a = (state.flipX ? -1 : 1) * scale;
  const d = scale;
  const e = view.w / 2 + state.panX - (a * canvas.w) / 2;
  const f = view.h / 2 + state.panY - (d * canvas.h) / 2;
  return { a, d, e, f, scale };
}

export function mirrorCanvasToScreen(view: MirrorSize, canvas: MirrorSize, state: MirrorViewState, p: MirrorPoint): MirrorPoint {
  const { a, d, e, f } = computeMirrorTransform(view, canvas, state);
  return { x: a * p.x + e, y: d * p.y + f };
}

export function mirrorScreenToCanvas(view: MirrorSize, canvas: MirrorSize, state: MirrorViewState, p: MirrorPoint): MirrorPoint {
  const { a, d, e, f } = computeMirrorTransform(view, canvas, state);
  return { x: (p.x - e) / a, y: (p.y - f) / d };
}

/** Zooms by `factor` keeping the canvas point under `anchor` (panel pixels) where it is */
export function zoomMirrorAt(
  view: MirrorSize, canvas: MirrorSize, state: MirrorViewState, factor: number, anchor: MirrorPoint,
): MirrorViewState {
  const zoom = clampMirrorZoom(state.zoom * factor);
  if (zoom === state.zoom) return state;
  const point = mirrorScreenToCanvas(view, canvas, state, anchor);
  const next = { ...state, zoom };
  const moved = mirrorCanvasToScreen(view, canvas, next, point);
  return { ...next, panX: state.panX + anchor.x - moved.x, panY: state.panY + anchor.y - moved.y };
}

/** Flipping mirrors the view around the panel centre, so what is under the centre stays there */
export function flipMirrorView(state: MirrorViewState): MirrorViewState {
  return { ...state, flipX: !state.flipX, panX: -state.panX };
}

export function panMirrorBy(state: MirrorViewState, dx: number, dy: number): MirrorViewState {
  return { ...state, panX: state.panX + dx, panY: state.panY + dy };
}

/** Composition guides in canvas coordinates: thirds, centre lines (the border is drawn separately) */
export function mirrorGuideLines(canvas: MirrorSize): Array<[MirrorPoint, MirrorPoint]> {
  const { w, h } = canvas;
  const lines: Array<[MirrorPoint, MirrorPoint]> = [];
  for (const t of [1 / 3, 1 / 2, 2 / 3]) {
    lines.push([{ x: w * t, y: 0 }, { x: w * t, y: h }]);
    lines.push([{ x: 0, y: h * t }, { x: w, y: h * t }]);
  }
  return lines;
}

// ---------------------------------------------------------------- Rec.709 value check

const SRGB_TO_LINEAR = (() => {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    lut[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }
  return lut;
})();

const LINEAR_STEPS = 4096;
const LINEAR_TO_SRGB = (() => {
  const lut = new Uint8Array(LINEAR_STEPS + 1);
  for (let i = 0; i <= LINEAR_STEPS; i++) {
    const c = i / LINEAR_STEPS;
    const v = c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
    lut[i] = Math.round(Math.min(1, Math.max(0, v)) * 255);
  }
  return lut;
})();

/** ITU-R BT.709 weights (sRGB shares the BT.709 primaries, so this is the CIE luminance Y) */
export const REC709_WEIGHTS = Object.freeze({ r: 0.2126, g: 0.7152, b: 0.0722 });

/** Relative luminance (0–1, linear light) of an 8-bit sRGB colour */
export function rec709Luminance(r: number, g: number, b: number): number {
  return REC709_WEIGHTS.r * SRGB_TO_LINEAR[r & 255] + REC709_WEIGHTS.g * SRGB_TO_LINEAR[g & 255] + REC709_WEIGHTS.b * SRGB_TO_LINEAR[b & 255];
}

/**
 * The grey (0–255, sRGB encoded) with the same luminance: the value a painter sees when checking
 * values. Computed in linear light, so pure blue reads dark (≈76) and pure yellow light (≈247).
 */
export function rec709Gray(r: number, g: number, b: number): number {
  const y = rec709Luminance(r, g, b);
  return LINEAR_TO_SRGB[Math.min(LINEAR_STEPS, Math.max(0, Math.round(y * LINEAR_STEPS)))];
}

/** In place: every pixel becomes its Rec.709 grey, alpha untouched */
export function applyRec709Grayscale(data: Uint8ClampedArray | Uint8Array): void {
  for (let i = 0; i + 3 < data.length; i += 4) {
    const gray = rec709Gray(data[i], data[i + 1], data[i + 2]);
    data[i] = gray;
    data[i + 1] = gray;
    data[i + 2] = gray;
  }
}

// ---------------------------------------------------------------- per-device toggles

export interface MirrorViewPrefs {
  grayscale: boolean;
  paper: boolean;
  guides: boolean;
}

export const MIRROR_PREFS_KEY = 'atelier_mirror_view_v1';
export const DEFAULT_MIRROR_PREFS: MirrorViewPrefs = Object.freeze({ grayscale: false, paper: true, guides: false });

export function loadMirrorPrefs(storage?: Pick<Storage, 'getItem'> | null): MirrorViewPrefs {
  try {
    const raw = storage?.getItem(MIRROR_PREFS_KEY);
    if (!raw) return { ...DEFAULT_MIRROR_PREFS };
    const parsed = JSON.parse(raw) as Partial<MirrorViewPrefs> | null;
    return {
      grayscale: typeof parsed?.grayscale === 'boolean' ? parsed.grayscale : DEFAULT_MIRROR_PREFS.grayscale,
      paper: typeof parsed?.paper === 'boolean' ? parsed.paper : DEFAULT_MIRROR_PREFS.paper,
      guides: typeof parsed?.guides === 'boolean' ? parsed.guides : DEFAULT_MIRROR_PREFS.guides,
    };
  } catch {
    return { ...DEFAULT_MIRROR_PREFS };
  }
}

export function saveMirrorPrefs(prefs: MirrorViewPrefs, storage?: Pick<Storage, 'setItem'> | null): void {
  try {
    storage?.setItem(MIRROR_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // storage blocked: the toggles just are not remembered
  }
}

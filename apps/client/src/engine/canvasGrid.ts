import { CANVAS_MAX_DIMENSION } from '@atelier/shared';
/**
 * 方格／六角網格: a display grid fixed to the canvas, kept per canvas and saved in the .lumina
 * (project.json `canvasGrid`; older versions ignore the field).
 */

export type CanvasGridKind = 'square' | 'hex';
export type CanvasGridLines = 'both' | 'horizontal' | 'vertical';

export interface CanvasGridConfig {
  enabled: boolean;
  kind: CanvasGridKind;
  /** square: cell size; hex: distance between opposite flat sides (px, canvas space) */
  size: number;
  /** square only: fainter lines inside each cell (1 = none) */
  subdivisions: number;
  /** square only: horizontal lines alone suit handwriting / dialogue baselines */
  lines: CanvasGridLines;
  offsetX: number;
  offsetY: number;
  color: string;
  opacity: number;
}

export const CANVAS_GRID_SIZE_MIN = 4;
export const CANVAS_GRID_SIZE_MAX = 2048;
export const CANVAS_GRID_MAX_SUBDIVISIONS = 10;
/** A grid line closer than this on screen is not drawn (minor lines first) */
export const CANVAS_GRID_MIN_SCREEN_GAP = 5;

export const DEFAULT_CANVAS_GRID: CanvasGridConfig = Object.freeze({
  enabled: false,
  kind: 'square',
  size: 100,
  subdivisions: 1,
  lines: 'both',
  offsetX: 0,
  offsetY: 0,
  color: '#3B82F6',
  opacity: 0.35,
}) as CanvasGridConfig;

const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function normalizeCanvasGrid(raw: unknown): CanvasGridConfig {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof CanvasGridConfig, unknown>>;
  const d = DEFAULT_CANVAS_GRID;
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : d.enabled,
    kind: src.kind === 'hex' ? 'hex' : 'square',
    size: clamp(num(src.size, d.size), CANVAS_GRID_SIZE_MIN, CANVAS_GRID_SIZE_MAX),
    subdivisions: clamp(Math.round(num(src.subdivisions, d.subdivisions)), 1, CANVAS_GRID_MAX_SUBDIVISIONS),
    lines: src.lines === 'horizontal' || src.lines === 'vertical' ? src.lines : 'both',
    offsetX: clamp(num(src.offsetX, d.offsetX), -CANVAS_MAX_DIMENSION, CANVAS_MAX_DIMENSION),
    offsetY: clamp(num(src.offsetY, d.offsetY), -CANVAS_MAX_DIMENSION, CANVAS_MAX_DIMENSION),
    color: typeof src.color === 'string' && /^#[0-9a-f]{6}$/i.test(src.color) ? src.color.toUpperCase() : d.color,
    opacity: clamp(num(src.opacity, d.opacity), 0.05, 1),
  };
}

export interface GridSegment { x1: number; y1: number; x2: number; y2: number }
export interface GridGeometry { major: GridSegment[]; minor: GridSegment[] }

export interface GridViewBounds {
  /** visible part of the canvas, canvas px */
  x: number; y: number; w: number; h: number;
  /** screen px per canvas px */
  zoom: number;
}

/** Positions o + k·step inside [lo, hi] */
function steps(lo: number, hi: number, origin: number, step: number): number[] {
  const out: number[] = [];
  const first = Math.ceil((lo - origin) / step);
  for (let k = first; origin + k * step <= hi + 1e-6; k++) out.push(origin + k * step);
  return out;
}

/**
 * Lines of the grid inside the visible part of the canvas, in canvas coordinates. Lines that
 * would sit closer than CANVAS_GRID_MIN_SCREEN_GAP on screen are left out (minor first, then all).
 */
export function canvasGridGeometry(config: CanvasGridConfig, canvasW: number, canvasH: number, view?: GridViewBounds): GridGeometry {
  const x0 = Math.max(0, view?.x ?? 0);
  const y0 = Math.max(0, view?.y ?? 0);
  const x1 = Math.min(canvasW, view ? view.x + view.w : canvasW);
  const y1 = Math.min(canvasH, view ? view.y + view.h : canvasH);
  const zoom = view?.zoom ?? 1;
  const out: GridGeometry = { major: [], minor: [] };
  if (x1 <= x0 || y1 <= y0) return out;
  const size = config.size;
  if (size * zoom < CANVAS_GRID_MIN_SCREEN_GAP) return out;
  if (config.kind === 'hex') {
    hexSegments(config, x0, y0, x1, y1, out.major);
    return out;
  }
  const minorStep = size / config.subdivisions;
  const showMinor = config.subdivisions > 1 && minorStep * zoom >= CANVAS_GRID_MIN_SCREEN_GAP;
  const vertical = config.lines !== 'horizontal';
  const horizontal = config.lines !== 'vertical';
  const push = (list: GridSegment[], axis: 'x' | 'y', at: number) => {
    list.push(axis === 'x' ? { x1: at, y1: y0, x2: at, y2: y1 } : { x1: x0, y1: at, x2: x1, y2: at });
  };
  const isMajor = (at: number, origin: number) => {
    const k = (at - origin) / size;
    return Math.abs(k - Math.round(k)) < 1e-6;
  };
  const step = showMinor ? minorStep : size;
  if (vertical) {
    for (const x of steps(x0, x1, config.offsetX, step)) push(isMajor(x, config.offsetX) ? out.major : out.minor, 'x', x);
  }
  if (horizontal) {
    for (const y of steps(y0, y1, config.offsetY, step)) push(isMajor(y, config.offsetY) ? out.major : out.minor, 'y', y);
  }
  return out;
}

/**
 * Flat-top hexagons whose flat sides are `size` apart: columns every 1.5·r, rows every size,
 * odd columns shifted down half a row (r = size / √3). Each cell contributes its top, upper-left
 * and lower-left edges, so shared edges are drawn once.
 */
function hexSegments(config: CanvasGridConfig, x0: number, y0: number, x1: number, y1: number, out: GridSegment[]) {
  const h = config.size;
  const r = h / Math.sqrt(3);
  const colStep = 1.5 * r;
  const firstCol = Math.floor((x0 - config.offsetX - r) / colStep) - 1;
  const lastCol = Math.ceil((x1 - config.offsetX + r) / colStep) + 1;
  for (let c = firstCol; c <= lastCol; c++) {
    const cx = config.offsetX + c * colStep;
    const shift = (c & 1) !== 0 ? h / 2 : 0;
    const firstRow = Math.floor((y0 - config.offsetY - shift - h) / h) - 1;
    const lastRow = Math.ceil((y1 - config.offsetY - shift + h) / h) + 1;
    for (let rIdx = firstRow; rIdx <= lastRow; rIdx++) {
      const cy = config.offsetY + shift + rIdx * h;
      // vertices: right, lower-right, lower-left, left, upper-left, upper-right
      const ulx = cx - r / 2; const urx = cx + r / 2; const ty = cy - h / 2; const by = cy + h / 2; const lx = cx - r;
      const edges: GridSegment[] = [
        { x1: ulx, y1: ty, x2: urx, y2: ty },
        { x1: lx, y1: cy, x2: ulx, y2: ty },
        { x1: lx, y1: cy, x2: ulx, y2: by },
      ];
      for (const e of edges) {
        const clipped = clipSegment(e, x0, y0, x1, y1);
        if (clipped) out.push(clipped);
      }
    }
  }
}

/** Liang–Barsky clip of a segment to a box */
export function clipSegment(s: GridSegment, x0: number, y0: number, x1: number, y1: number): GridSegment | null {
  const dx = s.x2 - s.x1;
  const dy = s.y2 - s.y1;
  let t0 = 0;
  let t1 = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [s.x1 - x0, x1 - s.x1, s.y1 - y0, y1 - s.y1];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return null;
      continue;
    }
    const t = q[i] / p[i];
    if (p[i] < 0) { if (t > t1) return null; if (t > t0) t0 = t; } else { if (t < t0) return null; if (t < t1) t1 = t; }
  }
  if (t1 - t0 < 1e-9 && (dx !== 0 || dy !== 0)) return null;
  return { x1: s.x1 + dx * t0, y1: s.y1 + dy * t0, x2: s.x1 + dx * t1, y2: s.y1 + dy * t1 };
}

/** One SVG path for many segments (a single element keeps the overlay cheap) */
export function gridSegmentsToPath(segs: readonly GridSegment[], toScreen: (x: number, y: number) => { x: number; y: number }): string {
  let d = '';
  for (const s of segs) {
    const a = toScreen(s.x1, s.y1);
    const b = toScreen(s.x2, s.y2);
    d += `M${a.x.toFixed(1)} ${a.y.toFixed(1)}L${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
  }
  return d;
}

// ── per-canvas storage ──
const STORE_KEY = 'atelier_canvas_grid_v1';
const STORE_LIMIT = 200;

function readAll(): Record<string, CanvasGridConfig & { t?: number }> {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORE_KEY) : null;
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function loadCanvasGrid(canvasId: string): CanvasGridConfig | null {
  const row = readAll()[canvasId];
  return row ? normalizeCanvasGrid(row) : null;
}

export function saveCanvasGrid(canvasId: string, config: CanvasGridConfig): void {
  try {
    const all = readAll();
    all[canvasId] = { ...normalizeCanvasGrid(config), t: Date.now() };
    const ids = Object.keys(all);
    if (ids.length > STORE_LIMIT) {
      ids.sort((a, b) => (all[a].t ?? 0) - (all[b].t ?? 0));
      for (const id of ids.slice(0, ids.length - STORE_LIMIT)) delete all[id];
    }
    localStorage.setItem(STORE_KEY, JSON.stringify(all));
  } catch {
    // storage full or unavailable: the grid still works for this session
  }
}

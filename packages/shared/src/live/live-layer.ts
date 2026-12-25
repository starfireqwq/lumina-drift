/**
 * Live layers (第四批): a raster layer that also carries a recipe in `meta.live`.
 *
 * The layer keeps its baked pixels like any raster layer, so old versions, the server and
 * PSD / KRA exports only ever see pixels. A version that knows the recipe redraws the layer
 * from it whenever its source changes and writes the result back (a "bake").
 *
 * - clone: shows another layer or folder, moved by an offset, optionally as an M×N array
 * - transform: a clone of a hidden 「（原圖）」 layer drawn through affine / perspective / mesh steps
 * - fill: a generated pattern (focus lines, speed lines, halftone, noise, paper)
 * - file: an image file (檔案物件): the original travels with the work, or only its name when it is linked
 */
import { isAttachmentHash } from '../canvas/layer-attachments';
import { normalizeLiveVideo, type LiveVideoParams } from './live-video';

export type LiveLayerKind = 'clone' | 'transform' | 'fill' | 'file';

/** cols × rows of an array clone */
export const LIVE_ARRAY_MAX_COPIES = 64;
/** A clone of a clone of a clone of a clone, no deeper */
export const LIVE_CHAIN_MAX_DEPTH = 4;
export const LIVE_TRANSFORM_MAX_STEPS = 8;
export const LIVE_WARP_MAX_GRID = 16;
export const LIVE_FILL_GENERATORS = ['focusLines', 'speedLines', 'halftone', 'noise', 'paper', 'gradient', 'pattern'] as const;
export type LiveFillGenerator = typeof LIVE_FILL_GENERATORS[number];

export interface LiveArray {
  cols: number;
  rows: number;
  /** Step between copies, canvas pixels (the content's size plus the gap) */
  gapX: number;
  gapY: number;
}

export interface LiveCloneParams {
  /** A layer or a folder */
  sourceId: string;
  offset: { x: number; y: number };
  array?: LiveArray;
}

export type LiveAffine = [number, number, number, number, number, number];

export type LiveTransformStep =
  /** x' = a·x + c·y + e, y' = b·x + d·y + f (canvas pixels) */
  | { kind: 'affine'; matrix: LiveAffine }
  /**
   * The source inside `bounds` is mapped through a grid×grid node grid: node i sits at
   * (points[2i], points[2i+1]) on the canvas and samples (uv[2i], uv[2i+1]) of `bounds`.
   * perspective = a 2×2 grid drawn projectively.
   */
  | {
    kind: 'warp';
    mode: 'mesh' | 'perspective';
    bounds: { x: number; y: number; width: number; height: number };
    grid: number;
    points: number[];
    uv: number[];
  };

/** How pixels are weighed when they are scaled, rotated or warped */
export const RESAMPLE_KINDS = ['cubic', 'sharp', 'linear', 'nearest'] as const;
export type ResampleKind = typeof RESAMPLE_KINDS[number];

export interface LiveTransformParams {
  sourceId: string;
  steps: LiveTransformStep[];
  /** Absent in layers made before 1.8.8: they keep the plain smoothing they were drawn with */
  resample?: ResampleKind;
}

export interface LiveFillParams {
  generator: LiveFillGenerator;
  /** The same seed draws the same lines on every computer */
  seed: number;
  color: string;
  params: Record<string, number | string | boolean>;
}

export interface LiveFileParams {
  /** Only the name, e.g. logo.png */
  fileName: string;
  /** From the .lumina's folder, when the image sits under it (forward slashes) */
  relativePath?: string;
  /** Fingerprint of the image as last loaded */
  contentHash: string;
  /** Image size in pixels */
  width: number;
  height: number;
  /** Where the image is; versions before 1.8.8 know only this (see `matrix`) */
  placement: { x: number; y: number; scale: number };
  /** Image pixels to canvas pixels; absent = `placement` */
  matrix?: LiveAffine;
  /** Absent = the plain smoothing of layers made before 1.8.8 */
  resample?: ResampleKind;
  /**
   * 檔案物件: the original file is kept with the work, cut into attachments in this order. Absent = the
   * layer only remembers where the file is.
   */
  parts?: string[];
  mime?: string;
  /** The file is a video: what is shown changes along the timeline */
  video?: LiveVideoParams;
  /** A video that is not kept with the work: a small copy of it, for every device without the file */
  preview?: string[];
}

/** The most pieces one original is cut into (each up to MAX_ATTACHMENT_BYTES) */
export const LIVE_FILE_MAX_PARTS = 8;

export interface LiveLayerBake {
  /** +1 on every bake */
  rev: number;
  /** liveFingerprint() of the pixels as baked: tells when another version drew on the layer */
  fingerprint: string;
  /** What was drawn (file layers): the same recipe over the same pixels needs no drawing when the work is opened */
  recipe?: string;
}

interface LiveBase {
  bake: LiveLayerBake;
  /** The recipe no longer drives the layer (drawn on by a version that ignores it, or the source is gone) */
  detached?: boolean;
  detachedReason?: 'edited' | 'source-missing';
}

export type LiveLayerMeta =
  | (LiveBase & { kind: 'clone'; params: LiveCloneParams })
  | (LiveBase & { kind: 'transform'; params: LiveTransformParams })
  | (LiveBase & { kind: 'fill'; params: LiveFillParams })
  | (LiveBase & { kind: 'file'; params: LiveFileParams });

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const finite = (value: unknown, fallback: number, min = -1e7, max = 1e7) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
const int = (value: unknown, fallback: number, min: number, max: number) => Math.round(finite(value, fallback, min, max));
const id = (value: unknown) => (typeof value === 'string' && value.length > 0 && value.length <= 128 ? value : null);
const COLOR = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;
const color = (value: unknown, fallback = '#000000') => (typeof value === 'string' && COLOR.test(value) ? value : fallback);

function normalizeArray(raw: unknown): LiveArray | undefined {
  if (!record(raw)) return undefined;
  let cols = int(raw.cols, 1, 1, LIVE_ARRAY_MAX_COPIES);
  let rows = int(raw.rows, 1, 1, LIVE_ARRAY_MAX_COPIES);
  while (cols * rows > LIVE_ARRAY_MAX_COPIES) {
    if (cols >= rows) cols--;
    else rows--;
  }
  if (cols * rows <= 1) return undefined;
  return { cols, rows, gapX: Math.round(finite(raw.gapX, 0, -1e5, 1e5)), gapY: Math.round(finite(raw.gapY, 0, -1e5, 1e5)) };
}

function normalizeClone(raw: Record<string, unknown>): LiveCloneParams | null {
  const sourceId = id(raw.sourceId);
  if (!sourceId) return null;
  const offset = record(raw.offset) ? raw.offset : {};
  const params: LiveCloneParams = {
    sourceId,
    offset: { x: Math.round(finite(offset.x, 0, -1e5, 1e5)), y: Math.round(finite(offset.y, 0, -1e5, 1e5)) },
  };
  const array = normalizeArray(raw.array);
  if (array) params.array = array;
  return params;
}

function numbers(raw: unknown, length: number, min = -1e6, max = 1e6): number[] | null {
  if (!Array.isArray(raw) || raw.length !== length) return null;
  const out: number[] = [];
  for (const value of raw) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    out.push(Math.min(max, Math.max(min, value)));
  }
  return out;
}

function affine(raw: unknown): LiveAffine | null {
  const m = numbers(raw, 6);
  return m && Math.abs(m[0] * m[3] - m[1] * m[2]) >= 1e-9 ? m as LiveAffine : null;
}

function normalizeStep(raw: unknown): LiveTransformStep | null {
  if (!record(raw)) return null;
  if (raw.kind === 'affine') {
    const matrix = affine(raw.matrix);
    return matrix && { kind: 'affine', matrix };
  }
  if (raw.kind === 'warp') {
    const mode = raw.mode === 'perspective' ? 'perspective' : raw.mode === 'mesh' ? 'mesh' : null;
    const grid = int(raw.grid, 0, 2, LIVE_WARP_MAX_GRID);
    if (!mode || grid < 2 || (mode === 'perspective' && grid !== 2) || !record(raw.bounds)) return null;
    const points = numbers(raw.points, grid * grid * 2);
    const uv = numbers(raw.uv, grid * grid * 2, 0, 1);
    const b = raw.bounds;
    const width = finite(b.width, 0, 0, 1e5);
    const height = finite(b.height, 0, 0, 1e5);
    if (!points || !uv || width < 1 || height < 1) return null;
    return { kind: 'warp', mode, bounds: { x: finite(b.x, 0), y: finite(b.y, 0), width, height }, grid, points, uv };
  }
  return null;
}

function normalizeFill(raw: Record<string, unknown>): LiveFillParams | null {
  const generator = LIVE_FILL_GENERATORS.find((g) => g === raw.generator);
  if (!generator) return null;
  const params: Record<string, number | string | boolean> = {};
  if (record(raw.params)) {
    let count = 0;
    for (const [key, value] of Object.entries(raw.params)) {
      if (count >= 32 || key.length > 32) break;
      const maxStrLen = key === 'stopsJson' ? 8192 : 64;
      if (typeof value === 'number' && Number.isFinite(value)) params[key] = value;
      else if (typeof value === 'boolean') params[key] = value;
      else if (typeof value === 'string' && value.length <= maxStrLen) params[key] = value;
      else continue;
      count++;
    }
  }
  return { generator, seed: int(raw.seed, 1, 0, 0x7fffffff), color: color(raw.color), params };
}

function normalizeFile(raw: Record<string, unknown>): LiveFileParams | null {
  const fileName = typeof raw.fileName === 'string' ? raw.fileName.split(/[\\/]/).pop()!.slice(0, 255) : '';
  if (!fileName) return null;
  const placement = record(raw.placement) ? raw.placement : {};
  const params: LiveFileParams = {
    fileName,
    contentHash: typeof raw.contentHash === 'string' ? raw.contentHash.slice(0, 64) : '',
    width: int(raw.width, 1, 1, 65536),
    height: int(raw.height, 1, 1, 65536),
    placement: {
      x: finite(placement.x, 0, -1e5, 1e5),
      y: finite(placement.y, 0, -1e5, 1e5),
      scale: finite(placement.scale, 1, 0.001, 1000),
    },
  };
  const rel = typeof raw.relativePath === 'string' ? normalizeRelativePath(raw.relativePath) : null;
  if (rel) params.relativePath = rel;
  const matrix = affine(raw.matrix);
  if (matrix) params.matrix = matrix;
  const resample = RESAMPLE_KINDS.find((kind) => kind === raw.resample);
  if (resample) params.resample = resample;
  if (Array.isArray(raw.parts) && raw.parts.length && raw.parts.length <= LIVE_FILE_MAX_PARTS && raw.parts.every(isAttachmentHash)) {
    params.parts = [...raw.parts];
  }
  if ((params.parts || raw.video) && typeof raw.mime === 'string' && /^(image|video)\/[\w.+-]{1,60}$/.test(raw.mime)) params.mime = raw.mime;
  const video = normalizeLiveVideo(raw.video);
  if (video) {
    params.video = video;
    if (Array.isArray(raw.preview) && raw.preview.length && raw.preview.length <= LIVE_FILE_MAX_PARTS && raw.preview.every(isAttachmentHash)) params.preview = [...raw.preview];
  }
  return params;
}

/** Image pixels to canvas pixels */
export function liveFileMatrix({ matrix, placement }: Pick<LiveFileParams, 'matrix' | 'placement'>): LiveAffine {
  return matrix ?? [placement.scale, 0, 0, placement.scale, placement.x, placement.y];
}

/**
 * The same image put somewhere else. A size or a turn that is a rounding error away from the original
 * pixels lands on them, so 10 % and back is the picture as it was.
 */
export function placeLiveFile(params: LiveFileParams, matrix: LiveAffine): LiveFileParams {
  let [a, b, c, d, e, f] = matrix;
  const near = 0.25 / Math.max(params.width, params.height);
  const whole = [a, b, c, d].map(Math.round);
  if ([a, b, c, d].every((v, i) => Math.abs(whole[i]) <= 1 && Math.abs(v - whole[i]) < near) && Math.abs(whole[0] * whole[3] - whole[1] * whole[2]) === 1) {
    [a, b, c, d] = whole.map((v) => v || 0); // no -0
    e = Math.round(e) || 0;
    f = Math.round(f) || 0;
  }
  return {
    ...params,
    matrix: [a, b, c, d, e, f],
    placement: { x: e, y: f, scale: Math.min(1000, Math.max(0.001, Math.sqrt(Math.abs(a * d - b * c)))) },
  };
}

/** The corners of the image on the canvas, clockwise from its top left */
export function liveFileCorners(params: LiveFileParams): Array<{ x: number; y: number }> {
  const [a, b, c, d, e, f] = liveFileMatrix(params);
  const { width: w, height: h } = params;
  return [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => ({ x: a * x + c * y + e, y: b * x + d * y + f }));
}

/** The recipe after everything on the canvas moved by dx, dy and the canvas may have another size; null = the same */
export function movedLiveLayer(live: LiveLayerMeta, dx: number, dy: number): LiveLayerMeta {
  // The fingerprint is measured on the canvas as it was
  const bake = { ...live.bake, fingerprint: '' };
  if (live.kind === 'file') {
    const [a, b, c, d, e, f] = liveFileMatrix(live.params);
    return { ...live, bake, params: { ...live.params, ...(live.params.matrix ? { matrix: [a, b, c, d, e + dx, f + dy] as LiveAffine } : {}), placement: { ...live.params.placement, x: live.params.placement.x + dx, y: live.params.placement.y + dy } } };
  }
  if (live.kind === 'transform') {
    const steps = live.params.steps.map((step): LiveTransformStep => {
      if (step.kind === 'affine') {
        const [a, b, c, d, e, f] = step.matrix;
        return { kind: 'affine', matrix: [a, b, c, d, e + dx - a * dx - c * dy, f + dy - b * dx - d * dy] };
      }
      return { ...step, bounds: { ...step.bounds, x: step.bounds.x + dx, y: step.bounds.y + dy }, points: step.points.map((v, i) => v + (i % 2 ? dy : dx)) };
    });
    return { ...live, bake, params: { ...live.params, steps } };
  }
  return { ...live, bake };
}

/** A path below the project's folder: forward slashes, no drive, no leading slash, no "..". Else null */
export function normalizeRelativePath(path: string): string | null {
  const parts = path.replace(/\\/g, '/').split('/').filter((part) => part && part !== '.');
  if (!parts.length || parts.length > 32 || /^[a-zA-Z]:$/.test(parts[0]) || path.startsWith('/') || path.startsWith('\\')) return null;
  if (parts.some((part) => part === '..' || part.length > 255)) return null;
  return parts.join('/');
}

/** meta.live as stored, or null when it is not a usable recipe (the layer is then an ordinary raster layer) */
export function normalizeLiveLayerMeta(raw: unknown): LiveLayerMeta | null {
  if (!record(raw)) return null;
  const params = record(raw.params) ? raw.params : null;
  if (!params) return null;
  const bakeRaw = record(raw.bake) ? raw.bake : {};
  const bake: LiveLayerBake = {
    rev: int(bakeRaw.rev, 0, 0, 0x7fffffff),
    fingerprint: typeof bakeRaw.fingerprint === 'string' ? bakeRaw.fingerprint.slice(0, 16_384) : '',
  };
  if (typeof bakeRaw.recipe === 'string') bake.recipe = bakeRaw.recipe.slice(0, 64);
  const base: LiveBase = { bake };
  if (raw.detached === true) {
    base.detached = true;
    base.detachedReason = raw.detachedReason === 'source-missing' ? 'source-missing' : 'edited';
  }
  switch (raw.kind) {
    case 'clone': {
      const p = normalizeClone(params);
      return p ? { ...base, kind: 'clone', params: p } : null;
    }
    case 'transform': {
      const sourceId = id(params.sourceId);
      if (!sourceId || !Array.isArray(params.steps)) return null;
      const steps = params.steps.slice(0, LIVE_TRANSFORM_MAX_STEPS).map(normalizeStep);
      if (steps.some((s) => !s)) return null;
      const resample = RESAMPLE_KINDS.find((kind) => kind === params.resample);
      return { ...base, kind: 'transform', params: { sourceId, steps: steps as LiveTransformStep[], ...(resample && { resample }) } };
    }
    case 'fill': {
      const p = normalizeFill(params);
      return p ? { ...base, kind: 'fill', params: p } : null;
    }
    case 'file': {
      const p = normalizeFile(params);
      return p ? { ...base, kind: 'file', params: p } : null;
    }
    default:
      return null;
  }
}

/** The layer the recipe reads from (clone and transform), else null */
export function liveSourceId(live: LiveLayerMeta | null | undefined): string | null {
  if (!live || live.detached) return null;
  return live.kind === 'clone' || live.kind === 'transform' ? live.params.sourceId : null;
}

interface LiveGraphLayer {
  id: string;
  parentId?: string | null;
  meta?: { live?: unknown } | null;
}

/**
 * Why `layerId` may not read from `sourceId`: itself, a folder it sits in (it would draw
 * itself), a source that (through other clones) reads from it, or a chain deeper than
 * LIVE_CHAIN_MAX_DEPTH. null = allowed.
 */
export function liveSourceProblem(
  layers: readonly LiveGraphLayer[],
  layerId: string,
  sourceId: string,
): 'self' | 'ancestor' | 'cycle' | 'depth' | 'missing' | null {
  if (layerId === sourceId) return 'self';
  const byId = new Map(layers.map((l) => [l.id, l]));
  if (!byId.has(sourceId)) return 'missing';
  for (let p = byId.get(layerId)?.parentId ?? null, guard = 0; p && guard < 256; p = byId.get(p)?.parentId ?? null, guard++) {
    if (p === sourceId) return 'ancestor';
  }
  // Everything the source reads from: itself, its descendants (a folder) and their sources, transitively
  const children = new Map<string, string[]>();
  for (const l of layers) {
    if (!l.parentId) continue;
    const list = children.get(l.parentId);
    if (list) list.push(l.id);
    else children.set(l.parentId, [l.id]);
  }
  const depthOf = (start: string, seen: Set<string>): number | 'cycle' => {
    if (start === layerId) return 'cycle';
    if (seen.has(start)) return 0;
    seen.add(start);
    let deepest = 0;
    const stack = [start];
    const members: string[] = [];
    while (stack.length) {
      const next = stack.pop()!;
      members.push(next);
      for (const child of children.get(next) ?? []) stack.push(child);
    }
    for (const member of members) {
      if (member === layerId) return 'cycle';
      const src = liveSourceId(normalizeLiveLayerMeta(byId.get(member)?.meta?.live));
      if (!src || !byId.has(src)) continue;
      const d = depthOf(src, seen);
      if (d === 'cycle') return 'cycle';
      deepest = Math.max(deepest, d + 1);
    }
    return deepest;
  };
  const depth = depthOf(sourceId, new Set());
  if (depth === 'cycle') return 'cycle';
  return depth + 1 > LIVE_CHAIN_MAX_DEPTH ? 'depth' : null;
}

/** Top-left of each array copy relative to the source (row-major); one copy without an array */
export function liveArrayOffsets(params: Pick<LiveCloneParams, 'offset' | 'array'>): Array<{ x: number; y: number }> {
  const out: Array<{ x: number; y: number }> = [];
  const cols = params.array?.cols ?? 1;
  const rows = params.array?.rows ?? 1;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      out.push({ x: params.offset.x + c * (params.array?.gapX ?? 0), y: params.offset.y + r * (params.array?.gapY ?? 0) });
    }
  }
  return out;
}

// ---- Fingerprint ----------------------------------------------------------------------------
//
// Pixels go through the GPU (premultiplied alpha) on the way to a file, so an exact hash would
// change without anyone drawing. The fingerprint is a coarse grid of mean alpha and mean
// premultiplied grey instead: a new stroke moves a cell by several levels, a round trip by none.

const FP_MAX_CELLS = 48;
const FP_CELL_PX = 128;

export function liveFingerprintGrid(width: number, height: number): { cols: number; rows: number } {
  return {
    cols: Math.max(1, Math.min(FP_MAX_CELLS, Math.ceil(width / FP_CELL_PX))),
    rows: Math.max(1, Math.min(FP_MAX_CELLS, Math.ceil(height / FP_CELL_PX))),
  };
}

/** Accumulates premultiplied RGBA regions of a width × height layer into a fingerprint */
export class LiveFingerprintBuilder {
  readonly cols: number;
  readonly rows: number;
  private readonly alpha: Float64Array;
  private readonly grey: Float64Array;
  constructor(readonly width: number, readonly height: number) {
    const grid = liveFingerprintGrid(width, height);
    this.cols = grid.cols;
    this.rows = grid.rows;
    this.alpha = new Float64Array(this.cols * this.rows);
    this.grey = new Float64Array(this.cols * this.rows);
  }

  /** Premultiplied RGBA of the canvas rect (x, y, w, h) */
  add(rgba: Uint8Array, x: number, y: number, w: number, h: number): void {
    const cellOfX = new Int32Array(w);
    for (let i = 0; i < w; i++) {
      const px = x + i;
      cellOfX[i] = px < 0 || px >= this.width ? -1 : Math.min(this.cols - 1, Math.floor((px * this.cols) / this.width));
    }
    for (let j = 0; j < h; j++) {
      const py = y + j;
      if (py < 0 || py >= this.height) continue;
      const rowBase = Math.min(this.rows - 1, Math.floor((py * this.rows) / this.height)) * this.cols;
      let o = j * w * 4;
      for (let i = 0; i < w; i++, o += 4) {
        const a = rgba[o + 3];
        const cx = cellOfX[i];
        if (!a || cx < 0) continue;
        this.alpha[rowBase + cx] += a;
        this.grey[rowBase + cx] += (rgba[o] * 77 + rgba[o + 1] * 150 + rgba[o + 2] * 29) >> 8;
      }
    }
  }

  /** Sums from liveFingerprintCellSums (a cache of one tile's share) */
  addCell(index: number, alphaSum: number, greySum: number): void {
    if (index < 0 || index >= this.alpha.length) return;
    this.alpha[index] += alphaSum;
    this.grey[index] += greySum;
  }

  finish(): string {
    const n = this.cols * this.rows;
    const bytes = new Uint8Array(n * 2);
    for (let r = 0; r < this.rows; r++) {
      const y0 = Math.floor((r * this.height) / this.rows);
      const y1 = Math.floor(((r + 1) * this.height) / this.rows);
      for (let c = 0; c < this.cols; c++) {
        const x0 = Math.floor((c * this.width) / this.cols);
        const x1 = Math.floor(((c + 1) * this.width) / this.cols);
        const area = Math.max(1, (x1 - x0) * (y1 - y0));
        const i = r * this.cols + c;
        bytes[i] = Math.round(this.alpha[i] / area);
        bytes[n + i] = Math.round(this.grey[i] / area);
      }
    }
    return `${this.cols}x${this.rows}:${toBase64(bytes)}`;
  }
}

/** One region's share of a width × height fingerprint: cell index → [alpha sum, grey sum] */
export function liveFingerprintCellSums(
  width: number, height: number, rgba: Uint8Array, x: number, y: number, w: number, h: number,
): Map<number, [number, number]> {
  const { cols, rows } = liveFingerprintGrid(width, height);
  const out = new Map<number, [number, number]>();
  for (let j = 0; j < h; j++) {
    const py = y + j;
    if (py < 0 || py >= height) continue;
    const rowBase = Math.min(rows - 1, Math.floor((py * rows) / height)) * cols;
    let o = j * w * 4;
    let lastCell = -1;
    let entry: [number, number] | undefined;
    for (let i = 0; i < w; i++, o += 4) {
      const a = rgba[o + 3];
      const px = x + i;
      if (!a || px < 0 || px >= width) continue;
      const cell = rowBase + Math.min(cols - 1, Math.floor((px * cols) / width));
      if (cell !== lastCell) {
        entry = out.get(cell);
        if (!entry) out.set(cell, (entry = [0, 0]));
        lastCell = cell;
      }
      entry![0] += a;
      entry![1] += (rgba[o] * 77 + rgba[o + 1] * 150 + rgba[o + 2] * 29) >> 8;
    }
  }
  return out;
}

/**
 * True when two fingerprints describe the same pixels (each cell within `tolerance` levels).
 * An empty stored fingerprint (never baked) matches anything.
 */
export function liveFingerprintsMatch(stored: string, current: string, tolerance = 2): boolean {
  if (!stored) return true;
  if (stored === current) return true;
  const a = parseFingerprint(stored);
  const b = parseFingerprint(current);
  if (!a || !b || a.cols !== b.cols || a.rows !== b.rows || a.bytes.length !== b.bytes.length) return false;
  for (let i = 0; i < a.bytes.length; i++) if (Math.abs(a.bytes[i] - b.bytes[i]) > tolerance) return false;
  return true;
}

function parseFingerprint(value: string): { cols: number; rows: number; bytes: Uint8Array } | null {
  const m = /^(\d+)x(\d+):(.*)$/.exec(value);
  if (!m) return null;
  const bytes = fromBase64(m[3]);
  return bytes ? { cols: Number(m[1]), rows: Number(m[2]), bytes } : null;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
    out += i + 1 < bytes.length ? B64[(n >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? B64[n & 63] : '=';
  }
  return out;
}

function fromBase64(text: string): Uint8Array | null {
  const clean = text.replace(/=+$/, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let bits = 0;
  let value = 0;
  let o = 0;
  for (const ch of clean) {
    const v = B64.indexOf(ch);
    if (v < 0) return null;
    value = (value << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (value >> bits) & 255;
    }
  }
  return out.subarray(0, o);
}

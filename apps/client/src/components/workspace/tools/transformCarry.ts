import { Matrix } from 'pixi.js';

interface Kept {
  /** The pixels as they were before the first transform */
  source: HTMLCanvasElement;
  /** Maps `source`, in units from its centre, to where it is on the canvas now */
  place: Matrix;
  /** Layer version right after it was drawn: anything else painted there ends the run */
  version: number;
  /** First and last painted pixel of every row; read when the box is measured */
  rows?: Int32Array;
}

type Bounds = { minX: number; minY: number; maxX: number; maxY: number };

/** A move, a flip or a quarter turn lands on whole pixels, so it changes no colour */
export function onWholePixels(place: Matrix, width: number, height: number): Matrix {
  const { a, b, c, d, tx, ty } = place;
  if ([a, b, c, d].some((v) => Math.min(Math.abs(v), Math.abs(Math.abs(v) - 1)) > 1e-6)) return place;
  const [ra, rb, rc, rd] = [a, b, c, d].map(Math.round);
  const dx = (ra * width + rc * height) / 2, dy = (rb * width + rd * height) / 2;
  return new Matrix(ra, rb, rc, rd, Math.round(tx - dx) + dx, Math.round(ty - dy) + dy);
}

/** First and last painted pixel of every row (last < first: none) */
export function paintedRows(data: Uint8ClampedArray, width: number, height: number): Int32Array {
  const rows = new Int32Array(height * 2);
  for (let y = 0; y < height; y++) {
    let first = 0, last = width - 1;
    while (first < width && !data[(y * width + first) * 4 + 3]) first++;
    while (last > first && !data[(y * width + last) * 4 + 3]) last--;
    rows[y * 2] = first;
    rows[y * 2 + 1] = first === width ? -1 : last;
  }
  return rows;
}

/** Exact bounds of the painted pixels after `place` (which maps units from the picture's centre) */
export function placedBounds(rows: Int32Array, width: number, height: number, { a, b, c, d, tx, ty }: Matrix): Bounds | null {
  const out = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (let y = 0; y < height; y++) {
    if (rows[y * 2 + 1] < rows[y * 2]) continue;
    for (const px of [rows[y * 2] - width / 2, rows[y * 2 + 1] + 1 - width / 2]) {
      for (const py of [y - height / 2, y + 1 - height / 2]) {
        const x = a * px + c * py + tx, v = b * px + d * py + ty;
        if (x < out.minX) out.minX = x;
        if (x > out.maxX) out.maxX = x;
        if (v < out.minY) out.minY = v;
        if (v > out.maxY) out.maxY = v;
      }
    }
  }
  return out.minX <= out.maxX ? out : null;
}

/**
 * Transforms of the same untouched layer start again from its original pixels, so ten small ones look
 * like a single one, and what went past the edge of the canvas can be brought back.
 */
export class TransformCarry {
  private kept = new Map<string, Kept>();
  private lifted = new Map<string, { source: HTMLCanvasElement; before: Matrix }>();

  /** Layers whose every pixel was taken: only those can later start again from the kept ones */
  private whole = new Set<string>();

  constructor(private readonly maxPixels: () => number) {}

  /**
   * A transform of `layerId` takes its pixels now. `center` is the middle of the rectangle it takes
   * them from; `version` is the layer's before that; `part` when only a selection is taken.
   */
  lift(layerId: string, version: number, center: { x: number; y: number }, part: boolean): void {
    this.lifted.delete(layerId);
    const kept = this.kept.get(layerId);
    if (kept && (part || kept.version !== version)) this.drop(layerId);
    if (part) this.whole.delete(layerId);
    else this.whole.add(layerId);
    if (!kept || !this.kept.has(layerId)) return;
    const { a, b, c, d, tx, ty } = kept.place;
    this.lifted.set(layerId, { source: kept.source, before: new Matrix(a, b, c, d, tx - center.x, ty - center.y) });
  }

  /** What to draw instead of the lifted `source`, and where */
  resolve(layerId: string, source: HTMLCanvasElement, place: Matrix): { source: HTMLCanvasElement; place: Matrix } {
    const run = this.lifted.get(layerId);
    return run ? { source: run.source, place: place.clone().append(run.before) } : { source, place };
  }

  /** `source` was drawn at `place`; `version` is the layer's after that */
  keep(layerId: string, source: HTMLCanvasElement, place: Matrix, version: number): void {
    // Part of the layer, or something pasted onto it: the rest of the layer is not in `source`
    if (!this.whole.delete(layerId)) {
      this.drop(layerId);
      return;
    }
    const old = this.kept.get(layerId);
    this.lifted.delete(layerId);
    this.kept.delete(layerId);
    if (old && old.source !== source) old.source.width = old.source.height = 0;
    const size = source.width * source.height;
    let room = this.maxPixels() - size;
    if (room < 0) return;
    // The newest stay
    for (const [id, one] of [...this.kept].reverse()) {
      room -= one.source.width * one.source.height;
      if (room < 0) this.drop(id);
    }
    this.kept.set(layerId, { source, place, version, rows: old?.source === source ? old.rows : undefined });
  }

  /** `step` counts as a change of the layer but leaves its pixels alone (saving the before state) */
  through(layerId: string, version: () => number, step: () => void): void {
    const one = this.kept.get(layerId);
    const same = one && one.version === version();
    step();
    if (same) one.version = version();
  }

  /** Where the picture of a layer that can go on from its original pixels is, to a fraction of a pixel */
  bounds(layerId: string, version: number): Bounds | null {
    const one = this.kept.get(layerId);
    if (!one || one.version !== version) return null;
    const { width, height } = one.source;
    if (!one.rows) {
      const paint = one.source.getContext('2d');
      if (!paint || !width || !height) return null;
      one.rows = paintedRows(paint.getImageData(0, 0, width, height).data, width, height);
    }
    return placedBounds(one.rows, width, height, one.place);
  }

  owns(source: HTMLCanvasElement): boolean {
    for (const one of this.kept.values()) if (one.source === source) return true;
    return false;
  }

  drop(layerId: string): void {
    const one = this.kept.get(layerId);
    this.kept.delete(layerId);
    this.lifted.delete(layerId);
    this.whole.delete(layerId);
    if (one) one.source.width = one.source.height = 0;
  }

  /** Drops what can no longer be used */
  dropStale(version: (layerId: string) => number): void {
    for (const [id, one] of [...this.kept]) if (!this.lifted.has(id) && version(id) !== one.version) this.drop(id);
  }

  clear(): void {
    for (const id of [...this.kept.keys()]) this.drop(id);
    this.lifted.clear();
    this.whole.clear();
  }

  get size(): number {
    return this.kept.size;
  }
}

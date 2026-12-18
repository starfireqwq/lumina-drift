/**
 * Pixel-perfect strokes (像素完美) for 1 px aliased pencils, as pixel-art editors do it: a freehand
 * line drawn pixel by pixel leaves "L" corners where it steps sideways and then up. The corner pixel
 * makes the line look 2 px thick there, so it is dropped when the pixel before and the pixel after it
 * touch diagonally.
 *
 * Works on the stroke engine's packed dabs ([x, y, size, …] × `stride`), one stroke at a time. Each
 * dab is moved to the centre of its pixel and repeats of the same pixel are skipped. The last pixel is
 * held back until the next one shows whether it is a corner, so call `flush` at the end of the stroke.
 */
export class PixelPerfectFilter {
  private pending: number[] | null = null;
  private pendingCell: [number, number] | null = null;
  private prevCell: [number, number] | null = null;

  constructor(private readonly stride: number) {}

  reset() {
    this.pending = null;
    this.pendingCell = null;
    this.prevCell = null;
  }

  /** Filters a batch of packed dabs; returns the dabs to draw now. */
  push(dabs: ArrayLike<number>, out: number[] = []): number[] {
    const { stride } = this;
    for (let offset = 0; offset + stride <= dabs.length; offset += stride) {
      const cx = Math.floor(dabs[offset]);
      const cy = Math.floor(dabs[offset + 1]);
      const pending = this.pendingCell;
      if (pending && pending[0] === cx && pending[1] === cy) continue;
      const dab = Array.from({ length: stride }, (_, k) => dabs[offset + k]);
      dab[0] = cx + 0.5;
      dab[1] = cy + 0.5;
      if (pending && this.pending) {
        const prev = this.prevCell;
        const corner = prev !== null
          && Math.abs(cx - prev[0]) === 1 && Math.abs(cy - prev[1]) === 1
          && Math.abs(pending[0] - prev[0]) + Math.abs(pending[1] - prev[1]) === 1
          && Math.abs(pending[0] - cx) + Math.abs(pending[1] - cy) === 1;
        if (!corner) {
          out.push(...this.pending);
          this.prevCell = pending;
        }
      }
      this.pending = dab;
      this.pendingCell = [cx, cy];
    }
    return out;
  }

  /** The held-back last pixel of the stroke (call once at pen-up). */
  flush(out: number[] = []): number[] {
    if (this.pending) out.push(...this.pending);
    this.reset();
    return out;
  }
}

// Decode and disk waits can span several frames. Favor the faster quartile
// without letting a single short sample dictate the steady-state cadence.
export function estimateFrameIntervalMs(deltasMs: readonly number[]): number {
  const samples = deltasMs.filter(ms => ms > 0 && ms <= 100).sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 4)] ?? 1000 / 60;
}

export class HydrateFrameTracker {
  private last?: number;
  private deltas: number[] = [];

  record(now: number): number {
    const delta = now - (this.last ?? now);
    this.last = now;
    if (delta > 0 && delta <= 100) {
      this.deltas.push(delta);
      if (this.deltas.length > 12) this.deltas.shift();
    }
    return estimateFrameIntervalMs(this.deltas);
  }
}

export function computeAdaptiveHydrateBudgetMs({
  frameIntervalMs, isConstrained, isActivelyDrawing, gpuPressureRatio,
}: {
  frameIntervalMs: number;
  isConstrained: boolean;
  isActivelyDrawing: boolean;
  gpuPressureRatio: number;
}): number {
  const [min, base, max] = frameIntervalMs <= 10.5 ? [1, 1.5, 2]
    : frameIntervalMs <= 13 ? [1.2, 2, 2.5] : [2, 3.2, 4];
  if (isActivelyDrawing || gpuPressureRatio >= 0.85) return min;
  if (isConstrained) return frameIntervalMs <= 13 ? min : 2.2;
  return gpuPressureRatio < 0.4 ? max : base;
}

export function computeDiskRestoreConcurrency(isConstrained: boolean, frameIntervalMs: number): number {
  if (isConstrained) return frameIntervalMs <= 10.5 ? 2 : 3;
  return frameIntervalMs <= 13 ? 4 : 6;
}

export function sortHydrateTilesByPriority<T extends { col: number; row: number }>(
  tiles: T[], focusCol: number, focusRow: number, dirX: number, dirY: number,
): T[] {
  const distance = (t: T) => (t.col - focusCol) ** 2 + (t.row - focusRow) ** 2;
  return tiles.sort((a, b) => distance(a) - distance(b) ||
    (b.col - a.col) * dirX + (b.row - a.row) * dirY);
}

export function createTrailingThrottle<T>(send: (value: T) => void, intervalMs: number, now = () => performance.now()) {
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let latest: T;
  const flush = () => {
    timer = undefined;
    const time = now();
    const remaining = last + intervalMs - time;
    if (remaining > 0) {
      timer = setTimeout(flush, Math.ceil(remaining));
      return;
    }
    last = time;
    send(latest);
  };
  return {
    push(value: T) {
      latest = value;
      if (timer === undefined) flush();
    },
    cancel() {
      clearTimeout(timer);
      timer = undefined;
    },
  };
}

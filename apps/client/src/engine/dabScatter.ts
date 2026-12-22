import { evaluateDynamicChannel, MAX_DAB_COUNT, type BrushDynamicChannel } from '@atelier/shared';

/** How many stamps land at this step: the brush's count, thinned by pressure, tilt, speed or chance */
export function dabsPerStep(
  count: number | undefined, channel: BrushDynamicChannel | undefined,
  input: { pressure: number; tilt: number; velocity: number; rand: number },
): number {
  const most = Math.max(1, Math.min(MAX_DAB_COUNT, Math.round(count ?? 1)));
  if (most === 1 || !channel) return most;
  return Math.max(1, Math.round(most * evaluateDynamicChannel(channel, input, 1)));
}

/** One stamp moved off the stroke: across it, and with `both` along it as well */
export function scatterDab<T extends { x: number; y: number; size: number; angle: number }>(
  dab: T, strokeAngle: number, scatter: number, both: boolean,
  across: () => number = Math.random, along: () => number = Math.random, turn: () => number = Math.random,
): T {
  if (!(scatter > 0)) return dab;
  const side = (across() - 0.5) * 4 * scatter * dab.size;
  const forward = both ? (along() - 0.5) * 4 * scatter * dab.size : 0;
  const cos = Math.cos(strokeAngle), sin = Math.sin(strokeAngle);
  return {
    ...dab,
    x: dab.x + cos * forward - sin * side,
    y: dab.y + sin * forward + cos * side,
    angle: dab.angle + (turn() - 0.5) * Math.PI * scatter,
  };
}

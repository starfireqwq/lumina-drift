function clampOpacityPercent(value: number): number {
  return Math.min(100, Math.max(0, value));
}

export function stepLayerOpacityPercent(percent: number, direction: -1 | 1, shiftKey: boolean): number {
  return clampOpacityPercent(percent + direction * (shiftKey ? 10 : 1));
}

export function parseLayerOpacityPercent(value: string, fallback: number): number {
  const trimmed = value.trim();
  return /^[+-]?\d+$/.test(trimmed) ? clampOpacityPercent(Number(trimmed)) : fallback;
}

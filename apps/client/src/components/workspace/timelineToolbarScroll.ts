export interface HorizontalScrollHints {
  canScrollLeft: boolean;
  canScrollRight: boolean;
  hasOverflow: boolean;
}

export function computeHorizontalScrollHints(
  scrollLeft: number,
  clientWidth: number,
  scrollWidth: number,
  threshold = 2,
): HorizontalScrollHints {
  const tolerance = Number.isFinite(threshold) ? Math.max(0, threshold) : 2;
  const max = scrollWidth - clientWidth;
  if (!Number.isFinite(max) || clientWidth <= 0 || max <= tolerance) {
    return { canScrollLeft: false, canScrollRight: false, hasOverflow: false };
  }
  const left = Number.isFinite(scrollLeft) ? Math.min(max, Math.max(0, scrollLeft)) : 0;
  return { canScrollLeft: left > tolerance, canScrollRight: max - left > tolerance, hasOverflow: true };
}

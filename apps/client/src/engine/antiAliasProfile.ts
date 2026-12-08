export type AntiAliasLevel = 'none' | 'weak' | 'medium' | 'strong';

// Full transition widths in canvas pixels, centered on the nominal radius.
export const ANTI_ALIAS_WIDTH_PX: Readonly<Record<AntiAliasLevel, number>> = {
  none: 0,
  weak: 1.0,
  medium: 2.2,
  strong: 2.6,
};

// Multiplicative bins retain a nonzero transition even when the texture is upscaled.
const WIDTH_RATIO_BIN_FACTOR = 1.05;
const LOG_WIDTH_RATIO_BIN_FACTOR = Math.log(WIDTH_RATIO_BIN_FACTOR);
const MAX_HALF_WIDTH_RATIO = 0.65;

export function quantizeAntiAliasProfile(level: AntiAliasLevel, diameter: number, spacingRatio: number) {
  if (level === 'none') return null;

  // Half-width / radius is equivalent to full width / diameter. Keep an opaque
  // core on tiny tips, where stroke opacity is already reduced for their area.
  const halfWidthRatio = Math.min(MAX_HALF_WIDTH_RATIO, ANTI_ALIAS_WIDTH_PX[level] / diameter);
  const widthBin = Math.round(Math.log(halfWidthRatio) / LOG_WIDTH_RATIO_BIN_FACTOR);
  const spacingBin = Math.round(Math.min(1.5, Math.max(0.02, spacingRatio)) * 100);
  return {
    halfWidthRatio: Math.min(MAX_HALF_WIDTH_RATIO, WIDTH_RATIO_BIN_FACTOR ** widthBin),
    spacingRatio: spacingBin / 100,
    cacheKey: `${widthBin}:${spacingBin}`,
  };
}

export function targetEdgeCoverage(distance: number, innerRadius: number, outerRadius: number): number {
  if (distance <= innerRadius) return 1;
  if (distance >= outerRadius) return 0;
  const t = (distance - innerRadius) / (outerRadius - innerRadius);
  return 1 - t * t * (3 - 2 * t);
}

export function compensatedEdgeCoverage(
  distance: number,
  innerRadius: number,
  outerRadius: number,
  dabStep: number,
  falloffExponent = 1,
): number {
  const coverage = targetEdgeCoverage(distance, innerRadius, outerRadius);
  if (coverage === 0 || coverage === 1) return coverage;

  const chord = 2 * Math.sqrt(outerRadius * outerRadius - distance * distance);
  // Outer parts of the chord contribute less than dabs centered at this radius.
  const overlap = Math.max(1, 0.75 * chord / dabStep);
  const target = coverage ** falloffExponent;
  return overlap === 1 ? target : -Math.expm1(Math.log1p(-target) / overlap);
}

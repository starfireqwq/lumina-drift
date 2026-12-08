export function parseCssColorRgba(color: string): [number, number, number, number] {
  const clean = color.trim();
  if (/^#[0-9a-f]{6}$/i.test(clean)) {
    const n = parseInt(clean.slice(1), 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1];
  }
  if (/^#[0-9a-f]{3}$/i.test(clean)) {
    const r = parseInt(clean[1] + clean[1], 16) / 255;
    const g = parseInt(clean[2] + clean[2], 16) / 255;
    const b = parseInt(clean[3] + clean[3], 16) / 255;
    return [r, g, b, 1];
  }
  return [1, 1, 1, 1];
}

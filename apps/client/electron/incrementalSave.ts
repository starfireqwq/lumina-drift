/**
 * Save Incremental Version: the next file name in a numbered series, next to the current file.
 *
 * - `畫作_001.lumina` → `畫作_002.lumina`, `scene-v9.psd` → `scene-v10.psd` (the number keeps its zero padding
 *   and grows when it runs out of digits, as in `_099` → `_100`).
 * - A name without a trailing number starts the series: `畫作.lumina` → `畫作_001.lumina`.
 * - The extension stays as it is. Only the trailing number of the stem counts, so `2024 sketch.lumina`
 *   still becomes `2024 sketch_001.lumina`.
 *
 * Pure (no Node or DOM), shared by the Electron main process and the renderer.
 */
const TRAILING_NUMBER = /^(.*?)(\d+)$/;

export function splitProjectFileName(fileName: string): { stem: string; ext: string } {
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0) return { stem: fileName, ext: '' };
  return { stem: fileName.slice(0, dot), ext: fileName.slice(dot) };
}

export function nextIncrementalName(fileName: string): string {
  const { stem, ext } = splitProjectFileName(fileName);
  const match = TRAILING_NUMBER.exec(stem);
  // A stem that is only digits ("001.lumina") or has a separator before the number counts as numbered;
  // "sketch2" does too (Krita does the same), so "sketch2" → "sketch3".
  if (match) {
    const [, head, digits] = match;
    const next = String(Number(digits) + 1);
    return `${head}${next.padStart(digits.length, '0')}${ext}`;
  }
  return `${stem || 'artwork'}_001${ext}`;
}

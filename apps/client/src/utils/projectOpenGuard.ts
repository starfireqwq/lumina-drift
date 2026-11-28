export function normalizeProjectFilePath(filePath: string | null | undefined): string | null {
  const path = filePath?.trim().replace(/\\/g, '/');
  if (!path) return null;
  if (/^[a-z]:\/+$/i.test(path)) return path.slice(0, 3).toLowerCase();

  const normalized = path.replace(/\/+$/, '') || '/';
  return /^(?:[a-z]:\/|\/\/)/i.test(path) ? normalized.toLowerCase() : normalized;
}

export function findOpenCanvasByFilePath<T extends { id: string }>(
  canvases: readonly T[],
  targetPath: string | null | undefined,
  getCanvasPath: (canvasId: string) => string | null | undefined,
): T | null {
  const normalized = normalizeProjectFilePath(targetPath);
  if (!normalized) return null;
  return canvases.find((canvas) => normalizeProjectFilePath(getCanvasPath(canvas.id)) === normalized) ?? null;
}

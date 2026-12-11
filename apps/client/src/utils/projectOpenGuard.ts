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

/**
 * A short fingerprint of a project file's bytes. Opening a file that is already open in a tab compares
 * it with the fingerprint taken when that tab last opened or saved the file, so a copy changed on
 * another device (cloud sync folder) is read again instead of silently showing the older tab.
 */
export async function projectFileFingerprint(data: Blob | ArrayBuffer | Uint8Array): Promise<string | null> {
  try {
    const bytes = data instanceof Uint8Array
      ? data
      : new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data);
    const subtle = globalThis.crypto?.subtle;
    if (subtle) {
      const digest = new Uint8Array(await subtle.digest('SHA-256', bytes as unknown as BufferSource));
      let hex = '';
      for (const b of digest) hex += b.toString(16).padStart(2, '0');
      return `sha256:${hex}`;
    }
    // No WebCrypto (insecure origin): FNV-1a over every byte, plus the length
    let h = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
    return `fnv:${bytes.length}:${(h >>> 0).toString(16)}`;
  } catch {
    return null;
  }
}

/** True only when both fingerprints are known and differ: an unknown one never counts as a change */
export function projectFileChangedElsewhere(known: string | null | undefined, incoming: string | null | undefined): boolean {
  return Boolean(known && incoming && known !== incoming);
}

/**
 * 透明 PNG 跨軟體剪貼簿: the copied pixels go onto the system clipboard as a PNG with its alpha, so
 * pasting into Discord / Photoshop shows no black backdrop. The desktop app hands the bytes to
 * Electron's nativeImage; a browser uses ClipboardItem('image/png'). Best effort: false when
 * neither path is available (the in-app clipboard keeps working either way).
 */

type DesktopClipboard = { writePng?: (data: Uint8Array) => Promise<boolean> };

const desktopClipboard = (): DesktopClipboard | null => {
  if (typeof window === 'undefined') return null;
  const desk = (window as { atelierDesktop?: { clipboard?: DesktopClipboard } }).atelierDesktop;
  return desk?.clipboard?.writePng ? desk.clipboard : null;
};

export const canvasToPngBlob = (source: HTMLCanvasElement): Promise<Blob | null> =>
  new Promise((resolve) => {
    try {
      source.toBlob((blob) => resolve(blob), 'image/png');
    } catch {
      resolve(null);
    }
  });

export async function writePngBlobToSystemClipboard(blob: Blob | null): Promise<boolean> {
  if (!blob) return false;
  const desk = desktopClipboard();
  if (desk?.writePng) {
    try {
      if (await desk.writePng(new Uint8Array(await blob.arrayBuffer()))) return true;
    } catch {
      // fall through to the web clipboard
    }
  }
  try {
    if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) return false;
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    return true;
  } catch {
    return false;
  }
}

export async function writeCanvasToSystemClipboard(source: HTMLCanvasElement): Promise<boolean> {
  return writePngBlobToSystemClipboard(await canvasToPngBlob(source));
}

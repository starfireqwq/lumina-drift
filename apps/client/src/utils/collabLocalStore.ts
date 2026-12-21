import {
  CanvasGridConfig,
  createDefaultGridConfig,
  createDefaultReferenceBoard,
  normalizeGridConfig,
  normalizeReferenceBoard,
  normalizeRoomSwatches,
  RoomReferenceBoardState,
  RoomSwatch,
} from '@atelier/shared';

export interface LocalCollabSnapshot {
  grid: CanvasGridConfig;
  swatches: RoomSwatch[];
  referenceBoard: RoomReferenceBoardState;
}

const STORAGE_PREFIX = 'atelier_offline_collab_v1_';

export function loadOfflineCollabState(canvasId: string): LocalCollabSnapshot {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${canvasId}`);
    if (!raw) {
      return {
        grid: createDefaultGridConfig(),
        swatches: [],
        referenceBoard: createDefaultReferenceBoard(),
      };
    }
    const parsed = JSON.parse(raw) as Partial<LocalCollabSnapshot>;
    return {
      grid: normalizeGridConfig(parsed.grid),
      swatches: normalizeRoomSwatches(parsed.swatches),
      referenceBoard: normalizeReferenceBoard(parsed.referenceBoard),
    };
  } catch {
    return {
      grid: createDefaultGridConfig(),
      swatches: [],
      referenceBoard: createDefaultReferenceBoard(),
    };
  }
}

export function saveOfflineCollabState(canvasId: string, state: LocalCollabSnapshot): void {
  try {
    localStorage.setItem(`${STORAGE_PREFIX}${canvasId}`, JSON.stringify(state));
  } catch {
    // Ignore quota errors in constrained environments
  }
}

export function getToolDisplayLabel(tool: string | undefined, toolsDict: Record<string, unknown>): string {
  if (!tool) return '';
  const map: Record<string, string> = {
    brush: 'brush',
    pencil: 'pencil',
    eraser: 'eraser',
    bucket: 'bucket',
    fill: 'bucket',
    eyedropper: 'eyedropper',
    hand: 'hand',
    select: 'select',
    select_rect: 'selectRect',
    select_ellipse: 'selectEllipse',
    select_lasso: 'selectLasso',
    select_wand: 'selectWand',
    select_brush: 'selectBrush',
    select_eraser: 'selectEraser',
    lasso: 'selectLasso',
    transform: 'transform',
    liquify: 'liquify',
    blur: 'blur',
    smudge: 'smudge',
    text: 'text',
    vector: 'vector',
    vector_pen: 'vectorPen',
    vector_eraser: 'vectorEraser',
    vector_reshape: 'vectorReshape',
    vector_width: 'vectorWidth',
    ruler: 'ruler',
    quickMask: 'quickMask',
  };
  const key = map[tool] ?? tool;
  const val = toolsDict[key];
  if (typeof val === 'string' && val.trim()) return val;
  return tool;
}

const IMAGE_EXT_REGEX = /\.(png|jpe?g|webp|gif|bmp|avif|svg|ico|heic|heif)$/i;

/**
 * Mobile file pickers (especially Android WebView content:// providers) frequently return
 * an empty MIME type or application/octet-stream for valid gallery images.
 */
export function isLikelyImageFile(file: Pick<Blob, 'type'> & { name?: string }): boolean {
  const mime = (file.type || '').trim().toLowerCase();
  if (mime.startsWith('image/')) return true;
  if (file.name && IMAGE_EXT_REGEX.test(file.name)) return true;
  // Allow empty or generic binary MIME so downstream image decoding decides validity.
  return mime === '' || mime === 'application/octet-stream';
}

export function inferImageMimeType(file: Pick<Blob, 'type'> & { name?: string }): string {
  const mime = (file.type || '').trim().toLowerCase();
  if (mime.startsWith('image/')) return mime;
  const name = (file.name || '').toLowerCase();
  if (name.endsWith('.png')) return 'image/png';
  if (name.endsWith('.webp')) return 'image/webp';
  if (name.endsWith('.gif')) return 'image/gif';
  if (name.endsWith('.bmp')) return 'image/bmp';
  if (name.endsWith('.avif')) return 'image/avif';
  if (name.endsWith('.svg')) return 'image/svg+xml';
  if (name.endsWith('.jpg') || name.endsWith('.jpeg')) return 'image/jpeg';
  return 'image/png';
}

/**
 * Materializes a File/Blob into an in-memory Blob with a normalized image MIME type so
 * mobile WebView content:// URIs stay readable after the file input resets or is persisted to IndexedDB.
 */
export async function materializeImageBlob(file: Blob & { name?: string }): Promise<Blob> {
  const mime = inferImageMimeType(file);
  try {
    const buf = await file.arrayBuffer();
    return new Blob([buf], { type: mime });
  } catch {
    return file;
  }
}

/**
 * Reads a reference image File losslessly at its original full resolution without re-encoding
 * or downscaling, for local/on-canvas pin reference images.
 */
export async function encodeLosslessReferenceDataUrl(
  file: File,
): Promise<{ dataUrl: string; width: number; height: number }> {
  const stableBlob = await materializeImageBlob(file);
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read reference image'));
    reader.readAsDataURL(stableBlob);
  });
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Failed to decode reference image'));
    el.src = dataUrl;
  });
  return {
    dataUrl,
    width: Math.max(1, img.naturalWidth || img.width || 256),
    height: Math.max(1, img.naturalHeight || img.height || 256),
  };
}

/**
 * High-quality encoder for shared room reference boards: preserves original resolution up to
 * `maxSide` (default 2560px) and avoids destructive JPEG re-compression when already compact.
 */
export async function encodeReferenceFileToDataUrl(
  file: File,
  maxSide = 2560,
): Promise<{ dataUrl: string; width: number; height: number }> {
  const lossless = await encodeLosslessReferenceDataUrl(file);
  if (Math.max(lossless.width, lossless.height) <= maxSide && lossless.dataUrl.length <= 4_500_000) {
    return lossless;
  }
  const stableBlob = await materializeImageBlob(file);
  const bitmapUrl = URL.createObjectURL(stableBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to decode image'));
      el.src = bitmapUrl;
    });
    const natW = Math.max(1, img.naturalWidth || img.width || 256);
    const natH = Math.max(1, img.naturalHeight || img.height || 256);
    const scale = Math.min(1, maxSide / Math.max(natW, natH));
    const outW = Math.max(1, Math.round(natW * scale));
    const outH = Math.max(1, Math.round(natH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D context unavailable');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, outW, outH);
    const inferredMime = inferImageMimeType(file);
    const mime = inferredMime === 'image/png' ? 'image/png' : 'image/jpeg';
    let dataUrl = canvas.toDataURL(mime, mime === 'image/jpeg' ? 0.94 : undefined);
    if (dataUrl.length > 4_500_000) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.9);
    }
    return { dataUrl, width: outW, height: outH };
  } finally {
    URL.revokeObjectURL(bitmapUrl);
  }
}

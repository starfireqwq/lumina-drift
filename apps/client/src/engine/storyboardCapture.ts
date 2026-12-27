import { clampStoryboardAspect } from '@atelier/shared';
import { loadImageElement } from './storyboardExport';

export interface StoryboardCropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export type CropCorner = 'nw' | 'ne' | 'sw' | 'se';

function intersectCanvas(rect: StoryboardCropRect, canvasW: number, canvasH: number) {
  const x = Math.max(0, rect.x), y = Math.max(0, rect.y);
  const width = Math.min(canvasW, rect.x + rect.width) - x;
  const height = Math.min(canvasH, rect.y + rect.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

export function createInitialCropRect(
  canvasW: number, canvasH: number, aspect: number, anchorRect?: StoryboardCropRect | null,
): StoryboardCropRect {
  const box = (anchorRect && intersectCanvas(anchorRect, canvasW, canvasH))
    ?? { x: 0, y: 0, width: canvasW, height: canvasH };
  const ratio = clampStoryboardAspect(aspect);
  const width = Math.min(box.width, box.height * ratio);
  const height = Math.min(box.height, box.width / ratio);
  return { x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height };
}

export function moveCropRect(
  rect: StoryboardCropRect, dx: number, dy: number, canvasW: number, canvasH: number,
): StoryboardCropRect {
  return {
    ...rect,
    x: Math.max(0, Math.min(canvasW - rect.width, rect.x + dx)),
    y: Math.max(0, Math.min(canvasH - rect.height, rect.y + dy)),
  };
}

export function resizeCropRectFromCorner(
  rect: StoryboardCropRect, corner: CropCorner, targetX: number, targetY: number,
  aspect: number, canvasW: number, canvasH: number, minSide = 32,
): StoryboardCropRect {
  const west = corner.endsWith('w'), north = corner.startsWith('n');
  const ax = west ? rect.x + rect.width : rect.x;
  const ay = north ? rect.y + rect.height : rect.y;
  const ratio = clampStoryboardAspect(aspect);
  const maxW = west ? ax : canvasW - ax;
  const maxH = north ? ay : canvasH - ay;
  const dx = west ? ax - targetX : targetX - ax;
  const dy = north ? ay - targetY : targetY - ay;
  // Fit inside the drag bounds. Canvas edges take priority on very small canvases.
  const desiredH = Math.max(minSide, minSide / ratio, Math.min(dx / ratio, dy));
  const height = Math.min(maxH, maxW / ratio, desiredH);
  const width = Math.min(maxW, height * ratio);
  return { x: west ? ax - width : ax, y: north ? ay - height : ay, width, height };
}

// Prefer the largest exact raster. Otherwise minimize rounding error at half resolution or higher.
function outputSize(aspect: number, limit: number) {
  const shortRatio = Math.min(aspect, 1 / aspect);
  let long = limit;
  let bestError = Infinity;
  for (let n = limit; n >= limit / 2; n--) {
    const error = Math.abs(Math.round(n * shortRatio) / n - shortRatio);
    if (error < bestError) {
      long = n;
      bestError = error;
      if (error < 1e-12) break;
    }
  }
  const short = Math.max(1, Math.round(long * shortRatio));
  return aspect >= 1 ? [long, short] : [short, long];
}

export async function cropImageDataUrl(
  sourceDataUrl: string, canvasW: number, canvasH: number, cropRect: StoryboardCropRect,
  options: { maxSide?: number; mimeType?: string; quality?: number } = {},
): Promise<string | null> {
  if (typeof document === 'undefined' || !/^data:image\//i.test(sourceDataUrl)) return null;
  const limit = Math.floor(options.maxSide ?? 720);
  if (![canvasW, canvasH, limit].every(n => Number.isFinite(n) && n > 0)) return null;
  const rect = intersectCanvas(cropRect, canvasW, canvasH);
  if (!rect) return null;
  try {
    const img = await loadImageElement(sourceDataUrl);
    if (!img?.naturalWidth || !img.naturalHeight) return null;
    const sx = img.naturalWidth / canvasW, sy = img.naturalHeight / canvasH;
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = outputSize(rect.width / rect.height, Math.min(limit, 32768));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, rect.x * sx, rect.y * sy, rect.width * sx, rect.height * sy,
      0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL(options.mimeType ?? 'image/png', options.quality);
    return url.startsWith('data:image/') ? url : null;
  } catch {
    return null;
  }
}

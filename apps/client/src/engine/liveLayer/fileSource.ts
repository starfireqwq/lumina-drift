/**
 * The originals of 檔案物件: kept with the work as attachments (cut into pieces, since one attachment
 * has a size limit) and decoded only when the layer has to be drawn again.
 */
import { LIVE_FILE_MAX_PARTS, liveFileCorners, liveFileMatrix, MAX_ATTACHMENT_BYTES, type LiveAffine, type LiveFileParams } from '@atelier/shared';
import { layerAttachments } from '../../services/layerAttachments';
import { resamplePieces } from '../resample';

/** The biggest original a work can keep */
export const MAX_ORIGINAL_BYTES = LIVE_FILE_MAX_PARTS * MAX_ATTACHMENT_BYTES;
/** Image types every supported engine can decode again from the kept bytes */
const KEEP_AS_IS = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp'];
const MAX_SIDE = 16_384;
const IDLE_MS = 60_000;
/** Size of the pieces a placed picture is drawn in */
const PIECE = 2048;

export interface DecodedOriginal {
  canvas: HTMLCanvasElement;
  /** Decoded pixels per image pixel: below 1 where this device cannot hold the whole image */
  scale: number;
}

/** Cuts the file into attachments; null when it is bigger than a work may keep */
export async function keepOriginal(file: Blob): Promise<string[] | null> {
  if (!file.size || file.size > MAX_ORIGINAL_BYTES) return null;
  const parts: string[] = [];
  for (let at = 0; at < file.size; at += MAX_ATTACHMENT_BYTES) {
    parts.push(await layerAttachments.put(new Uint8Array(await file.slice(at, at + MAX_ATTACHMENT_BYTES).arrayBuffer())));
  }
  return parts;
}

/** The kept file, or null while a piece has not arrived from the room */
export async function readOriginal({ parts, mime }: Pick<LiveFileParams, 'parts' | 'mime'>): Promise<Blob | null> {
  const pieces: Uint8Array[] = [];
  for (const hash of parts ?? []) {
    const bytes = await layerAttachments.get(hash);
    if (!bytes) return null;
    pieces.push(bytes);
  }
  return pieces.length ? new Blob(pieces as BlobPart[], { type: mime || 'image/png' }) : null;
}

/** The size a picture is decoded at where `maxPixels` is all there is room for */
export function decodeScale(width: number, height: number, maxPixels: number): number {
  return Math.min(1, MAX_SIDE / width, MAX_SIDE / height, Math.sqrt(maxPixels / (width * height)));
}

async function openImage(blob: Blob): Promise<{ image: CanvasImageSource; width: number; height: number; close: () => void }> {
  try {
    const bitmap = await createImageBitmap(blob);
    return { image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
  } catch {
    // SVG, and anything else createImageBitmap refuses
  }
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('The picture has no size');
    return { image, width: image.naturalWidth, height: image.naturalHeight, close: () => {} };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Throws when the file is not a picture this device can read */
export async function decodeOriginal(blob: Blob, maxPixels: number): Promise<DecodedOriginal & { width: number; height: number }> {
  const { image, width, height, close } = await openImage(blob);
  try {
    const scale = decodeScale(width, height, maxPixels);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const paint = canvas.getContext('2d');
    if (!paint) throw new Error('Out of memory');
    paint.imageSmoothingQuality = 'high';
    paint.drawImage(image, 0, 0, canvas.width, canvas.height);
    return { canvas, scale: canvas.width / width, width, height };
  } finally {
    close();
  }
}

const toPng = (canvas: HTMLCanvasElement) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));

/**
 * Everything a new file object needs from a picture, except its place. null: the original is too big to
 * keep with the work. Formats other devices may not know are kept as PNG.
 */
export async function takeOriginal(file: Blob, name: string, maxPixels: number): Promise<{ params: Omit<LiveFileParams, 'placement'>; decoded: DecodedOriginal } | null> {
  const decoded = await decodeOriginal(file, maxPixels);
  let kept: Blob | null = file;
  let { width, height } = decoded;
  if (!KEEP_AS_IS.includes(file.type)) {
    kept = await toPng(decoded.canvas);
    width = decoded.canvas.width;
    height = decoded.canvas.height;
    decoded.scale = 1;
  }
  const parts = kept && await keepOriginal(kept);
  if (!kept || !parts) {
    decoded.canvas.width = decoded.canvas.height = 0;
    return null;
  }
  const params = { fileName: name || 'image.png', contentHash: parts[0].slice(0, 24), width, height, parts, mime: kept.type };
  originals.set(originalKey(params), decoded);
  return { params, decoded };
}

/** Which file a recipe shows: the same for every layer that shows it */
export const originalKey = (params: Pick<LiveFileParams, 'parts' | 'contentHash'>) => params.parts?.join('.') ?? params.contentHash;

/** Decoded originals used lately, so moving an object about does not decode its file every time */
class DecodedOriginals {
  private kept = new Map<string, DecodedOriginal>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  maxPixels = 64_000_000;

  get(key: string): DecodedOriginal | undefined {
    const one = this.kept.get(key);
    if (one) this.set(key, one);
    return one;
  }

  set(key: string, one: DecodedOriginal): void {
    this.kept.delete(key);
    this.kept.set(key, one);
    let total = 0;
    for (const { canvas } of this.kept.values()) total += canvas.width * canvas.height;
    for (const [id, { canvas }] of this.kept) {
      // The one just used stays, whatever its size: it is being drawn
      if (total <= this.maxPixels || id === key) break;
      total -= canvas.width * canvas.height;
      this.kept.delete(id);
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.clear(), IDLE_MS);
  }

  clear(): void {
    clearTimeout(this.timer);
    this.kept.clear();
  }
}

export const originals = new DecodedOriginals();

/** The part of the canvas a placed original covers, from tile borders on; null = none of it */
export function placedBounds(params: LiveFileParams, { width, height, tileSize }: { width: number; height: number; tileSize: number }): { x: number; y: number; w: number; h: number } | null {
  const corners = liveFileCorners(params);
  const xs = corners.map((p) => p.x), ys = corners.map((p) => p.y);
  // One pixel more on each side: a turned edge fades out there
  const x = Math.max(0, Math.floor((Math.min(...xs) - 1) / tileSize) * tileSize), y = Math.max(0, Math.floor((Math.min(...ys) - 1) / tileSize) * tileSize);
  const w = Math.min(width, Math.ceil(Math.max(...xs)) + 1) - x, h = Math.min(height, Math.ceil(Math.max(...ys)) + 1) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

/**
 * Draws the original where the recipe puts it, in pieces that start on tile borders. The canvas handed
 * to `piece` is used again for the next one.
 */
export function placeOriginal(
  { canvas: source, scale }: DecodedOriginal, params: LiveFileParams, grid: { width: number; height: number; tileSize: number },
  piece: (canvas: HTMLCanvasElement, x: number, y: number) => void,
): void {
  const bounds = placedBounds(params, grid);
  if (!bounds) return;
  const { tileSize } = grid;
  const { x: x0, y: y0 } = bounds, x1 = x0 + bounds.w, y1 = y0 + bounds.h;
  const [a, b, c, d, e, f] = liveFileMatrix(params);
  const matrix: LiveAffine = [a / scale, b / scale, c / scale, d / scale, e, f];
  const side = Math.max(tileSize, Math.floor(PIECE / tileSize) * tileSize);
  if (params.resample && resamplePieces(source, matrix, { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, params.resample, piece, side)) return;
  const canvas = document.createElement('canvas');
  const paint = canvas.getContext('2d')!;
  for (let y = y0; y < y1; y += side) {
    for (let x = x0; x < x1; x += side) {
      canvas.width = Math.min(side, x1 - x);
      canvas.height = Math.min(side, y1 - y);
      paint.imageSmoothingEnabled = params.resample !== 'nearest';
      paint.imageSmoothingQuality = 'high';
      paint.setTransform(matrix[0], matrix[1], matrix[2], matrix[3], matrix[4] - x, matrix[5] - y);
      paint.drawImage(source, 0, 0);
      piece(canvas, x, y);
    }
  }
  canvas.width = canvas.height = 0;
}

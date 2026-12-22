/** Small helpers for putting shapes and pictures on 3D objects */

export interface Point { x: number; y: number }

/** A closed shape as a white picture. Points are 0..1 across the area; `aspect` is its width over its height */
export function lassoPicture(points: Point[], aspect: number): ImageData | null {
  if (points.length < 3) return null;
  const w = Math.round(1400 * Math.min(1, aspect)), h = Math.round(w / aspect);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  points.forEach((p, i) => (i ? ctx.lineTo(p.x * w, p.y * h) : ctx.moveTo(p.x * w, p.y * h)));
  ctx.closePath();
  ctx.fill();
  return ctx.getImageData(0, 0, w, h);
}

/** A picture file as a canvas, at most `max` pixels on its long side */
export async function readPicture(file: Blob, max = 2048): Promise<HTMLCanvasElement> {
  const image = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * k));
  canvas.height = Math.max(1, Math.round(image.height * k));
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  return canvas;
}

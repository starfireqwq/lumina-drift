import { sampleShape, type LayerModel, type VectorStroke, type VectorShapeKey } from '@atelier/shared';
import type { LayerManager, LayerPicture } from './LayerManager';
import { healUnderMask, type VectorEngine } from './VectorEngine';
import { renderVectorBrushStrokeToCanvas } from './vectorBrushRenderer';

// Preserve raster marks outside the original paths. Work in strips of tiles on the first
// frame only, so scrubbing does not read the GPU or change the layer's saved tile history.
function background(base: HTMLCanvasElement, strokes: VectorStroke[]) {
  const ctx = base.getContext('2d', { willReadFrequently: true })!;
  const mask = document.createElement('canvas');
  mask.width = mask.height = 288;
  const pen = mask.getContext('2d', { willReadFrequently: true })!;
  for (let y = 0; y < base.height; y += 256) for (let x = 0; x < base.width; x += 256) {
    const nearby = strokes.filter(({ bounds: b }) => b.maxX >= x-16 && b.minX <= x+272 && b.maxY >= y-16 && b.minY <= y+272);
    if (!nearby.length) continue;
    const u = Math.max(0,x-16), v = Math.max(0,y-16);
    const w = Math.min(x+272,base.width)-u, h = Math.min(y+272,base.height)-v;
    pen.clearRect(0,0,w,h);
    pen.save();
    pen.translate(-u,-v);
    for (const stroke of nearby) renderVectorBrushStrokeToCanvas(pen,stroke,{ x:u, y:v, w, h });
    pen.restore();
    const ink = pen.getImageData(0,0,w,h).data;
    const image = ctx.getImageData(u,v,w,h);
    const px = image.data;
    const premul = new Uint8Array(px.length);
    for (let i = 0; i < px.length; i+=4) {
      premul[i+3] = px[i+3];
      for (let j=0;j<3;j++) premul[i+j] = Math.round(px[i+j]*px[i+3]/255);
    }
    const bg = healUnderMask(premul,ink,new Uint8ClampedArray(px.length),w,h);
    for (let i=0;i<px.length;i+=4) if (ink[i+3]) {
      const a = bg[i+3];
      px[i+3] = a;
      for (let j=0;j<3;j++) px[i+j] = a ? bg[i+j]*255/a : 0;
    }
    ctx.putImageData(image,u,v,x-u,y-v,256,256);
  }
  return base;
}

export function vectorShapePictures(lm: LayerManager, engine: VectorEngine) {
  type Snapshot = { base: HTMLCanvasElement; canvas: HTMLCanvasElement; version: number;
    strokes: VectorStroke[]; keys?: VectorShapeKey[]; frame?: number; revision: number };
  const cache = new WeakMap<object, Snapshot>();
  return (layer: LayerModel, frame: number): LayerPicture | null => {
    const keys = layer.meta?.vectorShapeKeys;
    const item = lm.getLayerItem(layer.id);
    if (!keys?.length || !item || !lm.allowFullCanvasTextures) return null;
    const strokes = engine.getStrokes(layer.id);
    if (!strokes.length) return null;
    const version = lm.getLayerVersion(layer.id);
    let entry = cache.get(item);
    if (!entry || entry.strokes !== strokes || entry.version !== version) {
      const base = lm.layerToCanvas(layer.id);
      if (!base) return null;
      const canvas = document.createElement('canvas');
      canvas.width = base.width;
      canvas.height = base.height;
      entry = { strokes, version, base: background(base, strokes), canvas, revision: 0 };
      cache.set(item, entry);
    }
    if (entry.keys !== keys || entry.frame !== frame) {
      const {canvas,base} = entry;
      const ctx = canvas.getContext('2d')!;
      ctx.clearRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(base,0,0);
      for (const stroke of strokes) renderVectorBrushStrokeToCanvas(ctx,sampleShape(stroke,keys,frame));
      entry.frame = frame;
      entry.keys = keys;
      entry.revision++;
    }
    return { canvas: entry.canvas, key: String(entry.revision), x: 0, y: 0 };
  };
}

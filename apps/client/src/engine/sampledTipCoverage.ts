import { Texture } from 'pixi.js';
import { ANTI_ALIAS_WIDTH_PX, type AntiAliasLevel } from './antiAliasProfile';

type Entry = {texture: Texture; scaleRatio: number};

// Integrate coverage over the footprint of a canvas pixel. Keep the original
// texture pixels intact when switching pressure or AA levels.
export class SampledTipCoverage {
  private readonly cache = new Map<string, Entry>();
  private readonly masks = new WeakMap<Texture, HTMLCanvasElement>();
  private readonly unsupported = new WeakSet<Texture>();

  beginBatch() {
    // Never free a texture still referenced by another stamp in the same batch.
    while (this.cache.size > 48) {
      const key = this.cache.keys().next().value!;
      this.cache.get(key)!.texture.destroy(true);
      this.cache.delete(key);
    }
  }

  private source(tip: Texture): CanvasImageSource {
    const resource = tip.source.resource;
    if (!(resource instanceof Uint8Array)) return resource as CanvasImageSource;
    const cached = this.masks.get(tip);
    if (cached) return cached;
    // Generated masks store white premultiplied by coverage in each channel.
    const mask = document.createElement('canvas');
    mask.width = tip.width;
    mask.height = tip.height;
    const ctx = mask.getContext('2d')!;
    const image = ctx.createImageData(mask.width, mask.height);
    image.data.fill(255);
    for (let i=3; i<image.data.length; i+=4) image.data[i] = resource[i];
    ctx.putImageData(image,0,0);
    this.masks.set(tip,mask);
    return mask;
  }

  get(tip: Texture, level: AntiAliasLevel, bucket: number): Entry {
    if (level === 'none' || this.unsupported.has(tip)) return {texture:tip,scaleRatio:1};
    const key = `${tip.uid}:${level}:${bucket}`;
    const hit = this.cache.get(key);
    if (hit) {
      this.cache.delete(key);
      this.cache.set(key,hit);
      return hit;
    }

    const n = Math.min(256, bucket * 2);
    const radius = ANTI_ALIAS_WIDTH_PX[level] * 0.5 * n / bucket;
    const pad = 2 * Math.ceil(radius + 0.5);
    const width = n + 2 * pad;
    const surface = document.createElement('canvas');
    surface.width = surface.height = width;
    const ctx = surface.getContext('2d', {willReadFrequently:true})!;
    let image: ImageData;
    try {
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(this.source(tip), pad, pad, n, n);
      image = ctx.getImageData(0,0,width,width);
    } catch {
      // A GPU-only source or an image without read permission can still be stamped.
      this.unsupported.add(tip);
      return {texture:tip,scaleRatio:1};
    }
    const rgba = image.data;
    const filtered = new Float32Array(rgba.length);
    const reach = Math.ceil(radius - 0.5);
    const kernel = Array.from({length:2*reach+1}, (_,i) =>
      Math.min(1,radius+0.5-Math.abs(i-reach))/(2*radius));
    // Separable area sampling in premultiplied colour avoids dark fringes.
    for (let y=0; y<width; y++) for (let x=reach; x<width-reach; x++) {
      const p = 4*(y*width+x);
      for (let k=-reach; k<=reach; k++) {
        const i = p+4*k, weight = kernel[k+reach]*rgba[i+3];
        filtered[p+3] += weight;
        for (let c=0;c<3;c++) filtered[p+c] += weight*rgba[i+c];
      }
    }
    for (let y=reach; y<width-reach; y++) for (let x=0; x<width; x++) {
      const p = 4*(y*width+x);
      let a=0, r=0, g=0, b=0;
      for (let k=-reach; k<=reach; k++) {
        const i = p+4*k*width, weight = kernel[k+reach];
        a += weight*filtered[i+3];
        r += weight*filtered[i];
        g += weight*filtered[i+1];
        b += weight*filtered[i+2];
      }
      // Preserve colour detail inside opaque artwork, even on full-colour tips.
      if (rgba[p+3] === 255 && a >= 254.5) continue;
      if (a>0) {
        rgba[p]=r/a;
        rgba[p+1]=g/a;
        rgba[p+2]=b/a;
      }
      rgba[p+3]=a;
    }
    ctx.putImageData(image,0,0);
    const entry = {texture:Texture.from(surface),scaleRatio:width/n};
    this.cache.set(key,entry);
    return entry;
  }
}

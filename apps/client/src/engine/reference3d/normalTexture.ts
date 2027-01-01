import type { Obj3D } from './scene3d';

export function normalXY(o: Pick<Obj3D, 'normalStrength' | 'normalFlipY'>) {
  const scale = o.normalStrength ?? 1;
  return [scale, o.normalFlipY ? -scale : scale] as const;
}

/** Re-normalize after resampling or baking the per-object normal controls. */
export function normalizeNormalTexture(pixels: Uint8ClampedArray, sx = 1, sy = 1) {
  for (let i=0;i<pixels.length;i+=4) {
    const x=(pixels[i]-128)*sx, y=(pixels[i+1]-128)*sy, z=pixels[i+2]-127.5;
    const len=Math.sqrt(x*x+y*y+z*z);
    const f=len>0.5 ? 127.5/len : 0;
    pixels[i]=128+x*f;
    pixels[i+1]=128+y*f;
    pixels[i+2]=f ? 127.5+z*f : 255;
  }
  return pixels;
}

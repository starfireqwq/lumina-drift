/**
 * 3D Surface Direct Painting Engine:
 * Maintains synchronized offscreen PBR texture canvases per 3D object:
 * - albedoCanvas: base color painted over the object's base color
 * - mrCanvas: Green = roughness (1 - smoothness), Blue = metalness
 * - bumpCanvas: grayscale height map with optional foil grain micro-sparkle
 *
 * Pure UV math helpers are exported for unit testing without WebGL.
 */
import * as THREE from 'three';
import { materialToPbrBytes, type SurfaceMaterialConfig } from '../materialBrush';
import { sampleFoilMicroFacet } from '../foilEnvReflection';
import type { SurfacePaintTextures } from './scene3dThree';
import { emitSurfacePaintChange, onSurfacePaintChange, registerSurfacePaintProvider } from './surfacePaintBus';
export { onSurfacePaintChange };

export const SURFACE_TEX_SIZE = 1024;

export interface UVPoint {
  u: number;
  v: number;
}

export interface SurfacePaintDabOptions {
  color: string;
  radiusPx: number;
  opacity: number;
  eraser?: boolean;
  material: Pick<SurfaceMaterialConfig, 'enabled' | 'metallic' | 'smoothness' | 'bump' | 'foilGrain'>;
  /** Optional disjoint UV face rectangle [u0, v0, u1, v1] to clip strokes cleanly inside the hit face */
  clipRect?: [number, number, number, number];
  /** Optional world-to-UV density scale so brush strokes have uniform physical width across atlas tiles */
  uvScale?: number;
}

/**
 * Interpolate evenly spaced UV points between `from` and `to` so fast strokes on 3D surfaces stay continuous.
 */
export function interpolateUVStroke(from: UVPoint, to: UVPoint, stepPx: number, texSize = SURFACE_TEX_SIZE): UVPoint[] {
  const du = (to.u - from.u) * texSize;
  const dv = (to.v - from.v) * texSize;
  const dist = Math.hypot(du, dv);
  const step = Math.max(1, stepPx);
  const count = Math.max(1, Math.min(256, Math.ceil(dist / step)));
  const pts: UVPoint[] = [];
  for (let i = 1; i <= count; i++) {
    const t = i / count;
    pts.push({
      u: Math.max(0, Math.min(1, from.u + (to.u - from.u) * t)),
      v: Math.max(0, Math.min(1, from.v + (to.v - from.v) * t)),
    });
  }
  return pts;
}

interface PaintSurfaceEntry {
  objId: string;
  baseColor: string;
  albedoCanvas: HTMLCanvasElement;
  mrCanvas: HTMLCanvasElement;
  bumpCanvas: HTMLCanvasElement;
  normalCanvas?: HTMLCanvasElement;
  albedoCtx: CanvasRenderingContext2D;
  mrCtx: CanvasRenderingContext2D;
  bumpCtx: CanvasRenderingContext2D;
  normalCtx?: CanvasRenderingContext2D;
  textures: SurfacePaintTextures;
  undoStack: Array<{ albedo: HTMLCanvasElement; mr: HTMLCanvasElement; bump: HTMLCanvasElement }>;
}

function cloneCanvas(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = src.width;
  c.height = src.height;
  c.getContext('2d')!.drawImage(src, 0, 0);
  return c;
}

const surfaces = new Map<string, PaintSurfaceEntry>();
const MAX_UNDO = 12;

function emitChange() {
  emitSurfacePaintChange();
}

function fillBaseSurface(entry: PaintSurfaceEntry, baseColor: string, seedImage?: CanvasImageSource | null) {
  entry.baseColor = baseColor;
  const s = SURFACE_TEX_SIZE;
  // Albedo: object base color (or imported model's embedded UV texture when available)
  entry.albedoCtx.globalCompositeOperation = 'source-over';
  entry.albedoCtx.globalAlpha = 1;
  entry.albedoCtx.fillStyle = baseColor;
  entry.albedoCtx.fillRect(0, 0, s, s);
  if (seedImage) {
    try {
      entry.albedoCtx.drawImage(seedImage, 0, 0, s, s);
    } catch {
      // ignore cross-origin or unready image sources
    }
  }

  // Metalness/Roughness: matte default (G = roughness 224 (~0.88), B = metalness 0)
  entry.mrCtx.globalCompositeOperation = 'source-over';
  entry.mrCtx.globalAlpha = 1;
  entry.mrCtx.fillStyle = 'rgb(0, 224, 0)';
  entry.mrCtx.fillRect(0, 0, s, s);

  // Bump: flat mid-gray (128) with subtle paper tooth
  entry.bumpCtx.globalCompositeOperation = 'source-over';
  entry.bumpCtx.globalAlpha = 1;
  entry.bumpCtx.fillStyle = 'rgb(128, 128, 128)';
  entry.bumpCtx.fillRect(0, 0, s, s);

  markTexturesDirty(entry);
}

function markTexturesDirty(entry: PaintSurfaceEntry) {
  entry.textures.albedoMap.needsUpdate = true;
  entry.textures.mrMap.needsUpdate = true;
  entry.textures.bumpMap.needsUpdate = true;
  entry.textures.revision += 1;
}

function createCanvasTexture(canvas: HTMLCanvasElement, srgb: boolean): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = true;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function ensureSurface(objId: string, baseColor: string, seedImage?: CanvasImageSource | null): PaintSurfaceEntry {
  const existing = surfaces.get(objId);
  if (existing) return existing;

  const makeCanvas = () => {
    const c = document.createElement('canvas');
    c.width = SURFACE_TEX_SIZE;
    c.height = SURFACE_TEX_SIZE;
    return c;
  };
  const albedoCanvas = makeCanvas();
  const mrCanvas = makeCanvas();
  const bumpCanvas = makeCanvas();
  const albedoCtx = albedoCanvas.getContext('2d')!;
  const mrCtx = mrCanvas.getContext('2d')!;
  const bumpCtx = bumpCanvas.getContext('2d')!;

  const entry: PaintSurfaceEntry = {
    objId,
    baseColor,
    albedoCanvas,
    mrCanvas,
    bumpCanvas,
    albedoCtx,
    mrCtx,
    bumpCtx,
    textures: {
      albedoMap: createCanvasTexture(albedoCanvas, true),
      mrMap: createCanvasTexture(mrCanvas, false),
      bumpMap: createCanvasTexture(bumpCanvas, false),
      bumpScale: 0.085,
      revision: 1,
    },
    undoStack: [],
  };
  fillBaseSurface(entry, baseColor, seedImage);
  surfaces.set(objId, entry);
  return entry;
}

function applyClipRect(ctx: CanvasRenderingContext2D, clipRect: [number, number, number, number] | undefined, s: number) {
  if (!clipRect) return;
  const [u0, v0, u1, v1] = clipRect;
  const x0 = Math.max(0, u0 * s - 1);
  const y0 = Math.max(0, (1 - v1) * s - 1);
  const w = Math.min(s - x0, (u1 - u0) * s + 2);
  const h = Math.min(s - y0, (v1 - v0) * s + 2);
  ctx.beginPath();
  ctx.rect(x0, y0, w, h);
  ctx.clip();
}

function stampDab(entry: PaintSurfaceEntry, uv: UVPoint, opts: SurfacePaintDabOptions) {
  const s = SURFACE_TEX_SIZE;
  const cx = uv.u * s;
  const cy = (1 - uv.v) * s; // Canvas Y=0 is top, UV V=1 is top
  const scale = opts.uvScale ?? 1;
  const r = Math.max(1.5, Math.min(180, opts.radiusPx * scale));
  const alpha = Math.max(0.05, Math.min(1, opts.opacity));

  // 1. Albedo dab
  const aCtx = entry.albedoCtx;
  aCtx.save();
  applyClipRect(aCtx, opts.clipRect, s);
  aCtx.globalAlpha = alpha;
  aCtx.fillStyle = opts.eraser ? entry.baseColor : opts.color;
  aCtx.beginPath();
  aCtx.arc(cx, cy, r, 0, Math.PI * 2);
  aCtx.fill();
  aCtx.restore();

  // 2. Metalness / Roughness dab
  const mCtx = entry.mrCtx;
  const pbr = opts.eraser
    ? { roughnessByte: 224, metalnessByte: 0, bumpByte: 128 }
    : opts.material.enabled
      ? materialToPbrBytes(opts.material)
      : { roughnessByte: 215, metalnessByte: 6, bumpByte: 132 };

  mCtx.save();
  applyClipRect(mCtx, opts.clipRect, s);
  mCtx.globalAlpha = Math.min(1, alpha * 1.15);
  mCtx.fillStyle = `rgb(0, ${pbr.roughnessByte}, ${pbr.metalnessByte})`;
  mCtx.beginPath();
  mCtx.arc(cx, cy, r, 0, Math.PI * 2);
  mCtx.fill();
  mCtx.restore();

  // 3. Bump height + continuous world-space foil micro-crinkle & sparkle facets
  const bCtx = entry.bumpCtx;
  bCtx.save();
  applyClipRect(bCtx, opts.clipRect, s);
  bCtx.globalAlpha = alpha;
  const grad = bCtx.createRadialGradient(cx, cy, r * 0.15, cx, cy, r);
  const peak = pbr.bumpByte;
  const rim = opts.eraser ? 128 : Math.max(128, Math.round(128 + (peak - 128) * 0.5));
  grad.addColorStop(0, `rgb(${peak}, ${peak}, ${peak})`);
  grad.addColorStop(1, `rgb(${rim}, ${rim}, ${rim})`);
  bCtx.fillStyle = grad;
  bCtx.beginPath();
  bCtx.arc(cx, cy, r, 0, Math.PI * 2);
  bCtx.fill();

  const grain = !opts.eraser && opts.material.enabled ? opts.material.foilGrain : 0;
  if (grain > 0.04) {
    // Write deterministic world-aligned crinkle & sparkle facets so adjacent strokes form one continuous foil sheet
    const x0 = Math.max(0, Math.floor(cx - r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const x1 = Math.min(s - 1, Math.ceil(cx + r));
    const y1 = Math.min(s - 1, Math.ceil(cy + r));
    const step = r > 36 ? 2 : 1;
    const r2 = r * r;
    for (let py = y0; py <= y1; py += step) {
      const dy = py - cy;
      for (let px = x0; px <= x1; px += step) {
        const dx = px - cx;
        if (dx * dx + dy * dy > r2) continue;
        const facet = sampleFoilMicroFacet(px, py);
        const lum = Math.max(24, Math.min(255, Math.round(peak + (facet.height * 46 + facet.sparkle * 78) * grain)));
        bCtx.fillStyle = `rgb(${lum}, ${lum}, ${lum})`;
        bCtx.fillRect(px, py, step, step);
        // Subtle local roughness sparkle variance so bright window boundaries break into crisp glittery flecks
        if (Math.abs(facet.sparkle) > 0.35) {
          const roughJitter = Math.max(4, Math.min(245, Math.round(pbr.roughnessByte - facet.sparkle * 65 * grain)));
          mCtx.save();
          applyClipRect(mCtx, opts.clipRect, s);
          mCtx.globalAlpha = Math.min(1, alpha * 0.75);
          mCtx.fillStyle = `rgb(0, ${roughJitter}, ${pbr.metalnessByte})`;
          mCtx.fillRect(px, py, step, step);
          mCtx.restore();
        }
      }
    }
  }
  bCtx.restore();
}

export const surfacePaint3d = {
  hasPaint(objId: string): boolean {
    return surfaces.has(objId);
  },
  getTextures(objId: string): SurfacePaintTextures | null {
    return surfaces.get(objId)?.textures ?? null;
  },
  beginStroke(objId: string, baseColor: string, seedImage?: CanvasImageSource | null) {
    const entry = ensureSurface(objId, baseColor, seedImage);
    entry.undoStack.push({
      albedo: cloneCanvas(entry.albedoCanvas),
      mr: cloneCanvas(entry.mrCanvas),
      bump: cloneCanvas(entry.bumpCanvas),
    });
    if (entry.undoStack.length > MAX_UNDO) entry.undoStack.shift();
  },
  paintDab(objId: string, baseColor: string, uv: UVPoint, opts: SurfacePaintDabOptions) {
    const entry = ensureSurface(objId, baseColor);
    stampDab(entry, uv, opts);
    markTexturesDirty(entry);
    emitChange();
  },
  paintSegment(objId: string, baseColor: string, from: UVPoint, to: UVPoint, opts: SurfacePaintDabOptions) {
    const entry = ensureSurface(objId, baseColor);
    const effR = Math.max(1.5, opts.radiusPx * (opts.uvScale ?? 1));
    const pts = interpolateUVStroke(from, to, Math.max(1.5, effR * 0.35), SURFACE_TEX_SIZE);
    for (const pt of pts) stampDab(entry, pt, opts);
    markTexturesDirty(entry);
    emitChange();
  },
  canUndo(objId: string): boolean {
    return (surfaces.get(objId)?.undoStack.length ?? 0) > 0;
  },
  undo(objId: string): boolean {
    const entry = surfaces.get(objId);
    const snap = entry?.undoStack.pop();
    if (!entry || !snap) return false;
    entry.albedoCtx.clearRect(0, 0, SURFACE_TEX_SIZE, SURFACE_TEX_SIZE);
    entry.albedoCtx.drawImage(snap.albedo, 0, 0);
    entry.mrCtx.clearRect(0, 0, SURFACE_TEX_SIZE, SURFACE_TEX_SIZE);
    entry.mrCtx.drawImage(snap.mr, 0, 0);
    entry.bumpCtx.clearRect(0, 0, SURFACE_TEX_SIZE, SURFACE_TEX_SIZE);
    entry.bumpCtx.drawImage(snap.bump, 0, 0);
    markTexturesDirty(entry);
    emitChange();
    return true;
  },
  clear(objId: string, baseColor: string) {
    const entry = surfaces.get(objId);
    if (!entry) return;
    surfacePaint3d.beginStroke(objId, baseColor);
    fillBaseSurface(entry, baseColor);
    emitChange();
  },
  /** Bind a painted 2D tangent-space normal map RGBA buffer directly onto a 3D object's normalMap */
  setNormalMapFromRgba(
    objId: string,
    baseColor: string,
    rgba: Uint8Array | Uint8ClampedArray,
    width: number,
    height: number,
    normalScale = 1.0,
  ) {
    const entry = ensureSurface(objId, baseColor);
    if (!entry.normalCanvas) {
      const c = document.createElement('canvas');
      c.width = SURFACE_TEX_SIZE;
      c.height = SURFACE_TEX_SIZE;
      entry.normalCanvas = c;
      entry.normalCtx = c.getContext('2d')!;
    }
    const ctx = entry.normalCtx!;
    ctx.fillStyle = '#8080ff';
    ctx.fillRect(0, 0, SURFACE_TEX_SIZE, SURFACE_TEX_SIZE);
    const tmp = document.createElement('canvas');
    tmp.width = Math.max(1, width);
    tmp.height = Math.max(1, height);
    const tCtx = tmp.getContext('2d');
    if (tCtx) {
      const img = new ImageData(new Uint8ClampedArray(rgba), tmp.width, tmp.height);
      tCtx.putImageData(img, 0, 0);
      ctx.drawImage(tmp, 0, 0, SURFACE_TEX_SIZE, SURFACE_TEX_SIZE);
    }
    if (!entry.textures.normalMap) {
      entry.textures.normalMap = createCanvasTexture(entry.normalCanvas, false);
    }
    entry.textures.normalMap.needsUpdate = true;
    entry.textures.normalScale = Math.max(0.1, Math.min(3, normalScale));
    entry.textures.revision += 1;
    emitChange();
  },
  clearNormalMap(objId: string) {
    const entry = surfaces.get(objId);
    if (!entry || !entry.textures.normalMap) return;
    entry.textures.normalMap.dispose();
    entry.textures.normalMap = null;
    entry.textures.revision += 1;
    emitChange();
  },
};

registerSurfacePaintProvider((objId) => surfacePaint3d.getTextures(objId));

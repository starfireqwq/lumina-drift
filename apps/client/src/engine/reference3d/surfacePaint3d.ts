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
  albedoCtx: CanvasRenderingContext2D;
  mrCtx: CanvasRenderingContext2D;
  bumpCtx: CanvasRenderingContext2D;
  textures: SurfacePaintTextures;
  undoStack: Array<{ albedo: ImageData; mr: ImageData; bump: ImageData }>;
}

const surfaces = new Map<string, PaintSurfaceEntry>();
const MAX_UNDO = 12;

function emitChange() {
  emitSurfacePaintChange();
}

function fillBaseSurface(entry: PaintSurfaceEntry, baseColor: string) {
  entry.baseColor = baseColor;
  const s = SURFACE_TEX_SIZE;
  // Albedo: object base color (matte paper / clay)
  entry.albedoCtx.globalCompositeOperation = 'source-over';
  entry.albedoCtx.globalAlpha = 1;
  entry.albedoCtx.fillStyle = baseColor;
  entry.albedoCtx.fillRect(0, 0, s, s);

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

function ensureSurface(objId: string, baseColor: string): PaintSurfaceEntry {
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
  const albedoCtx = albedoCanvas.getContext('2d', { willReadFrequently: true })!;
  const mrCtx = mrCanvas.getContext('2d', { willReadFrequently: true })!;
  const bumpCtx = bumpCanvas.getContext('2d', { willReadFrequently: true })!;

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
      bumpScale: 0.045,
      revision: 1,
    },
    undoStack: [],
  };
  fillBaseSurface(entry, baseColor);
  surfaces.set(objId, entry);
  return entry;
}

function stampDab(entry: PaintSurfaceEntry, uv: UVPoint, opts: SurfacePaintDabOptions) {
  const s = SURFACE_TEX_SIZE;
  const cx = uv.u * s;
  const cy = (1 - uv.v) * s; // Canvas Y=0 is top, UV V=1 is top
  const r = Math.max(2, Math.min(180, opts.radiusPx));
  const alpha = Math.max(0.05, Math.min(1, opts.opacity));

  // 1. Albedo dab
  const aCtx = entry.albedoCtx;
  aCtx.save();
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
  mCtx.globalAlpha = Math.min(1, alpha * 1.15);
  mCtx.fillStyle = `rgb(0, ${pbr.roughnessByte}, ${pbr.metalnessByte})`;
  mCtx.beginPath();
  mCtx.arc(cx, cy, r, 0, Math.PI * 2);
  mCtx.fill();
  mCtx.restore();

  // 3. Bump height + optional foil micro-grain sparkles
  const bCtx = entry.bumpCtx;
  bCtx.save();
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
  if (grain > 0.05) {
    const specks = Math.max(4, Math.round(r * grain * 0.85));
    for (let i = 0; i < specks; i++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = Math.sqrt(Math.random()) * r * 0.92;
      const gx = cx + Math.cos(ang) * dist;
      const gy = cy + Math.sin(ang) * dist;
      const lum = Math.max(60, Math.min(255, Math.round(peak + (Math.random() - 0.45) * 90 * grain)));
      bCtx.fillStyle = `rgb(${lum}, ${lum}, ${lum})`;
      bCtx.fillRect(gx, gy, 2, 2);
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
  beginStroke(objId: string, baseColor: string) {
    const entry = ensureSurface(objId, baseColor);
    const s = SURFACE_TEX_SIZE;
    entry.undoStack.push({
      albedo: entry.albedoCtx.getImageData(0, 0, s, s),
      mr: entry.mrCtx.getImageData(0, 0, s, s),
      bump: entry.bumpCtx.getImageData(0, 0, s, s),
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
    const pts = interpolateUVStroke(from, to, Math.max(2, opts.radiusPx * 0.35), SURFACE_TEX_SIZE);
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
    entry.albedoCtx.putImageData(snap.albedo, 0, 0);
    entry.mrCtx.putImageData(snap.mr, 0, 0);
    entry.bumpCtx.putImageData(snap.bump, 0, 0);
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
};

registerSurfacePaintProvider((objId) => surfacePaint3d.getTextures(objId));

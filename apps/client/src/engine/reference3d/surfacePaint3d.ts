/**
 * Paint on 3D objects. Each painted object has three textures, kept as plain pixel arrays:
 * - albedo: colour (alpha stays the model's own, so cut-out hair and skirts keep their shape)
 * - look: red = rainbow, green = roughness, blue = metal
 * - relief: red = height, green = how creased the foil is, blue = foil or not (foilMaterial3d draws it)
 *
 * A stroke is a coverage mask over the pixels as they were when it began, so going over the same place
 * again within one stroke never builds up, and undo only stores the tiles that were touched.
 */
import * as THREE from 'three';
import { materialToPbrBytes, type SurfaceMaterialConfig } from '../materialBrush';
import { FOIL_ENV_PRESETS } from '../foilEnvReflection';
import type { FoilLook } from './foilMaterial3d';
import type { SurfacePaintTextures } from './scene3dThree';
import { coverStroke, coverView, type PaintGeometry } from './surfaceRaster';
import { emitSurfacePaintChange, findPaintTarget, onSurfacePaintChange, registerSurfacePaintProvider } from './surfacePaintBus';
import { canvasHistory, type PaintStep } from './canvasHistory';
import { dropModel, getModel, putModel, scene3dStore } from './scene3dStore';
export { onSurfacePaintChange };

export const SURFACE_TEX_SIZE = 1024;

export interface UVPoint {
  u: number;
  v: number;
}

/** What gets painted: any mix of colour, surface (metal, gloss, rainbow) and relief */
export interface SurfaceParts { color: boolean; surface: boolean; relief: boolean }

export interface SurfaceLook {
  color: string;
  opacity: number;
  eraser?: boolean;
  parts?: SurfaceParts;
  material: Pick<SurfaceMaterialConfig, 'enabled' | 'metallic' | 'smoothness' | 'bump' | 'iridescence' | 'envPreset' | 'bands'>;
}

/**
 * What the object already wears in `rect` [u0, v0, u1, v1] of its texture: a picture tinted with `color`, or
 * just the colour. `range` is how often the picture repeats there (default once).
 */
export interface PaintSeed {
  image: CanvasImageSource | null;
  color: string;
  rect: [number, number, number, number];
  range?: [number, number, number, number];
  look?: { image: CanvasImageSource | null; roughness: number; metalness: number };
}

export interface PaintTarget {
  objId: string;
  /** Paint saved with the scene for this object */
  savedId?: string;
  baseColor: string;
  seeds: PaintSeed[];
  geometry: PaintGeometry;
}

type V3 = [number, number, number];
type Channel = 'albedo' | 'look' | 'relief';
const CHANNELS: Channel[] = ['albedo', 'look', 'relief'];
export type SurfaceChannel = 'color' | 'gloss' | 'metal' | 'rainbow' | 'relief';

const TILE = 64;
/** A square of the texture as it was before the stroke (only the parts the stroke changes) and how far the stroke covers it */
interface Tile { before: Partial<Record<Channel, Uint8ClampedArray>>; mask: Uint8Array }
type Tiles = Map<number, Tile>;

interface PaintSurface {
  objId: string;
  size: number;
  albedo: Uint8ClampedArray;
  look: Uint8ClampedArray;
  relief: Uint8ClampedArray;
  /** The object's own pictures, for the eraser: made the first time it is used, null when there are none */
  seed?: { albedo: Uint8ClampedArray | null; look: Uint8ClampedArray | null };
  baseColor: [number, number, number];
  textures: SurfacePaintTextures;
  normalCanvas?: HTMLCanvasElement;
  stroke: Tiles | null;
  /** The room its foil reflected before the stroke */
  strokeFoil?: FoilLook;
  /** Made, but nothing is painted on it: the object keeps its own look */
  blank: boolean;
  strokeBlank: boolean;
  touched: Set<Channel>;
  /** Tiles changed since the flat view last looked */
  dirty: Set<number>;
  /** Saved copy in the model store that these pixels match */
  savedId?: string;
  changes: number;
  usedAt: number;
  /** After a failed save, when to try again */
  retryAt: number;
}

const surfaces = new Map<string, PaintSurface>();
const loading = new Map<string, Promise<void>>();
const MAX_SURFACES = 6;
const PLAIN_ROUGHNESS = 224;

const rgbOf = (hex: string): [number, number, number] => {
  const n = parseInt(/^#?([0-9a-f]{6})$/i.exec(hex.trim())?.[1] ?? 'c8ccd4', 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
};

/** Phones get half the detail: a quarter of the memory, and faster uploads */
export function surfaceSize(): number {
  if (typeof window === 'undefined' || !window.matchMedia) return SURFACE_TEX_SIZE;
  return window.matchMedia('(pointer: coarse)').matches ? SURFACE_TEX_SIZE : SURFACE_TEX_SIZE * 2;
}

function texture(data: Uint8ClampedArray, size: number, srgb: boolean): THREE.DataTexture {
  const tex = new THREE.DataTexture(data as unknown as Uint8Array<ArrayBuffer>, size, size, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function plain(size: number, r: number, g: number, b: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(size * size * 4);
  new Uint32Array(out.buffer).fill(((255 << 24) | (b << 16) | (g << 8) | r) >>> 0);
  return out;
}

/** The object's own pictures as texture pixels (rows from v = 0) */
function drawSeeds(seeds: PaintSeed[], size: number, part: 'albedo' | 'look'): Uint8ClampedArray | null {
  const layers = seeds.map((s) => {
    if (part === 'albedo') return { ...s, tint: s.color };
    const byte = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255);
    return { ...s, image: s.look?.image ?? null, tint: `rgb(0,${byte(s.look?.roughness ?? 0.88)},${byte(s.look?.metalness ?? 0)})` };
  });
  if (part === 'look' ? !seeds.some((s) => s.look) : !layers.some((s) => s.image) && seeds.length < 2) return null;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  // Rows go from v = 0 up, pictures from the top down
  ctx.translate(0, size);
  ctx.scale(1, -1);
  for (const { image, tint, rect, range = [0, 0, 1, 1] } of layers) {
    const x0 = Math.floor(rect[0] * size), y0 = Math.floor((1 - rect[3]) * size);
    const w = Math.ceil(rect[2] * size) - x0, h = Math.ceil((1 - rect[1]) * size) - y0;
    const sheet = () => {
      const made = document.createElement('canvas');
      made.width = Math.max(1, w);
      made.height = Math.max(1, h);
      return made.getContext('2d')!;
    };
    const c = sheet();
    const across = range[2] - range[0], down = range[3] - range[1];
    const worn = sheet();
    const repeat = () => {
      if (!image || across * down > 4096) return false;
      try {
        for (let y = 0; y < down; y++) for (let x = 0; x < across; x++) worn.drawImage(image, (x * w) / across, (y * h) / down, w / across, h / down);
        return true;
      } catch { return false; /* not ready, or from another site */ }
    };
    if (repeat()) {
      // Multiply by the tint, keeping the picture's own see-through parts
      c.drawImage(worn.canvas, 0, 0);
      c.globalCompositeOperation = 'multiply';
      c.fillStyle = tint;
      c.fillRect(0, 0, w, h);
      c.globalCompositeOperation = 'destination-in';
      c.drawImage(worn.canvas, 0, 0);
    } else {
      c.fillStyle = tint;
      c.fillRect(0, 0, w, h);
    }
    ctx.drawImage(c.canvas, x0, y0); // the flip above also moves the tile to its own row
  }
  return ctx.getImageData(0, 0, size, size).data;
}

function makeSurface(objId: string, size: number, baseColor: string, pixels: Partial<Record<Channel, Uint8ClampedArray | null>>): PaintSurface {
  const base = rgbOf(baseColor);
  const albedo = pixels.albedo ?? plain(size, ...base);
  const look = pixels.look ?? plain(size, 0, PLAIN_ROUGHNESS, 0);
  const relief = pixels.relief ?? plain(size, 128, 0, 0);
  const surface: PaintSurface = {
    objId, size, albedo, look, relief, baseColor: base,
    textures: { albedoMap: texture(albedo, size, true), mrMap: texture(look, size, false), bumpMap: texture(relief, size, false), bumpScale: 0.02, revision: 1 },
    stroke: null, blank: false, strokeBlank: false, touched: new Set(), dirty: new Set(), changes: 0, usedAt: Date.now(), retryAt: 0,
  };
  surfaces.set(objId, surface);
  forgetOldSurfaces(objId);
  return surface;
}

/** Painted objects that are saved and no longer in any open scene give their memory back */
function forgetOldSurfaces(keep: string) {
  if (surfaces.size <= MAX_SURFACES) return;
  for (const s of [...surfaces.values()].sort((a, b) => a.usedAt - b.usedAt)) {
    if (surfaces.size <= MAX_SURFACES) return;
    if (s.objId === keep || s.changes > 0 || scene3dStore.colorOf(s.objId) !== null) continue;
    disposeTextures(s);
    surfaces.delete(s.objId);
  }
}

function disposeTextures(s: PaintSurface) {
  for (const t of [s.textures.albedoMap, s.textures.mrMap, s.textures.bumpMap, s.textures.normalMap]) t?.dispose();
}

function ensureSurface(target: Pick<PaintTarget, 'objId' | 'baseColor' | 'seeds'>): PaintSurface {
  const have = surfaces.get(target.objId);
  if (have) {
    have.usedAt = Date.now();
    return have;
  }
  const size = surfaceSize();
  const made = makeSurface(target.objId, size, target.baseColor, { albedo: drawSeeds(target.seeds, size, 'albedo'), look: drawSeeds(target.seeds, size, 'look') });
  made.blank = true;
  return made;
}

function beginChange(s: PaintSurface) {
  s.stroke = new Map();
  s.strokeFoil = s.textures.foil as FoilLook | undefined;
  s.strokeBlank = s.blank;
  s.blank = false;
}

function eachRow(size: number, tile: number, fn: (at: number, row: number) => void) {
  const across = size / TILE;
  const x = (tile % across) * TILE, y = Math.floor(tile / across) * TILE;
  for (let r = 0; r < TILE; r++) fn(((y + r) * size + x) * 4, r * TILE * 4);
}

function newTile(s: PaintSurface, id: number, channels: Channel[]): Tile {
  const tile: Tile = { before: {}, mask: new Uint8Array(TILE * TILE) };
  for (const c of channels) {
    const out = new Uint8ClampedArray(TILE * TILE * 4);
    eachRow(s.size, id, (at, row) => out.set(s[c].subarray(at, at + TILE * 4), row));
    tile.before[c] = out;
  }
  return tile;
}

/** Returns a function that lays `look` over one texel; the strongest coverage of the stroke wins */
function painter(s: PaintSurface, target: Pick<PaintTarget, 'seeds'>, look: SurfaceLook) {
  const stroke = s.stroke!;
  if (look.eraser) s.seed ??= { albedo: drawSeeds(target.seeds, s.size, 'albedo'), look: drawSeeds(target.seeds, s.size, 'look') };
  const parts = look.parts ?? { color: true, surface: true, relief: true };
  const { material: m } = look;
  const rgb = rgbOf(look.color);
  const pbr = look.eraser || !m.enabled ? { roughnessByte: look.eraser ? PLAIN_ROUGHNESS : 215, metalnessByte: look.eraser ? 0 : 6, bumpByte: 128 } : materialToPbrBytes(m);
  const foil = !look.eraser && m.enabled && m.metallic >= 0.15;
  const crease = foil ? Math.round(m.bump * 255) : 0;
  const rainbow = look.eraser || !m.enabled ? 0 : Math.round(Math.max(0, Math.min(1, m.iridescence)) * 255);
  const strength = Math.max(0.02, Math.min(1, look.opacity));
  const { size, albedo, look: surf, relief, seed, baseColor } = s;
  if (parts.color) s.touched.add('albedo');
  if (parts.surface) s.touched.add('look');
  if (parts.relief || parts.surface) s.touched.add('relief');
  const channels = [...s.touched];
  const across = size / TILE;
  let lastId = -1, tile: Tile | undefined;
  if (foil && parts.surface) s.textures.foil = { envPreset: m.envPreset, bands: m.bands };

  return (texel: number, coverage: number, own?: ArrayLike<number>) => {
    const x = texel % size, y = (texel - x) / size;
    const id = (y >> 6) * across + (x >> 6);
    if (id !== lastId) {
      tile = stroke.get(id);
      if (!tile) stroke.set(id, tile = newTile(s, id, channels));
      s.dirty.add(id);
      lastId = id;
    }
    const { mask, before } = tile!, local = (y & 63) * TILE + (x & 63);
    const cover = Math.round(coverage * strength * 255);
    if (cover <= mask[local]) return;
    mask[local] = cover;
    const a = cover / 255, i = texel * 4, l = local * 4;
    if (parts.color) {
      const was = before.albedo!;
      for (let c = 0; c < 3; c++) {
        const to = look.eraser ? (seed?.albedo ? seed.albedo[i + c] : baseColor[c]) : own ? own[c] : rgb[c];
        albedo[i + c] = was[l + c] + (to - was[l + c]) * a;
      }
    }
    if (!parts.surface && !parts.relief) return;
    const relieved = before.relief!;
    if (parts.surface) {
      const was = before.look!;
      const back = look.eraser ? seed?.look : null;
      const rough = back ? back[i + 1] : pbr.roughnessByte;
      const metal = back ? back[i + 2] : pbr.metalnessByte;
      surf[i] = was[l] + (rainbow - was[l]) * a;
      surf[i + 1] = was[l + 1] + (rough - was[l + 1]) * a;
      surf[i + 2] = was[l + 2] + (metal - was[l + 2]) * a;
      relief[i + 1] = relieved[l + 1] + (crease - relieved[l + 1]) * a;
      relief[i + 2] = relieved[l + 2] + ((foil ? 255 : 0) - relieved[l + 2]) * a;
    }
    if (parts.relief) relief[i] = relieved[l] + (pbr.bumpByte - relieved[l]) * a;
  };
}

function show(s: PaintSurface, channels: Iterable<Channel> = s.touched) {
  const { textures: t } = s;
  for (const c of channels) (c === 'albedo' ? t.albedoMap : c === 'look' ? t.mrMap : t.bumpMap).needsUpdate = true;
  t.revision += 1;
  emitSurfacePaintChange();
}

/** A square of one colour is kept as that colour */
function compact(square: Uint8ClampedArray): Uint8ClampedArray {
  const texels = new Uint32Array(square.buffer, square.byteOffset, square.byteLength / 4);
  return texels.every((v) => v === texels[0]) ? square.slice(0, 4) : square;
}
function expand(square: Uint8ClampedArray): Uint8ClampedArray {
  if (square.length > 4) return square;
  const out = new Uint8ClampedArray(TILE * TILE * 4);
  new Uint32Array(out.buffer).fill(new Uint32Array(square.slice().buffer)[0]);
  return out;
}
function putSquare(s: PaintSurface, id: number, c: Channel, square: Uint8ClampedArray) {
  const from = expand(square);
  eachRow(s.size, id, (at, row) => s[c].set(from.subarray(row, row + TILE * 4), at));
  s.dirty.add(id);
}
const stepBytes = (tiles: PaintStep['tiles']) => {
  let bytes = 0;
  for (const tile of tiles.values()) for (const square of Object.values(tile)) bytes += square.byteLength + 64;
  return bytes;
};

/** The stroke is done: it becomes a step in the canvas's undo list */
function finish(s: PaintSurface) {
  const { stroke } = s;
  s.stroke = null;
  if (stroke?.size) {
    s.changes += 1;
    const tiles: PaintStep['tiles'] = new Map();
    for (const [id, { before }] of stroke) {
      tiles.set(id, Object.fromEntries(Object.entries(before).map(([c, square]) => [c, compact(square)])));
    }
    canvasHistory().paint({ objId: s.objId, tiles, foil: s.strokeFoil, blank: s.strokeBlank, bytes: stepBytes(tiles) });
  } else s.blank = s.strokeBlank;
  scheduleSave();
}

function whole(target: PaintTarget, fill: (s: PaintSurface) => void) {
  const s = ensureSurface(target);
  beginChange(s);
  s.touched.clear();
  fill(s);
  show(s);
  finish(s);
}

let active: { s: PaintSurface; target: PaintTarget; put: ReturnType<typeof painter>; radius: number; last: V3 | null; lastUv: UVPoint | null } | null = null;

export const surfacePaint3d = {
  hasPaint: (objId: string) => surfaces.get(objId)?.blank === false,
  getTextures(objId: string, savedId?: string): SurfacePaintTextures | null {
    const s = surfaces.get(objId);
    if (!s && savedId) void loadSaved(objId, savedId);
    if (s && s.changes > 0 && !saveTimer && !s.stroke && Date.now() > s.retryAt) scheduleSave();
    return s && !s.blank ? s.textures : null;
  },
  /** Texture pixels, for the flat view */
  pixels(target: PaintTarget) {
    const { size, albedo, look, relief } = ensureSurface(target);
    return { size, albedo, look, relief };
  },
  /** Squares of 64 × 64 that changed since the last call */
  takeDirty(objId: string): number[] {
    const s = surfaces.get(objId);
    const ids = [...(s?.dirty ?? [])];
    s?.dirty.clear();
    return ids;
  },
  revision: (objId: string) => surfaces.get(objId)?.textures.revision ?? 0,

  /** `radius` is in metres on the object, or in texture widths for strokes on the flat view */
  begin(target: PaintTarget, look: SurfaceLook, radius: number) {
    surfacePaint3d.end();
    const s = ensureSurface(target);
    beginChange(s);
    s.touched.clear();
    active = { s, target, put: painter(s, target, look), radius, last: null, lastUv: null };
  },
  /** Carries the stroke on to a point on the object */
  strokeTo(point: V3, normal: V3, pressure = 1) {
    if (!active) return;
    const { s, target, put, last } = active;
    const radius = active.radius * pressure;
    // Jumping to another limb is a new spot, not a line through the air
    const from = last && Math.hypot(point[0] - last[0], point[1] - last[1], point[2] - last[2]) < Math.max(0.12, radius * 6) ? last : point;
    coverStroke(target.geometry, s.size, from, point, normal, radius, put);
    active.last = point;
    show(s);
  },
  /** Carries the stroke on across the flat texture */
  strokeToUv(uv: UVPoint, pressure = 1) {
    if (!active) return;
    const { s, put, radius, lastUv } = active;
    const a = lastUv ?? uv, { size } = s, r = Math.max(0.5, radius * pressure * size);
    const ax = a.u * size, ay = a.v * size, dx = uv.u * size - ax, dy = uv.v * size - ay, len2 = dx * dx + dy * dy;
    const x1 = Math.min(size - 1, Math.ceil(Math.max(ax, ax + dx) + r)), y1 = Math.min(size - 1, Math.ceil(Math.max(ay, ay + dy) + r));
    for (let y = Math.max(0, Math.floor(Math.min(ay, ay + dy) - r)); y <= y1; y++) {
      for (let x = Math.max(0, Math.floor(Math.min(ax, ax + dx) - r)); x <= x1; x++) {
        const px = x + 0.5 - ax, py = y + 0.5 - ay;
        const t = len2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / len2)) : 0;
        const c = r - Math.hypot(px - dx * t, py - dy * t) + 0.5;
        if (c > 0) put(y * size + x, Math.min(1, c));
      }
    }
    active.lastUv = uv;
    show(s);
  },
  end() {
    if (!active) return;
    const { s } = active;
    active = null;
    finish(s);
  },

  /** The whole object */
  fill(target: PaintTarget, look: SurfaceLook) {
    whole(target, (s) => {
      const put = painter(s, target, look);
      for (let i = 0; i < s.size * s.size; i++) put(i, 1);
    });
  },
  /** A picture or selection as seen by a camera: `picture` covers the view. `useColor` paints its own colours, else `look`'s */
  project(target: PaintTarget, picture: ImageData, viewProj: ArrayLike<number>, look: SurfaceLook, useColor: boolean) {
    whole(target, (s) => {
      const put = painter(s, target, look), { width: w, height: h, data } = picture;
      const rgba = new Float32Array(4);
      coverView(target.geometry, s.size, viewProj, w / h, (texel, u, v) => {
        sample(data, w, h, u, v, rgba);
        if (rgba[3] > 0.004) put(texel, rgba[3], useColor ? rgba : undefined);
      });
    });
  },
  /** A picture or selection laid straight on the flat texture: same shape as the texture, rows from v = 1 like any image */
  stampFlat(target: PaintTarget, picture: ImageData, look: SurfaceLook, useColor: boolean) {
    whole(target, (s) => {
      const put = painter(s, target, look), { width: w, height: h, data } = picture;
      const rgba = new Float32Array(4);
      for (let y = 0; y < s.size; y++) for (let x = 0; x < s.size; x++) {
        sample(data, w, h, (x + 0.5) / s.size, 1 - (y + 0.5) / s.size, rgba);
        if (rgba[3] > 0.004) put(y * s.size + x, rgba[3], useColor ? rgba : undefined);
      }
    });
  },

  /** A copied object keeps the paint, also what is not saved yet */
  copy(fromId: string, toId: string) {
    const s = surfaces.get(fromId);
    if (!s) return;
    const twin = makeSurface(toId, s.size, '#ffffff', { albedo: s.albedo.slice(), look: s.look.slice(), relief: s.relief.slice() });
    twin.baseColor = s.baseColor;
    twin.textures.foil = s.textures.foil;
    twin.blank = s.blank;
    twin.changes = 1;
  },

  /** Takes the stroke being drawn away again */
  cancel() {
    if (!active) return;
    const { s } = active;
    active = null;
    for (const [id, { before }] of s.stroke ?? []) for (const c of CHANNELS) if (before[c]) putSquare(s, id, c, before[c]);
    s.textures.foil = s.strokeFoil;
    s.blank = s.strokeBlank;
    s.stroke = null;
    show(s, CHANNELS);
  },
  /** Undo and redo: the object gets the paint in the step, the step what the object had */
  async swap(step: PaintStep, savedId?: string): Promise<boolean> {
    surfacePaint3d.end();
    if (!surfaces.has(step.objId) && savedId) await loadSaved(step.objId, savedId);
    const s = surfaces.get(step.objId);
    if (!s) return false;
    for (const [id, tile] of step.tiles) for (const c of CHANNELS) {
      const next = tile[c];
      if (!next) continue;
      const was = new Uint8ClampedArray(TILE * TILE * 4);
      eachRow(s.size, id, (at, row) => was.set(s[c].subarray(at, at + TILE * 4), row));
      putSquare(s, id, c, next);
      tile[c] = compact(was);
    }
    const foil = s.textures.foil;
    s.textures.foil = step.foil as FoilLook | undefined;
    step.foil = foil;
    [s.blank, step.blank] = [step.blank, s.blank];
    step.bytes = stepBytes(step.tiles);
    s.changes += 1;
    show(s, CHANNELS);
    scheduleSave();
    return true;
  },
  /** Back to how the object looked before any paint (can be undone) */
  clear(target: PaintTarget) {
    const s = surfaces.get(target.objId);
    if (!s) return;
    surfacePaint3d.fill(target, { color: target.baseColor, opacity: 1, eraser: true, material: { enabled: false, metallic: 0, smoothness: 0, bump: 0, iridescence: 0, envPreset: 'studio_window', bands: 1 } });
    s.blank = true;
    show(s, CHANNELS);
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
    const s = ensureSurface(findPaintTarget(objId) ?? { objId, baseColor, seeds: [] });
    s.blank = false;
    s.normalCanvas ??= document.createElement('canvas');
    s.normalCanvas.width = s.normalCanvas.height = SURFACE_TEX_SIZE;
    const ctx = s.normalCanvas.getContext('2d')!;
    ctx.fillStyle = '#8080ff';
    ctx.fillRect(0, 0, SURFACE_TEX_SIZE, SURFACE_TEX_SIZE);
    const tmp = document.createElement('canvas');
    tmp.width = Math.max(1, width);
    tmp.height = Math.max(1, height);
    const tCtx = tmp.getContext('2d');
    if (tCtx) {
      tCtx.putImageData(new ImageData(new Uint8ClampedArray(rgba), tmp.width, tmp.height), 0, 0);
      ctx.drawImage(tmp, 0, 0, SURFACE_TEX_SIZE, SURFACE_TEX_SIZE);
    }
    s.textures.normalMap ??= new THREE.CanvasTexture(s.normalCanvas);
    s.textures.normalMap.needsUpdate = true;
    s.textures.normalScale = Math.max(0.1, Math.min(3, normalScale));
    show(s, []);
  },
  clearNormalMap(objId: string) {
    const s = surfaces.get(objId);
    if (!s?.textures.normalMap) return;
    s.textures.normalMap.dispose();
    s.textures.normalMap = null;
    show(s, []);
  },
};

/** Smooth sample with straight alpha; colour is weighted by alpha so edges do not darken */
function sample(d: Uint8ClampedArray, w: number, h: number, u: number, v: number, out: Float32Array) {
  const x = u * w - 0.5, y = v * h - 0.5, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  let r = 0, g = 0, b = 0, a = 0;
  for (let k = 0; k < 4; k++) {
    const px = Math.max(0, Math.min(w - 1, x0 + (k & 1))), py = Math.max(0, Math.min(h - 1, y0 + (k >> 1)));
    const i = (py * w + px) * 4, f = ((k & 1) ? fx : 1 - fx) * ((k >> 1) ? fy : 1 - fy) * d[i + 3];
    r += d[i] * f; g += d[i + 1] * f; b += d[i + 2] * f; a += f;
  }
  out[3] = a / 255;
  if (a > 0) { out[0] = r / a; out[1] = g / a; out[2] = b / a; }
}

// ---------------------------------------------------------------- keeping paint with the scene

/** File: 'LDSP', u32 header length, JSON { v, size, foil, parts: [channel, bytes][] }, then the pictures */
async function pack(s: PaintSurface): Promise<Uint8Array> {
  const files: Array<[Channel, Uint8Array]> = [];
  const { size, textures: { foil } } = s;
  const copies = CHANNELS.map((c) => [c, new Uint8ClampedArray(s[c])] as const);
  for (const [c, data] of copies) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    canvas.getContext('2d')!.putImageData(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, size, size), 0, 0);
    // Everything but colour keeps separate values in red, green and blue, which lossy formats smear together
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, c === 'albedo' ? 'image/webp' : 'image/png', 0.93));
    if (!blob) throw new Error('paint could not be saved');
    files.push([c, new Uint8Array(await blob.arrayBuffer())]);
  }
  const head = new TextEncoder().encode(JSON.stringify({ v: 1, size, foil, parts: files.map(([c, b]) => [c, b.length]) }));
  return new Uint8Array(await new Blob(['LDSP', new Uint32Array([head.length]), head, ...files.map(([, b]) => b)] as BlobPart[]).arrayBuffer());
}

async function unpack(bytes: Uint8Array) {
  if (new TextDecoder().decode(bytes.subarray(0, 4)) !== 'LDSP') throw new Error('not a paint file');
  const length = new DataView(bytes.buffer, bytes.byteOffset).getUint32(4, true);
  const head = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + length))) as { size: number; foil?: FoilLook; parts: Array<[Channel, number]> };
  if (![1024, 2048].includes(head.size)) throw new Error('unknown paint size');
  const size = Math.min(head.size, surfaceSize());
  const pixels: Partial<Record<Channel, Uint8ClampedArray>> = {};
  let at = 8 + length;
  for (const [c, n] of head.parts) {
    if (!CHANNELS.includes(c)) throw new Error('unknown paint part');
    const picture = await createImageBitmap(new Blob([bytes.slice(at, at + n)]), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    at += n;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(picture, 0, 0, size, size);
    pixels[c] = ctx.getImageData(0, 0, size, size).data;
  }
  const foil = head.foil && FOIL_ENV_PRESETS.includes(head.foil.envPreset) ? { envPreset: head.foil.envPreset, bands: Math.max(0.5, Math.min(8, Number(head.foil.bands) || 1.6)) } : undefined;
  return { size, foil, pixels };
}

/** Files that are not on this device; asked for again once another file has arrived */
const missing = new Set<string>();
let missingEpoch = -1;
function loadSaved(objId: string, savedId: string): Promise<void> {
  const running = loading.get(objId);
  if (running) return running;
  if (missingEpoch !== scene3dStore.getModelEpoch()) {
    missing.clear();
    missingEpoch = scene3dStore.getModelEpoch();
  }
  if (missing.has(savedId)) return Promise.resolve();
  const job = (async () => {
    try {
      const file = await getModel(savedId);
      if (!file) { missing.add(savedId); return; }
      const { size, foil, pixels } = await unpack(file.bytes);
      if (surfaces.has(objId)) return;
      const color = scene3dStore.colorOf(objId) ?? '#c8ccd4';
      const s = makeSurface(objId, size, color, pixels);
      s.savedId = savedId;
      s.textures.foil = foil;
      emitSurfacePaintChange();
    } catch (error) {
      missing.add(savedId);
      console.warn('[3d paint] saved paint could not be read:', error);
    } finally {
      loading.delete(objId);
    }
  })();
  loading.set(objId, job);
  return job;
}

/** Older versions of saved paint, deleted when no scene or undo step needs them */
const replaced = new Set<string>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let saving: Promise<void> = Promise.resolve();
function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { void savePaint(); }, 1200);
}

/** Stores every changed surface and links it to its object. Saving a project waits for this. */
export function savePaint(): Promise<void> {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  saving = saving.then(async () => {
    for (const s of [...surfaces.values()]) {
      if (s.changes === 0 || s.stroke || !scene3dStore.mentions(s.objId)) continue;
      const seen = s.changes;
      try {
        const hash = s.blank ? undefined : (await putModel(await pack(s), 'paint', 'paint')).hash;
        s.changes -= seen;
        const old = s.savedId;
        s.savedId = hash;
        scene3dStore.setPaintFile(s.objId, hash);
        if (old && old !== hash) replaced.add(old);
      } catch (error) {
        s.retryAt = Date.now() + 30_000;
        console.warn('[3d paint] paint not saved yet:', error);
      }
    }
  });
  // Once the scene that names the new files is stored itself
  setTimeout(() => { for (const hash of replaced) { replaced.delete(hash); void dropModel(hash).then((gone) => { if (!gone) replaced.add(hash); }); } }, 3000);
  return saving;
}

function followSaved(objId: string, savedId?: string) {
  const s = surfaces.get(objId);
  if (!s || s.savedId === savedId) return;
  disposeTextures(s);
  surfaces.delete(objId);
  emitSurfacePaintChange();
}

registerSurfacePaintProvider((objId, savedId) => surfacePaint3d.getTextures(objId, savedId), savePaint, followSaved);

/**
 * Paint on 3D objects. Each painted object has these textures, kept as plain pixel arrays:
 * - albedo: colour (alpha stays the model's own, so cut-out hair and skirts keep their shape)
 * - look: red = rainbow, green = roughness, blue = metal
 * - relief: red = height, green = how creased the foil is, blue = foil or not (foilMaterial3d draws it)
 * - glow: light the surface gives off itself; made when something first glows
 * - glass: how much light goes through (red); made when something first becomes glass
 * - normal: a normal map laid over the object from a canvas layer; made when one is
 *
 * A stroke is a coverage mask over the pixels as they were when it began, so going over the same place
 * again within one stroke never builds up, and undo only stores the tiles that were touched.
 */
import * as THREE from 'three';
import { materialToPbrBytes, type SurfaceMaterialConfig } from '../materialBrush';
import { FOIL_ENV_PRESETS } from '../foilEnvReflection';
import type { FoilLook } from './foilMaterial3d';
import type { SurfacePaintTextures } from './scene3dThree';
import { coverStroke, coverView, seamCopies, type PaintGeometry, type SeamCopies } from './surfaceRaster';
import { allSame, compact, expand, fitPatch, texelsOf, type Patch, type PatchTile } from './paintPatch';
import { paintRoom } from './paintRoom';
import { colourArea } from './colourArea';
import { mayEditLayer3D, room3d, tellLayer3DDenied } from './room3d';
import { normalizeNormalTexture } from './normalTexture';
import { emitSurfacePaintChange, findPaintTarget, onSurfacePaintChange, registerSurfacePaintProvider } from './surfacePaintBus';
import { RELIEF_DEPTH, type PaintPixels } from './surfaceExport';
import { canvasHistory, type PaintStep } from './canvasHistory';
import { dropModel, getModel, putModel, scene3dStore } from './scene3dStore';
export { onSurfacePaintChange };

export const SURFACE_TEX_SIZE = 1024;
export const SURFACE_SIZES = [1024, 2048, 4096] as const;

export interface UVPoint {
  u: number;
  v: number;
}

/** What gets painted, any mix; metal also says where the foil is */
export type SurfaceParts = Record<SurfaceChannel, boolean>;
export const ALL_PARTS: SurfaceParts = { color: true, gloss: true, metal: true, rainbow: true, relief: true, glow: true, glass: true };

export interface SurfaceLook {
  color: string;
  opacity: number;
  eraser?: boolean;
  parts?: SurfaceParts;
  material: Pick<SurfaceMaterialConfig, 'enabled' | 'metallic' | 'smoothness' | 'bump' | 'iridescence' | 'envPreset' | 'bands'> & { glow?: number; glass?: number; surroundReflect?: number; iridescenceBlur?: number };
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
export type PaintChannel = 'albedo' | 'look' | 'relief' | 'glow' | 'normal' | 'glass';
type Channel = PaintChannel;
const CORE = ['albedo', 'look', 'relief'] as const;
/** Not every object has these */
const EXTRAS = ['glow', 'normal', 'glass'] as const;
type Extra = (typeof EXTRAS)[number];
const MAP_OF = { glow: 'glowMap', normal: 'normalMap', glass: 'glassMap' } as const;
export const PAINT_CHANNELS: readonly Channel[] = [...CORE, ...EXTRAS];
/** What the channels that not every object has hold where nothing was put */
const NOTHING: Record<Extra, [number, number, number]> = { glow: [0, 0, 0], normal: [128, 128, 255], glass: [0, 0, 0] };
export type SurfaceChannel = 'color' | 'gloss' | 'metal' | 'rainbow' | 'relief' | 'glow' | 'glass';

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
  glow?: Uint8ClampedArray;
  normal?: Uint8ClampedArray;
  glass?: Uint8ClampedArray;
  /** The object's own pictures, for the eraser: made the first time it is used, null when there are none */
  seed?: { albedo: Uint8ClampedArray | null; look: Uint8ClampedArray | null };
  baseColor: [number, number, number];
  textures: SurfacePaintTextures;
  stroke: Tiles | null;
  /** The room its foil reflected before the stroke */
  strokeFoil?: FoilLook;
  /** Made, but nothing is painted on it: the object keeps its own look */
  blank: boolean;
  strokeBlank: boolean;
  touched: Set<Channel>;
  /** Per channel, when each square last changed (`clock`): every 3D view only sends the new ones to the graphics card */
  stamps: Partial<Record<Channel, Uint32Array>>;
  /** Tiles changed since the flat view last looked */
  dirty: Set<number>;
  /** Saved copy in the model store that these pixels match */
  savedId?: string;
  changes: number;
  usedAt: number;
  /** After a failed save, when to try again */
  retryAt: number;
  /** Changed here since it was saved, not only by others in the room */
  mine: boolean;
  /** The room has it finer than this device can hold: it can only be looked at */
  coarse: boolean;
}

/** Steps that undo or redo may still bring back: what others paint meanwhile is taken into them */
const steps = new Map<string, Array<WeakRef<PaintStep>>>();
function record(step: PaintStep) {
  const known = (steps.get(step.objId) ?? []).filter((ref) => ref.deref());
  known.push(new WeakRef(step));
  steps.set(step.objId, known);
  canvasHistory().paint(step);
}

let onCoarse: (() => void) | null = null;
/** Called when someone tries to paint on an object that is too fine for this device */
export const whenCoarse = (fn: (() => void) | null) => { onCoarse = fn; };
const refused = (s: PaintSurface | undefined) => {
  if (s && !mayEditLayer3D(scene3dStore.layerOf(s.objId))) {
    tellLayer3DDenied();
    return true;
  }
  if (s?.coarse) onCoarse?.();
  return s?.coarse === true;
};

const surfaces = new Map<string, PaintSurface>();
const foilUndoBefore = {
  surround: new Map<string, FoilLook | undefined>(),
  iridescenceBlur: new Map<string, FoilLook | undefined>(),
};
type FoilEdit = { begin?: boolean; commit?: boolean };
const unit = (v?: number) => typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
const loading = new Map<string, Promise<void>>();
const MAX_SURFACES = 6;
const PLAIN_ROUGHNESS = 224;

const rgbOf = (hex: string): [number, number, number] => {
  const n = parseInt(/^#?([0-9a-f]{6})$/i.exec(hex.trim())?.[1] ?? 'c8ccd4', 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
};

const SIZE_KEY = 'lumina_paint3d_size';
const onPhone = () => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches);
/** What this device can hold */
const deviceSize = () => (onPhone() ? 2048 : 4096);
export const maxSurfaceSize = () => Math.min(deviceSize(), room3d.link ? room3d.maxSize : 4096);
/** For objects painted from now on. Phones start at half the detail: a quarter of the memory, and faster uploads */
export function surfaceSize(): number {
  if (typeof window === 'undefined' || !window.matchMedia) return SURFACE_TEX_SIZE;
  let chosen = 0;
  try { chosen = Number(localStorage.getItem(SIZE_KEY)); } catch { /* ignore */ }
  return (SURFACE_SIZES as readonly number[]).includes(chosen) ? Math.min(chosen, maxSurfaceSize()) : onPhone() ? 1024 : 2048;
}

function texture(data: Uint8ClampedArray, size: number, srgb: boolean): THREE.DataTexture {
  const tex = new THREE.DataTexture(data as unknown as Uint8Array<ArrayBuffer>, size, size, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.onUpdate = () => { if (uploader) uploads(tex).set(uploader, clock); };
  tex.needsUpdate = true;
  return tex;
}

/** The 3D view about to draw, and up to when each view has every texture */
let uploader: object | null = null;
let clock = 1;
const seen = new WeakMap<THREE.Texture, WeakMap<object, number>>();
const uploads = (tex: THREE.Texture) => {
  let m = seen.get(tex);
  if (!m) seen.set(tex, m = new WeakMap());
  return m;
};
const textureOf = ({ textures: t }: PaintSurface, c: Channel) =>
  (c === 'albedo' ? t.albedoMap : c === 'look' ? t.mrMap : c === 'relief' ? t.bumpMap : t[MAP_OF[c]]) as THREE.DataTexture | null | undefined;
/** Past this many rows of 64 texels, sending the whole texture is quicker */
const MAX_ROWS = 6000;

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
    textures: { albedoMap: texture(albedo, size, true), mrMap: texture(look, size, false), bumpMap: texture(relief, size, false), bumpScale: RELIEF_DEPTH, revision: 1 },
    stroke: null, blank: false, strokeBlank: false, touched: new Set(), stamps: {}, dirty: new Set(), changes: 0, usedAt: Date.now(), retryAt: 0, mine: false, coarse: false,
  };
  for (const c of EXTRAS) if (pixels[c]) addChannel(surface, c, pixels[c]);
  surfaces.set(objId, surface);
  forgetOldSurfaces(objId);
  return surface;
}

function addChannel(s: PaintSurface, c: Channel, pixels?: Uint8ClampedArray): Uint8ClampedArray {
  if (s[c]) return s[c];
  const extra = c as Extra;
  const data = pixels ?? plain(s.size, ...NOTHING[extra]);
  s[extra] = data;
  s.textures[MAP_OF[extra]] = texture(data, s.size, extra === 'glow');
  return data;
}

/** After undo: a texture with nothing on it goes away again */
function dropEmpty(s: PaintSurface) {
  for (const c of EXTRAS) {
    const data = s[c];
    if (!data) continue;
    const px = new Uint32Array(data.buffer, data.byteOffset, data.length >> 2), [r, g, b] = NOTHING[c];
    const empty = ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
    if (!allSame(px, empty)) continue;
    textureOf(s, c)?.dispose();
    delete s[c];
    s.textures[MAP_OF[c]] = null;
  }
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
  for (const c of PAINT_CHANNELS) textureOf(s, c)?.dispose();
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

function squareOf(s: PaintSurface, id: number, c: Channel): Uint8ClampedArray {
  const out = new Uint8ClampedArray(TILE * TILE * 4), from = addChannel(s, c);
  eachRow(s.size, id, (at, row) => out.set(from.subarray(at, at + TILE * 4), row));
  return out;
}

function newTile(s: PaintSurface, id: number, channels: Channel[]): Tile {
  const tile: Tile = { before: {}, mask: new Uint8Array(TILE * TILE) };
  for (const c of channels) {
    tile.before[c] = squareOf(s, id, c);
  }
  return tile;
}

/** Returns a function that lays `look` over one texel; the strongest coverage of the stroke wins */
function painter(s: PaintSurface, target: Pick<PaintTarget, 'seeds'>, look: SurfaceLook) {
  const stroke = s.stroke!;
  if (look.eraser) s.seed ??= { albedo: drawSeeds(target.seeds, s.size, 'albedo'), look: drawSeeds(target.seeds, s.size, 'look') };
  const parts = look.parts ?? ALL_PARTS;
  const surface = parts.gloss || parts.metal || parts.rainbow;
  const { material: m } = look;
  const rgb = rgbOf(look.color);
  const pbr = look.eraser || !m.enabled ? { roughnessByte: look.eraser ? PLAIN_ROUGHNESS : 215, metalnessByte: look.eraser ? 0 : 6, bumpByte: 128 } : materialToPbrBytes(m);
  const foil = !look.eraser && m.enabled && m.metallic >= 0.15;
  const crease = foil ? Math.round(m.bump * 255) : 0;
  const rainbow = look.eraser || !m.enabled ? 0 : Math.round(Math.max(0, Math.min(1, m.iridescence)) * 255);
  const strength = Math.max(0.02, Math.min(1, look.opacity));
  const light = look.eraser || !m.enabled ? 0 : Math.max(0, Math.min(1, m.glow ?? 0));
  const clear = look.eraser || !m.enabled ? 0 : Math.round(Math.max(0, Math.min(1, m.glass ?? 0)) * 255);
  if (parts.color) s.touched.add('albedo');
  if (surface) s.touched.add('look');
  if (parts.relief || parts.metal) s.touched.add('relief');
  // Nothing glows yet and this does not either: no need for the texture
  if (parts.glow && (light > 0 || s.glow)) { addChannel(s, 'glow'); s.touched.add('glow'); }
  if (parts.glass && (clear > 0 || s.glass)) { addChannel(s, 'glass'); s.touched.add('glass'); }
  if (look.eraser && parts.relief && s.normal) s.touched.add('normal');
  const { size, albedo, look: surf, relief, glow, normal, glass, seed, baseColor } = s;
  const channels = [...s.touched];
  const across = size / TILE;
  let lastId = -1, tile: Tile | undefined;
  const prev = s.textures.foil;
  const surround = !look.eraser && m.enabled ? unit(m.surroundReflect ?? prev?.surround) : 0;
  const paintFinish = (foil && parts.metal) || (clear > 0 && parts.glass && surround > 0);
  const paintRainbow = parts.rainbow && rainbow > 0;
  if (paintFinish || (paintRainbow && prev)) {
    const next: FoilLook = paintFinish || !prev
      ? { envPreset: m.envPreset, bands: m.bands, ...(surround > 0 ? { surround } : {}) }
      : { ...prev };
    const blur = unit((parts.rainbow ? m.iridescenceBlur : undefined) ?? prev?.iridescenceBlur);
    if (blur > 0) next.iridescenceBlur = blur;
    else delete next.iridescenceBlur;
    s.textures.foil = next;
  }

  return (texel: number, coverage: number, own?: ArrayLike<number>) => {
    const x = texel % size, y = (texel - x) / size;
    const id = (y >> 6) * across + (x >> 6);
    if (id !== lastId) {
      tile = stroke.get(id);
      if (!tile) stroke.set(id, tile = newTile(s, id, channels));
      s.dirty.add(id);
      fresh.add(id);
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
    if (before.glow) {
      for (let c = 0; c < 3; c++) glow![i + c] = before.glow[l + c] + ((own ? own[c] : rgb[c]) * light - before.glow[l + c]) * a;
    }
    if (before.glass) glass![i] = before.glass[l] + (clear - before.glass[l]) * a;
    if (before.look) {
      const was = before.look, back = look.eraser ? seed?.look : null;
      if (parts.rainbow) surf[i] = was[l] + (rainbow - was[l]) * a;
      if (parts.gloss) surf[i + 1] = was[l + 1] + ((back ? back[i + 1] : pbr.roughnessByte) - was[l + 1]) * a;
      if (parts.metal) surf[i + 2] = was[l + 2] + ((back ? back[i + 2] : pbr.metalnessByte) - was[l + 2]) * a;
    }
    if (before.relief) {
      const was = before.relief;
      if (parts.relief) relief[i] = was[l] + (pbr.bumpByte - was[l]) * a;
      if (parts.metal) {
        relief[i + 1] = was[l + 1] + (crease - was[l + 1]) * a;
        relief[i + 2] = was[l + 2] + ((foil ? 255 : 0) - was[l + 2]) * a;
      }
    }
    if (before.normal) for (let c = 0; c < 3; c++) normal![i + c] = before.normal[l + c] + (NOTHING.normal[c] - before.normal[l + c]) * a;
  };
}

/** The changed squares go to the 3D views and the flat view; without `changed`, everything does */
function show(s: PaintSurface, changed?: Iterable<number>, channels: Iterable<Channel> = s.touched) {
  clock += 1;
  const ids = changed ? [...changed] : null;
  for (const c of channels) {
    const tex = textureOf(s, c);
    if (!tex) continue;
    const stamps = (s.stamps[c] ??= new Uint32Array((s.size / TILE) ** 2));
    if (ids) for (const id of ids) stamps[id] = clock;
    else stamps.fill(clock);
    tex.needsUpdate = true;
  }
  s.textures.revision += 1;
  emitSurfacePaintChange();
}

function putSquare(s: PaintSurface, id: number, c: Channel, square: Uint8ClampedArray) {
  const from = expand(square);
  const to = addChannel(s, c);
  eachRow(s.size, id, (at, row) => to.set(from.subarray(row, row + TILE * 4), at));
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
    s.mine = true;
    record({ objId: s.objId, size: s.size, tiles, foil: s.strokeFoil, blank: s.strokeBlank, bytes: stepBytes(tiles) });
    paintRoom.changed(s.objId, tiles);
  } else s.blank = s.strokeBlank;
  scheduleSave();
}

function whole(target: PaintTarget, fill: (s: PaintSurface) => void) {
  const s = ensureSurface(target);
  if (refused(s)) return;
  beginChange(s);
  s.touched.clear();
  fill(s);
  show(s, s.stroke!.keys());
  finish(s);
}

/** Colour also runs a little way past the edges of every piece, so no line shows where two meet */
const seams = new Map<string, SeamCopies>();
function seamsOf(target: PaintTarget, size: number): SeamCopies {
  const { uv, index } = target.geometry;
  let sum = 0;
  for (let i = 0; i < uv.length; i += Math.max(1, (uv.length / 512) | 0)) sum = (sum * 31 + Math.round(uv[i] * 1e5)) | 0;
  const key = `${target.objId}|${size}|${uv.length}|${index.length}|${sum}`;
  const have = seams.get(key);
  if (have) return have;
  const made = seamCopies(target.geometry, size, size / 256);
  seams.set(key, made);
  if (seams.size > 4) seams.delete(seams.keys().next().value!);
  return made;
}
function seamless(target: PaintTarget, size: number, put: ReturnType<typeof painter>): ReturnType<typeof painter> {
  const { edge, copies } = seamsOf(target, size);
  return (texel, coverage, own) => {
    put(texel, coverage, own);
    if (edge[texel >> 3] & (1 << (texel & 7))) for (const beside of copies.get(texel)!) put(beside, coverage, own);
  };
}

/** What this stroke changed since the last time */
function showStroke(s: PaintSurface) {
  show(s, fresh);
  fresh.clear();
}
const fresh = new Set<number>();

let active: { s: PaintSurface; target: PaintTarget; put: ReturnType<typeof painter>; radius: number; last: V3 | null; lastUv: UVPoint | null } | null = null;

function setFoilValue(objId: string, field: keyof typeof foilUndoBefore, value: number, opts?: FoilEdit) {
  const s = surfaces.get(objId);
  if (!s || s.blank || s.coarse) return;
  const clamped = unit(value);
  const undoBefore = foilUndoBefore[field];
  if (opts?.begin && !undoBefore.has(objId)) {
    undoBefore.set(objId, s.textures.foil ? { ...s.textures.foil } : undefined);
  }
  const prev = s.textures.foil;
  const next: FoilLook = prev ? { ...prev } : { envPreset: 'studio_window', bands: 1.6 };
  if (clamped > (field === 'surround' ? 0.0005 : 0)) next[field] = clamped;
  else delete next[field];
  if ((prev?.[field] ?? 0) !== (next[field] ?? 0)) {
    s.textures.foil = next;
    s.changes += 1;
    s.mine = true;
    show(s, [], []);
  }
  if (opts?.commit !== false) {
    const before = undoBefore.has(objId) ? undoBefore.get(objId) : prev;
    undoBefore.delete(objId);
    const beforeVal = before?.[field] ?? 0;
    const afterVal = s.textures.foil?.[field] ?? 0;
    if (Math.abs(beforeVal - afterVal) > 1e-4) {
      record({ objId: s.objId, size: s.size, tiles: new Map(), foil: before, blank: s.blank, bytes: 64 });
      paintRoom.changed(s.objId, new Map());
      scheduleSave();
    }
  }
}

export const surfacePaint3d = {
  hasPaint: (objId: string) => surfaces.get(objId)?.blank === false,
  getTextures(objId: string, savedId?: string): SurfacePaintTextures | null {
    const s = surfaces.get(objId);
    if (!s && savedId) void loadSaved(objId, savedId);
    paintRoom.wants(objId);
    if (s && s.changes > 0 && !saveTimer && !s.stroke && Date.now() > s.retryAt) scheduleSave();
    return s && !s.blank ? s.textures : null;
  },
  /** Texture pixels, for the flat view */
  pixels(target: PaintTarget) {
    const { size, albedo, look, relief, glow, glass } = ensureSurface(target);
    return { size, albedo, look, relief, glow, glass };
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
    if (refused(s)) return;
    beginChange(s);
    s.touched.clear();
    active = { s, target, put: seamless(target, s.size, painter(s, target, look)), radius, last: null, lastUv: null };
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
    showStroke(s);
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
        const c = r - Math.sqrt((px - dx * t) ** 2 + (py - dy * t) ** 2) + 0.5;
        if (c > 0) put(y * size + x, Math.min(1, c));
      }
    }
    active.lastUv = uv;
    showStroke(s);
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
  /** Where the object's paint has the colour found at a place on its texture (0..255 per texel); `joined`: only what touches it */
  sameColour(target: PaintTarget, at: { u: number; v: number }, tolerance: number, joined: boolean): Uint8Array {
    const { size, albedo } = ensureSurface(target);
    const place = (n: number) => Math.max(0, Math.min(size - 1, Math.floor((n - Math.floor(n)) * size)));
    return colourArea(albedo, size, place(at.u), place(at.v), tolerance, joined);
  },
  /** Gives an area another material and leaves its colours alone */
  dress(target: PaintTarget, area: Uint8Array, look: SurfaceLook) {
    whole(target, (s) => {
      if (area.length !== s.size * s.size) return;
      const put = painter(s, target, { ...look, eraser: false, opacity: 1, parts: { ...(look.parts ?? ALL_PARTS), color: false } });
      for (let i = 0; i < area.length; i++) if (area[i]) put(i, area[i] / 255);
    });
  },
  /** A picture or selection as seen by a camera: `picture` covers the view. `useColor` paints its own colours, else `look`'s */
  project(target: PaintTarget, picture: ImageData, viewProj: ArrayLike<number>, look: SurfaceLook, useColor: boolean) {
    whole(target, (s) => {
      const put = seamless(target, s.size, painter(s, target, look)), { width: w, height: h, data } = picture;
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
    const twin = makeSurface(toId, s.size, '#ffffff', Object.fromEntries(PAINT_CHANNELS.map((c) => [c, s[c]?.slice()])));
    twin.baseColor = s.baseColor;
    twin.textures.foil = s.textures.foil;
    twin.blank = s.blank;
    twin.coarse = s.coarse;
    twin.changes = 1;
    twin.mine = true;
    if (!s.blank) paintRoom.changed(toId, null);
  },

  /** Takes the stroke being drawn away again */
  cancel() {
    if (!active) return;
    const { s } = active;
    active = null;
    const { stroke } = s;
    for (const [id, { before }] of stroke ?? []) for (const c of PAINT_CHANNELS) if (before[c]) putSquare(s, id, c, before[c]);
    s.textures.foil = s.strokeFoil;
    s.blank = s.strokeBlank;
    s.stroke = null;
    show(s, stroke?.keys() ?? [], PAINT_CHANNELS);
  },
  /** Undo and redo: the object gets the paint in the step, the step what the object had */
  async swap(step: PaintStep, savedId?: string): Promise<boolean> {
    surfacePaint3d.end();
    if (!surfaces.has(step.objId) && savedId) await loadSaved(step.objId, savedId);
    let s = surfaces.get(step.objId);
    if (!s) return false;
    if (step.whole) {
      // Someone else painted on it since: their paint stays, only the size goes back
      const now = await pack(s, true), { size } = step.stale ? step : await unpack(step.whole);
      const pixels = step.stale ? rescaled(s, size) : (await unpack(step.whole)).pixels;
      step.size = s.size;
      step.stale = false;
      s = remake(s, size, pixels);
      step.whole = now;
    } else if (step.size !== s.size) fitStep(step, s);
    for (const [id, tile] of step.tiles) for (const c of PAINT_CHANNELS) {
      const next = tile[c];
      if (!next) continue;
      const was = squareOf(s, id, c);
      putSquare(s, id, c, next);
      tile[c] = compact(was);
    }
    const foil = s.textures.foil;
    s.textures.foil = step.foil as FoilLook | undefined;
    step.foil = foil;
    [s.blank, step.blank] = [step.blank, s.blank];
    step.bytes = stepBytes(step.tiles) + (step.whole?.length ?? 0);
    dropEmpty(s);
    s.changes += 1;
    s.mine = true;
    paintRoom.changed(s.objId, step.whole ? null : step.tiles);
    show(s, step.whole ? undefined : step.tiles.keys(), PAINT_CHANNELS);
    scheduleSave();
    return true;
  },
  /** Back to how the object looked before any paint (can be undone) */
  clear(target: PaintTarget) {
    const s = surfaces.get(target.objId);
    if (!s || s.blank) return;
    surfacePaint3d.fill(target, { color: target.baseColor, opacity: 1, eraser: true, material: { enabled: false, metallic: 0, smoothness: 0, bump: 0, iridescence: 0, envPreset: 'studio_window', bands: 1 } });
    if (s.coarse) return;
    s.blank = true;
    paintRoom.changed(s.objId, new Map());
    show(s, [], PAINT_CHANNELS);
  },

  setSurroundReflect(objId: string, surround: number, opts?: FoilEdit) {
    setFoilValue(objId, 'surround', surround, opts);
  },
  setIridescenceBlur(objId: string, blur: number, opts?: FoilEdit) {
    setFoilValue(objId, 'iridescenceBlur', blur, opts);
  },
  /** The paint itself, for files; null when the object has none */
  async read(objId: string, savedId?: string): Promise<PaintPixels | null> {
    if (!surfaces.has(objId) && savedId) await loadSaved(objId, savedId);
    const s = surfaces.get(objId);
    return s && !s.blank ? { size: s.size, albedo: s.albedo, look: s.look, relief: s.relief, glow: s.glow, normal: s.normal, glass: s.glass } : null;
  },

  /** Gets ready to paint on it, so that the first stroke does not wait */
  warm(objId: string) {
    const target = findPaintTarget(objId);
    if (target) seamsOf(target, surfaces.get(objId)?.size ?? surfaceSize());
  },

  /** 0 while the object has no paint: then `surfaceSize()` is what it will get */
  sizeOf: (objId: string) => (surfacePaint3d.hasPaint(objId) ? surfaces.get(objId)!.size : 0),
  /** Texture width of this object, or of the ones painted from now on. Can be undone; false: nothing changed */
  async resize(objId: string | null, size: number): Promise<boolean> {
    if (!(SURFACE_SIZES as readonly number[]).includes(size) || size > maxSurfaceSize()) return false;
    surfacePaint3d.end();
    try { localStorage.setItem(SIZE_KEY, String(size)); } catch { /* ignore */ }
    const s = objId ? surfaces.get(objId) : undefined;
    if (refused(s)) return false;
    if (!s || s.size === size) { emitSurfacePaintChange(); return false; }
    if (s.blank) {
      disposeTextures(s);
      surfaces.delete(s.objId);
      emitSurfacePaintChange();
      return false;
    }
    const at = s.textures.revision, whole = await pack(s, true);
    if (surfaces.get(s.objId) !== s || s.textures.revision !== at || s.stroke) return false; // painted on meanwhile
    const pixels: Partial<Record<Channel, Uint8ClampedArray>> = {};
    for (const c of PAINT_CHANNELS) if (s[c]) {
      pixels[c] = rescale(s[c], s.size, size);
      await new Promise((done) => setTimeout(done));
    }
    if (surfaces.get(s.objId) !== s || s.textures.revision !== at || s.stroke) return false;
    const made = remake(s, size, pixels);
    show(made, undefined, PAINT_CHANNELS);
    made.mine = true;
    record({ objId: s.objId, size: s.size, tiles: new Map(), whole, foil: made.textures.foil, blank: false, bytes: whole.length });
    paintRoom.changed(s.objId, null);
    scheduleSave();
    return true;
  },

  /** `view` is about to draw: it only gets the squares that changed since it last had these textures */
  beforeDraw(view: object) {
    uploader = view;
    for (const s of surfaces.values()) for (const c of PAINT_CHANNELS) {
      const tex = textureOf(s, c), stamps = s.stamps[c];
      if (!tex) continue;
      tex.clearUpdateRanges();
      const had = uploads(tex).get(view);
      if (!had || !stamps) continue;
      const ids: number[] = [];
      for (let id = 0; id < stamps.length; id++) if (stamps[id] > had) ids.push(id);
      if (ids.length * TILE > MAX_ROWS) continue;
      for (const id of ids) eachRow(s.size, id, (at) => tex.addUpdateRange(at, TILE * 4));
    }
  },

  /** A stroke is being drawn on it */
  busy: (objId: string) => Boolean(surfaces.get(objId)?.stroke),
  /** Reads the saved paint if there is none in memory; false: it has none */
  async load(objId: string, savedId?: string): Promise<boolean> {
    if (!surfaces.has(objId) && savedId) await loadSaved(objId, savedId);
    return surfaces.has(objId);
  },
  /** What the room needs to know besides the squares; null while there is no paint in memory */
  about(objId: string) {
    const s = surfaces.get(objId);
    return s ? { size: s.size, blank: s.blank, foil: s.textures.foil as FoilLook | undefined, coarse: s.coarse, parts: PAINT_CHANNELS.filter((c) => s[c]) } : null;
  },
  square(objId: string, id: number, c: Channel): Uint8ClampedArray | null {
    const s = surfaces.get(objId);
    // A part that undo emptied is a plain square: the others have to hear about that too
    if (!s || s[c]) return s ? squareOf(s, id, c) : null;
    const plain = new Uint8ClampedArray(TILE * TILE * 4), [r, g, b] = NOTHING[c as Extra];
    return new Uint8ClampedArray(new Uint32Array(plain.buffer).fill(((255 << 24) | (b << 16) | (g << 8) | r) >>> 0).buffer);
  },
  /** What someone else painted. `keep`: texels that were painted here later and stay. `own`: painted here, moved to another texture size */
  receive(objId: string, head: { size: number; blank: boolean; foil?: unknown }, sent: Patch, keep: (id: number) => Uint8Array | null | undefined, own = false): boolean {
    const s = surfaces.get(objId);
    if (!s || s.stroke) return false;
    const patch = fitPatch(sent, head.size, s.size), parts = new Set<Channel>();
    for (const [id, tile] of patch) for (const c of PAINT_CHANNELS) {
      const square = tile.parts[c];
      if (!square) continue;
      parts.add(c);
      const kept = keep(id);
      if (!tile.mask && !kept) { putSquare(s, id, c, square); continue; }
      const now = squareOf(s, id, c), from = texelsOf(expand(square)), to = texelsOf(now);
      for (let i = 0; i < to.length; i++) if ((!tile.mask || tile.mask[i]) && !kept?.[i]) to[i] = from[i];
      putSquare(s, id, c, now);
    }
    if (!own) rebase(objId, head, sent);
    s.textures.foil = lookOf(head.foil) ?? (head.blank ? undefined : s.textures.foil);
    s.blank = head.blank;
    dropEmpty(s);
    s.changes += 1;
    show(s, patch.keys(), parts);
    scheduleSave();
    return true;
  },
  /** All of the room's paint for an object. Squares that are not in `sent` have the colour in `fill` */
  receiveWhole(objId: string, head: { size: number; blank: boolean; foil?: unknown; fill: Partial<Record<Channel, number[]>> }, sent: Patch, keep: (id: number) => Uint8Array | null | undefined): boolean {
    const had = surfaces.get(objId), size = Math.min(head.size, deviceSize()), coarse = size < head.size;
    if (had?.stroke) return false;
    const parts = new Set<Channel>(Object.keys(head.fill) as Channel[]);
    for (const { parts: p } of sent.values()) for (const c of Object.keys(p) as Channel[]) parts.add(c);
    const plainOf = (c: Channel) => new Uint8ClampedArray(head.fill[c] ?? [...(NOTHING[c as Extra] ?? [0, 0, 0]), 255]);
    if (had && had.size === head.size) {
      // Only what differs counts as changed, so undo here keeps what is the same
      const patch: Patch = new Map();
      for (let id = 0; id < (had.size / TILE) ** 2; id++) {
        const tile: PatchTile = { mask: new Uint8Array(TILE * TILE), parts: {} };
        for (const c of PAINT_CHANNELS) {
          if (!had[c] && !parts.has(c)) continue;
          const next = texelsOf(expand(sent.get(id)?.parts[c] ?? plainOf(c))), now = texelsOf(squareOf(had, id, c));
          let differs = false;
          for (let i = 0; i < now.length; i++) if (now[i] !== next[i]) { tile.mask![i] = 1; differs = true; }
          if (differs) tile.parts[c] = new Uint8ClampedArray(next.buffer, next.byteOffset, next.byteLength);
        }
        const [one] = Object.values(tile.parts);
        if (!one) continue;
        // A texel that differs in one part is taken over in all of them
        for (const c of PAINT_CHANNELS) if (!tile.parts[c] && (had[c] || parts.has(c))) tile.parts[c] = expand(sent.get(id)?.parts[c] ?? plainOf(c));
        patch.set(id, tile);
      }
      return surfacePaint3d.receive(objId, head, patch, keep);
    }
    const pixels: Partial<Record<Channel, Uint8ClampedArray>> = {};
    for (const c of parts) if (PAINT_CHANNELS.includes(c)) {
      pixels[c] = new Uint8ClampedArray(size * size * 4);
      texelsOf(pixels[c]).fill(texelsOf(plainOf(c))[0]);
    }
    const s = had ? remake(had, size, pixels) : makeSurface(objId, size, scene3dStore.colorOf(objId) ?? '#c8ccd4', pixels);
    for (const [id, tile] of fitPatch(sent, head.size, size)) for (const c of PAINT_CHANNELS) {
      const square = tile.parts[c];
      if (!square) continue;
      const now = squareOf(s, id, c), from = texelsOf(expand(square)), to = texelsOf(now);
      for (let i = 0; i < to.length; i++) if (!tile.mask || tile.mask[i]) to[i] = from[i];
      putSquare(s, id, c, now);
    }
    for (const ref of steps.get(objId) ?? []) { const step = ref.deref(); if (step?.whole) step.stale = true; }
    s.coarse = coarse;
    s.textures.foil = lookOf(head.foil);
    s.blank = head.blank;
    s.changes += 1;
    show(s, undefined, PAINT_CHANNELS);
    scheduleSave();
    return true;
  },

  /** Lays a tangent-space normal map (straight RGBA, rows from the top) over the whole object. Can be undone */
  setNormalMapFromRgba(objId: string, baseColor: string, rgba: Uint8Array | Uint8ClampedArray, width: number, height: number) {
    const target = findPaintTarget(objId) ?? { objId, baseColor, seeds: [], geometry: { pos: new Float32Array(), uv: new Float32Array(), index: new Uint32Array() } };
    whole(target, (s) => {
      const from = document.createElement('canvas'), to = document.createElement('canvas');
      from.width = Math.max(1, width);
      from.height = Math.max(1, height);
      from.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(rgba), from.width, from.height), 0, 0);
      to.width = to.height = s.size;
      const ctx = to.getContext('2d', { willReadFrequently: true })!;
      ctx.fillStyle = `rgb(${NOTHING.normal.join()})`;
      ctx.fillRect(0, 0, s.size, s.size);
      // Rows go from v = 0 up
      ctx.translate(0, s.size);
      ctx.scale(1, -1);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(from, 0, 0, s.size, s.size);
      const next = ctx.getImageData(0, 0, s.size, s.size).data;
      s.touched.add('normal');
      for (let id = 0; id < (s.size / TILE) ** 2; id++) {
        s.stroke!.set(id, newTile(s, id, ['normal']));
        s.dirty.add(id);
      }
      addChannel(s, 'normal').set(normalizeNormalTexture(next));
    });
  },
};

const lookOf = (foil: unknown): FoilLook | undefined => {
  const f = foil as FoilLook | undefined;
  if (!f || !FOIL_ENV_PRESETS.includes(f.envPreset)) return undefined;
  const rawS = unit(f.surround), iridescenceBlur = unit(f.iridescenceBlur);
  return { envPreset: f.envPreset, bands: Math.max(0.5, Math.min(8, Number(f.bands) || 1.6)), ...(rawS > 0 ? { surround: rawS } : {}), ...(iridescenceBlur > 0 ? { iridescenceBlur } : {}) };
};

/** Others painted on an object: steps made before keep that paint when they are taken back or done again */
function rebase(objId: string, head: { size: number; blank: boolean; foil?: unknown }, sent: Patch) {
  const fitted = new Map<number, Patch>();
  for (const ref of steps.get(objId) ?? []) {
    const step = ref.deref();
    if (!step) continue;
    if (!head.blank) {
      step.blank = false;
      step.foil = lookOf(head.foil) ?? step.foil;
    }
    if (step.whole) { if (sent.size) step.stale = true; continue; }
    if (!fitted.has(step.size)) fitted.set(step.size, fitPatch(sent, head.size, step.size));
    for (const [id, tile] of fitted.get(step.size)!) {
      const mine = step.tiles.get(id);
      if (!mine) continue;
      for (const c of PAINT_CHANNELS) {
        const theirs = tile.parts[c], was = mine[c];
        if (!theirs || !was) continue;
        const next = expand(was).slice(), from = texelsOf(expand(theirs)), to = texelsOf(next);
        for (let i = 0; i < to.length; i++) if (!tile.mask || tile.mask[i]) to[i] = from[i];
        mine[c] = compact(next);
      }
    }
  }
}

/** Someone else gave the object another texture size since this step was made */
function fitStep(step: PaintStep, s: PaintSurface) {
  const patch: Patch = new Map([...step.tiles].map(([id, parts]) => [id, { mask: null, parts }]));
  step.tiles = new Map([...fitPatch(patch, step.size, s.size)].map(([id, { mask, parts }]) => {
    const tile: Partial<Record<Channel, Uint8ClampedArray>> = {};
    for (const c of PAINT_CHANNELS) if (parts[c]) {
      const next = squareOf(s, id, c), from = texelsOf(parts[c]), to = texelsOf(next);
      for (let i = 0; i < to.length; i++) if (!mask || mask[i]) to[i] = from[i];
      tile[c] = compact(next);
    }
    return [id, tile];
  }));
  step.size = s.size;
}

const rescaled = (s: PaintSurface, size: number) =>
  Object.fromEntries(PAINT_CHANNELS.flatMap((c) => (s[c] ? [[c, rescale(s[c], s.size, size)]] : []))) as Partial<Record<Channel, Uint8ClampedArray>>;

function rescale(data: Uint8ClampedArray, from: number, to: number): Uint8ClampedArray {
  const a = document.createElement('canvas'), b = document.createElement('canvas');
  a.width = a.height = from;
  b.width = b.height = to;
  a.getContext('2d')!.putImageData(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, from, from), 0, 0);
  const ctx = b.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(a, 0, 0, to, to);
  return ctx.getImageData(0, 0, to, to).data;
}
/** The same object with other pixels, for instance at another size */
function remake(s: PaintSurface, size: number, pixels: Partial<Record<Channel, Uint8ClampedArray>>): PaintSurface {
  const made = makeSurface(s.objId, size, '#ffffff', pixels);
  made.baseColor = s.baseColor;
  made.textures.foil = s.textures.foil;
  made.textures.revision = s.textures.revision + 1;
  made.blank = s.blank;
  made.changes = s.changes + 1;
  made.savedId = s.savedId;
  made.mine = s.mine;
  disposeTextures(s);
  return made;
}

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
async function pack(s: PaintSurface, exact = false): Promise<Uint8Array> {
  const files: Array<[Channel, Uint8Array]> = [];
  const { size, textures: { foil } } = s;
  const copies = PAINT_CHANNELS.flatMap((c) => (s[c] ? [[c, new Uint8ClampedArray(s[c])] as const] : []));
  for (const [c, data] of copies) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    canvas.getContext('2d')!.putImageData(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, size, size), 0, 0);
    // Everything but colour keeps separate values in red, green and blue, which lossy formats smear together
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, c === 'albedo' && !exact ? 'image/webp' : 'image/png', 0.93));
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
  if (!(SURFACE_SIZES as readonly number[]).includes(head.size)) throw new Error('unknown paint size');
  const size = Math.min(head.size, deviceSize());
  const pixels: Partial<Record<Channel, Uint8ClampedArray>> = {};
  let at = 8 + length;
  for (const [c, n] of head.parts) {
    if (!PAINT_CHANNELS.includes(c)) { at += n; continue; } // from a newer version
    const picture = await createImageBitmap(new Blob([bytes.slice(at, at + n)]), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    at += n;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(picture, 0, 0, size, size);
    pixels[c] = ctx.getImageData(0, 0, size, size).data;
  }
  const foil = lookOf(head.foil);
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
        scene3dStore.setPaintFile(s.objId, hash, !s.mine);
        s.mine = false;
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
  paintRoom.changed(objId, null);
  emitSurfacePaintChange();
}

registerSurfacePaintProvider((objId, savedId) => surfacePaint3d.getTextures(objId, savedId), savePaint, followSaved, surfacePaint3d.beforeDraw);

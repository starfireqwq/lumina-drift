/**
 * Zero-dependency event & provider bus between 3D surface painting and the lazy Three.js renderer.
 * Keeping this module Three-free ensures Three.js remains strictly code-split until 3D is opened.
 */
import { room3d } from './room3d';
import type { PaintTarget } from './surfacePaint3d';

export interface SurfacePaintTexturesLike {
  albedoMap: unknown;
  mrMap: unknown;
  bumpMap: unknown;
  bumpScale: number;
  /** Some of it is foil: the room it reflects */
  foil?: unknown;
  normalMap?: unknown | null;
  glowMap?: unknown | null;
  glassMap?: unknown | null;
  revision: number;
}

type SurfacePaintProvider = (objId: string, savedId?: string) => SurfacePaintTexturesLike | null;

let provider: SurfacePaintProvider | null = null;
let providerLoad: Promise<unknown> | null = null;
let saver: (() => Promise<void>) | null = null;
let drawer: ((view: object) => void) | null = null;
let follower: ((objId: string, savedId?: string) => void) | null = null;
const listeners = new Set<() => void>();
const finders = new Set<(objId: string) => PaintTarget | null>();

export function registerSurfacePaintProvider(
  fn: SurfacePaintProvider | null, save: (() => Promise<void>) | null = null, follow: ((objId: string, savedId?: string) => void) | null = null,
  beforeDraw: ((view: object) => void) | null = null,
) {
  provider = fn;
  saver = save;
  follower = follow;
  drawer = beforeDraw;
}

/** The scene was replaced by another version: this object shows the paint named there from now on */
export const followSavedPaint = (objId: string, savedId?: string) => follower?.(objId, savedId);

/** `savedId`: paint kept with the scene. The painter is loaded the first time some turns up */
export function getSurfacePaintTextures(objId: string, savedId?: string): SurfacePaintTexturesLike | null {
  if (!provider && (savedId || room3d.paints.has(objId))) providerLoad ??= import('./surfacePaint3d').then(emitSurfacePaintChange, () => { providerLoad = null; });
  return provider ? provider(objId, savedId) : null;
}

/** A 3D view is about to draw: it gets the paint that changed since its last picture */
export const paintBeforeDraw = (view: object) => drawer?.(view);

/** Stores paint that is not in the scene yet; saving a project waits for this */
export const flushSurfacePaint = () => saver?.() ?? Promise.resolve();

/** The 3D views tell what their objects look like, so paint can start from it */
export function registerPaintTargets(find: (objId: string) => PaintTarget | null) {
  finders.add(find);
  return () => { finders.delete(find); };
}

export function findPaintTarget(objId: string): PaintTarget | null {
  for (const find of finders) {
    const target = find(objId);
    if (target) return target;
  }
  return null;
}

export function emitSurfacePaintChange() {
  listeners.forEach((fn) => fn());
}

export function onSurfacePaintChange(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

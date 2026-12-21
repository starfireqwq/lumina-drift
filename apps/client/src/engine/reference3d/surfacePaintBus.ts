/**
 * Zero-dependency event & provider bus between 3D surface painting and the lazy Three.js renderer.
 * Keeping this module Three-free ensures Three.js remains strictly code-split until 3D is opened.
 */

export interface SurfacePaintTexturesLike {
  albedoMap: unknown;
  mrMap: unknown;
  bumpMap: unknown;
  bumpScale: number;
  normalMap?: unknown | null;
  normalScale?: number;
  revision: number;
}

type SurfacePaintProvider = (objId: string) => SurfacePaintTexturesLike | null;

let provider: SurfacePaintProvider | null = null;
const listeners = new Set<() => void>();

export function registerSurfacePaintProvider(fn: SurfacePaintProvider | null) {
  provider = fn;
}

export function getSurfacePaintTextures(objId: string): SurfacePaintTexturesLike | null {
  return provider ? provider(objId) : null;
}

export function emitSurfacePaintChange() {
  listeners.forEach((fn) => fn());
}

export function onSurfacePaintChange(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

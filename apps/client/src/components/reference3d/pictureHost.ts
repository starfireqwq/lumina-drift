/**
 * One off-screen 3D renderer shared by the canvas overlay and 轉成圖層, loaded on first use.
 */
import type { CameraPerspectiveConfig } from '@atelier/shared';
import type { OverlayStyle, Scene3D } from '../../engine/reference3d/scene3d';

type ThreeModule = typeof import('../../engine/reference3d/scene3dThree');
type Renderer = InstanceType<ThreeModule['PictureRenderer']>;

let modulePromise: Promise<ThreeModule> | null = null;
let renderer: Renderer | null = null;
const asyncListeners = new Set<() => void>();

export const loadThreeModule = () => {
  if (!modulePromise) modulePromise = import('../../engine/reference3d/scene3dThree');
  return modulePromise;
};

/** Called when something finished loading later (an imported model) and pictures should be redrawn */
export function onPictureAsyncChange(fn: () => void) {
  asyncListeners.add(fn);
  return () => { asyncListeners.delete(fn); };
}

export async function renderScenePicture(opts: {
  scene: Scene3D;
  lens: CameraPerspectiveConfig;
  canvasWidth: number;
  canvasHeight: number;
  outWidth: number;
  outHeight: number;
  style: OverlayStyle;
}): Promise<HTMLCanvasElement> {
  const mod = await loadThreeModule();
  if (!renderer) renderer = new mod.PictureRenderer(() => asyncListeners.forEach((fn) => fn()));
  return renderer.render(opts);
}

export function disposePictureRenderer() {
  renderer?.dispose();
  renderer = null;
}

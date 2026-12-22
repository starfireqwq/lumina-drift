/**
 * One off-screen 3D renderer shared by the canvas overlay and 轉成圖層, loaded on first use.
 */
import type { CameraPerspectiveConfig } from '@atelier/shared';
import type { OverlayStyle, Scene3D } from '../../engine/reference3d/scene3d';
import type { ChannelView } from '../../engine/reference3d/channelView3d';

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

/** A picture to keep: waits for models that are still loading instead of showing their stand-ins */
export async function renderScenePicture(opts: {
  scene: Scene3D;
  lens: CameraPerspectiveConfig;
  canvasWidth: number;
  canvasHeight: number;
  outWidth: number;
  outHeight: number;
  style: OverlayStyle;
  showFloorGrid?: boolean;
  channelView?: ChannelView | null;
}): Promise<HTMLCanvasElement> {
  const mod = await loadThreeModule();
  if (!renderer) renderer = new mod.PictureRenderer(() => asyncListeners.forEach((fn) => fn()));
  return renderer.renderComplete(opts);
}

export async function renderScenePictureToCanvas(
  opts: {
    scene: Scene3D;
    lens: CameraPerspectiveConfig;
    canvasWidth: number;
    canvasHeight: number;
    outWidth: number;
    outHeight: number;
    style: OverlayStyle;
    showFloorGrid?: boolean;
    interactive?: boolean;
    mobilePerf?: boolean;
  },
  target: HTMLCanvasElement,
): Promise<HTMLCanvasElement> {
  const mod = await loadThreeModule();
  if (!renderer) renderer = new mod.PictureRenderer(() => asyncListeners.forEach((fn) => fn()));
  return renderer.renderToCanvas(opts, target);
}

/** Synchronous fast path once the 3D renderer is already initialized (used for 60fps main-canvas dragging & painting). */
export function getLoadedPictureRenderer(): Renderer | null {
  return renderer;
}

export async function ensurePictureRenderer(): Promise<Renderer> {
  const mod = await loadThreeModule();
  if (!renderer) renderer = new mod.PictureRenderer(() => asyncListeners.forEach((fn) => fn()));
  return renderer;
}

/**
 * Snap a 3D object cleanly onto either the default horizon floor (Y = 0)
 * or the top surface of an underlying 3D mesh (building floor, stairs, table, etc.).
 */
export async function snapSceneObjectToSurface(scene: Scene3D, objectId: string): Promise<number | null> {
  const r = await ensurePictureRenderer();
  return r.graph.computeSnapY(objectId, scene);
}

export function disposePictureRenderer() {
  renderer?.dispose();
  renderer = null;
}

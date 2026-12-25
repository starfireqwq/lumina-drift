/**
 * One camera for the perspective ruler and the 3D scenes of a canvas.
 *
 * The scene's `camera.lens` is what counts: it is drawn, undone, saved, shared with the room and keyframed.
 * A ruler in camera mode shows that lens, and turning the ruler turns the scenes. Which ones: with the canvas's
 * own ruler every scene that is linked, with a ruler that belongs to a 3D layer only that layer's scene. A ruler
 * that belongs to any other layer, is switched off, or is no camera leaves the 3D scenes alone.
 */
import type { CameraPerspectiveConfig } from '@atelier/shared';
import { isCameraRuler, RulerManager, type RulerState } from '../RulerManager';
import type { Scene3D } from './scene3d';
import { scene3dStore } from './scene3dStore';

const mgr = RulerManager.getInstance();
const goesWith = (owner: string | null) => (layerId: string | null, scene: Scene3D) => scene.linkRuler && (owner === null || owner === layerId);

export const sharesCamera = (state: RulerState, layerId: string | null, scene: Scene3D) =>
  isCameraRuler(state) && goesWith(state.boundSource?.ownerLayerId ?? null)(layerId, scene);

/** What the timeline shows on this frame; the scenes keep their own lens */
let preview: CameraPerspectiveConfig | null = null;

function show() {
  if (!isCameraRuler(mgr.state)) return;
  const lens = scene3dStore.sharedLens(goesWith(mgr.state.boundSource?.ownerLayerId ?? null));
  if (lens) mgr.showCamera(preview ?? lens);
  else if (!mgr.state.boundSource && mgr.state.perspective.camera) scene3dStore.startWithLens(mgr.state.perspective.camera);
}

/** The lens a new 3D layer starts with: the ruler's, when the canvas has a camera ruler */
export const rulerLens = (): CameraPerspectiveConfig | null =>
  (isCameraRuler(mgr.state) && !mgr.state.boundSource && mgr.state.perspective.camera ? structuredClone(mgr.state.perspective.camera) : null);

scene3dStore.setRulerTest((layerId, scene) => sharesCamera(mgr.state, layerId, scene), rulerLens);
mgr.setCameraLink({
  lensFor: (owner) => preview ?? scene3dStore.sharedLens(goesWith(owner)),
  placeFor: (owner) => scene3dStore.sharedCameraPlace(goesWith(owner)),
  started() {
    scene3dStore.checkpoint();
    return scene3dStore.stepId();
  },
  turned(camera) {
    preview = null;
    scene3dStore.turnLens(camera);
    show();
  },
  shown: show,
});
scene3dStore.subscribe(show);

/** The ruler shows the lens of a keyframed camera while the timeline moves (null: the scene's own again) */
export function previewSharedLens(lens: CameraPerspectiveConfig | null) {
  if (preview === lens) return;
  preview = lens;
  show();
}

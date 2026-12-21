import { useEffect, useState, useSyncExternalStore } from 'react';
import { normalizeCameraConfig, type CameraPerspectiveConfig } from '@atelier/shared';
import { RulerManager, type RulerState } from '../../engine/RulerManager';
import { scene3dStore } from '../../engine/reference3d/scene3dStore';
import type { Scene3D } from '../../engine/reference3d/scene3d';

export function useScene3D(): Scene3D {
  useSyncExternalStore(scene3dStore.subscribe, scene3dStore.getRevision, scene3dStore.getRevision);
  return scene3dStore.get();
}

export function useSelected3DObjectId(): string | null {
  useSyncExternalStore(scene3dStore.subscribe, scene3dStore.getRevision, scene3dStore.getRevision);
  return scene3dStore.getSelectedObjectId();
}

export function useSurfacePaintActive(): boolean {
  useSyncExternalStore(scene3dStore.subscribe, scene3dStore.getRevision, scene3dStore.getRevision);
  return scene3dStore.getSurfacePaintActive();
}

export function useJointPoseActive(): boolean {
  useSyncExternalStore(scene3dStore.subscribe, scene3dStore.getRevision, scene3dStore.getRevision);
  return scene3dStore.getJointPoseActive();
}

export function useMagneticSnapSettings(): { magneticSnap: boolean; snapPivot: boolean; snapGrid: boolean } {
  useSyncExternalStore(scene3dStore.subscribe, scene3dStore.getRevision, scene3dStore.getRevision);
  return {
    magneticSnap: scene3dStore.getMagneticSnap(),
    snapPivot: scene3dStore.getSnapPivot(),
    snapGrid: scene3dStore.getSnapGrid(),
  };
}

export function useRulerState(): RulerState {
  const mgr = RulerManager.getInstance();
  const [state, setState] = useState(() => mgr.state);
  useEffect(() => mgr.subscribe(setState), [mgr]);
  return state;
}

/** The perspective ruler's camera, when the ruler is set to the camera perspective */
export function rulerCamera(state: RulerState): CameraPerspectiveConfig | null {
  return state.perspective.mode === 'camera' ? normalizeCameraConfig(state.perspective.camera) : null;
}

/** Whether the 3D view is following the ruler's camera right now */
export const followsRuler = (scene: Scene3D, state: RulerState) => scene.linkRuler && Boolean(rulerCamera(state));

/** The lens the 3D view looks through: the ruler's camera when linked, otherwise the scene's own */
export function effectiveLens(scene: Scene3D, state: RulerState): CameraPerspectiveConfig {
  return (scene.linkRuler ? rulerCamera(state) : null) ?? scene.camera.lens;
}

/** Changes the lens: the ruler's camera when linked (so both stay in step), otherwise the scene's */
export function writeLens(partial: Partial<CameraPerspectiveConfig>, opts: { commit?: boolean } = {}) {
  const scene = scene3dStore.get();
  const mgr = RulerManager.getInstance();
  if (followsRuler(scene, mgr.state)) {
    mgr.updateCamera(partial);
    if (opts.commit) mgr.commitBoundLayerRuler();
    return;
  }
  // Sliders and drags save their own undo step when they start
  scene3dStore.update((d) => {
    d.camera.lens = { ...d.camera.lens, ...partial, center: { ...d.camera.lens.center, ...partial.center } };
  }, { checkpoint: false });
}

/** Turns the perspective ruler into this scene's camera (camera perspective mode) */
export function pushLensToRuler() {
  const scene = scene3dStore.get();
  const mgr = RulerManager.getInstance();
  mgr.setMode('perspective');
  mgr.updatePerspective({ mode: 'camera', camera: { ...scene.camera.lens, center: { ...scene.camera.lens.center } }, vpLocked: false });
  mgr.commitBoundLayerRuler();
  if (!scene.linkRuler) scene3dStore.update((d) => { d.linkRuler = true; });
}

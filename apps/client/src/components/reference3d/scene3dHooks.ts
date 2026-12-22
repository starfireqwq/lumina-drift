import { useEffect, useState, useSyncExternalStore } from 'react';
import type { CameraPerspectiveConfig } from '@atelier/shared';
import { RulerManager, type RulerState } from '../../engine/RulerManager';
import { LENS_PRESETS, type LensPresetId } from '../../engine/lensPresets';
import { sharesCamera } from '../../engine/reference3d/rulerLink';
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

/** Whether the active scene and the perspective ruler share one camera right now */
export const followsRuler = (scene: Scene3D, state: RulerState) => sharesCamera(state, scene3dStore.getActiveLayerId(), scene);

/** The shared camera may not turn: the ruler's vanishing points are locked */
export const lensLocked = (scene: Scene3D, state: RulerState) => Boolean(state.perspective.vpLocked) && followsRuler(scene, state);

/** Changes the active scene's lens; a ruler that shares it follows. False while it is locked */
export function writeLens(partial: Partial<CameraPerspectiveConfig>): boolean {
  const mgr = RulerManager.getInstance();
  if (lensLocked(scene3dStore.get(), mgr.state)) { mgr.onLocked?.(); return false; }
  // Sliders and drags save their own undo step when they start
  scene3dStore.update((d) => {
    d.camera.lens = { ...d.camera.lens, ...partial, center: { ...d.camera.lens.center, ...partial.center } };
  }, { checkpoint: false });
  return true;
}

/** A ready-made lens for the active scene, with the place the camera stands. `ruler`: the perspective ruler becomes this camera too */
export function applyLensPreset(id: LensPresetId, ruler = false): boolean {
  const { lens, height, z } = LENS_PRESETS[id];
  const mgr = RulerManager.getInstance();
  const change = (d: Scene3D) => {
    if (ruler) d.linkRuler = true;
    Object.assign(d.camera, { height, z, lens: { ...d.camera.lens, ...lens } });
  };
  if (ruler ? !mgr.useLensPreset(id) : lensLocked(scene3dStore.get(), mgr.state)) {
    if (!ruler) mgr.onLocked?.();
    return false;
  }
  if (ruler && scene3dStore.unused()) scene3dStore.prepare(change);
  else scene3dStore.update(change, { checkpoint: !ruler });
  return true;
}

/** Turns the perspective ruler into this scene's camera (camera perspective mode) */
export function pushLensToRuler() {
  const scene = scene3dStore.get();
  const mgr = RulerManager.getInstance();
  mgr.setMode('perspective');
  mgr.updatePerspective({ mode: 'camera', camera: { ...scene.camera.lens, center: { ...scene.camera.lens.center } }, vpLocked: false });
  if (!scene.linkRuler) scene3dStore.update((d) => { d.linkRuler = true; });
}

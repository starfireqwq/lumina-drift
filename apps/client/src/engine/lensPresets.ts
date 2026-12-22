/** Ready-made lenses, the same wherever they are offered. Each states every value but the turn, which stays the painter's. */
import { cameraFovMax, type CameraPerspectiveConfig, type LensProjection } from '@atelier/shared';

export interface LensPreset {
  lens: Pick<CameraPerspectiveConfig, 'projection' | 'fov' | 'pitch' | 'roll'>;
  /** Where the 3D camera stands: eye height, and forward or back, in metres */
  height: number;
  z: number;
}

export const LENS_PRESETS = {
  normal: { lens: { projection: 'rectilinear', fov: 50, pitch: 0, roll: 0 }, height: 1.5, z: 0 },
  wide: { lens: { projection: 'panini', fov: 128, pitch: 0, roll: 0 }, height: 1.5, z: 0 },
  fisheye: { lens: { projection: 'equisolid', fov: 180, pitch: 0, roll: 0 }, height: 1.5, z: 0 },
  planet: { lens: { projection: 'stereographic', fov: 265, pitch: -68, roll: 0 }, height: 3.6, z: 0.6 },
} as const satisfies Record<string, LensPreset>;

export type LensPresetId = keyof typeof LENS_PRESETS;
export const LENS_PRESET_IDS = Object.keys(LENS_PRESETS) as LensPresetId[];
/** Keys of their names in `t.reference3d` */
export const LENS_PRESET_LABELS = {
  normal: 'lensPresetNormal', wide: 'lensPresetWide', fisheye: 'lensPresetFisheye', planet: 'lensPresetPlanet',
} as const;

export const lensPresetOf = (id: string): LensPreset | null => (id in LENS_PRESETS ? LENS_PRESETS[id as LensPresetId] : null);

/** The preset a camera shows right now, whichever way it is turned */
export const lensPresetIn = (cam: CameraPerspectiveConfig): LensPresetId | null =>
  LENS_PRESET_IDS.find((id) => {
    const { lens } = LENS_PRESETS[id];
    return lens.projection === (cam.projection ?? 'rectilinear') && (['fov', 'pitch', 'roll'] as const).every((k) => Math.abs(lens[k] - cam[k]) < 0.5);
  }) ?? null;

/** Where each curved projection begins to look like itself, in degrees */
const SHOWS_FROM: Partial<Record<LensProjection, number>> = {
  panini: 125, fisheye: 155, equisolid: 175, stereographic: 225, orthographic: 150,
  cylindrical: 125, cylindricalVertical: 125, equirectangular: 165, mercator: 145,
};
/** The field of view after changing the projection: a narrow one opens up, so that the change is seen */
export const fovForProjection = (projection: LensProjection, fov: number) =>
  Math.min(cameraFovMax(projection), fov < 100 ? SHOWS_FROM[projection] ?? fov : fov);

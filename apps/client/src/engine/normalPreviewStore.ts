/**
 * Reactive store for real-time 2.5D Tangent-Space Normal Map lighting preview (M9.1).
 * Connects directly to `LightSphereControl` and `TangentNormal25DFilter` in LayerManager,
 * plus dispatches one-click binding of the active normal layer to a 3D layer's normalMap.
 */
import type { Scene3DLight } from './reference3d/scene3d';

export interface NormalPreviewState {
  enabled: boolean;
  /** Target layer ID (null = follow currently active layer) */
  layerId: string | null;
  invertY: boolean;
  specular: number;
  albedoColor: string;
  light: Scene3DLight;
}

export const EVENT_BIND_NORMAL_LAYER_TO_3D = 'atelier:bind-normal-layer-to-3d';

const DEFAULT_NORMAL_LIGHT: Scene3DLight = {
  azimuth: 34,
  elevation: 44,
  intensity: 1.15,
  color: '#fff7ea',
  shading: 'smooth',
  sharpness: 0.72,
  celThreshold: 0.45,
  shadowColor: '#3b4a6b',
  shadows: false,
  receiveLight: true,
  outlineEnabled: false,
  outlineWidth: 0,
  ambient: {
    mode: 'preset',
    preset: 'studio',
    color: '#9fb4d8',
    intensity: 0.65,
  },
};

let state: NormalPreviewState = {
  enabled: false,
  layerId: null,
  invertY: false,
  specular: 0.55,
  albedoColor: '#d8dee9',
  light: { ...DEFAULT_NORMAL_LIGHT, ambient: { ...DEFAULT_NORMAL_LIGHT.ambient } },
};

const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((fn) => fn());
}

export const normalPreviewStore = {
  get(): NormalPreviewState {
    return state;
  },
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  },
  patch(partial: Partial<NormalPreviewState>) {
    state = { ...state, ...partial };
    emit();
  },
  setLightDirection(azimuth: number, elevation: number) {
    state = {
      ...state,
      light: {
        ...state.light,
        azimuth,
        elevation,
      },
    };
    emit();
  },
  patchLight(partial: Partial<Scene3DLight>) {
    state = {
      ...state,
      light: {
        ...state.light,
        ...partial,
      },
    };
    emit();
  },
  reset() {
    state = {
      enabled: false,
      layerId: null,
      invertY: false,
      specular: 0.55,
      albedoColor: '#d8dee9',
      light: { ...DEFAULT_NORMAL_LIGHT, ambient: { ...DEFAULT_NORMAL_LIGHT.ambient } },
    };
    emit();
  },
};

export function dispatchBindNormalLayerTo3D(layerId?: string) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(EVENT_BIND_NORMAL_LAYER_TO_3D, { detail: { layerId } }));
}

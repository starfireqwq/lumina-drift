/**
 * Plain-language PBR material brush presets & state store.
 * Designed so artists never need to memorize 3D jargon:
 * - "金屬反光" (metallic 0..1)
 * - "表面光滑度" (smoothness 0..1 -> roughness = 1 - smoothness)
 * - "立體凹凸感" (bump 0..1)
 * - "金箔微粒" (foilGrain 0..1)
 */
import { useSyncExternalStore } from 'react';
import type { LayerFoilEffect } from '@atelier/shared';
import { FOIL_DEFAULT_BANDS, type FoilEnvPresetId, type FoilRenderParams } from './foilEnvReflection';

export type MaterialBrushPresetId =
  | 'matte'
  | 'gold_foil'
  | 'glossy_silver'
  | 'holo_silver'
  | 'holo_white'
  | 'holo_black'
  | 'lacquer'
  | 'brushed_metal'
  | 'matte_foil'
  | 'emboss'
  | 'glass'
  | 'crystal'
  | 'frosted_glass'
  | 'custom';

export interface SurfaceMaterialConfig {
  /** Whether painting on 3D objects writes the material (metallic / smoothness / bump) along with the colour */
  enabled: boolean;
  presetId: MaterialBrushPresetId;
  /** 0..1: 0 = paper/matte, 1 = full metallic foil */
  metallic: number;
  /** 0..1: 0 = rough matte, 1 = mirror-smooth glossy */
  smoothness: number;
  /** 0..1: embossed / raised height relief */
  bump: number;
  /** 0..1: fine foil sparkle / grain texture */
  foilGrain: number;
  /** 彩光: 0 = the foil's own colour only, 1 = full rainbow reflections */
  iridescence: number;
  iridescenceBlur: number;
  /** 反光密度: how many light bands cross the canvas */
  bands: number;
  /** Procedural HDRI studio reflection preset used by the 3D sheen */
  envPreset: FoilEnvPresetId;
  /** What painting on 3D objects changes */
  parts3D: Record<'color' | 'gloss' | 'metal' | 'rainbow' | 'relief' | 'glow' | 'glass', boolean>;
  /** 0..1: light the surface gives off itself, in the brush colour (3D objects) */
  glow: number;
  /** 0..1: how much light goes through (3D objects) */
  glass: number;
  /** 0..1: how strongly surrounding objects & floor reflect on metal / foil / glass (default 0) */
  surroundReflect: number;
  /** Reflection light azimuth (-180..180 deg) */
  lightAngle: number;
  /** Reflection tilt pitch (-1..1), sweeps bright window band across the canvas */
  lightTilt: number;
}

export interface MaterialBrushPreset {
  id: Exclude<MaterialBrushPresetId, 'custom'>;
  metallic: number;
  smoothness: number;
  bump: number;
  foilGrain: number;
  iridescence?: number;
  iridescenceBlur?: number;
  glass?: number;
  surroundReflect?: number;
  /** Suggested swatch color (optional when user applies preset) */
  suggestedColor: string;
  /** Swatch gradient for instant visual recognition in UI */
  previewGradient: string;
}

export const MATERIAL_BRUSH_PRESETS: readonly MaterialBrushPreset[] = [
  {
    id: 'matte',
    metallic: 0.0,
    smoothness: 0.15,
    bump: 0.0,
    foilGrain: 0.0,
    suggestedColor: '#1f2937',
    previewGradient: 'radial-gradient(circle at 35% 30%, #94a3b8, #475569 70%, #1e293b)',
  },
  {
    id: 'gold_foil',
    metallic: 0.97,
    smoothness: 0.88,
    bump: 0.44,
    foilGrain: 0.78,
    suggestedColor: '#f5c542',
    previewGradient: 'linear-gradient(135deg, #171209 0%, #3d2c10 26%, #facc15 48%, #fffdf0 62%, #714b12 82%, #130e07 100%)',
  },
  {
    id: 'matte_foil',
    metallic: 0.97,
    smoothness: 0.3,
    bump: 0.4,
    foilGrain: 0.6,
    suggestedColor: '#e0ac3a',
    previewGradient: 'linear-gradient(135deg, #6b4a12 0%, #a87a22 26%, #f0c75e 50%, #c8942c 72%, #7d5817 100%)',
  },
  {
    id: 'glossy_silver',
    metallic: 0.98,
    smoothness: 0.92,
    bump: 0.32,
    foilGrain: 0.4,
    suggestedColor: '#e2e8f0',
    previewGradient: 'radial-gradient(circle at 30% 25%, #ffffff, #cbd5e1 40%, #64748b 78%, #1e293b)',
  },
  {
    id: 'holo_silver',
    metallic: 0.97,
    smoothness: 0.92,
    bump: 0.36,
    foilGrain: 0.5,
    iridescence: 1,
    suggestedColor: '#dfe5ec',
    previewGradient: 'linear-gradient(135deg, #5b3a86 0%, #a7f3ec 26%, #ffffff 42%, #f9b7ee 58%, #c9d67a 78%, #3f8f97 100%)',
  },
  {
    id: 'holo_white',
    metallic: 0.35,
    smoothness: 0.86,
    bump: 0.3,
    foilGrain: 0.45,
    iridescence: 0.9,
    suggestedColor: '#ffffff',
    previewGradient: 'linear-gradient(135deg, #fbe4f5 0%, #dffcff 30%, #ffffff 48%, #fdf3cf 68%, #dcd6fb 100%)',
  },
  {
    id: 'holo_black',
    metallic: 0.97,
    smoothness: 0.92,
    bump: 0.4,
    foilGrain: 0.5,
    iridescence: 1,
    suggestedColor: '#0a0a0c',
    previewGradient: 'linear-gradient(135deg, #0a0a0c 0%, #3b1d52 26%, #59b7a8 46%, #9a5fb4 60%, #55601f 80%, #0a0a0c 100%)',
  },
  {
    id: 'lacquer',
    metallic: 0.12,
    smoothness: 0.95,
    bump: 0.28,
    foilGrain: 0.0,
    suggestedColor: '#dc2626',
    previewGradient: 'radial-gradient(circle at 28% 24%, #ffffff, #f87171 28%, #b91c1c 70%, #450a0a)',
  },
  {
    id: 'brushed_metal',
    metallic: 0.88,
    smoothness: 0.48,
    bump: 0.45,
    foilGrain: 0.45,
    suggestedColor: '#94a3b8',
    previewGradient: 'linear-gradient(135deg, #f8fafc 0%, #64748b 38%, #e2e8f0 56%, #334155 100%)',
  },
  {
    id: 'emboss',
    metallic: 0.18,
    smoothness: 0.58,
    bump: 0.88,
    foilGrain: 0.2,
    suggestedColor: '#f8fafc',
    previewGradient: 'radial-gradient(circle at 35% 28%, #ffffff, #e2e8f0 50%, #94a3b8 85%, #475569)',
  },
  {
    id: 'glass',
    metallic: 0,
    smoothness: 0.98,
    bump: 0,
    foilGrain: 0,
    glass: 1,
    suggestedColor: '#ffffff',
    previewGradient: 'radial-gradient(circle at 32% 26%, #ffffff 0 9%, transparent 14%), radial-gradient(circle at 62% 74%, #ffffffb0, transparent 32%), radial-gradient(circle, #dbeafe26 45%, #93c5fd80 78%, #e0f2fe)',
  },
  {
    id: 'crystal',
    metallic: 0,
    smoothness: 1,
    bump: 0,
    foilGrain: 0,
    iridescence: 0.6,
    glass: 1,
    suggestedColor: '#ffffff',
    previewGradient: 'radial-gradient(circle at 32% 26%, #ffffff 0 9%, transparent 14%), conic-gradient(from 40deg, #fecaca90, #fef08a90, #bbf7d090, #a5f3fc90, #c7d2fe90, #f5d0fe90, #fecaca90)',
  },
  {
    id: 'frosted_glass',
    metallic: 0,
    smoothness: 0.62,
    bump: 0,
    foilGrain: 0,
    glass: 1,
    suggestedColor: '#ffffff',
    previewGradient: 'radial-gradient(circle at 36% 30%, #f8fafc, #cbd5e1c0 60%, #94a3b890)',
  },
] as const;

/** A preset's name in the current language */
export function materialPresetLabel(mb: Record<PresetLabel, string>, id: MaterialBrushPreset['id']): string {
  return mb[PRESET_LABELS[id]];
}
const PRESET_LABELS = {
  matte: 'presetMatte', gold_foil: 'presetGoldFoil', matte_foil: 'presetMatteFoil', glossy_silver: 'presetSilver', holo_silver: 'presetHoloSilver', holo_white: 'presetHoloWhite', holo_black: 'presetHoloBlack',
  lacquer: 'presetLacquer', brushed_metal: 'presetBrushedMetal', emboss: 'presetEmboss', glass: 'presetGlass', crystal: 'presetCrystal', frosted_glass: 'presetFrosted',
} as const satisfies Record<MaterialBrushPreset['id'], string>;
type PresetLabel = (typeof PRESET_LABELS)[MaterialBrushPreset['id']];

export const DEFAULT_SURFACE_MATERIAL: SurfaceMaterialConfig = {
  enabled: false,
  presetId: 'gold_foil',
  metallic: 0.97,
  smoothness: 0.88,
  bump: 0.44,
  foilGrain: 0.78,
  iridescence: 0,
  iridescenceBlur: 0,
  bands: FOIL_DEFAULT_BANDS,
  envPreset: 'studio_window',
  parts3D: { color: true, gloss: true, metal: true, rainbow: true, relief: true, glow: true, glass: true },
  glow: 0,
  glass: 0,
  surroundReflect: 0,
  lightAngle: -32,
  lightTilt: 0,
};

export function findMaterialPreset(id: MaterialBrushPresetId): MaterialBrushPreset | undefined {
  return MATERIAL_BRUSH_PRESETS.find((p) => p.id === id);
}

/** The foil a material shows in a given colour */
export function materialFoilParams(cfg: SurfaceMaterialConfig, baseHex: string): FoilRenderParams {
  return {
    baseHex, metallic: cfg.metallic, smoothness: cfg.smoothness, bump: cfg.bump, foilGrain: cfg.foilGrain,
    iridescence: cfg.iridescence, iridescenceBlur: cfg.iridescenceBlur, bands: cfg.bands,
    envPreset: cfg.envPreset, lightAngleDeg: cfg.lightAngle, lightTilt: cfg.lightTilt,
  };
}

/** The foil a layer gets from a material of the library */
export function materialLayerFoil(id: MaterialBrushPreset['id'], color?: string): Partial<LayerFoilEffect> {
  const m = findMaterialPreset(id) ?? findMaterialPreset('gold_foil')!, raised = id === 'emboss';
  return {
    color: color ?? m.suggestedColor, metallic: m.metallic, roughness: Math.round((1 - m.smoothness) * 100) / 100, iridescence: m.iridescence ?? 0, iridescenceBlur: m.iridescenceBlur ?? 0,
    crinkle: raised ? 0.1 : Math.round(m.bump * 70) / 100, grain: Math.round(m.foilGrain * 65) / 100, relief: raised ? 'up' : 'flat',
  };
}

/** Convert plain-language material sliders into Three.js PBR channel bytes (0..255). */
export function materialToPbrBytes(cfg: Pick<SurfaceMaterialConfig, 'metallic' | 'smoothness' | 'bump'>): {
  roughnessByte: number;
  metalnessByte: number;
  bumpByte: number;
} {
  const clamp = (v: number) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
  const roughness = 1 - clamp(cfg.smoothness);
  const metalness = clamp(cfg.metallic);
  const bump = clamp(cfg.bump);
  return {
    roughnessByte: Math.round(roughness * 255),
    metalnessByte: Math.round(metalness * 255),
    bumpByte: Math.round(128 + bump * 127),
  };
}

const STORAGE_KEY = 'lumina_surface_material_v1';
const listeners = new Set<() => void>();
let rev = 0;

function loadInitial(): SurfaceMaterialConfig {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (raw && typeof raw === 'object') {
      return {
        ...DEFAULT_SURFACE_MATERIAL,
        ...raw,
        surroundReflect: typeof raw.surroundReflect === 'number' && Number.isFinite(raw.surroundReflect)
          ? Math.max(0, Math.min(1, raw.surroundReflect))
          : 0,
        parts3D: { ...DEFAULT_SURFACE_MATERIAL.parts3D, ...raw.parts3D },
      };
    }
  } catch { /* ignore */ }
  return { ...DEFAULT_SURFACE_MATERIAL };
}

let state: SurfaceMaterialConfig = loadInitial();

function emit() {
  rev += 1;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* ignore */ }
  listeners.forEach((fn) => fn());
}

export const materialBrushStore = {
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  },
  getRevision: () => rev,
  get: (): SurfaceMaterialConfig => state,
  update(patch: Partial<SurfaceMaterialConfig>) {
    state = { ...state, ...patch };
    emit();
  },
  applyPreset(id: Exclude<MaterialBrushPresetId, 'custom'>, enableNow = true) {
    const preset = findMaterialPreset(id);
    if (!preset) return preset;
    state = {
      ...state,
      ...(enableNow ? { enabled: true } : null),
      presetId: id,
      metallic: preset.metallic,
      smoothness: preset.smoothness,
      bump: preset.bump,
      foilGrain: preset.foilGrain,
      iridescence: preset.iridescence ?? 0,
      iridescenceBlur: preset.iridescenceBlur ?? 0,
      glow: 0,
      glass: preset.glass ?? 0,
      surroundReflect: preset.surroundReflect ?? 0,
    };
    emit();
    return preset;
  },
};

export function useSurfaceMaterial(): SurfaceMaterialConfig {
  useSyncExternalStore(materialBrushStore.subscribe, materialBrushStore.getRevision, materialBrushStore.getRevision);
  return materialBrushStore.get();
}

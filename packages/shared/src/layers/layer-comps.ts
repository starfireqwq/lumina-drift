/**
 * 圖層組合 (layer comps): named snapshots of how each layer is shown — visibility, opacity,
 * blend mode and whether its layer effects are on. They never touch pixels, order or position.
 */
import type { BlendMode, LayerModel } from '../types/models';

export const LAYER_COMP_MAX = 50;
export const LAYER_COMP_NAME_MAX = 40;

export interface LayerCompLayerState {
  visible: boolean;
  opacity: number;
  blendMode: BlendMode;
  /** Layer effects switched on (only stored for layers that have effects) */
  effects?: boolean;
}

export interface LayerComp {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  /** layer id → how that layer is shown */
  layers: Record<string, LayerCompLayerState>;
}

type CompLayer = Pick<LayerModel, 'id' | 'isVisible' | 'opacity' | 'blendMode' | 'meta'>;

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

function normalizeState(raw: unknown): LayerCompLayerState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.visible !== 'boolean') return null;
  const opacity = typeof r.opacity === 'number' && Number.isFinite(r.opacity) ? clamp01(r.opacity) : 1;
  const blendMode = typeof r.blendMode === 'string' && /^[a-z_-]{1,40}$/.test(r.blendMode) ? r.blendMode as BlendMode : 'normal';
  return { visible: r.visible, opacity, blendMode, ...(typeof r.effects === 'boolean' ? { effects: r.effects } : {}) };
}

export function normalizeLayerComps(raw: unknown): LayerComp[] {
  if (!Array.isArray(raw)) return [];
  const out: LayerComp[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= LAYER_COMP_MAX) break;
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (typeof r.id !== 'string' || !r.id || r.id.length > 80 || seen.has(r.id)) continue;
    const name = typeof r.name === 'string' ? r.name.trim().slice(0, LAYER_COMP_NAME_MAX) : '';
    if (!name) continue;
    const layers: Record<string, LayerCompLayerState> = {};
    if (r.layers && typeof r.layers === 'object' && !Array.isArray(r.layers)) {
      for (const [layerId, state] of Object.entries(r.layers as Record<string, unknown>)) {
        if (!layerId || layerId.length > 200 || layerId === '__proto__') continue;
        const s = normalizeState(state);
        if (s) layers[layerId] = s;
      }
    }
    const now = Date.now();
    const createdAt = typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? r.createdAt : now;
    const updatedAt = typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : createdAt;
    seen.add(r.id);
    out.push({ id: r.id, name, createdAt, updatedAt, layers });
  }
  return out;
}

/** How every layer is shown right now */
export function captureLayerStates(layers: readonly CompLayer[]): Record<string, LayerCompLayerState> {
  const states: Record<string, LayerCompLayerState> = {};
  for (const layer of layers) {
    const effects = layer.meta?.effects;
    states[layer.id] = {
      visible: Boolean(layer.isVisible),
      opacity: clamp01(Number.isFinite(layer.opacity) ? layer.opacity : 1),
      blendMode: layer.blendMode,
      ...(effects ? { effects: Boolean(effects.enabled) } : {}),
    };
  }
  return states;
}

export function createLayerComp(id: string, name: string, layers: readonly CompLayer[], now = Date.now()): LayerComp {
  return { id, name: name.trim().slice(0, LAYER_COMP_NAME_MAX) || id, createdAt: now, updatedAt: now, layers: captureLayerStates(layers) };
}

export interface LayerCompPatch {
  layerId: string;
  props: { isVisible?: boolean; opacity?: number; blendMode?: BlendMode; meta?: LayerModel['meta'] };
}

/**
 * What applying a comp changes. Layers the comp doesn't know (added later) keep their state;
 * layers the comp remembers but that are gone are skipped. Only real differences are returned.
 */
export function layerCompPatches(comp: LayerComp, layers: readonly CompLayer[]): LayerCompPatch[] {
  const patches: LayerCompPatch[] = [];
  for (const layer of layers) {
    const state = comp.layers[layer.id];
    if (!state) continue;
    const props: LayerCompPatch['props'] = {};
    if (state.visible !== Boolean(layer.isVisible)) props.isVisible = state.visible;
    if (Math.abs(state.opacity - layer.opacity) > 1e-4) props.opacity = state.opacity;
    if (state.blendMode !== layer.blendMode) props.blendMode = state.blendMode;
    const effects = layer.meta?.effects;
    if (effects && state.effects !== undefined && state.effects !== Boolean(effects.enabled)) {
      props.meta = { ...(layer.meta ?? {}), effects: { ...effects, enabled: state.effects } };
    }
    if (Object.keys(props).length) patches.push({ layerId: layer.id, props });
  }
  return patches;
}

/** Carries comps across a load that gives every layer a new id */
export function remapLayerComps(comps: readonly LayerComp[], idMap: ReadonlyMap<string, string>): LayerComp[] {
  return comps.map((comp) => {
    const layers: Record<string, LayerCompLayerState> = {};
    for (const [oldId, state] of Object.entries(comp.layers)) {
      const next = idMap.get(oldId);
      if (next) layers[next] = state;
    }
    return { ...comp, layers };
  });
}

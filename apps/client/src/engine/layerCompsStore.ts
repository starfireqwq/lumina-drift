/**
 * 圖層組合 per canvas on this device. The same list is written into project.json (layerComps)
 * when the canvas is saved as .lumina, and restored from there when a file is opened.
 * In a shared room every painter keeps their own list: it is not synced.
 */
import { normalizeLayerComps, type LayerComp } from '@atelier/shared';

const STORE_KEY = 'atelier_layer_comps_v1';
const STORE_LIMIT = 60;

type Row = { comps: LayerComp[]; t: number };
const listeners = new Set<() => void>();
const cache = new Map<string, LayerComp[]>();
const EMPTY: LayerComp[] = [];

function readAll(): Record<string, Row> {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORE_KEY) : null;
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function loadLayerComps(canvasId: string): LayerComp[] {
  const hit = cache.get(canvasId);
  if (hit) return hit;
  const row = readAll()[canvasId];
  const comps = row ? normalizeLayerComps(row.comps) : EMPTY;
  cache.set(canvasId, comps);
  return comps;
}

export function saveLayerComps(canvasId: string, comps: LayerComp[]): void {
  const normalized = normalizeLayerComps(comps);
  cache.set(canvasId, normalized);
  try {
    const all = readAll();
    if (normalized.length) all[canvasId] = { comps: normalized, t: Date.now() };
    else delete all[canvasId];
    const ids = Object.keys(all);
    if (ids.length > STORE_LIMIT) {
      ids.sort((a, b) => (all[a].t ?? 0) - (all[b].t ?? 0));
      for (const id of ids.slice(0, ids.length - STORE_LIMIT)) delete all[id];
    }
    localStorage.setItem(STORE_KEY, JSON.stringify(all));
  } catch { /* storage full or private mode: the list still lives for this session */ }
  for (const listener of listeners) listener();
}

export function subscribeLayerComps(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** For project.json: only written once the canvas has comps */
export function layerCompsMeta(canvasId: string): { layerComps?: LayerComp[] } {
  const comps = loadLayerComps(canvasId);
  return comps.length ? { layerComps: comps } : {};
}

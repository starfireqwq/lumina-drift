/**
 * The ruler that belongs to a canvas itself (not to one of its layers), kept per canvas on this device and in
 * .lumina files (project.json `canvasRuler`; older versions ignore the field).
 */
import { normalizeLayerRulerMeta, type LayerRulerMeta } from '@atelier/shared';

export type CanvasRuler = { mode: 'off' } & Partial<Omit<LayerRulerMeta, 'mode' | 'enabled' | 'scope'>> | Omit<LayerRulerMeta, 'enabled' | 'scope'>;

const STORE_KEY = 'atelier_canvas_rulers_v1';
const STORE_LIMIT = 100;

export function normalizeCanvasRuler(raw: unknown): CanvasRuler | null {
  if (!raw || typeof raw !== 'object') return null;
  if ((raw as { mode?: unknown }).mode === 'off') return { mode: 'off' };
  const { enabled: _enabled, scope: _scope, ...ruler } = normalizeLayerRulerMeta({ ...raw, enabled: true, scope: 'all_layers' }) ?? {};
  return 'mode' in ruler ? ruler as CanvasRuler : null;
}

function readAll(): Record<string, { ruler: unknown; t: number }> {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export const loadCanvasRuler = (canvasId: string): CanvasRuler | null => normalizeCanvasRuler(readAll()[canvasId]?.ruler);

export function saveCanvasRuler(canvasId: string, ruler: unknown): void {
  const clean = normalizeCanvasRuler(ruler);
  if (!clean) return;
  try {
    const all = readAll();
    all[canvasId] = { ruler: clean, t: Date.now() };
    const ids = Object.keys(all);
    if (ids.length > STORE_LIMIT) {
      ids.sort((a, b) => (all[a].t ?? 0) - (all[b].t ?? 0));
      for (const id of ids.slice(0, ids.length - STORE_LIMIT)) delete all[id];
    }
    localStorage.setItem(STORE_KEY, JSON.stringify(all));
  } catch {
    // storage full or unavailable: the ruler still works for this session
  }
}
